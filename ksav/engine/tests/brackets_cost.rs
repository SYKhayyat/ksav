//! What the edit-time `brackets analyze` costs (#444, #484).
//!
//! Every edit sends the compile's speculative heal through `brackets analyze`,
//! and the browser engine answers one call at a time. That call used to build
//! the whole facts table (five parses of the 550 KB prelude) on a worker's
//! first edit and the whole call tree on every edit, so the notes narrowing
//! queued behind it for seconds. What this pins:
//!
//! 1. The compile's question (`structure: false`) answers without the call
//!    tree, and is answered from the first call on without building the facts.
//! 2. The full analysis still returns the structural findings the linter reads.
//! 3. A balanced document does not send its own text back as `healed` to the
//!    edit path that opts out, while the ordinary service answer still carries
//!    the echo its contract promises.

use ksav_engine::services;
use serde_json::{json, Value};
use std::time::Instant;

fn call(request: &Value) -> Value {
    let text = services::call("brackets", &request.to_string());
    serde_json::from_str(&text)
        .unwrap_or_else(|e| panic!("brackets answered non-JSON: {e}\n{text}"))
}

/// A sefer with the syntax a writer actually uses: headings, bold, notes, a
/// list and a table in most chapters. About 120 KB at 40 chapters.
fn sefer(chapters: usize) -> String {
    let mut s = String::new();
    for c in 0..chapters {
        s.push_str(&format!("#כותרת1[פרק {}]\n\n", c + 1));
        for p in 0..10 {
            s.push_str(&format!(
                "ויאמר רבי שמעון בן יוחאי, כל אותן {} שנים שהיה יושב במערה, היה מתעסק \
                 בדברי תורה ובסודות העליונים, ולמד {} וכן אמרו במסכת ברכות עמוד {}.\n\
                 #הערה[ביאור: עיין לעיל.]\n\n",
                p + 1,
                "#הדגשה[סוד]",
                p + 2
            ));
        }
        s.push_str("- ראשון\n- שני\n- שלישי\n\n#טבלה(עמודות: 2, תא[א], תא[ב])\n\n");
    }
    s
}

#[test]
fn the_edit_time_analysis_is_cheap_and_leaves_the_structure_to_the_linter() {
    let doc = sefer(40);
    assert!(doc.len() > 100_000, "fixture is only {} bytes", doc.len());

    // The first bracket call in this process: this is the one that used to
    // spend seconds building facts before answering.
    let started = Instant::now();
    let cheap =
        call(&json!({ "text": doc, "op": "analyze", "structure": false, "echo_healed": false }));
    let first_ms = started.elapsed().as_secs_f64() * 1000.0;
    println!(
        "first edit-time analysis on {} KB: {first_ms:.1} ms",
        doc.len() / 1024
    );
    assert_eq!(cheap["ok"], true, "{cheap}");
    assert!(
        cheap["problems"].as_array().is_some_and(Vec::is_empty),
        "{cheap}"
    );
    assert!(
        cheap.get("orphans").is_none(),
        "the cheap analysis built the call tree: {cheap}"
    );
    assert!(
        cheap.get("lists").is_none(),
        "the cheap analysis built the call tree: {cheap}"
    );
    assert!(
        cheap.get("healed").is_none(),
        "a balanced document was sent back as healed: {cheap}"
    );
    // Even an unoptimised test build answers in tens of milliseconds once it
    // does not parse the prelude; seconds means the facts or the tree is back.
    assert!(
        first_ms < 1500.0,
        "the first edit-time analysis took {first_ms:.1} ms on {} KB — it is building the facts or the tree",
        doc.len() / 1024
    );

    // Repeated edit-time asks stay cheap.
    let mut times: Vec<f64> = (0..5)
        .map(|_| {
            let started = Instant::now();
            std::hint::black_box(call(
                &json!({ "text": doc, "op": "analyze", "structure": false, "echo_healed": false }),
            ));
            started.elapsed().as_secs_f64() * 1000.0
        })
        .collect();
    times.sort_by(f64::total_cmp);
    let median = times[times.len() / 2];
    println!("repeated edit-time analysis median: {median:.1} ms");
    assert!(
        median < 400.0,
        "the edit-time analysis took {median:.1} ms on {} KB",
        doc.len() / 1024
    );

    // The linter's full question still carries the structural findings.
    let full = call(&json!({ "text": doc, "op": "analyze" }));
    assert_eq!(full["ok"], true, "{full}");
    assert!(
        full["orphans"].is_array(),
        "the full analysis lost orphans: {full}"
    );
    assert!(
        full["lists"].is_array(),
        "the full analysis lost lists: {full}"
    );
    assert_eq!(
        full["healed"], *doc,
        "a balanced document is its own healed copy"
    );

    // A document that needs a repair still gets its repaired copy.
    let broken =
        call(&json!({ "text": "א [ב", "op": "analyze", "structure": false, "echo_healed": false }));
    assert_eq!(broken["problems"][0]["kind"], "unclosed", "{broken}");
    assert_eq!(broken["healed"], "א [ב]", "{broken}");

    // The structural findings themselves are correct on a small document.
    let orphan = "יתום: #פריט[בודד]\n#טבלה(עמודות: 1, תא[ב])";
    let answer = call(&json!({ "text": orphan, "op": "analyze" }));
    let orphans = answer["orphans"].as_array().expect("orphans");
    assert_eq!(orphans.len(), 1, "{answer}");
    assert_eq!(orphans[0]["name"], "פריט", "{answer}");
}
