// Both spellings of a command print the same PDF (TEST-STAGES 5 B).
//
//   node test/rules/printspellings.mjs            every command in SPELLED
//   node test/rules/printspellings.mjs <filter>   the checks whose id has it
//
// # Why
//
// - `drawn.mjs` checks the two spellings in the writer; the printed page is
//   made by the engine's Typst prelude, which maps the names on its own.
// - An English name the prelude does not know prints as text or fails the
//   build, and nothing else builds a PDF from English names.
//
// # What it does
//
// - Per command in `SPELLED` (`spelled.mjs`): a document holding the block in
//   Hebrew, and one holding it in English (`COMMAND_EN`, `paramsOf`), both rtl,
//   between a plain first and last paragraph.
// - Builds each with the release binary (`--engine typst`) and reads the
//   PDF's runs (`pdf.mjs`).
// - Per pair:
//   - both build;
//   - the same number of pages;
//   - the same runs, page by page: text, size and place (to 0.1 pt);
//   - no run holds a `#` (a command printed as text).
// - A rule or a break draws no text; it is seen by where the next runs sit.
//
// # mutants: verified 2026-12-15 — 1 killed
//
// - `printspellings-english-bold-unknown`: the prelude's English `bold` prints
//   its words plain (engine `typst/ksav.typ`) → the `#הדגשה` pair goes red.
//   Rebuilds with `npm run build:engine` (cargo, minutes).
//   Run: `node test/mutants.mjs printspellings`.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { APP, KSAV } from "./engine.mjs";
import { judge } from "./expected.mjs";
import { readPdf } from "./pdf.mjs";
import { spellingBlocks } from "./spelled.mjs";

const FILTER = process.argv[2] ?? "";
const results = [];
const record = (id, ok, detail = "") => {
  const full = `printspellings · ${id}`;
  if (!full.includes(FILTER)) return;
  results.push({ id: full, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} ${full}${ok || !detail ? "" : `  — ${detail}`}`);
};

const bin = path.join(KSAV, "engine/target/release/ksav");
if (!existsSync(bin)) {
  console.log("✗ printspellings: no ksav binary: build it with `cargo build --release` in ksav/engine");
  process.exit(1);
}
const genOut = path.join(APP, ".tmp-test", "printspellings-gen.mjs");
await build({
  stdin: { contents: 'export { COMMAND_EN, paramsOf } from "./src/engine.gen.ts";', resolveDir: APP, loader: "ts" },
  outfile: genOut,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "error",
});
const { COMMAND_EN, paramsOf } = await import(pathToFileURL(genOut).href);
const work = mkdtempSync(path.join(tmpdir(), "ksav-printspellings-"));

/** Build one body as an rtl document; its pages of runs, or why it failed. */
function print(name, block) {
  const out = path.join(work, name);
  mkdirSync(out, { recursive: true });
  const file = path.join(out, "doc.ksav");
  const body = ["פתיחה", block, "סוף"].join("\n\n");
  writeFileSync(file, JSON.stringify({ format: "ksav-document", title: "doc", body, config: { dir: "rtl" } }));
  const done = spawnSync(bin, [file, out, "--engine", "typst"], { encoding: "utf8", timeout: 5 * 60_000 });
  const pdf = path.join(out, "doc.pdf");
  if (done.status !== 0 || !existsSync(pdf)) return { failed: (done.stderr || done.stdout || "").trim().split("\n").slice(-2).join(" / ") };
  return { pages: readPdf(pdf) };
}

const runKey = (r) => `${r.text} @${r.size.toFixed(1)} (${r.x.toFixed(1)}, ${r.y.toFixed(1)})`;

/** The first place the two prints differ, or "". */
function firstDifference(he, en) {
  if (he.length !== en.length) return `Hebrew ${he.length} pages, English ${en.length}`;
  for (let i = 0; i < he.length; i++) {
    const a = he[i].map(runKey);
    const b = en[i].map(runKey);
    const n = Math.max(a.length, b.length);
    for (let j = 0; j < n; j++) if (a[j] !== b[j]) return `page ${i + 1}, run ${j + 1}: Hebrew ${a[j] ?? "nothing"}, English ${b[j] ?? "nothing"}`;
  }
  return "";
}

const blocks = spellingBlocks(COMMAND_EN, paramsOf);
for (const b of blocks.filter((x) => x.missing.length)) record(`#${b.he} has an English spelling`, false, b.missing.join(", "));
for (const [slug, b] of blocks.entries()) {
  if (b.missing.length) continue;
  const id = `#${b.he} / #${b.en}`;
  if (FILTER && !`printspellings · ${id}`.includes(FILTER)) continue;
  const he = print(`${slug}-he`, b.heText);
  const en = print(`${slug}-en`, b.enText);
  record(`${id} · both build`, !he.failed && !en.failed, he.failed ? `Hebrew: ${he.failed}` : `English: ${en.failed}`);
  if (he.failed || en.failed) continue;
  const raw = en.pages.flat().filter((r) => r.text.includes("#")).map((r) => r.text);
  record(`${id} · the English prints no command as text`, raw.length === 0, raw.slice(0, 3).join(" | "));
  const diff = firstDifference(he.pages, en.pages);
  record(`${id} · prints the same`, diff === "", diff);
}

const red = judge("printspellings", results, { complete: !FILTER });
console.log(`\nprintspellings: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red`);
process.exit(red ? 1 : 0);
