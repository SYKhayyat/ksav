// Moving a legacy note to the page foot must actually move it. Commands like
// `#הערתסיום` and `#הערת_גיליון` carry their destination in the command name;
// the foot has no channel argument to write (it is the default stream), so the
// command itself has to be replaced or the conversion is a no-op.

import { check, ok } from "./harness.mjs";
import { noteDestination, notesIn, retargetNote } from "../.tmp-test/notes.mjs";
import { deferred, install, inline } from "./noterows.mjs";

export async function run() {
  {
    const doc = "פתיחה #הערתסיום[עיין שם] סוף\n";
    install(doc, [inline(doc, "#הערתסיום[", "עיין שם", { command: "הערתסיום", series: "הערה" })]);
    const note = notesIn(doc)[0];
    check("the legacy endnote starts at the back", noteDestination(doc, note).dest, "end");
    const moved = retargetNote(doc, note, { dest: "foot", region: null });
    ok("moving it to the foot changes the note", moved.text !== doc, moved.text);
    ok("…to the foot command with its prose", moved.text.includes("#הערה[עיין שם]"), moved.text);
    const row = { ...note, command: "הערה", from: moved.text.indexOf("#הערה["), to: moved.text.indexOf("]") + 1 };
    check("…and reads back as a foot note", noteDestination(moved.text, row).dest, "foot");
  }
  {
    const doc = 'פתיחה #הערה_בשם("1", סוג: הערתסיום) סוף.\n\n#גוף_הערה("1")[עיין שם]';
    const def = '#גוף_הערה("1")[עיין שם]';
    install(doc, [deferred(doc, '#הערה_בשם("1", סוג: הערתסיום)', { name: "1", command: "הערתסיום", def, body: "עיין שם" })]);
    const note = notesIn(doc)[0];
    check("the deferred endnote starts at the back", noteDestination(doc, note).dest, "end");
    const moved = retargetNote(doc, note, { dest: "foot", region: null });
    ok("moving the deferred note to the foot drops its endnote kind", moved.text.includes('#הערה_בשם("1")'), moved.text);
    ok("…and leaves its body at the end", moved.text.includes(def), moved.text);
  }
}
