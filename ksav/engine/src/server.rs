//! Minimal local HTTP API for the Ksav editor.
//!
//! - `GET  /`        → the two-panel web editor (bundled at build time)
//! - every service in [`crate::services`], at its own path — `POST /compile`
//!   takes JSON `{body, font, size_pt, margin_cm, dir}` and answers JSON
//!   `{ok, pages_svg, pdf_base64, diagnostics}`, and the rest are listed there.
//!
//! This file used to carry its own copy of that list — a twelve-arm `match`,
//! written out beside three other hand-maintained lists in three other builds.
//! It carries none now: the routing below iterates the registry, so a service
//! added there is served here without this file being touched at all.
//!
//! This is exactly the backend a Tauri or browser front end talks to; the
//! native shell can be wrapped around it later without touching this contract.

use tiny_http::{Header, Method, Response, Server};

// `error_json` lives beside the registry: a refusal from the dispatcher and a
// refusal from the service itself have to be indistinguishable to whoever reads
// the answer, so there is one function that writes both.
use crate::dispatch::pool_threads;
use crate::services::{self, error_json, Service};

/// Content-Security-Policy for the served editor.
///
/// The engine's output becomes HTML in the browser (per-page SVG assigned to
/// `innerHTML`), and `ksav serve` had no CSP at all — so a document arriving from
/// someone else ran with no second line of defence.
///
/// It is [`crate::policy::csp`] and not a string here, because this was one of
/// three copies of that string and the comment above it used to claim all three
/// were the same policy. They were not; see `ksav/policy/README.md`.
fn csp() -> &'static str {
    crate::policy::csp()
}

/// The full built SPA (ksav/app/dist), embedded when `embed-ui` is enabled.
#[cfg(feature = "embed-ui")]
static UI: include_dir::Dir<'_> = include_dir::include_dir!("$CARGO_MANIFEST_DIR/../app/dist");

fn content_type_for(path: &str) -> &'static str {
    match path.rsplit('.').next() {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("json") => "application/json; charset=utf-8",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("png") => "image/png",
        // A manifest served as `application/octet-stream` is ignored outright,
        // so the app is simply not installable and nothing says why.
        Some("webmanifest") => "application/manifest+json; charset=utf-8",
        // And `WebAssembly.instantiateStreaming` *refuses* a module that does not
        // arrive as `application/wasm` — which is the in-browser build, and was
        // already falling back to the slower non-streaming path here.
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// The policy a static response of this content type must carry, if any.
///
/// One function rather than an `if` at each site, because it was an `if` at
/// each site and the two sites disagreed: the embedded-SPA branch attached the
/// policy to HTML, and the fallback branch attached nothing to anything, with a
/// comment explaining why that was fine. It was not fine — it was the only
/// response the engine emitted with no policy on it, in the build that receives
/// documents written by other people.
///
/// `None` for everything else is deliberate and is not a gap: a
/// `Content-Security-Policy` header on a stylesheet or a font governs nothing,
/// and attaching it where it does nothing is how a policy stops being read as a
/// statement about anything. HTML is where a document executes.
fn policy_for(content_type: &str) -> Option<&'static str> {
    content_type.starts_with("text/html").then(csp)
}

/// Attach the content type, and the policy if the type calls for one.
fn with_policy(
    resp: Response<impl std::io::Read>,
    content_type: &str,
) -> Response<impl std::io::Read> {
    let mut resp = resp.with_header(header("Content-Type", content_type));
    if let Some(policy) = policy_for(content_type) {
        resp = resp.with_header(header("Content-Security-Policy", policy));
    }
    resp
}

/// The file part of a request URL: no leading slash, no query, no fragment.
///
/// The query used to stay on. `rel` became `sw.js?v=0.1.0`, `include_dir` has no
/// such file, `content_type_for` rsplit it to `js?v=0` and answered with the
/// default type, and the request fell through to a 404 — so **the service worker
/// has never installed under `ksav serve`**. It is registered as
/// `sw.js?v=${CURRENT_VERSION}` on purpose, precisely so a release cannot reuse
/// the previous release's cache, and `registerServiceWorker` catches the failure
/// on purpose, because offline support is a bonus and not worth interrupting a
/// writer over. Two deliberate decisions, each correct, with a 404 between them
/// that nothing was watching. The whole offline build was dead on this line.
///
/// A fragment never reaches a server, but `#doc=` is how this app opens a shared
/// document, so a stray one in a hand-typed URL is likelier here than most
/// places and costs nothing to ignore.
fn asset_path(url: &str) -> &str {
    let path = url.split(['?', '#']).next().unwrap_or(url);
    if path.is_empty() || path == "/" || path == "/index.html" {
        "index.html"
    } else {
        path.trim_start_matches('/')
    }
}

/// The token this run demands of `Native` services, if the operator set one.
///
/// `KSAV_TOKEN` makes `X-Ksav-Token` mandatory (see `native_allowed`). A
/// browser client has no way to send a header it was never told about, and the
/// embedded bundle cannot be rebuilt per run — so before #108, setting the
/// token silently disabled seven `nativeOnly` services for **every** browser
/// client while the desktop build (which never talks to this server) kept
/// working. The served page is handed the token it needs, in its own
/// `index.html`, under the same loopback/CORS rules every other answer is
/// under: a foreign page cannot read the meta, because no
/// `Access-Control-Allow-Origin` reaches it and a `<script>` or `<img>` cannot
/// read a body. What the meta does is make `KSAV_TOKEN` work for the editor it
/// serves instead of quietly breaking it.
///
/// The token must *not* be a build-time `VITE_*` value — a secret baked into a
/// public bundle is not a secret. Reading it from the served page keeps it a
/// per-run value the page itself is allowed to know.
#[allow(dead_code)] // reached only under `--features embed-ui`
fn run_token() -> Option<String> {
    std::env::var("KSAV_TOKEN").ok().filter(|t| !t.is_empty())
}

/// Escape one attribute value (a token can be any string the operator chose).
#[allow(dead_code)] // reached only under `--features embed-ui`
fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// The compile budget as a `<meta>` for a served page's head.
fn budget_meta(ms: u64) -> String {
    format!(r#"<meta name="ksav-compile-timeout-ms" content="{ms}">"#)
}

/// The token as a `<meta>` for a served page's head.
#[allow(dead_code)] // reached only under `--features embed-ui`
fn token_meta(token: &str) -> String {
    format!(
        r#"<meta name="ksav-token" content="{}">"#,
        html_escape(token)
    )
}

/// The page to serve for `/`, with what this run decided in its head.
///
/// Two facts belong to the running process rather than to the bundle embedded at
/// build time: the token `KSAV_TOKEN` demands (#108) and the compile budget
/// `KSAV_COMPILE_TIMEOUT_MS` sets (#109). Both are handed to the page because a
/// browser client cannot otherwise hear them and a bundle cannot be rebuilt per
/// run.
#[allow(dead_code)] // reached only under `--features embed-ui`
fn page_for_run(html: &str, token: Option<&str>) -> String {
    let mut meta = budget_meta(crate::dispatch::compile_deadline().as_millis() as u64);
    if let Some(t) = token {
        meta.insert_str(0, &token_meta(t));
    }
    if let Some(i) = html.find("</head>") {
        let mut out = String::with_capacity(html.len() + meta.len() + 1);
        out.push_str(&html[..i]);
        out.push_str(&meta);
        out.push_str(&html[i..]);
        out
    } else {
        format!("{meta}{html}")
    }
}

/// Serve a static asset for a GET request. Returns true if it was handled.
fn serve_static(request: tiny_http::Request, url: &str) {
    let rel = asset_path(url);

    #[cfg(feature = "embed-ui")]
    {
        if let Some(file) = UI.get_file(rel) {
            let body: Vec<u8> = if rel == "index.html" {
                page_for_run(
                    std::str::from_utf8(file.contents()).unwrap_or_default(),
                    run_token().as_deref(),
                )
                .into_bytes()
            } else {
                file.contents().to_vec()
            };
            let resp = with_policy(Response::from_data(body), content_type_for(rel));
            let _ = request.respond(resp);
            return;
        }
    }

    // No app here, and a page that says how to get one.
    //
    // `ksav/engine/web/` used to answer this: a complete second editor — its own
    // starter document, its own toolbar of ten commands, its own debounced
    // compile loop, its own PDF download, 232 lines — touched twice in the
    // project's history while `main.ts` took 79 commits. It was not merely
    // redundant, it was *wrong*: its table insertion carried the bare
    // `עמודות: 2` that `commands.rs:97-102` documents as the defect it fixed
    // (Typst sizes each column to its contents, so an empty new table rendered
    // as a thumbnail shoved against the margin). The fix landed in the registry
    // and not there, because there was invisible to `emit-insertion-fixtures.mjs`
    // — which reads the engine registry and the app's insertion path and has
    // never heard of `data-insert=` attributes inside an `include_str!`ed HTML
    // file. **The repository's most expensive lesson — 384 broken insertions —
    // had a blind spot exactly the shape of that file.**
    //
    // The argument for keeping it was that `cargo run -- serve` on a fresh clone
    // must answer *something* at `/`. It must, and this is it: a bare 404 is a
    // worse first five minutes than a stripped editor, and both are worse than
    // the two commands that produce the real one.
    if rel == "index.html" {
        let resp = with_policy(
            Response::from_string(NO_UI_HTML).with_status_code(404),
            content_type_for("index.html"),
        );
        let _ = request.respond(resp);
        return;
    }

    let _ = request.respond(Response::from_string("not found").with_status_code(404));
}

/// What `/` says when the binary was built without `--features embed-ui`.
///
/// No inline script and no inline style, so it is served under the same policy
/// as everything else rather than needing an exception — which is the mistake
/// the page it replaces made, and had a comment explaining.
const NO_UI_HTML: &str = r#"<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Ksav — the app is not in this binary</title></head>
<body>
<h1>Ksav is running. The editor is not in this binary.</h1>
<p>The engine is answering — its services are on this same origin, and
<code>POST /compile</code> works right now. What is missing is the editor, which is
built separately and embedded at compile time.</p>
<pre>cd ksav/app    &amp;&amp; npm install &amp;&amp; npm run build
cd ksav/engine &amp;&amp; cargo build --release --features embed-ui</pre>
<p>Then run <code>ksav serve</code> again. The order matters: <code>app/dist</code> is
git-ignored, so building the server first fails inside <code>include_dir!</code> with a
message about a missing directory rather than about the step that was skipped.</p>
</body>
</html>
"#;

/// The largest request body the API will read.
///
/// `read_to_string` used to read until end-of-stream with no ceiling at all, so
/// a single client could make the server allocate until it died. A compile
/// request carries the document plus every image and font attached to it, so the
/// limit has to be generous — but it does have to exist.
const DEFAULT_MAX_BODY_BYTES: u64 = 64 * 1024 * 1024;

/// The ceiling in force, read per request.
///
/// The comment above sizes the ceiling to *"a document plus every image and font
/// attached to it"*, which is client upload behaviour and therefore differs per
/// deployment (#110). `KSAV_MAX_BODY_BYTES` moves it.
fn max_body_bytes() -> u64 {
    crate::knobs::number("KSAV_MAX_BODY_BYTES").unwrap_or(DEFAULT_MAX_BODY_BYTES)
}

/// Read a request body, refusing anything over the ceiling.
fn read_body(request: &mut tiny_http::Request) -> Result<String, String> {
    let max = max_body_bytes();
    let declared = request.body_length().unwrap_or(0) as u64;
    if declared > max {
        return Err(format!("request body over {max} bytes"));
    }
    let mut body = String::new();
    // Still capped while reading: `Content-Length` is the client's claim, not a
    // fact, and a chunked body declares no length at all.
    let mut limited = std::io::Read::take(request.as_reader(), max + 1);
    std::io::Read::read_to_string(&mut limited, &mut body).map_err(|e| e.to_string())?;
    if body.len() as u64 > max {
        return Err(format!("request body over {max} bytes"));
    }
    // A byte-order mark is not content. A request file saved by Notepad (or any
    // Windows tool that marks UTF-8 that way) starts with one, and `serde_json`
    // read it as a stray character and failed the whole request — answered as
    // *"the transfer may have been truncated"*, which is a wrong reason for a
    // body that arrived whole. The CLI strips the same mark from a `.ksav` file
    // for the same reason (#437).
    Ok(strip_bom(body))
}

/// A request body without a leading UTF-8 byte-order mark.
fn strip_bom(body: String) -> String {
    match body.strip_prefix('\u{feff}') {
        Some(rest) => rest.to_string(),
        None => body,
    }
}

fn json_response(json: String) -> Response<std::io::Cursor<Vec<u8>>> {
    Response::from_string(json)
        .with_header(header("Content-Type", "application/json; charset=utf-8"))
}

/// Run one service under the engine's one dispatch policy.
fn run_service(svc: &'static Service, body: String) -> String {
    crate::dispatch::dispatch(svc, body, Some(crate::dispatch::compile_deadline()))
}

/// tiny_http's method, as the registry's — for the two the API answers.
fn asked_method(method: &Method) -> Option<services::Method> {
    match method {
        Method::Get => Some(services::Method::Get),
        Method::Post => Some(services::Method::Post),
        _ => None,
    }
}

/// Handle one request. Runs on a worker thread.
fn handle(mut request: tiny_http::Request, addr_str: &str) {
    let method = request.method().clone();
    let url = request.url().to_string();

    // The API is the registry. Every service is served here, with its own cost,
    // and this file names none of them: the twelve-arm `match` that used to be
    // here was the third of four hand-written copies of that list, and the copy
    // in `vite.config.ts` had six routes missing for a month.
    // Routed on the path alone. `services::route` is an exact match by design —
    // a prefix match would swallow the asset tree — and an exact match against a
    // string with `?v=1` on the end silently becomes "no such service", which is
    // the same failure the static branch had.
    let route_path = url.split(['?', '#']).next().unwrap_or(&url);
    if let Some(svc) = asked_method(&method).and_then(|m| services::route(m, route_path)) {
        // A cross-origin caller is refused, not merely denied the CORS header.
        //
        // Withholding `Access-Control-Allow-Origin` stops the *page* reading the
        // reply. It does not stop the request happening, and for a service that
        // changes state that is the whole of the damage: `/inbox` drains the
        // waiting quotations — empties the list and truncates the file — so any
        // page open in the writer's browser could destroy a source Girsa had
        // handed over, and the fact that it could not read the reply was no
        // consolation at all. Deleted is deleted.
        //
        // The comment further down about this server binding to loopback and
        // holding no secrets was written before `/inbox` existed. It is also not
        // quite true any more: `ksav serve [addr]` takes any bind address.
        if !origin_allowed(&request, addr_str) {
            let _ = request.respond(
                Response::from_string("cross-origin request refused").with_status_code(403),
            );
            return;
        }
        // And the half the origin policy cannot see.
        //
        // `origin_allowed` lets an absent `Origin` through, deliberately, so
        // `curl` and the Tauri shell work. That is a reasonable rule for the
        // services it was written about. It is not one for `git`, which arrived
        // later and offers seventeen operations including `commit`, `push`,
        // `restore`, `revert`, `remote-add` and `merge` — on an arbitrary
        // absolute path, so the caller chooses the repository. Nothing that is
        // not a browser was constrained at all, and `serve` takes any bind
        // address, so the moment somebody runs `ksav serve 0.0.0.0:7878` to read
        // their sefer from a tablet — which is the obvious reason to type an
        // address — every host on the network can read any file at any revision
        // in any repository on the machine and push it somewhere.
        //
        // `reach` is already the column that separates these from the compile
        // services, so this is one check keyed on it rather than a rule per
        // service.
        if let Err(why) = native_allowed(&request, svc) {
            let _ = request.respond(Response::from_string(why).with_status_code(403));
            return;
        }
        let cors = cors_header(&request, addr_str);
        // A declared body longer than the ceiling is refused here, before a
        // byte is read — and the refusal must not keep this worker. tiny_http's
        // request reader drains the declared remainder when the request is
        // dropped, and the drop runs after the answer is written, so a client
        // that declared a hundred megabytes and sent nothing held the worker in
        // that drain (#518). The answer still goes out on a thread of its own,
        // and the pool worker goes back for the next request.
        if matches!(svc.method, services::Method::Post) {
            let declared = request.body_length().unwrap_or(0) as u64;
            let max = max_body_bytes();
            if declared > max {
                let json = error_json(&format!("request body over {max} bytes"));
                std::thread::spawn(move || {
                    let _ = request.respond(with_cors(json_response(json), cors));
                });
                return;
            }
        }
        // A JSON endpoint that reads a body: check the size before doing any
        // work. A GET service is handed nothing, which is what it expects.
        let json = match svc.method {
            services::Method::Post => match read_body(&mut request) {
                Ok(body) => run_service(svc, body),
                Err(e) => error_json(&e),
            },
            services::Method::Get => run_service(svc, String::new()),
        };
        let _ = request.respond(with_cors(json_response(json), cors));
        return;
    }

    match method {
        Method::Options => {
            let cors = cors_header(&request, addr_str);
            // `X-Ksav-Token` beside the content type: `KSAV_TOKEN` makes that
            // header mandatory on every `Native` service, and the browser client
            // sends it on every request (`app/src/served.ts`). The same-origin
            // build needs no preflight, but the dev server on port 5173 is an
            // origin this server deliberately allows, and its browser asks what
            // it may send before it sends anything. The preflight named only the
            // content type, so the browser refused the real request and every
            // native service was unreachable from `npm run dev` with a token set.
            let resp = Response::empty(204)
                .with_header(header("Access-Control-Allow-Methods", "POST, GET, OPTIONS"))
                .with_header(header(
                    "Access-Control-Allow-Headers",
                    "Content-Type, X-Ksav-Token",
                ));
            let _ = request.respond(with_cors(resp, cors));
        }
        Method::Get => serve_static(request, &url),
        _ => {
            let _ = request.respond(Response::from_string("not found").with_status_code(404));
        }
    }
}

pub fn serve(addr: &str) {
    let server = match Server::http(addr) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("error: cannot bind {addr}: {e}");
            std::process::exit(1);
        }
    };
    let workers = pool_threads();
    println!("Ksav editor serving on http://{addr} ({workers} workers)");
    // A bind address that is not loopback is a decision, and the writer who
    // typed it deserves to be told what it did rather than to find out. The
    // editor and every compile service are open to the network; the services
    // that touch this machine are not, and `KSAV_TOKEN` is how somebody who
    // genuinely wants them there says so.
    if !addr_is_loopback(addr) {
        println!("  reachable from the network — the editor and every compile service.");
        println!("  git, the Girsa desk and the other services that touch this");
        println!("  machine answer only on loopback, unless KSAV_TOKEN is set.");
        for note in network_bind_notes() {
            println!("{note}");
        }
    }

    // The loopback desk, so Girsa can hand this editor a source while it runs
    // (spec.md §10.6). Its own listener on a port the system picks, token-gated
    // — deliberately not this server, which is a *web* server with an origin
    // policy and a static file tree, and is the wrong thing to let another
    // application post into. Kept alive for as long as `serve` runs: dropping
    // it is what withdraws the endpoint file.
    let _desk = match crate::post::open_desk(env!("CARGO_PKG_VERSION")) {
        Ok(desk) => {
            // This is *our* port: the desk Girsa may post into. Whether Girsa
            // is there is a different question, and `post::girsa()` is the one
            // that answers it — it reads the endpoint file and then asks it.
            //
            // This line used to read "paired with Girsa on {desk.port()}",
            // which named Ksav's own port and claimed a pairing on the strength
            // of nothing but our own listener having bound. spec.md §10.6 has
            // presence so that *"the affordance is never offered when it would
            // fail"*; announcing a sibling that is not running inverts it.
            println!("listening for Girsa on 127.0.0.1:{}", desk.port());
            match crate::post::girsa() {
                girsa_post::Presence::Live { version } => {
                    println!("Girsa is running (v{version}) and can hand this editor a source");
                }
                girsa_post::Presence::NotRunning => {
                    println!("Girsa is not running — start it to hand sources across");
                }
                girsa_post::Presence::Stale { why } => {
                    println!("Girsa left an endpoint behind but does not answer: {why}");
                }
            }
            Some(desk)
        }
        Err(e) => {
            eprintln!("the Girsa pairing is not open: {e}");
            None
        }
    };
    let server = std::sync::Arc::new(server);
    let addr_str = std::sync::Arc::new(addr.to_string());

    let mut handles = Vec::with_capacity(workers);
    for _ in 0..workers {
        let server = std::sync::Arc::clone(&server);
        let addr_str = std::sync::Arc::clone(&addr_str);
        handles.push(std::thread::spawn(move || {
            // `recv()` on a shared Server is the pool: whichever worker is free
            // takes the next request, so a long compile never blocks a spell
            // check behind it.
            while let Ok(request) = server.recv() {
                handle(request, &addr_str);
            }
        }));
    }
    for h in handles {
        let _ = h.join();
    }
}

/// The Vite dev server's port.
///
/// One number, and it is the same one `tauri.conf.json`'s `devUrl` and
/// `vite.config.ts`'s `server.port` name. `engine/tests/dev_origin.rs` reads
/// both files and fails if either stops agreeing with this constant, and it also
/// fails if any origin this server allows names a port that no file in the
/// repository produces.
///
/// That last check is the point: this list used to carry
/// `http://localhost:1420` and `http://127.0.0.1:1420`, Tauri 1's dev port,
/// which **nothing in the repository used any more** — and the test that
/// asserted the list asserted it *contained* those entries. An allowlist held
/// in place by a test of its own contents is a list that rots with nothing to
/// notice (#111).
pub const DEV_PORT: u16 = 5173;

/// The origins the app's own dev server can have.
pub fn dev_origins() -> [String; 2] {
    [
        format!("http://localhost:{DEV_PORT}"),
        format!("http://127.0.0.1:{DEV_PORT}"),
    ]
}

/// Origins a deployment or a developer added by hand.
///
/// Comma-separated, appended to the derived list rather than replacing it, so a
/// moved dev server (or a second machine behind a proxy) is a setting and not a
/// rebuild — the same shape `KSAV_COMPILE_TIMEOUT_MS` already had (#110), and
/// the vehicle #111 asked for.
fn extra_origins() -> Vec<String> {
    std::env::var("KSAV_ALLOWED_ORIGINS")
        .ok()
        .map(|v| {
            v.split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

/// The origins allowed to call this server.
///
/// The API used to answer every request with `Access-Control-Allow-Origin: *`,
/// which let any page you happened to have open POST to it while `ksav serve`
/// was running. It binds to loopback and holds no secrets, so the risk was
/// small — but "any website can drive your editor's compiler" is not a property
/// worth keeping. Only the app's own origin is allowed now, plus the Vite dev
/// server so `npm run dev` still works against a running engine.
fn allowed_origin(origin: &str, addr: &str) -> bool {
    let port = addr.rsplit(':').next().unwrap_or("7878");
    let mine = [
        format!("http://127.0.0.1:{port}"),
        format!("http://localhost:{port}"),
    ];
    mine.iter().any(|m| m == origin)
        || dev_origins().iter().any(|d| d == origin)
        || extra_origins().iter().any(|e| e == origin)
}

/// The CORS header for this request, or none when the caller is a stranger.
///
/// A same-origin fetch sends no `Origin` at all, so a missing header is fine and
/// simply needs no CORS response.
fn cors_header(request: &tiny_http::Request, addr: &str) -> Option<Header> {
    let origin = origin_of(request)?;
    allowed_origin(&origin, addr).then(|| header("Access-Control-Allow-Origin", &origin))
}

/// The `Origin` header, if the caller sent one.
fn origin_of(request: &tiny_http::Request) -> Option<String> {
    Some(
        request
            .headers()
            .iter()
            .find(|h| h.field.equiv("Origin"))?
            .value
            .as_str()
            .to_string(),
    )
}

/// What a non-loopback bind implies about the waiting room (#114).
///
/// `post::DEFAULT_WAITING_ROOM` is sized by an argument about **one** writer at
/// one desk, and a network bind is the address that puts more than one on it. A
/// full queue then refuses the next sender, and the refusal used to say the
/// editor was shut — while it was open. Both halves are said here: the number
/// before it is hit, at the moment the decision is made, rather than discovered
/// from a stranger's error message.
pub(crate) fn network_bind_notes() -> Vec<String> {
    vec![
        format!(
            "  the Girsa inbox holds {} waiting sources (KSAV_INBOX_WAITING_ROOM raises it);",
            crate::post::waiting_room()
        ),
        format!(
            "  a box several people send to wants a larger number than {}.",
            crate::post::DEFAULT_WAITING_ROOM
        ),
    ]
}

/// Does this bind address keep the server on this machine?
///
/// The host part, parsed — not a string test. `"localhost:7878"` and
/// `"[::1]:7878"` are both loopback and neither starts with `127.`, and an
/// address that fails to parse is treated as *not* loopback, because the
/// cautious reading of an address nobody can resolve is the one that warns.
fn addr_is_loopback(addr: &str) -> bool {
    let host = match addr.rfind(':') {
        Some(i) if !addr[i + 1..].contains(']') => &addr[..i],
        _ => addr,
    };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if host == "localhost" {
        return true;
    }
    host.parse::<std::net::IpAddr>()
        .map(|ip| ip.is_loopback())
        .unwrap_or(false)
}

/// May this caller reach a `Native` service?
///
/// Two gates, and the first is the one that closes the network outright:
///
///   1. **The peer must be loopback.** A `Native` service needs the *installed*
///      application — a folder on this disk, a program to run in it, the desk
///      Girsa posts into — so a caller that is not on this machine is asking for
///      something that is not theirs, whatever address the writer bound to. A
///      tablet reading the sefer over `0.0.0.0` still gets the whole editor and
///      every compile service; what it does not get is the git driver.
///   2. **A token, when one is set.** `KSAV_TOKEN` in the environment makes
///      `X-Ksav-Token` mandatory on these services, which is what a shared or
///      managed box needs: loopback there is not the same set of people as "the
///      writer". Unset, it is off, because a per-run secret the embedded bundle
///      cannot be given is a secret the served page cannot send.
///
/// Stated plainly because the boundary matters: with no token configured, any
/// process running as this user can still drive these services. That is the
/// same trust boundary as the writer's own files, and it is the one gate this
/// cannot close on its own.
fn native_allowed(
    request: &tiny_http::Request,
    svc: &services::Service,
) -> Result<(), &'static str> {
    if svc.reach != services::Reach::Native {
        return Ok(());
    }
    let local = request.remote_addr().is_none_or(|a| a.ip().is_loopback());
    if !local {
        return Err("this service answers only on the loopback interface");
    }
    let Ok(want) = std::env::var("KSAV_TOKEN") else {
        return Ok(());
    };
    let got = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("X-Ksav-Token"))
        .map(|h| h.value.as_str().to_string())
        .unwrap_or_default();
    // Length first, then a constant-time-ish compare. Not a defence against a
    // remote attacker — there is no remote attacker past gate 1 — but a token
    // compared with `==` is a habit worth not having.
    if got.len() != want.len()
        || got
            .bytes()
            .zip(want.bytes())
            .fold(0u8, |a, (x, y)| a | (x ^ y))
            != 0
    {
        return Err("this service needs a valid X-Ksav-Token");
    }
    Ok(())
}

/// May this caller reach a service at all?
///
/// A browser sends `Origin` on every cross-origin request and on same-origin
/// *writes*; `curl` and the Tauri shell send none. So an absent header is a
/// local tool and is allowed, and a present-but-foreign one is a page on some
/// other site driving this server — which is refused outright rather than being
/// served and then denied the reply.
fn origin_allowed(request: &tiny_http::Request, addr: &str) -> bool {
    origin_of(request).is_none_or(|o| allowed_origin(&o, addr))
}

/// Attach the CORS header when there is one to attach.
fn with_cors<R: std::io::Read>(resp: Response<R>, cors: Option<Header>) -> Response<R> {
    match cors {
        Some(h) => resp.with_header(h),
        None => resp,
    }
}

fn header(key: &str, value: &str) -> Header {
    Header::from_bytes(key.as_bytes(), value.as_bytes()).expect("valid header")
}

#[cfg(test)]
mod tests {
    use super::strip_bom;
    use super::{
        addr_is_loopback, allowed_origin, asset_path, budget_meta, content_type_for, csp,
        dev_origins, max_body_bytes, network_bind_notes, page_for_run, policy_for,
        DEFAULT_MAX_BODY_BYTES, DEV_PORT, NO_UI_HTML,
    };
    use crate::dispatch::{compile_deadline, compile_slots, pool_threads, run_bounded, IN_FLIGHT};
    use crate::facts::DEFAULT_COMPILE_TIMEOUT_MS;
    use std::time::Duration;

    /// A byte-order mark in front of a request is not content, and the server
    /// strips it before the JSON reader sees it.
    #[test]
    fn a_request_body_that_starts_with_a_byte_order_mark_is_still_json() {
        let body = strip_bom("\u{feff}{\"body\": \"שלום\"}".to_string());
        assert_eq!(body, "{\"body\": \"שלום\"}");
        assert!(
            serde_json::from_str::<serde_json::Value>(&body).is_ok(),
            "{body}"
        );
        assert_eq!(strip_bom("{\"ok\":true}".to_string()), "{\"ok\":true}");
    }

    /// `IN_FLIGHT` is a process-wide count of compiles in flight, and cargo runs
    /// these tests side by side in one process. Each test that calls
    /// `run_bounded` takes this turn first, and waits for any work an earlier
    /// test left running, so one test's slot is never read as another's leak.
    static SLOTS: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn slot_turn() -> std::sync::MutexGuard<'static, ()> {
        let turn = SLOTS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        wait_for_slots(0);
        turn
    }

    /// Waits until the process holds `wanted` compile slots, giving up after ten
    /// seconds so a real leak fails the test that made it.
    fn wait_for_slots(wanted: usize) -> bool {
        for _ in 0..2_000 {
            if IN_FLIGHT.load(std::sync::atomic::Ordering::SeqCst) == wanted {
                return true;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        false
    }

    /// The services that touch this machine answer only on loopback.
    ///
    /// `origin_allowed` lets a request with no `Origin` through, deliberately,
    /// so `curl` and the Tauri shell work — and that is a reasonable rule for
    /// the compile services it was written about. `git` arrived later, offers
    /// seventeen operations including `commit`, `push`, `restore`, `revert`,
    /// `remote-add` and `merge`, and takes an arbitrary absolute path, so the
    /// caller chooses the repository. Nothing that was not a browser was
    /// constrained at all.
    ///
    /// `serve` takes any bind address. The moment somebody runs `ksav serve
    /// 0.0.0.0:7878` to read their sefer from a tablet — which is the obvious
    /// reason to type an address — every host on the network could read any file
    /// at any revision in any repository on the machine, write to the working
    /// tree, create commits, and push to a remote of their choosing.
    ///
    /// This is the half of that which can be closed outright. The peer address
    /// is the fact; `KSAV_TOKEN` is what a shared box adds on top, where
    /// loopback is not the same set of people as "the writer".
    #[test]
    fn a_bind_address_is_known_to_be_loopback_or_not() {
        for on_this_machine in [
            "127.0.0.1:7878",
            "localhost:7878",
            "[::1]:7878",
            "127.0.0.1",
        ] {
            assert!(
                addr_is_loopback(on_this_machine),
                "{on_this_machine} is this machine"
            );
        }
        for reachable in [
            "0.0.0.0:7878",
            "192.168.1.40:7878",
            "[::]:7878",
            "10.0.0.2:7878",
        ] {
            assert!(
                !addr_is_loopback(reachable),
                "{reachable} is reachable from the network and must be warned about"
            );
        }
        // An address nobody can parse is treated as reachable, because the
        // cautious reading of one is the reading that warns.
        assert!(!addr_is_loopback("not-an-address"));
    }

    /// A network bind announces the waiting room it inherited (#114).
    ///
    /// The capacity argument was written about one writer and the bind address
    /// is the one that puts more than one on it. Nothing said so, so the number
    /// was only discoverable by filling it. The line names the room as this run
    /// has it, and the setting that changes it.
    #[test]
    fn a_network_bind_says_how_many_sources_the_inbox_holds() {
        let notes = network_bind_notes().join("\n");
        assert!(
            notes.contains(&crate::post::DEFAULT_WAITING_ROOM.to_string()),
            "the line names the room: {notes}"
        );
        assert!(notes.contains("KSAV_INBOX_WAITING_ROOM"), "{notes}");
        // And it is the *current* room, not a constant restated in prose: the
        // deployment's number is the one printed.
        // SAFETY-adjacent: no other test reads this variable.
        unsafe { std::env::set_var("KSAV_INBOX_WAITING_ROOM", "512") };
        let raised = network_bind_notes().join("\n");
        unsafe { std::env::remove_var("KSAV_INBOX_WAITING_ROOM") };
        assert!(raised.contains("512"), "the deployment's room: {raised}");
        assert!(!raised.contains("holds 64"), "{raised}");
    }

    /// Every `Reach::Native` service is gated, and no compile service is.
    ///
    /// Keyed on the registry's own column rather than on a list of names here —
    /// a service added to `services.rs` with `Native` is gated by existing, and
    /// a list in this file would be the fourth hand-written copy of a table this
    /// repository has already been bitten by three times.
    #[test]
    fn the_gate_is_the_registry_column() {
        use crate::services::{Reach, SERVICES};
        let native: Vec<&str> = SERVICES
            .iter()
            .filter(|s| s.reach == Reach::Native)
            .map(|s| s.name)
            .collect();
        assert!(
            native.len() >= 6,
            "the audit named six services behind this gate, found {native:?}"
        );
        // The one the finding was written about, by name, so a regression that
        // reclassifies it is legible rather than a count going down.
        assert!(
            native.contains(&"git"),
            "git is a service that needs the disk"
        );
        assert!(
            native.contains(&"inbox"),
            "the Girsa desk needs the installed app"
        );
        assert!(
            native.contains(&"build-tex"),
            "running TeX is loopback-only (#292)"
        );
        // And the compile path is *not* gated: a tablet reading the sefer over a
        // bound address still gets the whole editor.
        let compile = SERVICES
            .iter()
            .find(|s| s.name == "compile")
            .expect("there is a compile service");
        assert_eq!(
            compile.reach,
            Reach::All,
            "gating compile would take the editor off the network with the git driver"
        );
    }

    #[test]
    fn work_that_finishes_in_time_returns_its_result() {
        let _turn = slot_turn();
        let json = run_bounded("hi".into(), Duration::from_secs(5), 16, |b| {
            format!("{{\"ok\":true,\"body\":\"{b}\"}}")
        });
        assert!(json.contains("\"ok\":true") && json.contains("hi"));
    }

    #[test]
    fn work_that_overruns_the_deadline_is_reported_not_awaited() {
        let _turn = slot_turn();
        // The compute keeps running (Typst cannot be interrupted); what must not
        // happen is the caller waiting for it. The waiter returns a timeout
        // diagnostic promptly, and the background thread finishes on its own.
        let started = std::time::Instant::now();
        let json = run_bounded("x".into(), Duration::from_millis(100), 16, |_| {
            std::thread::sleep(Duration::from_millis(600));
            "\"never seen\"".into()
        });
        assert!(
            started.elapsed() < Duration::from_millis(400),
            "must not wait for the slow work"
        );
        assert!(
            json.contains("\"ok\":false"),
            "a timeout is a failed compile"
        );
        assert!(
            json.contains("ran longer than") && json.contains("abandoned"),
            "the diagnostic names the deadline and what became of the work: {json}"
        );
    }

    #[test]
    fn compiles_beyond_the_cap_are_refused_at_once() {
        let _turn = slot_turn();
        // With no free slot a new compile is turned away immediately rather than
        // piling another thread onto a server already full of overran work.
        let json = run_bounded("x".into(), Duration::from_secs(5), 0, |_| unreachable!());
        assert!(json.contains("\"ok\":false") && json.contains("busy"));
    }

    /// A dev server that moved can be allowed without a rebuild.
    ///
    /// #111: the allowlist was a closed `const` and the only way to add an
    /// origin was to edit it. It also carried a dead Tauri 1 port, held in place
    /// by the test above asserting the list's own contents. The list is now
    /// derived from one port plus `KSAV_ALLOWED_ORIGINS`, and the dead entries
    /// are gone.
    #[test]
    fn an_added_origin_is_allowed_and_a_stranger_is_not() {
        let addr = "127.0.0.1:7878";
        // Appended, not replacing: the derived entries still work.
        std::env::set_var(
            "KSAV_ALLOWED_ORIGINS",
            "http://localhost:5199, https://dev.example",
        );
        assert!(allowed_origin("http://localhost:5199", addr));
        assert!(allowed_origin("https://dev.example", addr), "trimmed");
        assert!(
            allowed_origin("http://localhost:5173", addr),
            "derived still works"
        );
        assert!(
            !allowed_origin("http://localhost:5200", addr),
            "not on the list"
        );
        std::env::remove_var("KSAV_ALLOWED_ORIGINS");

        // And the removed Tauri 1 port stays removed: nothing produces it.
        assert!(!allowed_origin("http://localhost:1420", addr));
        assert_eq!(dev_origins().len(), 2);
        assert!(dev_origins()[0].ends_with(&DEV_PORT.to_string()));
    }

    /// The message must not claim the compile stopped, because it did not.
    ///
    /// `compile_with_deadline`'s own doc comment says *"the overran computation is
    /// not reclaimed"* and the sentence the writer read said *"was stopped"*. The
    /// abandoned work goes on running on a detached thread, holding one of
    /// one of the compile slots and burning a core — and the next compile after
    /// enough of these gets *"the server is busy"* for a reason these messages had
    /// denied. Two lines of one function disagreeing about what happened is worse
    /// than a bug, because it teaches the writer to stop reading.
    #[test]
    fn an_overran_compile_is_reported_as_abandoned_and_not_as_stopped() {
        let _turn = slot_turn();
        let json = run_bounded("x".into(), Duration::from_millis(50), 16, |_| {
            std::thread::sleep(Duration::from_millis(400));
            "\"never seen\"".into()
        });
        assert!(
            !json.contains("was stopped") && !json.contains("הופסק"),
            "the compile was not stopped; it is still running: {json}"
        );
        assert!(
            json.contains("abandoned") && json.contains("ננטש"),
            "say what is true, in both languages: {json}"
        );
        assert!(
            json.contains("background") && json.contains("ברקע"),
            "and say where the work went: {json}"
        );
        // Wait for the abandoned thread, so the slot count is not left charged
        // against the next test in this process.
        std::thread::sleep(Duration::from_millis(450));
    }

    /// A compile that **panics** is not a compile that was slow.
    ///
    /// Both used to arrive at the same `Err(_)` arm: the wait failed, so the
    /// writer was told *"the compile ran longer than thirty seconds and was
    /// abandoned — it will finish in the background"* about a document that
    /// failed in two milliseconds. The sender is what tells them apart — an
    /// overran compile leaves its `tx` alive and the wait times out, while a
    /// panicking one drops it on the way out and the receiver is disconnected —
    /// and the two sentences have to differ, because one is "wait" and the other
    /// is "we have a bug, send it to us".
    #[test]
    fn a_compile_that_panics_is_not_reported_as_a_timeout() {
        let _turn = slot_turn();
        let started = std::time::Instant::now();
        let json = run_bounded("x".into(), Duration::from_secs(30), 16, |_| {
            panic!("a panic in the compile path")
        });
        let took = started.elapsed();
        assert!(
            json.contains("internal error") && json.contains("תקלה פנימית"),
            "say that it was us, in both languages: {json}"
        );
        assert!(
            !json.contains("abandoned") && !json.contains("ננטש"),
            "and do not describe a panic as a slow compile: {json}"
        );
        assert!(
            took < Duration::from_secs(5),
            "the disconnect is immediate; waiting for the deadline would mean              the two cases are still being told apart by the clock: {took:?}"
        );
    }

    /// And it gives its slot back.
    ///
    /// `IN_FLIGHT.fetch_sub` used to be the line after the work, so a panicking
    /// compile left its slot charged for the life of the process. The cap is the
    /// pool size, so a handful of bad documents left every later keystroke
    /// answered with *"the server is busy — 16/16 compiles in flight"* with
    /// nothing running and no way to clear it but a restart.
    #[test]
    fn a_panicking_compile_gives_its_slot_back() {
        let _turn = slot_turn();
        let before = IN_FLIGHT.load(std::sync::atomic::Ordering::SeqCst);
        run_bounded("x".into(), Duration::from_secs(30), 16, |_| {
            panic!("a panic that must not leak a slot")
        });
        // The guard runs as the panicking thread unwinds, which is on another
        // thread: give it a moment rather than assuming the ordering.
        for _ in 0..200 {
            if IN_FLIGHT.load(std::sync::atomic::Ordering::SeqCst) == before {
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        panic!(
            "the slot leaked: {before} before, {} after",
            IN_FLIGHT.load(std::sync::atomic::Ordering::SeqCst)
        );
    }

    /// The desktop's deadline is the engine's now, not a second TypeScript race.
    ///
    /// The desktop used to race its own promise against a timeout and report
    /// the same sentence as the server; the policy lives in `dispatch.rs` now,
    /// so the desktop class carries no timeout constant and no race, and its
    /// compile call tells the engine the deadline it is waiting on.
    #[test]
    fn the_desktop_leaves_the_deadline_to_the_engine_dispatch() {
        let app = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("app")
            .join("src")
            .join("transports.ts");
        let Ok(src) = std::fs::read_to_string(&app) else {
            return; // engine checked out without the editor beside it
        };
        let slice = |from: &str, to: &str| -> String {
            let a = src.find(from).unwrap_or(0);
            let b = src[a..].find(to).map(|i| a + i).unwrap_or(src.len());
            src[a..b].to_string()
        };
        let desktop = slice("class TauriBackend", "\n}\n\n/**\n * Pick a backend:");
        assert!(
            !desktop.contains("Promise.race") && !desktop.contains("COMPILE_ABANDONED_MESSAGE"),
            "the desktop still races its own compile deadline: {}",
            &desktop[..500.min(desktop.len())]
        );
        assert!(
            desktop.contains("deadlineMs") || src.contains("deadlineMs"),
            "the desktop call no longer sends the engine the deadline"
        );
        let dispatch = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src")
                .join("dispatch.rs"),
        )
        .expect("the dispatch module is there");
        assert!(
            dispatch.contains("was abandoned") && dispatch.contains("compile_slots"),
            "the engine dispatch lost its deadline/cap policy"
        );
        let browser = slice("class WasmBackend", "class TauriBackend");
        assert!(
            browser.contains("COMPILE_TIMEOUT_MESSAGE"),
            "the browser does not report a stopped compile, which it does do"
        );
    }

    /// A refusal names how many are in flight, because that is the whole reason.
    ///
    /// *"The server is busy"* with no number is unfalsifiable to the person
    /// reading it: they cannot tell one slow document from eight abandoned ones.
    /// The count is the difference between a message and a fact.
    #[test]
    fn a_busy_refusal_says_how_many_are_in_flight() {
        let _turn = slot_turn();
        let json = run_bounded("x".into(), Duration::from_secs(5), 0, |_| unreachable!());
        assert!(json.contains("busy"), "still says it is busy: {json}");
        // `IN_FLIGHT` is a process-wide static and these tests run in parallel, so
        // the numerator is whatever else is in the air right now. The denominator
        // is the cap this call was given, and that is the deterministic half.
        assert!(
            json.contains("/0 compiles in flight") && json.contains("/0 הידורים באוויר"),
            "the refusal names the slots: {json}"
        );
    }

    /// The served page is told the token it is required to send.
    ///
    /// Setting `KSAV_TOKEN` used to make `X-Ksav-Token` mandatory on seven
    /// `Native` services while no client in any build could send it: the
    /// desktop build talks in-process and never notices, so an operator
    /// hardening a shared box did the documented thing and broke git, the Girsa
    /// inbox, mekoros, linkify, refresh, clipboard-source and saved-here for
    /// every browser user (#108). The page is served by the process that holds
    /// the token, so it is served *with* it.
    #[test]
    fn a_served_page_is_told_the_token_it_must_send() {
        let html = "<html><head><title>x</title></head><body></body></html>";
        let got = page_for_run(html, Some("s3cret"));
        assert!(
            got.contains(r#"<meta name="ksav-token" content="s3cret">"#),
            "the page carries the token: {got}"
        );
        // In the head, before anything the page's own scripts could run from.
        assert!(
            got.find("ksav-token").unwrap() < got.find("</head>").unwrap(),
            "the meta is inside the head: {got}"
        );
    }

    /// No token configured adds no token meta, and a token full of HTML syntax
    /// must not become markup.
    ///
    /// The page is no longer served byte for byte when nothing is set: it always
    /// carries the compile budget the process is actually using (#109). So this
    /// asserts the two things that matter — no token appears, and removing the
    /// budget meta gives the original page back.
    #[test]
    fn a_page_without_a_token_carries_no_token() {
        let html = "<html><head></head></html>";
        let plain = page_for_run(html, None);
        assert!(
            !plain.contains("ksav-token"),
            "no token is invented: {plain}"
        );
        assert_eq!(
            plain.replace(&budget_meta(DEFAULT_COMPILE_TIMEOUT_MS), ""),
            html,
            "the only thing added is the budget: {plain}"
        );
        let hostile = page_for_run(html, Some("a\"b&c</head>"));
        assert!(
            hostile.contains(r#"content="a&quot;b&amp;c&lt;/head&gt;""#),
            "the token is an attribute value, not markup: {hostile}"
        );
        assert_eq!(
            hostile.matches("</head>").count(),
            1,
            "still one head: {hostile}"
        );
    }

    /// The compile budget the client waits for is the one the server keeps.
    ///
    /// #109: the app held its own `COMPILE_TIMEOUT_MS = 20_000` under a comment
    /// saying it mirrored the server's, and `KSAV_COMPILE_TIMEOUT_MS` moved only
    /// the server — so a raised budget produced a client that abandoned at 20 s
    /// while the server was still working. The value is now served, and the
    /// served number is the same one `run_bounded` is given.
    #[test]
    fn the_page_carries_the_budget_the_server_will_use() {
        let html = "<html><head></head></html>";
        let got = page_for_run(html, None);
        let want = format!(
            r#"<meta name="ksav-compile-timeout-ms" content="{}">"#,
            compile_deadline().as_millis()
        );
        assert!(got.contains(&want), "the page carries the budget: {got}");
        assert_eq!(
            DEFAULT_COMPILE_TIMEOUT_MS,
            compile_deadline().as_millis() as u64,
            "with no environment override, the served budget is the default"
        );
    }

    /// The two halves of one header name, in two languages, held together.
    ///
    /// The server writes `<meta name="ksav-token">` and the browser client looks
    /// it up by that name. Neither file imports the other, so a rename on one
    /// side would restore #108 exactly — a token demanded and never sent —
    /// without either half looking wrong.
    #[test]
    fn the_server_and_the_client_agree_on_where_the_token_is() {
        let client = std::fs::read_to_string("../app/src/served.ts")
            .expect("the client's meta reader is at app/src/served.ts");
        assert!(
            client.contains("ksav-token"),
            "the browser client looks for the meta the server writes"
        );
        assert!(
            client.contains("X-Ksav-Token"),
            "and sends it in the header `native_allowed` checks"
        );
    }

    /// Every limit a deployment can bump is a limit a deployment can move.
    ///
    /// #110: the engine read two environment variables and hardcoded four more
    /// whose own comments justify them by deployment — the git deadline by link
    /// speed, the body ceiling by upload size, the asset cache by *"a
    /// long-running `ksav serve`"*, and the compile cap by a CPU count that a
    /// shared box makes tiny.
    ///
    /// The four are asserted here, through the accessor each code path uses, so
    /// an accessor that stopped reading its variable fails here rather than in
    /// production. The variables are process-wide and the suite runs in
    /// parallel, so each is set, read and removed inside this one test; no other
    /// test calls these accessors.
    #[test]
    fn every_deployable_limit_is_a_knob() {
        // Defaults, first: what a deployment that sets nothing gets.
        assert_eq!(
            crate::git::deadline(),
            Duration::from_secs(120),
            "the git deadline defaults to 120 s"
        );
        assert_eq!(max_body_bytes(), DEFAULT_MAX_BODY_BYTES);
        assert_eq!(max_body_bytes(), 64 * 1024 * 1024);
        assert_eq!(crate::assets::cache_cap_bytes(), 256 * 1024 * 1024);

        let set = |k: &str, v: &str| {
            // SAFETY-adjacent: `std::env::set_var` is process-wide. Kept to one
            // test, one variable at a time, and removed in the same scope.
            std::env::set_var(k, v);
        };
        set("KSAV_GIT_TIMEOUT_MS", "300000");
        assert_eq!(
            crate::git::deadline(),
            Duration::from_secs(300),
            "a slow link can raise the only network timeout"
        );
        std::env::remove_var("KSAV_GIT_TIMEOUT_MS");

        set("KSAV_MAX_BODY_BYTES", "1048576");
        assert_eq!(
            max_body_bytes(),
            1024 * 1024,
            "a small box can lower the ceiling"
        );
        std::env::remove_var("KSAV_MAX_BODY_BYTES");

        set("KSAV_ASSET_CACHE_BYTES", "8388608");
        assert_eq!(
            crate::assets::cache_cap_bytes(),
            8 * 1024 * 1024,
            "a container with little memory can shrink the cache"
        );
        std::env::remove_var("KSAV_ASSET_CACHE_BYTES");

        set("KSAV_COMPILE_SLOTS", "1");
        assert_eq!(compile_slots(), 1, "a shared box can cap compiles at one");
        // And the pool is a **different** decision: the two shared one
        // expression until #110.
        assert_ne!(
            compile_slots(),
            pool_threads(),
            "the fairness cap is not the thread count"
        );
        std::env::remove_var("KSAV_COMPILE_SLOTS");

        // Zero is not a limit anyone meant: it falls back rather than refusing
        // every request.
        set("KSAV_COMPILE_SLOTS", "0");
        assert_eq!(compile_slots(), pool_threads(), "zero falls back");
        std::env::remove_var("KSAV_COMPILE_SLOTS");
    }

    /// A state-changing service must not be reachable by a plain browser load.
    ///
    /// `/inbox` **drains**: it empties the waiting quotations and truncates the
    /// file behind them, so two windows asking do not each insert the same
    /// source. As a `GET` that made it forgeable by
    /// `<img src="http://localhost:7878/inbox">` on any page the writer had
    /// open — and an image load sends no `Origin`, so no CORS rule anywhere
    /// could have stopped it. The reply being unreadable was no consolation:
    /// the source was gone from disk either way.
    ///
    /// Asserted against the registry rather than against a running server,
    /// because the method *is* the fix and the registry is where it is declared.
    #[test]
    fn a_service_that_destroys_state_is_not_a_get() {
        let inbox = crate::services::find("inbox").expect("the inbox service exists");
        assert_eq!(
            inbox.method,
            crate::services::Method::Post,
            "draining the inbox is a write and must not be reachable as a GET"
        );
    }

    /// Refused, not merely denied the reply.
    ///
    /// Withholding `Access-Control-Allow-Origin` stops the *page* reading the
    /// answer and does nothing about the request having happened, which for
    /// anything that changes state is the whole of the damage.
    #[test]
    fn a_foreign_origin_is_refused_outright() {
        let addr = "127.0.0.1:7878";
        assert!(!allowed_origin("https://evil.example", addr));
        // And the absent-header case stays allowed, which is what keeps `curl`,
        // the Tauri shell and every same-origin read working.
        assert!(allowed_origin("http://127.0.0.1:7878", addr));
    }

    /// A cache-busted asset is the asset.
    ///
    /// `registerServiceWorker` asks for `sw.js?v=${CURRENT_VERSION}`, deliberately,
    /// so a release cannot serve itself the previous release's cache. This
    /// function used to hand `include_dir` the whole string, query and all,
    /// which matches no file — so the worker 404'd on every load, the
    /// registration's `.catch` swallowed it because offline support is a bonus,
    /// and **the PWA had never once installed under `ksav serve`**. Two correct
    /// decisions with a 404 between them, found by pointing a browser at the
    /// product and reading its console.
    #[test]
    fn an_asset_asked_for_with_a_query_is_still_that_asset() {
        assert_eq!(asset_path("/sw.js?v=0.1.0"), "sw.js");
        assert_eq!(
            asset_path("/assets/index-abc123.js?t=1"),
            "assets/index-abc123.js"
        );
        assert_eq!(asset_path("/sw.js"), "sw.js");
        // The root, however it is spelled, is the document.
        assert_eq!(asset_path("/"), "index.html");
        assert_eq!(asset_path("/?doc=1"), "index.html");
        assert_eq!(asset_path("/index.html"), "index.html");
        assert_eq!(asset_path("/index.html?v=2"), "index.html");
        // A fragment never reaches a server, but `#doc=` is how this app opens a
        // shared document, so a hand-typed one costs nothing to ignore.
        assert_eq!(asset_path("/icons/icon-128.png#x"), "icons/icon-128.png");
    }

    /// And the content type is read off the *file*, not off the query.
    ///
    /// The same bug had a second half: `content_type_for("sw.js?v=0.1.0")`
    /// rsplits on `.` and gets `js?v=0`, which matches no arm, so even a server
    /// that had found the file would have served the module as
    /// `application/octet-stream` — and a service worker with the wrong type is
    /// refused by the browser rather than run.
    #[test]
    fn the_content_type_comes_from_the_file_and_not_the_query() {
        assert_eq!(
            content_type_for(asset_path("/sw.js?v=0.1.0")),
            content_type_for("sw.js")
        );
        assert!(content_type_for(asset_path("/sw.js?v=0.1.0")).starts_with("text/javascript"));
    }

    #[test]
    fn the_deadline_defaults_when_the_env_is_absent() {
        std::env::remove_var("KSAV_COMPILE_TIMEOUT_MS");
        assert_eq!(compile_deadline(), Duration::from_millis(20_000));
    }

    #[test]
    fn only_the_app_and_dev_servers_may_call_the_api() {
        let addr = "127.0.0.1:7878";
        for ok in [
            "http://127.0.0.1:7878",
            "http://localhost:7878",
            "http://localhost:5173", // vite dev server
            "http://127.0.0.1:5173", // and its other spelling
        ] {
            assert!(allowed_origin(ok, addr), "{ok} should be allowed");
        }
        // Any page you happen to have open must not be able to drive the local
        // compiler just because `ksav serve` is running.
        for bad in [
            "https://evil.example",
            "http://127.0.0.1:9999",
            "http://localhost:7878.evil.example",
            "null",
            "",
        ] {
            assert!(!allowed_origin(bad, addr), "{bad} should be refused");
        }
    }

    #[test]
    fn the_allowed_origin_follows_the_port_the_server_bound() {
        assert!(allowed_origin("http://127.0.0.1:9000", "127.0.0.1:9000"));
        assert!(!allowed_origin("http://127.0.0.1:7878", "127.0.0.1:9000"));
    }

    // ------------------------------------------------ every page gets the policy
    //
    // The carve-out these replace: `serve_static` answered the fallback editor
    // with no `Content-Security-Policy` header, on purpose, because that page's
    // script was inline and `script-src 'self'` blocks inline script. So the one
    // build that serves documents written by other people had one response with
    // no policy on it, and a comment explaining that this was fine.
    //
    // It is a pair of facts, and both are asserted, because fixing either alone
    // puts it straight back: the page must have no inline script, and the
    // response for a page must carry the policy.

    #[test]
    fn every_html_response_carries_the_policy() {
        assert_eq!(policy_for(content_type_for("index.html")), Some(csp()));
        assert_eq!(policy_for(content_type_for("anything.html")), Some(csp()));
    }

    #[test]
    fn the_policy_goes_only_where_it_governs_something() {
        // Not tidiness. A header that governs nothing, attached everywhere, is
        // how the three copies of this policy got to disagree without anybody
        // noticing which one was doing any work.
        for asset in [
            "editor.js",
            "a.css",
            "a.svg",
            "a.woff2",
            "a.png",
            "a.webmanifest",
        ] {
            assert_eq!(
                policy_for(content_type_for(asset)),
                None,
                "{asset} is not a document and a policy on it governs nothing"
            );
        }
    }

    /// The no-UI page needs nothing the policy refuses.
    ///
    /// It replaces a 232-line second editor (see `serve_static`), and it keeps
    /// the one property that page was tested for: `script-src 'self'` and
    /// `style-src 'self'` block an inline `<script>` or `<style>` outright, and
    /// the previous version of this page was served with **no policy at all**
    /// to work around exactly that. A page with nothing to execute cannot
    /// reintroduce the exemption.
    #[test]
    fn the_no_ui_page_has_nothing_to_execute() {
        assert!(
            !NO_UI_HTML.contains("<script"),
            "the no-UI page must not script"
        );
        assert!(
            !NO_UI_HTML.contains("<style"),
            "the no-UI page must not style"
        );
        assert!(!NO_UI_HTML.contains("javascript:"));
        // It is worth its bytes only if it says what to do about it.
        assert!(NO_UI_HTML.contains("npm run build"));
        assert!(NO_UI_HTML.contains("--features embed-ui"));
    }
}
