// The in-editor wasm lexer: the engine's own `ksav-lex` crate compiled to a
// small synchronous WebAssembly module, loaded once at startup on the main
// thread.
//
// The engine's `scan` service is async, and synchronous readers (`plainText`,
// `deferred.scan`, ...) cannot await it. This module closes that gap with the
// *same* Rust lexer rather than a second implementation: the engine's `scan`
// service and this module both call `ksav_lex::scan_parts` / `merged_delims`,
// so the passes, UTF-16 conversion and the #384 opener/closer split are one
// source.
//
// The interface is a few C-ABI exports — no wasm-bindgen, no imports, no JS
// glue to ship:
//
//   ksav_alloc(len) -> ptr          input buffer for the UTF-8 text
//   ksav_scan(ptr, len) -> out_len  scan into the static result buffer
//   ksav_result_ptr() -> ptr        the last answer's bytes
//   ksav_free(ptr, len)             release the input buffer
//   ksav_lex_abi() -> 1             refuse a stale artifact
//
// The answer is the compact little-endian layout documented in
// `ksav/lexwasm/src/lib.rs` (not the engine's JSON: on the 634 KB sefer the
// engine's JSON tree cost 527 ms to build and 770 ms to parse, while the lexer
// is 25 ms). `decodeAnswer` reads it into the same version-1 wire facts
// `spans.ts::hydrateScan` validates. That layout check is the guard: a wire
// that does not fit `hydrateScan` is refused there, not trusted here.
//
// Nothing here runs at import: a build without the artifact stays on the
// TypeScript scanner until `loadLexWasm()` succeeds (or a test installs bytes).

interface LexExports {
  memory: WebAssembly.Memory;
  ksav_alloc(len: number): number;
  ksav_free(ptr: number, len: number): void;
  ksav_scan(ptr: number, len: number): number;
  ksav_result_ptr(): number;
  ksav_lex_abi(): number;
}

interface RangeFact {
  from: number;
  to: number;
  unterminated?: boolean;
}

interface DelimFact {
  pos: number;
  ch: string;
  opener: boolean;
  name: string;
  structural: boolean;
}

interface HeadFact {
  from: number;
  nameFrom: number;
  nameTo: number;
  hash: boolean;
  ctx: "content" | "code";
}

interface FrameFact {
  open: number;
  close: number;
  ctx: "content" | "code";
  name: string;
}

interface Answer {
  version: 1;
  text_length: number;
  delims: DelimFact[];
  comments: RangeFact[];
  strictComments: RangeFact[];
  raws: RangeFact[];
  strings: RangeFact[];
  contentGroups: RangeFact[];
  closes: [number, number][];
  heads: HeadFact[];
  frames: FrameFact[];
}

let installed: LexExports | null = null;
let calls = 0;
let failures = 0;
let lastError: string | null = null;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function exportsOf(instance: WebAssembly.Instance): LexExports {
  const ex = instance.exports as unknown as Partial<LexExports>;
  if (typeof ex.ksav_alloc !== "function" || typeof ex.ksav_free !== "function" ||
      typeof ex.ksav_scan !== "function" || typeof ex.ksav_result_ptr !== "function" ||
      !(ex.memory instanceof WebAssembly.Memory)) {
    throw new Error("lexwasm: the module does not export the ksav_lex ABI");
  }
  if (ex.ksav_lex_abi?.() !== 1) throw new Error("lexwasm: unexpected lexer ABI version");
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
  lastError = null;
}

/** Whether the wasm lexer is installed and will be used by `lexWire`. */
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

/** Decode the module's ABI-1 result layout into version-1 wire facts. */
function decodeAnswer(bytes: Uint8Array): Answer {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const u32 = (): number => {
    const value = view.getUint32(at, true);
    at += 4;
    return value;
  };
  const u8 = (): number => bytes[at++];
  const bool = (): boolean => u8() !== 0;
  const text = (): string => {
    const length = u32();
    if (length === 0) return "";
    const value = decoder.decode(bytes.subarray(at, at + length));
    at += length;
    return value;
  };
  const ranges = (): RangeFact[] => {
    const count = u32();
    const out: RangeFact[] = new Array(count);
    for (let i = 0; i < count; i++) {
      const from = u32();
      const to = u32();
      out[i] = bool() ? { from, to, unterminated: true } : { from, to };
    }
    return out;
  };
  const text_length = u32();

  const delimCount = u32();
  const delims: DelimFact[] = new Array(delimCount);
  for (let i = 0; i < delimCount; i++) {
    const pos = u32();
    const ch = String.fromCharCode(u8());
    const opener = bool();
    const structural = bool();
    const name = text();
    delims[i] = { pos, ch, opener, name, structural };
  }

  const comments = ranges();
  const strictComments = ranges();
  const raws = ranges();
  const strings = ranges();
  const contentGroups = ranges();

  const closeCount = u32();
  const closes: [number, number][] = new Array(closeCount);
  for (let i = 0; i < closeCount; i++) {
    const open = u32();
    const close = u32();
    closes[i] = [open, close];
  }

  const headCount = u32();
  const heads: HeadFact[] = new Array(headCount);
  for (let i = 0; i < headCount; i++) {
    const from = u32();
    const nameFrom = u32();
    const nameTo = u32();
    const hash = bool();
    const ctx = u8() === 1 ? "code" : "content";
    heads[i] = { from, nameFrom, nameTo, hash, ctx };
  }

  const frameCount = u32();
  const frames: FrameFact[] = new Array(frameCount);
  for (let i = 0; i < frameCount; i++) {
    const open = u32();
    const close = u32();
    const ctx = u8() === 1 ? "code" : "content";
    const name = text();
    frames[i] = { open, close, ctx, name };
  }

  if (at !== bytes.length) throw new Error("lexwasm: trailing bytes in the answer");
  return {
    version: 1,
    text_length,
    delims,
    comments,
    strictComments,
    raws,
    strings,
    contentGroups,
    closes,
    heads,
    frames,
  };
}

/**
 * One scan through the engine's lexer: the wire facts as an object, or null
 * when the module is not installed or failed (the caller then scans in
 * TypeScript).
 */
export function lexWire(text: string): unknown | null {
  const ex = installed;
  if (!ex) return null;
  try {
    const input = encoder.encode(text);
    const ptr = ex.ksav_alloc(input.length);
    if (!ptr) throw new Error("lexwasm: allocation failed");
    try {
      new Uint8Array(ex.memory.buffer, ptr, input.length).set(input);
      const length = ex.ksav_scan(ptr, input.length);
      if (length < 0) throw new Error("lexwasm: scan refused the input");
      const at = ex.ksav_result_ptr();
      // Copy out before anything can grow memory, then decode from stable bytes.
      const answer = new Uint8Array(ex.memory.buffer, at, length).slice();
      const wire = decodeAnswer(answer);
      calls++;
      return wire;
    } finally {
      ex.ksav_free(ptr, input.length);
    }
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
