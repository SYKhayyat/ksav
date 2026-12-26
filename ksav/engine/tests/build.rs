//! `POST /build`: the document printed by the engine its settings name
//! (BACKENDS.md step 4).

use serde_json::{json, Value};

fn build(request: Value) -> Value {
    serde_json::from_str(&ksav_engine::build::build_request(&request.to_string()).json()).unwrap()
}

fn build_tex(request: Value) -> Value {
    serde_json::from_str(&ksav_engine::build::build_tex_request(&request.to_string()).json())
        .unwrap()
}

#[test]
fn a_typst_document_builds_in_process() {
    let out = build(json!({ "body": "שלום עולם\n" }));
    assert_eq!(out["engine"], "typst");
    assert_eq!(out["ok"], true, "{out}");
    assert!(out["pdf_base64"].as_str().is_some_and(|p| !p.is_empty()));
    assert_eq!(out["report"], json!([]));
}

#[test]
fn the_source_of_a_latex_document_is_every_file_its_build_reads() {
    let out = build(json!({ "body": "שלום עולם\n", "engine": "latex", "format": "source" }));
    assert_eq!(out["ok"], true, "{out}");
    let names: Vec<_> = out["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["name"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(names[..3], ["document.tex", "ksav.sty", "ksav-fonts.tex"]);
    // The fonts the build loads by file ship with it, so the source builds.
    assert!(
        names.iter().any(|n| n == "FrankRuhlHofshi-Regular.otf"),
        "{names:?}"
    );
    assert!(out["files"][0]["text"]
        .as_str()
        .unwrap()
        .contains("\\begin{document}"));
}

/// Q2: a document that says *stop* stops before any engine runs, and the
/// report is the reason — so this holds on a machine with no TeX at all.
#[test]
fn a_latex_build_stops_at_what_latex_cannot_print_when_the_document_says_so() {
    let body = "#let x = 1\n\nשלום\n";
    let out = build(json!({ "body": body, "engine": "latex", "unprintable": "stop" }));
    assert_eq!(out["ok"], false, "{out}");
    assert_eq!(out["unprintable"], "stop");
    let report = out["report"].as_array().unwrap();
    assert!(
        report
            .iter()
            .any(|g| g["kind"] == "refused" && g["line"] == 1),
        "{out}"
    );
    assert!(out["pdf_base64"].is_null());
}

/// A UTF-16 offset as the byte offset in `text` it names.
///
/// `/build`'s offsets are on the wire, and every other wire position is the
/// client's UTF-16; the test's own slicing is in bytes.
fn byte_of_utf16(text: &str, at: usize) -> usize {
    let mut seen = 0usize;
    for (byte, ch) in text.char_indices() {
        if seen == at {
            return byte;
        }
        seen += ch.len_utf16();
    }
    text.len()
}

/// #271: the source export says which document offset each line of
/// `document.tex` starts from, for both TeX writers.
#[test]
fn the_source_carries_the_table_back_to_the_documents_lines() {
    for engine in ["latex", "context"] {
        let body = "פסקה ראשונה\n\nפסקה שניה\n";
        let out = build(json!({ "body": body, "engine": engine, "format": "source" }));
        assert_eq!(out["ok"], true, "{out}");
        let text = out["files"][0]["text"].as_str().unwrap();
        let map = out["line_map"].as_array().expect("a line map");
        assert_eq!(
            map.len(),
            text.lines().count(),
            "{engine}: one offset per emitted line"
        );
        let line = text
            .lines()
            .position(|l| l.contains("פסקה שניה"))
            .expect("the second paragraph in the emitted source");
        let offset = map[line].as_u64().unwrap() as usize;
        let byte = byte_of_utf16(body, offset);
        assert_eq!(
            body[..byte].matches('\n').count() + 1,
            3,
            "{engine}: the line of the second paragraph maps to its own source line"
        );
        assert!(
            offset <= body.encode_utf16().count(),
            "{engine}: the offset is inside the document"
        );
        assert!(
            map[0].as_u64().unwrap() <= offset as u64,
            "{engine}: the table runs forward"
        );
    }
}

/// The line map and the report's `from` are positions in the writer's text, and
/// JavaScript indexes strings in UTF-16: Hebrew is two bytes and one unit, an
/// astral emoji is four bytes and two units. Returning byte offsets put every
/// later line and gap at a different place in the editor than in the source.
#[test]
fn the_source_line_map_and_report_are_utf16_across_hebrew_and_astral_text() {
    let body = "😀 שלום\n\n#let x = 1\n\nפסקה אחרונה\n";
    let out = build(json!({ "body": body, "engine": "latex", "format": "source" }));
    assert_eq!(out["ok"], true, "{out}");
    let text = out["files"][0]["text"].as_str().unwrap();
    let map = out["line_map"].as_array().expect("a line map");
    let line = text
        .lines()
        .position(|l| l.contains("פסקה אחרונה"))
        .expect("the last paragraph in the emitted source");
    let want = body[..body.find("פסקה אחרונה").unwrap()]
        .chars()
        .map(char::len_utf16)
        .sum::<usize>();
    assert_eq!(
        map[line].as_u64().unwrap() as usize,
        want,
        "the emitted line points at the paragraph in UTF-16 units"
    );
    let report = out["report"].as_array().expect("a report");
    let gap = report
        .iter()
        .find(|g| g["kind"] == "refused")
        .expect("#let is refused by LaTeX");
    let at = body.find("#let").unwrap();
    let want_from = body[..at].chars().map(char::len_utf16).sum::<usize>();
    assert_eq!(
        gap["from"].as_u64().unwrap() as usize,
        want_from,
        "the report's span is in UTF-16 units too"
    );
}

#[test]
fn the_source_of_a_context_document_loads_its_environment() {
    let out = build(json!({ "body": "שלום\n", "engine": "context", "format": "source" }));
    assert_eq!(out["ok"], true, "{out}");
    assert_eq!(out["engine"], "context");
    let names: Vec<_> = out["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["name"].as_str().unwrap().to_owned())
        .collect();
    assert!(names.iter().any(|n| n == "ksav-env.tex"), "{names:?}");
    let tex = out["files"][0]["text"].as_str().unwrap();
    assert!(tex.contains("\\environment ksav-env"), "{tex}");
}

/// BACKENDS.md §6: the Typst preview of a LaTeX document marks what LaTeX
/// will not print, at the line it is written on.
#[test]
fn the_preview_marks_what_the_documents_engine_cannot_print() {
    let body = "שלום\n\n#let x = 1\n";
    let compile = |extra: Value| -> Value {
        let mut request = json!({ "body": body });
        request
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        serde_json::from_str(&ksav_engine::compile_request(&request.to_string()).json()).unwrap()
    };
    let marked = |out: &Value, severity: &str| {
        out["diagnostics"].as_array().unwrap().iter().any(|d| {
            d["severity"] == severity
                && d["line"] == 3
                && d["message"].as_str().unwrap().starts_with("LaTeX")
        })
    };
    let typst = compile(json!({}));
    assert!(
        !marked(&typst, "error") && !marked(&typst, "warning"),
        "{typst}"
    );
    let stop = compile(json!({ "engine": "latex" }));
    assert!(marked(&stop, "error"), "{stop}");
    let omit = compile(json!({ "engine": "latex", "unprintable": "omit" }));
    assert!(marked(&omit, "warning"), "{omit}");
}

/// #330: the service a LAN caller can reach never starts TeX, while the
/// source export stays open and the native door reaches the running branch.
#[test]
fn build_refuses_to_run_tex_and_build_tex_is_the_door_that_runs_it() {
    let out = build(serde_json::json!({
        "body": "שלום\n", "engine": "latex", "format": "pdf"
    }));
    assert!(
        out["error"]
            .as_str()
            .is_some_and(|e| e.contains("build-tex")),
        "{out}"
    );
    // The source export is still reachable through `/build`.
    let source = build(serde_json::json!({
        "body": "שלום\n", "engine": "latex", "format": "source"
    }));
    assert_eq!(source["ok"], true, "{source}");
    // And the native door gets past the refusal (it may then say there is no
    // TeX on this machine, which is a different answer).
    let native = build_tex(serde_json::json!({
        "body": "שלום\n", "engine": "latex", "format": "pdf", "unprintable": "omit"
    }));
    assert!(
        native["error"].as_str()
            != Some("running TeX is loopback-only; ask /build-tex from the application"),
        "{native}"
    );
}

/// #273: a build answers with its PDF's pages as SVG, the same contract
/// `/compile` answers with, so a `printed` box draws them with the preview's
/// own page renderer. The glyph outlines are flattened here, like Typst's.
#[test]
fn a_typst_build_answers_with_the_pdfs_pages_as_svg() {
    let out = build(json!({ "body": "שלום עולם\n" }));
    let pages = out["pages_svg"].as_array().expect("pages_svg on a build");
    assert!(!pages.is_empty(), "{out}");
    let first = pages[0].as_str().expect("a page is SVG text");
    assert!(
        first.starts_with("<svg"),
        "{}",
        first.chars().take(80).collect::<String>()
    );
    assert!(
        first.contains("viewBox=\"0 0 "),
        "{}",
        first.chars().take(200).collect::<String>()
    );
    assert!(first.contains("<path"), "a page has its drawing");
    assert!(!first.contains("<use"), "outlines are flattened, not <use>");
    // A source export has no pages: it was never printed.
    let source = build(json!({ "body": "שלום\n", "format": "source" }));
    assert_eq!(source["pages_svg"], json!([]));
}

/// `/build` on a Typst document is a layout, and a layout has a deadline.
///
/// `dispatch` gives the compile deadline and the in-flight cap to `Cost::Layout`
/// services only, and `build` was declared `Work` because its LaTeX branch runs
/// an external engine with its own deadline. The Typst branch is a full
/// `compile_parts` layout, so a runaway `#for` posted to `/build` ran with no
/// deadline at all.
#[test]
fn a_runaway_typst_export_is_abandoned_at_the_compile_deadline() {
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

// --------------------------------------------------------------- /report
//
// The compatibility report (BACKENDS.md §2): the same table `/build` answers
// with, evaluated over the document for every engine, without running one.

fn report(request: Value) -> Value {
    serde_json::from_str(&ksav_engine::build::report_request(&request.to_string()).json()).unwrap()
}

/// A plain document — prose and a note — is printable as written by all three,
/// and each engine's gap list is empty.
#[test]
fn the_report_says_a_plain_document_is_printable_by_every_engine() {
    let out = report(json!({ "body": "שלום #הערה[א]\n" }));
    assert_eq!(out["portable"], json!(["typst", "latex", "context"]));
    for engine in ["typst", "latex", "context"] {
        assert_eq!(out["engines"][engine], json!([]), "{engine}: {out}");
    }
}

/// A construct another engine refuses is listed under that engine with its
/// line, its kind and the reason, and the portability line names the engines
/// that print it.
#[test]
fn the_report_lists_each_engines_gaps_with_their_line() {
    let body = "פסקה\n\n#let x = 1\n\nשלום\n";
    let out = report(json!({ "body": body }));
    assert_eq!(out["portable"], json!(["typst"]), "{out}");
    assert_eq!(out["engines"]["typst"], json!([]), "{out}");
    for engine in ["latex", "context"] {
        let gaps = out["engines"][engine].as_array().unwrap();
        let raw = gaps
            .iter()
            .find(|g| g["kind"] == "refused")
            .unwrap_or_else(|| panic!("{engine} refuses the Typst code: {out}"));
        assert_eq!(raw["line"], 3, "{out}");
        assert!(
            raw["why"].as_str().is_some_and(|w| !w.is_empty()),
            "a refusal says why: {out}"
        );
    }
}

/// The report is `/build`'s own table: the gaps it lists for the document's
/// engine are the gaps a build answers with, row for row.
#[test]
fn the_report_agrees_with_the_build_report_of_the_same_document() {
    let body = "#let x = 1\n\nשלום\n";
    let out = build(json!({ "body": body, "engine": "latex", "unprintable": "stop" }));
    let compat = report(json!({ "body": body, "engine": "latex" }));
    assert_eq!(compat["engines"]["latex"], out["report"]);
}

/// Reading the report starts no engine and lays nothing out: a document only
/// LaTeX can print answers on a machine with no TeX at all, and the answer
/// says so per engine rather than failing.
#[test]
fn the_report_needs_no_engine_to_run() {
    let body = "א #לטך(`\\hfill`) ב\n";
    let out = report(json!({ "body": body }));
    assert_eq!(out["portable"], json!(["latex"]), "{out}");
    assert_eq!(out["engines"]["latex"], json!([]), "{out}");
    let typst = out["engines"]["typst"].as_array().unwrap();
    assert!(
        typst
            .iter()
            .any(|g| g["kind"] == "refused" && g["line"] == 1),
        "{out}"
    );
}
