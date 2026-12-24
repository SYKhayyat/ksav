//! The stateful scan service (#238, #443): one open document, kept edit by
//! edit, rescanned by the window the edit changed and spliced into the previous
//! answer.
//!
//! # Why
//!
//! `scan.rs` answers *what is the markup of this text* from nothing, and it is
//! the only answer the engine had. On the typing path the editor asked that
//! whole-document question on every keystroke: 22–81 ms at the size of a real
//! sefer, and the TypeScript scanner that did the same thing alongside it had
//! to keep the same rules in a second place (#443). The measurement
//! (`decisions/2026-12-22-typing-path-measurement.md`) settled the shape: the
//! editor sends only the edit, the engine re-reads the line(s) the edit touched
//! — 0.05 ms of engine time — and the client applies the splice to its cached
//! answer.
//!
//! # The protocol
//!
//! Reached through the existing `scan` service, distinguished by a `doc` key:
//!
//! - `{ "doc": key, "text": "…" }` opens (or replaces) the document and answers
//!   the same whole wire payload `scan.rs` has always answered.
//! - `{ "doc": key, "edit": { "from", "to", "insert" } }` — UTF-16 offsets, as
//!   everywhere on this wire — answers either
//!   `{ "changed": true, "text_length", "head", "tail", "shift", "window": {…} }`
//!   (the window rescanned, the client splices) or
//!   `{ "changed": false, …the whole wire payload… }` when the window could not
//!   be shown safe and the document was scanned whole.
//! - `{ "doc": key, "close": true }` forgets the document.
//! - `{ "doc": key }` reads the held answer whole.
//!
//! A request with no `doc` is the stateless whole-document scan and is handled
//! by `scan.rs` exactly as before.
//!
//! # The splice, and why it is exact
//!
//! `head` and `tail` are line boundaries in the **old** text (UTF-16), and in
//! the new text the corresponding window is `[head, head + window.text_length)`;
//! everything from `tail` on moved by `shift` (the UTF-16 length change). Old
//! facts whose `from`/`pos`/`open` is below `head` are kept; old facts from
//! `tail` on are moved by `shift`; the window's own facts replace everything in
//! between. That is `spans.ts`'s splice, and the tests here and in
//! `tests/scan_incremental.rs` hold it to a fresh whole scan after chained
//! random edits.
//!
//! The splice is only taken when two checks pass:
//!
//! 1. **The old answer is at rest on both boundaries.** No frame, comment, raw,
//!    string, content group, close pair or head crosses `head` or `tail` (a
//!    fact that overlaps the window without lying wholly inside it). A bare
//!    `(` in prose runs to the end of the document as a frame, so a document
//!    with one open before the edit takes the whole-scan fallback — the same
//!    condition `spans.ts`'s lexer used for its "safe newline" points.
//! 2. **The window's own answer does not run off its right edge.** Unless the
//!    window reaches the end of the document, an unterminated comment, raw,
//!    string or frame inside it could close after the window, where a whole
//!    scan would have closed it and a window scan cannot see it.
//!
//! Either check failing is not an error: the service scans the whole new text
//! and answers `changed: false`.
//!
//! # Offsets
//!
//! In and out, UTF-16 — the editor's — exactly as `scan.rs` and `noteindex.rs`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::scan::{context_name, delimiter_char, scan_utf16, Delimiter, Facts, Frame, Head, Range};
use crate::services::Reply;

/// The wire facts of one scan, in UTF-16 offsets, owned so they can be spliced.
///
/// Its [`Snapshot::payload`] is byte-for-byte the payload `scan.rs` answers for
/// the same text; `scandoc::tests::the_snapshot_payload_is_the_stateless_answer`
/// is what keeps the two from drifting while both live in the crate.
#[derive(Clone)]
pub(crate) struct Snapshot {
    pub(crate) text_length: usize,
    /// The strict pass found a mismatched closer, so the whole-document
    /// recovery pass may have read the text after it differently from a scan
    /// that starts mid-document. Such a document is never spliced: an edited
    /// window would start with a fresh recovery history and disagree about
    /// facts (a closer's `structural` flag, for one) after an earlier stray
    /// closer.
    pub(crate) needs_recovery: bool,
    pub(crate) delims: Vec<Delimiter>,
    /// Recovery-pass comments — the `comments` field on the wire.
    pub(crate) comments: Vec<Range>,
    pub(crate) strict_comments: Vec<Range>,
    pub(crate) raws: Vec<Range>,
    pub(crate) strings: Vec<Range>,
    pub(crate) content_groups: Vec<Range>,
    pub(crate) closes: Vec<(usize, usize)>,
    pub(crate) heads: Vec<Head>,
    pub(crate) frames: Vec<Frame>,
}

impl Snapshot {
    /// The whole answer for `text`, built the way `scan.rs::scan_text` builds
    /// it: a strict pass, and a recovery pass only when the strict one says it
    /// needed one; openers from the strict pass and closers from the recovery
    /// pass merged by position (#384).
    pub(crate) fn of(text: &str) -> Snapshot {
        let strict = scan_utf16(text, false);
        let recovery = strict.needs_recovery.then(|| scan_utf16(text, true));
        let text_length = strict.text_length;
        let (comments, recovery_delims) = match recovery {
            Some(rec) => (rec.comments, Some(rec.delims)),
            None => (strict.comments.clone(), None),
        };
        let Facts {
            text_length: _,
            comments: strict_comments,
            raws,
            strings,
            content_groups,
            closes,
            heads,
            frames,
            delims,
            needs_recovery,
        } = strict;
        let (mut openers, mut closers): (Vec<Delimiter>, Vec<Delimiter>) = match recovery_delims {
            Some(rec_delims) => (
                delims.into_iter().filter(|d| d.opener).collect(),
                rec_delims.into_iter().filter(|d| !d.opener).collect(),
            ),
            None => delims.into_iter().partition(|d| d.opener),
        };
        let delims = merge_delims(&mut openers, &mut closers);
        Snapshot {
            text_length,
            needs_recovery,
            delims,
            comments,
            strict_comments,
            raws,
            strings,
            content_groups,
            closes,
            heads,
            frames,
        }
    }

    /// The wire payload: the same keys and the same JSON as `scan.rs::scan_text`.
    pub(crate) fn payload(&self) -> Value {
        let delims: Vec<Value> = self
            .delims
            .iter()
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
        let heads: Vec<Value> = self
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
        let frames: Vec<Value> = self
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
        let closes: Vec<Value> = self
            .closes
            .iter()
            .map(|&(open, close)| json!([open, close]))
            .collect();
        json!({
            "version": 1,
            "text_length": self.text_length,
            "delims": delims,
            "comments": ranges_json(&self.comments),
            "strictComments": ranges_json(&self.strict_comments),
            "raws": ranges_json(&self.raws),
            "strings": ranges_json(&self.strings),
            "contentGroups": ranges_json(&self.content_groups),
            "closes": closes,
            "heads": heads,
            "frames": frames,
        })
    }
}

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

/// Strict openers and recovery closers merged into one ascending list. A
/// position is an opener or a closer by its character alone, so the two halves
/// cannot collide and the merge is exact.
#[allow(clippy::ptr_arg)]
fn merge_delims(openers: &mut Vec<Delimiter>, closers: &mut Vec<Delimiter>) -> Vec<Delimiter> {
    openers.sort_by_key(|d| d.pos);
    closers.sort_by_key(|d| d.pos);
    let mut out = Vec::with_capacity(openers.len() + closers.len());
    let (mut i, mut j) = (0, 0);
    while i < openers.len() || j < closers.len() {
        let take_opener = match (openers.get(i), closers.get(j)) {
            (Some(o), Some(c)) => o.pos <= c.pos,
            (Some(_), None) => true,
            _ => false,
        };
        if take_opener {
            out.push(openers[i].clone());
            i += 1;
        } else {
            out.push(closers[j].clone());
            j += 1;
        }
    }
    out
}

fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// The byte offset of a UTF-16 offset in `text`, or `None` when it is past the
/// end or lands inside a surrogate pair.
fn byte_of_utf16(text: &str, off: usize) -> Option<usize> {
    let mut seen = 0;
    for (at, ch) in text.char_indices() {
        if seen == off {
            return Some(at);
        }
        seen += ch.len_utf16();
        if seen > off {
            return None;
        }
    }
    (seen == off).then_some(text.len())
}

/// Whether every fact of `old` that touches `[head, tail)` lies wholly inside it.
///
/// A fact crossing a boundary would be described differently by a scan that
/// started at `head` with no history, or one that stopped at `tail` — so this
/// is what makes the window's answer the whole document's answer for that
/// stretch.
fn old_window_is_safe(old: &Snapshot, head: usize, tail: usize, old_len: usize) -> bool {
    let crosses = |a: usize, b: usize| a < tail && b > head && !(a >= head && b <= tail);
    // A frame's `close` and a close pair's end are the closer character itself,
    // so one standing at `head` is inside the window and the fact crosses it.
    if old.frames.iter().any(|f| crosses(f.open, f.close + 1)) {
        return false;
    }
    // An unterminated range runs to the end of the text, so an edit at its
    // right edge — a newline after it, then text typed on the next line — is
    // still inside it: the whole scan extends the range over what was typed
    // while a splice would keep the old end.
    let crosses_range = |r: &Range| {
        // A string or raw that runs to the end of the text is open even when
        // the scan did not flag it `unterminated` (strings carry no flag).
        if r.unterminated || r.to >= old_len {
            let inside = r.from >= head && r.to <= tail;
            r.from < tail && r.to >= head && !inside
        } else {
            crosses(r.from, r.to)
        }
    };
    if old
        .comments
        .iter()
        .chain(&old.strict_comments)
        .chain(&old.raws)
        .chain(&old.strings)
        .chain(&old.content_groups)
        .any(crosses_range)
    {
        return false;
    }
    if old.closes.iter().any(|&(a, b)| crosses(a, b + 1)) {
        return false;
    }
    if old
        .heads
        .iter()
        .any(|h| crosses(h.from, h.name_to.max(h.from + 1)))
    {
        return false;
    }
    true
}

/// Whether the window's own scan ends cleanly at its right edge.
///
/// When the window does not reach the end of the document, a comment, raw,
/// string or frame still open at the window's end could be closed by text
/// after the window — where the whole scan would have seen it close. The
/// window scan cannot, so that edit is answered whole instead.
fn new_window_is_safe(win: &Snapshot, reaches_document_end: bool) -> bool {
    if reaches_document_end {
        return true;
    }
    if win.comments.iter().any(|c| c.unterminated) {
        return false;
    }
    if win.raws.iter().any(|r| r.unterminated) {
        return false;
    }
    if win.strings.iter().any(|s| s.to >= win.text_length) {
        return false;
    }
    if win.frames.iter().any(|f| f.close >= win.text_length) {
        return false;
    }
    true
}

fn shift_range(range: &Range, delta: i64) -> Range {
    Range {
        from: (range.from as i64 + delta).max(0) as usize,
        to: (range.to as i64 + delta).max(0) as usize,
        unterminated: range.unterminated,
    }
}

fn splice_ranges(
    old: &[Range],
    win: &[Range],
    head: usize,
    tail: usize,
    delta: i64,
    old_len: usize,
) -> Vec<Range> {
    let mut out = Vec::new();
    for range in old {
        if range.from < head {
            out.push(range.clone());
        }
    }
    for range in win {
        out.push(shift_range(range, head as i64));
    }
    // When the window reaches the end of the old text there is no suffix to
    // keep. A zero-length range may sit exactly at `old_len` (an unclosed
    // string at the very end has `from == to == text_length`); keeping it as
    // well as the window's copy would duplicate the fact.
    if tail < old_len {
        for range in old {
            if range.from >= tail {
                out.push(shift_range(range, delta));
            }
        }
    }
    out
}

fn splice_offsets(old: &[Head], win: &[Head], head: usize, tail: usize, delta: i64) -> Vec<Head> {
    let shift = |h: &Head, by: i64| Head {
        from: (h.from as i64 + by).max(0) as usize,
        name_from: (h.name_from as i64 + by).max(0) as usize,
        name_to: (h.name_to as i64 + by).max(0) as usize,
        hash: h.hash,
        ctx: h.ctx,
    };
    let mut out = Vec::new();
    for h in old {
        if h.from < head {
            out.push(h.clone());
        }
    }
    for h in win {
        out.push(shift(h, head as i64));
    }
    for h in old {
        if h.from >= tail {
            out.push(shift(h, delta));
        }
    }
    out
}

fn splice_frames(
    old: &[Frame],
    win: &[Frame],
    head: usize,
    tail: usize,
    delta: i64,
    old_len: usize,
    new_len: usize,
) -> Vec<Frame> {
    let shift = |f: &Frame, by: i64| Frame {
        open: (f.open as i64 + by).max(0) as usize,
        close: (f.close as i64 + by).max(0) as usize,
        ctx: f.ctx,
        name: f.name.clone(),
    };
    let mut out = Vec::new();
    for f in old {
        if f.open < head {
            // An unclosed frame's `close` is the text's length, not a position.
            // A prefix frame the window did not reach keeps that sentinel, and
            // it has to be re-stamped or the same scan from nothing would say
            // the new length while this one said the old.
            if f.close == old_len && old_len != new_len {
                out.push(Frame {
                    open: f.open,
                    close: new_len,
                    ctx: f.ctx,
                    name: f.name.clone(),
                });
            } else {
                out.push(f.clone());
            }
        }
    }
    for f in win {
        out.push(shift(f, head as i64));
    }
    for f in old {
        if f.open >= tail {
            out.push(shift(f, delta));
        }
    }
    out
}

fn splice_closes(
    old: &[(usize, usize)],
    win: &[(usize, usize)],
    head: usize,
    tail: usize,
    delta: i64,
) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    for &(a, b) in old {
        if a < head {
            out.push((a, b));
        }
    }
    for &(a, b) in win {
        out.push((a + head, b + head));
    }
    for &(a, b) in old {
        if a >= tail {
            out.push((
                (a as i64 + delta).max(0) as usize,
                (b as i64 + delta).max(0) as usize,
            ));
        }
    }
    out
}

fn splice_delims(
    old: &[Delimiter],
    win: &[Delimiter],
    head: usize,
    tail: usize,
    delta: i64,
) -> Vec<Delimiter> {
    let shift = |d: &Delimiter, by: i64| Delimiter {
        pos: (d.pos as i64 + by).max(0) as usize,
        ch: d.ch,
        opener: d.opener,
        name: d.name.clone(),
        structural: d.structural,
    };
    let mut out = Vec::new();
    for d in old {
        if d.pos < head {
            out.push(d.clone());
        }
    }
    for d in win {
        out.push(shift(d, head as i64));
    }
    for d in old {
        if d.pos >= tail {
            out.push(shift(d, delta));
        }
    }
    out
}

/// The whole answer after an edit, from the previous answer and the window's,
/// with `tail`/`delta` in the old text's coordinates.
fn splice(
    old: &Snapshot,
    win: &Snapshot,
    head: usize,
    tail: usize,
    delta: i64,
    new_len: usize,
) -> Snapshot {
    let old_len = old.text_length;
    Snapshot {
        text_length: new_len,
        needs_recovery: old.needs_recovery || win.needs_recovery,
        delims: splice_delims(&old.delims, &win.delims, head, tail, delta),
        comments: splice_ranges(&old.comments, &win.comments, head, tail, delta, old_len),
        strict_comments: splice_ranges(
            &old.strict_comments,
            &win.strict_comments,
            head,
            tail,
            delta,
            old_len,
        ),
        raws: splice_ranges(&old.raws, &win.raws, head, tail, delta, old_len),
        strings: splice_ranges(&old.strings, &win.strings, head, tail, delta, old_len),
        content_groups: splice_ranges(
            &old.content_groups,
            &win.content_groups,
            head,
            tail,
            delta,
            old_len,
        ),
        closes: splice_closes(&old.closes, &win.closes, head, tail, delta),
        heads: splice_offsets(&old.heads, &win.heads, head, tail, delta),
        frames: splice_frames(
            &old.frames,
            &win.frames,
            head,
            tail,
            delta,
            old_len,
            new_len,
        ),
    }
}

/// One open document: its text and the whole answer of its last scan.
struct DocScan {
    text: String,
    snapshot: Snapshot,
}

impl DocScan {
    fn new(text: String) -> DocScan {
        let snapshot = Snapshot::of(&text);
        DocScan { text, snapshot }
    }

    /// Apply one UTF-16 edit and answer the changed window or the whole text.
    fn edit(&mut self, from: usize, to: usize, insert: &str) -> Result<Value, String> {
        if from > to {
            return Err("an edit must not end before it starts".to_owned());
        }
        let old = std::mem::take(&mut self.text);
        let byte_from = byte_of_utf16(&old, from)
            .ok_or_else(|| format!("offset {from} is not a position in the document"))?;
        let byte_to = byte_of_utf16(&old, to)
            .ok_or_else(|| format!("offset {to} is not a position in the document"))?;
        if byte_from > byte_to {
            return Err("an edit must not end before it starts".to_owned());
        }

        // The window: from the start of the line the edit starts on to the end
        // of the line it ends on, newline included. A plain keystroke therefore
        // rescans one line.
        let head_byte = old[..byte_from].rfind('\n').map_or(0, |at| at + 1);
        let tail_byte = old[byte_to..]
            .find('\n')
            .map_or(old.len(), |at| byte_to + at + 1);
        let head = utf16_len(&old[..head_byte]);
        let tail = utf16_len(&old[..tail_byte]);
        let old_len = self.snapshot.text_length;

        let mut new_text = String::with_capacity(old.len() + insert.len());
        new_text.push_str(&old[..byte_from]);
        new_text.push_str(insert);
        new_text.push_str(&old[byte_to..]);
        let new_len = utf16_len(&new_text);
        let delta = new_len as i64 - old_len as i64;

        let mut window_text = String::with_capacity(tail_byte - head_byte + insert.len());
        window_text.push_str(&old[head_byte..byte_from]);
        window_text.push_str(insert);
        window_text.push_str(&old[byte_to..tail_byte]);

        let whole = |text: String| -> (String, Snapshot, Value) {
            let snapshot = Snapshot::of(&text);
            let mut payload = snapshot.payload();
            if let Value::Object(object) = &mut payload {
                object.insert("changed".to_owned(), Value::Bool(false));
            }
            (text, snapshot, payload)
        };

        // A structural delimiter changes the context every head after it is
        // read in, and that context can reach past the edited line. The scan
        // is cheap enough on the few keys that type a bracket or a brace, so
        // those edits are answered whole.
        let structural = |s: &str| {
            s.chars()
                .any(|c| matches!(c, '[' | ']' | '(' | ')' | '{' | '}'))
        };
        // Quotes, comment markers and escapes change what the rest of the
        // line is read as, and a window scan starting at the line would not
        // know the state the line began in. Those edits are rare enough to
        // answer whole.
        let lexical = |s: &str| s.contains(['\n', '\r', '"', '`', '/', '*', '\\', '#']);
        if structural(insert)
            || structural(&old[byte_from..byte_to])
            || lexical(insert)
            || lexical(&old[byte_from..byte_to])
        {
            let (text, snapshot, payload) = whole(new_text);
            self.text = text;
            self.snapshot = snapshot;
            return Ok(payload);
        }

        // A mismatched closer makes the strict pass request a recovery pass,
        // and that pass is whole-document state: where it restores context
        // depends on every earlier closer. A window scan cannot reproduce it,
        // so a document that needs recovery is always answered whole.
        if self.snapshot.needs_recovery || !old_window_is_safe(&self.snapshot, head, tail, old_len)
        {
            let (text, snapshot, payload) = whole(new_text);
            self.text = text;
            self.snapshot = snapshot;
            return Ok(payload);
        }
        let window = Snapshot::of(&window_text);
        let new_tail = head + window.text_length;
        let reaches_end = new_tail == new_len;
        if window.needs_recovery || !new_window_is_safe(&window, reaches_end) {
            let (text, snapshot, payload) = whole(new_text);
            self.text = text;
            self.snapshot = snapshot;
            return Ok(payload);
        }
        debug_assert_eq!(
            window.text_length as i64,
            (tail as i64 - head as i64) + delta,
            "the window's length is the old window's plus the edit's shift"
        );
        let next = splice(&self.snapshot, &window, head, tail, delta, new_len);
        let window_payload = window.payload();
        self.text = new_text;
        self.snapshot = next;
        Ok(json!({
            "changed": true,
            "version": 1,
            "text_length": new_len,
            "head": head,
            "tail": tail,
            "shift": delta,
            "window": window_payload,
        }))
    }
}

/// How many documents are held open, as in `noteindex.rs`: a page that goes
/// away never says so, and the mirror sends the whole text again on a refusal.
const MAX_OPEN: usize = 64;

struct Held {
    used: u64,
    doc: Arc<Mutex<DocScan>>,
}

#[derive(Default)]
struct Open {
    docs: HashMap<String, Held>,
    clock: u64,
}

impl Open {
    fn insert(&mut self, name: String, doc: DocScan) {
        if !self.docs.contains_key(&name) && self.docs.len() >= MAX_OPEN {
            let oldest = self
                .docs
                .iter()
                .min_by_key(|(_, held)| held.used)
                .map(|(name, _)| name.clone());
            if let Some(oldest) = oldest {
                self.docs.remove(&oldest);
            }
        }
        self.clock += 1;
        self.docs.insert(
            name,
            Held {
                used: self.clock,
                doc: Arc::new(Mutex::new(doc)),
            },
        );
    }

    fn doc(&self, name: &str) -> Option<Arc<Mutex<DocScan>>> {
        self.docs.get(name).map(|held| Arc::clone(&held.doc))
    }

    fn get(&mut self, name: &str) -> Result<Arc<Mutex<DocScan>>, String> {
        let held = self
            .docs
            .get_mut(name)
            .ok_or_else(|| format!("scan: no document is open as {name:?}"))?;
        self.clock += 1;
        held.used = self.clock;
        Ok(Arc::clone(&held.doc))
    }

    fn remove(&mut self, name: &str) {
        self.docs.remove(name);
    }
}

static DOCS: Mutex<Option<Open>> = Mutex::new(None);

#[derive(Deserialize)]
struct Edit {
    from: usize,
    to: usize,
    insert: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    doc: Option<String>,
    text: Option<String>,
    edit: Option<Edit>,
    #[serde(default)]
    close: bool,
}

/// The stateful path of the `scan` service, or `None` when the request names
/// no document and belongs to the stateless scan in `scan.rs`.
pub(crate) fn request(input_json: &str) -> Option<Reply> {
    let value: Value = serde_json::from_str(input_json).ok()?;
    value.get("doc")?;
    let request: Request = match serde_json::from_value(value) {
        Ok(request) => request,
        Err(error) => return Some(Reply::fail(format!("scan: {error}"))),
    };
    let Some(doc) = request.doc else {
        return Some(Reply::fail("scan: doc must be a string"));
    };
    if request.close {
        let mut docs = DOCS.lock().unwrap_or_else(|e| e.into_inner());
        docs.get_or_insert_with(Open::default).remove(&doc);
        return Some(Reply::ok(json!({ "doc": doc, "closed": true })));
    }
    if let Some(text) = request.text {
        // The scan happens with no lock held, as in `noteindex.rs`.
        let held = DocScan::new(text);
        let payload = held.snapshot.payload();
        let mut docs = DOCS.lock().unwrap_or_else(|e| e.into_inner());
        docs.get_or_insert_with(Open::default).insert(doc, held);
        return Some(Reply::ok(payload));
    }
    let held = {
        let mut docs = DOCS.lock().unwrap_or_else(|e| e.into_inner());
        let docs = docs.get_or_insert_with(Open::default);
        if request.edit.is_some() {
            docs.get(&doc)
        } else {
            docs.doc(&doc)
                .ok_or_else(|| format!("scan: no document is open as {doc:?}"))
        }
    };
    let held = match held {
        Ok(held) => held,
        Err(why) => return Some(Reply::fail(why)),
    };
    let mut held = held.lock().unwrap_or_else(|e| e.into_inner());
    match request.edit {
        Some(edit) => match held.edit(edit.from, edit.to, &edit.insert) {
            Ok(payload) => Some(Reply::ok(payload)),
            Err(why) => Some(Reply::fail(format!("scan: {why}"))),
        },
        None => {
            let mut payload = held.snapshot.payload();
            if let Value::Object(object) = &mut payload {
                object.insert("changed".to_owned(), Value::Bool(false));
            }
            Some(Reply::ok(payload))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::Reply;

    fn open(doc: &str, text: &str) -> Value {
        let Reply::Answer(answer) =
            request(&json!({ "doc": doc, "text": text }).to_string()).expect("stateful")
        else {
            panic!("opening a document was refused")
        };
        answer
    }

    fn edit(doc: &str, from: usize, to: usize, insert: &str) -> Value {
        let Reply::Answer(answer) = request(
            &json!({ "doc": doc, "edit": { "from": from, "to": to, "insert": insert } })
                .to_string(),
        )
        .expect("stateful") else {
            panic!("editing a document was refused")
        };
        answer
    }

    fn close(doc: &str) {
        let reply = request(&json!({ "doc": doc, "close": true }).to_string()).expect("stateful");
        assert!(matches!(reply, Reply::Answer(_)));
    }

    /// The snapshot this module builds must answer exactly what the stateless
    /// scan answers, or the two halves of `scan` would disagree about a fresh
    /// document.
    #[test]
    fn the_snapshot_payload_is_the_stateless_answer() {
        let docs = [
            "",
            "אב😀#f[ג]",
            "#f(g[x])",
            "#let ר = [רבי]\n#1[x] #g[x]",
            "// [ignored]\n#f(\"a)b\")[x\\]y] `#g[z]` /* {ignored} */",
            "(א].\n\nב",
            "#((])\"(",
            "טקסט עם (סוגר לא סגור ועוד #הדגשה[א]",
        ];
        for text in docs {
            let stateless = match crate::scan::scan_request(&json!({ "text": text }).to_string()) {
                Reply::Answer(value) => value,
                Reply::Refused(why) => panic!("refused: {why}"),
            };
            assert_eq!(
                Snapshot::of(text).payload(),
                stateless,
                "snapshot differs from the stateless scan for {text:?}"
            );
        }
    }

    /// Rebuild the whole answer from a `changed: false` or `changed: true`
    /// answer plus the previous whole answer — the client's half of the
    /// protocol, written here so the engine's answer is held to a fresh scan.
    fn apply(previous: &Value, answer: &Value) -> Value {
        if answer["changed"] == json!(false) {
            let mut whole = answer.clone();
            if let Value::Object(object) = &mut whole {
                object.remove("changed");
            }
            return whole;
        }
        assert_eq!(answer["changed"], json!(true), "{answer}");
        let window = &answer["window"];
        let length = answer["text_length"].as_u64().unwrap() as usize;
        let head = answer["head"].as_u64().unwrap() as usize;
        let tail = answer["tail"].as_u64().unwrap() as usize;
        let delta = answer["shift"].as_i64().unwrap();
        let old_len = previous["text_length"].as_u64().unwrap() as usize;
        let splice_ranges = |key: &str| -> Vec<Value> {
            let old = previous[key].as_array().cloned().unwrap_or_default();
            let win = window[key].as_array().cloned().unwrap_or_default();
            let shift = |v: &Value, by: i64| -> Value {
                let mut v = v.clone();
                if let Some(object) = v.as_object_mut() {
                    for k in ["from", "to", "nameFrom", "nameTo", "open", "close", "pos"] {
                        if let Some(x) = object.get(k).and_then(Value::as_u64) {
                            object.insert(k.to_owned(), json!((x as i64 + by).max(0) as u64));
                        }
                    }
                }
                v
            };
            let mut out = Vec::new();
            for v in &old {
                if (v["from"].as_u64().unwrap_or(0) as usize) < head {
                    out.push(v.clone());
                }
            }
            for v in &win {
                out.push(shift(v, head as i64));
            }
            if tail < old_len {
                for v in &old {
                    if (v["from"].as_u64().unwrap_or(0) as usize) >= tail {
                        out.push(shift(v, delta));
                    }
                }
            }
            out
        };
        let closes: Vec<Value> = {
            let old = previous["closes"].as_array().cloned().unwrap_or_default();
            let win = window["closes"].as_array().cloned().unwrap_or_default();
            let mut out = Vec::new();
            for pair in &old {
                let a = pair[0].as_u64().unwrap() as usize;
                if a < head {
                    out.push(pair.clone());
                }
            }
            for pair in &win {
                let a = pair[0].as_u64().unwrap() as i64;
                let b = pair[1].as_u64().unwrap() as i64;
                out.push(json!([a + head as i64, b + head as i64]));
            }
            for pair in &old {
                let a = pair[0].as_u64().unwrap() as i64;
                if a >= tail as i64 {
                    let b = pair[1].as_u64().unwrap() as i64;
                    out.push(json!([a + delta, b + delta]));
                }
            }
            out
        };
        let delims: Vec<Value> = {
            let old = previous["delims"].as_array().cloned().unwrap_or_default();
            let win = window["delims"].as_array().cloned().unwrap_or_default();
            let shift = |v: &Value, by: i64| -> Value {
                let mut v = v.clone();
                if let Some(object) = v.as_object_mut() {
                    let pos = object["pos"].as_u64().unwrap() as i64;
                    object.insert("pos".to_owned(), json!((pos + by).max(0) as u64));
                }
                v
            };
            let mut out = Vec::new();
            for v in &old {
                if (v["pos"].as_u64().unwrap() as usize) < head {
                    out.push(v.clone());
                }
            }
            for v in &win {
                out.push(shift(v, head as i64));
            }
            for v in &old {
                if (v["pos"].as_u64().unwrap() as usize) >= tail {
                    out.push(shift(v, delta));
                }
            }
            out
        };
        let frames: Vec<Value> = {
            let old = previous["frames"].as_array().cloned().unwrap_or_default();
            let win = window["frames"].as_array().cloned().unwrap_or_default();
            let shift = |v: &Value, by: i64| -> Value {
                let mut v = v.clone();
                if let Some(object) = v.as_object_mut() {
                    for k in ["open", "close"] {
                        if let Some(x) = object.get(k).and_then(Value::as_u64) {
                            object.insert(k.to_owned(), json!((x as i64 + by).max(0) as u64));
                        }
                    }
                }
                v
            };
            let mut out = Vec::new();
            for v in &old {
                if (v["open"].as_u64().unwrap() as usize) < head {
                    let mut v = v.clone();
                    if v["close"].as_u64() == Some(old_len as u64) && old_len != length {
                        v["close"] = json!(length);
                    }
                    out.push(v);
                }
            }
            for v in &win {
                out.push(shift(v, head as i64));
            }
            for v in &old {
                if (v["open"].as_u64().unwrap() as usize) >= tail {
                    out.push(shift(v, delta));
                }
            }
            out
        };
        json!({
            "version": 1,
            "text_length": length,
            "delims": delims,
            "comments": splice_ranges("comments"),
            "strictComments": splice_ranges("strictComments"),
            "raws": splice_ranges("raws"),
            "strings": splice_ranges("strings"),
            "contentGroups": splice_ranges("contentGroups"),
            "closes": closes,
            "heads": splice_ranges("heads"),
            "frames": frames,
        })
    }

    fn fresh(text: &str) -> Value {
        let name = "fresh";
        let answer = open(name, text);
        close(name);
        answer
    }

    #[test]
    fn an_edit_is_the_same_as_a_fresh_scan() {
        let before = "פסקה ראשונה\n#הדגשה[שלום]\nסוף";
        let doc = "edit-parity";
        let held = open(doc, before);
        let at = 3usize;
        let inserted = "אב";
        let m = edit(doc, at, at, inserted);
        let after = apply(&held, &m);
        let before_u16: Vec<u16> = before.encode_utf16().collect();
        let mut next: Vec<u16> = Vec::new();
        next.extend_from_slice(&before_u16[..at]);
        next.extend(inserted.encode_utf16());
        next.extend_from_slice(&before_u16[at..]);
        let new_text = String::from_utf16(&next).expect("valid");
        assert_eq!(after, fresh(&new_text));
        close(doc);
    }

    #[test]
    fn utf16_edits_over_astral_text_stay_in_step() {
        let before = "𝔸#הדגשה[א]ב";
        let doc = "astral";
        let mut held = open(doc, before);
        // `𝔸` is two UTF-16 units; the `[` is at offset 8, so inserting after
        // it is offset 9.
        let m = edit(doc, 9, 9, "ג");
        held = apply(&held, &m);
        let next = "𝔸#הדגשה[גא]ב";
        assert_eq!(held, fresh(next));
        close(doc);
    }

    #[test]
    fn an_unsafe_window_answers_whole() {
        // An unclosed prose `(` before the edit: its frame runs to the end of
        // the document, so the edit cannot be spliced from a window.
        let before = "טקסט (לא סגור\nעוד שורה";
        let doc = "unsafe";
        let held = open(doc, before);
        let at = utf16_len(before);
        let m = edit(doc, at, at, "!");
        assert_eq!(m["changed"], json!(false), "{m}");
        assert_eq!(apply(&held, &m), fresh(&format!("{before}!")));
        close(doc);
    }

    #[test]
    fn unterminated_markup_at_the_window_edge_answers_whole() {
        let before = "שורה ראשונה\nשורה שנייה\nשורה שלישית\nסוף";
        let doc = "edge";
        let held = open(doc, before);
        // Type `/*` in the middle line: in a window scan the comment would run
        // to the window's edge; only a whole scan sees the `*/` three lines on.
        let at = before.find("שנייה").unwrap() + "שנייה".len();
        let at_u16 = utf16_len(&before[..at]);
        let inserted = " /* הערה";
        let m = edit(doc, at_u16, at_u16, inserted);
        let after = apply(&held, &m);
        let text = format!("{}{}{}", &before[..at], inserted, &before[at..]);
        assert_eq!(after, fresh(&text));
        close(doc);
    }

    #[test]
    fn a_chained_sequence_of_random_edits_is_the_fresh_scan() {
        let pieces = [
            "א",
            " ",
            "\n",
            "\n\n",
            "#הדגשה[",
            "#הערה[ב]",
            "]",
            "[",
            "(",
            ")",
            "//",
            "`",
            "טקסט",
        ];
        let mut seed: u64 = 0x5eed_2345;
        let mut next = || {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 33) as usize
        };
        let start = "#כותרת1[פתיחה]\n\nפסקה עם #הדגשה[טקסט] ועוד.\n\nא#הערה[ב] ג\n\nסוף.\n";
        let doc = "chain";
        let mut text = start.to_owned();
        let mut held = open(doc, &text);
        for step in 0..120 {
            let chars: Vec<char> = text.chars().collect();
            let at_char = next() % (chars.len() + 1);
            let cut = if next() % 3 == 0 {
                0
            } else {
                let room = chars.len() - at_char;
                (next() % 4).min(room)
            };
            let piece = if next() % 3 == 0 {
                ""
            } else {
                pieces[next() % pieces.len()]
            };
            let to_char = at_char + cut;
            let byte_at: usize = chars[..at_char].iter().map(|c| c.len_utf8()).sum();
            let byte_to: usize = chars[..to_char].iter().map(|c| c.len_utf8()).sum();
            let at = utf16_len(&text[..byte_at]);
            let to = utf16_len(&text[..byte_to]);
            let m = edit(doc, at, to, piece);
            held = apply(&held, &m);
            let mut next_text: Vec<char> = Vec::new();
            next_text.extend_from_slice(&chars[..at_char]);
            next_text.extend(piece.chars());
            next_text.extend_from_slice(&chars[to_char..]);
            text = next_text.into_iter().collect();
            assert_eq!(held, fresh(&text), "step {step}");
        }
        close(doc);
    }

    #[test]
    fn a_request_without_a_doc_is_not_this_services() {
        assert!(request(&json!({ "text": "#f[x]" }).to_string()).is_none());
        assert!(request("not json").is_none());
    }

    #[test]
    fn a_missing_document_is_a_refusal_and_close_forgets_it() {
        let reply = request(
            &json!({ "doc": "nope", "edit": { "from": 0, "to": 0, "insert": "א" } }).to_string(),
        )
        .expect("stateful");
        assert!(matches!(reply, Reply::Refused(_)));
        open("closeme", "טקסט");
        close("closeme");
        let reply = request(
            &json!({ "doc": "closeme", "edit": { "from": 0, "to": 0, "insert": "א" } }).to_string(),
        )
        .expect("stateful");
        assert!(matches!(reply, Reply::Refused(_)));
    }
}
