// What a keystroke costs in a box that shows a list of notes.
//
// A document opens with such a box beside its body, and every keystroke in
// either is drawn in both. The writer's drawing (`ksav-lang.ts`) asks of every
// note in the document whether the box shows its body — one that is shown is
// drawn open, the rest as chips — and it asked by walking the box's list of
// bodies from the top. A box of all the notes therefore held every note
// against every note: 4,860 notes in the sefer, twelve million comparisons,
// 8 ms of a 26 ms keystroke at 634 KB in the built application, and four times
// that at twice the size.
//
// The bodies stand in the order of the file and apart, so the one that can lie
// inside a note is found by halving (`narrowing.ts::showsWithin`).
//
// Counted where it can be: the list of bodies tallies what is read out of it,
// and a note may read a dozen entries, not the list. A keystroke makes its own
// list, out of reach of a tally, so the keystroke is timed — against a scan of
// the same document in the same process, the quickest of several rounds, over
// a document that is nothing but notes, where every note against every note is
// tens of scans and the honest cost is about four.
//
// The other half holds the answer still: the short way against the walk it
// replaces, for every note of a few hundred documents of bracket soup under
// every kind of list and every stretch of the shorter ones, and the order it
// leans on — in file order, and apart — held for each of those lists too,
// because that is `notesSpan`'s promise and not this question's.
//
// What the box holds is the second cost, and it is paid outside this
// repository's code: CodeMirror walks every replaced range a box holds on
// every update of the box, whether or not any of them changed, and a range
// the box can never show is walked like any other. A box of notes held the
// drawing of the whole document under the blocks that hide it — twenty
// thousand ranges at 634 KB beside its own fifteen thousand — and was updated
// twice for a keystroke in the body: once with the text, and once more to be
// told a caret it had already worked out. 2.9 ms of a 12.6 ms keystroke in the
// built application; 9.8 ms with both gone. So the list's drawing is held
// against the body's, decoration by decoration, for what it must keep and
// what it must not (`narrowing.ts::showsAny`, `ksav-lang.ts::inSight`), and
// the telling is counted (`panescroll.ts::followNotes`).
//
// The third cost was the list itself. Its bodies were listed from the
// document for every keystroke — every note asked whether the scope takes
// it, sorted, numbered — and what hides the text between them was made for
// every one: a header and three ranges a note, fifteen thousand ranges at
// 634 KB, 2.2 ms of a 10.0 ms keystroke in the built application and the
// largest pass over the whole document left on one; 7.9 ms without it. An
// edit reaches one stretch of the text, and outside it the notes are the same
// notes (`narrowing.ts::listAfter`, `rehidden`). So the making is counted
// (`wholeListCount`): a keystroke makes no list whole, and what it does make
// is held against the list made from nothing — here for the edits a list can
// be kept through and the ones it cannot, and in `drawcost.test.mjs` for
// edits at random.
//
// The fourth was the text. A change typed in one box is applied to the other,
// and makes there a text equal to the first box's that is another object: the
// list flattened the document for itself on every keystroke, and each memo
// kept by the string then found the body's entry by comparing the two, the
// length of the document each time. The mirror knows the two are equal and
// says so (`paneview.ts::mirrored`, `spans.ts::holdsTextOf`). So the copies
// are counted, with and without the telling, and a claim that cannot be true
// is shown to be refused.

import { check, ok } from "./harness.mjs";
import { atMost, counting, meter, quickest, withinScans } from "./costs.mjs";
import { soup, stream } from "./soup.mjs";
import { EditorState, Text } from "@codemirror/state";
import { proseMode, writerFacet } from "../.tmp-test/ksav-lang.mjs";
import {
  hiding,
  leaderCaret,
  narrowedTo,
  narrowing,
  noteSpan,
  notesSpan,
  notesSpanFromNothing,
  setAlignPads,
  setLeaderCaret,
  setNarrow,
  showsAny,
  showsWithin,
  spanAt,
  wholeListCount,
} from "../.tmp-test/narrowing.mjs";
import { notesIn } from "../.tmp-test/notes.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import * as panescroll from "../.tmp-test/panescroll.mjs";
import * as panestate from "../.tmp-test/panestate.mjs";
import { settings } from "../.tmp-test/settings.mjs";
import { mirrored } from "../.tmp-test/paneview.mjs";
import { clearScanCache, delimitersOf, docTextOf, holdsTextOf, scanDoc, scanFromScratch, scanOf } from "../.tmp-test/spans.mjs";
import { SEFER_810, sefer, table } from "../tools/seferfixture.mjs";

/** The definition, the long way: every body the box shows, asked in turn. */
function shownTheLongWay(span, from, to) {
  const shown = span?.kind ? (span.pieces ?? [span]) : [];
  return shown.some((p) => p.from >= from && p.to <= to);
}

/** The other question, the long way: does any body of a list reach `[from, to]`? Any other box shows all of it. */
function reachedTheLongWay(span, from, to) {
  return !span?.pieces || span.pieces.some((p) => p.from <= to && p.to >= from);
}

/** The first stretch of `text` the two ways disagree about, or null. */
function disagreement(span, text, everyStretch, short = showsWithin, long = shownTheLongWay) {
  const differs = (from, to) => (short(span, from, to) !== long(span, from, to) ? { from, to } : null);
  for (const n of notesIn(text)) {
    const d = differs(n.from, n.to);
    if (d) return d;
  }
  if (!everyStretch) return null;
  for (let from = 0; from <= text.length; from += 1) {
    for (let to = from; to <= text.length; to += 1) {
      const d = differs(from, to);
      if (d) return d;
    }
  }
  return null;
}

/** A drawing as plain data: where each decoration is and what it shows. */
function rowsOf(state, keep = () => true) {
  const out = [];
  for (const it = state.field(proseMode).deco.iter(); it.value; it.next()) {
    const { widget, block } = it.value.spec;
    if (!keep(it.from, it.to, widget)) continue;
    const shows = widget ? [widget.constructor.name, widget.label, widget.source, widget.text, widget.cls, widget.html] : [it.value.spec.class ?? "hidden"];
    out.push(JSON.stringify([it.from, it.to, block === true, ...shows]));
  }
  return out.sort();
}

/** Lies wholly inside a body the list shows. */
const withinShown = (pieces, from, to) => pieces.some((p) => from >= p.from && to <= p.to);

/**
 * What a list of notes holds of a drawing, the long way: the body's own
 * drawing of the same document, without the chip of any note the list shows
 * open, and without whatever reaches no body the list shows.
 *
 * Outside the bodies it shows, that is. *Inside* one the body has nothing to
 * hold it against: the body draws the note as a chip and masks everything in
 * it, and the list, reading the note, draws its emphasis, its bold and the
 * notes nested in it as prose (UAT 2026-12-07: `#הדגשה` drew raw in the box).
 * Those rows are compared by `innerRows` instead.
 */
function heldTheLongWay(body, list) {
  const pieces = narrowedTo(list).pieces;
  return rowsOf(body, (from, to, widget) => {
    const open = widget?.constructor?.name === "FootnoteWidget" && pieces.some((p) => p.from >= from && p.to <= to);
    return !open && pieces.some((p) => p.from <= to && p.to >= from) && !withinShown(pieces, from, to);
  });
}

/** The list's own drawing, outside the bodies it shows: what `heldTheLongWay` answers for. */
function outerRows(list) {
  const pieces = narrowedTo(list).pieces;
  return rowsOf(list, (from, to) => !withinShown(pieces, from, to));
}

/** The list's drawing inside the bodies it shows. */
function innerRows(list) {
  const pieces = narrowedTo(list).pieces;
  return rowsOf(list, (from, to) => withinShown(pieces, from, to));
}

/** A box of notes over `doc`, in the writer's drawing, as the window makes one. */
function notesBox(doc, scope) {
  return EditorState.create({ doc, extensions: [writerFacet.of(true), narrowing, proseMode] }).update({
    effects: setNarrow.of({ notes: scope }),
  }).state;
}

export async function run() {
  // ------------------------------------------------ the answer, held still
  {
    const next = stream(238);
    const scopes = [
      { part: "notes" },
      { part: "notes", depth: 1 },
      { part: "notes", depth: 2 },
      { part: "notes", series: ["הערה"] },
      { part: "notes", under: "caret" },
    ];
    // Soup closes few of the notes it opens, so whole ones are stirred in:
    // alone, one inside another, and three deep.
    const WHOLE = ["#הערה[ראשונה]", " #הערה[חיצונית #הערה[פנימית] עוד] ", "#הערה[א #הערה[ב #הערה[ג]]]\n", '#הערה(מזהה: "n")[גוף]'];
    const stirred = () => {
      let out = "";
      for (let i = 3 + Math.floor(next() * 6); i > 0; i -= 1) {
        out += next() < 0.5 ? WHOLE[Math.floor(next() * WHOLE.length)] : soup(next, 1 + Math.floor(next() * 8));
      }
      return out;
    };
    let lists = 0;
    let several = 0;
    let bodies = 0;
    let outOfOrder = null;
    let wrong = null;
    let wrongReach = null;
    for (let d = 0; d < 300; d += 1) {
      const text = stirred();
      for (const scope of scopes) {
        const caret = Math.floor(next() * (text.length + 1));
        const span = notesSpan(text, scope, caret);
        lists += 1;
        bodies += span.pieces.length;
        if (span.pieces.length > 1) several += 1;
        for (let i = 1; i < span.pieces.length && !outOfOrder; i += 1) {
          if (span.pieces[i].from < span.pieces[i - 1].to) outOfOrder = { text, scope, at: i };
        }
        // Every stretch of the shorter documents, every note of them all.
        const d2 = wrong ? null : disagreement(span, text, text.length <= 120);
        if (d2) wrong = { text, scope, ...d2 };
        const d3 = wrongReach ? null : disagreement(span, text, text.length <= 120, showsAny, reachedTheLongWay);
        if (d3) wrongReach = { text, scope, ...d3 };
      }
    }
    ok("the soup has lists of several notes in it", several > 300 && bodies > 1500, `${bodies} bodies in ${lists} lists, ${several} of them of several`);
    check("the bodies of a list stand in file order and apart", outOfOrder, null);
    check("a body inside a stretch is found the short way wherever the walk finds one", wrong, null);
    check("and a body that reaches a stretch is, too", wrongReach, null);

    const NOTES = 'פתיחה #הערה(מזהה: "n1")[גוף ההערה] אמצע #הערה[אחרת] סוף.\nשורה שנייה.';
    const pinned = noteSpan(NOTES, "n1");
    const marker = NOTES.indexOf("#הערה(");
    ok("a box of one pinned note shows it inside its own call", showsWithin(pinned, marker, NOTES.indexOf("]") + 1));
    ok("and not inside another note", !showsWithin(pinned, NOTES.indexOf("#הערה["), NOTES.indexOf("] סוף") + 1));
    check("a pinned note is answered as the walk answers, for every stretch", disagreement(pinned, NOTES, true), null);
    check("a note that is gone is too", disagreement(noteSpan(NOTES, "nope"), NOTES, true), null);
    const SECTIONS = "#כותרת[סימן א]\nגוף #הערה[הערה] הסימן.\n\n#כותרת[סימן ב]\nעוד.";
    const section = spanAt(SECTIONS, SECTIONS.indexOf("גוף"));
    ok("a section is a span with no notes of its own", section !== null && !section.kind && section.to > section.from, section);
    check("a box narrowed to a section shows no note open", showsWithin(section, 0, SECTIONS.length), false);
    check("and neither does a box that is not narrowed", showsWithin(null, 0, NOTES.length), false);
    // Only a list hides the text between bodies; every other box is asked nothing.
    check("a pinned note's box shows any stretch, as the walk says", disagreement(pinned, NOTES, true, showsAny, reachedTheLongWay), null);
    ok("a section's box does", showsAny(section, 0, 1) && showsAny(section, SECTIONS.length, SECTIONS.length));
    ok("and so does a box that is not narrowed", showsAny(null, 0, NOTES.length));
    const none = notesSpan("no notes in this one", { part: "notes" });
    ok("a list with no notes in it is a list all the same", Array.isArray(none.pieces) && none.pieces.length === 0, none);
    check("and shows no stretch at all", showsAny(none, 0, 20), false);
  }

  // ------------------------------------------------ the drawing uses it
  {
    const LIST = "פתיחה #הערה[ראשונה] אמצע #הערה[שנייה] סוף.";
    const chips = (state) => {
      const out = [];
      for (const it = state.field(proseMode).deco.iter(); it.value; it.next()) {
        if (it.value.spec.widget?.constructor?.name === "FootnoteWidget") out.push(LIST.slice(it.from, it.to));
      }
      return out;
    };
    const typed = (state) => state.update({ changes: { from: 0, to: 1, insert: "פ" } }).state;
    const plain = typed(EditorState.create({ doc: LIST, extensions: [writerFacet.of(true), narrowing, proseMode] }));
    check("the body's box draws every note as a chip", chips(plain), ["#הערה[ראשונה]", "#הערה[שנייה]"]);
    check("a box of the notes draws none of them as one", chips(typed(notesBox(LIST, { part: "notes" }))), []);
  }

  // ------------------------------------------------ what the list holds
  //
  // English names, which the engine pairs with the Hebrew ones: bold around a
  // note that has a note on it, the same without the bold, a note in a list,
  // an endnote, a note whose body is put off to the end of the file, and a
  // table every few chapters.
  {
    const chapter = (i) =>
      `#h1[Chapter ${i}]\n\n` +
      `Words ${i} with #bold[strong words and #fnote[a note in bold, ${i} #subnote[with one on it]] after it], a plain #fnote[note ${i} #subnote[and one on it]] and #endnote[an end ${i}].\n\n` +
      `#list(\n  item[first ${i} #fnote[in a list, #bold[${i}]]],\n  item[second],\n)\n` +
      (i % 10 === 3 ? `\nNamed #note_named("d${i}") here.\n\n#note_body("d${i}")[put off ${i}]\n` : "") +
      (i % 7 === 0 ? `\n${table(2)}\n` : "");
    const docs = { "notes of every kind": Array.from({ length: 120 }, (_, i) => chapter(i)).join("\n"), "a sefer": sefer(30) };
    for (const [name, doc] of Object.entries(docs)) {
      const all = notesIn(doc);
      const inner = all.find((n) => n.depth === 0 && n.hasBody && all.some((m) => m.depth === 1 && m.from > n.bodyFrom && m.to <= n.bodyTo));
      const boxes = [
        ["all the notes", { part: "notes" }, null],
        ["one series", { part: "notes", series: [all[0].series] }, null],
        // The fixture sefer has no note on a note; the other document is where these two are asked.
        ...(inner ? [["the notes on notes", { part: "notes", depth: 2 }, null], ["the notes on the caret's note", { part: "notes", under: "caret" }, inner.bodyFrom + 1]] : []),
      ];
      if (name === "notes of every kind") check("it has every box to ask", boxes.length, 4);
      const body = EditorState.create({ doc, extensions: [writerFacet.of(true), narrowing, proseMode] });
      const there = body.field(proseMode).deco.size;
      for (const [box, scope, caret] of boxes) {
        let list = notesBox(doc, scope);
        if (caret !== null) list = list.update({ effects: setLeaderCaret.of(caret) }).state;
        const pieces = narrowedTo(list).pieces;
        ok(`${name}, ${box}: the list shows notes`, pieces.length > 0, pieces.length);
        const want = heldTheLongWay(body, list);
        const got = outerRows(list);
        const at = got.findIndex((row, i) => row !== want[i]);
        check(`${name}, ${box}: the list holds the body's drawing where it reaches a body shown, and no more`, at < 0 && got.length === want.length ? null : { at, got: got[at] ?? null, want: want[Math.max(0, at)] ?? null, sizes: [got.length, want.length] }, null);
        atMost(`${name}, ${box}: which is a small part of the ${there} the body's box holds`, got.length / there, 0.2, "of them");
        // Inside a body shown, the note is read, not chipped: no masked
        // stretch, and every row the list draws there lies in a body it shows.
        const inner = innerRows(list);
        ok(`${name}, ${box}: inside the bodies it shows, the list draws a note's own markup`, inner.length > 0 || !/#[^\s\[(]+\[/.test(pieces.map((p) => doc.slice(p.from, p.to)).join("")), inner.length);
        if (caret === null) continue;
        // The body's caret goes on to other notes, and nothing is typed: the
        // list shows other bodies, and holds what reaches those.
        const outer = all.filter((n) => n.depth === 0 && n.hasBody && all.some((m) => m.depth === 1 && m.from > n.bodyFrom && m.to <= n.bodyTo));
        const moved = [];
        for (const n of [outer[1], outer[2], outer.at(-1), outer[0]]) {
          list = list.update({ effects: setLeaderCaret.of(n.bodyFrom + 1) }).state;
          const now = outerRows(list);
          if (JSON.stringify(now) !== JSON.stringify(heldTheLongWay(body, list))) moved.push(doc.slice(n.from, n.from + 40));
        }
        ok("the caret's notes are in bold and out of it", new Set(outer.slice(0, 3).map((n) => rowsOf(list.update({ effects: setLeaderCaret.of(n.bodyFrom + 1) }).state).length)).size > 1);
        check(`${name}, ${box}: and holds the same of the bodies it shows after the caret went to another note`, moved, []);
      }
      if (name === "notes of every kind") {
        const held = rowsOf(notesBox(doc, { part: "notes" }));
        ok("bold around a note still reaches into the list", held.filter((row) => row.includes("pm-")).length >= 120, held.length);
      }
    }
  }

  // ------------------------------------------------ what the list is told
  //
  // The body's box is typed in; the change is mirrored into the list; the list
  // is told where the body's caret is. The views are stand-ins that count.
  {
    const doc = sefer(30);
    const note = notesIn(doc).filter((n) => n.hasBody)[40];
    const lead = panes.leaf("source");
    const follow = panes.leaf("source", null, { link: { leader: lead.id, mode: "scroll" } });
    const leader = { state: EditorState.create({ doc, selection: { anchor: note.bodyFrom + 2 } }) };
    let told = 0;
    const follower = {
      state: notesBox(doc, { part: "notes" }),
      dispatch(spec) {
        told += 1;
        this.state = this.state.update(spec).state;
      },
    };
    const was = { tree: panestate.paneTree, views: [...panestate.paneViewEntries()], followCaret: settings.followCaret };
    const heard = () => follower.state.field(leaderCaret);
    const head = () => leader.state.selection.main.head;
    /** One transaction in the body's box, mirrored and followed as the window does it. */
    const act = async (spec) => {
      const tr = leader.state.update(spec);
      leader.state = tr.state;
      if (tr.docChanged) follower.state = follower.state.update({ changes: tr.changes }).state;
      panescroll.followNotes({ view: leader, transactions: [tr], selectionSet: !!tr.selection, docChanged: tr.docChanged, geometryChanged: false, viewportChanged: false });
      await null;
    };
    try {
      settings.followCaret = false;
      panestate.forgetPaneViews();
      panestate.setPaneTree({ kind: "split", id: "s-told", dir: "row", frac: 0.5, a: lead, b: follow });
      panestate.registerPaneView(lead.id, leader);
      panestate.registerPaneView(follow.id, follower);

      await act({ selection: { anchor: note.bodyFrom + 3 } });
      check("the caret moves in the body and the list is told once", told, 1);
      check("where it is", heard(), head());

      told = 0;
      for (let i = 0; i < 5; i += 1) await act({ changes: { from: head(), insert: "x" }, selection: { anchor: head() + 1 }, userEvent: "input.type" });
      check("five letters typed at the caret, and the list is told nothing: it has the caret already", told, 0);
      check("because the caret it holds moved with the text", heard(), head());
      for (let i = 0; i < 2; i += 1) await act({ changes: { from: head() - 1, to: head() }, selection: { anchor: head() - 1 }, userEvent: "delete.backward" });
      check("nor for two taken back", told, 0);
      check("and it still holds the caret", heard(), head());

      await act({ changes: { from: 0, insert: "x" }, selection: { anchor: note.from - 20 } });
      check("an edit that leaves the caret somewhere the text did not carry it is told", told, 1);
      check("and the list holds the caret again", heard(), head());
      await act({ selection: { anchor: head() + 1 } });
      check("and so is every move of the caret alone", [told, heard()], [2, head()]);
    } finally {
      settings.followCaret = was.followCaret;
      panestate.forgetPaneViews();
      for (const [id, v] of was.views) panestate.registerPaneView(id, v);
      panestate.setPaneTree(was.tree);
    }
  }

  // ------------------------------------------------ the list after an edit
  {
    /** What a box hides as plain data: where each range is, and the header it shows. */
    const hidden = (state) => {
      const out = [];
      for (const it = state.field(hiding).deco.iter(); it.value; it.next()) {
        const { widget, block } = it.value.spec;
        out.push(JSON.stringify([it.from, it.to, block === true, it.value.startSide, widget ? [widget.label, widget.pad] : null]));
      }
      return out;
    };
    /** How many of the ranges a box hides behind were made for `after`, and not kept from `before`. */
    const madeAnew = (before, after) => {
      const kept = new Set();
      for (const it = before.field(hiding).deco.iter(); it.value; it.next()) kept.add(it.value);
      let made = 0;
      for (const it = after.field(hiding).deco.iter(); it.value; it.next()) if (!kept.has(it.value)) made += 1;
      return made;
    };
    /** The same box over the same document, made from nothing and told what this one was. */
    const fromNothing = (state, scope) => {
      const fresh = notesBox(state.doc, scope);
      return fresh.update({ effects: [setLeaderCaret.of(state.field(leaderCaret)), setAlignPads.of(state.field(hiding).pads)] }).state;
    };
    /** The first thing a list and the list made from nothing disagree about, or null. */
    const apart = (state, scope) => {
      const got = JSON.stringify(narrowedTo(state).pieces);
      const want = JSON.stringify(notesSpanFromNothing(state.doc.toString(), scope, state.field(leaderCaret)).pieces);
      if (got !== want) return { bodies: [got.length, want.length] };
      const a = hidden(state);
      const b = hidden(fromNothing(state, scope));
      for (let i = 0; i < Math.max(a.length, b.length); i += 1) if (a[i] !== b[i]) return { at: i, got: a[i] ?? null, want: b[i] ?? null };
      return null;
    };
    /** `keys` letters typed one at a time from `at`: the lists made whole for them, and the ranges made. */
    const typing = (start, at, keys) => {
      let state = start;
      const whole = wholeListCount();
      let made = 0;
      for (let i = 0; i < keys; i += 1) {
        const before = state;
        state = state.update({ changes: { from: at + i, insert: "x" } }).state;
        made += madeAnew(before, state);
      }
      return { state, whole: wholeListCount() - whole, made: made / keys };
    };

    const ALL = { part: "notes" };
    const notes = notesIn(SEFER_810);
    const note = notes[notes.length >> 1];
    clearScanCache();
    const start = notesBox(SEFER_810, ALL);
    const there = start.field(hiding).deco.size;
    ok("a box of the sefer's notes hides the text behind thousands of ranges", there > 3 * notes.length - 4, there);

    const body = typing(start, note.from - 3, 10);
    check("ten letters typed in the body's text make no list whole", body.whole, 0);
    atMost("and each makes the ranges around one note, not the sefer's", body.made, 8, "ranges");
    check("the list is the list made from nothing", apart(body.state, ALL), null);
    const inside = typing(body.state, note.bodyFrom + 10 + 2, 10);
    check("nor do ten typed in a note the list shows", inside.whole, 0);
    atMost("which make the ranges either side of it", inside.made, 8, "ranges");
    check("and the list is the list made from nothing", apart(inside.state, ALL), null);
    check("with as many ranges as it had", inside.state.field(hiding).deco.size, there);

    // The body's caret moves and the list is told. A list of all the notes
    // does not hang on it, and hides what it hid.
    {
      const whole = wholeListCount();
      const told = inside.state.update({ effects: setLeaderCaret.of(note.from - 40) }).state;
      check("a caret told to a list of every note makes none whole", wholeListCount() - whole, 0);
      ok("and leaves what it hides as it was", told.field(hiding) === inside.state.field(hiding));
    }

    // A note more: every note after it has another number, on its header.
    {
      const whole = wholeListCount();
      const added = inside.state.update({ changes: { from: note.from - 3, insert: "#fnote[one more]" } }).state;
      ok("a note typed in makes the list whole", wholeListCount() - whole > 0, wholeListCount() - whole);
      check("with a body more", narrowedTo(added).pieces.length, notes.length + 1);
      check("and is the list made from nothing", apart(added, ALL), null);
      const last = (state) => narrowedTo(state).pieces.at(-1).label.split(" ").at(-1);
      check("its last note is numbered one on", Number(last(added)), Number(last(inside.state)) + 1);
      const back = added.update({ changes: { from: note.from - 3, to: note.from - 3 + "#fnote[one more]".length } }).state;
      check("and taken out again, the list is the one before it", JSON.stringify(narrowedTo(back).pieces), JSON.stringify(narrowedTo(inside.state).pieces));
      check("made from nothing", apart(back, ALL), null);
      const more = typing(back, note.from - 3, 3);
      check("and the next letters make no list whole again", more.whole, 0);
      check("nor a wrong one", apart(more.state, ALL), null);
    }

    // A note that is never closed runs to the end of the document, over every
    // note after it; closing it gives them back.
    {
      const opened = inside.state.update({ changes: { from: note.from - 3, insert: "#fnote[" } }).state;
      check("a note opened and not closed is the list made from nothing", apart(opened, ALL), null);
      ok("which has lost the notes after it", narrowedTo(opened).pieces.length < notes.length, narrowedTo(opened).pieces.length);
      const typed = opened.update({ changes: { from: note.from + 4, insert: "x" } }).state;
      check("and so is a letter typed in it", apart(typed, ALL), null);
      const closed = typed.update({ changes: { from: note.from + 5, insert: "]" } }).state;
      check("and the note closed", apart(closed, ALL), null);
      ok("which has them back", narrowedTo(closed).pieces.length > notes.length, narrowedTo(closed).pieces.length);
    }

    // A deferred note has its body somewhere else: an edit beside the marker
    // or in the body is an edit of a note that is not all there.
    {
      const named = inside.state.update({ changes: { from: note.from - 3, insert: '#note_named("d1") ' } }).state;
      check("a marker with no body yet is the list made from nothing", apart(named, ALL), null);
      const defined = named.update({ changes: { from: named.doc.length, insert: '\n\n#note_body("d1")[put off]\n' } }).state;
      check("and so is its body, written at the end", apart(defined, ALL), null);
      check("which the list shows", narrowedTo(defined).pieces.at(-1).to, defined.doc.length - 2);
      const reworded = defined.update({ changes: { from: defined.doc.length - 3, insert: "x" } }).state;
      check("and a letter typed in that body", apart(reworded, ALL), null);
      const beside = reworded.update({ changes: { from: note.from - 4, insert: "x" } }).state;
      check("and one typed beside its marker", apart(beside, ALL), null);
      const far = typing(beside, notes[10].bodyFrom + 2, 3);
      check("letters typed far from both make no list whole", far.whole, 0);
      check("and the list made from nothing, the body at the end moved with them", apart(far.state, ALL), null);
    }

    // An aligned list pads each header by its place in the list.
    {
      const pads = narrowedTo(inside.state).pieces.map((_, i) => i % 7);
      const whole = wholeListCount();
      const padded = inside.state.update({ effects: setAlignPads.of(pads) }).state;
      check("a list told its pads has every header made for it, and that is counted", wholeListCount() - whole, 1);
      check("it is the list made from nothing, padded", apart(padded, ALL), null);
      const typed = typing(padded, note.bodyFrom + 2, 3);
      check("letters typed under them make no list whole", typed.whole, 0);
      check("and keep every pad", apart(typed.state, ALL), null);
      const both = typed.state.update({ changes: { from: note.bodyFrom + 2, insert: "x" }, effects: setAlignPads.of(pads.map((pad) => pad + 1)) }).state;
      check("a letter and other pads at once, and every header has the new one", apart(both, ALL), null);
      const added = both.update({ changes: { from: note.from - 3, insert: "#fnote[one more]" } }).state;
      check("a note more, and every header after it has the next one's pad, as a list made from nothing has", apart(added, ALL), null);
    }

    // Two notes side by side, and then one inside the other: as many notes,
    // and a body fewer in the list. Every header after has another pad.
    {
      const text = Array.from({ length: 700 }, (_, i) => `Words ${i} #fnote[first ${i}] #fnote[second ${i}] end.`).join("\n");
      clearScanCache();
      const plain = notesBox(text, ALL);
      const from = text.indexOf("] #fnote[second 300]");
      const nest = { from, to: from + "] #fnote[second 300]".length, insert: " #fnote[second 300]]" };
      const nested = typing(plain, 0, 1).state.update({ changes: { ...nest, from: nest.from + 1, to: nest.to + 1 } }).state;
      check("a note put inside the one before it is one body fewer", narrowedTo(nested).pieces.length, 1399);
      check("in the list made from nothing", apart(nested, ALL), null);
      const padded = plain.update({ effects: setAlignPads.of(narrowedTo(plain).pieces.map((_, i) => 1 + (i % 5))) }).state;
      const under = padded.update({ changes: nest }).state;
      check("and under pads, each header after it has the pad of its new place", apart(under, ALL), null);
    }

    // A note of one series made a note of another: as many notes, and every
    // one after it in either series has another number.
    {
      const text = Array.from({ length: 700 }, (_, i) => `Words ${i} #fnote[foot ${i}] and #fnote(channel: "sources")[source ${i}] more.`).join("\n");
      clearScanCache();
      const start = typing(notesBox(text, ALL), 0, 1).state;
      const from = start.doc.toString().indexOf("#fnote[foot 300]");
      const whole = wholeListCount();
      const turned = start.update({ changes: { from: from + "#fnote".length, insert: '(channel: "sources")' } }).state;
      ok("a footnote sent to the sources makes the list whole", wholeListCount() - whole > 0, wholeListCount() - whole);
      check("which is the list made from nothing", apart(turned, ALL), null);
      const numbers = (state) => narrowedTo(state).pieces.slice(-2).map((p) => Number(p.label.split(" ").at(-1)));
      check("with one footnote fewer and one source more", [numbers(start), numbers(turned)], [[700, 700], [699, 701]]);
    }

    // A note in a deferred body is listed under the marker, far from where it
    // stands: the index is not in the order of the file.
    {
      const lines = Array.from({ length: 700 }, (_, i) => `Words ${i} #fnote[kept ${i}] more.`);
      // In the middle of the index, where a search by halving looks first.
      lines[349] += ' And #note_named("d1") here.';
      lines.push("", '#note_body("d1")[put off #fnote[inside it] there]', "");
      const text = lines.join("\n");
      clearScanCache();
      const start = notesBox(text, ALL);
      check("the note in the deferred body is listed before the notes that stand before it", notesIn(text).findIndex((n) => n.from > text.indexOf("put off")), 351);
      let wrong = null;
      let state = start;
      for (const word of ["kept 50", "kept 600", "kept 699"]) {
        state = state.update({ changes: { from: state.doc.toString().indexOf(word), insert: "x" } }).state;
        wrong ??= apart(state, ALL);
      }
      check("letters typed before the marker, after it, and before the body leave the list made from nothing", wrong, null);

      // And a body that stands before its marker: a letter between the two
      // moves the marker and not the body.
      const early = ['#note_body("e1")[written first]', "", ...lines.slice(0, 700)];
      early[500] += ' And #note_named("e1") here.';
      clearScanCache();
      const first = notesBox(early.join("\n"), ALL);
      const marker = (s) => narrowedTo(s).pieces[0].marker;
      ok("a body written before its marker is the list's first", marker(first) > narrowedTo(first).pieces[5].from, marker(first));
      const typed = typing(first, first.doc.toString().indexOf("kept 200"), 2);
      check("two letters between the body and its marker make no list whole", typed.whole, 0);
      check("and move the marker", marker(typed.state), marker(first) + 2);
      check("as in the list made from nothing", apart(typed.state, ALL), null);
    }

    // A list of one section's notes, and a list of the notes on the note the
    // body's caret is in: what they take is not a matter of the note alone.
    {
      const text = Array.from({ length: 12 }, (_, s) => `#h1[Part ${s}]\n\n` + Array.from({ length: 60 }, (_, i) => `Words #fnote[outer ${s}.${i} #subnote[inner ${s}.${i}] after] more.`).join("\n")).join("\n\n");
      const PART = { part: "notes", within: "Part 3" };
      clearScanCache();
      const part = notesBox(text, PART);
      check("a list of one section shows that section's notes", narrowedTo(part).pieces.length, 60);
      let state = part;
      let wrong = null;
      for (const word of ["outer 3.30", "inner 3.59", "outer 2.10", "outer 7.7"]) {
        state = state.update({ changes: { from: state.doc.toString().indexOf(word), insert: "x" } }).state;
        wrong ??= apart(state, PART);
      }
      check("and after letters typed in it and around it, it is the list made from nothing", wrong, null);

      const UNDER = { part: "notes", under: "caret" };
      const at = text.indexOf("outer 5.20");
      clearScanCache();
      const under = notesBox(text, UNDER).update({ effects: setLeaderCaret.of(at + 2) }).state;
      check("a list under the caret's note shows the notes on it", narrowedTo(under).pieces.length, 1);
      state = under;
      wrong = null;
      for (const word of ["inner 5.20", "outer 5.20", "outer 1.1"]) {
        state = state.update({ changes: { from: state.doc.toString().indexOf(word), insert: "x" } }).state;
        wrong ??= apart(state, UNDER);
      }
      check("and after letters typed in it, in its note and far away, it is the list made from nothing", wrong, null);
      check("still of one note", narrowedTo(state).pieces.length, 1);
    }

    // A body with nothing in it has ranges touching it on both sides.
    {
      const lines = Array.from({ length: 700 }, (_, i) => `#fnote[] words ${i} and #fnote[kept ${i}] more #fnote[]`);
      const text = lines.join("\n");
      ok("the document of empty notes is big enough to be scanned incrementally", text.length >= 16_384, text.length);
      clearScanCache();
      let state = notesBox(text, ALL);
      // Counted around the edit alone: the list it is held against is made whole.
      let whole = 0;
      let wrong = null;
      // Before the empty note a line begins with, right after it, in a word,
      // and after the empty note the line ends with.
      const spots = [(l) => l.from, (l) => l.from + l.text.indexOf("]") + 1, (l) => l.from + l.text.indexOf("words") + 2, (l) => l.to];
      for (const line of [0, 1, 350, 698, 699]) {
        for (const spot of spots) {
          const at = spot(state.doc.line(line + 1));
          const typed = typing(state, at, 1);
          state = typed.state;
          whole += typed.whole;
          wrong ??= apart(state, ALL) && { line, at, ...apart(state, ALL) };
        }
      }
      check("every note of the document is still one", narrowedTo(state).pieces.length, 2100);
      check("letters typed between empty notes, at both ends of the document and inside it, leave the list made from nothing", wrong, null);
      check("and make no list whole", whole, 0);
    }

    // Two lists over one document, as a window with two series has: each is
    // made from its own list before, not from the other's.
    {
      const text = Array.from({ length: 500 }, (_, i) => `Words ${i} #fnote[outer ${i} #subnote[inner ${i}] after] and more.`).join("\n");
      const ONES = { part: "notes", depth: 1 };
      const TWOS = { part: "notes", depth: 2 };
      clearScanCache();
      let ones = notesBox(text, ONES);
      let twos = notesBox(text, TWOS);
      check("a list of the notes and a list of the notes on them show as many", [narrowedTo(ones).pieces.length, narrowedTo(twos).pieces.length], [500, 500]);
      let whole = 0;
      let wrong = null;
      const at = text.indexOf("inner 250");
      for (let i = 0; i < 6; i += 1) {
        const changes = { from: at + i, insert: "x" };
        const before = wholeListCount();
        ones = ones.update({ changes }).state;
        twos = twos.update({ changes }).state;
        whole += wholeListCount() - before;
        wrong ??= apart(ones, ONES) ?? apart(twos, TWOS);
      }
      check("six letters typed into both, and neither list is made whole", whole, 0);
      check("nor wrong", wrong, null);
    }

    // A list that shows no notes yet, and then one.
    {
      const TWOS = { part: "notes", depth: 2 };
      clearScanCache();
      const none = notesBox(SEFER_810, TWOS);
      ok("the sefer has no notes on notes", narrowedTo(none).empty === true);
      const typed = typing(none, note.bodyFrom + 2, 3);
      check("letters typed under a list of none make no list whole", typed.whole, 0);
      check("and it is the list made from nothing", apart(typed.state, TWOS), null);
      const first = typed.state.update({ changes: { from: note.bodyFrom + 2, insert: "#subnote[the first]" } }).state;
      check("the first note on a note is shown", narrowedTo(first).pieces.length, 1);
      check("as a list made from nothing shows it", apart(first, TWOS), null);
    }
  }

  // ------------------------------------------------ one text for two boxes
  {
    const scope = { part: "notes" };
    const at = SEFER_810.indexOf("\n\n", SEFER_810.length >> 1) - 3;
    const keys = 6;
    /** Keystrokes in the body's box, each put into the list by `mirror`; the copies of the document they take. */
    const typed = (mirror) => {
      clearScanCache();
      let body = EditorState.create({ doc: SEFER_810, extensions: [writerFacet.of(true), narrowing, proseMode] });
      let list = notesBox(SEFER_810, scope);
      const m = meter();
      try {
        for (let i = 0; i < keys; i += 1) {
          const tr = body.update({ changes: { from: at + i, insert: "x" } });
          body = tr.state;
          list = mirror(list, tr).state;
        }
      } finally {
        m.stop();
      }
      return { body, list, copies: m.tally.chars / keys / body.doc.length };
    };
    const untold = typed((list, tr) => list.update({ changes: tr.changes }));
    const told = typed(mirrored);
    ok("a box handed the change and nothing else copies the document for itself: two copies a keystroke", untold.copies > 1.9, untold.copies);
    atMost("a keystroke in a window of two boxes copies the document once", told.copies, 1.01, "copies");
    ok("and the list reads the body's scan, not one matched to it", scanDoc(told.list.doc) === scanDoc(told.body.doc));
    check("the text the list is answered with is the text it holds", docTextOf(told.list.doc) === told.list.doc.toString(), true);
    check("and it shows what a box that copied for itself shows", JSON.stringify(narrowedTo(told.list).pieces), JSON.stringify(narrowedTo(untold.list).pieces));
    check("and hides what that box hides", rowsOf(told.list), rowsOf(untold.list));
    check("and is the list made from nothing", JSON.stringify(narrowedTo(told.list).pieces), JSON.stringify(notesSpanFromNothing(told.list.doc.toString(), scope).pieces));

    // A claim is taken only where it can be true, and followed to the first
    // document that held the text.
    const lines = SEFER_810.split("\n").slice(0, 400);
    const first = Text.of(lines);
    const second = Text.of(lines);
    const third = Text.of(lines);
    clearScanCache();
    holdsTextOf(second, first);
    holdsTextOf(third, second);
    const scanned = scanDoc(first);
    const m = meter();
    let asked = 0;
    try {
      check("a document said to hold another's text is answered with it", docTextOf(third) === first.toString(), true);
      ok("and with the other's scan, without being asked for its text", scanOf(third, () => ((asked += 1), third.toString())) === scanned && asked === 0, asked);
      ok("and with the other's delimiters", delimitersOf(third) === delimitersOf(first));
    } finally {
      m.stop();
    }
    check("through a document that was itself told, and never flattened", m.tally.chars, first.length);
    holdsTextOf(first, third);
    check("and the first is not sent round to itself", docTextOf(first) === docTextOf(second), true);
    const [early, heard, later] = [Text.of(lines), Text.of(lines), Text.of(lines)];
    holdsTextOf(heard, early);
    holdsTextOf(early, later);
    const again = meter();
    try {
      docTextOf(later);
      docTextOf(heard);
    } finally {
      again.stop();
    }
    check("a first that is told of another later takes those told of it along", again.tally.chars, later.length);

    const longer = Text.of(["one", "twos"]);
    const broken = Text.of(["on", "e", "wo"]);
    const short = Text.of(["one", "two"]);
    holdsTextOf(longer, short);
    holdsTextOf(broken, short);
    check("a longer document is not taken for a shorter one", docTextOf(longer), "one\ntwos");
    check("nor one of the same length in other lines", docTextOf(broken), "on\ne\nwo");
  }

  // ------------------------------------------------ a keystroke, timed
  //
  // Nothing but notes, so that what a note costs is what the keystroke costs.
  {
    const NOTES = 20_000;
    const text = Array.from({ length: NOTES }, (_, i) => `דבר #הערה[עיין שם ${i}]`).join("\n");
    let state = notesBox(text, { part: "notes" });
    check("the box shows every note", narrowedTo(state).pieces.length, NOTES);
    const at = text.indexOf("עיין שם", text.length >> 1) + 3;
    let typed = 0;
    const keystroke = quickest(() => {
      state = state.update({ changes: { from: at + typed, insert: "ב" } }).state;
      typed += 1;
    });
    const oneScan = quickest(() => scanFromScratch(text));
    check("and still does after typing in one", narrowedTo(state).pieces.length, NOTES);
    withinScans("a keystroke in a box of twenty thousand notes costs a few scans of the document", keystroke, oneScan, 10);
  }

  // ------------------------------------------------ a note, counted
  //
  // Last, because a function that has been handed a counting list runs slower
  // for the rest of the process.
  {
    const span = notesSpan(SEFER_810, { part: "notes" });
    const notes = notesIn(SEFER_810);
    check("the sefer's box shows every note", span.pieces.length, notes.length);
    const seen = { reads: 0 };
    const counted = { ...span, pieces: counting(span.pieces, seen) };
    let open = 0;
    for (const n of notes) if (showsWithin(counted, n.from, n.to)) open += 1;
    check("every note of the sefer is shown open in a box of them all", open, notes.length);
    atMost("asking about a note reads a handful of the list's bodies, not the list", seen.reads / notes.length, 16, "bodies a note");
  }
}
