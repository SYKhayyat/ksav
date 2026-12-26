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
import { EditorState, Text } from "@codemirror/state";
import { proseMode } from "../.tmp-test/ksav-lang.mjs";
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
import { carryIndex, notesIn } from "../.tmp-test/notes.mjs";
import { inline, install } from "./noterows.mjs";
import { stream } from "./soup.mjs";
import { stubHeadings, settleHeadings } from "./fakeheadings.mjs";
import { installScanEdit } from "./fakescan.mjs";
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
  return EditorState.create({ doc, extensions: [narrowing, proseMode] }).update({
    effects: setNarrow.of({ notes: scope }),
  }).state;
}

/**
 * The engine's rows for a `sefer(n)` fixture: its notes are all the one simple
 * inline call the generator writes, with no brackets in the body, so the test
 * can name them from the fixture's own text. The node suite has no engine to
 * ask (#443).
 */
function seferRows(doc, marker = "#הערה[", command = "הערה") {
  const rows = [];
  for (const m of doc.matchAll(new RegExp(`${marker.replace("[", "\\[")}([^\\]]*)\\]`, "g"))) {
    const from = m.index;
    const bodyFrom = from + marker.length;
    const bodyTo = bodyFrom + m[1].length;
    rows.push({ from, to: bodyTo + 1, bodyFrom, bodyTo, hasBody: true, command, depth: 0, series: "הערה", deferred: null });
  }
  return rows;
}

/**
 * Rows moved across a plain insertion of prose — the shift the mirror makes on
 * a keystroke the engine has not answered yet (`notes.ts::shiftIndex`).
 */
function inserted(rows, at, insert, after) {
  const delta = insert.length;
  const right = (p) => (p >= at ? p + delta : p);
  const left = (p) => (p > at ? p + delta : p);
  return rows.map(({ text: _text, ...r }) => ({
    ...r,
    from: right(r.from),
    to: left(r.to),
    bodyFrom: left(r.bodyFrom),
    bodyTo: r.hasBody ? right(r.bodyTo) : left(r.bodyTo),
    deferred: r.deferred && {
      ...r.deferred,
      defFrom: r.deferred.defFrom < 0 ? -1 : right(r.deferred.defFrom),
      defTo: r.deferred.defTo < 0 ? -1 : left(r.deferred.defTo),
    },
  }));
}

/**
 * The "notes of every kind" chapters and the engine's rows for them, built
 * together: the test writes the notes, so it knows where each one is.
 */
function chaptersDoc(count = 120) {
  let text = "";
  const rows = [];
  for (let i = 0; i < count; i++) {
    const gap = i === 0 ? "" : "\n";
    const base = text.length + gap.length;
    const line =
      `#h1[Chapter ${i}]\n\n` +
      `Words ${i} with #bold[strong words and #fnote[a note in bold, ${i} #subnote[with one on it]] after it], a plain #fnote[note ${i} #subnote[and one on it]] and #endnote[an end ${i}].\n\n` +
      `#list(\n  item[first ${i} #fnote[in a list, #bold[${i}]]],\n  item[second],\n)\n` +
      (i % 10 === 3 ? `\nNamed #note_named("d${i}") here.\n\n#note_body("d${i}")[put off ${i}]\n` : "") +
      (i % 7 === 0 ? `\n${table(2)}\n` : "");
    const put = (idx, head, body, command, depth = 0) => {
      if (idx < 0) throw new Error(`chapter ${i}: no ${head} for ${command}`);
      const from = base + idx;
      const bodyFrom = from + head.length;
      const bodyTo = bodyFrom + body.length;
      rows.push({ from, to: bodyTo + 1, bodyFrom, bodyTo, hasBody: true, command, depth, series: "הערה", deferred: null });
    };
    const first = line.indexOf("#fnote[");
    put(first, "#fnote[", `a note in bold, ${i} #subnote[with one on it]`, "fnote");
    const sub1 = line.indexOf("#subnote[", first);
    put(sub1, "#subnote[", "with one on it", "subnote", 1);
    const second = line.indexOf("#fnote[", sub1 + 1);
    put(second, "#fnote[", `note ${i} #subnote[and one on it]`, "fnote");
    const sub2 = line.indexOf("#subnote[", second);
    put(sub2, "#subnote[", "and one on it", "subnote", 1);
    const endnote = line.indexOf("#endnote[", sub2);
    put(endnote, "#endnote[", `an end ${i}`, "endnote");
    const listNote = line.indexOf("#fnote[", endnote);
    put(listNote, "#fnote[", `in a list, #bold[${i}]`, "fnote");
    if (i % 10 === 3) {
      const marker = `#note_named("d${i}")`;
      const def = `#note_body("d${i}")[put off ${i}]`;
      const from = base + line.indexOf(marker, listNote);
      const defFrom = base + line.indexOf(def, listNote);
      const bodyFrom = defFrom + `#note_body("d${i}")[`.length;
      rows.push({
        from,
        to: from + marker.length,
        bodyFrom,
        bodyTo: bodyFrom + `put off ${i}`.length,
        hasBody: true,
        command: "fnote",
        depth: 0,
        series: "הערה",
        deferred: { name: `d${i}`, defFrom, defTo: defFrom + def.length },
      });
    }
    text += gap + line;
  }
  return { text, rows };
}

export async function run() {
  // Sections are the engine's `headingedit headings` (#442, #444): the stub
  // answers for the fixture text, and each answer is let to land before the
  // synchronous section read asks for it.
  const headStub = stubHeadings();
  // ------------------------------------------------ the answer, held still
  {
    const scopes = [
      { part: "notes" },
      { part: "notes", depth: 1 },
      { part: "notes", depth: 2 },
      { part: "notes", series: ["הערה"] },
      { part: "notes", under: "caret" },
    ];
    // Whole documents, one per shape, with the engine's rows installed for
    // each (#443): alone, one inside another, three deep, and one carrying an
    // id. The generated sweep below builds the same shapes at random into 300
    // more documents, as the random bracket-soup walk this replaced did.
    const DOCS = [
      {
        text: "א#הערה[ראשונה] ב#הערה[שנייה] ג.",
        rows: (t) => [inline(t, "#הערה[", "ראשונה"), inline(t, "#הערה[", "שנייה")],
      },
      {
        text: " #הערה[חיצונית #הערה[פנימית] עוד] ",
        rows: (t) => [
          inline(t, "#הערה[", "חיצונית #הערה[פנימית] עוד"),
          inline(t, "#הערה[", "פנימית", { depth: 1 }),
        ],
      },
      {
        text: "#הערה[א #הערה[ב #הערה[ג]]]\n",
        rows: (t) => [
          inline(t, "#הערה[", "א #הערה[ב #הערה[ג]]"),
          inline(t, "#הערה[", "ב #הערה[ג]", { depth: 1 }),
          inline(t, "#הערה[", "ג", { depth: 2 }),
        ],
      },
      { text: '#הערה(מזהה: "n")[גוף]', rows: (t) => [inline(t, "#הערה(", "גוף")] },
      {
        text: "א#הערה[אחת] ב#הערה[שתיים] ג#הערה[שלוש] ד.",
        rows: (t) => [
          inline(t, "#הערה[", "אחת"),
          inline(t, "#הערה[", "שתיים", { after: t.indexOf("#הערה[שתיים") }),
          inline(t, "#הערה[", "שלוש"),
        ],
      },
    ];
    // The generated half: 300 documents nobody wrote, each a random run of
    // whole notes, nested notes and non-note filler, with every note's row
    // recorded as it is emitted. The old random bracket-soup walk read its
    // rows from `notesIn` — the TypeScript walk, deleted in #443 — which is
    // why it was dropped for the five fixtures above; this brings the
    // combination sweep back with rows the generator knows by construction.
    const next = stream(238);
    const noteRow = (at, marker, body, { depth = 0, command = "הערה" } = {}) => {
      const bodyFrom = at + marker.length;
      const bodyTo = bodyFrom + body.length;
      return { from: at, to: bodyTo + 1, bodyFrom, bodyTo, hasBody: true, command, depth, series: "הערה", deferred: null };
    };
    const NESTED2 = `#הערה[חיצונית #הערה[פנימית] עוד]`;
    const NESTED3 = `#הערה[א #הערה[ב #הערה[ג]]]`;
    const WITH_ARG = `#הערה(מזהה: "n")[גוף]`;
    const WHOLE = [
      { text: `#הערה[ראשונה]`, rows: (at) => [noteRow(at, "#הערה[", "ראשונה")] },
      {
        text: NESTED2,
        rows: (at) => {
          const outer = NESTED2.slice("#הערה[".length, -1);
          const inner = "#הערה[".length + outer.indexOf("#הערה[");
          return [
            noteRow(at, "#הערה[", outer),
            noteRow(at + inner, "#הערה[", "פנימית", { depth: 1 }),
          ];
        },
      },
      {
        text: NESTED3,
        rows: (at) => {
          const outer = NESTED3.slice("#הערה[".length, -1);
          const midFrom = "#הערה[".length + outer.indexOf("#הערה[");
          const midBody = outer.slice(outer.indexOf("#הערה[") + "#הערה[".length, -1);
          const inner = midFrom + "#הערה[".length + midBody.indexOf("#הערה[");
          return [
            noteRow(at, "#הערה[", outer),
            noteRow(at + midFrom, "#הערה[", midBody, { depth: 1 }),
            noteRow(at + inner, "#הערה[", "ג", { depth: 2 }),
          ];
        },
      },
      { text: WITH_ARG, rows: (at) => [noteRow(at, `#הערה(מזהה: "n")[`, "גוף")] },
    ];
    const FILLER = [
      "מילה ",
      `רש"י `,
      " ",
      "\n",
      "[",
      "]",
      "(",
      ")",
      " /* הערה */ ",
      "#הדגשה[א]",
      "#רשימה(פריט[ב],)",
    ];
    const GENERATED = [];
    for (let d = 0; d < 300; d += 1) {
      let text = "";
      const rows = [];
      for (let i = 3 + Math.floor(next() * 6); i > 0; i -= 1) {
        if (next() < 0.5) {
          const w = WHOLE[Math.floor(next() * WHOLE.length)];
          rows.push(...w.rows(text.length));
          text += w.text;
        } else {
          text += FILLER[Math.floor(next() * FILLER.length)];
        }
      }
      GENERATED.push({ text, rows: () => rows });
    }
    let lists = 0;
    let several = 0;
    let bodies = 0;
    let outOfOrder = null;
    let wrong = null;
    let wrongReach = null;
    for (const { text, rows } of [...DOCS, ...GENERATED]) {
      install(text, rows(text));
      for (const scope of scopes) {
        for (const caret of [0, Math.floor(text.length / 2), text.length]) {
          const span = notesSpan(text, scope, caret);
          lists += 1;
          bodies += span.pieces.length;
          if (span.pieces.length > 1) several += 1;
          for (let i = 1; i < span.pieces.length && !outOfOrder; i += 1) {
            if (span.pieces[i].from < span.pieces[i - 1].to) outOfOrder = { text, scope, at: i };
          }
          // Every stretch of the short documents, every note of them all.
          const d2 = wrong ? null : disagreement(span, text, text.length <= 120);
          if (d2) wrong = { text, scope, ...d2 };
          const d3 = wrongReach ? null : disagreement(span, text, text.length <= 120, showsAny, reachedTheLongWay);
          if (d3) wrongReach = { text, scope, ...d3 };
        }
      }
    }
    ok("the documents have lists of several notes in them", several > 300 && bodies > 1500, `${bodies} bodies in ${lists} lists, ${several} of them of several`);
    check("the bodies of a list stand in file order and apart", outOfOrder, null);
    check("a body inside a stretch is found the short way wherever the walk finds one", wrong, null);
    check("and a body that reaches a stretch is, too", wrongReach, null);

    const NOTES = 'פתיחה #הערה(מזהה: "n1")[גוף ההערה] אמצע #הערה[אחרת] סוף.\nשורה שנייה.';
    install(NOTES, [inline(NOTES, "#הערה(", "גוף ההערה"), inline(NOTES, "#הערה[", "אחרת")]);
    const pinned = noteSpan(NOTES, "n1");
    const marker = NOTES.indexOf("#הערה(");
    ok("a box of one pinned note shows it inside its own call", showsWithin(pinned, marker, NOTES.indexOf("]") + 1));
    ok("and not inside another note", !showsWithin(pinned, NOTES.indexOf("#הערה["), NOTES.indexOf("] סוף") + 1));
    check("a pinned note is answered as the walk answers, for every stretch", disagreement(pinned, NOTES, true), null);
    check("a note that is gone is too", disagreement(noteSpan(NOTES, "nope"), NOTES, true), null);
    const SECTIONS = "#כותרת[סימן א]\nגוף #הערה[הערה] הסימן.\n\n#כותרת[סימן ב]\nעוד.";
    await settleHeadings(SECTIONS);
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
    install(LIST, [inline(LIST, "#הערה[", "ראשונה"), inline(LIST, "#הערה[", "שנייה")]);
    const chips = (state) => {
      const out = [];
      for (const it = state.field(proseMode).deco.iter(); it.value; it.next()) {
        if (it.value.spec.widget?.constructor?.name === "FootnoteWidget") out.push(LIST.slice(it.from, it.to));
      }
      return out;
    };
    const typed = (state) => state.update({ changes: { from: 0, to: 1, insert: "פ" } }).state;
    const plain = typed(EditorState.create({ doc: LIST, extensions: [narrowing, proseMode] }));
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
    const chapters = chaptersDoc(120);
    const docs = {
      "notes of every kind": chapters.text,
      "a sefer": sefer(30),
    };
    const docRows = { "notes of every kind": chapters.rows, "a sefer": seferRows(docs["a sefer"]) };
    for (const [name, doc] of Object.entries(docs)) {
      // The engine's rows for this document, installed before any box is made.
      install(doc, docRows[name]);
      const all = notesIn(doc);
      const inner = all.find((n) => n.depth === 0 && n.hasBody && all.some((m) => m.depth === 1 && m.from > n.bodyFrom && m.to <= n.bodyTo));
      const boxes = [
        ["all the notes", { part: "notes" }, null],
        ["one series", { part: "notes", series: [all[0].series] }, null],
        // The fixture sefer has no note on a note; the other document is where these two are asked.
        ...(inner ? [["the notes on notes", { part: "notes", depth: 2 }, null], ["the notes on the caret's note", { part: "notes", under: "caret" }, inner.bodyFrom + 1]] : []),
      ];
      if (name === "notes of every kind") check("it has every box to ask", boxes.length, 4);
      const body = EditorState.create({ doc, extensions: [narrowing, proseMode] });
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
        ok(`${name}, ${box}: the list shows other notes as the caret goes from note to note`, new Set(outer.slice(0, 3).map((n) => JSON.stringify(narrowedTo(list.update({ effects: setLeaderCaret.of(n.bodyFrom + 1) }).state).pieces))).size > 1);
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
    install(doc, seferRows(doc));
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
  //
  // `narrowing.ts::listAfter` keeps a list from the list before an edit. What
  // it is given is the rows of the text after the edit: in the app the engine
  // answers (`indexmirror.ts`) and `shiftIndex` carries them across a prose
  // keystroke; here the test installs the rows each edit leaves
  // (`noterows.mjs`), so what these hold is `listAfter`'s own guards — when it
  // can keep the list before and when it has to list the document again.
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
    /** The rows a state is reading now. */
    const cur = (state) => [...notesIn(state.doc.toString())];
    const bare = ({ text: _text, ...r }) => r;
    /**
     * One edit, with the rows it leaves installed for the text it leaves —
     * before the state is made, because the list is built in the update.
     */
    const edited = (state, change, rowsFor) => {
      const before = state.doc.toString();
      const next = before.slice(0, change.from) + change.insert + before.slice(change.to);
      const rows = rowsFor ? rowsFor(cur(state), next) : cur(state);
      install(next, rows);
      // The engine's scan answer for the change, spliced onto the scan before
      // it, so the note list can keep the stretch the edit did not touch
      // (#238, #443): a small document has no incremental rescan of its own.
      installScanEdit(before, { from: change.from, to: change.to ?? change.from, insert: change.insert ?? "" }, next);
      return state.update({ changes: change }).state;
    };
    /** Rows moved across a plain insertion of prose (the mirror's carry). */
    const carried = (rows, at, insert, next) => {
      const delta = insert.length;
      const right = (p) => (p >= at ? p + delta : p);
      const left = (p) => (p > at ? p + delta : p);
      return rows.map((r) => ({
        ...bare(r),
        from: right(r.from),
        to: left(r.to),
        bodyFrom: left(r.bodyFrom),
        bodyTo: r.hasBody ? right(r.bodyTo) : left(r.bodyTo),
        deferred: r.deferred && {
          ...r.deferred,
          defFrom: r.deferred.defFrom < 0 ? -1 : right(r.deferred.defFrom),
          defTo: r.deferred.defTo < 0 ? -1 : left(r.deferred.defTo),
        },
      }));
    };
    /** `keys` letters typed one at a time from `at`, carried across each as the mirror does. */
    const typing = (start, at, keys) => {
      let state = start;
      const whole = wholeListCount();
      let made = 0;
      for (let i = 0; i < keys; i += 1) {
        const before = state;
        const from = at + i;
        state = edited(before, { from, to: from, insert: "x" }, (rows, next) => carried(rows, from, "x", next));
        made += madeAnew(before, state);
      }
      return { state, whole: wholeListCount() - whole, made: made / keys };
    };

    const ALL = { part: "notes" };
    install(SEFER_810, seferRows(SEFER_810));
    const notes = notesIn(SEFER_810);
    const note = notes[notes.length >> 1];
    /** The rows of `inside`'s text — the sefer with the twenty letters typed — installed again for a scenario that starts from it. */
    const restoreInside = () => {
      let rows = seferRows(SEFER_810);
      rows = carried(rows, note.from - 3, "x".repeat(10));
      rows = carried(rows, note.bodyFrom + 10 + 2, "x".repeat(10));
      install(inside.state.doc.toString(), rows);
      return rows;
    };
    clearScanCache();
    const start = notesBox(SEFER_810, ALL);
    const there = start.field(hiding).deco.size;
    ok("a box of the sefer's notes hides the text behind thousands of ranges", there > 3 * notes.length - 4, there);

    // Ten letters in the body's text, and ten inside a note the list shows.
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

    // A note more: the rows gain one, and every note after it shifts.
    {
      const rowsBefore = restoreInside();
      const lastBefore = Number(narrowedTo(inside.state).pieces.at(-1).label.split(" ").at(-1));
      const whole = wholeListCount();
      const at = note.from - 3;
      const insert = "#fnote[one more]";
      const addedRows = (rows) => [
        ...rows.filter((n) => n.to <= at).map(bare),
        { from: at, to: at + insert.length, bodyFrom: at + "#fnote[".length, bodyTo: at + insert.length - 1, hasBody: true, command: "fnote", depth: 0, series: "הערה", deferred: null },
        ...rows.filter((n) => n.from >= at).map((n) => carried([n], at, insert)[0]),
      ];
      const added = edited(inside.state, { from: at, to: at, insert }, addedRows);
      ok("a note typed in makes the list whole", wholeListCount() - whole > 0, wholeListCount() - whole);
      check("with a body more", narrowedTo(added).pieces.length, notes.length + 1);
      check("and is the list made from nothing", apart(added, ALL), null);
      const last = (state) => narrowedTo(state).pieces.at(-1).label.split(" ").at(-1);
      check("its last note is numbered one on", Number(last(added)), lastBefore + 1);
      const back = edited(added, { from: at, to: at + insert.length, insert: "" }, () => rowsBefore.map(bare));
      check("and taken out again, the list is the one before it", JSON.stringify(narrowedTo(back).pieces), JSON.stringify(narrowedTo(inside.state).pieces));
      check("made from nothing", apart(back, ALL), null);
      const more = typing(back, at, 3);
      check("and the next letters make no list whole again", more.whole, 0);
      check("nor a wrong one", apart(more.state, ALL), null);
    }

    // A note that is never closed runs to the end of the document, over every
    // note after it: the rows say so — one body from the opening bracket to
    // the end, and the notes after it inside that body. Closing it gives them
    // back.
    {
      restoreInside();
      const at = note.from - 3;
      const open = "#fnote[";
      const openedRows = (rows, next) => [
        ...rows.filter((n) => n.to <= at).map(bare),
        { from: at, to: next.length, bodyFrom: at + open.length, bodyTo: next.length, hasBody: true, command: "fnote", depth: 0, series: "הערה", deferred: null },
        ...rows.filter((n) => n.from >= at).map((n) => ({ ...bare(carried([n], at, open, "")[0]), depth: n.depth + 1 })),
      ];
      const opened = edited(inside.state, { from: at, to: at, insert: open }, openedRows);
      check("a note opened and not closed is the list made from nothing", apart(opened, ALL), null);
      const openedPieces = narrowedTo(opened).pieces.length;
      ok("which has lost the notes after it", openedPieces < notes.length, openedPieces);
      const typed = edited(opened, { from: at + open.length + 4, to: at + open.length + 4, insert: "x" }, (rows, next) => carried(rows, at + open.length + 4, "x", next));
      check("and so is a letter typed in it", apart(typed, ALL), null);
      const closeAt = at + open.length + 4;
      const closedRows = (rows, next) => [
        ...rows.filter((n) => n.to <= at).map(bare),
        { from: at, to: closeAt + 1, bodyFrom: at + open.length, bodyTo: closeAt, hasBody: true, command: "fnote", depth: 0, series: "הערה", deferred: null },
        ...rows.filter((n) => n.from >= at && n.from < next.length && n.to <= next.length).map(bare),
      ];
      const closed = edited(typed, { from: closeAt, to: closeAt, insert: "]" }, closedRows);
      check("and the note closed", apart(closed, ALL), null);
      ok("which has them back", narrowedTo(closed).pieces.length > openedPieces, narrowedTo(closed).pieces.length);
    }

    // A deferred note has its body somewhere else: a marker with no body yet,
    // then the body written at the end, then a letter in it.
    {
      restoreInside();
      const at = note.from - 3;
      const marker = '#note_named("d1") ';
      const namedRows = (rows, next) => [
        ...rows.filter((n) => n.to <= at).map(bare),
        { from: at, to: at + marker.trim().length, bodyFrom: at + marker.trim().length + 1, bodyTo: at + marker.trim().length + 1, hasBody: false, command: "fnote", depth: 0, series: "הערה", deferred: { name: "d1", defFrom: -1, defTo: -1 } },
        ...rows.filter((n) => n.from >= at).map((n) => bare(carried([n], at, marker, "")[0])),
      ];
      const named = edited(inside.state, { from: at, to: at, insert: marker }, namedRows);
      check("a marker with no body yet is the list made from nothing", apart(named, ALL), null);
      const def = '\n\n#note_body("d1")[put off]\n';
      const definedRows = (rows, next) => {
        const defFrom = next.length - def.length + 2;
        const bodyFrom = defFrom + '#note_body("d1")['.length;
        return rows.map((r) => (r.deferred?.name === "d1"
          ? { ...bare(r), bodyFrom, bodyTo: bodyFrom + "put off".length, hasBody: true, deferred: { name: "d1", defFrom, defTo: defFrom + '#note_body("d1")[put off]'.length } }
          : bare(r)));
      };
      const defined = edited(named, { from: named.doc.length, to: named.doc.length, insert: def }, definedRows);
      check("and so is its body, written at the end", apart(defined, ALL), null);
      check("which the list shows", narrowedTo(defined).pieces.at(-1).to, defined.doc.length - 2);
      const rewordAt = defined.doc.length - 3;
      const reworded = edited(defined, { from: rewordAt, to: rewordAt, insert: "x" }, (rows, next) => carried(rows, rewordAt, "x", next));
      check("and a letter typed in that body", apart(reworded, ALL), null);
      const beside = edited(reworded, { from: at - 1, to: at - 1, insert: "x" }, (rows, next) => carried(rows, at - 1, "x", next));
      check("and one typed beside its marker", apart(beside, ALL), null);
      const far = typing(beside, notes[10].bodyFrom + 2, 3);
      check("letters typed far from both make no list whole", far.whole, 0);
      check("and the list made from nothing, the body at the end moved with them", apart(far.state, ALL), null);
    }

    // An aligned list pads each header by its place in the list.
    {
      restoreInside();
      const pads = narrowedTo(inside.state).pieces.map((_, i) => i % 7);
      const whole = wholeListCount();
      const padded = inside.state.update({ effects: setAlignPads.of(pads) }).state;
      check("a list told its pads has every header made for it, and that is counted", wholeListCount() - whole, 1);
      check("it is the list made from nothing, padded", apart(padded, ALL), null);
      const typed = typing(padded, note.bodyFrom + 2, 3);
      check("letters typed under them make no list whole", typed.whole, 0);
      check("and keep every pad", apart(typed.state, ALL), null);
      const bothAt = note.bodyFrom + 2;
      const both = edited(typed.state, { from: bothAt, to: bothAt, insert: "x" }, (rows, next) => carried(rows, bothAt, "x", next));
      const repadded = both.update({ effects: setAlignPads.of(pads.map((pad) => pad + 1)) }).state;
      check("a letter and other pads at once, and every header has the new one", apart(repadded, ALL), null);
    }

    // Two notes side by side, and then one put inside the other: the rows say
    // the inner note is now depth 1 inside the outer one, whose body covers it,
    // so the list shows one body instead of two.
    {
      const text = "א#fnote[ראשונה] ב#fnote[שנייה] ג.";
      install(text, [inline(text, "#fnote[", "ראשונה", { command: "fnote" }), inline(text, "#fnote[", "שנייה", { command: "fnote" })]);
      const plain = notesBox(text, ALL);
      check("two notes, two bodies", narrowedTo(plain).pieces.length, 2);
      const nestedText = "א#fnote[ראשונה ב#fnote[שנייה] ג.] ד.";
      const nested = edited(plain, { from: 0, to: text.length, insert: nestedText }, () => [
        inline(nestedText, "#fnote[", "ראשונה ב#fnote[שנייה] ג.", { command: "fnote" }),
        inline(nestedText, "#fnote[", "שנייה", { command: "fnote", depth: 1 }),
      ]);
      check("a note put inside the one before it is one body", narrowedTo(nested).pieces.length, 1);
      check("in the list made from nothing", apart(nested, ALL), null);
    }

    // A note of one series made a note of another: the same notes, and the
    // labels follow the series the rows name.
    {
      const text = 'א#fnote[ראשונה] ב#fnote(channel: "sources")[שנייה] ג#fnote[שלישית] ד.';
      install(text, [
        inline(text, "#fnote[", "ראשונה", { command: "fnote" }),
        inline(text, "#fnote(", "שנייה", { command: "fnote", series: "sources" }),
        inline(text, "#fnote[", "שלישית", { command: "fnote" }),
      ]);
      const start = notesBox(text, ALL);
      check("each series counts from one", narrowedTo(start).pieces.map((p) => p.label), ["הערה 1", "sources 1", "הערה 2"]);
      const turnedText = text.replace('channel: "sources"', 'channel: "other"');
      const turned = edited(start, { from: 0, to: text.length, insert: turnedText }, () => [
        inline(turnedText, "#fnote[", "ראשונה", { command: "fnote" }),
        inline(turnedText, "#fnote(", "שנייה", { command: "fnote", series: "other" }),
        inline(turnedText, "#fnote[", "שלישית", { command: "fnote" }),
      ]);
      check("a note of another series says so", narrowedTo(turned).pieces.map((p) => p.label), ["הערה 1", "other 1", "הערה 2"]);
      check("which is the list made from nothing", apart(turned, ALL), null);
    }

    // A deferred note's body is at the end while its marker is in the prose: the
    // rows name the prose from the body's offsets, and a letter typed in either
    // place leaves the list the one made from nothing.
    {
      const text = 'א#fnote[ראשונה] ב#note_named("d1") ג\n\n#note_body("d1")[put off #fnote[inside it] there]\n';
      const def = '#note_body("d1")[put off #fnote[inside it] there]';
      const defFrom = text.indexOf(def);
      const bodyFrom = defFrom + '#note_body("d1")['.length;
      const bodyTo = bodyFrom + "put off #fnote[inside it] there".length;
      // The engine's order: each note in document order, and a note written
      // inside a deferred body directly beneath its marker.
      const rows = [
        { from: text.indexOf("#fnote[ראשונה]"), to: text.indexOf("ראשונה]") + "ראשונה]".length, bodyFrom: text.indexOf("ראשונה"), bodyTo: text.indexOf("ראשונה") + "ראשונה".length, hasBody: true, command: "fnote", depth: 0, series: "הערה", deferred: null },
        { from: text.indexOf('#note_named("d1")'), to: text.indexOf('#note_named("d1")') + '#note_named("d1")'.length, bodyFrom, bodyTo, hasBody: true, command: "fnote", depth: 0, series: "הערה", deferred: { name: "d1", defFrom, defTo: defFrom + def.length } },
        inline(text, "#fnote[", "inside it", { command: "fnote", depth: 1 }),
      ];
      install(text, rows);
      const start = notesBox(text, ALL);
      check("the note in the deferred body is listed beneath its marker", narrowedTo(start).pieces.map((p) => p.label), ["הערה 1", "הערה 2"]);
      let state = start;
      let wrong = null;
      for (const word of ["ראשונה", "put off", "inside it"]) {
        const at = state.doc.toString().indexOf(word);
        state = edited(state, { from: at, to: at, insert: "x" }, (r, next) => carried(r, at, "x", next));
        wrong ??= apart(state, ALL);
      }
      check("letters typed before the marker, after it, and in the body leave the list made from nothing", wrong, null);
    }

    // A list of one section's notes, and a list of the notes on the note the
    // body's caret is in: what they take is not a matter of the note alone.
    {
      const text = "#כותרת[Part 3]\n\n" + "Words #fnote[outer 3.1 #subnote[inner 3.1]] more.\n" + "#כותרת[Part 7]\n\n" + "Words #fnote[outer 7.1 #subnote[inner 7.1]] more.\n";
      install(text, [
        inline(text, "#fnote[", "outer 3.1 #subnote[inner 3.1]", { command: "fnote" }),
        inline(text, "#subnote[", "inner 3.1", { command: "subnote", depth: 1 }),
        inline(text, "#fnote[", "outer 7.1 #subnote[inner 7.1]", { command: "fnote" }),
        inline(text, "#subnote[", "inner 7.1", { command: "subnote", depth: 1 }),
      ]);
      const PART = { part: "notes", within: "Part 3" };
      clearScanCache();
      await settleHeadings(text);
      const part = notesBox(text, PART);
      check("a list of one section shows that section's notes", narrowedTo(part).pieces.length, 1);
      let state = part;
      let wrong = null;
      for (const word of ["outer 3.1", "inner 3.1", "outer 7.1"]) {
        const at = state.doc.toString().indexOf(word);
        state = edited(state, { from: at, to: at, insert: "x" }, (r, next) => carried(r, at, "x", next));
        wrong ??= apart(state, PART);
      }
      check("and after letters typed in it and around it, it is the list made from nothing", wrong, null);

      const UNDER = { part: "notes", under: "caret" };
      const at = text.indexOf("outer 7.1");
      // The edits above installed the index for the text they left (#443);
      // put the fixture's own rows back for the box made over the original.
      install(text, [
        inline(text, "#fnote[", "outer 3.1 #subnote[inner 3.1]", { command: "fnote" }),
        inline(text, "#subnote[", "inner 3.1", { command: "subnote", depth: 1 }),
        inline(text, "#fnote[", "outer 7.1 #subnote[inner 7.1]", { command: "fnote" }),
        inline(text, "#subnote[", "inner 7.1", { command: "subnote", depth: 1 }),
      ]);
      const under = notesBox(text, UNDER).update({ effects: setLeaderCaret.of(at + 2) }).state;
      check("a list under the caret's note shows the notes on it", narrowedTo(under).pieces.length, 1);
      state = under;
      wrong = null;
      for (const word of ["inner 7.1", "outer 7.1", "outer 3.1"]) {
        const pos = state.doc.toString().indexOf(word);
        state = edited(state, { from: pos, to: pos, insert: "x" }, (r, next) => carried(r, pos, "x", next));
        wrong ??= apart(state, UNDER);
      }
      check("and after letters typed in it, in its note and far away, it is the list made from nothing", wrong, null);
      check("still of one note", narrowedTo(state).pieces.length, 1);
    }

    // A body with nothing in it has ranges touching it on both sides.
    {
      const text = Array.from({ length: 40 }, (_, i) => `#fnote[] words ${i} and #fnote[kept ${i}] more #fnote[]`).join("\n");
      install(text, seferRows(text, "#fnote[", "fnote"));
      let state = notesBox(text, ALL);
      const spots = [(l) => l.from, (l) => l.from + l.text.indexOf("]") + 1, (l) => l.from + l.text.indexOf("words") + 2, (l) => l.to];
      for (const line of [0, 1, 20, 38, 39]) {
        for (const spot of spots) {
          const at = spot(state.doc.line(line + 1));
          state = edited(state, { from: at, to: at, insert: "x" }, (r, next) => carried(r, at, "x", next));
        }
      }
      check("every note of the document is still one", narrowedTo(state).pieces.length, 40 * 3);
      check("letters typed between empty notes, at both ends of the document and inside it, leave the list made from nothing", apart(state, ALL), null);
    }

    // Two lists over one document, as a window with two series has: each is
    // made from its own list before, not from the other's.
    {
      const text = Array.from({ length: 60 }, (_, i) => `Words ${i} #fnote[outer ${i} #subnote[inner ${i}] after] and more.`).join("\n");
      const rowList = [];
      for (let i = 0; i < 60; i++) {
        const outer = inline(text, "#fnote[", `outer ${i} #subnote[inner ${i}] after`, { command: "fnote" });
        const inner = inline(text, "#subnote[", `inner ${i}`, { command: "subnote", depth: 1 });
        rowList.push(outer, inner);
      }
      install(text, rowList);
      const ONES = { part: "notes", depth: 1 };
      const TWOS = { part: "notes", depth: 2 };
      clearScanCache();
      let ones = notesBox(text, ONES);
      let twos = notesBox(text, TWOS);
      check("a list of the notes and a list of the notes on them show as many", [narrowedTo(ones).pieces.length, narrowedTo(twos).pieces.length], [60, 60]);
      let whole = 0;
      let wrong = null;
      const at = text.indexOf("inner 30");
      for (let i = 0; i < 6; i += 1) {
        const before = wholeListCount();
        // The rows the edit leaves are installed once, then both boxes redraw.
        const curText = ones.doc.toString();
        const nextText = curText.slice(0, at + i) + "x" + curText.slice(at + i);
        install(nextText, carried(cur(ones), at + i, "x", nextText));
        installScanEdit(curText, { from: at + i, to: at + i, insert: "x" }, nextText);
        ones = ones.update({ changes: { from: at + i, insert: "x" } }).state;
        twos = twos.update({ changes: { from: at + i, insert: "x" } }).state;
        whole += wholeListCount() - before;
        wrong ??= apart(ones, ONES) ?? apart(twos, TWOS);
      }
      check("six letters typed into both, and neither list is made whole", whole, 0);
      check("nor wrong", wrong, null);
    }

    // A list that shows no notes yet, and then one.
    {
      const TWOS = { part: "notes", depth: 2 };
      install(SEFER_810, seferRows(SEFER_810));
      clearScanCache();
      const none = notesBox(SEFER_810, TWOS);
      ok("the sefer has no notes on notes", narrowedTo(none).empty === true);
      const typed = typing(none, note.bodyFrom + 2, 3);
      check("letters typed under a list of none make no list whole", typed.whole, 0);
      check("and it is the list made from nothing", apart(typed.state, TWOS), null);
      const at = note.bodyFrom + 2;
      const withOne = edited(typed.state, { from: at, to: at, insert: "#subnote[the first]" }, (rows, next) => [
        ...rows.map(bare),
        { from: at, to: at + "#subnote[the first]".length, bodyFrom: at + "#subnote[".length, bodyTo: at + "#subnote[the first]".length - 1, hasBody: true, command: "subnote", depth: 1, series: "הערה", deferred: null },
      ]);
      check("the first note on a note is shown", narrowedTo(withOne).pieces.length, 1);
      check("as a list made from nothing shows it", apart(withOne, TWOS), null);
    }
  }

  // ------------------------------------------------ one text for two boxes
  {
    const scope = { part: "notes" };
    const at = SEFER_810.indexOf("\n\n", SEFER_810.length >> 1) - 3;
    const keys = 6;
    /** Keystrokes in the body's box, each put into the list by `mirror`; the copies of the document they take. */
    install(SEFER_810, seferRows(SEFER_810));
    const typed = (mirror) => {
      clearScanCache();
      install(SEFER_810, seferRows(SEFER_810));
      let body = EditorState.create({ doc: SEFER_810, extensions: [narrowing, proseMode] });
      let list = notesBox(SEFER_810, scope);
      const m = meter();
      try {
        // The text as a plain string, tracked here so the metered loop never
        // flattens a CodeMirror document for the carry.
        let before = SEFER_810;
        for (let i = 0; i < keys; i += 1) {
          const next = before.slice(0, at + i) + "x" + before.slice(at + i);
          // The mirror's carry, before any box redraws (#238, #443): the rows
          // of the text on screen, until the engine's answer replaces them.
          if (!carryIndex(before, [{ from: at + i, to: at + i, insert: "x" }], next)) {
            install(next, inserted([...notesIn(before)], at + i, "x", next));
          }
          const tr = body.update({ changes: { from: at + i, insert: "x" } });
          body = tr.state;
          list = mirror(list, tr).state;
          before = next;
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
    install(text, seferRows(text));
    let state = notesBox(text, { part: "notes" });
    check("the box shows every note", narrowedTo(state).pieces.length, NOTES);
    const at = text.indexOf("עיין שם", text.length >> 1) + 3;
    let typed = 0;
    let before = text;
    const keystroke = quickest(() => {
      const from = at + typed;
      const next = before.slice(0, from) + "ב" + before.slice(from);
      // The mirror's carry, before the box redraws: the index on the new text.
      if (!carryIndex(before, [{ from, to: from, insert: "ב" }], next)) {
        install(next, inserted([...notesIn(before)], from, "ב", next));
      }
      state = state.update({ changes: { from, insert: "ב" } }).state;
      before = next;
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
    install(SEFER_810, seferRows(SEFER_810));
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
  headStub.restore();
}
