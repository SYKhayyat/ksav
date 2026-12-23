// Measure the in-editor wasm lexer against the TypeScript scanner (#443).
//
//   node tools/measure-lexwasm.mjs
//
// Reports: module size (raw and gzip), compile + instantiate time on the main
// thread, and scan time for a snippet and a sefer-size document, for
//   - the raw wasm call (UTF-8 encode + scan + typed-array views)
//   - a full synchronous `scan` (cache cleared)
//   - `plainText`, which scans and strips the markup
//
// The TypeScript scanner this was first measured against is gone (#443); the
// facts a scan carries are checked equal to a scan from nothing before any
// timing.
//
// Scan timings are process CPU time (`process.cpuUsage`), not wall clock: this
// machine runs several other cargo builds at once and wall medians swung by
// 3-5x between runs while the CPU numbers repeated. Load/compile timings are
// wall clock because that is what startup pays.

import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { loadMany } from "./load.mjs";
import { APP } from "./paths.mjs";
import { SEFER_810 } from "./seferfixture.mjs";
import { serviceOf } from "./scanwire.mjs";

const WASM = path.join(APP, "src", "lexpkg", "ksav_lex_wasm.wasm");
const SNIPPET = `#כותרת1[סימן א]\nדברי הפוסקים בענין זה, ועיין ב#הדגשה[שולחן ערוך] סימן ג, ובמה שכתב שם (רש"י) בד"ה כך.#הערה[עיין שם].\n`;

/** CPU milliseconds of one call, median/min after `warmup` calls. */
function cpu(fn, runs, warmup = 2) {
  for (let i = 0; i < warmup; i++) fn();
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const before = process.cpuUsage();
    fn();
    const after = process.cpuUsage(before);
    samples.push((after.user + after.system) / 1000);
  }
  samples.sort((a, b) => a - b);
  return { median: samples[Math.floor(samples.length / 2)], min: samples[0], runs };
}

/** Wall milliseconds of one call, median/min. */
function wall(fn, runs, warmup = 2) {
  for (let i = 0; i < warmup; i++) fn();
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    fn();
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  return { median: samples[Math.floor(samples.length / 2)], min: samples[0], runs };
}

const fmt = (n) => (n < 1 ? `${n.toFixed(3)} ms` : `${n.toFixed(1)} ms`);

const bytes = readFileSync(WASM);
const gz = gzipSync(bytes, { level: 9 });

console.log(`node ${process.version} on ${process.platform}/${process.arch}`);
console.log(`module: ${WASM}`);
console.log(`  raw:  ${bytes.length} bytes (${(bytes.length / 1024).toFixed(1)} KiB)`);
console.log(`  gzip: ${gz.length} bytes (${(gz.length / 1024).toFixed(1)} KiB)`);

const module = new WebAssembly.Module(bytes);
console.log(`  imports: ${WebAssembly.Module.imports(module).length}`);
console.log(`  exports: ${WebAssembly.Module.exports(module).map((e) => e.name).join(", ")}`);

const sync = wall(() => new WebAssembly.Instance(module, {}), 25, 3);
const compile = wall(() => new WebAssembly.Module(bytes), 25, 3);
const asyncSamples = [];
for (let i = 0; i < 15; i++) {
  const started = performance.now();
  await WebAssembly.instantiate(bytes, {});
  asyncSamples.push(performance.now() - started);
}
asyncSamples.sort((a, b) => a - b);
console.log(
  `  compile: median ${fmt(compile.median)}, min ${fmt(compile.min)}` +
    `  |  instantiate a compiled module: median ${fmt(sync.median)}, min ${fmt(sync.min)}`,
);
console.log(
  `  compile+instantiate (sync): median ${fmt(compile.median + sync.median)}` +
    `  |  WebAssembly.instantiate (async, no fetch): median ${fmt(asyncSamples[7])}, min ${fmt(asyncSamples[0])}`,
);

const app = await loadMany(["spans", "lexwasm", "plaintext"]);
const spans = app.spans;
const lex = app.lexwasm;
const plaintext = app.plaintext;

// Parity before timing: a cache miss and a scan from nothing must agree, and
// `plainText` must be the words of the scan it made.
for (const [name, text] of [["snippet", SNIPPET], ["sefer", SEFER_810]]) {
  spans.clearScanCache();
  const fresh = spans.scan(text);
  const scratch = spans.scanFromScratch(text);
  const factsSame = isDeepStrictEqual(serviceOf(fresh), serviceOf(scratch));
  const plainSame = plaintext.plainText(text) === plaintext.plainTextIn(scratch, 0, text.length);
  console.log(
    `parity ${name} (${text.length} UTF-16 units): ` +
      `facts ${factsSame ? "equal" : "MISMATCH"}, plainText ${plainSame ? "equal" : "MISMATCH"}`,
  );
  if (!factsSame || !plainSame) process.exitCode = 1;
}

for (const [name, text, runs, warmup] of [
  ["snippet", SNIPPET, 200, 10],
  ["sefer", SEFER_810, 5, 2],
]) {
  const wasmRaw = cpu(() => lex.readLexWasm(text, () => 0), runs, warmup);
  const wasmScan = cpu(() => {
    spans.clearScanCache();
    spans.scan(text);
  }, runs, warmup);
  const wasmPlain = cpu(() => {
    spans.clearScanCache();
    plaintext.plainText(text);
  }, runs, warmup);
  console.log(
    `\n${name}: ${text.length} UTF-16 units, ${Buffer.byteLength(text)} UTF-8 bytes, ` +
      `CPU ms over ${runs} runs after ${warmup} warmup`,
  );
  console.log(`  wasm call only (encode + scan + views): ${fmt(wasmRaw.median)} median, ${fmt(wasmRaw.min)} min`);
  console.log(`  full scan (cache cleared):              ${fmt(wasmScan.median)} median, ${fmt(wasmScan.min)} min`);
  console.log(`  plainText:                              ${fmt(wasmPlain.median)} median, ${fmt(wasmPlain.min)} min`);
}
