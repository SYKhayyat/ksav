// Where a heading's section ends when the heading is written inside a box.
//
// A heading inside a `#תיבה[…]`, a note or a table cell has its section inside
// that container. The engine's `headingedit` draws the line at the container's
// closing bracket; `sectionEnd` — which narrows a pane and tidies a deferred
// note by the section — used to run to the next heading of the same level
// wherever it was, past the `]` and out of the box.

import { check, ok } from "./harness.mjs";
import { sectionEnd } from "../.tmp-test/headings.mjs";

const row = (doc, from, to, level = 1) => ({ from, to, level });

export async function run() {
  const boxed = "#תיבה[\n#כותרת1[א]\nגוף\n]\n#כותרת1[ב]\nטקסט\n";
  const a = row(boxed, boxed.indexOf("#כותרת1"), boxed.indexOf("#כותרת1") + "#כותרת1[א]".length);
  const b = row(boxed, boxed.lastIndexOf("#כותרת1"), boxed.lastIndexOf("#כותרת1") + "#כותרת1[ב]".length);
  check(
    "a section inside a box ends at the box's bracket",
    sectionEnd(boxed, a, [a, b]),
    boxed.indexOf("\n]") + 1,
  );

  const around = "#כותרת1[א]\n#תיבה[\n#כותרת1[ב]\nגוף\n]\n#כותרת1[ג]\n";
  const first = row(around, around.indexOf("#כותרת1"), around.indexOf("#כותרת1") + "#כותרת1[א]".length);
  const inner = row(around, around.indexOf("#כותרת1[ב]"), around.indexOf("#כותרת1[ב]") + "#כותרת1[ב]".length);
  const last = row(around, around.indexOf("#כותרת1[ג]"), around.indexOf("#כותרת1[ג]") + "#כותרת1[ג]".length);
  ok(
    "a heading inside a box does not end a section outside it",
    sectionEnd(around, first, [first, inner, last]) === last.from,
  );
  ok(
    "a section inside the box still ends at the bracket",
    sectionEnd(around, inner, [first, inner, last]) === around.indexOf("\n]") + 1,
  );
}
