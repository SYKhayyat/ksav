// What sending every inline note to the foot of the file costs on a large
// sefer.
//
// `deferAllInlineNotes` rewrites a finished sefer from inline notes to deferred
// bodies in one pass. It walked every note's existing bodies for each incoming
// body (`neighbours`, which asked each body for its marker by scanning every
// marker), and rebuilt the whole text for each note. On the sefer fixture that
// is cubic-plus-quadratic in the note count: 480 notes took 2.3 s and 4,860
// did not finish in two minutes.
//
// The filing model is indexed once per scan and the text inserted into pieces
// once, so the sweep is proportional to the document. Held against a scan of
// the same text, and end-to-end by deferring and recalling the fixture.

import { check, ok } from "./harness.mjs";
import { quickest, withinScans } from "./costs.mjs";
import { deferAllInlineNotes, inlineAllDeferredNotes } from "../.tmp-test/deferred.mjs";
import { scanFromScratch } from "../.tmp-test/spans.mjs";
import { sefer } from "../tools/seferfixture.mjs";

export function run() {
  // ------------------------------------------------ round trip on many notes
  {
    const text = sefer(60);
    const away = deferAllInlineNotes(text);
    check("every note was moved", away.moved, 360);
    const back = inlineAllDeferredNotes(away.text);
    check("and every note came back", back.moved, 360);
    check("the document is what it was", back.text.trim(), text.trim());
  }

  // ----------------------------------------------------------- the cost
  {
    const text = sefer(80);
    const oneScan = quickest(() => scanFromScratch(text));
    let moved = 0;
    const cost = quickest(() => {
      moved = deferAllInlineNotes(text).moved;
    }, 3);
    ok("the fixture has notes to defer", moved === 480);
    withinScans("sweeping every note to the foot costs tens of scans, not hundreds", cost, oneScan, 40);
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
