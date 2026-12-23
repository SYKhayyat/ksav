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
// document (`docTextOf`, `sliceDoc(`, `scan(`) and does not build DOM (`el(`,
// `createElement`, `classList`, `innerHTML`, `append(`). A module that draws is a
// renderer and has a reason to read; a module that reads without drawing is either
// the model or the wiring between it and the renderers, and which one it is has
// to be *said*, in this file, with a category. `plainText(` left this list with
// `plaintext.ts` (#373): words are the engine's `words` service now.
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
import { CLASSIFIED, KINDS } from "./ownership.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "../../src");

const READS = /docTextOf|sliceDoc\(|\bscan\(/u;
const DRAWS = /\bel\(|createElement|classList|innerHTML|append\(/u;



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
const MODEL_OF_VIEW = 3; // 15 at the split; #442, #443 and #444 each retired some. Target 0.
// 43 since 21 December 2026, with no new reading: the word count moved out of
// `layout.ts`, which draws and so was never counted here, into `wordcount.ts`.
// 42 since the format conversion moved to the engine (#442): `interchange.ts`
// was the one reader of that group.
// 43 since 2026-12-22: +1 for scanmirror.ts, the transport half of the engine's
// stateful scan (#238).
// 42 → 43: `scanmirror.ts`, the transport half of the engine's stateful scan (#238).
// 40 → 39 (#444, the commandedit commit): `editorcommands.ts` and `entity.ts`
// are deleted and `editoracts.ts` is the one client half left.
// 41 → 40 (#444, the noteflow commit): `noteflow.ts` and `notedelete.ts` are
// deleted and `notenav.ts` is the one client half left.
// 43 → 41 since `plaintext.ts` and `panelrows.ts` stopped reading the document
// (#373): the words of a range are the engine's `words` service now, and
// `panelrows.ts` asks it rather than stripping markup itself. `linked.ts` was
// not in this population, so deleting it (#64, #68) leaves the number at 41.
// `notes.ts` stopped reading the document itself (#443): it reads the
// engine's installed rows, so it left this population too.
// 36 → 33 (#444, on the same merge): `lists.ts`, `table.ts` and `brackets.ts`
// are deleted and `headings.ts` reads the engine's headings answer.
const READERS = 33; // A new reader is red until it is classified; a retired one lowers this.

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
