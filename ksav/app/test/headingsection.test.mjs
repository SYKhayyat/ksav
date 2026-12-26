// Where a heading's section ends when the heading is written inside a box.
//
// The engine's `headingedit headings` draws the line at the container's closing
// bracket and puts the answer on each row (`sectionEnd`, #442). The view's
// `sectionEnd` no longer walks the document: it returns that row's answer. The
// boxed cases themselves are held against the service in
// `test/rules/editrules.mjs`; what is asserted here is the view half — a row
// carries its end, and no row means no section to end.

import { check, ok } from "./harness.mjs";
import { sectionEnd } from "../.tmp-test/headings.mjs";

export async function run() {
  const boxed = "#תיבה[\n#כותרת1[א]\nגוף\n]\n#כותרת1[ב]\nטקסט\n";
  const a = { from: boxed.indexOf("#כותרת1"), to: boxed.indexOf("#כותרת1") + "#כותרת1[א]".length, level: 1, sectionEnd: boxed.indexOf("\n]") + 1 };
  check("the view returns the section end the engine put on the row", sectionEnd(boxed, a, [a]), boxed.indexOf("\n]") + 1);
  const next = { ...a, sectionEnd: boxed.length };
  ok("and a second row keeps its own answer", sectionEnd(boxed, next, [a, next]) === boxed.length);
  ok("a row with no answer has no section end invented for it", sectionEnd(boxed, { from: 0, to: 1, level: 1 }, []) === undefined);
}
