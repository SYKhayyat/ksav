//! The model, written as Typst.
//!
//! Every typed node is written from its fields — the command's Hebrew name,
//! its settings, its body — and never from the source it was read from. Only a
//! [`Raw`] is copied. So a body in English spelling, or with its settings in
//! another order, comes out as different text that Typst lays out to the same
//! pages; that is the property `tests/model.rs` checks.
//!
//! [`compile`] lays a model out by writing it and compiling what was written.
//!
//! # Typst is not the only reader
//!
//! The engine reads a body's text itself before Typst lays it out — the
//! page-foot reserve in `geometry`, the body bands in `bodystream` — and those
//! readers match text. [`measured_alike`] is what [`super::lower`] asks before
//! it hands a model back: a body they would read differently rewritten is not
//! rewritten.
//!
//! # Writing text back is the hard part
//!
//! [`Inline::Text`] holds characters as they print, so `*` is a star and not
//! the start of strong text. Written back unescaped it would be markup again,
//! and which characters are markup depends on where they stand: `=` only at
//! the start of a line, `(` only directly after a call. [`Writer::text`] is the
//! one place that knows, and the rule it follows is that lowering what it wrote
//! gives back the same node.

use std::collections::HashSet;

use super::vocab;
use super::{
    Block, BlockKind, Call, Define, Document, Flow, Gap, IndexKind, Inline, ListEntry, Measure, Opt,
    Raw,
    RawShape, Unit, Value,
};
use crate::assets::Assets;
use crate::escape;
use crate::{compile_parts, Compiled, Wants};

/// Lay a document out from its model.
///
/// The pages are the pages [`compile_parts`] makes of the body the model was
/// read from — as SVG and as PDF, byte for byte — which is what
/// `tests/model.rs` holds this to. `assets` are the bytes behind the names in
/// [`Document::assets`].
#[must_use]
pub fn compile(doc: &Document, assets: &Assets, wants: Wants) -> Compiled {
    let paired = super::parallel::apply_declaration(&doc.body, true);
    let flow = paired.as_ref().unwrap_or(&doc.body);
    compile_parts(&emit(flow), &doc.setup, assets, wants, &HashSet::new())
}

/// Write a body as Typst markup, for the prelude this engine compiles against.
#[must_use]
pub fn emit(flow: &Flow) -> String {
    let mut w = Writer {
        out: String::new(),
        fresh: true,
        after: After::Nothing,
        open_comment: false,
        open_line: false,
        code: false,
        delimiters: Vec::new(),
    };
    w.flow(flow);
    w.out
}

/// Does the engine read the same things off these two bodies?
///
/// Typst is not the only reader of a body. Before anything is laid out the
/// engine takes, off the text, how much of the page foot the notes will need
/// (`geometry`), which channels are bands beside the text (`bodystream`),
/// whether the writer opened `#מסמך` themselves (`lang::prelude`), and whether
/// the body is one it refuses outright (`shape`). Those readers match text —
/// a declaration's name is what stands before its first comma — so two bodies
/// that are one document to Typst can be two to them, and then they are two
/// sets of pages. [`super::lower`] asks this of what it is about to return.
#[must_use]
pub(crate) fn measured_alike(a: &str, b: &str) -> bool {
    use crate::lang::prelude::{inject_reserve_into_writer_masmer, inline_reserve_cm};
    if a == b {
        return true;
    }
    // The reserve is `min(fixed + share × sheet, 0.6 × sheet)`, so two that
    // agree on no sheet and on two sheets too tall to be capped agree on all.
    let reserve = |body: &str| {
        [None, Some(1.0e6), Some(2.0e6)]
            .map(|sheet| crate::geometry::auto_notes_region_cm_scan(body, sheet).to_bits())
    };
    let bands = |body: &str| match crate::bodystream::bands_in(body) {
        Ok(bands) => Ok(bands
            .iter()
            .map(|b| {
                (
                    b.name.clone(),
                    b.side,
                    b.share.map(f64::to_bits),
                    b.size_cm.to_bits(),
                )
            })
            .collect::<Vec<_>>()),
        Err(refused) => Err(refused
            .iter()
            .map(|d| d.message.clone())
            .collect::<Vec<_>>()),
    };
    let wrapper = |body: &str| {
        (
            inline_reserve_cm(body).map(f64::to_bits),
            inject_reserve_into_writer_masmer(body, "1cm") != body,
        )
    };
    reserve(a) == reserve(b)
        && bands(a) == bands(b)
        && wrapper(a) == wrapper(b)
        && crate::shape::refusal(a).is_some() == crate::shape::refusal(b).is_some()
}

/// What was written last, as far as the text after it has to care.
#[derive(Clone, Copy, PartialEq, Eq)]
enum After {
    Nothing,
    /// A call. `(`, `.` and `;` directly after one continue it.
    Call,
    /// A bare name, which a name character, `(`, `[`, `.` or `;` directly
    /// after it continues.
    Bare,
    /// Verbatim markup, which may end in anything.
    RawMarkup,
    /// A closing `*` or `_`, which a letter directly after it would make
    /// part of a word, and so not a delimiter.
    Delimiter,
}

struct Writer {
    out: String,
    /// At the start of a line of markup, where `=`, `-`, `+` and `1.` are markup.
    fresh: bool,
    after: After,
    /// A `//` comment is open and has to be ended by a line end.
    open_comment: bool,
    /// Line markup was written and nothing but comments and white space
    /// since. An item takes in the lines after it that start past its marker,
    /// and a comment does not start a line — what follows it does, at the
    /// column it is in. So white space here is written as a line end, which
    /// keeps what follows in column 0 and out of the item.
    open_line: bool,
    /// Writing in code, inside a list's argument list, where a call has no `#`.
    code: bool,
    /// The `*` and `_` open around what is being written. One inside its own
    /// kind would close it, so a mark there is written as its function.
    delimiters: Vec<char>,
}

impl Writer {
    fn push(&mut self, s: &str) {
        if s.is_empty() {
            return;
        }
        self.out.push_str(s);
        // Spaces do not end the start of a line: `  - x` is still a list item.
        if s.ends_with('\n') {
            self.fresh = true;
        } else if s.chars().any(|c| c != ' ') {
            self.fresh = false;
        }
    }

    fn gap(&mut self, gap: Gap, own_line: bool) {
        match gap {
            Gap::None => return,
            Gap::Space if own_line || self.open_comment || self.open_line => self.push("\n"),
            Gap::Space => self.push(" "),
            Gap::Break => self.push("\n\n"),
        }
        self.after = After::Nothing;
        self.open_comment = false;
    }

    fn flow(&mut self, flow: &Flow) {
        // A block that is not prose gets a line to itself wherever the writer
        // had only white space beside it. A line end and a space are the same
        // thing to Typst, and raw line markup means nothing anywhere else.
        let mut stood_alone = false;
        for (i, block) in flow.blocks.iter().enumerate() {
            let stands_alone = !matches!(block.kind, BlockKind::Paragraph(_));
            self.gap(block.gap, stands_alone || stood_alone);
            if stands_alone {
                self.open_line = false;
            }
            match &block.kind {
                BlockKind::Raw(Raw {
                    source,
                    shape: RawShape::Statement,
                    ..
                })
                | BlockKind::Define(Define { source, .. }) => {
                    // A statement is ended by a `;` or by its line, and its
                    // line end is the one line end that is not a space. So it
                    // is what goes between a statement and something standing
                    // directly against it, which may be markup that has to
                    // start a line.
                    let against = flow.blocks.get(i + 1).is_some_and(|b| b.gap == Gap::None);
                    self.push(source);
                    self.push(if against { "\n" } else { ";" });
                    self.after = After::Nothing;
                }
                BlockKind::Paragraph(inlines) => {
                    let line_follows = flow.blocks.get(i + 1).is_some_and(|next| {
                        next.gap == Gap::None
                            && matches!(&next.kind, BlockKind::Raw(raw) if raw.shape == RawShape::Line)
                    });
                    self.inlines(inlines, line_follows);
                }
                _ => self.block(block),
            }
            stood_alone = stands_alone;
        }
        self.gap(flow.tail, stood_alone);
    }

    /// `[`, a body, `]`.
    fn bracketed(&mut self, body: impl FnOnce(&mut Self)) {
        let code = std::mem::replace(&mut self.code, false);
        let delimiters = std::mem::take(&mut self.delimiters);
        self.push("[");
        self.fresh = true;
        self.after = After::Nothing;
        self.open_comment = false;
        self.open_line = false;
        body(self);
        if self.open_comment {
            self.push("\n");
            self.open_comment = false;
        }
        self.open_line = false;
        self.push("]");
        self.code = code;
        self.delimiters = delimiters;
    }

    fn block(&mut self, block: &Block) {
        match &block.kind {
            BlockKind::Paragraph(inlines) => self.inlines(inlines, false),
            BlockKind::Heading(h) => {
                let mut args = Vec::new();
                let name = match h.level {
                    1..=6 => format!("{}{}", vocab::HEADING, h.level),
                    level => {
                        args.push(format!("{}: {level}", vocab::LEVEL));
                        vocab::HEADING.to_string()
                    }
                };
                self.call(&name, args, &h.options, true);
                self.bracketed(|w| w.inlines(&h.body, false));
                self.after = After::Call;
            }
            BlockKind::Contents(c) => {
                if c.bare && c.options.is_empty() {
                    self.hash();
                    self.push("תוכן");
                    self.after = After::Bare;
                } else {
                    self.call("תוכן", Vec::new(), &c.options, false);
                }
            }
            BlockKind::Index(i) => {
                let mut args = Vec::new();
                let name = match &i.kind {
                    IndexKind::Topics => "מפתח_ענינים",
                    IndexKind::Sources => "מפתח_מקורות",
                    IndexKind::Places => "מראה_מקומות",
                    IndexKind::Marks(class) => {
                        args.push(escape::string_literal(class));
                        "רשימת_סימונים"
                    }
                };
                self.call(name, args, &i.options, false);
            }
            BlockKind::List(list) => {
                self.push("#");
                self.push(list.kind.command());
                self.push("(");
                let mut first = true;
                for opt in &list.options {
                    self.separator(&mut first);
                    self.option(opt);
                }
                for entry in &list.items {
                    self.separator(&mut first);
                    match entry {
                        ListEntry::Item(item) => {
                            self.push(vocab::ITEM);
                            self.bracketed(|w| w.flow(item));
                        }
                        // In code, where a call takes no `#`.
                        ListEntry::Other(inline) => self.in_code(inline),
                    }
                }
                self.push(")");
                self.after = After::Call;
            }
            BlockKind::Table(table) => {
                self.push("#");
                self.push(vocab::TABLE);
                self.push("(");
                self.push(vocab::COLUMNS);
                self.push(": ");
                self.push(&table.columns.to_string());
                for opt in &table.options {
                    self.push(", ");
                    self.option(opt);
                }
                for row in &table.rows {
                    for cell in row {
                        self.push(", ");
                        let name = if cell.span > 1 {
                            vocab::SPAN_CELL
                        } else if cell.header {
                            vocab::HEAD_CELL
                        } else {
                            vocab::CELL
                        };
                        self.push(name);
                        if cell.span > 1 {
                            self.push("(");
                            self.push(&cell.span.to_string());
                            self.push(", ");
                            self.bracketed(|w| w.flow(&cell.body));
                            self.push(")");
                        } else {
                            self.bracketed(|w| w.flow(&cell.body));
                        }
                    }
                }
                self.push(")");
                self.after = After::Call;
            }
            BlockKind::Channel(d) => {
                let mut args = vec![escape::string_literal(&d.name)];
                if let Some(source) = &d.source {
                    args.push(format!(
                        "{}: {}",
                        vocab::SOURCE,
                        escape::string_literal(source)
                    ));
                }
                if let Some(placement) = d.placement {
                    args.push(format!(
                        "{}: {}",
                        vocab::PLACEMENT,
                        escape::string_literal(placement.hebrew())
                    ));
                }
                if let Some(region) = &d.region {
                    args.push(format!(
                        "{}: {}",
                        vocab::REGION,
                        escape::string_literal(region)
                    ));
                }
                if let Some(height) = d.height {
                    args.push(format!("{}: {}", vocab::HEIGHT, measure(height)));
                }
                self.call("ערוץ", args, &d.options, false);
            }
            BlockKind::Region(d) => {
                let mut args = vec![escape::string_literal(&d.name)];
                if let Some(placement) = d.placement {
                    args.push(format!(
                        "{}: {}",
                        vocab::PLACEMENT,
                        escape::string_literal(placement.hebrew())
                    ));
                }
                if let Some(height) = d.height {
                    args.push(format!("{}: {}", vocab::HEIGHT, measure(height)));
                }
                self.call("אזור", args, &d.options, false);
            }
            BlockKind::ShowRegion(s) => {
                self.call(
                    "הצג_אזור",
                    vec![escape::string_literal(&s.name)],
                    &s.options,
                    false,
                );
            }
            BlockKind::Anchor(a) => {
                self.call("עוגן", vec![escape::string_literal(&a.name)], &[], false);
            }
            BlockKind::Parallel(p) => {
                let mut args = Vec::new();
                if let Some(other) = &p.other {
                    args.push(escape::string_literal(other));
                }
                args.push(format!(
                    "{}: {}",
                    vocab::LAYOUT,
                    escape::string_literal(p.layout.hebrew())
                ));
                args.push(format!(
                    "{}: {}",
                    vocab::ANCHORING,
                    escape::string_literal(p.anchoring.hebrew())
                ));
                self.call("מקביל", args, &p.options, false);
                if let (Some(left), Some(right)) = (&p.left, &p.right) {
                    self.bracketed(|w| w.flow(left));
                    self.bracketed(|w| w.flow(right));
                }
            }
            BlockKind::Raw(raw) => self.raw(raw),
            // Written where statements are, in `flow`.
            BlockKind::Define(d) => {
                self.push(&d.source);
                self.push(";");
                self.after = After::Nothing;
            }
        }
    }

    /// `line_follows`: line markup stands directly against the end of this
    /// run. It is line markup only at the start of a line, and comments are
    /// all that may come between: so the white space before the comments this
    /// run ends with is the line end.
    fn inlines(&mut self, inlines: &[Inline], line_follows: bool) {
        let ending = if line_follows {
            inlines
                .iter()
                .rposition(|inline| !matches!(inline, Inline::Comment(_) | Inline::Space))
                .map_or(0, |last| last + 1)
        } else {
            inlines.len()
        };
        for (i, inline) in inlines.iter().enumerate() {
            if !matches!(inline, Inline::Comment(_) | Inline::Space) {
                self.open_line = false;
            }
            match inline {
                Inline::Text(text) => {
                    let before_raw = matches!(
                        inlines.get(i + 1),
                        Some(Inline::Raw(Raw {
                            shape: RawShape::Inline,
                            ..
                        }))
                    );
                    self.text(text, before_raw);
                }
                Inline::Space => self.gap(Gap::Space, i >= ending),
                Inline::Quote { double } => {
                    self.push(if *double { "\"" } else { "'" });
                    self.after = After::Nothing;
                }
                Inline::Comment(comment) => {
                    // A comment does not end the start of a line: `/**/= א`
                    // is a heading.
                    let fresh = self.fresh;
                    self.push(&comment.source);
                    self.fresh = fresh;
                    self.open_comment = comment.line;
                    self.after = After::Nothing;
                }
                Inline::Marked(m) => match m.mark.delimiter() {
                    // A delimiter inside a word is a character of it, so
                    // next to a letter or a digit, on either side, the mark is
                    // written as its function: `*x*5` does not close.
                    Some(d)
                        if !self.code
                            && !self.delimiters.contains(&d)
                            && m.options.is_empty()
                            && !matches!(m.body.last(), None | Some(Inline::Raw(_)))
                            && !self.out.ends_with(char::is_alphanumeric)
                            && !matches!(
                                inlines.get(i + 1),
                                Some(Inline::Text(t)) if t.starts_with(char::is_alphanumeric)
                            )
                            && !matches!(self.after, After::Call | After::Bare) =>
                    {
                        let delimiter = d.to_string();
                        self.push(&delimiter);
                        self.after = After::Nothing;
                        self.delimiters.push(d);
                        self.inlines(&m.body, false);
                        self.delimiters.pop();
                        if self.open_comment {
                            self.push("\n");
                            self.open_comment = false;
                        }
                        self.push(&delimiter);
                        self.after = After::Delimiter;
                    }
                    _ => {
                        self.call(m.mark.command(), Vec::new(), &m.options, true);
                        self.bracketed(|w| w.inlines(&m.body, false));
                        self.after = After::Call;
                    }
                },
                Inline::Note(n) => {
                    let mut args = Vec::new();
                    // A bare tier (`#הערה_בדרגה(n)`) has no channel or region:
                    // it is written back as the tier command, which is what
                    // the tier aliases are definitions of.
                    let tiered = n.tier.is_some() && n.channel.is_none() && n.region.is_none();
                    let command = if tiered {
                        "הערה_בדרגה"
                    } else {
                        "הערה"
                    };
                    if let Some(tier) = n.tier.filter(|_| tiered) {
                        args.push(tier.to_string());
                    }
                    for (param, value) in [
                        (vocab::CHANNEL, &n.channel),
                        (vocab::REGION, &n.region),
                        (vocab::NAME, &n.name),
                    ] {
                        if let Some(value) = value {
                            args.push(format!("{param}: {}", escape::string_literal(value)));
                        }
                    }
                    self.call(command, args, &n.options, true);
                    self.bracketed(|w| w.flow(&n.body));
                    self.after = After::Call;
                }
                Inline::Anchor(a) => {
                    self.call("סמן", vec![escape::string_literal(&a.name)], &[], false);
                }
                Inline::Reference(r) => {
                    self.call("הפניה", vec![escape::string_literal(&r.name)], &[], false);
                }
                Inline::Image(image) => self.call(
                    "תמונה",
                    vec![escape::string_literal(&image.asset)],
                    &image.options,
                    false,
                ),
                Inline::Foreign(f) => self.call(
                    f.engine.command().unwrap_or_default(),
                    vec![escape::string_literal(&f.source)],
                    &[],
                    false,
                ),
                Inline::Call(c) => self.command(c),
                Inline::Raw(raw) => self.raw(raw),
            }
        }
    }

    /// `#name`, `#name(…)`, or `#name(…)[…][…]`: the arguments after the last
    /// one that is not content go in brackets after the parentheses, which is
    /// where a writer puts them, and the parentheses go when nothing is left
    /// in them.
    fn command(&mut self, c: &Call) {
        self.hash();
        self.push(c.command.name());
        let Some(args) = &c.args else {
            self.after = After::Bare;
            return;
        };
        let trailing = args
            .positional
            .iter()
            .rev()
            .take_while(|v| matches!(v, Value::Content(_)))
            .count();
        let inside = args.positional.len() - trailing;
        if inside > 0 || !args.named.is_empty() || trailing == 0 {
            self.push("(");
            let mut first = true;
            for value in &args.positional[..inside] {
                self.separator(&mut first);
                self.value(value);
            }
            for opt in &args.named {
                self.separator(&mut first);
                self.option(opt);
            }
            self.push(")");
        }
        for value in &args.positional[inside..] {
            self.value(value);
        }
        self.after = After::Call;
    }

    /// A command written in code, where it takes no `#`.
    fn in_code(&mut self, inline: &Inline) {
        let was = std::mem::replace(&mut self.code, true);
        self.inlines(std::slice::from_ref(inline), false);
        self.code = was;
    }

    /// The `#` that starts a call in markup.
    fn hash(&mut self) {
        if !self.code {
            self.push("#");
        }
    }

    fn raw(&mut self, raw: &Raw) {
        self.push(&raw.source);
        match raw.shape {
            // The `;` ends the expression whatever comes next, so nothing after
            // it can be read as its continuation.
            RawShape::Code | RawShape::Statement => {
                self.push(";");
                self.after = After::Nothing;
            }
            RawShape::Inline => self.after = After::RawMarkup,
            RawShape::Line => {
                self.after = After::Nothing;
                self.open_line = true;
            }
            RawShape::Whole => self.after = After::Nothing,
        }
    }

    fn separator(&mut self, first: &mut bool) {
        if !*first {
            self.push(", ");
        }
        *first = false;
    }

    /// `#name(written, …, option: value, …)`. A command that takes a `[…]`
    /// body is written without the parentheses when there is nothing in them.
    fn call(&mut self, name: &str, written: Vec<String>, options: &[Opt], body: bool) {
        self.hash();
        self.push(name);
        if !(body && written.is_empty() && options.is_empty()) {
            self.push("(");
            let mut first = true;
            for arg in &written {
                self.separator(&mut first);
                self.push(arg);
            }
            for opt in options {
                self.separator(&mut first);
                self.option(opt);
            }
            self.push(")");
        }
        self.after = After::Call;
    }

    fn option(&mut self, opt: &Opt) {
        self.push(&opt.name);
        self.push(": ");
        self.value(&opt.value);
    }

    fn value(&mut self, value: &Value) {
        match value {
            Value::None => self.push("none"),
            Value::Auto => self.push("auto"),
            Value::Bool(b) => self.push(if *b { "true" } else { "false" }),
            Value::Int(n) => self.push(&n.to_string()),
            Value::Float(f) => {
                // `2.0` prints as `2`, which Typst would read back as an
                // integer — a different type, not a different spelling.
                let mut s = f.to_string();
                if !s.contains(['.', 'e', 'E']) {
                    s.push_str(".0");
                }
                self.push(&s);
            }
            Value::Measure(m) => self.push(&measure(*m)),
            Value::Colour(c) => self.push(&c.source),
            Value::Stroke(width, c) => {
                self.push(&measure(*width));
                self.push(" + ");
                self.push(&c.source);
            }
            Value::Align(a) => self.push(a.name()),
            Value::Str(s) => self.push(&escape::string_literal(s)),
            Value::Content(flow) => self.bracketed(|w| w.flow(flow)),
            Value::Inline(inline) => self.in_code(inline),
            Value::List(items) => {
                self.push("(");
                let mut first = true;
                for item in items {
                    self.separator(&mut first);
                    self.value(item);
                }
                // `(x)` is `x` in parentheses; `(x,)` is a list of one.
                if items.len() == 1 {
                    self.push(",");
                }
                self.push(")");
            }
            Value::Map(pairs) => {
                if pairs.is_empty() {
                    self.push("(:)");
                    return;
                }
                self.push("(");
                let mut first = true;
                for (key, value) in pairs {
                    self.separator(&mut first);
                    self.push(&escape::string_literal(key));
                    self.push(": ");
                    self.value(value);
                }
                self.push(")");
            }
        }
    }

    /// Prose, escaped so that Typst reads back exactly these characters.
    ///
    /// `before_raw` is set when verbatim markup follows directly: its first
    /// character may join onto this text's last, so the last is escaped.
    fn text(&mut self, text: &str, before_raw: bool) {
        let chars: Vec<char> = text.chars().collect();
        let mut out = String::with_capacity(text.len() + 8);
        let fresh = self.fresh;
        // `12.` at the start of a line is a numbered item.
        let leading_digits = chars.iter().take_while(|c| c.is_ascii_digit()).count();
        for (i, &c) in chars.iter().enumerate() {
            let first = i == 0;
            let next = chars.get(i + 1).copied();
            let forced = (first && self.after == After::RawMarkup)
                || (before_raw && i + 1 == chars.len())
                || (first
                    && self.after == After::Bare
                    && (c.is_alphanumeric() || "_-([.;".contains(c)))
                || (first && self.after == After::Delimiter && c.is_alphanumeric());
            if forced || c.is_whitespace() || c.is_control() {
                out.push_str(&escaped(c));
                continue;
            }
            let escape = match c {
                c if escape::MARKUP.contains(&c) => true,
                // Past `escape::MARKUP`, which is for a title dropped into a
                // body: here a typed quote is its own node, so one inside text
                // is a literal one; and raw text, a hard space and a comment
                // must not be made out of characters that were only characters.
                '`' | '~' | '"' | '\'' | '/' => true,
                '(' | ';' => first && self.after == After::Call,
                '.' => {
                    (first && self.after == After::Call)
                        || (next == Some('.') && chars.get(i + 2) == Some(&'.'))
                        || (fresh && leading_digits > 0 && i == leading_digits)
                }
                // `-?` and `--` are shorthands anywhere; `-1` only where a
                // token starts, so `054-123` is the text it looks like, and
                // writing it `054\-123` is not the same PDF.
                '-' => {
                    (first && fresh)
                        || next.is_some_and(|n| n == '-' || n == '?')
                        || (next.is_some_and(char::is_numeric)
                            && (first || !chars[i - 1].is_alphanumeric()))
                }
                '=' | '+' => first && fresh,
                _ => false,
            };
            if escape {
                out.push('\\');
            }
            out.push(c);
        }
        self.push(&out);
        self.after = After::Nothing;
    }
}

/// One character as an escape Typst reads back as that character, whatever it
/// is. `\u` followed by `{` would open a Unicode escape, so a letter is never
/// escaped with a bare backslash.
fn escaped(c: char) -> String {
    if c.is_ascii_punctuation() {
        format!("\\{c}")
    } else {
        format!("\\u{{{:x}}}", c as u32)
    }
}

fn measure(m: Measure) -> String {
    let unit = match m.unit {
        Unit::Pt => "pt",
        Unit::Mm => "mm",
        Unit::Cm => "cm",
        Unit::In => "in",
        Unit::Em => "em",
        Unit::Percent => "%",
        Unit::Fraction => "fr",
        Unit::Deg => "deg",
        Unit::Rad => "rad",
    };
    format!("{}{unit}", m.value)
}
