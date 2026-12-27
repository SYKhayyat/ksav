//! Reading a Word document in (#442).
//!
//! This was `app/src/docx.ts`: the zip reader, the XML reader and the walk over
//! `word/document.xml` that turns a `.docx` into Ksav markup. The view asked the
//! engine's `format` service for every other dialect — Org, Markdown, plain text,
//! both ways — and answered Word itself, because the zip and XML reader had not
//! moved yet. It has moved: `format` with `from: "docx"` now reads the file here,
//! and the view's copy is deleted.
//!
//! A `.docx` is a zip of XML. `word/document.xml` holds the body, and its shape
//! is dull and regular: `w:p` paragraphs of `w:r` runs of `w:t` text, with
//! properties in `w:pPr` and `w:rPr`. Reading the part of it that is actually in
//! a bochur's file — headings, bold, italic, lists, tables, footnotes,
//! alignment — is a few hundred lines and no new dependency.
//!
//! # What is deliberately not attempted
//!
//! Images (they would need to travel onto the assets channel and be renamed),
//! styles as styles rather than as their effects, and anything Word calls a
//! "field". The `dropped` list says what did not come across, in the tokens the
//! import report translates (`app/src/fileui.ts::DROPPED_KEYS`).
//!
//! # The bytes arrive base64
//!
//! The `format` service is JSON and text (`docformat.rs`): the request's `text`
//! field carries the file's bytes in base64 for `from: "docx"`, and the answer is
//! the usual `{body, text, dir, dropped}`. Nothing here touches the disk — the
//! wasm build reads a Word file the same way the server does.
//!
//! # Hostile archives are refused, not trusted
//!
//! A `.docx` is the input in this product that arrives from strangers, so every
//! offset read is checked, the decompressor is counted as it produces bytes, and
//! the XML reader has a depth and an element cap. A corrupt or lying archive is
//! an `Err` with a sentence, never a panic (the wasm module poisons on panic) and
//! never an allocation the input chose.

use std::collections::{HashMap, HashSet};
use std::io::Read;

use crate::escape;

/// What reading a Word document gives back: the Ksav body and the gaps the
/// import report names.
#[derive(Debug)]
pub struct Imported {
    /// The document as Ksav markup, ending in a newline.
    pub body: String,
    /// What was in the file and did not come across, in the tokens
    /// `app/src/fileui.ts` translates for the writer.
    pub dropped: Vec<String>,
}

// ---------------------------------------------------------------- ceilings

const MB: usize = 1024 * 1024;

/// Bytes one entry may decompress to, and bytes the entries read may add up to.
///
/// WordprocessingML is verbose — every run carries its `w:rPr` — and a long
/// sefer with tables measured at roughly 1:400 against the text's own size, so
/// 48 MB per entry leaves room for the largest sefer a writer would import and
/// 128 MB across the five entries the reader opens. The same numbers the view's
/// `DOCX_CEILING` carried; they moved here with the reader.
pub(crate) const ENTRY_CEILING: usize = 48 * MB;
pub(crate) const TOTAL_CEILING: usize = 128 * MB;

/// What one unzip may allocate.
#[derive(Clone, Copy)]
pub(crate) struct Ceiling {
    /// Bytes for a single entry.
    pub(crate) entry: usize,
    /// Bytes across the entries read, so many entries cannot add up to a bomb.
    pub(crate) total: usize,
}

const DOCX_CEILING: Ceiling = Ceiling {
    entry: ENTRY_CEILING,
    total: TOTAL_CEILING,
};

/// Bytes as a writer would say them — `1.4 MB`, not `1468006`.
fn show(bytes: usize) -> String {
    if bytes >= MB {
        format!("{:.1} MB", bytes as f64 / MB as f64)
    } else if bytes >= 1024 {
        format!("{} KB", (bytes as f64 / 1024.0).round() as usize)
    } else {
        format!("{bytes} bytes")
    }
}

/// A refusal a writer can read, in the voice of the thing that was refused.
fn too_big(what: &str, bytes: usize, limit: usize) -> String {
    format!(
        "{what} would decompress to {}, more than the {} this application will read",
        show(bytes),
        show(limit)
    )
}

// ---------------------------------------------------------------- the zip

const EOCD_SIG: u32 = 0x0605_4b50;
const CDIR_SIG: u32 = 0x0201_4b50;

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    bytes
        .get(at..at.checked_add(2)?)
        .map(|s| u16::from_le_bytes([s[0], s[1]]))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    bytes
        .get(at..at.checked_add(4)?)
        .map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

/// Raw-deflate bytes, bounded by `limit`.
///
/// The counter is checked as chunks arrive: reading the stream to completion and
/// then measuring what it produced would allocate exactly the memory this exists
/// to prevent. `what` names the entry in the sentence, because "a file would
/// decompress to 3.9 GB" tells a writer nothing about which file in the archive
/// it was.
fn inflate_bounded(raw: &[u8], limit: usize, what: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut decoder = flate2::read::DeflateDecoder::new(raw);
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = decoder
            .read(&mut buf)
            .map_err(|e| format!("{what} is not deflate this reader can read: {e}"))?;
        if n == 0 {
            break;
        }
        out.extend_from_slice(&buf[..n]);
        if out.len() > limit {
            return Err(too_big(what, out.len(), limit));
        }
    }
    Ok(out)
}

/// The entries of a zip by name, reading only those `only` names and inflating
/// nothing else.
///
/// A hand-rolled reader rather than a crate, because the format's central
/// directory is a hundred lines and the only decompression needed is raw
/// deflate, which `flate2` already is to this crate. The end-of-central-directory
/// record is found by scanning backwards for its signature, because a comment of
/// up to 64 KB may follow it.
fn unzip(
    bytes: &[u8],
    only: Option<&[&str]>,
    limits: Ceiling,
) -> Result<HashMap<String, Vec<u8>>, String> {
    if bytes.len() < 22 {
        return Err("not a zip file".into());
    }
    let stop = bytes.len().saturating_sub(22 + 65536);
    let mut eocd = None;
    let mut i = bytes.len() - 22;
    loop {
        if u32_at(bytes, i) == Some(EOCD_SIG) {
            eocd = Some(i);
            break;
        }
        if i == 0 || i <= stop {
            break;
        }
        i -= 1;
    }
    let Some(eocd) = eocd else {
        return Err("not a zip file".into());
    };
    let truncated = || "the archive is truncated".to_string();
    let count = u16_at(bytes, eocd + 10).ok_or_else(truncated)? as usize;
    let mut at = u32_at(bytes, eocd + 16).ok_or_else(truncated)? as usize;

    let mut out: HashMap<String, Vec<u8>> = HashMap::new();
    let mut total = 0usize;
    for _ in 0..count {
        // The central entry is 46 bytes before its name; an offset that cannot
        // even hold one is the end of the directory, not a read to attempt.
        if at.checked_add(46).is_none_or(|end| end > bytes.len()) {
            break;
        }
        if u32_at(bytes, at) != Some(CDIR_SIG) {
            break;
        }
        let method = u16_at(bytes, at + 10).ok_or_else(truncated)?;
        let compressed = u32_at(bytes, at + 20).ok_or_else(truncated)? as usize;
        let declared = u32_at(bytes, at + 24).ok_or_else(truncated)? as usize;
        let name_len = u16_at(bytes, at + 28).ok_or_else(truncated)? as usize;
        let extra_len = u16_at(bytes, at + 30).ok_or_else(truncated)? as usize;
        let comment_len = u16_at(bytes, at + 32).ok_or_else(truncated)? as usize;
        let local_at = u32_at(bytes, at + 42).ok_or_else(truncated)? as usize;
        let name_start = at.checked_add(46).ok_or_else(truncated)?;
        let name_end = name_start.checked_add(name_len).ok_or_else(truncated)?;
        let name_bytes = bytes.get(name_start..name_end).ok_or_else(truncated)?;
        let name = String::from_utf8_lossy(name_bytes).into_owned();
        at = name_end
            .checked_add(extra_len)
            .and_then(|v| v.checked_add(comment_len))
            .ok_or_else(truncated)?;

        // Never inflated, never read: a bomb filed where the importer never
        // looks is not the importer's problem.
        if !only.is_none_or(|wanted| wanted.contains(&name.as_str())) {
            continue;
        }

        // The local header repeats the name and extra field, and its *own*
        // lengths are the ones that count: Word writes a different extra field
        // there.
        if local_at.checked_add(30).is_none_or(|end| end > bytes.len()) {
            return Err(truncated());
        }
        let local_name_len = u16_at(bytes, local_at + 26).ok_or_else(truncated)? as usize;
        let local_extra_len = u16_at(bytes, local_at + 28).ok_or_else(truncated)? as usize;
        let data_at = local_at
            .checked_add(30)
            .and_then(|v| v.checked_add(local_name_len))
            .and_then(|v| v.checked_add(local_extra_len))
            .ok_or_else(truncated)?;

        // The **declared** size is not the control — an archive may lie — but
        // refusing a bomb before inflating it is cheaper and reads better. The
        // control that actually counts is the byte count in `inflate_bounded`.
        if declared > limits.entry {
            return Err(too_big(&format!("“{name}”"), declared, limits.entry));
        }
        let raw = data_at
            .checked_add(compressed)
            .and_then(|end| bytes.get(data_at..end))
            .ok_or_else(truncated)?;
        // Stored entries are already in memory, so their size is a fact rather
        // than a promise; deflated ones are counted as they arrive.
        let entry = match method {
            0 => raw.to_vec(),
            8 => inflate_bounded(raw, limits.entry, &format!("“{name}”"))?,
            other => {
                return Err(format!(
                    "“{name}” is compressed in a way this reader does not know (method {other})"
                ))
            }
        };
        total = total.saturating_add(entry.len());
        if total > limits.total {
            return Err(format!(
                "{} across its entries",
                too_big("the archive", total, limits.total)
            ));
        }
        out.insert(name, entry);
    }
    Ok(out)
}

// ---------------------------------------------------------------- the XML

/// A minimal XML tree.
///
/// `DOMParser`-equivalent machinery would be a dependency for a dialect that is
/// exceptionally well-behaved XML — no DTDs, no entities beyond the five, no
/// processing instructions past the declaration. WordprocessingML is generated,
/// not written, and the case below is the only shape that reaches it.
#[derive(Debug, Clone)]
pub(crate) enum Child {
    Node(Node),
    Text(String),
}

/// One element: its tag, its attributes in the order they were written, and its
/// children.
#[derive(Debug, Clone)]
pub(crate) struct Node {
    pub(crate) tag: String,
    pub(crate) attrs: Vec<(String, String)>,
    pub(crate) children: Vec<Child>,
}

impl Node {
    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }
}

/// How deep the element tree may go, and how many elements it may hold.
///
/// Hostile input: a few megabytes of `<a><a><a>…` would be millions of nodes and
/// a recursive walker would run out of stack. Real WordprocessingML nests a
/// dozen deep; a document past either cap is refused with a sentence, not
/// guessed at.
const MAX_XML_DEPTH: usize = 1024;
const MAX_XML_NODES: usize = 2_000_000;

/// A minimal XML tree, rooted in a synthetic `#root` element.
pub(crate) fn parse_xml(src: &str) -> Result<Node, String> {
    let mut root = Node {
        tag: "#root".into(),
        attrs: Vec::new(),
        children: Vec::new(),
    };
    // The open elements, innermost last; a node joins its parent's children when
    // it closes (or when the document ends), which reproduces the JavaScript
    // reader this replaced — including what it did with one stray `</w:x>`.
    let mut stack: Vec<Node> = Vec::new();
    let mut count = 1usize;
    let mut i = 0usize;
    loop {
        let lt = match src[i..].find('<') {
            Some(rel) => i + rel,
            None => {
                let tail = &src[i..];
                if !tail.is_empty() {
                    push_text(&mut stack, &mut root, decode_entities(tail));
                }
                break;
            }
        };
        if lt > i {
            push_text(&mut stack, &mut root, decode_entities(&src[i..lt]));
        }
        let rest = &src[lt..];
        if let Some(end) = rest.strip_prefix("<?").and_then(|a| a.find("?>")) {
            i = lt + 2 + end + 2;
            continue;
        }
        if let Some(end) = rest.strip_prefix("<!--").and_then(|a| a.find("-->")) {
            i = lt + 4 + end + 3;
            continue;
        }
        if let Some((after, end)) = rest
            .strip_prefix("<![CDATA[")
            .and_then(|a| a.find("]]>").map(|end| (a, end)))
        {
            push_text(&mut stack, &mut root, after[..end].to_string());
            i = lt + 9 + end + 3;
            continue;
        }
        match parse_tag(rest) {
            Some((
                Tag::Open {
                    name,
                    attrs,
                    self_closing,
                },
                consumed,
            )) => {
                count += 1;
                if count > MAX_XML_NODES {
                    return Err(format!(
                        "the document's XML has more than {MAX_XML_NODES} elements"
                    ));
                }
                let node = Node {
                    tag: name,
                    attrs,
                    children: Vec::new(),
                };
                if self_closing {
                    push_node(&mut stack, &mut root, node);
                } else if stack.len() + 1 > MAX_XML_DEPTH {
                    return Err(format!(
                        "the document's XML nests deeper than {MAX_XML_DEPTH} levels"
                    ));
                } else {
                    stack.push(node);
                }
                i = lt + consumed;
                continue;
            }
            Some((Tag::Close(name), consumed)) => {
                // Unwinding to the matching open rather than popping blindly
                // keeps one stray `</w:x>` from reparenting the rest of the
                // document.
                if let Some(at) = stack.iter().rposition(|n| n.tag == name) {
                    while stack.len() > at {
                        let closed = stack.pop().expect("the stack was found non-empty");
                        push_node(&mut stack, &mut root, closed);
                    }
                }
                i = lt + consumed;
                continue;
            }
            None => {
                // Not a construct this reader knows: the `<` is text.
                push_text(&mut stack, &mut root, "<".to_string());
                i = lt + 1;
                continue;
            }
        }
    }
    while let Some(closed) = stack.pop() {
        push_node(&mut stack, &mut root, closed);
    }
    Ok(root)
}

fn push_text(stack: &mut [Node], root: &mut Node, text: String) {
    match stack.last_mut() {
        Some(node) => node.children.push(Child::Text(text)),
        None => root.children.push(Child::Text(text)),
    }
}

fn push_node(stack: &mut [Node], root: &mut Node, node: Node) {
    match stack.last_mut() {
        Some(parent) => parent.children.push(Child::Node(node)),
        None => root.children.push(Child::Node(node)),
    }
}

enum Tag {
    Open {
        name: String,
        attrs: Vec<(String, String)>,
        self_closing: bool,
    },
    Close(String),
}

fn is_name_start(c: char) -> bool {
    c.is_ascii_alphabetic() || c == '_'
}

fn is_name_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | ':' | '.' | '-')
}

fn is_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r')
}

/// Read one tag at `s` (which starts with `<`), and how many bytes it took.
fn parse_tag(s: &str) -> Option<(Tag, usize)> {
    let b = s.as_bytes();
    if b.first() != Some(&b'<') {
        return None;
    }
    let mut at = 1usize;
    let closing = b.get(at) == Some(&b'/');
    if closing {
        at += 1;
    }
    let (name, next) = read_name(s, at, true)?;
    at = next;
    if closing {
        while at < b.len() && is_space(b[at] as char) {
            at += 1;
        }
        if b.get(at) == Some(&b'>') {
            return Some((Tag::Close(name), at + 1));
        }
        return None;
    }
    let mut attrs = Vec::new();
    loop {
        let mut spaced = false;
        while at < b.len() && is_space(b[at] as char) {
            at += 1;
            spaced = true;
        }
        if b.get(at) == Some(&b'>') {
            return Some((
                Tag::Open {
                    name,
                    attrs,
                    self_closing: false,
                },
                at + 1,
            ));
        }
        if b.get(at) == Some(&b'/') && b.get(at + 1) == Some(&b'>') {
            return Some((
                Tag::Open {
                    name,
                    attrs,
                    self_closing: true,
                },
                at + 2,
            ));
        }
        if !spaced {
            return None;
        }
        let (key, next) = read_name(s, at, false)?;
        at = next;
        while at < b.len() && is_space(b[at] as char) {
            at += 1;
        }
        if b.get(at) != Some(&b'=') {
            return None;
        }
        at += 1;
        while at < b.len() && is_space(b[at] as char) {
            at += 1;
        }
        let quote = match b.get(at) {
            Some(&b'"') => b'"',
            Some(&b'\'') => b'\'',
            _ => return None,
        };
        at += 1;
        let value_start = at;
        while at < b.len() && b[at] != quote {
            at += 1;
        }
        if b.get(at) != Some(&quote) {
            return None;
        }
        let value = decode_entities(&s[value_start..at]);
        at += 1;
        attrs.push((key, value));
    }
}

/// A name: `[A-Za-z_][\w.:-]*` for a tag, `[\w.:-]+` for an attribute. Returns
/// the name and the byte offset after it.
fn read_name(s: &str, at: usize, tag: bool) -> Option<(String, usize)> {
    let mut it = s[at..].char_indices();
    let (_, first) = it.next()?;
    if tag {
        if !is_name_start(first) {
            return None;
        }
    } else if !is_name_char(first) {
        return None;
    }
    let mut len = first.len_utf8();
    for (rel, c) in it {
        if !is_name_char(c) {
            break;
        }
        len = rel + c.len_utf8();
    }
    let end = at + len;
    Some((s[at..end].to_string(), end))
}

/// The five XML entities and the numeric ones, decoded once.
fn decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let semi = rest[1..].find(';').map(|i| i + 1);
        let mut decoded = false;
        if let Some(semi) = semi {
            let name = &rest[1..semi];
            let simple = match name {
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "amp" => Some('&'),
                _ => None,
            };
            if let Some(c) = simple {
                out.push(c);
                decoded = true;
            } else if let Some(num) = name.strip_prefix('#') {
                let code = match num.strip_prefix('x').or_else(|| num.strip_prefix('X')) {
                    Some(hex) if !hex.is_empty() && hex.chars().all(|c| c.is_ascii_hexdigit()) => {
                        u32::from_str_radix(hex, 16).ok()
                    }
                    Some(_) => None,
                    None if !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()) => {
                        num.parse::<u32>().ok()
                    }
                    None => None,
                };
                if let Some(c) = code.and_then(char::from_u32) {
                    out.push(c);
                    decoded = true;
                }
            }
            if decoded {
                rest = &rest[semi + 1..];
            }
        }
        if !decoded {
            out.push('&');
            rest = &rest[1..];
        }
    }
    out.push_str(rest);
    out
}

/// Direct children with this tag.
fn kids<'a>(node: &'a Node, tag: &str) -> Vec<&'a Node> {
    node.children
        .iter()
        .filter_map(|c| match c {
            Child::Node(n) if n.tag == tag => Some(n),
            _ => None,
        })
        .collect()
}

/// The first descendant with this tag, at any depth.
fn find<'a>(node: &'a Node, tag: &str) -> Option<&'a Node> {
    for c in &node.children {
        if let Child::Node(n) = c {
            if n.tag == tag {
                return Some(n);
            }
            if let Some(deeper) = find(n, tag) {
                return Some(deeper);
            }
        }
    }
    None
}

/// Every descendant with this tag, in document order.
fn find_all<'a>(node: &'a Node, tag: &str) -> Vec<&'a Node> {
    let mut out = Vec::new();
    for c in &node.children {
        if let Child::Node(n) = c {
            if n.tag == tag {
                out.push(n);
            }
            out.extend(find_all(n, tag));
        }
    }
    out
}

/// The `w:val` of a property element, or `None` when the element is absent (an
/// element with no `w:val` is the empty string, as the JavaScript reader read
/// it).
fn val(node: Option<&Node>) -> Option<String> {
    node.map(|n| n.attr("w:val").unwrap_or("").to_string())
}

// ---------------------------------------------------------------- styles

/// One entry of `word/styles.xml`.
///
/// Word names a heading by the style's *name* (`heading 1`) and its id is the
/// writer's Word's: a German Word writes `berschrift1`, and a house style
/// `Chapter` inherits `Heading1` through `basedOn`. The importer matched the raw
/// id against `heading1`…`heading6`, so every heading in such a file came in as
/// body text (#420).
#[derive(Clone)]
struct StyleDef {
    name: String,
    based_on: Option<String>,
    outline_lvl: Option<String>,
    r_pr: Option<Node>,
}

type Styles = HashMap<String, StyleDef>;

/// `word/styles.xml`, by `w:styleId`.
fn parse_styles(xml: &str) -> Result<Styles, String> {
    let mut out = Styles::new();
    if xml.is_empty() {
        return Ok(out);
    }
    let root = parse_xml(xml)?;
    for st in find_all(&root, "w:style") {
        let id = st.attr("w:styleId").unwrap_or("");
        if id.is_empty() {
            continue;
        }
        let p_pr = kids(st, "w:pPr").into_iter().next();
        let outline = p_pr.and_then(|p| val(kids(p, "w:outlineLvl").into_iter().next()));
        out.insert(
            id.to_string(),
            StyleDef {
                name: val(kids(st, "w:name").into_iter().next()).unwrap_or_default(),
                based_on: val(kids(st, "w:basedOn").into_iter().next()),
                outline_lvl: outline,
                r_pr: kids(st, "w:rPr").into_iter().next().cloned(),
            },
        );
    }
    Ok(out)
}

/// `heading N` as a style's own name spells it, in any case, at any depth.
fn heading_named(name: &str) -> Option<u32> {
    let lower = name.trim().to_lowercase();
    let rest = lower.strip_prefix("heading")?.trim_start();
    if rest.is_empty() || !rest.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    rest.parse::<u32>().ok().filter(|n| *n >= 1)
}

/// The heading level a paragraph style means, or `None`.
///
/// Walks the style's own `basedOn` chain: the name `heading N` first, then a
/// `w:outlineLvl` (0-based, and 9 is Word's "body text"), then the id as a
/// fallback for a document that came with no styles part.
fn heading_level_of(style_id: &str, styles: &Styles) -> Option<u32> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut id = Some(style_id.to_string());
    while let Some(cur) = id {
        if cur.is_empty() || !seen.insert(cur.clone()) {
            break;
        }
        let Some(st) = styles.get(&cur) else {
            break;
        };
        if let Some(level) = heading_named(&st.name) {
            return Some(level);
        }
        let outline = st
            .outline_lvl
            .as_deref()
            .filter(|ol| !ol.is_empty() && ol.chars().all(|c| c.is_ascii_digit()));
        if let Some(ol) = outline {
            let n: u32 = ol.parse().unwrap_or(u32::MAX);
            // 9 is Word's "body text"; every other outline level is a heading.
            if n != 9 && n != u32::MAX {
                return Some(n + 1);
            }
            if n == 9 {
                break;
            }
        }
        id = st.based_on.clone();
    }
    let key: String = style_id
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect::<String>()
        .to_lowercase();
    let rest = key.strip_prefix("heading")?;
    if rest.is_empty() || !rest.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    rest.parse::<u32>().ok().filter(|n| *n >= 1)
}

/// Is a `w:val` of a toggle property on? `off` is off as truly as `0` is.
///
/// ST_OnOff is true/false/on/off/1/0 (ECMA-376 §22.9.2.7); `none` belongs to
/// `w:u`'s underline enum and means the same thing there (#422). An absent
/// `w:val` is on, which is what `<w:b/>` means.
fn on_value(v: Option<&str>) -> bool {
    !matches!(v, Some("0" | "false" | "off" | "none"))
}

/// The style a run's `w:rStyle` names, walked up its `basedOn` chain.
fn style_chain<'a>(r_pr: Option<&Node>, styles: &'a Styles) -> Vec<&'a StyleDef> {
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut id = r_pr.and_then(|r| val(kids(r, "w:rStyle").into_iter().next()));
    while let Some(cur) = id {
        if cur.is_empty() || !seen.insert(cur.clone()) {
            break;
        }
        let Some(st) = styles.get(&cur) else {
            break;
        };
        out.push(st);
        id = st.based_on.clone();
    }
    out
}

/// A toggle property of a run: its own `w:rPr` if it says anything at all,
/// otherwise the `w:rStyle` chain's — `Strong` is bold because its style says
/// so, not because the run repeats it (#420).
fn toggle_on(r_pr: Option<&Node>, tag: &str, styles: &Styles) -> bool {
    if let Some(own) = r_pr.and_then(|r| kids(r, tag).into_iter().next()) {
        return on_value(own.attr("w:val"));
    }
    for st in style_chain(r_pr, styles) {
        if let Some(inherited) = st
            .r_pr
            .as_ref()
            .and_then(|r| kids(r, tag).into_iter().next())
        {
            return on_value(inherited.attr("w:val"));
        }
    }
    false
}

/// A valued run property (`w:vertAlign`) through the same chain.
fn run_value(r_pr: Option<&Node>, tag: &str, styles: &Styles) -> Option<String> {
    if let Some(own) = r_pr.and_then(|r| kids(r, tag).into_iter().next()) {
        return Some(own.attr("w:val").unwrap_or("").to_string());
    }
    for st in style_chain(r_pr, styles) {
        if let Some(inherited) = st
            .r_pr
            .as_ref()
            .and_then(|r| kids(r, tag).into_iter().next())
        {
            return Some(inherited.attr("w:val").unwrap_or("").to_string());
        }
    }
    None
}

// ---------------------------------------------------------------- conversion

/// The two paragraph styles that are the title page, as Org's `#+TITLE` is.
fn title_style(style: &str) -> Option<&'static str> {
    match style {
        "title" => Some("שער"),
        "subtitle" => Some("תת_שער"),
        _ => None,
    }
}

fn flush_text(text: &mut String, parts: &mut Vec<String>) {
    if !text.is_empty() {
        parts.push(escape::content(text));
        text.clear();
    }
}

/// One run's text, wrapped in whatever the run's properties ask for.
fn convert_run(run: &Node, styles: &Styles) -> String {
    let r_pr = kids(run, "w:rPr").into_iter().next();
    // Escaped text and generated commands, kept apart until the end.
    //
    // This built one string and escaped the whole of it, so the `#מעבר_שורה` it
    // had just written was escaped too: what came out was `\#מעבר\_שורה`, which
    // Typst sets as the literal words rather than breaking the line. A `.docx`
    // with a shift-return in it imported as visible markup in the middle of the
    // sentence, and the `.docx` test asserted `.includes("#מעבר_שורה")` and
    // passed, because `\#מעבר_שורה` *contains* that substring.
    let mut parts: Vec<String> = Vec::new();
    let mut text = String::new();
    for child in &run.children {
        let Child::Node(c) = child else { continue };
        match c.tag.as_str() {
            "w:t" => text.push_str(&text_of(c)),
            "w:tab" => text.push(' '),
            // A `w:br` inside a run is a line break that does not start a
            // paragraph. `#מעבר_שורה` is exactly that; a bare "\n" would be a
            // paragraph break in Ksav's source and would silently restructure
            // the document.
            "w:br" => {
                flush_text(&mut text, &mut parts);
                parts.push(
                    match c.attr("w:type") {
                        Some("page") => "\n\n#מעבר_עמוד\n\n",
                        Some("column") => "\n\n#מעבר_טור\n\n",
                        _ => "#מעבר_שורה\n",
                    }
                    .to_string(),
                );
            }
            // A carriage return is Word's other spelling of a line break.
            // Dropped here, it glued the runs on either side of it together.
            "w:cr" => {
                flush_text(&mut text, &mut parts);
                parts.push("#מעבר_שורה\n".to_string());
            }
            // Word stores a hyphen the writer asked not to break, and an
            // optional hyphenation point, as elements rather than as text.
            // `w:noBreakHyphen` names a visible character, so losing it turned
            // `ג־ד` into `גד`; the soft hyphen is invisible but is still the
            // writer's text and travels as the character Word meant.
            "w:noBreakHyphen" => text.push('\u{2011}'),
            "w:softHyphen" => text.push('\u{00ad}'),
            _ => {}
        }
    }
    flush_text(&mut text, &mut parts);
    if parts.is_empty() {
        return String::new();
    }
    let mut out = parts.concat();
    // Innermost first, so the nesting reads the way it was written.
    match run_value(r_pr, "w:vertAlign", styles).as_deref() {
        Some("superscript") => out = format!("#עילי[{out}]"),
        Some("subscript") => out = format!("#תחתי[{out}]"),
        _ => {}
    }
    if toggle_on(r_pr, "w:smallCaps", styles) {
        out = format!("#רברבתי[{out}]");
    }
    if toggle_on(r_pr, "w:strike", styles) {
        out = format!("#קו_חוצה[{out}]");
    }
    if toggle_on(r_pr, "w:u", styles) {
        out = format!("#קו_תחתון[{out}]");
    }
    if toggle_on(r_pr, "w:i", styles) {
        out = format!("#נטוי[{out}]");
    }
    if toggle_on(r_pr, "w:b", styles) {
        out = format!("#הדגשה[{out}]");
    }
    // The highlight the exporter writes is a `w:highlight` name or a `w:shd`
    // fill; neither was read, so a marked word came back unmarked.
    if let Some(hl) = run_value(r_pr, "w:highlight", styles) {
        if !hl.is_empty() && hl != "none" {
            out = match highlight_color(&hl) {
                None => format!("#סימון[{out}]"),
                Some(hex) => format!("#סימון(צבע: rgb(\"#{hex}\"))[{out}]"),
            };
        }
    } else if let Some(fill) = run_fill(r_pr, styles) {
        if !fill.is_empty() && !fill.eq_ignore_ascii_case("auto") {
            out = format!("#סימון(צבע: rgb(\"#{fill}\"))[{out}]");
        }
    }
    out
}

/// The RGB hex Word's named highlights stand for, or `None` for a plain
/// yellow highlight, which is `#סימון`'s own default.
fn highlight_color(name: &str) -> Option<&'static str> {
    match name {
        "yellow" => None,
        "green" => Some("00FF00"),
        "cyan" => Some("00FFFF"),
        "magenta" => Some("FF00FF"),
        "blue" => Some("0000FF"),
        "red" => Some("FF0000"),
        "darkBlue" => Some("000080"),
        "darkCyan" => Some("008080"),
        "darkGreen" => Some("008000"),
        "darkMagenta" => Some("800080"),
        "darkRed" => Some("800000"),
        "darkYellow" => Some("808000"),
        "darkGray" => Some("808080"),
        "lightGray" => Some("C0C0C0"),
        "black" => Some("000000"),
        "white" => Some("FFFFFF"),
        _ => None,
    }
}

/// A run's shading fill (`w:shd w:fill`), own or inherited.
fn run_fill(r_pr: Option<&Node>, styles: &Styles) -> Option<String> {
    let fill = |r: &Node| {
        kids(r, "w:shd")
            .into_iter()
            .next()
            .and_then(|shd| shd.attr("w:fill"))
            .map(str::to_string)
    };
    if let Some(own) = r_pr.and_then(fill) {
        return Some(own);
    }
    for st in style_chain(r_pr, styles) {
        if let Some(inherited) = st.r_pr.as_ref().and_then(fill) {
            return Some(inherited);
        }
    }
    None
}

/// The text of a `w:t`, taken whole: `xml:space="preserve"` is what makes the
/// spaces of a run significant, and the text is read the same way either way.
fn text_of(node: &Node) -> String {
    let mut out = String::new();
    for c in &node.children {
        if let Child::Text(t) = c {
            out.push_str(t);
        }
    }
    out
}

/// A note's prose by key: `footnote:3` and `endnote:3` live in two id spaces of
/// their own, so one map cannot hold both.
type Notes = HashMap<String, String>;

/// The text of an Office Math (`m:oMath`) expression, as Typst math notation.
///
/// Word stores equations in OMML, under `m:` tags with `m:r` runs and `m:t`
/// text. The reader only visited `w:r`/`w:t`, so a formula in an imported
/// document vanished without even reaching `dropped`. Keep the expression —
/// fractions, scripts and radicals written so they still compile as math — and
/// let the common containers survive as their text.
fn omml_text(node: &Node) -> String {
    let mut out = String::new();
    for child in &node.children {
        let Child::Node(n) = child else { continue };
        match n.tag.as_str() {
            "m:t" => out.push_str(&text_of(n)),
            "m:f" => {
                let num = kids(n, "m:num")
                    .into_iter()
                    .next()
                    .map(omml_text)
                    .unwrap_or_default();
                let den = kids(n, "m:den")
                    .into_iter()
                    .next()
                    .map(omml_text)
                    .unwrap_or_default();
                if den.trim().is_empty() {
                    out.push_str(&num);
                } else {
                    out.push_str(&format!("({})/({})", num.trim(), den.trim()));
                }
            }
            "m:sSup" | "m:sSub" | "m:sSubSup" => {
                let base = kids(n, "m:e")
                    .into_iter()
                    .next()
                    .map(omml_text)
                    .unwrap_or_default();
                out.push_str(&base);
                if let Some(sub) = kids(n, "m:sub").into_iter().next() {
                    out.push_str(&format!("_({})", omml_text(sub).trim()));
                }
                if let Some(sup) = kids(n, "m:sup").into_iter().next() {
                    out.push_str(&format!("^({})", omml_text(sup).trim()));
                }
            }
            "m:rad" => {
                let body = kids(n, "m:e")
                    .into_iter()
                    .next()
                    .map(omml_text)
                    .unwrap_or_default();
                let degree = kids(n, "m:deg")
                    .into_iter()
                    .next()
                    .map(omml_text)
                    .unwrap_or_default();
                if degree.trim().is_empty() {
                    out.push_str(&format!("sqrt({})", body.trim()));
                } else {
                    out.push_str(&format!("root({}, {})", degree.trim(), body.trim()));
                }
            }
            "m:d" => {
                let body = kids(n, "m:e")
                    .into_iter()
                    .map(omml_text)
                    .collect::<Vec<_>>()
                    .join(", ");
                let delim = kids(n, "m:dPr")
                    .into_iter()
                    .next()
                    .and_then(|pr| kids(pr, "m:begChr").into_iter().next())
                    .and_then(|c| c.attr("m:val"))
                    .filter(|c| !c.is_empty())
                    .unwrap_or("(");
                let close = kids(n, "m:dPr")
                    .into_iter()
                    .next()
                    .and_then(|pr| kids(pr, "m:endChr").into_iter().next())
                    .and_then(|c| c.attr("m:val"))
                    .filter(|c| !c.is_empty())
                    .unwrap_or(")");
                out.push_str(&format!("{delim}{}{close}", body.trim()));
            }
            "m:r" | "m:e" | "m:num" | "m:den" | "m:sub" | "m:sup" | "m:deg" => {
                out.push_str(&omml_text(n));
            }
            _ => out.push_str(&omml_text(n)),
        }
    }
    out
}

/// A paragraph's runs, converted and concatenated, footnote markers included.
fn paragraph_text(p: &Node, notes: &Notes, styles: &Styles) -> String {
    let mut out = String::new();
    inline_text(p, notes, styles, &mut out);
    out
}

/// What counts as text inside a paragraph: its runs, and the inline wrappers
/// Word puts around them.
///
/// `w:hyperlink` was the only wrapper read, so a tracked insertion (`w:ins`),
/// a smart tag, a content control, a move-to or a bidi override held its runs
/// where nothing looked — and the words inside them disappeared on import with
/// nothing in `dropped` to say so. A tracked deletion (`w:del`, `w:moveFrom`)
/// is deliberately not entered: its text is what the writer removed, and Word
/// stores it in `w:delText` rather than `w:t` in any case.
fn inline_text(node: &Node, notes: &Notes, styles: &Styles, out: &mut String) {
    for child in &node.children {
        let Child::Node(c) = child else { continue };
        if c.tag == "m:oMath" || c.tag == "m:oMathPara" {
            let math = omml_text(c);
            let math = math.trim();
            if !math.is_empty() {
                let command = if c.tag == "m:oMathPara" {
                    "נוסחה"
                } else {
                    "נוסחה_בשורה"
                };
                out.push_str(&format!("#{command}(\"{}\")", escape::in_a_string(math)));
            }
            continue;
        }
        if c.tag == "w:r" {
            let reference =
                find(c, "w:footnoteReference").or_else(|| find(c, "w:endnoteReference"));
            if let Some(r) = reference {
                let kind = if r.tag == "w:endnoteReference" {
                    "endnote"
                } else {
                    "footnote"
                };
                let id = r.attr("w:id").unwrap_or("");
                // A reference to a footnote that is not in footnotes.xml is
                // Word's own separator entries (-1 and 0). Dropping the marker
                // is right; printing an empty footnote would put a stray number
                // on the page.
                if let Some(note) = notes.get(&format!("{kind}:{id}")) {
                    out.push_str(&format!("#הערה[{note}]"));
                }
                continue;
            }
            out.push_str(&convert_run(c, styles));
            continue;
        }
        if c.tag == "w:hyperlink" && c.attr("w:anchor").is_some() {
            // Ksav's own Word writer puts a child note's back-link to its marker
            // bookmark under this prefix. It is Word plumbing, not a writer's
            // `#הפניה`: re-importing it as one would duplicate the child label
            // beside the marker that already carries it (#503).
            if c.attr("w:anchor")
                .is_some_and(|anchor| anchor.starts_with("ksav_note_ref_"))
            {
                continue;
            }
            // The exporter writes a `#הפניה("name")` as a hyperlink whose
            // visible text is the target name; the words were read back, the
            // reference around them was not.
            let anchor = c.attr("w:anchor").unwrap_or("");
            let mut inner = String::new();
            inline_text(c, notes, styles, &mut inner);
            // But not every anchor is a reference the writer made. A note inside
            // a note has no Word footnote form, so the exporter ties its marker
            // and its body together with two `ksav_note…` bookmarks whose
            // visible text is the child's label. Those are the exporter's own
            // links, and turning them into `#הפניה` put a duplicated back-link
            // into every nested note on re-import.
            if anchor.starts_with("ksav_note_") {
                out.push_str(&inner);
            } else {
                out.push_str(&format!("#הפניה(\"{}\")", escape::in_a_string(&inner)));
            }
            continue;
        }
        if matches!(
            c.tag.as_str(),
            "w:hyperlink"
                | "w:ins"
                | "w:moveTo"
                | "w:smartTag"
                | "w:sdt"
                | "w:sdtContent"
                | "w:customXml"
                | "w:bdo"
        ) {
            inline_text(c, notes, styles, out);
        }
    }
}

/// Footnote (or endnote) bodies by `kind:id`, flattened to a single line of
/// markup each.
fn collect_footnotes(
    xml: &str,
    tag: &str,
    kind: &str,
    styles: &Styles,
) -> Result<HashMap<String, String>, String> {
    let mut out: HashMap<String, String> = HashMap::new();
    if xml.is_empty() {
        return Ok(out);
    }
    let root = parse_xml(xml)?;
    let mut raw: HashMap<String, &Node> = HashMap::new();
    for note in find_all(&root, tag) {
        let id = note.attr("w:id").unwrap_or("").to_string();
        // Word's separator and continuation entries carry ids -1 and 0 and hold
        // a horizontal rule, not a note.
        if id == "-1" || id == "0" {
            continue;
        }
        raw.insert(format!("{kind}:{id}"), note);
    }

    /// Compute one note's prose, first computing every note it cites. A note
    /// may cite a note that comes later in the file, and a cycle is refused
    /// rather than followed.
    fn resolve(
        key: &str,
        raw: &HashMap<String, &Node>,
        styles: &Styles,
        out: &mut HashMap<String, String>,
        stack: &mut Vec<String>,
    ) {
        if out.contains_key(key) || stack.iter().any(|s| s == key) {
            return;
        }
        let Some(note) = raw.get(key) else { return };
        stack.push(key.to_string());
        for (reference, prefix) in [
            ("w:footnoteReference", "footnote:"),
            ("w:endnoteReference", "endnote:"),
        ] {
            for r in find_all(note, reference) {
                let id = r.attr("w:id").unwrap_or("");
                resolve(&format!("{prefix}{id}"), raw, styles, out, stack);
            }
        }
        let mut parts: Vec<String> = Vec::new();
        // A note may hold more than paragraphs: a table inside a footnote is
        // written by our own Word export (and by Word itself), and reading only
        // the direct `w:p` children of the note dropped every cell of it without
        // a word in `dropped`. Walk the note's block children in order, as a
        // table cell's own paragraphs already are in `convert_table`.
        for child in &note.children {
            let Child::Node(n) = child else { continue };
            let text = if n.tag == "w:p" {
                paragraph_text(n, out, styles)
            } else if n.tag == "w:tbl" {
                convert_table(n, out, styles)
            } else {
                String::new()
            };
            if !text.trim().is_empty() {
                parts.push(text);
            }
        }
        let text = parts.join(" ");
        stack.pop();
        if !text.is_empty() {
            out.insert(key.to_string(), text);
        }
    }

    let mut keys: Vec<String> = raw.keys().cloned().collect();
    keys.sort();
    for key in keys {
        let mut stack = Vec::new();
        resolve(&key, &raw, styles, &mut out, &mut stack);
    }
    Ok(out)
}

/// What kind of list a `w:numId` stands for, and the number it starts at.
#[derive(Clone, Copy, PartialEq, Eq)]
enum ListKind {
    Bullet,
    Numbered,
    HebrewNumbered,
}

struct NumberingEntry {
    kind: ListKind,
    start: Option<u32>,
}

/// What `numbering.xml` says about each `w:numId`: whether it is bulleted,
/// numbered, or Hebrew-numbered, and where its level 0 starts.
///
/// `numbering.xml` maps a `w:numId` to an abstract list, and the abstract list
/// says whether level 0 is `bullet` or a number format. Without it every list
/// would import as bullets, which silently renumbers a sefer's simanim into
/// dots. The same file carries the writer's Hebrew numbering and a list's
/// `w:startOverride`; ignoring those turned a Hebrew list into a decimal one
/// and restarted a list written to begin at 5.
fn read_numbering(xml: &str) -> Result<HashMap<String, NumberingEntry>, String> {
    let mut out: HashMap<String, NumberingEntry> = HashMap::new();
    if xml.is_empty() {
        return Ok(out);
    }
    let root = parse_xml(xml)?;
    let mut abstracts: HashMap<String, (ListKind, Option<u32>)> = HashMap::new();
    for abs in find_all(&root, "w:abstractNum") {
        let id = abs.attr("w:abstractNumId").unwrap_or("").to_string();
        let lvl = kids(abs, "w:lvl")
            .into_iter()
            .find(|l| l.attr("w:ilvl").unwrap_or("0") == "0");
        let fmt = lvl
            .and_then(|l| val(kids(l, "w:numFmt").into_iter().next()))
            .unwrap_or_default();
        let kind = if fmt.is_empty() || fmt == "bullet" || fmt == "none" {
            ListKind::Bullet
        } else if fmt.starts_with("hebrew") {
            ListKind::HebrewNumbered
        } else {
            ListKind::Numbered
        };
        let start = lvl
            .and_then(|l| val(kids(l, "w:start").into_iter().next()))
            .and_then(|v| v.parse::<u32>().ok());
        abstracts.insert(id, (kind, start));
    }
    for num in find_all(&root, "w:num") {
        let num_id = num.attr("w:numId").unwrap_or("").to_string();
        let abs_id = val(kids(num, "w:abstractNumId").into_iter().next()).unwrap_or_default();
        let Some(&(kind, start)) = abstracts.get(&abs_id) else {
            continue;
        };
        let override_start = kids(num, "w:lvlOverride")
            .into_iter()
            .find(|lo| lo.attr("w:ilvl").unwrap_or("0") == "0")
            .and_then(|lo| kids(lo, "w:startOverride").into_iter().next())
            .and_then(|n| n.attr("w:val"))
            .and_then(|v| v.parse::<u32>().ok());
        out.insert(
            num_id,
            NumberingEntry {
                kind,
                start: override_start.or(start),
            },
        );
    }
    Ok(out)
}

/// A cell the exporter shaded as a header (`w:shd` fill D9D9D9).
fn cell_is_header(tc: &Node) -> bool {
    kids(tc, "w:tcPr").into_iter().any(|pr| {
        kids(pr, "w:shd").into_iter().any(|shd| {
            shd.attr("w:fill")
                .is_some_and(|f| f.eq_ignore_ascii_case("D9D9D9"))
        })
    })
}

fn convert_table(tbl: &Node, notes: &Notes, styles: &Styles) -> String {
    let rows = kids(tbl, "w:tr");
    if rows.is_empty() {
        return String::new();
    }
    // A merged cell occupies more than one grid column (`w:gridSpan`), and the
    // `.docx` writer emits one for every merged Ksav cell. Counting `w:tc`
    // elements instead of their spans made the next row's cells slide left
    // into the merged cell's row.
    let span_of = |tc: &Node| -> usize {
        kids(tc, "w:tcPr")
            .into_iter()
            .flat_map(|pr| kids(pr, "w:gridSpan"))
            .next()
            .and_then(|span| span.attr("w:val"))
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|n| *n >= 1)
            .unwrap_or(1)
    };
    let columns = rows
        .iter()
        .map(|r| {
            kids(r, "w:tc")
                .into_iter()
                .map(|tc| span_of(tc))
                .sum::<usize>()
        })
        .max()
        .unwrap_or(0);
    let mut cells: Vec<String> = Vec::new();
    for row in &rows {
        let tcs = kids(row, "w:tc");
        let row_header = kids(row, "w:trPr")
            .into_iter()
            .any(|tr| kids(tr, "w:tblHeader").into_iter().next().is_some());
        let mut placed = 0usize;
        for tc in &tcs {
            let span = span_of(tc).min(columns.saturating_sub(placed).max(1));
            let header = row_header || cell_is_header(tc);
            // A cell may hold paragraphs and a nested table. Only the
            // direct `w:p` children were read, so a nested table's
            // text vanished without a word in `dropped`.
            let mut pieces: Vec<String> = Vec::new();
            for child in &tc.children {
                let Child::Node(n) = child else { continue };
                let piece = if n.tag == "w:p" {
                    paragraph_text(n, notes, styles)
                } else if n.tag == "w:tbl" {
                    convert_table(n, notes, styles)
                } else {
                    String::new()
                };
                if !piece.trim().is_empty() {
                    pieces.push(piece);
                }
            }
            let text = pieces.join(" ");
            let command = if header { "כותרת_תא" } else { "תא" };
            cells.push(format!("{command}[{text}]"));
            placed += span;
            for _ in 1..span {
                cells.push(format!("{command}[]"));
            }
        }
        while placed < columns {
            let command = if row_header {
                "כותרת_תא"
            } else {
                "תא"
            };
            cells.push(format!("{command}[]"));
            placed += 1;
        }
    }
    let mut lines: Vec<String> = Vec::new();
    let mut i = 0usize;
    while i < cells.len() {
        let end = (i + columns).min(cells.len());
        lines.push(format!("  {},", cells[i..end].join(", ")));
        i += columns;
    }
    format!("#טבלה(עמודות: {columns},\n{}\n)", lines.join("\n"))
}

/// Every fixed reason the Word reader records against its `dropped` list.
///
/// The client maps each reason to a translated label (`fileui.ts`'s
/// `DROPPED_KEYS`); one it has never seen reaches the writer in English. The
/// list is stated once here and used at each `note_dropped` call, and it
/// crosses to the app in `facts.gen.json` (`facts.rs::docx_dropped`) so the
/// labels can be held to it as a value rather than by reading Rust source.
pub const DROPPED_ENDNOTES: &str = "endnotes became footnotes";
pub const DROPPED_SDT: &str = "sdt";
pub const DROPPED_NESTED_LIST_LEVELS: &str = "nested list levels";
pub const DROPPED_IMAGES: &str = "images";
pub const DROPPED_FIELDS: &str = "fields";
pub const DROPPED_REASONS: &[&str] = &[
    DROPPED_ENDNOTES,
    DROPPED_SDT,
    DROPPED_NESTED_LIST_LEVELS,
    DROPPED_IMAGES,
    DROPPED_FIELDS,
];

/// Record a gap once, in the order it was met — the order the import report
/// names them in.
fn note_dropped(dropped: &mut Vec<String>, what: &str) {
    if !dropped.iter().any(|d| d == what) {
        dropped.push(what.to_string());
    }
}

/// `\n{3,}` is one blank line, as the reader always left it.
fn collapse_blank_runs(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut newlines = 0usize;
    for c in s.chars() {
        if c == '\n' {
            newlines += 1;
            continue;
        }
        if newlines >= 3 {
            out.push_str("\n\n");
        } else {
            for _ in 0..newlines {
                out.push('\n');
            }
        }
        newlines = 0;
        out.push(c);
    }
    if newlines >= 3 {
        out.push_str("\n\n");
    } else {
        for _ in 0..newlines {
            out.push('\n');
        }
    }
    out
}

struct ListState {
    /// The `w:numId` of the list currently open, or `None`.
    num_id: Option<String>,
    items: Vec<String>,
    kind: ListKind,
    start: Option<u32>,
}

fn flush_list(list: &mut ListState, out: &mut Vec<String>) {
    if list.items.is_empty() {
        return;
    }
    let command = match list.kind {
        ListKind::Bullet => "רשימה",
        ListKind::Numbered => "ממוספרת",
        ListKind::HebrewNumbered => "ממוספרת_עברית",
    };
    let start = match list.kind {
        ListKind::Bullet => String::new(),
        _ => match list.start {
            Some(n) if n > 1 => format!("  התחלה: {n},\n"),
            _ => String::new(),
        },
    };
    let items = list
        .items
        .iter()
        .map(|i| format!("  פריט[{i}],"))
        .collect::<Vec<_>>()
        .join("\n");
    out.push(format!("#{command}(\n{start}{items}\n)"));
    *list = ListState {
        num_id: None,
        items: Vec::new(),
        kind: ListKind::Bullet,
        start: None,
    };
}

/// Turn `word/document.xml` into Ksav markup.
///
/// Pure: strings in, strings out. Everything that needs a zip or a file is
/// `import_docx` below, which is what lets the whole conversion be tested
/// against hand-written WordprocessingML.
pub(crate) fn convert_document(
    document_xml: &str,
    footnotes_xml: &str,
    numbering_xml: &str,
    styles_xml: &str,
    endnotes_xml: &str,
) -> Result<Imported, String> {
    let doc = parse_xml(document_xml)?;
    let mut dropped: Vec<String> = Vec::new();
    let styles = parse_styles(styles_xml)?;
    // A note's own prose is read without the document's styles: footnotes and
    // endnotes were always read that way, and moving the reader did not change
    // what it reads.
    let empty = Styles::new();
    let mut notes = collect_footnotes(footnotes_xml, "w:footnote", "footnote", &empty)?;
    for (id, text) in collect_footnotes(endnotes_xml, "w:endnote", "endnote", &empty)? {
        notes.insert(id, text);
    }
    // Ksav has one kind of note; an endnote becomes one where it stands.
    if notes.keys().any(|k| k.starts_with("endnote:")) {
        note_dropped(&mut dropped, DROPPED_ENDNOTES);
    }
    let numbering = read_numbering(numbering_xml)?;
    let document = kids(&doc, "w:document").into_iter().next().unwrap_or(&doc);
    let body_el = find(document, "w:body").unwrap_or(document);

    let mut out: Vec<String> = Vec::new();
    let mut list = ListState {
        num_id: None,
        items: Vec::new(),
        kind: ListKind::Bullet,
        start: None,
    };

    for block in &body_el.children {
        let Child::Node(block) = block else { continue };
        if block.tag == "w:tbl" {
            flush_list(&mut list, &mut out);
            out.push(convert_table(block, &notes, &styles));
            continue;
        }
        if block.tag != "w:p" {
            if block.tag == "w:sdt" {
                note_dropped(&mut dropped, DROPPED_SDT);
            }
            continue;
        }
        let p_pr = kids(block, "w:pPr").into_iter().next();
        let text = paragraph_text(block, &notes, &styles);
        let num_pr = p_pr.and_then(|p| kids(p, "w:numPr").into_iter().next());

        if let Some(num_pr) = num_pr {
            let num_id = val(kids(num_pr, "w:numId").into_iter().next()).unwrap_or_default();
            // Word writes `numId 0` to cancel the list numbering of one
            // paragraph inside a list. It is not a list item, and treating the
            // empty id as one put an ordinary paragraph into a bullet.
            if !num_id.is_empty() && num_id != "0" {
                let level: i64 = val(kids(num_pr, "w:ilvl").into_iter().next())
                    .unwrap_or_else(|| "0".to_string())
                    .parse()
                    .unwrap_or(0);
                // A sub-item belongs to the list it is indented under: a change of
                // `w:numId` at a deeper level is how Word writes a sub-list, not a
                // new list (#419). Ksav's lists are one level, so the depth flattens
                // and the report says so, in the words the Org reader uses.
                if level > 0 {
                    note_dropped(&mut dropped, DROPPED_NESTED_LIST_LEVELS);
                }
                if level == 0
                    && list.num_id.is_some()
                    && list.num_id.as_deref() != Some(num_id.as_str())
                {
                    flush_list(&mut list, &mut out);
                }
                if list.num_id.is_none() {
                    list.num_id = Some(num_id.clone());
                    if let Some(entry) = numbering.get(&num_id) {
                        list.kind = entry.kind;
                        list.start = entry.start;
                    }
                }
                if !text.is_empty() {
                    list.items.push(text);
                }
                continue;
            }
        }
        flush_list(&mut list, &mut out);

        let rule = p_pr
            .and_then(|p| kids(p, "w:pBdr").into_iter().next())
            .is_some();
        if rule && text.trim().is_empty() {
            out.push("#קו_מפריד".to_string());
            continue;
        }
        if text.trim().is_empty() {
            // An empty paragraph is a blank line, and a run of them is still one.
            if out.last().is_some_and(|last| !last.is_empty()) {
                out.push(String::new());
            }
            continue;
        }

        let style_id =
            val(p_pr.and_then(|p| kids(p, "w:pStyle").into_iter().next())).unwrap_or_default();
        let style = style_id.to_lowercase();
        // A Title or Subtitle paragraph is the title page, as `#+TITLE` is from
        // Org — not the first chapter (#418).
        let title_key: String = style.chars().filter(|c| !c.is_whitespace()).collect();
        if let Some(title) = title_style(&title_key) {
            out.push(format!("#{title}[{text}]"));
            continue;
        }
        if let Some(level) = heading_level_of(&style_id, &styles) {
            // Six named commands, then the generic one — as the Org reader does.
            out.push(if level <= 6 {
                format!("#כותרת{level}[{text}]")
            } else {
                format!("#כותרת(רמה: {level})[{text}]")
            });
            continue;
        }
        let align = val(p_pr.and_then(|p| kids(p, "w:jc").into_iter().next()));
        match align.as_deref() {
            Some("center") => out.push(format!("#מרכז[{text}]")),
            Some("right") => out.push(format!("#ימין[{text}]")),
            Some("left") => out.push(format!("#שמאל[{text}]")),
            _ => out.push(text),
        }
    }
    flush_list(&mut list, &mut out);

    if !find_all(body_el, "w:drawing").is_empty() || !find_all(body_el, "w:pict").is_empty() {
        note_dropped(&mut dropped, DROPPED_IMAGES);
    }
    if !find_all(body_el, "w:fldSimple").is_empty() || !find_all(body_el, "w:instrText").is_empty()
    {
        note_dropped(&mut dropped, DROPPED_FIELDS);
    }

    let joined = out.join("\n\n");
    let text = collapse_blank_runs(&joined).trim().to_string();
    Ok(Imported {
        body: format!("{text}\n"),
        dropped,
    })
}

/// Read a `.docx` file into Ksav markup.
pub fn import_docx(bytes: &[u8]) -> Result<Imported, String> {
    // **Only what the importer reads.** A `.docx` also carries every image,
    // theme and font in the sefer, and this used to inflate all of them — into a
    // map that only ever answered five questions. Inflating an entry nobody
    // reads is also how a bomb in `word/media/` became the application's
    // problem.
    let only = [
        "word/document.xml",
        "word/footnotes.xml",
        "word/endnotes.xml",
        "word/numbering.xml",
        "word/styles.xml",
    ];
    let files = unzip(bytes, Some(&only[..]), DOCX_CEILING)?;
    let read = |name: &str| {
        files
            .get(name)
            .map(|raw| String::from_utf8_lossy(raw).into_owned())
            .unwrap_or_default()
    };
    let document_xml = read("word/document.xml");
    if document_xml.is_empty() {
        return Err("no word/document.xml — is this a .docx?".into());
    }
    convert_document(
        &document_xml,
        &read("word/footnotes.xml"),
        &read("word/numbering.xml"),
        &read("word/styles.xml"),
        &read("word/endnotes.xml"),
    )
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;

    /// Wrap body XML in the document element Word writes.
    fn doc(inner: &str) -> String {
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n\
             <w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\n\
             <w:body>{inner}</w:body></w:document>"
        )
    }

    fn para(text: &str, p_pr: &str) -> String {
        format!("<w:p>{p_pr}<w:r><w:t>{text}</w:t></w:r></w:p>")
    }

    /// The old reader's `convertDocument(doc, footnotes, numbering, styles,
    /// endnotes)` with everything optional but the body.
    fn convert(document_xml: &str) -> Imported {
        convert_document(document_xml, "", "", "", "").expect("the document converts")
    }

    fn put_u16(v: &mut Vec<u8>, x: u16) {
        v.extend_from_slice(&x.to_le_bytes());
    }

    fn put_u32(v: &mut Vec<u8>, x: u32) {
        v.extend_from_slice(&x.to_le_bytes());
    }

    /// A zip built byte by byte: `(name, bytes, method, declared)`.
    ///
    /// The trap it exists for: the central directory's extra-field length is
    /// *not* the local header's, and Word writes different ones — reading the
    /// wrong one lands the data offset in the middle of the file with no error,
    /// just garbage.
    fn build_zip(
        entries: &[(&str, &[u8], u16, Option<u32>)],
        local_extra: usize,
        central_extra: usize,
    ) -> Vec<u8> {
        let mut out: Vec<u8> = Vec::new();
        let mut central: Vec<u8> = Vec::new();
        for (name, data, method, declared) in entries {
            let offset = out.len() as u32;
            let decl = declared.unwrap_or(data.len() as u32);
            put_u32(&mut out, 0x0403_4b50);
            put_u16(&mut out, 20);
            put_u16(&mut out, 0x0800);
            put_u16(&mut out, *method);
            put_u16(&mut out, 0);
            put_u16(&mut out, 0);
            put_u32(&mut out, 0);
            put_u32(&mut out, data.len() as u32);
            put_u32(&mut out, decl);
            put_u16(&mut out, name.len() as u16);
            put_u16(&mut out, local_extra as u16);
            out.extend_from_slice(name.as_bytes());
            out.extend(vec![0u8; local_extra]);
            out.extend_from_slice(data);

            put_u32(&mut central, 0x0201_4b50);
            put_u16(&mut central, 20);
            put_u16(&mut central, 20);
            put_u16(&mut central, 0x0800);
            put_u16(&mut central, *method);
            put_u16(&mut central, 0);
            put_u16(&mut central, 0);
            put_u32(&mut central, 0);
            put_u32(&mut central, data.len() as u32);
            put_u32(&mut central, decl);
            put_u16(&mut central, name.len() as u16);
            put_u16(&mut central, central_extra as u16);
            put_u16(&mut central, 0);
            put_u16(&mut central, 0);
            put_u16(&mut central, 0);
            put_u32(&mut central, 0);
            put_u32(&mut central, offset);
            central.extend_from_slice(name.as_bytes());
            central.extend(vec![0u8; central_extra]);
        }
        let central_at = out.len() as u32;
        let central_len = central.len() as u32;
        out.extend_from_slice(&central);
        put_u32(&mut out, 0x0605_4b50);
        put_u16(&mut out, 0);
        put_u16(&mut out, 0);
        put_u16(&mut out, entries.len() as u16);
        put_u16(&mut out, entries.len() as u16);
        put_u32(&mut out, central_len);
        put_u32(&mut out, central_at);
        put_u16(&mut out, 0);
        out
    }

    /// A stored (uncompressed) zip of `{name: text}`, the shape both the tests
    /// here and the `format` service's own test need.
    pub(crate) fn stored_zip(files: &[(&str, &str)]) -> Vec<u8> {
        let data: Vec<(&str, Vec<u8>, u16, Option<u32>)> = files
            .iter()
            .map(|(n, t)| (*n, t.as_bytes().to_vec(), 0u16, None))
            .collect();
        let borrowed: Vec<(&str, &[u8], u16, Option<u32>)> = data
            .iter()
            .map(|(n, d, m, c)| (*n, d.as_slice(), *m, *c))
            .collect();
        build_zip(&borrowed, 0, 0)
    }

    fn deflate(data: &[u8]) -> Vec<u8> {
        let mut enc =
            flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(data).expect("deflate writes into a Vec");
        enc.finish().expect("deflate finishes")
    }

    // ---------------------------------------------------------------- the XML

    #[test]
    fn elements_attributes_text_and_nesting() {
        let tree = parse_xml("<a x=\"1\"><b/>text<c y=\"2\">deep</c></a>").unwrap();
        let a = kids(&tree, "a")[0];
        assert_eq!(a.tag, "a");
        assert_eq!(a.attr("x"), Some("1"));
        match &a.children[0] {
            Child::Node(b) => {
                assert_eq!(b.tag, "b");
                assert!(b.children.is_empty(), "a self-closing tag has no children");
            }
            other => panic!("expected the self-closing element, got {other:?}"),
        }
        assert!(
            matches!(&a.children[1], Child::Text(t) if t == "text"),
            "text is a child"
        );
        match &a.children[2] {
            Child::Node(c) => {
                assert!(
                    matches!(&c.children[0], Child::Text(t) if t == "deep"),
                    "and nesting nests"
                );
            }
            other => panic!("expected the nested element, got {other:?}"),
        }
    }

    #[test]
    fn entities_decode_once_with_the_ampersand_last() {
        // Decoding `&amp;` first would turn `&amp;lt;` into `<`, which is how a
        // document that talks about markup ends up with markup in it.
        let tree = parse_xml("<a>&amp;lt; &lt;b&gt; &#1488; &#x5D0;</a>").unwrap();
        let a = kids(&tree, "a")[0];
        assert!(
            matches!(&a.children[0], Child::Text(t) if t == "&lt; <b> א א"),
            "{:?}",
            a.children
        );
    }

    #[test]
    fn a_stray_close_tag_is_ignored_and_does_not_reparent() {
        let tree = parse_xml("<a><b>one</b></zzz><c>two</c></a>").unwrap();
        let a = kids(&tree, "a")[0];
        assert_eq!(a.children.len(), 2, "two children, not three");
        match &a.children[1] {
            Child::Node(c) => assert_eq!(c.tag, "c"),
            other => panic!("expected c, got {other:?}"),
        }
    }

    #[test]
    fn xml_that_nests_absurdly_deep_is_refused_rather_than_overflowing_the_stack() {
        let deep = "<a>".repeat(MAX_XML_DEPTH + 2);
        let why = parse_xml(&deep).expect_err("deeper than the cap");
        assert!(why.contains("nests deeper"), "{why}");
    }

    // ------------------------------------------------------------- paragraphs

    #[test]
    fn a_plain_paragraph_is_plain_text() {
        assert_eq!(
            convert(&doc(&para("שלום עולם", ""))).body.trim(),
            "שלום עולם"
        );
    }

    #[test]
    fn a_heading_style_is_a_heading_at_its_level() {
        let out = convert(&doc(&para(
            "פרק ראשון",
            r#"<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>"#,
        )))
        .body;
        assert_eq!(out.trim(), "#כותרת1[פרק ראשון]");
        let out = convert(&doc(&para(
            "תת",
            r#"<w:pPr><w:pStyle w:val="Heading3"/></w:pPr>"#,
        )))
        .body;
        assert!(out.contains("#כותרת3["), "{out}");
    }

    #[test]
    fn a_localized_or_inherited_heading_style_is_still_a_heading() {
        // #420: a German Word writes `berschrift1` and keeps the name `heading
        // 1`; a house style inherits through `basedOn`.
        let styles = r#"<w:styles xmlns:w="w">
            <w:style w:styleId="berschrift1"><w:name w:val="heading 1"/></w:style>
            <w:style w:styleId="Chapter"><w:name w:val="Chapter"/><w:basedOn w:val="Heading2"/></w:style>
            <w:style w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
            <w:style w:styleId="ByOutline"><w:name w:val="Custom"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>
        </w:styles>"#;
        let out = convert_document(
            &doc(&para(
                "א",
                r#"<w:pPr><w:pStyle w:val="berschrift1"/></w:pPr>"#,
            )),
            "",
            "",
            styles,
            "",
        )
        .unwrap()
        .body;
        assert!(out.contains("#כותרת1[א]"), "{out}");
        let out = convert_document(
            &doc(&para("ב", r#"<w:pPr><w:pStyle w:val="Chapter"/></w:pPr>"#)),
            "",
            "",
            styles,
            "",
        )
        .unwrap()
        .body;
        assert!(out.contains("#כותרת2[ב]"), "{out}");
        let out = convert_document(
            &doc(&para(
                "ג",
                r#"<w:pPr><w:pStyle w:val="ByOutline"/></w:pPr>"#,
            )),
            "",
            "",
            styles,
            "",
        )
        .unwrap()
        .body;
        assert!(out.contains("#כותרת3[ג]"), "{out}");
    }

    #[test]
    fn a_title_style_is_the_title_page() {
        let out = convert(&doc(&para(
            "ספר",
            r#"<w:pPr><w:pStyle w:val="Title"/></w:pPr>"#,
        )))
        .body;
        assert_eq!(out.trim(), "#שער[ספר]");
        let out = convert(&doc(&para(
            "משנה",
            r#"<w:pPr><w:pStyle w:val="Subtitle"/></w:pPr>"#,
        )))
        .body;
        assert_eq!(out.trim(), "#תת_שער[משנה]");
    }

    #[test]
    fn alignment_survives() {
        let out = convert(&doc(&para(
            "במרכז",
            r#"<w:pPr><w:jc w:val="center"/></w:pPr>"#,
        )))
        .body;
        assert_eq!(out.trim(), "#מרכז[במרכז]");
    }

    // ------------------------------------------------------------------- runs

    #[test]
    fn run_properties_wrap_in_order() {
        let p = "<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>מודגש</w:t></w:r></w:p>";
        assert_eq!(convert(&doc(p)).body.trim(), "#הדגשה[מודגש]");

        // `<w:b w:val="0"/>` means *not* bold. Word writes this constantly, to
        // cancel a style's own bold.
        let p = "<w:p><w:r><w:rPr><w:b w:val=\"0\"/></w:rPr><w:t>רגיל</w:t></w:r></w:p>";
        assert_eq!(convert(&doc(p)).body.trim(), "רגיל");

        let p = "<w:p><w:r><w:rPr><w:b/><w:i/><w:u w:val=\"single\"/></w:rPr><w:t>הכול</w:t></w:r></w:p>";
        let out = convert(&doc(p)).body.trim().to_string();
        assert!(out.contains("#הדגשה[#נטוי[#קו_תחתון[הכול]]]"), "{out}");

        let p =
            "<w:p><w:r><w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr><w:t>2</w:t></w:r></w:p>";
        assert_eq!(convert(&doc(p)).body.trim(), "#עילי[2]");
    }

    #[test]
    fn a_character_style_can_say_bold() {
        // #420: `Strong` is bold because its style says so.
        let styles = r#"<w:styles xmlns:w="w">
            <w:style w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>
        </w:styles>"#;
        let p = "<w:p><w:r><w:rPr><w:rStyle w:val=\"Strong\"/></w:rPr><w:t>רבא</w:t></w:r></w:p>";
        let out = convert_document(&doc(p), "", "", styles, "").unwrap().body;
        assert!(out.contains("#הדגשה[רבא]"), "{out}");
    }

    #[test]
    fn a_line_break_is_an_unescaped_command_and_the_text_around_it_stays_escaped() {
        // An **unescaped** `#`, which is not what this used to ask: `.includes`
        // passed over `\#מעבר_שורה`, markup Typst sets as literal words.
        let unescaped = |body: &str, cmd: &str| {
            body.match_indices(cmd)
                .any(|(i, _)| !body[..i].ends_with('\\'))
        };
        let p = "<w:p><w:r><w:t>א</w:t><w:br/><w:t>ב</w:t></w:r></w:p>";
        let out = convert(&doc(p)).body;
        assert!(unescaped(&out, "#מעבר_שורה"), "{out}");
        let pg = "<w:p><w:r><w:t>א</w:t><w:br w:type=\"page\"/><w:t>ב</w:t></w:r></w:p>";
        let pg_out = convert(&doc(pg)).body;
        assert!(unescaped(&pg_out, "#מעבר_עמוד"), "{pg_out}");
        let risky = "<w:p><w:r><w:t>a]b</w:t><w:br/><w:t>c#d</w:t></w:r></w:p>";
        let both = convert(&doc(risky)).body;
        assert!(both.contains(r"a\]b") && both.contains(r"c\#d"), "{both}");
    }

    #[test]
    fn a_word_column_break_imports_as_a_column_break() {
        let p = "<w:p><w:r><w:t>א</w:t><w:br w:type=\"column\"/><w:t>ב</w:t></w:r></w:p>";
        let out = convert(&doc(p)).body;
        assert!(out.contains("#מעבר_טור"), "{out}");
        assert!(!out.contains("#מעבר_שורה"), "{out}");
    }

    #[test]
    fn a_carriage_return_and_a_non_breaking_hyphen_in_a_run_are_text() {
        let p = "<w:p><w:r><w:t>א</w:t><w:cr/><w:t>ב</w:t></w:r>\
                 <w:r><w:t>ג</w:t><w:noBreakHyphen/><w:t>ד</w:t></w:r></w:p>";
        let out = convert(&doc(p)).body;
        assert!(out.contains("#מעבר_שורה"), "{out}");
        assert!(out.contains("ג\u{2011}ד"), "{out}");
        let soft = "<w:p><w:r><w:t>ה</w:t><w:softHyphen/><w:t>ו</w:t></w:r></w:p>";
        let out = convert(&doc(soft)).body;
        assert!(out.contains("ה\u{00ad}ו"), "{out}");
    }

    /// Word stores equations as OMML (`m:r`/`m:t`), not as `w:r`/`w:t`. The
    /// reader visited only the WordprocessingML runs, so every equation in an
    /// imported document disappeared without a word in `dropped`.
    #[test]
    fn an_office_math_equation_is_imported_as_a_formula() {
        let equation = "<m:oMath>            <m:r><m:t>x</m:t></m:r>            <m:f><m:num><m:r><m:t>a</m:t></m:r></m:num>            <m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>            <m:r><m:t>+</m:t></m:r><m:r><m:t>y</m:t></m:r>        </m:oMath>";
        let body = format!("<w:p><w:r><w:t>לפני </w:t></w:r>{equation}</w:p>");
        let out = convert(&doc(&body)).body;
        assert!(out.contains("#נוסחה_בשורה"), "{out}");
        assert!(
            out.contains("x") && out.contains("a") && out.contains("b"),
            "{out}"
        );
        assert!(out.contains("y"), "{out}");
    }

    #[test]
    fn markup_characters_in_word_text_are_escaped() {
        // A `]` in the text would close the enclosing call and a `#` would start
        // a code expression — both corrupt the document with no diagnostic.
        let p = "<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>a]b #c $d</w:t></w:r></w:p>";
        assert_eq!(convert(&doc(p)).body.trim(), r"#הדגשה[a\]b \#c \$d]");
    }

    // ------------------------------------------------------------------ lists

    #[test]
    fn lists_are_lists_and_numbering_tells_them_apart() {
        let numbering = r#"<w:numbering xmlns:w="w">
          <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
          <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
          <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
          <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
        </w:numbering>"#;
        let item = |t: &str, id: &str| {
            format!(
                "<w:p><w:pPr><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"{id}\"/></w:numPr></w:pPr><w:r><w:t>{t}</w:t></w:r></w:p>"
            )
        };
        let bullets = convert_document(
            &doc(&(item("א", "1") + &item("ב", "1"))),
            "",
            numbering,
            "",
            "",
        )
        .unwrap()
        .body;
        assert!(bullets.contains("#רשימה("), "{bullets}");
        assert_eq!(bullets.matches("פריט[").count(), 2, "{bullets}");

        let numbered = convert_document(&doc(&item("א", "2")), "", numbering, "", "")
            .unwrap()
            .body;
        assert!(numbered.contains("#ממוספרת("), "{numbered}");

        // Without numbering.xml everything would be bullets, which silently
        // turns a sefer's numbered simanim into dots.
        let bare = convert(&doc(&item("א", "2"))).body;
        assert!(bare.contains("#רשימה("), "{bare}");

        // Two different lists do not merge into one.
        let two = convert_document(
            &doc(&(item("א", "1") + &item("ב", "2"))),
            "",
            numbering,
            "",
            "",
        )
        .unwrap()
        .body;
        let lists = two.matches("#רשימה(").count() + two.matches("#ממוספרת(").count();
        assert_eq!(lists, 2, "{two}");
    }

    /// `w:numId w:val="0"` is Word's way of cancelling the numbering of a
    /// paragraph inside a list. Reading the empty id as a list made an ordinary
    /// paragraph a bullet item.
    #[test]
    fn a_paragraph_whose_numbering_is_zero_is_not_a_list_item() {
        let item = |t: &str| {
            format!(
                "<w:p><w:pPr><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"1\"/></w:numPr></w:pPr>                 <w:r><w:t>{t}</w:t></w:r></w:p>"
            )
        };
        let cancelled = "<w:p><w:pPr><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"0\"/></w:numPr></w:pPr>             <w:r><w:t>טקסט רגיל</w:t></w:r></w:p>";
        let body = format!("{}{}{}", item("אחד"), cancelled, item("שנים"));
        let out = convert(&doc(&body)).body;
        assert!(!out.contains("פריט[טקסט רגיל]"), "{out}");
        assert!(out.contains("טקסט רגיל"), "{out}");
        assert!(
            out.contains("פריט[אחד]") && out.contains("פריט[שנים]"),
            "{out}"
        );
        assert_eq!(out.matches("פריט[").count(), 2, "{out}");
    }

    #[test]
    fn a_hebrew_numbered_list_keeps_its_kind_and_start_number() {
        let numbering = r#"<w:numbering xmlns:w="w">
          <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="hebrew1"/></w:lvl></w:abstractNum>
          <w:num w:numId="7"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/></w:lvlOverride></w:num>
        </w:numbering>"#;
        let item = |t: &str| {
            format!(
                "<w:p><w:pPr><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"7\"/></w:numPr></w:pPr><w:r><w:t>{t}</w:t></w:r></w:p>"
            )
        };
        let out = convert_document(&doc(&(item("א") + &item("ב"))), "", numbering, "", "")
            .unwrap()
            .body;
        assert!(out.contains("#ממוספרת_עברית("), "{out}");
        assert!(out.contains("התחלה: 5"), "{out}");
    }

    #[test]
    fn a_nested_list_item_stays_in_its_list_and_the_depth_is_reported() {
        // #419: a change of w:numId at a deeper level is how Word writes a
        // sub-list, not a new list.
        let p = |t: &str, level: &str, id: &str| {
            format!(
                "<w:p><w:pPr><w:numPr><w:ilvl w:val=\"{level}\"/><w:numId w:val=\"{id}\"/></w:numPr></w:pPr><w:r><w:t>{t}</w:t></w:r></w:p>"
            )
        };
        let inner = p("א", "0", "1") + &p("ב", "1", "2") + &p("ג", "0", "1");
        let out = convert(&doc(&inner));
        assert_eq!(out.body.matches("#רשימה(").count(), 1, "{}", out.body);
        assert!(
            out.dropped.iter().any(|d| d == "nested list levels"),
            "{:?}",
            out.dropped
        );
    }

    // -------------------------------------------------------------- footnotes

    #[test]
    fn footnotes_come_across_and_word_separators_do_not() {
        let footnotes = r#"<w:footnotes xmlns:w="w">
          <w:footnote w:id="-1"><w:p><w:r><w:t>separator</w:t></w:r></w:p></w:footnote>
          <w:footnote w:id="2"><w:p><w:r><w:t>עיין רש״י שם</w:t></w:r></w:p></w:footnote>
        </w:footnotes>"#;
        let p =
            "<w:p><w:r><w:t>בראשית</w:t></w:r><w:r><w:footnoteReference w:id=\"2\"/></w:r></w:p>";
        let out = convert_document(&doc(p), footnotes, "", "", "")
            .unwrap()
            .body;
        assert!(out.contains("#הערה[עיין רש״י שם]"), "{out}");
        assert!(!out.contains("separator"), "{out}");

        // A reference with no matching body prints nothing rather than an empty
        // footnote, which would put a stray number on the page.
        let orphan = "<w:p><w:r><w:footnoteReference w:id=\"99\"/></w:r></w:p>";
        let out = convert_document(&doc(orphan), footnotes, "", "", "")
            .unwrap()
            .body;
        assert!(!out.contains("#הערה"), "{out}");
    }

    /// Text inside a tracked insertion, a smart tag or a content control is
    /// still the paragraph's text. Only `w:r` and `w:hyperlink` were read, so a
    /// `.docx` with tracked changes in it imported missing every accepted word.
    #[test]
    fn text_wrapped_in_an_inline_container_still_comes_across() {
        let p = "<w:p><w:r><w:t>א</w:t></w:r>\
                 <w:ins w:id=\"1\"><w:r><w:t>ב</w:t></w:r></w:ins>\
                 <w:smartTag><w:r><w:t>ג</w:t></w:r></w:smartTag>\
                 <w:del w:id=\"2\"><w:r><w:delText>מחוק</w:delText></w:r></w:del></w:p>";
        let out = convert(&doc(p)).body;
        assert!(out.contains("אבג"), "{out}");
        assert!(!out.contains("מחוק"), "{out}");
    }

    /// A nested note's generated links (`ksav_note_…` bookmarks written by the
    /// exporter around its marker and its body) are not references the writer
    /// wrote. Importing Ksav's own Word output turned each into `#הפניה`,
    /// duplicating the back-link beside the label that already carries it.
    #[test]
    fn a_generated_nested_note_link_imports_as_its_label_not_a_reference() {
        let p = "<w:p><w:r><w:t>א</w:t></w:r>\
                 <w:hyperlink w:anchor=\"ksav_note_1_1\"><w:r><w:rPr><w:rStyle w:val=\"FootnoteReference\"/></w:rPr><w:t>1.1</w:t></w:r></w:hyperlink>\
                 <w:r><w:t>פנימית</w:t></w:r>\
                 <w:hyperlink w:anchor=\"ksav_note_ref_1_1\"><w:r><w:t>1.1</w:t></w:r></w:hyperlink></w:p>";
        let out = convert(&doc(p)).body;
        assert!(out.contains("א1.1פנימית"), "the words were lost: {out}");
        assert!(
            !out.contains("#הפניה"),
            "a generated note link became a reference: {out}"
        );
    }

    /// A link the writer made, through a bookmark name that is not one of the
    /// exporter's nested-note anchors, still comes back as `#הפניה`.
    #[test]
    fn a_hyperlink_to_a_writers_bookmark_is_still_a_reference() {
        let p = "<w:p><w:hyperlink w:anchor=\"ksav_ref_3\"><w:r><w:t>סימן א</w:t></w:r></w:hyperlink></w:p>";
        let out = convert(&doc(p)).body;
        assert!(out.contains("#הפניה(\"סימן א\")"), "{out}");
    }

    /// A note may cite another note by any id order: Word stores footnotes in
    /// creation order, so the outer note can precede the inner one. Reading
    /// each footnote in file order with only what has already been read threw
    /// the inner note away.
    #[test]
    fn a_footnote_citing_a_later_defined_footnote_keeps_the_inner_note() {
        let footnotes = r#"<w:footnotes xmlns:w="w">
          <w:footnote w:id="1"><w:p><w:r><w:t>outer</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p></w:footnote>
          <w:footnote w:id="2"><w:p><w:r><w:t>inner</w:t></w:r></w:p></w:footnote>
        </w:footnotes>"#;
        let p = "<w:p><w:r><w:t>body</w:t></w:r><w:r><w:footnoteReference w:id=\"1\"/></w:r></w:p>";
        let out = convert_document(&doc(p), footnotes, "", "", "")
            .unwrap()
            .body;
        assert!(out.contains("outer"), "{out}");
        assert!(out.contains("inner"), "{out}");
    }

    /// A table inside a footnote is a `w:tbl` beside the note's `w:p`
    /// children, not inside one. Reading only the direct paragraphs lost every
    /// cell of it with nothing in `dropped`.
    #[test]
    fn a_table_inside_a_footnote_keeps_its_cells() {
        let footnotes = r#"<w:footnotes xmlns:w="w">
          <w:footnote w:id="2">
            <w:p><w:r><w:t>לפני</w:t></w:r></w:p>
            <w:tbl><w:tr><w:tc><w:p><w:r><w:t>תא1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>תא2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
          </w:footnote>
        </w:footnotes>"#;
        let p =
            "<w:p><w:r><w:t>בראשית</w:t></w:r><w:r><w:footnoteReference w:id=\"2\"/></w:r></w:p>";
        let out = convert_document(&doc(p), footnotes, "", "", "")
            .unwrap()
            .body;
        assert!(out.contains("לפני"), "{out}");
        assert!(out.contains("תא1"), "{out}");
        assert!(out.contains("תא2"), "{out}");
    }

    #[test]
    fn a_footnote_of_several_paragraphs_keeps_its_tail() {
        let footnotes = r#"<w:footnotes xmlns:w="w">
          <w:footnote w:id="2"><w:p><w:r><w:t>ראשון</w:t></w:r></w:p><w:p><w:r><w:t>שני</w:t></w:r></w:p></w:footnote>
        </w:footnotes>"#;
        let p =
            "<w:p><w:r><w:t>בראשית</w:t></w:r><w:r><w:footnoteReference w:id=\"2\"/></w:r></w:p>";
        let out = convert_document(&doc(p), footnotes, "", "", "")
            .unwrap()
            .body;
        assert!(out.contains("#הערה[ראשון שני]"), "{out}");
    }

    #[test]
    fn an_endnote_becomes_a_footnote_and_says_so() {
        let endnotes = r#"<w:endnotes xmlns:w="w">
          <w:endnote w:id="3"><w:p><w:r><w:t>בסוף</w:t></w:r></w:p></w:endnote>
        </w:endnotes>"#;
        let p =
            "<w:p><w:r><w:t>בראשית</w:t></w:r><w:r><w:endnoteReference w:id=\"3\"/></w:r></w:p>";
        let out = convert_document(&doc(p), "", "", "", endnotes).unwrap();
        assert!(out.body.contains("#הערה[בסוף]"), "{}", out.body);
        assert!(
            out.dropped.iter().any(|d| d == "endnotes became footnotes"),
            "{:?}",
            out.dropped
        );
    }

    // ----------------------------------------------------------------- tables

    /// A table inside a table cell is still the writer's text. Only the cell's
    /// own `w:p` children were read, so everything in a nested table vanished
    /// with nothing in `dropped`.
    #[test]
    fn a_table_inside_a_cell_keeps_its_text() {
        let nested = "<w:p><w:r><w:t>outer</w:t></w:r></w:p>\
            <w:tbl><w:tr><w:tc><w:p><w:r><w:t>inner</w:t></w:r></w:p></w:tc></w:tr></w:tbl>";
        let body = format!("<w:tbl><w:tr><w:tc>{nested}</w:tc></w:tr></w:tbl>");
        let out = convert(&doc(&body)).body;
        assert!(out.contains("outer"), "{out}");
        assert!(out.contains("inner"), "{out}");
    }

    #[test]
    fn a_table_is_a_table_with_every_cell() {
        let cell = |t: &str| format!("<w:tc><w:p><w:r><w:t>{t}</w:t></w:r></w:p></w:tc>");
        let tbl = format!(
            "<w:tbl><w:tr>{}{}</w:tr><w:tr>{}{}</w:tr></w:tbl>",
            cell("א"),
            cell("ב"),
            cell("ג"),
            cell("ד")
        );
        let out = convert(&doc(&tbl)).body;
        assert!(out.contains("#טבלה(עמודות: 2"), "{out}");
        assert_eq!(out.matches("תא[").count(), 4, "{out}");
    }

    /// A merged cell spans more than one column. Counting `w:tc` elements
    /// instead of their `w:gridSpan` made the next row's first cell slide into
    /// the merged cell's row, moving every later cell one column left.
    #[test]
    fn a_merged_cell_keeps_its_columns_and_the_next_row_lines_up() {
        let cell = |t: &str| format!("<w:tc><w:p><w:r><w:t>{t}</w:t></w:r></w:p></w:tc>");
        let merged = |t: &str| {
            format!(
                "<w:tc><w:tcPr><w:gridSpan w:val=\"2\"/></w:tcPr>                 <w:p><w:r><w:t>{t}</w:t></w:r></w:p></w:tc>"
            )
        };
        let tbl = format!(
            "<w:tbl><w:tr>{}</w:tr><w:tr>{}{}</w:tr></w:tbl>",
            merged("א"),
            cell("ב"),
            cell("ג")
        );
        let out = convert(&doc(&tbl)).body;
        assert!(out.contains("עמודות: 2"), "{out}");
        let rows: Vec<&str> = out.lines().filter(|l| l.contains("תא[")).collect();
        assert_eq!(rows.len(), 2, "{out}");
        assert!(
            rows[0].contains("תא[א]") && rows[0].contains("תא[]"),
            "{out}"
        );
        assert!(rows[0].find("תא[א]") < rows[0].find("תא[]"), "{out}");
        assert!(!rows[0].contains("ב"), "{out}");
        assert!(
            rows[1].contains("תא[ב]") && rows[1].contains("תא[ג]"),
            "{out}"
        );
        assert!(rows[1].find("תא[ב]") < rows[1].find("תא[ג]"), "{out}");
    }

    #[test]
    fn a_short_row_is_padded_rather_than_shifting_the_next_cells() {
        let cell = |t: &str| format!("<w:tc><w:p><w:r><w:t>{t}</w:t></w:r></w:p></w:tc>");
        let tbl = format!(
            "<w:tbl><w:tr>{}{}</w:tr><w:tr>{}</w:tr></w:tbl>",
            cell("א"),
            cell("ב"),
            cell("ג")
        );
        assert_eq!(convert(&doc(&tbl)).body.matches("תא[").count(), 4);
    }

    // --------------------------------------------------------------- honesty

    #[test]
    fn what_did_not_come_across_is_reported() {
        let with_image = "<w:p><w:r><w:drawing><wp:inline/></w:drawing></w:r></w:p>";
        assert!(convert(&doc(with_image))
            .dropped
            .iter()
            .any(|d| d == "images"));
        assert!(convert(&doc(&para("שלום", ""))).dropped.is_empty());
        let with_field = "<w:p><w:fldSimple w:instr=\"PAGE\"/></w:p>";
        assert!(convert(&doc(with_field))
            .dropped
            .iter()
            .any(|d| d == "fields"));
        let with_sdt = "<w:sdt><w:p><w:r><w:t>x</w:t></w:r></w:p></w:sdt>";
        assert!(convert(&doc(with_sdt)).dropped.iter().any(|d| d == "sdt"));
    }

    #[test]
    fn a_run_of_empty_paragraphs_is_one_blank_line() {
        let inner = para("א", "") + "<w:p/><w:p/>" + &para("ב", "");
        assert_eq!(convert(&doc(&inner)).body.trim(), "א\n\nב");
    }

    // ------------------------------------------------------------------- zip

    #[test]
    fn the_central_directorys_extra_field_is_not_the_local_headers() {
        let name = "word/document.xml";
        let content = doc(&para("שלום", ""));
        let zip = build_zip(
            &[(name, content.as_bytes(), 0, None)],
            8, // the local header carries an extra field…
            0, // …and the central directory carries a different one.
        );
        let files = unzip(&zip, None, DOCX_CEILING).expect("the archive reads");
        let got = files.get(name).expect("the archive's entry is found");
        let got = String::from_utf8_lossy(got);
        assert!(
            got.contains("שלום"),
            "the bytes are the file's, not an offset short: {got}"
        );
    }

    #[test]
    fn a_deflated_entry_comes_back_byte_for_byte() {
        let content = doc(&para("שלום עולם", "")).into_bytes();
        let deflated = deflate(&content);
        let zip = build_zip(&[("word/document.xml", deflated.as_slice(), 8, None)], 0, 0);
        let files = unzip(&zip, None, DOCX_CEILING).expect("the deflated archive reads");
        assert_eq!(files.get("word/document.xml").unwrap(), &content);
    }

    #[test]
    fn the_ceiling_refuses_a_bomb_and_says_how_big_it_was() {
        let bomb = vec![0u8; 8 * MB];
        let compressed = deflate(&bomb);
        assert!(
            compressed.len() < 64 * 1024,
            "a plausible file: {}",
            compressed.len()
        );
        let small = Ceiling {
            entry: MB,
            total: 2 * MB,
        };
        let zip = build_zip(
            &[("word/document.xml", compressed.as_slice(), 8, None)],
            0,
            0,
        );
        let why = unzip(&zip, None, small).expect_err("a bomb is refused rather than inflated");
        assert!(why.contains("would decompress to"), "{why}");
        assert!(
            why.contains("word/document.xml"),
            "the sentence names the entry: {why}"
        );
        // The number in the sentence is the count at the moment of crossing,
        // not the size of the finished output — which is how this assertion
        // tells "stopped early" from "measured afterwards".
        let reported: f64 = why
            .split("would decompress to ")
            .nth(1)
            .and_then(|rest| rest.split(' ').next())
            .and_then(|n| n.parse().ok())
            .expect("a size a writer can read");
        assert!(reported < 4.0, "stopped early, not after the fact: {why}");
    }

    #[test]
    fn a_bomb_where_the_importer_never_looks_is_never_inflated() {
        let media = deflate(&vec![0u8; MB]);
        let xml = doc(&para("שלום", ""));
        let zip = build_zip(
            &[
                ("word/document.xml", xml.as_bytes(), 0, None),
                ("word/media/big.png", media.as_slice(), 8, Some(MB as u32)),
            ],
            0,
            0,
        );
        let small = Ceiling {
            entry: 256 * 1024,
            total: 512 * 1024,
        };
        let only = ["word/document.xml"];
        let files = unzip(&zip, Some(&only[..]), small).expect("only what the importer reads");
        assert_eq!(files.len(), 1, "nothing else is even decompressed");
    }

    #[test]
    fn an_archive_that_understates_its_size_is_still_refused_by_the_byte_count() {
        let big = deflate(&vec![0u8; MB]);
        let zip = build_zip(&[("word/document.xml", big.as_slice(), 8, Some(128))], 0, 0);
        let small = Ceiling {
            entry: 256 * 1024,
            total: MB,
        };
        let why = unzip(&zip, None, small).expect_err("a lying archive is refused");
        assert!(why.contains("would decompress to"), "{why}");
        assert!(
            !why.contains("128 bytes"),
            "not by the declared-size check: {why}"
        );
    }

    #[test]
    fn the_word_ceiling_leaves_room_for_a_real_sefer_and_is_not_unbounded() {
        const { assert!(ENTRY_CEILING >= 16 * MB) };
        const { assert!(TOTAL_CEILING <= 512 * MB) };
    }

    #[test]
    fn a_file_that_is_not_a_zip_or_has_no_document_is_a_sentence() {
        assert!(import_docx(&[]).unwrap_err().contains("not a zip file"));
        assert!(import_docx(&[1, 2, 3, 4, 5])
            .unwrap_err()
            .contains("not a zip file"));
        let no_document = stored_zip(&[("word/styles.xml", "<w:styles/>")]);
        let why = import_docx(&no_document).expect_err("no word/document.xml");
        assert!(why.contains("no word/document.xml"), "{why}");
        // Truncated in the middle: refused, not a panic on an out-of-range read.
        let mut cut = stored_zip(&[("word/document.xml", &doc(&para("א", "")))]);
        cut.truncate(cut.len() / 2);
        assert!(import_docx(&cut).is_err());
    }

    #[test]
    fn import_docx_reads_a_real_archive_into_markup() {
        let xml = doc(&para("שלום", ""));
        let zip = stored_zip(&[("word/document.xml", xml.as_str())]);
        let out = import_docx(&zip).expect("a stored .docx imports");
        assert_eq!(out.body, "שלום\n");
        assert!(out.dropped.is_empty());
    }

    #[test]
    fn a_document_but_not_a_word_document_is_a_sentence() {
        // A zip whose document.xml is not XML at all is still a verdict.
        let zip = stored_zip(&[("word/document.xml", "not xml at all")]);
        assert!(
            import_docx(&zip).is_ok(),
            "plain text is one paragraph of nothing, not a crash"
        );
    }

    #[test]
    fn a_heading_style_deeper_than_six_is_imported() {
        assert_eq!(heading_named("heading 10"), Some(10));
        assert_eq!(heading_named("Heading 30"), Some(30));
        assert_eq!(heading_named("heading"), None);
        let mut styles = Styles::new();
        styles.insert(
            "Deep".to_string(),
            StyleDef {
                name: "Deep".to_string(),
                based_on: None,
                outline_lvl: Some("29".to_string()),
                r_pr: None,
            },
        );
        assert_eq!(heading_level_of("Deep", &styles), Some(30));
    }
}
