// Bold and italic print as the ribbon says they are (TEST-STAGES 4 C).
//
//   node test/rules/marksprint.mjs            every corpus document and template
//   node test/rules/marksprint.mjs <filter>   the documents whose name has it
//
// # Why
//
// - The ribbon's B and I are lit from the markup around the caret
//   (`pressed.ts` `wrappersIn`), not from what the engine sets. Two answers to
//   "is this word bold": the ribbon's and the page's. Nothing compared them.
//
// # What it does
//
// - The ribbon's side: every word of the document's text, with the wrappers
//   `wrappersIn` gives at it. A word in `#הדגשה` is bold; in `#נטוי`, italic.
//   Command names and argument lists are not words of the text.
// - The page's side: the PDF from the release binary (`--engine typst`), read
//   with `pdf.mjs`. A printed word is bold when its face is a Bold one, and
//   italic when it is slanted (Typst slants a face with no italic, as the
//   Hebrew ones are).
// - Words are letters only, compared as counts per word, so the order a line
//   is read in does not matter.
// - Per document, three checks:
//   - every bold word prints bold;
//   - every italic word prints italic;
//   - a word the source never puts inside a command does not print italic.
//   Bold the other way is not asked: headings print bold with no `#הדגשה`, and
//   `#מקור`, `#גמרא` and `#פסוק` print italic by their style (ksav.typ `_ks_skew`); whether I should light there is #432.
// - A failing word is shown with its wrappers in the source and its face on
//   the page: `ברוך [הדגשה < מרכז → FrankRuhlHofshi-Regular]`.
// - Documents: the whole corpus and the templates; the heavy documents rotate
//   (`budget.mjs`), so `biurim-tos` is measured once every four pushes rather than
//   never.
//
// # Found
//
// - #425: the PDF text layer doubles pointed clusters (kesubah).
// - #426: B stays lit in a note whose call is inside bold (sikkum-basar-chalav).
// - #405: a `(` in a body takes the `]`, and I stays lit to the end of the
//   document (photography2).
//
// # mutants: `marksprint-italic-upright` — verified 2026-12-15, killed
//   (ksav.typ #נטוי = body → sikkum italic red)

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { corpus } from "./corpus.mjs";
import * as budget from "./budget.mjs";

import { APP, KSAV, engineServer } from "./engine.mjs";
import { formatsFor } from "./formats.mjs";
import { judge } from "./expected.mjs";
import { readPdf } from "./pdf.mjs";

const FILTER = process.argv[2] ?? "";

const bin = path.join(KSAV, "engine/target/release/ksav");
if (!existsSync(bin)) {
  console.log("✗ marksprint: no ksav binary: build it with `cargo build --release` in ksav/engine");
  process.exit(1);
}
const appOut = path.join(APP, ".tmp-test", "marksprint-app.mjs");
await build({
  stdin: {
    contents:
      'export { scan } from "./src/spans"; ' +
      'export { wrappersIn } from "./src/pressed"; export { bothSpellings } from "./src/engine.gen";',
    resolveDir: APP,
    loader: "ts",
  },
  outfile: appOut,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "error",
});
const { scan, wrappersIn, bothSpellings } = await import(pathToFileURL(appOut).href);
const engine = await engineServer();
if (!engine) {
  console.log("✗ marksprint: no ksav binary: build it with `cargo build --release` in ksav/engine");
  process.exit(1);
}
// The Org reader is the engine's `format` service (#442), not `src/org.ts`.
const formats = await formatsFor(engine);
const BOLD = new Set(bothSpellings("הדגשה"));
const ITALIC = new Set(bothSpellings("נטוי"));
const work = mkdtempSync(path.join(tmpdir(), "ksav-marksprint-"));

const templates = path.join(KSAV, "engine/templates");
// The heavy documents come round a quarter at a time (`budget.mjs`); the judge is
// told which are away, so a listed check cannot look like a stale claim.
const POPULATION = budget.expensiveNow(corpus());
const DOCS = [
  // Every corpus document, heavy ones on their rotation (`budget.mjs`): the 587 KB
  // sefer used to be filtered out of this rule, so a third of the corpus had no
  // measure of what a printed mark looks like.
  ...(await Promise.all(POPULATION.now.map(async (d) => ({ name: d.name, body: (await formats.fromOrg(readFileSync(d.org, "utf8"))).body, dir: d.dir })))),
  ...readdirSync(templates)
    .filter((f) => f.endsWith(".ksav"))
    .sort()
    .map((f) => ({ name: `template ${f.replace(/\.ksav$/, "")}`, body: readFileSync(path.join(templates, f), "utf8") })),
].filter((d) => d.name.includes(FILTER));

// ---- words ---------------------------------------------------------------

/** The words of a text, letters only: nikud and marks go, so a pointed word is its letters. */
const WORD = /[\p{L}\p{M}]+/gu;
const letters = (w) => w.replace(/\p{M}/gu, "");
const hebrew = (w) => /[א-ת]/u.test(w);

const add = (bag, w) => bag.set(w, (bag.get(w) ?? 0) + 1);
/** What is in `need` and not in `have`, count for count. */
function missing(need, have) {
  const out = [];
  for (const [w, n] of need) for (let k = (have.get(w) ?? 0); k < n; k++) out.push(w);
  return out;
}

/** The ribbon's side: the bold and the italic words, and every word, of the source. */
function sourceWords(body) {
  const s = scan(body);
  const args = s.nodes.filter((n) => n.args).map((n) => [n.args.from, n.args.to]);
  const bold = new Map(), italic = new Map(), all = new Map(), where = new Map(), wrapped = new Set();
  for (const m of body.matchAll(WORD)) {
    const at = m.index;
    if (body[at - 1] === "#") continue; // a command's name
    if (args.some(([a, b]) => at >= a && at < b)) continue; // its arguments
    const w = letters(m[0]);
    if (!w) continue;
    const names = wrappersIn(s, at).map((x) => x.name);
    add(all, w);
    if (!where.has(w) || where.get(w) === "plain") where.set(w, names.length ? names.join(" < ") : "plain");
    if (names.length) wrapped.add(w);
    if (names.some((n) => BOLD.has(n))) add(bold, w);
    if (names.some((n) => ITALIC.has(n))) add(italic, w);
  }
  return { bold, italic, all, where, wrapped };
}

/**
 * A pointed line comes one glyph cluster to a run (`ינִ`, `אֲ`, ` ה` …), so a word
 * is whole only once its runs are put back together: consecutive runs on one
 * line, in one face and one slant, are one run.
 */
function joined(runs) {
  const out = [];
  let prev = null;
  for (const r of runs) {
    // Each glyph of a cluster carries the whole cluster's text: `בֶּ` is drawn
    // as a letter, a dagesh and a segol, three runs that all say `בֶּ`, at one x.
    const again = prev && prev.text === r.text && Math.abs(prev.x - r.x) < r.size * 0.3 && Math.abs(prev.y - r.y) < r.size;
    prev = r;
    if (again) continue;
    // Only a run that starts where the one before it ends: runs of one line
    // also come out of order (` רשב`, then `הרוהט ` to its left), and gluing
    // those makes one word of two.
    const last = out.at(-1), ahead = r.x - (last?.atX ?? 0);
    if (last && last.font === r.font && last.slant === r.slant && last.size === r.size && Math.abs(last.y - r.y) < r.size / 2 &&
        ahead > -0.3 * r.size && ahead < last.atGlyphs * r.size + 0.3 * r.size)
      Object.assign(last, { text: last.text + r.text, atX: r.x, atGlyphs: r.glyphs });
    else out.push({ ...r, atX: r.x, atGlyphs: r.glyphs });
  }
  return out;
}

/** The page's side: the bold and the slanted words of the PDF, or why there are none. */
function printedWords(doc) {
  const stem = doc.name.replace(/\W+/g, "_");
  const out = path.join(work, stem);
  mkdirSync(out, { recursive: true });
  const file = path.join(out, `${stem}.ksav`);
  writeFileSync(file, JSON.stringify({ format: "ksav-document", title: stem, body: doc.body, config: doc.dir ? { dir: doc.dir } : {} }));
  const done = spawnSync(bin, [file, out, "--engine", "typst"], { encoding: "utf8", timeout: 10 * 60_000 });
  const pdf = path.join(out, `${stem}.pdf`);
  if (done.status !== 0 || !existsSync(pdf)) return { failed: (done.stderr || done.stdout || "").trim().split("\n").slice(-2).join(" / ") };
  const bold = new Map(), italic = new Map(), face = new Map();
  for (const runs of readPdf(pdf))
    for (const r of joined(runs))
      // A note that begins with U+200F carries it on its first glyph, inside
      // the word once the letters are turned round: it is not a letter.
      for (const m of r.text.replace(/\p{Cf}/gu, "").matchAll(WORD)) {
        // Hebrew comes in drawing order, right to left: its letters reversed.
        let w = letters(m[0]);
        if (hebrew(w)) w = [...w].reverse().join("");
        if (!w) continue;
        if (!face.has(w)) face.set(w, `${r.font}${Math.abs(r.slant) > 0.05 ? " slanted" : ""}`);
        if (/Bold|Black|Heavy|Semibold/i.test(r.font)) add(bold, w);
        if (Math.abs(r.slant) > 0.05 || /Italic|Oblique/i.test(r.font)) add(italic, w);
      }
  return { bold, italic, face };
}

// ---- checks --------------------------------------------------------------

const results = [];
const record = (id, ok, detail = "") => {
  const full = `marksprint · ${id}`;
  results.push({ id: full, ok: !!ok, detail });
  if (ok) console.log(`  ✓ ${full}${detail ? `   (${detail})` : ""}`);
};
/** The first few words, each with where the source has it and what face the page gives it. */
const show = (ws, src, pdf) =>
  `${ws.length}: ` +
  [...new Set(ws)].slice(0, 4).map((w) => `${w} [${src.where.get(w) ?? "?"} → ${pdf.face.get(w) ?? "not printed"}]`).join(", ") +
  (new Set(ws).size > 4 ? ", …" : "");

for (const doc of DOCS) {
  try {
    const src = sourceWords(doc.body);
    const pdf = printedWords(doc);
    if (pdf.failed) {
      record(`${doc.name} · the PDF builds`, false, pdf.failed);
      continue;
    }
    const nb = [...src.bold.values()].reduce((a, b) => a + b, 0);
    const ni = [...src.italic.values()].reduce((a, b) => a + b, 0);
    const lostBold = missing(src.bold, pdf.bold);
    record(`${doc.name} · every bold word prints bold`, !lostBold.length, lostBold.length ? `printed upright or light, ${show(lostBold, src, pdf)}` : `${nb} words`);
    const lostItalic = missing(src.italic, pdf.italic);
    record(`${doc.name} · every italic word prints italic`, !lostItalic.length, lostItalic.length ? `printed upright, ${show(lostItalic, src, pdf)}` : `${ni} words`);
    // Only words the source never puts inside a command: `#מקור`, `#גמרא` and
    // `#פסוק` slant by their style, as headings are bold by theirs.
    const stray = missing(pdf.italic, src.italic).filter((w) => src.all.has(w) && !src.wrapped.has(w));
    record(`${doc.name} · a word outside every command prints upright`, !stray.length, stray.length ? `slanted with no #נטוי, ${show(stray, src, pdf)}` : "");
  } catch (e) {
    record(`${doc.name} · nothing threw`, false, e.stack?.split("\n").slice(0, 2).join(" / "));
  }
}

const red = judge("marksprint", results, { complete: !FILTER, deferred: POPULATION.deferred.map((d) => d.name) });
console.log(`\nmarksprint: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red`);
process.exit(red ? 1 : 0);
