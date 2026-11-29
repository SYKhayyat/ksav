//! The model, written as Typst.
//!
//! Every typed node is written from its fields — the command's Hebrew name,
//! its settings, its body — and never from the source it was read from. Only a
//! [`Raw`] is copied. So a body in English spelling, or with its settings in
//! another order, comes out as different text that Typst lays out to the same
//! pages; that is the property `tests/model.rs` checks.
//!
//! # Writing text back is the hard part
//!
//! [`Inline::Text`] holds characters as they print, so `*` is a star and not
//! the start of strong text. Written back unescaped it would be markup again,
//! and which characters are markup depends on where they stand: `=` only at
//! the start of a line, `(` only directly after a call. [`Writer::text`] is the
//! one place that knows, and the rule it follows is that lowering what it wrote
//! gives back the same node.

use super::vocab;
use super::{Block, BlockKind, Flow, Gap, Inline, Measure, Opt, Raw, RawShape, Unit, Value};
use crate::escape;

/// Write a body as Typst markup, for the prelude this engine compiles against.
#[must_use]
pub fn emit(flow: &Flow) -> String {
    let mut w = Writer {
        out: String::new(),
        fresh: true,
        after: After::Nothing,
        open_comment: false,
    };
    w.flow(flow);
    w.out
}

/// What was written last, as far as the text after it has to care.
#[derive(Clone, Copy, PartialEq, Eq)]
enum After {
    Nothing,
    /// A call. `(`, `.` and `;` directly after one continue it.
    Call,
    /// Verbatim markup, which may end in anything.
    RawMarkup,
}

struct Writer {
    out: String,
    /// At the start of a line of markup, where `=`, `-`, `+` and `1.` are markup.
    fresh: bool,
    after: After,
    /// A `//` comment is open and has to be ended by a line end.
    open_comment: bool,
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
            Gap::Space if own_line || self.open_comment => self.push("\n"),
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
        for block in &flow.blocks {
            let stands_alone = !matches!(block.kind, BlockKind::Paragraph(_));
            self.gap(block.gap, stands_alone || stood_alone);
            self.block(block);
            stood_alone = stands_alone;
        }
        self.gap(flow.tail, stood_alone);
    }

    /// `[`, a body, `]`.
    fn bracketed(&mut self, body: impl FnOnce(&mut Self)) {
        self.push("[");
        self.fresh = true;
        self.after = After::Nothing;
        self.open_comment = false;
        body(self);
        if self.open_comment {
            self.push("\n");
            self.open_comment = false;
        }
        self.push("]");
    }

    fn block(&mut self, block: &Block) {
        match &block.kind {
            BlockKind::Paragraph(inlines) => self.inlines(inlines),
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
                self.bracketed(|w| w.inlines(&h.body));
                self.after = After::Call;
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
                for item in &list.items {
                    self.separator(&mut first);
                    self.push(vocab::ITEM);
                    self.bracketed(|w| w.flow(item));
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
            BlockKind::Raw(raw) => self.raw(raw),
        }
    }

    fn inlines(&mut self, inlines: &[Inline]) {
        for (i, inline) in inlines.iter().enumerate() {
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
                Inline::Space => self.gap(Gap::Space, false),
                Inline::Quote { double } => {
                    self.push(if *double { "\"" } else { "'" });
                    self.after = After::Nothing;
                }
                Inline::Comment(comment) => {
                    self.push(&comment.source);
                    self.open_comment = comment.line;
                    self.after = After::Nothing;
                }
                Inline::Marked(m) => {
                    self.call(m.mark.command(), Vec::new(), &m.options, true);
                    self.bracketed(|w| w.inlines(&m.body));
                    self.after = After::Call;
                }
                Inline::Note(n) => {
                    let mut args = Vec::new();
                    for (param, value) in [
                        (vocab::CHANNEL, &n.channel),
                        (vocab::REGION, &n.region),
                        (vocab::NAME, &n.name),
                    ] {
                        if let Some(value) = value {
                            args.push(format!("{param}: {}", escape::string_literal(value)));
                        }
                    }
                    self.call("הערה", args, &n.options, true);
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
                Inline::Raw(raw) => self.raw(raw),
            }
        }
    }

    fn raw(&mut self, raw: &Raw) {
        self.push(&raw.source);
        match raw.shape {
            // The `;` ends the expression whatever comes next, so nothing after
            // it can be read as its continuation.
            RawShape::Code => {
                self.push(";");
                self.after = After::Nothing;
            }
            RawShape::Inline => self.after = After::RawMarkup,
            RawShape::Line | RawShape::Unparsed => self.after = After::Nothing,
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
        self.push("#");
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
            Value::Str(s) => self.push(&escape::string_literal(s)),
            Value::Content(flow) => self.bracketed(|w| w.flow(flow)),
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
            let forced =
                (first && self.after == After::RawMarkup) || (before_raw && i + 1 == chars.len());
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
                '-' => {
                    (first && fresh) || next.is_some_and(|n| n == '-' || n == '?' || n.is_numeric())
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
