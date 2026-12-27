//! The export's compile deadline, alone in its own test binary: it sets
//! `KSAV_COMPILE_TIMEOUT_MS`, which every build in the same process would read.

use serde_json::{json, Value};

/// `/build` on a Typst document is a layout, and a layout has a deadline.
///
/// `dispatch` gives the compile deadline and the in-flight cap to `Cost::Layout`
/// services only, and `build` was declared `Work` because its LaTeX branch runs
/// an external engine with its own deadline. The Typst branch is a full
/// `compile_parts` layout, so a runaway `#for` posted to `/build` ran with no
/// deadline at all.
#[test]
fn a_runaway_typst_export_is_abandoned_at_the_compile_deadline() {
    let _env = crate::env_lock();
    std::env::set_var("KSAV_COMPILE_TIMEOUT_MS", "300");
    let svc = ksav_engine::services::find("build").expect("the build service exists");
    let body = json!({
        "body": "#for i in range(200000) [א ]",
        "engine": "typst",
        "format": "pdf",
    })
    .to_string();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let out =
            ksav_engine::dispatch::dispatch(svc, body, Some(std::time::Duration::from_millis(300)));
        let _ = tx.send(out);
    });
    let started = std::time::Instant::now();
    let answer = rx
        .recv_timeout(std::time::Duration::from_secs(10))
        .unwrap_or_else(|_| {
            panic!(
                "the export never answered within ten seconds — a Typst export is a layout \
                 and must be given the compile deadline like every other one"
            )
        });
    assert!(
        started.elapsed() < std::time::Duration::from_secs(5),
        "the deadline was 300 ms and the answer took {:?}",
        started.elapsed()
    );
    std::env::remove_var("KSAV_COMPILE_TIMEOUT_MS");
    assert!(
        answer.contains("abandoned") || answer.contains("ננטש"),
        "a build that ran past its deadline says so: {answer}"
    );
    let parsed: Value = serde_json::from_str(&answer).expect("a build refusal is JSON");
    assert!(parsed["report"].is_array(), "{answer}");
    assert!(parsed["errors"].is_array(), "{answer}");
    assert_eq!(parsed["engine"], "typst", "{answer}");
}
