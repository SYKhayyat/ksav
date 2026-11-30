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

import { check, ok } from "./harness.mjs";
import { atMost, counting, quickest, withinScans } from "./costs.mjs";
import { soup, stream } from "./soup.mjs";
import { EditorState } from "@codemirror/state";
import { proseMode, writerFacet } from "../.tmp-test/ksav-lang.mjs";
import { narrowedTo, narrowing, noteSpan, notesSpan, setNarrow, showsWithin, spanAt } from "../.tmp-test/narrowing.mjs";
import { notesIn } from "../.tmp-test/notes.mjs";
import { scanFromScratch } from "../.tmp-test/spans.mjs";
import { SEFER_810 } from "../tools/seferfixture.mjs";

/** The definition, the long way: every body the box shows, asked in turn. */
function shownTheLongWay(span, from, to) {
  const shown = span?.kind ? (span.pieces ?? [span]) : [];
  return shown.some((p) => p.from >= from && p.to <= to);
}

/** The first stretch of `text` the two ways disagree about, or null. */
function disagreement(span, text, everyStretch) {
  const differs = (from, to) => (showsWithin(span, from, to) !== shownTheLongWay(span, from, to) ? { from, to } : null);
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

/** A box of notes over `doc`, in the writer's drawing, as the window makes one. */
function notesBox(doc, scope) {
  return EditorState.create({ doc, extensions: [writerFacet.of(true), narrowing, proseMode] }).update({
    effects: setNarrow.of({ notes: scope }),
  }).state;
}

export function run() {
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
      }
    }
    ok("the soup has lists of several notes in it", several > 300 && bodies > 1500, `${bodies} bodies in ${lists} lists, ${several} of them of several`);
    check("the bodies of a list stand in file order and apart", outOfOrder, null);
    check("a body inside a stretch is found the short way wherever the walk finds one", wrong, null);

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
