// The layout a document opens in when it has none of its own (FRONTENDS §3).

import { check, ok } from "./harness.mjs";
import * as layouts from "../.tmp-test/layouts.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import { inline, install } from "./noterows.mjs";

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
    check("a document with no notes opens as its body alone", boxes(t), [["writer", { part: "body" }]]);
    check("a plain document is the same", boxes(layouts.layoutFor("שלום")), boxes(t));
  }

  {
    // The notes are the *apparatus beside* the writing, so they get a column and
    // not half the window: 0.62 read as "two panes that look the same" — the
    // body and its footnotes were the same width and the same type.
    const oneNote = "טקסט#הערה[א]";
    // The note index is the engine's (#443); the node suite has no engine, so
    // the row it would answer is installed for this document.
    install(oneNote, [inline(oneNote, "#הערה[", "א")]);
    const t = layouts.layoutFor(oneNote);
    check("a document with a note opens as its body and its footnotes", boxes(t), [
      ["writer", { part: "body" }],
      ["writer", { part: "notes", series: ["הערה"], depth: 1 }],
    ]);
    ok("…the footnotes following the body by scroll", followsBody(t));
    check("…side by side", t.kind === "split" && t.dir, "row");
    ok("…and the body is the larger of the two", t.kind === "split" && t.frac > 0.65, t.kind === "split" ? t.frac : "no split");
  }

  {
    const doc = '#ערוץ("מקורות")\nטקסט#הערה(ערוץ: "ביאור")[גוף] ועוד#הערה[א]';
    install(doc, [
      inline(doc, '#הערה(ערוץ: "ביאור")[', "גוף", { series: "ביאור" }),
      inline(doc, "#הערה[", "א", { after: doc.indexOf("ועוד") }),
    ]);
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
    const nested = "#fnote[a #tier1[b]]";
    install(nested, [
      inline(nested, "#fnote[", "a #tier1[b]", { command: "fnote" }),
      inline(nested, "#tier1[", "b", { command: "tier1", depth: 1 }),
    ]);
    const t = layouts.layoutFor(nested);
    check("notes on notes get a box of their own once there is one", boxes(t).at(-1), ["writer", { part: "notes", depth: 2 }]);
    check("…below the body's notes", boxes(t).length, 3);
  }

  {
    const shalem = "#fnote[a #tier1[b]]";
    const notes = install(shalem, [
      inline(shalem, "#fnote[", "a #tier1[b]", { command: "fnote" }),
      inline(shalem, "#tier1[", "b", { command: "tier1", depth: 1 }),
    ]);
    const facts = layouts.factsOf(notes, []);
    check("a note on a note adds no series box of its own", facts.series.length, 1);
    check("…only the level it nests to", facts.depths, [2]);
  }

  {
    // Four levels of nesting (#484): a box for every level, with no cap, and
    // each deeper box following the box of the level above it.
    const deep = "#fnote[a #tier1[b #tier2[c #tier3[d]]]]";
    const rows = install(deep, [
      inline(deep, "#fnote[", "a #tier1[b #tier2[c #tier3[d]]]", { command: "fnote", series: "fnote" }),
      inline(deep, "#tier1[", "b #tier2[c #tier3[d]]", { command: "tier1", depth: 1 }),
      inline(deep, "#tier2[", "c #tier3[d]", { command: "tier2", depth: 2 }),
      inline(deep, "#tier3[", "d", { command: "tier3", depth: 3 }),
    ]);
    const t = layouts.layoutFor(deep);
    check("every level the document nests to gets its own box", boxes(t), [
      ["writer", { part: "body" }],
      ["writer", { part: "notes", series: ["fnote"], depth: 1 }],
      ["writer", { part: "notes", depth: 2 }],
      ["writer", { part: "notes", depth: 1, under: "caret" }],
      ["writer", { part: "notes", depth: 1, under: "caret" }],
    ]);
    const [body, one, two, three, four] = panes.leaves(t);
    check("the level-2 box follows the first series box, not the body", two.link, { leader: one.id, mode: "scroll" });
    check("…and level 3 follows level 2, and level 4 level 3", [three.link, four.link], [
      { leader: two.id, mode: "scroll" },
      { leader: three.id, mode: "scroll" },
    ]);
    check("…in a chain that ends at the body", panes.leaders(t, four.id).at(-1).id, body.id);
    check("the levels past the first share the column's height evenly", panes.rects(t).slice(1).map((r) => +r.h.toFixed(3)), [
      0.25, 0.25, 0.25, 0.25,
    ]);
    check("facts carry every level, in order", layouts.factsOf(rows, []).depths, [2, 3, 4]);
  }

  {
    // No ceiling (#484): thirty notes nested in one another give the body, one
    // series box and twenty-nine boxes for the levels below it, each following
    // the box above it, and the column still divides its height evenly.
    const N = 30;
    const OPEN = "#fnote[";
    const deep = OPEN.repeat(N) + "x" + "]".repeat(N);
    const rows = Array.from({ length: N }, (_, d) => {
      const from = d * OPEN.length;
      const close = deep.length - 1 - d;
      return {
        from,
        to: close + 1,
        bodyFrom: from + OPEN.length,
        bodyTo: close,
        hasBody: true,
        command: "fnote",
        depth: d,
        series: d === 0 ? "fnote" : "הערה",
        deferred: null,
      };
    });
    install(deep, rows);
    check("facts carry every level to thirty, in order", layouts.factsOf(rows, []).depths, Array.from({ length: N - 1 }, (_, i) => i + 2));
    const t = layouts.layoutFor(deep);
    const leaves = panes.leaves(t);
    check("a document thirty notes deep gets a box for every level", leaves.length, N + 1);
    check("…the first series' box, the notes on notes, and a caret-anchored box below", leaves.slice(1).map((l) => l.view.scope), [
      { part: "notes", series: ["fnote"], depth: 1 },
      { part: "notes", depth: 2 },
      ...Array.from({ length: N - 2 }, () => ({ part: "notes", depth: 1, under: "caret" })),
    ]);
    ok(
      "…and every box below the first series box follows the one above it",
      leaves.slice(2).every((l) => l.link.leader === leaves[leaves.indexOf(l) - 1].id),
    );
    check("…giving each box an even share of the column", +panes.rects(t)[1].h.toFixed(6), +(1 / N).toFixed(6));
  }

  {
    const a = panes.leaves(layouts.plainLayout()).map((l) => l.id);
    const b = panes.leaves(layouts.plainLayout()).map((l) => l.id);
    ok("every layout is built with fresh ids", a.every((id) => !b.includes(id)));
  }

  {
    // The window a document was saved with.
    const body = panes.leaf({ scope: { part: "body" }, mode: "writer" });
    const other = panes.leaf({ scope: { doc: "elsewhere", part: "file" }, mode: "source" }, null, {
      link: { leader: body.id, mode: "scroll" },
    });
    const saved = layouts.portable(panes.splitOf("col", body, other, 0.3));
    check("a box pinned to another library document is kept unpinned", panes.leaves(saved)[1].view, { scope: { part: "file" }, mode: "source" });
    check("…and the rest of the window as it was", [saved.dir, saved.frac], ["col", 0.3]);

    const back = layouts.layoutOf({ body: "#fnote[a]", layout: JSON.parse(JSON.stringify(saved)) });
    check("a document opens in the window it was saved with", panes.leaves(back).map((l) => l.view.mode), ["writer", "source"]);
    ok("…with ids of its own", panes.leaves(back).every((l) => l.id !== body.id && l.id !== other.id));
    check("…and its links carried to them", panes.leaves(back)[1].link.leader, panes.leaves(back)[0].id);

    check("one saved without a window opens in the one its text gives", boxes(layouts.layoutOf({ body: "x" })), boxes(layouts.plainLayout()));
    check("…and so does one whose window is not a window", boxes(layouts.layoutOf({ body: "x", layout: { kind: "nonsense" } })), boxes(layouts.plainLayout()));
    check("a layout file that is not JSON is no layout", layouts.parseLayout("{"), null);
    check("…and no file is none", layouts.parseLayout(null), null);

    // #352: the same boxes in the same splits are the same shape, whatever
    // their session ids or document pins; a different split is not.
    const again = layouts.layoutOf({ body: "x", layout: JSON.parse(JSON.stringify(saved)) });
    const plain = layouts.layoutOf({ body: "x" });
    check("an arrangement compares by its boxes, not by session ids or pins", layouts.shape(again), layouts.shape(back));
    ok("…a different arrangement has a different shape", layouts.shape(plain) !== layouts.shape(again));
    ok("…and a moved splitter changes it", layouts.shape(panes.splitOf("col", body, other, 0.6)) !== layouts.shape(saved));
  }
  {
    // A window kept under a name, for any document.
    const from = '#ערוץ("מקורות")\nטקסט#הערה(ערוץ: "ביאור")[גוף] ועוד#הערה[א]';
    install(from, [
      inline(from, '#הערה(ערוץ: "ביאור")[', "גוף", { series: "ביאור" }),
      inline(from, "#הערה[", "א", { after: from.indexOf("ועוד") }),
    ]);
    const n = layouts.named("three", layouts.layoutFor(from), from, "d1");
    const kept = JSON.parse(JSON.stringify(n));
    check("a named layout keeps its series by role, not by name", panes.leaves(kept.tree).slice(1).map((l) => l.view.scope.roles), [[0], [1], [2]]);
    check("…and survives being stored", layouts.namedLayouts([kept, { junk: 1 }, null]).map((x) => x.name), ["three"]);

    const other = 'טקסט#הערה(ערוץ: "רשי")[x] ועוד#הערה[y]';
    const installOther = () =>
      install(other, [
        inline(other, '#הערה(ערוץ: "רשי")[', "x", { series: "רשי" }),
        inline(other, "#הערה[", "y", { after: other.indexOf("ועוד") }),
      ]);
    installOther();
    const t = layouts.applied(kept, other, "d2");
    check(
      "applied elsewhere, each role finds that document's series",
      boxes(t).slice(1).map(([, s]) => s.series),
      [["רשי"], ["הערה"]],
    );
    ok("…a role it has no series for takes its box with it", boxes(t).length === 3);
    ok("…and the boxes left still follow the body", followsBody(t));

    // A box pinned to one note.
    const body = panes.leaf({ scope: { part: "body" }, mode: "writer" });
    const pin = panes.leaf({ scope: { part: "notes", under: "n7" }, mode: "writer" });
    install(from, [
      inline(from, '#הערה(ערוץ: "ביאור")[', "גוף", { series: "ביאור" }),
      inline(from, "#הערה[", "א", { after: from.indexOf("ועוד") }),
    ]);
    const p = JSON.parse(JSON.stringify(layouts.named("pin", panes.splitOf("row", body, pin), from, "d1")));
    check("a pin holds in the document it was made in", panes.leaves(layouts.applied(p, from, "d1"))[1].view.scope.under, "n7");
    check("…and is let go anywhere else", panes.leaves(layouts.applied(p, from, "d2"))[1].view.scope, { part: "notes" });

    // Nothing left of it.
    const lone = panes.leaf({ scope: { part: "notes", series: ["מקורות"] }, mode: "writer" });
    install(from, [
      inline(from, '#הערה(ערוץ: "ביאור")[', "גוף", { series: "ביאור" }),
      inline(from, "#הערה[", "א", { after: from.indexOf("ועוד") }),
    ]);
    const gone = JSON.parse(JSON.stringify(layouts.named("lone", lone, from, "d1")));
    installOther();
    check("a layout with no box for this document is the document's own", boxes(layouts.applied(gone, other, "d2")), boxes(layouts.layoutFor(other)));
    check("…and so is one that is not a window", boxes(layouts.applied({ ...gone, tree: 7 }, other, "d2")), boxes(layouts.layoutFor(other)));
  }
}
