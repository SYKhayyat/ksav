// The engine's reading of a document, held across a round trip through Org.
//
//   node test/rules/understood.mjs          the corpus
//   node test/rules/understood.mjs gittin   one document's results
//
// # Why
//
// `roundtrip.mjs` asks the Org round trip to keep the words, read by the
// TypeScript. Stage 2 belongs to the engine, so this asks the engine: after
// `fromOrg(toOrg(body))`, does the model read the same document?
//
//   - notes: the same notes in order, by command, depth, series, whether
//     they have a body, and the words of the body;
//   - commands: the same frames in order, by name and context.
//
// Offsets are not compared: the round trip may move text, and that is the
// importer's business (`roundtrip.mjs`). Incremental edits are compared against
// a fresh parse by `engine/tests/note_oracle.rs`.
//
// A rule that fails is listed in `expected.mjs` under its issue, or it is red.
//
// # mutants:
//
//   understood-org-notes-inline — `toOrg` writes a note's words inline
//   (`src/org.ts`, the Org dialect's `note`) → "the same notes" goes red on
//   synth-multiline-note. Verified 2026-12-15 — 1 killed.

import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";
import { engineServer, APP } from "./engine.mjs";

const FILTER = process.argv[2] ?? "";
const REQUIRED = !!process.env.KSAV_REQUIRE_ENGINE;

const out = path.join(APP, ".tmp-test", "understood-org.mjs");
await build({ entryPoints: [path.join(APP, "src/org.ts")], outfile: out, bundle: true, format: "esm", platform: "node", logLevel: "error" });
const { fromOrg, toOrg } = await import(pathToFileURL(out).href);

const engine = await engineServer();
if (!engine) {
  console.log("✗ understood: no ksav release binary (cargo build --release in ksav/engine)");
  process.exit(REQUIRED ? 1 : 0);
}

const ask = async (route, body) => {
  const r = await fetch(`${engine.url}/${route}`, { method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
  const answer = await r.json();
  if (answer.ok === false) throw new Error(`${route}: ${answer.error ?? JSON.stringify(answer).slice(0, 200)}`);
  return answer;
};

const words = (s) => s.replace(/\s+/gu, " ").trim();
const notesOf = async (text, doc) => {
  const a = await ask("notes", { doc, text });
  await ask("notes", { doc, close: true });
  // The answer carries offsets, not prose (#325): the body is our own text between them.
  return (a.notes ?? a.answer?.notes ?? []).map((n) => [n.command, n.depth, n.series, n.hasBody, words(text.slice(n.bodyFrom, n.bodyTo))]);
};
const framesOf = async (text) => ((await ask("scan", { text })).frames ?? []).map((f) => [f.name, f.ctx]);

/** Where two row lists first part, or "". */
function parting(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = JSON.stringify(a[i] ?? "—");
    const y = JSON.stringify(b[i] ?? "—");
    if (x !== y) return `${a.length} against ${b.length}; at ${i}: ${x.slice(0, 160)} against ${y.slice(0, 160)}`;
  }
  return "";
}

const results = [];
const record = (id, ok, detail) => {
  if (FILTER && !id.includes(FILTER)) return;
  results.push({ id, ok, detail });
  if (ok) console.log(`  ✓ ${id}`);
};

const docs = corpus();
console.log(`understood: ${docs.length} documents, the engine's reading before and after an Org round trip`);
let measured = 0;
try {
  for (const doc of docs) {
    if (FILTER && !doc.name.includes(FILTER)) continue;
    const first = fromOrg(readFileSync(doc.org, "utf8")).body;
    const second = fromOrg(toOrg(first)).body;
    try {
      const [n1, n2] = [await notesOf(first, `${doc.name}-1`), await notesOf(second, `${doc.name}-2`)];
      const [f1, f2] = [await framesOf(first), await framesOf(second)];
      if (n1.length + f1.length > 0) measured++;
      const dn = parting(n1, n2);
      record(`understood · ${doc.name} · the same notes after a round trip`, !dn, dn);
      const df = parting(f1, f2);
      record(`understood · ${doc.name} · the same commands after a round trip`, !df, df);
    } catch (e) {
      record(`understood · ${doc.name} · the engine answers`, false, String(e.message ?? e).slice(0, 200));
    }
  }
} finally {
  engine.stop();
}
record("understood · the corpus has notes or commands to compare", measured > 0, `${measured} documents`);

const red = judge("understood", results, { complete: !FILTER });
console.log(`understood: ${results.length} results, ${red} red`);
process.exit(red ? 1 : 0);
