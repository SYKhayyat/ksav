// 3 D, showing the input survives: what a document draws right after its
// import is what it draws after a reload.
//
// For every corpus document, imported through File ▸ Import from Org into a
// window that had the start document open:
// - the word count right after the import is the count after a reload (#347);
// - every pane draws the same top lines after the reload: their text, their
//   `pm-` classes and their note chips, each pane scrolled to its top. Lines
//   both drawings reach are compared, as the viewport may draw one more.
//
// Expected reds are in `expected.mjs` under `survives`, by document.
//
// # mutants: verified 2026-12-14 — 1 killed (`--apart`)

import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";
import { openApp } from "../pageserve.mjs";
import { openWindow, importFile } from "./window.mjs";

const FILTER = process.argv[2];
const DOCS = corpus().filter((d) => !FILTER || d.name.includes(FILTER));
const LINES = 40;

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `survives · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} survives · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** Scroll every pane to its top. Run in the page. */
const TOP = () => {
  for (const s of document.querySelectorAll("[data-pane] .cm-scroller")) s.scrollTop = 0;
};

/**
 * Each pane's first drawn lines, as one string per line: its text, then the
 * `pm-` classes in it, then its chip count. Keyed by the pane's position, as
 * a reload may give panes new ids. Run in the page.
 */
const DRAWN = (n) =>
  [...document.querySelectorAll("[data-pane]")].map((pane) =>
    [...pane.querySelectorAll(".cm-line")].slice(0, n).map((line) => {
      const pm = new Set();
      for (const e of [line, ...line.querySelectorAll("*")])
        for (const c of e.classList) if (c.startsWith("pm-") && c !== "pm-fn") pm.add(c);
      const chips = line.querySelectorAll(".pm-fn").length;
      return `${line.textContent} | ${[...pm].sort().join(" ")} | ${chips}`;
    }),
  );

const COUNT = () => document.getElementById("wordcount")?.textContent ?? "";

/** The first place two drawings part. */
const parting = (a, b) => {
  if (a.length !== b.length) return `${a.length} panes, then ${b.length}`;
  for (let p = 0; p < a.length; p++) {
    // CodeMirror draws as far as the viewport reaches, a line more or less.
    const n = Math.min(a[p].length, b[p].length);
    if (n < Math.min(10, Math.max(a[p].length, b[p].length))) return `pane ${p + 1}: ${a[p].length} lines drawn, then ${b[p].length}`;
    for (let i = 0; i < n; i++)
      if (a[p][i] !== b[p][i]) return `pane ${p + 1}, line ${i + 1}: «${(a[p][i] ?? "").slice(0, 60)}» then «${(b[p][i] ?? "").slice(0, 60)}»`;
  }
  return null;
};

const settle = async (page) => {
  await page.waitForFunction(() => document.querySelector("[data-pane] .cm-content")?.cmView, null, { timeout: 30_000 });
  await page.waitForTimeout(2000);
  await page.evaluate(TOP);
  await page.waitForTimeout(500);
};

const app = await openApp({ wait: 1500 });
if (app.skip) {
  console.log(`✗ survives: no app to open: ${app.skip}`);
  process.exit(1);
}

try {
  for (const doc of DOCS) {
    const { page, errors, close } = await openWindow(app);
    const N = doc.name;
    try {
      const failed = await importFile(page, doc.org, "importOrg").catch((e) => String(e?.message ?? e).split("\n")[0]);
      record(`${N} · imports`, failed === null, failed ?? "");
      if (failed !== null) continue;
      await settle(page);
      const count = await page.evaluate(COUNT);
      const drawn = await page.evaluate(DRAWN, LINES);
      await page.reload({ waitUntil: "networkidle" });
      await settle(page);
      const countAfter = await page.evaluate(COUNT);
      const drawnAfter = await page.evaluate(DRAWN, LINES);
      console.log(`    ${N}: ${drawn.length} pane(s), «${countAfter}»`);
      record(`${N} · the count after the import is the count after a reload (#347)`, count === countAfter, `«${count}», then «${countAfter}»`);
      const part = parting(drawn, drawnAfter);
      record(`${N} · a reload draws the same lines`, part === null, part ?? "");
      record(`${N} · nothing threw`, errors.length === 0, errors.slice(0, 3).join(" | "));
    } catch (e) {
      record(`${N} · the walk finished`, false, String(e.message ?? e).split("\n")[0]);
    } finally {
      await close();
    }
  }
} finally {
  await app.close();
}

const red = judge("survives", results, { complete: !FILTER });
process.exit(red ? 1 : 0);
