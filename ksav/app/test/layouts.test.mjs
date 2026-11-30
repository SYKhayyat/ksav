// The layout a document opens in when it has none of its own (FRONTENDS §3).

import { check, ok } from "./harness.mjs";
import * as layouts from "../.tmp-test/layouts.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import { notesIn } from "../.tmp-test/notes.mjs";

/** Each box as its mode and scope, left to right and top to bottom. */
const boxes = (t) => panes.leaves(t).map((l) => [l.view.mode, l.view.scope]);
/** Whether every box but the first follows the first by scroll. */
const followsBody = (t) => {
  const [body, ...rest] = panes.leaves(t);
  return rest.every((l) => l.link.leader === body.id && l.link.mode === "scroll");
};

export function run() {
  panes._resetIds();

  {
    const t = layouts.plainLayout();
    check("a plain document opens as its body and its footnotes", boxes(t), [
      ["writer", { part: "body" }],
      ["writer", { part: "notes", series: ["הערה"], depth: 1 }],
    ]);
    ok("…the footnotes following the body by scroll", followsBody(t));
    check("…side by side", t.kind === "split" && t.dir, "row");
    check("a document with no notes yet is the same", boxes(layouts.layoutFor("שלום")), boxes(t));
  }

  {
    const doc = '#ערוץ("מקורות")\nטקסט#הערה(ערוץ: "ביאור")[גוף] ועוד#הערה[א]';
    const t = layouts.layoutFor(doc);
    check(
      "a box per series, used in reading order and then declared",
      boxes(t).slice(1).map(([, s]) => s.series),
      [["ביאור"], ["הערה"], ["מקורות"]],
    );
    ok("…each following the body", followsBody(t));
    check("…in one column beside it", panes.splits(t).filter((s) => s.dir === "col").length, 2);
    check("…which splits its height evenly", panes.rects(t).slice(1).map((r) => +r.h.toFixed(3)), [0.333, 0.333, 0.333]);
  }

  {
    const t = layouts.layoutFor("#fnote[a #tier1[b]]");
    check("notes on notes get a box of their own once there is one", boxes(t).at(-1), ["writer", { part: "notes", depth: 2 }]);
    check("…below the body's notes", boxes(t).length, 3);
  }

  {
    const facts = layouts.factsOf(notesIn("#fnote[a #tier1[b]]"), []);
    check("a note on a note adds no series box of its own", facts.series.length, 1);
    ok("…only the nested one", facts.nested);
  }

  {
    const a = panes.leaves(layouts.plainLayout()).map((l) => l.id);
    const b = panes.leaves(layouts.plainLayout()).map((l) => l.id);
    ok("every layout is built with fresh ids", a.every((id) => !b.includes(id)));
  }
}
