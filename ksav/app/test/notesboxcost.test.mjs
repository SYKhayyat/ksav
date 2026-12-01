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

import { check, ok } from "./harness.mjs";
import { atMost, counting, quickest, withinScans } from "./costs.mjs";
import { soup, stream } from "./soup.mjs";
import { EditorState } from "@codemirror/state";
import { proseMode, writerFacet } from "../.tmp-test/ksav-lang.mjs";
import { leaderCaret, narrowedTo, narrowing, noteSpan, notesSpan, setLeaderCaret, setNarrow, showsAny, showsWithin, spanAt } from "../.tmp-test/narrowing.mjs";
import { notesIn } from "../.tmp-test/notes.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import * as panescroll from "../.tmp-test/panescroll.mjs";
import * as panestate from "../.tmp-test/panestate.mjs";
import { settings } from "../.tmp-test/settings.mjs";
import { scanFromScratch } from "../.tmp-test/spans.mjs";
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

/**
 * What a list of notes holds of a drawing, the long way: the body's own
 * drawing of the same document, without the chip of any note the list shows
 * open, and without whatever reaches no body the list shows.
 */
function heldTheLongWay(body, list) {
  const pieces = narrowedTo(list).pieces;
  return rowsOf(body, (from, to, widget) => {
    const open = widget?.constructor?.name === "FootnoteWidget" && pieces.some((p) => p.from >= from && p.to <= to);
    return !open && pieces.some((p) => p.from <= to && p.to >= from);
  });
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
        const got = rowsOf(list);
        const at = got.findIndex((row, i) => row !== want[i]);
        check(`${name}, ${box}: the list holds the body's drawing where it reaches a body shown, and no more`, at < 0 && got.length === want.length ? null : { at, got: got[at] ?? null, want: want[Math.max(0, at)] ?? null, sizes: [got.length, want.length] }, null);
        atMost(`${name}, ${box}: which is a small part of the ${there} the body's box holds`, got.length / there, 0.2, "of them");
        if (caret === null) continue;
        // The body's caret goes on to other notes, and nothing is typed: the
        // list shows other bodies, and holds what reaches those.
        const outer = all.filter((n) => n.depth === 0 && n.hasBody && all.some((m) => m.depth === 1 && m.from > n.bodyFrom && m.to <= n.bodyTo));
        const moved = [];
        for (const n of [outer[1], outer[2], outer.at(-1), outer[0]]) {
          list = list.update({ effects: setLeaderCaret.of(n.bodyFrom + 1) }).state;
          const now = rowsOf(list);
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
      panescroll.followNotes({ view: leader, selectionSet: !!tr.selection, docChanged: tr.docChanged, geometryChanged: false, viewportChanged: false });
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
