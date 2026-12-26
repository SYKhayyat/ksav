//! `POST /build`: the document printed by its own engine (BACKENDS.md step 4).
//!
//! `/compile` is the live Typst preview and stays that. `/build` is the
//! *export*: it reads the document's `engine` setting, runs that engine, and
//! answers with the PDF (or, with `"format": "source"`, the files the engine
//! reads) beside a report of what that engine does not print as written.
//!
//! One service for every engine rather than one per engine, so the client asks
//! one question — *print this* — and the document's own setting answers which
//! engine does it. Typst runs in process; LaTeX runs the system's LuaLaTeX
//! through [`crate::tex`].
//!
//! Every target answers it: the source of any engine, and a Typst PDF, need
//! nothing but the engine. Only *running* LuaLaTeX needs the installed
//! application; the browser build answers that one request with a sentence.

#[cfg(not(target_arch = "wasm32"))]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(not(target_arch = "wasm32"))]
use std::sync::{Arc, Mutex};

use base64::Engine as _;

use crate::model::capability::{portable, Report, Support};
use crate::model::Unprintable;
use crate::model::{latex, Document, Engine};
use crate::services::Reply;
use crate::wire::{read_document, DocumentRequest};
use crate::{compile_parts, Wants};

/// One running build, keyed by the document it is building (#293). An export
/// asked for again cancels that document's previous run and waits for it to
/// acknowledge before starting another in the same job directory, while an
/// export of a different document runs beside it.
#[cfg(not(target_arch = "wasm32"))]
struct Running {
    cancel: Arc<AtomicBool>,
    done: (Mutex<bool>, std::sync::Condvar),
}

#[cfg(not(target_arch = "wasm32"))]
impl Running {
    fn new() -> Self {
        Self {
            cancel: Arc::new(AtomicBool::new(false)),
            done: (Mutex::new(false), std::sync::Condvar::new()),
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
static RUNNING: Mutex<Option<std::collections::HashMap<String, Arc<Running>>>> = Mutex::new(None);

/// Serialises the start handshake so two starts for the same key cannot both
/// see no previous run.
#[cfg(not(target_arch = "wasm32"))]
static START: Mutex<()> = Mutex::new(());

/// A started build's guard: exposes the cancel flag and clears the registry
/// entry and wakes any same-key start waiting on it when dropped.
#[cfg(not(target_arch = "wasm32"))]
struct Job {
    key: String,
    running: Arc<Running>,
}

#[cfg(not(target_arch = "wasm32"))]
impl Job {
    fn cancel(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.running.cancel)
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl Drop for Job {
    fn drop(&mut self) {
        {
            let (lock, cv) = &self.running.done;
            if let Ok(mut done) = lock.lock() {
                *done = true;
                cv.notify_all();
            }
        }
        let mut running = RUNNING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(map) = running.as_mut() {
            if map
                .get(&self.key)
                .is_some_and(|r| Arc::ptr_eq(r, &self.running))
            {
                map.remove(&self.key);
            }
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn start(key: &str) -> Job {
    let _serial = START
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let previous = {
        let mut running = RUNNING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        running
            .get_or_insert_with(std::collections::HashMap::new)
            .remove(key)
    };
    if let Some(previous) = previous {
        previous.cancel.store(true, Ordering::Relaxed);
        let (lock, cv) = &previous.done;
        let mut done = lock
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !*done {
            let left = until.saturating_duration_since(std::time::Instant::now());
            if left.is_zero() {
                break;
            }
            let (guard, _) = cv
                .wait_timeout(done, left)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            done = guard;
        }
    }
    let mine = Arc::new(Running::new());
    let mut running = RUNNING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    running
        .get_or_insert_with(std::collections::HashMap::new)
        .insert(key.to_owned(), Arc::clone(&mine));
    Job {
        key: key.to_owned(),
        running: mine,
    }
}

fn fnv(text: &str) -> u64 {
    text.as_bytes()
        .iter()
        .fold(0xcbf2_9ce4_8422_2325_u64, |h, &b| {
            (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
        })
}

/// The report, as the client shows it: one row per construct the engine does
/// not print as written, with its line in the document.
fn report(doc: &Document, body: &str, engine: Engine) -> Vec<serde_json::Value> {
    // The line is a count of newlines, so bytes and characters agree; the span
    // itself is on the wire and the client indexes strings in UTF-16.
    let line = |at: usize| {
        body.as_bytes()[..at.min(body.len())]
            .iter()
            .filter(|&&b| b == b'\n')
            .count()
            + 1
    };
    Report::of(&doc.body, engine)
        .gaps
        .iter()
        .filter_map(|gap| {
            let (kind, why) = match gap.support {
                Support::Refused(why) => ("refused", why),
                Support::Approximate(how) => ("approximate", how),
                Support::Native => return None,
            };
            Some(serde_json::json!({
                "kind": kind,
                "feature": gap.feature.to_string(),
                "detail": gap.detail,
                "why": why,
                "line": line(gap.span.from),
                "from": crate::docnodes::byte_to_utf16(body, gap.span.from),
                "to": crate::docnodes::byte_to_utf16(body, gap.span.to),
            }))
        })
        .collect()
}

/// `/report`: the compatibility report — which engines print the document as
/// written, and what each refuses or approximates — without running an engine
/// (BACKENDS.md §2).
///
/// This is the same table `/build` answers with, evaluated over the document
/// for **every** engine rather than only the document's own, so the settings
/// drawer can say what choosing another engine would cost before the writer
/// chooses it. It lays nothing out and starts no process, so every target
/// answers it, a browser tab included.
///
/// The answer is the gaps per engine in the same row shape `/build` uses
/// (`kind`, `feature`, `detail`, `why`, `line`, `from`, `to`), and `portable`:
/// the engines that refuse nothing.
///
/// A request that cannot be read is answered as malformed, exactly as `/build`
/// answers it, through the one wire reader both share.
pub fn report_request(input_json: &str) -> Reply {
    let DocumentRequest {
        v,
        expanded,
        cfg,
        parts,
    } = match read_document(input_json) {
        Ok(d) => d,
        Err(why) => return crate::wire::malformed_request(&why.he, &why.en),
    };
    let (assets, _missing, _refused) = crate::assets::Assets::from_request(&v);
    let body: &str = &expanded.text;
    let doc = Document::read_with_parts(body, &cfg, &assets, &parts);
    // The keys are the engine setting's own spellings (`typst`, `latex`,
    // `context`), the same ones `/build` answers `engine` with and the client
    // types `Engine` as (BACKENDS.md Q1).
    let key = |e: Engine| match serde_json::to_value(e) {
        Ok(serde_json::Value::String(s)) => s,
        _ => e.name().to_string(),
    };
    let mut engines = serde_json::Map::new();
    for &engine in Engine::ALL {
        engines.insert(
            key(engine),
            serde_json::Value::Array(report(&doc, body, engine)),
        );
    }
    let portable: Vec<String> = portable(&doc.body).into_iter().map(key).collect();
    Reply::ok(serde_json::json!({
        "portable": portable,
        "engines": serde_json::Value::Object(engines),
    }))
}

pub fn build_request(input_json: &str) -> Reply {
    build_common(input_json, false)
}

/// `/build-tex`: the same answer as [`build_request`], for a caller that is
/// allowed to run the document's TeX (#330). `/build` itself refuses that
/// branch — its harmless `format: "source"` export is reachable from a tablet
/// on the LAN, and it must not share a door with a process (#292, #330).
pub fn build_tex_request(input_json: &str) -> Reply {
    build_common(input_json, true)
}

fn build_common(input_json: &str, allow_tex: bool) -> Reply {
    let DocumentRequest {
        v,
        expanded,
        cfg,
        parts,
    } = match read_document(input_json) {
        Ok(d) => d,
        Err(why) => return crate::wire::malformed_request(&why.he, &why.en),
    };
    let (assets, _missing, _refused) = crate::assets::Assets::from_request(&v);
    let source_only = v.get("format").and_then(|x| x.as_str()) == Some("source");
    let body: &str = &expanded.text;
    let doc = Document::read_with_parts(body, &cfg, &assets, &parts);
    let engine = cfg.engine;
    let gaps = report(&doc, body, engine);
    let base = serde_json::json!({
        "engine": engine,
        "unprintable": cfg.unprintable,
        "report": gaps,
        // Pages are answered for a PDF build; a source export has none.
        "pages_svg": [],
    });
    let with = |mut base: serde_json::Value, extra: serde_json::Value| {
        if let (Some(b), serde_json::Value::Object(e)) = (base.as_object_mut(), extra) {
            b.extend(e);
        }
        base
    };

    match engine {
        Engine::Typst => {
            if source_only {
                return Reply::ok(with(
                    base,
                    serde_json::json!({
                        "ok": true,
                        "files": [{
                            "name": "document.typ",
                            "text": crate::assemble_source(body, &cfg),
                        }],
                    }),
                ));
            }
            let wants = Wants {
                pdf: true,
                source: false,
                lines: false,
                markers: false,
                text: false,
            };
            // **A Typst export is a layout, and a layout has a deadline.**
            //
            // `build` is `Cost::Work` because its LaTeX branch runs an external
            // engine with a five-minute deadline of its own, so `dispatch` gave
            // it neither the compile deadline nor the in-flight cap. The Typst
            // branch is `compile_parts` — exactly what `/compile` runs — so a
            // runaway `#for` posted to `/build` (which is `Reach::All`, open to a
            // tablet on the LAN) held a server worker thread until Typst
            // finished on its own, where `/compile` would have answered at the
            // deadline and released the worker.
            let shape = base.clone();
            let export = {
                let cfg = cfg.clone();
                let assets = assets.clone();
                move |body: String| -> Reply {
                    let result = compile_parts(&body, &cfg, &assets, wants, &Default::default());
                    let ok = result.ok();
                    let (pages, pages_error) = pages_of(result.pdf.as_deref());
                    Reply::ok(with(
                        base,
                        serde_json::json!({
                            "ok": ok,
                            "pdf_base64": result.pdf.as_ref().map(|p| base64::engine::general_purpose::STANDARD.encode(p)),
                            "pages_svg": pages,
                            "pages_error": pages_error,
                            "errors": result.diagnostics.iter().map(|d| d.message.clone()).collect::<Vec<_>>(),
                        }),
                    ))
                }
            };
            #[cfg(not(target_arch = "wasm32"))]
            {
                match crate::dispatch::run_bounded_with(
                    body.to_string(),
                    crate::dispatch::compile_deadline(),
                    crate::dispatch::compile_slots(),
                    export,
                ) {
                    Ok(reply) => reply,
                    // A refusal from the one dispatch policy arrives in the
                    // compile envelope (`error`, `diagnostics`); `/build`'s own
                    // reader draws `report` and `errors` and would throw on this
                    // answer with no `report`. So the build-shaped fields are
                    // added beside the sentence rather than instead of it.
                    Err(refusal) => {
                        let mut value: serde_json::Value = serde_json::from_str(&refusal)
                            .unwrap_or_else(|_| serde_json::json!({ "ok": false }));
                        if let (Some(object), Some(fields)) =
                            (value.as_object_mut(), shape.as_object())
                        {
                            for key in ["engine", "unprintable", "report", "pages_svg"] {
                                if let Some(field) = fields.get(key) {
                                    object.insert(key.to_string(), field.clone());
                                }
                            }
                            let said = object
                                .get("error")
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            object.insert("errors".to_string(), serde_json::json!([said]));
                        }
                        Reply::relayed(value.to_string())
                    }
                }
            }
            #[cfg(target_arch = "wasm32")]
            {
                export(body.to_string())
            }
        }
        tex @ (Engine::Latex | Engine::Context) => {
            let refused = gaps.iter().any(|g| g["kind"] == "refused");
            if source_only {
                // What the application's own build reads, so the export
                // builds the same: text as text, fonts and images as bytes.
                let (files, line_map) = match tex {
                    Engine::Context => (
                        crate::model::context::source_files(&doc, &assets),
                        crate::model::context::emit_mapped(&doc).1,
                    ),
                    _ => (
                        latex::source_files(&doc, &assets),
                        latex::emit_mapped(&doc).1,
                    ),
                };
                let files: Vec<_> = files
                    .into_iter()
                    .map(|(name, bytes)| {
                        if name.ends_with(".tex") || name.ends_with(".sty") {
                            serde_json::json!({ "name": name, "text": String::from_utf8_lossy(&bytes) })
                        } else {
                            serde_json::json!({
                                "name": name,
                                "base64": base64::engine::general_purpose::STANDARD.encode(&bytes),
                            })
                        }
                    })
                    .collect();
                // The map is read by the client against a JavaScript string,
                // whose offsets are UTF-16; the emitter's own map is in bytes.
                let line_map: Vec<usize> = line_map
                    .into_iter()
                    .map(|at| crate::docnodes::byte_to_utf16(body, at))
                    .collect();
                return Reply::ok(with(
                    base,
                    serde_json::json!({ "ok": true, "files": files, "line_map": line_map }),
                ));
            }
            let key = format!("{}:{:016x}", tex.name(), fnv(body));
            let answer = |extra| Reply::ok(with(base.clone(), extra));
            // Stopping is the writer's choice (Q2), and it is made before a
            // single pass runs: the report already says why.
            if refused && cfg.unprintable == Unprintable::Stop {
                return answer(serde_json::json!({
                    "ok": false,
                    "errors": [format!("{} cannot print everything in this document, and the document says to stop at what its engine cannot print", tex.name())],
                }));
            }
            run_tex(tex, &doc, &assets, answer, &key, allow_tex)
        }
    }
}

/// A built PDF as SVG pages, and why if it could not be vectorised (#273).
///
/// A conversion failure does not fail the build: the PDF is still the truth
/// about what the engine printed, and the `printed` box says no page came back.
fn pages_of(pdf: Option<&[u8]>) -> (Vec<String>, Option<String>) {
    let Some(pdf) = pdf else {
        return (Vec::new(), None);
    };
    match crate::pdfsvg::pages_svg(pdf) {
        Ok(pages) => (pages, None),
        Err(why) => (Vec::new(), Some(why)),
    }
}

/// The one request only the installed application can answer: LuaLaTeX or
/// ConTeXt run on this machine.
#[cfg(not(target_arch = "wasm32"))]
fn run_tex(
    engine: Engine,
    doc: &Document,
    assets: &crate::assets::Assets,
    answer: impl Fn(serde_json::Value) -> Reply,
    key: &str,
    allow_tex: bool,
) -> Reply {
    if !allow_tex {
        return Reply::fail("running TeX is loopback-only; ask /build-tex from the application");
    }
    let Some(install) = crate::tex::detect() else {
        let needed = match engine {
            Engine::Context => "ConTeXt",
            _ => "LuaLaTeX",
        };
        return answer(serde_json::json!({
            "ok": false,
            "install": "latex",
            "errors": [format!("no {needed} was found on this machine")],
        }));
    };
    if engine == Engine::Context && crate::tex::context_binary(&install).is_none() {
        return answer(serde_json::json!({
            "ok": false,
            "install": "context",
            "missing": ["context"],
            "errors": ["this TeX has no ConTeXt; TeX Live's collection-context adds it"],
        }));
    }
    let cache = crate::tex::cache_dir();
    let job = start(key);
    let cancel = job.cancel();
    let built = match engine {
        Engine::Context => crate::tex::build_context(doc, assets, &install, &cache, &cancel),
        _ => crate::tex::build(doc, assets, &install, &cache, &cancel),
    };
    match built {
        Ok(built) => {
            let (pages, pages_error) = pages_of(Some(&built.pdf));
            answer(serde_json::json!({
                "ok": true,
                "pdf_base64": base64::engine::general_purpose::STANDARD.encode(&built.pdf),
                "pages_svg": pages,
                "pages_error": pages_error,
                "passes": built.passes,
                "missing": install.missing,
            }))
        }
        Err(crate::tex::BuildError::Failed { errors, .. }) => {
            answer(serde_json::json!({ "ok": false, "errors": errors, "missing": install.missing }))
        }
        Err(crate::tex::BuildError::Cancelled) => {
            answer(serde_json::json!({ "ok": false, "cancelled": true, "errors": [] }))
        }
        Err(crate::tex::BuildError::Timeout(engine)) => answer(serde_json::json!({
            "ok": false,
            "errors": [format!("{engine} did not finish before the build deadline")],
        })),
        Err(e) => answer(serde_json::json!({ "ok": false, "errors": [e.to_string()] })),
    }
}

#[cfg(target_arch = "wasm32")]
fn run_tex(
    engine: Engine,
    _: &Document,
    _: &crate::assets::Assets,
    answer: impl Fn(serde_json::Value) -> Reply,
    _: &str,
    _: bool,
) -> Reply {
    answer(serde_json::json!({
        "ok": false,
        "errors": [format!("running {} needs the installed application; its source exports from here", engine.name())],
    }))
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    /// Exporting another document does not cancel the first (#293).
    #[test]
    fn starts_for_different_documents_do_not_cancel_each_other() {
        let a = start("test-a");
        let b = start("test-b");
        assert!(!a.cancel().load(Ordering::Relaxed));
        assert!(!b.cancel().load(Ordering::Relaxed));
    }

    /// Re-asking the same export cancels the old run and waits for it to
    /// acknowledge before returning.
    ///
    /// The old guard is held until `start` has cancelled it, then dropped after
    /// a real pause, so `start` cannot return early on a fast machine without
    /// the elapsed check seeing it (#476).
    #[test]
    fn a_repeated_export_cancels_and_waits_for_the_previous_one() {
        let first = start("test-same");
        let old_cancel = first.cancel();
        let held = Arc::clone(&old_cancel);
        let (tx, rx) = std::sync::mpsc::channel();
        let handle = std::thread::spawn(move || {
            while !held.load(Ordering::Acquire) {
                std::thread::yield_now();
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
            drop(first);
            tx.send(()).unwrap();
        });
        let began = std::time::Instant::now();
        let second = start("test-same");
        assert!(
            old_cancel.load(Ordering::Relaxed),
            "the old run is cancelled"
        );
        assert!(
            began.elapsed() >= std::time::Duration::from_millis(10),
            "start waited for the previous guard to drop"
        );
        rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap();
        assert!(!second.cancel().load(Ordering::Relaxed));
        handle.join().unwrap();
    }
}
