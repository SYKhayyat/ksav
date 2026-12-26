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
// importer's business (`roundtrip.mjs`). The prose outside the notes is
// compared, though: after #442 an uncited `[fn:N]` definition comes back as a
// note at the end of the document, so the notes alone can still match when the
// note references have been written into the sentence and the definitions are
// all that is left. Incremental edits are compared against a fresh parse by
// `engine/tests/note_oracle.rs`.
//
// A rule that fails is listed in `expected.mjs` under its issue, or it is red.
//
// # mutants:
//
//   understood-org-notes-inline — `toOrg` writes a note's words inline
//   (`src/org.ts`, the Org dialect's `note`) → "the same notes" goes red on
//   synth-multiline-note. Verified 2026-12-15 — 1 killed.

import { readFileSync } from "node:fs";
import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";
import { engineServer } from "./engine.mjs";
import { formatsFor } from "./formats.mjs";
import { outsideNotes } from "./roundtrip.mjs";

const FILTER = process.argv[2] ?? "";
const REQUIRED = !!process.env.KSAV_REQUIRE_ENGINE;

const engine = await engineServer();
if (!engine) {
  console.log("✗ understood: no ksav release binary (cargo build --release in ksav/engine)");
  process.exit(REQUIRED ? 1 : 0);
}
// The Org reader and writer are the engine's `format` service (#442).
const formats = await formatsFor(engine);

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
    const first = (await formats.fromOrg(readFileSync(doc.org, "utf8"))).body;
    const second = (await formats.fromOrg(await formats.toOrg(first))).body;
    try {
      const [n1, n2] = [await notesOf(first, `${doc.name}-1`), await notesOf(second, `${doc.name}-2`)];
      const [f1, f2] = [await framesOf(first), await framesOf(second)];
      if (n1.length + f1.length > 0) measured++;
      const dn = parting(n1, n2);
      // The note objects can survive while their words are also written into
      // the sentence: the round trip would then have the same notes at the end
      // and note prose where the references were. The prose outside the notes
      // has to be the same before and after.
      const prose = [outsideNotes(first), outsideNotes(second)];
      const doutside = prose[0] === prose[1] ? "" : `the prose outside the notes changed at ${prose[0].slice(0, 80)} against ${prose[1].slice(0, 80)}`;
      record(`understood · ${doc.name} · the same notes after a round trip`, !dn && !doutside, dn || doutside);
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
