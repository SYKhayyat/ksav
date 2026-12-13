// The vocabulary comes from the wire, and the escapes come from one place (#368).
//
// # Why this file exists
//
// `engine.gen.ts` and `services.gen.ts` are generated from the engine's own
// tables — the command names, their arguments, the regions and knobs, the
// services and their paths. Everything the app *knows* about the language is
// supposed to come from there, and twice it did not:
//
//   - `emit-engine.mjs` regex-read the Typst prelude as **text** to learn the
//     vocabularies and parameters, so the generator's own answer was a string
//     match over a language (#308 — the aliases were fixed, the rest were not);
//   - the markup escape set was written out **by hand in two places**, this side
//     having five of the ten characters `engine/src/escape.rs` has, and both
//     writing the same Girsa `מראה_מקום` body — so what one escaped, the other
//     did not (`engine.gen.ts:593`, `MARKUP_ESCAPES`).
//
// Both are the same defect: a second copy of a vocabulary, which agrees until
// the day one side moves. Two rules hold it down, and both are cheap:
//
//   1. **No hand-written markup escape set.** A string literal made only of
//      markup characters is a second copy of `MARKUP_ESCAPES`. Read it from the
//      generated file.
//   2. **No hand-written list of commands.** An array literal of four or more
//      command names is a second copy of the command table — unless the file is
//      one of the *offering tables*: the places that say which commands a
//      context offers (`marks.ts`, `channels.ts`, `placement.ts`). What a
//      command *is* comes from the generated file; which ones are offered is a
//      judgement the view makes, and each such file is named below with why.
//
// # Why these two and not "no literals anywhere"
//
// A test that forbade every `#הערה` in `app/src` would be red in fifty files
// and teach nothing: writing a command into a document is the editor's job. What
// must not exist is a *copy of the table* — the thing that drifts.

//
// # mutants: the check goes red when —
//
// Executable: `node test/mutants.mjs grammar` applies each one and expects red
// (`test/mutants.mjs`, #371).
//
//   1. a copy of the escape set is written by hand — verified 2026-12-13 with
//      `src/probe-esc.ts` holding `"#[]$*_<>@"`: 1 red;
//   2. a list of four command names is declared in a file that is not an
//      offering table — verified the same day with `src/probe-list.ts`: 1 red;
//   3. an exempted offering table stops holding one — the `stale` check.

import { check, ok } from "./harness.mjs";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { dirOf } from "../tools/paths.mjs";
import { COMMAND_EN, MARKUP_ESCAPES, VOCABULARY, CONTAINERS, STRUCTURAL_CHILDREN } from "../.tmp-test/engine.gen.mjs";

const HERE = dirOf(import.meta.url);
const SRC = path.join(HERE, "..", "src");

/** Everything the generated file says a command or a knob can be called. */
const NAMES = new Set([
  ...Object.keys(COMMAND_EN),
  ...Object.values(VOCABULARY).flatMap((v) => (Array.isArray(v) ? v : [])),
  ...CONTAINERS,
  ...Object.keys(STRUCTURAL_CHILDREN),
  ...Object.values(STRUCTURAL_CHILDREN).flatMap((v) => [...v]),
]);

/**
 * Files that say which commands a context offers, and so hold lists of command
 * names by design. Each is a *choice about the writer's surface*, not a copy of
 * the language: the names still come from the generated file, and the list is
 * which of them this surface shows.
 */
const OFFERING = new Set([
  "marks.ts", // which marks the review apparatus offers, by kind
  "channels.ts", // which note channels the chooser offers, in order
  "placement.ts", // which commands change where a note lands
  "ribbon.ts", // which commands the ribbon puts on a tab
  "shrink.ts", // which commands the narrow-window layout keeps
  "styles.ts", // which commands a styles panel owns, by area
]);

// Six files today, and that is the point of naming them: a seventh has to be
// argued for in this list, and the argument is *this surface chooses among the
// language's commands* rather than *this file knows the language*. The three
// added on the first run (`ribbon`, `shrink`, `styles`) are the same kind of
// table as the first three — which ones to show — and are not copies: every name
// in them is a key of the generated file, which is what makes them findable at
// all.

const SOURCES = readdirSync(SRC)
  .filter((f) => f.endsWith(".ts") && !f.startsWith("i18n-") && f !== "engine.gen.ts")
  .map((f) => [f, readFileSync(path.join(SRC, f), "utf8")])
  // Comments are stripped: every paragraph explaining the old arrangement would
  // otherwise be caught by the rule that forbids it.
  .map(([f, body]) => [f, body.replace(/\/\*[\s\S]*?\*\//gu, " ").replace(/\/\/[^\n]*/gu, " ")]);

export async function run() {
  const escapes = new Set(MARKUP_ESCAPES.split(""));
  ok("grammar · the generated file names the markup escapes", escapes.size >= 8, `${MARKUP_ESCAPES.split("").length} characters`);
  ok("grammar · the generated file names the commands", NAMES.size > 200, `${NAMES.size} names`);

  // ---- rule 1: one escape set ----
  const copies = [];
  for (const [f, body] of SOURCES) {
    for (const m of body.matchAll(/"([^"\\\n]{4,24})"/gu)) {
      const chars = [...m[1]];
      if (chars.length >= 4 && chars.every((c) => escapes.has(c))) copies.push(`${f}: ${JSON.stringify(m[1])}`);
    }
  }
  check("grammar · the markup escape set is read from the generated file, not copied", copies, []);

  // ---- rule 2: the command table has one home ----
  const tables = [];
  for (const [f, body] of SOURCES) {
    if (OFFERING.has(f)) continue;
    for (const m of body.matchAll(/\[([^\[\]]{0,600}?)\]/gu)) {
      const items = [...m[1].matchAll(/"([^"]*)"/gu)].map((x) => x[1]);
      if (items.length < 4) continue;
      const known = items.filter((i) => NAMES.has(i));
      if (known.length === items.length) tables.push(`${f}: [${items.slice(0, 4).join(", ")}…]`);
    }
  }
  check("grammar · a list of command names is not declared here", tables, []);

  // ---- the exemption list is a claim, not a skip ----
  const stale = [...OFFERING].filter((f) => {
    const body = SOURCES.find(([g]) => g === f)?.[1] ?? "";
    return ![...body.matchAll(/\[([^\[\]]{0,600}?)\]/gu)].some((m) => {
      const items = [...m[1].matchAll(/"([^"]*)"/gu)].map((x) => x[1]);
      return items.length >= 4 && items.every((i) => NAMES.has(i));
    });
  });
  check("grammar · a file exempted as an offering table still holds one", stale, []);
}
