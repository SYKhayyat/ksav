import { check, ok } from "./harness.mjs";
import { stubEdits, settledEdits } from "./fakeedits.mjs";
import { remembered, rememberPending, shelfState } from "../.tmp-test/edits.mjs";

// The shelf of engine answers the synchronous readers draw from.
//
// A menu prefetches the plan for every command row it holds, marking each one
// pending before the answer lands. That burst used to evict the caret's own
// answers — the structure and list questions the menu reads a moment later to
// decide whether a row is greyed — and the rows greyed out as if the caret were
// somewhere else. A prefetched question is the first thing the shelf gives up,
// and a question read again is newer than one nobody has asked about lately.

export async function run() {
  const fake = stubEdits();
  try {
    const text = "מסמך";
    // The caret's answer, asked first, so a shelf that drops by insertion order
    // would take it before anything asked later.
    remembered("caret:structure", text, async () => ({ structure: "list" }));
    await settledEdits();
    ok(
      remembered("caret:structure", text, async () => ({ structure: null }))?.structure === "list",
      "the caret's answer is on the shelf",
    );

    // Bring the shelf close to its budget with questions nothing asks again.
    for (let i = 0; i < 90; i++) remembered(`cold:${i}`, text, async () => i);
    await settledEdits();

    // Reading the caret's answer again makes it the freshest question there.
    check("hit", shelfState("caret:structure", text), "hit");

    // One menu's prefetch: a menu's worth of pending questions in one burst.
    for (let i = 0; i < 53; i++) rememberPending(`plan:${i}`, text);

    check("the caret's answer survives a menu's prefetch", shelfState("caret:structure", text), "hit");
  } finally {
    fake.restore();
  }
}
