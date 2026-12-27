//! The HTTP boundary of `ksav serve`: what a browser client is allowed to send,
//! and what a runaway export costs the server.
//!
//! These tests speak raw HTTP to a server this process starts, or call the one
//! dispatch policy directly, so what is asserted is the answer that leaves the
//! engine rather than an internal function's return value.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant};

/// Start `ksav serve` on a free loopback port and return the port.
///
/// One server per test binary: `serve` never returns, so it lives on a thread
/// for the life of the process.
fn server() -> u16 {
    static PORT: std::sync::OnceLock<u16> = std::sync::OnceLock::new();
    *PORT.get_or_init(|| {
        let probe = TcpListener::bind("127.0.0.1:0").expect("a free port");
        let port = probe.local_addr().expect("an address").port();
        drop(probe);
        let addr = format!("127.0.0.1:{port}");
        std::thread::spawn(move || {
            ksav_engine::server::serve(&addr);
        });
        for _ in 0..200 {
            if TcpStream::connect(("127.0.0.1", port)).is_ok() {
                return port;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        panic!("the server never started listening on {port}");
    })
}

/// Send one raw request and read the whole answer.
fn exchange(port: u16, request: &str) -> String {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect");
    stream
        .set_read_timeout(Some(Duration::from_secs(20)))
        .expect("a read timeout");
    stream
        .write_all(request.as_bytes())
        .expect("write the request");
    let mut answer = Vec::new();
    stream.read_to_end(&mut answer).expect("read the answer");
    String::from_utf8_lossy(&answer).into_owned()
}

fn header_value<'a>(answer: &'a str, name: &str) -> Option<&'a str> {
    answer.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.eq_ignore_ascii_case(name).then(|| value.trim())
    })
}

/// A preflight from the Vite dev origin may ask for the token header.
///
/// `KSAV_TOKEN` makes `X-Ksav-Token` mandatory on every `Native` service, and
/// the browser client sends it on every request (see `app/src/served.ts`). The
/// same-origin build (`ksav serve`) needs no preflight, but `npm run dev` on
/// port 5173 talks cross-origin to the engine on 7878 — an origin this server
/// deliberately allows — and a cross-origin request carrying a custom header is
/// preflighted first.
///
/// The preflight answer named `Content-Type` and not the header the server
/// itself demands, so with `KSAV_TOKEN` set the browser refused the real request
/// and every native service was unreachable from the dev server.
#[test]
fn a_preflight_allows_the_token_header_the_server_demands() {
    let _env = crate::env_lock();
    let port = server();
    let answer = exchange(
        port,
        "OPTIONS /git HTTP/1.1\r\n\
         Host: 127.0.0.1\r\n\
         Origin: http://127.0.0.1:5173\r\n\
         Access-Control-Request-Method: POST\r\n\
         Access-Control-Request-Headers: content-type,x-ksav-token\r\n\
         Connection: close\r\n\
         \r\n",
    );
    assert!(
        answer.starts_with("HTTP/1.1 204"),
        "the preflight is answered: {answer}"
    );
    let allowed = header_value(&answer, "Access-Control-Allow-Headers").unwrap_or("");
    assert!(
        allowed.to_ascii_lowercase().contains("x-ksav-token"),
        "the preflight must allow the header `native_allowed` demands, got {allowed:?}\n{answer}"
    );
}

/// A byte-order mark in front of the JSON is not a broken request.
///
/// A request file saved by Notepad (or any Windows tool that marks UTF-8 that
/// way) starts with U+FEFF. `serde_json` reads it as a stray character and the
/// whole request fails as *"the transfer may have been truncated"* — a wrong
/// reason for a body that arrived whole, and the same mark the CLI strips from
/// a `.ksav` file (#437).
#[test]
fn a_request_body_that_starts_with_a_byte_order_mark_is_still_a_request() {
    let _env = crate::env_lock();
    let port = server();
    let body = "\u{feff}{\"body\": \"שלום\"}";
    let request = format!(
        "POST /compile HTTP/1.1\r\n\
         Host: 127.0.0.1\r\n\
         Content-Type: application/json\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\
         \r\n\
         {body}",
        body.len()
    );
    let answer = exchange(port, &request);
    let json = answer
        .split_once("\r\n\r\n")
        .map(|(_, body)| body)
        .expect("a response body");
    let value: serde_json::Value = serde_json::from_str(json).expect("JSON");
    assert_eq!(value["ok"], true, "a BOM is not content: {json}");
}

/// `/build` on a Typst document is a layout, and a layout has a deadline.
///
/// `dispatch` gives the compile deadline and the in-flight cap to `Cost::Layout`
/// services only, and `build` was declared `Work` because its LaTeX branch runs
/// an external engine with its own five-minute deadline. The Typst branch is
/// `compile_parts` — a full layout — so a runaway `#עבור` posted to `/build`
/// ran on a server worker thread with no deadline at all: the request never
/// answered and the worker never came back.
#[test]
fn a_runaway_typst_export_is_abandoned_at_the_compile_deadline() {
    let _env = crate::env_lock();
    // A runaway export from another test in this binary may still be draining
    // when this one takes its turn; the counter is process-wide, and its
    // refusal is not what this test is about. Wait for the previous runaway
    // before asking, so the answer below is this export's own abandonment.
    let before = Instant::now();
    while ksav_engine::dispatch::abandoned_compiles() > 0
        && before.elapsed() < Duration::from_secs(60)
    {
        std::thread::sleep(Duration::from_millis(20));
    }
    // The export is the same one an earlier test has already warmed (fonts,
    // prelude, layout caches), so a 300 ms budget could finish in a release
    // build before the deadline and never exercise abandonment at all. One
    // millisecond cannot be beaten by any real layout, warmed or not.
    let deadline = Duration::from_millis(1);
    std::env::set_var("KSAV_COMPILE_TIMEOUT_MS", "1");
    let svc = ksav_engine::services::find("build").expect("the build service exists");
    let body = serde_json::json!({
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
    let started = Instant::now();
    let answer = rx
        .recv_timeout(Duration::from_secs(10))
        .unwrap_or_else(|_| {
            panic!(
                "the export never answered within ten seconds — a Typst export is a layout \
             and must be given the compile deadline like every other one"
            )
        });
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "the deadline was 1 ms and the answer took {:?}",
        started.elapsed()
    );
    std::env::remove_var("KSAV_COMPILE_TIMEOUT_MS");
    assert!(
        answer.contains("abandoned") || answer.contains("ננטש"),
        "a build that ran past its deadline says so: {answer}"
    );
    // And it is still a `/build` answer: the reader draws `report` and `errors`.
    let parsed: serde_json::Value = serde_json::from_str(&answer).expect("a build refusal is JSON");
    assert!(parsed["report"].is_array(), "{answer}");
    assert!(parsed["errors"].is_array(), "{answer}");
    assert_eq!(parsed["engine"], "typst", "{answer}");

    // The abandoned layout keeps running on its detached thread, and a second
    // layout is refused until it ends (#527). Wait for it before releasing
    // `env_lock`, so the next test in this binary is not met with that refusal.
    let waited = Instant::now();
    while ksav_engine::dispatch::abandoned_compiles() > 0
        && waited.elapsed() < Duration::from_secs(180)
    {
        std::thread::sleep(Duration::from_millis(50));
    }
    eprintln!("the abandoned export drained in {:?}", waited.elapsed());
}
