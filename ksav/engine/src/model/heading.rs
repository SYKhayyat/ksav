//! What a heading looks like, for the engines that print without the prelude
//! (#468).
//!
//! The prelude's `_hd_defaults` holds fifteen settings for each level;
//! `#הגדרות_כותרות`, `#הגדרות_כותרת1` to `9` and a heading's own arguments change
//! them. [`Headings`] follows a document through those calls and works each
//! heading's look out, so the TeX macros are given measurements rather than
//! rules: a size, two spaces, a colour. The heading's number, its line under
//! the text and its small capitals are part of its text, and the writers put
//! them there.

use std::collections::BTreeMap;
use std::str::FromStr;

use typst::model::NumberingPattern;
use typst::syntax::ast;

use super::paint;
use super::register::register;
use super::tex::{tex, Tex};
use super::{Align, Args, Call, Command, Measure, Opt, Unit, Value};
use crate::DocConfig;

/// The levels the prelude's ramp tells apart, and so the named heads the TeX
/// macros have. Deeper headings use `\ksavdeepheading`, which takes the level
/// itself, so this is how many built-in names exist rather than a ceiling.
pub(super) const LEVELS: usize = 6;

/// The levels `#הגדרות_כותרת1` … `9` name, and the width of the shipped ramps.
/// A settings call for a deeper level is still honoured: the tuple grows to it.
const SETTABLE: usize = 9;

/// Which TeX head command a heading is written with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Head {
    /// One of the six built-in names (`\section` … `\subsubparagraph`).
    Named(usize),
    /// A level deeper than the six names: `\ksavdeepheading{level}{…}`.
    Deep,
}

const ALL: &str = "הגדרות_כותרות";
const ONE: &str = "הגדרות_כותרת";
const FORCE: &str = "כפה";

/// The heading settings in force at one point of a document.
pub(super) struct Headings {
    knobs: BTreeMap<String, Value>,
    /// The body's type size, which an absolute length is measured against.
    size_pt: f64,
    /// Typst's heading counter.
    counter: Vec<u64>,
    /// The look each head was last written with.
    written: [Tex; LEVELS],
}

/// One heading's look. Lengths are multiples of the body's type size.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Look {
    size: f64,
    above: f64,
    below: f64,
    indent: f64,
    /// From the heading's baseline to the line under it.
    rule: Option<f64>,
    /// Hundredths of the heading's own size.
    tracking: f64,
    font: Option<String>,
    bold: bool,
    italic: bool,
    colour: Option<String>,
    align: Option<Align>,
    /// The number as it prints, `א.`.
    pub number: Option<String>,
    pub underline: bool,
    pub small_caps: bool,
}

impl Headings {
    pub fn new(setup: &DocConfig) -> Headings {
        let knobs = register("_hd_defaults")
            .into_iter()
            .flat_map(|d| d.items())
            .filter_map(|item| match item {
                ast::DictItem::Named(n) => {
                    Some((n.name().as_str().to_owned(), registered(n.expr())?))
                }
                _ => None,
            })
            .collect();
        Headings {
            knobs,
            size_pt: setup.size_pt,
            counter: Vec::new(),
            written: Default::default(),
        }
    }

    /// The names in a settings call that are no heading knob at all.
    ///
    /// Typst refuses one before any layout (`_cfg_validate`); the TeX writers
    /// read the settings off the call themselves, so without this they stored
    /// what they knew and left a misspelling ignored — an unchanged page with
    /// nothing said (#370, #5).
    pub fn unknown(&self, call: &Call) -> Vec<String> {
        call.args
            .as_ref()
            .map(|a| {
                a.named
                    .iter()
                    .filter(|o| o.name != FORCE && !self.knobs.contains_key(&o.name))
                    .map(|o| o.name.clone())
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Apply a settings call. `false` when it is not one.
    pub fn settle(&mut self, call: &Call) -> bool {
        let Some(level) = settings_call(&call.command) else {
            return false;
        };
        for opt in call.args.iter().flat_map(|a| &a.named) {
            if !reads(opt) {
                continue;
            }
            let value = match level {
                Some(n) if opt.name != FORCE => self.with_level(&opt.name, n, &opt.value),
                _ => opt.value.clone(),
            };
            self.knobs.insert(opt.name.clone(), value);
        }
        true
    }

    /// A knob's value with one level's entry replaced, as `_hd_set` does it.
    fn with_level(&self, name: &str, level: usize, value: &Value) -> Value {
        let mut each = match self.knobs.get(name) {
            Some(Value::List(each)) => each.clone(),
            Some(all) => vec![all.clone()],
            None => vec![Value::None],
        };
        let last = each.last().cloned().unwrap_or(Value::None);
        let width = SETTABLE.max(level);
        if each.len() < width {
            each.resize(width, last);
        }
        each[level - 1] = value.clone();
        Value::List(each)
    }

    /// The next heading's look. Steps the heading counter.
    pub fn next(&mut self, level: u32, own: &[Opt]) -> Look {
        let level = level.max(1) as usize;
        self.counter.resize(level.max(self.counter.len()), 0);
        self.counter[level - 1] += 1;
        self.counter.truncate(level);
        self.look(level, own)
    }

    fn look(&self, level: usize, own: &[Opt]) -> Look {
        let forced = matches!(self.knobs.get(FORCE), Some(Value::Bool(true)));
        let pick = |name: &str| {
            let own = own
                .iter()
                .rev()
                .find(|o| !forced && o.name == name && reads(o))
                .map(|o| &o.value);
            entry(own.or_else(|| self.knobs.get(name))?, level)
        };
        let native = native_scale(level);
        // An em of a heading's setting is the size Typst's own heading rule
        // has already set.
        let of_body = |m: Measure, em: f64| match m.unit {
            Unit::Em => m.value * em,
            _ => points(m).unwrap_or(0.0) / self.size_pt,
        };
        let length = |name: &str| match pick(name) {
            Some(Value::Measure(m)) => Some(of_body(*m, native)),
            _ => None,
        };
        let on = |name: &str| matches!(pick(name), Some(Value::Bool(true)));
        let word = |name: &str| match pick(name) {
            Some(Value::Str(s)) => Some(s.as_str()),
            _ => None,
        };
        let size = length("גודל").unwrap_or(native);
        let deeper = level.saturating_sub(LEVELS) as f64;
        let indent = deeper * length("הזחה").unwrap_or(0.0);
        Look {
            size,
            above: length("ריווח_לפני").unwrap_or(native),
            below: length("ריווח_אחרי").unwrap_or(native),
            indent: length("הזחה_מרבית").map_or(indent, |cap| indent.min(cap)),
            // Typst puts the line a quarter em under the space its heading rule
            // leaves after a block, measured off its pages.
            rule: on("קו").then_some(0.25 * native + if level == 1 { 1.8 } else { 1.44 }),
            tracking: match pick("מרווח_אותיות") {
                Some(Value::Measure(m)) => 100.0 * of_body(*m, size) / size,
                _ => 0.0,
            },
            font: word("גופן").map(str::to_owned),
            bold: match pick("משקל") {
                Some(Value::Str(s)) => bold(s) == Some(true),
                Some(Value::Int(n)) => *n > 550,
                _ => true,
            },
            italic: word("סגנון").is_some_and(slanted),
            colour: match pick("צבע") {
                Some(Value::Colour(c)) if c.hex != "000000" => Some(c.hex.clone()),
                _ => None,
            },
            align: match pick("יישור") {
                Some(Value::Align(a)) => Some(*a),
                Some(Value::Str(s)) => side(s),
                _ => None,
            },
            number: word("מספור")
                .and_then(|s| NumberingPattern::from_str(s).ok())
                .and_then(|p| p.apply(None, &self.counter).ok())
                .map(|n| n.to_string()),
            underline: on("קו_תחתון"),
            small_caps: on("רברבתי"),
        }
    }

    /// The heads whose look is not the one they were last written with, by
    /// their level from 0, each with the look to write.
    pub fn changed(&mut self, text: fn(&str) -> Tex) -> Vec<(usize, Tex)> {
        let mut out = Vec::new();
        for i in 0..LEVELS {
            let keys = self.look(i + 1, &[]).keys(text);
            if keys != self.written[i] {
                self.written[i].clone_from(&keys);
                out.push((i, keys));
            }
        }
        out
    }

    /// The head a heading of this level is written with, and the look to write
    /// beside it when the head's own is another. A level past the six named
    /// heads is never flattened to the sixth: it gets `Head::Deep` and its own
    /// look, which carries its size, slant and indent.
    pub fn head(&self, level: u32, look: &Look, text: fn(&str) -> Tex) -> (Head, Option<Tex>) {
        let level = level.max(1) as usize;
        let keys = look.keys(text);
        if level <= LEVELS {
            let head = level - 1;
            (
                Head::Named(head),
                (keys != self.written[head]).then_some(keys),
            )
        } else {
            (Head::Deep, Some(keys))
        }
    }
}

impl Look {
    /// The look as `key={value},…`, as `\ksavheading` takes it. The size, the
    /// spaces and the weight are always written; anything else only when set.
    fn keys(&self, text: fn(&str) -> Tex) -> Tex {
        let mut out = tex![
            "גודל={",
            round(self.size),
            "},ריווח_לפני={",
            round(self.above),
            "},ריווח_אחרי={",
            round(self.below),
            "},משקל={",
            if self.bold { "bold" } else { "regular" },
            "}",
        ];
        let mut key = |name: &'static str, value: Tex| {
            out.push(&tex![",", name, "={", &value, "}"]);
        };
        if self.italic {
            key("סגנון", tex!["italic"]);
        }
        if let Some(font) = &self.font {
            key("גופן", text(font));
        }
        if let Some(colour) = &self.colour {
            key("צבע", text(colour));
        }
        if let Some(align) = self.align {
            key("יישור", text(align.name()));
        }
        if round(self.tracking) != 0.0 {
            key("מרווח_אותיות", tex![round(self.tracking)]);
        }
        if round(self.indent) != 0.0 {
            key("הזחה", tex![round(self.indent)]);
        }
        if let Some(gap) = self.rule {
            key("קו", tex![round(gap)]);
        }
        out
    }
}

/// Whether the TeX engines read this heading setting: a plain value of a kind
/// the setting takes, or a list of them, one for each level.
pub(super) fn reads(opt: &Opt) -> bool {
    let takes = |v: &Value| match (opt.name.as_str(), v) {
        (
            "גודל" | "ריווח_לפני" | "ריווח_אחרי" | "הזחה" | "הזחה_מרבית" | "מרווח_אותיות",
            Value::Measure(m),
        ) => m.unit == Unit::Em || points(*m).is_some(),
        ("הזחה_מרבית" | "גופן" | "יישור" | "מספור", Value::None) => true,
        ("משקל", Value::Int(_)) => true,
        ("משקל", Value::Str(s)) => bold(s).is_some(),
        ("סגנון", Value::Str(_)) => true,
        ("צבע", Value::Colour(_)) => true,
        ("גופן", Value::Str(_)) => true,
        ("יישור", Value::Align(_)) => true,
        ("יישור", Value::Str(s)) => side(s).is_some(),
        ("מספור", Value::Str(s)) => NumberingPattern::from_str(s).is_ok(),
        ("קו_תחתון" | "קו" | "רברבתי" | FORCE, Value::Bool(_)) => true,
        _ => false,
    };
    match &opt.value {
        Value::List(each) => opt.name != FORCE && !each.is_empty() && each.iter().all(takes),
        one => takes(one),
    }
}

/// Which headings a settings call is about: all of them, or one level.
/// Nothing for any other command.
#[allow(clippy::option_option)]
fn settings_call(command: &Command) -> Option<Option<usize>> {
    let Command::Vocab(name) = command else {
        return None;
    };
    is_settings(name).then(|| name.strip_prefix(ONE).and_then(|n| n.parse().ok()))
}

/// Whether a command of the vocabulary sets how headings look.
pub(super) fn is_settings(name: &str) -> bool {
    name == ALL
        || name
            .strip_prefix(ONE)
            .and_then(|n| n.parse::<usize>().ok())
            .is_some_and(|n| (1..=SETTABLE).contains(&n))
}

/// Whether a paragraph's call prints nothing, being a heading settings call
/// with arguments every one of which is a named setting.
pub(super) fn is_silent(call: &Call) -> bool {
    settings_call(&call.command).is_some()
        && call
            .args
            .as_ref()
            .is_none_or(|a: &Args| a.positional.is_empty())
}

/// A level's entry of a setting: a list has one for each level, and its last
/// for every deeper one.
fn entry(value: &Value, level: usize) -> Option<&Value> {
    match value {
        Value::List(each) => each.get(level - 1).or_else(|| each.last()),
        one => Some(one),
    }
}

/// A value of the prelude's register.
fn registered(expr: ast::Expr) -> Option<Value> {
    match expr {
        ast::Expr::None(_) => Some(Value::None),
        ast::Expr::Array(each) => each
            .items()
            .map(|item| match item {
                ast::ArrayItem::Pos(e) => registered(e),
                _ => None,
            })
            .collect::<Option<Vec<_>>>()
            .map(Value::List),
        _ => paint::plain(expr),
    }
}

/// The scale Typst's built-in heading rule sets a level in before any show rule
/// of Ksav's runs (`typst-library`, `HeadingElem`'s `ShowSet`).
/// A level's default type size and its spaces, in multiples of the body size.
/// Held to the page Typst prints by the writers' own tests (#361).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RampEntry {
    pub size: f64,
    pub above: f64,
    pub below: f64,
}

/// The default ramp: one entry per level from 1 to [`LEVELS`].
#[must_use]
pub fn ramp() -> Vec<RampEntry> {
    let headings = Headings::new(&DocConfig::default());
    (1..=LEVELS)
        .map(|level| {
            let look = headings.look(level, &[]);
            RampEntry {
                size: round(look.size),
                above: round(look.above),
                below: round(look.below),
            }
        })
        .collect()
}

fn native_scale(level: usize) -> f64 {
    match level {
        1 => 1.4,
        2 => 1.2,
        _ => 1.0,
    }
}

/// An absolute length in points; nothing for a relative one.
fn points(m: Measure) -> Option<f64> {
    Some(match m.unit {
        Unit::Pt => m.value,
        Unit::Mm => m.value * 72.0 / 25.4,
        Unit::Cm => m.value * 72.0 / 2.54,
        Unit::In => m.value * 72.0,
        _ => return None,
    })
}

/// Whether a weight Typst names is the bold face, of the two a family has.
fn bold(weight: &str) -> Option<bool> {
    match weight {
        "semibold" | "bold" | "extrabold" | "black" => Some(true),
        "thin" | "extralight" | "light" | "regular" | "medium" => Some(false),
        _ => None,
    }
}

/// Whether a style leans, by the names the prelude's `_ks_style` takes.
fn slanted(style: &str) -> bool {
    matches!(style, "italic" | "oblique" | "נטוי")
}

/// An alignment by the names the prelude's `_doc_align` takes.
fn side(name: &str) -> Option<Align> {
    match name {
        "ימין" | "right" => Some(Align::Right),
        "מרכז" | "אמצע" | "center" | "centre" => Some(Align::Center),
        "שמאל" | "left" => Some(Align::Left),
        _ => None,
    }
}

fn round(v: f64) -> f64 {
    (v * 1e4).round() / 1e4
}

/// Text with each run of lower case in `\ksavcaps`, which prints it as the
/// prelude's `_ks_smallcaps` does.
pub(super) fn small_caps(s: &str, text: fn(&str) -> Tex) -> Tex {
    let mut out = Tex::new();
    let mut rest = s;
    while let Some(first) = rest.chars().next() {
        let low = first.is_lowercase();
        let end = rest
            .find(|c: char| c.is_lowercase() != low)
            .unwrap_or(rest.len());
        let (run, after) = rest.split_at(end);
        if low {
            out.push(&tex!["\\ksavcaps{", text(run), "}"]);
        } else {
            out.push(&text(run));
        }
        rest = after;
    }
    out
}
