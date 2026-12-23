// The in-editor wasm lexer (#443): the engine's own `ksav-lex` crate compiled
// to a small synchronous module, imported as base64 build output
// (`ksav/tools/lexwasmbuild.mjs` → `src/lexpkg/ksav_lex_wasm_bytes.ts`), and
// the one lexical source behind `spans.ts::scan`/`scanFromScratch`.
//
// What this file holds:
//   - the module compiles and installs synchronously on first use, and records
//     no failures;
//   - the facts a scan carries equal the engine's own scan oracle on all 4,503
//     documents (small eager assembly and the lazy large-document facts alike);
//   - the callers (`plainText`, `deferred.scan`) answer the same words/markers
//     through it.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { dirOf, APP } from "../tools/paths.mjs";
import { check, ok } from "./harness.mjs";
import * as spans from "../.tmp-test/spans.mjs";
import * as lex from "../.tmp-test/lexwasm.mjs";
import { plainText } from "../.tmp-test/plaintext.mjs";
import { scan as deferredScan } from "../.tmp-test/deferred.mjs";
import { sefer } from "../tools/seferfixture.mjs";
import { serviceOf } from "../tools/scanwire.mjs";

const HERE = dirOf(import.meta.url);
const WASM = path.join(APP, "src", "lexpkg", "ksav_lex_wasm.wasm");
const SNIPPETS = [
  "",
  "שלום עולם",
  "#כותרת1[סימן א]\nדברי הפוסקים #הדגשה[שולחן ערוך] (רש\"י) #הערה[עיין שם].",
  "// הערה\n#let ר = [רבי]\n#טבלה(עמודות: (2fr, 1fr),\n  תא[א], תא[ב],\n)",
  "`raw #x[y]` /* block */ אב😀#f[ג] #f(g[x])",
];

export async function run() {
  // 1. The build produced the module. Earlier test files in the same process
  // may already have scanned (the module is installed on first use), so only
  // the counters are reset here.
  ok("the lexer module is built", existsSync(WASM), WASM);
  lex.resetLexWasmCounters();

  // 2. A caller scans through the shipped module synchronously, with no
  // failure recorded.
  const doc = sefer(12);
  const expectedPlain = plainText(doc);
  ok("the scan installed the module", lex.lexWasmReady());
  ok("the scan went through the wasm lexer", lex.lexWasmCalls() > 0);
  check("the module recorded no failure", lex.lexWasmFailures(), 0);
  check("no error is recorded", lex.lexWasmError(), null);

  // 3. Parity on the facts: a scan equals a scan from nothing (a cache miss vs
  // no cache at all), on snippets, a small sefer and a large one — the eager
  // small-document path and the lazy large-document facts.
  const large = sefer(120);
  for (const text of [...SNIPPETS, doc, large]) {
    spans.clearScanCache();
    const cached = spans.scan(text);
    const fresh = spans.scanFromScratch(text);
    assert.deepEqual(
      serviceOf(cached),
      serviceOf(fresh),
      `fact mismatch on ${JSON.stringify(text.slice(0, 40))}`,
    );
  }
  ok("a cached scan and a scan from nothing carry the same facts", true);

  // 3b. Parity against the engine's own oracle fixture: 4,503 documents whose
  // version-1 facts the engine's `scan` service and `scan_oracle.rs` hold. The
  // wasm module compiles the same `ksav-lex` crate the engine does, so it must
  // answer every one of them, not only the strings above.
  const oracle = path.join(APP, "..", "engine", "tests", "fixtures", "scan-oracle.json");
  const { docs } = JSON.parse(readFileSync(oracle, "utf8"));
  let checked = 0;
  for (const doc of docs) {
    if (!doc.service || typeof doc.text !== "string") continue;
    assert.deepEqual(serviceOf(spans.scanFromScratch(doc.text)), doc.service, `oracle document ${doc.id}`);
    checked++;
  }
  ok(
    "the wasm scan facts equal the engine scan oracle on every document",
    checked >= 4500,
    `${checked} documents`,
  );

  // 4. The callers answer identically through the module, with calls counted:
  // `plainText` and `deferred.scan` both read the one scan seam.
  spans.clearScanCache();
  lex.resetLexWasmCounters();
  const afterPlain = plainText(doc);
  check("plainText answers the same words", afterPlain, expectedPlain);
  ok("plainText went through the wasm lexer", lex.lexWasmCalls() > 0);
  const callsAfterPlain = lex.lexWasmCalls();
  ok("plainText made exactly one wasm scan", callsAfterPlain === 1, String(callsAfterPlain));
  spans.clearScanCache();
  lex.resetLexWasmCounters();
  deferredScan(doc);
  ok("deferred.scan went through the wasm lexer", lex.lexWasmCalls() > 0);
  check("no wasm call failed", lex.lexWasmFailures(), 0);

  // 5. Installing the artifact by hand is still accepted (the same bytes the
  // shipped module carries).
  const bytes = readFileSync(WASM);
  lex.installLexWasm(bytes);
  ok("the module installs synchronously from its bytes", lex.lexWasmReady());
  check("installing clears the last error", lex.lexWasmError(), null);

  // A clean reset leaves the module installed; the counters are only a seam.
  lex.resetLexWasmCounters();
  check("reset clears the call counter", lex.lexWasmCalls(), 0);
}
