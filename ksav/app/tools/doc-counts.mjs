// Write every marked count in the living pages from what measures it.
//
//   node tools/doc-counts.mjs --write     # update the pages
//   node tools/doc-counts.mjs             # report pages that are out of date
//
// # The finding this file answers
//
// The documentation fence was a prose check with a hand-written table of claims
// (`docfacts.mjs`'s `CLAIMS`), and it still needed a person to edit numbers by
// hand whenever a fact moved. Commit 830fb534 is the shape: two commands added
// to the engine and the same count replaced in five places across three pages.
// The fence then checked that the person had done the arithmetic right — after
// the fact, with no way to fix it but the same five edits again.
//
// A number that carries its fact — `171<!--=commands-->` — is **generated**:
// the marker says what measures it and this tool writes the value. The marker
// renders as nothing, so the reader sees the sentence the author wrote. A
// marked number that disagrees with its fact cannot survive
// `documentation.test.mjs`, which runs the same rewrite in memory and refuses a
// page that is not already what it returns; and when a fact moves, one command
// makes every page true again.
//
// A number with no marker is still swept by `numericClaimsIn`: the generated
// form removes the hand edit, not the fence over prose nobody marked.
//
// Needs the editor modules built the way the suite builds them (`.tmp-test/`,
// because `docfacts.mjs` reads the bindings the editor installs); in a checkout
// that has never run the suite, run it once first.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { livingPages, facts, rewriteMarkedCounts, ROOT } from "../test/docfacts.mjs";

const write = process.argv.includes("--write");
const F = facts();
const changed = [];
const missing = [];

for (const file of livingPages()) {
  const at = path.join(ROOT, file);
  const body = readFileSync(at, "utf8");
  const { text, missing: absent } = rewriteMarkedCounts(body, F);
  if (absent.length) {
    missing.push(`${file}: ${absent.join(", ")} names no measured fact`);
    continue;
  }
  if (text === body) continue;
  changed.push(file);
  if (write) writeFileSync(at, text);
}

for (const m of missing) console.error(`✗ ${m}`);
if (missing.length) {
  console.error("A marker has to name a fact docfacts.mjs measures (or a declared floor).");
  process.exitCode = 1;
} else if (changed.length) {
  if (write) {
    console.log(`✓ rewrote the marked counts in ${changed.length} page(s): ${changed.join(", ")}`);
  } else {
    console.log(`✗ ${changed.length} page(s) have a marked count that is not what it measures:`);
    for (const c of changed) console.log(`    ${c}`);
    console.log("  Run `node tools/doc-counts.mjs --write` to rewrite them.");
    process.exitCode = 1;
  }
} else {
  console.log("✓ every marked count is what it measures");
}
