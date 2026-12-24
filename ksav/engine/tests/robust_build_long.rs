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

/// A single paragraph longer than the PDF writer's glyph range used to panic
/// the whole build service. The export has to answer a diagnostic, not crash.
#[test]
fn build_answers_a_very_long_paragraph_without_panicking() {
    let body = "א".repeat(100_000);
    let answer = call("build", serde_json::json!({ "body": body }));
    assert!(answer.is_object(), "{answer}");
    let errors = answer["errors"].as_array().cloned().unwrap_or_default();
    assert!(
        errors
            .iter()
            .any(|e| e.as_str().is_some_and(|s| s.contains("PDF"))),
        "the refused PDF must say why: {answer}"
    );
}
