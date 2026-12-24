//! The stateful scan service: an edit's answer, spliced, equals a fresh scan
//! (#238, #443).
//!
//! `tests/scan_service.rs` holds the whole-document `scan` to the oracle.
//! This holds the incremental path to the whole one: a document is opened once,
//! then edited at random — chained, each edit sent to the service and spliced
//! by the same rule the client applies — and the result is compared, field for
//! field, with a whole scan of the edited text from nothing.
//!
//! The splice here is deliberately written out in the test rather than calling
//! anything in the engine: the client is the one that applies it, so this is
//! the contract the client's `scanmirror.ts` is held to, expressed in JSON.

use ksav_engine::services;
use serde_json::{json, Value};

fn call(request: Value) -> Value {
    serde_json::from_str(&services::call("scan", &request.to_string())).expect("scan returns JSON")
}

fn stateless(text: &str) -> Value {
    let answer = call(json!({ "text": text }));
    assert_eq!(answer["ok"], true, "the stateless scan refused: {answer}");
    let mut object = answer.as_object().expect("an object").clone();
    object.remove("ok");
    Value::Object(object)
}

fn open(doc: &str, text: &str) -> Value {
    let answer = call(json!({ "doc": doc, "text": text }));
    assert_eq!(answer["ok"], true, "opening refused: {answer}");
    let mut object = answer.as_object().expect("an object").clone();
    object.remove("ok");
    Value::Object(object)
}

fn edit(doc: &str, from: usize, to: usize, insert: &str) -> Value {
    let answer = call(json!({
        "doc": doc,
        "edit": { "from": from, "to": to, "insert": insert },
    }));
    assert_eq!(answer["ok"], true, "edit refused: {answer}");
    answer
}

fn close(doc: &str) {
    let _ = call(json!({ "doc": doc, "close": true }));
}

/// The client's half of the protocol: the whole answer for the new text, from
/// the previous whole answer and the edit's answer.
fn apply(previous: &Value, answer: &Value) -> Value {
    if answer["changed"] == json!(false) {
        let mut whole = answer.clone();
        if let Value::Object(object) = &mut whole {
            object.remove("ok");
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

    let shift_keyed = |v: &Value, by: i64, keys: &[&str]| -> Value {
        let mut v = v.clone();
        if let Some(object) = v.as_object_mut() {
            for key in keys {
                if let Some(x) = object.get(*key).and_then(Value::as_u64) {
                    object.insert((*key).to_owned(), json!((x as i64 + by).max(0) as u64));
                }
            }
        }
        v
    };
    let ranges = |key: &str| -> Vec<Value> {
        let old = previous[key].as_array().cloned().unwrap_or_default();
        let win = window[key].as_array().cloned().unwrap_or_default();
        let mut out = Vec::new();
        for v in &old {
            if (v["from"].as_u64().unwrap() as usize) < head {
                out.push(v.clone());
            }
        }
        for v in &win {
            out.push(shift_keyed(
                v,
                head as i64,
                &["from", "to", "nameFrom", "nameTo"],
            ));
        }
        if tail < old_len {
            for v in &old {
                if v["from"].as_u64().unwrap() as usize >= tail {
                    out.push(shift_keyed(v, delta, &["from", "to", "nameFrom", "nameTo"]));
                }
            }
        }
        out
    };
    let delims: Vec<Value> = {
        let old = previous["delims"].as_array().cloned().unwrap_or_default();
        let win = window["delims"].as_array().cloned().unwrap_or_default();
        let mut out = Vec::new();
        for v in &old {
            if (v["pos"].as_u64().unwrap() as usize) < head {
                out.push(v.clone());
            }
        }
        for v in &win {
            out.push(shift_keyed(v, head as i64, &["pos"]));
        }
        for v in &old {
            if (v["pos"].as_u64().unwrap() as usize) >= tail {
                out.push(shift_keyed(v, delta, &["pos"]));
            }
        }
        out
    };
    let closes: Vec<Value> = {
        let old = previous["closes"].as_array().cloned().unwrap_or_default();
        let win = window["closes"].as_array().cloned().unwrap_or_default();
        let mut out = Vec::new();
        for pair in &old {
            if (pair[0].as_u64().unwrap() as usize) < head {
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
    let frames: Vec<Value> = {
        let old = previous["frames"].as_array().cloned().unwrap_or_default();
        let win = window["frames"].as_array().cloned().unwrap_or_default();
        let mut out = Vec::new();
        for v in &old {
            if (v["open"].as_u64().unwrap() as usize) < head {
                let mut v = v.clone();
                // An unclosed frame's close is the old text's length.
                if v["close"].as_u64() == Some(old_len as u64) && old_len != length {
                    v["close"] = json!(length);
                }
                out.push(v);
            }
        }
        for v in &win {
            out.push(shift_keyed(v, head as i64, &["open", "close"]));
        }
        for v in &old {
            if (v["open"].as_u64().unwrap() as usize) >= tail {
                out.push(shift_keyed(v, delta, &["open", "close"]));
            }
        }
        out
    };
    json!({
        "version": 1,
        "text_length": length,
        "delims": delims,
        "comments": ranges("comments"),
        "strictComments": ranges("strictComments"),
        "raws": ranges("raws"),
        "strings": ranges("strings"),
        "contentGroups": ranges("contentGroups"),
        "closes": closes,
        "heads": ranges("heads"),
        "frames": frames,
    })
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn byte_of(text: &str, at: usize) -> usize {
    let mut seen = 0;
    for (i, ch) in text.char_indices() {
        if seen == at {
            return i;
        }
        seen += ch.len_utf16();
    }
    text.len()
}

#[test]
fn opening_a_document_answers_the_whole_scan() {
    for text in [
        "",
        "אב😀#f[ג]",
        "// [ignored]\n#f(\"a)b\")[x\\]y] `#g[z]`",
        "#let ר = [רבי]\nטקסט",
    ] {
        let whole = open("open-check", text);
        assert_eq!(whole, stateless(text), "open differs for {text:?}");
    }
    close("open-check");
}

#[test]
fn one_edit_through_the_service_is_the_scan_of_the_new_text() {
    let before = "פסקה ראשונה\n#הדגשה[שלום]\nסוף";
    let held = open("one-edit", before);
    let at = 4;
    let inserted = "אב";
    let answer = edit("one-edit", at, at, inserted);
    let after = apply(&held, &answer);
    let byte = byte_of(before, at);
    let text = format!("{}{}{}", &before[..byte], inserted, &before[byte..]);
    assert_eq!(after, stateless(&text));
    close("one-edit");
}

#[test]
fn utf16_offsets_survive_an_astral_edit() {
    let before = "𝔸#הדגשה[א]ב";
    let held = open("astral", before);
    let answer = edit("astral", 9, 9, "ג");
    let after = apply(&held, &answer);
    assert_eq!(after, stateless("𝔸#הדגשה[גא]ב"));
    close("astral");
}

#[test]
fn an_unclosed_group_before_the_edit_takes_the_whole_answer() {
    let before = "טקסט (לא סגור\nעוד שורה";
    let held = open("unsafe", before);
    let at = utf16_len(before);
    let answer = edit("unsafe", at, at, "!");
    assert_eq!(answer["changed"], json!(false), "{answer}");
    assert_eq!(apply(&held, &answer), stateless(&format!("{before}!")));
    close("unsafe");
}

/// Every document of the scan oracle, edited fifty times at random, chained:
/// each answer spliced onto the last, and compared with a whole scan of the
/// text that edit left.
#[test]
fn chained_random_edits_are_the_fresh_scan() {
    let oracle: Value = serde_json::from_str(include_str!("fixtures/scan-oracle.json"))
        .expect("scan oracle is valid JSON");
    let docs = oracle["docs"].as_array().expect("oracle documents");
    const PIECES: &[&str] = &[
        "א",
        "word",
        " ",
        "\n",
        "\n\n",
        "\t",
        "#הדגשה[",
        "#הערה[",
        "#כותרת1[",
        "#let x = 1",
        "[",
        "]",
        "(",
        ")",
        "{",
        "}",
        "\"",
        "`",
        "//",
        "/*",
        "*/",
        "\\",
        "#",
        ":",
    ];
    let mut seed: u64 = 0x5eed_2345;
    let mut next = || {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) as usize
    };
    for (di, doc) in docs.iter().enumerate() {
        let start = doc["text"].as_str().expect("text");
        let name = format!("chain-{di}");
        let mut text = start.to_owned();
        let mut held = open(&name, &text);
        for step in 0..50 {
            let len = utf16_len(&text);
            // An offset inside a surrogate pair is not a position the service
            // can take (it is not a character boundary), so the random one is
            // moved back to the boundary before it.
            let boundary = |at: usize| -> usize {
                let mut seen = 0;
                for ch in text.chars() {
                    if seen >= at {
                        return seen;
                    }
                    seen += ch.len_utf16();
                }
                seen
            };
            let from = boundary(next() % (len + 1));
            let cut = if next() % 3 == 0 {
                0
            } else {
                let room = len - from;
                (next() % 6).min(room)
            };
            let to = boundary((from + cut).min(len));
            let piece = if next() % 3 == 0 {
                ""
            } else {
                PIECES[next() % PIECES.len()]
            };
            let answer = edit(&name, from, to, piece);
            held = apply(&held, &answer);
            let byte_from = byte_of(&text, from);
            let byte_to = byte_of(&text, to);
            text = format!("{}{}{}", &text[..byte_from], piece, &text[byte_to..]);
            assert_eq!(
                held,
                stateless(&text),
                "doc {di} step {step}: edit {from}..{to} {piece:?}"
            );
        }
        close(&name);
    }
}

/// A document ending in an unclosed string has a zero-length string range at
/// the text's end. A window that reaches the end must not keep the old copy as
/// well as the window's copy.
#[test]
fn a_window_over_an_empty_range_at_the_end_does_not_duplicate_it() {
    let before = "אב\n]#\"";
    let held = open("zero-end", before);
    let answer = edit("zero-end", 4, 4, "ג");
    assert_eq!(answer["changed"], json!(true), "{answer}");
    let after = apply(&held, &answer);
    assert_eq!(after, stateless("אב\n]ג#\""));
    close("zero-end");
}

/// A mismatched closer makes the strict pass run a recovery pass whose state
/// is whole-document state. A later window scan starts with a fresh recovery
/// history and can disagree about a closer's `structural` flag, so the answer
/// must be the whole scan.
#[test]
fn a_document_that_needed_recovery_is_answered_whole() {
    let before = "שורה (א]\nשורה שנייה עם מילים\nעוד";
    let held = open("recovery", before);
    let answer = edit("recovery", 14, 14, "א");
    assert_eq!(answer["changed"], json!(false), "{answer}");
    let after = apply(&held, &answer);
    let byte = byte_of(before, 14);
    let text = format!("{}{}{}", &before[..byte], "א", &before[byte..]);
    assert_eq!(after, stateless(&text));
    close("recovery");
}

#[test]
fn closing_and_reopening_a_name_replaces_the_document() {
    let first = open("reuse", "אחד");
    assert_eq!(first, stateless("אחד"));
    let second = open("reuse", "שתיים");
    assert_eq!(second, stateless("שתיים"));
    close("reuse");
    let refused = call(json!({ "doc": "reuse", "edit": { "from": 0, "to": 0, "insert": "א" } }));
    assert_eq!(refused["ok"], false);
    assert!(refused["error"].is_string());
}
