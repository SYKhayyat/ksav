//! A body, read into the model.
//!
//! The walk is over Typst's own parse of the body, because nothing else knows
//! where a call ends or what is a string. What it decides is only which of the
//! things Typst found the model has a typed node for.

use std::collections::HashSet;

use typst::syntax::ast;
use typst::syntax::{LinkedNode, SyntaxKind, SyntaxNode};

use super::vocab::{self, Entry, Spelled};
use super::{
    Anchor, Block, BlockKind, ChannelDecl, Comment, Flow, Gap, Heading, Image, Inline, List,
    Marked, Measure, Note, Opt, Placement, Raw, RawShape, RawWhy, Reference, RegionDecl,
    ShowRegion, Span, Unit, Value,
};

/// Read a body into the model. Total: any text at all comes back as a flow,
/// and a body Typst cannot parse comes back as one [`Raw`] holding all of it.
#[must_use]
pub fn lower(source: &str) -> Flow {
    let root = typst::syntax::parse(source);
    if root.diagnosis().errors {
        return Flow {
            blocks: vec![Block {
                gap: Gap::None,
                span: Span {
                    from: 0,
                    to: source.len(),
                },
                kind: BlockKind::Raw(Raw {
                    source: source.to_string(),
                    shape: RawShape::Unparsed,
                    why: RawWhy::Syntax,
                }),
            }],
            tail: Gap::None,
        };
    }
    let cx = Cx {
        source,
        rebound: Rebound::in_tree(&root),
    };
    cx.flow(&LinkedNode::new(&root))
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
}

fn span_of(node: &LinkedNode) -> Span {
    let range = node.range();
    Span {
        from: range.start,
        to: range.end,
    }
}

/// A value with any parentheses around it taken off: `(3cm)` is `3cm`.
fn bare<'a>(node: &LinkedNode<'a>) -> LinkedNode<'a> {
    let mut node = node.clone();
    while node.kind() == SyntaxKind::Parenthesized {
        let mut inner = node.children().filter(|c| !is_punctuation(c.kind()));
        match (inner.next(), inner.next()) {
            (Some(one), None) => node = one,
            _ => break,
        }
    }
    node
}

fn string(node: &LinkedNode) -> Option<String> {
    bare(node).cast::<ast::Str>().map(|s| s.get().to_string())
}

fn measure(node: &LinkedNode) -> Option<Measure> {
    let (value, unit) = bare(node).cast::<ast::Numeric>()?.get();
    Some(Measure {
        value,
        unit: match unit {
            ast::Unit::Pt => Unit::Pt,
            ast::Unit::Mm => Unit::Mm,
            ast::Unit::Cm => Unit::Cm,
            ast::Unit::In => Unit::In,
            ast::Unit::Em => Unit::Em,
            ast::Unit::Percent => Unit::Percent,
            ast::Unit::Fr => Unit::Fraction,
            ast::Unit::Deg => Unit::Deg,
            ast::Unit::Rad => Unit::Rad,
        },
    })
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
            let span = span_of(node);
            match node.kind() {
                SyntaxKind::Space => b.sep(Gap::Space),
                SyntaxKind::Parbreak => b.sep(Gap::Break),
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
                        to: expr.range().end,
                    };
                    i += 1;
                    // The `;` that ends an embedded expression is punctuation,
                    // not text, and is written back by the emitter where one is
                    // needed.
                    if let Some(semi) = children.get(i + 1) {
                        if semi.kind() == SyntaxKind::Semicolon {
                            whole.to = semi.range().end;
                            i += 1;
                        }
                    }
                    match self.code(expr, span.from) {
                        Lowered::Inline(inline) => b.inline(inline, whole),
                        Lowered::Block(kind) => b.block(kind, whole),
                    }
                }
                SyntaxKind::Heading
                | SyntaxKind::ListItem
                | SyntaxKind::EnumItem
                | SyntaxKind::TermItem
                | SyntaxKind::Shebang => b.block(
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
                ),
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
            source: self.source[hash..expr.range().end].to_string(),
            shape: RawShape::Code,
            why,
        };
        let statement =
            |what: &'static str| Lowered::Block(BlockKind::Raw(raw(RawWhy::Code(what))));
        let expression = |why: RawWhy| Lowered::Inline(Inline::Raw(raw(why)));
        match expr.kind() {
            SyntaxKind::FuncCall => self.call(expr).unwrap_or_else(expression),
            // A bare name: `#מעבר_עמוד`. A command, as far as the writer is
            // concerned, and not one the model types yet.
            SyntaxKind::Ident => expression(RawWhy::Command(expr.leaf_text().to_string())),
            SyntaxKind::LetBinding => statement("let"),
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

    /// A call, as a typed node — or the reason it cannot be one.
    fn call(&self, call: &LinkedNode) -> Result<Lowered, RawWhy> {
        let callee = call
            .children()
            .find(|c| !c.kind().is_trivia())
            .filter(|c| c.kind() == SyntaxKind::Ident)
            .ok_or(RawWhy::Code("call"))?;
        let written = callee.leaf_text().to_string();
        let spelled = vocab::spelled(&written).ok_or_else(|| RawWhy::Command(written.clone()))?;
        if self.rebound.holds(&written) || self.rebound.holds(spelled.hebrew) {
            return Err(RawWhy::Rebound(written));
        }
        let refuse = |what: &str| RawWhy::Argument {
            command: spelled.hebrew.to_string(),
            what: what.to_string(),
        };
        let mut args = self.args(call, &spelled).map_err(|what| refuse(&what))?;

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
                    (None, Some(node)) => bare(&node)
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
                        self.item(node)
                            .ok_or_else(|| refuse("an entry that is not an item"))?,
                    );
                }
                Lowered::Block(BlockKind::List(List {
                    kind,
                    options: self.options(args).map_err(|what| refuse(&what))?,
                    items,
                }))
            }
            Entry::Note => {
                let body = match args.positional.as_slice() {
                    [one] if one.kind() == SyntaxKind::ContentBlock => markup_of(one),
                    _ => None,
                }
                .map(|markup| self.flow(&markup))
                .ok_or_else(|| refuse("its text is not one […] body"))?;
                let mut name = |param: &str| match args.take(param) {
                    None => Ok(None),
                    Some(node) => string(&node)
                        .map(Some)
                        .ok_or_else(|| refuse(&format!("{param} is not a quoted name"))),
                };
                Lowered::Inline(Inline::Note(Note {
                    channel: name(vocab::CHANNEL)?,
                    region: name(vocab::REGION)?,
                    name: name(vocab::NAME)?,
                    options: self.options(args).map_err(|what| refuse(&what))?,
                    body,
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
            Entry::Image => {
                let asset = self.one_name(&args).map_err(&refuse)?;
                Lowered::Inline(Inline::Image(Image {
                    asset,
                    options: self.options(args).map_err(|what| refuse(&what))?,
                }))
            }
        };
        Ok(lowered)
    }

    /// A call's arguments, or what about them the model cannot hold.
    fn args<'a>(&self, call: &LinkedNode<'a>, spelled: &Spelled) -> Result<Args<'a>, String> {
        let mut out = Args {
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
                    let name = spelled.parameter(name.leaf_text());
                    if out.named.iter().any(|(n, _)| *n == name) {
                        return Err(format!("{name} is given twice"));
                    }
                    out.named.push((name, value));
                }
                _ => out.positional.push(arg),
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

    /// The one quoted name a declaration, a reference or an image takes.
    fn one_name(&self, args: &Args) -> Result<String, &'static str> {
        match args.positional.as_slice() {
            [one] => string(one).ok_or("its name is not a quoted name"),
            _ => Err("it does not take exactly one name"),
        }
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

    /// A literal, or nothing for anything that has to be evaluated.
    fn value(&self, node: &LinkedNode) -> Option<Value> {
        Some(match node.kind() {
            SyntaxKind::None => Value::None,
            SyntaxKind::Auto => Value::Auto,
            SyntaxKind::Bool => Value::Bool(node.cast::<ast::Bool>()?.get()),
            SyntaxKind::Int => Value::Int(node.cast::<ast::Int>()?.get()),
            SyntaxKind::Float => Value::Float(node.cast::<ast::Float>()?.get()),
            SyntaxKind::Numeric => Value::Measure(measure(node)?),
            SyntaxKind::Str => Value::Str(string(node)?),
            SyntaxKind::ContentBlock => Value::Content(self.flow(&markup_of(node)?)),
            SyntaxKind::Parenthesized => {
                let inner = bare(node);
                if inner.kind() == SyntaxKind::Parenthesized {
                    return None;
                }
                self.value(&inner)?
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

fn placement(node: &LinkedNode) -> Option<Placement> {
    Placement::read(&string(node)?)
}
