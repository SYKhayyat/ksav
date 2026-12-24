//! One dispatch policy for every engine binding.
//!
//! The deadline and cost policy lived in three places — the server's
//! `run_service`, the desktop shell's `ksav_call`, and a TypeScript race in
//! `TauriBackend.compile` — so each transport could differ without anything
//! noticing. Here it is once: a `Layout` call gets the deadline and the
//! in-flight cap, everything else runs directly, and the answer is the one
//! envelope `Reply::json` writes.

use std::time::Duration;

use crate::facts::DEFAULT_COMPILE_TIMEOUT_MS;
use crate::services::{Cost, Service};

/// Wall-clock ceiling for a single compile.
///
/// Typst has no mid-compile cancellation, and it does not need malice to run
/// away: `#for i in range(400000) [א ]` is thirty bytes of ordinary typing
/// mistake that pins a core for a minute. Without a ceiling the editor simply
/// stops answering, with no hint why. Overridable for a machine that wants a
/// different budget; the default is generous enough for a real sefer and short
/// enough that a runaway is caught while the writer is still looking at it.
#[must_use]
pub fn compile_deadline() -> Duration {
    std::env::var("KSAV_COMPILE_TIMEOUT_MS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|&ms| ms > 0)
        .map(Duration::from_millis)
        .unwrap_or(Duration::from_millis(DEFAULT_COMPILE_TIMEOUT_MS))
}

/// One engine service, dispatched under the policy its `Cost` names.
///
/// `deadline` is the caller's budget for a layout; `None` means the binding
/// has no way to stop waiting (the browser worker kills itself instead).
pub fn dispatch(svc: &'static Service, input: String, deadline: Option<Duration>) -> String {
    #[cfg(not(target_arch = "wasm32"))]
    if svc.cost == Cost::Layout {
        if let Some(deadline) = deadline {
            return run_bounded(input, deadline, compile_slots(), |b| (svc.call)(&b).json());
        }
    }
    let _ = deadline;
    (svc.call)(&input).json()
}

/// Call a service by name through the one policy.
pub fn call(name: &str, input: &str, deadline: Option<Duration>) -> String {
    match crate::services::find(name) {
        Some(svc) => dispatch(svc, input.to_string(), deadline),
        None => crate::services::Reply::fail(format!(
            "אין שירות בשם {name} · no engine service named {name}"
        ))
        .json(),
    }
}

/// How many threads the server pool has.
///
/// **This is the pool, not the fairness cap.** The two shared one expression
/// until #110, which meant a machine's core count silently decided how many
/// compiles one caller could have in flight. They are different questions —
/// `services.rs`'s `Cost` exists precisely because some work must bypass the
/// pool — so they are derived separately and can differ.
#[cfg(not(target_arch = "wasm32"))]
pub fn pool_threads() -> usize {
    crate::knobs::number("KSAV_POOL_THREADS")
        .map(|n| n.min(256) as usize)
        .unwrap_or_else(|| {
            std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(4)
                .clamp(2, 16)
        })
}

/// How many compiles may be in flight at once before the writer is refused.
#[cfg(not(target_arch = "wasm32"))]
#[must_use]
pub fn compile_slots() -> usize {
    crate::knobs::number("KSAV_COMPILE_SLOTS")
        .map(|n| n.min(64) as usize)
        .unwrap_or_else(pool_threads)
}

/// Compiles in flight right now, including ones that overran their deadline and
/// are still finishing on a detached thread.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) static IN_FLIGHT: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);

/// One compile slot, given back when the compile ends — by returning or by
/// unwinding.
#[cfg(not(target_arch = "wasm32"))]
struct Slot;

#[cfg(not(target_arch = "wasm32"))]
impl Drop for Slot {
    fn drop(&mut self) {
        IN_FLIGHT.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

/// The deadline-and-cap machinery, with the actual work passed in.
///
/// Taking the work as a closure keeps this testable without leaning on how long
/// a particular Typst document happens to take to lay out — which varies by
/// build and machine, and which Typst can quietly short-circuit for a truly
/// absurd loop bound. The timeout, the slot accounting and the busy response are
/// what has to be right, and those are exercised directly.
#[cfg(not(target_arch = "wasm32"))]
pub fn run_bounded<F>(body: String, deadline: Duration, max: usize, work: F) -> String
where
    F: FnOnce(String) -> String + Send + 'static,
{
    match run_bounded_with(body, deadline, max, work) {
        Ok(json) => json,
        // The refusal, already in the envelope every caller can read.
        Err(refusal) => refusal,
    }
}

/// [`run_bounded`], for work whose answer is not already JSON text.
///
/// The policy is the same — one slot, one deadline, the three answers — and the
/// refusal is still the compile-shaped JSON `run_bounded` returns. A caller with
/// an answer of its own (`/build`'s `BuildResult`) can then keep that shape when
/// it reports the refusal; before this, the only bounded thing was a service
/// that answered `String`, so a service that lays a document out under a
/// different envelope went round the policy entirely.
///
/// `Ok` is the work's own answer, given before the deadline. `Err` is the JSON a
/// refusal is written in: busy, panicked, or abandoned.
#[cfg(not(target_arch = "wasm32"))]
pub fn run_bounded_with<T, F>(
    body: String,
    deadline: Duration,
    max: usize,
    work: F,
) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(String) -> T + Send + 'static,
{
    use std::sync::atomic::Ordering;
    let taken = IN_FLIGHT.fetch_add(1, Ordering::SeqCst);
    if taken >= max {
        IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
        // The count, not just the word. "The server is busy" with no number is
        // unfalsifiable to whoever reads it — one genuinely slow sefer and eight
        // abandoned runaways produce the same sentence, and only one of them
        // means "wait a moment". Since an abandoned compile keeps its slot until
        // it truly ends, this number is also the only visible trace that any were
        // abandoned at all.
        return Err(crate::services::error_json(&format!(
            "השרת עסוק — {taken}/{max} הידורים באוויר, ובהם הידורים שננטשו וממשיכים ברקע; \
             נסו שוב בעוד רגע · the server is busy — {taken}/{max} compiles in flight, \
             including any that were abandoned and are still finishing; try again in a moment",
        )));
    }

    let (tx, rx) = std::sync::mpsc::sync_channel::<T>(1);
    std::thread::spawn(move || {
        // **The slot is released by a guard, not by the line after the work.**
        //
        // It was the line after: `IN_FLIGHT.fetch_sub` at the end of the thread.
        // A compile that *panics* never reaches it, so the slot stayed charged
        // forever — the cap is small (the pool size), so a handful of panicking
        // documents would have left the writer with "the server is busy,
        // {max}/{max} compiles in flight" on every later keystroke, with nothing
        // running and no way to clear it short of a restart. A guard runs on
        // unwind too, which is the only difference that matters here.
        let slot = Slot;
        let out = work(body);
        // The buffer of one means this send succeeds even after the waiter has
        // given up, so the slot is released exactly when the work truly ends.
        let _ = tx.send(out);
        drop(slot);
    });

    match rx.recv_timeout(deadline) {
        Ok(answer) => Ok(answer),
        // **A panic is not a timeout**, and the sender is what tells them apart:
        // a detached compile that overran leaves its `tx` alive and the wait
        // times out, while a compile that panicked drops `tx` on the way out and
        // the receiver is *disconnected* — immediately, however long the deadline
        // was. Reporting the second as the first said "the compile ran longer
        // than thirty seconds and was abandoned" about a document that failed in
        // two milliseconds, which is a sentence no investigation can start from.
        //
        // The document is not lost either way — the sources are the client's —
        // so what a writer needs is: it was us, here is what to send.
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => Err(crate::services::error_json(
            "ההידור נכשל בשל תקלה פנימית ולא בגלל המסמך — שמרו את הקובץ ופתחו תקלה,              וצרפו את המסמך אם אפשר · the compile failed with an internal error rather              than because of the document — save the file and open an issue, attaching              the document if you can",
        )),
        // *Abandoned*, not stopped. Typst offers no interruption, so the compute
        // is still running on the detached thread above, still holding one of
        // `max` slots and still burning a core until it finishes on its own. The
        // doc comment on `compile_with_deadline` has always said so; the sentence
        // the writer read said "was stopped", which is the opposite, and it is
        // the reason a later refusal naming the slot count would otherwise look
        // like a lie.
        Err(_) => Err(crate::services::error_json(&format!(
            "ההידור ארך יותר מ־{secs} שניות ולכן ננטש — הוא ימשיך ברקע עד שיסתיים, \
             ותופס מקום אחד מ־{max} עד אז. לולאה או חזרה עם מספר גדול מאוד עלולה לגרום \
             לכך; בדקו את הגבולות של #עבור/#כלעוד · the compile ran longer than {secs}s \
             and was abandoned — it will finish in the background and holds one of {max} \
             slots until it does. A loop or repetition with a very large count can cause \
             this; check any #for/#while bounds",
            secs = deadline.as_secs().max(1)
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::{Method, Reach, Reply};

    fn slow(_: &str) -> Reply {
        std::thread::sleep(Duration::from_millis(250));
        Reply::ok(serde_json::json!({ "slow": true }))
    }

    fn quick(_: &str) -> Reply {
        Reply::ok(serde_json::json!({ "quick": true }))
    }

    static LAYOUT: Service = Service {
        name: "test-layout",
        method: Method::Post,
        path: "/test-layout",
        cost: Cost::Layout,
        reach: Reach::All,
        call: slow,
    };

    static QUICK: Service = Service {
        name: "test-quick",
        method: Method::Post,
        path: "/test-quick",
        cost: Cost::Quick,
        reach: Reach::All,
        call: quick,
    };

    #[test]
    fn dispatch_gives_a_layout_the_deadline_and_lets_quick_through() {
        let out = dispatch(&LAYOUT, String::new(), Some(Duration::from_millis(20)));
        assert!(out.contains("was abandoned"), "{out}");
        let out = dispatch(&QUICK, String::new(), Some(Duration::from_millis(20)));
        assert!(out.contains("\"quick\":true"), "{out}");
    }
}
