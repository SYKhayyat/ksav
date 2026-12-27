// The list services answer one row per heading or mark with UTF-16 offsets.
//
// `byte_to_utf16` walks the whole prefix of the text for every offset it is
// asked about, so a service that asks it once per row — seven times per heading
// in `headingedit headings`, twice per row in `outline` — is quadratic in the
// document. The editor asks for the heading rows when the text changes, so on a
// sefer with a few thousand headings every keystroke paid for it: `headingedit
// headings` took over half a minute on a 650 KB sefer in a debug build.
//
// `docnodes::Utf16Table` is the amortised conversion that already answers this
// for the linked sort; these services use it too. The threshold is generous —
// it is the quadratic gap between the two that it is watching, not a
// millisecond budget.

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

fn sefer(sections: usize) -> String {
    let mut out = String::new();
    for i in 0..sections {
        out.push_str(&format!(
            "#כותרת1[פרק {i}]\n\n#כותרת2[סימן {i}]\n\nדברי הפוסקים בענין זה, ועיין ב#הדגשה[שולחן ערוך] סימן {i}, ובמה שכתב שם (רש\"י) בד\"ה כך.#הערה[עיין שם באריכות, {i}].\n\n"
        ));
    }
    out
}

#[test]
fn heading_lists_are_linear_on_a_sefer_of_headings() {
    let _quiet = crate::timing_lock();
    let text = sefer(600);
    let started = Instant::now();
    let answer = call(
        "headingedit",
        serde_json::json!({ "text": text, "op": "headings" }),
    );
    let elapsed = started.elapsed();
    assert_eq!(answer["ok"], true, "headingedit refused: {answer}");
    assert_eq!(
        answer["headings"].as_array().map(|h| h.len()),
        Some(1200),
        "not every heading came back"
    );
    assert!(
        elapsed < Duration::from_secs(5),
        "headingedit headings took {elapsed:?} on {} sections",
        600
    );

    let started = Instant::now();
    let answer = call("outline", serde_json::json!({ "text": text }));
    let elapsed = started.elapsed();
    assert_eq!(answer["ok"], true, "outline refused: {answer}");
    assert!(
        answer["rows"].as_array().is_some_and(|r| r.len() == 1200),
        "the outline did not answer every heading"
    );
    assert!(
        elapsed < Duration::from_secs(5),
        "outline took {elapsed:?} on {} sections",
        600
    );
}

/// The deferred-note scan answers every marker and every body with four to six
/// UTF-16 offsets each, and does it for the whole document at a time.
#[test]
fn deferred_scan_is_linear_on_many_deferred_notes() {
    let _quiet = crate::timing_lock();
    let mut text = String::new();
    for i in 0..1_500 {
        text.push_str(&format!("#הערה_בשם(\"{i}\") "));
    }
    for i in 0..1_500 {
        text.push_str(&format!("\n#גוף_הערה(\"{i}\")[הערה {i}]"));
    }
    let started = Instant::now();
    let answer = call(
        "deferred",
        serde_json::json!({ "text": text, "op": "scan" }),
    );
    let elapsed = started.elapsed();
    assert_eq!(answer["ok"], true, "deferred scan refused: {answer}");
    assert_eq!(
        answer["refs"].as_array().map(|r| r.len()),
        Some(1_500),
        "not every marker came back"
    );
    assert_eq!(
        answer["defs"].as_array().map(|d| d.len()),
        Some(1_500),
        "not every body came back"
    );
    assert!(
        elapsed < Duration::from_secs(5),
        "deferred scan took {elapsed:?} on 1,500 deferred notes"
    );
}
