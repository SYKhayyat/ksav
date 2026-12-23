// The in-editor wasm lexer (#443, prototype): the engine's own `ksav-lex`
// crate compiled to a small module, loaded on the main thread, and called
// synchronously by two switched callers (`plaintext.ts::plainText`,
// `deferred.ts`'s default span scan).
//
// The module is build output (`ksav/tools/lexwasmbuild.mjs`), so a checkout
// without it must still pass: the test then asserts the fallback path and says
// so, while a built artifact is held to the TypeScript projection field for
// field on the same documents. The fixtures are balanced: on an unbalanced
// string the engine's wire answer and the TS projection already disagree
// (#384: strict openers vs recovery openers), which is reported with the
// prototype, not something this module can fix.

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

const HERE = dirOf(import.meta.url);
const WASM = path.join(APP, "src", "lexpkg", "ksav_lex_wasm.wasm");
const SNIPPETS = [
  "",
  "שלום עולם",
  "#כותרת1[סימן א]\nדברי הפוסקים #הדגשה[שולחן ערוך] (רש\"י) #הערה[עיין שם].",
  "// הערה\n#let ר = [רבי]\n#טבלה(עמודות: (2fr, 1fr),\n  תא[א], תא[ב],\n)",
  "`raw #x[y]` /* block */ אב😀#f[ג] #f(g[x])",
];

/** The version-1 facts a Scan carries, in the engine wire's shape. */
function serviceOf(scan) {
  return {
    version: 1,
    text_length: scan.text.length,
    delims: scan.delims,
    comments: scan.recoveryComments,
    strictComments: scan.comments,
    raws: scan.raws,
    strings: scan.strings,
    contentGroups: scan.contentGroups,
    closes: [...scan.closes],
    heads: scan.nodes.map((n) => ({
      from: n.from,
      nameFrom: n.nameFrom,
      nameTo: n.nameTo,
      hash: n.hash,
      ctx: n.ctx,
    })),
    frames: scan.frames,
  };
}

export async function run() {
  // 1. Before install: the switched callers still answer through the local TS
  // scanner, and the wasm seam reports itself unused.
  ok("no wasm lexer is installed at import", !lex.lexWasmReady());
  ok("the loader knows the artifact's name", lex.defaultLexWasmUrl().endsWith("ksav_lex_wasm.wasm"));
  check("a switched caller still works without the module", plainText("#הדגשה[x]"), "x");
  check("and made no wasm calls", lex.lexWasmCalls(), 0);
  ok("readLexWasm is null without an instance", lex.readLexWasm("#f[x]", () => 0) === null);

  // The loader path without a served artifact resolves false, never throws.
  ok("loading a missing URL answers false", (await lex.loadLexWasm("data:,")) === false);
  ok("and records why", typeof lex.lexWasmError() === "string");

  if (!existsSync(WASM)) {
    ok("the wasm artifact is absent here; the fallback assertions above are the test", true);
    return;
  }

  // What the switched callers answer with the local TS scanner, before the
  // module is installed.
  const doc = sefer(12);
  const beforePlain = plainText(doc);
  const beforeDeferred = deferredScan(doc).defs.length + deferredScan(doc).refs.length;

  const bytes = readFileSync(WASM);
  lex.installLexWasm(bytes);
  ok("the module installs synchronously", lex.lexWasmReady());
  ok("installing clears the last error", lex.lexWasmError() === null);

  // 2. Parity on the facts: the wasm scan (`scanLexed` assembles the Scan
  // straight from the module's answer) equals the TS projection's version-1
  // object. A small document takes the eager assembly path, a large one the
  // lazy facts; both are covered.
  const large = sefer(120);
  const documents = [...SNIPPETS, doc, large];
  for (const text of documents) {
    spans.clearScanCache();
    const engine = serviceOf(spans.scanLexed(text));
    const local = spans.scanWire(text);
    assert.deepEqual(engine, local, `fact mismatch on ${JSON.stringify(text.slice(0, 40))}`);
  }
  ok("the wasm scan facts equal the TS projection on snippets and sefers", true);

  // 2b. Parity against the engine's own oracle fixture: 4,503 documents whose
  // version-1 facts the engine's `scan` service and `scan_oracle.rs` hold. The
  // wasm module compiles the same `ksav-lex` crate the engine does, so it must
  // answer every one of them, not only the strings above.
  const oracle = path.join(APP, "..", "engine", "tests", "fixtures", "scan-oracle.json");
  const { docs } = JSON.parse(readFileSync(oracle, "utf8"));
  let checked = 0;
  for (const doc of docs) {
    if (!doc.service || typeof doc.text !== "string") continue;
    spans.clearScanCache();
    assert.deepEqual(serviceOf(spans.scanLexed(doc.text)), doc.service, `oracle document ${doc.id}`);
    checked++;
  }
  ok(
    "the wasm scan facts equal the engine scan oracle on every document",
    checked >= 4500,
    `${checked} documents`,
  );

  // 3. The switched callers actually use it: plainText and deferred.scan both
  // answer identically before and after, with calls counted.
  spans.clearScanCache();
  lex.resetLexWasmCounters();
  const afterPlain = plainText(doc);
  check("plainText still answers the same words", afterPlain, beforePlain);
  ok("plainText went through the wasm lexer", lex.lexWasmCalls() > 0);
  const callsAfterPlain = lex.lexWasmCalls();
  ok("plainText made exactly one wasm scan", callsAfterPlain === 1);
  spans.clearScanCache();
  const callsBeforeDeferred = lex.lexWasmCalls();
  const afterDeferred = deferredScan(doc).defs.length + deferredScan(doc).refs.length;
  check("deferred.scan still answers the same markers", afterDeferred, beforeDeferred);
  ok("deferred.scan went through the wasm lexer", lex.lexWasmCalls() > callsBeforeDeferred);
  check("no wasm call failed", lex.lexWasmFailures(), 0);

  // 4. The async loader installs the same artifact from a URL (data: here, so
  // the test has no server); this is the path `boot()` starts.
  const loaded = await lex.loadLexWasm(
    `data:application/wasm;base64,${bytes.toString("base64")}`,
  );
  ok("loadLexWasm fetches, compiles and installs", loaded && lex.lexWasmReady());

  // A clean reset leaves the module installed; the counters are only a seam.
  lex.resetLexWasmCounters();
  check("reset clears the call counter", lex.lexWasmCalls(), 0);
}
