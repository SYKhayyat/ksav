// The bulk note sweeps rewrite a whole sefer at once: `noteflow defer-all`
// moves every inline note to the foot, and `noteflow inline` with `all` brings
// every deferred note back into the sentence. They must be linear in the note
// count: one reverse pass over the notes, one answer, never a text rebuilt per
// note. The threshold is generous — it is the quadratic gap that is being
// watched, not a millisecond budget.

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
fn bulk_note_sweeps_are_linear_on_thousands_of_notes() {
    let _quiet = crate::timing_lock();
    let count = 3_000;
    let mut text = String::new();
    for i in 0..count {
        text.push_str(&format!("מילה#הערה[הערה {i}] "));
    }
    text.push('\n');

    let started = Instant::now();
    let away = call(
        "noteflow",
        serde_json::json!({ "text": text, "op": "defer-all" }),
    );
    let elapsed = started.elapsed();
    assert_eq!(
        away["edit"]["moved"], count,
        "not every note was deferred: {away}"
    );
    let deferred = away["edit"]["text"].as_str().unwrap().to_string();
    assert!(
        elapsed < Duration::from_secs(10),
        "defer-all took {elapsed:?} on {count} notes"
    );

    let started = Instant::now();
    let home = call(
        "noteflow",
        serde_json::json!({ "text": deferred, "op": "inline", "all": true }),
    );
    let elapsed = started.elapsed();
    assert_eq!(
        home["edit"]["moved"], count,
        "not every note came back: {home}"
    );
    assert_eq!(
        home["edit"]["text"].as_str().unwrap().trim(),
        text.trim(),
        "the recalled document is not the one we started with"
    );
    assert!(
        elapsed < Duration::from_secs(10),
        "inline all took {elapsed:?} on {count} notes"
    );
}
