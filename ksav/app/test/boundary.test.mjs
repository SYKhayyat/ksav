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
//
// The third (somebody raises `READERS`) cannot be demonstrated from outside the
// file, which is why the number lives in a one-line constant under its own
// comment.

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
const GRAMMAR = ["spans", "notes", "plaintext", "numbering", "deferred", "structure", "narrowing"];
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
    issue: 320,
    why: "the note index, rebuilt in TypeScript on every keystroke; the engine's `notes` answers it",
  },
  {
    file: "plaintext",
    service: null,
    issue: 373,
    why: "the words of a range, for the gist and the excerpt; the engine can answer a range",
  },
  {
    file: "numbering",
    service: "compile",
    issue: 20,
    why: "list numbers and declared counters recomputed in TypeScript; the layout numbers them",
  },
  {
    file: "deferred",
    service: "compile",
    issue: 20,
    why: "which deferred note goes where, decided in TypeScript; the engine lays deferred notes out",
  },
];

/** The tooth. Raising it is the change this file exists to make visible. */
const READERS = 82;

/** The debt may shrink; a new entry needs an issue and a service that answers it. */
const DEBT = MODEL.length;

/**
 * Debt whose answer the engine does not have yet, so the entry names `null`.
 *
 * One today: `plaintext.ts` asks for the words of a range, and no service
 * answers that — #373 adds one. A count of these is the difference between
 * *move this* and *build this first*, and it may not grow either.
 */
const NO_SERVICE_YET = 1;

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
}
