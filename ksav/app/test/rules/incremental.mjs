// Typing and previewing stay cheap, measured as work rather than as time
// (TEST-STAGES 2 C; TEST-PLAN §1 shape 4, "a fence that asks a proxy question").
//
//   node test/rules/incremental.mjs
//   node test/rules/incremental.mjs --probe     print the numbers, assert nothing
//
// # The rule, and why it is not a stopwatch
//
// A keystroke in a real sefer must not cost the whole document. That is not a
// statement about milliseconds: the machines this runs on are shared, CI
// included, and a threshold in milliseconds turns a rule into a flake the first
// time the box is busy — which is what happened to five corpus documents on
// 2026-12-15, every one green when run alone.
//
// So this asserts **work**: how many times the editor asked for a layout, how
// many times the lexer ran, how many *whole-document* scans were taken, how many
// times the markup of the whole document was walked. Those counts are the same on
// an idle machine and a loaded one, and they are what the writer feels: a
// keystroke that re-lexes a 500 KB sefer is slow on every machine there will ever
// be.
//
// # What was measured on 2026-12-15, and what it says
//
// `gittin-perek-1` (120 KB), a six-character burst in the source box:
//
//   compiles 1 · lexer passes 6 · whole-document scans 6 · markup walks 1
//
// and the same burst with a preview on screen: **1 compile, 5 scans**. So the
// debounce does its job — one layout per burst — while the *model* is rebuilt for
// every character. Opening the preview at all cost **212 whole-document scans and
// 224 lexer passes** for a 27-page sefer, which is ~8 walks per page.
//
// Those three numbers are the finding, filed as #445: the typing path re-derives
// the document instead of being told what changed. This fence keeps a **ratchet**
// on what is already acceptable and a **target** on what is not, so the debt
// cannot grow and goes green only when it is paid.
//
// # The counters
//
// `src/counters.ts` puts them on the window: they are the editor's own tallies
// (`lexPassCount`, `scanMissCount`, `markupPassCount`, and the layout count added
// for this fence), exposed under the same precedent as `customizeState()`. There
// is no timing anywhere in this file, and there must never be one.
//
// Needs: `KSAV_CHROMIUM` and a fresh `dist/` (`npm run build:wasm`).
//
// # mutants: written 2026-12-15, not yet run
//
//   - `incremental-compile-per-keystroke` sets the compile debounce to zero, so a
//     burst of six asks for six layouts and the ratchet row goes red.
//   Executable: `node test/mutants.mjs incremental` (needs `KSAV_CHROMIUM`).

import path from "node:path";
import { fileURLToPath } from "node:url";
import { judge } from "./expected.mjs";
import { openApp } from "../pageserve.mjs";
import { importFile, loadFactor, openWindow, retries, settledPreview, showPreview } from "./window.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "../..");
const PROBE = process.argv.includes("--probe");

/** A real sefer, not the largest: `biurim-tos` takes minutes to preview (#378). */
const DOC = path.join(APP, "test/rules/corpus/gittin-perek-1.org");

/**
 * Ratchets, measured with `--probe` on 2026-12-15. They may fall; raising one is
 * a decision about the typing path and belongs in the commit that raises it.
 */
const CAPS = {
  compilesPerBurst: 1,
  lexPerBurst: 10,
  markupPerBurst: 2,
  scansPerPage: 12,
};

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `incremental · ${id}`, ok: !!ok, detail });
  if (ok) console.log(`  ✓ incremental · ${id}`);
  else console.log(`  ✗ incremental · ${id}  — ${detail}`);
};

const app = await openApp({ wait: 1500 });
if (app.skip) {
  console.log(`✗ incremental: no app to open: ${app.skip}`);
  process.exit(1);
}

const { page, errors, close } = await openWindow(app);
const counters = () => page.evaluate(() => (window.__ksavCounters ? window.__ksavCounters() : null));
const delta = (a, b, key) => (a?.[key] ?? 0) - (b?.[key] ?? 0);
const pages = () => page.locator(".page[data-page]").count();

/** Six characters at the end of the document, and what it cost. */
async function burst(text = "שלום12") {
  await page.click(".cm-content");
  await page.keyboard.press("Control+End");
  await page.waitForTimeout(2500);
  const before = await counters();
  await page.keyboard.type(text, { delay: 40 });
  // Not a duration the fence owns: the debounce is allowed to be slow. Six
  // seconds is generous so that a loaded machine asks for *fewer* compiles, never
  // more, and the assertion is one-directional.
  await page.waitForTimeout(6000);
  const after = await counters();
  return {
    compiles: delta(after, before, "compiles"),
    lex: delta(after, before, "lex"),
    scanMiss: delta(after, before, "scanMiss"),
    markup: delta(after, before, "markup"),
    before,
    after,
  };
}

try {
  const failed = await importFile(page, DOC, "importOrg");
  if (failed !== null) {
    record("the document is open", false, `the import did not land: ${failed}`);
    throw new Error("no document");
  }
  await page.waitForTimeout(6000);
  record("the page exposes its work counters", (await counters()) !== null, "window.__ksavCounters is missing (src/counters.ts)");

  // ---- leg A: the source alone ----
  const a = await burst();

  // ---- leg B: a preview on screen, which is the writer's ordinary state ----
  const beforeOpen = await counters();
  await showPreview(page, { load: await loadFactor(page) });
  const settled = await settledPreview(page, { limit: 300_000, load: await loadFactor(page) });
  await page.waitForTimeout(2000);
  const afterOpen = await counters();
  const openScans = delta(afterOpen, beforeOpen, "scanMiss");
  const openPages = settled.pages || (await pages());
  const b = await burst("כתיבה");

  const numbers = { a, b, openScans, openLex: delta(afterOpen, beforeOpen, "lex"), openPages };
  if (PROBE) {
    console.log(JSON.stringify(numbers, null, 2));
  } else {
    // ---- what is acceptable today, and may not get worse ----
    record(
      `a burst of typing asks for at most ${CAPS.compilesPerBurst} layout`,
      a.compiles <= CAPS.compilesPerBurst,
      `${a.compiles} compiles for six characters`,
    );
    record(
      `a burst with a preview on screen asks for at most ${CAPS.compilesPerBurst} layout`,
      b.compiles <= CAPS.compilesPerBurst,
      `${b.compiles} compiles for five characters`,
    );
    record(`a burst lexes at most ${CAPS.lexPerBurst} times`, a.lex <= CAPS.lexPerBurst, `${a.lex} lexer passes`);
    record(
      `a burst walks the markup at most ${CAPS.markupPerBurst} times`,
      a.markup <= CAPS.markupPerBurst,
      `${a.markup} whole-document walks`,
    );
    record(
      `opening a preview takes at most ${CAPS.scansPerPage} whole-document scans per page`,
      openScans <= CAPS.scansPerPage * Math.max(1, openPages),
      `${openScans} scans for ${openPages} pages`,
    );

    // ---- and the target: a keystroke costs what changed, not the document ----
    record(
      "typing takes no whole-document scan",
      a.scanMiss === 0,
      `${a.scanMiss} whole-document scans for six characters (120 KB) — the typing path re-derives the document instead of being told what changed (#445)`,
    );
    record("typing threw nothing", errors.length === 0, errors.slice(0, 3).join(" | "));
    record("no click in this run needed a second try", retries() === 0, `${retries()} click(s) had to be made twice`);
  }
} finally {
  await close();
  await app.close();
}

if (PROBE) process.exit(0);
const red = judge("incremental", results, { complete: true });
console.log(`\nincremental: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red`);
process.exit(red ? 1 : 0);
