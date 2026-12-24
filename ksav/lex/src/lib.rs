//! The lexical core of the engine's scan: the one Rust implementation of the
//! markup rules, shared by `ksav-engine` (the `scan`/`scanDoc`/`words`
//! services) and by the small in-editor wasm lexer (`ksav/lexwasm`).
//!
//! It has no typst, no server and no services — only the lexer and its facts —
//! so the editor can compile exactly this and nothing else. The JSON wire
//! serializer is the optional `json` feature (on for the engine, off for the
//! wasm module, which reads the facts straight out of memory).
//!
//! The rules here deliberately mirror the lexical core in `app/src/spans.ts`.
//! Byte offsets are used while scanning UTF-8; every recorded position is
//! carried as a UTF-16 offset as the scan advances, the form the service wire
//! and the editor use.

use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

#[cfg(feature = "json")]
use serde_json::{json, Value};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Context {
    Content,
    Code,
}

#[derive(Clone)]
pub struct Range {
    pub from: usize,
    pub to: usize,
    pub unterminated: bool,
}

#[derive(Clone)]
pub struct Delimiter {
    pub pos: usize,
    pub ch: u8,
    pub opener: bool,
    pub name: Arc<str>,
    pub structural: bool,
}

#[derive(Clone)]
pub struct Head {
    pub from: usize,
    pub name_from: usize,
    pub name_to: usize,
    pub hash: bool,
    pub ctx: Context,
}

#[derive(Clone)]
pub struct Frame {
    pub open: usize,
    pub close: usize,
    pub ctx: Context,
    pub name: Arc<str>,
}

#[derive(Clone, Copy)]
struct Open {
    pos: usize,
    /// UTF-16 position of `pos`, for the facts recorded in UTF-16.
    at: usize,
    ch: u8,
    restore: Context,
    structural: bool,
    frame: usize,
}

pub struct Facts {
    /// Length of the scanned text in UTF-16 code units.
    pub text_length: usize,
    pub comments: Vec<Range>,
    pub raws: Vec<Range>,
    pub strings: Vec<Range>,
    pub content_groups: Vec<Range>,
    pub closes: Vec<(usize, usize)>,
    pub heads: Vec<Head>,
    pub frames: Vec<Frame>,
    pub delims: Vec<Delimiter>,
    pub needs_recovery: bool,
}

const KEYWORDS: &[&str] = &[
    "let", "set", "show", "import", "include", "context", "return", "if", "else", "for", "while",
];

/// Length in bytes of the UTF-8 scalar whose lead byte is `b`.
#[inline]
fn scalar_len(b: u8) -> usize {
    if b < 0x80 {
        1
    } else if b < 0xe0 {
        2
    } else if b < 0xf0 {
        3
    } else {
        4
    }
}

/// UTF-16 code units of the scalar whose lead byte is `b`.
#[inline]
fn scalar_utf16(b: u8) -> usize {
    if b < 0xf0 {
        1
    } else {
        2
    }
}

/// The byte length of the newline scalar at `at`, or `None` when the scalar is
/// not a newline in Typst's sense: `\n`, vertical tab, form feed, `\r`, next
/// line, line separator, or paragraph separator.
#[inline]
fn newline_len(bytes: &[u8], at: usize) -> Option<usize> {
    match *bytes.get(at)? {
        b'\n' | 0x0b | 0x0c | b'\r' => Some(1),
        0xc2 if bytes.get(at + 1) == Some(&0x85) => Some(2),
        0xe2 if bytes.get(at + 1) == Some(&0x80)
            && matches!(bytes.get(at + 2), Some(&0xa8) | Some(&0xa9)) =>
        {
            Some(3)
        }
        _ => None,
    }
}

/// UTF-16 code units of `bytes`, which must begin and end on scalar boundaries.
#[inline]
fn utf16_width(bytes: &[u8]) -> usize {
    let mut width = 0;
    let mut i = 0;
    while i < bytes.len() {
        let lead = bytes[i];
        if lead < 0x80 {
            i += 1;
            width += 1;
        } else if lead < 0xe0 {
            i += 2;
            width += 1;
        } else if lead < 0xf0 {
            i += 3;
            width += 1;
        } else {
            i += 4;
            width += 2;
        }
    }
    width
}

/// Whether the scalar at `at` is a name character, and its byte length.
///
/// A name character is ASCII alphanumeric, `_`, or a Hebrew letter in
/// U+0590..=U+05FF, which is exactly two bytes (`0xD6 0x90..=0xBF` or
/// `0xD7 0x80..=0xBF`). Deciding that from the bytes keeps the hot loop off
/// `char` decoding (#443).
#[inline]
fn name_char_at(bytes: &[u8], at: usize) -> Option<usize> {
    let b = *bytes.get(at)?;
    if b < 0x80 {
        return (b.is_ascii_alphanumeric() || b == b'_').then_some(1);
    }
    let next = *bytes.get(at + 1)?;
    let hebrew = (b == 0xd6 && (0x90..=0xbf).contains(&next))
        || (b == 0xd7 && (0x80..=0xbf).contains(&next));
    hebrew.then_some(2)
}

/// Whether the scalar at `at` may start a name, and its byte length.
#[inline]
fn name_start_at(bytes: &[u8], at: usize) -> Option<usize> {
    let b = *bytes.get(at)?;
    if b < 0x80 {
        return (b.is_ascii_alphabetic() || b == b'_').then_some(1);
    }
    let next = *bytes.get(at + 1)?;
    let hebrew = (b == 0xd6 && (0x90..=0xbf).contains(&next))
        || (b == 0xd7 && (0x80..=0xbf).contains(&next));
    hebrew.then_some(2)
}

/// Whether the scalar ending at `at` is a name character.
#[inline]
fn name_char_before(bytes: &[u8], at: usize) -> bool {
    if at == 0 {
        return false;
    }
    let mut previous = at - 1;
    while previous > 0 && (bytes[previous] & 0xc0) == 0x80 {
        previous -= 1;
    }
    let b = bytes[previous];
    if b < 0x80 {
        b.is_ascii_alphanumeric() || b == b'_'
    } else {
        name_char_at(bytes, previous).is_some()
    }
}

/// Names are shared: a sefer has dozens of command names and tens of thousands
/// of frames, so each distinct name is allocated once per pass and cloned as an
/// `Arc` (#443). Most documents use only a handful of names, so a small linear
/// list serves them without a hash table allocation; past that it switches to
/// a map so a document with hundreds of distinct names stays linear overall.
struct NamePool<'a> {
    small: Vec<(&'a str, Arc<str>)>,
    large: Option<HashMap<&'a str, Arc<str>>>,
}

impl<'a> NamePool<'a> {
    fn new() -> Self {
        NamePool {
            small: Vec::new(),
            large: None,
        }
    }

    fn intern(&mut self, name: &'a str) -> Arc<str> {
        if let Some(map) = &self.large {
            if let Some(held) = map.get(name) {
                return Arc::clone(held);
            }
        } else {
            for (held, shared) in &self.small {
                if *held == name {
                    return Arc::clone(shared);
                }
            }
        }
        let shared: Arc<str> = Arc::from(name);
        match &mut self.large {
            Some(map) => {
                map.insert(name, Arc::clone(&shared));
            }
            None => {
                self.small.push((name, Arc::clone(&shared)));
                if self.small.len() > 32 {
                    let mut map = HashMap::with_capacity(64);
                    for (held, at) in self.small.drain(..) {
                        map.insert(held, at);
                    }
                    self.large = Some(map);
                }
            }
        }
        shared
    }
}

/// Whether the byte at `at` is escaped by an odd run of backslashes before it.
/// Only markup treats `\` as an escape; code does not.
#[inline]
fn escaped_before(bytes: &[u8], at: usize) -> bool {
    let mut i = at;
    let mut odd = false;
    while i > 0 && bytes[i - 1] == 92 {
        odd = !odd;
        i -= 1;
    }
    odd
}

/// The name/hash immediately before an opener, skipping complete groups that
/// have already closed. This is the byte-indexed equivalent of spans.ts's
/// `headBefore`; in particular, a numeric-start token is not a name.
fn head_before<'a>(text: &'a str, at: usize, open_of: &[u32], content: bool) -> (&'a str, bool) {
    let bytes = text.as_bytes();
    let mut j = at;
    loop {
        if j == 0 {
            return ("", false);
        }
        let mut prev = j - 1;
        while prev > 0 && (bytes[prev] & 0xc0) == 0x80 {
            prev -= 1;
        }
        let head = bytes[prev];
        if head == b')' || head == b']' {
            // Stored plus one, so the table's zero fill is "nothing opens here".
            let open = open_of[prev];
            if open != 0 {
                j = (open - 1) as usize;
                continue;
            }
        }
        let is_name = if head < 0x80 {
            head.is_ascii_alphanumeric() || head == b'_'
        } else {
            name_char_at(bytes, prev).is_some()
        };
        if !is_name {
            return if head == b'#' {
                ("", true)
            } else {
                ("", false)
            };
        }
        let end = j;
        let mut start = prev;
        while start > 0 {
            let mut before = start - 1;
            while before > 0 && (bytes[before] & 0xc0) == 0x80 {
                before -= 1;
            }
            let ok = if bytes[before] < 0x80 {
                let b = bytes[before];
                b.is_ascii_alphanumeric() || b == b'_'
            } else {
                name_char_at(bytes, before).is_some()
            };
            if !ok {
                break;
            }
            start = before;
        }
        if name_start_at(bytes, start).is_none() {
            return ("", false);
        }
        let hash =
            start > 0 && bytes[start - 1] == b'#' && !(content && escaped_before(bytes, start - 1));
        return (&text[start..end], hash);
    }
}

fn opener_for(c: u8) -> u8 {
    match c {
        b']' => b'[',
        b')' => b'(',
        b'}' => b'{',
        _ => 0,
    }
}

fn closer(c: u8) -> bool {
    matches!(c, b']' | b')' | b'}')
}

fn opener(c: u8) -> bool {
    matches!(c, b'[' | b'(' | b'{')
}

pub fn delimiter_char(c: u8) -> &'static str {
    match c {
        b'[' => "[",
        b'(' => "(",
        b'{' => "{",
        b']' => "]",
        b')' => ")",
        b'}' => "}",
        _ => unreachable!("not a delimiter"),
    }
}

/// A frame's `close` until it closes or the scan ends; replaced by the text's
/// UTF-16 length at the end of `scan_pass`.
const OPEN_CLOSE: usize = usize::MAX;

/// The shared empty name: closers and keyword frames have no command name.
fn empty_name() -> Arc<str> {
    static EMPTY: OnceLock<Arc<str>> = OnceLock::new();
    Arc::clone(EMPTY.get_or_init(|| Arc::from("")))
}

/// One past the closing backticks of the raw text opened at `start`, or `None`
/// when it is unterminated.
///
/// Typst's rule, not Markdown's: the closing run is the first `run` backticks in
/// a row, whatever follows them, and a run of exactly two is the empty raw text
/// with both delimiters adjacent. Comparing a whole slice at every byte was
/// also quadratic in the length of a long backtick run.
fn raw_end(bytes: &[u8], start: usize, run: usize) -> Option<usize> {
    if run == 2 {
        return Some(start + 2);
    }
    let mut found = 0usize;
    let mut at = start + run;
    while at < bytes.len() {
        if bytes[at] == b'`' {
            found += 1;
            if found == run {
                return Some(at + 1);
            }
        } else {
            found = 0;
        }
        at += 1;
    }
    None
}

/// Whether the `//` at `at` is the `//` of an `http://` or `https://` link
/// Typst lexes in markup rather than the start of a comment.
fn is_http_link_colon(bytes: &[u8], at: usize) -> bool {
    let before = &bytes[..at];
    before.ends_with(b"http:") || before.ends_with(b"https:")
}

/// One past the closing quote of the string starting at `open`, its end in
/// UTF-16, and the content range without the quotes.
///
/// `None` is impossible: an unclosed string runs to the end of the text, as it
/// does in Typst.
fn string_span(bytes: &[u8], open: usize, at: usize) -> (usize, usize, usize, usize) {
    let n = bytes.len();
    let mut j = open + 1;
    let mut inner = 0usize;
    while j < n {
        match bytes[j] {
            b'\\' => {
                j += 1;
                inner += 1;
                if j < n {
                    let lead = bytes[j];
                    inner += scalar_utf16(lead);
                    j += scalar_len(lead);
                }
            }
            b'"' => break,
            lead => {
                inner += scalar_utf16(lead);
                j += scalar_len(lead);
            }
        }
    }
    if j < n {
        (j + 1, at + 1 + inner + 1, at + 1, at + 1 + inner)
    } else {
        (n, at + 1 + inner, at + 1, at + 1 + inner)
    }
}

/// One past the end of the block comment opened at `start` (`/*`), counting
/// nested `/* … */` pairs the way Typst's lexer does.
///
/// Returns `None` when the comment runs to the end of the text.
fn block_comment_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut depth = 1usize;
    let mut state = 0u8;
    let mut at = start + 2;
    while at < bytes.len() {
        let c = bytes[at];
        at += 1;
        match (state, c) {
            (b'*', b'/') => {
                depth -= 1;
                if depth == 0 {
                    return Some(at);
                }
                state = 0;
            }
            (b'/', b'*') => {
                depth += 1;
                state = 0;
            }
            _ => state = c,
        }
    }
    None
}

fn push_range(out: &mut Vec<Range>, from: usize, to: usize, unterminated: bool) {
    out.push(Range {
        from,
        to,
        unterminated,
    });
}

/// Convert a [`Facts`] from UTF-16 offsets back to UTF-8 byte offsets.
///
/// `scan_pass` records UTF-16 positions (the service wire's and the editor's
/// coordinate); the engine's `words` service slices the text by byte, and used
/// to read byte offsets straight from the scan. This restores that reading
/// without slowing the scan itself (#443).
pub fn to_byte_offsets(text: &str, facts: &mut Facts) {
    if text.is_ascii() {
        return;
    }
    let units = text.encode_utf16().count();
    let mut map = vec![0u32; units + 1];
    let mut byte = 0usize;
    let mut utf16 = 0usize;
    for c in text.chars() {
        let width = c.len_utf16();
        for slot in &mut map[utf16..utf16 + width] {
            *slot = byte as u32;
        }
        byte += c.len_utf8();
        utf16 += width;
    }
    map[units] = byte as u32;
    let convert = |value: &mut usize| *value = map[*value] as usize;
    for range in facts
        .comments
        .iter_mut()
        .chain(&mut facts.raws)
        .chain(&mut facts.strings)
        .chain(&mut facts.content_groups)
    {
        convert(&mut range.from);
        convert(&mut range.to);
    }
    for (open, close) in &mut facts.closes {
        convert(open);
        convert(close);
    }
    for head in &mut facts.heads {
        convert(&mut head.from);
        convert(&mut head.name_from);
        convert(&mut head.name_to);
    }
    for frame in &mut facts.frames {
        convert(&mut frame.open);
        convert(&mut frame.close);
    }
    for delimiter in &mut facts.delims {
        convert(&mut delimiter.pos);
    }
}

/// One lexical pass whose offsets are UTF-8 byte offsets, for a caller that
/// slices `text`.
///
/// [`scan_pass`] answers the wire's coordinates (UTF-16 code units). Every
/// Rust reader that indexes or slices the document needs bytes; this is the
/// only entry point those readers should call, so that forgetting the
/// conversion — the bug #64/#68 found in `linked.rs` — cannot compile through
/// a familiar `scan_pass` name.
pub fn scan_bytes(text: &str, recover: bool) -> Facts {
    let mut facts = scan_pass(text, recover);
    to_byte_offsets(text, &mut facts);
    facts
}

/// One lexical pass. `recover` is the only difference between strict assembly
/// facts and the delimiter-lint pass: a mismatched closer pops one frame only
/// in recovery mode.
///
/// Every recorded position is already a UTF-16 code unit: the scan carries
/// both the byte position (`i`) and the UTF-16 position (`at`) as it goes, so
/// there is no conversion pass afterwards (#443).
pub fn scan_pass(text: &str, recover: bool) -> Facts {
    let bytes = text.as_bytes();
    let n = bytes.len();
    // Facts are proportional to the markup, not the prose; reserving a modest
    // share of the text up front keeps the vectors from re-copying megabytes of
    // records as they grow (#443).
    let mut facts = Facts {
        text_length: 0,
        comments: Vec::new(),
        raws: Vec::new(),
        strings: Vec::new(),
        content_groups: Vec::with_capacity(n / 48 + 8),
        closes: Vec::with_capacity(n / 48 + 8),
        heads: Vec::with_capacity(n / 64 + 8),
        frames: Vec::with_capacity(n / 48 + 8),
        delims: Vec::with_capacity(n / 24 + 8),
        needs_recovery: false,
    };
    let mut pool = NamePool::new();
    let mut stack: Vec<Open> = Vec::new();
    // `closer position → opener position + 1`, zero meaning none: a dense table
    // indexed by byte position. This was a `HashMap`, hashed on every opener's
    // backwards hop and on every matched closer; positions are a range known up
    // front, so a vector is both cheaper and smaller (#443).
    let mut open_of: Vec<u32> = vec![0; n + 1];
    let mut context = Context::Content;
    // depth, context to restore, frame index
    let mut code_line: Option<(usize, Context, usize)> = None;
    let mut i = 0usize;
    let mut at = 0usize;

    while i < n {
        let c = bytes[i];

        if let Some(width) = newline_len(bytes, i) {
            if let Some((depth, restore, frame)) = code_line {
                if stack.len() == depth {
                    context = restore;
                    facts.frames[frame].close = at;
                    code_line = None;
                }
            }
            i += width;
            at += 1;
            continue;
        }

        // Comments are recognized in both contexts and before strings/raws.
        if c == b'/' && i + 1 < n {
            if bytes[i + 1] == b'/'
                && !(context == Context::Content && is_http_link_colon(bytes, i))
            {
                let mut to = i;
                while to < n && newline_len(bytes, to).is_none() {
                    to += scalar_len(bytes[to]);
                }
                let width = utf16_width(&bytes[i..to]);
                push_range(&mut facts.comments, at, at + width, false);
                at += width;
                i = to;
                continue;
            }
            if bytes[i + 1] == b'*' {
                if let Some(to) = block_comment_end(bytes, i) {
                    let width = utf16_width(&bytes[i..to]);
                    push_range(&mut facts.comments, at, at + width, false);
                    at += width;
                    i = to;
                } else {
                    let width = utf16_width(&bytes[i..n]);
                    push_range(&mut facts.comments, at, at + width, true);
                    at += width;
                    break;
                }
                continue;
            }
        }

        // A raw block in either context: it is an expression too, so
        // `#לטך(```latex …```)` holds one in code, and a `)` or `"` inside it
        // is as inert there as a `]` is in content.
        if c == b'`' {
            let mut run = 1;
            while i + run < n && bytes[i + run] == b'`' {
                run += 1;
            }
            if let Some(end) = raw_end(bytes, i, run) {
                let width = utf16_width(&bytes[i..end]);
                push_range(&mut facts.raws, at, at + width, false);
                at += width;
                i = end;
            } else {
                let width = utf16_width(&bytes[i..n]);
                push_range(&mut facts.raws, at, at + width, true);
                at += width;
                break;
            }
            continue;
        }

        if context == Context::Content {
            if c == b'\\' {
                i += 1;
                at += 1;
                if i < n {
                    if bytes[i] == b'u' && bytes.get(i + 1) == Some(&b'{') {
                        // Typst's `\u{...}` escape is one token: the braces are
                        // not delimiters and the code point inside them is
                        // never markup.
                        let mut end = i + 2;
                        while end < n && bytes[end].is_ascii_alphanumeric() {
                            end += 1;
                        }
                        if end < n && bytes[end] == b'}' {
                            end += 1;
                        }
                        at += utf16_width(&bytes[i..end]);
                        i = end;
                    } else {
                        let lead = bytes[i];
                        i += scalar_len(lead);
                        at += scalar_utf16(lead);
                    }
                }
                continue;
            }
        } else if c == b'"' {
            let (end_i, end_at, from, to) = string_span(bytes, i, at);
            push_range(&mut facts.strings, from, to, false);
            at = end_at;
            i = end_i;
            continue;
        }

        if opener(c) {
            let (name, hash) = head_before(text, i, &open_of, context == Context::Content);
            let direct_hash = hash && name.is_empty();
            let name = pool.intern(name);
            let inner = if c == b'[' {
                Context::Content
            } else if context == Context::Code || (hash && (c == b'(' || direct_hash)) {
                Context::Code
            } else {
                context
            };
            let structural = c == b'[' || inner == Context::Code;
            let frame = facts.frames.len();
            facts.frames.push(Frame {
                open: at,
                close: OPEN_CLOSE,
                ctx: inner,
                name: Arc::clone(&name),
            });
            facts.delims.push(Delimiter {
                pos: at,
                ch: c,
                opener: true,
                name,
                structural,
            });
            stack.push(Open {
                pos: i,
                at,
                ch: c,
                restore: context,
                structural,
                frame,
            });
            context = inner;
            i += 1;
            at += 1;
            continue;
        }

        if closer(c) {
            let want = opener_for(c);
            // A bare `(` or `{` in prose is a character, and the matching stack
            // has to agree: a closer skips the non-structural frames it cannot
            // match, or a `]` met a `(` it could not match and the `[` around it
            // never closed (#405, #436). A `)` still closes a prose `(`, so
            // `(ג)` inside a body is unchanged.
            while stack
                .last()
                .is_some_and(|open| !open.structural && open.ch != want)
            {
                // The frame it was ends at the closer that dropped it, and a
                // text that had to skip is not a balanced one: both as in
                // `spans.ts`. Without the first, an unclosed prose `(` ran to
                // the end of the document.
                let open = stack.pop().expect("a last frame was just seen");
                facts.frames[open.frame].close = at;
                facts.needs_recovery = true;
            }
            let top = stack.last().copied();
            let structural = c == b']'
                || top.is_some_and(|open| open.ch == want && open.structural)
                || (top.is_none() && context == Context::Code)
                || (top.is_some_and(|open| open.ch != want) && context == Context::Code);
            facts.delims.push(Delimiter {
                pos: at,
                ch: c,
                opener: false,
                name: empty_name(),
                structural,
            });

            if top.is_some_and(|open| open.ch == want) {
                let open = stack.pop().expect("top exists");
                open_of[i] = (open.pos + 1) as u32;
                facts.closes.push((open.at, at));
                facts.frames[open.frame].close = at;
                if want == b'[' {
                    facts.content_groups.push(Range {
                        from: open.at + 1,
                        to: at,
                        unterminated: false,
                    });
                }
                context = open.restore;
            } else {
                // A `)` or `}` in prose is a character, not a closer of the `[`
                // around it: a stray one in a note's body leaves the body open
                // (#405).
                let stray_prose =
                    c != b']' && context == Context::Content && top.is_some_and(|o| o.structural);
                if !stray_prose && (top.is_some() || context != Context::Content) {
                    facts.needs_recovery = true;
                }
                if recover && !stray_prose {
                    if let Some(open) = stack.pop() {
                        facts.frames[open.frame].close = at;
                        context = open.restore;
                    } else {
                        context = Context::Content;
                    }
                }
            }
            if let Some((depth, restore, frame)) = code_line {
                if stack.len() < depth {
                    facts.frames[frame].close = at;
                    // A closer that dropped a frame the keyword line stood
                    // inside ends the keyword's code with it. Without this a
                    // strict pass left `context` in code past the line, and a
                    // window scan starting at the next line — knowing no
                    // history — read the same text as content.
                    context = restore;
                    code_line = None;
                }
            }
            i += 1;
            at += 1;
            continue;
        }

        if c == b'#' {
            let start = i + 1;
            if start < n {
                if bytes[start] == b'"' {
                    // `#"…"`: the hash puts the next token in code, where a
                    // quote opens a string literal and its brackets are inert.
                    let (end_i, end_at, from, to) = string_span(bytes, start, at + 1);
                    push_range(&mut facts.strings, from, to, false);
                    at = end_at;
                    i = end_i;
                    continue;
                }
                if let Some(first) = name_start_at(bytes, start) {
                    let mut end = start + first;
                    while end < n {
                        let Some(len) = name_char_at(bytes, end) else {
                            break;
                        };
                        end += len;
                    }
                    let width = utf16_width(&bytes[start..end]);
                    facts.heads.push(Head {
                        from: at,
                        name_from: at + 1,
                        name_to: at + 1 + width,
                        hash: true,
                        ctx: context,
                    });
                    if code_line.is_none()
                        && context == Context::Content
                        && end - start <= 7
                        && bytes[start..end].iter().all(|b| b.is_ascii_lowercase())
                        && KEYWORDS.contains(&&text[start..end])
                    {
                        let frame = facts.frames.len();
                        facts.frames.push(Frame {
                            open: at,
                            close: OPEN_CLOSE,
                            ctx: Context::Code,
                            name: empty_name(),
                        });
                        code_line = Some((stack.len(), context, frame));
                        context = Context::Code;
                    }
                    at += 1 + width;
                    i = end;
                    continue;
                }
            }
        }

        if context == Context::Code {
            if let Some(first) = name_start_at(bytes, i) {
                if !name_char_before(bytes, i) {
                    let mut end = i + first;
                    while end < n {
                        let Some(len) = name_char_at(bytes, end) else {
                            break;
                        };
                        end += len;
                    }
                    let mut next = end;
                    while next < n && matches!(bytes[next], b' ' | b'\t') {
                        next += 1;
                    }
                    let width = utf16_width(&bytes[i..end]);
                    if matches!(bytes.get(next), Some(b'(' | b'[')) {
                        facts.heads.push(Head {
                            from: at,
                            name_from: at,
                            name_to: at + width,
                            hash: false,
                            ctx: context,
                        });
                    }
                    at += width;
                    i = end;
                    continue;
                }
            }
        }

        let lead = c;
        i += scalar_len(lead);
        at += scalar_utf16(lead);
    }

    let text_length = at;
    for frame in &mut facts.frames {
        if frame.close == OPEN_CLOSE {
            frame.close = text_length;
        }
    }
    facts.text_length = text_length;
    facts.content_groups.sort_by_key(|group| group.from);
    facts
}

pub fn context_name(ctx: Context) -> &'static str {
    match ctx {
        Context::Content => "content",
        Context::Code => "code",
    }
}

/// Both lexical passes and the UTF-16 conversion, with the recovery pass run
/// only when the strict one says the text needs it.
///
/// The one place the passes are chosen: the JSON answer (`scan_text`) and the
/// wasm module's binary answer both start here, and both read the delimiter
/// list through [`ScanParts::merged_delims`].
pub struct ScanParts {
    pub strict: Facts,
    pub recovery: Option<Facts>,
    pub text_length: usize,
}

pub fn scan_parts(text: &str) -> ScanParts {
    let strict = scan_pass(text, false);
    // Balanced input uses the strict pass for the recovery-facing fields too.
    // Only a mismatched closer asks for the exceptional second pass.
    let recovery = strict.needs_recovery.then(|| scan_pass(text, true));
    let text_length = strict.text_length;
    ScanParts {
        strict,
        recovery,
        text_length,
    }
}

impl ScanParts {
    /// The pass whose comments and closers the answer carries.
    pub fn recovery(&self) -> &Facts {
        self.recovery.as_ref().unwrap_or(&self.strict)
    }

    /// #384: openers from the strict pass, closers from the recovery one.
    ///
    /// `spans.ts` reports exactly that split, and the reason is that the lint
    /// reads `frames` — which are strict — together with this list. Taking both
    /// halves from the recovery pass made the two fields contradict each other:
    /// on biurim-tos the recovery pass, mis-tracked into code, called a run of
    /// prose quotes a string and swallowed 1,254 characters, so this list lost
    /// 49 brackets that the `frames` next to it still had. The user-visible
    /// shape of that is a writer's parenthesis the editor never pairs.
    ///
    /// `frames` are strict because they describe the document as written; the
    /// closers are recovery because they are what the bracket lint matches
    /// against. A position is an opener or a closer according to its character
    /// alone, so the two halves cannot collide and a merge by position is exact.
    pub fn merged_delims(&self) -> Vec<&Delimiter> {
        let recovery = self.recovery();
        let mut merged: Vec<&Delimiter> = Vec::with_capacity(self.strict.delims.len());
        let mut openers = self.strict.delims.iter().filter(|d| d.opener).peekable();
        let mut closers = recovery.delims.iter().filter(|d| !d.opener).peekable();
        loop {
            let next = match (openers.peek(), closers.peek()) {
                (Some(o), Some(c)) => {
                    if o.pos <= c.pos {
                        openers.next()
                    } else {
                        closers.next()
                    }
                }
                (Some(_), None) => openers.next(),
                (None, Some(_)) => closers.next(),
                (None, None) => break,
            };
            if let Some(delimiter) = next {
                merged.push(delimiter);
            }
        }
        merged
    }
}

#[cfg(feature = "json")]
fn ranges_json(ranges: &[Range]) -> Vec<Value> {
    ranges
        .iter()
        .map(|range| {
            let mut value = json!({
                "from": range.from,
                "to": range.to,
            });
            if range.unterminated {
                value["unterminated"] = json!(true);
            }
            value
        })
        .collect()
}

/// The version-1 JSON wire answer the engine's `scan` service returns.
#[cfg(feature = "json")]
pub fn scan_text(text: &str) -> Value {
    let parts = scan_parts(text);
    let strict = &parts.strict;
    let recovery = parts.recovery();
    let merged = parts.merged_delims();

    let delims: Vec<Value> = merged
        .into_iter()
        .map(|delimiter| {
            json!({
                "pos": delimiter.pos,
                "ch": delimiter_char(delimiter.ch),
                "opener": delimiter.opener,
                "name": &*delimiter.name,
                "structural": delimiter.structural,
            })
        })
        .collect();
    let heads: Vec<Value> = strict
        .heads
        .iter()
        .map(|head| {
            json!({
                "from": head.from,
                "nameFrom": head.name_from,
                "nameTo": head.name_to,
                "hash": head.hash,
                "ctx": context_name(head.ctx),
            })
        })
        .collect();
    let frames: Vec<Value> = strict
        .frames
        .iter()
        .map(|frame| {
            json!({
                "open": frame.open,
                "close": frame.close,
                "ctx": context_name(frame.ctx),
                "name": &*frame.name,
            })
        })
        .collect();
    let closes: Vec<Value> = strict
        .closes
        .iter()
        .map(|&(open, close)| json!([open, close]))
        .collect();

    json!({
        "version": 1,
        "text_length": parts.text_length,
        "delims": delims,
        "comments": ranges_json(&recovery.comments),
        "strictComments": ranges_json(&strict.comments),
        "raws": ranges_json(&strict.raws),
        "strings": ranges_json(&strict.strings),
        "contentGroups": ranges_json(&strict.content_groups),
        "closes": closes,
        "heads": heads,
        "frames": frames,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The shared core's own guard: repeated scans of the same text are identical.
    #[test]
    fn scan_parts_is_deterministic() {
        let text = "#f(g[x]) // [c]\nאב😀";
        let a = scan_parts(text);
        let b = scan_parts(text);
        assert_eq!(a.text_length, b.text_length);
        assert_eq!(a.strict.delims.len(), b.strict.delims.len());
        assert_eq!(a.merged_delims().len(), b.merged_delims().len());
    }

    /// Typst nests `/* /* */ */`: the inner closer does not end the outer
    /// comment, and brackets inside the still-open comment are inert.
    #[test]
    fn a_block_comment_nests_and_hides_the_brackets_it_contains() {
        let text = "/* outer /* inner */ still [x] */ #f[a]";
        let facts = scan_pass(text, false);
        assert_eq!(facts.comments.len(), 1, "one comment, not two");
        assert_eq!(facts.comments[0].from, 0);
        let end = text.find(" #f").expect("the prose after the comment");
        assert_eq!(facts.comments[0].to, end);
        assert!(!facts.comments[0].unterminated);
        let delims: Vec<usize> = facts.delims.iter().map(|d| d.pos).collect();
        assert_eq!(delims.len(), 2, "only the brackets of #f[a]: {delims:?}");
        assert!(delims.iter().all(|&pos| pos > end));
    }

    #[test]
    fn an_unclosed_nested_block_comment_reaches_the_end_and_says_so() {
        let text = "/* outer /* inner */ still open";
        let facts = scan_pass(text, false);
        assert_eq!(facts.comments.len(), 1);
        assert!(facts.comments[0].unterminated);
        assert_eq!(facts.comments[0].to, facts.text_length);
    }

    /// Two backticks are Typst's empty raw text, not the opener of a block
    /// that swallows the closing bracket after them.
    #[test]
    fn two_backticks_are_an_empty_raw_and_do_not_swallow_the_next_bracket() {
        let text = "#f[``]";
        let facts = scan_pass(text, false);
        assert_eq!(facts.raws.len(), 1);
        assert_eq!(facts.raws[0].from, 3);
        assert_eq!(facts.raws[0].to, 5);
        assert!(!facts.raws[0].unterminated);
        assert_eq!(facts.closes, vec![(2, 5)]);
        assert_eq!(facts.frames[0].close, 5);
    }

    /// Inline raw closes at the first run of backticks, and a longer run is
    /// consumed from its start, not from its end.
    #[test]
    fn an_inline_raw_closes_at_the_first_backtick_it_meets() {
        let facts = scan_pass("`a``b`", false);
        assert_eq!(facts.raws.len(), 2);
        assert_eq!((facts.raws[0].from, facts.raws[0].to), (0, 3));
        assert_eq!((facts.raws[1].from, facts.raws[1].to), (3, 6));
        assert!(facts.raws.iter().all(|r| !r.unterminated));
    }

    #[test]
    fn a_block_raw_closed_by_a_longer_run_consumes_three_backticks_only() {
        let facts = scan_pass("```a````", false);
        assert_eq!(facts.raws.len(), 2);
        assert_eq!((facts.raws[0].from, facts.raws[0].to), (0, 7));
        assert_eq!((facts.raws[1].from, facts.raws[1].to), (7, 8));
        assert!(facts.raws[1].unterminated);
    }

    /// A colon before `//` starts a comment unless the two slashes belong to a
    /// Typst `http://` or `https://` link in markup.
    #[test]
    fn a_comment_after_a_colon_is_still_a_comment() {
        let text = "הערה:// לא [x]\n#f[א]";
        let facts = scan_pass(text, false);
        assert_eq!(facts.comments.len(), 1, "the comment after the colon");
        assert_eq!(facts.comments[0].from, 5);
        assert!(!facts.comments[0].unterminated);
        // The `[x]` inside the comment is inert; the next line's `#f[א]` is
        // the only group.
        assert_eq!(facts.frames.len(), 1);
        assert_eq!(facts.delims.len(), 2);
        assert!(facts.delims.iter().all(|d| &*d.name == "f" || !d.opener));
    }

    /// Code comments are always comments, even straight after a colon.
    #[test]
    fn a_comment_after_a_colon_in_code_is_still_a_comment() {
        let facts = scan_pass("#f(a://b)\n#g[c]", false);
        assert_eq!(facts.comments.len(), 1, "the comment in the argument list");
        assert_eq!(facts.comments[0].from, 5);
        // The `)` and the rest of the line were eaten by the comment, so the
        // `#f(` frame is still open at the end of the document.
        assert_eq!(&*facts.frames[0].name, "f");
        assert_eq!(facts.frames[0].close, facts.text_length);
        assert!(!facts.closes.iter().any(|&(open, _)| open == 2));
    }

    #[test]
    fn an_http_link_is_not_a_comment() {
        let facts = scan_pass("ראה http://example.com [x]", false);
        assert!(facts.comments.is_empty());
        assert_eq!(facts.frames.len(), 1);
    }

    /// `\u{5B}` is the escape for a literal `[`; its braces are not delimiters
    /// and the bracket inside it opens nothing.
    #[test]
    fn a_unicode_escape_is_one_token_and_opens_no_braces() {
        let text = "#הדגשה[א\\u{5B}ב]";
        let facts = scan_pass(text, false);
        let delims: Vec<(usize, u8, bool)> = facts
            .delims
            .iter()
            .map(|d| (d.pos, d.ch, d.opener))
            .collect();
        assert_eq!(
            facts.delims.len(),
            2,
            "only the content brackets: {delims:?}"
        );
        assert_eq!(facts.delims[0].ch, b'[');
        assert_eq!(facts.delims[1].ch, b']');
        assert_eq!(facts.frames.len(), 1);
        assert_eq!(facts.frames[0].close, facts.text_length - 1);
    }

    #[test]
    fn an_unclosed_unicode_escape_does_not_panic_or_eat_the_rest() {
        let facts = scan_pass("#f[\\u{5B]", false);
        assert_eq!(facts.frames.len(), 1);
        assert_eq!(facts.delims.last().map(|d| d.ch), Some(b']'));
    }

    /// In markup `#` puts the next token in code, so a string after it hides
    /// the brackets inside the quotes from the group around it.
    #[test]
    fn a_string_after_a_hash_hides_its_brackets_from_the_group_around_it() {
        let text = "#f[#\"a]b\" x]";
        let facts = scan_pass(text, false);
        assert_eq!(facts.strings.len(), 1);
        assert_eq!((facts.strings[0].from, facts.strings[0].to), (5, 8));
        assert_eq!(facts.frames.len(), 1);
        assert_eq!(facts.frames[0].open, 2);
        assert_eq!(facts.frames[0].close, 11);
        assert_eq!(facts.closes, vec![(2, 11)]);
    }

    /// Typst ends a line comment at any of its newline characters, and a CRLF
    /// line ends a `#let` frame at the `\r` rather than after the `\n`.
    #[test]
    fn a_line_comment_ends_before_a_crlf_not_after_it() {
        let text = "// א\r\nב";
        let facts = scan_pass(text, false);
        assert_eq!(facts.comments.len(), 1);
        assert_eq!(facts.comments[0].from, 0);
        assert_eq!(facts.comments[0].to, 4);
        assert!(!facts.comments[0].unterminated);
    }

    #[test]
    fn a_unicode_line_separator_ends_a_line_comment_too() {
        let text = "// א\u{2028}ב";
        let facts = scan_pass(text, false);
        assert_eq!(facts.comments.len(), 1);
        assert_eq!(facts.comments[0].from, 0);
        assert_eq!(facts.comments[0].to, 4);
    }

    #[test]
    fn a_keyword_line_ends_at_a_carriage_return() {
        let text = "#let x = 1\r\n#f[a]";
        let facts = scan_pass(text, false);
        assert_eq!(facts.frames[0].close, 10);
        // The `#f[a]` after the CRLF is content again, not inside `#let`.
        let last = facts.heads.last().expect("the #f head");
        assert_eq!(&text[last.name_from..last.name_to], "f");
        assert!(matches!(last.ctx, Context::Content));
    }

    /// An escaped `#` in markup is a character, not a call marker, so the
    /// `(` after the name it would have introduced is prose and the quotes in
    /// it are gershayim, not a string literal.
    #[test]
    fn an_escaped_hash_does_not_turn_a_paren_into_a_call() {
        let text = r#"\#foo("x")"#;
        let facts = scan_pass(text, false);
        assert!(
            facts.strings.is_empty(),
            "the quoted text is prose: {} strings",
            facts.strings.len()
        );
        assert_eq!(facts.frames.len(), 1);
        assert!(matches!(facts.frames[0].ctx, Context::Content));

        // Two backslashes are one literal backslash: the `#` after them is a
        // live hash, so the same parens do open code and do see a string.
        let live = r#"\\#foo("x")"#;
        let facts = scan_pass(live, false);
        assert_eq!(facts.strings.len(), 1);
        assert_eq!(
            &live[facts.strings[0].from as usize..facts.strings[0].to as usize],
            "x"
        );
    }

    /// `#f{...}` after a command name is a brace in prose, not a code block:
    /// Typst only enters code there for `#{...}`, a hash directly before the
    /// brace. The quotes inside stay gershayim.
    #[test]
    fn a_brace_after_a_command_name_is_not_a_code_block() {
        let text = "#f{\"x\"}";
        let facts = scan_pass(text, false);
        assert!(
            facts.strings.is_empty(),
            "the quotes are prose: {} strings",
            facts.strings.len()
        );
        assert_eq!(facts.frames.len(), 1);
        assert!(matches!(facts.frames[0].ctx, Context::Content));

        // A hash directly before the brace is a code block, and there the
        // same quotes do open a string literal.
        let code = "#{\"x\"}";
        let facts = scan_pass(code, false);
        assert_eq!(facts.strings.len(), 1);
        assert!(matches!(facts.frames[0].ctx, Context::Code));
    }

    /// A prose brace opened before a `#let` line is a frame the line sits
    /// inside; the stray `)` that drops it closes the keyword line too, and the
    /// text after it is prose again. Leaving the context in code made the
    /// whole scan read one thing and a window scan started on the next line
    /// another.
    #[test]
    fn a_stray_closer_that_ends_a_keyword_line_restores_content() {
        let text = "{ #let x = 1)\n#f \"x\"";
        let facts = scan_pass(text, false);
        let last = facts.heads.last().expect("the #f head");
        assert!(
            matches!(last.ctx, Context::Content),
            "the line after the keyword is prose"
        );
        assert!(
            facts.strings.is_empty(),
            "the quotes after #f are prose: {} strings",
            facts.strings.len()
        );
    }
}
