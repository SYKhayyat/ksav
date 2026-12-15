// Nothing new reads the document without someone classifying it (TEST-STAGES 2 C,
// #368, #442).
//
//   node test/rules/readers.mjs
//   node test/rules/readers.mjs --list     what the tree says today
//
// # The hole this closes
//
// `boundary` counts the modules that import the *grammar*, and `owners` names the
// decisions the client still makes. Both have the same weakness: their population
// is written by hand. A new module that reads the document and answers a question
// — a `toc.ts` that counts pages, a `refs.ts` that decides whether a verse is
// quoted — is on neither list, and every fence stays green while the model grows
// in the view. That is the failure this repository exists to prevent, arriving
// through the one door nobody was watching.
//
// So the population here is **computed**: every module in `app/src` that reads the
// document (`docTextOf`, `sliceDoc(`, `scan(`, `plainText(`) and does not build
// DOM (`el(`, `createElement`, `classList`, `innerHTML`, `append(`). A module that
// draws is a renderer and has a reason to read; a module that reads without
// drawing is either the model or the wiring between it and the renderers, and
// which one it is has to be *said*, in this file, with a category.
//
// A module that draws through CodeMirror decorations — `narrowing.ts` marks a
// note, `paneview.ts` draws a line — is a renderer that this rule does not see,
// so it sits outside this population and inside `owners`' instead. The two fences
// are the two ends of one question and neither is complete alone.
//
// # What it asserts
//
//   1. every module the tree yields is classified here — a new one is red on the
//      push that adds it, which is the moment the decision is cheap;
//   2. no classification is stale (a module that stopped reading, or a name that
//      no longer exists, is red);
//   3. every classification is a category from the list below — no prose that
//      means "I did not want to think about it";
//   4. the modules classified as the model name the issue that moves them, and
//      the count of them may only fall;
//   5. the total may only fall, for the same reason `boundary`'s READERS may.
//
// # Why the categories are what they are
//
// `model` — reads the document and returns a fact about it (the same list
// `owners` measures from the other end). `render` — draws, through CodeMirror's
// decoration API rather than through the DOM, which is why the population rule
// does not catch it. `cache` — keeps an answer for the view's pace, decides
// nothing. `transport` — moves text or answers between the
// wire and the app. `plumbing` — offsets, focus and layout arithmetic, which need
// the text and are not a document question. `linter` — turns a parse finding
// into a diagnostic range.
//
// # mutants: written 2026-12-15, not yet run
//
//   - `readers-a-new-reader-arrives` adds `src/probe-reader.ts` that reads the
//     document and draws nothing: the classification row goes red, naming it.
//   Executable: `node test/mutants.mjs readers-a-new-reader-arrives`.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { judge } from "./expected.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "../../src");

const READS = /docTextOf|sliceDoc\(|\bscan\(|plainText\(/u;
const DRAWS = /\bel\(|createElement|classList|innerHTML|append\(/u;

const KINDS = ["model", "render", "cache", "transport", "plumbing", "linter"];

/**
 * Every module that reads the document without drawing, classified.
 *
 * The classification is the cost of a new reader: one line here, one category,
 * and — for `model` — the issue that moves it into the engine. A module that
 * arrives without a line is the fence's red.
 */
const CLASSIFIED = {
  // ---- the model, in the view: each names the issue that moves it ----
  spans: { kind: "model", issue: 443, why: "the lexer and the whole-document scan" },
  notes: { kind: "model", issue: 443, why: "the note index" },
  plaintext: { kind: "model", issue: 442, why: "the words of a range" },
  numbering: { kind: "model", issue: 442, why: "list numbers and declared counters" },
  deferred: { kind: "model", issue: 442, why: "which page a deferred note prints on" },
  marks: { kind: "model", issue: 442, why: "which ranges are notes, headings, emphasis" },
  interchange: { kind: "model", issue: 442, why: "the walk between the model and a dialect" },
  lists: { kind: "model", issue: 444, why: "what Enter, Tab and Backspace do in a list" },
  insert: { kind: "model", issue: 444, why: "what a command or snippet becomes at the caret" },
  headings: { kind: "model", issue: 444, why: "promote and demote, and the level under the caret" },
  noteflow: { kind: "model", issue: 444, why: "where a note goes when it is hung, moved or split" },
  notedelete: { kind: "model", issue: 444, why: "which bytes Backspace takes when it lands on a marker" },
  // `BUILT_IN` is the command vocabulary — what the palette lists, what a key can
  // be bound to. The engine has that table (`/commands`), so this one is a second
  // answer rather than a move (#443).
  actionsurface: { kind: "model", issue: 443, why: "the command vocabulary, which the core also has" },
  tagselect: { kind: "model", issue: 442, why: "which tag a caret's word is, and what it may become" },
  styles: { kind: "model", issue: 442, why: "what a style class means, and which are declared" },
  editorcommands: { kind: "model", issue: 444, why: "the document commands a key can run" },

  // ---- the wiring, which reads the text and decides nothing ----
  // ---- renderers that draw through decorations, not DOM ----
  paneview: { kind: "render", issue: null, why: "the lines of a source box, as CodeMirror decorations" },
  reviewpanel: { kind: "render", issue: null, why: "the review panel's rows" },

  // ---- and the rest of the wiring ----
  table: { kind: "model", issue: 444, why: "what a table cell edit means" },
  panescroll: { kind: "plumbing", issue: null, why: "a source offset as a scroll place" },
  panestate: { kind: "plumbing", issue: null, why: "the pane tree, its zoom and its focus" },
  scrollmap: { kind: "plumbing", issue: null, why: "the mapping between a caret and a scroll place" },
  templates: { kind: "plumbing", issue: null, why: "the template catalogue, read off the engine" },
  compile: { kind: "plumbing", issue: null, why: "schedules a compile and hands it the text; what it hands over is the writer's settings" },
  scanmemo: { kind: "cache", issue: null, why: "keeps a scan for the typing path" },
  runtime: { kind: "transport", issue: null, why: "holds the view and the backend for its callers" },
  indexmirror: { kind: "transport", issue: null, why: "the client half of the engine's note index: opens the document, sends edits" },
  transports: { kind: "transport", issue: null, why: "HTTP, the desktop command and the wasm worker" },
  api: { kind: "transport", issue: null, why: "the types of the wire" },
  channels: { kind: "transport", issue: null, why: "the wire's channels and their queues" },
  compartments: { kind: "plumbing", issue: null, why: "editor state slots" },
  entity: { kind: "plumbing", issue: null, why: "entities to characters" },
  citation: { kind: "plumbing", issue: null, why: "a citation's reference and its place" },
  review: { kind: "plumbing", issue: null, why: "an excerpt for the review panel" },
  panelrows: { kind: "plumbing", issue: null, why: "rows for a panel, from a list another module built" },
  editorstate: { kind: "plumbing", issue: null, why: "the editor's extensions and its key handlers" },
  mode: { kind: "plumbing", issue: null, why: "the nikkud mode a caret is in" },
  lintkit: { kind: "linter", issue: null, why: "a parse finding as a diagnostic" },
  "bracket-lint": { kind: "linter", issue: 443, why: "unclosed brackets, from the client's own parse" },
  "apparatus-lint": { kind: "linter", issue: 443, why: "apparatus findings, from the client's own parse" },
  "numbering-lint": { kind: "linter", issue: 443, why: "numbering findings, from the client's own parse" },
  "sourcenote-lint": { kind: "linter", issue: 443, why: "source notes, from the client's own parse" },
};

const sources = readdirSync(SRC)
  .filter((f) => f.endsWith(".ts") && !f.startsWith("i18n-"))
  .map((f) => [f.replace(/\.ts$/u, ""), readFileSync(path.join(SRC, f), "utf8")]);

/** What the tree says reads the document and draws nothing. */
const discovered = sources.filter(([, body]) => READS.test(body) && !DRAWS.test(body)).map(([name]) => name);

if (process.argv[2] === "--list") {
  for (const name of discovered) console.log(`${(CLASSIFIED[name]?.kind ?? "UNCLASSIFIED").padEnd(12)} ${name}`);
  process.exit(0);
}

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `readers · ${id}`, ok: !!ok, detail });
  if (ok) console.log(`  ✓ readers · ${id}`);
  else console.log(`  ✗ readers · ${id}  — ${detail}`);
};

// ---- 1. nothing reads the document unclassified ----
const unclassified = discovered.filter((name) => !CLASSIFIED[name]);
record(
  "every module that reads the document is classified here",
  unclassified.length === 0,
  `${unclassified.join(", ")} — add a line to CLASSIFIED with a kind` +
    (unclassified.length === 1 ? "" : ` (${unclassified.length} of them)`),
);

// ---- 2. no classification is stale ----
const stale = Object.keys(CLASSIFIED).filter((name) => !discovered.includes(name) && name !== "spans_cache");
record("no classification is stale", stale.length === 0, `${stale.join(", ")}`);

// ---- 3. every classification is a category ----
const offList = Object.entries(CLASSIFIED).filter(([, v]) => !KINDS.includes(v.kind)).map(([n, v]) => `${n}: ${v.kind}`);
record("every classification names a category from the list", offList.length === 0, offList.join(", "));

// ---- 4. the model entries name the issue that moves them ----
const model = Object.entries(CLASSIFIED).filter(([, v]) => v.kind === "model");
const noIssue = model.filter(([, v]) => !Number.isInteger(v.issue)).map(([n]) => n);
record("every model entry names the issue that moves it", noIssue.length === 0, noIssue.join(", "));

// ---- 5. the two numbers that may only fall ----
const MODEL_OF_VIEW = 17; // 2026-12-15. The target is 0: lower it in the commit that retires one.
const READERS = 42; // 2026-12-15. A new reader is red until it is classified; a retired one lowers this.

record(
  `at most ${MODEL_OF_VIEW} modules of the view hold part of the model`,
  model.length <= MODEL_OF_VIEW,
  `${model.length} today`,
);
record(
  `at most ${READERS} modules read the document and draw nothing`,
  discovered.length <= READERS,
  `${discovered.length} today. This is the population ` +
    "`owners` looks at from the other end; both may only fall.",
);
record("the source was really read", sources.length > 100, `${sources.length} modules`);

const red = judge("readers", results, { complete: true });
console.log(
  `\nreaders: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red — ` +
    `${discovered.length} readers, ${model.length} of them model`,
);
process.exit(red ? 1 : 0);
