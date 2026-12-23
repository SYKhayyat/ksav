//! What Typst's own parser says a document is made of.
//!
//! # Why this exists
//!
//! `app/src/spans.ts` is a hand-written scanner. It has to be: `proseMode` is a
//! CodeMirror `StateField` whose decorations are derived from `EditorState`
//! *synchronously*, and `insertionAt` has to decide whether to write a `#`
//! inside the same click handler that dispatches the edit. Neither can await an
//! engine round trip, and a compile is 14–30 ms for one page and 5.6 s at 170.
//!
//! But "the editor cannot ask the engine" was only ever true of the **compiler**.
//! `typst::syntax::Source::detached` parses with no world, no fonts, no assets
//! and no layout, and it is already a direct dependency used by `diagnostics.rs`
//! and `jump.rs`. So the scanner cannot be replaced at runtime — and it can be
//! **checked**, offline, against the only authority there is.
//!
//! That check is `tests/scan_oracle.rs`, and it is the only mechanism in this
//! repository that would have caught the `(` bug, because it does not depend on
//! anybody thinking to type a parenthesis. The bug: a bare `(` in markup opened
//! *code* in the scanner, so `(רש"י)` — the commonest construction in the
//! language — put the gershayim into a string literal, and the speculative heal
//! rewrote the writer's document around a bracket that was never opened.
//!
//! # What is compared, and what deliberately is not
//!
//! The tempting claim is "the two agree at every offset". They do not, and they
//! should not: `#הדגשה[…]` puts `הדגשה` in a Typst `Ident` under `Code`, while
//! the scanner records a *head* and stays in content — it has no reason to model
//! the callee as code and every reason not to. A per-offset assertion would
//! drown in disagreements that are correct.
//!
//! So the oracle compares the four things where both sides make the same claim
//! and disagreement is always a bug. See `tests/scan_oracle.rs` for the
//! assertions; this module supplies the Typst half:
//!
//!   - **Text.** Every character Typst lexed as markup `Text` is prose. The
//!     scanner saying `code` there is the `(` bug's exact signature.
//!   - **Strings.** A `Str` node is a string literal and nothing else is. This
//!     is checked in *both* directions, and the reverse direction — the scanner
//!     claiming a string Typst does not have — is what actually fired.
//!   - **Comments.** `//` and `/* */`, exactly, both directions.
//!   - **Content blocks.** Every `[…]` Typst calls a `ContentBlock` must be a
//!     group the scanner found. Not the converse: a bare `[` in markup is
//!     literal `Text` to Typst and a (harmless, still-content) group to the
//!     scanner.
//!
//! # Not a service
//!
//! The report that asked for this asked for a `parse` **service** as the
//! vehicle. There is no client for one. Every runtime caller of the scanner is
//! on a path that cannot await, the engine is tree-shaken out of the browser
//! build entirely, and a service in the registry that only a test dispatches
//! through is precisely the half-wired surface the rest of that report is about.
//! The function is public, the oracle calls it directly, and if a caller that
//! can await ever appears, `services.rs` is four lines away.

use typst::syntax::{Source, SyntaxKind, SyntaxNode};

/// Which of Typst's three worlds a byte sits in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Markup. Prose, `*strong*`, list markers — `"` is a character here.
    Content,
    /// Code. `"` opens a string literal, `(` opens an argument list or an array.
    Code,
    /// Math, inside `$…$`. The scanner has no notion of it and does not need
    /// one; the oracle skips these ranges rather than pretending they agree.
    Math,
}

/// One leaf token, with the mode it was lexed in.
#[derive(Debug, Clone)]
pub struct Leaf {
    pub kind: SyntaxKind,
    /// Byte offsets into the text that was parsed.
    pub from: usize,
    pub to: usize,
    pub mode: Mode,
}

/// A `[…]` group Typst parsed as a content block: the range **inside** the
/// brackets, matching what the scanner calls a content group.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ContentBlock {
    pub from: usize,
    pub to: usize,
}

/// One function call the parser saw: an identifier immediately followed by `(`
/// and/or `[…]`. A call is live code by construction — the parser only produces
/// one for actual call syntax — so nothing inside a comment or a string literal
/// can ever be one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Call {
    /// The callee identifier, exactly as written.
    pub name: String,
    /// The byte range of the parenthesized argument list's *contents*, if the
    /// call had one. `None` for a pure `#name[…]` call, and for an unbalanced
    /// `name(…` whose close paren the parser never saw.
    pub args: Option<(usize, usize)>,
    /// Whether the call was written as `#name`, i.e. preceded by a hash in
    /// markup. `false` for `#let x = name(…)` and other code-side calls.
    pub hash: bool,
}

/// Everything the oracle needs from one parse.
#[derive(Debug, Clone, Default)]
pub struct Partition {
    pub leaves: Vec<Leaf>,
    pub content_blocks: Vec<ContentBlock>,
    /// Every raw region, backticks included.
    ///
    /// A *node*, not a leaf, which is why `of_kind(SyntaxKind::Raw)` finds
    /// nothing: Typst wraps the delimiters and the text inside a `Raw` and only
    /// its children reach `leaves`. The oracle needs the whole span, because
    /// what it is comparing is the region in which nothing is a command.
    pub raws: Vec<ContentBlock>,
    /// Every call, in document order.
    pub calls: Vec<Call>,
}

/// The kinds that are markup's own children.
///
/// Read off `parser.rs`'s `markup_expr` rather than guessed: everything it eats
/// or wraps while the lexer is in markup mode. Anything else appearing under a
/// `Markup` node arrived through `embedded_code_expr`, which is to say after a
/// `#`, which is to say it is code.
///
/// `Hash` is here on purpose. The `#` itself belongs to the markup that hosts
/// it — the scanner agrees, because the frame a `#let` opens starts *at* the
/// hash and `ctxAt` treats a position at a frame's opener as outside it.
fn markup_native(kind: SyntaxKind) -> bool {
    use SyntaxKind::*;
    matches!(
        kind,
        Markup
            | Text
            | Space
            | Linebreak
            | Parbreak
            | Escape
            | Shorthand
            | SmartQuote
            | Strong
            | Emph
            | Raw
            | RawLang
            | RawDelim
            | RawTrimmed
            | Link
            | Label
            | Ref
            | RefMarker
            | Heading
            | HeadingMarker
            | ListItem
            | ListMarker
            | EnumItem
            | EnumMarker
            | TermItem
            | TermMarker
            | Equation
            | Hash
            | Shebang
            | Star
            | Underscore
            | LineComment
            | BlockComment
            | Error
            | End
    )
}

/// The mode a node establishes, given the mode it was reached in.
fn mode_of(kind: SyntaxKind, outer: Mode) -> Mode {
    match kind {
        // The three nodes that *are* a mode.
        SyntaxKind::Markup => Mode::Content,
        SyntaxKind::Code => Mode::Code,
        SyntaxKind::Math => Mode::Math,
        // A comment is lexed in whatever surrounds it and says nothing about
        // mode; classing it as code would make every `//` in prose a mismatch.
        SyntaxKind::LineComment | SyntaxKind::BlockComment => outer,
        // Anything under markup that markup does not itself produce got there
        // through `#`. `Math` mode is left alone: nothing below it is compared.
        _ if outer == Mode::Content && !markup_native(kind) => Mode::Code,
        _ => outer,
    }
}

/// Parse `text` and flatten it to leaves with modes, plus its content blocks.
///
/// Detached: no `FileId`, no world, no fonts. This is the parser alone, which
/// is the entire point — it is available in a test, in CI, and in principle
/// mid-keystroke, where a compile is not.
pub fn partition(text: &str) -> Partition {
    let source = Source::detached(text.to_string());
    let mut out = Partition::default();
    walk(source.root(), 0, Mode::Content, text, &mut out, None);
    out
}

/// Walk one node, returning the byte offset just past it in `text`.
///
/// The cursor is not `at + node.len()`. Typst's parse is lossy in one place —
/// a raw block trims a single space after its language tag and one before a
/// closing backtick, and the trimmed bytes appear in no leaf's text — so
/// summing `SyntaxNode::len()` drifts a byte per trim and every offset after
/// the first such raw block stops landing on a character boundary (fuzz seed
/// 168 panicked there). Each leaf is placed by finding its own text from the
/// cursor on, which keeps the leaves tiling the source exactly once. See
/// [`leaf_end`].
///
/// `args_paren` is handed to a `FuncCall`'s own `Args` child only: it is how a
/// call's parenthesized-argument range is brought back up to the call.
fn walk(
    node: &SyntaxNode,
    at: usize,
    outer: Mode,
    text: &str,
    out: &mut Partition,
    args_paren: Option<&mut Option<(usize, usize)>>,
) -> usize {
    let kind = node.kind();
    let mode = mode_of(kind, outer);
    if node.children().len() == 0 {
        let to = leaf_end(text, at, node.leaf_text(), node.len());
        out.leaves.push(Leaf {
            kind,
            from: at,
            to,
            mode,
        });
        return to;
    }
    let mut args_paren = args_paren;
    let mut open: Option<usize> = None;
    let mut name: Option<(usize, usize)> = None;
    let mut paren: Option<(usize, usize)> = None;
    let mut first: Option<(SyntaxKind, usize, usize)> = None;
    let mut last: Option<(SyntaxKind, usize, usize)> = None;
    let mut cursor = at;
    for child in node.children() {
        let ckind = child.kind();
        let from = cursor;
        let child_paren = if kind == SyntaxKind::FuncCall && ckind == SyntaxKind::Args {
            Some(&mut paren)
        } else {
            None
        };
        let to = walk(child, from, mode, text, out, child_paren);
        if kind == SyntaxKind::FuncCall && name.is_none() && ckind == SyntaxKind::Ident {
            name = Some((from, to));
        }
        // The parens are direct children of the `Args` node, which is itself a
        // child of the call — a nested tuple's parens are one level deeper and
        // cannot be mistaken for the call's own.
        if kind == SyntaxKind::Args {
            if let Some(slot) = args_paren.as_mut() {
                match ckind {
                    SyntaxKind::LeftParen => open = Some(to),
                    SyntaxKind::RightParen => {
                        if let Some(o) = open.take() {
                            if slot.is_none() {
                                **slot = Some((o, from));
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        if first.is_none() {
            first = Some((ckind, from, to));
        }
        last = Some((ckind, from, to));
        cursor = to;
    }
    let end = cursor;
    match kind {
        SyntaxKind::Raw => out.raws.push(ContentBlock { from: at, to: end }),
        SyntaxKind::ContentBlock => {
            // `[` and `]` are the first and last children; the group is what is
            // between them, which is the range `spans.ts` records.
            let from = match first {
                Some((SyntaxKind::LeftBracket, _, to)) => to,
                _ => at,
            };
            let to = match last {
                Some((SyntaxKind::RightBracket, from, _)) => from,
                _ => end,
            };
            out.content_blocks.push(ContentBlock { from, to });
        }
        SyntaxKind::FuncCall => {
            // Record the call the way the reserve reads one: the callee, the
            // contents of its parenthesized argument list (bounded by the
            // parser's own `LeftParen`/`RightParen` pair, so exact even when
            // the document is otherwise unbalanced), and whether it was written
            // `#name` in markup.
            if let Some((name_from, name_to)) = name {
                let hash = name_from > 0 && text.as_bytes().get(name_from - 1) == Some(&b'#');
                out.calls.push(Call {
                    name: text[name_from..name_to].to_string(),
                    args: paren,
                    hash,
                });
            }
        }
        _ => {}
    }
    end
}

/// Where a leaf's bytes end in `text`, starting at the cursor `at`.
///
/// The fast path — the source holds the leaf's text at the cursor — is the
/// rule; the slow path covers the one place the parser drops source bytes: the
/// single space a raw block trims after its language tag or before a closing
/// backtick. Those bytes belong to the leaf they were trimmed from, so skipping
/// them here keeps the leaves tiling the source exactly once, and the next
/// leaf starts where its own text starts.
///
/// The diagnostics layer's [`crate::diagnostics::Offsets`] places leaves by the
/// same rule: a Typst span has to land on the same source byte here and there.
pub(crate) fn leaf_end(text: &str, at: usize, want: &str, fallback: usize) -> usize {
    if want.is_empty() {
        return at;
    }
    let rest = &text[at..];
    if rest.starts_with(want) {
        return at + want.len();
    }
    let mut i = 0usize;
    let mut m = 0usize;
    while m < want.len() && i < rest.len() {
        let sc = rest[i..].chars().next().expect("i is a char boundary");
        let wc = want[m..].chars().next().expect("m is a char boundary");
        if sc == wc {
            i += sc.len_utf8();
            m += wc.len_utf8();
        } else if sc.is_whitespace() {
            i += sc.len_utf8();
        } else {
            break;
        }
    }
    if m == want.len() {
        return at + i;
    }
    // The tree's text was rewritten some other way: advance by the tree's own
    // byte length, rounded up to a character boundary so nothing after this
    // can slice a character in half.
    let mut end = (at + fallback).min(text.len());
    while end < text.len() && !text.is_char_boundary(end) {
        end += 1;
    }
    end.max(at)
}

impl Partition {
    /// Every leaf of one kind, in document order.
    pub fn of_kind(&self, kind: SyntaxKind) -> impl Iterator<Item = &Leaf> {
        self.leaves.iter().filter(move |l| l.kind == kind)
    }

    /// The comment ranges, both spellings, in document order.
    pub fn comments(&self) -> impl Iterator<Item = &Leaf> {
        self.leaves
            .iter()
            .filter(|l| matches!(l.kind, SyntaxKind::LineComment | SyntaxKind::BlockComment))
    }

    /// Whether any byte of `[from, to)` lies inside a `$…$`.
    ///
    /// The scanner has no math mode, so a range that is math to Typst is not a
    /// disagreement — it is a question the scanner was never asked.
    pub fn touches_math(&self, from: usize, to: usize) -> bool {
        self.leaves
            .iter()
            .any(|l| l.mode == Mode::Math && l.from < to && from < l.to)
    }
}

/// The facts a document's page-foot reserve is decided from, read off one parse.
///
/// This is the parser's answer where the reserve used to re-lex Typst by hand —
/// strings, comments, parens and identifiers, each with its own hand-written
/// scanner. The parser already lexes them all, so the reserve now asks it once
/// for what it needs and keeps only the arithmetic.
#[derive(Debug, Clone, Default)]
pub struct ApparatusShape {
    /// Every call, in document order.
    pub calls: Vec<Call>,
    /// Comment ranges (both spellings), byte offsets.
    pub comments: Vec<(usize, usize)>,
    /// String-literal ranges, byte offsets.
    pub strings: Vec<(usize, usize)>,
}

/// The apparatus facts of a body, from one `partition` pass.
pub fn apparatus_shape(body: &str) -> ApparatusShape {
    let p = partition(body);
    let comments = p.comments().map(|l| (l.from, l.to)).collect();
    let strings = p.of_kind(SyntaxKind::Str).map(|l| (l.from, l.to)).collect();
    ApparatusShape {
        calls: p.calls,
        comments,
        strings,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn modes(text: &str) -> Vec<(String, Mode)> {
        partition(text)
            .leaves
            .into_iter()
            .filter(|l| !text[l.from..l.to].trim().is_empty())
            .map(|l| (text[l.from..l.to].to_string(), l.mode))
            .collect()
    }

    fn mode_at(text: &str, byte: usize) -> Mode {
        partition(text)
            .leaves
            .into_iter()
            .find(|l| l.from <= byte && byte < l.to)
            .map(|l| l.mode)
            .expect("every byte is in some leaf")
    }

    #[test]
    fn prose_is_content_and_a_bare_paren_does_not_change_that() {
        // The bug this whole module exists for. `(` in markup is a character.
        let text = "דברי (רש\"י) כאן";
        for (i, _) in text.char_indices() {
            assert_eq!(
                mode_at(text, i),
                Mode::Content,
                "byte {i} of {text:?} is not content"
            );
        }
        // And there is no string literal anywhere in it.
        assert_eq!(partition(text).of_kind(SyntaxKind::Str).count(), 0);
    }

    #[test]
    fn a_paren_after_a_hash_call_is_code_and_the_body_inside_it_is_not() {
        let text = "#רשימה(פריט[דברי (רש\"י) כאן])";
        let p = partition(text);
        // The gershayim is still not a string.
        assert_eq!(p.of_kind(SyntaxKind::Str).count(), 0);
        // The argument list is code...
        let paren = text.find('(').expect("a paren");
        assert_eq!(mode_at(text, paren + 1), Mode::Code);
        // ...and the content block inside it is not.
        let word = text.find("דברי").expect("the words");
        assert_eq!(mode_at(text, word), Mode::Content);
    }

    #[test]
    fn a_string_in_an_argument_list_is_a_string() {
        let text = "#סימן(\"א\", [דיני תפילה])";
        let p = partition(text);
        let strs: Vec<_> = p.of_kind(SyntaxKind::Str).collect();
        assert_eq!(strs.len(), 1, "{:?}", p.leaves);
        assert_eq!(&text[strs[0].from..strs[0].to], "\"א\"");
        assert_eq!(strs[0].mode, Mode::Code);
    }

    #[test]
    fn a_let_statement_is_code_to_the_end_of_its_line_and_not_past_it() {
        let text = "#let x = 1\nטקסט";
        assert_eq!(mode_at(text, 5), Mode::Code); // inside `let`
        let prose = text.find("טקסט").expect("the prose");
        assert_eq!(mode_at(text, prose), Mode::Content);
    }

    #[test]
    fn a_content_block_is_reported_by_its_inside() {
        let text = "#הדגשה[אלף]";
        let p = partition(text);
        assert_eq!(p.content_blocks.len(), 1);
        let b = p.content_blocks[0];
        assert_eq!(&text[b.from..b.to], "אלף");
    }

    #[test]
    fn a_bare_bracket_in_prose_is_text_and_not_a_content_block() {
        // The one asymmetry the oracle is built around: `spans.ts` records this
        // as a group, Typst calls it `Text`, and both are right about the mode.
        let text = "אלף [בית] גימל";
        let p = partition(text);
        assert!(p.content_blocks.is_empty(), "{:?}", p.content_blocks);
        assert!(modes(text).iter().all(|(_, m)| *m == Mode::Content));
    }

    #[test]
    fn math_is_its_own_world_and_is_marked_as_such() {
        let text = "טקסט $x^2 + 1$ עוד";
        let dollar = text.find('$').expect("a dollar");
        assert_eq!(mode_at(text, dollar + 1), Mode::Math);
        assert!(partition(text).touches_math(dollar, dollar + 3));
        assert!(!partition(text).touches_math(0, 4));
    }

    #[test]
    fn a_comment_takes_the_mode_it_was_written_in() {
        let text = "טקסט // הערה\nעוד";
        let p = partition(text);
        let c: Vec<_> = p.comments().collect();
        assert_eq!(c.len(), 1);
        assert_eq!(&text[c[0].from..c[0].to], "// הערה");
        assert_eq!(c[0].mode, Mode::Content);
    }

    #[test]
    fn every_byte_is_covered_exactly_once() {
        // The walk carries its own cursor, so an off-by-one in `len()`
        // arithmetic would silently shift every offset after it.
        for text in [
            "#רשימה(\n  פריט[ראשון],\n  פריט[שני],\n)",
            "#כותרת1[פרק] גוף $a$ // סוף\n",
            "טקסט#הערה[הערה פנימית] המשך.",
            // A raw block whose language tag is followed by a space and a
            // newline: Typst trims the space and the trimmed byte is in no
            // leaf's text, so a walk that adds up `node.len()` shifts every
            // offset after it by one and slices a character in half (fuzz
            // seed 168).
            "#קונטקסט(```latex \n```) ואחר כך טקסט",
        ] {
            let p = partition(text);
            let mut at = 0;
            for l in &p.leaves {
                assert_eq!(l.from, at, "gap or overlap before {l:?} in {text:?}");
                at = l.to;
            }
            assert_eq!(at, text.len(), "leaves stop short in {text:?}");
        }
    }
}
