import { check, ok } from "./harness.mjs";
import { readFile } from "node:fs/promises";
import { noteIndexRules } from "../.tmp-test/noteindex.mjs";
import { seriesOf } from "../.tmp-test/channels.mjs";
import { opensNoteBody } from "../.tmp-test/note-commands.mjs";

// The rules the engine's note index reads by (#238, #443), held to the two
// lists they are derived from — and the note index itself is the engine's now:
// what "is a note" is `engine/tests/note_oracle.rs`'s question (every body
// command is one note with a body, in the stream its name says, and an inline
// note and its deferred spelling index the same). This file keeps the view's
// half honest: the rules are data the app builds, and the app's own `seriesOf`
// and `opensNoteBody` still say what they said before the walk was deleted.

export async function run() {
  const rules = noteIndexRules();

  const engines = JSON.parse(await readFile(new URL("../../engine/assets/note-rules.json", import.meta.url), "utf8"));
  check("the engine's own copy is these rules", engines, rules);

  const notBody = rules.body.filter((c) => !opensNoteBody(c));
  check("every body command is one the view calls a note body", notBody, []);

  const wrongStream = Object.entries(rules.fixed)
    .filter(([c, series]) => seriesOf(c, "") !== series)
    .map(([c]) => c);
  check("every command that names its stream does, by the view's own reader", wrongStream, []);

  check("a plain note is in the default series", seriesOf("הערה", ""), rules.defaultSeries);

  const unknown = Object.keys(rules.fixed).filter((c) => !rules.body.includes(c));
  check("a stream named by a command is only named by a note command", unknown, []);

  ok("there are rules to hold", rules.body.length > 10 && Object.keys(rules.fixed).length > 2 && rules.defs.length > 0);
}
