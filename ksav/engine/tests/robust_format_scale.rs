// Exporting a sefer whose notes are written the deferred way.
//
// `resolve_deferred` substitutes every marker with the note it stands for and
// removes the definitions. It asked every marker whether every body held it,
// every body whether another body held it, and then applied its edits with
// `replace_range` one at a time — three quadratic passes over the note count.
// On 2,000 deferred notes in a debug build the Markdown export took 4.6 s on
// 120 KB of source; 4,000 is several times that.
//
// One sorted sweep answers containment, the outermost bodies are one pass, and
// the edits are written into pieces and joined once. Held to a generous ceiling
// here because it is the quadratic gap that is being watched.

use ksav_engine::services;
use std::time::{Duration, Instant};

fn call(name: &str, request: serde_json::Value) -> serde_json::Value {
    let text = services::call(name, &request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|e| {
        panic!(
            "{name} answered non-JSON: {e}
{text}"
        )
    })
}

#[test]
fn exporting_many_deferred_notes_is_linear() {
    let _quiet = crate::timing_lock();
    let mut text = String::new();
    for i in 0..4_000 {
        text.push_str(&format!("טקסט {i} #הערה_בשם(\"{i}\") "));
    }
    for i in 0..4_000 {
        text.push_str(&format!("\n#גוף_הערה(\"{i}\")[הערה {i} ועוד]"));
    }
    let started = Instant::now();
    let answer = call(
        "format",
        serde_json::json!({ "from": "ksav", "to": "markdown", "text": text }),
    );
    let elapsed = started.elapsed();
    assert_eq!(answer["ok"], true, "the export refused: {answer}");
    let out = answer["text"].as_str().unwrap_or("");
    assert!(
        !out.contains("גוף_הערה") && !out.contains("הערה_בשם"),
        "a deferred marker survived the export"
    );
    assert!(
        out.contains("הערה 3999 ועוד"),
        "the last note's words are missing from the export"
    );
    assert!(
        elapsed < Duration::from_secs(5),
        "the deferred export took {elapsed:?} on 4,000 notes"
    );
}
