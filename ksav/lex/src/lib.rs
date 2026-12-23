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
//! Byte offsets are used while scanning UTF-8, then converted once to the
//! JavaScript UTF-16 offsets used by the service wire format.

use std::collections::HashMap;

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
    pub name: String,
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
    pub name: String,
}

#[derive(Clone, Copy)]
struct Open {
    pos: usize,
    ch: u8,
    restore: Context,
    structural: bool,
    frame: usize,
}

pub struct Facts {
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

fn is_name_start(c: char) -> bool {
    c.is_ascii_alphabetic() || ('\u{0590}'..='\u{05ff}').contains(&c) || c == '_'
}

fn is_name_char(c: char) -> bool {
    is_name_start(c) || c.is_ascii_digit()
}

fn char_before(text: &str, at: usize) -> Option<(usize, char)> {
    text[..at].char_indices().next_back()
}

fn char_at(text: &str, at: usize) -> Option<char> {
    text[at..].chars().next()
}

/// The name/hash immediately before an opener, skipping complete groups that
/// have already closed. This is the byte-indexed equivalent of spans.ts's
/// `headBefore`; in particular, a numeric-start token is not a name.
fn head_before(text: &str, at: usize, opener_of: &HashMap<usize, usize>) -> (String, bool) {
    let mut j = at;
    loop {
        let Some((prev, c)) = char_before(text, j) else {
            return (String::new(), false);
        };
        if matches!(c, ')' | ']') {
            if let Some(open) = opener_of.get(&prev) {
                j = *open;
                continue;
            }
        }
        if !is_name_char(c) {
            return if c == '#' {
                (String::new(), true)
            } else {
                (String::new(), false)
            };
        }

        let end = j;
        let mut start = prev;
        while let Some((before, c)) = char_before(text, start) {
            if !is_name_char(c) {
                break;
            }
            start = before;
        }
        let Some(first) = char_at(text, start) else {
            return (String::new(), false);
        };
        if !is_name_start(first) {
            return (String::new(), false);
        }
        let name = text[start..end].to_string();
        let hash = char_before(text, start).is_some_and(|(_, c)| c == '#');
        return (name, hash);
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

/// Convert only offsets that will be emitted. Sorting references lets one
/// forward UTF-8 walk handle nested frames and close pairs, whose end positions
/// are not in document order. Memory is proportional to the output facts, not
/// the length of a prose/raw/comment body; ASCII needs no conversion allocation.
pub fn utf16_offsets(text: &str, strict: &mut Facts, recovery: Option<&mut Facts>) -> usize {
    if text.is_ascii() {
        return text.len();
    }

    let mut offsets = Vec::new();
    for range in strict
        .comments
        .iter_mut()
        .chain(&mut strict.raws)
        .chain(&mut strict.strings)
        .chain(&mut strict.content_groups)
    {
        offsets.push(&mut range.from);
        offsets.push(&mut range.to);
    }
    for (open, close) in &mut strict.closes {
        offsets.push(open);
        offsets.push(close);
    }
    for head in &mut strict.heads {
        offsets.push(&mut head.from);
        offsets.push(&mut head.name_from);
        offsets.push(&mut head.name_to);
    }
    for frame in &mut strict.frames {
        offsets.push(&mut frame.open);
        offsets.push(&mut frame.close);
    }
    // #384: the reply's openers now come from `strict.delims` and its closers
    // from `recovery.delims`, so both lists carry offsets that have to be
    // converted. Converting only the recovery ones left every opener reported in
    // **bytes** beside closers reported in UTF-16 — a five-character shift on the
    // first Hebrew heading — which `scanners.mjs` caught on three documents.
    if let Some(recovery) = recovery {
        for range in &mut recovery.comments {
            offsets.push(&mut range.from);
            offsets.push(&mut range.to);
        }
        for delimiter in &mut recovery.delims {
            offsets.push(&mut delimiter.pos);
        }
    }
    for delimiter in &mut strict.delims {
        offsets.push(&mut delimiter.pos);
    }
    convert_utf16_offsets(text, offsets)
}

fn convert_utf16_offsets(text: &str, mut offsets: Vec<&mut usize>) -> usize {
    offsets.sort_unstable_by_key(|offset| **offset);
    let mut chars = text.chars();
    let mut byte = 0;
    let mut utf16 = 0;
    for offset in offsets {
        while byte < *offset {
            let c = chars.next().expect("scan offset is within the text");
            byte += c.len_utf8();
            utf16 += c.len_utf16();
        }
        debug_assert_eq!(byte, *offset, "scan offset is a scalar boundary");
        *offset = utf16;
    }
    utf16 + chars.map(char::len_utf16).sum::<usize>()
}

fn raw_end(text: &str, start: usize, run: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut at = start + run;
    while at + run <= bytes.len() {
        if bytes[at..at + run] == bytes[start..start + run]
            && (at + run == bytes.len() || bytes[at + run] != b'`')
        {
            return Some(at + run);
        }
        at += 1;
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

/// One lexical pass. `recover` is the only difference between strict assembly
/// facts and the delimiter-lint pass: a mismatched closer pops one frame only
/// in recovery mode.
pub fn scan_pass(text: &str, recover: bool) -> Facts {
    let bytes = text.as_bytes();
    let n = bytes.len();
    let mut facts = Facts {
        comments: Vec::new(),
        raws: Vec::new(),
        strings: Vec::new(),
        content_groups: Vec::new(),
        closes: Vec::new(),
        heads: Vec::new(),
        frames: Vec::new(),
        delims: Vec::new(),
        needs_recovery: false,
    };
    let mut stack: Vec<Open> = Vec::new();
    let mut opener_of: HashMap<usize, usize> = HashMap::new();
    let mut context = Context::Content;
    // depth, context to restore, frame index
    let mut code_line: Option<(usize, Context, usize)> = None;
    let mut i = 0;

    while i < n {
        let c = bytes[i];

        if c == b'\n' {
            if let Some((depth, restore, frame)) = code_line {
                if stack.len() == depth {
                    context = restore;
                    facts.frames[frame].close = i;
                    code_line = None;
                }
            }
            i += 1;
            continue;
        }

        // Comments are recognized in both contexts and before strings/raws.
        if c == b'/' && i + 1 < n {
            if bytes[i + 1] == b'/' && (i == 0 || bytes[i - 1] != b':') {
                let to = text[i..].find('\n').map_or(n, |at| i + at);
                push_range(&mut facts.comments, i, to, false);
                i = to;
                continue;
            }
            if bytes[i + 1] == b'*' {
                if let Some(end) = text[i + 2..].find("*/") {
                    let to = i + 2 + end + 2;
                    push_range(&mut facts.comments, i, to, false);
                    i = to;
                } else {
                    push_range(&mut facts.comments, i, n, true);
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
            if let Some(end) = raw_end(text, i, run) {
                push_range(&mut facts.raws, i, end, false);
                i = end;
            } else {
                push_range(&mut facts.raws, i, n, true);
                break;
            }
            continue;
        }

        if context == Context::Content {
            if c == b'\\' {
                i += 1;
                if i < n {
                    i += text[i..].chars().next().map_or(1, char::len_utf8);
                }
                continue;
            }
        } else if c == b'"' {
            let mut j = i + 1;
            while j < n {
                match bytes[j] {
                    b'\\' => {
                        j += 1;
                        if j < n {
                            j += text[j..].chars().next().map_or(1, char::len_utf8);
                        }
                    }
                    b'"' => break,
                    _ => j += text[j..].chars().next().map_or(1, char::len_utf8),
                }
            }
            push_range(&mut facts.strings, i + 1, j.min(n), false);
            i = if j < n { j + 1 } else { n };
            continue;
        }

        if opener(c) {
            let (name, hash) = head_before(text, i, &opener_of);
            let inner = if c == b'[' {
                Context::Content
            } else if context == Context::Code || hash {
                Context::Code
            } else {
                context
            };
            let structural = c == b'[' || inner == Context::Code;
            let frame = facts.frames.len();
            facts.frames.push(Frame {
                open: i,
                close: n,
                ctx: inner,
                name: name.clone(),
            });
            facts.delims.push(Delimiter {
                pos: i,
                ch: c,
                opener: true,
                name,
                structural,
            });
            stack.push(Open {
                pos: i,
                ch: c,
                restore: context,
                structural,
                frame,
            });
            context = inner;
            i += 1;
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
                facts.frames[open.frame].close = i;
                facts.needs_recovery = true;
            }
            let top = stack.last().copied();
            let structural = c == b']'
                || top.is_some_and(|open| open.ch == want && open.structural)
                || (top.is_none() && context == Context::Code)
                || (top.is_some_and(|open| open.ch != want) && context == Context::Code);
            facts.delims.push(Delimiter {
                pos: i,
                ch: c,
                opener: false,
                name: String::new(),
                structural,
            });

            if top.is_some_and(|open| open.ch == want) {
                let open = stack.pop().expect("top exists");
                opener_of.insert(i, open.pos);
                facts.closes.push((open.pos, i));
                facts.frames[open.frame].close = i;
                if want == b'[' {
                    facts.content_groups.push(Range {
                        from: open.pos + 1,
                        to: i,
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
                        facts.frames[open.frame].close = i;
                        context = open.restore;
                    } else {
                        context = Context::Content;
                    }
                }
            }
            if let Some((depth, restore, frame)) = code_line {
                if stack.len() < depth {
                    facts.frames[frame].close = i;
                    // `restore` is already reflected by the closer's branch;
                    // keep it named here to document the tuple's role.
                    let _ = restore;
                    code_line = None;
                }
            }
            i += 1;
            continue;
        }

        if c == b'#' {
            let start = i + 1;
            if start < n {
                if let Some(first) = char_at(text, start) {
                    if is_name_start(first) {
                        let mut end = start + first.len_utf8();
                        while end < n {
                            let Some(ch) = char_at(text, end) else { break };
                            if !is_name_char(ch) {
                                break;
                            }
                            end += ch.len_utf8();
                        }
                        facts.heads.push(Head {
                            from: i,
                            name_from: start,
                            name_to: end,
                            hash: true,
                            ctx: context,
                        });
                        if code_line.is_none()
                            && context == Context::Content
                            && end - start <= 7
                            && text[start..end].bytes().all(|b| b.is_ascii_lowercase())
                            && KEYWORDS.contains(&&text[start..end])
                        {
                            let frame = facts.frames.len();
                            facts.frames.push(Frame {
                                open: i,
                                close: n,
                                ctx: Context::Code,
                                name: String::new(),
                            });
                            code_line = Some((stack.len(), context, frame));
                            context = Context::Code;
                        }
                        i = end;
                        continue;
                    }
                }
            }
        }

        if context == Context::Code {
            if let Some(current) = char_at(text, i) {
                if is_name_start(current)
                    && !char_before(text, i).is_some_and(|(_, previous)| is_name_char(previous))
                {
                    let mut end = i + current.len_utf8();
                    while end < n {
                        let Some(ch) = char_at(text, end) else { break };
                        if !is_name_char(ch) {
                            break;
                        }
                        end += ch.len_utf8();
                    }
                    let mut next = end;
                    while next < n && matches!(bytes[next], b' ' | b'\t') {
                        next += 1;
                    }
                    if matches!(bytes.get(next), Some(b'(' | b'[')) {
                        facts.heads.push(Head {
                            from: i,
                            name_from: i,
                            name_to: end,
                            hash: false,
                            ctx: context,
                        });
                    }
                    i = end;
                    continue;
                }
            }
        }

        i += text[i..].chars().next().map_or(1, char::len_utf8);
    }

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
    let mut strict = scan_pass(text, false);
    // Balanced input uses the strict pass for the recovery-facing fields too.
    // Only a mismatched closer asks for the exceptional second pass.
    let mut recovery = strict.needs_recovery.then(|| scan_pass(text, true));
    let text_length = utf16_offsets(text, &mut strict, recovery.as_mut());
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
                "name": delimiter.name,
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
                "name": frame.name,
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
}
