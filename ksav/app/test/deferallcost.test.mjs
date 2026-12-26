// What sending every inline note to the foot of the file costs on a large
// sefer.
//
// The sweep itself is the engine's `noteflow defer-all` now (#444): one request
// carries the document and one answer carries the rewritten text and the count.
// The TypeScript implementation this file used to time is deleted, so what is
// left for the view to answer is that the sweep is one ask and not a request
// per note — the engine's own bulk pass is tested in Rust and through
// `test/rules/editrules.mjs`.

import { check, ok } from "./harness.mjs";
import { settledEdits, stubEdits } from "./fakeedits.mjs";
import { noteFlow } from "../.tmp-test/edits.mjs";

export async function run() {
  {
    const text = "א#הערה[ראשונה] ב#הערה[שנייה] ג#הערה[שלישית] ד.\n";
    const away = text.replace(/.#הערה\[([^\]]*)\]/gu, "#הערה_בשם(\"$1\")");
    let asked = 0;
    const stub = stubEdits({
      noteFlow: (doc, op, args) => {
        asked += 1;
        check("the whole sweep is one request", op, "defer-all");
        return { edit: { text: away, moved: 3 } };
      },
    });
    try {
      const answer = await noteFlow(text, "defer-all", { grouped: false });
      await settledEdits();
      check("one ask for every note", asked, 1);
      check("the answer carries the count the view reports", answer.edit?.moved, 3);
      ok("and the rewritten text", typeof answer.edit?.text === "string" && answer.edit.text.includes("#הערה_בשם("));
    } finally {
      stub.restore();
    }
  }
  {
    // Nothing inline: the engine answers no edit, and the view must not send a
    // second ask to find out.
    let asked = 0;
    const stub = stubEdits({
      noteFlow: () => {
        asked += 1;
        return { edit: null };
      },
    });
    try {
      const answer = await noteFlow("סתם טקסט בלי הערות.\n", "defer-all", {});
      await settledEdits();
      check("an empty sweep is one ask", asked, 1);
      check("and no edit", answer.edit, null);
    } finally {
      stub.restore();
    }
  }

  // ---------------------------------- and it stays that way as the sefer grows
  //
  // Two more quadratic walks survived inside the sweep: the outermost-only
  // filter compared every note with every other, and the filing asked every
  // body where its marker stood for every incoming body. At 480 notes neither
  // showed; at 2,880 the sweep took 36 scans and bringing them back 168, and
  // both grew with the square of the note count.
  {
    const text = sefer(480);
    const oneScan = quickest(() => scanFromScratch(text), 3);
    let moved = 0;
    let away = "";
    const cost = quickest(() => {
      const result = deferAllInlineNotes(text);
      moved = result.moved;
      away = result.text;
    }, 3);
    check("the larger fixture has notes to defer", moved, 2880);
    withinScans("sweeping 2,880 notes costs a handful of scans, not dozens", cost, oneScan, 20);

    let back = 0;
    const home = quickest(() => {
      back = inlineAllDeferredNotes(away).moved;
    }, 3);
    check("and they all come back", back, 2880);
    withinScans("bringing 2,880 notes back costs a handful of scans too", home, oneScan, 20);
  }
}
