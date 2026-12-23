// The PDF runs the document's way (TEST-STAGES 5 G).
//
//   node test/rules/pdfdir.mjs            all of it
//   node test/rules/pdfdir.mjs <filter>   the checks whose id has it
//
// # Why
//
// - `browser-direction` checks the preview's direction, not the file a writer sends.
// - An English page set right to left is still readable, so nothing else would notice.
//
// # What it does
//
// - Builds each document with the release binary (`--engine typst`) and reads
//   the PDF's lines.
// - Measures the **short lines** (under 60% of the text width): the last line
//   of a paragraph, a heading, a short item.
// - Those sit at the start edge: left in an ltr document, right in an rtl one.
//   Per document, more short lines must touch the start edge than the far one.
// - Documents:
//   - the corpus rows with a `dir`, except two that say nothing about direction:
//     `shas-2-tables` (an rtl table wraps its last columns' cells on the left)
//     and `synth-nested-lists` (every line indented);
//   - prose, headings, a list and notes, in English and in Hebrew.
// - The direction is set from the language and not guessed, so #404 does not
//   reach this rule.
//
// Measured 2026-12-14: corpus rtl rows 88–100% right, ltr rows 95–100% left.
//
// # mutants: verified 2026-12-14 — 1 killed
//
// - `pdfdir-ltr-typeset-rtl`: the Typst prelude (engine
//   `src/lang/prelude.rs`) passes `rtl` for an ltr document → the English
//   rows go red. Rebuilds with `npm run build:engine` (cargo, minutes).
//   Run: `node test/mutants.mjs pdfdir`.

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

const FILTER = process.argv[2] ?? "";
const SILENT = new Map([
  ["shas-2-tables", "an rtl table wraps its last columns' cells on the left"],
  ["synth-nested-lists", "every line is indented"],
]);

const bin = path.join(KSAV, "engine/target/release/ksav");
if (!existsSync(bin)) {
  console.log("✗ pdfdir: no ksav binary: build it with `cargo build --release` in ksav/engine");
  process.exit(1);
}
const engine = await engineServer();
if (!engine) {
  console.log("✗ pdfdir: no ksav binary: build it with `cargo build --release` in ksav/engine");
  process.exit(1);
}
// The Org reader is the engine's `format` service (#442), not `src/org.ts`.
const formats = await formatsFor(engine);
const work = mkdtempSync(path.join(tmpdir(), "ksav-pdfdir-"));

// ---- shapes ----------------------------------------------------------------

const WORDS = {
  en: {
    para: "We met in the morning and we learned the chapter slowly, line by line, until every word was clear to all of us and nobody had a question left to ask. Then we went home.",
    head: "The first chapter",
    item: "A long item in the list that runs past the end of one line and wraps onto a second line before it stops.",
    note: "See the commentary there.",
  },
  he: {
    para: "נפגשנו בבוקר ולמדנו את הפרק לאט, שורה אחר שורה, עד שכל מילה הייתה ברורה לכולנו ולא נשארה לאף אחד שאלה לשאול. אחר כך הלכנו הביתה.",
    head: "הפרק הראשון",
    item: "פריט ארוך ברשימה שעובר את סוף השורה הראשונה וממשיך לשורה שנייה לפני שהוא נגמר.",
    note: "עיין שם בפירוש.",
  },
};

const SHAPES = {
  prose: (w) => `${w.para}\n\n${w.head}.\n\n${w.para}\n`,
  headings: (w) => `* ${w.head}\n\n${w.para}\n\n** ${w.head}\n\n${w.para}\n`,
  list: (w) => `${w.para}\n\n- ${w.item}\n- ${w.item}\n- ${w.item}\n`,
  notes: (w) => `${w.para}[fn:1]\n\n${w.para}[fn:2]\n\n[fn:1] ${w.note}\n\n[fn:2] ${w.note}\n`,
};

// ---- measuring ---------------------------------------------------------------

/** Build one Org text with the given direction; the share of short lines at each edge. */
async function measure(name, org, dir) {
  const { body } = await formats.fromOrg(org);
  const out = path.join(work, name.replace(/[^\w-]+/gu, "_"));
  mkdirSync(out, { recursive: true });
  const file = path.join(out, "doc.ksav");
  writeFileSync(file, JSON.stringify({ format: "ksav-document", title: "doc", body, config: { dir } }));
  const done = spawnSync(bin, [file, out, "--engine", "typst"], { encoding: "utf8", timeout: 10 * 60_000 });
  const pdf = path.join(out, "doc.pdf");
  if (done.status !== 0 || !existsSync(pdf)) return { failed: (done.stderr || done.stdout || "").trim().split("\n").slice(-2).join(" / ") };
  let left = 0;
  let right = 0;
  let short = 0;
  for (const runs of readPdf(pdf)) {
    // A line is the runs at one height that hold a letter. A run's end is
    // estimated from its glyphs: half an em each, which is enough to tell a
    // short line from a full one.
    const lines = new Map();
    for (const r of runs) {
      if (!/\p{L}/u.test(r.text)) continue;
      const y = Math.round(r.y);
      if (!lines.has(y)) lines.set(y, []);
      lines.get(y).push(r);
    }
    const spans = [...lines.values()].map((l) => ({ from: Math.min(...l.map((r) => r.x)), to: Math.max(...l.map((r) => r.x + r.glyphs * r.size * 0.5)) }));
    if (!spans.length) continue;
    const L = Math.min(...spans.map((s) => s.from));
    const R = Math.max(...spans.map((s) => s.to));
    const width = R - L;
    for (const s of spans) {
      if (s.to - s.from > 0.6 * width) continue;
      short++;
      if (s.from - L < 0.1 * width) left++;
      if (R - s.to < 0.1 * width) right++;
    }
  }
  return { short, left, right };
}

const results = [];
function check(id, dir, m) {
  const full = `pdfdir · ${id}`;
  if (FILTER && !full.includes(FILTER)) return;
  const start = dir === "ltr" ? m.left : m.right;
  const far = dir === "ltr" ? m.right : m.left;
  const ok = !m.failed && start > far;
  results.push({ id: full, ok, detail: m.failed ?? `${m.short} short lines: ${m.left} at the left edge, ${m.right} at the right` });
  if (ok) console.log(`  ✓ ${full}   (${m.left} left, ${m.right} right of ${m.short})`);
}

// `biurim-tos` was excluded here for its size; it is the largest real sefer in the
// corpus, so it is measured on its rotation instead (`budget.mjs`).
const POPULATION = budget.expensiveNow(corpus().filter((d) => d.dir && !SILENT.has(d.name)));
for (const doc of POPULATION.now) {
  if (FILTER && !`pdfdir · corpus · ${doc.name} runs ${doc.dir}`.includes(FILTER)) continue;
  check(`corpus · ${doc.name} runs ${doc.dir}`, doc.dir, await measure(doc.name, readFileSync(doc.org, "utf8"), doc.dir));
}
for (const [shape, make] of Object.entries(SHAPES)) {
  for (const [lang, dir, word] of [["en", "ltr", "English"], ["he", "rtl", "Hebrew"]]) {
    const id = `${shape} · in ${word} runs ${dir}`;
    if (FILTER && !`pdfdir · ${id}`.includes(FILTER)) continue;
    check(id, dir, await measure(`${shape}-${lang}`, make(WORDS[lang]), dir));
  }
}

const red = judge("pdfdir", results, { complete: !FILTER });
console.log(`\npdfdir: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red`);
process.exit(red ? 1 : 0);
