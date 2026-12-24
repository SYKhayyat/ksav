// The retype harness's own measurements.
//
// Its layout-jump check is what would notice a reflow that moved the writer's
// text for no reason, so it has to be right itself: comparing lines by their
// text matched the first of two blank lines and reported a jump whenever the
// second one moved.

import { check } from "./harness.mjs";
import { layoutShift, keysForInserted, parseKsavBlocks, signature } from "./rules/retype.mjs";

export function run() {
  const line = (text, top, left = 40) => ({ text, top, bottom: top + 26, left, right: 400 });
  check(
    "two identical blank lines are compared in place, not matched by text",
    layoutShift(
      [line("א", 10), line("", 40), line("", 70)],
      [line("א", 10), line("", 40), line("", 70)],
    ),
    null,
  );
  check(
    "a real jump is still reported by line index",
    layoutShift([line("א", 10), line("ב", 40)], [line("א", 10), line("ב", 90)]),
    { index: 1, d: 50 },
  );
  check(
    "a different document's line count is not a jump",
    layoutShift([line("א", 10)], [line("א", 10), line("ב", 40)]),
    null,
  );

  const keys = Array.from({ length: 6 }, (_, i) => ({ t: i * 30 }));
  check(
    "a visible insertion is timed from the keys that typed it",
    keysForInserted(keys, [..." נוסף"]).map((k) => k.t),
    [30, 60, 90, 120, 150],
  );
  check(
    "a whole typed string is timed from the first key",
    keysForInserted(keys.slice(0, 2), [..."שש"]).map((k) => k.t),
    [0, 30],
  );

  // A list inside a note is the note's block, not a block of the document
  // around it. The scanner used to walk into the note and steal it.
  const src = "טקסט#הערה[פתיחה.\n\n#רשימה(\n  פריט[אחד],\n  פריט[שנים],\n)\n\nסוף.] ועוד";
  const sig = signature(parseKsavBlocks(src));
  check("the note keeps the list inside it", sig.length, 1);
  check(
    "…as one paragraph with the note and its list and tail",
    sig[0],
    "P:טקסט{NOTE:P:פתיחה.|L0:0:אחד|L0:0:שנים|P:סוף.} ועוד",
  );
}
