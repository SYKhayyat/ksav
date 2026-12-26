//! Every engine service, once.
//!
//! Ksav ships four ways — `ksav serve`, the Tauri desktop app, the in-browser
//! wasm build, and the Vite dev server proxying to a running engine — and each
//! of them used to carry its own hand-written list of what the engine can do.
//! Adding one function meant editing eight files at eleven sites, of which
//! **exactly one** was visible to a compiler; the other ten failed silently when
//! forgotten. Four of them had already been forgotten, and three were still
//! wrong when this module was written:
//!
//! - `sefarim` existed in the engine, in the wasm binding and in
//!   `WasmBackend.sefarim()`, and was missing from the worker's dispatch table.
//!   The lookup returned `undefined`, the call threw, `sefarim.ts` swallowed it,
//!   and citation autocomplete was simply dead in the offline build with nothing
//!   anywhere reporting it.
//! - The Vite dev proxy carried five of twelve routes, so `/jump`, `/reveal`,
//!   `/sefarim`, `/inbox`, `/mekoros` and `/linkify` all 404'd under
//!   `npm run dev` — including click-to-jump, the feature that put `typst-ide`
//!   in the dependency tree.
//! - The Tauri shell reached the same functions under thirteen different command
//!   names, one of which (`ksav_girsa_presence`) nothing had ever called.
//!
//! None of those are typos. They are what a hand-maintained registry does over
//! time, four times over, with nothing comparing the copies.
//!
//! So the copies are gone. This table is the registry; [`SERVICES`] is iterated
//! by `server.rs` for its routes, by the Tauri shell for its one `ksav_call`
//! command, and by the wasm binding for its one `ksav_call` export.
//! `app/tools/emit-services.mjs` reads this file and writes
//! `app/src/services.gen.ts`, which is what types the client's calls, builds the
//! dev proxy, and makes a wrong service name a `tsc` error instead of a runtime
//! `undefined`. `npm test` fails if the generated copy is stale.
//!
//! Adding a service is now one line here and one `node tools/emit-services.mjs`.
//! Forgetting the second is a red test rather than a dead feature.

use Cost::*;
use Method::*;
use Reach::*;

/// How a service is reached over HTTP.
///
/// The wasm and desktop builds address services by *name* and never form a URL
/// at all — the method and path exist for the two builds that speak HTTP, and
/// for the dev proxy that has to forward exactly the paths the engine answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
}

/// What a call costs, which is the only thing a delivery target needs to decide
/// how to run it.
///
/// - `Layout` lays the document out. On the server it goes through the deadline
///   and the in-flight cap, because Typst cannot be interrupted and a runaway
///   `#for` would otherwise occupy a worker forever; in the desktop app it goes
///   to `spawn_blocking`, because a `#[tauri::command]` runs on the thread that
///   draws the window.
/// - `Work` is real CPU that is not a layout — spell-checking a document,
///   waiting on Girsa over the loopback. Offloaded in the desktop app, not
///   capped on the server.
/// - `Quick` returns a registry, drains a queue, or builds a string. Straight
///   through. `assemble` is here rather than under `Layout` because that is the
///   entire point of it: it is the `format!` that a compile does *before* the
///   seconds of layout, and export used to pay for the layout to get at it.
///
/// This is the one axis on which the four targets legitimately differ, so it is
/// data on the service rather than a rule written out per target.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cost {
    Layout,
    Work,
    Quick,
}

/// Which builds can answer at all.
///
/// `Native` means the service needs the *installed* application — something a
/// browser tab has no way to reach. Two things fall under that, and the second
/// one arrived with `git`:
///
///   - the loopback to Girsa, which a tab has neither a listener for nor a
///     token to read;
///   - the machine itself: a folder on disk, and a program to run in it.
///
/// Those services still appear in this table on every target — the name, path
/// and cost are facts about the service, not about the build — but on wasm they
/// answer with a refusal instead of failing to link. The client knows too: the
/// generated table carries `nativeOnly`, which is why `WasmBackend` implements
/// `Backend` and not `Sources`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    All,
    Native,
}

/// One thing the engine can be asked to do.
pub struct Service {
    /// The name every target uses: the wasm export's argument, the Tauri
    /// command's argument, and the key in the generated TypeScript union.
    pub name: &'static str,
    pub method: Method,
    /// The HTTP path, which is also what the dev proxy forwards.
    pub path: &'static str,
    pub cost: Cost,
    pub reach: Reach,
    /// JSON in, an answer out — the same contract in all four builds. A `Get`
    /// service is handed an empty string.
    ///
    /// A [`Reply`] and not a `String`, because a `String` is what let three
    /// shapes live here at once (#215): a service could answer `{}` and nothing
    /// in the type said whether that meant *no answer* or *the answer is empty*.
    /// The envelope is written in one place — [`Reply::json`] — and a service
    /// cannot reach the wire without choosing to have succeeded or refused.
    pub call: fn(&str) -> Reply,
}

const fn svc(
    name: &'static str,
    method: Method,
    path: &'static str,
    cost: Cost,
    reach: Reach,
    call: fn(&str) -> Reply,
) -> Service {
    Service {
        name,
        method,
        path,
        cost,
        reach,
        call,
    }
}

/// The registry. One row per service, and this is the only list of them.
///
/// # The `#[rustfmt::skip]` below is now about taste, and it used to be about
/// correctness
///
/// It was load-bearing: `app/tools/emit-services.mjs` matched one
/// `svc("name", Method, "/path", Cost, Reach, fn)` **per line**, rustfmt's
/// `fn_call_width` is 60, and every row here is longer than that — so a `cargo
/// fmt` would have broken all thirteen across seven lines each and left the
/// emitter parsing a table of nothing. The attribute plus a paragraph saying so
/// was the whole fence.
///
/// It stopped rustfmt. It did not stop a hand, a field gaining a comment of its
/// own, or the **three other tables in this crate read the same way and carrying
/// no skip at all** — one of which, `impl Default for DocConfig`, silently
/// changed what the client shipped as its document defaults when it moved,
/// because the Rust value always wins on the wire.
///
/// So the formatting stopped being a build input instead. `src/facts.rs`
/// serialises this table into `engine/facts.gen.json` as values, the emitter
/// reads that, and `runner.test.mjs` sweeps `test/` and `tools/` for anything
/// that opens a `.rs` file at all. Checked rather than asserted: `cargo fmt` was
/// run over this file, which duly exploded every row to seven lines, and
/// `services.gen.ts` and `sw-services.gen.js` regenerated byte-identical.
///
/// The skip stays because thirteen rows of five short fields read better as
/// thirteen lines than as ninety-one. Reformat it whenever it reads better
/// reformatted; nothing downstream can tell.
#[rustfmt::skip]
pub const SERVICES: &[Service] = &[
    svc("compile", Post, "/compile", Layout, All, crate::compile_request),
    svc("assemble", Post, "/assemble", Quick, All, crate::assemble_request),
    // The export, by the document's own engine; `/compile` stays the Typst preview.
    svc("build", Post, "/build", Work, All, crate::build::build_request),
    // Running TeX is loopback-only (#292); `build` itself still answers the
    // source of any engine and the Typst export for a tablet on the LAN.
    svc("build-tex", Post, "/build-tex", Work, Native, crate::build::build_tex_request),
    // What each engine prints of the document, and where it refuses or
    // approximates — the compatibility report beside the engine choice
    // (BACKENDS.md §2). Nothing is laid out and no process starts, so every
    // target answers it.
    svc("report", Post, "/report", Work, All, crate::build::report_request),
    // A real OOXML package written from the document model (#482).
    svc("docx", Post, "/docx", Work, All, crate::docxout::docx_request),
    // An OpenDocument text and an EPUB book, written from the same model.
    svc("odt", Post, "/odt", Work, All, crate::odt::odt_request),
    svc("epub", Post, "/epub", Work, All, crate::epub::epub_request),
    svc("jump", Post, "/jump", Layout, All, crate::jump::jump_request),
    svc("reveal", Post, "/reveal", Layout, All, crate::jump::reveal_request),
    svc("places", Post, "/places", Layout, All, crate::jump::places_request),
    svc("spell", Post, "/spell", Work, All, crate::spell::spell_request),
    svc("suggest", Post, "/suggest", Work, All, crate::spell::suggest_request),
    svc("scan", Post, "/scan", Work, All, crate::scan::scan_request),
    // A `.ksav` container read or written, so the Emacs client does not keep a
    // fourth copy of the format in elisp.
    svc("docfile", Post, "/docfile", Quick, All, crate::docfile::request),
    svc("words", Post, "/words", Work, All, crate::words::words_request),
    svc("direction", Post, "/direction", Work, All, crate::docmodel::direction_request),
    svc("outline", Post, "/outline", Work, All, crate::docmodel::outline_request),
    svc("marks", Post, "/marks", Work, All, crate::docmodel::marks_request),
    svc("numbering", Post, "/numbering", Work, All, crate::docmodel::numbering_request),
    svc("deferred", Post, "/deferred", Work, All, crate::docmodel::deferred_request),
    svc("tags", Post, "/tags", Work, All, crate::docmodel::tags_request),
    svc("validity", Post, "/validity", Work, All, crate::docmodel::validity_request),
    svc("brackets", Post, "/brackets", Work, All, crate::docmodel::brackets_request),
    svc("headingedit", Post, "/headingedit", Work, All, crate::docmodel::heading_edit_request),
    svc("narrowing", Post, "/narrowing", Work, All, crate::docmodel::narrowing_request),
    svc("styles", Post, "/styles", Work, All, crate::docmodel::styles_request),
    svc("format", Post, "/format", Work, All, crate::docformat::format_request),
    svc("listedit", Post, "/listedit", Work, All, crate::edits::listedit_request),
    svc("tableedit", Post, "/tableedit", Work, All, crate::edits::tableedit_request),
    svc("structure", Post, "/structure", Work, All, crate::edits::structure_request),
    svc("commandedit", Post, "/commandedit", Work, All, crate::edits::commandedit_request),
    svc("noteflow", Post, "/noteflow", Work, All, crate::edits::noteflow_request),
    svc("insertedit", Post, "/insertedit", Work, All, crate::edits::insertedit_request),
    // Linked commentary (#64, #68): the reference order of a base text, the
    // sort of a commentary into it, the note flow beside it, and the base's
    // headings mirrored into the sorted units.
    svc("linked", Post, "/linked", Work, All, crate::linked::linked_request),
    svc("notes", Post, "/notes", Work, All, crate::noteindex::notes_request),
    svc("commands", Get, "/commands", Quick, All, commands),
    svc("templates", Get, "/templates", Quick, All, templates),
    svc("sefarim", Get, "/sefarim", Quick, All, sefarim),
    // A POST, and it looks like a read. It is not one: `inbox` **drains** —
    // it empties the waiting list and truncates the file behind it, because two
    // windows asking would otherwise each insert the same source. That makes it
    // a write wearing a read's clothes, and as a `GET` it was reachable by
    // `<img src="http://localhost:7878/inbox">` on any page the writer had
    // open. An image load sends no `Origin`, so no CORS check anywhere could
    // have caught it; the method is what makes the request unforgeable. And
    // `Work`, for the same reason it is a POST: truncating and rewriting the
    // inbox is disk work, and a `Quick` service runs on the thread that draws
    // the desktop window.
    svc("inbox", Post, "/inbox", Work, Native, girsa::inbox),
    svc("mekoros", Post, "/mekoros", Work, Native, girsa::mekoros),
    svc("linkify", Post, "/linkify", Work, Native, girsa::linkify),
    svc("refresh", Post, "/refresh", Work, Native, girsa::refresh),
    // Smart navigation (#66). One text box asks the shelf for the text of a
    // place the writer named in any notation — `berachos 2a`, `ברכות ב א`,
    // `rambam hilchos teshuva 3:4` — through Girsa's own `/quote` errand.
    svc("quote", Post, "/quote", Work, Native, girsa::quote),
    // spec.md §10.2's Ctrl+C, from this end. Girsa puts a Source Packet on the
    // clipboard under a **real native format**, taking eighty-six lines of care
    // to do it — and nothing here read it, so a careful three-flavour copy
    // landed in an application that only ever took `text/plain`.
    //
    // A service and not a webview call, for exactly the reason Girsa's own
    // module gives for not writing it from a webview: a `paste` event exposes
    // `text/plain`, `text/html` and files, and a custom native format is not
    // among them on any platform. So the reading happens in the process that can
    // open the real clipboard.
    //
    // `Quick`, because it is a clipboard read, and a `POST` because it is asked
    // at the moment of pasting rather than polled.
    svc("clipboard-source", Post, "/clipboard-source", Quick, Native, girsa::clipboard_source),
    // spec.md §10.4's *where did I use this*, from the sending end. Girsa's
    // document registry, its `who_cites` query and its tests were all built and
    // **nothing ever sent it a path** — so the query walked Girsa's own toy
    // editor's directory and a document written in the real Ksav answered
    // *nothing cites this*. `Work`, because the answer waits on Girsa over the
    // loopback, however fast that usually is.
    svc("saved-here", Post, "/saved-here", Work, Native, girsa::saved_here),
    // Version control, on the git the writer already has. `Work` and not
    // `Quick`: `push` leaves the machine and `status` starts a process, and a
    // `Quick` service runs on the thread that draws the desktop window.
    svc("git", Post, "/git", Work, Native, disk::git),
    // What TeX this machine has, and Ksav's own install of it (§8): status,
    // install, cancel, remove. An install runs on a thread of its own and this
    // answers with its state at once; `Work` all the same, because the status
    // asks `kpsewhich`, a process, and `Quick` runs on the window's thread.
    svc("tex", Post, "/tex", Work, Native, disk::tex),
];

/// The service with this name, if there is one.
pub fn find(name: &str) -> Option<&'static Service> {
    SERVICES.iter().find(|s| s.name == name)
}

/// The service this request addresses, if any.
///
/// Exact paths only. The engine answers a dozen URLs and serves a static file
/// tree under everything else, so a prefix match here would swallow assets.
pub fn route(method: Method, path: &str) -> Option<&'static Service> {
    SERVICES
        .iter()
        .find(|s| s.method == method && s.path == path)
}

/// Call a service by name. Used by the wasm and desktop bindings, which address
/// services by name rather than by URL.
pub fn call(name: &str, input: &str) -> String {
    crate::dispatch::call(name, input, None)
}

/// The same call, before the envelope is written — for the two bindings that do
/// their own scheduling and need the answer as data rather than as text.
pub fn call_reply(name: &str, input: &str) -> Reply {
    match find(name) {
        Some(s) => (s.call)(input),
        // Reachable only from a caller that made the name up: the generated
        // TypeScript union is the only thing that produces these strings, and it
        // is generated from the table above. Answered rather than panicked
        // because a wasm panic poisons the module for the rest of the session.
        None => Reply::fail(format!(
            "אין שירות בשם {name} · no engine service named {name}"
        )),
    }
}

/// The registry as JSON — name, method, path, cost, and whether the service
/// needs the installed application beside Girsa.
///
/// The engine describing itself, so that anything wanting the list can *ask*
/// rather than keep a copy. The wasm smoke test in CI drives what this returns,
/// which is how "the module was built without the service the editor calls"
/// becomes a red build instead of a quiet `undefined`.
pub fn services_json() -> String {
    let list: Vec<serde_json::Value> = SERVICES
        .iter()
        .map(|s| {
            serde_json::json!({
                "name": s.name,
                "method": match s.method { Get => "GET", Post => "POST" },
                "path": s.path,
                "cost": match s.cost { Layout => "layout", Work => "work", Quick => "quick" },
                "nativeOnly": s.reach == Native,
            })
        })
        .collect();
    serde_json::Value::Array(list).to_string()
}

/// One service's answer, before it is written out.
///
/// # Why a type and not a `String` (#215)
///
/// The seam was `fn(&str) -> String`, and a `String` makes no promise about
/// its contents. Four services answered a failure in three different shapes —
/// `jump` with `{}`, `reveal` with `{"points": []}`, `spell` with `{"error": …}`
/// and no `ok` — while `error_json`'s own comment claimed to be *"the shape
/// every caller can read"*. Nothing compared them, because nothing could: the
/// signature said only "text".
///
/// So the answer has a type now, with three constructors and no fourth:
///
///   - [`Reply::ok`] — *this call worked, and here is what it produced*;
///   - [`Reply::fail`] — *this call did not work, and here is why, in words the
///     writer can read*;
///   - [`Reply::relayed`] — *something else produced this JSON* (Girsa over the
///     loopback, `git.rs`'s seventeen operations), and it is checked here rather
///     than trusted.
///
/// The envelope — `ok`, `error` — is written in exactly one place, [`Reply::json`],
/// so a service cannot ship a shape of its own choosing. Adding a fourth shape
/// is not a discipline problem any more; it does not typecheck.
#[derive(Debug)]
pub enum Reply {
    /// The call worked. The payload is the answer; `ok: true` is added to it.
    Answer(serde_json::Value),
    /// The call did not work. The sentence is the reason, and it goes into
    /// `error` for the caller and into `diagnostics` for a client that reads a
    /// compile's refusal.
    Refused(String),
}

impl Reply {
    /// *This worked.* The payload must be a JSON object — an answer is a thing
    /// with names in it — and if it already carries its own `ok`, **that one is
    /// kept**: `compile` answers `ok: false` when the document has errors, and
    /// that is an answer about the sefer rather than a refusal of the call.
    /// Overwriting it with `true` would be the envelope lying about a document
    /// that did not lay out.
    pub fn ok(payload: impl Into<serde_json::Value>) -> Reply {
        Reply::Answer(payload.into())
    }

    /// *This did not work.* Answered rather than panicked everywhere: the wasm
    /// build poisons the module on a panic, so an ordinary mistake has to be a
    /// sentence.
    pub fn fail(message: impl Into<String>) -> Reply {
        Reply::Refused(message.into())
    }

    /// A JSON answer produced by something else — Girsa over the loopback, or one
    /// of `git.rs`'s operations, which already answer with their own `ok`.
    ///
    /// # Why this exists rather than a bare `String` pass-through
    ///
    /// It is the one place the engine still takes somebody else's JSON onto its
    /// wire, so it is the one place that checks. Text that is not JSON, and JSON
    /// that is not an object, become a **stated refusal** instead of being
    /// forwarded: the client would otherwise receive a 200 with a body its
    /// reader cannot parse, which is the failure mode this whole ticket is about
    /// one layer up. Well-formed text is accepted as-is, and the envelope is
    /// still written by [`Reply::json`].
    pub fn relayed(text: impl Into<String>) -> Reply {
        let text = text.into();
        match serde_json::from_str::<serde_json::Value>(&text) {
            Ok(v @ serde_json::Value::Object(_)) => Reply::Answer(v),
            Ok(_) => Reply::fail(
                "השירות החזיר ערך שאינו אובייקט · the service answered with something that is not \
                 an object",
            ),
            Err(e) => Reply::fail(format!(
                "השירות החזיר טקסט שאינו JSON · the service answered with text that is not JSON: {e}"
            )),
        }
    }

    /// The wire form. **The only writer of the envelope.**
    pub fn json(self) -> String {
        match self {
            Reply::Refused(message) => error_json(&message),
            Reply::Answer(value) => {
                let mut object = match value {
                    serde_json::Value::Object(o) => o,
                    // An answer that is not an object still arrives inside one,
                    // so a caller never has to branch on the shape of the body.
                    other => {
                        let mut o = serde_json::Map::new();
                        o.insert("value".to_string(), other);
                        o
                    }
                };
                object.entry("ok").or_insert(serde_json::Value::Bool(true));
                serde_json::Value::Object(object).to_string()
            }
        }
    }
}

/// A failure, in the shape every caller can read.
///
/// Deliberately a superset: the compile-shaped fields so a failed `/compile`
/// reads identically whatever produced it, and an `error` key so the callers
/// that check `out.error` (mekoros, linkify) see it too. One shape means a
/// refusal never has to be told apart from the failure of the thing refused.
///
/// Written by [`Reply::json`] and by the paths that have no service around them —
/// the HTTP dispatcher's own refusals, and `git.rs`, whose operations answer
/// their own `ok` inside a domain that is not this envelope's business. Every
/// *service* goes through [`Reply`], and `test/reply` in the engine's tests holds
/// them all to it. (#215)
pub fn error_json(message: &str) -> String {
    serde_json::json!({
        "ok": false,
        "error": message,
        // The **compile-shaped** fields, because a refused compile and a compile
        // that failed have to read identically on the client: `compile.ts` walks
        // these without checking whether the answer was a refusal, and a missing
        // key here is a `TypeError` there rather than an error message (#215).
        "pages_svg": [],
        "pages_hash": [],
        "pdf_base64": serde_json::Value::Null,
        "diagnostics": [{ "severity": "error", "message": message }],
        "typst_source": "",
        "pages_lines": [],
        "pages_text": [],
        "note_markers": [],
        "missing_assets": [],
    })
    .to_string()
}

// The three registries. Their bodies are built as JSON text by the modules that
// own them — `commands.rs` alone has a table of forty-odd entries with examples —
// so they are relayed rather than rebuilt here, and `Reply::relayed` is what makes
// "relayed" mean *checked* rather than *hoped for*.
//
// The first two answer a **list**, and a list is not an object, so relaying the
// text as it stands was refused by that same check (#228): `/commands` answered
// "the service answered with something that is not an object" from every
// transport, the client's `registriesArrived` called it a failed fetch, and every
// build drew the *registries failed* notice instead of a ribbon. Nothing here
// noticed for a day because the fences that touch it assert the *source* JSON
// (`registry_wire.rs`) or the columns a stub answers (`wire.test.mjs`), and none
// of them asks a service what it actually returns.
//
// So the list is named by the service that carries it, the way `sefarim` already
// names its own. Two properties come with that: the answer is an object, which is
// the envelope's one shape, and the client reads a key rather than deciding what
// shape a body has this time.
fn commands(_: &str) -> Reply {
    relayed_list(
        "commands",
        crate::commands::commands_json(),
        |rows| serde_json::json!({ "commands": rows }),
    )
}

fn templates(_: &str) -> Reply {
    relayed_list(
        "templates",
        crate::templates::templates_json(),
        |rows| serde_json::json!({ "templates": rows }),
    )
}

/// A registry list, relayed under a name.
///
/// The check is not belt-and-braces: it is the one place a *list* enters an
/// envelope whose shape is an object, so a registry that stopped being a list
/// would otherwise be silently wrapped into `{"value": …}` and reach a client
/// that asked for an array. `Reply::relayed` then checks the object it is given,
/// so both halves are the seam's own and neither is the caller's promise.
fn relayed_list(
    name: &str,
    text: String,
    wrap: impl FnOnce(Vec<serde_json::Value>) -> serde_json::Value,
) -> Reply {
    match serde_json::from_str::<serde_json::Value>(&text) {
        Ok(serde_json::Value::Array(rows)) => Reply::relayed(wrap(rows).to_string()),
        Ok(_) => Reply::fail(format!(
            "הרשומה {name} אינה רשימה · the {name} registry is not a list"
        )),
        Err(e) => Reply::fail(format!(
            "הרשומה {name} אינה JSON · the {name} registry is not JSON: {e}"
        )),
    }
}

fn sefarim(_: &str) -> Reply {
    Reply::relayed(crate::sefarim::catalog_json())
}

/// The services that need the machine rather than the sibling application.
///
/// Split by target for the same reason `girsa` below is, and answering with a
/// different sentence: *there is no Girsa here* and *there is no disk here* are
/// two different things to tell a reader, and the browser build can only ever
/// be told the second one.
mod disk {
    #[cfg(not(target_arch = "wasm32"))]
    pub fn git(body: &str) -> super::Reply {
        super::Reply::relayed(crate::git::git_request(body))
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn tex(body: &str) -> super::Reply {
        match crate::texinstall::tex_request(body) {
            Ok(v) => super::Reply::ok(v),
            Err(e) => super::Reply::fail(e),
        }
    }

    #[cfg(target_arch = "wasm32")]
    pub fn tex(_: &str) -> super::Reply {
        super::Reply::fail(
            "LaTeX רץ ביישום המותקן או ב־ksav serve · \
             LaTeX needs the desktop app or `ksav serve`",
        )
    }

    #[cfg(target_arch = "wasm32")]
    pub fn git(_: &str) -> super::Reply {
        super::Reply::fail(
            "ניהול גרסאות זמין ביישום המותקן, שבו למסמך יש מקום בכונן · \
             version control needs the installed application, where a document has a place on disk",
        )
    }
}

/// The smart-navigation answer and its pieces (#66), `Serialize`d straight to
/// the wire. Declared at the top level so the wire check reads each struct's
/// own closing brace rather than the nested module's.
/// One place in a smart-navigation answer (#66). `display` and `text` are
/// absent when the library would not answer; `trouble` is then the reason.
#[cfg(not(target_arch = "wasm32"))]
#[derive(serde::Serialize)]
pub struct QuotePlace {
    #[serde(rename = "ref")]
    pub reference: String,
    pub display: Option<String>,
    pub text: Option<String>,
    pub trouble: Option<String>,
}

/// A piece of the query that named no place, and which way it failed.
#[cfg(not(target_arch = "wasm32"))]
#[derive(serde::Serialize)]
pub struct QuoteUnread {
    pub text: String,
    pub why: &'static str,
}

/// The question the writer still has to answer — `2a` with no masechet.
#[cfg(not(target_arch = "wasm32"))]
#[derive(serde::Serialize)]
pub struct QuoteAsk {
    pub kind: &'static str,
    pub daf: String,
}

/// The markup for each amount of the source, rendered once, in Rust.
#[cfg(not(target_arch = "wasm32"))]
#[derive(serde::Serialize, Default)]
pub struct QuoteForms {
    pub both: String,
    pub words: String,
    pub citation: String,
}

/// The whole answer.
#[cfg(not(target_arch = "wasm32"))]
#[derive(serde::Serialize)]
pub struct QuoteAnswer {
    pub form: &'static str,
    pub places: Vec<QuotePlace>,
    pub unread: Vec<QuoteUnread>,
    pub ask: Option<QuoteAsk>,
    pub forms: QuoteForms,
}

/// The three services that talk to Girsa over the loopback.
///
/// Two implementations, chosen by target rather than by feature flag: the
/// `girsa-post` dependency is already native-only in `Cargo.toml`, for the same
/// reason the HTTP server is. What is new is that the wasm build answers these
/// with a sentence instead of not having them — so the table is the same table
/// everywhere, and "this build cannot do that" is data the client can read
/// rather than a hole it has to know about.
mod girsa {
    #[cfg(not(target_arch = "wasm32"))]
    /// The queue drain, which is a **list** and is named as one (`inbox`), for
    /// the reason the two registries are: a body's one shape is an object, and
    /// relaying an array here was refused by `Reply::relayed` as the wrong shape
    /// (#228). The client was typed to receive an array, so it read an object and
    /// the Girsa handoff sat there quietly not arriving.
    pub fn inbox(input: &str) -> super::Reply {
        super::relayed_list(
            "inbox",
            crate::post::drain_json(input),
            |rows| serde_json::json!({ "inbox": rows }),
        )
    }

    /// `{"phrase": "…", "except": null, "search": false}` → Girsa's answer.
    ///
    /// `search: true` asks Girsa to open its own search on the phrase instead of
    /// answering — one service rather than two, because it is one question with
    /// two endings and the HTTP contract already said so.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn mekoros(body: &str) -> super::Reply {
        #[derive(serde::Deserialize)]
        struct Asked {
            phrase: String,
            #[serde(default)]
            except: Option<String>,
            #[serde(default)]
            search: bool,
        }
        let Ok(asked) = serde_json::from_str::<Asked>(body) else {
            return super::Reply::fail(
                "הבקשה אינה מכילה ביטוי לחיפוש · the request carries no phrase to look for",
            );
        };
        if asked.search {
            return match crate::post::search_in_girsa(&asked.phrase) {
                Ok(()) => super::Reply::ok(serde_json::json!({ "opened": true })),
                Err(why) => super::Reply::fail(&why),
            };
        }
        match crate::post::where_from(&asked.phrase, asked.except.as_deref()) {
            Ok(answer) => super::Reply::relayed(answer),
            Err(why) => super::Reply::fail(&why),
        }
    }

    /// `{"text": "…"}` → `{"text": "…with the citations live…"}`.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn linkify(body: &str) -> super::Reply {
        #[derive(serde::Deserialize)]
        struct Asked {
            text: String,
        }
        let Ok(asked) = serde_json::from_str::<Asked>(body) else {
            return super::Reply::fail(
                "הבקשה אינה מכילה טקסט לסימון · the request carries no text to mark up",
            );
        };
        match crate::post::linkify(&asked.text) {
            Ok(text) => super::Reply::ok(serde_json::json!({ "text": text })),
            Err(why) => super::Reply::fail(&why),
        }
    }

    /// Smart navigation (#66): one free-form reference in, the shelf's text
    /// and the three amounts of it in Ksav markup out.
    ///
    /// `{"query": "berachos 2a", "style": null}`. The query is parsed here by
    /// `crate::nav` — the same parser the engine owns — turned into a ref the
    /// library knows, and fetched with `post::quote`. Where the words cannot
    /// be had the place carries `trouble` and its reason, so one bad member of
    /// a list does not lose the others; `ask` is the question `2a` alone
    /// leaves open, and `unread` names what could not be read as a place.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn quote(body: &str) -> super::Reply {
        use super::{QuoteAnswer, QuoteAsk, QuoteForms, QuotePlace, QuoteUnread};
        use crate::nav::{self, Nav, NavQuery};
        use girsa_source::SourcePacket;

        #[derive(serde::Deserialize)]
        struct Asked {
            query: String,
            #[serde(default)]
            style: Option<String>,
        }
        let Ok(asked) = serde_json::from_str::<Asked>(body) else {
            return super::Reply::fail(
                "הבקשה אינה מכילה הפניה לחפש · the request carries no reference to look up",
            );
        };
        let (combined, navs): (bool, Vec<Nav>) = match nav::parse_query(&asked.query) {
            NavQuery::One(one) => (false, vec![one]),
            NavQuery::Blocks(list) => (false, list),
            NavQuery::Combined(list) => (true, list),
        };
        let mut answer = QuoteAnswer {
            form: if combined {
                "combined"
            } else if navs.len() > 1 {
                "blocks"
            } else {
                "one"
            },
            places: Vec::new(),
            unread: Vec::new(),
            ask: None,
            forms: QuoteForms::default(),
        };
        let mut packets = Vec::new();
        for place in &navs {
            match place {
                Nav::Unknown(text) => answer.unread.push(QuoteUnread {
                    text: text.clone(),
                    why: "unknown",
                }),
                Nav::AmbiguousDaf(daf) => {
                    let written = format!("{}{}", daf.0, daf.1);
                    if navs.len() == 1 {
                        answer.ask = Some(QuoteAsk {
                            kind: "whichSefer",
                            daf: written,
                        });
                    } else {
                        answer.unread.push(QuoteUnread {
                            text: written,
                            why: "whichSefer",
                        });
                    }
                }
                named => {
                    let Some(on_shelf) = nav::shelf(named) else {
                        answer.unread.push(QuoteUnread {
                            text: nav::written(named),
                            why: "notOnShelf",
                        });
                        continue;
                    };
                    let reference = on_shelf.reference();
                    let fetched = crate::post::quote(&reference, asked.style.as_deref())
                        .and_then(|json| SourcePacket::from_json(&json).map_err(|e| e.to_string()))
                        .and_then(|packet| {
                            packet.reference().map_err(|e| e.to_string())?;
                            if crate::source::looks_double_encoded(&packet.text)
                                || crate::source::looks_double_encoded(&packet.display)
                                || packet
                                    .note
                                    .as_deref()
                                    .is_some_and(crate::source::looks_double_encoded)
                            {
                                Err(crate::source::DOUBLE_ENCODED.to_string())
                            } else {
                                Ok(packet)
                            }
                        });
                    match fetched {
                        Ok(packet) => {
                            answer.places.push(QuotePlace {
                                reference: packet.reference.clone(),
                                display: Some(packet.display.clone()),
                                text: Some(packet.text.clone()),
                                trouble: None,
                            });
                            packets.push(packet);
                        }
                        // A place the library would not answer travels as its
                        // reason, not as a hole: the rest of a list is still
                        // worth showing, and *no such place* is a thing the
                        // writer can act on.
                        Err(why) => answer.places.push(QuotePlace {
                            reference,
                            display: None,
                            text: None,
                            trouble: Some(why),
                        }),
                    }
                }
            }
        }
        answer.forms = QuoteForms {
            both: crate::post::query_markup(&packets, combined, crate::post::Amount::Both),
            words: crate::post::query_markup(&packets, combined, crate::post::Amount::Words),
            citation: crate::post::query_markup(&packets, combined, crate::post::Amount::Citation),
        };
        match serde_json::to_value(&answer) {
            Ok(value) => super::Reply::ok(value),
            Err(e) => super::Reply::fail(format!("התשובה אינה נכתבת · {e}")),
        }
    }

    /// `{"markup": "…", "style": null, "nikud": null}` → one row per citation,
    /// as the library has it now.
    ///
    /// spec.md §10.2's promise about a **document** rather than about a place.
    /// The rows come back to the editor unchanged and the editor asks the
    /// writer: a correction somebody else made silently rewriting the words in
    /// a sefer being written is the one surprise the whole arrangement is built
    /// to avoid.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn refresh(body: &str) -> super::Reply {
        #[derive(serde::Deserialize)]
        struct Asked {
            markup: String,
            #[serde(default)]
            style: Option<String>,
            #[serde(default)]
            nikud: Option<bool>,
        }
        let Ok(asked) = serde_json::from_str::<Asked>(body) else {
            return super::Reply::fail(
                "הבקשה אינה מכילה מסמך לרענון · the request carries no document to refresh",
            );
        };
        match crate::post::refresh(&asked.markup, asked.style.as_deref(), asked.nikud) {
            // `moved` and `retargeted` are the second answer — see
            // `post::Refreshing`. Offered, never applied: the document is
            // rewritten here so the editor has one thing to insert, and whether
            // to insert it is the writer's.
            Ok(got) => super::Reply::ok(serde_json::json!({
                "quotes": got.quotes,
                "total": got.quotes.len(),
                "trouble": got.quotes.iter().filter(|q| q.trouble.is_some()).count(),
                "moved": got.moved.rows(),
                "retargeted": got.retargeted,
            })),
            Err(why) => super::Reply::fail(&why),
        }
    }

    /// One sentence per language, and the name of the thing in each — not one
    /// sentence with a bilingual name spliced into it twice, which is what the
    /// first draft of this did and which reads as neither language.
    #[cfg(target_arch = "wasm32")]
    fn no_library(he: &str, en: &str) -> super::Reply {
        super::Reply::fail(&format!(
            "{he} זמין רק ביישום המותקן, שגרסא פתוחה לצדו · \
             {en} needs the installed application, where Girsa runs beside it"
        ))
    }

    #[cfg(target_arch = "wasm32")]
    pub fn inbox(_: &str) -> super::Reply {
        no_library("תיבת המקורות", "the source inbox")
    }

    #[cfg(target_arch = "wasm32")]
    pub fn mekoros(_: &str) -> super::Reply {
        no_library("איתור מקור", "finding a source")
    }

    #[cfg(target_arch = "wasm32")]
    pub fn linkify(_: &str) -> super::Reply {
        no_library("סימון ציטוטים", "marking up citations")
    }

    #[cfg(target_arch = "wasm32")]
    pub fn refresh(_: &str) -> super::Reply {
        no_library("רענון המקורות", "refreshing a document's sources")
    }

    #[cfg(target_arch = "wasm32")]
    pub fn quote(_: &str) -> super::Reply {
        no_library("הבאת מקור מהספרייה", "bringing a source from the library")
    }

    /// Tell Girsa a document was saved, so *where did I use this* can find it.
    ///
    /// `{"path": "…", "name": "…", "forget": false}` → `{"told": true}`, or
    /// `{"told": false}` when the library is not open — which is **not** an
    /// error. A save must never fail because the sibling application is closed,
    /// and this is a courtesy to it rather than a step in saving.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn saved_here(body: &str) -> super::Reply {
        #[derive(serde::Deserialize)]
        struct Saved {
            path: String,
            #[serde(default)]
            name: Option<String>,
            #[serde(default)]
            forget: bool,
        }
        let Ok(saved) = serde_json::from_str::<Saved>(body) else {
            return super::Reply::fail("הבקשה אינה מכילה נתיב · the request carries no path");
        };
        // Still not an error — a save must never fail because the sibling
        // application is closed — but the outcomes are no longer collapsed:
        // "the library is not open" and "Girsa heard this and declined it" are
        // different facts, and `why` carries which one happened.
        let told = crate::post::document(&saved.path, saved.name.as_deref(), saved.forget);
        match told {
            Ok(()) => super::Reply::ok(serde_json::json!({ "told": true })),
            Err(why) => super::Reply::ok(serde_json::json!({ "told": false, "why": why })),
        }
    }

    #[cfg(target_arch = "wasm32")]
    pub fn saved_here(_: &str) -> super::Reply {
        // A browser tab has no file path to tell anybody about, and saying so
        // as an *error* would make an ordinary save report a failure.
        super::Reply::ok(serde_json::json!({ "told": false }))
    }

    /// The Source Packet on the clipboard, **already rendered to markup**.
    ///
    /// `{"markup": null}` is the ordinary answer and is not a failure: the
    /// reader copied from a text editor, or there is no clipboard on this
    /// machine. The caller pastes as text, which is what a paste did before this
    /// existed.
    ///
    /// Rendered here rather than handed over as a packet, for the reason the
    /// arrivals path already gives: there is **one** renderer, in Rust, so a
    /// quote that arrives over the loopback and a quote that arrives on the
    /// clipboard are the same markup. A second renderer on the client is exactly
    /// what spec.md §10.3 rules out.
    ///
    /// A packet that arrives and cannot be read is **not** `null`. It comes back
    /// with the reason — a schema mismatch has both version numbers in it —
    /// because turning that into a silent plain-text paste is what the schema
    /// version exists to prevent.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn clipboard_source(_: &str) -> super::Reply {
        let Some(json) = crate::clipboard::source_on_clipboard() else {
            return super::Reply::ok(serde_json::json!({ "markup": serde_json::Value::Null }));
        };
        match crate::source::insert(&json, girsa_ksav::CitationPlacement::Mekor) {
            Ok(markup) if crate::source::looks_double_encoded(&markup) => {
                super::Reply::fail(crate::source::DOUBLE_ENCODED)
            }
            Ok(markup) => super::Reply::ok(serde_json::json!({ "markup": markup })),
            Err(e) => super::Reply::fail(e.to_string()),
        }
    }

    #[cfg(target_arch = "wasm32")]
    pub fn clipboard_source(_: &str) -> super::Reply {
        // Not `no_library`: a browser tab pasting text is not an error and must
        // not be reported as one. The honest answer is *there is no packet*,
        // which is also true and which the caller already knows how to handle.
        super::Reply::ok(serde_json::json!({ "markup": serde_json::Value::Null }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Names are the wire. Two services with one name would make `call` answer
    /// whichever came first, and the generated union would silently lose one.
    #[test]
    fn every_service_is_named_and_routed_once() {
        for (i, s) in SERVICES.iter().enumerate() {
            for other in &SERVICES[i + 1..] {
                assert_ne!(s.name, other.name, "two services named {}", s.name);
                assert!(
                    !(s.method == other.method && s.path == other.path),
                    "two services on {} {}",
                    s.path,
                    s.name
                );
            }
            assert!(s.path.starts_with('/'), "{} has no leading slash", s.name);
            assert_eq!(
                s.path,
                format!("/{}", s.name),
                "keep the path and the name the same word — the dev proxy, the \
                 wasm dispatch and the Tauri command all key on one of them"
            );
        }
    }

    #[test]
    fn every_service_is_reachable_by_name() {
        for s in SERVICES {
            assert!(
                find(s.name).is_some(),
                "{} is in the table and not findable",
                s.name
            );
            assert!(
                route(s.method, s.path).is_some(),
                "{} is in the table and not routable",
                s.name
            );
        }
    }

    /// The failure that started this: a name nothing answers used to be an
    /// `undefined` in a JavaScript lookup table, which threw, which was caught,
    /// which is how a dead feature stays quiet for a month.
    #[test]
    fn a_name_nothing_answers_is_a_stated_refusal() {
        assert!(find("nonesuch").is_none());
        let out = call("nonesuch", "");
        assert!(out.contains("\"ok\":false"), "{out}");
        assert!(out.contains("no engine service named nonesuch"), "{out}");
    }

    /// Every service the client can name, the engine can answer — including the
    /// one that was in three of the four registries and missing from the fourth.
    #[test]
    fn the_registry_holds_the_services_the_editor_depends_on() {
        for name in [
            "compile",
            "assemble",
            "jump",
            "reveal",
            "spell",
            "suggest",
            "commands",
            "templates",
            "sefarim",
            "inbox",
            "mekoros",
            "linkify",
            "refresh",
            "quote",
            "clipboard-source",
            "saved-here",
            "git",
            "tex",
        ] {
            assert!(find(name).is_some(), "{name} is missing from the registry");
        }
        // No `assert_eq!(SERVICES.len(), 15)`.
        //
        // It was there, with the message "add the new service to this list too",
        // which is a test admitting it goes red for a good change and asking to
        // be edited rather than telling anyone anything. The names above are a
        // real claim — each of those sixteen is a promise to a client that has
        // already shipped, and removing one has to hurt — but a *seventeenth*
        // service is not a defect, and a check that cannot tell those two apart
        // trains people to update the number without reading why it moved.
        //
        // What holds for a sixteenth as much as for these is below. (G6, in the
        // relayed findings: assert the class, not the shape.)
        let mut names: Vec<_> = SERVICES.iter().map(|s| s.name).collect();
        names.sort_unstable();
        let count = names.len();
        names.dedup();
        assert_eq!(names.len(), count, "two services share a name");

        let mut paths: Vec<_> = SERVICES.iter().map(|s| s.path).collect();
        paths.sort_unstable();
        let routes = paths.len();
        paths.dedup();
        assert_eq!(paths.len(), routes, "two services share an HTTP path");

        for s in SERVICES {
            assert!(!s.name.is_empty(), "a service with no name");
            assert!(
                s.path.starts_with('/'),
                "{}: {:?} is not a path the dev proxy can forward",
                s.name,
                s.path
            );
            // The name is what every target keys on — the wasm export's
            // argument, the Tauri command's, and the generated TypeScript union
            // — so a name that is not a plain identifier breaks a build nobody
            // is looking at when it does.
            assert!(
                s.name
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'),
                "{}: a service name reaches four targets and has to be plain",
                s.name
            );
        }
    }

    /// A layout is the only thing that needs the server's deadline and the
    /// desktop's blocking pool, and it is the only thing that must not be
    /// mistaken for cheap: `Quick` runs on the thread that draws the window.
    ///
    /// **`places` is here because it asks the same question `reveal` does** — it
    /// has to know where the text printed, and there is no answer without laying
    /// the document out. Marking it `Work` would put a full layout in the
    /// background lane, where it would queue behind the compile the writer is
    /// waiting for, which is the mistake the 2026-08-18 perf audit (retired; `git show a1d2f3b:AUDIT-perf-and-blocking.md`) §B1 exists
    /// to prevent. A chooser that answers after the page has moved is worse than
    /// one that waits.
    #[test]
    fn only_the_services_that_lay_out_a_document_are_marked_layout() {
        let layout: Vec<_> = SERVICES
            .iter()
            .filter(|s| s.cost == Layout)
            .map(|s| s.name)
            .collect();
        assert_eq!(layout, ["compile", "jump", "reveal", "places"]);
    }

    /// The services a browser tab cannot answer say so in the table.
    ///
    /// Two reasons, not one. Six of these need Girsa over the loopback; `git`
    /// needs a folder on disk and a program to run in it. Both are *the
    /// installed application*, which is what `Native` means and what the
    /// generated `nativeOnly` tells the client — but they are named separately
    /// here, because a service moving from one reason to the other is a real
    /// change and a list of seven names cannot see it.
    #[test]
    fn the_services_that_need_the_installed_application_say_so() {
        // Girsa over the loopback, which a tab has neither a listener for nor a
        // token to read.
        let needs_girsa = [
            "inbox",
            "mekoros",
            "linkify",
            "refresh",
            "quote",
            "clipboard-source",
            "saved-here",
        ];
        // A folder on disk and a program to run in it. `build-tex` runs the
        // system's TeX and is loopback-only by design (#292).
        let needs_the_machine = ["git", "tex", "build-tex"];

        for name in needs_girsa {
            assert_eq!(find(name).unwrap().reach, Native, "{name} reaches Girsa");
        }
        for name in needs_the_machine {
            assert_eq!(find(name).unwrap().reach, Native, "{name} needs the disk");
        }

        // And every *other* service is reachable everywhere.
        //
        // No `assert_eq!(native.len(), 7)`. That is what this was, and it is the
        // shape G6 rules out — a count of a registry, red for a seventeenth
        // service whether or not anything is wrong with it, and silent about
        // which one moved. What it was reaching for is the claim below: a
        // service marked `Native` by accident is a feature silently missing
        // from the browser build, and this names it.
        // A `continue` over a list is a loop that can check nothing, and
        // `app/test/skips.test.mjs` says so about this one: if the two lists
        // above ever named every service, the assertion below would never run
        // and this test would stay green while claiming to hold the column.
        // So what was actually checked is counted, and there is a floor under
        // it.
        let mut checked = 0;
        for s in SERVICES {
            if needs_girsa.contains(&s.name) || needs_the_machine.contains(&s.name) {
                continue;
            }
            checked += 1;
            assert_eq!(
                s.reach, All,
                "{} is marked native-only, so the browser build answers it with a \
                 refusal — if that is right, add it to one of the two lists above \
                 with the reason",
                s.name
            );
        }
        assert!(
            checked >= 9,
            "only {checked} services were checked against `All` — the two lists \
             above have grown to cover almost the whole registry, and this test \
             is passing by not looking"
        );
    }

    /// A request with no phrase in it is a refusal with a reason, not a panic
    /// and not an empty answer that reads as "nothing was found".
    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn a_malformed_request_is_refused_in_both_languages() {
        let out = call("mekoros", "{}");
        assert!(out.contains("no phrase") && out.contains("ביטוי"), "{out}");
        let out = call("linkify", "not json at all");
        assert!(out.contains("no text") && out.contains("טקסט"), "{out}");
    }
}
