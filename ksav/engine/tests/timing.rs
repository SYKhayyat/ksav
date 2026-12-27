//! Wall-clock and scaling measurements, in a binary of their own.
//!
//! These tests compare timings or hold a seconds-level ceiling, so another
//! test compiling beside them in the same process is noise they cannot tell
//! from the regression they were written for. `compile_curve` measured a page
//! costing 1.94x more at 260 pages than at 60 on the Windows CI runner while
//! 1,293 other tests ran in the same binary (`main`); the curve was flat and
//! the machine was busy.
//!
//! Cargo runs test binaries one after another, so nothing here shares a
//! process with `main`. Inside this binary every measurement takes
//! [`timing_lock`] first, so the measurements do not run beside each other
//! either.

mod common;

static TIMING_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Serialise the measurements in this binary: one at a time, on a quiet
/// process, so a reading is the work's cost and not the neighbours'.
pub fn timing_lock() -> std::sync::MutexGuard<'static, ()> {
    TIMING_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

mod compile_curve;
mod edit_service_cost;
mod robust_brackets_scale;
mod robust_format_scale;
mod robust_heading_scale;
mod robust_linked_scale;
mod robust_noteflow_scale;
