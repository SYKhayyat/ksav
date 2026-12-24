// The writing view's two boxes: a body box that shows a note only as its marker,
// and a notes box that shows each note whole, drawn as prose and editable in place.
//
// `notesboxcost.test.mjs` holds the drawing against the document drawn from
// nothing; `notesbox-writer.test.mjs` pins the first screen a reader was let down
// by. These are the cases behind the owner's report: a deferred body's prose left
// at the bottom of the body box, an unclosed note left raw, a note inside a note
// chipped in the notes box instead of drawn, and a note's own headings and lists
// kept in the notes box.
//
// The notes are the engine's index now (#238, #443), so every test installs the
// rows it is asking about (`noterows.mjs`): without them `notesIn` answers the
// pending empty list and there is no notes box to draw.

import { check, ok, notOk } from "./harness.mjs";
import { EditorState } from "@codemirror/state";
import { FootnoteWidget, proseMode, wholeDrawCount, withoutTyping } from "../.tmp-test/ksav-lang.mjs";
import { narrowedTo, narrowing, notePieceNear, reaches, setNarrow } from "../.tmp-test/narrowing.mjs";
import { carryIndex, noteIndexLanded } from "../.tmp-test/notes.mjs";
import { installScanEdit } from "./fakescan.mjs";
import { deferred, inline, install } from "./noterows.mjs";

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

/** The drawing after the engine's note index for `doc` lands. */
function landed(state, doc, rows) {
  install(doc, rows);
  return state.update({ effects: noteIndexLanded.of(null) }).state;
}

export async function run() {
  // ---- a deferred body is a marker in the body box, and prose in the notes box
  {
    const doc = 'ראש #הערה_בשם("1") סוף.\n\n#גוף_הערה("1")[שורה ראשונה\nשורה שנייה]';
    const defFrom = doc.indexOf("#גוף_הערה");
    install(doc, [deferred(doc, "#הערה_בשם", { name: "1", def: '#גוף_הערה("1")[שורה ראשונה\nשורה שנייה]', body: "שורה ראשונה\nשורה שנייה" })]);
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
    install(doc, [inline(doc, "#הערה", "לא נסגר מילים", { unclosed: true })]);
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
    install(doc, [
      inline(doc, "#הערה[", "חיצונית #הערה[פנימית] עוד"),
      inline(doc, "#הערה[", "פנימית", { depth: 1 }),
    ]);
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
    const after = landed(st, doc, [inline(doc, "#הערה", "שורה ראשונה\n#הדגשה[שנייה]")]);
    const piece = narrowedTo(after).pieces[0];
    ok("landed: the notes box lists the note", !!piece && doc.slice(piece.from, piece.to).includes("שנייה"));
    const rows = rowsOf(after);
    check("landed: the note is not left as raw markup", markupHidden(rows, doc, piece.from, piece.to), -1);
    ok("landed: the note's bold is drawn", rows.some((r) => r.cls === "pm-bold"));
    ok("landed: nothing in the body replaced the note's words", !rows.some((r) => r.widget instanceof FootnoteWidget && r.from >= piece.from && r.to <= piece.to));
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

  // ---- pending is not empty: the notes box is still the box the writer is typing in
  //
  // The index answers a round trip after a keystroke, and the shift across a
  // keystroke that adds markup (`#`, `[`, `]`) is refused: for that round trip
  // the box has no bodies. It was refusing every edit then — a letter dropped
  // with "no notes here" — and when the engine's request had failed, nothing
  // ever came to ask again.
  {
    const doc = "פתיחה #הערה[גוף ההערה] סוף";
    const at = doc.indexOf("גוף");
    const notes = stateOf(doc, ALL);
    const span = narrowedTo(notes);
    ok("pending: the box has no bodies before the answer", span?.pieces?.length === 0);
    check("pending: a box nothing has described says it is pending, not empty", span?.pending, true);
    notOk("pending: an edit inside the note it showed is not refused", reaches(span, at, at));
    notOk("pending: a letter typed there is let through", reaches(span, at, at + 1));
    // …and once the index lands the box is a list of notes again, which does
    // refuse what lies between its bodies.
    const answered = landed(notes, doc, [inline(doc, "#הערה", "גוף ההערה")]);
    const full = narrowedTo(answered);
    ok("answered: the box lists the note", full.pieces?.length === 1 && !full.pending);
    check("answered: an edit between the notes is refused again", reaches(full, doc.indexOf("פתיחה"), doc.indexOf("פתיחה") + 1), true);
  }

  // ---- a note a tap away from its body is not a note, in either box
  //
  // `typst-syntax` attaches a call's arguments and bodies with no whitespace
  // (`directly_at`), and the engine's note index reads Typst's tree. The scan
  // lets a space in, so `#הערה [טקסט]` was a chip in the body box the notes box
  // never showed — and an unclosed one put a marker over the rest of the sefer.
  {
    const doc = "פתיחה #הערה [לא הצעה] סוף.";
    const body = rowsOf(stateOf(doc));
    notOk("a space before the bracket: no marker over it in the body box", body.some((r) => r.widget instanceof FootnoteWidget));
    notOk("…and none of its words are behind a replacement", replaced(body, doc.indexOf("לא הצעה")));

    const open = "פתיחה #הערה [לא נסגר\nשורה שנייה של הגוף";
    const openRows = rowsOf(stateOf(open));
    notOk("an unclosed one with a space: no marker", openRows.some((r) => r.widget instanceof FootnoteWidget));
    notOk("…and the second line is not swallowed with it", replaced(openRows, open.indexOf("שורה שנייה")));

    // The bracket written against the name is a note, as it always was.
    const tight = "פתיחה #הערה[לא נסגר מילים";
    ok("no space: an unclosed note is still a marker over its text to the end", rowsOf(stateOf(tight)).some((r) => r.widget instanceof FootnoteWidget && r.to === tight.length));
  }

  // ---- a letter typed in a note the box shows does not redraw the sefer
  {
    const doc = "פתיחה #הערה[גוף ההערה] סוף";
    const rows = [inline(doc, "#הערה", "גוף ההערה")];
    install(doc, rows);
    const notes = stateOf(doc, ALL);
    const wasTo = narrowedTo(notes).pieces[0].to;
    const at = doc.indexOf("גוף") + 1;
    const before = notes.doc.toString();
    const after = before.slice(0, at) + "x" + before.slice(at);
    // The mirror's carry (no answer yet): the box keeps its list and the
    // drawing is made from the one before it. The engine's scan answer is
    // spliced onto the scan before it for the same keystroke, without which
    // the scan is made from nothing and the drawing has no stretch to keep.
    installScanEdit(before, { from: at, to: at, insert: "x" }, after);
    carryIndex(before, [{ from: at, to: at, insert: "x" }], after);
    const whole = wholeDrawCount();
    const next = notes.update({ changes: { from: at, insert: "x" } }).state;
    check("typing in a note the box shows draws nothing whole", wholeDrawCount() - whole, 0);
    ok("…and the note is still the one piece, one letter longer", narrowedTo(next).pieces?.[0]?.to === wasTo + 1);
  }

  // ---- a deferred note's marker and definition both mean the note
  {
    const doc = 'פתיחה #הערה_בשם("d1") סוף.\n\n#גוף_הערה("d1")[שורה ראשונה\nשורה שנייה]';
    const markerAt = doc.indexOf('#הערה_בשם("d1")');
    const markerEnd = markerAt + '#הערה_בשם("d1")'.length;
    const defAt = doc.indexOf("#גוף_הערה");
    // The marker is the whole call, as the engine reports it: a deferred note's
    // `to` is one past its closing parenthesis, which is where a caret can
    // stand beside the chip.
    install(doc, [deferred(doc, '#הערה_בשם("d1")', { name: "d1", def: '#גוף_הערה("d1")[שורה ראשונה\nשורה שנייה]', body: "שורה ראשונה\nשורה שנייה" })]);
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

  // ---- a table in a note is a grid in the notes box, and so is a mid-line one
  {
    const body = "לפני #טבלה(עמודות: 2, תא[א], תא[ב]) אחרי";
    const doc = `טקסט #הערה[${body}] סוף.`;
    install(doc, [inline(doc, "#הערה[", body)]);
    const notes = stateOf(doc, ALL);
    const piece = narrowedTo(notes).pieces[0];
    const rows = rowsOf(notes);
    const grid = rows.find((r) => r.widget?.html?.includes("<td>א</td>"));
    ok("notes box: a table written in a note is a grid", !!grid, rows.map((r) => r.widget?.constructor?.name ?? r.cls).join(", "));
    check("notes box: the table's markup is not left raw in the note", markupHidden(rows, doc, piece.from, piece.to), -1);

    // The same table in the body text itself, outside any note: the body box
    // draws it as the grid it is, mid-line and all.
    const outside = "טקסט לפני #טבלה(עמודות: 2, תא[א], תא[ב]) אחרי";
    const bodyBox = rowsOf(stateOf(outside));
    ok("body box: a mid-line table outside the note is a grid too", bodyBox.some((r) => r.widget?.html?.includes("<td>א</td>")));
  }

  // ---- a note inside a table inside a note is drawn open in the notes box
  {
    const outer = "לפני\n#טבלה(\n  עמודות: 2,\n  תא[א #הערה[פנימית] ב],\n  תא[ב],\n)\nאחרי";
    const doc = `טקסט #הערה[${outer}] סוף.`;
    install(doc, [
      inline(doc, "#הערה[", outer),
      inline(doc, "#הערה[", "פנימית", { depth: 1, after: doc.indexOf("תא[א") }),
    ]);
    const notes = stateOf(doc, ALL);
    const piece = narrowedTo(notes).pieces[0];
    const rows = rowsOf(notes);
    const grid = rows.find((r) => r.widget?.html?.includes("<table"));
    ok("notes box: a nested note in a table cell is read as prose, not a bare marker", !!grid && grid.widget.html.includes("פנימית") && !grid.widget.html.includes("pm-fn"), grid?.widget?.html);
    check("notes box: the table's own markup is hidden", markupHidden(rows, doc, piece.from, piece.to), -1);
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
    // Once the index lands the same box is the note itself.
    install(doc, [inline(doc, "#הערה", "גוף ההערה")]);
    const answered = st.update({ effects: noteIndexLanded.of(null) }).state;
    const full = narrowedTo(answered);
    ok("pinned after the answer: the box is its note's body", full.kind === "note" && !full.gone && doc.slice(full.from, full.to) === "גוף ההערה");
  }

  // ---- a space-less pin is the same pin
  {
    const doc = 'פתיחה #הערה(מזהה:"n12345")[גוף ההערה] סוף.';
    install(doc, [inline(doc, "#הערה", "גוף ההערה")]);
    const span = narrowedTo(EditorState.create({ doc, selection: { anchor: 0 }, extensions: [narrowing, proseMode] }).update({
      effects: setNarrow.of({ note: "n12345" }),
    }).state);
    ok("a pin written without a space is found", span.kind === "note" && !span.gone && doc.slice(span.from, span.to) === "גוף ההערה");
  }

  // ---- typing markup in a note keeps the note on screen while the index is pending
  {
    const doc = "פתיחה #הערה[שורה ראשונה\nשורה שנייה] סוף.";
    const row = inline(doc, "#הערה[", "שורה ראשונה\nשורה שנייה");
    install(doc, [row]);
    const notes = stateOf(doc, ALL);
    ok("before the markup key: the box lists the note", narrowedTo(notes).pieces?.length === 1);
    const at = doc.indexOf("שורה") + 1;
    const after = doc.slice(0, at) + "#" + doc.slice(at);
    carryIndex(doc, [{ from: at, to: at, insert: "#" }], after);
    const next = notes.update({ changes: { from: at, insert: "#" } }).state;
    const span = narrowedTo(next);
    ok("after a markup key the index cannot carry: the note is still on screen, not blanked", !!span.pieces?.[0] && span.pieces[0].to - span.pieces[0].from === row.bodyTo - row.bodyFrom + 1, span.pieces?.map((p) => [p.from, p.to]));
    check("…and the box still says it is pending, not answered", span.pending, true);
    check("…and the provisional body does not include the prose around the note", doc.slice(span.pieces?.[0]?.from ?? 0, span.pieces?.[0]?.to ?? 0).includes("פתיחה"), false);
  }

  // ---- a jump into another note after typing does not reveal that note's markup
  {
    const doc = "א #הערה[ראשונה] ב #הערה[שנייה] ג";
    const st = EditorState.create({ doc, selection: { anchor: 0 }, extensions: [proseMode] });
    const first = doc.indexOf("ראשונה") + 1;
    const typed = st.update({ changes: { from: first, insert: "x" }, selection: { anchor: first + 1 }, userEvent: "input.type" }).state;
    // Move the caret into the *other* note and force the drawing it would have
    // made after the quiet timer (the same pass, without waiting on a clock).
    const second = typed.doc.toString().indexOf("שנייה") + 1;
    const moved = typed.update({ selection: { anchor: second } }).state;
    const drawn = moved.update({ effects: setNarrow.of(null) }).state;
    ok("a second note the writer did not type in stays a marker", rowsOf(drawn).some((r) => r.widget instanceof FootnoteWidget && r.from === drawn.doc.toString().indexOf("#הערה[שנייה")));
  }
}
