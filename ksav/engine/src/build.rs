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

use crate::model::capability::{Report, Support};
#[cfg(not(target_arch = "wasm32"))]
use crate::model::Unprintable;
use crate::model::{latex, Document, Engine};
use crate::services::Reply;
use crate::wire::{read_document, DocumentRequest};
use crate::{compile_parts, Wants};

/// The build that is running, if one is. A new request stops it: an export
/// asked for again is asked for *instead*, and two LuaLaTeX runs over the same
/// job directory would only fight.
#[cfg(not(target_arch = "wasm32"))]
static RUNNING: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

#[cfg(not(target_arch = "wasm32"))]
fn start() -> Arc<AtomicBool> {
    let mine = Arc::new(AtomicBool::new(false));
    let mut running = RUNNING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(previous) = running.replace(Arc::clone(&mine)) {
        previous.store(true, Ordering::Relaxed);
    }
    mine
}

/// The report, as the client shows it: one row per construct the engine does
/// not print as written, with its line in the document.
fn report(doc: &Document, body: &str, engine: Engine) -> Vec<serde_json::Value> {
    let line = |at: usize| body[..at.min(body.len())].matches('\n').count() + 1;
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
                "from": gap.span.from,
                "to": gap.span.to,
            }))
        })
        .collect()
}

pub fn build_request(input_json: &str) -> Reply {
    let DocumentRequest { v, expanded, cfg } = match read_document(input_json) {
        Ok(d) => d,
        Err(why) => return crate::wire::malformed_request(&why.he, &why.en),
    };
    let (assets, _missing, _refused) = crate::assets::Assets::from_request(&v);
    let source_only = v.get("format").and_then(|x| x.as_str()) == Some("source");
    let body: &str = &expanded.text;
    let doc = Document::read(body, &cfg, &assets);
    let engine = cfg.engine;
    let gaps = report(&doc, body, engine);
    let base = serde_json::json!({
        "engine": engine,
        "unprintable": cfg.unprintable,
        "report": gaps,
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
            let result = compile_parts(body, &cfg, &assets, wants, &Default::default());
            let ok = result.ok();
            Reply::ok(with(
                base,
                serde_json::json!({
                    "ok": ok,
                    "pdf_base64": result.pdf.as_ref().map(|p| base64::engine::general_purpose::STANDARD.encode(p)),
                    "errors": result.diagnostics.iter().map(|d| d.message.clone()).collect::<Vec<_>>(),
                }),
            ))
        }
        tex @ (Engine::Latex | Engine::Context) => {
            let refused = gaps.iter().any(|g| g["kind"] == "refused");
            if source_only {
                // What the application's own build reads, so the export
                // builds the same: text as text, fonts and images as bytes.
                let files = match tex {
                    Engine::Context => crate::model::context::source_files(&doc, &assets),
                    _ => latex::source_files(&doc, &assets),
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
                return Reply::ok(with(
                    base,
                    serde_json::json!({ "ok": true, "files": files }),
                ));
            }
            run_tex(tex, &doc, &assets, &cfg, refused, base, with)
        }
    }
}

/// The one request only the installed application can answer: LuaLaTeX or
/// ConTeXt run on this machine.
#[cfg(not(target_arch = "wasm32"))]
fn run_tex(
    engine: Engine,
    doc: &Document,
    assets: &crate::assets::Assets,
    cfg: &crate::DocConfig,
    refused: bool,
    base: serde_json::Value,
    with: impl Fn(serde_json::Value, serde_json::Value) -> serde_json::Value,
) -> Reply {
    // Stopping is the writer's choice (Q2), and it is made before a
    // single pass runs: the report already says why.
    if refused && cfg.unprintable == Unprintable::Stop {
        return Reply::ok(with(
            base,
            serde_json::json!({
                "ok": false,
                "errors": [format!("{} cannot print everything in this document, and the document says to stop at what its engine cannot print", engine.name())],
            }),
        ));
    }
    let Some(install) = crate::tex::detect() else {
        let needed = match engine {
            Engine::Context => "ConTeXt",
            _ => "LuaLaTeX",
        };
        return Reply::ok(with(
            base,
            serde_json::json!({
                "ok": false,
                "install": "latex",
                "errors": [format!("no {needed} was found on this machine")],
            }),
        ));
    };
    if engine == Engine::Context && crate::tex::context_binary(&install).is_none() {
        return Reply::ok(with(
            base,
            serde_json::json!({
                "ok": false,
                "install": "context",
                "missing": ["context"],
                "errors": ["this TeX has no ConTeXt; TeX Live's collection-context adds it"],
            }),
        ));
    }
    let cache = std::env::temp_dir().join("ksav-tex");
    let cancel = start();
    let built = match engine {
        Engine::Context => crate::tex::build_context(doc, assets, &install, &cache, &cancel),
        _ => crate::tex::build(doc, assets, &install, &cache, &cancel),
    };
    match built {
        Ok(built) => Reply::ok(with(
            base,
            serde_json::json!({
                "ok": true,
                "pdf_base64": base64::engine::general_purpose::STANDARD.encode(&built.pdf),
                "passes": built.passes,
                "missing": install.missing,
            }),
        )),
        Err(crate::tex::BuildError::Failed { errors, .. }) => Reply::ok(with(
            base,
            serde_json::json!({ "ok": false, "errors": errors, "missing": install.missing }),
        )),
        Err(crate::tex::BuildError::Cancelled) => Reply::ok(with(
            base,
            serde_json::json!({ "ok": false, "cancelled": true, "errors": [] }),
        )),
        Err(e) => Reply::ok(with(
            base,
            serde_json::json!({ "ok": false, "errors": [e.to_string()] }),
        )),
    }
}

#[cfg(target_arch = "wasm32")]
fn run_tex(
    engine: Engine,
    _: &Document,
    _: &crate::assets::Assets,
    _: &crate::DocConfig,
    _: bool,
    base: serde_json::Value,
    with: impl Fn(serde_json::Value, serde_json::Value) -> serde_json::Value,
) -> Reply {
    Reply::ok(with(
        base,
        serde_json::json!({
            "ok": false,
            "errors": [format!("running {} needs the installed application; its source exports from here", engine.name())],
        }),
    ))
}
