//! A body, read into the model.
//!
//! The walk is over Typst's own parse of the body, because nothing else knows
//! where a call ends or what is a string. What it decides is only which of the
//! things Typst found the model has a typed node for.

use std::collections::{HashMap, HashSet};

use typst::syntax::ast;
use typst::syntax::{LinkedNode, SyntaxKind, SyntaxNode};

use super::vocab::{self, Entry};
use super::{
    Anchor, Block, BlockKind, Call, Cell, ChannelDecl, Command, Comment, Contents, Define, Flow,
    Foreign, Gap, Heading, Image, Index, IndexKind, Inline, List, ListEntry, Marked, Measure, Note,
    Opt, Parallel, ParallelAnchoring, ParallelLayout, Param, Placement, Raw, RawShape, RawWhy,
    Reference, RegionDecl, ShowRegion, Span, Value,
};
use crate::diagnostics::Offsets;

/// Read a body into the model. Total: any text at all comes back as a flow,
/// and a body Typst cannot parse comes back as one [`Raw`] holding all of it.
#[must_use]
pub fn lower(source: &str) -> Flow {
    let root = typst::syntax::parse(source);
    if root.diagnosis().errors {
        return whole(source, RawWhy::Syntax);
    }
    // Typst's node offsets drift after a raw block that trims a space; every
    // offset this walk reads goes through the map back to the source's bytes.
    let offsets = Offsets::of_node(&root, source);
    if depends_on_columns(&LinkedNode::new(&root), source, &offsets) {
        return whole(
            source,
            RawWhy::Markup("an item measured from the middle of a line"),
        );
    }
    if closed_by_a_stray_bracket(&LinkedNode::new(&root)) {
        return whole(
            source,
            RawWhy::Markup("a line ended by a ] that closes nothing"),
        );
    }
    let rebound = Rebound::in_tree(&root);
    let own = match rebound {
        Rebound::Everything => HashMap::new(),
        Rebound::Names(_) => own_commands(&LinkedNode::new(&root), &offsets),
    };
    let cx = Cx {
        source,
        rebound,
        own,
        offsets,
    };
    let flow = cx.flow(&LinkedNode::new(&root));
    if !super::typst::measured_alike(source, &super::typst::emit(&flow)) {
        return whole(source, RawWhy::Measured);
    }
    flow
}

/// A body kept as one piece.
fn whole(source: &str, why: RawWhy) -> Flow {
    Flow {
        blocks: vec![Block {
            gap: Gap::None,
            span: Span {
                from: 0,
                to: source.len(),
            },
            kind: BlockKind::Raw(Raw {
                source: source.to_string(),
                shape: RawShape::Whole,
                why,
            }),
        }],
        tail: Gap::None,
    }
}

/// Does what this body means depend on the column something starts in, in a
/// way that writing it back could change?
///
/// A list item, a numbered item or a term takes in the lines after it that are
/// indented past its marker, and the marker's column is counted from the start
/// of its line. A marker that starts its line is written back starting its
/// line, and nothing moves. One in the middle of a line — `#הערה[- א` — stands
/// after text the model writes in its own spelling, which may be longer or
/// shorter, and then an indented line after it may fall on the other side of
/// the marker. Such a body is not taken apart at all.
///
/// Only the lines up to the first one that starts in column 0 can be taken in,
/// and only inside the `[…]` the item is in.
///
/// `source[at..]` and the line it is on are read as text here, not as nodes,
/// because a column is a property of the text.
fn depends_on_columns(node: &LinkedNode, source: &str, offsets: &Offsets) -> bool {
    use typst::syntax::is_newline;
    if matches!(
        node.kind(),
        SyntaxKind::ListItem | SyntaxKind::EnumItem | SyntaxKind::TermItem
    ) {
        let at = offsets.at(node.offset());
        let line = source[..at].rfind(is_newline).map_or(0, |n| n + 1);
        let within = node
            .parent()
            .map_or(source.len(), |p| offsets.at(p.range().end));
        if !source[line..at].trim().is_empty() {
            // The first line after the marker's that is not blank.
            let next = source[at..within]
                .split(is_newline)
                .skip(1)
                .find(|l| !l.trim().is_empty());
            // A comment is not what starts a line either: what counts is the
            // column of what comes after it.
            if next.is_some_and(|l| l.starts_with(|c: char| c.is_whitespace() || c == '/')) {
                return true;
            }
        }
    }
    // Below an item that starts its line, what the model writes starts its
    // line as well, in column 0, and stays out of the item whatever column the
    // marker was in. The one thing it cannot move there is what stands directly
    // against a comment: `  -⏎/**/א` has `א` in column 4, out of an item whose
    // marker is in column 2 and inside the same item written from column 0.
    let (mut below_an_item, mut on_a_later_line, mut against_a_comment) = (false, false, false);
    for child in node.children() {
        match child.kind() {
            SyntaxKind::ListItem | SyntaxKind::EnumItem | SyntaxKind::TermItem => {
                (below_an_item, on_a_later_line, against_a_comment) = (true, false, false);
            }
            SyntaxKind::Space | SyntaxKind::Parbreak => {
                on_a_later_line |= child.leaf_text().contains(is_newline);
                against_a_comment = false;
            }
            SyntaxKind::LineComment | SyntaxKind::BlockComment => {
                on_a_later_line |= child.leaf_text().contains(is_newline);
                against_a_comment = true;
            }
            _ => {
                if below_an_item && on_a_later_line && against_a_comment {
                    return true;
                }
                below_an_item = false;
            }
        }
    }
    node.children()
        .any(|child| depends_on_columns(&child, source, offsets))
}

/// Is there line markup that a `]` cuts short?
///
/// Outside any `[…]` a `]` is a character, except that it ends a heading or an
/// item written before it on its line: `- א]` is an item holding `א` and then a
/// `]` beside it. Written back as the character it is, `\]`, it would be inside
/// the item. There is no way to write that `]` except as it stands, so such a
/// body is not taken apart.
fn closed_by_a_stray_bracket(node: &LinkedNode) -> bool {
    let mut on_a_line = false;
    for child in node.children() {
        match child.kind() {
            SyntaxKind::Heading
            | SyntaxKind::ListItem
            | SyntaxKind::EnumItem
            | SyntaxKind::TermItem => on_a_line = true,
            SyntaxKind::LineComment | SyntaxKind::BlockComment => {}
            SyntaxKind::Space if !child.leaf_text().contains(typst::syntax::is_newline) => {}
            // Whatever it is, it follows line markup on the markup's own line.
            SyntaxKind::Space | SyntaxKind::Parbreak => on_a_line = false,
            _ if on_a_line => return true,
            _ => {}
        }
        if closed_by_a_stray_bracket(&child) {
            return true;
        }
    }
    false
}

/// The names a document binds for itself.
///
/// A document's own `#let הדגשה = …` makes `#הדגשה[…]` mean whatever the
/// writer said, so a call to a rebound name is never typed. The whole body is
/// one scope here, which is wider than Typst's and errs toward [`Raw`].
enum Rebound {
    /// A wildcard import: any name may have changed.
    Everything,
    Names(HashSet<String>),
}

impl Rebound {
    fn in_tree(root: &SyntaxNode) -> Self {
        let mut names = HashSet::new();
        if Self::collect(root, &mut names) {
            Rebound::Everything
        } else {
            Rebound::Names(names)
        }
    }

    /// Returns `true` on a wildcard import.
    fn collect(node: &SyntaxNode, names: &mut HashSet<String>) -> bool {
        if let Some(binding) = node.cast::<ast::LetBinding>() {
            for ident in binding.kind().bindings() {
                names.insert(ident.as_str().to_string());
            }
        }
        if let Some(import) = node.cast::<ast::ModuleImport>() {
            match import.imports() {
                Some(ast::Imports::Wildcard) => return true,
                Some(ast::Imports::Items(items)) => {
                    for item in items.iter() {
                        names.insert(item.bound_name().as_str().to_string());
                    }
                }
                None => {
                    if let Some(name) = import.new_name() {
                        names.insert(name.as_str().to_string());
                    } else if let Ok(name) = import.bare_name() {
                        names.insert(name.to_string());
                    }
                }
            }
        }
        node.children().any(|child| Self::collect(child, names))
    }

    fn holds(&self, name: &str) -> bool {
        match self {
            Rebound::Everything => true,
            Rebound::Names(names) => names.contains(name),
        }
    }
}

/// Collects a markup's children into blocks.
#[derive(Default)]
struct Builder {
    blocks: Vec<Block>,
    para: Vec<Inline>,
    para_gap: Gap,
    para_span: Span,
    /// White space seen since the last thing that was not white space.
    pending: Gap,
}

impl Builder {
    fn sep(&mut self, gap: Gap) {
        self.pending = self.pending.max(gap);
    }

    fn inline(&mut self, inline: Inline, span: Span) {
        let pending = std::mem::take(&mut self.pending);
        if pending == Gap::Break {
            self.close_paragraph();
        }
        if self.para.is_empty() {
            self.para_gap = pending;
            self.para_span.from = span.from;
        } else if pending == Gap::Space {
            self.para.push(Inline::Space);
        }
        match (inline, self.para.last_mut()) {
            (Inline::Text(more), Some(Inline::Text(last))) => last.push_str(&more),
            (inline, _) => self.para.push(inline),
        }
        self.para_span.to = span.to;
    }

    fn block(&mut self, kind: BlockKind, span: Span) {
        self.close_paragraph();
        self.blocks.push(Block {
            gap: std::mem::take(&mut self.pending),
            span,
            kind,
        });
    }

    fn close_paragraph(&mut self) {
        if self.para.is_empty() {
            return;
        }
        self.blocks.push(Block {
            gap: self.para_gap,
            span: self.para_span,
            kind: BlockKind::Paragraph(std::mem::take(&mut self.para)),
        });
    }

    fn finish(mut self) -> Flow {
        self.close_paragraph();
        Flow {
            blocks: self.blocks,
            tail: self.pending,
        }
    }
}

/// What one `#…` in markup lowered to.
enum Lowered {
    Inline(Inline),
    Block(BlockKind),
}

/// A call's arguments, as the nodes that hold them.
struct Args<'a> {
    /// A setting is written before something that is not one.
    setting_first: bool,
    positional: Vec<LinkedNode<'a>>,
    /// Under the command's Hebrew parameter names, in the order written.
    named: Vec<(String, LinkedNode<'a>)>,
}

impl<'a> Args<'a> {
    /// Take a named argument out, if it is there.
    fn take(&mut self, name: &str) -> Option<LinkedNode<'a>> {
        let at = self.named.iter().position(|(n, _)| n == name)?;
        Some(self.named.remove(at).1)
    }

    /// Take a named argument out only if it reads as `read` wants it; one that
    /// does not stays with the options.
    fn take_if<T>(&mut self, name: &str, read: impl Fn(&LinkedNode<'a>) -> Option<T>) -> Option<T> {
        let at = self.named.iter().position(|(n, _)| n == name)?;
        let value = read(&self.named[at].1)?;
        self.named.remove(at);
        Some(value)
    }
}

struct Cx<'s> {
    source: &'s str,
    rebound: Rebound,
    /// The document's own commands, each with where its definition ends.
    own: HashMap<String, usize>,
    offsets: Offsets,
}

/// The commands a document defines for itself: a `#let name(…) = …` at its
/// top level whose parameters are plain names, and which is the only binding
/// of its name anywhere in the document. Typst scopes are narrower than the
/// document, so a name bound twice is left to Typst ([`RawWhy::Rebound`]).
/// Each maps to where its definition ends: a call before that calls whatever
/// the name meant before it.
fn own_commands(root: &LinkedNode, offsets: &Offsets) -> HashMap<String, usize> {
    fn count(node: &SyntaxNode, counts: &mut HashMap<String, usize>) {
        if let Some(binding) = node.cast::<ast::LetBinding>() {
            for ident in binding.kind().bindings() {
                *counts.entry(ident.as_str().to_string()).or_default() += 1;
            }
        }
        node.children().for_each(|child| count(child, counts));
    }
    let mut counts = HashMap::new();
    count(root.get(), &mut counts);
    root.children()
        .filter(|node| node.kind() == SyntaxKind::LetBinding)
        .filter_map(|node| Some((definition(&node)?.0, offsets.at(node.range().end))))
        .filter(|(name, _)| counts.get(name) == Some(&1))
        .collect()
}

/// A `let name(…) = …` with plain parameters: its name, its closure's
/// parameter nodes.
fn definition<'a>(binding: &LinkedNode<'a>) -> Option<(String, Vec<LinkedNode<'a>>)> {
    let closure = binding
        .children()
        .find(|c| c.kind() == SyntaxKind::Closure)?;
    let name = closure
        .children()
        .find(|c| c.kind() == SyntaxKind::Ident)?
        .leaf_text()
        .to_string();
    let params: Vec<LinkedNode> = closure
        .children()
        .find(|c| c.kind() == SyntaxKind::Params)?
        .children()
        .filter(|c| !is_punctuation(c.kind()) && !c.kind().is_trivia())
        .collect();
    let plain = params.iter().all(|p| match p.kind() {
        SyntaxKind::Ident => true,
        SyntaxKind::Named => p.cast::<ast::Named>().is_some(),
        _ => false,
    });
    plain.then_some((name, params))
}

fn span_of(node: &LinkedNode, offsets: &Offsets) -> Span {
    let range = offsets.span(node.range());
    Span {
        from: range.start,
        to: range.end,
    }
}

/// A string, when it is written the one way the model writes one.
///
/// The engine reads names and placements off a body's text before Typst does
/// (`geometry`, `bodystream`), and it reads the characters between the quotes:
/// `"ר\u{5d2}ל"` is `רגל` to Typst and is not to that reader. So a string the
/// model would write back in other characters is not a literal it can hold.
fn string(node: &LinkedNode) -> Option<String> {
    let value = node.cast::<ast::Str>()?.get().to_string();
    (crate::escape::string_literal(&value) == *node.leaf_text()).then_some(value)
}

fn measure(node: &LinkedNode) -> Option<Measure> {
    super::paint::measure(node.cast()?)
}

fn is_punctuation(kind: SyntaxKind) -> bool {
    matches!(
        kind,
        SyntaxKind::LeftParen
            | SyntaxKind::RightParen
            | SyntaxKind::LeftBracket
            | SyntaxKind::RightBracket
            | SyntaxKind::Comma
            | SyntaxKind::Colon
            | SyntaxKind::Space
            | SyntaxKind::Parbreak
    )
}

/// The markup inside a `[…]`.
fn markup_of<'a>(content: &LinkedNode<'a>) -> Option<LinkedNode<'a>> {
    content.children().find(|c| c.kind() == SyntaxKind::Markup)
}

/// A flow that is one run of inline content, as that run.
fn inline_run(mut flow: Flow) -> Option<Vec<Inline>> {
    if flow.blocks.len() > 1 || flow.tail == Gap::Break {
        return None;
    }
    let mut out = Vec::new();
    if let Some(block) = flow.blocks.pop() {
        match block.gap {
            Gap::Break => return None,
            Gap::Space => out.push(Inline::Space),
            Gap::None => {}
        }
        let BlockKind::Paragraph(inlines) = block.kind else {
            return None;
        };
        out.extend(inlines);
    }
    if flow.tail == Gap::Space {
        out.push(Inline::Space);
    }
    Some(out)
}

impl Cx<'_> {
    fn flow(&self, markup: &LinkedNode) -> Flow {
        let mut b = Builder::default();
        let children: Vec<LinkedNode> = markup.children().collect();
        let mut i = 0;
        while i < children.len() {
            let node = &children[i];
            let span = span_of(node, &self.offsets);
            match node.kind() {
                SyntaxKind::Space => b.sep(Gap::Space),
                SyntaxKind::Parbreak => b.sep(Gap::Break),
                // The `;` of a statement that has a comment before it:
                // `#let א = 1 /* למה */;`. It prints nothing, and the comment
                // is already in the text, where the statement ended.
                SyntaxKind::Semicolon => {
                    if !b.para.is_empty() {
                        b.para_span.to = span.to;
                    }
                }
                SyntaxKind::Text => {
                    // Typst keeps a single space inside a text token when a
                    // letter follows it. It is still a space.
                    for (n, word) in node.leaf_text().split(' ').enumerate() {
                        if n > 0 {
                            b.sep(Gap::Space);
                        }
                        if !word.is_empty() {
                            b.inline(Inline::Text(word.to_string()), span);
                        }
                    }
                }
                SyntaxKind::Escape => {
                    if let Some(escape) = node.cast::<ast::Escape>() {
                        b.inline(Inline::Text(escape.get().to_string()), span);
                    }
                }
                SyntaxKind::Shorthand => {
                    if let Some(shorthand) = node.cast::<ast::Shorthand>() {
                        b.inline(Inline::Text(shorthand.get().to_string()), span);
                    }
                }
                SyntaxKind::SmartQuote => {
                    let double = node.cast::<ast::SmartQuote>().is_some_and(|q| q.double());
                    b.inline(Inline::Quote { double }, span);
                }
                SyntaxKind::LineComment | SyntaxKind::BlockComment => b.inline(
                    Inline::Comment(Comment {
                        source: self.source[span.from..span.to].to_string(),
                        line: node.kind() == SyntaxKind::LineComment,
                    }),
                    span,
                ),
                SyntaxKind::Hash => {
                    let Some(expr) = children.get(i + 1) else {
                        i += 1;
                        continue;
                    };
                    let mut whole = Span {
                        from: span.from,
                        to: self.offsets.at(expr.range().end),
                    };
                    i += 1;
                    // The `;` that ends an embedded expression is punctuation,
                    // not text, and is written back by the emitter where one is
                    // needed.
                    let mut next = i + 1;
                    if expr.kind().is_stmt() {
                        // White space directly after a statement is how the
                        // statement ends, or leads to the `;` that ends it.
                        // Typst does not read it as a space
                        // (`ast::Markup::exprs`), so it is not one here:
                        // `א#let ב = 1⏎ג` prints `אג`.
                        if let Some(space) =
                            children.get(next).filter(|n| n.kind() == SyntaxKind::Space)
                        {
                            whole.to = self.offsets.at(space.range().end);
                            next += 1;
                        }
                    }
                    if let Some(semi) = children
                        .get(next)
                        .filter(|n| n.kind() == SyntaxKind::Semicolon)
                    {
                        whole.to = self.offsets.at(semi.range().end);
                        next += 1;
                    }
                    i = next - 1;
                    match self.code(expr, span.from) {
                        Lowered::Inline(inline) => b.inline(inline, whole),
                        Lowered::Block(kind) => b.block(kind, whole),
                    }
                }
                SyntaxKind::Heading
                | SyntaxKind::ListItem
                | SyntaxKind::EnumItem
                | SyntaxKind::TermItem
                | SyntaxKind::Shebang => {
                    // Comments after it on its line are part of the line.
                    // Typst puts them inside the item or after it depending on
                    // what the next line is, and they are the same comments
                    // either way.
                    let mut span = span;
                    let mut end = i + 1;
                    while let Some(next) = children.get(end) {
                        match next.kind() {
                            SyntaxKind::LineComment | SyntaxKind::BlockComment => {
                                span.to = self.offsets.at(next.range().end);
                                i = end;
                            }
                            SyntaxKind::Space
                                if !next.leaf_text().contains(typst::syntax::is_newline) => {}
                            _ => break,
                        }
                        end += 1;
                    }
                    b.block(
                        BlockKind::Raw(Raw {
                            source: self.source[span.from..span.to].to_string(),
                            shape: RawShape::Line,
                            why: RawWhy::Markup(match node.kind() {
                                SyntaxKind::Heading => "heading",
                                SyntaxKind::ListItem => "list item",
                                SyntaxKind::EnumItem => "numbered item",
                                SyntaxKind::TermItem => "term",
                                _ => "shebang",
                            }),
                        }),
                        span,
                    );
                }
                SyntaxKind::Strong | SyntaxKind::Emph if self.delimited(node).is_some() => {
                    if let Some(marked) = self.delimited(node) {
                        b.inline(marked, span);
                    }
                }
                other => b.inline(
                    Inline::Raw(Raw {
                        source: self.source[span.from..span.to].to_string(),
                        shape: RawShape::Inline,
                        why: RawWhy::Markup(match other {
                            SyntaxKind::Strong => "strong",
                            SyntaxKind::Emph => "emphasis",
                            SyntaxKind::Raw => "raw text",
                            SyntaxKind::Link => "link",
                            SyntaxKind::Label => "label",
                            SyntaxKind::Ref => "reference",
                            SyntaxKind::Equation => "math",
                            SyntaxKind::Linebreak => "line break",
                            _ => "other",
                        }),
                    }),
                    span,
                ),
            }
            i += 1;
        }
        b.finish()
    }

    /// One embedded expression, `hash` being where its `#` is.
    fn code(&self, expr: &LinkedNode, hash: usize) -> Lowered {
        let raw = |why: RawWhy| Raw {
            source: self.source[hash..self.offsets.at(expr.range().end)].to_string(),
            shape: RawShape::Code,
            why,
        };
        let statement = |what: &'static str| {
            Lowered::Block(BlockKind::Raw(Raw {
                shape: RawShape::Statement,
                ..raw(RawWhy::Code(what))
            }))
        };
        let expression = |why: RawWhy| Lowered::Inline(Inline::Raw(raw(why)));
        match expr.kind() {
            SyntaxKind::FuncCall => self.call(expr).unwrap_or_else(expression),
            // A bare name: `#מעבר_עמוד`, the command's value.
            SyntaxKind::Ident => self.bare(expr.leaf_text()).unwrap_or_else(expression),
            SyntaxKind::LetBinding => match self.define(expr, hash) {
                Some(define) => Lowered::Block(BlockKind::Define(define)),
                None => statement("let"),
            },
            SyntaxKind::SetRule => statement("set"),
            SyntaxKind::ShowRule => statement("show"),
            SyntaxKind::ModuleImport => statement("import"),
            SyntaxKind::ModuleInclude => statement("include"),
            SyntaxKind::Contextual => expression(RawWhy::Code("context")),
            SyntaxKind::Conditional => expression(RawWhy::Code("if")),
            SyntaxKind::ForLoop => expression(RawWhy::Code("for")),
            SyntaxKind::WhileLoop => expression(RawWhy::Code("while")),
            SyntaxKind::CodeBlock => expression(RawWhy::Code("code block")),
            SyntaxKind::ContentBlock => expression(RawWhy::Code("content block")),
            SyntaxKind::FieldAccess => expression(RawWhy::Code("field access")),
            _ => expression(RawWhy::Code("expression")),
        }
    }

    /// One of the document's own command definitions, or nothing for any
    /// other `let`.
    fn define(&self, binding: &LinkedNode, hash: usize) -> Option<Define> {
        let (name, nodes) = definition(binding)?;
        if self.own.get(&name) != Some(&self.offsets.at(binding.range().end)) {
            return None;
        }
        let params = nodes
            .iter()
            .map(|node| match node.cast::<ast::Named>() {
                None => Param::Positional(node.leaf_text().to_string()),
                Some(named) => Param::Named {
                    name: named.name().as_str().to_string(),
                    default: node
                        .children()
                        .filter(|c| !is_punctuation(c.kind()) && !c.kind().is_trivia())
                        .nth(1)
                        .and_then(|value| self.value(&value)),
                },
            })
            .collect();
        Some(Define {
            name,
            params,
            source: self.source[hash..self.offsets.at(binding.range().end)].to_string(),
        })
    }

    /// A call to one of the document's own commands, with literal arguments.
    fn own_call(&self, call: &LinkedNode, written: String) -> Result<Lowered, RawWhy> {
        let refuse = |what: &str| RawWhy::Argument {
            command: written.clone(),
            what: what.to_string(),
        };
        let args = self
            .args(call, |name| name.to_string())
            .map_err(|what| refuse(&what))?;
        let mut positional = Vec::new();
        for node in &args.positional {
            positional.push(
                self.value(node)
                    .ok_or_else(|| refuse("an argument that is not a plain value"))?,
            );
        }
        let named = self.options(args).map_err(|what| refuse(&what))?;
        Ok(Lowered::Inline(Inline::Call(Call {
            command: Command::Own(written.clone()),
            args: Some(super::Args { positional, named }),
        })))
    }

    /// A bare command name, as a [`Call`] without arguments (or the contents
    /// block for a bare `#תוכן`) — or the reason it cannot be one.
    fn bare(&self, written: &str) -> Result<Lowered, RawWhy> {
        let unread = || RawWhy::Command(written.to_string());
        let spelled = vocab::spelled(written).ok_or_else(unread)?;
        if self.rebound.holds(written) || self.rebound.holds(spelled.hebrew) {
            return Err(RawWhy::Rebound(written.to_string()));
        }
        if spelled.entry == Entry::Contents {
            return Ok(Lowered::Block(BlockKind::Contents(Contents {
                options: Vec::new(),
                bare: true,
            })));
        }
        let bare_index = match spelled.entry {
            Entry::TopicsIndex => Some(IndexKind::Topics),
            Entry::SourcesIndex => Some(IndexKind::Sources),
            Entry::PlacesIndex => Some(IndexKind::Places),
            _ => None,
        };
        if let Some(kind) = bare_index {
            return Ok(Lowered::Block(BlockKind::Index(Index {
                kind,
                options: Vec::new(),
            })));
        }
        // A typed command's value is a function, not what the node means.
        if spelled.entry != Entry::Call {
            return Err(unread());
        }
        Ok(Lowered::Inline(Inline::Call(Call {
            command: Command::Vocab(spelled.hebrew),
            args: None,
        })))
    }

    /// `*strong*` or `_emph_` markup, as a mark over one run of prose.
    fn delimited(&self, node: &LinkedNode) -> Option<Inline> {
        let mark = match node.kind() {
            SyntaxKind::Strong => super::Mark::Strong,
            SyntaxKind::Emph => super::Mark::Emphasis,
            _ => return None,
        };
        let markup = node.children().find(|c| c.kind() == SyntaxKind::Markup)?;
        Some(Inline::Marked(Marked {
            mark,
            options: Vec::new(),
            body: inline_run(self.flow(&markup))?,
        }))
    }

    /// A call, as a typed node — or the reason it cannot be one.
    fn call(&self, call: &LinkedNode) -> Result<Lowered, RawWhy> {
        let callee = call
            .children()
            .find(|c| !c.kind().is_trivia())
            .filter(|c| c.kind() == SyntaxKind::Ident)
            .ok_or(RawWhy::Code("call"))?;
        let written = callee.leaf_text().to_string();
        if self
            .own
            .get(&written)
            .is_some_and(|&end| self.offsets.at(call.offset()) >= end)
        {
            return self.own_call(call, written);
        }
        let spelled = vocab::spelled(&written).ok_or_else(|| RawWhy::Command(written.clone()))?;
        if self.rebound.holds(&written) || self.rebound.holds(spelled.hebrew) {
            return Err(RawWhy::Rebound(written));
        }
        let refuse = |what: &str| RawWhy::Argument {
            command: spelled.hebrew.to_string(),
            what: what.to_string(),
        };
        let mut args = self
            .args(call, |name| spelled.parameter(name))
            .map_err(|what| refuse(&what))?;

        let lowered = match spelled.entry {
            Entry::Mark(mark) => {
                let body = self.inline_body(&args).map_err(&refuse)?;
                if mark != super::Mark::Highlight && !args.named.is_empty() {
                    return Err(refuse("it takes no settings"));
                }
                Lowered::Inline(Inline::Marked(Marked {
                    mark,
                    options: self.options(args).map_err(|what| refuse(&what))?,
                    body,
                }))
            }
            Entry::Heading(fixed) => {
                let body = self.inline_body(&args).map_err(&refuse)?;
                let level = match (fixed, args.take(vocab::LEVEL)) {
                    (Some(level), None) => level,
                    (None, None) => 1,
                    (None, Some(node)) => node
                        .cast::<ast::Int>()
                        .and_then(|n| u32::try_from(n.get()).ok())
                        .ok_or_else(|| refuse("its level is not a whole number"))?,
                    (Some(_), Some(_)) => return Err(refuse("it has a level of its own")),
                };
                Lowered::Block(BlockKind::Heading(Heading {
                    level,
                    options: self.options(args).map_err(|what| refuse(&what))?,
                    body,
                }))
            }
            Entry::List(kind) => {
                let mut items = Vec::new();
                for node in &args.positional {
                    items.push(
                        self.list_entry(node)
                            .ok_or_else(|| refuse("an entry that is not an item"))?,
                    );
                }
                Lowered::Block(BlockKind::List(List {
                    kind,
                    options: self.options(args).map_err(|what| refuse(&what))?,
                    items,
                }))
            }
            Entry::Table => {
                let columns = match args.take(vocab::COLUMNS) {
                    None => 2,
                    Some(node) => match node.kind() {
                        // The toolbar inserts a track list, `עמודות: (1fr, 1fr)`:
                        // the prelude takes either a count or a list of tracks,
                        // and the number of tracks is the number of columns.
                        SyntaxKind::Array => node
                            .children()
                            .filter(|c| !is_punctuation(c.kind()))
                            .count(),
                        _ => match node.cast::<ast::Int>() {
                            Some(n) if n.get() >= 1 => usize::try_from(n.get()).unwrap_or(2),
                            _ => return Err(refuse("its columns are not a whole number")),
                        },
                    },
                };
                if columns == 0 {
                    return Err(refuse("its columns are not a whole number"));
                }
                let mut cells = Vec::new();
                for node in &args.positional {
                    cells.extend(
                        self.table_cells(node)
                            .ok_or_else(|| refuse("a cell that is not a תא body"))?,
                    );
                }
                let mut rows = Vec::new();
                for chunk in cells.chunks(columns) {
                    let mut row = chunk.to_vec();
                    while row.len() < columns {
                        row.push(Cell {
                            header: false,
                            span: 1,
                            body: Flow::default(),
                        });
                    }
                    rows.push(row);
                }
                Lowered::Block(BlockKind::Table(super::Table {
                    columns,
                    options: self.options(args).map_err(|what| refuse(&what))?,
                    rows,
                }))
            }
            Entry::Note
            | Entry::NoteIn(_)
            | Entry::NoteTier(_)
            | Entry::TierNote
            | Entry::StreamNote => {
                // `#הערה`, its tier and stream spellings, and `#הערה_בדרגה`:
                // one node, with the channel and tier each spelling fixes or
                // the call names.
                let mut channel: Option<String> = match spelled.entry {
                    Entry::NoteIn(name) => Some(name.to_string()),
                    _ => None,
                };
                let mut tier: Option<u32> = match spelled.entry {
                    Entry::NoteTier(tier) => Some(tier),
                    _ => None,
                };
                let body = match spelled.entry {
                    Entry::TierNote => {
                        if args.positional.len() != 2 {
                            return Err(refuse("a tiered note takes a tier and one […] body"));
                        }
                        tier = Some(
                            args.positional[0]
                                .cast::<ast::Int>()
                                .and_then(|n| u32::try_from(n.get()).ok())
                                .ok_or_else(|| refuse("its tier is not a whole number"))?,
                        );
                        let markup = markup_of(&args.positional[1])
                            .ok_or_else(|| refuse("its text is not one […] body"))?;
                        self.flow(&markup)
                    }
                    Entry::StreamNote => {
                        if args.positional.len() != 2 {
                            return Err(refuse(
                                "a stream note takes a channel name and one […] body",
                            ));
                        }
                        channel = Some(
                            string(&args.positional[0])
                                .ok_or_else(|| refuse("its channel is not a quoted name"))?,
                        );
                        let markup = markup_of(&args.positional[1])
                            .ok_or_else(|| refuse("its text is not one […] body"))?;
                        self.flow(&markup)
                    }
                    _ => {
                        let markup = match args.positional.as_slice() {
                            [one] if one.kind() == SyntaxKind::ContentBlock => markup_of(one),
                            _ => None,
                        }
                        .ok_or_else(|| refuse("its text is not one […] body"))?;
                        self.flow(&markup)
                    }
                };
                let region = self
                    .note_name(&mut args, vocab::REGION)
                    .map_err(|what| refuse(&what))?;
                let name = self
                    .note_name(&mut args, vocab::NAME)
                    .map_err(|what| refuse(&what))?;
                if matches!(spelled.entry, Entry::Note) {
                    channel = self
                        .note_name(&mut args, vocab::CHANNEL)
                        .map_err(|what| refuse(&what))?;
                }
                Lowered::Inline(Inline::Note(Note {
                    channel,
                    tier,
                    region,
                    name,
                    options: self.options(args).map_err(|what| refuse(&what))?,
                    body,
                }))
            }
            Entry::Contents => {
                if !args.positional.is_empty() {
                    return Err(refuse("its contents take settings only"));
                }
                Lowered::Block(BlockKind::Contents(Contents {
                    options: self.options(args).map_err(|what| refuse(&what))?,
                    bare: false,
                }))
            }
            Entry::TopicsIndex | Entry::SourcesIndex | Entry::PlacesIndex => {
                if !args.positional.is_empty() {
                    return Err(refuse("its list takes settings only"));
                }
                let kind = match spelled.entry {
                    Entry::TopicsIndex => IndexKind::Topics,
                    Entry::SourcesIndex => IndexKind::Sources,
                    _ => IndexKind::Places,
                };
                Lowered::Block(BlockKind::Index(Index {
                    kind,
                    options: self.options(args).map_err(|what| refuse(&what))?,
                }))
            }
            Entry::MarkList => {
                if args.positional.len() != 1 {
                    return Err(refuse("its class is one quoted name"));
                }
                let class = string(&args.positional[0])
                    .ok_or_else(|| refuse("its class is not a quoted name"))?;
                Lowered::Block(BlockKind::Index(Index {
                    kind: IndexKind::Marks(class.trim().to_string()),
                    options: self.options(args).map_err(|what| refuse(&what))?,
                }))
            }
            Entry::Channel => {
                let name = self.one_name(&args).map_err(&refuse)?;
                Lowered::Block(BlockKind::Channel(ChannelDecl {
                    name,
                    source: args.take_if(vocab::SOURCE, string),
                    placement: args.take_if(vocab::PLACEMENT, placement),
                    region: args.take_if(vocab::REGION, string),
                    height: args.take_if(vocab::HEIGHT, measure),
                    options: self.options(args).map_err(|what| refuse(&what))?,
                }))
            }
            Entry::Region => {
                let name = self.one_name(&args).map_err(&refuse)?;
                Lowered::Block(BlockKind::Region(RegionDecl {
                    name,
                    placement: args.take_if(vocab::PLACEMENT, placement),
                    height: args.take_if(vocab::HEIGHT, measure),
                    options: self.options(args).map_err(|what| refuse(&what))?,
                }))
            }
            Entry::ShowRegion => {
                let name = self.one_name(&args).map_err(&refuse)?;
                Lowered::Block(BlockKind::ShowRegion(ShowRegion {
                    name,
                    options: self.options(args).map_err(|what| refuse(&what))?,
                }))
            }
            Entry::Anchor | Entry::Reference => {
                let name = self.one_name(&args).map_err(&refuse)?;
                if !args.named.is_empty() {
                    return Err(refuse("it takes no settings"));
                }
                Lowered::Inline(if spelled.entry == Entry::Anchor {
                    Inline::Anchor(Anchor { name })
                } else {
                    Inline::Reference(Reference { name })
                })
            }
            Entry::ChunkAnchor => {
                let name = self.one_name(&args).map_err(&refuse)?;
                if !args.named.is_empty() {
                    return Err(refuse("it takes no settings"));
                }
                Lowered::Block(BlockKind::Anchor(Anchor { name }))
            }
            Entry::Parallel => {
                let mut other = None;
                let mut bodies = Vec::new();
                for node in &args.positional {
                    if let Some(name) = string(node) {
                        if other.is_some() || !bodies.is_empty() {
                            return Err(refuse("it names one document before its bodies"));
                        }
                        other = Some(name);
                    } else if node.kind() == SyntaxKind::ContentBlock {
                        let markup =
                            markup_of(node).ok_or_else(|| refuse("a body that is not markup"))?;
                        bodies.push(self.flow(&markup));
                    } else {
                        return Err(refuse(
                            "an argument that is neither a document name nor a body",
                        ));
                    }
                }
                if !bodies.is_empty() && bodies.len() != 2 {
                    return Err(refuse("a parallel text takes one document or two bodies"));
                }
                if other.is_none() && bodies.is_empty() {
                    return Err(refuse("it names no document and carries no two bodies"));
                }
                let layout = match args.take(vocab::LAYOUT) {
                    None => ParallelLayout::Pages,
                    Some(node) => string(&node)
                        .and_then(|s| ParallelLayout::read(&s))
                        .ok_or_else(|| refuse("its layout is not עמודים or טורים"))?,
                };
                let anchoring = match args.take(vocab::ANCHORING) {
                    None => ParallelAnchoring::Blocks,
                    Some(node) => string(&node)
                        .and_then(|s| ParallelAnchoring::read(&s))
                        .ok_or_else(|| refuse("its anchoring is not עוגנים or בלוקים"))?,
                };
                let (left, right) = if bodies.len() == 2 {
                    let mut it = bodies.into_iter();
                    (it.next(), it.next())
                } else {
                    (None, None)
                };
                // `פריסה` and `עיגון` are the whole of what a parallel text
                // takes; another setting is refused rather than stored and
                // dropped by every writer.
                let options = self.options(args).map_err(|what| refuse(&what))?;
                if !options.is_empty() {
                    return Err(refuse("it takes only its layout and its anchoring"));
                }
                Lowered::Block(BlockKind::Parallel(Parallel {
                    other,
                    layout,
                    anchoring,
                    left,
                    right,
                    options,
                }))
            }
            Entry::Image => {
                let asset = self.one_name(&args).map_err(&refuse)?;
                Lowered::Inline(Inline::Image(Image {
                    asset,
                    options: self.options(args).map_err(|what| refuse(&what))?,
                }))
            }
            Entry::Foreign(engine) => {
                if !args.named.is_empty() {
                    return Err(refuse("it takes no settings"));
                }
                let source = match args.positional.as_slice() {
                    [one] => foreign_source(one),
                    _ => None,
                }
                .ok_or_else(|| refuse("its source is not one string or raw block"))?;
                Lowered::Inline(Inline::Foreign(Foreign { engine, source }))
            }
            Entry::Call => {
                let mut positional = Vec::new();
                for node in &args.positional {
                    positional.push(
                        self.value(node)
                            .ok_or_else(|| refuse("an argument that is not a plain value"))?,
                    );
                }
                Lowered::Inline(Inline::Call(Call {
                    command: Command::Vocab(spelled.hebrew),
                    args: Some(super::Args {
                        positional,
                        named: self.options(args).map_err(|what| refuse(&what))?,
                    }),
                }))
            }
        };
        Ok(lowered)
    }

    /// A call's arguments, or what about them the model cannot hold.
    fn args<'a>(
        &self,
        call: &LinkedNode<'a>,
        parameter: impl Fn(&str) -> String,
    ) -> Result<Args<'a>, String> {
        let mut out = Args {
            setting_first: false,
            positional: Vec::new(),
            named: Vec::new(),
        };
        let Some(list) = call.children().find(|c| c.kind() == SyntaxKind::Args) else {
            return Ok(out);
        };
        for arg in list.children() {
            match arg.kind() {
                k if is_punctuation(k) => {}
                // Dropping it would lose something the writer wrote.
                SyntaxKind::LineComment | SyntaxKind::BlockComment => {
                    return Err("a comment among its arguments".to_string());
                }
                SyntaxKind::Spread => return Err("a spread argument".to_string()),
                SyntaxKind::Named => {
                    let mut parts = arg.children().filter(|c| !is_punctuation(c.kind()));
                    let (Some(name), Some(value), None) =
                        (parts.next(), parts.next(), parts.next())
                    else {
                        return Err("a setting that does not read as name: value".to_string());
                    };
                    let name = parameter(name.leaf_text());
                    if out.named.iter().any(|(n, _)| *n == name) {
                        return Err(format!("{name} is given twice"));
                    }
                    out.named.push((name, value));
                }
                _ => {
                    out.setting_first |= !out.named.is_empty();
                    out.positional.push(arg);
                }
            }
        }
        Ok(out)
    }

    /// The one `[…]` a mark or a heading takes, as a run of inline content.
    fn inline_body(&self, args: &Args) -> Result<Vec<Inline>, &'static str> {
        let markup = match args.positional.as_slice() {
            [one] if one.kind() == SyntaxKind::ContentBlock => markup_of(one),
            _ => None,
        }
        .ok_or("its text is not one […] body")?;
        inline_run(self.flow(&markup)).ok_or("its text is more than one run of prose")
    }

    /// One named argument that is a quoted name, read if it is there.
    fn note_name(&self, args: &mut Args, param: &str) -> Result<Option<String>, String> {
        match args.take(param) {
            None => Ok(None),
            Some(node) => string(&node)
                .map(Some)
                .ok_or_else(|| format!("{param} is not a quoted name")),
        }
    }

    /// The one quoted name a declaration, a reference or an image takes.
    ///
    /// Written first, which is where the model writes it: the engine's reserve
    /// reads a declaration's name as whatever stands before the first comma.
    fn one_name(&self, args: &Args) -> Result<String, &'static str> {
        if args.setting_first {
            return Err("its name is not written first");
        }
        match args.positional.as_slice() {
            [one] => string(one).ok_or("its name is not a quoted name"),
            _ => Err("it does not take exactly one name"),
        }
    }

    /// The cells one positional argument of `#טבלה(…)` stands for.
    ///
    /// A content block that holds nothing but cell calls is the bracket form
    /// writers type — `#טבלה(עמודות: 2)[#כותרת_תא[א] #תא[ב]]` — and each call
    /// is a cell of its own, as in the prelude's `_kd_all`. Any other content
    /// block is one plain cell.
    fn table_cells(&self, node: &LinkedNode) -> Option<Vec<Cell>> {
        if node.kind() != SyntaxKind::ContentBlock {
            return self.table_cell(node).map(|cell| vec![cell]);
        }
        let mut cells = Vec::new();
        let mut all_cells = true;
        let markup = node.children().find(|c| c.kind() == SyntaxKind::Markup)?;
        let children: Vec<LinkedNode> = markup.children().collect();
        let mut i = 0;
        while i < children.len() {
            let child = &children[i];
            i += 1;
            if child.kind().is_trivia() || child.kind() == SyntaxKind::Space {
                continue;
            }
            // In markup a call is a `#` token followed by the expression.
            let expr = if child.kind() == SyntaxKind::Hash {
                match children.get(i) {
                    Some(expr) => {
                        i += 1;
                        expr
                    }
                    None => {
                        all_cells = false;
                        break;
                    }
                }
            } else {
                child
            };
            if expr.kind() != SyntaxKind::FuncCall {
                all_cells = false;
                break;
            }
            match self.table_cell(expr) {
                Some(cell) => cells.push(cell),
                None => {
                    all_cells = false;
                    break;
                }
            }
        }
        if all_cells && !cells.is_empty() {
            return Some(cells);
        }
        self.table_cell(node).map(|cell| vec![cell])
    }

    /// One cell of a `#טבלה(…)` argument list: `תא[…]`, `כותרת_תא[…]`,
    /// `מיזוג(n, …)`, or a bare `[…]` content block.
    fn table_cell(&self, node: &LinkedNode) -> Option<Cell> {
        match node.kind() {
            SyntaxKind::ContentBlock => Some(Cell {
                header: false,
                span: 1,
                body: self.flow(&markup_of(node)?),
            }),
            SyntaxKind::FuncCall => {
                let callee = node.children().find(|c| !c.kind().is_trivia())?;
                if callee.kind() != SyntaxKind::Ident {
                    return None;
                }
                let spelled = vocab::spelled(callee.leaf_text())?;
                if self.rebound.holds(callee.leaf_text()) || self.rebound.holds(spelled.hebrew) {
                    return None;
                }
                let list = node.children().find(|c| c.kind() == SyntaxKind::Args)?;
                let parts: Vec<_> = list
                    .children()
                    .filter(|c| !is_punctuation(c.kind()))
                    .collect();
                let (header, span, body_node) = match spelled.hebrew {
                    vocab::CELL => (false, 1, single_cell_body(&parts)?),
                    vocab::HEAD_CELL => (true, 1, single_cell_body(&parts)?),
                    vocab::SPAN_CELL => {
                        let [number, body] = parts.as_slice() else {
                            return None;
                        };
                        let span = number.cast::<ast::Int>()?.get();
                        if span < 1 {
                            return None;
                        }
                        (false, usize::try_from(span).ok()?, body)
                    }
                    _ => return None,
                };
                if body_node.kind() != SyntaxKind::ContentBlock {
                    return None;
                }
                Some(Cell {
                    header,
                    span,
                    body: self.flow(&markup_of(body_node)?),
                })
            }
            _ => None,
        }
    }

    /// One entry of a list's argument list: an item, or a call that prints
    /// nothing of its own there.
    fn list_entry(&self, node: &LinkedNode) -> Option<ListEntry> {
        if let Some(item) = self.item(node) {
            return Some(ListEntry::Item(item));
        }
        self.in_code(node).map(ListEntry::Other)
    }

    /// A command written in code, as an argument: what it would be after a
    /// `#` in markup, if that is an inline node the model has a type for.
    fn in_code(&self, node: &LinkedNode) -> Option<Inline> {
        let inline = match node.kind() {
            SyntaxKind::FuncCall => match self.call(node) {
                Ok(Lowered::Inline(inline)) => inline,
                _ => return None,
            },
            SyntaxKind::Ident => match self.bare(node.leaf_text()) {
                Ok(Lowered::Inline(inline)) => inline,
                _ => return None,
            },
            _ => return None,
        };
        (!matches!(
            inline,
            Inline::Raw(_)
                | Inline::Text(_)
                | Inline::Space
                | Inline::Comment(_)
                | Inline::Quote { .. }
        ))
        .then_some(inline)
    }

    /// `פריט[…]`, inside a list's argument list.
    fn item(&self, node: &LinkedNode) -> Option<Flow> {
        if node.kind() != SyntaxKind::FuncCall {
            return None;
        }
        let callee = node.children().find(|c| !c.kind().is_trivia())?;
        if callee.kind() != SyntaxKind::Ident
            || !vocab::is_item(callee.leaf_text())
            || self.rebound.holds(callee.leaf_text())
            || self.rebound.holds(vocab::ITEM)
        {
            return None;
        }
        let list = node.children().find(|c| c.kind() == SyntaxKind::Args)?;
        let mut parts = list.children().filter(|c| !is_punctuation(c.kind()));
        let (Some(body), None) = (parts.next(), parts.next()) else {
            return None;
        };
        if body.kind() != SyntaxKind::ContentBlock {
            return None;
        }
        Some(self.flow(&markup_of(&body)?))
    }

    /// Whatever named arguments are left, as literal settings.
    fn options(&self, args: Args) -> Result<Vec<Opt>, String> {
        args.named
            .into_iter()
            .map(|(name, node)| {
                let value = self
                    .value(&node)
                    .ok_or_else(|| format!("{name} is not a plain value"))?;
                Ok(Opt { name, value })
            })
            .collect()
    }

    /// A colour, a stroke or an alignment, unless the document has bound one
    /// of the names it is written with.
    fn paint(&self, node: &LinkedNode) -> Option<Value> {
        let expr = node.cast::<ast::Expr>()?;
        let value = super::paint::value(expr)?;
        let own = super::paint::names(expr)
            .into_iter()
            .any(|name| self.rebound.holds(name));
        (!own).then_some(value)
    }

    /// A literal, or nothing for anything that has to be evaluated.
    fn value(&self, node: &LinkedNode) -> Option<Value> {
        if let Some(value) = self.paint(node) {
            return Some(value);
        }
        Some(match node.kind() {
            SyntaxKind::None => Value::None,
            SyntaxKind::Auto => Value::Auto,
            SyntaxKind::Bool => Value::Bool(node.cast::<ast::Bool>()?.get()),
            SyntaxKind::Int => Value::Int(node.cast::<ast::Int>()?.get()),
            SyntaxKind::Float => {
                Value::Float(Some(node.cast::<ast::Float>()?.get()).filter(|f| f.is_finite())?)
            }
            SyntaxKind::Numeric => Value::Measure(measure(node)?),
            SyntaxKind::Str => Value::Str(string(node)?),
            SyntaxKind::ContentBlock => Value::Content(self.flow(&markup_of(node)?)),
            SyntaxKind::FuncCall | SyntaxKind::Ident => {
                Value::Inline(Box::new(self.in_code(node)?))
            }
            SyntaxKind::Array => Value::List(
                node.children()
                    .filter(|c| !is_punctuation(c.kind()))
                    .map(|item| self.value(&item))
                    .collect::<Option<Vec<_>>>()?,
            ),
            SyntaxKind::Dict => {
                let mut pairs = Vec::new();
                for item in node.children().filter(|c| !is_punctuation(c.kind())) {
                    let mut parts = item.children().filter(|c| !is_punctuation(c.kind()));
                    let (Some(key), Some(value), None) = (parts.next(), parts.next(), parts.next())
                    else {
                        return None;
                    };
                    let key = match item.kind() {
                        SyntaxKind::Named => key.leaf_text().to_string(),
                        SyntaxKind::Keyed => string(&key)?,
                        _ => return None,
                    };
                    pairs.push((key, self.value(&value)?));
                }
                Value::Map(pairs)
            }
            _ => return None,
        })
    }
}

fn single_cell_body<'a>(parts: &'a [LinkedNode<'a>]) -> Option<&'a LinkedNode<'a>> {
    match parts {
        [one] if one.kind() == SyntaxKind::ContentBlock => Some(one),
        _ => None,
    }
}

/// An escape block's source: a string, a raw block, or a `[…]` holding only a
/// raw block. The text is what Typst itself would hand the command.
fn foreign_source(node: &LinkedNode) -> Option<String> {
    let raw_text = |n: &LinkedNode| {
        let raw = n.cast::<ast::Raw>()?;
        Some(
            raw.lines()
                .map(|l| l.get().to_string())
                .collect::<Vec<_>>()
                .join("\n"),
        )
    };
    match node.kind() {
        SyntaxKind::Str => string(node),
        SyntaxKind::Raw => raw_text(node),
        SyntaxKind::ContentBlock => {
            let markup = markup_of(node)?;
            // Space around the block is not source; a comment would be dropped.
            let mut parts = markup.children().filter(|c| c.kind() != SyntaxKind::Space);
            match (parts.next(), parts.next()) {
                (Some(one), None) if one.kind() == SyntaxKind::Raw => raw_text(&one),
                _ => None,
            }
        }
        _ => None,
    }
}

fn placement(node: &LinkedNode) -> Option<Placement> {
    Placement::read(&string(node)?)
}
