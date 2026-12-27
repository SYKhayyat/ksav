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

/// `brackets` asked for the whole build facts on every call, rebuilding the
/// prelude tables every time — seconds of work for an empty document. Once
/// loaded, the same question has to be answered at once.
#[test]
fn brackets_analyze_reuses_the_loaded_facts() {
    let _quiet = crate::timing_lock();
    let request = serde_json::json!({ "text": "" });
    let first = call("brackets", request.clone());
    assert_eq!(first["ok"], true, "{first}");
    let started = Instant::now();
    let second = call("brackets", request);
    let elapsed = started.elapsed();
    assert_eq!(second["ok"], true, "{second}");
    assert!(
        elapsed < Duration::from_secs(1),
        "a second brackets analysis took {elapsed:?}; the facts are being rebuilt"
    );
}

/// Thousands of mismatched brackets on one line used to cost minutes: every
/// unclosed opener searched the line around it and every UTF-16 offset walked
/// the document from its start. The analysis has to stay linear in the text.
#[test]
fn brackets_analyze_is_linear_on_many_mismatched_commands() {
    let _quiet = crate::timing_lock();
    let body = "#הדגשה(]".repeat(5_000);
    // Warm the process-wide facts cache so this measures the analysis, not the
    // one-time prelude read.
    let _ = call("brackets", serde_json::json!({ "text": "" }));
    let started = Instant::now();
    let answer = call("brackets", serde_json::json!({ "text": body }));
    let elapsed = started.elapsed();
    assert_eq!(answer["ok"], true, "{answer}");
    assert!(
        answer["problems"].as_array().is_some_and(|p| !p.is_empty()),
        "the mismatched commands were not noticed"
    );
    assert!(
        elapsed < Duration::from_secs(3),
        "brackets analysis took {elapsed:?} on five thousand mismatched commands"
    );
}
