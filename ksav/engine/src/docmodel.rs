//! The document questions whose answers used to live in the view (#442, #444).
//!
//! Each service here is one decision `app/src` made in TypeScript, answered by
//! the engine from the same lexical scan the rest of the core reads. Offsets in
//! and out are UTF-16, as in `scan.rs`, `words.rs` and `noteindex.rs`.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::scan::{scan_bytes, Context, Facts};
use crate::services::Reply;

// ---------------------------------------------------------------- offsets

fn utf16_to_byte(text: &str, at: usize) -> Option<usize> {
    if text.is_ascii() {
        return (at <= text.len()).then_some(at);
    }
    let mut seen = 0;
    for (byte, ch) in text.char_indices() {
        if seen == at {
            return Some(byte);
        }
        let next = seen + ch.len_utf16();
        if next > at {
            return None;
        }
        seen = next;
    }
    (seen == at).then_some(text.len())
}

fn byte_to_utf16(text: &str, byte: usize) -> usize {
    let mut at = byte.min(text.len());
    while at > 0 && !text.is_char_boundary(at) {
        at -= 1;
    }
    if text.is_ascii() {
        return at;
    }
    crate::work::add_offset_bytes(at);
    text[..at].chars().map(char::len_utf16).sum()
}

fn request(input: &str) -> Result<Value, Reply> {
    serde_json::from_str::<Value>(input)
        .map_err(|e| Reply::fail(format!("malformed document request: {e}")))
}

fn text_of<'a>(v: &'a Value, what: &str) -> Result<&'a str, Reply> {
    v.get("text")
        .and_then(Value::as_str)
        .ok_or_else(|| Reply::fail(format!("malformed {what} request: text must be a string")))
}

fn pos_of(v: &Value, text: &str, what: &str) -> Result<usize, Reply> {
    let raw = v
        .get("pos")
        .and_then(Value::as_u64)
        .ok_or_else(|| Reply::fail(format!("malformed {what} request: pos must be a number")))?
        as usize;
    utf16_to_byte(text, raw)
        .ok_or_else(|| Reply::fail(format!("{what}: offset {raw} is not a character boundary")))
}

// ---------------------------------------------------------------- the call tree

#[derive(Debug, Clone)]
struct Call {
    from: usize,
    to: usize,
    name: String,
    hash: bool,
    name_to: usize,
    args: Option<(usize, usize)>,
    bodies: Vec<(usize, usize)>,
}

fn skip_space_tab(text: &str, mut i: usize) -> usize {
    let bytes = text.as_bytes();
    while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
        i += 1;
    }
    i
}

fn calls(text: &str, facts: &Facts) -> Vec<Call> {
    let closes: HashMap<usize, usize> = facts.closes.iter().copied().collect();
    let mut out = Vec::new();
    for h in &facts.heads {
        let name = text[h.name_from..h.name_to].to_string();
        let mut at = skip_space_tab(text, h.name_to);
        let mut args = None;
        if text.as_bytes().get(at) == Some(&b'(') {
            if let Some(&close) = closes.get(&at) {
                args = Some((at + 1, close));
                at = skip_space_tab(text, close + 1);
            }
        }
        let mut bodies = Vec::new();
        while text.as_bytes().get(at) == Some(&b'[') {
            let Some(&close) = closes.get(&at) else { break };
            bodies.push((at + 1, close));
            at = skip_space_tab(text, close + 1);
        }
        let to = if let Some(&(_, b)) = bodies.last() {
            b + 1
        } else if let Some((_, close)) = args {
            close + 1
        } else {
            h.name_to
        };
        out.push(Call {
            from: h.from,
            to,
            name,
            hash: h.hash,
            name_to: h.name_to,
            args,
            bodies,
        });
    }
    out
}

fn lang_of(name: &str) -> &'static str {
    match name.chars().next() {
        Some(c) if c.is_ascii_alphabetic() => "en",
        _ => "he",
    }
}

fn ignored_ranges(text: &str, facts: &Facts) -> HashMap<usize, usize> {
    let mut ignored = HashMap::new();
    for r in &facts.comments {
        ignored.insert(r.from, r.to);
    }
    for r in &facts.raws {
        ignored.insert(r.from, r.to);
    }
    for r in &facts.strings {
        ignored.insert(r.from.saturating_sub(1), (r.to + 1).min(text.len()));
    }
    ignored
}

fn split_args_raw(text: &str, facts: &Facts, from: usize, to: usize) -> Vec<(usize, usize)> {
    crate::work::add_splitter(text.len());
    let ignored = ignored_ranges(text, facts);
    let closes: HashMap<usize, usize> = facts.closes.iter().copied().collect();
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut start = from;
    let mut depth: usize = 0;
    let mut i = from;
    while i < to {
        if let Some(&end) = ignored.get(&i) {
            i = end.min(to);
            continue;
        }
        if let Some(&close) = closes.get(&i) {
            if close < to {
                i = close + 1;
                continue;
            }
        }
        match bytes.get(i) {
            Some(b'[' | b'(' | b'{') => depth += 1,
            Some(b']' | b')' | b'}') => depth = depth.saturating_sub(1),
            Some(b',') if depth == 0 => {
                out.push((start, i));
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    out.push((start, to));
    out
}

fn split_args(text: &str, facts: &Facts, from: usize, to: usize) -> Vec<(usize, usize)> {
    split_args_raw(text, facts, from, to)
        .into_iter()
        .filter(|&(a, b)| !text[a..b].trim().is_empty())
        .collect()
}

// ---------------------------------------------------------------- direction

/// The name-character rule the other document services share.
pub(crate) fn is_name_start_char(c: char) -> bool {
    c.is_ascii_alphabetic() || ('\u{0590}'..='\u{05ff}').contains(&c) || c == '_'
}

pub(crate) fn is_name_char(c: char) -> bool {
    c.is_ascii_digit() || is_name_start_char(c)
}

/// The same answer from a scan the caller already has.
pub(crate) fn level_under_in(doc: &str, pos: usize, facts: &Facts) -> u32 {
    let cs = calls(doc, facts);
    let hs = headings(doc, facts, &cs);
    let here = hs.iter().rfind(|h| h.from <= pos);
    here.map_or(1, |h| h.level + 1)
}

fn is_letter(c: char) -> bool {
    c.is_alphabetic() || c == '_'
}

fn is_mark(c: char) -> bool {
    // What `\p{M}` was in the TypeScript this replaced: every combining mark.
    // The Hebrew block is `girsa-hebrew`'s answer, not written out again — a
    // hand-written copy of it gets the four punctuation marks that sit inside
    // the range wrong, and `marks.rs` there records that.
    girsa_hebrew::is_mark(c)
        || matches!(c as u32,
            0x0300..=0x036f | 0x0610..=0x061a | 0x064b..=0x065f |
            0x0670 | 0x06d6..=0x06dc | 0x06df..=0x06e4 | 0x06e7..=0x06e8 |
            0x06ea..=0x06ed | 0x20d0..=0x20f0 | 0xfe00..=0xfe0f | 0xfe20..=0xfe2f)
}

fn near_is_letter(c: char) -> bool {
    is_letter(c) || is_mark(c)
}

/// Which way the prose runs: more Hebrew letters than Latin ones is RTL.
///
/// The writer's letters are counted, not Ksav's own command names (#404): the
/// `#name` commands, a bare command name before `[`, and a named argument after
/// `(` or `,` are masked before the letters are counted.
///
/// **One rule, two services.** `direction` answers it here and `docformat::from_org`
/// writes it into the `format` service's `dir` field through this same function:
/// the two used to hold separate copies and disagreed on an English document
/// made mostly of structure (decision 2 of #442's view report).
pub(crate) fn mostly_hebrew(text: &str) -> bool {
    let mut chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut i = 0;
    // #name
    while i < n {
        if chars[i] == '#' && i + 1 < n && chars[i + 1].is_alphabetic() {
            let mut j = i + 2;
            while j < n && (chars[j].is_alphanumeric() || chars[j] == '_') {
                j += 1;
            }
            for c in chars.iter_mut().take(j).skip(i) {
                *c = ' ';
            }
            i = j;
            continue;
        }
        i += 1;
    }
    // bare name before [
    let mut i = 0;
    while i < n {
        let prev_ok = i == 0 || !near_is_letter(chars[i - 1]);
        if prev_ok && is_letter(chars[i]) {
            let mut j = i + 1;
            while j < n && (chars[j].is_alphanumeric() || chars[j] == '_') {
                j += 1;
            }
            if j < n && chars[j] == '[' {
                for c in chars.iter_mut().take(j).skip(i) {
                    *c = ' ';
                }
                i = j;
                continue;
            }
        }
        i += 1;
    }
    // named argument after ( or ,
    let mut i = 0;
    while i < n {
        let mut j = i;
        if chars[j] == '(' || chars[j] == ',' {
            j += 1;
            while j < n && chars[j].is_whitespace() {
                j += 1;
            }
            if j < n && is_letter(chars[j]) {
                let mut k = j + 1;
                while k < n && (chars[k].is_alphanumeric() || chars[k] == '_' || chars[k] == '-') {
                    k += 1;
                }
                let mut m = k;
                while m < n && chars[m].is_whitespace() {
                    m += 1;
                }
                if m < n && chars[m] == ':' {
                    for c in chars.iter_mut().take(k).skip(j) {
                        *c = ' ';
                    }
                    i = k;
                    continue;
                }
            }
        }
        i += 1;
    }
    let mut hebrew = 0usize;
    let mut latin = 0usize;
    for c in chars {
        let code = c as u32;
        if (0x0590..=0x05ff).contains(&code) {
            hebrew += 1;
        } else if c.is_ascii_alphabetic() {
            latin += 1;
        }
    }
    hebrew >= latin
}

/// `direction`: `{text}` → `{dir}`.
pub fn direction_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "direction") {
        Ok(t) => t,
        Err(r) => return r,
    };
    Reply::ok(json!({ "dir": if mostly_hebrew(text) { "rtl" } else { "ltr" } }))
}

// ---------------------------------------------------------------- the headings

const MAX_NAMED_LEVEL: u32 = 6;

#[derive(Debug, Clone)]
struct Heading {
    from: usize,
    to: usize,
    body_from: usize,
    body_to: usize,
    /// One past the command's name — where an argument list would start.
    name_to: usize,
    /// Inside the `(…)`, or none when the call has no argument list.
    args: Option<(usize, usize)>,
    level: u32,
    level_fixed: bool,
    name: String,
    lang: &'static str,
    /// The title groups: the first body, or the content arguments of a fixed head.
    title_groups: Vec<(usize, usize)>,
    /// Every body the call carries, so an unwrap keeps words written in a
    /// second body as well as the first.
    bodies: Vec<(usize, usize)>,
}

fn heading_kind(name: &str) -> Option<(Option<u32>, bool)> {
    match name {
        "סימן" | "siman" => Some((Some(1), true)),
        "כותרת1" | "h1" => Some((Some(1), false)),
        "כותרת2" | "h2" => Some((Some(2), false)),
        "כותרת3" | "h3" => Some((Some(3), false)),
        "כותרת4" | "h4" => Some((Some(4), false)),
        "כותרת5" | "h5" => Some((Some(5), false)),
        "כותרת6" | "h6" => Some((Some(6), false)),
        "כותרת" | "hlevel" => Some((None, false)),
        _ => None,
    }
}

fn title_heading_name(name: &str) -> bool {
    matches!(name, "שער" | "title" | "תת_שער" | "subtitle")
}

/// The value of a generic heading's `רמה:` / `level:` argument, as a span in
/// the document rather than only a number — changing a heading's level rewrites
/// this value and nothing else.
fn level_arg_span(text: &str, from: usize, to: usize) -> Option<(usize, usize)> {
    let s = &text[from..to];
    let mut at = 0usize;
    while at < s.len() {
        let after = at == 0 || s.as_bytes().get(at.wrapping_sub(1)) == Some(&b',');
        if after {
            let mut j = at;
            while j < s.len()
                && (s.as_bytes()[j] == b' ' || s.as_bytes()[j] == b'\t' || s.as_bytes()[j] == b'\n')
            {
                j += 1;
            }
            let rest = &s[j..];
            let key = if rest.starts_with("רמה") {
                Some("רמה".len())
            } else if rest.starts_with("level") {
                Some("level".len())
            } else {
                None
            };
            if let Some(k) = key {
                let mut m = j + k;
                while m < s.len() && s.as_bytes()[m].is_ascii_whitespace() {
                    m += 1;
                }
                if s.as_bytes().get(m) == Some(&b':') {
                    m += 1;
                    while m < s.len() && s.as_bytes()[m].is_ascii_whitespace() {
                        m += 1;
                    }
                    let start = m;
                    while m < s.len() && s.as_bytes()[m].is_ascii_digit() {
                        m += 1;
                    }
                    if m > start {
                        return Some((from + start, from + m));
                    }
                }
            }
        }
        at += s[at..].chars().next().map_or(1, char::len_utf8);
    }
    None
}

fn level_arg(text: &str, from: usize, to: usize) -> Option<u32> {
    let (a, b) = level_arg_span(text, from, to)?;
    text[a..b].parse::<u32>().ok()
}

fn headings(text: &str, facts: &Facts, calls: &[Call]) -> Vec<Heading> {
    let mut out = Vec::new();
    // Built once, on the first fixed-level heading: split_args made these maps
    // for every heading, which is quadratic on a sefer of simanim.
    let mut splitter: Option<crate::docnodes::ArgSplitter> = None;
    for c in calls {
        let Some((named, fixed)) = heading_kind(&c.name) else {
            continue;
        };
        let args = c.args;
        let level = match named {
            Some(l) => l,
            None => args
                .and_then(|(a, b)| level_arg(text, a, b))
                .map(|n| n.max(1))
                .unwrap_or(1),
        };
        let mut title_groups: Vec<(usize, usize)> = Vec::new();
        if fixed {
            if let Some((a, b)) = args {
                let sp =
                    splitter.get_or_insert_with(|| crate::docnodes::ArgSplitter::new(text, facts));
                for (ga, gb) in sp.split(text, a, b) {
                    let mut from = ga;
                    let mut to = gb;
                    while from < to && text[from..].chars().next().is_some_and(char::is_whitespace)
                    {
                        from += text[from..].chars().next().unwrap().len_utf8();
                    }
                    while to > from
                        && text[..to]
                            .chars()
                            .next_back()
                            .is_some_and(char::is_whitespace)
                    {
                        to -= text[..to].chars().next_back().unwrap().len_utf8();
                    }
                    if text.as_bytes().get(from) == Some(&b'[') && to > from + 1 {
                        title_groups.push((from + 1, to - 1));
                    }
                }
            }
            if title_groups.is_empty() && !c.bodies.is_empty() {
                title_groups = c.bodies.clone();
            }
        } else {
            title_groups = c.bodies.iter().take(1).copied().collect();
        }
        let body_from = title_groups.first().map_or(c.to, |&(f, _)| f);
        let body_to = title_groups.first().map_or(c.to, |&(_, t)| t);
        out.push(Heading {
            from: c.from,
            to: c.to,
            body_from,
            body_to,
            name_to: c.name_to,
            args,
            level,
            level_fixed: fixed,
            name: c.name.clone(),
            lang: lang_of(&c.name),
            title_groups,
            bodies: c.bodies.clone(),
        });
    }
    out
}

fn title_of(text: &str, c: &Call, heading: Option<&Heading>) -> String {
    let groups: Vec<(usize, usize)> = match heading {
        Some(h) => h.title_groups.clone(),
        None => c.bodies.clone(),
    };
    let joined = groups
        .iter()
        .map(|&(a, b)| &text[a..b])
        .collect::<Vec<_>>()
        .join(" ");
    let joined = joined.trim();
    if joined.is_empty() {
        text[c.from..c.to].trim().to_string()
    } else {
        joined.to_string()
    }
}

fn line_start(text: &str, pos: usize) -> usize {
    text[..pos].rfind('\n').map_or(0, |at| at + 1)
}

/// `outline`: `{text}` → `{rows: [{level, title, from, section}]}`.
pub fn outline_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "outline") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let u16s = crate::docnodes::Utf16Table::new(text);
    let facts = scan_bytes(text, false);
    let calls = calls(text, &facts);
    let hs = headings(text, &facts, &calls);
    let by_from: HashMap<usize, &Heading> = hs.iter().map(|h| (h.from, h)).collect();
    let mut rows = Vec::new();
    for c in &calls {
        // A heading is a heading wherever the writer put it. This used to skip
        // any call that did not start its line, so `שלום #כותרת1[א]` was listed
        // by Typst's own contents and missing from the outline pane here (#501).
        if let Some(h) = by_from.get(&c.from) {
            rows.push(json!({
                "level": h.level,
                "title": title_of(text, c, Some(h)),
                "from": u16s.at(line_start(text, c.from)),
                "section": true,
            }));
        } else if title_heading_name(&c.name) {
            rows.push(json!({
                "level": 0,
                "title": title_of(text, c, None),
                "from": u16s.at(line_start(text, c.from)),
                "section": false,
            }));
        }
    }
    Reply::ok(json!({ "rows": rows }))
}

// ---------------------------------------------------------------- the marks

const MARK_CLASSES: &[(&str, &str)] = &[
    ("ציון", "refmark"),
    ("גמרא", "gemara"),
    ("דיבור_המתחיל", "dh"),
    ("פסוק", "verse"),
    ("ציון_מקור", "sourceref"),
    ("ערך", "indexentry"),
    ("סימן", "siman"),
    ("מראה_מקום", "sourcenote"),
];

fn mark_class(name: &str) -> Option<&'static str> {
    MARK_CLASSES
        .iter()
        .find(|&&(he, en)| he == name || en == name)
        .map(|&(he, _)| he)
}

fn unquote_mark(raw: &str) -> String {
    if raw.len() >= 2 && raw.starts_with('"') && raw.ends_with('"') {
        let inner = &raw[1..raw.len() - 1];
        let mut out = String::new();
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                if let Some(next) = chars.next() {
                    out.push(next);
                }
            } else {
                out.push(c);
            }
        }
        out
    } else {
        raw.to_string()
    }
}

fn is_named_arg(raw: &str) -> bool {
    let mut chars = raw.chars().peekable();
    let Some(&first) = chars.peek() else {
        return false;
    };
    if !(first.is_alphabetic() || first.is_numeric() || first == '_') {
        return false;
    }
    while let Some(&c) = chars.peek() {
        if c.is_alphanumeric() || c == '_' {
            chars.next();
        } else {
            break;
        }
    }
    let rest: String = chars.collect();
    let rest = rest.trim_start();
    rest.starts_with(':')
}

fn own_words(text: &str, splitter: &crate::docnodes::ArgSplitter, c: &Call) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some((a, b)) = c.args {
        for (ga, gb) in splitter.split(text, a, b) {
            let raw = text[ga..gb].trim();
            if raw.is_empty() || is_named_arg(raw) {
                continue;
            }
            parts.push(unquote_mark(raw));
        }
    }
    for &(a, b) in &c.bodies {
        parts.push(text[a..b].to_string());
    }
    parts
        .join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// `marks`: `{text}` → `{marks: [{cls, command, from, to, text}]}`.
pub fn marks_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "marks") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let u16s = crate::docnodes::Utf16Table::new(text);
    let facts = scan_bytes(text, false);
    let calls = calls(text, &facts);
    let splitter = crate::docnodes::ArgSplitter::new(text, &facts);
    let mut marks = Vec::new();
    for c in &calls {
        if !c.hash {
            continue;
        }
        let Some(cls) = mark_class(&c.name) else {
            continue;
        };
        marks.push(json!({
            "cls": cls,
            "command": c.name,
            "from": u16s.at(c.from),
            "to": u16s.at(c.to),
            "text": own_words(text, &splitter, c),
        }));
    }
    Reply::ok(json!({ "marks": marks }))
}

// ---------------------------------------------------------------- the numbering

const HEBREW_VALUES: &[(char, u32)] = &[
    ('ת', 400),
    ('ש', 300),
    ('ר', 200),
    ('ק', 100),
    ('צ', 90),
    ('פ', 80),
    ('ע', 70),
    ('ס', 60),
    ('נ', 50),
    ('מ', 40),
    ('ל', 30),
    ('כ', 20),
    ('י', 10),
    ('ט', 9),
    ('ח', 8),
    ('ז', 7),
    ('ו', 6),
    ('ה', 5),
    ('ד', 4),
    ('ג', 3),
    ('ב', 2),
    ('א', 1),
];

fn value_of(c: char) -> Option<u32> {
    let base = match c {
        'ך' => 'כ',
        'ם' => 'מ',
        'ן' => 'נ',
        'ף' => 'פ',
        'ץ' => 'צ',
        other => other,
    };
    HEBREW_VALUES
        .iter()
        .find(|&&(l, _)| l == base)
        .map(|&(_, v)| v)
}

/// The Hebrew numeral for a number: the one implementation.
///
/// `edits` used to carry a second copy of this and of `gematria`, which is the
/// shape that lets a fix land in one and silently miss the other (#514).
pub(crate) fn hebrew_numeral(mut n: u32) -> String {
    if n < 1 {
        return String::new();
    }
    let mut out = String::new();
    for &(letter, value) in HEBREW_VALUES {
        if n == 15 {
            return out + "טו";
        }
        if n == 16 {
            return out + "טז";
        }
        while n >= value {
            out.push(letter);
            n -= value;
        }
    }
    out
}

pub(crate) fn gematria(numeral: &str) -> u32 {
    let mut total = 0u32;
    let mut letters = String::new();
    for c in numeral.chars() {
        if matches!(c, '׳' | '״' | '\'' | '"' | '־' | '-' | '.') || c.is_whitespace() {
            continue;
        }
        let Some(value) = value_of(c) else { return 0 };
        let base = match c {
            'ך' => 'כ',
            'ם' => 'מ',
            'ן' => 'נ',
            'ף' => 'פ',
            'ץ' => 'צ',
            other => other,
        };
        letters.push(base);
        total += value;
    }
    if !letters.is_empty() && hebrew_numeral(total) == letters {
        total
    } else {
        0
    }
}

/// How a Hebrew number carries its marks: none, a geresh after it, or the
/// gershayim **inside** it before the last letter (`י״א`, never `יא״`).
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Marks {
    Bare,
    Geresh,
    Gershayim,
}

/// The convention a written numeral uses. `א׳` is a single letter and looks the
/// same under both marked conventions; it is read as the trailing geresh, which
/// is what a series that keeps writing `ב׳`, `ג׳` does. A two-letter number with
/// its mark inside settles the question: `י״א` is gershayim, `יג׳` is geresh.
pub(crate) fn marks_of(numeral: &str) -> Marks {
    let s = numeral.trim();
    if s.contains('״') || s.contains('"') {
        Marks::Gershayim
    } else if s.ends_with('׳') || s.ends_with('\'') {
        Marks::Geresh
    } else {
        Marks::Bare
    }
}

/// `bare` with its marks put where the convention puts them.
pub(crate) fn with_marks(bare: &str, marks: Marks) -> String {
    let letters: Vec<char> = bare.chars().collect();
    match marks {
        Marks::Bare => bare.to_string(),
        Marks::Geresh => format!("{bare}׳"),
        Marks::Gershayim if letters.len() >= 2 => {
            let mut out: String = letters[..letters.len() - 1].iter().collect();
            out.push('״');
            out.push(letters[letters.len() - 1]);
            out
        }
        Marks::Gershayim => format!("{bare}׳"),
    }
}

#[derive(Clone)]
struct Series {
    names: &'static [&'static str],
    reset_by: &'static [&'static str],
}

const SERIES: &[Series] = &[
    Series {
        names: &["סימן", "siman"],
        reset_by: &[],
    },
    Series {
        names: &["סעיף", "seif"],
        reset_by: &["סימן", "siman"],
    },
];

fn restart_level(text: &str, _facts: &Facts, calls: &[Call]) -> Option<u32> {
    for c in calls {
        if c.name != "הגדרות_מספור" && c.name != "numbering_config" {
            continue;
        }
        let Some((a, b)) = c.args else { continue };
        let s = &text[a..b];
        for key in ["אפס_לפי", "restart_by"] {
            if let Some(at) = s.find(key) {
                let after = &s[at + key.len()..];
                let after = after.trim_start();
                let Some(rest) = after.strip_prefix(':') else {
                    continue;
                };
                let rest = rest.trim_start();
                let token: String = rest
                    .chars()
                    .take_while(|ch| ch.is_ascii_digit() || *ch == 'n' || *ch == 'o' || *ch == 'e')
                    .collect();
                if token == "none" {
                    return None;
                }
                let parsed: Result<u32, _> = token.parse();
                if let Ok(n) = parsed {
                    return Some(n);
                }
            }
        }
    }
    None
}

#[derive(Clone)]
struct Restart {
    at: usize,
    kind: &'static str,
}

/// Does this restart command name a series of its own? `#התחל_מספור(שם: "דעות")`
/// restarts only דעות; an empty argument list — or an explicit `none` — is the
/// unnamed restart, which governs every series including simanim.
fn names_another_series(text: &str, c: &Call) -> bool {
    let Some((a, b)) = c.args else { return false };
    let s = text[a..b].trim();
    if s.is_empty() {
        return false;
    }
    let value = s.split_once(':').map(|(_, v)| v.trim()).unwrap_or(s);
    !matches!(value, "" | "none")
}

fn restarts(
    text: &str,
    facts: &Facts,
    calls: &[Call],
    hs: &[Heading],
    series: &Series,
) -> Vec<Restart> {
    let level = restart_level(text, facts, calls);
    let mut out = Vec::new();
    for c in calls {
        if matches!(c.name.as_str(), "התחל_מספור" | "restart_numbering") {
            if names_another_series(text, c) {
                continue;
            }
            out.push(Restart {
                at: c.from,
                kind: "restart",
            });
        } else if matches!(c.name.as_str(), "המשך_מספור" | "continue_numbering") {
            out.push(Restart {
                at: c.from,
                kind: "continue",
            });
        }
    }
    if let Some(level) = level {
        for h in hs {
            if series.names.contains(&h.name.as_str()) {
                continue;
            }
            if h.level <= level {
                out.push(Restart {
                    at: h.from,
                    kind: "restart",
                });
            }
        }
    }
    out.sort_by_key(|r| r.at);
    out
}

struct NumberedRow {
    name: String,
    from: usize,
    to: usize,
    written: String,
    wanted: String,
}

fn sequence_rows(text: &str) -> Vec<NumberedRow> {
    let facts = scan_bytes(text, false);
    let calls = calls(text, &facts);
    let hs = headings(text, &facts, &calls);
    let mut nodes: Vec<&Call> = calls.iter().collect();
    nodes.sort_by_key(|c| c.from);
    let mut out: Vec<NumberedRow> = Vec::new();
    for series in SERIES {
        let marks = restarts(text, &facts, &calls, &hs, series);
        let mut mark = 0usize;
        let mut before = 0u32;
        let mut count = 0u32;
        let mut style = Marks::Bare;
        for c in &nodes {
            while mark < marks.len() && marks[mark].at <= c.from {
                if marks[mark].kind == "restart" {
                    before = count;
                    count = 0;
                    style = Marks::Bare;
                } else {
                    count = before;
                }
                mark += 1;
            }
            if series.reset_by.contains(&c.name.as_str()) {
                count = 0;
                style = Marks::Bare;
                continue;
            }
            if !series.names.contains(&c.name.as_str()) || c.bodies.is_empty() {
                continue;
            }
            let (bf, bt) = c.bodies[0];
            let written = &text[bf..bt];
            if gematria(written) == 0 {
                continue;
            }
            count += 1;
            let own = marks_of(written);
            if own != Marks::Bare {
                style = own;
            }
            let wanted = with_marks(
                &hebrew_numeral(count),
                if own == Marks::Bare { style } else { own },
            );
            out.push(NumberedRow {
                name: c.name.clone(),
                from: bf,
                to: bt,
                written: written.to_string(),
                wanted,
            });
        }
    }
    out.sort_by_key(|row| row.from);
    out
}

fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// The snippet a series command continues, from the last member before `pos`.
fn continue_series_numbering(text: &str, at: usize, snippet: &str) -> String {
    let trimmed = snippet.trim();
    let Some(rest) = trimmed.strip_prefix('#') else {
        return snippet.to_string();
    };
    let name: String = rest
        .chars()
        .take_while(|c| is_name_start_char(*c) || c.is_ascii_digit())
        .collect();
    let (reset_by, _): (&[&str], &str) = match name.as_str() {
        "סימן" | "siman" => (&[], "א׳"),
        "סעיף" | "seif" => (&["סימן", "siman"], "א"),
        _ => return snippet.to_string(),
    };
    let facts = scan_bytes(text, false);
    let calls = calls(text, &facts);
    let mut nodes: Vec<&Call> = calls.iter().filter(|c| c.from < at).collect();
    nodes.sort_by_key(|c| c.from);
    let mut from = 0usize;
    if !reset_by.is_empty() {
        for c in &nodes {
            if reset_by.contains(&c.name.as_str()) && c.from >= from {
                from = c.from;
            }
        }
    }
    let previous = nodes
        .iter()
        .rfind(|c| c.from >= from && c.name == name && !c.bodies.is_empty());
    let Some(previous) = previous else {
        return snippet.to_string();
    };
    let (bf, bt) = previous.bodies[0];
    let written = &text[bf..bt];
    let value = gematria(written);
    if value == 0 {
        return snippet.to_string();
    }
    let next = with_marks(&hebrew_numeral(value + 1), marks_of(written));
    // Only the first group, off the lexer — the brackets are the lexer's to
    // find (#304). The title is the writer's and the caret is in it.
    let sfacts = scan_bytes(snippet, false);
    let Some(group) = sfacts.content_groups.first() else {
        return snippet.to_string();
    };
    let mut out = String::new();
    out.push_str(&snippet[..group.from]);
    out.push_str(&next);
    out.push_str(&snippet[group.to..]);
    out
}

fn resequence_rows(text: &str, caret: Option<usize>) -> (String, usize, Option<usize>) {
    let mut wrong: Vec<NumberedRow> = sequence_rows(text)
        .into_iter()
        .filter(|r| r.written != r.wanted)
        .collect();
    if wrong.is_empty() {
        return (text.to_string(), 0, caret);
    }
    let changed = wrong.len();
    let moved = caret.map(|at| {
        let mut moved = at as i64;
        for r in &wrong {
            let r_to16 = byte_to_utf16(text, r.to);
            if r_to16 <= at {
                moved += utf16_len(&r.wanted) as i64 - utf16_len(&r.written) as i64;
            }
        }
        moved.max(0) as usize
    });
    wrong.sort_by_key(|r| std::cmp::Reverse(r.from));
    let mut out = text.to_string();
    for r in wrong {
        out.replace_range(r.from..r.to, &r.wanted);
    }
    (out, changed, moved)
}

/// `numbering`: `{text, op?}` with `op` `sequence` (the default), `continue`
/// (`{text, pos, snippet}` → `{snippet}`) or `resequence` (`{text, caret?}` →
/// `{text, changed, caret?}`).
pub fn numbering_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "numbering") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let op = v.get("op").and_then(Value::as_str).unwrap_or("sequence");
    let u16s = crate::docnodes::Utf16Table::new(text);
    match op {
        "sequence" => {
            let out: Vec<Value> = sequence_rows(text)
                .into_iter()
                .map(|row| {
                    json!({
                        "name": row.name,
                        "from": u16s.at(row.from),
                        "to": u16s.at(row.to),
                        "written": row.written,
                        "wanted": row.wanted,
                    })
                })
                .collect();
            Reply::ok(json!({ "sequence": out }))
        }
        "continue" => {
            let pos = match pos_of(&v, text, "numbering") {
                Ok(p) => p,
                Err(r) => return r,
            };
            let snippet = v.get("snippet").and_then(Value::as_str).unwrap_or("");
            Reply::ok(json!({ "snippet": continue_series_numbering(text, pos, snippet) }))
        }
        "resequence" => {
            let caret = match v.get("caret").and_then(Value::as_u64) {
                Some(raw) => {
                    if utf16_to_byte(text, raw as usize).is_none() {
                        return Reply::fail(format!(
                            "numbering: offset {raw} is not a character boundary"
                        ));
                    }
                    Some(raw as usize)
                }
                None => None,
            };
            let (next, changed, moved) = resequence_rows(text, caret);
            Reply::ok(json!({
                "text": next,
                "changed": changed,
                "caret": moved,
            }))
        }
        other => Reply::fail(format!("numbering: unknown operation {other}")),
    }
}

// ---------------------------------------------------------------- deferred notes

const REF_NAMES: &[&str] = &["הערה_בשם", "note_named"];
const DEF_NAMES: &[&str] = &["גוף_הערה", "note_body"];
const REGION_NAMES: &[&str] = &["גופי_הערות", "note_bodies"];

fn unquote_deferred(raw: &str) -> String {
    let s = raw.trim();
    if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
        return s[1..s.len() - 1].to_string();
    }
    if s.len() >= 2 && s.starts_with('[') && s.ends_with(']') {
        return s[1..s.len() - 1].trim().to_string();
    }
    s.to_string()
}

fn is_name_start(c: char) -> bool {
    c.is_ascii_alphabetic() || ('\u{0590}'..='\u{05ff}').contains(&c) || c == '_'
}

fn name_end(s: &str, start: usize) -> usize {
    let mut end = start;
    let mut chars = s[start..].char_indices().peekable();
    let Some(&(_, first)) = chars.peek() else {
        return start;
    };
    if !is_name_start(first) {
        return start;
    }
    while let Some(&(i, c)) = chars.peek() {
        if i == 0 || is_name_start(c) || c.is_ascii_digit() {
            end = start + i + c.len_utf8();
            chars.next();
        } else {
            break;
        }
    }
    end
}

fn arg_name(arg: &str) -> Option<&str> {
    let mut i = 0;
    while i < arg.len() && arg[i..].chars().next().is_some_and(char::is_whitespace) {
        i += arg[i..].chars().next().unwrap().len_utf8();
    }
    let e = name_end(arg, i);
    if e == i {
        return None;
    }
    let mut j = e;
    while j < arg.len() && arg[j..].chars().next().is_some_and(char::is_whitespace) {
        j += arg[j..].chars().next().unwrap().len_utf8();
    }
    if arg.as_bytes().get(j) == Some(&b':') {
        Some(&arg[i..e])
    } else {
        None
    }
}

pub(crate) struct Ref {
    pub(crate) name: String,
    pub(crate) from: usize,
    pub(crate) to: usize,
    pub(crate) name_from: usize,
    pub(crate) name_to: usize,
    pub(crate) kind: Option<String>,
    pub(crate) rest: String,
    pub(crate) lang: &'static str,
    pub(crate) hash: bool,
}

pub(crate) struct Def {
    pub(crate) name: String,
    pub(crate) from: usize,
    pub(crate) to: usize,
    pub(crate) name_from: usize,
    pub(crate) name_to: usize,
    pub(crate) body_from: usize,
    pub(crate) body_to: usize,
    pub(crate) lang: &'static str,
    pub(crate) hash: bool,
}

pub(crate) struct Deferred {
    pub(crate) refs: Vec<Ref>,
    pub(crate) defs: Vec<Def>,
    pub(crate) region: Option<(usize, usize, usize, usize)>,
}

/// The deferred marker and body calls of a text, as the editing service reads them.
pub(crate) fn deferred_of(text: &str) -> Deferred {
    let facts = scan_bytes(text, false);
    let cs = calls(text, &facts);
    deferred_scan(text, &facts, &cs)
}

fn deferred_scan(text: &str, facts: &Facts, calls: &[Call]) -> Deferred {
    let closes: HashMap<usize, usize> = facts.closes.iter().copied().collect();
    let mut refs = Vec::new();
    let mut defs = Vec::new();
    let mut region = None;

    for c in calls {
        if !REF_NAMES.contains(&c.name.as_str()) {
            continue;
        }
        let open = skip_space_tab(text, c.name_to);
        let ch = text.as_bytes().get(open).copied();
        let Some(&close) = closes.get(&open) else {
            continue;
        };
        let inner = &text[open + 1..close];
        if ch == Some(b'[') {
            refs.push(Ref {
                name: unquote_deferred(inner),
                from: c.from,
                to: close + 1,
                name_from: open + 1,
                name_to: close,
                kind: None,
                rest: String::new(),
                lang: lang_of(&c.name),
                hash: c.hash,
            });
            continue;
        }
        if ch != Some(b'(') {
            continue;
        }
        let inner_facts = scan_bytes(inner, false);
        let mut name_arg: Option<(String, usize)> = None;
        let mut kind: Option<String> = None;
        let mut rest: Vec<String> = Vec::new();
        for (ga, gb) in split_args_raw(inner, &inner_facts, 0, inner.len()) {
            let a = &inner[ga..gb];
            if a.trim().is_empty() {
                continue;
            }
            match arg_name(a) {
                Some("סוג") | Some("kind") => {
                    if let Some(colon) = a.find(':') {
                        kind = Some(a[colon + 1..].trim().to_string());
                    }
                }
                Some("שם") | Some("name") => {
                    if let Some(colon) = a.find(':') {
                        name_arg = Some((a[colon + 1..].to_string(), ga + colon + 1));
                    }
                }
                None if name_arg.is_none() => {
                    name_arg = Some((a.to_string(), ga));
                }
                _ => rest.push(a.trim().to_string()),
            }
        }
        let Some((raw_name, at)) = name_arg else {
            continue;
        };
        let lead = raw_name.len() - raw_name.trim_start().len();
        let bare = raw_name.trim();
        let name = unquote_deferred(bare);
        let name_from = open + 1 + at + lead;
        refs.push(Ref {
            name,
            from: c.from,
            to: close + 1,
            name_from,
            name_to: name_from + bare.len(),
            kind,
            rest: rest.join(", "),
            lang: lang_of(&c.name),
            hash: c.hash,
        });
    }

    for c in calls {
        if !DEF_NAMES.contains(&c.name.as_str()) {
            continue;
        }
        let open = skip_space_tab(text, c.name_to);
        let ch = text.as_bytes().get(open).copied();
        if ch != Some(b'(') && ch != Some(b'[') {
            continue;
        }
        let Some(&close) = closes.get(&open) else {
            continue;
        };
        let body_open = skip_space_tab(text, close + 1);
        if text.as_bytes().get(body_open) != Some(&b'[') {
            continue;
        }
        let Some(&body_close) = closes.get(&body_open) else {
            continue;
        };
        let raw = &text[open + 1..close];
        let lead = raw.len() - raw.trim_start().len();
        let bare = raw.trim();
        defs.push(Def {
            name: unquote_deferred(bare),
            from: c.from,
            to: body_close + 1,
            name_from: open + 1 + lead,
            name_to: open + 1 + lead + bare.len(),
            body_from: body_open + 1,
            body_to: body_close,
            lang: lang_of(&c.name),
            hash: c.hash,
        });
    }

    let regions: Vec<&Call> = calls
        .iter()
        .filter(|c| REGION_NAMES.contains(&c.name.as_str()))
        .collect();
    if let Some(c) = regions.last() {
        let open = skip_space_tab(text, c.name_to);
        if text.as_bytes().get(open) == Some(&b'[') {
            if let Some(&close) = closes.get(&open) {
                region = Some((c.from, close + 1, open + 1, close));
            }
        }
    }
    Deferred { refs, defs, region }
}

fn u16(text: &str, byte: usize) -> usize {
    byte_to_utf16(text, byte)
}

fn ref_json(u16s: &crate::docnodes::Utf16Table, r: &Ref) -> Value {
    json!({
        "name": r.name,
        "from": u16s.at(r.from),
        "to": u16s.at(r.to),
        "nameFrom": u16s.at(r.name_from),
        "nameTo": u16s.at(r.name_to),
        "kind": r.kind,
        "rest": r.rest,
        "lang": r.lang,
        "hash": r.hash,
    })
}

fn def_json(u16s: &crate::docnodes::Utf16Table, d: &Def) -> Value {
    json!({
        "name": d.name,
        "from": u16s.at(d.from),
        "to": u16s.at(d.to),
        "nameFrom": u16s.at(d.name_from),
        "nameTo": u16s.at(d.name_to),
        "bodyFrom": u16s.at(d.body_from),
        "bodyTo": u16s.at(d.body_to),
        "lang": d.lang,
        "hash": d.hash,
    })
}

/// `deferred`: `{text, op}` with `op` `jump`, `anchor`, `body` or `scan`.
pub fn deferred_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "deferred") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let op = v.get("op").and_then(Value::as_str).unwrap_or("scan");
    let u16s = crate::docnodes::Utf16Table::new(text);
    let facts = scan_bytes(text, false);
    let calls = calls(text, &facts);
    let d = deferred_scan(text, &facts, &calls);
    match op {
        "scan" => Reply::ok(json!({
            "refs": d.refs.iter().map(|r| ref_json(&u16s, r)).collect::<Vec<_>>(),
            "defs": d.defs.iter().map(|x| def_json(&u16s, x)).collect::<Vec<_>>(),
            "region": d.region.map(|(f, t, inf, int)| json!({
                "from": u16(text, f), "to": u16(text, t),
                "innerFrom": u16(text, inf), "innerTo": u16(text, int),
            })),
        })),
        "jump" => {
            let pos = match pos_of(&v, text, "deferred") {
                Ok(p) => p,
                Err(r) => return r,
            };
            let within = |from: usize, to: usize| pos >= from && pos <= to;
            let ref_hit = d
                .refs
                .iter()
                .filter(|r| within(r.from, r.to))
                .max_by_key(|r| r.from);
            if let Some(r) = ref_hit {
                let answer = match d.defs.iter().find(|x| x.name == r.name) {
                    Some(def) => {
                        json!({ "kind": "toBody", "pos": u16(text, def.body_from), "name": r.name })
                    }
                    None => {
                        json!({ "kind": "bodyMissing", "name": r.name, "ref": ref_json(&u16s, r) })
                    }
                };
                return Reply::ok(json!({ "jump": answer }));
            }
            let def_hit = d
                .defs
                .iter()
                .filter(|x| within(x.from, x.to))
                .max_by_key(|x| x.from);
            if let Some(def) = def_hit {
                let answer = match d.refs.iter().find(|r| r.name == def.name) {
                    Some(marker) => {
                        json!({ "kind": "toMarker", "pos": u16(text, marker.from), "name": def.name })
                    }
                    None => {
                        json!({ "kind": "markerMissing", "name": def.name, "def": def_json(&u16s, def) })
                    }
                };
                return Reply::ok(json!({ "jump": answer }));
            }
            Reply::ok(json!({ "jump": Value::Null }))
        }
        "anchor" => {
            let pos = match pos_of(&v, text, "deferred") {
                Ok(p) => p,
                Err(r) => return r,
            };
            let within = |from: usize, to: usize| pos >= from && pos <= to;
            let ref_hit = d
                .refs
                .iter()
                .filter(|r| within(r.from, r.to))
                .max_by_key(|r| r.from);
            let def_hit = d
                .defs
                .iter()
                .filter(|x| within(x.from, x.to))
                .max_by_key(|x| x.from);
            if let Some(def) = def_hit {
                if ref_hit.is_none() && pos >= def.body_from && pos <= def.body_to {
                    return Reply::ok(json!({ "anchor": Value::Null }));
                }
            }
            let target = if let Some(r) = ref_hit {
                d.defs.iter().find(|x| x.name == r.name)
            } else {
                def_hit
            };
            let answer = match target {
                Some(def) if def.body_to > def.body_from => json!(u16(text, def.body_from)),
                _ => Value::Null,
            };
            Reply::ok(json!({ "anchor": answer }))
        }
        "body" => {
            let name = v.get("name").and_then(Value::as_str).unwrap_or("");
            let answer = d
                .defs
                .iter()
                .find(|x| x.name == name)
                .map(|def| text[def.body_from..def.body_to].to_string());
            Reply::ok(json!({ "body": answer }))
        }
        other => Reply::fail(format!("deferred: unknown operation {other}")),
    }
}

// ---------------------------------------------------------------- tags

/// `tags`: `{text, pos, op}` with `op` `at-opener` or `containing`.
pub fn tags_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "tags") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let pos = match pos_of(&v, text, "tags") {
        Ok(p) => p,
        Err(r) => return r,
    };
    let op = v.get("op").and_then(Value::as_str).unwrap_or("containing");
    let facts = scan_bytes(text, false);
    let calls = calls(text, &facts);
    let doc_len = text.len();

    let tag_of = |frame: &crate::scan::Frame| -> Value {
        let frame_open = frame.open;
        let frame_close = frame.close;
        let mut owner: Option<&Call> = None;
        for c in &calls {
            if c.from <= frame_open && frame_open <= c.to {
                owner = Some(c);
            }
        }
        let from = owner.map_or(frame_open, |o| o.from);
        let to = owner.map_or(frame_close, |o| o.to.max(frame_close));
        json!({
            "body": { "from": u16(text, frame_open + 1), "to": u16(text, frame_close.min(doc_len)) },
            "whole": { "from": u16(text, from), "to": u16(text, to) },
            "name": &*frame.name,
            "frame": {
                "open": u16(text, frame.open),
                "close": u16(text, frame.close),
                "ctx": if matches!(frame.ctx, Context::Content) { "content" } else { "code" },
                "name": &*frame.name,
            },
            "closed": frame_close < doc_len,
        })
    };

    let answer = match op {
        "at-opener" => {
            let mut found = Value::Null;
            for frame in &facts.frames {
                if frame.open == pos && text.as_bytes().get(pos) == Some(&b'[') {
                    found = tag_of(frame);
                    break;
                }
            }
            found
        }
        "containing" => {
            let mut best: Option<(usize, Value)> = None;
            for frame in &facts.frames {
                if text.as_bytes().get(frame.open) != Some(&b'[') {
                    continue;
                }
                if !(frame.open < pos && pos <= frame.close) {
                    continue;
                }
                let width = frame.close.saturating_sub(frame.open);
                if best.as_ref().is_none_or(|(w, _)| width <= *w) {
                    best = Some((width, tag_of(frame)));
                }
            }
            best.map_or(Value::Null, |(_, tag)| tag)
        }
        other => return Reply::fail(format!("tags: unknown operation {other}")),
    };
    Reply::ok(json!({ "tag": answer }))
}

// ---------------------------------------------------------------- validity

/// `validity`: `{setup}` → `{valid, refusals[], spec_refusals[]}`.
pub fn validity_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let setup = v.get("setup").cloned().unwrap_or_else(|| json!({}));
    if !setup.is_object() {
        return Reply::fail("malformed validity request: setup must be an object");
    }
    let cfg = crate::DocConfig::from_json(&setup);
    let refusals = serde_json::to_value(&cfg.refusals).unwrap_or_else(|_| json!([]));
    let specs =
        serde_json::to_value(crate::config::spec_refusals_of(&cfg)).unwrap_or_else(|_| json!([]));
    let valid = refusals.as_array().is_some_and(Vec::is_empty)
        && specs.as_array().is_some_and(Vec::is_empty);
    Reply::ok(json!({ "valid": valid, "refusals": refusals, "spec_refusals": specs }))
}

// ---------------------------------------------------------------- brackets

#[derive(Clone)]
struct Delim {
    pos: usize,
    ch: u8,
    opener: bool,
    name: String,
    structural: bool,
}

fn delim(d: &crate::scan::Delimiter) -> Delim {
    Delim {
        pos: d.pos,
        ch: d.ch,
        opener: d.opener,
        name: d.name.to_string(),
        structural: d.structural,
    }
}

/// The delimiter lists for `text`, reusing the strict scan the caller already
/// paid for. Only a document whose strict pass needs recovery pays for the
/// second scan, and only the recovery pass's closers are taken from it.
fn merged_delims_from(
    text: &str,
    strict: &crate::scan::Facts,
) -> (Vec<Delim>, Vec<crate::scan::Range>) {
    if !strict.needs_recovery {
        return (
            strict.delims.iter().map(delim).collect(),
            strict.comments.clone(),
        );
    }
    let recovery = scan_bytes(text, true);
    let mut merged: Vec<Delim> = Vec::new();
    let openers: Vec<Delim> = strict
        .delims
        .iter()
        .filter(|d| d.opener)
        .map(delim)
        .collect();
    let closers: Vec<Delim> = recovery
        .delims
        .iter()
        .filter(|d| !d.opener)
        .map(delim)
        .collect();
    let (mut i, mut j) = (0usize, 0usize);
    while i < openers.len() || j < closers.len() {
        let take_opener = match (openers.get(i), closers.get(j)) {
            (Some(o), Some(c)) => o.pos <= c.pos,
            (Some(_), None) => true,
            (None, Some(_)) => false,
            (None, None) => break,
        };
        if take_opener {
            merged.push(openers[i].clone());
            i += 1;
        } else {
            merged.push(closers[j].clone());
            j += 1;
        }
    }
    (merged, recovery.comments)
}

fn merged_delims(text: &str) -> (Vec<Delim>, Vec<crate::scan::Range>) {
    let strict = scan_bytes(text, false);
    merged_delims_from(text, &strict)
}

fn closer_of(ch: u8) -> Option<u8> {
    match ch {
        b'[' => Some(b']'),
        b'(' => Some(b')'),
        b'{' => Some(b'}'),
        _ => None,
    }
}

fn opener_of(ch: u8) -> Option<u8> {
    match ch {
        b']' => Some(b'['),
        b')' => Some(b'('),
        b'}' => Some(b'{'),
        _ => None,
    }
}

fn enclosing_groups(text: &str, pos: usize) -> Vec<(usize, u8)> {
    let (delims, _) = merged_delims(text);
    let mut stack: Vec<(usize, u8)> = Vec::new();
    for d in delims {
        if d.pos >= pos {
            break;
        }
        if !d.structural {
            continue;
        }
        if d.opener {
            stack.push((d.pos, d.ch));
        } else if let Some(want) = opener_of(d.ch) {
            if let Some(at) = stack.iter().rposition(|&(_, ch)| ch == want) {
                stack.truncate(at);
            }
        }
    }
    stack
}

fn closer_of_group(text: &str, opener_pos: usize) -> Option<usize> {
    let (delims, _) = merged_delims(text);
    let mut open: Vec<u8> = Vec::new();
    let mut started = false;
    for d in delims {
        if d.pos < opener_pos || !d.structural {
            continue;
        }
        if !started {
            if d.pos != opener_pos || !d.opener {
                return None;
            }
            started = true;
            continue;
        }
        if d.opener {
            open.push(d.ch);
        } else if !open.is_empty() {
            open.pop();
        } else {
            return Some(d.pos);
        }
    }
    None
}

/// Line boundaries in one linear pass. Asked per unclosed bracket, finding
/// the line around each one by searching the text was quadratic on a single
/// long malformed line.
struct LineMap {
    starts: Vec<usize>,
    len: usize,
}

impl LineMap {
    fn new(text: &str) -> Self {
        let mut starts = vec![0usize];
        for (i, b) in text.bytes().enumerate() {
            if b == b'\n' {
                starts.push(i + 1);
            }
        }
        Self {
            starts,
            len: text.len(),
        }
    }

    fn line_start(&self, pos: usize) -> usize {
        let p = pos.min(self.len);
        let idx = self.starts.partition_point(|&s| s <= p).saturating_sub(1);
        self.starts[idx]
    }

    fn line_end(&self, pos: usize) -> usize {
        let p = pos.min(self.len);
        let idx = self.starts.partition_point(|&s| s <= p).saturating_sub(1);
        self.starts
            .get(idx + 1)
            .map_or(self.len, |&next| next.saturating_sub(1))
    }
}

fn indent_of(s: &str) -> usize {
    s.len() - s.trim_start().len()
}

fn trim_back(text: &str, mut pos: usize) -> usize {
    let bytes = text.as_bytes();
    while pos > 0 && (bytes[pos - 1] == b' ' || bytes[pos - 1] == b'\t') {
        pos -= 1;
    }
    pos
}

fn command_head_like(t: &str) -> bool {
    // `t` is already trimmed; a `#name` that ends the string counts as a call head.
    let Some(rest) = t.strip_prefix('#') else {
        return false;
    };
    let end = name_end(t, 1);
    !rest.is_empty() && end == t.len()
}

fn heal_position(text: &str, lines: &LineMap, open_pos: usize) -> usize {
    let ls = lines.line_start(open_pos);
    let before = text[ls..open_pos].trim();
    let is_block = before.is_empty() || before == "#" || command_head_like(before);
    if !is_block {
        return trim_back(text, lines.line_end(open_pos));
    }
    let open_indent = indent_of(&text[ls..lines.line_end(ls)]);
    let mut i = lines.line_end(open_pos);
    let mut last_content_end = i;
    while i < text.len() {
        let start = i + 1;
        if start > text.len() {
            break;
        }
        let end = lines.line_end(start);
        let line = &text[start..end];
        if line.trim().is_empty() {
            return trim_back(text, last_content_end);
        }
        if line.trim_start().starts_with('#') && indent_of(line) <= open_indent {
            return trim_back(text, last_content_end);
        }
        last_content_end = end;
        i = end;
    }
    trim_back(text, text.len())
}

/// The Hebrew name a command is written under, in either spelling.
pub(crate) fn hebrew_name(name: &str) -> String {
    if name.starts_with("הגדרות_")
        || name
            .chars()
            .next()
            .is_some_and(|c| !c.is_ascii_alphabetic())
    {
        return name.to_string();
    }
    let facts = crate::facts::facts_ref();
    facts
        .command_en
        .iter()
        .find(|(en, _)| en == name)
        .map_or_else(|| name.to_string(), |(_, he)| he.clone())
}

/// The English aliases of the structural commands, paired with the canonical
/// Hebrew name the parent table uses.
///
/// This is the closed part of `facts().command_en` that the bracket analysis
/// needs. Reading it here keeps the analysis from building the whole facts
/// table — five parses of the 550 KB prelude — on a worker's first edit.
const STRUCTURAL_ALIASES: &[(&str, &str)] = &[
    ("bullets", "רשימה"),
    ("numbered", "ממוספרת"),
    ("henum", "ממוספרת_עברית"),
    ("item", "פריט"),
    ("deflist", "רשימת_הגדרות"),
    ("defitem", "הגדרה"),
    ("mktable", "טבלה"),
    ("cell", "תא"),
    ("headcell", "כותרת_תא"),
    ("colspan_", "מיזוג"),
];

/// The structural parents each child must sit in, in the canonical names.
const STRUCTURAL_PARENTS: &[(&str, &[&str])] = &[
    ("הגדרה", &["רשימת_הגדרות"]),
    ("כותרת_תא", &["טבלה"]),
    ("מיזוג", &["טבלה"]),
    ("פריט", &["רשימה", "ממוספרת", "ממוספרת_עברית"]),
    ("תא", &["טבלה"]),
];

fn structural_name(name: &str) -> &str {
    STRUCTURAL_ALIASES
        .iter()
        .find(|(en, _)| *en == name)
        .map_or(name, |(_, he)| he)
}

/// Every `#פריט` / `#תא` / `#הגדרה` / `#כותרת_תא` / `#מיזוג` written where its
/// parent is not the innermost frame around it (#442, from `mode.ts`).
///
/// One sweep over the nodes and the frames, not a search through every frame
/// per node: a sefer with a note in every paragraph had twenty thousand frames
/// and one structural command, and asking the frames afresh for each command
/// was quadratic in the document.
fn orphan_children(text: &str, facts: &Facts, ns: &[crate::docnodes::Node]) -> Vec<Value> {
    let mut frames: Vec<&crate::scan::Frame> = facts.frames.iter().collect();
    frames.sort_by(|a, b| a.open.cmp(&b.open).then(b.close.cmp(&a.close)));
    let mut stack: Vec<&crate::scan::Frame> = Vec::new();
    let mut next = 0;
    let mut out = Vec::new();
    for n in ns {
        let canon = structural_name(&n.name);
        let Some(&(_, parents)) = STRUCTURAL_PARENTS.iter().find(|(k, _)| *k == canon) else {
            continue;
        };
        while next < frames.len() && frames[next].open < n.from {
            let frame = frames[next];
            while stack.last().is_some_and(|top| top.close < frame.open) {
                stack.pop();
            }
            stack.push(frame);
            next += 1;
        }
        while stack.last().is_some_and(|top| top.close < n.from) {
            stack.pop();
        }
        let inner = stack
            .last()
            .filter(|f| f.open < n.from && f.close >= n.from)
            .map(|f| structural_name(&f.name));
        if inner.is_some_and(|name| parents.contains(&name)) {
            continue;
        }
        out.push(json!({
            "from": u16(text, n.from),
            "to": u16(text, n.name_to),
            "name": n.name,
        }));
    }
    out
}

/// `brackets`: `{text, op, pos?, mode?, structure?, echo_healed?}` with `op`
/// `enclosing`, `move-out` or `analyze`.
pub fn brackets_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "brackets") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let op = v.get("op").and_then(Value::as_str).unwrap_or("analyze");
    match op {
        "enclosing" => {
            let pos = match pos_of(&v, text, "brackets") {
                Ok(p) => p,
                Err(r) => return r,
            };
            let groups: Vec<Value> = enclosing_groups(text, pos)
                .into_iter()
                .map(|(opener, ch)| {
                    let chs = (ch as char).to_string();
                    let closer = closer_of(ch)
                        .map(|c| (c as char).to_string())
                        .unwrap_or_default();
                    json!({ "opener": u16(text, opener), "ch": chs, "closer": closer })
                })
                .collect();
            Reply::ok(json!({ "groups": groups }))
        }
        "move-out" => {
            let pos = match pos_of(&v, text, "brackets") {
                Ok(p) => p,
                Err(r) => return r,
            };
            let mode = v.get("mode").and_then(Value::as_str).unwrap_or("innermost");
            let bytes = text.as_bytes();
            if pos > 0 && pos <= text.len() {
                if let Some(&b) = bytes.get(pos - 1) {
                    if matches!(b, b']' | b')' | b'}') {
                        return Reply::ok(json!({ "target": u16(text, pos) }));
                    }
                }
            }
            let groups = enclosing_groups(text, pos);
            if groups.is_empty() {
                if let Some(&b) = bytes.get(pos) {
                    if matches!(b, b']' | b')' | b'}') {
                        return Reply::ok(json!({ "target": u16(text, pos + 1) }));
                    }
                }
                return Reply::ok(json!({ "target": Value::Null }));
            }
            let (opener, _) = if mode == "outermost" {
                groups[0]
            } else {
                groups[groups.len() - 1]
            };
            let target = closer_of_group(text, opener).map(|close| u16(text, close + 1));
            Reply::ok(json!({ "target": target }))
        }
        "analyze" => {
            let facts = scan_bytes(text, false);
            let (delims, comments) = merged_delims_from(text, &facts);
            // The linter reads the structural findings (`orphans`, `lists`);
            // the compile's speculative heal reads only `problems`/`edits`.
            // Building the call tree over a real sefer is the bulk of the
            // answer, so a caller that cannot use it may say so.
            let with_structure = v.get("structure").and_then(Value::as_bool).unwrap_or(true);
            // The service contract is that `healed` is always present: for a
            // balanced document it is the document itself. The compile path
            // does not need that echo (it treats a missing `healed` as the
            // input) and asking for the whole text back doubles the answer on
            // the wire and copies it through wasm memory, so it opts out.
            let echo_healed = v
                .get("echo_healed")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let u16s = crate::docnodes::Utf16Table::new(text);
            let lines = LineMap::new(text);
            // Each problem keeps the byte offsets its edit needs, so the edits
            // below never convert a UTF-16 offset back through the whole text.
            let mut problems: Vec<(Value, &'static str, usize, String)> = Vec::new();
            if let Some(unterminated) = comments.iter().find(|c| c.unterminated) {
                problems.push((
                    json!({ "kind": "unterminatedComment", "pos": u16s.at(unterminated.from) }),
                    "comment",
                    text.len(),
                    String::new(),
                ));
            }
            let mut stack: Vec<(usize, u8, String)> = Vec::new();
            let mk_unclosed = |o: &(usize, u8, String)| -> (Value, usize, String) {
                let ch = o.1 as char;
                let closer = closer_of(o.1)
                    .map(|c| (c as char).to_string())
                    .unwrap_or_default();
                let heal = heal_position(text, &lines, o.0);
                (
                    json!({
                        "kind": "unclosed",
                        "pos": u16s.at(o.0),
                        "ch": ch.to_string(),
                        "closer": closer,
                        "cmd": if o.2.is_empty() { Value::Null } else { json!(o.2) },
                        "healAt": u16s.at(heal),
                    }),
                    heal,
                    closer,
                )
            };
            for d in &delims {
                if !d.structural {
                    continue;
                }
                if d.opener {
                    stack.push((d.pos, d.ch, d.name.clone()));
                    continue;
                }
                let Some(want) = opener_of(d.ch) else {
                    continue;
                };
                let top_matches = stack.last().is_some_and(|t| t.1 == want);
                if top_matches {
                    stack.pop();
                } else if stack.iter().any(|s| s.1 == want) {
                    while let Some(top) = stack.last() {
                        if top.1 == want {
                            break;
                        }
                        let orphan = stack.pop().unwrap();
                        let (value, heal, closer) = mk_unclosed(&orphan);
                        problems.push((value, "unclosed", heal, closer));
                    }
                    stack.pop();
                } else {
                    problems.push((
                        json!({
                            "kind": "stray",
                            "pos": u16s.at(d.pos),
                            "ch": (d.ch as char).to_string(),
                        }),
                        "stray",
                        d.pos,
                        String::new(),
                    ));
                }
            }
            while let Some(orphan) = stack.pop() {
                let (value, heal, closer) = mk_unclosed(&orphan);
                problems.push((value, "unclosed", heal, closer));
            }
            let mut healed = None;
            let mut out_edits = Vec::new();
            if !problems.is_empty() {
                let mut inserts: HashMap<usize, String> = HashMap::new();
                let mut edits: Vec<(usize, usize, String)> = Vec::new();
                for (_, kind, at, closer) in &problems {
                    match *kind {
                        "unclosed" => {
                            inserts.entry(*at).or_default().push_str(closer);
                        }
                        "stray" => edits.push((*at, *at + 1, String::new())),
                        _ => edits.push((text.len(), text.len(), "*/".to_string())),
                    }
                }
                for (at, s) in inserts {
                    edits.push((at, at, s));
                }
                edits.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
                let mut fixed = String::with_capacity(text.len());
                let mut cursor = 0;
                for (from, to, insert) in edits {
                    if from < cursor {
                        continue;
                    }
                    fixed.push_str(&text[cursor..from]);
                    fixed.push_str(&insert);
                    cursor = to;
                    out_edits.push(json!({
                        "from": u16s.at(from), "to": u16s.at(to), "insert": insert,
                    }));
                }
                fixed.push_str(&text[cursor..]);
                healed = Some(fixed);
            }
            let problems: Vec<Value> = problems.into_iter().map(|(v, _, _, _)| v).collect();
            let mut answer = json!({
                "problems": problems,
                "edits": out_edits,
            });
            if let Some(fixed) = healed {
                answer["healed"] = json!(fixed);
            } else if echo_healed {
                // A document with nothing to repair is its own healed copy.
                // Callers that asked for the echo still get the contract they
                // rely on; the edit path opts out with `echo_healed: false`.
                answer["healed"] = json!(text);
            }
            if with_structure {
                let ns = crate::docnodes::nodes(text, &facts);
                let orphans = orphan_children(text, &facts, &ns);
                let lists = crate::edits::bracket_lists(text, &ns);
                answer["orphans"] = json!(orphans);
                answer["lists"] = json!(lists);
            }
            Reply::ok(answer)
        }
        other => Reply::fail(format!("brackets: unknown operation {other}")),
    }
}

// ---------------------------------------------------------------- heading edits

fn open_heading(lang: &str, level: u32) -> String {
    let level = level.max(1);
    if level <= MAX_NAMED_LEVEL {
        let prefix = if lang == "en" { "h" } else { "כותרת" };
        format!("#{prefix}{level}")
    } else {
        if lang == "en" {
            format!("#hlevel(level: {level})")
        } else {
            format!("#כותרת(רמה: {level})")
        }
    }
}

/// Re-level one heading, rewriting only its name and its `רמה:` / `level:`
/// value. The heading's other arguments — `בתוכן: false`, an id, anything a
/// later feature puts there — and the spelling of its command stay as written.
/// Rebuilding the head from `open_heading` dropped all of them.
fn set_level(text: &str, h: &Heading, level: u32) -> Option<(String, usize)> {
    let wanted = level.max(1);
    if h.level_fixed || wanted == h.level {
        return None;
    }
    let en = h.lang == "en";
    let named = heading_kind(&h.name).and_then(|(named, _)| named);
    let name_from = h.from + usize::from(text.as_bytes().get(h.from) == Some(&b'#'));
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    if named.is_some() {
        // A named heading carries its level in the name. Past the named levels
        // the writer's call becomes the generic one, keeping its arguments.
        let replacement = if wanted <= MAX_NAMED_LEVEL {
            open_heading(h.lang, wanted)
                .trim_start_matches('#')
                .to_string()
        } else if en {
            "hlevel".to_string()
        } else {
            "כותרת".to_string()
        };
        edits.push((name_from, h.name_to, replacement));
    }
    if named.is_none() || wanted > MAX_NAMED_LEVEL {
        let arg = if en { "level" } else { "רמה" };
        match h.args {
            Some((a, b)) => match level_arg_span(text, a, b) {
                Some((va, vb)) => edits.push((va, vb, wanted.to_string())),
                None => {
                    let inner = text[a..b].trim();
                    let written = if inner.is_empty() {
                        format!("{arg}: {wanted}")
                    } else {
                        format!("{arg}: {wanted}, ")
                    };
                    edits.push((a, a, written));
                }
            },
            None => edits.push((h.name_to, h.name_to, format!("({arg}: {wanted})"))),
        }
    }
    edits.sort_by_key(|e| (e.0, e.1));
    let mut out = String::with_capacity(text.len() + 16);
    let mut at = 0usize;
    let mut caret = h.body_from;
    for (from, to, insert) in &edits {
        if *from < at {
            continue;
        }
        out.push_str(&text[at..*from]);
        out.push_str(insert);
        at = *to;
        if *to <= h.body_from {
            caret = (caret as isize + insert.len() as isize - (*to - *from) as isize) as usize;
        }
    }
    out.push_str(&text[at..]);
    Some((out, caret))
}

// ---------------------------------------------------------------- the heading operations
//
// `headingedit` is the editor's whole heading vocabulary (#444): what Enter, Tab
// and the ribbon's arrows mean on a heading, as one pure function of the
// document and a position. The client's `headings.ts` still answers these too —
// its copy is the debt the owners fence lists — and every rule below is the same
// rule, so the two cannot disagree about what promoting a section does to the
// subsections under it.

/// The arguments that say how many levels enter the table of contents.
const DEPTH_ARGS: [&str; 2] = ["עומק", "depth"];
/// The argument on a heading that keeps it out of the contents.
const IN_CONTENTS_ARGS: [&str; 2] = ["בתוכן", "outlined"];

/// The heading the caret is *on*: the one whose call spans `pos`.
fn heading_at(hs: &[Heading], pos: usize) -> Option<&Heading> {
    hs.iter().find(|h| pos >= h.from && pos <= h.to)
}

/// The heading whose section contains `pos` — the last one at or above it.
fn section_at(hs: &[Heading], pos: usize) -> Option<&Heading> {
    let mut found: Option<&Heading> = None;
    for h in hs {
        if h.from > pos {
            break;
        }
        found = Some(h);
    }
    found
}

/// The end of the group a heading is written inside — the closing bracket of
/// the innermost `[…]`, `(…)` or `{…}` around it — or `len` at the top level.
///
/// A heading can be written inside a `#תיבה[…]`, a note, a table cell. Its
/// section is then inside that group too: the bracket is the container's, not
/// the section's, and a section operation that ran past it ate the closing
/// bracket (a document that no longer compiles) or lifted the whole body out
/// of the box it was written in.
fn container_end(len: usize, facts: &Facts, h: &Heading) -> usize {
    facts
        .closes
        .iter()
        .filter(|&&(open, close)| open < h.from && h.to <= close)
        .map(|&(_, close)| close)
        .min()
        .unwrap_or(len)
}

/// Where a heading's section ends: the next heading at the same or a higher
/// level that is written in this heading's own container, the closing bracket
/// of the group it is written in, or the end of the document — whichever comes
/// first. A deeper heading is part of this section, which is what makes moving
/// a section carry its subsections.
///
/// A heading inside a box is not the next boundary of a section outside it:
/// ending there cut the span in the middle of the box, so deleting the outer
/// section ate the opening `#תיבה[` and left its closing bracket stranded.
fn section_end(len: usize, facts: &Facts, h: &Heading, all: &[Heading]) -> usize {
    let container = container_end(len, facts, h);
    let next = all
        .iter()
        .find(|o| {
            o.from > h.from && o.level <= h.level && container_end(len, facts, o) >= container
        })
        .map_or(len, |o| o.from);
    next.min(container)
}

/// The two spans a move would exchange, in bytes.
struct Swap {
    mine: (usize, usize),
    theirs: (usize, usize),
}

/// The two spans a move would exchange, or none when there is nothing to
/// exchange with. The whole decision lives here so that *can this section move*
/// and moving it are one answer rather than two that can drift apart.
fn section_swap(len: usize, facts: &Facts, h: &Heading, by: i32, all: &[Heading]) -> Option<Swap> {
    let siblings: Vec<&Heading> = all.iter().filter(|o| o.level == h.level).collect();
    let i = siblings.iter().position(|o| o.from == h.from)?;
    let container = container_end(len, facts, h);
    let mine = (h.from, section_end(len, facts, h, all));
    if by > 0 {
        let next = siblings.get(i + 1)?;
        // A sibling in another box, note or cell is not this section's
        // neighbour: exchanging with it would carry one section out of its
        // container and the other into it.
        if container_end(len, facts, next) != container {
            return None;
        }
        // Only the very next section can be exchanged with: one further down
        // would mean jumping over a section at a different level.
        if next.from != mine.1 {
            return None;
        }
        let theirs = (next.from, section_end(len, facts, next, all));
        return Some(Swap { mine, theirs });
    }
    let prev = siblings.get(i.checked_sub(1)?)?;
    if container_end(len, facts, prev) != container || section_end(len, facts, prev, all) != mine.0
    {
        return None;
    }
    Some(Swap {
        mine,
        theirs: (prev.from, mine.0),
    })
}

/// A block's words and the whitespace that follows them.
fn trailing_words(text: &str, span: (usize, usize)) -> (&str, &str) {
    let whole = &text[span.0..span.1];
    let words = whole.trim_end();
    (words, &whole[words.len()..])
}

/// Move a whole section — heading, body and every subsection — past its
/// neighbour at the same level.
///
/// The two spans are adjacent, so a move is an exchange of two blocks — and the
/// blank line **between** them belongs to neither. Swapping the spans whole
/// carried each block's trailing whitespace with it, which moved the spacing
/// every time a section did and glued a heading onto the paragraph above it when
/// the last section had no trailing newline. So the words are exchanged and the
/// whitespace stays where it was.
fn move_section(
    text: &str,
    facts: &Facts,
    all: &[Heading],
    h: &Heading,
    by: i32,
    pos: Option<usize>,
) -> Option<(String, usize)> {
    let swap = section_swap(text.len(), facts, h, by, all)?;
    let (first, second) = if by > 0 {
        (swap.mine, swap.theirs)
    } else {
        (swap.theirs, swap.mine)
    };
    let (words_a, gap_a) = trailing_words(text, first);
    let (words_b, gap_b) = trailing_words(text, second);
    let mut out = String::with_capacity(text.len());
    out.push_str(&text[..first.0]);
    out.push_str(words_b);
    out.push_str(gap_a);
    out.push_str(words_a);
    out.push_str(gap_b);
    out.push_str(&text[second.1..]);
    // Where the writer was inside their own section, so the caret arrives with
    // it rather than at its first character — landing on the `#` meant the next
    // keystroke wrote a heading's `#` into the paragraph.
    let own = if by > 0 { words_a.len() } else { words_b.len() };
    let at = match pos {
        Some(p) if p >= swap.mine.0 && p <= swap.mine.1 => (p - swap.mine.0).min(own),
        _ => 0,
    };
    let start = if by > 0 {
        first.0 + words_b.len() + gap_a.len()
    } else {
        first.0
    };
    Some((out, start + at))
}

/// Delete the heading and everything under it.
///
/// Where the deleted section was cut out, three or more newlines left across
/// the seam become two. Only the seam: this used to run over the whole joined
/// document, so deleting one section also rewrote every other run of blank
/// lines in the sefer — in a note on another page, in a block of code,
/// anywhere at all.
fn delete_section(text: &str, facts: &Facts, all: &[Heading], h: &Heading) -> (String, usize) {
    let end = section_end(text.len(), facts, h, all);
    let before = &text[..h.from];
    let after = &text[end..];
    let trail = before.len() - before.trim_end_matches('\n').len();
    let lead = after.len() - after.trim_start_matches('\n').len();
    let mut joined = String::with_capacity(text.len());
    if trail + lead > 2 {
        let keep = trail.min(2);
        joined.push_str(&before[..before.len() - (trail - keep)]);
        joined.push_str(&after[lead - (2 - keep)..]);
    } else {
        joined.push_str(before);
        joined.push_str(after);
    }
    let caret = h.from.min(joined.len());
    (joined, caret)
}

/// Turn a heading back into an ordinary line, keeping its words.
///
/// Refused for a heading whose level the prelude pins: `#סימן`'s number lives
/// in an argument that unwrapping would throw away.
fn unwrap_heading(text: &str, h: &Heading) -> Option<(String, usize)> {
    if h.level_fixed {
        return None;
    }
    // A heading can carry more than one body, and every body is the writer's
    // text: unwrapping kept the first and dropped the rest.
    let title: String = if h.bodies.is_empty() {
        text[h.body_from..h.body_to].to_string()
    } else {
        h.bodies
            .iter()
            .map(|&(a, b)| &text[a..b])
            .collect::<Vec<_>>()
            .join(" ")
    };
    let mut out = String::with_capacity(text.len());
    out.push_str(&text[..h.from]);
    out.push_str(&title);
    out.push_str(&text[h.to..]);
    Some((out, h.from + title.len()))
}

/// The line `pos` is on: its trimmed text and its range in bytes.
fn line_trimmed(text: &str, pos: usize) -> (&str, usize, usize) {
    let pos = pos.min(text.len());
    let from = if pos == 0 {
        0
    } else {
        text[..pos].rfind('\n').map_or(0, |i| i + 1)
    };
    let to = text[pos..].find('\n').map_or(text.len(), |i| pos + i);
    (text[from..to].trim(), from, to)
}

/// A heading whose level the prelude pins cannot be re-levelled at all, and one
/// already at the level asked for has nothing to do.
fn can_set_level(h: &Heading, level: u32) -> bool {
    !h.level_fixed && level.max(1) != h.level
}

/// Can the line in hand become a heading at `level`? A line that is already
/// some other command is left alone.
fn can_make_heading(on: Option<&Heading>, line: &str, level: u32) -> bool {
    match on {
        Some(h) => can_set_level(h, level),
        None => !line.starts_with('#'),
    }
}

/// Turn the line the caret is on into a heading — or change the level of the
/// heading it is already on. This is what "Heading 3" means in a word processor:
/// it applies to the paragraph in hand, so pressing it in body text does not
/// restyle the heading above.
fn make_heading(text: &str, all: &[Heading], pos: usize, level: u32) -> Option<(String, usize)> {
    if let Some(on) = heading_at(all, pos) {
        return set_level(text, on, level);
    }
    let (line, from, to) = line_trimmed(text, pos);
    if !can_make_heading(None, line, level) {
        return None;
    }
    let en = !line.is_empty() && line.is_ascii();
    let head = open_heading(if en { "en" } else { "he" }, level);
    let mut out = String::with_capacity(text.len() + head.len() + 2);
    out.push_str(&text[..from]);
    out.push_str(&head);
    out.push('[');
    out.push_str(line);
    out.push(']');
    out.push_str(&text[to..]);
    let caret = from + head.len() + 1 + line.len();
    Some((out, caret))
}

/// The `#תוכן` call this document has, if it has one.
fn contents_call(calls: &[Call]) -> Option<&Call> {
    calls.iter().find(|c| c.name == "תוכן" || c.name == "toc")
}

/// The value ranges of the named arguments among `names`, in order.
fn named_args_in(
    text: &str,
    facts: &Facts,
    from: usize,
    to: usize,
    names: &[&str],
) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    for (ga, gb) in split_args(text, facts, from, to) {
        let raw = &text[ga..gb];
        let Some(key) = arg_name(raw) else {
            continue;
        };
        if !names.contains(&key) {
            continue;
        }
        let Some(colon) = raw.find(':') else {
            continue;
        };
        let mut a = ga + colon + 1;
        let mut b = gb;
        while a < b && text[a..].chars().next().is_some_and(char::is_whitespace) {
            a += text[a..].chars().next().unwrap().len_utf8();
        }
        while b > a
            && text[..b]
                .chars()
                .next_back()
                .is_some_and(char::is_whitespace)
        {
            b -= text[..b].chars().next_back().unwrap().len_utf8();
        }
        out.push((a, b));
    }
    out
}

/// Every argument of an argument list that is not one of `names`, trimmed.
fn args_without(text: &str, facts: &Facts, from: usize, to: usize, names: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    for (ga, gb) in split_args(text, facts, from, to) {
        let raw = &text[ga..gb];
        if let Some(key) = arg_name(raw) {
            if names.contains(&key) {
                continue;
            }
        }
        let v = raw.trim();
        if !v.is_empty() {
            out.push(v.to_string());
        }
    }
    out
}

/// How deep this document's contents goes, or none for "every level".
fn contents_depth(text: &str, facts: &Facts, calls: &[Call]) -> Option<u32> {
    let c = contents_call(calls)?;
    let (a, b) = c.args?;
    let found = named_args_in(text, facts, a, b, &DEPTH_ARGS);
    let &(va, vb) = found.first()?;
    let n: u32 = text[va..vb].parse().ok()?;
    (n > 0).then_some(n)
}

/// Set — or clear — the depth of the contents this document already has.
///
/// `None` is *every level*, which is written by removing the argument rather
/// than by passing a sentinel: `#תוכן()` is what a document that has never been
/// asked the question says.
fn set_contents_depth(
    text: &str,
    facts: &Facts,
    calls: &[Call],
    depth: Option<u32>,
) -> Option<(String, usize)> {
    let c = contents_call(calls)?;
    let (a, b) = c.args.unwrap_or((c.to, c.to));
    let rest = args_without(text, facts, a, b, &DEPTH_ARGS);
    let lang = lang_of(&c.name);
    let mut inner: Vec<String> = Vec::new();
    if let Some(d) = depth {
        inner.push(format!(
            "{}: {}",
            if lang == "en" { "depth" } else { "עומק" },
            d
        ));
    }
    inner.extend(rest);
    let name = if lang == "en" { "#toc" } else { "#תוכן" };
    let replacement = format!("{name}({})", inner.join(", "));
    let mut out = String::with_capacity(text.len() + replacement.len());
    out.push_str(&text[..c.from]);
    out.push_str(&replacement);
    out.push_str(&text[c.to..]);
    Some((out, c.from + replacement.len()))
}

/// Does this heading enter the table of contents?
fn in_contents(text: &str, facts: &Facts, h: &Heading) -> bool {
    let Some((a, b)) = h.args else {
        return true;
    };
    let found = named_args_in(text, facts, a, b, &IN_CONTENTS_ARGS);
    let Some(&(va, vb)) = found.last() else {
        return true;
    };
    let v = &text[va..vb];
    v != "false" && v != "לא"
}

/// Keep this heading out of the contents, or put it back.
///
/// The argument reaches Typst's own `heading(outlined:)`, so this is a name for
/// something the engine could always do and nothing could say. Never renumbers
/// and never moves anything.
fn toggle_in_contents(
    text: &str,
    facts: &Facts,
    h: &Heading,
    pos: Option<usize>,
) -> Option<(String, usize)> {
    let arg = format!(
        "{}: false",
        if h.lang == "en" {
            "outlined"
        } else {
            "בתוכן"
        }
    );
    // The writer is in the heading's text, not in its argument list. Parking
    // the caret on the argument this writes left it between `)` and `[`, where
    // the next character typed splits the call in two — so a caret already past
    // the edit moves with it and everything else keeps the old behaviour.
    let carry = |from: usize, delta: isize, fallback: usize| -> usize {
        match pos {
            Some(p) if p >= from => (p as isize + delta).max(0) as usize,
            _ => fallback,
        }
    };
    if !in_contents(text, facts, h) {
        // Put it back: strip the argument, and the empty `()` with it when that
        // is all there was.
        let (a, b) = h.args?;
        let inner = args_without(text, facts, a, b, &IN_CONTENTS_ARGS).join(", ");
        let (from, to) = if inner.is_empty() {
            (h.name_to, b + 1)
        } else {
            (a, b)
        };
        let mut out = String::with_capacity(text.len() + inner.len());
        out.push_str(&text[..from]);
        out.push_str(&inner);
        out.push_str(&text[to..]);
        let delta = inner.len() as isize - (to - from) as isize;
        let caret = carry(to, delta, from + inner.len());
        return Some((out, caret));
    }
    // The heading may already say it is in the contents in so many words —
    // `בתוכן: true`, which is a thing a writer writes down. Appending a second
    // `בתוכן: false` beside it made the argument list hold the same name twice,
    // and Typst refuses a duplicate argument: the edit broke the document it
    // was meant to change. The value already there is the one to rewrite.
    if let Some((a, b)) = h.args {
        if let Some(&(va, vb)) = named_args_in(text, facts, a, b, &IN_CONTENTS_ARGS).last() {
            let mut out = String::with_capacity(text.len() + 5);
            out.push_str(&text[..va]);
            out.push_str("false");
            out.push_str(&text[vb..]);
            let delta = "false".len() as isize - (vb - va) as isize;
            let caret = carry(vb, delta, va + "false".len());
            return Some((out, caret));
        }
    }
    match h.args {
        None => {
            // No argument list at all: give it one, immediately after the name.
            let head = format!("({arg})");
            let mut out = String::with_capacity(text.len() + head.len());
            out.push_str(&text[..h.name_to]);
            out.push_str(&head);
            out.push_str(&text[h.name_to..]);
            let caret = carry(h.name_to, head.len() as isize, h.name_to + head.len());
            Some((out, caret))
        }
        Some((a, b)) => {
            let inner = text[a..b].trim();
            let merged = if inner.is_empty() {
                arg.clone()
            } else {
                format!("{inner}, {arg}")
            };
            let mut out = String::with_capacity(text.len() + merged.len());
            out.push_str(&text[..a]);
            out.push_str(&merged);
            out.push_str(&text[b..]);
            let delta = merged.len() as isize - (b - a) as isize;
            let caret = carry(b, delta, a + merged.len());
            Some((out, caret))
        }
    }
}

/// `headingedit`: every heading rule of the editor, over one document.
///
/// `op` is one of:
///
///   - `promote`, `demote`, `set-level` `{level}` — the level the heading at
///     `pos` becomes, refusing one whose level the prelude pins;
///   - `move` `{by, pos?}` — the whole section past its neighbour at the same
///     level, subsections and all, with the whitespace between them staying put;
///   - `delete` — the section; `unwrap` — just the heading call, keeping its
///     words;
///   - `make` `{level}` — the line in hand as a heading, or the heading on it
///     re-levelled;
///   - `level-under` — the level a new heading under `pos` takes;
///   - `in-contents`, `toggle-in-contents` — whether this heading enters the
///     table of contents, and the argument that keeps it out;
///   - `contents-depth`, `set-contents-depth` `{depth}` — how deep the
///     document's contents goes;
///   - `can` `{action, level?, by?}` — whether the caret could run the heading
///     operation named, which is what greys a surface's control.
///
/// Every answer carrying an `edit` gives `{text, caret}` with the offsets in
/// UTF-16, as everywhere on the wire; the caret is an offset into the *new*
/// text.
pub fn heading_edit_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "headingedit") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let pos = match v.get("pos").and_then(Value::as_u64) {
        Some(raw) => match utf16_to_byte(text, raw as usize) {
            Some(byte) => Some(byte),
            None => {
                return Reply::fail(format!(
                    "headingedit: offset {raw} is not a character boundary"
                ))
            }
        },
        None => None,
    };
    let op = v.get("op").and_then(Value::as_str).unwrap_or("level-under");
    let u16s = crate::docnodes::Utf16Table::new(text);
    let facts = scan_bytes(text, false);
    let calls = calls(text, &facts);
    let hs = headings(text, &facts, &calls);
    let edit_json = |pair: Option<(String, usize)>| -> Value {
        match pair {
            Some((body, caret)) => json!({
                "edit": { "text": body, "caret": byte_to_utf16(&body, caret) }
            }),
            None => json!({ "edit": Value::Null }),
        }
    };
    let level_of = |default: u32| -> u32 {
        v.get("level")
            .and_then(Value::as_u64)
            .map(|n| n as u32)
            .unwrap_or(default)
    };
    let by_of = || -> i32 { v.get("by").and_then(Value::as_i64).unwrap_or(0) as i32 };
    let needs_pos = |op: &str| -> Option<Reply> {
        if pos.is_none() {
            Some(Reply::fail(format!(
                "headingedit: pos is required for {op}"
            )))
        } else {
            None
        }
    };
    match op {
        "promote" | "demote" => {
            if let Some(refusal) = needs_pos(op) {
                return refusal;
            }
            let pos = pos.unwrap_or(0);
            // The section the caret is in: a heading's own ribbon acts on the
            // section above the caret when the caret is in its body text.
            let Some(h) = section_at(&hs, pos) else {
                return Reply::ok(edit_json(None));
            };
            let allowed = if op == "promote" {
                h.level > 1 && can_set_level(h, h.level.saturating_sub(1))
            } else {
                can_set_level(h, h.level + 1)
            };
            let target = if op == "promote" {
                h.level.wrapping_sub(1)
            } else {
                h.level + 1
            };
            let out = if allowed {
                set_level(text, h, target)
            } else {
                None
            };
            Reply::ok(edit_json(out))
        }
        "set-level" => {
            if let Some(refusal) = needs_pos(op) {
                return refusal;
            }
            let level = level_of(1);
            let out = heading_at(&hs, pos.unwrap_or(0)).and_then(|h| set_level(text, h, level));
            Reply::ok(edit_json(out))
        }
        "move" => {
            if let Some(refusal) = needs_pos(op) {
                return refusal;
            }
            let pos = pos.unwrap_or(0);
            let out = section_at(&hs, pos)
                .and_then(|h| move_section(text, &facts, &hs, h, by_of(), Some(pos)));
            Reply::ok(edit_json(out))
        }
        "delete" => {
            if let Some(refusal) = needs_pos(op) {
                return refusal;
            }
            let out =
                section_at(&hs, pos.unwrap_or(0)).map(|h| delete_section(text, &facts, &hs, h));
            Reply::ok(edit_json(out))
        }
        "unwrap" => {
            if let Some(refusal) = needs_pos(op) {
                return refusal;
            }
            let out = heading_at(&hs, pos.unwrap_or(0)).and_then(|h| unwrap_heading(text, h));
            Reply::ok(edit_json(out))
        }
        "make" => {
            if let Some(refusal) = needs_pos(op) {
                return refusal;
            }
            let out = make_heading(text, &hs, pos.unwrap_or(0), level_of(1));
            Reply::ok(edit_json(out))
        }
        "level-under" => {
            if let Some(refusal) = needs_pos(op) {
                return refusal;
            }
            let level = section_at(&hs, pos.unwrap_or(0)).map_or(1, |h| h.level + 1);
            Reply::ok(json!({ "level": level }))
        }
        // Every heading in the document, with what the view needs to ask the
        // rest: which command it is written as, where its name, its argument
        // list and its title are. It is the same list the operations above are
        // decided from, handed over rather than derived a second time (#444).
        "headings" => {
            let rows: Vec<Value> = hs
                .iter()
                .map(|h| {
                    let (body_from, body_to) = h
                        .title_groups
                        .first()
                        .copied()
                        .unwrap_or((h.body_from, h.body_to));
                    json!({
                        "from": u16s.at(h.from),
                        "to": u16s.at(h.to),
                        "bodyFrom": u16s.at(body_from),
                        "bodyTo": u16s.at(body_to),
                        "level": h.level,
                        "levelFixed": h.level_fixed,
                        "name": h.name,
                        "lang": h.lang,
                        "nameTo": u16s.at(h.name_to),
                        "argsFrom": h.args.map(|a| u16s.at(a.0)),
                        "argsTo": h.args.map(|a| u16s.at(a.1)),
                        "sectionEnd": u16s.at(section_end(text.len(), &facts, h, &hs)),
                    })
                })
                .collect();
            Reply::ok(json!({ "headings": rows }))
        }
        "in-contents" => {
            if let Some(refusal) = needs_pos(op) {
                return refusal;
            }
            let counted = heading_at(&hs, pos.unwrap_or(0)).map(|h| in_contents(text, &facts, h));
            Reply::ok(match counted {
                Some(yes) => json!({ "inContents": yes }),
                None => json!({ "inContents": Value::Null }),
            })
        }
        "toggle-in-contents" => {
            if let Some(refusal) = needs_pos(op) {
                return refusal;
            }
            let pos = pos.unwrap_or(0);
            let out =
                heading_at(&hs, pos).and_then(|h| toggle_in_contents(text, &facts, h, Some(pos)));
            Reply::ok(edit_json(out))
        }
        "contents-depth" => Reply::ok(json!({ "depth": contents_depth(text, &facts, &calls) })),
        "set-contents-depth" => {
            let depth = v.get("depth").and_then(Value::as_u64).map(|n| n as u32);
            let out = set_contents_depth(text, &facts, &calls, depth);
            Reply::ok(edit_json(out))
        }
        "can" => {
            let action = v.get("action").and_then(Value::as_str).unwrap_or("");
            let enabled = match action {
                "promote" => pos
                    .and_then(|p| section_at(&hs, p))
                    .is_some_and(|h| h.level > 1 && can_set_level(h, h.level - 1)),
                "demote" => pos
                    .and_then(|p| section_at(&hs, p))
                    .is_some_and(|h| can_set_level(h, h.level + 1)),
                "set-level" | "make" => match pos {
                    None => false,
                    Some(p) => {
                        let level = level_of(1);
                        if action == "set-level" {
                            heading_at(&hs, p).is_some_and(|h| can_set_level(h, level))
                        } else {
                            let (line, _, _) = line_trimmed(text, p);
                            can_make_heading(heading_at(&hs, p), line, level)
                        }
                    }
                },
                "move" => pos
                    .and_then(|p| section_at(&hs, p))
                    .is_some_and(|h| section_swap(text.len(), &facts, h, by_of(), &hs).is_some()),
                "delete" => pos.and_then(|p| section_at(&hs, p)).is_some(),
                "toggle-in-contents" => pos.and_then(|p| heading_at(&hs, p)).is_some(),
                "unwrap" => pos
                    .and_then(|p| heading_at(&hs, p))
                    .is_some_and(|h| !h.level_fixed),
                "add-contents" => contents_call(&calls).is_none(),
                _ => false,
            };
            Reply::ok(json!({ "enabled": enabled }))
        }
        other => Reply::fail(format!("headingedit: unknown operation {other}")),
    }
}

// ---------------------------------------------------------------- narrowing

/// The notes of a document, in bytes, from the engine's own note index.
fn note_rows(text: &str) -> Vec<crate::noteindex::NoteRow> {
    crate::noteindex::Doc::new(text, crate::noteindex::Rules::app()).notes()
}

fn section_range(text: &str, facts: &Facts, calls: &[Call], title: &str) -> Option<(usize, usize)> {
    let hs = headings(text, facts, calls);
    let h = hs.iter().find(|h| {
        let found = h
            .title_groups
            .first()
            .map_or("", |&(a, b)| text[a..b].trim());
        found == title
    })?;
    let end = hs
        .iter()
        .find(|o| o.from > h.from && o.level <= h.level)
        .map_or(text.len(), |o| o.from);
    Some((h.from, end))
}

enum DepthScope {
    All,
    One(usize),
    Range(usize, usize),
}

struct ScopeReq<'a> {
    part: &'a str,
    series: Option<Vec<String>>,
    depth: DepthScope,
    under: &'a str,
    within: Option<&'a str>,
}

/// The notes a scope takes, the rule `views.ts::notesInScope` states.
fn notes_in_scope<'a, N: Clone + NoteLike>(
    spans: &'a [N],
    scope: &ScopeReq,
    caret: Option<usize>,
    section: Option<(usize, usize)>,
    pinned: Option<usize>,
) -> Vec<&'a N> {
    if scope.part != "notes" {
        return Vec::new();
    }
    let under = scope.under;
    if under != "all" && under != "caret" {
        return pinned.and_then(|i| spans.get(i)).into_iter().collect();
    }
    let anchor: Option<&N> = if under == "caret" {
        let pos = caret;
        let Some(pos) = pos else { return Vec::new() };
        spans
            .iter()
            .filter(|n| n.has_body() && n.body_from() <= pos && pos <= n.body_to())
            .max_by_key(|n| n.depth())
    } else {
        None
    };
    if under == "caret" && anchor.is_none() {
        return Vec::new();
    }
    let base = anchor.map_or(0, |a| a.depth() + 1);
    let (lo, hi) = match scope.depth {
        DepthScope::All => (1usize, usize::MAX),
        DepthScope::One(n) => (n, n),
        DepthScope::Range(a, b) => (a, b),
    };
    if scope.within.is_some() && section.is_none() {
        return Vec::new();
    }
    spans
        .iter()
        .filter(|n| {
            if let Some(a) = anchor {
                // Inside the anchor's prose, and never the anchor itself.
                if n.from() == a.from() || n.from() < a.body_from() || n.to() > a.body_to() {
                    return false;
                }
            }
            let d = n.depth() as isize - base as isize + 1;
            if d < lo as isize || (hi != usize::MAX && d > hi as isize) {
                return false;
            }
            if let Some(series) = &scope.series {
                if !series.iter().any(|s| s == n.series()) {
                    return false;
                }
            }
            if let Some((from, to)) = section {
                if n.from() < from || n.to() > to {
                    return false;
                }
            }
            true
        })
        .collect()
}

trait NoteLike {
    fn from(&self) -> usize;
    fn to(&self) -> usize;
    fn body_from(&self) -> usize;
    fn body_to(&self) -> usize;
    fn has_body(&self) -> bool;
    fn depth(&self) -> usize;
    fn series(&self) -> &str;
}

impl NoteLike for crate::noteindex::NoteRow {
    fn from(&self) -> usize {
        self.from
    }
    fn to(&self) -> usize {
        self.to
    }
    fn body_from(&self) -> usize {
        self.body_from
    }
    fn body_to(&self) -> usize {
        self.body_to
    }
    fn has_body(&self) -> bool {
        self.has_body
    }
    fn depth(&self) -> usize {
        self.depth
    }
    fn series(&self) -> &str {
        &self.series
    }
}

fn json_span_text(
    text: &str,
    notes: &[crate::noteindex::NoteRow],
    scope: &ScopeReq,
    caret: Option<usize>,
    pinned: Option<usize>,
) -> Value {
    let u16s = crate::docnodes::Utf16Table::new(text);
    let facts = scan_bytes(text, false);
    let calls = calls(text, &facts);
    let section = scope
        .within
        .and_then(|t| section_range(text, &facts, &calls, t));
    // The innermost note whose body holds the caret.
    let caret_note = caret.and_then(|pos| {
        notes
            .iter()
            .filter(|n| n.has_body && n.body_from <= pos && pos <= n.body_to)
            .max_by_key(|n| n.depth)
            .map(|n| (n.from, n.to))
    });
    if scope.under == "caret" && caret_note.is_none() {
        return json!({
            "from": 0, "to": 0, "anchor": 0, "title": "", "kind": "notes",
            "pieces": [], "empty": true, "away": true,
        });
    }
    let taken = notes_in_scope(notes, scope, caret, section, pinned);
    let mut numbered: HashMap<(usize, usize), usize> = HashMap::new();
    let mut counts: HashMap<String, usize> = HashMap::new();
    for n in notes {
        let k = counts.entry(n.series.clone()).or_insert(0);
        *k += 1;
        numbered.insert((n.from, n.to), *k);
    }
    let mut bodies: Vec<&crate::noteindex::NoteRow> =
        taken.into_iter().filter(|n| n.has_body).collect();
    bodies.sort_by_key(|n| n.body_from);
    let mut pieces: Vec<Value> = Vec::new();
    let mut last: Option<(usize, usize)> = None;
    for n in bodies {
        if let Some((lf, lt)) = last {
            if n.body_from >= lf && n.body_to <= lt {
                continue;
            }
        }
        let ordinal = numbered.get(&(n.from, n.to)).copied().unwrap_or(0);
        let label = format!("{} {}", n.series, ordinal).trim().to_string();
        let def = n.deferred.as_ref().and_then(|d| d.def.as_ref()).map(
            |r| json!({ "from": byte_to_utf16(text, r.start), "to": byte_to_utf16(text, r.end) }),
        );
        pieces.push(json!({
            "from": u16s.at(n.body_from),
            "to": u16s.at(n.body_to),
            "marker": u16s.at(n.from),
            "markerTo": u16s.at(n.to),
            "label": label,
            "def": def,
        }));
        last = Some((n.body_from, n.body_to));
    }
    if pieces.is_empty() {
        return json!({
            "from": 0, "to": 0, "anchor": 0, "title": "", "kind": "notes",
            "pieces": [], "empty": true,
        });
    }
    let from = pieces[0]["from"].clone();
    let to = pieces[pieces.len() - 1]["to"].clone();
    json!({
        "from": from, "to": to, "anchor": from, "title": "", "kind": "notes", "pieces": pieces,
    })
}

/// Does a note's head carry `מזהה: "id"`? A pin written without the space after
/// the colon is the same pin (`subrange.ts::pinnedNote`).
fn has_note_id(head: &str, id: &str) -> bool {
    let key = "מזהה:";
    let mut rest = head;
    while let Some(at) = rest.find(key) {
        let mut after = &rest[at + key.len()..];
        after = after.trim_start();
        if let Some(quoted) = after.strip_prefix('"') {
            if quoted.starts_with(id) && quoted[id.len()..].starts_with('"') {
                return true;
            }
        }
        rest = &rest[at + key.len()..];
    }
    false
}

/// `narrowing`: `{text, op?}` — `notes` (a scope's note span) or `note` (the
/// one note pinned with `id`).
pub fn narrowing_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "narrowing") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let op = v.get("op").and_then(Value::as_str).unwrap_or("notes");
    let notes = note_rows(text);
    let u16s = crate::docnodes::Utf16Table::new(text);
    match op {
        "note" => {
            let id = v.get("id").and_then(Value::as_str).unwrap_or("");
            let found = notes.iter().find(|n| {
                n.has_body && n.deferred.is_none() && has_note_id(&text[n.from..n.body_from], id)
            });
            let Some(n) = found else {
                return Reply::ok(json!({
                    "span": { "from": 0, "to": 0, "anchor": 0, "title": "", "kind": "note", "gone": true }
                }));
            };
            // `words` speaks UTF-16 at its edge, as the service does; the
            // note's own offsets are bytes.
            let words = crate::words::words(text, u16s.at(n.body_from), u16s.at(n.body_to))
                .unwrap_or_default()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            let count = words.chars().count();
            let title = if count > 32 {
                let cut: String = words.chars().take(31).collect();
                format!("{}…", cut.trim_end())
            } else {
                words
            };
            Reply::ok(json!({
                "span": {
                    "from": u16s.at(n.body_from),
                    "to": u16s.at(n.body_to),
                    "anchor": u16s.at(n.from),
                    "title": title,
                    "kind": "note",
                }
            }))
        }
        "notes" => {
            let scope_v = v.get("scope").cloned().unwrap_or_else(|| json!({}));
            let part = scope_v
                .get("part")
                .and_then(Value::as_str)
                .unwrap_or("notes");
            let series: Option<Vec<String>> =
                scope_v.get("series").and_then(Value::as_array).map(|a| {
                    a.iter()
                        .filter_map(|s| s.as_str().map(str::to_owned))
                        .collect()
                });
            let depth = match scope_v.get("depth") {
                Some(Value::Number(n)) => match n.as_u64() {
                    Some(d) => DepthScope::One(d as usize),
                    None => DepthScope::All,
                },
                Some(Value::Array(a)) if a.len() >= 2 => DepthScope::Range(
                    a[0].as_u64().unwrap_or(1) as usize,
                    a[1].as_u64().unwrap_or(usize::MAX as u64) as usize,
                ),
                _ => DepthScope::All,
            };
            let under = scope_v
                .get("under")
                .and_then(Value::as_str)
                .unwrap_or("all");
            let within = scope_v.get("within").and_then(Value::as_str);
            let caret = v
                .get("caret")
                .and_then(Value::as_u64)
                .and_then(|c| utf16_to_byte(text, c as usize));
            let pinned = if under != "all" && under != "caret" {
                notes.iter().position(|n| {
                    n.has_body
                        && n.deferred.is_none()
                        && has_note_id(&text[n.from..n.body_from], under)
                })
            } else {
                None
            };
            let scope = ScopeReq {
                part,
                series,
                depth,
                under,
                within,
            };
            Reply::ok(json!({
                "span": json_span_text(text, &notes, &scope, caret, pinned),
                "length": byte_to_utf16(text, text.len()),
            }))
        }
        other => Reply::fail(format!("narrowing: unknown operation {other}")),
    }
}

// ---------------------------------------------------------------- styles

/// English argument names the style commands are written with, and their
/// canonical Hebrew spelling — `styles.ts`'s `EN_ARGS`, reversed.
const STYLE_ARGS: &[(&str, &str)] = &[
    ("force", "כפה"),
    ("indent", "הזחה"),
    ("tight", "הידוק"),
    ("align", "יישור"),
    ("numbering", "מספור"),
    ("start", "התחלה"),
    ("prefix", "קידומת"),
    ("suffix", "סיומת"),
    ("dir", "כיוון"),
    ("step", "צעדים"),
    ("template_in_toc", "בתוכן_תבנית"),
    ("inset", "מרווח"),
    ("marker", "סמן"),
    ("striped", "פסים"),
    ("colour", "צבע"),
    ("header_fill", "צבע_כותרת"),
    ("rule", "קו"),
    ("underline", "קו_תחתון"),
    ("strike", "קו_חוצה"),
    ("smallcaps", "רברבתי"),
    ("display", "תצוגה"),
    ("size", "גודל"),
    ("style", "סגנון"),
    ("labels", "תוויות"),
    ("spacing", "רווח"),
    ("heights", "גבהים"),
    ("streams", "זרמים"),
    ("layout", "פריסה"),
    ("titles", "כותרות"),
    ("rule_between", "קו_בין"),
    ("weight", "משקל"),
    ("shift", "הזזה"),
    ("quote", "ציטוט"),
    ("floats", "צף"),
    ("font", "גופן"),
    ("space_before", "רווח_לפני"),
    ("space_after", "רווח_אחרי"),
    ("tracking", "מרווח_אותיות"),
    ("max_indent", "הזחה_מרבית"),
    ("body_indent", "הזחת_גוף"),
    ("number_spacing", "רווח_מספור"),
    ("stripe", "צבע_פס"),
    ("brackets", "סוגריים"),
    ("exempt", "פטור"),
    ("listed", "ברשימה"),
    ("tint", "גוון"),
    ("frame", "מסגרת"),
    ("radius", "רדיוס"),
    ("width", "רוחב"),
    ("thickness", "עובי"),
    ("sort", "מיון"),
];

fn canonical_style_key(key: &str) -> String {
    STYLE_ARGS
        .iter()
        .find(|(en, _)| *en == key)
        .map_or_else(|| key.to_string(), |(_, he)| (*he).to_string())
}

fn style_args(text: &str, facts: &Facts, from: usize, to: usize) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for (a, b) in split_args(text, facts, from, to) {
        let slice = &text[a..b];
        let Some(colon) = top_level_colon(slice, facts, a) else {
            continue;
        };
        let key = text[a..colon].trim();
        let val = text[colon + 1..b].trim();
        out.push((canonical_style_key(key), val.to_string()));
    }
    out
}

fn top_level_colon(slice: &str, facts: &Facts, base: usize) -> Option<usize> {
    let close: HashMap<usize, usize> = facts.closes.iter().copied().collect();
    let mut i = 0usize;
    let mut depth = 0usize;
    let bytes = slice.as_bytes();
    while i < bytes.len() {
        let abs = base + i;
        if let Some(&c) = close.get(&abs) {
            if c >= base && c - base < bytes.len() {
                i = c - base + 1;
                continue;
            }
        }
        match bytes[i] {
            b'[' | b'(' | b'{' => depth += 1,
            b']' | b')' | b'}' => depth = depth.saturating_sub(1),
            b':' if depth == 0 => return Some(base + i),
            _ => {}
        }
        i += 1;
    }
    None
}

fn is_name_start_c(c: char) -> bool {
    c.is_ascii_alphabetic() || ('\u{0590}'..='\u{05ff}').contains(&c) || c == '_'
}

fn is_name_ch(c: char) -> bool {
    is_name_start_c(c) || c.is_ascii_digit()
}

fn name_start_before(s: &str, end: usize) -> usize {
    let mut i = end;
    while i > 0 {
        let c = s[..i].chars().next_back().unwrap();
        if !is_name_ch(c) {
            break;
        }
        i -= c.len_utf8();
    }
    if i < end && s[i..].chars().next().is_some_and(is_name_start_c) {
        i
    } else {
        end
    }
}

fn name_end_s(s: &str, at: usize) -> usize {
    let Some(c) = s[at..].chars().next() else {
        return at;
    };
    if !is_name_start_c(c) {
        return at;
    }
    let mut e = at + c.len_utf8();
    while e < s.len() {
        let c = s[e..].chars().next().unwrap();
        if !is_name_ch(c) {
            break;
        }
        e += c.len_utf8();
    }
    e
}

/// The head of a custom-style definition on the line before an `עיצוב` call:
/// `#let name(param) =`. Returns `(name, param, start of the line in `before`)`.
fn style_head(before: &str) -> Option<(String, String, usize)> {
    let mut i = before.len();
    let skip = |i: &mut usize| {
        while *i > 0 {
            let c = before[..*i].chars().next_back().unwrap();
            if c == ' ' || c == '\t' {
                *i -= c.len_utf8();
            } else {
                break;
            }
        }
    };
    let take = |i: &mut usize, ch: char| -> bool {
        skip(i);
        if *i > 0 && before[..*i].ends_with(ch) {
            *i -= ch.len_utf8();
            true
        } else {
            false
        }
    };
    if !take(&mut i, '=') || !take(&mut i, ')') {
        return None;
    }
    skip(&mut i);
    let param_from = name_start_before(before, i);
    if param_from == i {
        return None;
    }
    let param = before[param_from..i].to_string();
    i = param_from;
    if !take(&mut i, '(') {
        return None;
    }
    skip(&mut i);
    let name_from = name_start_before(before, i);
    if name_from == i {
        return None;
    }
    let name = before[name_from..i].to_string();
    i = name_from;
    skip(&mut i);
    if i < 3 || &before[i - 3..i] != "let" {
        return None;
    }
    i -= 3;
    if i > 0 && before.as_bytes()[i - 1] == b'#' {
        i -= 1;
    }
    skip(&mut i);
    if i != 0 && before.as_bytes()[i - 1] != b'\n' {
        return None;
    }
    Some((name, param, i))
}

/// `styles`: `{text, op, pos?, name?, taken?}` — the custom styles the document
/// defines (`customs`), the paragraph style at a caret (`at`), or whether a
/// name may be used for one (`name-error`).
pub fn styles_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "styles") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let op = v.get("op").and_then(Value::as_str).unwrap_or("customs");
    let u16s = crate::docnodes::Utf16Table::new(text);
    let facts = scan_bytes(text, false);
    let calls = calls(text, &facts);
    // Every `#let name(param) = עיצוב(…)` in the document, in order.
    let mut styles: Vec<Value> = Vec::new();
    let mut ranged: Vec<(usize, usize, String)> = Vec::new();
    for c in &calls {
        if c.name != "עיצוב" && c.name != "styled" {
            continue;
        }
        let Some((a, b)) = c.args else { continue };
        let nl = text[..c.from].rfind('\n');
        let start = nl.unwrap_or(0);
        let head = style_head(&text[start..c.from]);
        let Some((name, param, at)) = head else {
            continue;
        };
        let args = style_args(text, &facts, a, b);
        let from = start + at;
        let to = b + 1;
        let lang = if c.name == "עיצוב" { "he" } else { "en" };
        let arg_obj: serde_json::Map<String, Value> = args
            .iter()
            .map(|(k, val)| (k.clone(), Value::String(val.clone())))
            .collect();
        ranged.push((from, to, name.clone()));
        styles.push(json!({
            "name": name,
            "param": param,
            "from": u16s.at(from),
            "to": u16s.at(to),
            "args": arg_obj,
            "lang": lang,
        }));
    }
    match op {
        "customs" => Reply::ok(json!({ "styles": styles })),
        "at" => {
            let pos = match pos_of(&v, text, "styles") {
                Ok(p) => p,
                Err(r) => return r,
            };
            let names: HashMap<&str, usize> = ranged
                .iter()
                .enumerate()
                .map(|(i, (_, _, n))| (n.as_str(), i))
                .collect();
            let mut best: Option<(usize, usize)> = None;
            for c in &calls {
                let Some(&si) = names.get(c.name.as_str()) else {
                    continue;
                };
                if !c.hash || pos < c.from || pos >= c.to {
                    continue;
                }
                // Innermost call wins; the definition itself does not count.
                if ranged[si].0 <= pos && pos <= ranged[si].1 {
                    continue;
                }
                if best.is_none_or(|(d, _)| c_depths(&calls, c) >= d) {
                    best = Some((c_depths(&calls, c), si));
                }
            }
            let found = best.map_or(Value::Null, |(_, si)| styles[si].clone());
            Reply::ok(json!({ "style": found }))
        }
        "name-error" => {
            let name = v.get("name").and_then(Value::as_str).unwrap_or("");
            let taken: Vec<&str> = v
                .get("taken")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            let n = name.trim();
            let error = if n.is_empty() {
                Some("styleNameEmpty")
            } else if !n.chars().next().is_some_and(is_name_start_c) || name_end_s(n, 0) != n.len()
            {
                Some("styleNameBad")
            } else if RESERVED_STYLE_NAMES.contains(&n) {
                Some("styleNameReserved")
            } else if taken.contains(&n) {
                Some("styleNameTaken")
            } else {
                None
            };
            Reply::ok(json!({ "error": error }))
        }
        other => Reply::fail(format!("styles: unknown operation {other}")),
    }
}

/// Typst's keywords, which have the shape of an identifier and cannot be bound
/// by `let`. A style named one of these compiles nowhere, and `_` is a discard
/// pattern rather than a name.
const RESERVED_STYLE_NAMES: &[&str] = &[
    "_", "as", "auto", "break", "continue", "context", "else", "false", "for", "if", "import",
    "in", "include", "let", "none", "not", "or", "and", "return", "set", "show", "true", "while",
];

/// A call's depth among the other calls, by counting enclosing ranges.
fn c_depths(calls: &[Call], c: &Call) -> usize {
    calls
        .iter()
        .filter(|o| !(o.from == c.from && o.to == c.to) && o.from <= c.from && c.to <= o.to)
        .count()
}

// ---------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;

    fn value(reply: Reply) -> Value {
        serde_json::from_str(&reply.json()).unwrap()
    }

    #[test]
    fn direction_counts_the_writers_letters_and_not_ksav_commands() {
        assert_eq!(
            value(direction_request(r#"{"text":"שלום עולם"}"#)),
            json!({"ok": true, "dir": "rtl"})
        );
        assert_eq!(
            value(direction_request(r#"{"text":"hello world"}"#)),
            json!({"ok": true, "dir": "ltr"})
        );
        assert_eq!(
            value(direction_request(r#"{"text":""}"#)),
            json!({"ok": true, "dir": "rtl"})
        );
        let en_table = r##"{"text":"#טבלה(עמודות: 2, תא[one], תא[two])"}"##;
        assert_eq!(value(direction_request(en_table))["dir"], "ltr");
    }

    #[test]
    fn outline_is_headings_in_order_with_levels_and_titles() {
        let text = "#כותרת1[ראשון]\n\n#כותרת2[שני]\n\n#שער[כותרת]\n\n#סימן(\"א\", [דיני תפילה])\n";
        let answer = value(outline_request(&json!({"text": text}).to_string()));
        let rows = answer["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 4);
        assert_eq!(
            rows[0],
            json!({"level": 1, "title": "ראשון", "from": 0, "section": true})
        );
        assert_eq!(rows[1]["level"], 2);
        assert_eq!(rows[1]["title"], "שני");
        assert_eq!(
            rows[2],
            json!({"level": 0, "title": "כותרת", "from": 30, "section": false})
        );
        assert_eq!(rows[3]["level"], 1);
        assert_eq!(rows[3]["title"], "דיני תפילה");
    }

    /// A heading written mid-line is still a heading, and Typst's own contents
    /// lists it (#501).
    #[test]
    fn a_heading_written_mid_line_is_in_the_outline() {
        let text = "שלום #כותרת1[א]\n";
        let answer = value(outline_request(&json!({"text": text}).to_string()));
        let rows = answer["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 1, "the mid-line heading is missing: {answer}");
        assert_eq!(rows[0]["level"], 1);
        assert_eq!(rows[0]["title"], "א");
        assert_eq!(rows[0]["from"], 0);
    }

    #[test]
    fn marks_are_the_collected_classes_with_their_own_words() {
        let text = "#גמרא(\"ברכות\", \"ב.\") `#ציון[x]` #הערה[y] #ציון[רמב״ם]";
        let answer = value(marks_request(&json!({"text": text}).to_string()));
        let marks = answer["marks"].as_array().unwrap();
        assert_eq!(marks.len(), 2);
        assert_eq!(marks[0]["cls"], "גמרא");
        assert_eq!(marks[0]["command"], "גמרא");
        assert_eq!(marks[0]["text"], "ברכות ב.");
        assert_eq!(marks[1]["cls"], "ציון");
        assert_eq!(marks[1]["text"], "רמב״ם");

        // The cases marks.test.mjs held while the walk was TypeScript's: an
        // English alias files under the same class, a named argument is styling
        // and not the mark's words, a name inside a string is not a mark, and a
        // mark with no words yet is still a mark.
        let alias = value(marks_request(
            &json!({"text": "#dh[Lemma] and #refmark[Rambam]"}).to_string(),
        ));
        let rows = alias["marks"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["cls"], "דיבור_המתחיל");
        assert_eq!(rows[0]["text"], "Lemma");
        assert_eq!(rows[1]["cls"], "ציון");
        assert_eq!(rows[1]["text"], "Rambam");

        let named = value(marks_request(
            &json!({"text": "#ציון(צבע: red)[רמב״ם]"}).to_string(),
        ));
        let rows = named["marks"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["text"], "רמב״ם");

        let string = value(marks_request(
            &json!({"text": "#ציון_מקור(\"#ציון בגמרא\")"}).to_string(),
        ));
        let rows = string["marks"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["text"], "#ציון בגמרא");

        let comment = value(marks_request(
            &json!({"text": "// #ציון[לא]\nגוף."}).to_string(),
        ));
        assert_eq!(comment["marks"].as_array().unwrap().len(), 0);

        let empty = value(marks_request(&json!({"text": "#גמרא[][]"}).to_string()));
        let rows = empty["marks"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["text"], "");
        assert_eq!(rows[0]["from"], 0);
        assert_eq!(rows[0]["to"], 9);
    }

    #[test]
    fn numbering_counts_a_series_and_honours_restarts() {
        let text = "#סימן[א׳]\n#סימן[ב׳]\n#סעיף[א]\n#סעיף[ב]\n#סימן[ג׳]\n";
        let answer = value(numbering_request(&json!({"text": text}).to_string()));
        let rows = answer["sequence"].as_array().unwrap();
        let wanted: Vec<&str> = rows.iter().map(|r| r["wanted"].as_str().unwrap()).collect();
        assert_eq!(wanted, ["א׳", "ב׳", "א", "ב", "ג׳"]);
        let text = "#סימן[א׳]\n#התחל_מספור\n#סימן[א׳]\n#המשך_מספור\n#סימן[ב׳]\n";
        let answer = value(numbering_request(&json!({"text": text}).to_string()));
        let wanted: Vec<&str> = answer["sequence"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["wanted"].as_str().unwrap())
            .collect();
        assert_eq!(wanted, ["א׳", "א׳", "ב׳"]);

        // The round trip and the two restarts, moved here from
        // `numbering.test.mjs` and `restarts.test.mjs` (#442).
        let mut wrong = vec![];
        for n in 1..=613u32 {
            if gematria(&hebrew_numeral(n)) != n {
                wrong.push(n);
            }
        }
        assert!(wrong.is_empty(), "numeral round trip: {wrong:?}");
        assert_eq!(hebrew_numeral(15), "טו");
        assert_eq!(hebrew_numeral(16), "טז");
        assert_eq!(gematria("פתיחה"), 0, "a word is not a numeral");
        assert_eq!(gematria("אב"), 0, "ascending letters are not a numeral");
        assert_eq!(gematria("ך"), 20);

        let d = "#הגדרות_מספור(אפס_לפי: 1)\n#כותרת1[פרק א]\n#סימן[א׳][א]\n#כותרת1[פרק ב]\n#סימן[ב׳][ב]\n";
        let answer = value(numbering_request(&json!({"text": d}).to_string()));
        assert_eq!(answer["sequence"][0]["wanted"], "א׳");
        assert_eq!(answer["sequence"][1]["wanted"], "א׳");
        let with_cfg = |t: &str| {
            let facts = scan_bytes(t, false);
            let cs = calls(t, &facts);
            let hs = headings(t, &facts, &cs);
            restart_level(t, &facts, &cs).map(|_| restarts(t, &facts, &cs, &hs, &SERIES[0]).len())
        };
        assert_eq!(with_cfg("#הגדרות_מספור(אפס_לפי: 1)\n#כותרת1[פרק]"), Some(1));
        assert_eq!(with_cfg("#הגדרות_מספור(אפס_לפי: none)\n#כותרת1[פרק]"), None);
        assert_eq!(
            with_cfg("#numbering_config(restart_by: 2)\n#כותרת1[א]\n#כותרת2[ב]\n#כותרת2[ג]"),
            Some(3)
        );
    }

    #[test]
    fn numbering_continues_a_snippet_and_resequences_the_document() {
        let siman = "#סימן[א׳][|]";
        let answer = value(numbering_request(
            &json!({"text": "", "op": "continue", "pos": 0, "snippet": siman}).to_string(),
        ));
        assert_eq!(answer["snippet"], siman);
        let one = "#סימן[א׳][דין ברכה]\n\n";
        let pos16: usize = one.chars().map(char::len_utf16).sum();
        let answer = value(numbering_request(
            &json!({"text": one, "op": "continue", "pos": pos16, "snippet": siman}).to_string(),
        ));
        assert_eq!(answer["snippet"], "#סימן[ב׳][|]");
        let bare = "#סימן[א][כותרת]\n\n";
        let pos16: usize = bare.chars().map(char::len_utf16).sum();
        let answer = value(numbering_request(
            &json!({"text": bare, "op": "continue", "pos": pos16, "snippet": siman}).to_string(),
        ));
        assert_eq!(answer["snippet"], "#סימן[ב][|]");
        // A numeric or named series is left alone.
        for text in ["#סימן[1][פתיחה]\n\n", "#סימן[פתיחה][מבוא]\n\n"] {
            let pos16: usize = text.chars().map(char::len_utf16).sum();
            let answer = value(numbering_request(
                &json!({"text": text, "op": "continue", "pos": pos16, "snippet": siman})
                    .to_string(),
            ));
            assert_eq!(answer["snippet"], siman);
        }

        let d = "#סימן[א׳][א]\n#סימן[ב׳][חדש]\n#סימן[ב׳][ב]\n#סימן[ג׳][ג]\n";
        let answer = value(numbering_request(
            &json!({"text": d, "op": "resequence"}).to_string(),
        ));
        assert_eq!(answer["changed"], 2);
        assert_eq!(
            answer["text"],
            "#סימן[א׳][א]\n#סימן[ב׳][חדש]\n#סימן[ג׳][ב]\n#סימן[ד׳][ג]\n"
        );
        let d = "#סימן[א׳][a]\n#סימן[ג׳][b]\n";
        let caret = "#סימן[א׳][a]\n#סימן["
            .chars()
            .map(char::len_utf16)
            .sum::<usize>()
            + 1;
        let answer = value(numbering_request(
            &json!({"text": d, "op": "resequence", "caret": caret}).to_string(),
        ));
        assert_eq!(answer["changed"], 1);
        assert_eq!(answer["caret"], caret);
        assert_eq!(answer["text"], "#סימן[א׳][a]\n#סימן[ב׳][b]\n");
        // Se'if still restarts inside each siman, and the caret follows a
        // numeral whose length changed.
        let d = "#סימן[א׳][א]\n#סעיף[א][x] #סעיף[ג][y]\n#סימן[ב׳][ב]\n#סעיף[ה][z]\n";
        let answer = value(numbering_request(
            &json!({"text": d, "op": "resequence"}).to_string(),
        ));
        assert!(answer["text"].as_str().unwrap().contains("#סעיף[א][z]"));
    }

    #[test]
    fn numbering_restraint_and_the_explicit_restarts() {
        let wanted = |text: &str| -> Vec<String> {
            sequence_rows(text).into_iter().map(|r| r.wanted).collect()
        };
        assert_eq!(
            wanted("#סימן[א׳][א]\n#התחל_מספור()\n#סימן[ב׳][ב]\n"),
            ["א׳", "א׳"]
        );
        let d = "#הגדרות_מספור(אפס_לפי: 1)\n#כותרת1[פרק א]\n#סימן[א׳][א]\n#כותרת1[פרק ב]\n#המשך_מספור()\n#סימן[ב׳][ב]\n";
        assert_eq!(wanted(d), ["א׳", "ב׳"]);
        assert_eq!(
            wanted("#הגדרות_מספור(אפס_לפי: 1)\n#סימן[א׳][א]\n#סימן[ב׳][ב]\n"),
            ["א׳", "ב׳"]
        );
        assert_eq!(
            wanted("#הגדרות_מספור(אפס_לפי: 1)\n#כותרת1[פרק]\n#סימן[א׳][א]\n#כותרת2[חלק]\n#סימן[ב׳][ב]\n"),
            ["א׳", "ב׳"]
        );
        assert_eq!(
            wanted("#סימן[א׳][א]\n#סעיף[א][x] #סעיף[ב][y]\n#סימן[ב׳][ב]\n#סעיף[א][z]\n"),
            ["א׳", "א", "ב", "ב׳", "א"]
        );
        assert_eq!(wanted("#siman[א׳][a]\n#siman[ג׳][b]\n"), ["א׳", "ב׳"]);
        assert_eq!(
            wanted("#סימן[פתיחה][מבוא]\n#סימן[א׳][א]\n#סימן[ב׳][ב]\n"),
            ["א׳", "ב׳"]
        );
        assert!(wanted("#סימן[1][a]\n#סימן[2][b]\n").is_empty());
        assert_eq!(
            wanted("#סימן[א׳][דיני ב׳ הפסקות]\n#סימן[ג׳][עוד]\n"),
            ["א׳", "ב׳"]
        );
        assert_eq!(
            sequence_rows("#usefont(\"#סימן\")[a]\n#סימן[ג׳][b]\n").len(),
            1
        );
        let answer = value(numbering_request(
            &json!({"text": "#סימן[א][א]\n#סימן[ג][ב]\n", "op": "resequence"}).to_string(),
        ));
        assert_eq!(answer["text"], "#סימן[א][א]\n#סימן[ב][ב]\n");
        let answer = value(numbering_request(
            &json!({"text": "#סימן[א׳][א]\n#סימן[ג׳][ג]\n#סימן[ד׳][ד]\n", "op": "resequence"})
                .to_string(),
        ));
        assert_eq!(answer["text"], "#סימן[א׳][א]\n#סימן[ב׳][ג]\n#סימן[ג׳][ד]\n");
        let answer = value(numbering_request(
            &json!({"text": "#סימן[ב׳][שני]\n#סימן[א׳][ראשון]\n", "op": "resequence"}).to_string(),
        ));
        assert_eq!(answer["text"], "#סימן[א׳][שני]\n#סימן[ב׳][ראשון]\n");
        let mid = "#סימן[א׳][א]\n\nMIDDLE\n\n#סימן[ה׳][ה]\n";
        let at: usize = mid[..mid.find("MIDDLE").unwrap()]
            .chars()
            .map(char::len_utf16)
            .sum();
        let answer = value(numbering_request(
            &json!({"text": mid, "op": "continue", "pos": at, "snippet": "#סימן[א׳][|]"})
                .to_string(),
        ));
        assert_eq!(answer["snippet"], "#סימן[ב׳][|]");
        let seif = "#סימן[א׳][א]\n\n#סעיף[א][ראשון]\n\n#סעיף[ב][שני]\n\n#סימן[ב׳][ב]\n\n";
        let cut: usize = seif[..seif.find("#סימן[ב׳]").unwrap()]
            .chars()
            .map(char::len_utf16)
            .sum();
        let answer = value(numbering_request(
            &json!({"text": seif, "op": "continue", "pos": cut, "snippet": "#סעיף[א][|]"})
                .to_string(),
        ));
        assert_eq!(answer["snippet"], "#סעיף[ג][|]");
        let end: usize = seif.chars().map(char::len_utf16).sum();
        let answer = value(numbering_request(
            &json!({"text": seif, "op": "continue", "pos": end, "snippet": "#סעיף[א][|]"})
                .to_string(),
        ));
        assert_eq!(answer["snippet"], "#סעיף[א][|]");
        for snippet in ["#הדגשה[|]", "#כותרת1[|]", "#תוכן()", "#הערה[|]"] {
            let answer = value(numbering_request(
                &json!({"text": "#סימן[א׳][x]\n", "op": "continue", "pos": 12, "snippet": snippet})
                    .to_string(),
            ));
            assert_eq!(answer["snippet"], snippet);
        }
    }

    #[test]
    fn deferred_jump_and_anchor_are_the_two_halves() {
        let text = "לפני #הערה_בשם(\"א\") ואחרי\n\n#גוף_הערה(\"א\")[הערה]";
        let v = json!({"text": text});
        let mut req = v.clone();
        req["op"] = json!("jump");
        req["pos"] = json!(5);
        let answer = value(deferred_request(&req.to_string()));
        assert_eq!(answer["jump"]["kind"], "toBody");
        assert_eq!(answer["jump"]["name"], "א");
        let mut req = v.clone();
        req["op"] = json!("anchor");
        req["pos"] = json!(5);
        let answer = value(deferred_request(&req.to_string()));
        let body_start = text.find("הערה]").unwrap();
        // bodyFrom is just inside the body's `[`.
        let body_open = text.find('[').unwrap() + 1;
        assert!(body_start >= body_open);
        assert_eq!(answer["anchor"], byte_to_utf16(text, body_open));

        // The cases `deferred.test.mjs` held while the walk was TypeScript's
        // (#442): both directions, innermost, the two missing halves, the body
        // text, the anchor remap and the English pair.
        let pair = "ראש#הערה_בשם(\"א\") סוף.\n#גוף_הערה(\"א\")[הביאור]\n";
        let at = |needle: &str, extra: usize| -> usize {
            pair[..pair.find(needle).unwrap()]
                .chars()
                .map(char::len_utf16)
                .sum::<usize>()
                + extra
        };
        let answer = value(deferred_request(
            &json!({"text": pair, "op": "jump", "pos": at("#הערה_בשם", 3)}).to_string(),
        ));
        assert_eq!(answer["jump"]["kind"], "toBody");
        assert_eq!(answer["jump"]["pos"], at("הביאור", 0));
        let answer = value(deferred_request(
            &json!({"text": pair, "op": "jump", "pos": at("#גוף_הערה", 3)}).to_string(),
        ));
        assert_eq!(answer["jump"]["kind"], "toMarker");
        assert_eq!(answer["jump"]["pos"], at("#הערה_בשם", 0));
        let answer = value(deferred_request(
            &json!({"text": pair, "op": "jump", "pos": 0}).to_string(),
        ));
        assert!(answer["jump"].is_null());
        let missing = "ראש#הערה_בשם(\"א\") סוף.";
        let pos16: usize = missing[..missing.find("בשם").unwrap()]
            .chars()
            .map(char::len_utf16)
            .sum::<usize>()
            + 1;
        let answer = value(deferred_request(
            &json!({"text": missing, "op": "jump", "pos": pos16}).to_string(),
        ));
        assert_eq!(answer["jump"]["kind"], "bodyMissing");
        assert_eq!(answer["jump"]["name"], "א");
        assert_eq!(answer["jump"]["ref"]["name"], "א");
        let orphan = "#גוף_הערה(\"א\")[הביאור]";
        let answer = value(deferred_request(
            &json!({"text": orphan, "op": "jump", "pos": 3}).to_string(),
        ));
        assert_eq!(answer["jump"]["kind"], "markerMissing");
        assert_eq!(answer["jump"]["def"]["name"], "א");
        // Innermost wins: a marker inside a body goes to its own body.
        let nested = "#גוף_הערה(\"א\")[הפירוש#הערה_בשם(\"ב\")]\n#גוף_הערה(\"ב\")[על הפירוש]";
        let npos: usize = nested[..nested.find("#הערה_בשם").unwrap()]
            .chars()
            .map(char::len_utf16)
            .sum::<usize>()
            + 3;
        let answer = value(deferred_request(
            &json!({"text": nested, "op": "jump", "pos": npos}).to_string(),
        ));
        assert_eq!(answer["jump"]["kind"], "toBody");
        assert_eq!(
            answer["jump"]["pos"],
            nested[..nested.find("על הפירוש").unwrap()]
                .chars()
                .map(char::len_utf16)
                .sum::<usize>()
        );
        let answer = value(deferred_request(
            &json!({"text": pair, "op": "body", "name": "א"}).to_string(),
        ));
        assert_eq!(answer["body"], "הביאור");
        let answer = value(deferred_request(
            &json!({"text": pair, "op": "body", "name": "ב"}).to_string(),
        ));
        assert!(answer["body"].is_null());
        // The anchor remaps a marker and a body head, and declines inside prose
        // and on a marker with no body or an empty one.
        let answer = value(deferred_request(
            &json!({"text": pair, "op": "anchor", "pos": at("#הערה_בשם", 3)}).to_string(),
        ));
        assert_eq!(answer["anchor"], at("הביאור", 0));
        let answer = value(deferred_request(
            &json!({"text": pair, "op": "anchor", "pos": at("#גוף_הערה", 2)}).to_string(),
        ));
        assert_eq!(answer["anchor"], at("הביאור", 0));
        let answer = value(deferred_request(
            &json!({"text": pair, "op": "anchor", "pos": at("הביאור", 2)}).to_string(),
        ));
        assert!(answer["anchor"].is_null());
        let empty = "#הערה_בשם(\"א\")\n#גוף_הערה(\"א\")[]\n";
        let answer = value(deferred_request(
            &json!({"text": empty, "op": "anchor", "pos": 3}).to_string(),
        ));
        assert!(answer["anchor"].is_null());
        let en = "a#note_named(\"1\")\n#note_body(\"1\")[see Rashi]\n";
        let answer = value(deferred_request(
            &json!({"text": en, "op": "anchor", "pos": 3}).to_string(),
        ));
        assert_eq!(
            answer["anchor"],
            en[..en.find("see Rashi").unwrap()]
                .chars()
                .map(char::len_utf16)
                .sum::<usize>()
        );
    }

    #[test]
    fn tags_answer_the_opener_and_the_innermost_containing() {
        let text = "#הערה[א #הדגשה[ב] ג]";
        let mut req = json!({"text": text, "op": "at-opener", "pos": 5});
        let answer = value(tags_request(&req.to_string()));
        assert_eq!(answer["tag"]["name"], "הערה");
        assert_eq!(answer["tag"]["body"]["from"], 6);
        assert_eq!(answer["tag"]["closed"], true);
        req["op"] = json!("containing");
        req["pos"] = json!(15);
        let answer = value(tags_request(&req.to_string()));
        assert_eq!(answer["tag"]["name"], "הדגשה");
    }

    #[test]
    fn validity_names_a_refused_setting() {
        let answer = value(validity_request(r#"{"setup":{"size_pt": 900}}"#));
        assert_eq!(answer["valid"], false);
        assert_eq!(answer["refusals"][0]["key"], "size_pt");
        let answer = value(validity_request(r#"{"setup":{"size_pt": 12}}"#));
        assert_eq!(answer["valid"], true);
    }

    #[test]
    fn brackets_encloses_moves_out_and_heals() {
        let text = "שלום #הדגשה[עולם";
        let req = json!({"text": text, "op": "enclosing", "pos": 15});
        let answer = value(brackets_request(&req.to_string()));
        assert_eq!(answer["groups"][0]["ch"], "[");
        let req = json!({"text": "א [ב (ג)] ד", "op": "move-out", "pos": 6});
        let answer = value(brackets_request(&req.to_string()));
        assert_eq!(answer["target"], text_u16("א [ב (ג)] ד", 9));
        let req = json!({"text": "א [ב", "op": "analyze"});
        let answer = value(brackets_request(&req.to_string()));
        assert_eq!(answer["problems"][0]["kind"], "unclosed");
        assert_eq!(answer["healed"], "א [ב]");

        // The linter's other two findings moved here from `bracket-lint.ts`
        // (#442, #443): a structural child outside its parent, and a list
        // written in its body brackets with the argument form offered.
        let orphan = "יתום: #פריט[בודד]\n#טבלה(עמודות: 1, תא[ב])";
        let answer = value(brackets_request(
            &json!({"text": orphan, "op": "analyze"}).to_string(),
        ));
        let orphans = answer["orphans"].as_array().unwrap();
        assert_eq!(orphans.len(), 1);
        assert_eq!(orphans[0]["name"], "פריט");
        assert_eq!(orphans[0]["from"], 6);
        assert_eq!(orphans[0]["to"], 11);
        // A child where it belongs is quiet.
        let placed = "#רשימה(פריט[א], פריט[ב])\n#טבלה(עמודות: 1, כותרת_תא[א], תא[ב], מיזוג(2)[ג])";
        let answer = value(brackets_request(
            &json!({"text": placed, "op": "analyze"}).to_string(),
        ));
        assert!(answer["orphans"].as_array().unwrap().is_empty());

        let bracketed = "#רשימה[#פריט[אלף] #פריט[בית]]\n#רשימה(פריט[א], פריט[ב])";
        let answer = value(brackets_request(
            &json!({"text": bracketed, "op": "analyze"}).to_string(),
        ));
        let lists = answer["lists"].as_array().unwrap();
        assert_eq!(lists.len(), 1);
        assert_eq!(lists[0]["name"], "רשימה");
        assert_eq!(lists[0]["text"], "#רשימה(פריט[אלף], פריט[בית])");

        // #487: the offer is withheld for every list whose argument-form
        // rewrite would drop text — loose prose between the items, a second
        // body on an item, or an item's own arguments.
        for lossy in [
            "#רשימה[לפני #פריט[אלף] באמצע #פריט[בית] אחרי]",
            "#רשימה[#פריט[אלף][המשך] #פריט[בית]]",
            "#רשימה[#פריט(סמן: [–])[אלף] #פריט[בית]]",
        ] {
            let answer = value(brackets_request(
                &json!({"text": lossy, "op": "analyze"}).to_string(),
            ));
            assert!(
                answer["lists"].as_array().unwrap().is_empty(),
                "a list that would lose text was offered the conversion: {lossy}"
            );
        }
    }

    fn text_u16(_t: &str, byte: usize) -> usize {
        byte
    }

    #[test]
    fn heading_edit_promotes_demotes_and_reads_the_level_under() {
        let text = "#כותרת2[שני]\n\nגוף\n";
        let mut req = json!({"text": text, "pos": 3, "op": "promote"});
        let answer = value(heading_edit_request(&req.to_string()));
        assert_eq!(answer["edit"]["text"], "#כותרת1[שני]\n\nגוף\n");
        req["op"] = json!("demote");
        let answer = value(heading_edit_request(&req.to_string()));
        assert_eq!(answer["edit"]["text"], "#כותרת3[שני]\n\nגוף\n");
        let req = json!({"text": text, "pos": 18, "op": "level-under"});
        let answer = value(heading_edit_request(&req.to_string()));
        assert_eq!(answer["level"], 3);
    }

    /// `headings` hands the client the same list every operation is decided
    /// from, so the view needs no reader of its own (#444).
    #[test]
    fn heading_edit_lists_the_headings_with_their_ranges() {
        let text = "#כותרת1[ראשי]\n\nגוף\n\n#סימן(\"א\", [דיני תפילה])\n";
        let answer = heading(text, 0, "headings", json!({}));
        let rows = answer["headings"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["level"], 1);
        assert_eq!(rows[0]["levelFixed"], false);
        assert_eq!(rows[0]["name"], "כותרת1");
        assert_eq!(rows[0]["from"], 0);
        assert_eq!(rows[0]["bodyFrom"], at16(text, text.find('[').unwrap() + 1));
        // A heading whose level the prelude pins says so, and carries its
        // argument list where the other has none.
        assert_eq!(rows[1]["levelFixed"], true);
        assert_eq!(rows[1]["level"], 1);
        assert_eq!(rows[1]["lang"], "he");
        assert!(rows[1]["argsFrom"].is_u64());
        assert!(rows[0]["argsFrom"].is_null());
    }

    /// A byte offset in a string, as the UTF-16 offset the wire speaks.
    fn at16(text: &str, byte: usize) -> usize {
        text[..byte].chars().map(char::len_utf16).sum()
    }

    fn heading(text: &str, pos: usize, op: &str, extra: Value) -> Value {
        let mut req = json!({ "text": text, "pos": pos, "op": op });
        if let (Some(dst), Some(src)) = (req.as_object_mut(), extra.as_object()) {
            for (k, v) in src {
                dst.insert(k.clone(), v.clone());
            }
        }
        value(heading_edit_request(&req.to_string()))
    }

    /// Every answer is an offset into the document as the client counts it, and
    /// the caret is an offset into the *new* text (#444).
    #[test]
    fn heading_edit_answers_in_utf16_offsets() {
        let text = "#כותרת2[א]";
        let answer = heading(text, 2, "promote", json!({}));
        assert_eq!(answer["edit"]["text"], "#כותרת1[א]");
        // `#כותרת1[` is eight UTF-16 units, and the caret sits inside the brackets.
        assert_eq!(answer["edit"]["caret"], 8);
        let answer = heading(text, 2, "demote", json!({}));
        assert_eq!(answer["edit"]["text"], "#כותרת3[א]");
        // One level shallower than the shallowest is a refusal, not a rewrite.
        let answer = heading("#כותרת1[א]", 2, "promote", json!({}));
        assert!(answer["edit"].is_null());
        // `set-level` names the level; level 9 is written in the generic form.
        let answer = heading(text, 2, "set-level", json!({"level": 9}));
        assert_eq!(answer["edit"]["text"], "#כותרת(רמה: 9)[א]");
    }

    /// Re-levelling a heading changes its level and nothing else: the
    /// arguments the writer put on the call stay where they are (#485's class).
    #[test]
    fn heading_edit_keeps_a_headings_arguments_when_it_re_levels() {
        let answer = heading("#כותרת2(בתוכן: false)[שני]", 2, "promote", json!({}));
        assert_eq!(answer["edit"]["text"], "#כותרת1(בתוכן: false)[שני]");
        let answer = heading("#h2(outlined: false)[two]", 2, "demote", json!({}));
        assert_eq!(answer["edit"]["text"], "#h3(outlined: false)[two]");
        let answer = heading("#כותרת(רמה: 2, בתוכן: false)[שני]", 2, "demote", json!({}));
        assert_eq!(answer["edit"]["text"], "#כותרת(רמה: 3, בתוכן: false)[שני]");
        // Crossing past the named levels replaces the name and adds the level
        // argument beside the one the writer wrote.
        let answer = heading("#כותרת6[שש]", 2, "demote", json!({}));
        assert_eq!(answer["edit"]["text"], "#כותרת(רמה: 7)[שש]");
        let answer = heading("#כותרת6(בתוכן: false)[שש]", 2, "demote", json!({}));
        assert_eq!(answer["edit"]["text"], "#כותרת(רמה: 7, בתוכן: false)[שש]");
    }

    #[test]
    fn heading_edit_moves_a_section_with_its_subsections_and_keeps_the_gap() {
        let text = "#כותרת1[א]\n\nגוף א\n\n#כותרת1[ב]\n\nגוף ב\n";
        let pos = at16(text, text.find('ג').unwrap());
        let answer = heading(text, pos, "move", json!({"by": 1}));
        assert_eq!(
            answer["edit"]["text"],
            "#כותרת1[ב]\n\nגוף ב\n\n#כותרת1[א]\n\nגוף א\n"
        );
        let back = answer["edit"]["text"].as_str().unwrap();
        // The section that moved down is now the second one, and moving it back
        // up is the same exchange from the other side.
        let pos = at16(back, back.find('א').unwrap());
        let answer = heading(back, pos, "move", json!({"by": -1}));
        assert_eq!(answer["edit"]["text"], text);
        // The first section has nothing above it to exchange with.
        let answer = heading(text, 1, "move", json!({"by": -1}));
        assert!(answer["edit"].is_null());
    }

    #[test]
    fn heading_edit_deletes_a_section_and_unwraps_a_heading() {
        let text = "#כותרת1[א]\n\nגוף א\n\n#כותרת1[ב]\n\nגוף ב\n";
        let answer = heading(text, 1, "delete", json!({}));
        assert_eq!(answer["edit"]["text"], "#כותרת1[ב]\n\nגוף ב\n");
        let answer = heading("#כותרת1[שלום]", 1, "unwrap", json!({}));
        assert_eq!(answer["edit"]["text"], "שלום");
        assert_eq!(answer["edit"]["caret"], 4);
        // A heading whose level the prelude pins carries an argument that
        // unwrapping would throw away, so it is refused.
        let fixed = "#סימן(\"א\", [דיני תפילה])";
        let answer = heading(fixed, 1, "unwrap", json!({}));
        assert!(answer["edit"].is_null());
    }

    #[test]
    fn heading_edit_makes_a_heading_of_the_line_in_hand() {
        let answer = heading("שלום\n", 2, "make", json!({"level": 2}));
        assert_eq!(answer["edit"]["text"], "#כותרת2[שלום]\n");
        assert_eq!(answer["edit"]["caret"], 12);
        let answer = heading("hello\n", 2, "make", json!({"level": 3}));
        assert_eq!(answer["edit"]["text"], "#h3[hello]\n");
        // A line that is already another command is left alone.
        let answer = heading("#הדגשה[א]\n", 3, "make", json!({"level": 2}));
        assert!(answer["edit"].is_null());
        // The heading the caret is *on* is re-levelled, not wrapped again.
        let answer = heading("#כותרת2[א]", 2, "make", json!({"level": 1}));
        assert_eq!(answer["edit"]["text"], "#כותרת1[א]");
    }

    #[test]
    fn heading_edit_reads_the_contents_and_marks_a_heading_out_of_it() {
        let text = "#כותרת1[א]\n\n#תוכן(עומק: 2)\n";
        let answer = value(heading_edit_request(
            &json!({"text": text, "op": "contents-depth"}).to_string(),
        ));
        assert_eq!(answer["depth"], 2);
        let answer = value(heading_edit_request(
            &json!({"text": text, "op": "set-contents-depth"}).to_string(),
        ));
        assert_eq!(answer["edit"]["text"], "#כותרת1[א]\n\n#תוכן()\n");
        let answer = value(heading_edit_request(
            &json!({"text": "#תוכן()\n", "op": "set-contents-depth", "depth": 3}).to_string(),
        ));
        assert_eq!(answer["edit"]["text"], "#תוכן(עומק: 3)\n");
        // A heading with no argument list gets one after its name …
        let marked = heading("#כותרת1[א]", 2, "toggle-in-contents", json!({}));
        assert_eq!(marked["edit"]["text"], "#כותרת1(בתוכן: false)[א]");
        let out = marked["edit"]["text"].as_str().unwrap();
        let answer = heading(out, 2, "in-contents", json!({}));
        assert_eq!(answer["inContents"], false);
        // … and putting it back strips the argument and the empty `()` with it.
        let back = heading(out, 2, "toggle-in-contents", json!({}));
        assert_eq!(back["edit"]["text"], "#כותרת1[א]");
        let answer = heading("#כותרת1[א]", 2, "in-contents", json!({}));
        assert_eq!(answer["inContents"], true);
    }

    /// A heading that says `בתוכן: true` in so many words is put out of the
    /// contents by changing that word, not by writing a second `בתוכן` beside
    /// it — a duplicate argument stops the compile.
    #[test]
    fn heading_edit_flips_an_explicit_contents_argument_in_place() {
        let answer = heading(
            "#כותרת1(בתוכן: true)[א]",
            2,
            "toggle-in-contents",
            json!({}),
        );
        assert_eq!(answer["edit"]["text"], "#כותרת1(בתוכן: false)[א]");
        let answer = heading(
            "#h2(outlined: true)[two]",
            2,
            "toggle-in-contents",
            json!({}),
        );
        assert_eq!(answer["edit"]["text"], "#h2(outlined: false)[two]");
        // And the result reads as out of the contents, so a second press puts
        // it back instead of adding another argument.
        let text = answer["edit"]["text"].as_str().unwrap();
        let back = heading(text, 2, "toggle-in-contents", json!({}));
        assert_eq!(back["edit"]["text"], "#h2[two]");
    }

    /// A heading written inside a box or a note is a section of that container:
    /// its end is the container's closing bracket and not the next heading of
    /// the sefer. Deleting past the bracket left a document that no longer
    /// compiles, and moving past it carried the section out of its box.
    #[test]
    fn heading_edit_keeps_a_container_when_a_boxed_section_is_deleted_or_moved() {
        let boxed = "#תיבה[\n#כותרת1[א]\nגוף\n]\n#כותרת1[ב]\nטקסט\n";
        let pos = at16(boxed, boxed.find('ג').unwrap());
        let answer = heading(boxed, pos, "delete", json!({}));
        assert_eq!(answer["edit"]["text"], "#תיבה[\n]\n#כותרת1[ב]\nטקסט\n");
        let answer = heading(boxed, pos, "move", json!({"by": 1}));
        assert!(answer["edit"].is_null());
        // The other way round: a heading outside the box has no neighbour in it.
        let outside = "#כותרת1[א]\n#תיבה[\n#כותרת1[ב]\nגוף\n]\n";
        let answer = heading(outside, 2, "move", json!({"by": 1}));
        assert!(answer["edit"].is_null());
        // A heading inside a box is not where a section outside the box ends:
        // cutting the span there left the box's opening gone and its `]` behind.
        let around = "#כותרת1[א]\n#תיבה[\n#כותרת1[ב]\nגוף\n]\n#כותרת1[ג]\n";
        let answer = heading(around, 2, "delete", json!({}));
        assert_eq!(answer["edit"]["text"], "#כותרת1[ג]\n");
        // Two sections inside the same box still exchange with each other.
        let inside = "#תיבה[\n#כותרת1[א]\n\n#כותרת1[ב]\n]\n";
        let answer = heading(inside, 9, "move", json!({"by": 1}));
        assert_eq!(
            answer["edit"]["text"],
            "#תיבה[\n#כותרת1[ב]\n\n#כותרת1[א]\n]\n"
        );
    }

    /// Deleting a section tidies the blank lines at the seam it leaves and
    /// nowhere else: a document's own run of blank lines — in another chapter,
    /// in a note, in a block of code — is not the edit's to rewrite.
    #[test]
    fn heading_edit_deletes_a_section_without_touching_blank_lines_elsewhere() {
        let text = "#כותרת1[א]\n\nפסקה\n\n\n\nפסקה שנייה\n\n#כותרת1[ב]\n\nגוף ב\n";
        let pos = at16(text, text.find("גוף ב").unwrap());
        let answer = heading(text, pos, "delete", json!({}));
        assert_eq!(
            answer["edit"]["text"],
            "#כותרת1[א]\n\nפסקה\n\n\n\nפסקה שנייה\n\n"
        );
    }

    #[test]
    fn heading_edit_says_which_operations_the_caret_can_run() {
        let two = "#כותרת1[א]\n\nגוף\n\n#כותרת1[ב]\n";
        let can = |text: &str, pos: usize, action: &str, extra: Value| -> bool {
            let mut req = json!({ "text": text, "pos": pos, "op": "can", "action": action });
            if let (Some(dst), Some(src)) = (req.as_object_mut(), extra.as_object()) {
                for (k, v) in src {
                    dst.insert(k.clone(), v.clone());
                }
            }
            value(heading_edit_request(&req.to_string()))["enabled"]
                .as_bool()
                .unwrap_or(false)
        };
        assert!(can("#כותרת2[א]", 2, "promote", json!({})));
        assert!(!can("#כותרת1[א]", 2, "promote", json!({})));
        assert!(can(two, 1, "move", json!({"by": 1})));
        assert!(!can(two, 1, "move", json!({"by": -1})));
        assert!(can(two, 1, "delete", json!({})));
        assert!(!can("שלום\n", 1, "delete", json!({})));
        assert!(can("שלום\n", 1, "make", json!({"level": 2})));
        assert!(!can("#הדגשה[א]\n", 2, "make", json!({"level": 2})));
        assert!(!can("#סימן(\"א\", [דיני תפילה])", 1, "unwrap", json!({})));
        assert!(can(two, 1, "toggle-in-contents", json!({})));
        assert!(!can("#תוכן()\n", 1, "add-contents", json!({})));
        assert!(can(two, 1, "add-contents", json!({})));
    }

    #[test]
    fn narrowing_returns_the_pieces_a_notes_scope_takes() {
        let text = "לפני #הערה[ראשונה] ואחר #הערה[שנייה]";
        let req = json!({"text": text, "scope": {"part": "notes"}});
        let answer = value(narrowing_request(&req.to_string()));
        let pieces = answer["span"]["pieces"].as_array().unwrap();
        assert_eq!(pieces.len(), 2);
        assert!(pieces[0]["label"].as_str().unwrap().ends_with(" 1"));
        assert!(pieces[1]["label"].as_str().unwrap().ends_with(" 2"));
        let caret16: usize = text[..text.find("ראשונה").unwrap() + 2]
            .chars()
            .map(char::len_utf16)
            .sum();
        let req =
            json!({"text": text, "scope": {"part": "notes", "under": "caret"}, "caret": caret16});
        let answer = value(narrowing_request(&req.to_string()));
        // `under: caret` takes the notes hanging off the caret's note; this one
        // holds none, so the list is empty rather than holding the note itself.
        assert_eq!(answer["span"]["pieces"].as_array().unwrap().len(), 0);
        let nested = "x #הערה[א #הערה[ב]]";
        let pos = nested.find("א").unwrap();
        let pos16: usize = nested[..pos].chars().map(char::len_utf16).sum();
        let req =
            json!({"text": nested, "scope": {"part": "notes", "under": "caret"}, "caret": pos16});
        let answer = value(narrowing_request(&req.to_string()));
        assert_eq!(answer["span"]["pieces"].as_array().unwrap().len(), 1);
        let req = json!({"text": text, "op": "note", "id": "n1"});
        let answer = value(narrowing_request(&req.to_string()));
        assert_eq!(answer["span"]["gone"], true);
    }

    #[test]
    fn a_pinned_note_title_reads_the_words_of_its_own_body() {
        let text = "פתיחה #הערה(מזהה: \"n1\")[תוכן ראשון ושני] סוף";
        let answer = value(narrowing_request(
            &json!({"text": text, "op": "note", "id": "n1"}).to_string(),
        ));
        assert_eq!(answer["span"]["gone"], Value::Null);
        assert_eq!(answer["span"]["title"], "תוכן ראשון ושני");
        assert_eq!(
            answer["span"]["from"],
            byte_to_utf16(text, text.find("תוכן").unwrap())
        );
        assert_eq!(
            answer["span"]["to"],
            byte_to_utf16(text, text.find(']').unwrap())
        );
    }

    #[test]
    fn styles_read_the_custom_styles_and_the_one_at_a_caret() {
        let text = "#let דבר(תוכן) = עיצוב(גודל: 12pt, נטוי: true)\n\n#דבר[שלום]\n";
        let answer = value(styles_request(&json!({"text": text}).to_string()));
        let styles = answer["styles"].as_array().unwrap();
        assert_eq!(styles.len(), 1);
        assert_eq!(styles[0]["name"], "דבר");
        assert_eq!(styles[0]["param"], "תוכן");
        assert_eq!(styles[0]["args"]["גודל"], "12pt");
        let pos16: usize = text[..text.find("שלום").unwrap()]
            .chars()
            .map(char::len_utf16)
            .sum();
        let req = json!({"text": text, "op": "at", "pos": pos16});
        let answer = value(styles_request(&req.to_string()));
        assert_eq!(answer["style"]["name"], "דבר");
        let req = json!({"text": text, "op": "name-error", "name": "דבר", "taken": ["דבר"]});
        let answer = value(styles_request(&req.to_string()));
        assert_eq!(answer["error"], "styleNameTaken");
        let req = json!({"text": text, "op": "name-error", "name": "let", "taken": []});
        let answer = value(styles_request(&req.to_string()));
        assert_eq!(answer["error"], "styleNameReserved");
        let req = json!({"text": text, "op": "name-error", "name": "letter", "taken": []});
        let answer = value(styles_request(&req.to_string()));
        assert_eq!(answer["error"], Value::Null);
    }

    #[test]
    fn garbage_requests_are_refusals() {
        for input in ["not json", "{}", r#"{"text": 7}"#] {
            let answer: Value = serde_json::from_str(&direction_request(input).json()).unwrap();
            assert_eq!(answer["ok"], false);
            assert!(answer["error"].is_string());
        }
        let answer: Value =
            serde_json::from_str(&marks_request(r#"{"text": "x", "pos": 9}"#).json()).unwrap();
        // `marks` has no pos, so this is an answer and not a refusal.
        assert_eq!(answer["ok"], true);
        let answer: Value =
            serde_json::from_str(&brackets_request(r#"{"text":"x","op":"nope"}"#).json()).unwrap();
        assert_eq!(answer["ok"], false);
    }

    /// Hebrew+nikud (2 bytes, 1 UTF-16 unit) and an emoji (4 bytes, 2 units)
    /// make the two coordinate systems disagree; the services slice in bytes
    /// and answer in UTF-16 (#443).
    #[test]
    fn hebrew_nikud_and_astral_offsets_are_utf16_on_the_wire() {
        let u16_at =
            |text: &str, byte: usize| -> usize { text[..byte].chars().map(char::len_utf16).sum() };
        let text = "😀 שָׁלוֹם\n#כותרת1[פֶּרֶק]\n#ציון[טֶקְסְט]\n";

        let outline = value(outline_request(&json!({"text": text}).to_string()));
        let row = &outline["rows"][0];
        assert_eq!(
            row["from"],
            u16_at(text, text.find("#כותרת1").unwrap()),
            "{outline}"
        );
        assert_eq!(row["title"], "פֶּרֶק");

        let marks = value(marks_request(&json!({"text": text}).to_string()));
        let mark = &marks["marks"][0];
        let mark_from = text.find("#ציון").unwrap();
        let mark_to = text.find("טֶקְסְט").unwrap() + "טֶקְסְט".len() + 1;
        assert_eq!(mark["from"], u16_at(text, mark_from), "{marks}");
        assert_eq!(mark["to"], u16_at(text, mark_to), "{marks}");
        assert_eq!(mark["text"], "טֶקְסְט");

        let deferred_text = "😀 לִפְנֵי #הערה_בשם(\"א\") וְאַחַר #גוף_הערה(\"א\")[תּוֹכֵן]";
        let deferred = value(deferred_request(
            &json!({"text": deferred_text, "op": "scan"}).to_string(),
        ));
        assert_eq!(
            deferred["refs"][0]["from"],
            u16_at(deferred_text, deferred_text.find("#הערה_בשם").unwrap()),
            "{deferred}"
        );
        assert_eq!(
            deferred["defs"][0]["bodyFrom"],
            u16_at(deferred_text, deferred_text.find("תּוֹכֵן").unwrap()),
            "{deferred}"
        );
    }

    /// `narrowing`'s `note` op asks `words` for the note body's title; the
    /// note row is in bytes and `words` speaks UTF-16 at its edge (#443).
    #[test]
    fn narrowing_a_pinned_note_reads_its_words_at_utf16_offsets() {
        let u16_at =
            |text: &str, byte: usize| -> usize { text[..byte].chars().map(char::len_utf16).sum() };
        let text = "😀 שָׁלוֹם #הערה(מזהה: \"n1\")[תּוֹכֵן 😀] סוֹף";
        let answer = value(narrowing_request(
            &json!({"text": text, "op": "note", "id": "n1"}).to_string(),
        ));
        let span = &answer["span"];
        assert_eq!(
            span["from"],
            u16_at(text, text.find("תּוֹכֵן").unwrap()),
            "{answer}"
        );
        assert_eq!(
            span["to"],
            u16_at(text, text.find("] סוֹף").unwrap()),
            "{answer}"
        );
        // The anchor is the note's marker, not its body: the pane narrows to
        // the body and the anchor says where the note stands in the document.
        assert_eq!(
            span["anchor"],
            u16_at(text, text.find("#הערה").unwrap()),
            "{answer}"
        );
        assert_eq!(span["title"], "תּוֹכֵן 😀");
    }

    #[test]
    fn gershayim_inside_a_number_is_not_a_mismatch() {
        // A sefer numbered the way a sefer is printed: א׳, ב׳ … י׳, then י״א.
        // The mark moves *inside* the number once it has two letters.
        let rows = |text: &str| -> Vec<(String, String)> {
            sequence_rows(text)
                .into_iter()
                .map(|r| (r.written, r.wanted))
                .collect()
        };
        let correct = "#סימן[א׳][א]\n#סימן[ב׳][ב]\n#סימן[ג׳][ג]\n#סימן[ד׳][ד]\n#סימן[ה׳][ה]\n#סימן[ו׳][ו]\n#סימן[ז׳][ז]\n#סימן[ח׳][ח]\n#סימן[ט׳][ט]\n#סימן[י׳][י]\n#סימן[י״א][יא]\n";
        let got = rows(correct);
        assert!(
            got.iter().all(|(w, want)| w == want),
            "a correct gershayim series was reported out of sequence: {got:?}"
        );
        let wrong = correct.replace("י״א", "י״ב");
        assert_eq!(rows(&wrong).last().unwrap().1, "י״א");
        let answer = value(numbering_request(
            &json!({ "text": wrong, "op": "resequence" }).to_string(),
        ));
        assert!(answer["text"].as_str().unwrap().contains("#סימן[י״א][יא]"));
    }

    #[test]
    fn a_restart_for_another_named_series_does_not_restart_a_siman() {
        let text = "#סימן[א׳][א]\n#התחל_מספור(שם: \"דעות\")\n#סימן[ב׳][ב]\n";
        let wanted: Vec<String> = sequence_rows(text).into_iter().map(|r| r.wanted).collect();
        assert_eq!(
            wanted,
            ["א׳", "ב׳"],
            "a named-series restart reset the simanim"
        );
        let answer = value(numbering_request(
            &json!({ "text": text, "op": "resequence" }).to_string(),
        ));
        assert_eq!(answer["changed"], 0, "{answer}");
    }

    #[test]
    fn continuing_a_gershayim_series_keeps_its_gershayim() {
        let text = "#סימן[א׳][א]\n#סימן[י״א][יא]\n\n";
        let end: usize = text.chars().map(char::len_utf16).sum();
        let answer = value(numbering_request(
            &json!({ "text": text, "op": "continue", "pos": end, "snippet": "#סימן[א׳][|]" })
                .to_string(),
        ));
        assert_eq!(answer["snippet"], "#סימן[י״ב][|]");
    }
}
