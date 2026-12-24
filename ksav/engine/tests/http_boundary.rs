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
