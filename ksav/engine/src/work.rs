//! Counted work for the edit-service scaling tests.
//!
//! The services that answer one row per item — `listedit at`, `tableedit at`,
//! `marks`, the deferred-note export and `linked base-order` — were quadratic
//! in the document: each row rebuilt the argument splitter's ignored-range and
//! closer maps or walked the whole prefix converting a byte offset to UTF-16.
//! `tests/edit_service_cost.rs` used to compare wall-clock times of two input
//! sizes, which is noise at millisecond scale on a shared runner.
//!
//! This counts the work instead: the bytes walked converting an offset, the
//! bytes mapped building a splitter, the bytes the export reads to tell
//! whether it stands at a line start. Linear work grows four times for four
//! times the input; quadratic work grows about sixteen times. A count is the
//! same on an idle machine and a busy one.
//!
//! Counting is off until a test turns it on, so the production paths pay one
//! relaxed load and a branch per operation, not an atomic write.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

static ENABLED: AtomicBool = AtomicBool::new(false);
static OFFSET_BYTES: AtomicU64 = AtomicU64::new(0);
static SPLITTERS: AtomicU64 = AtomicU64::new(0);
static SPLITTER_BYTES: AtomicU64 = AtomicU64::new(0);
static LINE_BYTES: AtomicU64 = AtomicU64::new(0);

/// What the counted services paid, in bytes and calls rather than in seconds.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Work {
    /// Bytes walked converting byte offsets to UTF-16 offsets: the prefix each
    /// `byte_to_utf16` call scans, plus the one pass `Utf16Table::new` makes
    /// and the short windows `Utf16Table::at` walks.
    pub offset_bytes: u64,
    /// Argument splitters built.
    pub splitters: u64,
    /// Bytes of document text the built splitters mapped: each
    /// `ArgSplitter::new` maps the whole text it is given.
    pub splitter_bytes: u64,
    /// Bytes the export read to tell whether it stood at a line start.
    pub line_bytes: u64,
}

/// Turn counting on for the rest of the process.
pub fn count() {
    ENABLED.store(true, Ordering::Relaxed);
}

/// Zero the counters so the next [`taken`] reads only what follows.
pub fn reset() {
    OFFSET_BYTES.store(0, Ordering::Relaxed);
    SPLITTERS.store(0, Ordering::Relaxed);
    SPLITTER_BYTES.store(0, Ordering::Relaxed);
    LINE_BYTES.store(0, Ordering::Relaxed);
}

/// The work counted since the last [`reset`].
pub fn taken() -> Work {
    Work {
        offset_bytes: OFFSET_BYTES.load(Ordering::Relaxed),
        splitters: SPLITTERS.load(Ordering::Relaxed),
        splitter_bytes: SPLITTER_BYTES.load(Ordering::Relaxed),
        line_bytes: LINE_BYTES.load(Ordering::Relaxed),
    }
}

/// Bytes walked converting one byte offset to a UTF-16 offset.
#[inline]
pub(crate) fn add_offset_bytes(bytes: usize) {
    if ENABLED.load(Ordering::Relaxed) {
        OFFSET_BYTES.fetch_add(bytes as u64, Ordering::Relaxed);
    }
}

/// One argument splitter built over a text of `bytes` bytes.
#[inline]
pub(crate) fn add_splitter(bytes: usize) {
    if ENABLED.load(Ordering::Relaxed) {
        SPLITTERS.fetch_add(1, Ordering::Relaxed);
        SPLITTER_BYTES.fetch_add(bytes as u64, Ordering::Relaxed);
    }
}

/// Bytes the export read answering a line-start question.
#[inline]
pub(crate) fn add_line_bytes(bytes: usize) {
    if ENABLED.load(Ordering::Relaxed) {
        LINE_BYTES.fetch_add(bytes as u64, Ordering::Relaxed);
    }
}
