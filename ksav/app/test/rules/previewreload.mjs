// The preview is the same after a reload (TEST-STAGES 5 D).
//
//   node test/rules/previewreload.mjs            every corpus document
//   node test/rules/previewreload.mjs <filter>   the documents whose name has it
//
// # Why
//
// `browser-survives` asks that the source boxes draw the same lines after a
// reload. `browser-arrangement` asks that the boxes come back. Nothing asked
// whether the preview comes back with the same pages, drawn the same, at the
// page the writer was reading.
//
// # What it does
//
// Each corpus document but `biurim-tos` (#378: its preview takes minutes) is
// imported in a window of its own. A preview box is opened the way a writer
// opens one: ◫, then the mode line's *preview* (`showPreview`). The box is
// scrolled to its middle and the page reloaded. Per document:
//
//   - the window still has its preview box;
//   - the preview has as many pages as before;
//   - every page drawn both times is drawn the same (its SVG, hashed);
//   - nothing threw.
//
// One check over all of them: each preview longer than its box is back within
// 24 px of where it was. It is red under #433 (places are kept in memory only).
//
// Needs: `KSAV_CHROMIUM` and a fresh `dist/` (`npm run build:wasm`).
//
// # mutants: verified 2026-12-15 — 1 killed, 0 survived
//
//   - `previewreload-boot-drops-the-window` makes the boot ignore the stored
//     tabs and open the document's own layout, as a lost arrangement would. Run
//     on `synth-long-note`, the preview box is gone after the reload.
//   Executable: `node test/mutants.mjs previewreload` (needs `KSAV_CHROMIUM`).
//
// # What a window that throws costs
//
// A click that times out used to end the run: the first full run died on
// `chabura-aw` in `fileMenu` and the thirteen documents after it were never
// reached or mentioned. Now a document that throws is one red — its import did
// not land — and the run carries on, which is the difference between a flake and
// a green over thirteen documents nobody looked at.

import { corpus } from "./corpus.mjs";
import * as budget from "./budget.mjs";
import { judge } from "./expected.mjs";
import { openApp } from "../pageserve.mjs";
import { importFile, loadFactor, openWindow, retries, settledPreview, showPreview } from "./window.mjs";

const FILTER = process.argv[2] ?? "";
/**
 * Documents whose *preview* cannot settle inside this fence's own limit, with the
 * measurement that says so. Not a cost class — `budget.mjs` rotates the heavy
 * documents — this is for the ones that genuinely do not finish: `biurim-tos` is
 * 587 KB, and its preview is the walk #445 measures (212 whole-document walks
 * for a 27-page sefer, five times the text here).
 */
const PREVIEW_CEILING = new Map([
  ["biurim-tos", "587 KB; its preview does not settle in five minutes — the walk #445 measures, at five times the text"],
]);
const WANTED = corpus().filter((d) => d.name.includes(FILTER) && !PREVIEW_CEILING.has(d.name));
const population = budget.expensiveNow(WANTED);
const DOCS = population.now;
const NEAR = 24;

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `previewreload · ${id}`, ok: !!ok, detail });
  if (ok) console.log(`  ✓ previewreload · ${id}`);
};

/** The preview box as it stands: its place, its range, and each page's SVG hashed (null: not drawn). Run in the page. */
const SNAP = () => {
  const hash = (s) => {
    let x = 0;
    for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) | 0;
    return x;
  };
  const host = document.querySelector(".preview-host");
  if (!host) return null;
  const pages = [...host.querySelectorAll(".page[data-page]")].map((p) => {
    const svg = p.querySelector("svg");
    return svg ? hash(svg.outerHTML) : null;
  });
  return { top: Math.round(host.scrollTop), max: Math.round(host.scrollHeight - host.clientHeight), pages };
};

const app = await openApp({ wait: 1500 });
if (app.skip) {
  console.log(`✗ previewreload: no app to open: ${app.skip}`);
  process.exit(1);
}

/** Import, open a preview, scroll it to its middle, reload: the box before and after. */
async function aroundReload(doc) {
  const { page, errors, close } = await openWindow(app);
  try {
    const failed = await importFile(page, doc.org, "importOrg");
    if (failed !== null) return { failed: `the import did not land: ${failed}`, errors };
    // This machine, now: a fixed timeout assumes an idle box, and on 2026-12-15 a
    // busy one turned five green documents red (`loadFactor`).
    const load = await loadFactor(page);
    await showPreview(page, { load });
    // Five minutes, not three: photography2 renders 138 pages, and under load
    // three was not enough for the first compile of it (the corpus run of
    // 2026-12-15 called that "no preview pages").
    const first = await settledPreview(page, { limit: 300_000, load });
    if (!first.pages) return { failed: `no preview pages: ${first.text}`, errors };
    await page.evaluate(() => {
      const h = document.querySelector(".preview-host");
      h.scrollTop = Math.round((h.scrollHeight - h.clientHeight) / 2);
    });
    // Long enough for the scroll to be taken as the writer's, and kept if it is.
    await page.waitForTimeout(1500);
    const before = await page.evaluate(SNAP);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(1500);
    await settledPreview(page, { limit: 120_000, load });
    await page.waitForTimeout(1500);
    return { before, after: await page.evaluate(SNAP), errors };
  } catch (e) {
    // A click that times out is one document's answer, not the end of the run:
    // before this, a window whose import never landed killed all fifteen and
    // said nothing about the fourteen it never reached (2026-12-15, chabura-aw).
    // Playwright's first line is "Timeout 10000ms exceeded"; the line that says
    // *what* it was waiting for is the one worth keeping.
    const why = String(e?.message ?? e)
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^(Timeout|waiting for|locator\.|strict mode)/u.test(l))
      .slice(0, 2)
      .join(" | ");
    return { failed: `the window threw: ${why || String(e?.message ?? e).split("\n")[0]}`, errors };
  } finally {
    await close();
  }
}

console.log(`  ${budget.populationNote("previewreload", POPULATION)}`);
record("the population measured this push", true, budget.populationNote("previewreload", population));
console.log(`previewreload: ${DOCS.length} documents (left out: ${[...PREVIEW_CEILING].map(([n, why]) => `${n}, ${why}`).join("; ")})`);
const lost = [];
let scrolled = 0;
try {
  for (const doc of DOCS) {
    const r = await aroundReload(doc);
    record(`${doc.name} · imports and shows a preview`, !r.failed, r.failed ?? "");
    if (r.failed) continue;
    const { before, after } = r;
    record(`${doc.name} · the window still has its preview box`, !!after, "no .preview-host after the reload");
    if (after) {
      record(`${doc.name} · the preview has as many pages as before`, after.pages.length === before.pages.length,
        `${before.pages.length} pages before, ${after.pages.length} after`);
      const differ = before.pages.flatMap((h, i) => (h !== null && after.pages[i] != null && h !== after.pages[i] ? [i + 1] : []));
      const both = before.pages.filter((h, i) => h !== null && after.pages[i] != null).length;
      record(`${doc.name} · every page drawn both times is drawn the same`, both > 0 && differ.length === 0,
        both ? `page(s) ${differ.join(", ")} differ` : "no page was drawn both times");
      if (before.max > NEAR) {
        scrolled++;
        if (Math.abs(after.top - before.top) > NEAR) lost.push(`${doc.name} ${before.top}→${after.top}`);
      }
    }
    record(`${doc.name} · nothing threw`, r.errors.length === 0, r.errors.join(" | "));
  }
  if (scrolled) record("every preview is back at the place it was reloaded at", lost.length === 0, lost.join("; "));
  // A retry keeps this fence green through load, and it is still something that
  // went wrong: a click that needed a second press is counted, and this row may
  // only fall (`window.mjs retries`).
  record("no click in this run needed a second try", retries() === 0, `${retries()} click(s) had to be made twice`);
} finally {
  await app.close();
}

const red = judge("previewreload", results, { complete: !FILTER, deferred: population.deferred.map((d) => d.name) });
console.log(`\npreviewreload: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red`);
process.exit(red ? 1 : 0);
