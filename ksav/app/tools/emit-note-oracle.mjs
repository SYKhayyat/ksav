// The rules the engine's note index reads by — and the corpus answers the
// retired TypeScript walk was recorded giving (#238, #443).
//
// # Why the documents are frozen and the rules are not
//
// #238 moved the note index into the engine: `noteindex.rs` walks Typst's own
// syntax tree and keeps it edit by edit. While the TypeScript walk existed it
// was the oracle — this fixture was what `notes.ts::notesIn` believed about
// every note in every document in `scan-oracle.json`, and
// `cargo test --test main -- note_oracle::` held the engine to it.
//
// The walk is deleted (#443). The `docs` below are **not** recomputed any
// more: they are the answers it was recorded giving, kept as the oracle the
// engine's own tests are held to, beside the properties that need no second
// implementation (edit independence, offsets that slice their own text, a
// parent that encloses its child, the hostile nesting shapes). Editing this
// file by hand is editing the oracle; when the engine's rule changes on
// purpose, the frozen answers are what say so.
//
// The `rules` are still generated: `noteindex.noteIndexRules()` is the app's
// list (`note-commands.ts`, `channels.ts`), and the engine reads
// `assets/note-rules.json` when a request sends none — Emacs and the CLI have
// no copy of that list.
//
//   node tools/emit-note-oracle.mjs          # rewrite the rules in the fixture
//   node tools/emit-note-oracle.mjs --check  # fail if they are stale

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runAsScript } from "./generated.mjs";
import { load } from "./load.mjs";
import { ENGINE } from "./paths.mjs";

const OUT = join(ENGINE, "tests", "fixtures", "note-oracle.json");
// The rules on their own, for the engine to read a document by when a client
// sends none: Emacs and the CLI have no copy of `note-commands.ts`.
const RULES = join(ENGINE, "assets", "note-rules.json");

const noteindex = await load("noteindex");

/** The recorded note rows, read from the fixture itself. */
function recorded() {
  return JSON.parse(readFileSync(OUT, "utf8")).docs;
}

export function buildFixture() {
  const docs = recorded();
  const note =
    "an oracle: what src/notes.ts answered for this document before the walk was deleted (#443)";
  // One document per line, as in the scan oracle: a thousand rows of offsets
  // are read with grep, not scrolled.
  return `{\n "note": ${JSON.stringify(note)},\n "rules": ${JSON.stringify(
    noteindex.noteIndexRules(),
  )},\n "docs": [\n${docs.map((d) => "  " + JSON.stringify(d)).join(",\n")}\n ]\n}\n`;
}

/** Every generated output, as `[path, wanted, label]`. */
export const OUTPUTS = [
  [OUT, buildFixture(), "note-oracle.json"],
  [RULES, `${JSON.stringify(noteindex.noteIndexRules(), null, 1)}\n`, "note-rules.json"],
];

runAsScript(import.meta.url, OUTPUTS, "note oracle", "node tools/emit-note-oracle.mjs");
