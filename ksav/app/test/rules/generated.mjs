// Generated documents: mutations of the corpus, and the engine asked to survive
// them (#372).
//
//   node test/rules/generated.mjs                    24 documents (per push)
//   KSAV_FUZZ=400 node test/rules/generated.mjs      400 (nightly)
//   KSAV_FUZZ=400 KSAV_CORPUS_DIR=… node …           the whole bale
//
// # Why
//
// Every check in `test/rules/` measures the *documents people wrote*. That is the
// right population and it is also the blind spot: a real sefer is long, careful
// and mostly well-formed, so it never reaches the shapes a writer produces in the
// first four seconds — a note with no closing bracket, a heading inside a note,
// a list ended mid-item, `[` with no `]` forty lines later. The engine's parser
// walks those too, on every keystroke, and nothing ever asked it what it does
// there.
//
// So: take a document that is real, break it in one place, and ask the engine. The
// mutations are the ones a keystroke actually produces — delete a line, duplicate
// a line, truncate mid-document, remove a closing bracket, add one, nest a note
// inside a note, swap two characters.
//
// # What is asserted
//
// The rules are about *survival*, not about the answer, because there is no
// oracle for a document nobody wrote:
//
//   1. the engine answers — one reply per document, none of them a refusal
//   2. every offset it reports lies inside the text it was given
//   3. every range is the right way round (`from <= to`)
//   4. `text_length` is the length of the text that was sent
//   5. the TypeScript scanner survives the same documents, and answers the same
//      `text_length` — the view is on the keystroke path too, and a throw there
//      is a dead editor
//
// A panic in the engine is rule 1 with a detail that says `panic`, and it takes
// the server down with it, which the next document reports as a refusal.
//
// # Reproducing a failure
//
// The generator is seeded and the seed is the document's index — so the detail
// carries everything needed: `siach-shai#3 duplicate-line at 118`. Re-run with
// `KSAV_FUZZ` large enough to include that index, or paste the mutation into a
// probe.

import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";
import { APP, engineServer } from "./engine.mjs";

const REQUIRED = !!process.env.KSAV_REQUIRE_ENGINE;
/** How many generated documents this run makes. 24 is ~2 s; the nightly is 400. */
const BUDGET = Number(process.env.KSAV_FUZZ ?? 24);

/** The TypeScript side, built here: this check runs where the suite may not have. */
async function buildSide(entry, name) {
  const { build } = await import("esbuild");
  const out = path.join(APP, ".tmp-test", name);
  await build({
    entryPoints: [path.join(APP, "src", `${entry}.ts`)],
    outfile: out,
    bundle: true,
    format: "esm",
    platform: "node",
    logLevel: "error",
  });
  return import(pathToFileURL(out).href);
}
const { scan: localScan } = await buildSide("spans", "rules-spans.mjs");
const { fromOrg } = await buildSide("org", "rules-org.mjs");

// ---------------------------------------------------------------- the generator

/** A small deterministic PRNG, so a finding is reproducible from its seed. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The mutations, in the order a writer meets them. Each returns `[what, text]`. */
const MUTATIONS = {
  "delete-line": (lines, pick) => {
    const at = Math.floor(pick() * lines.length);
    return [`line ${at + 1}`, [...lines.slice(0, at), ...lines.slice(at + 1)].join("\n")];
  },
  "duplicate-line": (lines, pick) => {
    const at = Math.floor(pick() * lines.length);
    return [`line ${at + 1}`, [...lines.slice(0, at + 1), lines[at], ...lines.slice(at + 1)].join("\n")];
  },
  truncate: (lines, pick) => {
    const at = Math.floor(pick() * lines.length);
    return [`at line ${at + 1}`, lines.slice(0, at + 1).join("\n")];
  },
  "drop-a-closing-bracket": (lines, pick) => {
    const text = lines.join("\n");
    const at = [...text].lastIndexOf("]");
    if (at < 0) return null;
    return [`at ${at}`, text.slice(0, at) + text.slice(at + 1)];
  },
  "add-a-closing-bracket": (lines, pick) => {
    const text = lines.join("\n");
    const at = Math.floor(pick() * text.length);
    return [`at ${at}`, `${text.slice(0, at)}]${text.slice(at)}`];
  },
  "nest-a-note": (lines, pick) => {
    const text = lines.join("\n");
    const at = text.indexOf("#");
    if (at < 0) return null;
    // The note phrase comes from the text itself, so the mutation does not need
    // to know the vocabulary — a wrong name here would test the refusal path
    // instead of the nesting one.
    const head = text.slice(at, text.indexOf("\n", at) > 0 ? text.indexOf("\n", at) : at + 40);
    const at2 = Math.floor(pick() * head.length) + at;
    return [`inside ${JSON.stringify(head.slice(0, 12))}`, `${text.slice(0, at2)}[#הערה[]]${text.slice(at2)}`];
  },
  "swap-two-chars": (lines, pick) => {
    const text = lines.join("\n");
    const at = Math.floor(pick() * Math.max(1, text.length - 1));
    const chars = [...text];
    if (chars.length < 4) return null;
    [chars[at], chars[at + 1]] = [chars[at + 1], chars[at]];
    return [`at ${at}`, chars.join("")];
  },
};

/**
 * `BUDGET` documents, spread over the corpus rather than over the first file.
 *
 * Round robin, so a short corpus and a long one are both walked, and the seed is
 * the index in this list rather than the document's — which is what makes the
 * reproduction line (`name#i`) enough to rebuild the same broken text.
 */
function generate(docs, budget) {
  const out = [];
  const names = Object.keys(MUTATIONS);
  for (let i = 0; out.length < budget && i < budget * 4; i++) {
    const doc = docs[i % docs.length];
    const lines = readFileSync(doc.org, "utf8").split("\n");
    const op = names[i % names.length];
    const made = MUTATIONS[op](lines, seeded(1000 + i));
    if (!made) continue;
    out.push({ seed: i, name: doc.name, op, where: made[0], text: made[1] });
  }
  return out;
}

// ---------------------------------------------------------------- the run

const engine = await engineServer();
if (!engine) {
  console.log("✗ generated: no ksav release binary (cargo build --release in ksav/engine)");
  process.exit(REQUIRED ? 1 : 0);
}

const results = [];
const record = (id, ok, detail) => {
  results.push({ id, ok, detail });
  if (ok) console.log(`  ✓ ${id}`);
};

const docs = corpus();
const made = generate(docs, BUDGET);
console.log(`generated: ${made.length} mutations of ${docs.length} documents, ran against /scan`);

/** One rule's failures across every generated document, in one result. */
const collect = (rule, findings) => record(`generated · ${rule}`, findings.length === 0, findings.slice(0, 4).join("; "));

const refused = [];
const outside = [];
const backwards = [];
const wrongLength = [];
const viewThrew = [];

for (const doc of made) {
  const id = `${doc.name}#${doc.seed} ${doc.op} ${doc.where}`;
  let answer;
  try {
    const r = await fetch(`${engine.url}/scan`, {
      method: "POST",
      body: JSON.stringify({ text: doc.text }),
      signal: AbortSignal.timeout(60_000),
    });
    answer = await r.json();
  } catch (e) {
    refused.push(`${id}: ${String(e.message ?? e).slice(0, 120)}`);
    continue;
  }
  if (!answer.ok) {
    refused.push(`${id}: ${String(answer.error ?? JSON.stringify(answer)).slice(0, 120)}`);
    continue;
  }
  const limit = doc.text.length; // UTF-16 units, which is what the wire speaks
  if (answer.text_length !== limit) wrongLength.push(`${id}: ${answer.text_length} against ${limit}`);
  const offsets = [
    ...(answer.frames ?? []).flatMap((f) => [f.open, f.close]),
    ...(answer.contentGroups ?? []).flatMap((g) => [g.from, g.to]),
    ...(answer.comments ?? []).flatMap((c) => [c.from, c.to]),
    ...(answer.raws ?? []).flatMap((r) => [r.from, r.to]),
    ...(answer.strings ?? []).flatMap((s) => [s.from, s.to]),
    ...(answer.delims ?? []).map((d) => d.pos),
    ...(answer.closes ?? []).flat(),
  ].filter((n) => typeof n === "number");
  const bad = offsets.filter((n) => !Number.isFinite(n) || n < 0 || n > limit);
  if (bad.length) outside.push(`${id}: ${bad.slice(0, 3).join(",")} of ${limit}`);
  const reversed = [
    ...(answer.frames ?? []).filter((f) => f.open > f.close).map((f) => `frame ${f.open}..${f.close}`),
    ...(answer.contentGroups ?? []).filter((g) => g.from > g.to).map((g) => `group ${g.from}..${g.to}`),
    ...(answer.raws ?? []).filter((r) => r.from > r.to).map((r) => `raw ${r.from}..${r.to}`),
  ];
  if (reversed.length) backwards.push(`${id}: ${reversed.slice(0, 2).join(", ")}`);
  try {
    const mine = localScan(doc.text);
    if (mine.text.length !== limit) wrongLength.push(`${id}: TS text ${mine.text.length} against ${limit}`);
  } catch (e) {
    viewThrew.push(`${id}: ${String(e.message ?? e).slice(0, 120)}`);
  }
}

collect("the engine answers every generated document", refused);
collect("every offset lies inside the text it was given", outside);
collect("every range runs from its start to its end", backwards);
collect("text_length is the length of the text sent", wrongLength);
collect("the TypeScript scanner survives the same documents", viewThrew);

engine.stop();
const verdict = judge("generated", results, { complete: results.length === 5 });
process.exitCode = verdict ? 1 : 0;
