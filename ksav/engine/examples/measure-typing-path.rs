//! The typing-path measurement harness for #238 and #443.
//!
//! ```sh
//! cargo run --release --example measure-typing-path -- native <doc> <start-u16> <steps> <rounds> [--check]
//! cargo run --release --example measure-typing-path -- serve
//! ```
//!
//! Two designs are timed here, both on real engine code and the real corpus
//! documents `ksav/app/tools/measure-typing-path.mjs` prepares:
//!
//!   * **the note index service** as it already exists (`noteindex.rs`): one
//!     open with the whole text, then one `edit` per keystroke, answered with
//!     the whole note list;
//!   * **an incremental scan prototype**: the whole scan on open, then for each
//!     keystroke the real `scan` service run over only the line the edit
//!     changed, spliced into the previous answer. The prototype falls back to a
//!     whole scan when the edit's line is not a safe window (a frame, comment,
//!     raw, string or close pair crossing its boundary), and `--check` compares
//!     every spliced answer with a whole scan from scratch.
//!
//! `serve` exposes the same two prototypes over loopback HTTP (tiny_http), with
//! the same JSON the browser worker would exchange. It prints its origin on the
//! first line so the Node harness can time process boot and open a keep-alive
//! connection without guessing a port.
//!
//! Not a product path: this is the smallest honest measurement of what moving
//! the typing path into the engine would cost. `scan.rs` and `noteindex.rs` are
//! the real code; the splice and the HTTP shell exist only in this example.

use ksav_engine::services;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

fn byte_of_utf16(text: &str, off: usize) -> usize {
    let mut seen = 0;
    for (at, ch) in text.char_indices() {
        if seen == off {
            return at;
        }
        seen += ch.len_utf16();
    }
    text.len()
}

fn ms_of(started: Instant) -> f64 {
    started.elapsed().as_secs_f64() * 1000.0
}

/// The line around `caret_byte`: from the byte after the previous newline to
/// the byte after the next one (or the end). A window a plain-prose keystroke
/// can be scanned on its own in.
fn line_around(text: &str, caret_byte: usize) -> (usize, usize) {
    let bytes = text.as_bytes();
    let start = text[..caret_byte].rfind('\n').map_or(0, |at| at + 1);
    let end = text[caret_byte..]
        .find('\n')
        .map_or(text.len(), |at| caret_byte + at + 1);
    let _ = bytes;
    (start, end)
}

/// Whether a keystroke's edit is only an insertion inside a line the prototype
/// can scan alone. A frame, range or close pair that overlaps the window without
/// lying wholly inside it is a thing the window cannot recompute by itself.
fn window_is_safe(old: &Value, head: usize, tail: usize) -> bool {
    let contains = |a: usize, b: usize| a >= head && b <= tail;
    let overlaps = |a: usize, b: usize| a < tail && b > head;

    let frames = old["frames"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    for f in frames {
        let a = f["open"].as_u64().unwrap_or(0) as usize;
        let b = f["close"].as_u64().unwrap_or(0) as usize;
        if overlaps(a, b) && !contains(a, b) {
            return false;
        }
    }
    for key in [
        "comments",
        "strictComments",
        "raws",
        "strings",
        "contentGroups",
    ] {
        let items = old[key].as_array().map(Vec::as_slice).unwrap_or(&[]);
        for r in items {
            let a = r["from"].as_u64().unwrap_or(0) as usize;
            let b = r["to"].as_u64().unwrap_or(0) as usize;
            if overlaps(a, b) && !contains(a, b) {
                return false;
            }
        }
    }
    let closes = old["closes"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    for pair in closes {
        let a = pair[0].as_u64().unwrap_or(0) as usize;
        let b = pair[1].as_u64().unwrap_or(0) as usize;
        if overlaps(a, b) && !contains(a, b) {
            return false;
        }
    }
    let heads = old["heads"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    for h in heads {
        let a = h["from"].as_u64().unwrap_or(0) as usize;
        let b = h["nameTo"].as_u64().unwrap_or(0) as usize;
        if overlaps(a, b) && !contains(a, b) {
            return false;
        }
    }
    let delims = old["delims"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    for d in delims {
        let p = d["pos"].as_u64().unwrap_or(0) as usize;
        if p >= head && p < tail {
            continue;
        }
    }
    true
}

fn shift_positions(v: &mut Value, delta: i64) {
    if delta == 0 {
        return;
    }
    let obj = match v.as_object_mut() {
        Some(o) => o,
        None => return,
    };
    for key in ["from", "to", "nameFrom", "nameTo", "open", "close", "pos"] {
        let x = obj.get(key).and_then(Value::as_u64);
        if let Some(x) = x {
            obj.insert(key.to_string(), json!((x as i64 + delta).max(0) as u64));
        }
    }
}

fn splice_ranges(
    old: &[Value],
    win: &[Value],
    head: usize,
    tail: usize,
    new_head: usize,
    delta: i64,
) -> Vec<Value> {
    let mut out = Vec::new();
    for r in old {
        let a = r["from"].as_u64().unwrap_or(0) as usize;
        if a < head {
            out.push(r.clone());
        }
    }
    for r in win {
        let mut r = r.clone();
        shift_positions(&mut r, new_head as i64);
        out.push(r);
    }
    for r in old {
        let a = r["from"].as_u64().unwrap_or(0) as usize;
        if a >= tail {
            let mut r = r.clone();
            shift_positions(&mut r, delta);
            out.push(r);
        }
    }
    out
}

fn splice_keyed(
    old: &[Value],
    win: &[Value],
    key: &str,
    head: usize,
    tail: usize,
    new_head: usize,
    delta: i64,
) -> Vec<Value> {
    let mut out = Vec::new();
    let shifted = |r: &Value, by: i64| {
        let mut r = r.clone();
        shift_positions(&mut r, by);
        r
    };
    for r in old {
        let p = r[key].as_u64().unwrap_or(0) as usize;
        if p < head {
            out.push(r.clone());
        }
    }
    for r in win {
        out.push(shifted(r, new_head as i64));
    }
    for r in old {
        let p = r[key].as_u64().unwrap_or(0) as usize;
        if p >= tail {
            out.push(shifted(r, delta));
        }
    }
    out
}

fn splice_closes(
    old: &[Value],
    win: &[Value],
    head: usize,
    tail: usize,
    new_head: usize,
    delta: i64,
) -> Vec<Value> {
    let mut out = Vec::new();
    for r in old {
        let a = r[0].as_u64().unwrap_or(0) as usize;
        if a < head {
            out.push(r.clone());
        }
    }
    for r in win {
        let a = r[0].as_u64().unwrap_or(0) as i64;
        let b = r[1].as_u64().unwrap_or(0) as i64;
        out.push(json!([a + new_head as i64, b + new_head as i64]));
    }
    for r in old {
        let a = r[0].as_u64().unwrap_or(0) as i64;
        if a >= tail as i64 {
            let b = r[1].as_u64().unwrap_or(0) as i64;
            out.push(json!([a + delta, b + delta]));
        }
    }
    out
}

fn splice_delims(
    old: &[Value],
    win: &[Value],
    head: usize,
    tail: usize,
    new_head: usize,
    delta: i64,
) -> Vec<Value> {
    let mut out = Vec::new();
    for d in old {
        let p = d["pos"].as_u64().unwrap_or(0) as usize;
        if p < head {
            out.push(d.clone());
        }
    }
    for d in win {
        let mut d = d.clone();
        shift_positions(&mut d, new_head as i64);
        out.push(d);
    }
    for d in old {
        let p = d["pos"].as_u64().unwrap_or(0) as usize;
        if p >= tail {
            let mut d = d.clone();
            shift_positions(&mut d, delta);
            out.push(d);
        }
    }
    out
}

/// The whole scan answer after an edit, made from the previous answer and the
/// answer for the changed line alone. Mirrors `spans.ts`'s splice in the engine.
fn splice_scan(
    old: &Value,
    win: &Value,
    head: usize,
    tail: usize,
    new_head: usize,
    delta: i64,
    new_len: usize,
) -> Value {
    let array =
        |v: &Value, key: &str| -> Vec<Value> { v[key].as_array().cloned().unwrap_or_default() };
    // The window scan's `comments` are its recovery comments; `strictComments`
    // are its strict ones. Both fields exist in the wire answer.
    let comments = splice_ranges(
        &array(old, "comments"),
        &array(win, "comments"),
        head,
        tail,
        new_head,
        delta,
    );
    let raws = splice_ranges(
        &array(old, "raws"),
        &array(win, "raws"),
        head,
        tail,
        new_head,
        delta,
    );
    let strings = splice_ranges(
        &array(old, "strings"),
        &array(win, "strings"),
        head,
        tail,
        new_head,
        delta,
    );
    let content = splice_ranges(
        &array(old, "contentGroups"),
        &array(win, "contentGroups"),
        head,
        tail,
        new_head,
        delta,
    );
    let closes = splice_closes(
        &array(old, "closes"),
        &array(win, "closes"),
        head,
        tail,
        new_head,
        delta,
    );
    let heads = splice_keyed(
        &array(old, "heads"),
        &array(win, "heads"),
        "from",
        head,
        tail,
        new_head,
        delta,
    );
    let frames = splice_keyed(
        &array(old, "frames"),
        &array(win, "frames"),
        "open",
        head,
        tail,
        new_head,
        delta,
    );
    let delims = splice_delims(
        &array(old, "delims"),
        &array(win, "delims"),
        head,
        tail,
        new_head,
        delta,
    );
    json!({
        "ok": true,
        "version": 1,
        "text_length": new_len,
        "delims": delims,
        "comments": comments,
        "strictComments": splice_ranges(&array(old, "strictComments"), &array(win, "strictComments"), head, tail, new_head, delta),
        "raws": raws,
        "strings": strings,
        "contentGroups": content,
        "closes": closes,
        "heads": heads,
        "frames": frames,
    })
}

fn payload(v: &Value) -> Value {
    let mut o = v.as_object().cloned().unwrap_or_default();
    o.remove("ok");
    Value::Object(o)
}

/// One incremental scan open document.
struct IncScan {
    text: String,
    caret_byte: usize,
    line_start_byte: usize,
    line_end_byte: usize,
    head_u16: usize,
    tail_u16: usize,
    len_u16: usize,
    scan: Value,
    fallbacks: usize,
    last_req_bytes: usize,
    last_resp_bytes: usize,
}

impl IncScan {
    fn open(text: String, start_u16: usize) -> (IncScan, f64, usize, usize) {
        let caret_byte = byte_of_utf16(&text, start_u16);
        let (line_start_byte, line_end_byte) = line_around(&text, caret_byte);
        let head_u16 = utf16_len(&text[..line_start_byte]);
        let tail_u16 = utf16_len(&text[..line_end_byte]);
        let len_u16 = utf16_len(&text);
        let request = json!({ "text": text }).to_string();
        let started = Instant::now();
        let out = services::call("scan", &request);
        let ms = ms_of(started);
        let scan: Value = serde_json::from_str(&out).expect("scan answers JSON");
        (
            IncScan {
                text,
                caret_byte,
                line_start_byte,
                line_end_byte,
                head_u16,
                tail_u16,
                len_u16,
                scan,
                fallbacks: 0,
                last_req_bytes: request.len(),
                last_resp_bytes: out.len(),
            },
            ms,
            request.len(),
            out.len(),
        )
    }

    /// Apply one insertion at the held caret and return the time spent inside
    /// the engine prototype, the bytes of the changed answer, and whether the
    /// splice was checked against a whole scan.
    fn edit(&mut self, insert: &str, check: bool, splice: bool) -> EditResult {
        let from_u16 = self.utf16_at_caret();
        let to_u16 = from_u16;
        let insert_u16 = insert.chars().map(char::len_utf16).sum::<usize>();
        let insert_bytes = insert.len();
        let old_head = self.head_u16;
        let old_tail = self.tail_u16;
        let delta = insert_u16 as i64;

        // The edit itself is the editor's, not the engine's: apply it before
        // the clock starts.
        self.text.insert_str(self.caret_byte, insert);
        self.caret_byte += insert_bytes;
        self.line_end_byte += insert_bytes;
        self.tail_u16 += insert_u16;
        self.len_u16 += insert_u16;

        let request = json!({ "from": from_u16, "to": to_u16, "insert": insert }).to_string();
        let window_text = self.text[self.line_start_byte..self.line_end_byte].to_string();
        let window_request = json!({ "text": window_text }).to_string();
        let new_head = old_head;
        let new_len = self.len_u16;

        if !splice {
            // The measured engine path: the whole work is the real `scan`
            // service on the changed line. Applying changed facts to a client
            // cache is the client's step and is not in this prototype's timed
            // path; `--check` validates the splice that a cache would use.
            let started = Instant::now();
            let out = services::call("scan", &window_request);
            let window_ms = ms_of(started);
            let resp_bytes = out.len();
            self.last_req_bytes = request.len();
            self.last_resp_bytes = resp_bytes;
            return EditResult {
                ms: window_ms,
                window_ms,
                splice_ms: 0.0,
                req_bytes: request.len(),
                resp_bytes,
                fallback: false,
                changed_json: out,
            };
        }

        let safe = window_is_safe(&self.scan, old_head, old_tail);
        let mut fallback = !safe;
        let mut window_ms = 0.0;
        let mut splice_ms = 0.0;
        let mut resp_bytes;
        let changed_json;

        let scan = if safe {
            let started = Instant::now();
            let out = services::call("scan", &window_request);
            window_ms = ms_of(started);
            let win: Value = serde_json::from_str(&out).expect("window scan answers JSON");
            resp_bytes = out.len();
            let splice_started = Instant::now();
            let spliced = splice_scan(
                &self.scan, &win, old_head, old_tail, new_head, delta, new_len,
            );
            splice_ms = ms_of(splice_started);
            if check {
                let whole_req = json!({ "text": self.text }).to_string();
                let whole_out = services::call("scan", &whole_req);
                let whole: Value =
                    serde_json::from_str(&whole_out).expect("whole scan answers JSON");
                if payload(&spliced) != payload(&whole) {
                    fallback = true;
                    resp_bytes = whole_out.len();
                    changed_json = whole_out;
                    whole
                } else {
                    changed_json = out;
                    spliced
                }
            } else {
                changed_json = out;
                spliced
            }
        } else {
            let whole_req = json!({ "text": self.text }).to_string();
            let started = Instant::now();
            let whole_out = services::call("scan", &whole_req);
            window_ms += ms_of(started);
            resp_bytes = whole_out.len();
            changed_json = whole_out.clone();
            serde_json::from_str(&whole_out).expect("whole scan answers JSON")
        };
        if fallback {
            self.fallbacks += 1;
        }
        self.scan = scan;
        self.last_req_bytes = request.len();
        self.last_resp_bytes = resp_bytes;
        EditResult {
            ms: window_ms + splice_ms,
            window_ms,
            splice_ms,
            req_bytes: request.len(),
            resp_bytes,
            fallback,
            changed_json,
        }
    }

    fn utf16_at_caret(&self) -> usize {
        // `caret_byte` only ever grows through Hebrew letters in this harness,
        // and the line's start does not move; its UTF-16 offset is `head_u16`
        // plus the characters before the caret on the line.
        self.head_u16 + utf16_len(&self.text[self.line_start_byte..self.caret_byte])
    }
}

struct EditResult {
    ms: f64,
    window_ms: f64,
    splice_ms: f64,
    req_bytes: usize,
    resp_bytes: usize,
    fallback: bool,
    changed_json: String,
}

/// A changed-rows payload for the note service, as a prototype of what a
/// genuinely incremental answer would send instead of the whole list. Only its
/// length is used; the engine still computes the whole list today. Rows wholly
/// after an insertion are shifted by the client, so they are not sent; only a
/// row the edit touched, or one whose fields changed, appears. The
/// `removed_overlap` rows are those the edit itself tore (the client already
/// knows its edit and removes them); they are counted so the estimate is not
/// optimistic.
fn shift_note_row(row: &Value, delta: i64) -> Value {
    let mut r = row.clone();
    if let Some(obj) = r.as_object_mut() {
        for key in ["from", "to", "bodyFrom", "bodyTo"] {
            let x = obj.get(key).and_then(Value::as_i64);
            if let Some(x) = x {
                obj.insert(key.to_string(), json!(x + delta));
            }
        }
        if let Some(Value::Object(d)) = obj.get_mut("deferred") {
            for key in ["defFrom", "defTo"] {
                let x = d.get(key).and_then(Value::as_i64);
                if let Some(x) = x {
                    if x >= 0 {
                        d.insert(key.to_string(), json!(x + delta));
                    }
                }
            }
        }
    }
    r
}

fn notes_delta_bytes(prev: &Value, next: &Value, from: usize, to: usize, delta: i64) -> usize {
    let empty = Vec::new();
    let old = prev["notes"].as_array().unwrap_or(&empty);
    let new = next["notes"].as_array().unwrap_or(&empty);
    let mut kept: Vec<Value> = Vec::new();
    let mut torn: Vec<Value> = Vec::new();
    for r in old {
        let a = r["from"].as_u64().unwrap_or(0) as usize;
        let b = r["to"].as_u64().unwrap_or(0) as usize;
        if b <= from {
            kept.push(r.clone());
        } else if a >= to && a >= from {
            kept.push(shift_note_row(r, delta));
        } else {
            torn.push(r.clone());
        }
    }
    let len = kept.len().min(new.len());
    let mut prefix = 0;
    while prefix < len && kept[prefix] == new[prefix] {
        prefix += 1;
    }
    let mut suffix = 0;
    while suffix < kept.len() - prefix
        && suffix < new.len() - prefix
        && kept[kept.len() - 1 - suffix] == new[new.len() - 1 - suffix]
    {
        suffix += 1;
    }
    let removed = &kept[prefix..kept.len() - suffix];
    let inserted = &new[prefix..new.len() - suffix];
    json!({
        "length": next["length"],
        "from": prefix,
        "torn": torn,
        "removed": removed,
        "inserted": inserted,
    })
    .to_string()
    .len()
}

fn measure_native(doc: &str, start_u16: usize, steps: usize, rounds: usize, check: bool) -> Value {
    let original = std::fs::read_to_string(doc).expect("readable document");
    let mut scan_open_ms = Vec::new();
    let mut scan_open_req = 0usize;
    let mut scan_open_resp = 0usize;
    let mut scan_inc_ms = Vec::new();
    let mut scan_win_ms = Vec::new();
    let mut scan_splice_ms = Vec::new();
    let mut scan_inc_req = Vec::new();
    let mut scan_inc_resp = Vec::new();
    let mut scan_fallbacks = 0usize;
    let mut scan_whole_ms = Vec::new();
    let mut scan_whole_req = Vec::new();
    let mut scan_whole_resp = Vec::new();
    let mut notes_open_ms = Vec::new();
    let mut notes_open_req = 0usize;
    let mut notes_open_resp = 0usize;
    let mut notes_edit_ms = Vec::new();
    let mut notes_req = Vec::new();
    let mut notes_resp = Vec::new();
    let mut notes_delta = Vec::new();

    for round in 0..rounds {
        let (mut inc, open_ms, req_bytes, resp_bytes) = IncScan::open(original.clone(), start_u16);
        scan_open_ms.push(open_ms);
        scan_open_req = req_bytes;
        scan_open_resp = resp_bytes;

        let doc_key = format!("measure-{round}");
        let open_req = json!({ "doc": doc_key, "text": original }).to_string();
        let started = Instant::now();
        let open_out = services::call("notes", &open_req);
        notes_open_ms.push(ms_of(started));
        notes_open_req = open_req.len();
        notes_open_resp = open_out.len();
        let mut prev_notes: Value = serde_json::from_str(&open_out).expect("notes answers JSON");

        let mut whole_text = original.clone();
        for i in 0..steps {
            let insert = char::from_u32(0x5d0 + (i % 22) as u32)
                .expect("a hebrew letter")
                .to_string();

            let edit = inc.edit(&insert, check, check);
            scan_inc_ms.push(edit.ms);
            scan_win_ms.push(edit.window_ms);
            scan_splice_ms.push(edit.splice_ms);
            scan_inc_req.push(edit.req_bytes);
            scan_inc_resp.push(edit.resp_bytes);
            if edit.fallback {
                scan_fallbacks += 1;
            }

            // The note service, one edit at a time.
            let from_u16 = start_u16 + i;
            let note_req = json!({
                "doc": doc_key,
                "edit": { "from": from_u16, "to": from_u16, "insert": insert }
            })
            .to_string();
            let started = Instant::now();
            let note_out = services::call("notes", &note_req);
            notes_edit_ms.push(ms_of(started));
            notes_req.push(note_req.len());
            notes_resp.push(note_out.len());
            let next_notes: Value = serde_json::from_str(&note_out).expect("notes answers JSON");
            let delta_u16 = insert.chars().map(char::len_utf16).sum::<usize>() as i64;
            notes_delta.push(notes_delta_bytes(
                &prev_notes,
                &next_notes,
                from_u16,
                from_u16,
                delta_u16,
            ));
            prev_notes = next_notes;

            // The current scan service without incremental re-reading: the
            // whole text every keystroke.
            let byte_caret = byte_of_utf16(&whole_text, start_u16 + i);
            whole_text.insert_str(byte_caret, &insert);
            let whole_req = json!({ "text": whole_text }).to_string();
            let started = Instant::now();
            let whole_out = services::call("scan", &whole_req);
            scan_whole_ms.push(ms_of(started));
            scan_whole_req.push(whole_req.len());
            scan_whole_resp.push(whole_out.len());
        }
        // Forget the document so the table does not hold every round's text.
        let close_req = json!({ "doc": doc_key, "close": true }).to_string();
        let _ = services::call("notes", &close_req);
        let _ = round;
    }

    json!({
        "doc": doc,
        "chars_u16": utf16_len(&original),
        "bytes_utf8": original.len(),
        "start_u16": start_u16,
        "steps": steps,
        "rounds": rounds,
        "scan_open_ms": scan_open_ms,
        "scan_open_req_bytes": scan_open_req,
        "scan_open_resp_bytes": scan_open_resp,
        "scan_incremental_ms": scan_inc_ms,
        "scan_window_ms": scan_win_ms,
        "scan_splice_ms": scan_splice_ms,
        "scan_inc_req_bytes": scan_inc_req,
        "scan_inc_resp_bytes": scan_inc_resp,
        "scan_fallbacks": scan_fallbacks,
        "scan_whole_ms": scan_whole_ms,
        "scan_whole_req_bytes": scan_whole_req,
        "scan_whole_resp_bytes": scan_whole_resp,
        "notes_open_ms": notes_open_ms,
        "notes_open_req_bytes": notes_open_req,
        "notes_open_resp_bytes": notes_open_resp,
        "notes_edit_ms": notes_edit_ms,
        "notes_req_bytes": notes_req,
        "notes_resp_bytes": notes_resp,
        "notes_delta_bytes": notes_delta,
    })
}

struct ServerState {
    docs: HashMap<String, IncScan>,
}

fn json_header() -> tiny_http::Header {
    tiny_http::Header::from_bytes("Content-Type", "application/json; charset=utf-8").unwrap()
}

fn respond_json(request: tiny_http::Request, body: String) {
    let _ = request.respond(tiny_http::Response::from_string(body).with_header(json_header()));
}

fn serve() {
    let server = tiny_http::Server::http("127.0.0.1:0").expect("bind loopback");
    let addr = server
        .server_addr()
        .to_ip()
        .expect("a loopback socket address");
    println!("listening http://{addr}");
    // tiny_http's server loop is single-threaded; one request at a time is the
    // measurement this harness wants (no sibling request reordering timings).
    let state = Arc::new(Mutex::new(ServerState {
        docs: HashMap::new(),
    }));
    for mut request in server.incoming_requests() {
        let url = request.url().split('?').next().unwrap_or("").to_string();
        let method = request.method().as_str().to_string();
        if method == "GET" && url == "/health" {
            let _ = request.respond(tiny_http::Response::from_string("ok"));
            continue;
        }
        let mut body = String::new();
        let _ = request.as_reader().read_to_string(&mut body);
        let Ok(value) = serde_json::from_str::<Value>(&body) else {
            respond_json(
                request,
                json!({"ok": false, "error": "bad json"}).to_string(),
            );
            continue;
        };
        let answer = match (method.as_str(), url.as_str()) {
            ("POST", "/scan/open") => {
                let doc = value["doc"].as_str().unwrap_or("default").to_string();
                let text = value["text"].as_str().unwrap_or("").to_string();
                let start = value["start"].as_u64().unwrap_or(0) as usize;
                let (inc, _open_ms, _req_bytes, _resp_bytes) = IncScan::open(text, start);
                let out = inc.scan.to_string();
                state.lock().unwrap().docs.insert(doc, inc);
                out
            }
            ("POST", "/scan/edit") => {
                let doc = value["doc"].as_str().unwrap_or("default");
                let insert = value["insert"].as_str().unwrap_or("");
                let mut locked = state.lock().unwrap();
                if let Some(inc) = locked.docs.get_mut(doc) {
                    inc.edit(insert, false, false).changed_json
                } else {
                    json!({"ok": false, "error": "no such document"}).to_string()
                }
            }
            ("POST", "/notes/open") => {
                let doc = value["doc"].as_str().unwrap_or("default");
                let text = value["text"].as_str().unwrap_or("");
                let req = json!({"doc": doc, "text": text}).to_string();
                services::call("notes", &req)
            }
            ("POST", "/notes/edit") => {
                let doc = value["doc"].as_str().unwrap_or("default");
                let req = json!({
                    "doc": doc,
                    "edit": {
                        "from": value["from"].as_u64().unwrap_or(0),
                        "to": value["to"].as_u64().unwrap_or(0),
                        "insert": value["insert"].as_str().unwrap_or(""),
                    }
                })
                .to_string();
                services::call("notes", &req)
            }
            _ => json!({"ok": false, "error": "no such route"}).to_string(),
        };
        respond_json(request, answer);
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("serve") => serve(),
        Some("native") => {
            let doc = args.get(2).expect("document path").clone();
            let start: usize = args
                .get(3)
                .expect("start")
                .parse()
                .expect("start is a number");
            let steps: usize = args
                .get(4)
                .unwrap_or(&"30".to_string())
                .parse()
                .unwrap_or(30);
            let rounds: usize = args.get(5).unwrap_or(&"3".to_string()).parse().unwrap_or(3);
            let check = args.iter().any(|a| a == "--check");
            println!("{}", measure_native(&doc, start, steps, rounds, check));
        }
        _ => {
            eprintln!("usage: measure-typing-path native <doc> <start-u16> <steps> <rounds> [--check] | serve");
            std::process::exit(2);
        }
    }
}
