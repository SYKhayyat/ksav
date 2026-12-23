//! The engine's lexer (`ksav-lex`) as a small synchronous WebAssembly module.
//!
//! The editor loads this at startup and calls it on the main thread, so a
//! synchronous caller (`plainText`, `deferred.scan`, ...) gets the engine's own
//! markup facts without a round trip. No wasm-bindgen: the interface is a few
//! C-ABI exports and the module has no imports.
//!
//! - `ksav_alloc(len) -> ptr`: memory for the UTF-8 input text.
//! - `ksav_scan(ptr, len) -> out_len` (`-1` on invalid UTF-8): scans the text
//!   into the static result buffer and answers its byte length.
//! - `ksav_result_ptr() -> ptr`: the result buffer, valid until the next scan.
//! - `ksav_free(ptr, len)`: release the input buffer `ksav_alloc` returned.
//! - `ksav_lex_abi() -> u32`: the ABI version (1).
//!
//! # Why binary and not the engine's JSON
//!
//! The engine's `scan` service answers JSON because it crosses a process and a
//! browser worker. Measured on the 634 KB sefer fixture, building that
//! `serde_json::Value` tree cost 527 ms of 552 ms native, and the 6 MB string
//! cost another 770 ms to `JSON.parse` in JS. The lexer itself is 25 ms. So
//! this module answers the same facts in a compact little-endian binary layout
//! that the loader reads straight into the `ScanWire` object; the extra exports
//! above are the whole interface.
//!
//! # The result layout (ABI 1)
//!
//! Every number is a little-endian `u32`; every string is a `u32` byte length
//! followed by that many UTF-8 bytes; every boolean is one byte, 0 or 1.
//!
//! 1. `text_length` (u32)
//! 2. `delims`: count, then per entry: `pos`, `ch` (one byte), `opener`,
//!    `structural`, name
//! 3. `comments`: count, then per range: `from`, `to`, `unterminated`
//! 4. `strictComments`: same
//! 5. `raws`: same
//! 6. `strings`: same
//! 7. `contentGroups`: same
//! 8. `closes`: count, then per pair: `open`, `close`
//! 9. `heads`: count, then per head: `from`, `nameFrom`, `nameTo`, `hash`,
//!    `ctx` (one byte: 0 content, 1 code)
//! 10. `frames`: count, then per frame: `open`, `close`, `ctx`, name
//!
//! The offsets and the merge of openers/closers are `ksav-lex::scan_parts`'s,
//! exactly the ones `ksav-lex::scan_text` serializes for the engine.

use std::ptr::addr_of_mut;

/// The last answer, owned here between calls. WebAssembly is single-threaded
/// (no shared memory, no threads), so a plain static is safe; it is touched
/// only by `ksav_scan` and read through `ksav_result_ptr` before the next call.
static mut RESULT: Vec<u8> = Vec::new();

#[allow(static_mut_refs)]
fn result() -> &'static mut Vec<u8> {
    // SAFETY: the module is single-threaded; JS calls are synchronous and
    // never re-enter the module while a reference is held.
    unsafe { &mut *addr_of_mut!(RESULT) }
}

fn put_u32(out: &mut Vec<u8>, value: usize) {
    out.extend_from_slice(&(value as u32).to_le_bytes());
}

fn put_bool(out: &mut Vec<u8>, value: bool) {
    out.push(u8::from(value));
}

fn put_str(out: &mut Vec<u8>, value: &str) {
    put_u32(out, value.len());
    out.extend_from_slice(value.as_bytes());
}

fn put_ctx(out: &mut Vec<u8>, ctx: ksav_lex::Context) {
    out.push(match ctx {
        ksav_lex::Context::Content => 0,
        ksav_lex::Context::Code => 1,
    });
}

fn encode(text: &str) -> Vec<u8> {
    let parts = ksav_lex::scan_parts(text);
    let strict = &parts.strict;
    let recovery = parts.recovery();
    let merged = parts.merged_delims();

    let mut out = Vec::with_capacity(256 + text.len() / 2);
    put_u32(&mut out, parts.text_length);

    put_u32(&mut out, merged.len());
    for delimiter in merged {
        put_u32(&mut out, delimiter.pos);
        out.push(delimiter.ch);
        put_bool(&mut out, delimiter.opener);
        put_bool(&mut out, delimiter.structural);
        put_str(&mut out, &delimiter.name);
    }

    let mut ranges = |items: &[ksav_lex::Range]| {
        put_u32(&mut out, items.len());
        for range in items {
            put_u32(&mut out, range.from);
            put_u32(&mut out, range.to);
            put_bool(&mut out, range.unterminated);
        }
    };
    ranges(&recovery.comments);
    ranges(&strict.comments);
    ranges(&strict.raws);
    ranges(&strict.strings);
    ranges(&strict.content_groups);

    put_u32(&mut out, strict.closes.len());
    for &(open, close) in &strict.closes {
        put_u32(&mut out, open);
        put_u32(&mut out, close);
    }

    put_u32(&mut out, strict.heads.len());
    for head in &strict.heads {
        put_u32(&mut out, head.from);
        put_u32(&mut out, head.name_from);
        put_u32(&mut out, head.name_to);
        put_bool(&mut out, head.hash);
        put_ctx(&mut out, head.ctx);
    }

    put_u32(&mut out, strict.frames.len());
    for frame in &strict.frames {
        put_u32(&mut out, frame.open);
        put_u32(&mut out, frame.close);
        put_ctx(&mut out, frame.ctx);
        put_str(&mut out, &frame.name);
    }

    out
}

/// Allocate `len` bytes for the caller to write the input text into.
///
/// A zero-length request still returns a unique non-null pointer, so the JS
/// side never has to special-case the empty document.
#[no_mangle]
pub extern "C" fn ksav_alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    ptr
}

/// Release a buffer returned by [`ksav_alloc`].
///
/// # Safety
///
/// `ptr`/`len` must be a pair returned by `ksav_alloc`, released once.
#[no_mangle]
pub unsafe extern "C" fn ksav_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
    }
}

/// Scan UTF-8 text at `ptr`/`len` and answer the result buffer's byte length.
///
/// Returns `-1` when the bytes are not UTF-8. The text itself stays owned by
/// the caller; the answer lives in the module until the next call.
///
/// # Safety
///
/// `ptr` must point to `len` readable bytes (or `len` may be 0).
#[no_mangle]
pub unsafe extern "C" fn ksav_scan(ptr: *const u8, len: usize) -> i32 {
    let bytes: &[u8] = if len == 0 {
        &[]
    } else if ptr.is_null() {
        return -1;
    } else {
        std::slice::from_raw_parts(ptr, len)
    };
    let Ok(text) = std::str::from_utf8(bytes) else {
        return -1;
    };
    let answer = encode(text);
    let out = result();
    *out = answer;
    i32::try_from(out.len()).unwrap_or(i32::MAX)
}

/// Where the last answer's bytes start. Valid until the next `ksav_scan`.
#[no_mangle]
pub extern "C" fn ksav_result_ptr() -> *const u8 {
    result().as_ptr()
}

/// The module's ABI version, so the loader can refuse a stale artifact.
#[no_mangle]
pub extern "C" fn ksav_lex_abi() -> u32 {
    1
}
