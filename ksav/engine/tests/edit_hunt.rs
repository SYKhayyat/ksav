//! Editing-service defects found while hunting through the operations that
//! change the writer's document: list, table, structure and note edits.

use ksav_engine::services;
use serde_json::{json, Value};

fn value(reply: String) -> Value {
    serde_json::from_str(&reply).unwrap()
}

/// UTF-16 offset, as the services speak it.
fn u16p(text: &str, byte: usize) -> usize {
    text[..byte].chars().map(char::len_utf16).sum()
}

fn listedit(text: &str, op: &str, extra: Value) -> Value {
    let mut req = json!({ "text": text, "op": op });
    if let (Some(dst), Some(src)) = (req.as_object_mut(), extra.as_object()) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    }
    value(services::call("listedit", &req.to_string()))
}

fn tableedit(text: &str, op: &str, extra: Value) -> Value {
    let mut req = json!({ "text": text, "op": op });
    if let (Some(dst), Some(src)) = (req.as_object_mut(), extra.as_object()) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    }
    value(services::call("tableedit", &req.to_string()))
}

/// A cell carries every body the writer gave it (`תא[ב][הערה]`). Merging two
/// cells kept only the first body of the second one and dropped the rest.
#[test]
fn merging_a_cell_keeps_its_further_bodies() {
    let text = "#טבלה(עמודות: 2, תא[א], תא[ב][הערה],)";
    let pos = u16p(text, text.find('א').unwrap());
    let answer = tableedit(text, "merge", json!({ "pos": pos, "row": 0, "col": 0 }));
    let merged = answer["edit"]["text"].as_str().unwrap();
    assert!(
        merged.contains("מיזוג(2)[א ב][הערה]"),
        "the second body was lost: {merged}"
    );
}

/// Unwrapping a heading kept only its first body and deleted the rest along
/// with the command.
#[test]
fn unwrapping_a_heading_keeps_every_body() {
    let text = "#כותרת1[אאא][בבב]\nגוף\n";
    let answer = value(services::call(
        "headingedit",
        &json!({"text": text, "pos": 2, "op": "unwrap"}).to_string(),
    ));
    let out = answer["edit"]["text"].as_str().unwrap_or("");
    assert!(
        out.contains("אאא") && out.contains("בבב"),
        "unwrapped heading lost a body: {out:?} ({answer})"
    );
}

/// Adding an item to an empty list wrote a leading separator before the first
/// item: `#רשימה()` became `#רשימה(,\n  פריט[])`, which does not compile.
#[test]
fn adding_an_item_to_an_empty_list_writes_no_leading_comma() {
    let text = "#רשימה()";
    let pos = u16p(text, text.find('(').unwrap() + 1);
    let answer = listedit(text, "add", json!({ "pos": pos }));
    assert_eq!(answer["edit"]["text"], "#רשימה(פריט[])");
}
