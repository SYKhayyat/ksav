//! Environment-mutating integration tests, kept out of the main test binary.
//!
//! These files set process-wide variables (`KSAV_COMPILE_TIMEOUT_MS`,
//! `KSAV_POOL_THREADS`, `KSAV_SVG_THREADS`, `KSAV_TEX_HOME`, `GIRSA_POST_HOME`).
//! Rust runs the tests in one binary on threads of one process, so a variable
//! set by one test is visible to every test running beside it. Each test here
//! takes `env_lock()` first; Cargo runs this binary after the main one, so the
//! environment is clean when it starts.

mod common;

static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Serialise the env-mutating tests in this binary.
pub fn env_lock() -> std::sync::MutexGuard<'static, ()> {
    ENV_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

mod build_deadline;
mod from_girsa;
mod http_boundary;
mod oversized_body;
mod pagesvg_knob;
mod pairing;
mod texinstall;
