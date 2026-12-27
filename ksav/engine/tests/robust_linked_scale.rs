use ksav_engine::services;

fn call(name: &str, request: serde_json::Value) -> serde_json::Value {
    let text = services::call(name, &request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|e| {
        panic!(
            "{name} answered non-JSON: {e}
{text}"
        )
    })
}
use std::time::{Duration, Instant};

/// The linked sort answers one row per unit with UTF-16 offsets. Converting
/// each offset by walking the text from the start was quadratic: ten thousand
/// Hebrew paragraphs took over ten seconds.
#[test]
fn linked_sort_is_linear_on_many_hebrew_paragraphs() {
    let _quiet = crate::timing_lock();
    let body = "טקסט עם מילים

"
    .repeat(10_000);
    let started = Instant::now();
    let answer = call(
        "linked",
        serde_json::json!({ "op": "sort", "commentary": body, "base": body }),
    );
    let elapsed = started.elapsed();
    assert_eq!(answer["ok"], true, "linked sort refused: {answer}");
    assert!(
        answer["units"]
            .as_array()
            .is_some_and(|u| u.len() == 10_000),
        "the sort did not answer every paragraph"
    );
    assert!(
        elapsed < Duration::from_secs(5),
        "the linked sort took {elapsed:?} on ten thousand paragraphs"
    );
}
