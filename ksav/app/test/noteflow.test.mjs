// An inserted note's caret goes to the box that shows it (FRONTENDS §2, Q9).
//
// Which note holds a caret is the engine's `noteflow at` now (#444); what is
// left in the view is the box routing — which box shows a note, which box the
// caret came from — and the two keys that hand the question to the engine.

import { check, ok, fakeView } from "./harness.mjs";
import * as notenav from "../.tmp-test/notenav.mjs";
import * as layouts from "../.tmp-test/layouts.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import { notesIn } from "../.tmp-test/notes.mjs";
import { stubEdits, settledEdits } from "./fakeedits.mjs";
import { inline, install } from "./noterows.mjs";

export async function run() {
  panes._resetIds();

  const doc = "טקסט#הערה[גוף#הערה[פנימי] עוד] סוף";
  // The engine's rows for this document, as `indexmirror.ts` installs them.
  install(doc, [
    inline(doc, "#הערה[", "גוף#הערה[פנימי] עוד"),
    inline(doc, doc.indexOf("#הערה[", 5), "פנימי", { depth: 1 }),
  ]);
  const notes = notesIn(doc);
  const outer = notes.find((n) => n.depth === 0 && n.series === "הערה");
  const inner = notes.find((n) => n.depth > 0);
  ok("the document has an outer note and one inside it", outer && inner, notes);

  check("a note opens a box of its series", notenav.scopeFor(outer), { part: "notes", series: ["הערה"], depth: 1 });
  check("a note in a note opens the box of nested notes", notenav.scopeFor(inner), { part: "notes", depth: 2 });

  {
    // Deeper than a note on a note (#484): a note at any depth opens the box
    // for its own level, and the derived window has one there for it to use.
    const deep = "#הערה[א #הערה[ב #הערה[ג #הערה[ד]]]]";
    install(deep, [
      inline(deep, "#הערה[", "א #הערה[ב #הערה[ג #הערה[ד]]]"),
      inline(deep, "#הערה[", "ב #הערה[ג #הערה[ד]]]", { depth: 1 }),
      inline(deep, "#הערה[", "ג #הערה[ד]", { depth: 2 }),
      inline(deep, "#הערה[", "ד", { depth: 3 }),
    ]);
    const four = [...notesIn(deep)].sort((a, b) => a.depth - b.depth);
    check("notes at four levels are installed", four.map((n) => n.depth), [0, 1, 2, 3]);
    check("a note at any depth opens the box of its own level", four.map((n) => notenav.scopeFor(n)), [
      { part: "notes", series: ["הערה"], depth: 1 },
      { part: "notes", depth: 2 },
      { part: "notes", depth: 3 },
      { part: "notes", depth: 4 },
    ]);

    const t = layouts.layoutFor(deep);
    const boxes = panes.leaves(t);
    check("the derived window has a box for each of the four levels", boxes.length, 5);
    check("…each deeper box following the box of the level above it", boxes.slice(2).map((l) => l.link.leader), [
      boxes[1].id,
      boxes[2].id,
      boxes[3].id,
    ]);
    check("…and the boxes from level 3 down show the notes of the caret's note", boxes.slice(3).map((l) => l.view.scope), [
      { part: "notes", depth: 1, under: "caret" },
      { part: "notes", depth: 1, under: "caret" },
    ]);

    // A note at depth 3 that no box shows opens a box of level 4 beside the one
    // the caret was in — here the body, the only box there is.
    const lonely = panes.leaf({ scope: { part: "body" }, mode: "writer" }, null);
    const { tree, box } = notenav.withBoxFor(lonely, lonely.id, four[3]);
    const fresh = panes.leaves(tree).at(-1);
    check("a deep note opens the box of its own level", [fresh.id, fresh.view], [box, { scope: { part: "notes", depth: 4 }, mode: "writer" }]);
  }

  {
    const solo = panes.leaf({ scope: { part: "body" }, mode: "writer" }, null);
    const { tree, box } = notenav.withBoxFor(solo, solo.id, outer);
    const [body, fresh] = panes.leaves(tree);
    check("with no box for it, one opens beside the body", [body.id, fresh.id], [solo.id, box]);
    check("…in a row", tree.kind === "split" && tree.dir, "row");
    check("…of the note's series, in the writer", fresh.view, { scope: { part: "notes", series: ["הערה"], depth: 1 }, mode: "writer" });
    check("…following the body by scroll", fresh.link, { leader: solo.id, mode: "scroll" });
  }

  {
    // A document that *has* a note, because a document with none is the body
    // alone — there is no notes box to type from.
    const one = "טקסט#הערה[א]";
    install(one, [inline(one, "#הערה[", "א")]);
    const t = layouts.layoutFor(one);
    const notesBox = panes.leaves(t)[1];
    const { tree } = notenav.withBoxFor(t, notesBox.id, inner);
    const leaves = panes.leaves(tree);
    check("typed from a notes box, the new box opens beside that one", leaves.map((l) => l.id).indexOf(notesBox.id) + 1, leaves.length - 1);
    check("…and still follows the body", leaves.at(-1).link.leader, leaves[0].id);
  }

  {
    // `followIntoNote` asks the engine which note the caret landed in and opens
    // no box when the answer is "none".
    const v = { state: { doc, selection: { main: { head: 1 } } }, dispatch: () => {}, focus: () => {} };
    const edits = stubEdits({ noteFlow: () => ({ note: null }) });
    try {
      void notenav.followIntoNote(null, v);
      check("the engine was asked which note holds the caret", edits.to("noteFlow")[0]?.op, "at");
      check("…at that position", edits.to("noteFlow")[0]?.args.pos, 1);
    } finally {
      edits.restore();
    }
  }

  {
    // A delete answer that lands after the writer has typed is about a text
    // that is gone: its offsets must not be dispatched onto the new one.
    const v = fakeView("שלום", 0);
    let resolve;
    const answer = new Promise((r) => (resolve = r));
    const edits = stubEdits({ noteFlow: () => answer });
    try {
      ok("the delete key is claimed while the answer is out", notenav.deleteIntoNote(v, false, "twoStep", () => {}));
      v.dispatch({ changes: { from: 0, to: 0, insert: "X" } });
      resolve({ edit: { text: "", change: { from: 0, to: 4, insert: "" }, caret: 0 } });
      await settledEdits();
      check("the stale delete does not touch the edited document", v.text(), "Xשלום");
    } finally {
      edits.restore();
    }
  }

  check("Esc with no note just entered is the editor's own", notenav.returnFrom({}), false);
  check("…and is bound as Escape", notenav.escapeBack.key, "Escape");
  ok("the two note-delete keys are bound", notenav.noteDeleteKeys(() => "twoStep", () => {}).map((k) => k.key).join(",") === "Backspace,Delete");
  return settledEdits();
}
