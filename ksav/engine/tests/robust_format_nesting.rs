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

/// A deeply nested emphasis tower must not take the export walk's stack with
/// it. The walk is recursive in the document's nesting; thousands of levels
/// used to overflow the stack before the first word came out.
#[test]
fn format_survives_deeply_nested_commands() {
    let body = format!("{}x{}", "#הדגשה[".repeat(4_000), "]".repeat(4_000));
    let answer = call(
        "format",
        serde_json::json!({ "from": "ksav", "to": "markdown", "text": body }),
    );
    assert_eq!(answer["ok"], true, "{answer}");
    assert!(
        answer["text"].as_str().is_some_and(|t| !t.is_empty()),
        "the deep document exported nothing: {answer}"
    );
}

/// A chain of deferred notes is deep nesting too. Resolving it recursively
/// overflowed the stack at a few thousand links; it has to export.
#[test]
fn format_expands_a_deep_deferred_note_chain() {
    let n = 3_000usize;
    let mut body = String::from(
        "#הערה_בשם(\"n0\")

",
    );
    for i in 0..n {
        body.push_str(&format!(
            "#גוף_הערה(\"n{i}\")[#הערה_בשם(\"n{}\")]
",
            i + 1
        ));
    }
    body.push_str(&format!(
        "#גוף_הערה(\"n{n}\")[סוף]
"
    ));
    let answer = call(
        "format",
        serde_json::json!({ "from": "ksav", "to": "markdown", "text": body }),
    );
    assert_eq!(answer["ok"], true, "the deep deferred chain was refused");
}
