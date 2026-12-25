// The boundary: the model is Rust, the view is TypeScript (#368).
//
// # Why this file exists
//
// Measured on 13 December 2026: 75,065 lines of TypeScript in `app/src` against
// 25,263 in `engine/src`, and **82 modules in `app/src` import the document's
// grammar** — `spans.ts` and the five modules built on it. Some of that is the
// view doing its job: a decoration, a fold, a chip and a caret all have to know
// what is at a place. Some of it is the model living in the view, answering
// questions the engine already answers over the wire, and the product then has
// two answers to one question. #238, #304, #308 and #320 are all downstream of
// that, and it is why a rule can hold in the engine's own tests and break in the
// writer's hands.
//
// So the boundary is written down and made a ratchet rather than an aspiration:
//
//   - **MODEL** is the debt: modules that answer a semantic question the engine
//     already answers. Each names the service that answers it, so the claim is
//     checked against the engine's own registry and not against prose.
//   - **READERS** is one number: how many modules import the grammar at all. It
//     may fall. A new module that imports the grammar is red until somebody
//     decides which it is — which is the only moment the decision is cheap.
//
// # Why a count and not eighty-two reasons
//
// The other seventy-seven are the view, and a file that lists seventy-seven
// reasons is a file nobody reads, signed by whoever was here in December. The
// number is the part that can go wrong without anyone noticing: every reader
// added is a new place where the document is read in TypeScript. When it falls,
// lower the number in the same commit — the check fails if it rises, and a stale
// number is the same failure as a stale claim anywhere else in this tree.
//
// # What is not here
//
// The *editing* modules (`insert.ts`, `lists.ts`, `table.ts`, `headings.ts`)
// read the grammar to write the writer's own command into the document. That is
// the view's work, and `TEST-PLAN.md` L7 keeps it. What is debt is answering a
// question about the document that the engine answers too.

//
// # mutants: the check goes red when —
//
// Executable: `node test/mutants.mjs boundary` applies each one and expects red
// (`test/mutants.mjs`, #371).
//
//   1. a module is added that imports the grammar — verified 2026-12-13 by
//      writing `src/probe-new-reader.ts` with one import: 1 red;
//   2. a debt entry names a service the engine does not have — verified by
//      pointing `spans.ts` at `nosuch`: 1 red.
//   3. a second module guesses the direction of the prose —
//      `boundary-direction-guessed-twice` gives `docs.ts` its own
//      `mostlyHebrew`: 1 red.
//
// The third mutant this header used to carry — `boundary-converter-grows`, one
// more dialect written into `docx.ts` — retired with the converter it grew
// (#442): Word import is the engine's `format` service now and no format
// conversion is left in the view (`CONVERTERS` below is empty), so there is no
// file to grow.
//
// Raising a number (`READERS`, `CONVERTER_LINES`, a converter's own lines)
// cannot be demonstrated from outside the file, which is why each lives in a
// constant under its own comment.

import { check, ok } from "./harness.mjs";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { dirOf } from "../tools/paths.mjs";
import { SERVICES } from "../.tmp-test/services.gen.mjs";

const HERE = dirOf(import.meta.url);
const SRC = path.join(HERE, "..", "src");
const SOURCES = readdirSync(SRC)
  .filter((f) => f.endsWith(".ts") && !f.startsWith("i18n-"))
  .map((f) => [f, readFileSync(path.join(SRC, f), "utf8")]);

/** The modules that hold the grammar. Anything importing one of them reads it. */
const GRAMMAR = ["spans", "notes", "deferred", "structure", "narrowing"];
const importsGrammar = (body) =>
  new RegExp(`from "\\./(${GRAMMAR.join("|")})"`, "u").test(body);

/**
 * The debt, each with the service the engine already has.
 *
 * `issue` is the one that retires the entry. `service` is checked against
 * `services.gen.ts`, which is generated from the engine's own registry — so
 * "the engine already answers this" is a fact this file can be caught on, not a
 * sentence in a plan.
 */
const MODEL = [
  {
    file: "spans",
    service: "scan",
    issue: 238,
    why: "the lexer and the whole-document scan, on the typing path; the engine's `scan` answers it",
  },
  {
    file: "notes",
    service: "notes",
    issue: 443,
    why: "reads a note's own args off the scan for its edits; the index itself is the engine's rows, installed by `indexmirror.ts`",
  },
  {
    file: "deferred",
    service: "compile",
    issue: 20,
    why: "which deferred note goes where, decided in TypeScript; the engine lays deferred notes out",
  },
];

/**
 * Format conversion still in TypeScript: the model's answer, written in the view.
 *
 * **Empty since #442.** Markdown, plain text and Org — both directions — moved
 * to the engine's `format` service first (`interchange.ts`, `org.ts` and
 * `markdown.ts` deleted), and Word followed: `docx.ts` is deleted and the zip
 * and XML reader is `engine/src/docx.rs`. No dialect is converted in the view,
 * so there is nothing left to list with a line cap.
 *
 * The list and the count stay rather than being deleted with the converter: a
 * new converter written in TypeScript is a decision, and the cap says where it
 * has to stop and argue. Measured as code lines — no comments, no blanks.
 */
const CONVERTERS = [];

/** What is left, as measured. It may fall, and lowering it is part of the commit. */
const CONVERTER_LINES = 0;

/** A line that carries code: not blank, not a comment. Used only by the converters. */
const codeLines = (body) =>
  body.split("\n").filter((line) => {
    const t = line.trim();
    return t && !t.startsWith("//") && !t.startsWith("/*") && !t.startsWith("*");
  }).length;

/**
 * The tooth. Raising it is the change this file exists to make visible.
 *
 * 82 → 84 (#304): `sefarim.ts` and `commands.ts` read a command name off a
 * snippet or a `#let` preamble through the one name reader in `spans.ts`
 * instead of spelling its character class themselves. That is a reading kept,
 * not a second answer added — the private regexes they replace were already
 * reading the grammar, and the sweep in `spans.test.mjs` now forbids another.
 *
 * 83 → 84 (2026-12-22, #238): `scanmirror.ts` is the editor's half of the
 * engine's stateful scan; it reads `docTextOf` and installs the engine's
 * answer. A transport, not a new decision — `owners.mjs` classifies it so.
 *
 * 84 → 83 (#373): `plaintext.ts`, the words of a range, is deleted; the engine's
 * `words` service answers it and the callers ask that.
 *
 * 83 (#64, #68): `linked.ts` is deleted for the engine's `linked` service; it
 * was not one of the grammar importers on this tree, so the ceiling stays 83.
 */
// 83 → 82 → 80 with the noteflow and commandedit commits (#444); 80 → 79 with
// the brackets commit, which deletes `brackets.ts` — the delimiter balance rule
// is the engine's `brackets` service and the linter asks it.
// 75 → 76 (2026-12-23): `structure.ts` reads the local list item from the
// scan for the immediate Enter split, and `docswitch.ts` wires the engine's
// note-index landing. Both are transports of the engine's own answers, not a
// new semantic reading.
// 76 → 77: `boxsearch.ts` scopes CodeMirror's search and replace to the
// ranges a narrowed box shows (`narrowedTo`), so a find in a notes box stays
// inside the bodies on screen. That is the view's own range, not a question
// the engine answers.
// 77 → 78: `parts.ts` closes a parallel declaration's parenthesis with
// `matchGroup` from `spans.ts` rather than a private bracket counter, so it
// reads the grammar the one way (the same reason the depth fence forbids the
// counter it replaced).
// 78 → 77: the include graph moved into `scanmemo.ts`, which already imports
// the grammar for its scan memo, so `parts.ts` itself holds none of it.
const READERS = 77;

/** The debt may shrink; a new entry needs an issue and a service that answers it. */
const DEBT = MODEL.length;

/**
 * Debt whose answer the engine does not have yet, so the entry names `null`.
 *
 * None today: the `words` service is built and `plaintext.ts` is deleted (#373).
 * A count of these is the difference between *move this* and *build this first*,
 * and it may not grow either.
 */
const NO_SERVICE_YET = 0;

export async function run() {
  const readers = SOURCES.filter(([, body]) => importsGrammar(body)).map(([f]) => f.replace(/\.ts$/u, ""));

  // ---- the number that may only fall ----
  ok(
    `boundary · no more than ${READERS} modules import the grammar`,
    readers.length <= READERS,
    `${readers.length} today. A new reader is a decision: move the answer to the engine (add it to MODEL ` +
      `with its issue and its service), or keep the reading and raise READERS in this commit. Lower ` +
      `READERS when a module stops importing the grammar.`,
  );
  ok("boundary · the readers were counted", readers.length > 40, `${readers.length} modules`);

  // ---- the debt, entry by entry ----
  const missing = MODEL.filter((m) => !SOURCES.some(([f]) => f === `${m.file}.ts`));
  check("boundary · every module on the debt list exists", missing.map((m) => `${m.file}.ts`), []);

  // A debt module *is* the grammar or reads it; `spans.ts` is the first and
  // imports nothing, which is the one exemption this rule needs.
  const gone = MODEL.filter((m) => {
    if (GRAMMAR.includes(m.file)) return false;
    const body = SOURCES.find(([f]) => f === `${m.file}.ts`)?.[1] ?? "";
    return body && !importsGrammar(body);
  });
  check(
    "boundary · a module on the debt list still reads the grammar, or its line goes",
    gone.map((m) => `${m.file}.ts (retired? then delete its entry and lower DEBT and READERS)`),
    [],
  );

  const serviceNames = new Set(SERVICES.map((s) => s.name));
  check(
    "boundary · every debt entry names a service the engine has, or says it has none yet",
    MODEL.filter((m) => m.service !== null && !serviceNames.has(m.service)).map((m) => `${m.file} → ${m.service}`),
    [],
  );
  ok(
    `boundary · at most ${NO_SERVICE_YET} debt entries have no service to move to`,
    MODEL.filter((m) => m.service === null).length <= NO_SERVICE_YET,
    `${MODEL.filter((m) => m.service === null).map((m) => m.file).join(", ")} — each is a service to build before the module can move`,
  );

  check(
    "boundary · every debt entry carries the issue that retires it",
    MODEL.filter((m) => !Number.isInteger(m.issue) || m.issue <= 0).map((m) => m.file),
    [],
  );

  // A debt entry that is a re-export of another member is not a module, it is a
  // name — and it would hide the real one from the list.
  const reexports = MODEL.filter((m) => {
    const body = SOURCES.find(([f]) => f === `${m.file}.ts`)?.[1] ?? "";
    const code = body.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/[^\n]*/gu, "");
    return /^\s*export\s+\*\s+from/mu.test(code);
  });
  check("boundary · a module on the debt list is a module, not a re-export", reexports.map((m) => m.file), []);

  ok(`boundary · the debt has not grown past ${DEBT}`, MODEL.length <= DEBT, `${MODEL.length} entries`);

  // ---- format conversion: the model the count above cannot see ----
  //
  // `org.ts`, `docx.ts` and `markdown.ts` imported `interchange.ts`, which imported
  // the grammar not at all: it is a table of what a construct *is* plus the walk
  // over the document. So 882 lines that turn a document into another format, in
  // the view, were invisible to a number that counts importers of `spans.ts`.
  //
  // All three are deleted and the list is empty since #442; the count stays so a
  // new converter has to be declared here with its cap, and this says 0.
  const code = new Map(SOURCES.map(([f, body]) => [f.replace(/\.ts$/u, ""), codeLines(body)]));
  check(
    "boundary · no converter grows past the lines it had when it was measured",
    CONVERTERS.filter((c) => (code.get(c.file) ?? Infinity) > c.lines).map(
      (c) => `${c.file}.ts: ${code.get(c.file)} > ${c.lines}`,
    ),
    [],
  );
  const converting = CONVERTERS.reduce((n, c) => n + (code.get(c.file) ?? 0), 0);
  ok(
    `boundary · no more than ${CONVERTER_LINES} lines of format conversion in TypeScript`,
    converting <= CONVERTER_LINES,
    `${converting} today. A new dialect is a decision: write it in the engine, or raise the number in this commit. ` +
      `Lower it when a converter moves; a stale number is the same failure as a stale claim.`,
  );
  check(
    "boundary · every converter names the issue that retires it",
    CONVERTERS.filter((c) => !Number.isInteger(c.issue) || c.issue <= 0).map((c) => c.file),
    [],
  );

  // ---- the direction of the prose: asked of the engine, never guessed here ----
  //
  // `mostlyHebrew` was a model rule — what language a document is mostly in —
  // living in `interchange.ts` and asked by `docx.ts`, `org.ts` and `docs.ts`.
  // It is the engine's `direction` service now (#442), and `docs.inferredDir` is
  // the one place the view asks it.
  check(
    "boundary · the direction of a document is not guessed in the view",
    SOURCES.filter(([, body]) => /export function mostlyHebrew\b/u.test(body)).map(([f]) => f),
    [],
  );
}
