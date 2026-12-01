import { check, ok } from "./harness.mjs";
import { readFile } from "node:fs/promises";
import { noteIndexRules } from "../.tmp-test/noteindex.mjs";
import { notesIn } from "../.tmp-test/notes.mjs";

// The rules the engine's note index reads by (#238) say, as data, what
// `notes.ts` decides in code. Each rule is held to that code here, one command
// at a time, so a rule that drifts names the command it drifted on. The
// corpus-wide parity is `engine/tests/note_oracle.rs`.

export async function run() {
  const rules = noteIndexRules();

  const engines = JSON.parse(await readFile(new URL("../../engine/assets/note-rules.json", import.meta.url), "utf8"));
  check("the engine's own copy is these rules", engines, rules);

  const notAlone = rules.body.filter((c) => {
    const notes = notesIn(`א #${c}[ב] ג`);
    return notes.length !== 1 || notes[0].command !== c || !notes[0].hasBody;
  });
  check("every body command is a note with a body, by itself", notAlone, []);

  const wrongStream = Object.entries(rules.fixed)
    .filter(([c, series]) => notesIn(`#${c}[ב]`)[0]?.series !== series)
    .map(([c]) => c);
  check("every command that names its stream lands in it", wrongStream, []);

  check("a plain note is in the default series", notesIn("#הערה[ב]")[0]?.series, rules.defaultSeries);

  const unknown = Object.keys(rules.fixed).filter((c) => !rules.body.includes(c));
  check("a stream named by a command is only named by a note command", unknown, []);

  ok("there are rules to hold", rules.body.length > 10 && Object.keys(rules.fixed).length > 2 && rules.defs.length > 0);
}
