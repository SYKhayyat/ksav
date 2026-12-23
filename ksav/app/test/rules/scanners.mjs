// Two scanners, one document: the TypeScript scan and the engine's, compared
// (#367).
//
//   node test/rules/scanners.mjs                    the corpus
//   node test/rules/scanners.mjs biurim             one document
//   KSAV_CORPUS_DIR=… node test/rules/scanners.mjs  the whole bale
//
// # Why
//
// *What does this document say* has one answer now (#443): the engine's `scan`
// (`engine/src/scan.rs` over `ksav-lex`). `app/src/spans.ts` no longer lexes —
// it assembles the facts the same crate's in-editor wasm module answers — so
// what is compared here is the wasm projection (`rules-spans.mjs`) against the
// service over the corpus, catching a disagreement in the assembly or the
// splice before it reaches a writer. Before #443 the two sides were two
// implementations, which is what #238, #304 and #320 were downstream of.
//
// The comparison is also the oracle the boundary needs (#368's `MODEL`): a
// module that answers a question the engine answers can only be *proved*
// redundant against the engine's answer for the same document. Now that the
// engine is the only scanner, this check holds its projection to its own service.
//
// # What is compared
//
// The seven facts the two share, each its own rule, so a disagreement names what
// kind of thing disagrees rather than "the scans differ". The words of a range
// are no longer one of the two: `plaintext.ts` is deleted (#373) and the engine's
// `words` service is the only answer, held to the long-way definition in
// `engine/src/words.rs`:
//
//   frames · content groups · comments · delimiters · closes · raws · strings
//
// The engine answers the wire shape (`/scan`), so offsets are UTF-16 units on
// both sides and the comparison needs no arithmetic.
//
// # How it runs
//
// One engine server for the run (`ksav serve 127.0.0.1:PORT`), started here and
// killed at the end; the port comes from the process id so two runs on one
// machine do not collide. `KSAV_SCAN_URL` points the check at a server already
// running, which is how it is used while probing by hand.
//
// Without the release binary it says so and exits 0 — a shell that cannot build
// the engine cannot measure this — and `KSAV_REQUIRE_ENGINE=1` turns that into a
// failure, which is what CI sets.
//
// A rule that fails is listed in `expected.mjs` under its issue, or it is red.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";
import { engineServer } from "./engine.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** `ksav/app` */
const APP = path.resolve(HERE, "../..");
const FILTER = process.argv[2] ?? "";
const REQUIRED = !!process.env.KSAV_REQUIRE_ENGINE;

// ---------------------------------------------------------------- the two scanners

/**
 * The TypeScript side, built here rather than taken from the suite's `.tmp-test`.
 *
 * The check runs in the job that has the engine binary (the `latex` group), where
 * the suite may not have run — and a check that measures nothing because another
 * check had not gone first is the `browserlang` lesson (#235). Two esbuild calls
 * are cheaper than that dependency.
 */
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

import { formatsFor } from "./formats.mjs";

const { scan: localScan } = await buildSide("spans", "rules-spans.mjs");

/**
 * The engine's scan, over the loopback, with the server started here.
 *
 * The server itself lives in `engine.mjs` because #372's fuzz fence needs the same
 * one; two copies of a port formula is two chances to collide.
 */
const engineScan = engineServer;

// ---------------------------------------------------------------- the comparison

/** The seven facts the two scanners share, in the order a reader cares about. */
const FACTS = [
  ["frames", "frames", (f) => [f.open, f.close, f.name, f.ctx]],
  ["content groups", "contentGroups", (g) => [g.from, g.to]],
  ["comments", "comments", (c) => [c.from, c.to]],
  ["delimiters", "delims", (d) => [d.pos, d.ch, d.name, !!d.opener, !!d.structural]],
  ["closes", "closes", (c) => [c[0], c[1]]],
  ["raws", "raws", (r) => [r.from, r.to]],
  ["strings", "strings", (s) => [s.from, s.to]],
];

/**
 * The rows of one fact, whatever shape the two sides use for it.
 *
 * `closes` is the one that differs: the engine sends `[[open, close], …]` and the
 * TypeScript keeps a `Map`, which `JSON.stringify` renders as `{}` — so a check
 * that compared the two naively would have reported a disagreement between
 * twelve pairs and the empty object, on every document, forever.
 */
function rowsOf(key, value) {
  if (key !== "closes") return Array.isArray(value) ? value : [];
  if (Array.isArray(value)) return [...value].sort((a, b) => a[0] - b[0]); // the engine sends pairs
  const pairs = value instanceof Map ? [...value.entries()] : Object.entries(value ?? {});
  return pairs.map(([open, close]) => [Number(open), Number(close)]).sort((a, b) => a[0] - b[0]);
}

/** `[a, b]` where they first differ, with enough either side to see the place. */
function disagreement(mine, theirs) {
  const flat = (rows) => rows.map((r) => JSON.stringify(r));
  const a = flat(mine);
  const b = flat(theirs);
  if (a.length !== b.length) {
    const at = a.findIndex((x, i) => x !== b[i]);
    return `${a.length} against ${b.length}; first difference at ${at < 0 ? a.length : at}: ${a[at] ?? "—"} against ${b[at] ?? "—"}`;
  }
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return `at ${i}: ${a[i]} against ${b[i]}`;
  return "";
}

// ---------------------------------------------------------------- the run

const local = localScan;
const engine = await engineScan();
if (!engine) {
  console.log("✗ scanners: no ksav release binary (cargo build --release in ksav/engine)");
  process.exit(REQUIRED ? 1 : 0);
}
// The Org reader is the engine's `format` service (#442), not `src/org.ts`.
const formats = await formatsFor(engine);

const scanByEngine = async (text) => {
  const r = await fetch(`${engine.url}/scan`, {
    method: "POST",
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(120_000),
  });
  const answer = await r.json();
  if (!answer.ok) throw new Error(`the engine refused the scan: ${answer.error ?? JSON.stringify(answer).slice(0, 200)}`);
  return answer;
};

const results = [];
const record = (id, ok, detail) => {
  if (FILTER && !id.includes(FILTER)) return;
  results.push({ id, ok, detail });
  if (ok) console.log(`  ✓ ${id}`);
};

const docs = corpus();
console.log(`scanners: ${docs.length} documents × ${FACTS.length} facts, TS scan against /scan`);
let scanned = 0;
for (const doc of docs) {
  const text = (await formats.fromOrg(readFileSync(doc.org, "utf8"))).body;
  let wire;
  try {
    wire = await scanByEngine(text);
  } catch (e) {
    record(`scanners · ${doc.name} · the engine answers`, false, String(e.message ?? e).slice(0, 200));
    continue;
  }
  scanned++;
  const mine = local(text);
  // A document with notes has frames; a comparison of two empties proves nothing.
  record(`scanners · ${doc.name} · both scanners said something`, mine.frames.length > 0 && wire.frames.length > 0, `${mine.frames.length} frames from TS, ${wire.frames.length} from the engine`);
  for (const [name, key, shape] of FACTS) {
    const a = rowsOf(key, mine[key]).map(shape);
    const b = rowsOf(key, wire[key]).map(shape);
    const detail = disagreement(a, b);
    record(`scanners · ${doc.name} · the ${name} agree`, detail === "", detail);
  }
  // #373: the words of a range were compared here against `plaintext.ts` while
  // the view still answered them. The module is deleted and the engine's
  // `words` service is the only answer; `engine/src/words.rs` holds it to the
  // long-way definition over the corpus.
}

console.log(`  (${scanned} documents scanned both ways)`);
engine.stop();
process.exit(judge("scanners", results, { complete: !FILTER }) ? 1 : 0);
