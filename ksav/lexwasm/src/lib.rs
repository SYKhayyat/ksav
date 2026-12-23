//! The engine's lexer (`ksav-lex`) as a small synchronous WebAssembly module.
//!
//! The editor loads this at startup and calls it on the main thread, so a
//! synchronous caller (`plainText`, `deferred.scan`, `scan`, ...) gets the
//! engine's own markup facts without a round trip. No wasm-bindgen: the
//! interface is a few C-ABI exports and the module has no imports.
//!
//! - `ksav_reserve(len) -> ptr`: room for `len` bytes of UTF-8 input text; the
//!   caller encodes straight into the module's own input buffer.
//! - `ksav_scan(len) -> out_len` (`-1` on invalid UTF-8): scans the first `len`
//!   bytes of that buffer into the static result buffer and answers its byte
//!   length.
//! - `ksav_result_ptr() -> ptr`: the result buffer, valid until the next scan.
//! - `ksav_lex_abi() -> u32`: the ABI version (3).
//!
//! # Why binary and not the engine's JSON
//!
//! The engine's `scan` service answers JSON because it crosses a process and a
//! browser worker. Measured on the 634 KB sefer fixture, building that
//! `serde_json::Value` tree cost 527 ms of 552 ms native, and the 6 MB string
//! cost another 770 ms to `JSON.parse` in JS. The lexer itself is 25 ms. So
//! this module answers the same facts as aligned little-endian `u32` words the
//! editor reads through typed-array views straight into the `Scan` it was going
//! to build anyway (§431: the first ABI was a variable-length byte stream the
//! loader decoded into version-1 wire objects, validated, and copied again;
//! that bridge cost more than the lexer did).
//!
//! # The result layout (ABI 3)
//!
//! The result buffer is a `u32` array, so every section is 4-byte aligned and
//! the reader takes a typed-array view over it instead of decoding field by
//! field. All offsets in the header are **word** offsets from the buffer start.
//!
//! ## Header (24 words)
//!
//! | word | meaning |
//! |---|---|
//! | 0 | `text_length` (UTF-16 units) |
//! | 1, 2 | frame count, word offset |
//! | 3, 4 | closer count, word offset |
//! | 5, 6 | recovery-comment count, word offset |
//! | 7, 8 | strict-comment count, word offset |
//! | 9, 10 | raw count, word offset |
//! | 11, 12 | string count, word offset |
//! | 13, 14 | content-group count, word offset |
//! | 15, 16 | close-pair count, word offset |
//! | 17, 18 | head count, word offset |
//! | 19 | unique name count |
//! | 20 | word offset of the `name_count + 1` byte offsets into the name blob |
//! | 21 | name blob byte length |
//! | 22 | word offset of the name blob (UTF-8, padded to whole words) |
//! | 23 | lexer passes taken (1 balanced, 2 when the recovery pass ran) |
//!
//! ## Sections
//!
//! - **frames**: stride 4 — `open`, `close`, `name` (an index into the name
//!   table), `flags` (bit 0: code context; 0 is content).
//! - **closers**: stride 1 — `position * 2 + (structural ? 1 : 0)`, from the
//!   recovery pass, ascending. The opener half of a delimiter list is the
//!   bracket frames themselves; the editor rebuilds `Delimiter[]` from both
//!   lazily, exactly as it did from the TypeScript lexer's packed closers
//!   (`ksav/app/src/delimits.ts`).
//! - **ranges** (comments, strictComments, raws, strings, contentGroups):
//!   stride 2 — `from`, `to`; bit 31 of `to` marks an unterminated comment/raw.
//! - **closes**: stride 2 — `open`, `close`.
//! - **heads**: stride 4 — `from`, `nameFrom`, `nameTo`, `flags` (bit 0: hash,
//!   bit 1: code context).
//! - **name offsets**: `name_count + 1` words, UTF-8 byte offsets into the
//!   blob, the last equal to the blob length.
//! - **name blob**: the unique names, UTF-8, padded with zero bytes to a whole
//!   number of words.
//!
//! Every offset is already a UTF-16 offset, and the merge of openers and
//! closers is `ksav-lex::scan_parts`'s, exactly the facts
//! `ksav-lex::scan_text` serializes for the engine.

use std::collections::HashMap;
use std::ptr::addr_of_mut;

/// Bit 31 of a range's `to` word: the comment or raw block never terminated.
const UNTERMINATED: u32 = 0x8000_0000;

/// The fixed header's length in words; the layout is documented above.
const HEADER_WORDS: usize = 24;

const TEXT_LENGTH: usize = 0;
const FRAME_COUNT: usize = 1;
const FRAME_OFFSET: usize = 2;
const CLOSER_COUNT: usize = 3;
const CLOSER_OFFSET: usize = 4;
const COMMENT_COUNT: usize = 5;
const COMMENT_OFFSET: usize = 6;
const STRICT_COMMENT_COUNT: usize = 7;
const STRICT_COMMENT_OFFSET: usize = 8;
const RAW_COUNT: usize = 9;
const RAW_OFFSET: usize = 10;
const STRING_COUNT: usize = 11;
const STRING_OFFSET: usize = 12;
const GROUP_COUNT: usize = 13;
const GROUP_OFFSET: usize = 14;
const CLOSE_COUNT: usize = 15;
const CLOSE_OFFSET: usize = 16;
const HEAD_COUNT: usize = 17;
const HEAD_OFFSET: usize = 18;
const NAME_COUNT: usize = 19;
const NAME_OFFSET_OFFSET: usize = 20;
const NAME_BLOB_LENGTH: usize = 21;
const NAME_BLOB_OFFSET: usize = 22;
const PASSES: usize = 23;

/// The last answer, owned here between calls. WebAssembly is single-threaded
/// (no shared memory, no threads), so a plain static is safe; it is touched
/// only by `ksav_scan` and read through `ksav_result_ptr` before the next call.
static mut RESULT: Vec<u32> = Vec::new();

/// Input text, kept between calls so the editor can encode straight into the
/// module instead of allocating and copying a buffer per scan (#443).
static mut INPUT: Vec<u8> = Vec::new();

#[allow(static_mut_refs)]
fn result() -> &'static mut Vec<u32> {
    // SAFETY: the module is single-threaded; JS calls are synchronous and
    // never re-enter the module while a reference is held.
    unsafe { &mut *addr_of_mut!(RESULT) }
}

#[allow(static_mut_refs)]
fn input() -> &'static mut Vec<u8> {
    // SAFETY: as `result`.
    unsafe { &mut *addr_of_mut!(INPUT) }
}

/// The word offset of the next word to be pushed.
fn word_offset(words: &[u32]) -> u32 {
    words.len() as u32
}

/// Unique names, interned so a frame's name costs one table word and one
/// `TextDecoder` call per distinct command instead of one per frame.
struct Names<'a> {
    small: Vec<(&'a str, u32)>,
    large: Option<HashMap<&'a str, u32>>,
    offsets: Vec<u32>,
    blob: Vec<u8>,
}

impl<'a> Names<'a> {
    fn new() -> Self {
        Names {
            small: Vec::new(),
            large: None,
            offsets: Vec::new(),
            blob: Vec::new(),
        }
    }

    fn index(&mut self, name: &'a str) -> u32 {
        if let Some(map) = &self.large {
            if let Some(&index) = map.get(name) {
                return index;
            }
        } else {
            for &(held, index) in &self.small {
                if held == name {
                    return index;
                }
            }
        }
        let index = self.offsets.len() as u32;
        self.offsets.push(self.blob.len() as u32);
        self.blob.extend_from_slice(name.as_bytes());
        match &mut self.large {
            Some(map) => {
                map.insert(name, index);
            }
            None => {
                self.small.push((name, index));
                if self.small.len() > 32 {
                    let mut map = HashMap::with_capacity(64);
                    for (held, at) in self.small.drain(..) {
                        map.insert(held, at);
                    }
                    self.large = Some(map);
                }
            }
        }
        index
    }

    /// The count, the offsets plus the sentinel, and the blob.
    fn finish(mut self) -> (u32, Vec<u32>, Vec<u8>) {
        let count = self.offsets.len() as u32;
        self.offsets.push(self.blob.len() as u32);
        (count, self.offsets, self.blob)
    }
}

fn push_ranges(words: &mut Vec<u32>, items: &[ksav_lex::Range]) -> (u32, u32) {
    let offset = word_offset(words);
    for range in items {
        words.push(range.from as u32);
        let to = range.to as u32 | if range.unterminated { UNTERMINATED } else { 0 };
        words.push(to);
    }
    (items.len() as u32, offset)
}

fn encode(text: &str, words: &mut Vec<u32>) {
    let parts = ksav_lex::scan_parts(text);
    let strict = &parts.strict;
    let recovery = parts.recovery();
    let text_length = parts.text_length;

    words.clear();
    words.resize(HEADER_WORDS, 0);
    words[TEXT_LENGTH] = text_length as u32;
    words[PASSES] = 1 + u32::from(parts.recovery.is_some());

    let mut names = Names::new();

    words[FRAME_COUNT] = strict.frames.len() as u32;
    words[FRAME_OFFSET] = word_offset(words);
    for frame in &strict.frames {
        words.push(frame.open as u32);
        words.push(frame.close as u32);
        words.push(names.index(&frame.name));
        let ctx = u32::from(matches!(frame.ctx, ksav_lex::Context::Code));
        words.push(ctx);
    }

    // The closer half of the merged delimiter list (#384): from the recovery
    // pass, packed the way `delimits.ts` reads closers. The opener half is the
    // bracket frames above, so no delimiter records are emitted at all.
    words[CLOSER_OFFSET] = word_offset(words);
    let mut closer_count = 0u32;
    for delimiter in &recovery.delims {
        if !delimiter.opener {
            words.push((delimiter.pos as u32) * 2 + u32::from(delimiter.structural));
            closer_count += 1;
        }
    }
    words[CLOSER_COUNT] = closer_count;

    let (count, offset) = push_ranges(words, &recovery.comments);
    words[COMMENT_COUNT] = count;
    words[COMMENT_OFFSET] = offset;

    let (count, offset) = push_ranges(words, &strict.comments);
    words[STRICT_COMMENT_COUNT] = count;
    words[STRICT_COMMENT_OFFSET] = offset;

    let (count, offset) = push_ranges(words, &strict.raws);
    words[RAW_COUNT] = count;
    words[RAW_OFFSET] = offset;

    let (count, offset) = push_ranges(words, &strict.strings);
    words[STRING_COUNT] = count;
    words[STRING_OFFSET] = offset;

    let (count, offset) = push_ranges(words, &strict.content_groups);
    words[GROUP_COUNT] = count;
    words[GROUP_OFFSET] = offset;

    words[CLOSE_COUNT] = strict.closes.len() as u32;
    words[CLOSE_OFFSET] = word_offset(words);
    for &(open, close) in &strict.closes {
        words.push(open as u32);
        words.push(close as u32);
    }

    words[HEAD_COUNT] = strict.heads.len() as u32;
    words[HEAD_OFFSET] = word_offset(words);
    for head in &strict.heads {
        words.push(head.from as u32);
        words.push(head.name_from as u32);
        words.push(head.name_to as u32);
        let mut flags = u32::from(head.hash);
        if matches!(head.ctx, ksav_lex::Context::Code) {
            flags |= 2;
        }
        words.push(flags);
    }

    let (name_count, name_offsets, blob) = names.finish();
    words[NAME_COUNT] = name_count;
    words[NAME_OFFSET_OFFSET] = word_offset(words);
    words.extend_from_slice(&name_offsets);
    words[NAME_BLOB_LENGTH] = blob.len() as u32;
    words[NAME_BLOB_OFFSET] = word_offset(words);
    let mut at = 0;
    while at < blob.len() {
        let mut word = [0u8; 4];
        let take = (blob.len() - at).min(4);
        word[..take].copy_from_slice(&blob[at..at + take]);
        words.push(u32::from_le_bytes(word));
        at += 4;
    }
}

/// Reserve room for `len` bytes of UTF-8 input text and answer where to write
/// them. The buffer lives in the module until the next call; `ksav_scan` reads
/// the first `len` bytes of it.
///
/// A zero-length request still returns a unique non-null pointer, so the JS
/// side never has to special-case the empty document.
#[no_mangle]
pub extern "C" fn ksav_reserve(len: usize) -> *mut u8 {
    let buffer = input();
    buffer.reserve(len.max(1));
    buffer.as_mut_ptr()
}

/// Scan the first `len` bytes of the reserved input buffer and answer the
/// result buffer's byte length.
///
/// Returns `-1` when the bytes are not UTF-8, when `len` exceeds the reserved
/// input, or when the answer would not fit a 32-bit length. The answer lives in
/// the module until the next call.
///
/// # Safety
///
/// The first `len` bytes of the input buffer must have been written by the
/// caller after a `ksav_reserve` of at least `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn ksav_scan(len: usize) -> i32 {
    let buffer = input();
    if len > buffer.capacity() {
        return -1;
    }
    let bytes: &[u8] = if len == 0 {
        &[]
    } else {
        std::slice::from_raw_parts(buffer.as_ptr(), len)
    };
    let Ok(text) = std::str::from_utf8(bytes) else {
        return -1;
    };
    let out = result();
    encode(text, out);
    match i32::try_from(out.len().saturating_mul(4)) {
        Ok(length) => length,
        Err(_) => -1,
    }
}

/// Where the last answer's words start. Valid until the next `ksav_scan`.
#[no_mangle]
pub extern "C" fn ksav_result_ptr() -> *const u8 {
    result().as_ptr() as *const u8
}

/// The module's ABI version, so the loader can refuse a stale artifact.
#[no_mangle]
pub extern "C" fn ksav_lex_abi() -> u32 {
    3
}
