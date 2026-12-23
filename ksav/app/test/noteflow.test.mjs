// An inserted note's caret goes to the box that shows it (FRONTENDS §2, Q9).

import { check, ok } from "./harness.mjs";
import * as noteflow from "../.tmp-test/noteflow.mjs";
import * as layouts from "../.tmp-test/layouts.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import { notesIn } from "../.tmp-test/notes.mjs";
import { inline, install } from "./noterows.mjs";

export function run() {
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

  const inBody = (n) => n.bodyFrom + 1;
  check("a caret in a note's body is in that note", noteflow.noteAt(notes, inBody(outer))?.from, outer.from);
  check("…and in a note inside it, the inner one", noteflow.noteAt(notes, inBody(inner))?.from, inner.from);
  check("a caret in the prose is in no note", noteflow.noteAt(notes, 1), null);

  check("a note opens a box of its series", noteflow.scopeFor(outer), { part: "notes", series: ["הערה"], depth: 1 });
  check("a note in a note opens the box of nested notes", noteflow.scopeFor(inner), { part: "notes", depth: 2 });

  {
    const solo = panes.leaf({ scope: { part: "body" }, mode: "writer" }, null);
    const { tree, box } = noteflow.withBoxFor(solo, solo.id, outer);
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
    const { tree } = noteflow.withBoxFor(t, notesBox.id, inner);
    const leaves = panes.leaves(tree);
    check("typed from a notes box, the new box opens beside that one", leaves.map((l) => l.id).indexOf(notesBox.id) + 1, leaves.length - 1);
    check("…and still follows the body", leaves.at(-1).link.leader, leaves[0].id);
  }

  check("Esc with no note just entered is the editor's own", noteflow.returnFrom({}), false);
  check("…and is bound as Escape", noteflow.escapeBack.key, "Escape");
}
