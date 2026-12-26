// A pane locked to one section.
//
// The feature is *"one pane restricted to a single siman while another shows the
// whole sefer"*, and the assertions here are about the three things that can be
// got wrong without anything looking wrong on screen: where a section ends, what
// gets stored so the restriction survives an edit, and whether an edit that
// reaches outside is actually refused. The last of those is the one that matters:
// hiding text a pane can still write into is not narrowing, it is a curtain.

import { check, ok, notOk } from "./harness.mjs";
import { EditorState, ChangeSet } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  changeReachesOut,
  insideSpan,
  lineWindowOf,
  narrowAnchor,
  narrowedNote,
  narrowedTo,
  noteSpan,
  notesSpan,
  wholeListCount,
  caretPiece,
  setLeaderCaret,
  leaderCaret,
  alignPads,
  setAlignPads,
  narrowing,
  reaches,
  setNarrow,
  spanAt,
} from "../.tmp-test/narrowing.mjs";
import { wordsOf } from "../.tmp-test/words.mjs";
import { stubWords } from "./fakewords.mjs";
import { carried, inline, install } from "./noterows.mjs";
import { notesIn } from "../.tmp-test/notes.mjs";
import { headingEditHandler, settleHeadings } from "./fakeheadings.mjs";
import { stubNarrowing, settleNarrowing } from "./fakenarrow.mjs";

/** One edit, with the rows it leaves installed for the text it leaves. */
const edited = (state, change, rowsFor) => {
  const before = state.doc.toString();
  const rows = rowsFor([...notesIn(before)]);
  install(before.slice(0, change.from) + change.insert + before.slice(change.to), rows);
  return state.update({ changes: change }).state;
};
const noteRow = (doc, body) => ({ from: doc.indexOf(body) - "#הערה[".length, body });

const DOC = [
  "פתיחה לפני כל סימן.",
  "",
  "#כותרת[סימן א]",
  "גוף הסימן הראשון.",
  "",
  "#כותרת(רמה: 2)[סעיף]",
  "תת־סעיף שבתוך הסימן הראשון.",
  "",
  "#כותרת[סימן ב]",
  "גוף הסימן השני.",
].join("\n");

const at = (s) => DOC.indexOf(s);
const docOf = (st) => st.doc.toString();

export async function run() {
  // The headings are the engine's `headingedit headings` now (#442, #444): a
  // synchronous shelf read with the conservative empty list until it lands.
  // Install the answer for the fixture documents before asking about sections.
  const narrowStub = stubNarrowing({ headingEdit: headingEditHandler });
  await settleHeadings(DOC);
  // A span is the engine's `narrowing` answer now: ask once and let it land
  // before the synchronous reader asks for it.
  const listOf = async (doc, scope, caret = null) => {
    notesSpan(doc, scope, caret);
    await settleNarrowing();
    return notesSpan(doc, scope, caret);
  };
  const noteOf = async (doc, id) => {
    noteSpan(doc, id);
    await settleNarrowing();
    return noteSpan(doc, id);
  };

// ------------------------------------------------------------ where it reaches

{
  const inFirst = spanAt(DOC, at("גוף הסימן הראשון"));
  ok("a position inside a section has one", !!inFirst);
  check("it starts at the heading's line", inFirst.from, at("#כותרת[סימן א]"));
  check("and it is named by the heading", inFirst.title, "סימן א");

  // The rule that makes "narrow to this siman" mean the siman rather than its
  // first paragraph: a *deeper* heading is part of this section, so a se'if
  // inside a siman comes with it. Getting this backwards would restrict the
  // pane to the four lines above the first sub-heading, which looks like a
  // working feature and is a different one.
  ok("a deeper heading inside it is part of it", inFirst.to > at("תת־סעיף"));
  ok("…and the next section is not", inFirst.to < at("#כותרת[סימן ב]"));

  // Not one character further, either. The end is the line end above the next
  // heading, and a `to` that reached the heading's own line start would leave
  // CodeMirror a block decoration beginning mid-line — which throws from inside
  // a decoration computation, the least legible place in this application for a
  // document to arrive at.
  check("it ends at the line above the next heading", inFirst.to, at("#כותרת[סימן ב]") - 1);
}

{
  const inSub = spanAt(DOC, at("תת־סעיף"));
  check("standing in a sub-section narrows to the sub-section", inSub.from, at("#כותרת(רמה: 2)"));
  ok("…which is inside the siman, not equal to it", inSub.from > at("#כותרת[סימן א]"));
}

{
  // A real state, and the honest answer is that there is no section here — not
  // that the section is the whole document. "Narrow to everything" reported as
  // success is a narrowing that narrows nothing.
  check("above the first heading there is no section", spanAt(DOC, 3), null);
}

// ---------------------------------------------------------------- what is kept

{
  // The anchor is the heading's own start and not the snapped line start, and
  // this is the assertion that says why: resolving the anchor has to give back
  // the same section. In a document where a heading does not begin its line the
  // two differ, and the snapped one resolves to the section *above*.
  const inline = "טקסט לפני #כותרת[סימן] וגוף אחריו.\nעוד שורה.";
  await settleHeadings(inline);
  const span = spanAt(inline, inline.indexOf("וגוף"));
  ok("a heading mid-line still has a section", !!span);
  ok("…whose start is snapped back to the line", span.from < span.anchor);
  check("…and whose anchor resolves to the same section", spanAt(inline, span.anchor).anchor, span.anchor);
}

// --------------------------------------------------------------- the refusal

{
  await settleHeadings(DOC);
  const span = spanAt(DOC, at("גוף הסימן הראשון"));
  notOk("an edit at the very start is inside", reaches(span, span.from, span.from));
  notOk("…and one at the very end is too", reaches(span, span.to, span.to));
  ok("one that begins above it is outside", reaches(span, span.from - 1, span.to));
  ok("and one that runs past it is outside", reaches(span, span.from, span.to + 1));
  // The case a `from`-only test would miss: a selection that starts inside and
  // swallows the rest of the sefer, which is what `Ctrl+A` followed by a
  // keystroke is.
  ok("a change that starts inside and runs to the end is outside", reaches(span, span.to - 1, DOC.length));
}

// ------------------------------------------------- and it survives being typed

{
  const state = EditorState.create({ doc: DOC, extensions: [narrowing] });
  check("a fresh state is not narrowed", narrowedTo(state), null);

  const narrowed = state.update({ effects: setNarrow.of(spanAt(DOC, at("גוף הסימן הראשון")).anchor) }).state;
  check("narrowed, it says which section", narrowedTo(narrowed).title, "סימן א");

  // The whole reason the anchor lives in the editor state rather than on the
  // pane: the other pane is still showing the whole sefer and is still being
  // typed into. Text arriving *above* the section must move the section, not
  // change which section this is.
  const above = "שורה חדשה לגמרי למעלה.\n";
  const wasSpan = narrowedTo(narrowed);
  await settleHeadings(above + DOC);
  const after = narrowed.update({ changes: { from: 0, insert: above } }).state;
  check("text typed above it does not change which section", narrowedTo(after).title, "סימן א");
  check(
    "…and the span moves by what was inserted",
    narrowedTo(after).from - wasSpan.from,
    "שורה חדשה לגמרי למעלה.\n".length,
  );

  // Text inserted exactly at the anchor — the heading's own start — is above
  // the heading after the change, and the anchor has to move past it. Mapping
  // it without an association left the anchor on the inserted text, so the
  // span was read as the previous siman (or none at all).
  {
    await settleHeadings(DOC);
    const secondAnchor = spanAt(DOC, at("גוף הסימן השני")).anchor;
    const second = state.update({ effects: setNarrow.of(secondAnchor) }).state;
    const before = "הערה על הסימן.\n";
    const headId = DOC.indexOf("#כותרת[סימן ב]");
    const withBefore = DOC.slice(0, headId) + before + DOC.slice(headId);
    await settleHeadings(withBefore);
    const editedAtAnchor = second.update({ changes: { from: headId, insert: before } }).state;
    check("text inserted exactly at the anchor keeps the section", narrowedTo(editedAtAnchor)?.title, "סימן ב");
    check("…and the anchor moves with the heading", narrowedTo(editedAtAnchor)?.anchor, headId + before.length);
  }

  // A section that grows as it is written stays narrowed to all of itself,
  // which is what re-deriving the span from an anchor buys over storing a range.
  const added = "\nעוד פסקה בתוך הסימן.";
  const grownAt = at("גוף הסימן הראשון") + 4;
  const narrowWidth = wasSpan.to - wasSpan.from;
  await settleHeadings(DOC.slice(0, grownAt) + added + DOC.slice(grownAt));
  const grown = narrowed.update({
    changes: { from: grownAt, insert: added },
  }).state;
  ok(
    "a section written into stays narrowed to all of it",
    narrowedTo(grown).to - narrowedTo(grown).from > narrowWidth,
  );

  const wide = narrowed.update({ effects: setNarrow.of(null) }).state;
  check("widening gives the whole document back", narrowedTo(wide), null);
  check("and the anchor is gone with it", wide.field(narrowAnchor), null);
}

{
  // The refusal, asked of a real changeset rather than of two numbers — this is
  // the call `main.ts` makes before letting a pane's edit reach the primary.
  await settleHeadings(DOC);
  const state = EditorState.create({ doc: DOC, extensions: [narrowing] });
  const span = spanAt(DOC, at("גוף הסימן הראשון"));
  const inside = state.update({ changes: { from: span.from + 5, insert: "ו" } });
  const outside = state.update({ changes: { from: DOC.length, insert: "ו" } });
  notOk("an edit within the section is allowed", changeReachesOut(span, inside.changes));
  ok("an edit past the end of it is not", changeReachesOut(span, outside.changes));
}

// ------------------------------------------------------------- the caret

{
  const span = spanAt(DOC, at("גוף הסימן הראשון"));
  check("a caret above the section is pulled to its start", insideSpan(span, 0), span.from);
  check("one below it is pulled to its end", insideSpan(span, DOC.length), span.to);
  check("and one already inside is left alone", insideSpan(span, span.from + 3), span.from + 3);
}

// ------------------------------------------------- the same span, in lines
//
// What the preview beside a narrowed pane follows. The pane counts in byte
// offsets and the engine answers in lines, so this is the one conversion between
// them — and `to` is the line the last character is on, never the line after it.

{
  const span = spanAt(DOC, at("גוף הסימן הראשון"));
  const win = lineWindowOf(DOC, span);
  const lineOf = (needle) => DOC.slice(0, at(needle)).split("\n").length;
  check("the window starts on the heading's own line", win.from, lineOf("#כותרת[סימן א]"));
  check("…and ends on the last line of the section", win.to, lineOf("תת־סעיף שבתוך הסימן הראשון"));
  check("the open document is not an included file", win.file, null);

  // A section that ends exactly at a line break does not print on the line after
  // it, and counting that line would hand the next siman's first page to this
  // one — a page the reader would see in a pane that says it is holding one
  // siman. The section above ends at a newline, so this is that case.
  ok("the line after the section is outside the window", win.to < lineOf("#כותרת[סימן ב]"));

  check("a chapter says which file it is", lineWindowOf(DOC, span, "פרק א.ksav").file, "פרק א.ksav");
}


// ------------------------------------------------- one note: the note box (step 5)
//
// A box showing one note is a source pane narrowed to that note's body, found
// by its pin every time — never by offset — so the questions are: is it the
// body and only the body, does it follow the note through edits around it, is
// an edit outside refused, and when the marker is deleted does it say "gone"
// rather than guess or throw.
{
  const NOTES = "פתיחה #הערה(מזהה: \"n1\")[גוף ההערה] אמצע #הערה[אחרת] סוף.\nשורה שנייה.";
  const notesRows = () => [inline(NOTES, "#הערה(", "גוף ההערה"), inline(NOTES, "#הערה[", "אחרת")];
  install(NOTES, notesRows());
  const body = NOTES.indexOf("גוף ההערה");
  // The title is the engine's words of the note (#373). The box reads the
  // cache synchronously; one ask fills it.
  const words = stubWords();
  await wordsOf("גוף ההערה");
  const span = await noteOf(NOTES, "n1");
  check("a pinned note's span is its body", NOTES.slice(span.from, span.to), "גוף ההערה");
  check("…titled by its words", span.title, "גוף ההערה");
  ok("…and it is a note span", span.kind === "note" && !span.gone);
  const goneNote = await noteOf(NOTES, "nope");
  check("an id nobody carries is gone", goneNote.gone, true);
  ok("a gone span refuses even an insertion at its edge", reaches(goneNote, 0, 0));
  words.restore();

  await noteOf(NOTES, "n1");
  const state = EditorState.create({ doc: NOTES, extensions: [narrowing] }).update({ effects: setNarrow.of({ note: "n1" }) }).state;
  check("the state knows which note", narrowedNote(state), "n1");
  check("a section narrowing is not a note", narrowedNote(EditorState.create({ doc: DOC, extensions: [narrowing] }).update({ effects: setNarrow.of(spanAt(DOC, at("גוף הסימן השני")).anchor) }).state), null);

  const typed = edited(state, { from: body + 3, to: body + 3, insert: "XYZ" }, (rows) => carried(rows, body + 3, "XYZ"));
  await noteOf(docOf(typed), "n1");
  check("typing inside grows the span", narrowedTo(typed).to - narrowedTo(typed).from, "גוף ההערה".length + 3);
  // The index is installed for one text at a time (#443): restore the rows of
  // the older state's text before reading its span.
  install(NOTES, notesRows());
  await noteOf(NOTES, "n1");
  notOk("…and is not refused", changeReachesOut(narrowedTo(state), ChangeSet.of([{ from: body + 3, insert: "x" }], NOTES.length)));
  ok("an edit in the other note is refused", changeReachesOut(narrowedTo(state), ChangeSet.of([{ from: NOTES.indexOf("אחרת"), insert: "x" }], NOTES.length)));
  ok("typing at either edge of the body is inside", !reaches(span, span.from, span.from) && !reaches(span, span.to, span.to));

  const above = edited(state, { from: 0, to: 0, insert: "עוד טקסט " }, (rows) => carried(rows, 0, "עוד טקסט "));
  await noteOf(docOf(above), "n1");
  check("text typed above moves the note with it", docOf(above).slice(narrowedTo(above).from, narrowedTo(above).to), "גוף ההערה");

  // The marker deleted, the way a writer does it in the other pane: the whole
  // note, head and body. The box is gone and every edit in it refused.
  const noteFrom = NOTES.indexOf("#הערה(");
  const goneText = NOTES.slice(0, noteFrom) + NOTES.slice(NOTES.indexOf(" אמצע"));
  const gone = edited(state, { from: noteFrom, to: NOTES.indexOf(" אמצע"), insert: "" }, () => [inline(goneText, "#הערה[", "אחרת")]);
  await noteOf(docOf(gone), "n1");
  check("the marker deleted: the note is gone", narrowedTo(gone).gone, true);
  ok("…and an edit there is refused", changeReachesOut(narrowedTo(gone), ChangeSet.of([{ from: 0, insert: "x" }], gone.doc.length)));
  const returned = edited(gone, { from: noteFrom, to: noteFrom, insert: NOTES.slice(noteFrom, NOTES.indexOf(" אמצע")) }, () => notesRows());
  await noteOf(docOf(returned), "n1");
  check("…and it comes back when the marker does", narrowedTo(returned).gone, undefined);
  install(docOf(gone), [inline(docOf(gone), "#הערה[", "אחרת")]);
  await noteOf(docOf(gone), "n1");
  const goneReady = EditorState.create({ doc: docOf(gone), extensions: [narrowing] }).update({ effects: setNarrow.of({ note: "n1" }) }).state;

  // The decorations: inline (a note body is mid-line, where a block range
  // throws), covering exactly what is outside the body.
  const ranges = (st) => {
    const out = [];
    for (const d of st.facet(EditorView.decorations)) {
      const set = typeof d === "function" ? null : d;
      if (!set) continue;
      for (const it = set.iter(); it.value; it.next()) out.push([it.from, it.to, !!it.value.spec.block]);
    }
    return out;
  };
  check("the note box hides everything but the body, with inline ranges", ranges(state), [[0, span.from, false], [span.to, NOTES.length, false]]);
  const goneRanges = ranges(goneReady);
  check("a gone note is one block that says so", goneRanges, [[0, goneReady.doc.length, true]]);
  install("", []);
  await noteOf("", "n1");
  const empty = EditorState.create({ doc: "", extensions: [narrowing] }).update({ effects: setNarrow.of({ note: "n1" }) }).state;
  check("…even in an empty document, where it is a widget at 0", ranges(empty), [[0, 0, true]]);

  // A box that shows a list of notes: the bodies, in file order, each under a
  // header; an edit inside one body is the writer's, one between them is not.
  {
    const LIST = "פתיחה #הערה[ראשונה] אמצע.\nשורה בלי הערות.\nועוד אחת #הערה[שנייה] וסוף.\nשורה אחרונה.";
    install(LIST, [inline(LIST, "#הערה[", "ראשונה"), inline(LIST, "#הערה[", "שנייה")]);
    const scope = { part: "notes" };
    const list = await listOf(LIST, scope);
    ok("a list of notes is a notes span", list.kind === "notes" && !list.empty);
    check("…of every body, in order", list.pieces.map((p) => LIST.slice(p.from, p.to)), ["ראשונה", "שנייה"]);
    check("…each remembering its marker", list.pieces.map((p) => p.marker), [LIST.indexOf("#הערה[ר"), LIST.indexOf("#הערה[ש")]);
    ok("…and labelled by series and number", list.pieces[0].label !== list.pieces[1].label && /1$/.test(list.pieces[0].label) && /2$/.test(list.pieces[1].label), list.pieces);
    check("the same text and scope give the same span", notesSpan(LIST, { part: "notes" }), list);
    const second = list.pieces[1];
    notOk("typing inside a body is allowed", reaches(list, second.from + 1, second.from + 1));
    ok("typing between two bodies is refused", reaches(list, LIST.indexOf("אמצע"), LIST.indexOf("אמצע")));
    ok("an edit from one body into the next is refused", reaches(list, list.pieces[0].from, second.to));
    // An answer that says there are no notes here — installed for its text,
    // because until the engine answers, a list is *pending* and not empty
    // (`notesSpan` below, and `notewriting.test.mjs`).
    install("אין כאן הערות.", []);
    const none = await listOf("אין כאן הערות.", scope);
    ok("no notes at all is the empty span", none.empty === true && none.pieces.length === 0 && !none.pending);
    ok("…which refuses every edit", reaches(none, 0, 0));
    const pending = notesSpan("טרם נענה.", scope);
    ok("a list the index has not answered about is pending, not empty", pending.empty === true && pending.pending === true);
    notOk("…and it does not refuse the writer's edit", reaches(pending, 0, 0));

    install(LIST, [inline(LIST, "#הערה[", "ראשונה"), inline(LIST, "#הערה[", "שנייה")]);
    await listOf(LIST, scope);
    const st = EditorState.create({ doc: LIST, extensions: [narrowing] }).update({ effects: setNarrow.of({ notes: scope }) }).state;
    check("narrowed to the list, the state says so", narrowedTo(st).pieces.length, 2);
    const blocks = [];
    for (const d of st.facet(EditorView.decorations)) {
      if (typeof d === "function") continue;
      for (const it = d.iter(); it.value; it.next()) if (it.value.spec.block) blocks.push(LIST.slice(it.from, it.to));
    }
    // The whole line with no note on it is hidden as a block, so the list is
    // not one visual line a document long.
    ok("a whole line between notes is hidden as a block", blocks.some((b) => b.includes("שורה בלי הערות")), blocks);
    ok("…and so is the tail after the last one", blocks.some((b) => b.includes("שורה אחרונה")), blocks);
    check("an inside caret stays put", insideSpan(narrowedTo(st), second.from + 1), second.from + 1);
    check("one between notes goes to the next body", insideSpan(narrowedTo(st), LIST.indexOf("שורה בלי")), second.from);

    // The leader's caret, highlighted in the note it is in, carried by edits.
    check("the leader's caret picks its piece", caretPiece(list, second.from + 2), second);
    check("…and none between notes", caretPiece(list, LIST.indexOf("שורה בלי")), null);
    const lit = st.update({ effects: setLeaderCaret.of(second.from + 2) }).state;
    const moved = edited(lit, { from: 0, to: 0, insert: "XX" }, (rows) => carried(rows, 0, "XX"));
    await listOf(docOf(moved), scope, second.from + 4);
    check("the leader's caret moves with text typed above it", moved.field(leaderCaret), second.from + 4);
    check("…and still picks the same note", moved.doc.sliceString(caretPiece(narrowedTo(moved), moved.field(leaderCaret)).from, caretPiece(narrowedTo(moved), moved.field(leaderCaret)).to), "שנייה");
  }

  // `under: "caret"`: the notes on the note the leader's caret is in — empty,
  // and saying why, while the caret is in none.
  {
    const NEST = "גוף #הערה[חיצונית #הערה[פנימית] עוד] אמצע #הערה[אחרת] סוף.";
    install(NEST, [
      inline(NEST, "#הערה[", "חיצונית #הערה[פנימית] עוד"),
      inline(NEST, "#הערה[", "פנימית", { depth: 1 }),
      inline(NEST, "#הערה[", "אחרת"),
    ]);
    const scope = { part: "notes", under: "caret" };
    const away = await listOf(NEST, scope, NEST.indexOf("גוף"));
    ok("a caret in no note is an empty list that knows why", away.empty === true && away.away === true, away);
    ok("…and so is no caret at all", (await listOf(NEST, scope, null)).away === true);
    const inOuter = await listOf(NEST, scope, NEST.indexOf("חיצונית") + 1);
    check("a caret in a note: the notes on that note", inOuter.pieces.map((p) => NEST.slice(p.from, p.to)), ["פנימית"]);
    const inOther = await listOf(NEST, scope, NEST.indexOf("אחרת") + 1);
    ok("a note with no notes on it is empty, but not away", inOther.empty === true && !inOther.away, inOther);
    await listOf(NEST, scope, null);
    let st = EditorState.create({ doc: NEST, extensions: [narrowing] }).update({ effects: setNarrow.of({ notes: scope }) }).state;
    ok("narrowed with no leader caret yet, the box is away", narrowedTo(st).away === true);
    await listOf(NEST, scope, NEST.indexOf("חיצונית") + 1);
    st = st.update({ effects: setLeaderCaret.of(NEST.indexOf("חיצונית") + 1) }).state;
    check("the leader's caret arriving opens the list", narrowedTo(st).pieces.length, 1);

    // The pads that line an aligned list up: drawn on the headers, cleared
    // when the narrowing changes.
    const heads = (state) => {
      const out = [];
      for (const d of state.facet(EditorView.decorations)) {
        if (typeof d === "function") continue;
        for (const it = d.iter(); it.value; it.next()) if (it.value.spec.widget?.label !== undefined) out.push(it.value.spec.widget.pad);
      }
      return out;
    };
    check("no pads until something measures", heads(st), [0]);
    const padded = st.update({ effects: setAlignPads.of([37]) }).state;
    check("a pad is drawn on its header", heads(padded), [37]);
    check("…and kept through an edit", edited(padded, { from: 0, to: 0, insert: "X" }, (rows) => carried(rows, 0, "X")).field(alignPads), [37]);
    check("…and dropped when the narrowing changes", padded.update({ effects: setNarrow.of({ notes: { part: "notes" } }) }).state.field(alignPads), []);
  }

  // Two boxes holding the same scope — `{ depth: 1, under: "caret" }` on every
  // level past the first — with their leaders in different notes are two
  // lists, not one cache slot (#484): each keeps its own, reading one after the
  // other does not make either whole again, and neither can be answered with
  // the other's bodies.
  {
    const TWO = "גוף #הערה[חיצונית #הערה[פנימית] עוד] אמצע #הערה[שנייה #הערה[נוספת] סוף] אחרית.";
    install(TWO, [
      inline(TWO, "#הערה[", "חיצונית #הערה[פנימית] עוד"),
      inline(TWO, "#הערה[", "פנימית", { depth: 1 }),
      inline(TWO, "#הערה[", "שנייה #הערה[נוספת] סוף"),
      inline(TWO, "#הערה[", "נוספת", { depth: 1 }),
    ]);
    const scope = { part: "notes", depth: 1, under: "caret" };
    const inFirst = TWO.indexOf("חיצונית") + 1;
    const inSecond = TWO.indexOf("שנייה") + 1;
    const bodies = (span) => span.pieces.map((p) => TWO.slice(p.from, p.to));
    const firstSpan = await listOf(TWO, scope, inFirst);
    const secondSpan = await listOf(TWO, scope, inSecond);
    check(
      "two boxes on one scope under different notes show their own notes",
      [bodies(firstSpan), bodies(secondSpan)],
      [["פנימית"], ["נוספת"]],
    );
    const whole = wholeListCount();
    const readInTurn = [];
    for (let i = 0; i < 3; i += 1) {
      readInTurn.push(bodies(notesSpan(TWO, scope, inFirst))[0], bodies(notesSpan(TWO, scope, inSecond))[0]);
    }
    check("and reading them in turn shows each its own list every time", readInTurn, ["פנימית", "נוספת", "פנימית", "נוספת", "פנימית", "נוספת"]);
    check("with neither list made whole again for the other's read", wholeListCount() - whole, 0);
  }
}
narrowStub.restore();
}
