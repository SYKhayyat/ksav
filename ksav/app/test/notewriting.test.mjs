// The writing view's two boxes: a body box that shows a note only as its marker,
// and a notes box that shows each note whole, drawn as prose and editable in place.
//
// `notesboxcost.test.mjs` holds the drawing against the document drawn from
// nothing; `notesbox-writer.test.mjs` pins the first screen a reader was let down
// by. These are the cases behind the owner's report: a deferred body's prose left
// at the bottom of the body box, an unclosed note left raw, a note inside a note
// chipped in the notes box instead of drawn, and a note's own headings and lists
// kept in the notes box.

import { check, ok, notOk } from "./harness.mjs";
import { EditorState } from "@codemirror/state";
import { FootnoteWidget, proseMode } from "../.tmp-test/ksav-lang.mjs";
import { narrowedTo, narrowing, setNarrow } from "../.tmp-test/narrowing.mjs";

const ALL = { part: "notes", depth: 1 };

function stateOf(doc, scope = null) {
  let st = EditorState.create({ doc, selection: { anchor: 0 }, extensions: [narrowing, proseMode] });
  if (scope) st = st.update({ effects: setNarrow.of({ notes: scope }) }).state;
  return st;
}

/** Every decoration of the writer's drawing, as plain rows. */
function rowsOf(state) {
  const out = [];
  for (let it = state.field(proseMode).deco.iter(); it.value; it.next()) {
    const w = it.value.spec.widget;
    out.push({
      from: it.from,
      to: it.to,
      widget: w,
      cls: it.value.spec.class ?? null,
      replaces: it.value.spec.class === undefined && it.from < it.to,
    });
  }
  return out;
}

/** Is `pos` inside a replaced range of the drawing? */
function replaced(rows, pos) {
  return rows.some((r) => r.replaces && r.from <= pos && pos < r.to);
}

/** Every `#` of `text` between `from` and `to` is markup the drawing hid. */
function markupHidden(rows, doc, from, to) {
  for (let i = from; i < to; i++) if (doc[i] === "#" && !replaced(rows, i)) return i;
  return -1;
}

export async function run() {
  // ---- a deferred body is a marker in the body box, and prose in the notes box
  {
    const doc = 'ראש #הערה_בשם("1") סוף.\n\n#גוף_הערה("1")[שורה ראשונה\nשורה שנייה]';
    const defFrom = doc.indexOf("#גוף_הערה");
    const body = rowsOf(stateOf(doc));
    const chip = body.find((r) => r.widget instanceof FootnoteWidget && r.from === defFrom && r.to === doc.length);
    ok("body box: a deferred body is one chip over the whole call", !!chip);
    notOk("…and none of its prose is in the drawing as visible text", body.some((r) => !r.replaces && r.from < doc.length && r.to > defFrom));

    const notes = stateOf(doc, ALL);
    const piece = narrowedTo(notes).pieces[0];
    const rows = rowsOf(notes);
    ok("notes box: the deferred body is the note shown", doc.slice(piece.from, piece.to).includes("שורה שנייה"));
    check(
      "…and it is not chipped or hidden inside the box",
      rows.filter((r) => r.from < piece.to && r.to > piece.from && (r.widget instanceof FootnoteWidget || r.replaces)),
      [],
    );
  }

  // ---- an unclosed note is still a note in both boxes
  {
    const doc = "פתיחה #הערה[לא נסגר מילים";
    const from = doc.indexOf("#הערה[");
    const body = rowsOf(stateOf(doc));
    const chip = body.find((r) => r.widget instanceof FootnoteWidget && r.from === from && r.to === doc.length);
    ok("body box: an unclosed note is a chip over its text to the end", !!chip);
    notOk("…and none of its words is left raw", doc.slice(doc.indexOf("[") + 1).split(" ").some((w) => w && !replaced(body, doc.indexOf(w))));

    const notes = stateOf(doc, ALL);
    const piece = narrowedTo(notes).pieces[0];
    const rows = rowsOf(notes);
    ok("notes box: an unclosed note is shown whole", doc.slice(piece.from, piece.to).includes("לא נסגר מילים"));
    check(
      "…and no part of its body is replaced",
      rows.filter((r) => r.replaces && r.from < piece.to && r.to > piece.from),
      [],
    );
  }

  // ---- a note on a note is drawn as prose inside the notes box
  {
    const doc = "פתיחה #הערה[חיצונית #הערה[פנימית] עוד] סוף.";
    const innerFrom = doc.indexOf("#הערה[פנימית]");
    const innerText = doc.indexOf("פנימית");
    const body = rowsOf(stateOf(doc));
    ok("body box: the outer note is a chip", body.some((r) => r.widget instanceof FootnoteWidget && r.from === doc.indexOf("#הערה[")));

    const notes = stateOf(doc, ALL);
    const rows = rowsOf(notes);
    notOk("notes box: the inner note is not left as a chip", rows.some((r) => r.widget instanceof FootnoteWidget));
    notOk("…and its words are visible, not replaced", replaced(rows, innerText));
    ok("…with its own command markup hidden", replaced(rows, innerFrom) && replaced(rows, doc.indexOf("]", innerFrom + 1)));
  }

  // ---- a note inside a list item is a marker like any other
  {
    const doc = "פתיחה\n#רשימה(\n  פריט[א #הערה[הערה פנימית] ב],\n)\nסוף";
    const from = doc.indexOf("#הערה[");
    const to = doc.indexOf("] ב]") + 1;
    const rows = rowsOf(stateOf(doc));
    ok("body box: a note in a list item is a chip", rows.some((r) => r.widget instanceof FootnoteWidget && r.from === from && r.to === to));
    const hole = Array.from({ length: to - from }, (_, i) => from + i).find((i) => !replaced(rows, i));
    check("body box: every character of that note is covered", hole, undefined);
  }

  // ---- the notes box renders a note's own markup: bold, lists, headings
  {
    const doc =
      "#הערה[שורה ראשונה\n#הדגשה[שנייה מודגשת]\n#רשימה(\n  פריט[אלף],\n  פריט[בית],\n)\n#כותרת_בהערה[כותרת פנימית]\nשורה אחרונה]";
    const st = stateOf(doc, ALL);
    const piece = narrowedTo(st).pieces[0];
    const rows = rowsOf(st);
    ok("notes box: the note is whole, last line included", doc.slice(piece.from, piece.to).includes("שורה אחרונה"));
    ok("notes box: bold is a bold mark", rows.some((r) => r.cls === "pm-bold" && r.from <= doc.indexOf("שנייה") && r.to > doc.indexOf("שנייה")));
    ok("notes box: a list item is a bullet", rows.some((r) => r.widget?.label === "• "));
    const heading = rows.find((r) => r.cls?.includes("pm-in-note"));
    ok("notes box: a heading written in the note keeps its heading mark", !!heading && heading.cls.includes("pm-h3"));
    const bad = markupHidden(rows, doc, piece.from, piece.to);
    check("notes box: no markup command is left visible in the note", bad, -1);
  }
}
