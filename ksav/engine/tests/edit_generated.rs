//! Generated editing-service walk (#372, family A extended to the editing
//! services): lists, tables, headings, notes, imports and exports.
//!
//! `tests/parse_fuzz.rs` asks the parser to survive a mutated corpus documents.
//! This file asks the *editing* services to answer the same family of mutated
//! documents: every call is a JSON verdict, never a panic, never an empty edit
//! that silently dropped the writer's text.
//!
//! Deterministic: the seed is the index in the grid and every failure prints the
//! document, the mutation and the request, so a finding rebuilds its own input.
//! `KSAV_EDIT_FUZZ` widens the grid (default 48 mutations, one service call per
//! editing service and one export each).

use std::panic::AssertUnwindSafe;

use ksav_engine::services;
use serde_json::{json, Value};

/// A tiny LCG, the same shape as `tests/parse_fuzz.rs`.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        self.0 >> 33
    }
    fn upto(&mut self, n: usize) -> usize {
        (self.next() as usize) % n.max(1)
    }
}

/// Base documents, one per editing area.
const BASE: &[(&str, &str)] = &[
    ("list", "#רשימה(פריט[אחד], פריט[שנים #הערה[הערה בפריט]],)\n"),
    ("table", "#טבלה(עמודות: 2, תא[א], תא[ב], תא[ג], תא[ד],)\n"),
    (
        "headings",
        "#כותרת1[ראשית]\nטקסט #הערה[הערה]\n#כותרת2[שנית]\nעוד\n",
    ),
    (
        "mixed",
        "#הדגשה[שלום 😀 עולם] ו#הערה[הערת 😀]\n- אחד\n- שניים\n",
    ),
    ("nested", "- פריט #הערה[הערה]\n  - בן\n1. ראשון\n2. שני\n"),
    (
        "table-merged",
        "#טבלה(עמודות: 3, תא[א], תא[ב], תא[ג], תא[ד][הערה], תא[ה], תא[ו],)\n",
    ),
];

const MUTATIONS: &[&str] = &[
    "delete-char",
    "duplicate-line",
    "truncate",
    "insert-emoji",
    "insert-rlm",
    "insert-crlf",
    "insert-quote",
    "insert-close-bracket",
    "insert-hash",
    "replace-with-hebrew",
    "insert-note",
];

fn char_starts(text: &str) -> Vec<usize> {
    text.char_indices().map(|(i, _)| i).collect()
}

fn mutate(kind: &str, text: &str, rng: &mut Rng) -> String {
    let chars = char_starts(text);
    match kind {
        "delete-char" => {
            let at = chars[rng.upto(chars.len())];
            let end = text[at..].chars().next().map(|c| c.len_utf8()).unwrap_or(0);
            let mut out = String::with_capacity(text.len());
            out.push_str(&text[..at]);
            out.push_str(&text[at + end..]);
            out
        }
        "duplicate-line" => {
            let line = text
                .lines()
                .nth(rng.upto(text.lines().count().max(1)))
                .unwrap_or("");
            format!("{text}{line}\n")
        }
        "truncate" => {
            let at = chars[rng.upto(chars.len())];
            text[..at].to_string()
        }
        "insert-emoji" => {
            let at = chars[rng.upto(chars.len())];
            format!("{}😀{}", &text[..at], &text[at..])
        }
        "insert-rlm" => {
            let at = chars[rng.upto(chars.len())];
            format!("{}\u{200F}{}", &text[..at], &text[at..])
        }
        "insert-crlf" => format!("{text}\r\n"),
        "insert-quote" => {
            let at = chars[rng.upto(chars.len())];
            format!("{}\"{}", &text[..at], &text[at..])
        }
        "insert-close-bracket" => {
            let at = chars[rng.upto(chars.len())];
            format!("{}]{}", &text[..at], &text[at..])
        }
        "insert-hash" => {
            let at = chars[rng.upto(chars.len())];
            format!("{}#{}", &text[..at], &text[at..])
        }
        "replace-with-hebrew" => {
            let at = chars[rng.upto(chars.len())];
            let end = text[at..].chars().next().map(|c| c.len_utf8()).unwrap_or(0);
            format!("{}א{}", &text[..at], &text[at + end..])
        }
        "insert-note" => {
            let at = chars[rng.upto(chars.len())];
            format!("{}#הערה[הערה]{}", &text[..at], &text[at..])
        }
        other => panic!("unknown mutation {other}"),
    }
}

fn call(service: &str, request: &Value) -> Value {
    let raw = services::call(service, &request.to_string());
    serde_json::from_str(&raw)
        .unwrap_or_else(|e| panic!("{service}: non-JSON answer: {e}\nrequest: {request}\n{raw}"))
}

/// No edit may drop a letter the writer had, for the operations that only
/// restructure rather than delete: the original's letters must still appear in
/// order in the result (insertions are fine, loss is not).
fn letters(text: &str) -> Vec<char> {
    text.chars().filter(|c| c.is_alphabetic()).collect()
}

fn keeps_letters(before: &str, after: &str) -> bool {
    let mut want = letters(before).into_iter().peekable();
    for c in after.chars() {
        if want.peek() == Some(&c) {
            want.next();
        }
    }
    want.peek().is_none()
}

const LIST_OPS: &[&str] = &[
    "at", "can", "add", "split", "break", "para", "indent", "outdent", "delete", "move",
    "set-kind", "make",
];
const TABLE_OPS: &[&str] = &[
    "at",
    "step-cell",
    "step-grid",
    "insert-row",
    "delete-row",
    "move-row",
    "insert-column",
    "delete-column",
    "move-column",
    "toggle-header",
    "merge",
    "split",
    "delete",
    "can",
    "set-width",
    "equal-columns",
    "auto-columns",
];
const HEADING_OPS: &[&str] = &[
    "promote",
    "demote",
    "move",
    "delete",
    "unwrap",
    "make",
    "headings",
    "can",
    "set-level",
];
const NOTE_OPS: &[&str] = &["at", "delete", "defer", "inline"];

/// Operations that keep the writer's words; used for the text-loss rule.
fn keeps_words(service: &str, op: &str) -> bool {
    match service {
        "listedit" => matches!(
            op,
            "add" | "split" | "break" | "para" | "indent" | "outdent"
        ),
        // The table re-renderer must keep the writer's words: the operations
        // that only restructure answer with an edit that keeps them, or refuse
        // with a reason (#578). `delete-row`, `delete-column` and `delete`
        // remove cells on purpose, `merge`/`split` rewrite two cell commands
        // into one (or back) so command letters change, and `move-row`/
        // `move-column` reorder the cells, so the letter order changes; those
        // are left out.
        "tableedit" => matches!(
            op,
            "insert-row"
                | "insert-column"
                | "toggle-header"
                | "set-width"
                | "equal-columns"
                | "auto-columns"
        ),
        "headingedit" => matches!(op, "promote" | "demote"),
        // `defer`/`inline` move a note body to the end of the document, so the
        // letters are all kept but not in the original order; no order oracle.
        "noteflow" => false,
        _ => false,
    }
}

fn check_edit(service: &str, op: &str, request: &Value, id: &str, before: &str) {
    let answer = call(service, request);
    if answer["ok"] != true {
        // A refusal is a verdict, as long as it says why. The editor can send
        // an offset inside a surrogate pair; the service refusing it by name is
        // correct.
        assert!(
            answer["error"]
                .as_str()
                .is_some_and(|e| !e.trim().is_empty()),
            "{id}: {service}/{op} refused with no reason: {answer}"
        );
        return;
    }
    let Some(edit) = answer.get("edit") else {
        return;
    };
    if edit.is_null() {
        return;
    }
    if let Some(text) = edit.get("text").and_then(Value::as_str) {
        let balanced = before.matches('[').count() == before.matches(']').count()
            && before.matches('(').count() == before.matches(')').count();
        if balanced && keeps_words(service, op) {
            assert!(
                keeps_letters(before, text),
                "{id}: {service}/{op} lost text\nbefore: {before:?}\nafter: {text:?}"
            );
        }
    }
}

/// The walk: for each mutation, every editing service answers the mutated
/// document, and the three office exports plus format round-trips answer too.
#[test]
fn mutated_documents_through_the_editing_services_are_verdicts() {
    let count = std::env::var("KSAV_EDIT_FUZZ")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(BASE.len() * MUTATIONS.len());
    let mut checked = 0usize;
    let mut exports = 0usize;
    for seed in 0..count {
        let (name, base) = BASE[seed % BASE.len()];
        let kind = MUTATIONS[(seed / BASE.len()) % MUTATIONS.len()];
        let mut rng = Rng(20_000 + seed as u64);
        let text = mutate(kind, base, &mut rng);
        let id = format!("{name}#{seed} {kind}");
        let len16 = text.chars().map(char::len_utf16).sum::<usize>();
        // Anywhere in the text, and every so often exactly inside a surrogate
        // pair / one past the end: the editor can send any number.
        let raw_pos = rng.upto(len16 + 2);
        let pos = raw_pos.min(len16);
        let to = (pos + rng.upto(4)).min(len16);

        // Every service call is caught: a panic is a finding.
        let run = |service: &str, op: &str, request: Value| {
            let result = std::panic::catch_unwind(AssertUnwindSafe(|| {
                check_edit(service, op, &request, &id, &text);
            }));
            assert!(
                result.is_ok(),
                "{id}: {service}/{op} panicked on request {request}\nDocument: {text:?}"
            );
        };

        // lists, tables, headings, notes, structure, inserts
        let list_op = LIST_OPS[seed % LIST_OPS.len()];
        let mut req = json!({ "text": text, "op": list_op, "pos": pos, "to": to, "kind": "numbered", "by": 1 });
        if list_op == "can" {
            req["action"] = json!("addItem");
        }
        run("listedit", list_op, req);

        let table_op = TABLE_OPS[seed % TABLE_OPS.len()];
        let mut req = json!({ "text": text, "op": table_op, "pos": pos, "row": rng.upto(4), "col": rng.upto(4), "index": (rng.upto(5)) as i64 - 2, "by": 1 });
        if table_op == "set-width" {
            req["width"] = json!("1fr");
        }
        if table_op == "can" {
            req["action"] = json!("insertRow");
        }
        run("tableedit", table_op, req);

        let heading_op = HEADING_OPS[seed % HEADING_OPS.len()];
        let mut req = json!({ "text": text, "op": heading_op, "pos": pos, "to": to, "level": 1 + rng.upto(4) });
        if heading_op == "can" {
            req["action"] = json!("promote");
        }
        run("headingedit", heading_op, req);

        let note_op = NOTE_OPS[seed % NOTE_OPS.len()];
        let req = json!({ "text": text, "op": note_op, "pos": pos, "to": to });
        run("noteflow", note_op, req);

        let structure_op = if seed % 2 == 0 { "at" } else { "near" };
        let req = json!({ "text": text, "op": structure_op, "pos": pos });
        run("structure", structure_op, req);

        let insert_op = ["plan", "edge-at", "doc-lang", "tiered-note"][seed % 4];
        let req = json!({ "text": text, "op": insert_op, "pos": pos, "to": to, "snippet": "#הדגשה[]", "selText": "" });
        run("insertedit", insert_op, req);

        // exports: office model writers and the format dialects
        for (service, key) in [
            ("docx", "docx_base64"),
            ("odt", "odt_base64"),
            ("epub", "epub_base64"),
        ] {
            let req = json!({ "text": text });
            let result = std::panic::catch_unwind(AssertUnwindSafe(|| {
                let answer = call(service, &req);
                assert_eq!(answer["ok"], true, "{id}: {service} refused: {answer}");
                assert!(
                    answer[key].as_str().is_some_and(|b| !b.is_empty()),
                    "{id}: {service} answered no bytes: {answer}"
                );
            }));
            assert!(result.is_ok(), "{id}: {service} panicked on {text:?}");
            exports += 1;
        }
        for to in ["markdown", "plaintext", "org"] {
            let req = json!({ "from": "ksav", "to": to, "text": text });
            let result = std::panic::catch_unwind(AssertUnwindSafe(|| {
                let answer = call("format", &req);
                assert_eq!(
                    answer["ok"], true,
                    "{id}: format ksav->{to} refused: {answer}"
                );
                let out = answer["text"].as_str().unwrap_or("");
                let org = answer["text"].as_str().unwrap_or("");
                if to == "org" {
                    let back = call(
                        "format",
                        &json!({ "from": "org", "to": "ksav", "text": org }),
                    );
                    assert_eq!(back["ok"], true, "{id}: format org->ksav refused: {back}");
                }
                let _ = out;
            }));
            assert!(
                result.is_ok(),
                "{id}: format ksav->{to} panicked on {text:?}"
            );
            exports += 1;
        }
        checked += 1;
    }
    assert!(checked >= 10, "the grid shrank to {checked}");
    println!("{checked} mutated documents; {exports} exports, all verdicts");
}

/// #578: a table such as `#טבלה(עמודות: 2, תא[ב]א תא[ג])` carries text stranded
/// between its cells. Any operation that re-renders the table must keep that
/// text or refuse with a bilingual reason naming it; it may never drop it.
#[test]
fn table_re_render_keeps_or_refuses_text_outside_cells() {
    let doc = "#טבלה(עמודות: 2, תא[ב]א תא[ג])\n";
    for op in [
        "insert-row",
        "move-row",
        "insert-column",
        "move-column",
        "toggle-header",
        "merge",
        "split",
        "set-width",
        "equal-columns",
        "auto-columns",
    ] {
        let req = json!({ "text": doc, "op": op, "pos": 0, "row": 0, "col": 0, "index": 0, "by": 1, "width": "1fr" });
        let answer = call("tableedit", &req);
        if answer["ok"] == true {
            let text = answer["edit"]["text"].as_str().unwrap_or("");
            assert!(
                keeps_letters(doc, text),
                "tableedit/{op} dropped the stranded text: {text:?}"
            );
        } else {
            let reason = answer["error"].as_str().unwrap_or("");
            assert!(
                !reason.trim().is_empty(),
                "tableedit/{op} refused with no reason: {answer}"
            );
            assert!(
                reason.contains('א') && !reason.is_ascii(),
                "tableedit/{op} refusal does not name the text or is not bilingual: {reason:?}"
            );
        }
    }

    // The balanced, well-formed table still edits and keeps its words.
    let good = "#טבלה(עמודות: 2, תא[א], תא[ב],)\n";
    let answer = call(
        "tableedit",
        &json!({ "text": good, "op": "insert-row", "pos": 0, "index": 0 }),
    );
    assert_eq!(
        answer["ok"], true,
        "insert-row on a sound table refused: {answer}"
    );
    let text = answer["edit"]["text"].as_str().unwrap_or("");
    assert!(
        keeps_letters(good, text),
        "a sound table lost text: {text:?}"
    );
}
