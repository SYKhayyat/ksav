//! The document questions whose answers used to live in the view (#442, #444).
//!
//! Each service here is one decision `app/src` made in TypeScript, answered by
//! the engine from the same lexical scan the rest of the core reads. Offsets in
//! and out are UTF-16, as in `scan.rs`, `words.rs` and `noteindex.rs`.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::scan::{scan_pass, Context, Facts};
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
    if text.is_ascii() {
        return byte.min(text.len());
    }
    text[..byte.min(text.len())]
        .chars()
        .map(char::len_utf16)
        .sum()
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

fn is_letter(c: char) -> bool {
    c.is_alphabetic() || c == '_'
}

fn is_mark(c: char) -> bool {
    matches!(c as u32,
        0x0300..=0x036f | 0x0591..=0x05bd | 0x05bf | 0x05c1..=0x05c2 |
        0x05c4..=0x05c5 | 0x05c7 | 0x0610..=0x061a | 0x064b..=0x065f |
        0x0670 | 0x06d6..=0x06dc | 0x06df..=0x06e4 | 0x06e7..=0x06e8 |
        0x06ea..=0x06ed | 0x20d0..=0x20f0 | 0xfe00..=0xfe0f | 0xfe20..=0xfe2f)
}

fn near_is_letter(c: char) -> bool {
    is_letter(c) || is_mark(c)
}

fn mostly_hebrew(text: &str) -> bool {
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

const MAX_LEVEL: u32 = 9;
const MAX_NAMED_LEVEL: u32 = 6;

#[derive(Debug, Clone)]
struct Heading {
    from: usize,
    to: usize,
    body_from: usize,
    level: u32,
    level_fixed: bool,
    name: String,
    lang: &'static str,
    /// The title groups: the first body, or the content arguments of a fixed head.
    title_groups: Vec<(usize, usize)>,
}

fn heading_kind(name: &str) -> Option<(Option<u32>, bool)> {
    match name {
        "סימן" | "siman" => return Some((Some(1), true)),
        "כותרת1" | "h1" => return Some((Some(1), false)),
        "כותרת2" | "h2" => return Some((Some(2), false)),
        "כותרת3" | "h3" => return Some((Some(3), false)),
        "כותרת4" | "h4" => return Some((Some(4), false)),
        "כותרת5" | "h5" => return Some((Some(5), false)),
        "כותרת6" | "h6" => return Some((Some(6), false)),
        "כותרת" | "hlevel" => return Some((None, false)),
        _ => None,
    }
}

fn title_heading_name(name: &str) -> bool {
    matches!(name, "שער" | "title" | "תת_שער" | "subtitle")
}

fn level_arg(text: &str, from: usize, to: usize) -> Option<u32> {
    let s = &text[from..to];
    let mut at = 0usize;
    while at < s.len() {
        let after = at == 0 || s.as_bytes().get(at.wrapping_sub(1)) == Some(&b',');
        if after {
            let mut j = at;
            while j < s.len() && (s.as_bytes()[j] == b' ' || s.as_bytes()[j] == b'\t' || s.as_bytes()[j] == b'\n') {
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
                        return s[start..m].parse::<u32>().ok();
                    }
                }
            }
        }
        at += s[at..].chars().next().map_or(1, char::len_utf8);
    }
    None
}

fn headings(text: &str, facts: &Facts, calls: &[Call]) -> Vec<Heading> {
    let mut out = Vec::new();
    for c in calls {
        let Some((named, fixed)) = heading_kind(&c.name) else { continue };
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
                for (ga, gb) in split_args(text, facts, a, b) {
                    let mut from = ga;
                    let mut to = gb;
                    while from < to && text[from..].chars().next().is_some_and(char::is_whitespace) {
                        from += text[from..].chars().next().unwrap().len_utf8();
                    }
                    while to > from && text[..to].chars().next_back().is_some_and(char::is_whitespace) {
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
        out.push(Heading {
            from: c.from,
            to: c.to,
            body_from,
            level,
            level_fixed: fixed,
            name: c.name.clone(),
            lang: lang_of(&c.name),
            title_groups,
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

fn starts_its_line(text: &str, from: usize) -> bool {
    text[line_start(text, from)..from].trim().is_empty()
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
    let facts = scan_pass(text, false);
    let calls = calls(text, &facts);
    let hs = headings(text, &facts, &calls);
    let by_from: HashMap<usize, &Heading> = hs.iter().map(|h| (h.from, h)).collect();
    let mut rows = Vec::new();
    for c in &calls {
        if !starts_its_line(text, c.from) {
            continue;
        }
        if let Some(h) = by_from.get(&c.from) {
            rows.push(json!({
                "level": h.level,
                "title": title_of(text, c, Some(h)),
                "from": byte_to_utf16(text, line_start(text, c.from)),
                "section": true,
            }));
        } else if title_heading_name(&c.name) {
            rows.push(json!({
                "level": 0,
                "title": title_of(text, c, None),
                "from": byte_to_utf16(text, line_start(text, c.from)),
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
    let Some(&first) = chars.peek() else { return false };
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

fn own_words(text: &str, facts: &Facts, c: &Call) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some((a, b)) = c.args {
        for (ga, gb) in split_args(text, facts, a, b) {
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
    let facts = scan_pass(text, false);
    let calls = calls(text, &facts);
    let mut marks = Vec::new();
    for c in &calls {
        if !c.hash {
            continue;
        }
        let Some(cls) = mark_class(&c.name) else { continue };
        marks.push(json!({
            "cls": cls,
            "command": c.name,
            "from": byte_to_utf16(text, c.from),
            "to": byte_to_utf16(text, c.to),
            "text": own_words(text, &facts, c),
        }));
    }
    Reply::ok(json!({ "marks": marks }))
}

// ---------------------------------------------------------------- the numbering

const HEBREW_VALUES: &[(char, u32)] = &[
    ('ת', 400), ('ש', 300), ('ר', 200), ('ק', 100),
    ('צ', 90), ('פ', 80), ('ע', 70), ('ס', 60), ('נ', 50),
    ('מ', 40), ('ל', 30), ('כ', 20), ('י', 10),
    ('ט', 9), ('ח', 8), ('ז', 7), ('ו', 6), ('ה', 5),
    ('ד', 4), ('ג', 3), ('ב', 2), ('א', 1),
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
    HEBREW_VALUES.iter().find(|&&(l, _)| l == base).map(|&(_, v)| v)
}

fn hebrew_numeral(mut n: u32) -> String {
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

fn gematria(numeral: &str) -> u32 {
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

fn suffix_of(numeral: &str) -> String {
    numeral
        .trim()
        .chars()
        .rev()
        .take_while(|c| matches!(c, '׳' | '״' | '\'' | '"'))
        .collect::<String>()
        .chars()
        .rev()
        .collect()
}

#[derive(Clone)]
struct Series {
    names: &'static [&'static str],
    reset_by: &'static [&'static str],
}

const SERIES: &[Series] = &[
    Series { names: &["סימן", "siman"], reset_by: &[] },
    Series { names: &["סעיף", "seif"], reset_by: &["סימן", "siman"] },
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
                let Some(rest) = after.strip_prefix(':') else { continue };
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

fn restarts(text: &str, facts: &Facts, calls: &[Call], hs: &[Heading], series: &Series) -> Vec<Restart> {
    let level = restart_level(text, facts, calls);
    let mut out = Vec::new();
    for c in calls {
        if matches!(c.name.as_str(), "התחל_מספור" | "restart_numbering") {
            out.push(Restart { at: c.from, kind: "restart" });
        } else if matches!(c.name.as_str(), "המשך_מספור" | "continue_numbering") {
            out.push(Restart { at: c.from, kind: "continue" });
        }
    }
    if let Some(level) = level {
        for h in hs {
            if series.names.contains(&h.name.as_str()) {
                continue;
            }
            if h.level <= level {
                out.push(Restart { at: h.from, kind: "restart" });
            }
        }
    }
    out.sort_by_key(|r| r.at);
    out
}

/// `numbering`: `{text}` → `{sequence: [{name, from, to, written, wanted}]}`.
pub fn numbering_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "numbering") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let facts = scan_pass(text, false);
    let calls = calls(text, &facts);
    let hs = headings(text, &facts, &calls);
    let mut nodes: Vec<&Call> = calls.iter().collect();
    nodes.sort_by_key(|c| c.from);
    let mut out: Vec<Value> = Vec::new();
    for series in SERIES {
        let marks = restarts(text, &facts, &calls, &hs, series);
        let mut mark = 0usize;
        let mut before = 0u32;
        let mut count = 0u32;
        let mut suffix: Option<String> = None;
        for c in &nodes {
            while mark < marks.len() && marks[mark].at <= c.from {
                if marks[mark].kind == "restart" {
                    before = count;
                    count = 0;
                    suffix = None;
                } else {
                    count = before;
                }
                mark += 1;
            }
            if series.reset_by.contains(&c.name.as_str()) {
                count = 0;
                suffix = None;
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
            if suffix.is_none() {
                suffix = Some(suffix_of(written));
            }
            let wanted = format!("{}{}", hebrew_numeral(count), suffix.clone().unwrap_or_default());
            out.push(json!({
                "name": c.name,
                "from": byte_to_utf16(text, bf),
                "to": byte_to_utf16(text, bt),
                "written": written,
                "wanted": wanted,
            }));
        }
    }
    out.sort_by_key(|row| row["from"].as_u64().unwrap_or(0));
    Reply::ok(json!({ "sequence": out }))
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
    let Some(&(_, first)) = chars.peek() else { return start };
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

struct Ref {
    name: String,
    from: usize,
    to: usize,
    name_from: usize,
    name_to: usize,
    kind: Option<String>,
    rest: String,
    lang: &'static str,
    hash: bool,
}

struct Def {
    name: String,
    from: usize,
    to: usize,
    name_from: usize,
    name_to: usize,
    body_from: usize,
    body_to: usize,
    lang: &'static str,
    hash: bool,
}

struct Deferred {
    refs: Vec<Ref>,
    defs: Vec<Def>,
    region: Option<(usize, usize, usize, usize)>,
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
        let Some(&close) = closes.get(&open) else { continue };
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
        let inner_facts = scan_pass(inner, false);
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
        let Some((raw_name, at)) = name_arg else { continue };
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
        let Some(&close) = closes.get(&open) else { continue };
        let body_open = skip_space_tab(text, close + 1);
        if text.as_bytes().get(body_open) != Some(&b'[') {
            continue;
        }
        let Some(&body_close) = closes.get(&body_open) else { continue };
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

fn ref_json(text: &str, r: &Ref) -> Value {
    json!({
        "name": r.name,
        "from": u16(text, r.from),
        "to": u16(text, r.to),
        "nameFrom": u16(text, r.name_from),
        "nameTo": u16(text, r.name_to),
        "kind": r.kind,
        "rest": r.rest,
        "lang": r.lang,
        "hash": r.hash,
    })
}

fn def_json(text: &str, d: &Def) -> Value {
    json!({
        "name": d.name,
        "from": u16(text, d.from),
        "to": u16(text, d.to),
        "nameFrom": u16(text, d.name_from),
        "nameTo": u16(text, d.name_to),
        "bodyFrom": u16(text, d.body_from),
        "bodyTo": u16(text, d.body_to),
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
    let facts = scan_pass(text, false);
    let calls = calls(text, &facts);
    let d = deferred_scan(text, &facts, &calls);
    match op {
        "scan" => Reply::ok(json!({
            "refs": d.refs.iter().map(|r| ref_json(text, r)).collect::<Vec<_>>(),
            "defs": d.defs.iter().map(|x| def_json(text, x)).collect::<Vec<_>>(),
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
                    Some(def) => json!({ "kind": "toBody", "pos": u16(text, def.body_from), "name": r.name }),
                    None => json!({ "kind": "bodyMissing", "name": r.name, "ref": ref_json(text, r) }),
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
                    Some(marker) => json!({ "kind": "toMarker", "pos": u16(text, marker.from), "name": def.name }),
                    None => json!({ "kind": "markerMissing", "name": def.name, "def": def_json(text, def) }),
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
            let ref_hit = d.refs.iter().filter(|r| within(r.from, r.to)).max_by_key(|r| r.from);
            let def_hit = d.defs.iter().filter(|x| within(x.from, x.to)).max_by_key(|x| x.from);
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
    let facts = scan_pass(text, false);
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
            "name": frame.name,
            "frame": {
                "open": u16(text, frame.open),
                "close": u16(text, frame.close),
                "ctx": if matches!(frame.ctx, Context::Content) { "content" } else { "code" },
                "name": frame.name,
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
    let specs = serde_json::to_value(crate::config::spec_refusals_of(&cfg)).unwrap_or_else(|_| json!([]));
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

fn merged_delims(text: &str) -> (Vec<Delim>, Vec<crate::scan::Range>) {
    let mut strict = scan_pass(text, false);
    if !strict.needs_recovery {
        let delims = strict
            .delims
            .drain(..)
            .map(|d| Delim {
                pos: d.pos,
                ch: d.ch,
                opener: d.opener,
                name: d.name,
                structural: d.structural,
            })
            .collect();
        return (delims, strict.comments);
    }
    let recovery = scan_pass(text, true);
    let mut merged: Vec<Delim> = Vec::new();
    let openers: Vec<Delim> = strict
        .delims
        .iter()
        .filter(|d| d.opener)
        .map(|d| Delim {
            pos: d.pos,
            ch: d.ch,
            opener: true,
            name: d.name.clone(),
            structural: d.structural,
        })
        .collect();
    let closers: Vec<Delim> = recovery
        .delims
        .iter()
        .filter(|d| !d.opener)
        .map(|d| Delim {
            pos: d.pos,
            ch: d.ch,
            opener: false,
            name: d.name.clone(),
            structural: d.structural,
        })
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

fn line_start_b(text: &str, pos: usize) -> usize {
    text[..pos].rfind('\n').map_or(0, |i| i + 1)
}

fn line_end_b(text: &str, pos: usize) -> usize {
    text[pos..].find('\n').map_or(text.len(), |i| pos + i)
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
    let Some(rest) = t.strip_prefix('#') else { return false };
    let end = name_end(t, 1);
    !rest.is_empty() && end == t.len()
}

fn heal_position(text: &str, open_pos: usize) -> usize {
    let ls = line_start_b(text, open_pos);
    let before = text[ls..open_pos].trim();
    let is_block = before.is_empty() || before == "#" || command_head_like(before);
    if !is_block {
        return trim_back(text, line_end_b(text, open_pos));
    }
    let open_indent = indent_of(&text[ls..line_end_b(text, ls)]);
    let mut i = line_end_b(text, open_pos);
    let mut last_content_end = i;
    while i < text.len() {
        let start = i + 1;
        if start > text.len() {
            break;
        }
        let end = line_end_b(text, start);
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

/// `brackets`: `{text, op, pos?, mode?}` with `op` `enclosing`, `move-out` or `analyze`.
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
                    let closer = closer_of(ch).map(|c| (c as char).to_string()).unwrap_or_default();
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
            let (opener, _) = if mode == "outermost" { groups[0] } else { groups[groups.len() - 1] };
            let target = closer_of_group(text, opener).map(|close| u16(text, close + 1));
            Reply::ok(json!({ "target": target }))
        }
        "analyze" => {
            let (delims, comments) = merged_delims(text);
            let mut problems: Vec<Value> = Vec::new();
            if let Some(unterminated) = comments.iter().find(|c| c.unterminated) {
                problems.push(json!({ "kind": "unterminatedComment", "pos": u16(text, unterminated.from) }));
            }
            let mut stack: Vec<(usize, u8, String)> = Vec::new();
            let mk_unclosed = |o: &(usize, u8, String)| -> Value {
                let ch = o.1 as char;
                let closer = closer_of(o.1).map(|c| (c as char).to_string()).unwrap_or_default();
                json!({
                    "kind": "unclosed",
                    "pos": u16(text, o.0),
                    "ch": ch.to_string(),
                    "closer": closer,
                    "cmd": if o.2.is_empty() { Value::Null } else { json!(o.2) },
                    "healAt": u16(text, heal_position(text, o.0)),
                })
            };
            for d in &delims {
                if !d.structural {
                    continue;
                }
                if d.opener {
                    stack.push((d.pos, d.ch, d.name.clone()));
                    continue;
                }
                let Some(want) = opener_of(d.ch) else { continue };
                let top_matches = stack.last().is_some_and(|t| t.1 == want);
                if top_matches {
                    stack.pop();
                } else if stack.iter().any(|s| s.1 == want) {
                    while let Some(top) = stack.last() {
                        if top.1 == want {
                            break;
                        }
                        let orphan = stack.pop().unwrap();
                        problems.push(mk_unclosed(&orphan));
                    }
                    stack.pop();
                } else {
                    problems.push(json!({
                        "kind": "stray",
                        "pos": u16(text, d.pos),
                        "ch": (d.ch as char).to_string(),
                    }));
                }
            }
            while let Some(orphan) = stack.pop() {
                problems.push(mk_unclosed(&orphan));
            }
            let mut inserts: HashMap<usize, String> = HashMap::new();
            let mut edits: Vec<(usize, usize, String)> = Vec::new();
            for p in &problems {
                match p["kind"].as_str() {
                    Some("unclosed") => {
                        let heal = utf16_to_byte(text, p["healAt"].as_u64().unwrap_or(0) as usize)
                            .unwrap_or(0);
                        inserts
                            .entry(heal)
                            .or_default()
                            .push_str(p["closer"].as_str().unwrap_or(""));
                    }
                    Some("stray") => {
                        let at = utf16_to_byte(text, p["pos"].as_u64().unwrap_or(0) as usize)
                            .unwrap_or(0);
                        edits.push((at, at + 1, String::new()));
                    }
                    _ => edits.push((text.len(), text.len(), "*/".to_string())),
                }
            }
            for (at, s) in inserts {
                edits.push((at, at, s));
            }
            edits.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
            let mut healed = String::new();
            let mut cursor = 0;
            let mut out_edits = Vec::new();
            for (from, to, insert) in edits {
                if from < cursor {
                    continue;
                }
                healed.push_str(&text[cursor..from]);
                healed.push_str(&insert);
                cursor = to;
                out_edits.push(json!({
                    "from": u16(text, from), "to": u16(text, to), "insert": insert,
                }));
            }
            healed.push_str(&text[cursor..]);
            Reply::ok(json!({ "problems": problems, "edits": out_edits, "healed": healed }))
        }
        other => Reply::fail(format!("brackets: unknown operation {other}")),
    }
}

// ---------------------------------------------------------------- heading edits

fn open_heading(lang: &str, level: u32) -> String {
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

fn set_level(text: &str, h: &Heading, level: u32) -> Option<(String, usize)> {
    let clamped = level.clamp(1, MAX_LEVEL);
    if h.level_fixed || clamped == h.level {
        return None;
    }
    let head = open_heading(h.lang, clamped);
    let start = h.body_from.checked_sub(1)?;
    let mut out = String::with_capacity(text.len() + head.len());
    out.push_str(&text[..h.from]);
    out.push_str(&head);
    out.push_str(&text[start..]);
    let caret = h.from + head.len() + 1;
    Some((out, caret))
}

/// `headingedit`: `{text, pos, op}` with `op` `promote`, `demote` or `level-under`.
pub fn heading_edit_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "headingedit") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let pos = match pos_of(&v, text, "headingedit") {
        Ok(p) => p,
        Err(r) => return r,
    };
    let op = v.get("op").and_then(Value::as_str).unwrap_or("level-under");
    let facts = scan_pass(text, false);
    let calls = calls(text, &facts);
    let hs = headings(text, &facts, &calls);
    match op {
        "promote" | "demote" => {
            let Some(h) = hs.iter().find(|h| pos >= h.from && pos <= h.to) else {
                return Reply::ok(json!({ "edit": Value::Null }));
            };
            let target = if op == "promote" { h.level.wrapping_sub(1) } else { h.level + 1 };
            let allowed = if op == "promote" {
                h.level > 1 && !h.level_fixed
            } else {
                h.level < MAX_LEVEL && !h.level_fixed
            };
            let edit = if allowed { set_level(text, h, target) } else { None };
            Reply::ok(json!({
                "edit": edit.map(|(text, caret)| json!({
                    "text": text,
                    "caret": caret,
                }))
            }))
        }
        "level-under" => {
            let here = hs.iter().filter(|h| h.from <= pos).last();
            let level = here.map_or(1, |h| (h.level + 1).min(MAX_LEVEL));
            Reply::ok(json!({ "level": level }))
        }
        other => Reply::fail(format!("headingedit: unknown operation {other}")),
    }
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
        assert_eq!(value(direction_request(r#"{"text":"שלום עולם"}"#)), json!({"ok": true, "dir": "rtl"}));
        assert_eq!(value(direction_request(r#"{"text":"hello world"}"#)), json!({"ok": true, "dir": "ltr"}));
        assert_eq!(value(direction_request(r#"{"text":""}"#)), json!({"ok": true, "dir": "rtl"}));
        let en_table = r##"{"text":"#טבלה(עמודות: 2, תא[one], תא[two])"}"##;
        assert_eq!(value(direction_request(en_table))["dir"], "ltr");
    }

    #[test]
    fn outline_is_headings_in_order_with_levels_and_titles() {
        let text = "#כותרת1[ראשון]\n\n#כותרת2[שני]\n\n#שער[כותרת]\n\n#סימן(\"א\", [דיני תפילה])\n";
        let answer = value(outline_request(&json!({"text": text}).to_string()));
        let rows = answer["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[0], json!({"level": 1, "title": "ראשון", "from": 0, "section": true}));
        assert_eq!(rows[1]["level"], 2);
        assert_eq!(rows[1]["title"], "שני");
        assert_eq!(rows[2], json!({"level": 0, "title": "כותרת", "from": 30, "section": false}));
        assert_eq!(rows[3]["level"], 1);
        assert_eq!(rows[3]["title"], "דיני תפילה");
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
        let body_start = text.find("הערה]").unwrap() + 0;
        // bodyFrom is just inside the body's `[`.
        let body_open = text.find('[').unwrap() + 1;
        assert!(body_start >= body_open);
        assert_eq!(answer["anchor"], byte_to_utf16(text, body_open));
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

    #[test]
    fn garbage_requests_are_refusals() {
        for input in ["not json", "{}", r#"{"text": 7}"#] {
            let answer: Value = serde_json::from_str(&direction_request(input).json()).unwrap();
            assert_eq!(answer["ok"], false);
            assert!(answer["error"].is_string());
        }
        let answer: Value = serde_json::from_str(&marks_request(r#"{"text": "x", "pos": 9}"#).json()).unwrap();
        // `marks` has no pos, so this is an answer and not a refusal.
        assert_eq!(answer["ok"], true);
        let answer: Value = serde_json::from_str(&brackets_request(r#"{"text":"x","op":"nope"}"#).json()).unwrap();
        assert_eq!(answer["ok"], false);
    }
}
