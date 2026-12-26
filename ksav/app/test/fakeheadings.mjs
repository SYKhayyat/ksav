// A stand-in for the engine's heading list in unit tests (#442, #444).
//
// `headings.ts::headings` is the client half of `headingedit headings`: a
// synchronous `remembered` read of the engine's answer, and the conservative
// empty list until that answer lands. The node suite has no engine, so a test
// that asks about a section installs a backend that answers the heading rows
// for its fixture text, then lets the answer land before it asks.

import { headings } from "../.tmp-test/headings.mjs";
import { stubEdits, settledEdits } from "./fakeedits.mjs";

/** The heading rows of a fixture's `#כותרת` / `#כותרת(רמה: N)` marks. */
export function headingsIn(text) {
  const out = [];
  const re = /#כותרת(?:\(רמה:\s*(\d+)\))?\[([^\]]*)\]/gu;
  for (const m of text.matchAll(re)) {
    const from = m.index;
    const level = m[1] ? Number(m[1]) : 1;
    const bracket = m[0].indexOf("[");
    const bodyFrom = from + bracket + 1;
    const bodyTo = bodyFrom + m[2].length;
    out.push({
      from,
      to: from + m[0].length,
      bodyFrom,
      bodyTo,
      level,
      levelFixed: false,
      name: "כותרת",
      lang: /[\u0590-\u05ff]/u.test(text) ? "he" : "en",
      nameTo: from + "#כותרת".length,
      argsFrom: m[1] ? from + "#כותרת(".length : null,
      argsTo: m[1] ? from + m[0].indexOf(")") : null,
    });
  }
  // The engine's `sectionEnd`: the next heading at this level or shallower,
  // or the end of the document.
  for (const h of out) {
    const next = out.find((o) => o.from > h.from && o.level <= h.level);
    h.sectionEnd = next ? next.from : text.length;
  }
  return out;
}

/** The engine's `headingedit` handler for the fixture headings. */
export function headingEditHandler(text, op) {
  return op === "headings" ? { headings: headingsIn(text) } : {};
}

/** Install the stub heading service and return its restore. */
export function stubHeadings() {
  return stubEdits({ headingEdit: headingEditHandler });
}

/** Let the heading lists for `docs` land on the shelf. */
export async function settleHeadings(...docs) {
  for (const doc of docs) headings(doc);
  await settledEdits();
}
