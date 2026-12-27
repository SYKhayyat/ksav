//! The editing rules — what Enter, Tab, a paste and a promote mean (#444).
//!
//! Alone among the document questions, these are not about what a document is
//! but about what an edit to it means. Each was a pure `(text, pos) → Edit` in
//! `app/src`; the same function, in Rust, is the service here. Offsets are
//! UTF-16 on the wire and bytes inside, as everywhere else.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::docmodel::{gematria, hebrew_numeral, marks_of, with_marks};
use crate::docnodes::{
    byte_to_utf16, nodes, split_args, split_args_raw, utf16_to_byte, Node, Role,
};
use crate::noteindex::Rules;
use crate::scan::{scan_bytes, Facts};
use crate::services::Reply;

macro_rules! try_reply {
    ($e:expr) => {
        match $e {
            Ok(v) => v,
            Err(r) => return r,
        }
    };
}

fn request(input: &str) -> Result<Value, Reply> {
    serde_json::from_str::<Value>(input)
        .map_err(|e| Reply::fail(format!("malformed edit request: {e}")))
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

fn opt_pos(v: &Value, key: &str, text: &str, what: &str) -> Result<Option<usize>, Reply> {
    match v.get(key).and_then(Value::as_u64) {
        Some(raw) => utf16_to_byte(text, raw as usize).map(Some).ok_or_else(|| {
            Reply::fail(format!("{what}: offset {raw} is not a character boundary"))
        }),
        None => Ok(None),
    }
}

fn u16(text: &str, byte: usize) -> usize {
    byte_to_utf16(text, byte)
}

/// Where a byte offset lands after the ranges before it have been cut out.
/// Cutting a definition that stood before the caret shifts it left by the
/// bytes removed; using the old offset would put the caret past where it was.
fn caret_past_cuts(at: usize, ranges: &[(usize, usize)]) -> usize {
    at.saturating_sub(
        ranges
            .iter()
            .filter(|&&(_, b)| b <= at)
            .map(|&(a, b)| b - a)
            .sum::<usize>(),
    )
}

// ================================================================== lists

#[derive(Debug, Clone)]
struct ItemInfo {
    from: usize,
    to: usize,
    body_from: usize,
    body_to: usize,
}

#[derive(Debug, Clone)]
struct ListInfo {
    from: usize,
    to: usize,
    args_from: usize,
    args_to: usize,
    kind: &'static str,
    name: String,
    lang: &'static str,
    items: Vec<ItemInfo>,
    depth: usize,
    indent: String,
}

fn kind_name(kind: &str) -> &'static str {
    match kind {
        "numbered" => "ממוספרת",
        "hebrew" => "ממוספרת_עברית",
        _ => "רשימה",
    }
}

fn list_infos(text: &str, ns: &[Node]) -> Vec<ListInfo> {
    let mut out = Vec::new();
    for (i, n) in ns.iter().enumerate() {
        let Role::List(kind) = n.role else { continue };
        let Some((args_from, args_to)) = n.args else {
            continue;
        };
        let mut depth = 0usize;
        let mut p = n.parent;
        while let Some(pi) = p {
            if matches!(ns[pi].role, Role::List(_)) {
                depth += 1;
            }
            p = ns[pi].parent;
        }
        let items: Vec<ItemInfo> = n
            .children
            .iter()
            .filter_map(|&ci| {
                let c = &ns[ci];
                if c.role != Role::Item {
                    return None;
                }
                let (bf, bt) = c.bodies.first().copied().unwrap_or((c.to, c.to));
                Some(ItemInfo {
                    from: c.from,
                    to: c.to,
                    body_from: bf,
                    body_to: bt,
                })
            })
            .collect();
        let indent = indent_of(text, &items, depth);
        let _ = i;
        out.push(ListInfo {
            from: n.from,
            to: n.to,
            args_from,
            args_to,
            kind,
            name: n.name.clone(),
            lang: crate::docnodes::lang_of(&n.name),
            items,
            depth,
            indent,
        });
    }
    out
}

fn indent_of(text: &str, items: &[ItemInfo], depth: usize) -> String {
    let fallback = "  ".repeat(depth + 1);
    let Some(first) = items.first() else {
        return fallback;
    };
    let line_start = text[..first.from].rfind('\n').map_or(0, |i| i + 1);
    let lead = &text[line_start..first.from];
    if lead.chars().all(char::is_whitespace) {
        lead.to_string()
    } else {
        fallback
    }
}

fn list_at(text: &str, ns: &[Node], pos: usize) -> Option<ListInfo> {
    let lists = list_infos(text, ns);
    lists
        .into_iter()
        .filter(|l| pos >= l.args_from && pos <= l.args_to)
        .max_by_key(|l| l.depth)
}

fn innermost_body(ns: &[Node], pos: usize) -> Option<&Node> {
    ns.iter()
        .filter(|n| n.bodies.iter().any(|&(a, b)| a <= pos && pos <= b))
        .max_by_key(|n| n.depth)
}

fn string_at(facts: &Facts, pos: usize) -> bool {
    facts.strings.iter().any(|s| {
        let from = s.from.saturating_sub(1);
        let to = s.to + 1;
        pos >= from && pos <= to
    })
}

fn item_at(
    list: &ListInfo,
    pos: usize,
    text: &str,
    facts: Option<&Facts>,
    ns: &[Node],
) -> Option<(ItemInfo, usize)> {
    let i = list
        .items
        .iter()
        .position(|it| pos >= it.body_from && pos <= it.body_to)?;
    if let Some(f) = facts {
        if let Some(body) = innermost_body(ns, pos) {
            if body.bodies.iter().any(|&(a, b)| {
                a > list.items[i].body_from && b < list.items[i].body_to && pos >= a && pos <= b
            }) {
                return None;
            }
        }
        if string_at(f, pos) {
            return None;
        }
        let _ = text;
    }
    Some((list.items[i].clone(), i))
}

fn item_name(l: &ListInfo) -> &'static str {
    if l.lang == "en" {
        "item"
    } else {
        "פריט"
    }
}

fn item_end_before(list: &ListInfo, pos: usize) -> usize {
    let mut end = list.args_from;
    for it in &list.items {
        if it.from <= pos {
            end = it.to;
        } else {
            break;
        }
    }
    end
}

/// The item's own source, ready to sit inside another list's argument list:
/// its arguments and every body it was written with, without the leading `#`
/// that would be markup inside code (#487's family).
fn item_source<'a>(doc: &'a str, item: &ItemInfo) -> &'a str {
    let raw = &doc[item.from..item.to];
    raw.strip_prefix('#').unwrap_or(raw)
}

fn add_item(doc: &str, list: &ListInfo, pos: usize, facts: &Facts, ns: &[Node]) -> (String, usize) {
    let here = item_at(list, pos, doc, Some(facts), ns);
    let multiline = list.items.is_empty() || doc[list.args_from..list.args_to].contains('\n');
    let sep = if multiline {
        format!(",\n{}", list.indent)
    } else {
        ", ".to_string()
    };
    let name = item_name(list);
    if here.is_none()
        && list.items.is_empty()
        && doc[list.args_from..list.args_to].trim().is_empty()
    {
        // An empty list has no separator to follow: writing the usual leading
        // comma turned `#רשימה()` into `#רשימה(,\n  פריט[])`, which does not
        // compile.
        let at = list.items.first().map_or(list.args_from, |it| it.from);
        let snippet = format!("{name}[]");
        let mut text = String::with_capacity(doc.len() + snippet.len());
        text.push_str(&doc[..at]);
        text.push_str(&snippet);
        text.push_str(&doc[at..]);
        return (text, at + name.len() + 1);
    }
    if here.is_none() && !list.items.is_empty() && pos <= list.items[0].from {
        let at = list.items[0].from;
        let snippet = format!("{name}[]{sep}");
        let mut text = String::with_capacity(doc.len() + snippet.len());
        text.push_str(&doc[..at]);
        text.push_str(&snippet);
        text.push_str(&doc[at..]);
        return (text, at + name.len() + 1);
    }
    let after = match &here {
        Some((it, _)) => it.to,
        None => item_end_before(list, pos),
    };
    let snippet = format!("{sep}{name}[]");
    let mut text = String::with_capacity(doc.len() + snippet.len());
    text.push_str(&doc[..after]);
    text.push_str(&snippet);
    text.push_str(&doc[after..]);
    (text, after + snippet.len() - 1)
}

fn can_split_item(list: &ListInfo, pos: usize, doc: &str, facts: &Facts, ns: &[Node]) -> bool {
    if item_at(list, pos, doc, Some(facts), ns).is_some() {
        return true;
    }
    item_at(list, pos, doc, None, ns).is_none()
}

fn split_item(
    doc: &str,
    list: &ListInfo,
    pos: usize,
    facts: &Facts,
    ns: &[Node],
) -> Option<(String, usize)> {
    if !can_split_item(list, pos, doc, facts, ns) {
        return None;
    }
    let Some((item, _)) = item_at(list, pos, doc, Some(facts), ns) else {
        return Some(add_item(doc, list, pos, facts, ns));
    };
    let tail = &doc[pos..item.body_to];
    let multiline = doc[list.args_from..list.args_to].contains('\n');
    let lead = if multiline {
        format!(",\n{}", list.indent)
    } else {
        ", ".to_string()
    };
    let rebuilt = format!("]{lead}{}[{tail}", item_name(list));
    let mut text = String::new();
    text.push_str(&doc[..pos]);
    text.push_str(&rebuilt);
    text.push_str(&doc[item.body_to..]);
    Some((text, pos + rebuilt.len() - tail.len()))
}

fn break_in_item(
    doc: &str,
    list: &ListInfo,
    pos: usize,
    snippet: &str,
    facts: &Facts,
    ns: &[Node],
) -> Option<(String, usize)> {
    item_at(list, pos, doc, Some(facts), ns)?;
    let mut text = doc[..pos].to_string();
    text.push_str(snippet);
    text.push_str(&doc[pos..]);
    Some((text, pos + snippet.len()))
}

fn cut_after_item(doc: &str, item: &ItemInfo, args_to: usize) -> usize {
    let mut cut = item.to;
    let bytes = doc.as_bytes();
    while cut < args_to && (bytes[cut] == b',' || bytes[cut] == b' ') {
        cut += 1;
    }
    if cut < doc.len() && bytes[cut] == b'\n' {
        cut += 1;
    }
    cut
}

/// Where the item's own source starts when it is moved or removed.
///
/// An item alone on its line carries its indentation with it; an item on a
/// line beside another keeps the separator space between them.
fn line_indent_start(doc: &str, item_from: usize) -> usize {
    let line_start = doc[..item_from].rfind('\n').map_or(0, |i| i + 1);
    if doc.as_bytes()[line_start..item_from]
        .iter()
        .all(|b| *b == b' ' || *b == b'\t')
    {
        line_start
    } else {
        item_from
    }
}

fn indent_item(
    doc: &str,
    list: &ListInfo,
    pos: usize,
    facts: &Facts,
    ns: &[Node],
) -> Option<(String, usize)> {
    let (item, index) = item_at(list, pos, doc, Some(facts), ns)?;
    if index == 0 {
        return None;
    }
    let prev = &list.items[index - 1];
    let raw = item_source(doc, &item);
    let prev_body = &doc[prev.body_from..prev.body_to];
    let inner = list_at(doc, ns, prev.body_to.saturating_sub(1));
    let nested = inner.filter(|l| l.from > prev.body_from && l.to <= prev.body_to);
    let cut = cut_after_item(doc, &item, list.args_to);
    let from = line_indent_start(doc, item.from);
    let mut without = String::new();
    without.push_str(&doc[..from]);
    without.push_str(&doc[cut..]);
    let shift = |n: usize| -> usize {
        if n > from {
            n - (cut - from)
        } else {
            n
        }
    };
    if let Some(nested) = nested {
        let at = shift(nested.args_to);
        let snippet = format!(" {raw},");
        let mut text = String::new();
        text.push_str(&without[..at]);
        text.push_str(&snippet);
        text.push_str(&without[at..]);
        return Some((text, at + snippet.len() - 2));
    }
    let at = shift(prev.body_to);
    let in_lang = if list.lang == "en" {
        crate::docnodes::canonical_name(kind_name(list.kind))
    } else {
        kind_name(list.kind)
    };
    let cmd = if list.lang == "en" {
        match list.kind {
            "numbered" => "numbered",
            "hebrew" => "henum",
            _ => "bullets",
        }
    } else {
        in_lang
    };
    let spacer = if prev_body.trim().is_empty() {
        String::new()
    } else {
        format!("\n{}  ", list.indent)
    };
    let snippet = format!("{spacer}#{cmd}({raw},)");
    let mut text = String::new();
    text.push_str(&without[..at]);
    text.push_str(&snippet);
    text.push_str(&without[at..]);
    Some((text, at + snippet.len() - 3))
}

fn outdent_item(
    doc: &str,
    list: &ListInfo,
    pos: usize,
    facts: &Facts,
    ns: &[Node],
) -> Option<(String, usize)> {
    let (item, _) = item_at(list, pos, doc, Some(facts), ns)?;
    let outer = list_at(doc, ns, list.from.saturating_sub(1))?;
    let raw = item_source(doc, &item);
    let cut = cut_after_item(doc, &item, list.args_to);
    let emptied = list.items.len() == 1;
    let from = if emptied {
        list.from
    } else {
        line_indent_start(doc, item.from)
    };
    let to = if emptied { list.to } else { cut };
    let mut without = String::new();
    without.push_str(&doc[..from]);
    without.push_str(&doc[to..]);
    let shift = |n: usize| -> usize {
        if n > from {
            n - (to - from)
        } else {
            n
        }
    };
    let holder = outer
        .items
        .iter()
        .find(|it| it.body_from <= list.from && it.body_to >= list.to);
    let at = shift(holder.map_or(outer.args_to, |h| h.to));
    let multiline = doc[outer.args_from..outer.args_to].contains('\n');
    let lead = if multiline {
        format!(",\n{}", outer.indent)
    } else {
        ", ".to_string()
    };
    let snippet = format!("{lead}{raw}");
    let mut text = String::new();
    text.push_str(&without[..at]);
    text.push_str(&snippet);
    text.push_str(&without[at..]);
    Some((text, at + snippet.len() - 1))
}

fn delete_item(
    doc: &str,
    list: &ListInfo,
    pos: usize,
    facts: &Facts,
    ns: &[Node],
) -> Option<(String, usize)> {
    let (item, index) = item_at(list, pos, doc, Some(facts), ns)?;
    let cut = cut_after_item(doc, &item, list.args_to);
    let mut from = item.from;
    while from > list.args_from && matches!(doc.as_bytes()[from - 1], b' ' | b'\t') {
        from -= 1;
    }
    let mut text = String::new();
    text.push_str(&doc[..from]);
    text.push_str(&doc[cut..]);
    let shift = cut - from;
    let caret = if let Some(next) = list.items.get(index + 1) {
        next.body_from - shift
    } else if index > 0 {
        list.items[index - 1].body_from
    } else {
        from
    };
    Some((text, caret))
}

fn set_kind(doc: &str, list: &ListInfo, kind: &str, pos: usize) -> (String, usize) {
    if list.kind == kind {
        return (doc.to_string(), list.from);
    }
    let name = if list.lang == "en" {
        match kind {
            "numbered" => "numbered",
            "hebrew" => "henum",
            _ => "bullets",
        }
    } else {
        kind_name(kind)
    };
    let hash = if doc.as_bytes().get(list.from) == Some(&b'#') {
        1
    } else {
        0
    };
    let name_from = list.from + hash;
    let name_to = name_from + list.name.len();
    let mut text = String::new();
    text.push_str(&doc[..name_from]);
    text.push_str(name);
    text.push_str(&doc[name_to..]);
    let caret = if pos >= name_to {
        pos + name.len() - list.name.len()
    } else {
        name_from + name.len()
    };
    (text, caret)
}

fn move_item(
    doc: &str,
    list: &ListInfo,
    pos: usize,
    by: i32,
    facts: &Facts,
    ns: &[Node],
) -> Option<(String, usize)> {
    let (item, index) = item_at(list, pos, doc, Some(facts), ns)?;
    let other_index = index as i32 + by;
    if other_index < 0 || other_index as usize >= list.items.len() {
        return None;
    }
    let other = list.items[other_index as usize].clone();
    let (a, b) = if (index as i32) < other_index {
        (item.clone(), other.clone())
    } else {
        (other.clone(), item.clone())
    };
    let mut text = String::new();
    text.push_str(&doc[..a.from]);
    text.push_str(&doc[b.from..b.to]);
    text.push_str(&doc[a.to..b.from]);
    text.push_str(&doc[a.from..a.to]);
    text.push_str(&doc[b.to..]);
    let moved = if by < 0 {
        a.from
    } else {
        a.from + (b.to - b.from) + (b.from - a.to)
    };
    Some((text, moved + (pos - item.from)))
}

/// Whether the argument form `bracket_lists` writes carries all of a list's
/// text across (#487).
///
/// The rewrite copies one body per item and nothing else. So it is lossless
/// only when every body of the list holds item calls separated by whitespace,
/// with no loose text before, between or after them, and each item has at most
/// one body and no arguments of its own. A list that fails this is not offered
/// the conversion at all rather than losing the text between its items.
fn bracket_list_keeps_its_text(doc: &str, n: &Node, kids: &[&Node]) -> bool {
    for k in kids {
        if k.args.is_some() || k.bodies.len() > 1 {
            return false;
        }
    }
    for &(ba, bb) in &n.bodies {
        let mut inside: Vec<&Node> = kids
            .iter()
            .copied()
            .filter(|c| c.from >= ba && c.to <= bb)
            .collect();
        if inside.is_empty() {
            // A body written as prose becomes one item verbatim; nothing is lost.
            continue;
        }
        inside.sort_by_key(|c| c.from);
        let mut at = ba;
        for k in inside {
            if k.from < at || !doc[at..k.from].trim().is_empty() {
                return false;
            }
            at = k.to;
        }
        if at > bb || !doc[at..bb].trim().is_empty() {
            return false;
        }
    }
    true
}

pub(crate) fn bracket_lists(doc: &str, ns: &[Node]) -> Vec<Value> {
    let mut out = Vec::new();
    for n in ns {
        let Role::List(_) = n.role else { continue };
        if n.bodies.is_empty() {
            continue;
        }
        let kids: Vec<&Node> = n
            .children
            .iter()
            .map(|&ci| &ns[ci])
            .filter(|c| c.role == Role::Item)
            .collect();
        if let Some((a, b)) = n.args {
            if kids.iter().any(|c| c.from >= a && c.to <= b) {
                continue;
            }
        }
        // #487: the argument form carries only one body per item and nothing
        // else, so it is offered only when that rewrite keeps every piece of
        // the list's text: no loose prose before, between or after the items,
        // no item with a second body, and no item arguments of its own.
        if !bracket_list_keeps_its_text(doc, n, &kids) {
            continue;
        }
        let item = if n.lang_is_en() { "item" } else { "פריט" };
        let mut parts: Vec<String> = Vec::new();
        for &(ba, bb) in &n.bodies {
            let inside: Vec<&&Node> = kids.iter().filter(|c| c.from >= ba && c.to <= bb).collect();
            if !inside.is_empty() {
                for k in inside {
                    let kb = k.bodies.first().copied();
                    parts.push(format!(
                        "{item}[{}]",
                        kb.map_or(String::new(), |(f, t)| doc[f..t].to_string())
                    ));
                }
            } else {
                let body = doc[ba..bb].trim();
                if !body.is_empty() {
                    parts.push(format!("{item}[{body}]"));
                }
            }
        }
        if parts.is_empty() {
            continue;
        }
        let named = n.args.map_or("", |(a, b)| doc[a..b].trim());
        let inner = if named.is_empty() {
            parts.join(", ")
        } else {
            format!("{named}, {}", parts.join(", "))
        };
        let hash = if doc.as_bytes().get(n.from) == Some(&b'#') {
            "#"
        } else {
            ""
        };
        out.push(json!({
            "from": u16(doc, n.from),
            "to": u16(doc, n.to),
            "name": n.name,
            "text": format!("{hash}{}({inner})", n.name),
        }));
    }
    out
}

impl Node {
    fn lang_is_en(&self) -> bool {
        matches!(self.lang(), "en")
    }
    fn lang(&self) -> &'static str {
        crate::docnodes::lang_of(&self.name)
    }
}

fn items_for(block: &str) -> Vec<String> {
    let chunks: Vec<&str> = if block.split('\n').collect::<Vec<_>>().windows(2).any(|w| {
        w[0].trim().is_empty() && w[0].is_empty()
            || (w[0].chars().all(|c| c == ' ' || c == '\t') && w[1].trim().is_empty())
    }) {
        // A blank line anywhere: the paragraphs are the items.
        let mut out = Vec::new();
        let mut cur = String::new();
        for line in block.split('\n') {
            if line.trim().is_empty() {
                if !cur.trim().is_empty() {
                    out.push(cur.trim().to_string());
                }
                cur.clear();
            } else {
                if !cur.is_empty() {
                    cur.push('\n');
                }
                cur.push_str(line);
            }
        }
        if !cur.trim().is_empty() {
            out.push(cur.trim().to_string());
        }
        return out;
    } else {
        block.split('\n').collect()
    };
    chunks
        .into_iter()
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty())
        .collect()
}

fn block_around(doc: &str, from: usize, to: usize) -> (usize, usize) {
    let mut start = doc[..from].rfind('\n').map_or(0, |i| i + 1);
    let mut end = doc[to..].find('\n').map_or(doc.len(), |i| to + i);
    if from == to {
        while start > 0 {
            let prev = doc[..start - 1].rfind('\n').map_or(0, |i| i + 1);
            if doc[prev..start - 1].trim().is_empty() {
                break;
            }
            start = prev;
        }
        while end < doc.len() {
            let next = doc[end + 1..].find('\n').map(|i| end + 1 + i);
            let line_end = next.unwrap_or(doc.len());
            if doc[end + 1..line_end].trim().is_empty() {
                break;
            }
            end = line_end;
        }
    }
    (start, end)
}

fn strip_mark(line: &str) -> String {
    let t = line.trim_start();
    let mut chars = t.chars().peekable();
    // A bullet: `-`, `–`, `—`, `*`, `•`, `·` then whitespace.
    if let Some(&c) = chars.peek() {
        if matches!(c, '-' | '–' | '—' | '*' | '•' | '·') {
            let mut probe = chars.clone();
            probe.next();
            if probe.peek().is_some_and(|c| c.is_whitespace()) {
                let mut out = String::new();
                let rest: String = probe.collect();
                out.push_str(rest.trim_start());
                return strip_typed_number(&out);
            }
        }
    }
    strip_typed_number(t)
}

/// Is this token a typed list marker rather than the first word of prose?
///
/// `1`, `א`, `A` and roman numerals (`iv`, `xii`) are; an ordinary word is
/// not, however much it looks like letters followed by punctuation. Stripping
/// ``הערה:`` or ``משהו.`` from a paragraph turned its first word into a list
/// label and threw it away.
fn is_typed_marker(token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    if token.chars().all(|c| c.is_ascii_digit()) {
        return true;
    }
    let chars: Vec<char> = token.chars().collect();
    if chars.len() == 1 && chars[0].is_alphabetic() {
        return true;
    }
    if chars.iter().all(|c| c.is_ascii_alphabetic()) {
        let lower: String = chars.iter().flat_map(|c| c.to_lowercase()).collect();
        return matches!(
            lower.as_str(),
            "i" | "ii"
                | "iii"
                | "iv"
                | "v"
                | "vi"
                | "vii"
                | "viii"
                | "ix"
                | "x"
                | "xi"
                | "xii"
                | "xiii"
                | "xiv"
                | "xv"
                | "xvi"
                | "xvii"
                | "xviii"
                | "xix"
                | "xx"
        );
    }
    false
}

fn strip_typed_number(line: &str) -> String {
    // `1.` / `(2)` / `א)` / `iv.` / `A.`
    let t = line.trim_start();
    let t = t.strip_prefix('(').unwrap_or(t).trim_start();
    let mut end = 0usize;
    for (i, c) in t.char_indices() {
        if c.is_ascii_digit() || c.is_alphabetic() {
            end = i + c.len_utf8();
        } else {
            break;
        }
    }
    if end > 0 && is_typed_marker(&t[..end]) {
        let after = &t[end..];
        if let Some(rest) = after
            .strip_prefix('.')
            .or_else(|| after.strip_prefix(')'))
            .or_else(|| after.strip_prefix(']'))
            .or_else(|| after.strip_prefix(':'))
        {
            if rest.starts_with(char::is_whitespace) {
                return rest.trim_start().to_string();
            }
        }
    }
    line.trim().to_string()
}

/// Did this line carry a typed marker that `strip_typed_number` took off?
///
/// `make_list` used to decide the kind from the line's first character alone,
/// so every Hebrew paragraph read as an `א.`-numbered list.
fn typed_marker_kind(line: &str) -> Option<&'static str> {
    let t = line.trim_start();
    let t = t.strip_prefix('(').unwrap_or(t).trim_start();
    let mut end = 0usize;
    for (i, c) in t.char_indices() {
        if c.is_ascii_digit() || c.is_alphabetic() {
            end = i + c.len_utf8();
        } else {
            break;
        }
    }
    if end == 0 || !is_typed_marker(&t[..end]) {
        return None;
    }
    let after = &t[end..];
    let rest = after
        .strip_prefix('.')
        .or_else(|| after.strip_prefix(')'))
        .or_else(|| after.strip_prefix(']'))
        .or_else(|| after.strip_prefix(':'))?;
    if !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let first = t[..end].chars().next()?;
    if first.is_ascii_digit() {
        Some("numbered")
    } else if ('א'..='ת').contains(&first) {
        Some("hebrew")
    } else {
        None
    }
}

fn make_list(
    doc: &str,
    ns: &[Node],
    from: usize,
    to: usize,
    kind: &str,
    lang: &str,
) -> Option<(String, usize)> {
    if list_at(doc, ns, from).is_some() || list_at(doc, ns, to).is_some() {
        return None;
    }
    let (bf, bt) = block_around(doc, from, to);
    let block = &doc[bf..bt];
    let lines = items_for(block);
    if lines.is_empty() {
        return None;
    }
    let chosen = if kind != "auto" {
        kind
    } else {
        let mut has_num = false;
        let mut has_letter = false;
        for l in &lines {
            // The kind is what the writer *typed as a marker*. A paragraph
            // that merely begins with a Hebrew letter is still a paragraph.
            match typed_marker_kind(l) {
                Some("numbered") => has_num = true,
                Some("hebrew") => has_letter = true,
                _ => {}
            }
        }
        if has_letter && !has_num {
            "hebrew"
        } else if has_num {
            "numbered"
        } else {
            "bullets"
        }
    };
    let name = if lang == "en" {
        match chosen {
            "numbered" => "numbered",
            "hebrew" => "henum",
            _ => "bullets",
        }
    } else {
        kind_name(chosen)
    };
    let item = if lang == "en" { "item" } else { "פריט" };
    let indent = block
        .chars()
        .take_while(|c| *c == ' ' || *c == '\t')
        .collect::<String>();
    let body: Vec<String> = lines
        .iter()
        .map(|l| format!("{indent}  {item}[{}],", strip_mark(l)))
        .collect();
    let text = format!("{indent}#{name}(\n{}\n{indent})", body.join("\n"));
    let mut out = String::new();
    out.push_str(&doc[..bf]);
    out.push_str(&text);
    out.push_str(&doc[bt..]);
    let caret = bf + text.find('[').map_or(0, |i| i + 1);
    Some((out, caret))
}

fn edit_value(text: String, caret: usize) -> Value {
    let at = u16(&text, caret);
    json!({ "text": text, "caret": at })
}

/// `listedit`: the list operations — `at`, `add`, `split`, `break`, `para`,
/// `indent`, `outdent`, `delete`, `move`, `set-kind`, `make`, `bracket-lists`,
/// and the `can-*` predicates beside them, over one UTF-16 caret.
pub fn listedit_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "listedit") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let op = v.get("op").and_then(Value::as_str).unwrap_or("at");
    let facts = scan_bytes(text, false);
    let ns = nodes(text, &facts);
    if op == "bracket-lists" {
        return Reply::ok(json!({ "lists": bracket_lists(text, &ns) }));
    }
    let pos = match pos_of(&v, text, "listedit") {
        Ok(p) => p,
        Err(r) => return r,
    };
    let list = list_at(text, &ns, pos);
    match op {
        "at" => {
            let Some(l) = list else {
                return Reply::ok(json!({ "list": Value::Null }));
            };
            let here = item_at(&l, pos, text, Some(&facts), &ns);
            Reply::ok(json!({
                "list": list_json(text, &l),
                "item": here.map(|(it, i)| json!({
                    "item": {
                        "from": u16(text, it.from), "to": u16(text, it.to),
                        "bodyFrom": u16(text, it.body_from), "bodyTo": u16(text, it.body_to),
                    },
                    "index": i,
                })),
            }))
        }
        "can" => {
            let action = v.get("action").and_then(Value::as_str).unwrap_or("");
            let here = list
                .as_ref()
                .and_then(|l| item_at(l, pos, text, Some(&facts), &ns));
            let ok = match action {
                "addItem" => list.is_some(),
                "splitItem" => list
                    .as_ref()
                    .is_some_and(|l| can_split_item(l, pos, text, &facts, &ns)),
                "breakInItem" | "paraInItem" | "deleteItem" => here.is_some(),
                "indentItem" => here.as_ref().is_some_and(|(_, i)| *i > 0),
                "outdentItem" => {
                    here.is_some()
                        && list_at(text, &ns, list.as_ref().unwrap().from.saturating_sub(1))
                            .is_some()
                }
                "moveUp" => here.as_ref().is_some_and(|(_, i)| *i > 0),
                "moveDown" => list
                    .as_ref()
                    .is_some_and(|l| here.as_ref().is_some_and(|(_, i)| *i + 1 < l.items.len())),
                "setKind" => list.as_ref().is_some_and(|l| {
                    l.kind != v.get("kind").and_then(Value::as_str).unwrap_or(l.kind)
                }),
                // Nothing to make a list out of, or the caret is already in one.
                // The block is the selection's, or — with no selection — the
                // paragraph the caret is in, run out to the blank lines.
                "makeList" => {
                    let to = opt_pos(&v, "to", text, "listedit")
                        .ok()
                        .flatten()
                        .unwrap_or(pos);
                    if list_at(text, &ns, pos).is_some() || list_at(text, &ns, to).is_some() {
                        false
                    } else {
                        let (from, to) = block_around(text, pos, to);
                        !items_for(&text[from..to]).is_empty()
                    }
                }
                _ => false,
            };
            Reply::ok(json!({ "enabled": ok }))
        }
        "add" | "split" | "break" | "para" | "indent" | "outdent" | "delete" | "move" => {
            let Some(l) = list else {
                return Reply::ok(json!({ "edit": Value::Null }));
            };
            let edit = match op {
                "add" => Some(add_item(text, &l, pos, &facts, &ns)),
                "split" => split_item(text, &l, pos, &facts, &ns),
                "break" => break_in_item(text, &l, pos, " \\\n", &facts, &ns),
                "para" => break_in_item(text, &l, pos, "\n\n", &facts, &ns),
                "indent" => indent_item(text, &l, pos, &facts, &ns),
                "outdent" => outdent_item(text, &l, pos, &facts, &ns),
                "delete" => delete_item(text, &l, pos, &facts, &ns),
                "move" => {
                    let by = v.get("by").and_then(Value::as_i64).unwrap_or(-1) as i32;
                    move_item(text, &l, pos, by, &facts, &ns)
                }
                _ => None,
            };
            Reply::ok(json!({ "edit": edit.map(|(t, c)| edit_value(t, c)) }))
        }
        "set-kind" => {
            let Some(l) = list else {
                return Reply::ok(json!({ "edit": Value::Null }));
            };
            let kind = v.get("kind").and_then(Value::as_str).unwrap_or("bullets");
            let (t, c) = set_kind(text, &l, kind, pos);
            Reply::ok(json!({ "edit": edit_value(t, c) }))
        }
        "make" => {
            let from = pos;
            let to = try_reply!(opt_pos(&v, "to", text, "listedit")).unwrap_or(from);
            let kind = v.get("kind").and_then(Value::as_str).unwrap_or("auto");
            let lang = v.get("lang").and_then(Value::as_str).unwrap_or("he");
            let made = make_list(text, &ns, from, to, kind, lang);
            Reply::ok(json!({ "edit": made.map(|(t, c)| edit_value(t, c)) }))
        }
        other => Reply::fail(format!("listedit: unknown operation {other}")),
    }
}

fn list_json(text: &str, l: &ListInfo) -> Value {
    json!({
        "from": u16(text, l.from),
        "to": u16(text, l.to),
        "argsFrom": u16(text, l.args_from),
        "argsTo": u16(text, l.args_to),
        "kind": l.kind,
        "name": l.name,
        "lang": l.lang,
        "depth": l.depth,
        "indent": l.indent,
        "items": l.items.iter().map(|it| json!({
            "from": u16(text, it.from),
            "to": u16(text, it.to),
            "bodyFrom": u16(text, it.body_from),
            "bodyTo": u16(text, it.body_to),
        })).collect::<Vec<_>>(),
    })
}

// ================================================================== tables

#[derive(Debug, Clone)]
struct TableCell {
    from: usize,
    to: usize,
    body: String,
    header: bool,
    span: usize,
    /// The cell command as the writer spelt it, when the cell is an ordinary or
    /// a header cell. Empty for a blank cell and for a merged one, which takes
    /// the table's own spelling below.
    name: String,
    /// The cell's own argument list, parentheses included, as written. A
    /// re-render used to drop it (#487's family); a merged cell carries its
    /// span there instead.
    args: String,
    /// Any bodies after the first, written back verbatim.
    extra: String,
    /// A cell written as a bare argument ([א]) rather than a `תא` call, kept
    /// verbatim so a table edit does not replace the writer's cell with a
    /// command name they never wrote.
    raw: Option<String>,
}

#[derive(Debug, Clone)]
struct TableInfo {
    from: usize,
    to: usize,
    args_from: usize,
    args_to: usize,
    cols: usize,
    widths: Option<Vec<String>>,
    cells: Vec<TableCell>,
    options: Vec<String>,
    names: TableNames,
    /// Non-whitespace text in the table's arguments or bracketed body that is
    /// not part of any cell or option (#578). A re-render would drop it, so
    /// the structural edits refuse while this is present.
    stranded: Option<String>,
}

#[derive(Debug, Clone)]
struct TableNames {
    table: String,
    cell: String,
    header: String,
    merge: String,
    cols: String,
}

#[derive(Debug, Clone)]
struct Placement {
    index: usize,
    row: usize,
    col: usize,
    span: usize,
}

#[derive(Clone)]
struct Geometry {
    cells: Vec<TableCell>,
    cols: usize,
    rows: usize,
    grid: Vec<Placement>,
    by_row: Vec<Vec<Placement>>,
}

/// The `:` that makes an argument a named one, ignoring colons inside a
/// nested group, a string, raw text or a comment.
///
/// `table_at` used `arg.find(':')`, so `תא[א: ב]` — a cell whose prose holds a
/// colon — was read as an option called `תא[א`, and a table edit wrote the
/// whole cell a second time into the table's arguments.
fn arg_top_level_colon(text: &str, facts: &Facts, from: usize, to: usize) -> Option<usize> {
    let closes: HashMap<usize, usize> = facts.closes.iter().copied().collect();
    let mut ignored: HashMap<usize, usize> = HashMap::new();
    for r in &facts.comments {
        ignored.insert(r.from, r.to);
    }
    for r in &facts.raws {
        ignored.insert(r.from, r.to);
    }
    for r in &facts.strings {
        ignored.insert(r.from.saturating_sub(1), (r.to + 1).min(text.len()));
    }
    let bytes = text.as_bytes();
    let mut i = from;
    let mut depth = 0usize;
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
            Some(b':') if depth == 0 => return Some(i),
            _ => {}
        }
        i += 1;
    }
    None
}

/// The text in `[from, to)` that lies outside every covered range: a cell's
/// command and anything the writer put beside it. Commas and whitespace are
/// the table's own separators, not the writer's words.
fn table_text_outside(doc: &str, from: usize, to: usize, covered: &[(usize, usize)]) -> String {
    let to = to.min(doc.len());
    let from = from.min(to);
    let mut out = String::new();
    for (i, c) in doc[from..to].char_indices() {
        let at = from + i;
        if covered.iter().any(|&(a, b)| at >= a && at < b) {
            continue;
        }
        if c.is_whitespace() || c == ',' {
            continue;
        }
        out.push(c);
    }
    out
}

fn table_at(doc: &str, facts: &Facts, ns: &[Node], pos: usize) -> Option<TableInfo> {
    let found = ns
        .iter()
        .filter(|n| n.role == Role::Table && n.args.is_some() && pos >= n.from && pos <= n.to)
        .max_by_key(|n| n.depth)?;
    let (args_from, args_to) = found.args?;
    let mut cells = Vec::new();
    let mut options = Vec::new();
    let mut widths: Option<Vec<String>> = None;
    let mut cols = found.cols.max(1);
    let mut cols_name = None;
    let mut stranded = String::new();
    // Cell calls by their first byte, so a wide table's every argument is a
    // lookup and not a scan over every child. `tableedit at` runs on each
    // caret move, and a six-hundred-row table has twelve hundred of these.
    let mut cell_by_from: HashMap<usize, &Node> = HashMap::new();
    for &ci in &found.children {
        let c = &ns[ci];
        if matches!(c.role, Role::Cell { .. }) {
            cell_by_from.insert(c.from, c);
        }
    }
    // Walk the arguments in the order the writer wrote them. Cells are either
    // cell calls — a `תא`/`כותרת_תא`/`מיזוג` node — or bare content arguments,
    // which Typst reads as cells too (`#טבלה(עמודות: 2, [א], [ב])`). Collecting
    // only the nodes used to drop every bare cell on the first table edit.
    for (a, b) in split_args(doc, facts, args_from, args_to) {
        let slice = &doc[a..b];
        let arg = slice.trim();
        let lead = slice.len() - slice.trim_start().len();
        let first = a + lead;
        if let Some(colon) = arg_top_level_colon(doc, facts, a, b) {
            let key = doc[a..colon].trim();
            let val = doc[colon + 1..b].trim();
            if key == "עמודות" || key == "columns" {
                cols_name = Some(key.to_string());
                if val.starts_with('(') && val.ends_with(')') {
                    let inner = &val[1..val.len() - 1];
                    let parts: Vec<String> = inner
                        .split(',')
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect();
                    if !parts.is_empty() {
                        widths = Some(parts);
                        cols = widths.as_ref().unwrap().len();
                    }
                } else if let Ok(n) = val.parse::<usize>() {
                    cols = n.max(1);
                } else {
                    // `עמודות: א` is not a count the model can keep; the
                    // re-render would replace it with a number and lose the
                    // writer's letter (#578).
                    stranded.push_str(val.trim());
                }
            } else {
                options.push(arg.to_string());
            }
            continue;
        }
        if let Some(c) = cell_by_from.get(&first).copied() {
            if let Role::Cell { header, span, .. } = c.role {
                let body = c
                    .bodies
                    .first()
                    .map_or(String::new(), |&(a, b)| doc[a..b].to_string());
                let extra = c
                    .bodies
                    .iter()
                    .skip(1)
                    .map(|&(a, b)| format!("[{}]", &doc[a..b]))
                    .collect::<String>();
                let merge = matches!(c.role, Role::Cell { merge: true, .. });
                let args = if merge {
                    String::new()
                } else {
                    c.args
                        .map_or(String::new(), |(a, b)| format!("({})", &doc[a..b]))
                };
                cells.push(TableCell {
                    from: c.from,
                    to: c.to,
                    body,
                    header,
                    span: span.max(1) as usize,
                    name: if merge { String::new() } else { c.name.clone() },
                    args,
                    extra,
                    raw: None,
                });
                // Anything the writer put in this argument beside the cell
                // (`תא[ב]א תא[ג]`) is not a cell, and the re-render used to drop
                // it (#578). Remember it so the edit can refuse by name.
                stranded.push_str(&table_text_outside(doc, a, b, &[(c.from, c.to)]));
            }
            continue;
        }
        // A bare positional argument is a cell with no `תא` wrapper. Keep the
        // writer's own text exactly; `body` is its inner content for a content
        // block, so a merge or a header toggle can turn it into a real cell.
        let (body, raw) = if arg.starts_with('[') && arg.ends_with(']') && arg.len() >= 2 {
            (arg[1..arg.len() - 1].to_string(), Some(arg.to_string()))
        } else {
            (arg.to_string(), Some(arg.to_string()))
        };
        cells.push(TableCell {
            from: a,
            to: b,
            body,
            header: false,
            span: 1,
            name: String::new(),
            args: String::new(),
            extra: String::new(),
            raw,
        });
    }
    // The bracket form `#טבלה(עמודות: 2)[#תא[א] #תא[ב]]` carries its cells in
    // the table's body rather than its argument list. Those calls are still
    // child nodes, and leave them out and the first edit replaces the body
    // with an empty table.
    let mut seen: std::collections::HashSet<usize> = cells.iter().map(|c| c.from).collect();
    let mut body_cells: Vec<(usize, usize)> = Vec::new();
    for &ci in &found.children {
        let c = &ns[ci];
        if !seen.insert(c.from) {
            continue;
        }
        let in_body = found.bodies.iter().any(|&(a, b)| c.from >= a && c.to <= b);
        if !in_body {
            continue;
        }
        if let Role::Cell { header, span, .. } = c.role {
            body_cells.push((c.from, c.to));
            let body = c
                .bodies
                .first()
                .map_or(String::new(), |&(a, b)| doc[a..b].to_string());
            let extra = c
                .bodies
                .iter()
                .skip(1)
                .map(|&(a, b)| format!("[{}]", &doc[a..b]))
                .collect::<String>();
            let merge = matches!(c.role, Role::Cell { merge: true, .. });
            let args = if merge {
                String::new()
            } else {
                c.args
                    .map_or(String::new(), |(a, b)| format!("({})", &doc[a..b]))
            };
            cells.push(TableCell {
                from: c.from,
                to: c.to,
                body,
                header,
                span: span.max(1) as usize,
                name: if merge { String::new() } else { c.name.clone() },
                args,
                extra,
                raw: None,
            });
        }
    }
    for &(a, b) in &found.bodies {
        stranded.push_str(&table_text_outside(doc, a, b, &body_cells));
    }
    cells.sort_by_key(|c| c.from);
    let en = crate::docnodes::lang_of(&found.name) == "en";
    let names = TableNames {
        table: if en {
            "mktable".to_string()
        } else {
            "טבלה".to_string()
        },
        cell: if en {
            "cell".to_string()
        } else {
            "תא".to_string()
        },
        header: if en {
            "headcell".to_string()
        } else {
            "כותרת_תא".to_string()
        },
        merge: if en {
            "colspan_".to_string()
        } else {
            "מיזוג".to_string()
        },
        cols: cols_name.unwrap_or_else(|| {
            if en {
                "columns".to_string()
            } else {
                "עמודות".to_string()
            }
        }),
    };
    Some(TableInfo {
        from: found.from,
        to: found.to,
        args_from,
        args_to,
        cols,
        widths,
        cells,
        options,
        names,
        stranded: if stranded.is_empty() {
            None
        } else {
            Some(stranded)
        },
    })
}

fn layout(cells: &[TableCell], cols: usize) -> (Vec<Placement>, Vec<Vec<Placement>>, usize) {
    let mut grid: Vec<Placement> = Vec::new();
    let mut by_row: Vec<Vec<Placement>> = Vec::new();
    let mut row = 0usize;
    let mut col = 0usize;
    for (index, cell) in cells.iter().enumerate() {
        let span = cell.span.clamp(1, cols.max(1));
        if col > 0 && col + span > cols {
            row += 1;
            col = 0;
        }
        let p = Placement {
            index,
            row,
            col,
            span,
        };
        grid.push(p.clone());
        if by_row.len() <= row {
            by_row.resize_with(row + 1, Vec::new);
        }
        by_row[row].push(p);
        col += span;
        if col >= cols {
            row += 1;
            col = 0;
        }
    }
    let rows = if col == 0 { row } else { row + 1 };
    (grid, by_row, rows)
}

fn blank_cell(header: bool) -> TableCell {
    TableCell {
        from: usize::MAX,
        to: usize::MAX,
        body: String::new(),
        header,
        span: 1,
        name: String::new(),
        args: String::new(),
        extra: String::new(),
        raw: None,
    }
}

fn geometry(t: &TableInfo) -> Geometry {
    let mut cells = t.cells.clone();
    let (grid, mut by_row, rows) = layout(&cells, t.cols);
    if rows > 0 {
        let last = by_row.get(rows - 1).cloned().unwrap_or_default();
        let filled: usize = last.iter().map(|p| p.span).sum();
        let header = !last.is_empty() && last.iter().all(|p| cells[p.index].header);
        for _ in filled..t.cols {
            cells.push(blank_cell(header));
        }
        let (g, r, _) = layout(&cells, t.cols);
        return Geometry {
            cells,
            cols: t.cols,
            rows,
            grid: g,
            by_row: std::mem::take(&mut r.clone()),
        };
    }
    Geometry {
        cells,
        cols: t.cols,
        rows,
        grid,
        by_row: std::mem::take(&mut by_row),
    }
}

fn placement_at(g: &Geometry, row: usize, col: usize) -> Option<Placement> {
    g.by_row
        .get(row)?
        .iter()
        .find(|p| col >= p.col && col < p.col + p.span)
        .cloned()
}

fn cell_source(names: &TableNames, c: &TableCell) -> String {
    if c.span > 1 {
        format!("{}({})[{}]{}", names.merge, c.span, c.body, c.extra)
    } else if let Some(raw) = &c.raw {
        if c.header {
            format!("{}{}[{}]{}", names.header, c.args, c.body, c.extra)
        } else {
            raw.clone()
        }
    } else if !c.name.is_empty() {
        format!("{}{}[{}]{}", c.name, c.args, c.body, c.extra)
    } else if c.header {
        format!("{}{}[{}]{}", names.header, c.args, c.body, c.extra)
    } else {
        format!("{}{}[{}]{}", names.cell, c.args, c.body, c.extra)
    }
}

fn render_table(
    t: &TableInfo,
    cells: &[TableCell],
    cols: usize,
    widths: Option<&[String]>,
) -> String {
    let (_, by_row, rows) = layout(cells, cols);
    let mut lines: Vec<String> = Vec::new();
    for r in 0..rows {
        let row: Vec<String> = by_row
            .get(r)
            .map(|ps| {
                ps.iter()
                    .map(|p| cell_source(&t.names, &cells[p.index]))
                    .collect()
            })
            .unwrap_or_default();
        lines.push(format!("  {},", row.join(", ")));
    }
    let col_arg = match widths {
        Some(w) if w.len() == cols => format!("({})", w.join(", ")),
        _ => cols.to_string(),
    };
    let mut head = vec![format!("{}: {col_arg}", t.names.cols)];
    head.extend(t.options.iter().cloned());
    format!(
        "#{}({},\n{}\n)",
        t.names.table,
        head.join(", "),
        lines.join("\n")
    )
}

fn replace_range(doc: &str, from: usize, to: usize, source: &str) -> String {
    let mut out = String::new();
    out.push_str(&doc[..from]);
    out.push_str(source);
    out.push_str(&doc[to..]);
    out
}

fn row_start_index(grid: &[Placement], row: usize, count: usize) -> usize {
    grid.iter()
        .find(|p| p.row >= row)
        .map_or(count, |p| p.index)
}

fn insert_row(doc: &str, t: &TableInfo, after_row: i64) -> String {
    let g = geometry(t);
    let mut cells = g.cells.clone();
    let target = (after_row + 1).clamp(0, g.rows as i64) as usize;
    let at = row_start_index(&g.grid, target, cells.len());
    for _ in 0..t.cols {
        cells.insert(at, blank_cell(false));
    }
    replace_range(
        doc,
        t.from,
        t.to,
        &render_table(t, &cells, t.cols, t.widths.as_deref()),
    )
}

fn delete_row(doc: &str, t: &TableInfo, row: usize) -> String {
    let g = geometry(t);
    if g.rows <= 1 {
        return doc.to_string();
    }
    let keep: Vec<TableCell> = g
        .cells
        .iter()
        .enumerate()
        .filter(|(i, _)| g.grid.get(*i).is_none_or(|p| p.row != row))
        .map(|(_, c)| c.clone())
        .collect();
    replace_range(
        doc,
        t.from,
        t.to,
        &render_table(t, &keep, t.cols, t.widths.as_deref()),
    )
}

fn insert_column(doc: &str, t: &TableInfo, after_col: i64) -> String {
    let g = geometry(t);
    let at = (after_col + 1).clamp(0, t.cols as i64) as usize;
    let mut out: Vec<TableCell> = Vec::new();
    for r in 0..g.rows {
        let row_cells = g.by_row.get(r).cloned().unwrap_or_default();
        let header = !row_cells.is_empty() && row_cells.iter().all(|p| g.cells[p.index].header);
        let mut placed = false;
        for p in &row_cells {
            if !placed && p.col == at {
                out.push(blank_cell(header));
                placed = true;
            }
            let mut c = g.cells[p.index].clone();
            c.span = p.span;
            if !placed && p.col < at && p.col + p.span > at {
                c.span += 1;
                placed = true;
            }
            out.push(c);
        }
        if !placed {
            out.push(blank_cell(header));
        }
    }
    let widths = t.widths.as_ref().map(|w| {
        let mut out = w.clone();
        let pick = out
            .get(at.min(w.len().saturating_sub(1)))
            .cloned()
            .unwrap_or_else(|| "auto".into());
        out.insert(at.min(out.len()), pick);
        out
    });
    replace_range(
        doc,
        t.from,
        t.to,
        &render_table(t, &out, t.cols + 1, widths.as_deref()),
    )
}

fn delete_column(doc: &str, t: &TableInfo, col: usize) -> String {
    let g = geometry(t);
    if g.cols <= 1 {
        return doc.to_string();
    }
    let mut out = Vec::new();
    for r in 0..g.rows {
        for p in g.by_row.get(r).cloned().unwrap_or_default() {
            let covers = col >= p.col && col < p.col + p.span;
            if covers {
                if p.span > 1 {
                    let mut c = g.cells[p.index].clone();
                    c.span = p.span - 1;
                    out.push(c);
                }
            } else {
                let mut c = g.cells[p.index].clone();
                c.span = p.span;
                out.push(c);
            }
        }
    }
    let widths = t.widths.as_ref().map(|w| {
        w.iter()
            .enumerate()
            .filter(|(i, _)| *i != col)
            .map(|(_, s)| s.clone())
            .collect::<Vec<_>>()
    });
    replace_range(
        doc,
        t.from,
        t.to,
        &render_table(t, &out, t.cols - 1, widths.as_deref()),
    )
}

fn toggle_header_row(doc: &str, t: &TableInfo, row: usize) -> String {
    let g = geometry(t);
    let slice = g.by_row.get(row).cloned().unwrap_or_default();
    if slice.is_empty() {
        return doc.to_string();
    }
    let make_header = !slice.iter().all(|p| g.cells[p.index].header);
    if !slice
        .iter()
        .any(|p| p.span == 1 && g.cells[p.index].header != make_header)
    {
        return doc.to_string();
    }
    let mut cells = g.cells.clone();
    for p in &slice {
        cells[p.index].header = make_header;
        // The cell's own spelling may be the other kind's command name; clear
        // it so the renderer writes the header or ordinary spelling it chose.
        cells[p.index].name.clear();
    }
    replace_range(
        doc,
        t.from,
        t.to,
        &render_table(t, &cells, t.cols, t.widths.as_deref()),
    )
}

fn move_row(doc: &str, t: &TableInfo, row: usize, by: i32) -> String {
    let g = geometry(t);
    let other = row as i32 + by;
    if row >= g.rows || other < 0 || other as usize >= g.rows {
        return doc.to_string();
    }
    let other = other as usize;
    let slice = |r: usize| -> Vec<TableCell> {
        g.by_row.get(r).map_or_else(Vec::new, |ps| {
            ps.iter().map(|p| g.cells[p.index].clone()).collect()
        })
    };
    let (a, b) = if row < other {
        (row, other)
    } else {
        (other, row)
    };
    let mut out = Vec::new();
    for r in 0..g.rows {
        if r == a {
            out.extend(slice(b));
        } else if r == b {
            out.extend(slice(a));
        } else {
            out.extend(slice(r));
        }
    }
    replace_range(
        doc,
        t.from,
        t.to,
        &render_table(t, &out, t.cols, t.widths.as_deref()),
    )
}

fn move_column(doc: &str, t: &TableInfo, col: usize, by: i32) -> String {
    let g = geometry(t);
    let other = col as i32 + by;
    if col >= g.cols || other < 0 || other as usize >= g.cols {
        return doc.to_string();
    }
    let other = other as usize;
    if g.grid.iter().any(|p| {
        p.span > 1
            && [col, other]
                .iter()
                .any(|&c| c >= p.col && c < p.col + p.span)
    }) {
        return doc.to_string();
    }
    let mut out = Vec::new();
    for r in 0..g.rows {
        let mut by_col: HashMap<usize, Placement> = HashMap::new();
        for p in g.by_row.get(r).cloned().unwrap_or_default() {
            by_col.insert(p.col, p);
        }
        let mut c = 0usize;
        while c < t.cols {
            let want = if c == col {
                other
            } else if c == other {
                col
            } else {
                c
            };
            if let Some(p) = by_col.get(&want) {
                let mut cell = g.cells[p.index].clone();
                cell.span = p.span;
                out.push(cell);
                c += if want == c { p.span } else { 1 };
            } else {
                c += 1;
            }
        }
    }
    let widths = t.widths.as_ref().map(|w| {
        let mut w = w.clone();
        if col < w.len() && other < w.len() {
            w.swap(col, other);
        }
        w
    });
    replace_range(
        doc,
        t.from,
        t.to,
        &render_table(t, &out, t.cols, widths.as_deref()),
    )
}

fn merge_right(doc: &str, t: &TableInfo, row: usize, col: usize) -> String {
    let g = geometry(t);
    let Some(here) = placement_at(&g, row, col) else {
        return doc.to_string();
    };
    let next = g
        .by_row
        .get(row)
        .and_then(|ps| ps.iter().find(|p| p.col == here.col + here.span).cloned());
    let Some(next) = next else {
        return doc.to_string();
    };
    if here.col + here.span + next.span > g.cols {
        return doc.to_string();
    }
    let mut merged = g.cells[here.index].clone();
    let body = [merged.body.trim(), g.cells[next.index].body.trim()]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    merged.body = body;
    // Every body of the second cell is its text as much as its first one is;
    // merging kept only the first and silently dropped the rest.
    merged.extra.push_str(&g.cells[next.index].extra);
    merged.span = here.span + next.span;
    merged.raw = None;
    let out: Vec<TableCell> = g
        .grid
        .iter()
        .filter(|p| p.index != next.index)
        .map(|p| {
            if p.index == here.index {
                merged.clone()
            } else {
                let mut c = g.cells[p.index].clone();
                c.span = p.span;
                c
            }
        })
        .collect();
    replace_range(
        doc,
        t.from,
        t.to,
        &render_table(t, &out, t.cols, t.widths.as_deref()),
    )
}

fn split_cell(doc: &str, t: &TableInfo, row: usize, col: usize) -> String {
    let g = geometry(t);
    let Some(here) = placement_at(&g, row, col) else {
        return doc.to_string();
    };
    if here.span <= 1 {
        return doc.to_string();
    }
    let mut out = Vec::new();
    for p in &g.grid {
        if p.index != here.index {
            let mut c = g.cells[p.index].clone();
            c.span = p.span;
            out.push(c);
            continue;
        }
        let mut c = g.cells[p.index].clone();
        c.span = 1;
        let header = c.header;
        out.push(c);
        for _ in 1..p.span {
            out.push(blank_cell(header));
        }
    }
    replace_range(
        doc,
        t.from,
        t.to,
        &render_table(t, &out, t.cols, t.widths.as_deref()),
    )
}

fn delete_table(doc: &str, t: &TableInfo) -> String {
    let before = doc[..t.from].trim_end_matches([' ', '\t']);
    let after = doc[t.to..].trim_start_matches([' ', '\t']);
    let after = after.strip_prefix('\n').unwrap_or(after);
    let joined = format!("{before}\n{after}");
    let mut out = String::new();
    let mut newlines = 0;
    for c in joined.chars() {
        if c == '\n' {
            newlines += 1;
            if newlines >= 3 {
                continue;
            }
        } else {
            newlines = 0;
        }
        out.push(c);
    }
    out
}

fn cell_body_from_end(c: &TableCell) -> (usize, usize) {
    let to = c.to.saturating_sub(1);
    (to.saturating_sub(c.body.len()), to)
}

fn step_cell(t: &TableInfo, pos: usize, by: i32) -> Option<usize> {
    let here = t.cells.iter().position(|c| pos >= c.from && pos <= c.to);
    let next = match here {
        Some(i) => i as i32 + by,
        None => {
            let from = if by == 1 {
                let first_after = t
                    .cells
                    .iter()
                    .position(|c| c.from > pos)
                    .map_or(t.cells.len() as i32, |i| i as i32);
                first_after - 1
            } else {
                t.cells
                    .iter()
                    .position(|c| c.from > pos)
                    .map_or(t.cells.len() as i32, |i| i as i32)
            };
            from + by
        }
    };
    if next < 0 || next as usize >= t.cells.len() {
        return None;
    }
    Some(cell_body_from_end(&t.cells[next as usize]).0)
}

fn step_grid(t: &TableInfo, pos: usize, drow: i32, dcol: i32) -> Option<usize> {
    let here = t.cells.iter().position(|c| pos >= c.from && pos <= c.to)?;
    let g = geometry(t);
    let at = g.grid.get(here)?;
    let row = at.row as i32 + drow;
    if row < 0 || row as usize >= g.rows {
        return None;
    }
    let col = if dcol > 0 {
        at.col + at.span
    } else {
        (at.col as i32 + dcol).max(0) as usize
    };
    if (dcol < 0 && at.col == 0) || col >= t.cols {
        return None;
    }
    let p = placement_at(&g, row as usize, col)?;
    if p.index >= t.cells.len() {
        return None;
    }
    Some(cell_body_from_end(&t.cells[p.index]).0)
}

/// The track list this table renders with — none when it renders a bare count.
///
/// `render_table` writes a track list only when it has one per column, so a
/// list of the wrong length is already invisible; the width questions compare
/// what would be written against what is written now.
fn tracks_now<'a>(t: &'a TableInfo, g: &Geometry) -> Option<&'a [String]> {
    t.widths.as_deref().filter(|w| w.len() == g.cols)
}

fn same_tracks(a: Option<&[String]>, b: Option<&[String]>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => a == b,
        _ => a.is_none() && b.is_none(),
    }
}

/// The tracks this table would declare once one column is set to `width`.
fn tracks_with(t: &TableInfo, g: &Geometry, col: usize, width: &str) -> Option<Vec<String>> {
    let mut widths: Vec<String> = match tracks_now(t, g) {
        Some(w) => w.to_vec(),
        None => vec!["auto".to_string(); g.cols],
    };
    if col < widths.len() {
        let w = width.trim();
        widths[col] = if w.is_empty() {
            "auto".to_string()
        } else {
            w.to_string()
        };
    }
    // Every track `auto` says exactly what the bare count says, so drop back to
    // the count rather than leaving noise in the writer's source.
    if widths.iter().all(|w| w == "auto") {
        None
    } else {
        Some(widths)
    }
}

/// Is the table operation named available where the caret is?
///
/// Answered from the geometry alone: no rendering, no second copy of the
/// document. These are what the ribbon, the menus and the hydra ask on every
/// caret move, and each edit below asks its own predicate — so "the control is
/// enabled" and "the operation acts" are one sentence rather than two that can
/// drift apart (the client's `table.ts` puts them side by side too).
///
/// The rule is *structurally possible here*, which is not always "the text
/// differs": swapping two identical rows applies and produces identical source.
fn table_can(t: &TableInfo, g: &Geometry, v: &Value, pos: usize) -> bool {
    let action = v.get("action").and_then(Value::as_str).unwrap_or("");
    let by = v.get("by").and_then(Value::as_i64).unwrap_or(1) as i32;
    let (caret_row, caret_col) = t
        .cells
        .iter()
        .position(|c| pos >= c.from && pos <= c.to)
        .and_then(|i| g.grid.get(i))
        .map_or((0usize, 0usize), |p| (p.row, p.col));
    let row = v
        .get("row")
        .and_then(Value::as_u64)
        .map_or(caret_row, |n| n as usize);
    let col = v
        .get("col")
        .and_then(Value::as_u64)
        .map_or(caret_col, |n| n as usize);
    match action {
        "insertRow" | "insertColumn" | "deleteTable" => true,
        // Never the last one: a table with no rows cannot be edited back into one.
        "deleteRow" => g.rows > 1,
        "deleteColumn" => g.cols > 1,
        "moveRow" => {
            let other = row as i64 + by as i64;
            row < g.rows && other >= 0 && other < g.rows as i64
        }
        // Refused when either column is crossed by a merge: there is no honest
        // way to reorder half of a spanning cell.
        "moveColumn" => {
            let other = col as i64 + by as i64;
            if col >= g.cols || other < 0 || other >= g.cols as i64 {
                return false;
            }
            let other = other as usize;
            !g.grid.iter().any(|p| {
                p.span > 1
                    && [col, other]
                        .iter()
                        .any(|&c| c >= p.col && c < p.col + p.span)
            })
        }
        "mergeRight" => {
            let Some(here) = placement_at(g, row, col) else {
                return false;
            };
            let next = g
                .by_row
                .get(row)
                .and_then(|r| r.iter().find(|p| p.col == here.col + here.span));
            match next {
                Some(n) => here.col + here.span + n.span <= g.cols,
                None => false,
            }
        }
        "splitCell" => placement_at(g, row, col).is_some_and(|p| p.span > 1),
        // A header row toggles when at least one *single* cell in it would
        // change: `cell_source` has no spanning-header form, so a row made only
        // of merges renders identically whichever way the flag goes.
        "toggleHeaderRow" => {
            let Some(slice) = g.by_row.get(row).filter(|s| !s.is_empty()) else {
                return false;
            };
            let make_header = !slice.iter().all(|p| g.cells[p.index].header);
            slice
                .iter()
                .any(|p| p.span == 1 && g.cells[p.index].header != make_header)
        }
        "setColumnWidth" => {
            let width = v.get("width").and_then(Value::as_str).unwrap_or("auto");
            if col >= g.cols {
                return false;
            }
            let want = tracks_with(t, g, col, width);
            !same_tracks(tracks_now(t, g), want.as_deref())
        }
        "equalColumns" => {
            let equal = vec!["1fr".to_string(); g.cols];
            !same_tracks(tracks_now(t, g), Some(equal.as_slice()))
        }
        "autoColumns" => tracks_now(t, g).is_some(),
        "stepCell" => step_cell(t, pos, by).is_some(),
        "stepGrid" => {
            let drow = v.get("drow").and_then(Value::as_i64).unwrap_or(0) as i32;
            let dcol = v.get("dcol").and_then(Value::as_i64).unwrap_or(0) as i32;
            step_grid(t, pos, drow, dcol).is_some()
        }
        _ => false,
    }
}

/// A bilingual reason naming the text outside the table's cells that a
/// re-render would otherwise drop (#578).
fn stranded_refusal(t: &TableInfo) -> Option<String> {
    let stranded = t.stranded.as_ref()?;
    let count = stranded.chars().count();
    let snip: String = stranded.chars().take(40).collect();
    let ell = if count > 40 { "…" } else { "" };
    Some(format!(
        "לא ניתן לערוך את הטבלה כי יש טקסט מחוץ לתאים שעומד בדרך: \"{snip}{ell}\" · cannot edit the table: text outside its cells is in the way: \"{snip}{ell}\""
    ))
}

/// `tableedit`: the table around a caret, its grid, and every structural edit —
/// `at`, `row`, `col`, `insert-row`, `delete-row`, `move-row`, `insert-column`,
/// `delete-column`, `move-column`, `toggle-header`, `merge`, `split`,
/// `set-width`, `equal-columns`, `auto-columns`, `delete`, `step-cell`,
/// `step-grid`, `caret-in`, and `can` — which of those the caret can run.
pub fn tableedit_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "tableedit") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let op = v.get("op").and_then(Value::as_str).unwrap_or("at");
    let facts = scan_bytes(text, false);
    let ns = nodes(text, &facts);
    let pos = try_reply!(opt_pos(&v, "pos", text, "tableedit")).unwrap_or(0);
    if op == "caret-in" {
        let at = pos;
        let from_end = v.get("fromEnd").and_then(Value::as_u64).unwrap_or(0) as usize;
        let Some(t) = table_at(text, &facts, &ns, at) else {
            return Reply::ok(json!({ "caret": u16(text, at.min(text.len())) }));
        };
        let g = geometry(&t);
        if g.rows == 0 {
            return Reply::ok(json!({ "caret": u16(text, t.args_to.min(text.len())) }));
        }
        let want_row = v.get("row").and_then(Value::as_u64).unwrap_or(0) as usize;
        let want_col = v.get("col").and_then(Value::as_u64).unwrap_or(0) as usize;
        let row = want_row.min(g.rows - 1);
        let in_row = g.by_row.get(row).cloned().unwrap_or_default();
        if in_row.is_empty() {
            return Reply::ok(json!({ "caret": u16(text, t.args_to.min(text.len())) }));
        }
        let p = placement_at(&g, row, want_col)
            .or_else(|| in_row.get(want_col.min(in_row.len() - 1)).cloned())
            .unwrap();
        let (start, end) = cell_body_from_end(&g.cells[p.index]);
        let caret = g.cells[p.index]
            .to
            .saturating_sub(from_end)
            .clamp(start, end);
        return Reply::ok(json!({ "caret": u16(text, caret) }));
    }
    let table = table_at(text, &facts, &ns, pos);
    let geom = table.as_ref().map(geometry);
    let grid_pos = |t: &TableInfo| -> Option<(usize, usize)> {
        let i = t.cells.iter().position(|c| pos >= c.from && pos <= c.to)?;
        let g = geometry(t);
        let p = g.grid.get(i)?;
        Some((p.row, p.col))
    };
    match op {
        "at" => {
            let Some(t) = table else {
                return Reply::ok(json!({ "table": Value::Null }));
            };
            let index = t.cells.iter().position(|c| pos >= c.from && pos <= c.to);
            let g = geom.clone().unwrap();
            let (row, col) = match index.and_then(|i| g.grid.get(i)) {
                Some(p) => (p.row, p.col),
                None => (g.rows.saturating_sub(1), g.cols.saturating_sub(1)),
            };
            Reply::ok(json!({
                "table": {
                    "from": u16(text, t.from), "to": u16(text, t.to),
                    "argsFrom": u16(text, t.args_from), "argsTo": u16(text, t.args_to),
                    "cols": t.cols, "rows": g.rows,
                    "widths": t.widths,
                    "options": t.options,
                    "names": { "table": t.names.table, "cell": t.names.cell, "header": t.names.header, "merge": t.names.merge, "cols": t.names.cols },
                    "cells": t.cells.iter().map(|c| json!({
                        "from": u16(text, c.from), "to": u16(text, c.to),
                        "body": c.body, "header": c.header, "span": c.span,
                    })).collect::<Vec<_>>(),
                },
                "cellIndex": index,
                "row": row,
                "col": col,
            }))
        }
        "step-cell" | "step-grid" => {
            let Some(t) = table else {
                return Reply::ok(json!({ "caret": Value::Null }));
            };
            let by = v.get("by").and_then(Value::as_i64).unwrap_or(1) as i32;
            let drow = v.get("drow").and_then(Value::as_i64).unwrap_or(0) as i32;
            let dcol = v.get("dcol").and_then(Value::as_i64).unwrap_or(0) as i32;
            let at = if op == "step-cell" {
                step_cell(&t, pos, by)
            } else {
                step_grid(&t, pos, drow, dcol)
            };
            Reply::ok(json!({ "caret": at.map(|a| u16(text, a)) }))
        }
        "insert-row" | "delete-row" | "move-row" | "insert-column" | "delete-column"
        | "move-column" | "toggle-header" | "merge" | "split" | "delete" => {
            let Some(t) = table else {
                return Reply::ok(json!({ "edit": Value::Null }));
            };
            // A re-render rewrites the whole table from its parsed cells. Text
            // stranded between cells is not a cell, and the re-render used to
            // drop it (#578); refuse by name instead of losing it. `delete`
            // removes the table on purpose, text and all.
            if op != "delete" {
                if let Some(why) = stranded_refusal(&t) {
                    return Reply::fail(why);
                }
            }
            let index = v.get("index").and_then(Value::as_i64).unwrap_or(0) as i32;
            let by = v.get("by").and_then(Value::as_i64).unwrap_or(1) as i32;
            let grid_pos = grid_pos(&t).unwrap_or((0, 0));
            let (row, col) = (
                v.get("row")
                    .and_then(Value::as_u64)
                    .map_or(grid_pos.0, |n| n as usize),
                v.get("col")
                    .and_then(Value::as_u64)
                    .map_or(grid_pos.1, |n| n as usize),
            );
            let out = match op {
                "insert-row" => Some(insert_row(text, &t, index as i64)),
                "delete-row" => Some(delete_row(
                    text,
                    &t,
                    if v.get("row").is_some() {
                        row
                    } else {
                        grid_pos.0
                    },
                )),
                "move-row" => Some(move_row(text, &t, row, by)),
                "insert-column" => Some(insert_column(text, &t, index as i64)),
                "delete-column" => Some(delete_column(
                    text,
                    &t,
                    if v.get("col").is_some() {
                        col
                    } else {
                        grid_pos.1
                    },
                )),
                "move-column" => Some(move_column(text, &t, col, by)),
                "toggle-header" => Some(toggle_header_row(text, &t, row)),
                "merge" => Some(merge_right(text, &t, row, col)),
                "split" => Some(split_cell(text, &t, row, col)),
                "delete" => Some(delete_table(text, &t)),
                _ => None,
            };
            Reply::ok(json!({ "edit": out.map(|t2| json!({ "text": t2 })) }))
        }
        "can" => {
            let Some(t) = table else {
                return Reply::ok(json!({ "enabled": false }));
            };
            let g = geom.clone().unwrap();
            Reply::ok(json!({ "enabled": table_can(&t, &g, &v, pos) }))
        }
        "set-width" | "equal-columns" | "auto-columns" => {
            let Some(t) = table else {
                return Reply::ok(json!({ "edit": Value::Null }));
            };
            if let Some(why) = stranded_refusal(&t) {
                return Reply::fail(why);
            }
            let g = geom.clone().unwrap();
            let out = match op {
                "set-width" => {
                    let col = v.get("col").and_then(Value::as_u64).unwrap_or(0) as usize;
                    let width = v.get("width").and_then(Value::as_str).unwrap_or("auto");
                    if col >= g.cols {
                        return Reply::ok(json!({ "edit": Value::Null }));
                    }
                    let mut widths = t
                        .widths
                        .clone()
                        .filter(|w| w.len() == g.cols)
                        .unwrap_or_else(|| vec!["auto".to_string(); g.cols]);
                    widths[col] = if width.trim().is_empty() {
                        "auto".into()
                    } else {
                        width.trim().to_string()
                    };
                    if widths.iter().all(|w| w == "auto") {
                        render_table(&t, &g.cells, t.cols, None)
                    } else {
                        render_table(&t, &g.cells, t.cols, Some(&widths))
                    }
                }
                "equal-columns" => {
                    let widths = vec!["1fr".to_string(); g.cols];
                    render_table(&t, &g.cells, t.cols, Some(&widths))
                }
                "auto-columns" => render_table(&t, &g.cells, t.cols, None),
                _ => unreachable!(),
            };
            let whole = replace_range(text, t.from, t.to, &out);
            Reply::ok(json!({ "edit": { "text": whole } }))
        }
        other => Reply::fail(format!("tableedit: unknown operation {other}")),
    }
}

// ================================================================== structure

fn line_bounds(doc: &str, pos: usize) -> (usize, usize) {
    let p = pos.min(doc.len());
    let from = if p == 0 {
        0
    } else {
        doc[..p].rfind('\n').map_or(0, |i| i + 1)
    };
    let to = doc[p..].find('\n').map_or(doc.len(), |i| p + i);
    (from, to)
}

#[cfg(test)]
std::thread_local! {
    static HEADING_STEPS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
fn count_heading_step() {
    HEADING_STEPS.with(|c| c.set(c.get() + 1));
}

fn headings_list(doc: &str, facts: &Facts, ns: &[Node]) -> Vec<(usize, usize, u32)> {
    // Headings in document order. For each one the section ends at the first
    // later heading at the same level or above. The old walk asked every later
    // node for that closer, so a sefer of thousands of simanim paid the square
    // on every caret move (this answer is the context strip's, asked on every
    // keystroke). A stack of the headings still open closes each one at its
    // first closer: one visit per heading.
    let mut heads: Vec<(usize, u32)> = ns
        .iter()
        .filter_map(|n| match n.role {
            Role::Heading { level, .. } => Some((n.from, level)),
            _ => None,
        })
        .collect();
    heads.sort_by_key(|h| h.0);
    let mut out: Vec<(usize, usize, u32)> = Vec::with_capacity(heads.len());
    let mut open: Vec<usize> = Vec::new();
    for (from, level) in heads {
        #[cfg(test)]
        count_heading_step();
        while let Some(&top) = open.last() {
            #[cfg(test)]
            count_heading_step();
            let (top_from, _, top_level) = out[top];
            if top_from == from || top_level < level {
                break;
            }
            out[top].1 = from;
            open.pop();
        }
        out.push((from, doc.len(), level));
        open.push(out.len() - 1);
    }
    let _ = facts;
    out
}

/// `structureedit`: which structure the caret is in and where it stands —
/// `at`, `near` and `where-am-i`, the rule `structure.ts::structureAt` states.
pub fn structure_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "structure") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let pos = match pos_of(&v, text, "structure") {
        Ok(p) => p,
        Err(r) => return r,
    };
    let op = v.get("op").and_then(Value::as_str).unwrap_or("at");
    // The document key the editor's mirrors already send with `notes` and `scan`
    // (#238). With it, the byte scan and the note list come from the held
    // document (`kindex.rs`) instead of being rebuilt from the text on every
    // keystroke and every caret move; without it — a stateless caller, the
    // tests — the same answer is built from the text, as it always was.
    let doc = v.get("doc").and_then(Value::as_str);
    crate::kindex::with_whole(doc, text, Rules::app(), |whole| {
        let facts = &whole.scan.facts;
        let ns = whole.scan.nodes.as_slice();
        let notes = whole.notes;
        let note_at = |p: usize| -> Option<(usize, usize)> {
            notes
                .iter()
                .filter(|n| {
                    let here = (n.from <= p && p <= n.to)
                        || (n.has_body && n.body_from <= p && p <= n.body_to)
                        || n.deferred
                            .as_ref()
                            .and_then(|d| d.def.as_ref())
                            .is_some_and(|r| r.start <= p && p <= r.end);
                    here
                })
                .max_by_key(|n| (n.depth, n.from))
                .map(|n| (n.from, n.depth))
        };
        let answer_at = |p: usize| -> Value {
            let list = list_at(text, ns, p);
            let table = table_at(text, facts, ns, p);
            let note = note_at(p);
            let hs = headings_list(text, facts, ns);
            let section = hs.iter().filter(|h| h.0 <= p).max_by_key(|h| h.0);
            let (lf, lt) = line_bounds(text, p);
            let line = text[lf..lt].trim();
            let mut spans: Vec<(&str, usize)> = Vec::new();
            if let Some(l) = &list {
                spans.push(("list", l.from));
            }
            if let Some(t) = &table {
                spans.push(("table", t.from));
            }
            if let Some((from, _)) = note {
                spans.push(("note", from));
            }
            let structure = spans
                .iter()
                .max_by_key(|(_, from)| *from)
                .map(|(s, _)| *s)
                .or_else(|| {
                    if section.is_some() && !line.is_empty() {
                        Some("heading")
                    } else {
                        None
                    }
                });
            let structure = match structure {
                Some(s) => json!(s),
                None => Value::Null,
            };
            let rows = match structure.as_str() {
                Some("list") => {
                    let l = list.as_ref().unwrap();
                    let rows = l.items.len();
                    let row = item_at(l, p, text, Some(facts), ns)
                        .map(|(_, i)| i + 1)
                        .unwrap_or_else(|| if rows == 0 { 1 } else { rows });
                    json!({ "structure": "list", "row": row, "rows": rows, "col": l.depth + 1, "cols": l.depth + 1 })
                }
                Some("heading") => {
                    let h = section.unwrap();
                    let idx = hs.iter().position(|x| x.0 == h.0).unwrap_or(0);
                    json!({ "structure": "heading", "row": idx + 1, "rows": hs.len(), "col": h.2, "cols": 9 })
                }
                Some("note") => {
                    let (_, depth) = note.unwrap();
                    json!({ "structure": "note", "row": depth + 1, "rows": depth + 1, "col": 1, "cols": 1 })
                }
                Some("table") => {
                    let t = table.as_ref().unwrap();
                    let g = geometry(t);
                    let (row, col) = g
                        .grid
                        .iter()
                        .zip(t.cells.iter())
                        .find(|(_, c)| p >= c.from && p <= c.to)
                        .map(|(pl, _)| (pl.row, pl.col))
                        .unwrap_or((g.rows.saturating_sub(1), g.cols.saturating_sub(1)));
                    json!({ "structure": "table", "row": row + 1, "rows": g.rows.max(1), "col": col + 1, "cols": g.cols })
                }
                _ => Value::Null,
            };
            json!({ "structure": structure, "where": rows })
        };
        match op {
            "at" => Reply::ok(answer_at(pos)),
            "near" => {
                let here = answer_at(pos);
                if !here["structure"].is_null() {
                    return Reply::ok(
                        json!({ "at": u16(text, pos), "structure": here["structure"], "where": here["where"] }),
                    );
                }
                let mut i = pos.min(text.len());
                let bytes = text.as_bytes();
                while i > 0 && bytes[i - 1].is_ascii_whitespace() {
                    i -= 1;
                }
                if i > 0 && (bytes[i - 1] == b')' || bytes[i - 1] == b']') {
                    let inside = i - 1;
                    let s = answer_at(inside);
                    if !s["structure"].is_null() {
                        return Reply::ok(
                            json!({ "at": u16(text, inside), "structure": s["structure"], "where": s["where"] }),
                        );
                    }
                }
                Reply::ok(json!({ "structure": Value::Null }))
            }
            other => Reply::fail(format!("structure: unknown operation {other}")),
        }
    })
}

// ================================================================== noteflow

fn note_innermost(
    notes: &[crate::noteindex::NoteRow],
    pos: usize,
) -> Option<&crate::noteindex::NoteRow> {
    notes
        .iter()
        .filter(|n| n.has_body && pos >= n.body_from && pos <= n.body_to)
        .max_by_key(|n| n.depth)
}

fn change_between(a: &str, b: &str) -> (usize, usize, String) {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let room = a.len().min(b.len());
    let mut p = 0usize;
    while p < room && ab[p] == bb[p] {
        p += 1;
    }
    // A shared UTF-8 lead byte is not a shared character: `א` and `ב` both
    // begin with `0xD7`, and stopping between their bytes would panic when the
    // slice is taken. Back up to a character boundary in both strings.
    while p > 0 && !(a.is_char_boundary(p) && b.is_char_boundary(p)) {
        p -= 1;
    }
    let mut q = 0usize;
    while q < room - p && ab[a.len() - 1 - q] == bb[b.len() - 1 - q] {
        q += 1;
    }
    while q > 0 && !(a.is_char_boundary(a.len() - q) && b.is_char_boundary(b.len() - q)) {
        q -= 1;
    }
    (p, a.len() - q, b[p..b.len() - q].to_string())
}

fn first_words(text: &str, n: usize) -> String {
    let plain = crate::words::words(text, 0, text.encode_utf16().count()).unwrap_or_default();
    let words: Vec<&str> = plain.split_whitespace().collect();
    let mut out = words.iter().take(n).cloned().collect::<Vec<_>>().join(" ");
    if words.len() > n {
        out.push('…');
    }
    out
}

// `noteflow`: where a note goes when it is hung, moved or split, and what
// deleting one takes with it — `at`, `scope`, `delete`, `delete-into`,
// `unwrap-range`, `para-in-note` and the deferred pairs below.

// ---------------------------------------------------------------- deferred pairs

fn note_lang(name: &str) -> &'static str {
    if name.chars().any(|c| ('\u{0590}'..='\u{05ff}').contains(&c)) {
        "he"
    } else {
        "en"
    }
}

fn ref_word(lang: &str) -> &'static str {
    if lang == "en" {
        "note_named"
    } else {
        "הערה_בשם"
    }
}

fn def_word(lang: &str) -> &'static str {
    if lang == "en" {
        "note_body"
    } else {
        "גוף_הערה"
    }
}

fn default_kind(lang: &str) -> &'static str {
    if lang == "en" {
        "fnote"
    } else {
        "הערה"
    }
}

fn kind_arg(lang: &str) -> &'static str {
    if lang == "en" {
        "kind"
    } else {
        "סוג"
    }
}

fn reference_text(name: &str, kind: Option<&str>, rest: &str, lang: &str, hash: bool) -> String {
    let mut args = vec![format!("\"{name}\"")];
    if let Some(k) = kind {
        if k != default_kind(lang) {
            args.push(format!("{}: {}", kind_arg(lang), k));
        }
    }
    if !rest.is_empty() {
        args.push(rest.to_string());
    }
    format!(
        "{}{}({})",
        if hash { "#" } else { "" },
        ref_word(lang),
        args.join(", ")
    )
}

fn definition_text(name: &str, body: &str, lang: &str) -> String {
    format!("#{}(\"{}\")[{}]", def_word(lang), name, body)
}

fn next_free_name(parts: &crate::docmodel::Deferred) -> String {
    let mut taken = std::collections::HashSet::new();
    for r in &parts.refs {
        taken.insert(r.name.clone());
    }
    for d in &parts.defs {
        taken.insert(d.name.clone());
    }
    let mut n = 1usize;
    loop {
        let s = n.to_string();
        if !taken.contains(&s) {
            return s;
        }
        n += 1;
    }
}

fn marker_pos(parts: &crate::docmodel::Deferred, name: &str) -> Option<usize> {
    parts.refs.iter().find(|r| r.name == name).map(|r| r.from)
}

fn kind_of_ref(r: &crate::docmodel::Ref) -> &str {
    r.kind.as_deref().unwrap_or_else(|| default_kind(r.lang))
}

/// The body this one belongs after and before, in reading order.
///
/// With `grouped`, the block comes first: bodies of one apparatus stay
/// together, and reading order decides the place within the block.
fn neighbours<'a>(
    parts: &'a crate::docmodel::Deferred,
    name: Option<&str>,
    grouped: bool,
) -> (
    Option<&'a crate::docmodel::Def>,
    Option<&'a crate::docmodel::Def>,
) {
    let last = parts.defs.last();
    let Some(name) = name else {
        return (last, None);
    };
    let Some(mine) = marker_pos(parts, name) else {
        return (last, None);
    };
    let mut ranks: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    if grouped {
        for r in &parts.refs {
            let k = kind_of_ref(r);
            if !ranks.contains_key(k) {
                let next = ranks.len();
                ranks.insert(k, next);
            }
        }
    }
    let rank = |n: &str| -> usize {
        if !grouped {
            return 0;
        }
        parts
            .refs
            .iter()
            .find(|r| r.name == n)
            .and_then(|r| ranks.get(kind_of_ref(r)).copied())
            .unwrap_or(usize::MAX)
    };
    let my_rank = rank(name);
    let mut after: Option<&crate::docmodel::Def> = None;
    let mut before: Option<&crate::docmodel::Def> = None;
    for d in &parts.defs {
        if d.name == name {
            continue;
        }
        let earlier = if !grouped {
            marker_pos(parts, &d.name).unwrap_or(usize::MAX) < mine
        } else {
            let r = rank(&d.name);
            r < my_rank || (r == my_rank && marker_pos(parts, &d.name).unwrap_or(usize::MAX) < mine)
        };
        if earlier {
            after = Some(d);
        } else if before.is_none() {
            before = Some(d);
        }
    }
    (after, before)
}

/// Where a new body goes in the file home, and where its definition starts.
fn file_new_body(
    text: &str,
    entry: &str,
    name: Option<&str>,
    parts: &crate::docmodel::Deferred,
    grouped: bool,
) -> (String, usize, usize) {
    let (after, before) = neighbours(parts, name, grouped);
    if let Some(a) = after {
        let at = a.to;
        return (
            format!("{}\n{}{}", &text[..at], entry, &text[at..]),
            at + 1,
            at + 1,
        );
    }
    if let Some(b) = before {
        let at = text[..b.from].rfind('\n').map_or(0, |i| i + 1);
        return (format!("{}{}\n{}", &text[..at], entry, &text[at..]), at, at);
    }
    if let Some((_, _, inner_from, inner_to)) = parts.region {
        let pad = if text[inner_from..inner_to].trim().is_empty() {
            "\n"
        } else {
            ""
        };
        let at = inner_to;
        return (
            format!("{}{}{}\n{}", &text[..at], pad, entry, &text[at..]),
            at + pad.len(),
            at + pad.len(),
        );
    }
    if let Some(last) = parts.defs.last() {
        let at = last.to;
        return (
            format!("{}\n{}{}", &text[..at], entry, &text[at..]),
            at + 1,
            at + 1,
        );
    }
    let trimmed = text.trim_end();
    let out = format!("{}\n\n{}\n", trimmed, entry);
    (out, trimmed.len() + 2, trimmed.len() + 2)
}

/// The start of the line, taking the preceding newline when the span stands alone.
fn line_start_alone(text: &str, from: usize, to: usize) -> usize {
    let ls = text[..from].rfind('\n').map_or(0, |i| i + 1);
    if !text[ls..from].trim().is_empty() {
        return from;
    }
    let le = text[to..].find('\n').map_or(text.len(), |i| to + i);
    if !text[to..le].trim().is_empty() {
        return from;
    }
    if ls == 0 {
        0
    } else {
        ls - 1
    }
}

fn line_end_alone(text: &str, from: usize, to: usize) -> usize {
    let ls = text[..from].rfind('\n').map_or(0, |i| i + 1);
    if !text[ls..from].trim().is_empty() {
        return to;
    }
    let le = text[to..].find('\n').map_or(text.len(), |i| to + i);
    if !text[to..le].trim().is_empty() {
        return to;
    }
    le
}

struct InlineNote {
    from: usize,
    to: usize,
    args: String,
    body_from: usize,
    body_to: usize,
    hash: bool,
    cmd: String,
}

/// The innermost inline note whose body holds pos.
fn inline_note_at(text: &str, pos: usize) -> Option<InlineNote> {
    let rows = crate::noteindex::Doc::new(text, Rules::app()).notes();
    let facts = scan_bytes(text, false);
    let closes: std::collections::HashMap<usize, usize> = facts.closes.iter().copied().collect();
    let mut best: Option<InlineNote> = None;
    for n in &rows {
        if !n.has_body || n.body_from > n.body_to || n.body_to > text.len() {
            continue;
        }
        if pos < n.from || pos > n.body_to + 1 {
            continue;
        }
        let hash = text.as_bytes().get(n.from) == Some(&b'#');
        let name_start = n.from + usize::from(hash);
        let name_end = name_start + n.command.len();
        if name_end > text.len() {
            continue;
        }
        let mut k = name_end;
        while k < text.len() && text.as_bytes()[k].is_ascii_whitespace() {
            k += 1;
        }
        let mut args = String::new();
        if text.as_bytes().get(k) == Some(&b'(') {
            let Some(&close) = closes.get(&k) else {
                continue;
            };
            args = text[k + 1..close].trim().to_string();
            k = close + 1;
            while k < text.len() && text.as_bytes()[k].is_ascii_whitespace() {
                k += 1;
            }
        }
        if text.as_bytes().get(k) != Some(&b'[') {
            continue;
        }
        let Some(&body_close) = closes.get(&k) else {
            continue;
        };
        let found = InlineNote {
            from: n.from,
            to: body_close + 1,
            args,
            body_from: k + 1,
            body_to: body_close,
            hash,
            cmd: n.command.clone(),
        };
        if best.as_ref().is_none_or(|b| found.from > b.from) {
            best = Some(found);
        }
    }
    best
}

/// The same inline note, from a row the note index already found.
fn inline_note_from_row(
    text: &str,
    n: &crate::noteindex::NoteRow,
    closes: &std::collections::HashMap<usize, usize>,
) -> Option<InlineNote> {
    if !n.has_body || n.body_from > n.body_to || n.body_to > text.len() {
        return None;
    }
    let hash = text.as_bytes().get(n.from) == Some(&b'#');
    let name_start = n.from + usize::from(hash);
    let name_end = name_start + n.command.len();
    if name_end > text.len() {
        return None;
    }
    let mut k = name_end;
    while k < text.len() && text.as_bytes()[k].is_ascii_whitespace() {
        k += 1;
    }
    let mut args = String::new();
    if text.as_bytes().get(k) == Some(&b'(') {
        let &close = closes.get(&k)?;
        args = text[k + 1..close].trim().to_string();
        k = close + 1;
        while k < text.len() && text.as_bytes()[k].is_ascii_whitespace() {
            k += 1;
        }
    }
    if text.as_bytes().get(k) != Some(&b'[') {
        return None;
    }
    let &body_close = closes.get(&k)?;
    Some(InlineNote {
        from: n.from,
        to: body_close + 1,
        args,
        body_from: k + 1,
        body_to: body_close,
        hash,
        cmd: n.command.clone(),
    })
}

fn defer_inline_note(text: &str, pos: usize, grouped: bool) -> Option<(String, usize)> {
    let note = inline_note_at(text, pos)?;
    let parts = crate::docmodel::deferred_of(text);
    let name = next_free_name(&parts);
    let body = &text[note.body_from..note.body_to];
    let lang = note_lang(&note.cmd);
    let kind = if note.cmd == default_kind(lang) {
        None
    } else {
        Some(note.cmd.as_str())
    };
    let marker = reference_text(&name, kind, &note.args, lang, note.hash);
    let with_marker = format!("{}{}{}", &text[..note.from], marker, &text[note.to..]);
    let entry = definition_text(&name, body, lang);
    // The filing is decided over the text with the new marker in it, not the
    // text before it: the marker is what gives the new body its place.
    let filing = crate::docmodel::deferred_of(&with_marker);
    let (out, _, _) = file_new_body(&with_marker, &entry, Some(&name), &filing, grouped);
    Some((out, note.from + marker.len()))
}

fn insert_deferred(
    text: &str,
    pos: usize,
    kind: Option<&str>,
    lang: &str,
    grouped: bool,
) -> (String, usize) {
    let parts = crate::docmodel::deferred_of(text);
    let name = next_free_name(&parts);
    let marker = reference_text(&name, kind, "", lang, true);
    let with_marker = format!("{}{}{}", &text[..pos], marker, &text[pos..]);
    let entry = definition_text(&name, "", lang);
    // Re-read the text with its new marker: its reading order places the body.
    let filing = crate::docmodel::deferred_of(&with_marker);
    let (out, at, _) = file_new_body(&with_marker, &entry, Some(&name), &filing, grouped);
    (out, at + entry.len() - 1)
}

fn inline_deferred_note(text: &str, pos: usize) -> Option<(String, usize)> {
    let parts = crate::docmodel::deferred_of(text);
    let refs: Vec<&crate::docmodel::Ref> = parts
        .refs
        .iter()
        .filter(|r| pos >= r.from && pos <= r.to)
        .collect();
    let r = refs.iter().max_by_key(|r| r.from)?;
    if parts.refs.iter().filter(|o| o.name == r.name).count() > 1 {
        return None;
    }
    let def = parts.defs.iter().find(|d| d.name == r.name)?;
    let body = &text[def.body_from..def.body_to];
    let cmd = r
        .kind
        .clone()
        .unwrap_or_else(|| default_kind(r.lang).to_string());
    let call = format!(
        "{}{}{}[{}]",
        if r.hash { "#" } else { "" },
        cmd,
        if r.rest.is_empty() {
            String::new()
        } else {
            format!("({})", r.rest)
        },
        body
    );
    let def_from = line_start_alone(text, def.from, def.to);
    let def_to = line_end_alone(text, def.from, def.to);
    let edits = vec![
        (r.from, r.to, call.clone()),
        (def_from, def_to, String::new()),
    ];
    let mut out = text.to_string();
    let mut sorted = edits;
    sorted.sort_by_key(|b| std::cmp::Reverse(b.0));
    for (from, to, insert) in sorted {
        out = format!("{}{}{}", &out[..from], insert, &out[to..]);
    }
    if crate::docmodel::deferred_of(&out).defs.is_empty() {
        out = format!("{}\n", out.trim_end());
    }
    let caret = if r.from < def_from {
        r.from + call.len()
    } else {
        r.from + call.len() - (def_to - def_from)
    };
    let caret = caret.min(out.len());
    Some((out, caret))
}

fn create_body_for(text: &str, name: &str, grouped: bool) -> (String, usize) {
    let parts = crate::docmodel::deferred_of(text);
    let lang = parts
        .refs
        .iter()
        .find(|r| r.name == name)
        .map_or("he", |r| r.lang);
    let entry = definition_text(name, "", lang);
    let (out, at, _) = file_new_body(text, &entry, Some(name), &parts, grouped);
    (out, at + entry.len() - 1)
}

fn defer_all_inline(text: &str, grouped: bool) -> (String, usize) {
    let rows = crate::noteindex::Doc::new(text, Rules::app()).notes();
    if rows.is_empty() {
        return (text.to_string(), 0);
    }

    // A note whose marker stands inside another note's body travels with that
    // body; it is not hoisted and swept on its own. Sweep the body ranges once
    // in start order, and each note in marker order, so the test is linear.
    let mut bodies: Vec<(usize, usize)> = rows
        .iter()
        .filter(|n| n.has_body)
        .map(|n| (n.body_from, n.body_to))
        .collect();
    bodies.sort_unstable();
    let mut by_from: Vec<usize> = (0..rows.len()).collect();
    by_from.sort_by_key(|&i| rows[i].from);
    let mut inside = vec![false; rows.len()];
    let mut next_body = 0usize;
    let mut furthest: Option<usize> = None;
    for &i in &by_from {
        let n = &rows[i];
        while next_body < bodies.len() && bodies[next_body].0 <= n.from {
            let end = bodies[next_body].1;
            furthest = Some(furthest.map_or(end, |f| f.max(end)));
            next_body += 1;
        }
        inside[i] = furthest.is_some_and(|end| end >= n.to);
    }

    let parts = crate::docmodel::deferred_of(text);
    let mut taken: std::collections::HashSet<String> = std::collections::HashSet::new();
    for r in &parts.refs {
        taken.insert(r.name.clone());
    }
    for d in &parts.defs {
        taken.insert(d.name.clone());
    }
    let mut free = 1usize;
    let mut next_free = || {
        while taken.contains(&free.to_string()) {
            free += 1;
        }
        let name = free.to_string();
        free += 1;
        name
    };

    let facts = scan_bytes(text, false);
    let closes: std::collections::HashMap<usize, usize> = facts.closes.iter().copied().collect();

    struct NewNote {
        note: InlineNote,
        marker: String,
        entry: String,
        kind: String,
    }
    let mut notes: Vec<NewNote> = Vec::new();
    for &i in &by_from {
        let n = &rows[i];
        if !n.has_body || n.deferred.is_some() || inside[i] {
            continue;
        }
        let Some(note) = inline_note_from_row(text, n, &closes) else {
            // The old one-at-a-time sweep stopped at a note it could not
            // rewrite; the notes before it already moved and the rest stay.
            break;
        };
        let name = next_free();
        let body = text[note.body_from..note.body_to].to_string();
        let lang = note_lang(&note.cmd);
        let kind = if note.cmd == default_kind(lang) {
            None
        } else {
            Some(note.cmd.as_str())
        };
        let marker = reference_text(&name, kind, &note.args, lang, note.hash);
        let entry = definition_text(&name, &body, lang);
        notes.push(NewNote {
            kind: kind
                .map(str::to_string)
                .unwrap_or_else(|| default_kind(lang).to_string()),
            note,
            marker,
            entry,
        });
    }
    if notes.is_empty() {
        return (text.to_string(), 0);
    }

    // Every marker replaced, in one pass over the text.
    let mut replacements: Vec<(usize, usize, usize)> = notes
        .iter()
        .map(|n| (n.note.from, n.note.to, n.marker.len()))
        .collect();
    replacements.sort_unstable_by_key(|r| r.0);
    let mut modified = String::with_capacity(text.len());
    let mut cursor = 0usize;
    for n in &notes {
        modified.push_str(&text[cursor..n.note.from]);
        modified.push_str(&n.marker);
        cursor = n.note.to;
    }
    modified.push_str(&text[cursor..]);
    let mut prefix_delta: Vec<isize> = vec![0; replacements.len() + 1];
    for (i, &(from, to, len)) in replacements.iter().enumerate() {
        prefix_delta[i + 1] = prefix_delta[i] + len as isize - (to - from) as isize;
    }
    let mapped = |pos: usize| -> usize {
        let k = replacements.partition_point(|r| r.1 <= pos);
        (pos as isize + prefix_delta[k]) as usize
    };

    let entries: Vec<String> = notes.iter().map(|n| n.entry.clone()).collect();

    if parts.defs.is_empty() {
        if let Some((_, _, inner_from, inner_to)) = parts.region {
            let pad = if text[inner_from..inner_to].trim().is_empty() {
                "\n"
            } else {
                ""
            };
            let at = mapped(inner_to);
            let mut out = String::with_capacity(modified.len() + entries.len() * 24);
            out.push_str(&modified[..at]);
            out.push_str(pad);
            out.push_str(&entries.join("\n"));
            out.push('\n');
            out.push_str(&modified[at..]);
            return (out, notes.len());
        }
        let trimmed = modified.trim_end();
        let mut out = String::with_capacity(trimmed.len() + entries.len() * 24 + 4);
        out.push_str(trimmed);
        out.push_str("\n\n");
        out.push_str(&entries.join("\n"));
        out.push('\n');
        return (out, notes.len());
    }

    // The key a body is filed by: its marker's place in the text, or with
    // grouping the apparatus's first appearance before that.
    let mut ranks: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    if grouped {
        let mut seen: Vec<(usize, String)> = Vec::with_capacity(parts.refs.len() + notes.len());
        for r in &parts.refs {
            seen.push((r.from, kind_of_ref(r).to_string()));
        }
        for n in &notes {
            seen.push((n.note.from, n.kind.clone()));
        }
        seen.sort_by_key(|(at, _)| *at);
        for (_, kind) in seen {
            if !ranks.contains_key(&kind) {
                let next = ranks.len();
                ranks.insert(kind, next);
            }
        }
    }
    let key_of_ref = |r: &crate::docmodel::Ref| -> (usize, usize) {
        let rank = if grouped {
            ranks.get(kind_of_ref(r)).copied().unwrap_or(usize::MAX)
        } else {
            0
        };
        (rank, r.from)
    };
    let existing_keys: Vec<(usize, usize)> = parts
        .defs
        .iter()
        .map(|d| {
            parts
                .refs
                .iter()
                .find(|r| r.name == d.name)
                .map_or((usize::MAX, usize::MAX), key_of_ref)
        })
        .collect();

    // New keys rise with the marker's place in the text, so the furthest
    // existing body before each one only moves forward: one pass over both.
    let mut by_key: Vec<usize> = (0..parts.defs.len()).collect();
    by_key.sort_by_key(|&i| existing_keys[i]);
    let mut key_cursor = 0usize;
    let mut furthest_before: Option<usize> = None;
    let mut groups: std::collections::BTreeMap<usize, Vec<usize>> =
        std::collections::BTreeMap::new();
    for (i, n) in notes.iter().enumerate() {
        let mine = if grouped {
            (
                ranks.get(&n.kind).copied().unwrap_or(usize::MAX),
                n.note.from,
            )
        } else {
            (0, n.note.from)
        };
        while key_cursor < by_key.len() && existing_keys[by_key[key_cursor]] < mine {
            let at = by_key[key_cursor];
            furthest_before = Some(furthest_before.map_or(at, |f| f.max(at)));
            key_cursor += 1;
        }
        let slot = furthest_before.map_or(0, |at| at + 1);
        groups.entry(slot).or_default().push(i);
    }

    // Each slot is the gap after that existing body (slot 0 is before the
    // first body when nothing precedes it); render the whole text at once.
    let mut events: Vec<(usize, String)> = Vec::new();
    let first_line = {
        let at = mapped(parts.defs[0].from);
        modified[..at].rfind('\n').map_or(0, |i| i + 1)
    };
    for (slot, members) in groups {
        let joined = members
            .iter()
            .map(|&i| entries[i].as_str())
            .collect::<Vec<_>>()
            .join("\n");
        if slot == 0 {
            events.push((first_line, format!("{joined}\n")));
        } else {
            let at = mapped(parts.defs[slot - 1].to);
            events.push((at, format!("\n{joined}")));
        }
    }
    events.sort_by_key(|(at, _)| *at);
    let mut out = String::with_capacity(modified.len() + entries.len() * 24);
    let mut cursor = 0usize;
    for (at, insert) in events {
        out.push_str(&modified[cursor..at]);
        out.push_str(&insert);
        cursor = at;
    }
    out.push_str(&modified[cursor..]);
    (out, notes.len())
}

fn inline_all_deferred(text: &str) -> (String, usize) {
    let parts = crate::docmodel::deferred_of(text);
    let mut counts: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    for r in &parts.refs {
        *counts.entry(r.name.as_str()).or_insert(0) += 1;
    }
    let mut defs: std::collections::HashMap<&str, &crate::docmodel::Def> =
        std::collections::HashMap::new();
    for d in &parts.defs {
        defs.entry(d.name.as_str()).or_insert(d);
    }
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    let mut moved = 0usize;
    for r in &parts.refs {
        if counts.get(r.name.as_str()).copied().unwrap_or(0) > 1 {
            continue;
        }
        let Some(def) = defs.get(r.name.as_str()).copied() else {
            continue;
        };
        let body = &text[def.body_from..def.body_to];
        let cmd = r
            .kind
            .clone()
            .unwrap_or_else(|| default_kind(r.lang).to_string());
        let call = format!(
            "{}{}{}[{}]",
            if r.hash { "#" } else { "" },
            cmd,
            if r.rest.is_empty() {
                String::new()
            } else {
                format!("({})", r.rest)
            },
            body
        );
        edits.push((r.from, r.to, call));
        edits.push((
            line_start_alone(text, def.from, def.to),
            line_end_alone(text, def.from, def.to),
            String::new(),
        ));
        moved += 1;
    }
    if moved == 0 {
        return (text.to_string(), 0);
    }
    edits.sort_by_key(|b| std::cmp::Reverse(b.0));
    let mut applied: Vec<(usize, usize, String)> = Vec::new();
    let mut last = usize::MAX;
    for edit in edits {
        if edit.1 > last {
            continue;
        }
        last = edit.0;
        applied.push(edit);
    }
    applied.sort_by_key(|b| b.0);
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0usize;
    for (from, to, insert) in applied {
        out.push_str(&text[cursor..from]);
        out.push_str(&insert);
        cursor = to;
    }
    out.push_str(&text[cursor..]);
    if crate::docmodel::deferred_of(&out).defs.is_empty() {
        out = format!("{}\n", out.trim_end());
    }
    (out, moved)
}

pub fn noteflow_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "noteflow") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let op = v.get("op").and_then(Value::as_str).unwrap_or("at");
    let pos = try_reply!(opt_pos(&v, "pos", text, "noteflow")).unwrap_or(0);
    // The document key the editor's mirrors send (#238): with it the note list
    // is the held one, without it the same list is built from the text.
    let doc = v.get("doc").and_then(Value::as_str);
    crate::kindex::with_whole(doc, text, Rules::app(), |whole| {
        let notes = whole.notes;
        match op {
            "at" => {
                let here = notes
                    .iter()
                    .filter(|n| {
                        (n.from <= pos && pos <= n.to)
                            || (n.has_body && n.body_from <= pos && pos <= n.body_to)
                            || n.deferred
                                .as_ref()
                                .and_then(|d| d.def.as_ref())
                                .is_some_and(|r| r.start <= pos && pos <= r.end)
                    })
                    .max_by_key(|n| (n.depth, n.from));
                let innermost_body = note_innermost(notes, pos);
                Reply::ok(json!({
                    "note": here.map(|n| json!({
                        "from": u16(text, n.from), "to": u16(text, n.to),
                        "bodyFrom": u16(text, n.body_from), "bodyTo": u16(text, n.body_to),
                        "hasBody": n.has_body, "depth": n.depth, "series": n.series,
                        "command": n.command,
                        "deferred": n.deferred.as_ref().is_some_and(|_| true),
                    })),
                    "inBody": innermost_body.map(|n| json!({
                        "from": u16(text, n.from), "depth": n.depth, "series": n.series,
                    })),
                    "scope": innermost_body.map(|n| if n.depth == 0 {
                        json!({ "part": "notes", "series": [n.series], "depth": 1 })
                    } else {
                        json!({ "part": "notes", "depth": 2 })
                    }),
                }))
            }
            "delete" => {
                let from = pos;
                let to = try_reply!(opt_pos(&v, "to", text, "noteflow")).unwrap_or(from);
                let forward = v.get("forward").and_then(Value::as_bool).unwrap_or(false);
                let note = if from != to {
                    notes.iter().find(|n| n.from == from && n.to == to)
                } else {
                    notes.iter().find(|n| {
                        if forward {
                            n.from == from
                        } else {
                            n.to == from
                        }
                    })
                };
                let Some(n) = note else {
                    return Reply::ok(json!({ "edit": Value::Null }));
                };
                // A deferred note is deleted from both ends: the marker and its
                // body call together.
                if let Some(d) = &n.deferred {
                    // The body may stand before its marker as well as after it, and
                    // whatever lies between them is the writer's prose: delete the
                    // two halves, not the stretch from one to the other.
                    let mut ranges = vec![(n.from, n.to)];
                    if let Some(r) = d.def.as_ref() {
                        ranges.push((r.start, r.end));
                    }
                    ranges.sort_by_key(|r| r.0);
                    let mut out = String::new();
                    let mut at = 0usize;
                    for &(a, b) in &ranges {
                        if a < at {
                            continue;
                        }
                        out.push_str(&text[at..a]);
                        at = b;
                    }
                    out.push_str(&text[at..]);
                    let (cf, ct, ins) = change_between(text, &out);
                    let caret = caret_past_cuts(n.from, &ranges).min(out.len());
                    let caret16 = u16(&out, caret);
                    return Reply::ok(json!({
                        "edit": { "text": out, "caret": caret16, "change": { "from": u16(text, cf), "to": u16(text, ct), "insert": ins } }
                    }));
                }
                let mut out = String::new();
                out.push_str(&text[..n.from]);
                out.push_str(&text[n.to..]);
                Reply::ok(json!({ "edit": { "text": out, "caret": u16(text, n.from) } }))
            }
            // A second paragraph under one note number: a blank line inside a
            // note's body, and only inside one — elsewhere it is ordinary prose.
            "para-in-note" => {
                let here = notes
                    .iter()
                    .filter(|n| n.has_body && n.body_from <= pos && pos <= n.body_to)
                    .max_by_key(|n| (n.depth, n.from));
                let made = here.map(|_| {
                    let mut out = String::with_capacity(text.len() + 2);
                    out.push_str(&text[..pos]);
                    out.push_str("\n\n");
                    out.push_str(&text[pos..]);
                    (out, pos + 2)
                });
                Reply::ok(json!({
                    "enabled": here.is_some(),
                    "edit": made.map(|(body, caret)| json!({
                        "text": body,
                        "caret": u16(&body, caret),
                    })),
                }))
            }
            "delete-into" => {
                let from = pos;
                let to = try_reply!(opt_pos(&v, "to", text, "noteflow")).unwrap_or(from);
                let forward = v.get("forward").and_then(Value::as_bool).unwrap_or(false);
                let mode = v.get("mode").and_then(Value::as_str).unwrap_or("twoStep");
                let note = if from != to {
                    notes.iter().find(|n| n.from == from && n.to == to)
                } else {
                    notes.iter().find(|n| {
                        if forward {
                            n.from == from
                        } else {
                            n.to == from
                        }
                    })
                };
                if let Some(n) = note {
                    if mode == "twoStep" && from == to {
                        return Reply::ok(json!({
                            "select": { "anchor": u16(text, n.from), "head": u16(text, n.to) },
                            "hint": first_words(&text[n.body_from..n.body_to], 5),
                        }));
                    }
                    // A deferred marker's prose lives in its body call. Removing
                    // only the marker left that body standing in the document as
                    // loose text, so both halves go — the same rule `delete`
                    // follows.
                    let mut cuts: Vec<(usize, usize)> = Vec::new();
                    let out = if let Some(d) = &n.deferred {
                        let mut ranges = vec![(n.from, n.to)];
                        if let Some(r) = d.def.as_ref() {
                            ranges.push((r.start, r.end));
                        }
                        ranges.sort_by_key(|r| r.0);
                        let mut cut = String::new();
                        let mut at = 0usize;
                        for &(a, b) in &ranges {
                            if a < at {
                                continue;
                            }
                            cut.push_str(&text[at..a]);
                            at = b;
                        }
                        cut.push_str(&text[at..]);
                        cuts = ranges;
                        cut
                    } else {
                        let mut out = String::new();
                        out.push_str(&text[..n.from]);
                        out.push_str(&text[n.to..]);
                        out
                    };
                    let (cf, ct, ins) = change_between(text, &out);
                    let caret16 = u16(&out, caret_past_cuts(n.from, &cuts).min(out.len()));
                    return Reply::ok(json!({
                        "edit": { "text": out, "caret": caret16, "change": { "from": u16(text, cf), "to": u16(text, ct), "insert": ins } }
                    }));
                }
                // The edge of a formatting command: unwrap both edges.
                let unwrapped = unwrap_range(text, from, forward, whole);
                match unwrapped {
                    Unwrap::Hold => Reply::ok(json!({ "hold": true })),
                    Unwrap::No => Reply::ok(json!({ "edit": Value::Null })),
                    Unwrap::Edit(out, caret) => {
                        let (cf, ct, ins) = change_between(text, &out);
                        let caret16 = u16(&out, caret);
                        Reply::ok(json!({
                            "edit": { "text": out, "caret": caret16, "change": { "from": u16(text, cf), "to": u16(text, ct), "insert": ins } }
                        }))
                    }
                }
            }
            "unwrap-range" => {
                let forward = v.get("forward").and_then(Value::as_bool).unwrap_or(false);
                match unwrap_range(text, pos, forward, whole) {
                    Unwrap::Hold => Reply::ok(json!({ "hold": true })),
                    Unwrap::No => Reply::ok(json!({ "edit": Value::Null })),
                    Unwrap::Edit(out, caret) => {
                        let caret16 = u16(&out, caret);
                        Reply::ok(json!({ "edit": { "text": out, "caret": caret16 } }))
                    }
                }
            }
            "defer" => {
                let grouped = v.get("grouped").and_then(Value::as_bool).unwrap_or(false);
                let moved = inline_note_at(text, pos).is_some();
                let made = if moved {
                    defer_inline_note(text, pos, grouped)
                } else {
                    let lang = v.get("lang").and_then(Value::as_str).unwrap_or("he");
                    let kind = v.get("kind").and_then(Value::as_str);
                    Some(insert_deferred(text, pos, kind, lang, grouped))
                };
                Reply::ok(match made {
                    Some((out, caret)) => {
                        json!({ "edit": { "text": out, "caret": u16(&out, caret), "moved": moved } })
                    }
                    None => json!({ "edit": Value::Null }),
                })
            }
            "inline" => {
                let made = if v.get("all").and_then(Value::as_bool).unwrap_or(false) {
                    let (out, moved) = inline_all_deferred(text);
                    Some((out, moved))
                } else {
                    inline_deferred_note(text, pos)
                };
                Reply::ok(match made {
                    Some((out, caret))
                        if v.get("all").and_then(Value::as_bool).unwrap_or(false) =>
                    {
                        json!({ "edit": { "text": out, "moved": caret } })
                    }
                    Some((out, caret)) => {
                        json!({ "edit": { "text": out, "caret": u16(&out, caret) } })
                    }
                    None => json!({ "edit": Value::Null }),
                })
            }
            "defer-all" => {
                let grouped = v.get("grouped").and_then(Value::as_bool).unwrap_or(false);
                let (out, moved) = defer_all_inline(text, grouped);
                Reply::ok(
                    json!({ "edit": if moved == 0 { Value::Null } else { json!({ "text": out, "moved": moved }) } }),
                )
            }
            "create-body" => {
                let name = v.get("name").and_then(Value::as_str).unwrap_or("");
                let grouped = v.get("grouped").and_then(Value::as_bool).unwrap_or(false);
                let (out, caret) = create_body_for(text, name, grouped);
                Reply::ok(json!({ "edit": { "text": out, "caret": u16(&out, caret) } }))
            }
            other => Reply::fail(format!("noteflow: unknown operation {other}")),
        }
    })
}

enum Unwrap {
    Hold,
    No,
    Edit(String, usize),
}

fn unwrap_range(doc: &str, pos: usize, forward: bool, whole: &crate::kindex::Answer<'_>) -> Unwrap {
    let ns = whole.scan.nodes.as_slice();
    let notes = whole.notes;
    // Start, end, and the body ranges to keep.
    type Found = (usize, usize, Vec<(usize, usize)>);
    let mut best: Option<Found> = None;
    for n in ns {
        if !n.hash || n.bodies.is_empty() {
            continue;
        }
        let first = n.bodies[0];
        let last = n.bodies[n.bodies.len() - 1];
        let on_head = if forward {
            n.from <= pos && pos < first.0
        } else {
            n.from < pos && pos <= first.0
        };
        let on_tail = if forward {
            last.1 <= pos && pos < n.to
        } else {
            last.1 < pos && pos <= n.to
        };
        if (on_head || on_tail) && best.as_ref().is_none_or(|(bf, _, _)| n.from >= *bf) {
            best = Some((n.from, n.to, n.bodies.clone()));
        }
    }
    let Some((from, to, bodies)) = best else {
        return Unwrap::No;
    };
    if notes.iter().any(|n| n.from == from) {
        return Unwrap::Hold;
    }
    // A command can carry more than one body (`#גמרא[ברכות][ב.]`), and writer
    // mode draws every body as prose with a single space between them. Unwrap
    // the same way, keeping every body's words; leaving a multiple-body command
    // out of this rule let Backspace at its edge delete the hidden closing
    // bracket instead of the command's formatting.
    let mut joined = String::new();
    for (i, &(bf, bt)) in bodies.iter().enumerate() {
        if i > 0 {
            joined.push(' ');
        }
        joined.push_str(&doc[bf..bt]);
    }
    let last_end = bodies.last().map(|b| b.1).unwrap_or(to);
    let at_tail = if forward {
        last_end <= pos
    } else {
        last_end < pos
    };
    let mut text = String::new();
    text.push_str(&doc[..from]);
    text.push_str(&joined);
    text.push_str(&doc[to..]);
    let caret = if at_tail { from + joined.len() } else { from };
    Unwrap::Edit(text, caret)
}

// ================================================================== command edits

fn line_start(doc: &str, pos: usize) -> usize {
    if pos == 0 {
        0
    } else {
        doc[..pos.min(doc.len())].rfind('\n').map_or(0, |i| i + 1)
    }
}

fn line_end(doc: &str, pos: usize) -> usize {
    let p = pos.min(doc.len());
    doc[p..].find('\n').map_or(doc.len(), |i| p + i)
}

const FOLD_OPEN: &str = "//{";
const FOLD_CLOSE: &str = "//}";

fn is_fold_mark(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with(FOLD_OPEN) || t.starts_with(FOLD_CLOSE)
}

fn hide_edit(doc: &str, text: String, select: (usize, usize), start: usize, end: usize) -> Value {
    // `select` is already in UTF-16 units of the *new* text: its anchors are the
    // old offsets plus the inserted prefix, and that prefix is not measured in
    // the old text's characters.
    json!({
        "text": text, "from": u16(doc, start), "to": u16(doc, end),
        "select": [select.0, select.1],
    })
}

/// `commandedit`: the document commands a key may run over a range — `fold`,
/// `hide-block`, `hide-lines`, `fold-closer`, `add-contents`, `entity-at`,
/// `select`, `unwrap`, `remove`, `fold-sections`, `fold-lists`.
pub fn commandedit_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "commandedit") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let op = v.get("op").and_then(Value::as_str).unwrap_or("entity-at");
    let from = try_reply!(opt_pos(&v, "from", text, "commandedit")).unwrap_or(0);
    let to = try_reply!(opt_pos(&v, "to", text, "commandedit")).unwrap_or(from);
    match op {
        "hide-lines" => {
            let start = line_start(text, from);
            let end = line_end(text, to);
            let lines: Vec<&str> = text[start..end].split('\n').collect();
            let live: Vec<&&str> = lines.iter().filter(|l| !l.trim().is_empty()).collect();
            if live.is_empty() {
                let t = "// ".to_string();
                let at = u16(text, start) + 3;
                return Reply::ok(hide_edit(text, t, (at, at), start, end));
            }
            let hidden = live
                .iter()
                .all(|l| l.trim_start().starts_with("//") && !is_fold_mark(l));
            let out: Vec<String> = lines
                .iter()
                .map(|l| {
                    if l.trim().is_empty() {
                        return l.to_string();
                    }
                    if !hidden {
                        let indent = l.len() - l.trim_start().len();
                        format!("{}// {}", &l[..indent], &l[indent..])
                    } else if is_fold_mark(l) {
                        l.to_string()
                    } else {
                        let indent = l.len() - l.trim_start().len();
                        let rest = &l[indent + 2..];
                        format!("{}{}", &l[..indent], rest.strip_prefix(' ').unwrap_or(rest))
                    }
                })
                .collect();
            let joined = out.join("\n");
            let at = u16(text, start);
            Reply::ok(hide_edit(text, joined, (at, at), start, end))
        }
        "hide-block" => {
            let label = v.get("label").and_then(Value::as_str).unwrap_or("");
            // The block comment the caret sits inside, if it is inside one.
            let facts = scan_bytes(text, false);
            let inside = facts.comments.iter().find(|c| {
                text[c.from..].starts_with("/*") && from >= c.from && from <= c.to && from == to
            });
            if let Some(c) = inside {
                let mut body_from = c.from + 2;
                if text[body_from..].starts_with(' ') {
                    body_from += 1;
                }
                let mut body = text[body_from..c.to.saturating_sub(2)].to_string();
                if body.ends_with(' ') {
                    body.pop();
                }
                let at = u16(text, body_from);
                let end = at + body.chars().map(char::len_utf16).sum::<usize>();
                return Reply::ok(json!({
                    "text": body, "from": u16(text, c.from), "to": u16(text, c.to),
                    "select": [at, end],
                }));
            }
            let body = if from == to {
                label.to_string()
            } else {
                text[from..to].trim().to_string()
            };
            let t = format!("/* {body} */");
            let at = u16(text, from) + 3;
            Reply::ok(json!({
                "text": t, "from": u16(text, from), "to": u16(text, to),
                "select": [at, at + body.chars().map(char::len_utf16).sum::<usize>()],
            }))
        }
        "fold" => {
            let label = v.get("label").and_then(Value::as_str).unwrap_or("");
            let at_line_start = from == 0 || text.as_bytes().get(from - 1) == Some(&b'\n');
            let lead = if at_line_start { "" } else { "\n" };
            let t = format!(
                "{lead}{FOLD_OPEN} {label}\n{}\n{FOLD_CLOSE}\n",
                &text[from..to]
            );
            let at = u16(text, from)
                + lead.chars().map(char::len_utf16).sum::<usize>()
                + FOLD_OPEN.len()
                + 1;
            Reply::ok(json!({
                "text": t, "from": u16(text, from), "to": u16(text, to),
                "select": [at, at + label.chars().map(char::len_utf16).sum::<usize>()],
            }))
        }
        "fold-closer" => {
            let start = line_start(text, from);
            let line = text[start..from].to_string();
            if line.trim_start() != FOLD_OPEN {
                return Reply::ok(json!({ "edit": Value::Null }));
            }
            if from < text.len() && text.as_bytes()[from] != b'\n' {
                return Reply::ok(json!({ "edit": Value::Null }));
            }
            let indent: String = line
                .chars()
                .take_while(|c| *c == ' ' || *c == '\t')
                .collect();
            let mut open = 1i32;
            for l in text.split('\n') {
                let t = l.trim_start();
                if t.starts_with(FOLD_OPEN) {
                    open += 1;
                } else if t.starts_with(FOLD_CLOSE) {
                    open -= 1;
                }
            }
            if open <= 0 {
                return Reply::ok(json!({ "edit": Value::Null }));
            }
            let insert = format!(" \n{indent}\n{indent}{FOLD_CLOSE}");
            Reply::ok(json!({ "edit": { "insert": insert, "caret": u16(text, from) + 2 } }))
        }
        "add-contents" => {
            let lang = v.get("lang").and_then(Value::as_str).unwrap_or("he");
            let name = if lang == "en" { "#toc" } else { "#תוכן" };
            // Already has a contents call?
            let facts = scan_bytes(text, false);
            let ns = nodes(text, &facts);
            if ns
                .iter()
                .any(|n| matches!(crate::docnodes::canonical_name(&n.name), "תוכן"))
            {
                return Reply::ok(json!({ "edit": Value::Null }));
            }
            let at = after_title_block(text, &ns);
            let head = &text[..at];
            let rest = text[at..].trim_start();
            let call = format!("{name}()");
            let body = format!("{head}{call}\n\n{rest}");
            let caret = u16(&body, at + call.len());
            Reply::ok(json!({ "edit": { "text": body, "caret": caret } }))
        }
        "entity-at" => {
            let facts = scan_bytes(text, false);
            let ns = nodes(text, &facts);
            let found = if from == to {
                ns.iter()
                    .filter(|n| n.from <= from && from <= n.to)
                    .max_by_key(|n| n.depth)
            } else {
                // A selection that is exactly a command node (`entitySelect`
                // selects the whole command) names that node, not nothing.
                ns.iter()
                    .filter(|n| n.from <= from && n.to >= to)
                    .max_by_key(|n| n.depth)
            };
            Reply::ok(json!({ "node": found.map(|n| node_json(text, n)) }))
        }
        "select" | "unwrap" | "remove" => {
            let facts = scan_bytes(text, false);
            let ns = nodes(text, &facts);
            let found = if from == to {
                ns.iter()
                    .filter(|n| n.from <= from && from <= n.to)
                    .max_by_key(|n| n.depth)
            } else {
                ns.iter()
                    .filter(|n| n.from <= from && n.to >= to)
                    .max_by_key(|n| n.depth)
            };
            let Some(n) = found else {
                return Reply::ok(json!({ "edit": Value::Null }));
            };
            match op {
                "select" => Reply::ok(
                    json!({ "edit": { "text": text, "caret": u16(text, n.from), "to": u16(text, n.to) } }),
                ),
                "remove" => {
                    let mut t = String::new();
                    t.push_str(&text[..n.from]);
                    t.push_str(&text[n.to..]);
                    let caret = u16(&t, n.from.min(t.len()));
                    Reply::ok(json!({ "edit": { "text": t, "caret": caret } }))
                }
                _ => {
                    if n.bodies.is_empty() {
                        return Reply::ok(json!({ "edit": Value::Null }));
                    }
                    if let Some((a, b)) = n.args {
                        if text[a..b].contains('[') {
                            return Reply::ok(json!({ "edit": Value::Null }));
                        }
                    }
                    // A command can carry more than one body (`#גמרא[ברכות][ב.]`)
                    // and every body is the writer's text. Unwrapping kept only
                    // the last one, dropping the words of the ones before it.
                    let kept: String = n
                        .bodies
                        .iter()
                        .map(|&(bf, bt)| &text[bf..bt])
                        .collect::<Vec<_>>()
                        .join(" ");
                    let mut t = String::new();
                    t.push_str(&text[..n.from]);
                    t.push_str(&kept);
                    t.push_str(&text[n.to..]);
                    let caret = u16(&t, n.from.min(t.len()));
                    let to16 = caret + kept.chars().map(char::len_utf16).sum::<usize>();
                    Reply::ok(json!({
                        "edit": { "text": t, "caret": caret, "to": to16 }
                    }))
                }
            }
        }
        "fold-sections" => {
            let facts = scan_bytes(text, false);
            let ns = nodes(text, &facts);
            let level = v.get("level").and_then(Value::as_u64).unwrap_or(1) as u32;
            let hs: Vec<Value> = ns
                .iter()
                .filter(|n| matches!(n.role, Role::Heading { level: l, .. } if l >= level))
                .map(|n| json!({ "from": u16(text, n.from), "level": match n.role { Role::Heading { level, .. } => level, _ => 0 } }))
                .collect();
            Reply::ok(json!({ "headings": hs }))
        }
        "fold-lists" => {
            let facts = scan_bytes(text, false);
            let ns = nodes(text, &facts);
            let depth = v.get("depth").and_then(Value::as_u64).unwrap_or(1) as usize;
            let mut seen = std::collections::HashSet::new();
            let mut froms = Vec::new();
            for n in &ns {
                if !matches!(n.role, Role::List(_)) {
                    continue;
                }
                let mut d = 0usize;
                let mut p = n.parent;
                while let Some(pi) = p {
                    if matches!(ns[pi].role, Role::List(_)) {
                        d += 1;
                    }
                    p = ns[pi].parent;
                }
                if d + 1 < depth {
                    continue;
                }
                let lf = line_start(text, n.from);
                if seen.insert(lf) {
                    froms.push(json!(u16(text, lf)));
                }
            }
            Reply::ok(json!({ "lines": froms }))
        }
        other => Reply::fail(format!("commandedit: unknown operation {other}")),
    }
}

fn node_json(text: &str, n: &Node) -> Value {
    json!({
        "from": u16(text, n.from),
        "to": u16(text, n.to),
        "name": n.name,
        "hash": n.hash,
        "depth": n.depth,
        "body": n.bodies.last().map_or(Value::Null, |&(a, b)| json!({ "from": u16(text, a), "to": u16(text, b) })),
    })
}

fn after_title_block(text: &str, ns: &[Node]) -> usize {
    // After a document's own title and subtitle and the `#let` styles, so the
    // contents call is not inserted inside their definitions.
    let mut at = 0usize;
    for n in ns {
        if n.from != at && !text[at..n.from].trim().is_empty() {
            continue;
        }
        let canon = crate::docnodes::canonical_name(&n.name);
        let title = matches!(canon, "שער" | "תת_שער");
        let line_head = text[line_start(text, n.from)..n.from].trim() == "#let";
        if title || line_head {
            let end = line_end(text, n.to);
            at = if end < text.len() { end + 1 } else { end };
        }
    }
    if at == 0 {
        // Before any heading or prose: at the top of the document.
        return 0;
    }
    at
}

// ================================================================== insert

fn command_at(snippet: &str) -> Option<(String, usize, usize)> {
    let bytes = snippet.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    let start = i;
    if bytes.get(i) == Some(&b'#') {
        i += 1;
    }
    let name_from = i;
    let name = snippet[i..].chars().next()?;
    if !crate::docmodel::is_name_start_char(name) {
        return None;
    }
    while i < bytes.len() {
        let c = snippet[i..].chars().next()?;
        if crate::docmodel::is_name_char(c) {
            i += c.len_utf8();
        } else {
            break;
        }
    }
    Some((snippet[name_from..i].to_string(), start, i))
}

fn continue_series(doc: &str, at: usize, snippet: &str, ns: &[Node]) -> String {
    let Some((name, _, _)) = command_at(snippet) else {
        return snippet.to_string();
    };
    let name = crate::docnodes::canonical_name(&name).to_string();
    let (reset_by, first): (&[&str], &str) = match name.as_str() {
        "סימן" => (&[], "א׳"),
        "סעיף" => (&["סימן"], "א"),
        _ => return snippet.to_string(),
    };
    let _ = first;
    let mut from = 0usize;
    for n in ns.iter().filter(|n| n.from < at) {
        let canon = crate::docnodes::canonical_name(&n.name);
        if reset_by.contains(&canon) && n.from >= from {
            from = n.from;
        }
    }
    let previous = ns
        .iter()
        .filter(|n| n.from < at && n.from >= from)
        .filter(|n| crate::docnodes::canonical_name(&n.name) == name && !n.bodies.is_empty())
        .max_by_key(|n| n.from);
    let Some(previous) = previous else {
        return snippet.to_string();
    };
    let (a, b) = previous.bodies[0];
    let written = doc[a..b]
        .trim()
        .trim_start_matches('"')
        .trim_end_matches('"');
    let written = written.trim_matches(['[', ']']);
    let value = gematria(written);
    if value == 0 {
        return snippet.to_string();
    }
    let next = with_marks(&hebrew_numeral(value + 1), marks_of(written));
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

fn continue_level(doc: &str, pos: usize, snippet: &str, doc_facts: &crate::scan::Facts) -> String {
    let Some((name, _, head_end)) = command_at(snippet) else {
        return snippet.to_string();
    };
    if !matches!(name.as_str(), "כותרת" | "hlevel") {
        return snippet.to_string();
    }
    let Some(open) = snippet[head_end..].find('(').map(|i| head_end + i) else {
        return snippet.to_string();
    };
    let facts = scan_bytes(snippet, false);
    let Some(&close) = facts
        .closes
        .iter()
        .find(|(a, _)| *a == open)
        .map(|(_, b)| b)
    else {
        return snippet.to_string();
    };
    for (ga, gb) in split_args_raw(snippet, &facts, open + 1, close) {
        let g = &snippet[ga..gb];
        let Some(colon) = g.find(':') else { continue };
        let key = g[..colon].trim();
        if key != "רמה" && key != "level" {
            continue;
        }
        let val = g[colon + 1..].trim();
        if !val.chars().all(|c| c.is_ascii_digit()) || val.is_empty() {
            return snippet.to_string();
        }
        let level = crate::docmodel::level_under_in(doc, pos, doc_facts);
        let start = ga + g.find(val).unwrap_or(0);
        let mut out = String::new();
        out.push_str(&snippet[..start]);
        out.push_str(&level.to_string());
        out.push_str(&snippet[start + val.len()..]);
        return out;
    }
    snippet.to_string()
}

fn translated(snippet: &str, lang: &str) -> String {
    let facts = crate::facts::facts_ref();
    let content: &[(&str, &str)] = &[
        ("הערות", "Notes"),
        ("הערות על הפירוש", "Notes on the commentary"),
        ("הפירוש", "The commentary"),
        ("ביאורים", "Explanations"),
        ("ביאור", "Explanation"),
        ("מקורות", "Sources"),
        ("מראי מקומות", "References"),
        ("נוסחאות", "Variants"),
        ("שינויי נוסחאות", "Textual variants"),
        ("תוכן", "Text"),
        ("מוערם", "stacked"),
        ("צד", "side"),
        ("רגל", "foot"),
        ("סוף_מדור", "section"),
        ("סוף", "document"),
        ("קובץ", "file"),
        ("למעלה", "top"),
        ("חוץ", "outside"),
        ("פנים", "inside"),
        ("סימון", "marks"),
        ("סופי", "final"),
        ("מקורי", "original"),
    ];
    let mut s = snippet.to_string();
    // Translate whole string/content values first.
    for (he, en) in content {
        let (from, to) = if lang == "en" { (*he, *en) } else { (*en, *he) };
        for needle in [format!("\"{from}\""), format!("[{from}]")] {
            let replacement = if needle.starts_with('"') {
                format!("\"{to}\"")
            } else {
                format!("[{to}]")
            };
            s = s.replace(&needle, &replacement);
        }
    }
    let bare = !s.starts_with('#')
        && s.chars()
            .next()
            .is_some_and(crate::docmodel::is_name_start_char);
    let probe = if bare { format!("#{s}") } else { s.clone() };
    let pf = scan_bytes(&probe, false);
    let pns = nodes(&probe, &pf);
    // English name for a Hebrew one, and the other way.
    let en_of = |he: &str| -> Option<String> {
        facts
            .command_en
            .iter()
            .find(|(_, h)| h == he)
            .map(|(e, _)| e.clone())
    };
    let he_of = |en: &str| -> Option<String> {
        facts
            .command_en
            .iter()
            .find(|(e, _)| e == en)
            .map(|(_, h)| h.clone())
    };
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    for n in &pns {
        let cur_lang = crate::docnodes::lang_of(&n.name);
        if cur_lang != lang {
            let target = if lang == "en" {
                en_of(&n.name)
            } else {
                he_of(&n.name)
            };
            if let Some(t) = target {
                if t != n.name {
                    edits.push((n.name_from, n.name_to, t));
                }
            }
        }
        if let Some((a, b)) = n.args {
            let he_command = if crate::docnodes::lang_of(&n.name) == "he" {
                n.name.clone()
            } else {
                he_of(&n.name).unwrap_or_else(|| n.name.clone())
            };
            let mut pairs: Vec<(String, String)> = facts
                .param_en
                .global
                .iter()
                .map(|(en, he)| (he.clone(), en.clone()))
                .collect();
            if let Some((_, extra)) = facts
                .param_en
                .by_command
                .iter()
                .find(|(c, _)| *c == he_command)
            {
                for (en, he) in extra {
                    pairs.push((he.clone(), en.clone()));
                }
            }
            let lookup = |key: &str| -> Option<String> {
                pairs.iter().find_map(|(he, en)| {
                    if lang == "en" && key == he {
                        Some(en.clone())
                    } else if lang == "he" && key == en {
                        Some(he.clone())
                    } else {
                        None
                    }
                })
            };
            for (ga, gb) in split_args(&probe, &pf, a, b) {
                let g = &probe[ga..gb];
                let Some(colon) = g.find(':') else { continue };
                let key = g[..colon].trim();
                if let Some(into) = lookup(key) {
                    if into != key {
                        let at = ga + g.find(key).unwrap_or(0);
                        edits.push((at, at + key.len(), into));
                    }
                }
            }
        }
    }
    edits.sort_by_key(|e| std::cmp::Reverse(e.0));
    let mut out = probe;
    for (a, b, t) in edits {
        if b <= out.len() && a <= b {
            out.replace_range(a..b, &t);
        }
    }
    if bare && out.starts_with('#') {
        out[1..].to_string()
    } else {
        out
    }
}

fn mode_at(doc: &str, pos: usize) -> &'static str {
    let facts = scan_bytes(doc, false);
    mode_at_in(&facts, pos)
}

fn mode_at_in(facts: &crate::scan::Facts, pos: usize) -> &'static str {
    let mut ctx = "content";
    for f in &facts.frames {
        if f.open >= pos {
            break;
        }
        if f.close >= pos {
            ctx = if matches!(f.ctx, crate::scan::Context::Code) {
                "code"
            } else {
                "content"
            };
        }
    }
    ctx
}

fn is_name_start_char(c: char) -> bool {
    c.is_ascii_alphabetic() || ('\u{0590}'..='\u{05ff}').contains(&c) || c == '_'
}

fn with_mode(snippet: &str, mode: &str) -> String {
    let bare = snippet.strip_prefix('#').unwrap_or(snippet);
    let Some(first) = bare.chars().next() else {
        return snippet.to_string();
    };
    if !is_name_start_char(first) {
        return snippet.to_string();
    }
    if mode == "content" {
        format!("#{bare}")
    } else {
        bare.to_string()
    }
}

fn next_char(doc: &str, mut i: usize) -> char {
    while i < doc.len() {
        let c = doc[i..].chars().next().unwrap();
        if !c.is_whitespace() {
            return c;
        }
        i += c.len_utf8();
    }
    '\0'
}

fn prev_char(doc: &str, mut i: usize) -> char {
    while i > 0 {
        let (b, c) = doc[..i].char_indices().next_back().unwrap();
        if !c.is_whitespace() {
            return c;
        }
        i = b;
    }
    '\0'
}

fn insertion_at(
    doc: &str,
    pos: usize,
    snippet: &str,
    to: usize,
    when_silent: &str,
    facts: &crate::scan::Facts,
    ns: &[Node],
) -> String {
    let m = mode_at_in(facts, pos);
    let lang = doc_lang_in(doc, pos, when_silent, facts, ns);
    let mut s = with_mode(&translated(snippet, &lang), m);
    let bare = s.strip_prefix('#').unwrap_or(&s);
    if !bare.chars().next().is_some_and(is_name_start_char) {
        return s;
    }
    let before = prev_char(doc, pos);
    let after = next_char(doc, pos.max(to));
    if m == "code" {
        if before != '\0' && !"(,:".contains(before) {
            s = format!(", {s}");
        }
        if after != '\0' && !"),".contains(after) {
            s.push(',');
        }
        return s;
    }
    let last = s.replace('|', "").chars().next_back().unwrap_or('\0');
    let is_name_ch = |c: char| is_name_start_char(c) || c.is_ascii_digit();
    if is_name_ch(last) && (is_name_ch(after) || after == '[' || after == '(') {
        s.push(' ');
    }
    s
}

fn doc_lang(doc: &str, pos: usize, when_silent: &str) -> String {
    let facts = scan_bytes(doc, false);
    let ns = nodes(doc, &facts);
    doc_lang_in(doc, pos, when_silent, &facts, &ns)
}

fn doc_lang_in(
    doc: &str,
    pos: usize,
    when_silent: &str,
    facts: &crate::scan::Facts,
    ns: &[Node],
) -> String {
    let _ = facts;
    let mut inner: Option<(usize, &str)> = None;
    let mut he = 0i32;
    let mut en = 0i32;
    for n in ns {
        let lang = crate::docnodes::lang_of(&n.name);
        if lang == "en" {
            en += 1;
        } else {
            he += 1;
        }
        if pos > n.from && pos < n.to && inner.is_none_or(|(d, _)| n.depth > d) {
            inner = Some((n.depth, lang));
        }
    }
    if let Some((_, l)) = inner {
        return l.to_string();
    }
    if en > 0 || he > 0 {
        return if en > he { "en" } else { "he" }.to_string();
    }
    let h = doc
        .chars()
        .filter(|c| {
            let v = *c as u32;
            (0x0590..=0x05ff).contains(&v)
        })
        .count();
    let l = doc.chars().filter(|c| c.is_ascii_alphabetic()).count();
    if h == 0 && l == 0 {
        when_silent.to_string()
    } else if l > h {
        "en".to_string()
    } else {
        "he".to_string()
    }
}

fn note_depth_at(notes: &[crate::noteindex::NoteRow], pos: usize) -> usize {
    let best = notes
        .iter()
        .filter(|n| n.has_body && n.body_from <= pos && pos <= n.body_to)
        .map(|n| n.depth as i32)
        .max()
        .unwrap_or(-1);
    (best + 1) as usize
}

/// The command for a tier, without its body: the named alias for tiers 1..7
/// and the explicit-tier command past them. There is no ceiling (#484): a note
/// on a note nests as deep as the writer nests it, and `#הערה_בדרגה(8)` /
/// `#tier(8)` is the spelling above the named family.
fn tier_command(tier: usize, lang: &str) -> String {
    let tiers = ["א", "ב", "ג", "ד", "ה", "ו", "ז"];
    let tier = tier.max(1);
    if tier > tiers.len() {
        return if lang == "en" {
            "tier"
        } else {
            "הערה_בדרגה"
        }
        .to_string();
    }
    if tier == 1 {
        if lang == "en" {
            "fnote".to_string()
        } else {
            "הערה".to_string()
        }
    } else if lang == "en" {
        format!("tier{}", tier)
    } else {
        format!("הערה_{}", tiers[tier - 1])
    }
}

/// A whole tiered-note snippet for a tier and document language. Named alias
/// up to tier 7; the explicit command with its number above that (#484).
fn tiered_note_snippet(tier: usize, lang: &str) -> String {
    let cmd = tier_command(tier, lang);
    if tier > 7 {
        format!("#{cmd}({tier})[|]")
    } else {
        format!("#{cmd}[|]")
    }
}

#[cfg(test)]
fn legal_at(doc: &str, pos: usize, command: &str) -> Option<&'static str> {
    let facts = scan_bytes(doc, false);
    let ns = nodes(doc, &facts);
    legal_at_in(&facts, &ns, pos, command)
}

fn legal_at_in(
    facts: &crate::scan::Facts,
    ns: &[Node],
    pos: usize,
    command: &str,
) -> Option<&'static str> {
    let facts_all = crate::facts::facts_ref();
    let canon = crate::docnodes::canonical_name(command);
    if matches!(canon, "מקטע_עמוד" | "מעבר_עמוד") {
        let containers: Vec<String> = facts_all.containers.clone();
        // The measured list is Hebrew names; an English call names the same
        // container through the prelude's own pairing, so resolve the node
        // through that before asking whether it is one (#486).
        let inside = ns.iter().any(|n| {
            let he = crate::docmodel::hebrew_name(&n.name);
            containers.contains(&he) && pos > n.from && pos < n.to
        });
        return if inside {
            Some("illegalPageLevel")
        } else {
            None
        };
    }
    if canon == "תוכן" {
        let in_heading = ns
            .iter()
            .any(|n| matches!(n.role, Role::Heading { .. }) && pos > n.from && pos < n.to);
        return if in_heading {
            Some("illegalInHeading")
        } else {
            None
        };
    }
    if let Some(parents) = facts_all.structural_children.get(canon) {
        let legal: Vec<String> = parents
            .iter()
            .flat_map(|p| {
                let he = crate::docnodes::canonical_name(p).to_string();
                let mut v = vec![he.clone()];
                if let Some((en, _)) = facts_all.command_en.iter().find(|(_, h)| *h == he) {
                    v.push(en.clone());
                }
                v
            })
            .collect();
        let inner = facts
            .frames
            .iter()
            .rfind(|f| f.open < pos && f.close >= pos);
        let ok = inner.is_some_and(|f| legal.iter().any(|l| l.as_str() == &*f.name));
        if !ok {
            return Some("illegalChildOutside");
        }
    }
    if matches!(canon, "מיזוג") {
        let inner = facts
            .frames
            .iter()
            .rfind(|f| f.open < pos && f.close >= pos);
        if let Some(f) = inner {
            let is_table = matches!(crate::docnodes::canonical_name(&f.name), "טבלה")
                && matches!(f.ctx, crate::scan::Context::Code);
            if is_table {
                let cells: Vec<&Node> = ns
                    .iter()
                    .filter(|n| {
                        matches!(n.role, Role::Cell { .. }) && n.from >= f.open && n.to <= f.close
                    })
                    .collect();
                let between =
                    cells.iter().any(|c| c.to <= pos) && cells.iter().any(|c| c.from >= pos);
                if between {
                    return Some("illegalMergeBetweenCells");
                }
            }
        }
    }
    None
}

// ---- alignment ------------------------------------------------------------

fn edge_of(name: &str) -> Option<&'static str> {
    match crate::docnodes::canonical_name(name) {
        "שמאל" => Some("left"),
        "מרכז" => Some("center"),
        "ימין" => Some("right"),
        _ => None,
    }
}

fn align_command(edge: &str, lang: &str) -> String {
    let he = match edge {
        "left" => "שמאל",
        "center" => "מרכז",
        _ => "ימין",
    };
    let facts = crate::facts::facts_ref();
    if lang == "en" {
        facts
            .command_en
            .iter()
            .find(|(_, h)| h == he)
            .map_or_else(|| he.to_string(), |(e, _)| e.clone())
    } else {
        he.to_string()
    }
}

fn paragraph_in(doc: &str, pos: usize) -> (usize, usize) {
    let mut from = line_start(doc, pos);
    let mut to = line_end(doc, pos);
    if doc[from..to].trim().is_empty() {
        return (from, to);
    }
    loop {
        if from == 0 {
            break;
        }
        let prev = line_start(doc, from - 1);
        if doc[prev..line_end(doc, prev)].trim().is_empty() {
            break;
        }
        from = prev;
    }
    while to < doc.len() {
        let next = to + 1;
        let end = line_end(doc, next);
        if doc[next..end].trim().is_empty() {
            break;
        }
        to = end;
    }
    (from, to)
}

fn paragraphs_in(doc: &str, from: usize, to: usize) -> Vec<(usize, usize)> {
    let first = paragraph_in(doc, from);
    if to <= first.1 {
        return vec![first];
    }
    let mut out = vec![first];
    let mut pos = first.1;
    while pos < to {
        while pos < doc.len() && doc.as_bytes()[pos] == b'\n' {
            pos += 1;
        }
        if pos >= to {
            break;
        }
        let next = paragraph_in(doc, pos);
        out.push(next);
        if next.1 <= first.1 {
            break;
        }
        pos = next.1;
    }
    out
}

struct AlignWrapper {
    edge: &'static str,
    hash_at: usize,
    name_from: usize,
    name_to: usize,
    body_from: usize,
    body_to: usize,
}

fn wrapper_in(doc: &str, from: usize, to: usize) -> Option<AlignWrapper> {
    let mut a = from;
    let mut b = to;
    while a < b && doc[a..].chars().next().is_some_and(char::is_whitespace) {
        a += doc[a..].chars().next().unwrap().len_utf8();
    }
    while b > a
        && doc[..b]
            .chars()
            .next_back()
            .is_some_and(char::is_whitespace)
    {
        b -= doc[..b].chars().next_back().unwrap().len_utf8();
    }
    if doc.as_bytes().get(a) != Some(&b'#') {
        return None;
    }
    let (name, _, name_to) = command_at(&doc[a..])?;
    let name_to = a + name_to;
    if name_to > b {
        return None;
    }
    let edge = edge_of(&name)?;
    let mut open = name_to;
    while open < b && doc[open..].chars().next().is_some_and(char::is_whitespace) {
        open += doc[open..].chars().next().unwrap().len_utf8();
    }
    if doc.as_bytes().get(open) != Some(&b'[') {
        return None;
    }
    let facts = scan_bytes(doc, false);
    let close = facts
        .closes
        .iter()
        .find(|(x, _)| *x == open)
        .map(|(_, c)| *c)?;
    if close != b - 1 {
        return None;
    }
    Some(AlignWrapper {
        edge,
        hash_at: a,
        name_from: a + 1,
        name_to,
        body_from: open + 1,
        body_to: close,
    })
}

fn apply_edits(doc: &str, mut edits: Vec<(usize, usize, String)>, caret: usize) -> (String, usize) {
    edits.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    let mut out = String::new();
    let mut at = 0usize;
    let mut shift: i64 = 0;
    for (from, to, insert) in edits {
        if from < at {
            continue;
        }
        out.push_str(&doc[at..from]);
        out.push_str(&insert);
        at = to;
        if to <= caret {
            shift += insert.len() as i64 - (to as i64 - from as i64);
        }
    }
    out.push_str(&doc[at..]);
    let mapped = (caret as i64 + shift).clamp(0, out.len() as i64) as usize;
    (out, mapped)
}

fn align_plan(
    doc: &str,
    from: usize,
    to: usize,
    edge: &str,
    lang: &str,
) -> Option<(String, usize)> {
    if mode_at(doc, from) != "content" {
        return None;
    }
    let caret = to;
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    for (pf, pt) in paragraphs_in(doc, from, to) {
        if let Some(w) = wrapper_in(doc, pf, pt) {
            if w.edge == edge {
                edits.push((w.hash_at, w.body_from, String::new()));
                edits.push((w.body_to, w.body_to + 1, String::new()));
            } else {
                edits.push((w.name_from, w.name_to, align_command(edge, lang)));
            }
            continue;
        }
        let mut a = pf;
        let mut b = pt;
        while a < b && doc[a..].chars().next().is_some_and(char::is_whitespace) {
            a += doc[a..].chars().next().unwrap().len_utf8();
        }
        while b > a
            && doc[..b]
                .chars()
                .next_back()
                .is_some_and(char::is_whitespace)
        {
            b -= doc[..b].chars().next_back().unwrap().len_utf8();
        }
        if a == b {
            continue;
        }
        let name = align_command(edge, lang);
        edits.push((a, a, format!("#{name}[")));
        edits.push((b, b, "]".to_string()));
    }
    if edits.is_empty() {
        return None;
    }
    Some(apply_edits(doc, edits, caret))
}

fn pick_for(command: &str, args: &str) -> Value {
    let find_arg = |key: &str| -> Option<String> {
        // `(?:^|,)\s*key\s*:\s*"([^"]*)"`
        let parts: Vec<&str> = args.split(',').collect();
        for part in parts {
            let p = part.trim();
            if let Some(rest) = p.strip_prefix(key) {
                let rest = rest.trim_start();
                if let Some(rest) = rest.strip_prefix(':') {
                    let rest = rest.trim_start();
                    if let Some(rest) = rest.strip_prefix('"') {
                        if let Some(end) = rest.find('"') {
                            return Some(rest[..end].to_string());
                        }
                    }
                }
            }
        }
        None
    };
    if let Some(region) = find_arg("אזור").or_else(|| find_arg("region")) {
        return json!({ "dest": "region", "region": region });
    }
    if let Some(channel) = find_arg("ערוץ").or_else(|| find_arg("channel")) {
        let dest = match channel.as_str() {
            "רגל" | "foot" => Some("foot"),
            "סוף" | "end" => Some("end"),
            "סוף_מדור" | "section" => Some("section"),
            "צד" | "side" => Some("side"),
            "קובץ" | "file" => Some("file"),
            _ => None,
        };
        if let Some(d) = dest {
            return json!({ "dest": d, "region": Value::Null });
        }
        return json!({ "dest": "region", "region": channel });
    }
    if crate::docnodes::canonical_name(command) == "הערה_זרם" {
        let t = args.trim_start();
        if let Some(rest) = t.strip_prefix('"') {
            if let Some(end) = rest.find('"') {
                return json!({ "dest": "region", "region": rest[..end] });
            }
        }
    }
    match crate::docnodes::canonical_name(command) {
        "הערתסיום" => json!({ "dest": "end", "region": Value::Null }),
        "הערת_גיליון" | "הערת_ימין" | "העת_שמאל" | "הערת_שמאל" => {
            json!({ "dest": "side", "region": Value::Null })
        }
        "מדור_א"
        | "מדור_ב"
        | "מדור_ג"
        | "מדור_ד"
        | "מדור_ה"
        | "מדור_ו"
        | "מדור_ז"
        | "מדור_בדרגה" => {
            json!({ "dest": "end", "region": Value::Null })
        }
        _ => json!({ "dest": "foot", "region": Value::Null }),
    }
}

fn note_for(snippet: &str) -> Option<Value> {
    let trimmed = snippet.trim();
    let he = translated(trimmed, "he");
    let facts = scan_bytes(&he, false);
    let ns = nodes(&he, &facts);
    let n = ns.iter().find(|n| n.hash && n.from == 0)?;
    let canon = crate::docnodes::canonical_name(&n.name).to_string();
    let rules = Rules::app();
    if !rules.body.contains(&n.name) && !rules.body.contains(&canon) {
        return None;
    }
    let args = n.args.map_or("", |(a, b)| &he[a..b]);
    Some(json!({
        "pick": pick_for(&canon, args),
        "marker": trimmed,
    }))
}

/// One `plan` answer, with the document's scan and nodes already in hand.
///
/// The plan used to scan the whole document in `legal_at`, again in `mode_at`
/// and a third time in `doc_lang`, and `translated` rebuilt the whole facts
/// table twice for good measure. Every one of those is the same document, so
/// the caller scans once and hands the result down.
#[allow(clippy::too_many_arguments)] // one request's parts, each already scanned by the caller
fn plan_one(
    text: &str,
    from: usize,
    to: usize,
    sel_text: &str,
    raw: &str,
    when_silent: &str,
    facts: &crate::scan::Facts,
    ns: &[Node],
) -> Value {
    let snippet_in_series =
        continue_level(text, from, &continue_series(text, from, raw, ns), facts);
    if let Some(note) = note_for(&snippet_in_series) {
        return json!({ "result": { "kind": "note", "pick": note["pick"], "marker": note["marker"] } });
    }
    if let Some((command, _, _)) = command_at(&snippet_in_series) {
        if let Some(reason) = legal_at_in(facts, ns, from, &command) {
            return json!({ "result": { "kind": "refuse", "reason": reason } });
        }
    }
    let snippet = insertion_at(text, from, &snippet_in_series, to, when_silent, facts, ns);
    let written = command_at(&snippet).map(|(n, _, _)| n);
    if let Some(w) = &written {
        if let Some(edge) = edge_of(w) {
            let lang = if w.chars().next().is_some_and(|c| c.is_ascii_alphabetic()) {
                "en"
            } else {
                when_silent
            };
            if let Some((t, caret)) = align_plan(text, from, to, edge, lang) {
                let caret16 = u16(&t, caret);
                return json!({ "result": { "kind": "rewrite", "text": t, "caret": caret16 } });
            }
        }
    }
    let kind = written
        .as_deref()
        .and_then(|w| match crate::docnodes::canonical_name(w) {
            "רשימה" => Some("bullets"),
            "ממוספרת" | "ממוספרת_עברית" => Some("numbered"),
            _ => None,
        });
    if let Some(kind) = kind {
        if to > from && items_for(&text[from..to]).len() > 1 {
            let lang = if written
                .as_deref()
                .is_some_and(|w| w.chars().next().is_some_and(|c| c.is_ascii_alphabetic()))
            {
                "en"
            } else {
                "he"
            };
            if let Some((t, caret)) = make_list(text, ns, from, to, kind, lang) {
                let caret16 = u16(&t, caret);
                return json!({ "result": { "kind": "rewrite", "text": t, "caret": caret16 } });
            }
        }
    }
    if let Some(pipe) = snippet.find('|') {
        if !sel_text.is_empty() {
            let t = format!("{}{}{}", &snippet[..pipe], sel_text, &snippet[pipe + 1..]);
            let cursor = pipe + sel_text.len();
            return json!({ "result": { "kind": "edit", "text": t, "cursor": byte_to_utf16(&t, cursor) } });
        }
        let t = format!("{}{}", &snippet[..pipe], &snippet[pipe + 1..]);
        return json!({ "result": { "kind": "edit", "text": t, "cursor": byte_to_utf16(&t, pipe) } });
    }
    let empty = snippet.find("[]");
    let cursor = empty.map_or(snippet.len(), |i| i + 1);
    json!({ "result": { "kind": "edit", "text": snippet.clone(), "cursor": byte_to_utf16(&snippet, cursor) } })
}

/// `insertedit`: what a command or a snippet becomes at the caret —
/// `command-of`, `tiered-note`, `doc-lang` and `plan`.
pub fn insertedit_request(input: &str) -> Reply {
    let v = match request(input) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let text = match text_of(&v, "insertedit") {
        Ok(t) => t,
        Err(r) => return r,
    };
    let op = v.get("op").and_then(Value::as_str).unwrap_or("plan");
    match op {
        "command-of" => {
            let snippet = v.get("snippet").and_then(Value::as_str).unwrap_or("");
            Reply::ok(json!({ "command": command_at(snippet).map(|(n, _, _)| n) }))
        }
        "tiered-note" => {
            let pos = match pos_of(&v, text, "insertedit") {
                Ok(p) => p,
                Err(r) => return r,
            };
            let lang = v
                .get("lang")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| doc_lang(text, pos, "he"));
            let notes = crate::noteindex::Doc::new(text, Rules::app()).notes();
            let tier = note_depth_at(&notes, pos) + 1;
            Reply::ok(json!({ "snippet": tiered_note_snippet(tier, &lang) }))
        }
        // Which edge the paragraph at a caret is already aligned to, for the
        // ribbon's pressed state. One question, and the same wrapper reader
        // `align_plan` uses, so the button and the rewrite cannot disagree
        // about what a paragraph is aligned to (#444).
        "edge-at" => {
            let pos = match pos_of(&v, text, "insertedit") {
                Ok(p) => p,
                Err(r) => return r,
            };
            let (pf, pt) = paragraph_in(text, pos);
            let edge = wrapper_in(text, pf, pt).map(|w| w.edge);
            Reply::ok(json!({ "edge": edge }))
        }
        "doc-lang" => {
            let pos = match pos_of(&v, text, "insertedit") {
                Ok(p) => p,
                Err(r) => return r,
            };
            let silent = v.get("whenSilent").and_then(Value::as_str).unwrap_or("he");
            Reply::ok(json!({ "lang": doc_lang(text, pos, silent) }))
        }
        "plan" => {
            let from = match pos_of(&v, text, "insertedit") {
                Ok(p) => p,
                Err(r) => return r,
            };
            let to = try_reply!(opt_pos(&v, "to", text, "insertedit")).unwrap_or(from);
            let sel_text = v.get("selText").and_then(Value::as_str).unwrap_or("");
            let raw = v.get("snippet").and_then(Value::as_str).unwrap_or("");
            let when_silent = v.get("whenSilent").and_then(Value::as_str).unwrap_or("he");
            let facts = scan_bytes(text, false);
            let ns = nodes(text, &facts);
            Reply::ok(plan_one(
                text,
                from,
                to,
                sel_text,
                raw,
                when_silent,
                &facts,
                &ns,
            ))
        }
        // The menu asks about every command row at once: the same question as
        // `plan` for a list of snippets at one caret, with one scan of the
        // document for the whole list instead of one per row.
        "plan-many" => {
            let from = match pos_of(&v, text, "insertedit") {
                Ok(p) => p,
                Err(r) => return r,
            };
            let to = try_reply!(opt_pos(&v, "to", text, "insertedit")).unwrap_or(from);
            let sel_text = v.get("selText").and_then(Value::as_str).unwrap_or("");
            let when_silent = v.get("whenSilent").and_then(Value::as_str).unwrap_or("he");
            let Some(list) = v.get("snippets").and_then(Value::as_array) else {
                return Reply::fail("insertedit: plan-many needs a snippets list");
            };
            let snippets: Vec<&str> = list.iter().filter_map(Value::as_str).collect();
            let facts = scan_bytes(text, false);
            let ns = nodes(text, &facts);
            let results: Vec<Value> = snippets
                .iter()
                .map(|raw| plan_one(text, from, to, sel_text, raw, when_silent, &facts, &ns))
                .collect();
            Reply::ok(json!({ "results": results }))
        }
        other => Reply::fail(format!("insertedit: unknown operation {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn value(reply: Reply) -> Value {
        serde_json::from_str(&reply.json()).unwrap()
    }

    /// A byte offset in the test's own text, as the UTF-16 offset the wire speaks.
    fn u16p(text: &str, byte: usize) -> usize {
        text[..byte].chars().map(char::len_utf16).sum()
    }

    fn edit(text: &str, op: &str, extra: Value) -> Value {
        let mut req = json!({ "text": text, "op": op });
        if let (Some(dst), Some(src)) = (req.as_object_mut(), extra.as_object()) {
            for (k, v) in src {
                dst.insert(k.clone(), v.clone());
            }
        }
        value(listedit_request(&req.to_string()))
    }

    #[test]
    fn list_add_splits_and_indents() {
        let text = "#רשימה(פריט[א], פריט[ב],)";
        let body = u16p(text, text.find('[').unwrap() + 1);
        let answer = edit(text, "add", json!({"pos": body}));
        assert_eq!(answer["edit"]["text"], "#רשימה(פריט[א], פריט[], פריט[ב],)");
        let answer = edit(text, "split", json!({"pos": body}));
        assert_eq!(answer["edit"]["text"], "#רשימה(פריט[], פריט[א], פריט[ב],)");
        let at = u16p(text, text.find('(').unwrap() + 1);
        let answer = edit(text, "set-kind", json!({"pos": at, "kind": "numbered"}));
        assert_eq!(answer["edit"]["text"], "#ממוספרת(פריט[א], פריט[ב],)");
        let answer = edit(text, "delete", json!({"pos": body}));
        assert_eq!(answer["edit"]["text"], "#רשימה(פריט[ב],)");
    }

    #[test]
    fn list_indent_nests_inside_the_item_above() {
        let text = "#רשימה(פריט[א], פריט[ב],)";
        let pos = u16p(text, text.rfind('ב').unwrap());
        let answer = edit(text, "indent", json!({"pos": pos}));
        assert_eq!(
            answer["edit"]["text"],
            "#רשימה(פריט[א\n    #רשימה(פריט[ב],)], )"
        );
    }

    /// A list move carries the whole item, arguments and further bodies
    /// included — moving an item into a nested list used to keep only its first
    /// body and drop the rest (#487's family).
    /// Tab and Shift-Tab on a list whose items each sit on their own line must
    /// take the item's indentation with it. Leaving the old line's whitespace
    /// behind doubled the next item's indent on every move.
    #[test]
    fn list_indent_and_outdent_carry_the_items_line_indentation() {
        let text = "#ממוספרת(
  פריט[א],
  פריט[ב],
  פריט[ג],
)
";
        let pos = u16p(text, text.rfind('ב').unwrap());
        let answer = edit(text, "indent", json!({"pos": pos}));
        assert_eq!(
            answer["edit"]["text"],
            "#ממוספרת(
  פריט[א
    #ממוספרת(פריט[ב],)],
  פריט[ג],
)
"
        );
        let indented = answer["edit"]["text"].as_str().unwrap().to_string();
        let caret = answer["edit"]["caret"].as_u64().unwrap() as usize;
        let answer = edit(&indented, "outdent", json!({"pos": caret}));
        assert_eq!(
            answer["edit"]["text"],
            "#ממוספרת(
  פריט[א
    ],
  פריט[ב],
  פריט[ג],
)
"
        );
    }

    /// The structure question inside an empty list asked for a row of a list
    /// that has none and panicked. It must answer with no rows, not crash.
    #[test]
    fn structure_inside_an_empty_list_answers_without_panicking() {
        let text = "#רשימה()";
        let pos = u16p(text, text.find('(').unwrap() + 1);
        let answer = value(structure_request(
            &json!({"text": text, "pos": pos}).to_string(),
        ));
        assert_eq!(answer["structure"], "list", "{answer}");
        assert_eq!(answer["where"]["rows"], 0, "{answer}");
    }

    #[test]
    fn list_moves_keep_the_items_arguments_and_extra_bodies() {
        let text = "#רשימה(פריט[א], פריט(סמן: [–])[ב],)";
        let pos = u16p(text, text.rfind('ב').unwrap());
        let answer = edit(text, "indent", json!({"pos": pos}));
        let indented = answer["edit"]["text"].as_str().unwrap();
        assert!(indented.contains("פריט(סמן: [–])[ב]"), "{indented}");
        let answer = edit(
            indented,
            "outdent",
            json!({"pos": u16p(indented, indented.find('ב').unwrap())}),
        );
        let back = answer["edit"]["text"].as_str().unwrap();
        assert!(back.contains("פריט(סמן: [–])[ב]"), "{back}");

        let text = "#רשימה(פריט[א], פריט[ב][המשך],)";
        let pos = u16p(text, text.rfind('ב').unwrap());
        let answer = edit(text, "indent", json!({"pos": pos}));
        let indented = answer["edit"]["text"].as_str().unwrap();
        assert!(indented.contains("פריט[ב][המשך]"), "{indented}");
    }

    #[test]
    fn list_make_turns_numbered_paragraphs_into_a_list() {
        let text = "1. ראשון\n2. שני";
        let answer = edit(
            text,
            "make",
            json!({"pos": 0, "to": 0, "kind": "auto", "lang": "he"}),
        );
        assert_eq!(
            answer["edit"]["text"],
            "#ממוספרת(\n  פריט[ראשון],\n  פריט[שני],\n)"
        );
    }

    #[test]
    fn list_kinds_keep_the_names_the_services_read() {
        let text = "#ממוספרת(\n  פריט[א],\n  פריט[ב],\n)\n";
        let pos = u16p(text, text.find('א').unwrap());
        let at = edit(text, "at", json!({"pos": pos}));
        assert_eq!(at["list"]["kind"], "numbered", "{at}");
        let can = edit(
            text,
            "can",
            json!({"pos": pos, "action": "setKind", "kind": "numbered"}),
        );
        assert_eq!(can["enabled"], false, "{can}");
        let second = u16p(text, text.find('ב').unwrap());
        let indented = edit(text, "indent", json!({"pos": second}));
        let made = indented["edit"]["text"].as_str().unwrap();
        assert!(made.contains("#ממוספרת("), "{made}");
        let hebrew = "#ממוספרת_עברית(\n  פריט[א],\n)\n";
        let at = edit(
            hebrew,
            "at",
            json!({"pos": u16p(hebrew, hebrew.find('א').unwrap())}),
        );
        assert_eq!(at["list"]["kind"], "hebrew", "{at}");
    }

    #[test]
    fn list_make_keeps_a_words_colon_and_plain_hebrew_paragraphs_are_bullets() {
        let text = "הערה: דבר ראשון\nהמשך: דבר שני";
        let answer = edit(
            text,
            "make",
            json!({"pos": 0, "to": text.encode_utf16().count(), "kind": "auto", "lang": "he"}),
        );
        let made = answer["edit"]["text"].as_str().unwrap();
        assert!(made.starts_with("#רשימה("), "{made}");
        assert!(made.contains("פריט[הערה: דבר ראשון]"), "{made}");
        assert!(made.contains("פריט[המשך: דבר שני]"), "{made}");
        let plain = "אחת\nשתים\nשלש";
        let answer = edit(
            plain,
            "make",
            json!({"pos": 0, "to": plain.encode_utf16().count(), "kind": "auto", "lang": "he"}),
        );
        let made = answer["edit"]["text"].as_str().unwrap();
        assert!(made.starts_with("#רשימה("), "{made}");
    }

    #[test]
    fn table_adds_and_deletes_a_row_and_a_column() {
        let text = "#טבלה(עמודות: 2, תא[א], תא[ב],)";
        let pos = u16p(text, text.find("א]").unwrap());
        let answer = value(tableedit_request(
            &json!({"text": text, "op": "insert-row", "pos": pos, "index": 0}).to_string(),
        ));
        let t = answer["edit"]["text"].as_str().unwrap();
        assert!(t.contains("תא[א], תא[ב],\n  תא[], תא[],"), "{t}");
        let answer = value(tableedit_request(
            &json!({"text": text, "op": "insert-column", "pos": pos, "index": 0}).to_string(),
        ));
        let t = answer["edit"]["text"].as_str().unwrap();
        assert!(t.contains("עמודות: 3"), "{t}");
        let answer = value(tableedit_request(
            &json!({"text": text, "op": "delete", "pos": pos}).to_string(),
        ));
        assert_eq!(answer["edit"]["text"], "\n");
    }

    #[test]
    fn a_column_width_change_keeps_the_rest_of_the_document() {
        let text = "לפני.\n\n#טבלה(עמודות: (2fr, 1fr), תא[א], תא[ב],)\n\nפסקה אחרי.\n";
        let pos = u16p(text, text.find("א]").unwrap());
        for op in ["set-width", "equal-columns", "auto-columns"] {
            let answer = value(tableedit_request(
                &json!({"text": text, "op": op, "pos": pos, "col": 0, "width": "3fr"}).to_string(),
            ));
            let t = answer["edit"]["text"].as_str().unwrap();
            assert!(t.starts_with("לפני.\n\n#טבלה("), "{op}: {t}");
            assert!(t.ends_with("\n\nפסקה אחרי.\n"), "{op}: {t}");
        }
    }

    #[test]
    fn bracket_lists_carry_named_arguments_and_multiple_bodies() {
        let text = "#רשימה(סמן: [–])[א][ב]";
        let answer = value(listedit_request(
            &json!({"text": text, "op": "bracket-lists"}).to_string(),
        ));
        assert_eq!(
            answer["lists"][0]["text"], "#רשימה(סמן: [–], פריט[א], פריט[ב])",
            "{answer}"
        );
    }

    #[test]
    fn command_edit_trims_hidden_blocks_closes_folds_and_walks_list_depth() {
        let doc = "שורה אחת\nשורה שתיים\n";
        let block = value(commandedit_request(
            &json!({"text": doc, "op": "hide-block", "from": 0, "to": 5, "label": ""}).to_string(),
        ));
        assert_eq!(block["text"], "/* שורה */", "{block}");
        let shown = value(commandedit_request(
            &json!({"text": "/* שורה */", "op": "hide-block", "from": 3, "to": 3, "label": ""})
                .to_string(),
        ));
        assert_eq!(shown["text"], "שורה", "{shown}");
        // The revealed body is selected — not the comment opener and the head
        // of the Hebrew word.
        let sel = shown["select"].as_array().unwrap();
        assert_eq!(
            (sel[0].as_u64().unwrap(), sel[1].as_u64().unwrap()),
            (3, 7),
            "{shown}"
        );
        let closer = value(commandedit_request(
            &json!({"text": "//{\n", "op": "fold-closer", "pos": 3, "from": 3}).to_string(),
        ));
        assert_eq!(closer["edit"]["insert"], " \n\n//}", "{closer}");
        assert_eq!(closer["edit"]["caret"], 5, "{closer}");
        let lists = "#רשימה(\n  פריט[א\n    #רשימה(פריט[ב],)],\n)\n";
        let folded = value(commandedit_request(
            &json!({"text": lists, "op": "fold-lists", "depth": 2}).to_string(),
        ));
        assert_eq!(
            folded["lines"].as_array().map(Vec::len),
            Some(1),
            "{folded}"
        );
    }

    #[test]
    fn command_edit_unwrap_keeps_every_body() {
        let text = "לפני #גמרא[ברכות][ב.] אחרי";
        let pos = u16p(text, text.find("ברכות").unwrap());
        let answer = value(commandedit_request(
            &json!({"text": text, "op": "unwrap", "from": pos, "to": pos}).to_string(),
        ));
        assert_eq!(answer["edit"]["text"], "לפני ברכות ב. אחרי", "{answer}");
    }

    #[test]
    fn table_toggle_header_rewrites_the_cells_command_name() {
        let text = "#טבלה(עמודות: 2,\n  תא[א], תא[ב],\n)\n";
        let pos = u16p(text, text.find('א').unwrap());
        let answer = value(tableedit_request(
            &json!({"text": text, "op": "toggle-header", "pos": pos, "row": 0}).to_string(),
        ));
        assert!(
            answer["edit"]["text"]
                .as_str()
                .unwrap()
                .contains("כותרת_תא[א]"),
            "{answer}"
        );
    }

    #[test]
    fn table_merges_and_splits_a_cell() {
        let text = "#טבלה(עמודות: 2, תא[א], תא[ב],)";
        let pos = u16p(text, text.find("א]").unwrap());
        let answer = value(tableedit_request(
            &json!({"text": text, "op": "merge", "pos": pos, "row": 0, "col": 0}).to_string(),
        ));
        let t = answer["edit"]["text"].as_str().unwrap();
        assert!(t.contains("מיזוג(2)[א ב]"), "{t}");
        let merged = t.to_string();
        let answer = value(tableedit_request(
            &json!({"text": merged, "op": "split", "pos": pos, "row": 0, "col": 0}).to_string(),
        ));
        let back = answer["edit"]["text"].as_str().unwrap();
        assert!(back.contains("תא[א ב], תא[]"), "{back}");
    }

    /// A table operation re-renders the table, but each cell keeps the spelling
    /// the writer wrote it in and only the new blank cells take the table's own.
    #[test]
    fn table_edits_keep_the_cells_own_spelling() {
        let text = "#טבלה(עמודות: 2, כותרת_תא[א], cell[ב],)";
        let pos = u16p(text, text.find("א]").unwrap());
        let answer = value(tableedit_request(
            &json!({"text": text, "op": "insert-row", "pos": pos, "index": 0}).to_string(),
        ));
        let t = answer["edit"]["text"].as_str().unwrap();
        assert!(t.contains("כותרת_תא[א], cell[ב],"), "{t}");
        assert!(t.contains("תא[], תא[],"), "{t}");

        // A cell's own arguments and further bodies are its text too (#487's
        // family): the re-render keeps them.
        let text = "#טבלה(עמודות: 2, תא(רקע: אדום)[א], תא[ב][הערה],)";
        let pos = u16p(text, text.find("א]").unwrap());
        let answer = value(tableedit_request(
            &json!({"text": text, "op": "insert-row", "pos": pos, "index": 0}).to_string(),
        ));
        let t = answer["edit"]["text"].as_str().unwrap();
        assert!(t.contains("תא(רקע: אדום)[א],"), "{t}");
        assert!(t.contains("תא[ב][הערה],"), "{t}");
    }

    /// A colon inside a cell's prose is not a named argument. The table edit
    /// used `arg.find(':')`, read `תא[א: ב]` as an option called `תא[א`, and
    /// wrote the whole cell a second time into the table's argument list.
    #[test]
    fn a_table_cell_with_a_colon_is_not_an_option() {
        let text = "#טבלה(עמודות: 2, תא[א: ב], תא[ג],)";
        let pos = u16p(text, text.find("א: ").unwrap());
        let at = value(tableedit_request(
            &json!({"text": text, "op": "at", "pos": pos}).to_string(),
        ));
        assert_eq!(at["table"]["options"], json!([]));
        assert_eq!(at["table"]["cells"].as_array().unwrap().len(), 2);
        let answer = value(tableedit_request(
            &json!({"text": text, "op": "insert-row", "pos": pos, "index": 0}).to_string(),
        ));
        let t = answer["edit"]["text"].as_str().unwrap();
        assert_eq!(t.matches("תא[א: ב]").count(), 1, "{t}");
        assert!(t.contains("תא[א: ב], תא[ג],"), "{t}");
        assert!(t.contains("תא[], תא[],"), "{t}");
    }

    /// Typst reads a bare content argument in a table as a cell, and the table
    /// commands must not lose it: collecting only `תא` nodes turned
    /// `#טבלה(עמודות: 2, [א], [ב])` into two empty cells on the first edit.
    #[test]
    fn bare_table_cells_are_cells_and_survive_an_edit() {
        let text = "#טבלה(עמודות: 2, [א], [ב],)";
        let pos = u16p(text, text.find('א').unwrap());
        let at = value(tableedit_request(
            &json!({"text": text, "op": "at", "pos": pos}).to_string(),
        ));
        assert_eq!(at["table"]["cells"].as_array().unwrap().len(), 2);
        assert_eq!(at["table"]["rows"], 1);
        assert_eq!(at["row"], 0);
        assert_eq!(at["col"], 0);
        let answer = value(tableedit_request(
            &json!({"text": text, "op": "insert-row", "pos": pos, "index": 0}).to_string(),
        ));
        let t = answer["edit"]["text"].as_str().unwrap();
        assert!(t.contains("[א], [ב],"), "{t}");
        assert!(t.contains("תא[], תא[],"), "{t}");
        let answer = value(tableedit_request(
            &json!({"text": text, "op": "insert-column", "pos": pos, "index": 0}).to_string(),
        ));
        let t = answer["edit"]["text"].as_str().unwrap();
        assert!(t.contains("עמודות: 3"), "{t}");
        assert!(t.contains("[א], תא[], [ב]"), "{t}");
    }

    /// The bracket spelling writes its cells in the table's body, not its
    /// argument list. They are still cells, and the first edit must keep them.
    #[test]
    fn a_bracket_form_table_keeps_its_cells_on_an_edit() {
        let text = "#טבלה(עמודות: 2)[#כותרת_תא[א] #תא[ב]]";
        let pos = u16p(text, text.find('א').unwrap());
        let at = value(tableedit_request(
            &json!({"text": text, "op": "at", "pos": pos}).to_string(),
        ));
        assert_eq!(at["table"]["cells"].as_array().unwrap().len(), 2);
        assert_eq!(at["table"]["rows"], 1);
        let answer = value(tableedit_request(
            &json!({"text": text, "op": "insert-row", "pos": pos, "index": 0}).to_string(),
        ));
        let t = answer["edit"]["text"].as_str().unwrap();
        assert!(
            t.contains("כותרת_תא[א], תא[ב],"),
            "the cells were lost: {t}"
        );
        assert!(t.contains("תא[], תא[],"), "{t}");
    }

    /// A merged cell occupies its starting column too. Moving the column
    /// beside it into that column would have to split the merge; the check
    /// looked only strictly inside the span, so the ribbon offered the move
    /// and the merge jumped to another column.
    #[test]
    fn a_column_move_that_would_split_a_merge_is_refused() {
        let text = "#טבלה(עמודות: 3,
  תא[א], מיזוג(2)[ב],
  תא[ג], תא[ד], תא[ה],
)";
        let pos = u16p(text, text.find('א').unwrap());
        let can = value(tableedit_request(
            &json!({"text": text, "op": "can", "pos": pos, "action": "moveColumn", "row": 0, "col": 0, "by": 1}).to_string(),
        ));
        assert_eq!(can["enabled"], false, "{can}");
        let answer = value(tableedit_request(
            &json!({"text": text, "op": "move-column", "pos": pos, "row": 0, "col": 0, "by": 1})
                .to_string(),
        ));
        assert_eq!(answer["edit"]["text"], text);
    }

    #[test]
    fn table_steps_between_cells() {
        let text = "#טבלה(עמודות: 2, תא[א], תא[ב],)";
        let pos = u16p(text, text.find("א]").unwrap());
        let answer = value(tableedit_request(
            &json!({"text": text, "op": "step-cell", "pos": pos, "by": 1}).to_string(),
        ));
        let expected = u16p(text, text.rfind('ב').unwrap());
        assert_eq!(answer["caret"], expected);
    }

    #[test]
    fn a_heading_list_costs_one_visit_per_heading() {
        use std::cell::Cell;
        // 2,000 headings at three levels is 6,000,000 pairs the old walk would
        // ask of each other. The stack walks each heading once and closes each
        // at most once: a step for the visit, one for the loop's check, and at
        // most one more for each heading it pops — never more than three per
        // heading, whatever the depth.
        let mut text = String::new();
        for i in 0..2_000 {
            let level = 1 + (i % 3);
            text.push_str(&format!("#כותרת{level}[א{i}]\n"));
        }
        let facts = scan_bytes(&text, false);
        let ns = nodes(&text, &facts);
        HEADING_STEPS.with(|c| c.set(0));
        let heads = headings_list(&text, &facts, &ns);
        let steps = HEADING_STEPS.with(Cell::get);
        assert_eq!(heads.len(), 2_000);
        assert!(
            steps <= heads.len() * 3,
            "{steps} steps for {} headings",
            heads.len()
        );
        // And the answer is the definition: a section ends at the first later
        // heading at its level or above, or at the end of the document.
        for (i, &(from, end, level)) in heads.iter().enumerate() {
            let want = heads
                .iter()
                .skip(i + 1)
                .find(|h| h.2 <= level)
                .map_or(text.len(), |h| h.0);
            assert_eq!((from, end), (from, want), "heading {i} at {from}");
        }
    }

    #[test]
    fn structure_says_which_structure_the_caret_is_in() {
        let text = "#כותרת1[ראשון]\n\n#רשימה(פריט[א],)\n";
        let pos = u16p(text, text.find("פריט").unwrap());
        let answer = value(structure_request(
            &json!({"text": text, "pos": pos}).to_string(),
        ));
        assert_eq!(answer["structure"], "list");
        assert_eq!(answer["where"]["row"], 1);
        let pos = u16p(text, 0);
        let answer = value(structure_request(
            &json!({"text": text, "pos": pos}).to_string(),
        ));
        assert_eq!(answer["structure"], "heading");
        let answer = value(structure_request(
            &json!({"text": "טקסט", "pos": 2}).to_string(),
        ));
        assert!(answer["structure"].is_null());
    }

    /// #238: a document asked about through the held index never gets the
    /// answer for the text before an edit. The `notes` service's edit lands in
    /// the held document (`kindex.rs`), and `structure` asked under that
    /// document's key reads the held scan and note index for the new text.
    #[test]
    fn a_structure_question_about_an_edited_document_is_never_the_previous_answer() {
        let doc = "kindex-structure";
        let before = "#כותרת1[ראשון]\n\nטקסט";
        crate::noteindex::notes_request(&json!({ "doc": doc, "text": before }).to_string());
        let at = u16p(before, before.find("טקסט").unwrap());
        let answer = value(structure_request(
            &json!({ "doc": doc, "text": before, "pos": at }).to_string(),
        ));
        assert_eq!(answer["structure"], "heading");

        // The writer replaces the heading line with plain words: there is no
        // heading left in the document, so the caret is in no structure at all.
        let line = u16p(before, before.find('\n').unwrap());
        crate::noteindex::notes_request(
            &json!({ "doc": doc, "edit": { "from": 0, "to": line, "insert": "שלום" } }).to_string(),
        );
        let after = format!("שלום{}", &before[before.find('\n').unwrap()..]);
        let at = u16p(&after, after.find("טקסט").unwrap());
        let answer = value(structure_request(
            &json!({ "doc": doc, "text": after, "pos": at }).to_string(),
        ));
        assert!(
            answer["structure"].is_null(),
            "the edited document must not be answered from the previous index: {answer}"
        );
        // And the old text, asked again under the same key, still gets the old
        // text's answer: nothing is served for a text it was not built from.
        let at = u16p(before, before.find("טקסט").unwrap());
        let answer = value(structure_request(
            &json!({ "doc": doc, "text": before, "pos": at }).to_string(),
        ));
        assert_eq!(answer["structure"], "heading");
        crate::noteindex::notes_request(&json!({ "doc": doc, "close": true }).to_string());
    }

    #[test]
    fn commandedit_hides_folds_and_selects_a_construct() {
        let text = "שלום\nעולם\n";
        let to = u16p(text, text.find('\n').unwrap());
        let answer = value(commandedit_request(
            &json!({"text": text, "op": "hide-lines", "from": 0, "to": to}).to_string(),
        ));
        assert_eq!(answer["text"], "// שלום");
        let answer = value(commandedit_request(
            &json!({"text": text, "op": "fold", "from": 0, "to": to, "label": "שם"}).to_string(),
        ));
        assert_eq!(answer["text"], "//{ שם\nשלום\n//}\n");
        let bold = "#הדגשה[חשוב]";
        let pos = u16p(bold, bold.find("חשוב").unwrap());
        let answer = value(commandedit_request(
            &json!({"text": bold, "op": "unwrap", "from": pos}).to_string(),
        ));
        assert_eq!(answer["edit"]["text"], "חשוב");
        let answer = value(commandedit_request(
            &json!({"text": bold, "op": "remove", "from": 3}).to_string(),
        ));
        assert_eq!(answer["edit"]["text"], "");
    }

    #[test]
    fn commandedit_adds_a_contents_call_after_the_title() {
        let text = "#שער[ספר]\n\nגוף\n";
        let answer = value(commandedit_request(
            &json!({"text": text, "op": "add-contents", "from": 0}).to_string(),
        ));
        assert!(
            answer["edit"]["text"]
                .as_str()
                .unwrap()
                .contains("#תוכן()\n\nגוף"),
            "{}",
            answer["edit"]["text"]
        );
    }

    #[test]
    fn noteflow_finds_the_note_and_deletes_both_its_ends() {
        let text = "לפני #הערה[תוכן] אחרי";
        let inside = u16p(text, text.find("תוכן").unwrap());
        let answer = value(noteflow_request(
            &json!({"text": text, "op": "at", "pos": inside}).to_string(),
        ));
        assert_eq!(answer["note"]["hasBody"], true);
        assert_eq!(answer["note"]["depth"], 0);
        let from = u16p(text, text.find('#').unwrap());
        let to = u16p(text, text.find(']').unwrap() + 1);
        let answer = value(noteflow_request(
            &json!({"text": text, "op": "delete", "pos": from, "to": to}).to_string(),
        ));
        assert_eq!(answer["edit"]["text"], "לפני  אחרי");
        let answer = value(noteflow_request(
            &json!({"text": text, "op": "delete-into", "pos": to, "mode": "twoStep"}).to_string(),
        ));
        assert_eq!(answer["select"]["anchor"], from);
        assert_eq!(answer["hint"], "תוכן");
    }

    #[test]
    fn noteflow_unwraps_a_formatting_edge_but_holds_a_note() {
        let bold = "#הדגשה[חשוב]";
        let end = u16p(bold, bold.find(']').unwrap() + 1);
        let answer = value(noteflow_request(
            &json!({"text": bold, "op": "unwrap-range", "pos": end, "forward": false}).to_string(),
        ));
        assert_eq!(answer["edit"]["text"], "חשוב");
        let note = "#הערה[תוכן]";
        let end = u16p(note, note.find(']').unwrap() + 1);
        let answer = value(noteflow_request(
            &json!({"text": note, "op": "unwrap-range", "pos": end, "forward": false}).to_string(),
        ));
        assert_eq!(answer["hold"], true);
        // A two-body formatting command unwraps every body into one run of
        // prose, with the space writer mode shows between them. It used to be
        // skipped, leaving Backspace to delete the hidden closing bracket.
        let gemara = "#גמרא[ברכות][ב.]";
        let end = u16p(gemara, gemara.len());
        let answer = value(noteflow_request(
            &json!({"text": gemara, "op": "unwrap-range", "pos": end, "forward": false})
                .to_string(),
        ));
        assert_eq!(answer["edit"]["text"], "ברכות ב.");
        assert_eq!(answer["edit"]["caret"], 8);
    }

    #[test]
    fn insertedit_plans_an_edit_a_refusal_and_a_note() {
        let text = "טקסט";
        let pos = u16p(text, text.len());
        let answer = value(insertedit_request(
            &json!({"text": text, "op": "plan", "pos": pos, "snippet": "#הדגשה[|]"}).to_string(),
        ));
        assert_eq!(answer["result"]["kind"], "edit");
        assert_eq!(answer["result"]["text"], "#הדגשה[]");
        assert_eq!(answer["result"]["cursor"], 7);
        let heading = "#כותרת1[א]";
        let pos = u16p(heading, heading.find('א').unwrap());
        let refused = value(insertedit_request(
            &json!({"text": heading, "op": "plan", "pos": pos, "snippet": "#תוכן()"}).to_string(),
        ));
        assert_eq!(refused["result"]["reason"], "illegalInHeading");
        let note = value(insertedit_request(
            &json!({"text": text, "op": "plan", "pos": 0, "snippet": "#הערה[|]"}).to_string(),
        ));
        assert_eq!(note["result"]["kind"], "note");
        assert_eq!(note["result"]["pick"]["dest"], "foot");
    }

    /// The menu's batch: one question, one answer per snippet, each the same as
    /// the single `plan` would have answered for that snippet.
    #[test]
    fn insertedit_plan_many_answers_what_plan_answers() {
        let text = "#כותרת1[א]\nטקסט";
        let pos = u16p(text, text.len());
        let snippets = ["#הדגשה[|]", "#פריט[]", "#הערה[|]"];
        let many = value(insertedit_request(
            &json!({"text": text, "op": "plan-many", "pos": pos, "snippets": snippets}).to_string(),
        ));
        let results = many["results"]
            .as_array()
            .expect("plan-many returns results");
        assert_eq!(results.len(), snippets.len());
        for (i, snippet) in snippets.iter().enumerate() {
            let one = value(insertedit_request(
                &json!({"text": text, "op": "plan", "pos": pos, "snippet": snippet}).to_string(),
            ));
            assert_eq!(results[i]["result"], one["result"], "snippet {snippet}");
        }
        assert_eq!(results[1]["result"]["reason"], "illegalChildOutside");
        assert_eq!(results[2]["result"]["kind"], "note");
    }

    /// The alignment a paragraph already has, which is what the ribbon's three
    /// buttons are pressed from (#444).
    #[test]
    fn insertedit_reads_the_edge_a_paragraph_is_aligned_to() {
        let doc = "#מרכז[שלום]\n\nטקסט\n";
        let inside = u16p(doc, doc.find('ש').unwrap());
        let answer = value(insertedit_request(
            &json!({"text": doc, "op": "edge-at", "pos": inside}).to_string(),
        ));
        assert_eq!(answer["edge"], "center");
        let prose = u16p(doc, doc.find("טקסט").unwrap());
        let answer = value(insertedit_request(
            &json!({"text": doc, "op": "edge-at", "pos": prose}).to_string(),
        ));
        assert!(answer["edge"].is_null());
    }

    #[test]
    fn insertedit_writes_in_code_mode_and_continues_a_series() {
        let text = "#רשימה(פריט[א],)";
        let pos = u16p(text, text.find('(').unwrap() + 1);
        let answer = value(insertedit_request(
            &json!({"text": text, "op": "plan", "pos": pos, "snippet": "#הדגשה[|]"}).to_string(),
        ));
        let result = &answer["result"];
        assert_eq!(result["kind"], "edit");
        assert!(
            result["text"].as_str().unwrap().starts_with("הדגשה[]"),
            "{}",
            result["text"]
        );
        let doc = "#סימן[א׳]\n";
        let pos = u16p(doc, doc.len());
        let answer = value(insertedit_request(
            &json!({"text": doc, "op": "plan", "pos": pos, "snippet": "#סימן[א׳][|]"}).to_string(),
        ));
        assert_eq!(answer["result"]["text"], "#סימן[ב׳][]");
        // A gershayim-style series keeps its gershayim inside the number: the
        // same rule in the insert plan must not strip it.
        let gershayim = "#סימן[י״א][יא]\n";
        let pos = u16p(gershayim, gershayim.len());
        let answer = value(insertedit_request(
            &json!({"text": gershayim, "op": "plan", "pos": pos, "snippet": "#סימן[א׳][|]"})
                .to_string(),
        ));
        assert_eq!(answer["result"]["text"], "#סימן[י״ב][]", "{answer}");
        let note_text = "#הערה[א]";
        let pos = u16p(note_text, note_text.find('א').unwrap());
        let tiered = value(insertedit_request(
            &json!({"text": note_text, "op": "tiered-note", "pos": pos, "lang": "he"}).to_string(),
        ));
        assert_eq!(tiered["snippet"], "#הערה_ב[|]");
        // Deeper than the named family: no clamp, the explicit-tier command
        // with its number (#484). Seven notes around the caret make tier 8.
        let deep = (0..7).fold("טקסט".to_string(), |body, _| format!("#הערה[{body}]"));
        let pos = u16p(&deep, deep.find("טקסט").unwrap());
        let tiered8 = value(insertedit_request(
            &json!({"text": deep, "op": "tiered-note", "pos": pos, "lang": "he"}).to_string(),
        ));
        assert_eq!(tiered8["snippet"], "#הערה_בדרגה(8)[|]");
        let tiered8en = value(insertedit_request(
            &json!({"text": deep, "op": "tiered-note", "pos": pos, "lang": "en"}).to_string(),
        ));
        assert_eq!(tiered8en["snippet"], "#tier(8)[|]");
        let command = value(insertedit_request(
            &json!({"text": "טקסט", "op": "command-of", "snippet": " #הדגשה[x]"}).to_string(),
        ));
        assert_eq!(command["command"], "הדגשה");
    }

    #[test]
    fn tableedit_says_which_operations_the_cell_can_run() {
        let text = "#טבלה(עמודות: 2, תא[א], תא[ב], תא[ג], תא[ד],)";
        let pos = u16p(text, text.find('א').unwrap());
        let can = |action: &str, extra: Value| -> bool {
            let mut req = json!({ "text": text, "op": "can", "action": action, "pos": pos });
            if let (Some(dst), Some(src)) = (req.as_object_mut(), extra.as_object()) {
                for (k, val) in src {
                    dst.insert(k.clone(), val.clone());
                }
            }
            value(tableedit_request(&req.to_string()))["enabled"]
                .as_bool()
                .unwrap_or(false)
        };
        assert!(can("insertRow", json!({})));
        assert!(can("deleteRow", json!({})));
        assert!(can("moveRow", json!({"row": 0, "by": 1})));
        assert!(!can("moveRow", json!({"row": 1, "by": 1})));
        assert!(can("deleteColumn", json!({})));
        // The cell beside the last column has nothing to merge with.
        assert!(can("mergeRight", json!({"row": 0, "col": 0})));
        assert!(!can("mergeRight", json!({"row": 0, "col": 1})));
        assert!(!can("splitCell", json!({"row": 0, "col": 0})));
        assert!(can("toggleHeaderRow", json!({"row": 0})));
        // A table written with a bare column count declares no tracks, so there
        // is nothing to make automatic and the width questions start from none.
        assert!(!can("autoColumns", json!({})));
        assert!(can("equalColumns", json!({})));
        assert!(can("setColumnWidth", json!({"col": 0, "width": "2fr"})));
        assert!(!can("setColumnWidth", json!({"col": 0, "width": "auto"})));
        assert!(can("stepCell", json!({"by": 1})));
        assert!(!can("nothingOfTheKind", json!({})));
        // A caret in prose is in no table, so nothing is offered.
        let outside = value(tableedit_request(
            &json!({"text": "שלום", "op": "can", "action": "deleteTable", "pos": 1}).to_string(),
        ));
        assert_eq!(outside["enabled"], false);
    }

    #[test]
    fn change_between_keeps_its_offsets_on_character_boundaries() {
        // Two Hebrew letters share their first UTF-8 byte (`0xD7`), so a byte
        // diff stops between the bytes of a character unless it backs up.
        assert_eq!(change_between("אא", "אב"), (2, 4, "ב".to_string()));
        assert_eq!(change_between("אא", "בא"), (0, 2, "ב".to_string()));
    }

    #[test]
    fn noteflow_deletes_a_deferred_body_standing_before_its_marker() {
        let text = "#גוף_הערה(\"א\")[הערה]\n\nלפני #הערה_בשם(\"א\") ואחרי";
        let marker = text.find("#הערה_בשם").unwrap();
        let tail = text[marker..].find(')').unwrap() + marker + 1;
        let answer = value(noteflow_request(
            &json!({
                "text": text,
                "op": "delete",
                "pos": u16p(text, marker),
                "to": u16p(text, tail),
            })
            .to_string(),
        ));
        let out = answer["edit"]["text"].as_str().unwrap();
        assert!(!out.contains("הערה_בשם"), "{out}");
        assert!(!out.contains("גוף_הערה"), "{out}");
        assert!(out.contains("לפני") && out.contains("ואחרי"), "{out}");
    }

    /// Deleting a deferred note whose body stands before its marker cuts the
    /// body out from under the caret's byte offset. The caret must follow the
    /// surviving text, not keep the old byte position — which, with a Hebrew
    /// or astral prefix, lands inside a later character.
    #[test]
    fn noteflow_deferred_delete_before_the_marker_keeps_the_caret_in_place() {
        let text = "😀 #גוף_הערה(\"א\")[הערה]

לפני #הערה_בשם(\"א\") ואחרי";
        let marker = text.find("#הערה_בשם").unwrap();
        let tail = text[marker..].find(')').unwrap() + marker + 1;
        let answer = value(noteflow_request(
            &json!({
                "text": text,
                "op": "delete-into",
                "pos": u16p(text, marker),
                "to": u16p(text, tail),
            })
            .to_string(),
        ));
        let out = answer["edit"]["text"].as_str().unwrap();
        assert!(out.starts_with("😀 "), "{out}");
        let expected = u16p(out, out.find(" ואחרי").unwrap());
        assert_eq!(answer["edit"]["caret"], expected, "{answer}");
    }

    #[test]
    fn noteflow_delete_into_removes_a_deferred_body_with_its_marker() {
        let text = "#גוף_הערה(\"א\")[הערה]\n\nלפני #הערה_בשם(\"א\") ואחרי";
        let marker = text.find("#הערה_בשם").unwrap();
        let tail = text[marker..].find(')').unwrap() + marker + 1;
        let answer = value(noteflow_request(
            &json!({
                "text": text,
                "op": "delete-into",
                "pos": u16p(text, marker),
                "to": u16p(text, tail),
            })
            .to_string(),
        ));
        let out = answer["edit"]["text"].as_str().unwrap();
        assert!(!out.contains("הערה_בשם"), "{out}");
        assert!(!out.contains("גוף_הערה"), "{out}");
        assert!(out.contains("לפני") && out.contains("ואחרי"), "{out}");
    }

    #[test]
    fn listedit_says_whether_a_list_can_be_made_of_the_block() {
        let text = "1. ראשון\n2. שני\n";
        let to = u16p(text, text.len());
        let answer = value(listedit_request(
            &json!({"text": text, "op": "can", "action": "makeList", "pos": 0, "to": to})
                .to_string(),
        ));
        assert_eq!(answer["enabled"], true);
        // Inside a list there is nothing to make: it already is one.
        let inside = "#רשימה(פריט[א],)";
        let pos = u16p(inside, inside.find('א').unwrap());
        let answer = value(listedit_request(
            &json!({"text": inside, "op": "can", "action": "makeList", "pos": pos}).to_string(),
        ));
        assert_eq!(answer["enabled"], false);
    }
    /// Every edit service trusts the scan's ranges against the bytes of the
    /// text, while the request and answer speak UTF-16 (#443). The emoji and
    /// the nikud make the two disagree; each answer's offsets must be UTF-16.
    #[test]
    fn hebrew_nikud_and_astral_positions_survive_the_edit_services() {
        let u16_at =
            |s: &str, byte: usize| -> usize { s[..byte].chars().map(char::len_utf16).sum() };

        let list = "😀 שָׁלוֹם\n#רשימה(פריט[א], פריט[ב],)";
        let pos = u16_at(list, list.find('א').unwrap());
        let answer = value(listedit_request(
            &json!({"text": list, "op": "at", "pos": pos}).to_string(),
        ));
        assert_eq!(
            answer["list"]["from"],
            u16_at(list, list.find("#רשימה").unwrap()),
            "{answer}"
        );
        assert_eq!(
            answer["item"]["item"]["from"],
            u16_at(list, list.find("פריט").unwrap()),
            "{answer}"
        );

        let table = "😀\n#טבלה(עמודות: 2,\n  תא[א], תא[ב],\n  תא[ג], תא[ד],\n)";
        let pos = u16_at(table, table.find('א').unwrap());
        let answer = value(tableedit_request(
            &json!({"text": table, "op": "at", "pos": pos}).to_string(),
        ));
        assert_eq!(
            answer["table"]["from"],
            u16_at(table, table.find("#טבלה").unwrap()),
            "{answer}"
        );
        assert_eq!(
            answer["table"]["cells"][0]["from"],
            u16_at(table, table.find("תא[").unwrap()),
            "{answer}"
        );

        let doc = "😀\n#כותרת1[פֶּרֶק]";
        let end = doc.encode_utf16().count();
        let answer = value(structure_request(
            &json!({"text": doc, "op": "near", "pos": end}).to_string(),
        ));
        assert_eq!(answer["structure"], "heading", "{answer}");
        assert_eq!(answer["at"], end, "{answer}");

        let doc = "😀 שָׁלוֹם #הדגשה[חָשׁוּב]";
        let pos = u16_at(doc, doc.find("חָשׁוּב").unwrap());
        let answer = value(commandedit_request(
            &json!({"text": doc, "op": "entity-at", "from": pos, "to": pos}).to_string(),
        ));
        assert_eq!(answer["node"]["name"], "הדגשה", "{answer}");
        assert_eq!(
            answer["node"]["from"],
            u16_at(doc, doc.find("#הדגשה").unwrap()),
            "{answer}"
        );
    }
    #[test]
    fn noteflow_breaks_a_paragraph_inside_a_note_body() {
        let text = "לפני #הערה[תוכן] אחרי";
        let inside = u16p(text, text.find("תוכן").unwrap());
        let answer = value(noteflow_request(
            &json!({"text": text, "op": "para-in-note", "pos": inside}).to_string(),
        ));
        assert_eq!(answer["enabled"], true);
        assert_eq!(answer["edit"]["text"], "לפני #הערה[\n\nתוכן] אחרי");
        // A caret in the prose beside the note is in no note body.
        let outside = value(noteflow_request(
            &json!({"text": text, "op": "para-in-note", "pos": 0}).to_string(),
        ));
        assert_eq!(outside["enabled"], false);
        assert!(outside["edit"].is_null());
    }

    /// Slice `text` by UTF-16 offsets, the units a selection on the wire uses.
    fn slice16(text: &str, from: usize, to: usize) -> String {
        text.chars()
            .scan(0usize, |seen, ch| {
                let start = *seen;
                *seen += ch.len_utf16();
                Some((start, *seen, ch))
            })
            .filter(|&(start, end, _)| start >= from && end <= to)
            .map(|(_, _, ch)| ch)
            .collect()
    }

    #[test]
    fn command_edit_selections_are_utf16_across_hebrew_and_astral_text() {
        // `hide-block`: `select` names the label in the returned text. These
        // offsets are UTF-16 on the wire; adding the byte piece lengths to a
        // byte offset of the old text put them inside an astral character.
        let text = "😀 עולם";
        let answer = value(commandedit_request(
            &json!({
                "text": text, "op": "hide-block", "from": 0, "to": 0, "label": "שלום"
            })
            .to_string(),
        ));
        let got = answer["text"].as_str().unwrap();
        let sel = answer["select"].as_array().unwrap();
        let (from, to) = (
            sel[0].as_u64().unwrap() as usize,
            sel[1].as_u64().unwrap() as usize,
        );
        assert_eq!(slice16(got, from, to), "שלום");

        // `fold`: the selection covers the label after the fold opener.
        let answer = value(commandedit_request(
            &json!({
                "text": text,
                "op": "fold",
                "from": 0,
                "to": u16p(text, text.len()),
                "label": "שלום"
            })
            .to_string(),
        ));
        let got = answer["text"].as_str().unwrap();
        let sel = answer["select"].as_array().unwrap();
        let (from, to) = (
            sel[0].as_u64().unwrap() as usize,
            sel[1].as_u64().unwrap() as usize,
        );
        assert_eq!(slice16(got, from, to), "שלום");

        // `hide-lines` on a whitespace-only line before an astral character:
        // the three-byte prefix `"// "` is three UTF-16 units, not three bytes
        // of the old text (which land inside the emoji).
        let text = " \n😀 שלום";
        let answer = value(commandedit_request(
            &json!({ "text": text, "op": "hide-lines", "from": 0, "to": 0 }).to_string(),
        ));
        let sel = answer["select"].as_array().unwrap();
        assert_eq!(sel[0].as_u64().unwrap(), 3);
        assert_eq!(sel[1].as_u64().unwrap(), 3);
    }

    #[test]
    fn page_level_commands_see_english_containers() {
        // #486: `containers` is measured in Hebrew names, so an English call
        // naming the same container has to resolve through the pairing first.
        let doc = "#blockquote[hello]";
        let inside = doc.find("hello").unwrap();
        assert_eq!(legal_at(doc, inside, "מעבר_עמוד"), Some("illegalPageLevel"));
        assert_eq!(legal_at(doc, inside, "מקטע_עמוד"), Some("illegalPageLevel"));
        let outside = doc.len();
        assert_eq!(legal_at(doc, outside, "מעבר_עמוד"), None);

        // A transparent English alias is still outside a container.
        let doc = "#bold[hello]";
        let inside = doc.find("hello").unwrap();
        assert_eq!(legal_at(doc, inside, "מעבר_עמוד"), None);
    }

    #[test]
    fn a_selection_that_is_exactly_a_command_names_it() {
        // entitySelect selects the whole command; entity-at, unwrap and remove
        // were asked with a range equal to the node and answered null.
        let text = "לפני #הדגשה[מילה בתוך תג] אחרי.";
        let from = u16p(text, text.find("#הדגשה").unwrap());
        let to = from
            + "#הדגשה[מילה בתוך תג]"
                .chars()
                .map(char::len_utf16)
                .sum::<usize>();
        let at = value(commandedit_request(
            &json!({"text": text, "op": "entity-at", "from": from, "to": to}).to_string(),
        ));
        assert_eq!(at["node"]["name"], "הדגשה", "{at}");
        assert_eq!(at["node"]["from"], from, "{at}");
        assert_eq!(at["node"]["to"], to, "{at}");

        let unwrap = value(commandedit_request(
            &json!({"text": text, "op": "unwrap", "from": from, "to": to}).to_string(),
        ));
        assert_eq!(
            unwrap["edit"]["text"], "לפני מילה בתוך תג אחרי.",
            "{unwrap}"
        );

        let remove = value(commandedit_request(
            &json!({"text": text, "op": "remove", "from": from, "to": to}).to_string(),
        ));
        assert_eq!(remove["edit"]["text"], "לפני  אחרי.", "{remove}");
    }

    fn noteflow(text: &str, body: Value) -> Value {
        let mut req = json!({"text": text});
        if let (Some(dst), Some(src)) = (req.as_object_mut(), body.as_object()) {
            for (k, v) in src {
                dst.insert(k.clone(), v.clone());
            }
        }
        value(noteflow_request(&req.to_string()))
    }

    #[test]
    fn noteflow_defers_pairs_and_recalls_them_without_losing_a_word() {
        // The plain inline note is exiled to a named marker and a body at the
        // foot, and brought back inline as the same document.
        let inline = "ראש#הערה[הביאור] סוף.\n";
        let pos = u16p(inline, inline.find("הביאור").unwrap());
        let out = noteflow(inline, json!({"op": "defer", "pos": pos}));
        assert_eq!(out["edit"]["moved"], true, "{out}");
        let deferred = out["edit"]["text"].as_str().unwrap();
        assert!(deferred.contains(r#"#הערה_בשם("1")"#), "{deferred}");
        assert!(deferred.contains(r#"#גוף_הערה("1")[הביאור]"#), "{deferred}");
        let back = noteflow(
            deferred,
            json!({"op": "inline", "pos": u16p(deferred, deferred.find("#הערה_בשם").unwrap())}),
        );
        assert_eq!(back["edit"]["text"].as_str().unwrap(), inline, "{back}");

        // The layout and its arguments ride along verbatim, in both languages.
        for doc in [
            "ראש#מדור_בדרגה(2)[הביאור] סוף.\n",
            "ראש#הערתסיום(זרם: \"מקורות\")[הביאור] סוף.\n",
            "ראש#הערה[עיין רש\"י שם] סוף.\n",
        ] {
            let at = u16p(doc, doc.find("הביאור").or_else(|| doc.find("רש")).unwrap());
            let out = noteflow(doc, json!({"op": "defer", "pos": at}));
            let text = out["edit"]["text"].as_str().unwrap();
            let back = noteflow(
                text,
                json!({"op": "inline", "pos": u16p(text, text.find("#הערה_בשם").unwrap())}),
            );
            assert_eq!(back["edit"]["text"].as_str().unwrap(), doc, "{back}");
        }
    }

    #[test]
    fn noteflow_defer_starts_a_note_on_plain_prose_in_both_languages() {
        let doc = "ראש voalohany.";
        let out = noteflow(doc, json!({"op": "defer", "pos": 3, "lang": "he"}));
        assert_eq!(out["edit"]["moved"], false, "{out}");
        let text = out["edit"]["text"].as_str().unwrap();
        assert!(text.contains(r#"#הערה_בשם("1")"#), "{text}");
        assert!(text.contains(r#"#גוף_הערה("1")[]"#), "{text}");
        let caret = out["edit"]["caret"].as_u64().unwrap() as usize;
        let utf16: Vec<u16> = text.encode_utf16().collect();
        let inside = String::from_utf16(&utf16[..caret]).unwrap();
        assert!(inside.ends_with('['), "{text} at {caret}");

        // The English document gets English commands and the `kind:` argument.
        let en = "Opening middle.";
        let out = noteflow(en, json!({"op": "defer", "pos": 8, "lang": "en"}));
        let text = out["edit"]["text"].as_str().unwrap();
        assert!(text.contains("#note_named("), "{text}");
        assert!(text.contains("#note_body("), "{text}");
        assert!(
            !text.chars().any(|c| ('\u{0590}'..='\u{05ff}').contains(&c)),
            "{text}"
        );

        // A named layout carries on the marker.
        let out = noteflow(
            "ראש",
            json!({"op": "defer", "pos": 3, "kind": "endnote", "lang": "en"}),
        );
        assert!(
            out["edit"]["text"]
                .as_str()
                .unwrap()
                .contains("kind: endnote"),
            "{out}"
        );
    }

    #[test]
    fn noteflow_create_body_fills_a_dangling_marker_and_neighbours_keep_order() {
        let doc = r#"פתיחה#הערה_בשם("א") סוף."#;
        let out = noteflow(doc, json!({"op": "create-body", "name": "א"}));
        let text = out["edit"]["text"].as_str().unwrap();
        assert!(text.contains(r#"#גוף_הערה("א")[]"#), "{text}");
        let caret = out["edit"]["caret"].as_u64().unwrap() as usize;
        let utf16: Vec<u16> = text.encode_utf16().collect();
        let at = String::from_utf16(&utf16[..caret + 1]).unwrap();
        assert!(at.ends_with("[]"), "{text} at {caret}");

        // A note added earlier in the text is filed above the existing body;
        // one added later goes last.
        let doc = "סוף המשפט#הערה_בשם(\"1\")\n\n#גוף_הערה(\"1\")[אחרונה]\n";
        let out = noteflow(doc, json!({"op": "defer", "pos": 3, "lang": "he"}));
        let text = out["edit"]["text"].as_str().unwrap();
        assert!(
            text.find(r#"#גוף_הערה("2")"#).unwrap() < text.find(r#"#גוף_הערה("1")"#).unwrap(),
            "{text}"
        );
        let doc = "ראש#הערה_בשם(\"1\") ואז סוף.\n\n#גוף_הערה(\"1\")[ראשונה]\n";
        let pos = u16p(doc, doc.find(" סוף").unwrap());
        let out = noteflow(doc, json!({"op": "defer", "pos": pos, "lang": "he"}));
        let text = out["edit"]["text"].as_str().unwrap();
        assert!(
            text.find(r#"#גוף_הערה("1")"#).unwrap() < text.find(r#"#גוף_הערה("2")"#).unwrap(),
            "{text}"
        );
    }

    #[test]
    fn noteflow_defer_all_moves_each_top_level_note_once_and_keeps_layouts() {
        let doc = "א#הערה[ראשונה] ב#הערה[שנייה] ג#מדור_א[שלישית] ד.\n";
        let out = noteflow(doc, json!({"op": "defer-all"}));
        assert_eq!(out["edit"]["moved"], 3, "{out}");
        let text = out["edit"]["text"].as_str().unwrap();
        for expected in [
            r#"#הערה_בשם("1")"#,
            r#"#הערה_בשם("2")"#,
            r#"#הערה_בשם("3", סוג: מדור_א)"#,
            r#"#גוף_הערה("1")[ראשונה]"#,
            r#"#גוף_הערה("2")[שנייה]"#,
            r#"#גוף_הערה("3")[שלישית]"#,
        ] {
            assert!(text.contains(expected), "{expected} missing from {text}");
        }
        assert!(!text.contains("#הערה[ראשונה]"), "{text}");

        // A note inside a note travels with its parent and is not hoisted.
        let nested = "א#הערה[חיצונית #הערה[פנימית]] ב.\n";
        let out = noteflow(nested, json!({"op": "defer-all"}));
        assert_eq!(out["edit"]["moved"], 1, "{out}");
        let text = out["edit"]["text"].as_str().unwrap();
        assert!(text.contains("#הערה[פנימית]"), "{text}");
        assert!(!text.contains(r#"#הערה_בשם("2")"#), "{text}");

        // A commented-out note is prose and stays where it is.
        let comment = "// #הערה[מוסתרת]\nא#הערה[אמיתית] ב.\n";
        let out = noteflow(comment, json!({"op": "defer-all"}));
        assert_eq!(out["edit"]["moved"], 1, "{out}");
        assert!(
            out["edit"]["text"]
                .as_str()
                .unwrap()
                .contains("// #הערה[מוסתרת]"),
            "{out}"
        );

        // Nothing inline is no edit.
        let out = noteflow("סתם טקסט בלי הערות.\n", json!({"op": "defer-all"}));
        assert_eq!(out["edit"], Value::Null, "{out}");
    }

    #[test]
    fn noteflow_defer_all_does_not_reuse_an_existing_name() {
        let doc = "א#הערה[חדשה] ב#הערה_בשם(\"1\")\n#גוף_הערה(\"1\")[קיימת]\n";
        let out = noteflow(doc, json!({"op": "defer-all"}));
        let text = out["edit"]["text"].as_str().unwrap();
        assert!(text.contains(r#"#גוף_הערה("2")"#), "{text}");
    }

    #[test]
    fn noteflow_inline_all_recalls_what_it_can_and_leaves_the_rest() {
        // A layout comes back as itself.
        let t = "א#הערה_בשם(\"1\", סוג: הערתסיום)\n\n#גוף_הערה(\"1\")[בסוף]\n";
        let out = noteflow(t, json!({"op": "inline", "all": true}));
        assert_eq!(out["edit"]["moved"], 1, "{out}");
        assert!(
            out["edit"]["text"]
                .as_str()
                .unwrap()
                .contains("#הערתסיום[בסוף]"),
            "{out}"
        );

        // Two markers for one name are left alone; a dangling marker is left.
        let shared = "א#הערה_בשם(\"1\") ב#הערה_בשם(\"1\")\n\n#גוף_הערה(\"1\")[אחת]\n";
        let out = noteflow(shared, json!({"op": "inline", "all": true}));
        assert_eq!(out["edit"]["moved"], 0, "{out}");
        assert_eq!(out["edit"]["text"].as_str().unwrap(), shared, "{out}");

        let half = "א#הערה_בשם(\"1\") ב#הערה_בשם(\"2\")\n\n#גוף_הערה(\"2\")[שנייה]\n";
        let out = noteflow(half, json!({"op": "inline", "all": true}));
        assert_eq!(out["edit"]["moved"], 1, "{out}");
        let text = out["edit"]["text"].as_str().unwrap();
        assert!(text.contains(r#"#הערה_בשם("1")"#), "{text}");
        assert!(text.contains("#הערה[שנייה]"), "{text}");

        // English pairs inline in English.
        let en = "a#note_named(\"1\")\n\n#note_body(\"1\")[see Rashi]\n";
        let out = noteflow(en, json!({"op": "inline", "all": true}));
        assert!(
            out["edit"]["text"]
                .as_str()
                .unwrap()
                .contains("#fnote[see Rashi]"),
            "{out}"
        );

        // Nothing deferred moves nothing.
        let out = noteflow(
            "טקסט בלי הערות כלל.\n",
            json!({"op": "inline", "all": true}),
        );
        assert_eq!(out["edit"]["moved"], 0, "{out}");
    }

    #[test]
    fn noteflow_single_inline_declines_a_shared_name_or_a_missing_body() {
        let shared = "א#הערה_בשם(\"1\") ב#הערה_בשם(\"1\")\n#גוף_הערה(\"1\")[הביאור]";
        let out = noteflow(
            shared,
            json!({"op": "inline", "pos": u16p(shared, shared.find("בשם").unwrap())}),
        );
        assert_eq!(out["edit"], Value::Null, "{out}");
        let dangling = "#הערה_בשם(\"1\")";
        let out = noteflow(dangling, json!({"op": "inline", "pos": 5}));
        assert_eq!(out["edit"], Value::Null, "{out}");
    }

    #[test]
    fn noteflow_code_mode_keeps_a_bare_marker_bare() {
        let inline = "#רשימה(\n  פריט[ראשון],הערה[הגוף],\n  פריט[שני],\n)\n";
        let deferred =
            "#רשימה(\n  פריט[ראשון],הערה_בשם(\"1\"),\n  פריט[שני],\n)\n\n#גוף_הערה(\"1\")[הגוף]\n";
        let out = noteflow(inline, json!({"op": "defer-all"}));
        assert_eq!(out["edit"]["text"].as_str().unwrap(), deferred, "{out}");
        let out = noteflow(deferred, json!({"op": "inline", "all": true}));
        assert_eq!(out["edit"]["text"].as_str().unwrap(), inline, "{out}");
        let pos = u16p(inline, inline.find("הגוף").unwrap());
        let out = noteflow(inline, json!({"op": "defer", "pos": pos}));
        assert_eq!(out["edit"]["text"].as_str().unwrap(), deferred, "{out}");
    }

    #[test]
    fn noteflow_grouped_filing_keeps_apparatus_blocks_together() {
        // Two apparatuses: a footnote, an endnote, then a footnote again. With
        // grouping on the new footnote's body follows the existing footnote's
        // block instead of falling before the endnote in reading order.
        let doc = "א#הערה_בשם(\"1\") ב#הערתסיום_בשם(\"2\") ג#הערה_בשם(\"3\")\n\n#גוף_הערה(\"1\")[א]\n#גוף_הערתסיום(\"2\")[ב]\n";
        let out = noteflow(
            doc,
            json!({"op": "create-body", "name": "3", "grouped": true}),
        );
        let text = out["edit"]["text"].as_str().unwrap();
        let one = text.find(r#"#גוף_הערה("1")"#).unwrap();
        let three = text.find(r#"#גוף_הערה("3")"#).unwrap();
        let two = text.find(r#"#גוף_הערתסיום("2")"#).unwrap();
        assert!(one < three && three < two, "{text}");
    }
}
