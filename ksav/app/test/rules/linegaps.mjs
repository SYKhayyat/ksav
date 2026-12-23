// No two printed lines collide (TEST-STAGES 6 E).
//
//   node test/rules/linegaps.mjs            every template and corpus document
//   node test/rules/linegaps.mjs <filter>   the documents whose name has it
//
// # Why
//
// - A line set on top of the one above it is still text: every text check
//   passes. Only its place on the page shows it (#424: the Article's closing
//   source line 6.7pt under the last body line).
//
// # What it does
//
// - Builds each document with the release binary (`--engine typst`) and reads
//   the PDF's runs per page (`pdf.mjs`).
// - A line is the runs with a letter whose baselines are within half the
//   smaller size of each other, so nikud joins its line and a small line is
//   not merged into a big heading. Lines with under three letters are left
//   out (a page number, a lone marker).
// - For each pair of lines one above the other that overlap across the page,
//   the gap is the baseline distance over the lower line's size. It must be
//   at least 0.8.
// - Documents: the templates and the whole corpus. The heavy documents (over
//   64 KB) come round on a rotation, one quarter of them per push (`budget.mjs`),
//   so no push pays for `biurim-tos`' 587 KB and no document is dropped.
//
// Measured 2026-12-15: body 1.41, notes 1.16, headings over body 1.04–1.32,
// commentary bands 0.91 (10.8pt on a 10pt step, by design), kesubah 0.88
// (14.2pt over 12pt); the Article's closing source 0.66 (#424).
//
// # mutants: `linegaps-body-leading-negative` — verified 2026-12-15, killed
//   (prelude.rs leading −1.2em → letter-en red)

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { corpus } from "./corpus.mjs";
import * as budget from "./budget.mjs";
import { KSAV, engineServer } from "./engine.mjs";
import { formatsFor } from "./formats.mjs";
import { judge } from "./expected.mjs";
import { readPdf } from "./pdf.mjs";

const FILTER = process.argv[2] ?? "";
const LEAST = 0.8;

const bin = path.join(KSAV, "engine/target/release/ksav");
if (!existsSync(bin)) {
  console.log("✗ linegaps: no ksav binary: build it with `cargo build --release` in ksav/engine");
  process.exit(1);
}
const engine = await engineServer();
if (!engine) {
  console.log("✗ linegaps: no ksav binary: build it with `cargo build --release` in ksav/engine");
  process.exit(1);
}
// The Org reader is the engine's `format` service (#442), not `src/org.ts`.
const formats = await formatsFor(engine);
const work = mkdtempSync(path.join(tmpdir(), "ksav-linegaps-"));

const templates = path.join(KSAV, "engine/templates");
// The heavy documents come round a quarter at a time (`budget.mjs`); the judge is
// told which are away, so a listed check cannot look like a stale claim.
const POPULATION = budget.expensiveNow(corpus());
const DOCS = [
  ...readdirSync(templates)
    .filter((f) => f.endsWith(".ksav"))
    .sort()
    .map((f) => ({ name: `template ${f.replace(/\.ksav$/, "")}`, body: readFileSync(path.join(templates, f), "utf8") })),
  // The corpus is a population, not a sample: every document is measured, and the
  // heavy ones (over 64 KB) rotate through this fence one quarter of the corpus per
  // push rather than being dropped (`budget.mjs`). `biurim-tos` used to be filtered
  // out here, which made 44% of the corpus' bytes unmeasured in this rule.
  ...(await Promise.all(POPULATION.now.map(async (d) => ({ name: d.name, body: (await formats.fromOrg(readFileSync(d.org, "utf8"))).body, dir: d.dir })))),
].filter((d) => d.name.includes(FILTER));

/** The page's lines, top to bottom: `{ y, size, x0, x1, letters, text }`. */
function lines(runs) {
  const out = [];
  for (const r of runs.filter((r) => /\p{L}/u.test(r.text)).sort((a, b) => b.y - a.y)) {
    const x1 = r.x + r.glyphs * r.size * 0.5;
    const n = (r.text.match(/\p{L}/gu) ?? []).length;
    const l = out.find((l) => Math.abs(l.y - r.y) < 0.5 * Math.min(l.size, r.size));
    if (l) Object.assign(l, { size: Math.max(l.size, r.size), x0: Math.min(l.x0, r.x), x1: Math.max(l.x1, x1), letters: l.letters + n, text: l.text + r.text });
    else out.push({ y: r.y, size: r.size, x0: r.x, x1, letters: n, text: r.text });
  }
  return out.filter((l) => l.letters >= 3).sort((a, b) => b.y - a.y);
}

/** The tightest gap in the PDF, or why there is none. */
function tightest(doc) {
  const stem = doc.name.replace(/\W+/g, "_");
  const out = path.join(work, stem);
  mkdirSync(out, { recursive: true });
  const file = path.join(out, `${stem}.ksav`);
  writeFileSync(file, JSON.stringify({ format: "ksav-document", title: stem, body: doc.body, config: doc.dir ? { dir: doc.dir } : {} }));
  const done = spawnSync(bin, [file, out, "--engine", "typst"], { encoding: "utf8", timeout: 10 * 60_000 });
  const pdf = path.join(out, `${stem}.pdf`);
  if (done.status !== 0 || !existsSync(pdf)) return { failed: (done.stderr || done.stdout || "").trim().split("\n").slice(-2).join(" / ") };
  let worst = null;
  readPdf(pdf).forEach((runs, p) => {
    const ls = lines(runs);
    for (let i = 1; i < ls.length; i++) {
      const [a, b] = [ls[i - 1], ls[i]];
      if (b.x1 < a.x0 || a.x1 < b.x0) continue;
      const ratio = (a.y - b.y) / b.size;
      if (!worst || ratio < worst.ratio) worst = { ratio, page: p + 1, a, b };
    }
  });
  return worst ? { worst } : { failed: "no two lines one above the other" };
}

const results = [];
for (const doc of DOCS) {
  const id = `linegaps · ${doc.name} · no line collides with the one above`;
  try {
    const m = tightest(doc);
    const w = m.worst;
    const ok = !m.failed && w.ratio >= LEAST;
    const detail =
      m.failed ??
      `tightest ${w.ratio.toFixed(2)} on p${w.page}: a ${w.b.size.toFixed(1)}pt line ${(w.a.y - w.b.y).toFixed(1)}pt under a ${w.a.size.toFixed(1)}pt one (least ${LEAST})`;
    results.push({ id, ok, detail });
    if (ok) console.log(`  ✓ ${id}   (${w.ratio.toFixed(2)})`);
  } catch (e) {
    results.push({ id, ok: false, detail: `threw: ${e.message}` });
  }
}

const red = judge("linegaps", results, { complete: !FILTER, deferred: POPULATION.deferred.map((d) => d.name) });
console.log(`\nlinegaps: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red`);
process.exit(red ? 1 : 0);
