// The preview shows the pages the PDF will have (TEST-STAGES 5 A, C, F).
//
//   node test/rules/previewpages.mjs            every corpus document
//   node test/rules/previewpages.mjs <filter>   the documents whose name has it
//
// # Why
//
// The preview is what a writer proofs, and the PDF is what they send. They are
// two builds of one document: the preview is Typst compiled to WebAssembly in
// the page, the PDF is the `ksav` binary's own Typst. Nothing asked whether
// the two agree. A writer who proofs eleven pages and prints twelve has been
// shown the wrong thing, and every check of the preview alone stays green.
//
// # What it does
//
// Each corpus document is imported twice, the way a writer imports it:
//
//   1. in the app, through File ▸ Import from Org, in a window of its own, and
//      a preview box opened (◫, then the mode line's *preview*: `showPreview`)
//      and read; once it has pages and
//      the count has held still for a few seconds, the pages are counted;
//   2. through the engine's `format` service (#442; the view's own `org.ts` is
//      deleted), saved as a .ksav, and built by the release binary with
//      `--engine typst`; the PDF's pages counted.
//
// Per document it asks: the import lands, the preview shows pages (5 A: it
// compiles), and the preview has as many pages as the PDF (5 C). Then that
// nothing threw in the page (5 F: an error is a failure, not a blank pane).
//
// `biurim-tos` is left out: at 587 KB its preview takes minutes (#378), and a
// check that waits that long is one nobody runs.
//
// Needs: `KSAV_CHROMIUM`, a fresh `dist/` (`npm run build:wasm`) and the
// release binary (`cargo build --release` in `engine/`).
//
// # mutants: verified 2026-12-14 — 1 killed, 0 survived
//
//   - the product as it is: 15 documents, 75 checks, 75 pass.
//   - `previewpages-pdf-page-dropped` makes the PDF reader drop a document's
//     last page, as a build that loses one would; run on `synth-long-note`
//     (3 pages), its count goes red. A one-page document would not show it.
//   Executable: `node test/mutants.mjs previewpages` (needs `KSAV_CHROMIUM`).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { corpus } from "./corpus.mjs";
import * as budget from "./budget.mjs";

import { KSAV, engineServer } from "./engine.mjs";
import { formatsFor } from "./formats.mjs";
import { judge } from "./expected.mjs";
import { readPdf } from "./pdf.mjs";
import { openApp } from "../pageserve.mjs";
import { importFile, loadFactor, openWindow, retries, settledPreview, showPreview } from "./window.mjs";

const FILTER = process.argv[2] ?? "";
const PREVIEW_CEILING = new Map([
  ["biurim-tos", "587 KB; its preview does not settle in five minutes (#378 builds it to a PDF, but the preview is the walk #445 measures)"],
]);
const WANTED = corpus().filter((d) => d.name.includes(FILTER) && !PREVIEW_CEILING.has(d.name));
const population = budget.expensiveNow(WANTED);
const DOCS = population.now;

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `previewpages · ${id}`, ok: !!ok, detail });
  if (ok) console.log(`  ✓ previewpages · ${id}`);
};

// ---- the PDF -------------------------------------------------------------

const bin = path.join(KSAV, "engine/target/release/ksav");
if (!existsSync(bin)) {
  console.log("✗ previewpages: no ksav binary: build it with `cargo build --release` in ksav/engine");
  process.exit(1);
}
const engine = await engineServer();
if (!engine) {
  console.log("✗ previewpages: no ksav binary: build it with `cargo build --release` in ksav/engine");
  process.exit(1);
}
// The Org reader is the engine's `format` service (#442), not `src/org.ts`.
const formats = await formatsFor(engine);
const work = mkdtempSync(path.join(tmpdir(), "ksav-previewpages-"));

/** The binary's Typst PDF of one Org file: its page count, or why there is none. */
async function pdfPages(doc) {
  const { body, dir } = await formats.fromOrg(readFileSync(doc.org, "utf8"));
  const out = path.join(work, doc.name);
  mkdirSync(out, { recursive: true });
  const file = path.join(out, `${doc.name}.ksav`);
  // Saved the way the app saves an import: the direction goes on the page setup.
  writeFileSync(file, JSON.stringify({ format: "ksav-document", title: doc.name, body, config: { dir } }));
  const done = spawnSync(bin, [file, out, "--engine", "typst"], { encoding: "utf8", timeout: 10 * 60_000 });
  const pdf = path.join(out, `${doc.name}.pdf`);
  if (done.status !== 0 || !existsSync(pdf)) return { failed: (done.stderr || done.stdout || "").trim().split("\n").slice(-2).join(" / ") };
  return { pages: readPdf(pdf).length };
}

// ---- the preview ---------------------------------------------------------

const app = await openApp({ wait: 1500 });
if (app.skip) {
  console.log(`✗ previewpages: no app to open: ${app.skip}`);
  process.exit(1);
}

/** Import one document in a fresh window and count its preview's pages. */
async function previewPages(doc) {
  // A window of its own: the preview of the document before must not be
  // what is counted while this one compiles.
  const { page, errors, close } = await openWindow(app);
  try {
    const failed = await importFile(page, doc.org, "importOrg");
    if (failed !== null) return { failed: `the import did not land: ${failed}`, errors };
    await showPreview(page, { load: await loadFactor(page) });
    // The settle limit follows this machine's load, so a busy box slows the wait
    // rather than failing the document (`loadFactor`).
    return { ...(await settledPreview(page, { load: await loadFactor(page) })), errors };
  } finally {
    await close();
  }
}

// ---- run -----------------------------------------------------------------

console.log(`  ${budget.populationNote("previewpages", population)}`);
record("the population measured this push", true, budget.populationNote("previewpages", population));
console.log(`previewpages: ${DOCS.length} documents (left out: ${[...PREVIEW_CEILING].map(([n, why]) => `${n}, ${why}`).join("; ")})`);
try {
  for (const doc of DOCS) {
    const pdf = await pdfPages(doc);
    const shown = await previewPages(doc);
    record(`${doc.name} · imports`, !shown.failed, shown.failed ?? "");
    if (shown.failed) continue;
    record(`${doc.name} · the preview shows pages`, shown.pages > 0, `no pages after 3 minutes; the pane says: ${shown.text}`);
    record(`${doc.name} · the PDF builds`, !pdf.failed, pdf.failed ?? "");
    if (!pdf.failed && shown.pages > 0) {
      console.log(`    ${doc.name}: preview ${shown.pages} pages, PDF ${pdf.pages}`);
      record(
        `${doc.name} · the preview has the PDF's page count`,
        shown.pages === pdf.pages,
        `the preview shows ${shown.pages} pages (${shown.hidden} hidden), the PDF has ${pdf.pages}`,
      );
    }
    record(`${doc.name} · nothing threw`, shown.errors.length === 0, shown.errors.join(" | "));
  }
  // Retries keep this fence green through load and are still something that went
  // wrong: counted here, and this row may only fall (`window.mjs retries`).
  record("no click in this run needed a second try", retries() === 0, `${retries()} click(s) had to be made twice`);
} finally {
  await app.close();
}

const red = judge("previewpages", results, { complete: !FILTER, deferred: population.deferred.map((d) => d.name) });
console.log(`\npreviewpages: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red`);
process.exit(red ? 1 : 0);
