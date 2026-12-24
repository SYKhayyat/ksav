//! Text that is already TeX.
//!
//! Both TeX writers built their output with `write!` and `format!`, with
//! escaping as a convention each site was trusted to remember (#329). A
//! convention is not a property: `font` and `lang` joined `\ksavsetup` after the
//! convention was settled and neither was escaped (#322), and a channel's name
//! in a `%` comment was one line break from being live TeX.
//!
//! So the currency of a writer's output is [`Tex`]: text that has been through
//! one of the escapers here, or the writer's own `'static` string. [`Out`] has
//! no `fmt::Write` and takes nothing else, so `write!(out, …)` does not compile,
//! and a field of the document — a `String` or a borrowed `&str` — cannot reach
//! the output until a site has said which escaping it chose.
//!
//! # What each site has to name
//!
//! | the text is | the constructor |
//! |---|---|
//! | printed prose | [`Tex::latex`], [`Tex::context`] |
//! | inside a `%` comment | [`Tex::comment`] |
//! | a reference key | [`Tex::label`] |
//! | a name the package looks up as written — a command's, a setting's key | [`Tex::key`] |
//! | a file name Ksav made | [`Tex::file`] |
//! | a length | [`Tex::length`] |
//! | a number | a [`Piece`], or [`Tex::fixed`] |
//!
//! The document's own escape blocks (`#לטך`, `#קונטקסט`) are the one string
//! written as its author wrote it: that is what an escape block is for.

use std::fmt::{self, Write as _};

use super::{Measure, Unit};

/// Text already escaped for the TeX engine it is written to.
#[derive(Clone, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Tex(String);

impl Tex {
    /// Nothing yet.
    #[must_use]
    pub fn new() -> Tex {
        Tex(String::new())
    }

    /// Document text as LaTeX prints it: its specials escaped and the TeX
    /// ligatures (`--`, `` ` ``, `'`, `!``, `?``) broken.
    #[must_use]
    pub fn latex(s: &str) -> Tex {
        Tex(latex_escape(s, true))
    }

    /// An index key for `\index{…}`: the makeindex syntax's `"` quoting is
    /// left as makeindex reads it, while everything else is escaped as LaTeX
    /// text. Escaping the quote turns `!`, `@`, `|` and a literal `"` back
    /// into active index syntax.
    #[must_use]
    pub fn latex_index(s: &str) -> Tex {
        Tex(latex_escape(s, false))
    }

    /// Document text as ConTeXt prints it: its specials, `|` among them, as
    /// the letters ConTeXt names. Ligatures need nothing: the `ksav` font
    /// feature turns them off.
    #[must_use]
    pub fn context(s: &str) -> Tex {
        Tex(context_escape(s))
    }

    /// A value inside a `%` comment. A line break ends a comment and what
    /// follows it is live TeX, so every control character becomes a space
    /// (#329).
    #[must_use]
    pub fn comment(s: &str) -> Tex {
        Tex(s
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect())
    }

    /// A reference key: one answer for both TeX writers (#331). ConTeXt reads
    /// a prefix's `:`, a list's `,`, brackets and `|` in a reference, so those
    /// are replaced along with the TeX specials; a control character — a line
    /// break especially — is replaced too, since a key is one line. LaTeX takes
    /// the same key, so a document's anchor resolves to one name whichever
    /// engine printed it.
    #[must_use]
    pub fn label(name: &str) -> Tex {
        let mut key = String::from("ksav-");
        for c in name.chars() {
            key.push(
                if c.is_control()
                    || matches!(
                        c,
                        '{' | '}'
                            | '['
                            | ']'
                            | '\\'
                            | '#'
                            | '%'
                            | ','
                            | ':'
                            | '|'
                            | '$'
                            | '&'
                            | '~'
                            | '^'
                            | '_'
                    )
                {
                    '_'
                } else {
                    c
                },
            );
        }
        Tex(key)
    }

    /// A name Ksav makes for a file it hands TeX ([`super::latex::image_file`],
    /// [`super::latex::font_files`]): ASCII letters, digits, dash, dot, slash.
    #[must_use]
    pub fn file(name: &str) -> Tex {
        debug_assert!(plain_name(name), "{name:?} is not a plain name");
        Tex(name.to_owned())
    }

    /// A name the package looks up as written: a command's, a setting's key, a
    /// look's class. Written as it is when TeX can take it as a key
    /// ([`key_ok`]) — escaping a key would change the lookup — and escaped
    /// otherwise, so a name TeX cannot take is a bad key and not a command.
    #[must_use]
    pub fn key(name: &str, escape: fn(&str) -> Tex) -> Tex {
        if key_ok(name) {
            Tex(name.to_owned())
        } else {
            escape(name)
        }
    }

    /// A length as TeX writes it: Typst's `pt` is the PostScript point, TeX's
    /// `bp`; a share of the line is a share of `line`, the engine's own macro
    /// for it. A fraction or an angle has no length to be.
    #[must_use]
    pub fn length(m: Measure, line: &'static str) -> Option<Tex> {
        let v = m.value;
        if !v.is_finite() {
            return None;
        }
        Some(Tex(match m.unit {
            Unit::Pt => format!("{v}bp"),
            Unit::Mm => format!("{v}mm"),
            Unit::Cm => format!("{v}cm"),
            Unit::In => format!("{v}in"),
            Unit::Em => format!("{v}em"),
            Unit::Percent => format!("{}{line}", v / 100.0),
            Unit::Fraction | Unit::Deg | Unit::Rad => return None,
        }))
    }

    /// A number with `digits` after the point, as `{:.digits}` writes it.
    #[must_use]
    pub fn fixed(v: f64, digits: usize) -> Tex {
        Tex(format!("{:.digits$}", v))
    }

    /// A number in hexadecimal, four digits, as a font fallback's ranges are.
    #[must_use]
    pub fn hex(v: u32) -> Tex {
        Tex(format!("{v:04X}"))
    }

    /// Append text that is already TeX.
    pub fn push(&mut self, t: &Tex) {
        self.0.push_str(&t.0);
    }

    /// Append TeX this crate wrote itself: a macro name, punctuation.
    pub fn lit(&mut self, s: &'static str) {
        self.0.push_str(s);
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    #[must_use]
    pub fn into_string(self) -> String {
        self.0
    }
}

impl fmt::Display for Tex {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl PartialEq<&str> for Tex {
    fn eq(&self, other: &&str) -> bool {
        self.0 == *other
    }
}

impl PartialEq<str> for Tex {
    fn eq(&self, other: &str) -> bool {
        self.0 == other
    }
}

/// A writer's buffer: TeX, and nothing else.
///
/// There is no `fmt::Write` here, so `write!(out, …)` does not compile, and the
/// only string it takes without a [`Tex`] is a `'static` one — the writer's own
/// code, which cannot be a field of the document (#329).
#[derive(Default)]
pub struct Out(String);

impl Out {
    /// TeX this crate wrote itself: a macro name, an environment, a keyword.
    pub fn lit(&mut self, s: &'static str) {
        self.0.push_str(s);
    }

    /// Escaped text.
    pub fn put(&mut self, t: &Tex) {
        self.0.push_str(&t.0);
    }

    /// Append what another buffer holds.
    pub fn append(&mut self, other: Out) {
        self.0.push_str(&other.0);
    }

    /// TeX the document itself wrote — the body of a `#לטך` escape block —
    /// placed as its author wrote it, which is what an escape block is for.
    /// It is the one string in the output that is not escaped, and it is named
    /// so that a site which is not one reads as a mistake.
    pub fn own_tex(&mut self, source: &str) {
        self.0.push_str(source);
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.0.len()
    }

    /// The buffer without the newlines at either end.
    #[must_use]
    pub fn trimmed(self) -> Out {
        Out(self.0.trim_matches('\n').to_owned())
    }

    /// The buffer without white space at either end.
    #[must_use]
    pub fn trim(self) -> Out {
        Out(self.0.trim().to_owned())
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    #[must_use]
    pub fn into_string(self) -> String {
        self.0
    }
}

/// Whether a name is one TeX can take as a key — a font's family name, a
/// command's name — which is looked up by the characters as written, so it is
/// checked rather than escaped: no TeX special, bracket or control character.
#[must_use]
pub(super) fn key_ok(name: &str) -> bool {
    !name.contains([
        '\\', '{', '}', '%', '#', '[', ']', '$', '&', '^', '~', ',', ':', '|',
    ]) && !name.chars().any(char::is_control)
}

/// Whether a name is one Ksav makes for a file: not empty, not a dot name, and
/// ASCII letters, digits, dash and dot only.
#[must_use]
pub(super) fn plain_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
}

mod sealed {
    pub trait Sealed {}
}

/// What a [`Tex`] can be built from, one part at a time: text already escaped,
/// the writer's own `'static` string, and numbers. A borrowed string from the
/// document is none of these.
pub trait Piece: sealed::Sealed {
    fn put(self, out: &mut String);
}

impl sealed::Sealed for Tex {}
impl Piece for Tex {
    fn put(self, out: &mut String) {
        out.push_str(&self.0);
    }
}

impl sealed::Sealed for &Tex {}
impl Piece for &Tex {
    fn put(self, out: &mut String) {
        out.push_str(&self.0);
    }
}

impl sealed::Sealed for Out {}
impl Piece for Out {
    fn put(self, out: &mut String) {
        out.push_str(&self.0);
    }
}

impl sealed::Sealed for &Out {}
impl Piece for &Out {
    fn put(self, out: &mut String) {
        out.push_str(&self.0);
    }
}

impl sealed::Sealed for &'static str {}
impl Piece for &'static str {
    fn put(self, out: &mut String) {
        out.push_str(self);
    }
}

macro_rules! pieces {
    ($($t:ty),* $(,)?) => {$(
        impl sealed::Sealed for $t {}
        impl Piece for $t {
            fn put(self, out: &mut String) {
                let _ = write!(out, "{self}");
            }
        }
    )*};
}

pieces!(char, bool, f64, f32, i8, i16, i32, i64, i128, isize, u8, u16, u32, u64, u128, usize,);

/// Append one part to the TeX being built.
pub fn piece<T: Piece>(out: &mut Tex, part: T) {
    part.put(&mut out.0);
}

/// TeX from the writer's own literals and [`Tex`] values:
///
/// ```ignore
/// let name = latex::text(&decl.name);
/// let line = tex!["\\ksavchannel{", letter, "}{", name, "}"];
/// ```
///
/// A sketch of a writer site, not a doctest: the macro is private to the
/// model's writers, so it is exercised by the test in this module rather than
/// from outside the crate.
///
/// Every part is a [`Piece`] — a [`Tex`], a `'static` string, a number, a
/// `char` or a `bool` — so a document's field is a compile error until a site
/// escapes it. There is no format string to capture a bare variable in.
macro_rules! tex {
    ($($part:expr),* $(,)?) => {{
        let mut t = $crate::model::tex::Tex::new();
        $( $crate::model::tex::piece(&mut t, $part); )*
        t
    }};
}

pub(super) use tex;

/// Characters as LaTeX prints them (see [`Tex::latex`]). `quotes` is false for
/// an index key, whose `"` is makeindex's quoting and not printed text.
fn latex_escape(s: &str, quotes: bool) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev = None;
    for c in s.chars() {
        match c {
            c if c.is_control() => out.push(' '),
            '\\' => out.push_str("\\textbackslash{}"),
            '{' | '}' | '#' | '$' | '%' | '&' | '_' => {
                out.push('\\');
                out.push(c);
            }
            '~' => out.push_str("\\textasciitilde{}"),
            '^' => out.push_str("\\textasciicircum{}"),
            '\'' | '\u{201b}' => out.push_str("\\textquotesingle{}"),
            '`' => out.push_str("\\textasciigrave{}"),
            '"' if quotes => out.push_str("\\textquotedbl{}"),
            '"' => out.push('"'),
            '<' | '>' if prev == Some(c) => {
                out.push_str("{}");
                out.push(c);
            }
            '-' if prev == Some('-') => out.push_str("{}-"),
            '\u{a0}' => out.push('~'),
            // Symbols the text face lacks: set them from the math fonts rather
            // than leave a tofu box (photography2 had ∞ and ≈ as .notdef).
            '∞' => out.push_str("\\ensuremath{\\infty}"),
            '≈' => out.push_str("\\ensuremath{\\approx}"),
            // Babel already sets the direction; the font has no glyph for the
            // invisible marks Org editors leave at the start of a note (#355).
            '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' => {}
            _ => out.push(c),
        }
        prev = Some(c);
    }
    out
}

/// Characters as ConTeXt prints them (see [`Tex::context`]).
fn context_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            c if c.is_control() => out.push(' '),
            '\\' => out.push_str("\\letterbackslash{}"),
            '{' => out.push_str("\\letterleftbrace{}"),
            '}' => out.push_str("\\letterrightbrace{}"),
            '#' => out.push_str("\\letterhash{}"),
            '$' => out.push_str("\\letterdollar{}"),
            '%' => out.push_str("\\letterpercent{}"),
            '&' => out.push_str("\\letterampersand{}"),
            '_' => out.push_str("\\letterunderscore{}"),
            '~' => out.push_str("\\lettertilde{}"),
            '^' => out.push_str("\\letterhat{}"),
            '|' => out.push_str("\\letterbar{}"),
            '\u{a0}' => out.push('~'),
            // Direction is set by the environment; an invisible bidi mark would
            // print as a missing glyph in the bundled font (#355).
            '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' => {}
            _ => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A field of the document reaches a `Tex` only through a constructor that
    /// says what it is; a `'static` string and a number need none.
    #[test]
    fn a_tex_is_built_from_escaped_text_and_the_writers_own() {
        let name = String::from("a}b");
        assert_eq!(tex!["{", Tex::latex(&name), "}"].as_str(), "{a\\}b}");
        assert_eq!(
            tex!["n=", 2, ",x=", 'א', ",", true].as_str(),
            "n=2,x=א,true"
        );
    }

    #[test]
    fn a_comment_is_one_line() {
        assert_eq!(Tex::comment("a\nb\\input{x}").as_str(), "a b\\input{x}");
    }

    #[test]
    fn a_length_is_numbers_and_a_unit() {
        let m = Measure {
            value: 2.5,
            unit: Unit::Em,
        };
        assert_eq!(Tex::length(m, "\\linewidth").unwrap().as_str(), "2.5em");
        let half = Measure {
            value: 50.0,
            unit: Unit::Percent,
        };
        assert_eq!(Tex::length(half, "\\hsize").unwrap().as_str(), "0.5\\hsize");
    }
}
