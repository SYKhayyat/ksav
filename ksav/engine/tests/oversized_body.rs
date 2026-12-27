//! An oversized declared `Content-Length` must not hold a server worker (#518).
//!
//! `read_body` refuses a request the moment its declared length is over the
//! ceiling, and answers the error at once. The worker is not free, though:
//! tiny_http's request reader drains the declared remainder when the request is
//! dropped, and that drop runs after the answer is written. A client that
//! declares a hundred megabytes and then sends nothing kept the worker in that
//! drain — one worker per connection.
//!
//! This is a server of one worker and a latch: the first request declares a
//! body it never sends, and the second must still be answered. Before the fix
//! the second request is never read.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant};

/// Start `ksav serve` on a free loopback port with one worker.
fn one_worker_server() -> u16 {
    std::env::set_var("KSAV_POOL_THREADS", "1");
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
}

#[test]
fn an_oversized_declared_body_does_not_hold_the_worker() {
    let _env = crate::env_lock();
    let port = one_worker_server();

    // A request that promises a hundred megabytes and sends nothing at all.
    let mut stalled = TcpStream::connect(("127.0.0.1", port)).expect("connect");
    stalled
        .set_read_timeout(Some(Duration::from_secs(20)))
        .expect("a read timeout");
    stalled
        .write_all(
            b"POST /compile HTTP/1.1\r\n\
              Host: 127.0.0.1\r\n\
              Content-Type: application/json\r\n\
              Content-Length: 100000000\r\n\
              Connection: close\r\n\
              \r\n",
        )
        .expect("write the stalled request");
    // The refusal is answered: that was never in question, and reading it is
    // what proves the request reached the worker.
    let mut answer = [0u8; 512];
    let n = stalled.read(&mut answer).expect("the over-limit answer");
    let refusal = String::from_utf8_lossy(&answer[..n]).into_owned();
    assert!(
        refusal.starts_with("HTTP/1.1 200") || refusal.starts_with("HTTP/1.1 4"),
        "the request was answered: {refusal}"
    );
    assert!(
        refusal.contains("over"),
        "the answer says the body is over the ceiling: {refusal}"
    );

    // While that connection is still open and still sending nothing, the one
    // worker must take the next request.
    let started = Instant::now();
    let body = "{\"body\":\"שלום\",\"want_text\":true}";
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
    let mut second = TcpStream::connect(("127.0.0.1", port)).expect("connect");
    second
        .set_read_timeout(Some(Duration::from_secs(20)))
        .expect("a read timeout");
    second
        .write_all(request.as_bytes())
        .expect("write the second request");
    let mut out = Vec::new();
    second
        .read_to_end(&mut out)
        .expect("the server answers while the stalled connection is still open");
    let out = String::from_utf8_lossy(&out).into_owned();
    assert!(
        started.elapsed() < Duration::from_secs(15),
        "the stalled connection held the worker for {:?}",
        started.elapsed()
    );
    assert!(
        out.contains("\"ok\":true"),
        "the second request is answered: {out}"
    );

    // Let the drain go too, so nothing is left hanging when this process exits.
    drop(stalled);
}
