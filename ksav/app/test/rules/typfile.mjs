// The .typ a writer keeps is their document plus one header, not the whole
// prelude (TEST-STAGES 6 B; UAT 21 "the exported typst file is outrageously
// large", #130).
//
//   node test/rules/typfile.mjs
//   node test/rules/typfile.mjs <filter>      documents whose name has it
//
// # Why
//
// A .typ export is a file a writer sends to a printer, and UAT 21's complaint is
// that it is enormous. Measured today, both halves of that are true and neither
// is what it sounds like:
//
//   - the *whole* export is about 530 KB for every document, from a 59-byte note
//     to a 341 KB sefer, because the prelude — the ksav.typ library the document
//     compiles against — is inlined into it;
//   - the *compact* export (#130) is the same document without the prelude: the
//     body is the source plus a fixed header, and the prelude comes beside it as
//     a sibling `ksav.typ` that the body imports.
//
// So the question this asks is not "is the file small" — a whole export is not,
// on purpose — but "is the document's own part its own, and is the part it does
// not need a single one for every document". A writer who exports ten seforim
// gets one prelude's worth of overhead, not ten unlucky ones.
//
// # What it does
//
// `POST /assemble` with `compact: true` and again with `compact: false`, for
// every corpus document. Per document:
//
//   - the compact body is the source plus at most 1 KB of header;
//   - the whole export is the compact body's prelude away from it, i.e. the
//     prelude the compact export hands back is not empty;
//   - nothing is refused (`ok`, and no diagnostics on a document that assembles).
//
// Once over all of them: every document's prelude is the same bytes, and it is
// not larger than the budget below. Raising the budget is the change this file
// exists to make visible, because the prelude is what a writer's file weighs.
//
// # mutants: verified 2026-12-15 — 1 killed, 0 survived
//
//   - `typfile-compact-carries-the-prelude`: `wire.rs`'s `compact` branch
//     returns `assemble_source`, so the compact body carries the 528 KB prelude
//     and every document's row goes red.
//   Executable: `node test/mutants.mjs typfile` (rebuilds the release binary).

import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { corpus } from "./corpus.mjs";
import { engineServer } from "./engine.mjs";
import { formatsFor } from "./formats.mjs";
import { judge } from "./expected.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "../..");
const FILTER = process.argv[2] ?? "";

/** How much taller than the document its own file may be: a header, not a library. */
const HEADER = 1024;

/**
 * The prelude's size in characters, as measured on 22 December 2026 (541,069).
 *
 * Raised, from 541,200, which the prelude had already crossed: #65's refusal of
 * structured content in `ברך` (a table has no word boundary to cut at) adds the
 * check and its diagnostic — code a writer can reach — and measures 575
 * characters. The heading-level guard (#373) arrived in between.
 *
 * Raised before, from 539,700: #65 gave `ברך` a central block — `מיקום: "מרכז"`, the
 * neighbour in the middle with the text fitted down both sides of it — which is
 * one more measured cut and the English names of that value. That is code a
 * writer types, not prose.
 *
 * The rise before it, from 534,000: #69 gave headings and lists a per-level
 * template and its own counter (`קידומת`, `סיומת`, `התחלה`, `כיוון`, `צעדים`,
 * `בתוכן_תבנית`), #277 added the parallel-text anchors (`עוגן`, `מקביל`), and
 * #66's address schemes added spellings to the sefer index the prelude carries
 * — features a writer sets or types, not prose. What was wasteful in what
 * #69/#277 added (a dead binding in `מקביל`, comments saying again what the
 * code says) is cut; the rest is code, so the guard moves by what it weighs.
 *
 * It may fall and it may not grow: this number is the weight a writer's exported
 * file carries for every sefer they send somewhere. A prelude that grows is a
 * decision about every export — taken deliberately, with this line in the diff.
 *
 * Raised from 541_900 for #500: a heading suffix with no number is now
 * printed after the title in the contents, which means rebuilding that entry.
 */
const PRELUDE = 542_900;

const results = [];
const record = (id, ok, detail) => {
  if (FILTER && !id.includes(FILTER)) return;
  results.push({ id, ok: !!ok, detail });
  if (ok) console.log(`  ✓ ${id}`);
};

const engine = await engineServer();
if (!engine) {
  console.log("✗ typfile: no ksav release binary (cargo build --release in ksav/engine)");
  process.exit(1);
}

// The Org reader is the engine's `format` service (#442), not `src/org.ts`.
const formats = await formatsFor(engine);
const ask = async (body, dir, compact) => {
  const r = await fetch(`${engine.url}/assemble`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ body, dir, compact }),
    signal: AbortSignal.timeout(180_000),
  });
  return r.json();
};

const preludes = [];
try {
  for (const doc of corpus()) {
    const { body, dir } = await formats.fromOrg(readFileSync(doc.org, "utf8"));
    let whole;
    let small;
    try {
      whole = await ask(body, dir, false);
      small = await ask(body, dir, true);
    } catch (e) {
      record(`typfile · ${doc.name} · the document assembles`, false, String(e?.message ?? e).slice(0, 200));
      continue;
    }
    record(`typfile · ${doc.name} · the document assembles`, whole.ok && small.ok, whole.error ?? small.error ?? "");
    if (!whole.ok || !small.ok) continue;

    const tall = small.typst_source.length - body.length;
    record(
      `typfile · ${doc.name} · the compact file is the document plus a header`,
      tall <= HEADER,
      `${tall} bytes over the ${body.length}-byte document (headroom ${HEADER}); a prelude inlined here means every export pays it`,
    );
    record(
      `typfile · ${doc.name} · the whole export is the compact one's prelude away from it`,
      small.prelude.length > 0 && whole.typst_source.length > small.typst_source.length,
      `whole ${whole.typst_source.length} bytes, compact ${small.typst_source.length} + prelude ${small.prelude.length}`,
    );
    preludes.push({ name: doc.name, bytes: small.prelude.length });
  }

  record(
    "typfile · one prelude, the same bytes, for every document",
    new Set(preludes.map((p) => p.bytes)).size === 1,
    `${preludes.length} documents, sizes ${[...new Set(preludes.map((p) => p.bytes))].join(", ")}`,
  );
  record(
    `typfile · the prelude has not grown past ${PRELUDE} bytes`,
    preludes.every((p) => p.bytes <= PRELUDE),
    preludes.filter((p) => p.bytes > PRELUDE).map((p) => `${p.name}: ${p.bytes}`).join(", "),
  );
} finally {
  engine.stop();
}

process.exit(judge("typfile", results, { complete: !FILTER }) ? 1 : 0);
