// Each note is on the same page in the preview and in the PDF (TEST-STAGES 5 C).
//
//   node test/rules/notepages.mjs            every corpus document with notes
//   node test/rules/notepages.mjs <filter>   the documents whose name has it
//
// # Why
//
// `previewpages.mjs` holds the page counts equal. Equal counts can still hide
// a note that the preview sets on page 4 and the PDF on page 5: a writer who
// proofs the preview, sees the note under its line, and prints it a page late.
//
// # What it does
//
// Per corpus document with a `#הערה[`:
//
//   1. It imports the Org file into a window of its own through File ▸ Import
//      from Org, as `previewpages.mjs` does, and waits for the preview to hold
//      still. A script in the page records the last `compile` request the
//      preview sent to its WebAssembly worker. The same request, with
//      `want_text`, goes to the same worker. The answer is what each preview
//      page says, line by line, with the source line each came from.
//   2. A printed line is a note line when its letters are in a note's text on
//      that source line and not in the prose around it. Lines under ten
//      letters are left out, as too short to place.
//   3. It builds the PDF the way `previewpages.mjs` does (`src/org.ts`, then
//      the release binary's `--engine typst`). It reads the PDF's text per
//      page with `pdf.mjs`. The runs are put back in reading order: runs right
//      to left and each run's letters reversed in a right-to-left document.
//      Only letters are compared: Hebrew in an rtl document, Latin in an ltr
//      one.
//   4. Each note line must be found on its preview page of the PDF.
//
// Checks per document: the import lands, the preview sent a compile, the
// preview's text has note lines, the PDF builds, every note line is found in
// the PDF, every note line is on its preview page in the PDF, nothing threw.
//
// The whole corpus, heavy documents on their rotation (`budget.mjs`): `biurim-tos`
// has 716 notes and used to be left out for its preview's cost, which is #445's.
//
// Needs: `KSAV_CHROMIUM`, a fresh `dist/` (`npm run build:wasm`) and the
// release binary (`cargo build --release` in `engine/`).
//
// # mutants: `notepages-pdf-pages-shifted`

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { corpus } from "./corpus.mjs";
import { APP, KSAV } from "./engine.mjs";
import { judge } from "./expected.mjs";
import { readPdf } from "./pdf.mjs";
import { openApp } from "../pageserve.mjs";
import { importFile, loadFactor, openWindow, retries, settledPreview, showPreview } from "./window.mjs";
import * as budget from "./budget.mjs";

const FILTER = process.argv[2] ?? "";
const NOTE = "#הערה[";

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `notepages · ${id}`, ok: !!ok, detail });
  if (ok) console.log(`  ✓ notepages · ${id}`);
};

const bin = path.join(KSAV, "engine/target/release/ksav");
if (!existsSync(bin)) {
  console.log("✗ notepages: no ksav binary: build it with `cargo build --release` in ksav/engine");
  process.exit(1);
}
const orgOut = path.join(APP, ".tmp-test", "notepages-org.mjs");
await build({ entryPoints: [path.join(APP, "src/org.ts")], outfile: orgOut, bundle: true, format: "esm", platform: "node", logLevel: "error" });
const { fromOrg } = await import(pathToFileURL(orgOut).href);
const work = mkdtempSync(path.join(tmpdir(), "ksav-notepages-"));

// Every corpus document with a note, heavy ones on their rotation (`budget.mjs`):
// `biurim-tos` was filtered out of this rule for its preview's cost, which is the
// walk #445 measures — and it is the document with 716 notes in it.
const POPULATION = budget.expensiveNow(corpus().filter((d) => d.name.includes(FILTER)));
console.log(`  ${budget.populationNote("notepages", POPULATION)}`);
record("the population measured this push", true, budget.populationNote("notepages", POPULATION));
const DOCS = POPULATION.now
  .map((d) => ({ ...d, ...fromOrg(readFileSync(d.org, "utf8")) }))
  .filter((d) => d.body.includes(NOTE));

// ---- letters -------------------------------------------------------------

/** The letters of a string that the comparison reads, in order. */
const letters = (s, rtl) => (s.match(rtl ? /[א-ת]/gu : /[A-Za-z]/g) ?? []).join("");

/**
 * Split one source line into its notes' text and the prose around them.
 * Brackets are counted, so a note inside a note stays in its note.
 */
function splitLine(line) {
  const notes = [];
  let prose = "";
  let i = 0;
  while (i < line.length) {
    const at = line.indexOf(NOTE, i);
    if (at < 0) {
      prose += line.slice(i);
      break;
    }
    prose += line.slice(i, at);
    let depth = 1;
    let j = at + NOTE.length;
    for (; j < line.length && depth > 0; j++) {
      if (line[j] === "[") depth++;
      else if (line[j] === "]") depth--;
    }
    notes.push(line.slice(at + NOTE.length, j - 1));
    i = j;
  }
  // Command names print nothing: `#ממוספרת(` is not a word on the page.
  const strip = (s) => s.replace(/#[^\s[(\]]+/gu, " ");
  return { notes: notes.map(strip), prose: strip(prose) };
}

// ---- the PDF -------------------------------------------------------------

/** The PDF's pages, each as its lines' letters in reading order, or why there are none. */
function pdfPages(doc, rtl) {
  const out = path.join(work, doc.name);
  mkdirSync(out, { recursive: true });
  const file = path.join(out, `${doc.name}.ksav`);
  writeFileSync(file, JSON.stringify({ format: "ksav-document", title: doc.name, body: doc.body, config: { dir: doc.dir } }));
  const done = spawnSync(bin, [file, out, "--engine", "typst"], { encoding: "utf8", timeout: 10 * 60_000 });
  const pdf = path.join(out, `${doc.name}.pdf`);
  if (done.status !== 0 || !existsSync(pdf)) return { failed: (done.stderr || done.stdout || "").trim().split("\n").slice(-2).join(" / ") };
  return {
    pages: readPdf(pdf).map((runs) => {
      const lines = [];
      for (const run of [...runs].sort((a, b) => b.y - a.y)) {
        const line = lines.find((l) => Math.abs(l.y - run.y) <= run.size * 0.5);
        if (line) line.runs.push(run);
        else lines.push({ y: run.y, runs: [run] });
      }
      const keys = lines.map((l) =>
        l.runs
          .sort((a, b) => (rtl ? b.x - a.x : a.x - b.x))
          .map((r) => (rtl ? [...letters(r.text, true)].reverse().join("") : letters(r.text, false)))
          .join(""),
      );
      return { keys, all: keys.join("") };
    }),
  };
}

// ---- the preview ---------------------------------------------------------

/** In the page, before the app: keep the last compile the preview sends its worker. */
const KEEP_COMPILE = () => {
  const send = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (data, ...rest) {
    if (data && data.call === "compile") window.__compile = { worker: this, call: data.call, input: data.input };
    return send.call(this, data, ...rest);
  };
  window.__send = send;
};

/** In the page: the same compile again, asking what each page says. */
const ASK_TEXT = async () => {
  const kept = window.__compile;
  if (!kept) return { failed: "the preview sent no compile to its worker" };
  const input = JSON.parse(kept.input);
  delete input.have_pages;
  input.want_text = true;
  const id = 2 ** 30;
  const reply = await new Promise((resolve) => {
    const on = (e) => {
      if (e.data?.id !== id) return;
      kept.worker.removeEventListener("message", on);
      resolve(e.data);
    };
    kept.worker.addEventListener("message", on);
    window.__send.call(kept.worker, { id, call: kept.call, input: JSON.stringify(input) });
  });
  if (!reply.ok) return { failed: `the worker said: ${reply.error}` };
  const out = JSON.parse(reply.output);
  const result = out.result ?? out;
  return { body: input.body, pages: result.pages_text ?? null };
};

const app = await openApp({ wait: 1500 });
if (app.skip) {
  console.log(`✗ notepages: no app to open: ${app.skip}`);
  process.exit(1);
}

async function previewText(doc) {
  const { page, errors, close } = await openWindow(app, { init: [KEEP_COMPILE] });
  try {
    const failed = await importFile(page, doc.org, "importOrg");
    if (failed !== null) return { failed: `the import did not land: ${failed}`, errors };
    await showPreview(page);
    const settled = await settledPreview(page);
    if (!(settled.pages > 0)) return { failed: `no preview pages; the pane says: ${settled.text}`, errors };
    return { ...(await page.evaluate(ASK_TEXT)), errors };
  } finally {
    await close();
  }
}

// ---- run -----------------------------------------------------------------

console.log(`notepages: ${DOCS.length} documents with notes, of ${POPULATION.now.length} measured this push`);
try {
  for (const doc of DOCS) {
    const rtl = doc.dir !== "ltr";
    const shown = await previewText(doc);
    record(`${doc.name} · imports`, !shown.failed?.startsWith("the import"), shown.failed ?? "");
    if (shown.failed?.startsWith("the import")) continue;
    record(`${doc.name} · the preview sent a compile and its text came back`, !shown.failed && Array.isArray(shown.pages), shown.failed ?? "no pages_text in the answer");
    if (shown.failed || !Array.isArray(shown.pages)) continue;

    // The note lines of the preview, each with its page.
    const source = shown.body.split("\n");
    const split = new Map();
    const noteLines = [];
    shown.pages.forEach((lines, page) => {
      for (const printed of lines ?? []) {
        if (!printed.line || printed.file) continue;
        const key = letters(printed.text, rtl);
        if (key.length < 10) continue;
        if (!split.has(printed.line)) split.set(printed.line, splitLine(source[printed.line - 1] ?? ""));
        const { notes, prose } = split.get(printed.line);
        if (letters(prose, rtl).includes(key)) continue;
        if (notes.some((n) => letters(n, rtl).includes(key))) noteLines.push({ page, key, text: printed.text });
      }
    });
    record(`${doc.name} · the preview has note lines`, noteLines.length > 0, `none of ${shown.pages.flat().length} printed lines is a note's`);

    const pdf = pdfPages(doc, rtl);
    record(`${doc.name} · the PDF builds`, !pdf.failed, pdf.failed ?? "");
    if (pdf.failed || noteLines.length === 0) {
      record(`${doc.name} · nothing threw`, shown.errors.length === 0, shown.errors.join(" | "));
      continue;
    }
    const where = (key) => pdf.pages.flatMap((p, i) => (p.all.includes(key) ? [i] : []));
    const unread = [];
    const moved = [];
    for (const n of noteLines) {
      const found = where(n.key);
      if (found.length === 0) unread.push(n);
      else if (!found.includes(n.page)) moved.push({ ...n, found });
    }
    console.log(`    ${doc.name}: ${noteLines.length} note lines on ${new Set(noteLines.map((n) => n.page)).size} preview pages; ${unread.length} not found, ${moved.length} on another page`);
    const show = (n) => `p${n.page + 1}${n.found ? ` → PDF p${n.found.map((f) => f + 1).join(",")}` : ""} «${n.text.slice(0, 60)}»`;
    record(`${doc.name} · every note line is found in the PDF`, unread.length === 0, `${unread.length} of ${noteLines.length}: ${unread.slice(0, 3).map(show).join("; ")}`);
    record(`${doc.name} · every note is on its preview page in the PDF`, moved.length === 0, `${moved.length} of ${noteLines.length}: ${moved.slice(0, 3).map(show).join("; ")}`);
    record(`${doc.name} · nothing threw`, shown.errors.length === 0, shown.errors.join(" | "));
  }
} finally {
  await app.close();
}

process.exit(judge("notepages", results, { complete: !FILTER, deferred: POPULATION.deferred.map((d) => d.name) }) ? 1 : 0);
