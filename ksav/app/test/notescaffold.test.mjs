// A render call for one apparatus must not be mistaken for a different one
// whose command merely starts with the same letters. `endnotes_side` does not
// print the default endnote stream, so a writer who has only that call still
// needs `#endnotes()`.

import { check, ok } from "./harness.mjs";
import { hasLine, scaffold } from "../.tmp-test/notes.mjs";

export async function run() {
  ok("a whole line matches", hasLine("#הערות_בסוף()\n", "#הערות_בסוף()"));
  ok(
    "a longer command with the same prefix does not match",
    !hasLine('#הערות_בסוף_צד(זרמים: ("אחר"))\n', "#הערות_בסוף()"),
  );
  ok(
    "…in English too",
    !hasLine('#endnotes_side(streams: ("other"))\n', "#endnotes()"),
  );

  const doc = 'טקסט #הערתסיום[הערה]\n\n#הערות_בסוף_צד(זרמים: ("אחר"))\n';
  const r = scaffold(doc, 5, { dest: "end", region: null }, "he", null, "#הערתסיום");
  ok(
    "adding a legacy endnote gets its own render call even beside endnotes_side",
    r.text.includes("#הערות_בסוף()"),
    r.text,
  );
}
