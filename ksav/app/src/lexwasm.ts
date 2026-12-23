// The in-editor wasm lexer: the engine's own `ksav-lex` crate compiled to a
// small synchronous WebAssembly module, loaded once at startup on the main
// thread.
//
// The engine's `scan` service is async, and synchronous readers (`plainText`,
// `deferred.scan`, `scan`, ...) cannot await it. This module closes that gap
// with the *same* Rust lexer rather than a second implementation: the engine's
// `scan` service and this module both call `ksav_lex::scan_parts`, so the
// passes, UTF-16 conversion and the #384 opener/closer split are one source.
//
// The interface is a few C-ABI exports — no wasm-bindgen, no imports, no JS
// glue to ship:
//
//   ksav_reserve(len) -> ptr        room for the UTF-8 input text
//   ksav_scan(len) -> out_len       scan the first len bytes of that buffer
//   ksav_result_ptr() -> ptr        the last answer's bytes
//   ksav_lex_abi() -> 3             refuse a stale artifact
//
// The answer is the aligned word layout documented in `ksav/lexwasm/src/lib.rs`
// (not the engine's JSON: on the 634 KB sefer the engine's JSON tree cost 527 ms
// to build and 770 ms to parse, while the lexer is 25 ms). `readLexWasm` takes
// typed-array views over the module's own memory and hands them to a reader,
// which builds the scan's facts straight out of them — no intermediate wire
// objects and no second validating/copying pass (#443).
//
// Nothing here runs at import: a build without the artifact stays on the
// TypeScript scanner until `loadLexWasm()` succeeds (or a test installs bytes).

interface LexExports {
  memory: WebAssembly.Memory;
  ksav_reserve(len: number): number;
  ksav_scan(len: number): number;
  ksav_result_ptr(): number;
  ksav_lex_abi(): number;
}

/**
 * The lexer's answer as one word view over the module's memory (ABI 3).
 *
 * `words` is the whole result buffer: the 23-word header followed by every
 * section, all offsets in words (`LEX_HEADER`). The view is valid only inside
 * the `readLexWasm` callback: the next scan rewrites the result buffer. A
 * reader that keeps a fact copies it out there.
 *
 * Section shapes are documented in `ksav/lexwasm/src/lib.rs`; in short:
 * frames stride 4 (`open, close, name, flags`), closers stride 1
 * (`pos * 2 + structural`), ranges stride 2 (`from`, `to` with bit 31 marking
 * an unterminated comment/raw), closes stride 2 (`open, close`), heads stride 4
 * (`from, nameFrom, nameTo, flags`), names as byte offsets into a UTF-8 blob.
 */
export interface LexImage {
  words: Int32Array;
}

/** The header word indices of the ABI-3 result layout (`ksav/lexwasm/src/lib.rs`). */
export const LEX_HEADER = {
  textLength: 0,
  frameCount: 1,
  frameOffset: 2,
  closerCount: 3,
  closerOffset: 4,
  commentCount: 5,
  commentOffset: 6,
  strictCommentCount: 7,
  strictCommentOffset: 8,
  rawCount: 9,
  rawOffset: 10,
  stringCount: 11,
  stringOffset: 12,
  groupCount: 13,
  groupOffset: 14,
  closeCount: 15,
  closeOffset: 16,
  headCount: 17,
  headOffset: 18,
  nameCount: 19,
  nameOffsetOffset: 20,
  nameBlobLength: 21,
  nameBlobOffset: 22,
} as const;

/** The fixed header's length in words. */
export const LEX_HEADER_WORDS = 23;

let installed: LexExports | null = null;
let calls = 0;
let failures = 0;
let lastError: string | null = null;

const encoder = new TextEncoder();

// The module's input buffer, cached between calls: a view into wasm memory
// stays valid until the memory grows, and `ksav_reserve` does not move it once
// the capacity is there.
let inputPtr = 0;
let inputCapacity = 0;
let inputView: Uint8Array | null = null;

function exportsOf(instance: WebAssembly.Instance): LexExports {
  const ex = instance.exports as unknown as Partial<LexExports>;
  if (typeof ex.ksav_reserve !== "function" || typeof ex.ksav_scan !== "function" ||
      typeof ex.ksav_result_ptr !== "function" ||
      !(ex.memory instanceof WebAssembly.Memory)) {
    throw new Error("lexwasm: the module does not export the ksav_lex ABI");
  }
  if (ex.ksav_lex_abi?.() !== 3) throw new Error("lexwasm: unexpected lexer ABI version");
  return ex as LexExports;
}

/** Install a compiled module or instance, synchronously. */
export function installLexWasm(source: BufferSource | WebAssembly.Module | WebAssembly.Instance): void {
  const instance = source instanceof WebAssembly.Instance
    ? source
    : new WebAssembly.Instance(
        source instanceof WebAssembly.Module ? source : new WebAssembly.Module(source),
        {},
      );
  installed = exportsOf(instance);
  inputPtr = 0;
  inputCapacity = 0;
  inputView = null;
  lastError = null;
}

/** Whether the wasm lexer is installed and will be used by `readLexWasm`. */
export function lexWasmReady(): boolean {
  return installed !== null;
}

/** Scans actually answered by the wasm lexer since the last reset. */
export function lexWasmCalls(): number {
  return calls;
}

/** Calls that fell back to the TypeScript scanner because the module failed. */
export function lexWasmFailures(): number {
  return failures;
}

/** The last load or call error, for a diagnostic; null after success. */
export function lexWasmError(): string | null {
  return lastError;
}

export function resetLexWasmCounters(): void {
  calls = 0;
  failures = 0;
}

/**
 * Scan `text` through the module and hand the answer's typed-array views to
 * `read`. Null when the module is not installed or failed (the caller then
 * scans in TypeScript); the failure is counted and recorded.
 */
export function readLexWasm<T>(text: string, read: (image: LexImage) => T): T | null {
  const ex = installed;
  if (!ex) return null;
  try {
    // Encode straight into the module's input buffer: a UTF-16 unit takes at
    // most three UTF-8 bytes, so `3 * length` always fits.
    let capacity = text.length * 3 + 4;
    let view: Uint8Array;
    if (inputView !== null && inputCapacity >= capacity) {
      view = inputView.buffer === ex.memory.buffer
        ? inputView
        : (inputView = new Uint8Array(ex.memory.buffer, inputPtr, inputCapacity));
    } else {
      capacity = Math.max(capacity, 4096);
      inputPtr = ex.ksav_reserve(capacity);
      if (!inputPtr) throw new Error("lexwasm: reservation failed");
      inputCapacity = capacity;
      view = inputView = new Uint8Array(ex.memory.buffer, inputPtr, capacity);
    }
    let encoded = encoder.encodeInto(text, view);
    if (encoded.read < text.length) {
      capacity = capacity * 2 + 64;
      inputPtr = ex.ksav_reserve(capacity);
      inputCapacity = capacity;
      view = inputView = new Uint8Array(ex.memory.buffer, inputPtr, capacity);
      encoded = encoder.encodeInto(text, view);
      if (encoded.read < text.length) throw new Error("lexwasm: input did not fit");
    }
    const length = ex.ksav_scan(encoded.written);
    if (length < 0) throw new Error("lexwasm: scan refused the input");
    const base = ex.ksav_result_ptr();
    const buffer = ex.memory.buffer;
    if ((base & 3) !== 0 || (length & 3) !== 0 || base + length > buffer.byteLength) {
      throw new Error("lexwasm: answer outside module memory");
    }
    const words = new Int32Array(buffer, base, length >> 2);
    if (words.length < LEX_HEADER_WORDS) throw new Error("lexwasm: answer shorter than its header");
    const image: LexImage = { words };
    const answer = read(image);
    calls++;
    return answer;
  } catch (err) {
    failures++;
    lastError = err instanceof Error ? err.message : String(err);
    return null;
  }
}

/** The URL the dev server and a bundled app serve the module at. */
export function defaultLexWasmUrl(): string {
  return new URL("./lexpkg/ksav_lex_wasm.wasm", import.meta.url).href;
}

/**
 * Fetch and instantiate the module on the main thread, then make it the
 * lexer's source. Resolves false (and leaves the TypeScript scanner in place)
 * when the artifact is not served — the default build without a wasm artifact
 * still boots.
 */
export async function loadLexWasm(url: string = defaultLexWasmUrl()): Promise<boolean> {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`lexwasm: HTTP ${response.status} for ${url}`);
    const bytes = await response.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    installLexWasm(instance);
    return true;
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    return false;
  }
}
