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
    // A runaway export from another test in this binary may still be draining
    // when this one takes its turn; the counter is process-wide. Wait for the
    // previous runaway before asking, so the answer below is this export's own.
    let before = std::time::Instant::now();
    while ksav_engine::dispatch::abandoned_compiles() > 0
        && before.elapsed() < std::time::Duration::from_secs(60)
    {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    // The export is the same one an earlier test has already warmed (fonts,
    // prelude, layout caches), so a 300 ms budget could finish in a release
    // build before the deadline and never exercise abandonment at all. One
    // millisecond cannot be beaten by any real layout, warmed or not.
    let deadline = std::time::Duration::from_millis(1);
    std::env::set_var("KSAV_COMPILE_TIMEOUT_MS", "1");
    let svc = ksav_engine::services::find("build").expect("the build service exists");
    let body = json!({
        "body": "#for i in range(20000) [א ]",
        "engine": "typst",
        "format": "pdf",
    })
    .to_string();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let out = ksav_engine::dispatch::dispatch(svc, body, Some(deadline));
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
        "the deadline was 1 ms and the answer took {:?}",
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

    // The abandoned layout keeps running on its detached thread — Typst has no
    // interruption — and a second layout is refused until it truly ends (#527).
    // Wait for it before releasing `env_lock`, so the next test in this binary is
    // not met with that refusal.
    let waited = std::time::Instant::now();
    while ksav_engine::dispatch::abandoned_compiles() > 0
        && waited.elapsed() < std::time::Duration::from_secs(180)
    {
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    eprintln!("the abandoned layout drained in {:?}", waited.elapsed());
}
