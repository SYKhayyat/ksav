// Every spelling of a kept file is the same document (TEST-STAGES 7 B).
//
//   node test/rules/keptspellings.mjs            every corpus document
//   node test/rules/keptspellings.mjs <filter>   the checks whose id has it
//
// # Why
//
// - A `.ksav` is plain text, or JSON when it must carry more (`docs.ts`
//   `serializeDoc`, engine `docfile.rs`). Both mean one document.
// - A file also reaches the engine as Windows or Notepad left it: CRLF line
//   ends, a byte-order mark.
// - `docfile_oracle.rs` holds the two readers to each other (C); nothing
//   held one document's spellings to each other through the print.
//
// # What it does
//
// - Per corpus document, its Org body (the engine's `format` service) written seven ways:
//   - `plain`: the body as it is;
//   - `crlf`: every line ending `\r\n`;
//   - `bom`: a UTF-8 byte-order mark in front;
//   - `json`: `{"format": "ksav-document", "body": …}`;
//   - `json, full`: also `version`, `title`, empty `customCommands` and
//     `assets`, and the app's shipped page setup spelled out in full
//     (`defaultPageSetup()`, which `ownPageSetup` drops on save);
//   - `json, crlf`: the `json` spelling over the CRLF body;
//   - `json, bom`: the `json` spelling behind a byte-order mark.
// - Builds each with the release binary (`--engine typst`).
// - Per spelling but `plain`: it builds, and prints what `plain` prints, run
//   by run (`pdf.mjs` `printDifference`).
// - Per spelling, the app's leg: `Blob.text()` (as `files.ts` reads) then
//   `parseDoc` gives the plain body back. No engine needed: filter on
//   "the app reads".
//
// # mutants: verified 2026-12-15 — 2 killed
//
// - `keptspellings-json-body-ignored`: the engine reads a JSON file's body
//   under another key (engine `src/docfile.rs`, `read`) → the file prints an
//   empty document and "synth-tiny · json · prints what plain prints" goes red.
//   Rebuilds with `npm run build:engine`.
// - `keptspellings-app-json-body-ignored`: `parseDoc` (`src/docs.ts`) drops
//   the wrapper's body → "synth-tiny · json · the app reads the plain body"
//   goes red.
//   Run: `node test/mutants.mjs keptspellings`.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { corpus } from "./corpus.mjs";
import { APP, KSAV, engineServer } from "./engine.mjs";
import { formatsFor } from "./formats.mjs";
import { judge } from "./expected.mjs";
import { printDifference, readPdf } from "./pdf.mjs";

const FILTER = process.argv[2] ?? "";
const results = [];
const record = (id, ok, detail = "") => {
  const full = `keptspellings · ${id}`;
  if (!full.includes(FILTER)) return;
  results.push({ id: full, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} ${full}${ok || !detail ? "" : `  — ${detail}`}`);
};

const bin = path.join(KSAV, "engine/target/release/ksav");
if (!existsSync(bin)) {
  console.log("✗ keptspellings: no ksav binary: build it with `cargo build --release` in ksav/engine");
  process.exit(1);
}
const engine = await engineServer();
if (!engine) {
  console.log("✗ keptspellings: no ksav binary: build it with `cargo build --release` in ksav/engine");
  process.exit(1);
}
// The Org reader is the engine's `format` service (#442), not `src/org.ts`.
const formats = await formatsFor(engine);
const modOut = path.join(APP, ".tmp-test", "keptspellings-model.mjs");
await build({
  stdin: { contents: 'export { defaultPageSetup } from "./src/settings.ts"; export { parseDoc } from "./src/docs.ts";', resolveDir: APP, loader: "ts" },
  outfile: modOut,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "error",
});
const { defaultPageSetup, parseDoc } = await import(pathToFileURL(modOut).href);
const work = mkdtempSync(path.join(tmpdir(), "ksav-keptspellings-"));

const crlf = (s) => s.replace(/\r?\n/gu, "\r\n");
const wrap = (body) => JSON.stringify({ format: "ksav-document", body });
const SPELLINGS = {
  plain: (body) => body,
  crlf: (body) => crlf(body),
  bom: (body) => `﻿${body}`,
  json: (body) => wrap(body),
  "json, full": (body, title) =>
    JSON.stringify({ format: "ksav-document", version: 1, title, body, customCommands: "", assets: [], config: defaultPageSetup() }),
  "json, crlf": (body) => wrap(crlf(body)),
  "json, bom": (body) => `\uFEFF${wrap(body)}`,
};

/** Build one file's text; its pages of runs, or why it failed. */
function print(dir, text) {
  const out = path.join(work, dir);
  mkdirSync(out, { recursive: true });
  const file = path.join(out, "doc.ksav");
  writeFileSync(file, text);
  const done = spawnSync(bin, [file, out, "--engine", "typst"], { encoding: "utf8", timeout: 10 * 60_000 });
  const pdf = path.join(out, "doc.pdf");
  if (done.status !== 0 || !existsSync(pdf)) return { failed: (done.stderr || done.stdout || "").trim().split("\n").slice(-2).join(" / ") };
  return { pages: readPdf(pdf) };
}

const wants = (doc, checks) =>
  Object.keys(SPELLINGS).some((s) => checks.some((c) => `keptspellings · ${doc} · ${s} · ${c}`.includes(FILTER)));
const ENGINE_CHECKS = ["builds", "prints what plain prints"];
const DOCS = corpus().filter((d) => wants(d.name, [...ENGINE_CHECKS, "the app reads the plain body"]));
for (const [i, doc] of DOCS.entries()) {
  const { body } = await formats.fromOrg(readFileSync(doc.org, "utf8"));
  // The app's leg: its file reader (`files.ts`, `Blob.text()`) and
  // `parseDoc`. The editor splits lines on `\r\n` itself, so a CRLF body is
  // the plain body.
  for (const [s, write] of Object.entries(SPELLINGS)) {
    const read = parseDoc(await new Blob([Buffer.from(write(body, doc.name), "utf8")]).text(), doc.name);
    const same = read.body.replace(/\r\n/gu, "\n") === body;
    record(`${doc.name} · ${s} · the app reads the plain body`, same, same ? "" : `starts ${JSON.stringify(read.body.slice(0, 40))}`);
  }
  if (!wants(doc.name, ENGINE_CHECKS)) continue;
  const prints = {};
  for (const [s, write] of Object.entries(SPELLINGS)) prints[s] = print(`${i}-${s.replace(/\W+/gu, "-")}`, write(body, doc.name));
  record(`${doc.name} · plain · builds`, !prints.plain.failed, prints.plain.failed ?? "");
  for (const s of Object.keys(SPELLINGS).filter((x) => x !== "plain")) {
    const p = prints[s];
    record(`${doc.name} · ${s} · builds`, !p.failed, p.failed ?? "");
    if (p.failed || prints.plain.failed) continue;
    const diff = printDifference(prints.plain.pages, p.pages, ["plain", s]);
    record(`${doc.name} · ${s} · prints what plain prints`, diff === "", diff);
  }
}

const red = judge("keptspellings", results, { complete: !FILTER });
console.log(`\nkeptspellings: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red`);
process.exit(red ? 1 : 0);
