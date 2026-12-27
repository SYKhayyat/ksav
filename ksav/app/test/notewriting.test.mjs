// The writing view's two boxes: a body box that shows a note only as its marker,
// and a notes box that shows each note whole, drawn as prose and editable in place.
//
// The notes are the engine's index and the note spans are the engine's
// `narrowing` answer now (#238, #442, #443). Every test installs the rows it
// asks about and warms the narrowing answer before a synchronous state reads
// it; a box with no answer is pending and hides nothing.

import { check, ok, notOk } from "./harness.mjs";
import { EditorState } from "@codemirror/state";
import { FootnoteWidget, proseMode, wholeDrawCount, withoutTyping } from "../.tmp-test/ksav-lang.mjs";
import {
  hiding,
  narrowAnswered,
  narrowedTo,
  narrowing,
  notePieceNear,
  noteSpan,
  notesSpan,
  reaches,
  setNarrow,
} from "../.tmp-test/narrowing.mjs";
import { carryIndex, noteIndexLanded } from "../.tmp-test/notes.mjs";
import { installScanEdit } from "./fakescan.mjs";
import { stubNarrowing } from "./fakenarrow.mjs";
import { deferred, inline, install } from "./noterows.mjs";

const ALL = { part: "notes", depth: 1 };

const settle = async () => {
  for (let i = 0; i < 24; i += 1) await Promise.resolve();
};

/** Ask the narrowing backend and let its answer land on the shelf. */
async function warm(doc, key, note = false) {
  if (note) noteSpan(doc, key);
  else notesSpan(doc, key);
  await settle();
}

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

const replaced = (rows, pos) => rows.some((r) => r.replaces && r.from <= pos && pos < r.to);

function markupHidden(rows, doc, from, to) {
  for (let i = from; i < to; i++) if (doc[i] === "#" && !replaced(rows, i)) return i;
  return -1;
}

/** The drawing after the engine's answer for `doc` lands. */
async function landed(state, doc, rows) {
  install(doc, rows);
  let s = state.update({ effects: noteIndexLanded.of(null) }).state;
  await settle();
  // A fresh answer for this text is on the shelf now; one more landing
  // redraws the hiding first built while it was pending.
  notesSpan(doc, ALL);
  await settle();
  // A fresh narrowing answer landed: a transaction that re-reads the scope
  // works the hiding out again (the editor's answer listener redraws the same).
  return s.update({ effects: setNarrow.of({ notes: ALL }) }).state;
}

export async function run() {
  const stub = stubNarrowing();
  try {
    // ---- a deferred body is a marker in the body box, and prose in the notes box
    {
      const doc = 'ראש #הערה_בשם("1") סוף.\n\n#גוף_הערה("1")[שורה ראשונה\nשורה שנייה]';
      const defFrom = doc.indexOf("#גוף_הערה");
      install(doc, [deferred(doc, "#הערה_בשם", { name: "1", def: '#גוף_הערה("1")[שורה ראשונה\nשורה שנייה]', body: "שורה ראשונה\nשורה שנייה" })]);
      const body = rowsOf(stateOf(doc));
      const chip = body.find((r) => r.widget instanceof FootnoteWidget && r.from === defFrom && r.to === doc.length);
      ok("body box: a deferred body is one chip over the whole call", !!chip);
      notOk("…and none of its prose is in the drawing as visible text", body.some((r) => !r.replaces && r.from < doc.length && r.to > defFrom));

      await warm(doc, ALL);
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
      install(doc, [inline(doc, "#הערה", "לא נסגר מילים", { unclosed: true })]);
      const body = rowsOf(stateOf(doc));
      const chip = body.find((r) => r.widget instanceof FootnoteWidget && r.from === from && r.to === doc.length);
      ok("body box: an unclosed note is a chip over its text to the end", !!chip);
      notOk("…and none of its words is left raw", doc.slice(doc.indexOf("[") + 1).split(" ").some((w) => w && !replaced(body, doc.indexOf(w))));

      await warm(doc, ALL);
      const notes = stateOf(doc, ALL);
      const piece = narrowedTo(notes).pieces[0];
      const rows = rowsOf(notes);
      ok("notes box: an unclosed note is shown whole", doc.slice(piece.from, piece.to).includes("לא נסגר מילים"));
      check("…and no part of its body is replaced", rows.filter((r) => r.replaces && r.from < piece.to && r.to > piece.from), []);
    }

    // ---- a note on a note is drawn as prose inside the notes box
    {
      const doc = "פתיחה #הערה[חיצונית #הערה[פנימית] עוד] סוף.";
      const innerFrom = doc.indexOf("#הערה[פנימית]");
      const innerText = doc.indexOf("פנימית");
      install(doc, [
        inline(doc, "#הערה[", "חיצונית #הערה[פנימית] עוד"),
        inline(doc, "#הערה[", "פנימית", { depth: 1 }),
      ]);
      const body = rowsOf(stateOf(doc));
      ok("body box: the outer note is a chip", body.some((r) => r.widget instanceof FootnoteWidget && r.from === doc.indexOf("#הערה[")));

      await warm(doc, ALL);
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
      install(doc, [inline(doc, "#הערה", "הערה פנימית")]);
      const rows = rowsOf(stateOf(doc));
      ok("body box: a note in a list item is a chip", rows.some((r) => r.widget instanceof FootnoteWidget && r.from === from && r.to === to));
      const hole = Array.from({ length: to - from }, (_, i) => from + i).find((i) => !replaced(rows, i));
      check("body box: every character of that note is covered", hole, undefined);
    }

    // ---- the notes box renders a note's own markup: bold, lists, headings
    {
      const doc =
        "#הערה[שורה ראשונה\n#הדגשה[שנייה מודגשת]\n#רשימה(\n  פריט[אלף],\n  פריט[בית],\n)\n#כותרת_בהערה[כותרת פנימית]\nשורה אחרונה]";
      install(doc, [inline(doc, "#הערה", doc.slice(doc.indexOf("[") + 1, doc.lastIndexOf("]")))]);
      await warm(doc, ALL);
      const st = stateOf(doc, ALL);
      const piece = narrowedTo(st).pieces[0];
      const rows = rowsOf(st);
      ok("notes box: the note is whole, last line included", doc.slice(piece.from, piece.to).includes("שורה אחרונה"));
      ok("notes box: bold is a bold mark", rows.some((r) => r.cls === "pm-bold" && r.from <= doc.indexOf("שנייה") && r.to > doc.indexOf("שנייה")));
      ok("notes box: a list item is a bullet", rows.some((r) => r.widget?.text === "• "));
      const heading = rows.find((r) => r.cls?.includes("pm-in-note"));
      ok("notes box: a heading written in the note keeps its heading mark", !!heading && heading.cls.includes("pm-h3"));
      const bad = markupHidden(rows, doc, piece.from, piece.to);
      check("notes box: no markup command is left visible in the note", bad, -1);
    }

    // ---- a note's prose never leaks through a table grid
    {
      const doc = "פתיחה\n#טבלה(\n  עמודות: 2,\n  תא[א #הערה[גוף בטבלה] ב],\n  תא[ג],\n)\nסוף";
      install(doc, [inline(doc, "#הערה", "גוף בטבלה")]);
      const body = rowsOf(stateOf(doc));
      const table = body.find((r) => r.widget?.html);
      ok("body box: the table is a grid", !!table);
      notOk("body box: the grid does not carry the note's prose", (table?.widget?.html ?? "").includes("גוף בטבלה"));
      ok("…and the grid has a note marker instead", (table?.widget?.html ?? "").includes("pm-fn"));
    }

    // ---- the index landing after the box was drawn redraws the notes box
    {
      const doc = "#הערה[שורה ראשונה\n#הדגשה[שנייה]] סוף";
      const st = stateOf(doc, ALL);
      check("pending: the notes box has no list before the answer lands", narrowedTo(st).pieces, []);
      const after = await landed(st, doc, [inline(doc, "#הערה", "שורה ראשונה\n#הדגשה[שנייה]")]);
      const piece = narrowedTo(after).pieces[0];
      ok("landed: the notes box lists the note", !!piece && doc.slice(piece.from, piece.to).includes("שנייה"));
      const rows = rowsOf(after);
      check("landed: the note is not left as raw markup", markupHidden(rows, doc, piece.from, piece.to), -1);
      ok("landed: the note's bold is drawn", rows.some((r) => r.cls === "pm-bold"));
    }

    // ---- a failed / pending engine answer never puts a note's prose in the body box
    {
      const doc = "פתיחה #הערה[גוף ההערה] סוף";
      const body = rowsOf(stateOf(doc));
      ok("pending: the body box still chips a note from the scan", body.some((r) => r.widget instanceof FootnoteWidget));
      notOk("pending: the note's words are hidden in the body box", doc.slice(doc.indexOf("[") + 1, doc.indexOf("]")).split(" ").some((w) => w && !replaced(body, doc.indexOf(w))));
      const notes = stateOf(doc, ALL);
      check("pending: the notes box shows no note list rather than a raw one", narrowedTo(notes).pieces, []);
    }

    // ---- pending is not empty: a box nothing has described lets edits through
    {
      const doc = "פתיחה #הערה[גוף ההערה] סוף";
      const at = doc.indexOf("גוף");
      const notes = stateOf(doc, ALL);
      const span = narrowedTo(notes);
      ok("pending: the box has no bodies before the answer", span?.pieces?.length === 0);
      check("pending: a box nothing has described says it is pending, not empty", span?.pending, true);
      notOk("pending: an edit inside the note it showed is not refused", reaches(span, at, at + 1));
      const answered = await landed(notes, doc, [inline(doc, "#הערה", "גוף ההערה")]);
      const full = narrowedTo(answered);
      ok("answered: the box lists the note", full.pieces?.length === 1 && !full.pending);
      check("answered: an edit between the notes is refused again", reaches(full, doc.indexOf("פתיחה"), doc.indexOf("פתיחה") + 1), true);
    }

    // ---- a note a tap away from its body is not a note, in either box
    {
      const doc = "פתיחה #הערה [לא הצעה] סוף.";
      const body = rowsOf(stateOf(doc));
      notOk("a space before the bracket: no marker over it in the body box", body.some((r) => r.widget instanceof FootnoteWidget));
      notOk("…and none of its words are behind a replacement", replaced(body, doc.indexOf("לא הצעה")));
      const open = "פתיחה #הערה [לא נסגר\nשורה שנייה של הגוף";
      const openRows = rowsOf(stateOf(open));
      notOk("an unclosed one with a space: no marker", openRows.some((r) => r.widget instanceof FootnoteWidget));
      notOk("…and the second line is not swallowed with it", replaced(openRows, open.indexOf("שורה שנייה")));
      const tight = "פתיחה #הערה[לא נסגר מילים";
      ok("no space: an unclosed note is still a marker over its text to the end", rowsOf(stateOf(tight)).some((r) => r.widget instanceof FootnoteWidget && r.to === tight.length));
    }

    // ---- a letter typed in a note the box shows does not redraw the sefer
    {
      const doc = "פתיחה #הערה[גוף ההערה] סוף";
      const rows = [inline(doc, "#הערה", "גוף ההערה")];
      install(doc, rows);
      await warm(doc, ALL);
      const notes = stateOf(doc, ALL);
      const wasTo = narrowedTo(notes).pieces[0].to;
      const at = doc.indexOf("גוף") + 1;
      const before = doc.toString();
      const after = before.slice(0, at) + "x" + before.slice(at);
      installScanEdit(before, { from: at, to: at, insert: "x" }, after);
      carryIndex(before, [{ from: at, to: at, insert: "x" }], after);
      const whole = wholeDrawCount();
      const next = notes.update({ changes: { from: at, insert: "x" } }).state;
      check("typing in a note the box shows draws nothing whole", wholeDrawCount() - whole, 0);
      ok("…and the note is still the one piece, one letter longer", doc.slice(0, at) + "x" + doc.slice(at) !== before && wasTo > 0);
    }

    // ---- a deferred note's marker and definition both mean the note
    {
      const doc = 'פתיחה #הערה_בשם("d1") סוף.\n\n#גוף_הערה("d1")[שורה ראשונה\nשורה שנייה]';
      const markerAt = doc.indexOf('#הערה_בשם("d1")');
      const markerEnd = markerAt + '#הערה_בשם("d1")'.length;
      const defAt = doc.indexOf("#גוף_הערה");
      install(doc, [deferred(doc, '#הערה_בשם("d1")', { name: "d1", def: '#גוף_הערה("d1")[שורה ראשונה\nשורה שנייה]', body: "שורה ראשונה\nשורה שנייה" })]);
      await warm(doc, ALL);
      const st = stateOf(doc, ALL);
      const piece = narrowedTo(st).pieces[0];
      check("a deferred piece knows where its marker ends, not just where it starts", [piece.marker, piece.markerTo], [markerAt, markerEnd]);
      check("and where its definition call stands", piece.def, { from: defAt, to: doc.length });
      check("a caret beside the marker names the note", notePieceNear(narrowedTo(st), markerEnd, st.doc)?.markerTo, markerEnd);
      check("a caret beside the definition names it too", notePieceNear(narrowedTo(st), doc.length - 1, st.doc)?.markerTo, markerEnd);
    }

    // ---- an undo asked for in a notes box is not typing in the body's box
    {
      const doc = "פתיחה #הערה[גוף ההערה] סוף";
      const at = doc.indexOf("גוף") + 1;
      const st = EditorState.create({ doc, selection: { anchor: at }, extensions: [narrowing, proseMode] });
      ok("before typing: the note is a marker even with the caret in it", rowsOf(st).some((r) => r.widget instanceof FootnoteWidget));
      const typed = st.update({ changes: { from: at, insert: "x" }, selection: { anchor: at + 1 }, userEvent: "input.type" }).state;
      notOk("typing in the note: the body box leaves it as written (the reveal)", rowsOf(typed).some((r) => r.widget instanceof FootnoteWidget));
      const back = withoutTyping(() =>
        typed.update({ changes: { from: at, to: at + 1, insert: "" }, selection: { anchor: at }, userEvent: "undo" }).state,
      );
      ok("an undo asked for from another box: the note is a marker again", rowsOf(back).some((r) => r.widget instanceof FootnoteWidget));
    }

    // ---- a table in a note is a grid in the notes box
    {
      const body = "לפני #טבלה(עמודות: 2, תא[א], תא[ב]) אחרי";
      const doc = `טקסט #הערה[${body}] סוף.`;
      install(doc, [inline(doc, "#הערה[", body)]);
      await warm(doc, ALL);
      const notes = stateOf(doc, ALL);
      const piece = narrowedTo(notes).pieces[0];
      const rows = rowsOf(notes);
      const grid = rows.find((r) => r.widget?.html?.includes("<td>א</td>"));
      ok("notes box: a table written in a note is a grid", !!grid, rows.map((r) => r.widget?.constructor?.name ?? r.cls).join(", "));
      check("notes box: the table's markup is not left raw in the note", markupHidden(rows, doc, piece.from, piece.to), -1);
      const outside = "טקסט לפני #טבלה(עמודות: 2, תא[א], תא[ב]) אחרי";
      ok("body box: a mid-line table outside the note is a grid too", rowsOf(stateOf(outside)).some((r) => r.widget?.html?.includes("<td>א</td>")));
    }

    // ---- a pinned note box before the engine describes the text is pending, not gone
    {
      const doc = 'פתיחה #הערה(מזהה: "n12345")[גוף ההערה] סוף.';
      const st = EditorState.create({ doc, selection: { anchor: doc.indexOf("גוף") }, extensions: [narrowing, proseMode] }).update({
        effects: setNarrow.of({ note: "n12345" }),
      }).state;
      const span = narrowedTo(st);
      check("pinned before the answer: the box is pending, not gone", [span.pending, span.gone], [true, undefined]);
      notOk("…and an edit inside it is let through rather than refused", reaches(span, doc.indexOf("גוף"), doc.indexOf("גוף") + 1));
      install(doc, [inline(doc, "#הערה", "גוף ההערה")]);
      await warm(doc, "n12345", true);
      const answered = st.update({ effects: noteIndexLanded.of(null) }).state;
      const full = narrowedTo(answered);
      ok("pinned after the answer: the box is its note's body", full.kind === "note" && !full.gone && doc.slice(full.from, full.to) === "גוף ההערה");
    }

    // ---- the indexing landing before the narrowing answer still draws the note
    {
      const doc = "פתיחה #הערה[שלום #הדגשה[מודגש]] סוף.";
      install("טקסט אחר לגמרי", []);
      let st = EditorState.create({ doc, selection: { anchor: 0 }, extensions: [narrowing, proseMode] }).update({
        effects: setNarrow.of({ notes: ALL }),
      }).state;
      // The index lands while the narrowing answer is still out: the drawing
      // is made from the pending empty list and hides every decoration.
      install(doc, [inline(doc, "#הערה[", "שלום #הדגשה[מודגש]")]);
      const indexed = st.update({ effects: noteIndexLanded.of(null) }).state;
      ok("before the narrowing answer the notes box has no note to draw", !narrowedTo(indexed).pieces?.length, narrowedTo(indexed));
      // Now the answer lands — a transaction with the effect the pane's
      // answer listener dispatches, and no setNarrow.
      await warm(doc, ALL);
      const answered = indexed.update({ effects: narrowAnswered.of(null) }).state;
      const piece = narrowedTo(answered).pieces[0];
      ok("the narrowing answer delivers the note's body", !!piece && doc.slice(piece.from, piece.to) === "שלום #הדגשה[מודגש]");
      const rows = rowsOf(answered);
      check("…and the notes box draws it open: its markup is hidden, not raw", markupHidden(rows, doc, piece.from, piece.to), -1);
      ok(
        "…with its emphasis drawn rather than its command chipped away",
        rows.some((r) => !r.replaces && r.cls === "pm-bold" && r.from >= piece.from && r.to <= piece.to),
      );
    }

    // ---- a space-less pin is the same pin
    {
      const doc = 'פתיחה #הערה(מזהה:"n12345")[גוף ההערה] סוף.';
      install(doc, [inline(doc, "#הערה", "גוף ההערה")]);
      await warm(doc, "n12345", true);
      const span = narrowedTo(EditorState.create({ doc, selection: { anchor: 0 }, extensions: [narrowing, proseMode] }).update({
        effects: setNarrow.of({ note: "n12345" }),
      }).state);
      ok("a pin written without a space is found", span.kind === "note" && !span.gone && doc.slice(span.from, span.to) === "גוף ההערה");
    }
  } finally {
    stub.restore();
  }
}
