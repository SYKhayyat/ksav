// What the index of a document's notes costs a keystroke.
//
// Every window asks for it after every keystroke: the context strip asks which
// note the caret is in (`notes.ts::noteAt`), and so does every box that shows
// a list of notes. It was read off every call in the document each time, a
// span made for each of 4,860 notes in the sefer and the lot arranged: 1.0 to
// 1.2 ms of a keystroke at 634 KB in the built application, in each of the
// seven windows `tools/bench-keystroke.mjs` types in, and a fifth of what a
// keystroke costs in a box of raw text.
//
// An edit reaches one stretch of the text, and the incremental scan says
// which (`spans.ts::editBetween`); outside it the notes are the same notes.
// So the index after an edit is made from the index before it
// (`notes.ts::indexAfter`): the stretch's notes read off the scan again, the
// ones before it kept, the ones after it moved.
//
// Counted, since a count does not move with the machine: how many indexes
// were made from the whole document (`wholeIndexCount`) and how many notes
// were read off a scan (`notesIndexedCount`). A keystroke adds nothing to the
// first and a paragraph's notes to the second.
//
// The other half holds the answer still. The index made from the one before
// is held against the index made from nothing (`notesFromNothing`), note by
// note and field by field: after each of the edits it is kept through, after
// each it cannot be kept through, and after several hundred edits at random
// in documents of seven kinds, bracket soup among them.
//
// The index is not in the order of the file where a note is written in the
// far body of a deferred note: it is filed under the marker. It is kept
// through an edit there too, and a section below holds that.

import { check, notOk, ok } from "./harness.mjs";
import { atMost } from "./costs.mjs";
import { soup, stream } from "./soup.mjs";
import { noteAt, notesFromNothing, notesIn, notesIndexedCount, wholeIndexCount } from "../.tmp-test/notes.mjs";
import { clearScanCache, editBetween, scan } from "../.tmp-test/spans.mjs";

/** A sefer in English commands: sections of paragraphs, a note or two in each. */
function book(sections, { nested = false, series = false } = {}) {
  const out = [];
  for (let i = 0; i < sections; i += 1) {
    out.push(`#h1[Chapter ${i}]`, "");
    for (let p = 0; p < 6; p += 1) {
      const note =
        nested && p % 3 === 0
          ? `#fnote[see there at length, ${i}.${p} #subnote[and what is said on it]]`
          : series && p % 2
            ? `#fnote(channel: "sources")[the source, ${i}.${p}]`
            : `#fnote[see there at length, ${i}.${p}]`;
      out.push(`The words of the #bold[authorities] on this, paragraph ${p}, and what was written there.${note}`, "");
    }
    out.push("#list(", `  item[first ${i}],`, `  item[second ${i}],`, ")", "");
  }
  return out.join("\n");
}

/** The first note the two indexes disagree about, or null. */
function disagreement(got, want) {
  if (got.length !== want.length) return { notes: got.length, want: want.length };
  for (let i = 0; i < want.length; i += 1) {
    const g = JSON.stringify(got[i]);
    const w = JSON.stringify(want[i]);
    if (g !== w) return { at: i, got: g, want: w };
  }
  return null;
}

/** `text` with `insert` put in place of `[from, to)`. */
const edited = (text, from, insert, to = from) => text.slice(0, from) + insert + text.slice(to);

/**
 * One document typed into, a version at a time: each index asked for as the
 * application asks, and what it cost counted around the asking alone, since
 * the index made from nothing is an index made whole.
 */
function desk(start) {
  clearScanCache();
  let text = start;
  notesIn(text);
  const d = {
    get text() {
      return text;
    },
    /** The index of the document as it stands. */
    index: () => notesIn(text),
    /** Type, and say what the new index cost and whether it is right. */
    type(from, insert, to = from) {
      text = edited(text, from, insert, to);
      const whole = wholeIndexCount();
      const read = notesIndexedCount();
      const index = notesIn(text);
      const cost = { whole: wholeIndexCount() - whole, read: notesIndexedCount() - read };
      return { ...cost, index, wrong: disagreement(index, notesFromNothing(text)) };
    },
  };
  return d;
}

// ------------------------------------------------------------------ at random

const WHOLE = [
  "word ", "a few more words ", "#fnote[a new note]", " #fnote[one #subnote[on another]] ", "#bold[strong]",
  "#endnote[at the end]", "\n\nA paragraph of its own.#fnote[with a note]\n\n", "#list(item[a], item[b])",
  '#note_named("r1") ', '\n#note_body("r1")[a far body]\n', '#fnote(channel: "sources")[elsewhere]',
  '\n#note_body("r2")[a far body #fnote[with a note in it]]\n', '#note_named("r2") ',
  '\n#note_body("r3")[one that holds #note_named("r1") and #fnote[a note]]\n',
];
const HALVES = ["#fnote[", "]", "[", "(", ")", '"', "#subnote[", "\n", "// said aside\n", "/* ", " */"];

/** An edit at random: something typed, something taken out, something broken. */
function edit(text, next) {
  const pick = (n) => Math.floor(next() * n);
  const anywhere = () => pick(text.length + 1);
  const lineStart = () => {
    const at = text.lastIndexOf("\n", anywhere());
    return at < 0 ? 0 : at + 1;
  };
  const kind = pick(10);
  if (kind <= 2) return { from: anywhere(), insert: WHOLE[pick(WHOLE.length)] };
  if (kind === 3) return { from: lineStart(), insert: WHOLE[pick(WHOLE.length)] };
  if (kind === 4) {
    // A whole call, taken out or typed over.
    const roots = scan(text).roots;
    if (roots.length) {
      const n = roots[pick(roots.length)];
      return { from: n.from, to: n.to, insert: pick(2) ? "" : WHOLE[pick(WHOLE.length)] };
    }
  }
  if (kind === 5) {
    // A line break taken out, so two lines join; or a whole line.
    const from = lineStart();
    const end = text.indexOf("\n", from);
    if (end < 0) return { from, to: text.length, insert: "" };
    return pick(2) ? { from: end, to: end + 1, insert: "" } : { from, to: end + 1, insert: "" };
  }
  if (kind === 6) return { from: pick(3) === 0 ? 0 : text.length, insert: WHOLE[pick(WHOLE.length)] };
  if (kind === 7) return { from: anywhere(), insert: HALVES[pick(HALVES.length)] };
  // A few characters, wherever they are.
  const from = anywhere();
  return { from, to: Math.min(text.length, from + pick(4)), insert: pick(2) ? "x" : "" };
}

/** Edit one document at random and hold every index against the one made from nothing. */
function chain(start, seed, steps) {
  const next = stream(seed);
  const d = desk(start);
  const tally = { wrong: null, kept: 0, steps: 0 };
  for (let i = 0; i < steps; i += 1) {
    const before = d.text;
    const was = scan(before);
    const e = edit(before, next);
    const said = d.type(e.from, e.insert, e.to ?? e.from);
    tally.steps += 1;
    if (said.whole === 0) tally.kept += 1;
    if (said.wrong && !tally.wrong) tally.wrong = { seed, step: i, edit: e, ...said.wrong };
    // An edit the scan could not take as an edit broke a bracket. The document
    // is put back as it was, so the next edits are of one that can be edited.
    if (!editBetween(was, scan(d.text))) {
      const back = d.type(0, before, d.text.length);
      if (back.wrong && !tally.wrong) tally.wrong = { seed, step: i, edit: "put back", ...back.wrong };
    }
  }
  return tally;
}

export function run() {
  // ------------------------------------------------ what a keystroke costs
  {
    const text = book(140);
    ok("the book is long enough to be scanned incrementally", text.length >= 16_384, text.length);
    const d = desk(text);
    const notes = d.index().length;
    check("the book has a note a paragraph", notes, 140 * 6);
    const mid = text.indexOf("The words", text.length >> 1);

    const before = d.index();
    const typed = d.type(mid + 4, "x");
    check("a letter typed in the body makes no index from the whole document", typed.whole, 0);
    atMost("and reads the notes of its paragraph off the scan, not the book's", typed.read, 2, "notes");
    check("the index is the index made from nothing", typed.wrong, null);
    check("with as many notes as before", typed.index.length, notes);

    // What is kept is kept as it is, and what is after the edit is moved.
    const at = typed.index.findIndex((n) => n.from > mid);
    ok("the paragraph's note is somewhere in the middle of the index", at > 100 && at < notes - 100, at);
    ok("a note before the edit is the note it was", typed.index[at - 1] === before[at - 1]);
    ok("the first note is the note it was", typed.index[0] === before[0]);
    check("a note after the edit stands a character further on", typed.index[at + 1].from, before[at + 1].from + 1);
    check("and so does its body", [typed.index[at + 1].bodyFrom, typed.index[at + 1].bodyTo], [before[at + 1].bodyFrom + 1, before[at + 1].bodyTo + 1]);
    check("and it says the words it said", typed.index[at + 1].text, before[at + 1].text);
    ok("the index is frozen, as the one made whole is", Object.isFrozen(typed.index));

    // A letter typed over a letter moves nothing, so nothing after it is made again.
    const held = d.index();
    const over = d.type(mid + 4, "y", mid + 5);
    check("a letter typed over another makes no index whole", [over.whole, over.wrong], [0, null]);
    ok("and the notes after it are the notes they were", over.index[at + 1] === held[at + 1] && over.index[notes - 1] === held[notes - 1]);

    // In a note: the note is read again, and says what was typed.
    const inNote = d.index()[at].bodyFrom + 3;
    const noted = d.type(inNote, "z");
    check("a letter typed in a note makes no index whole", [noted.whole, noted.wrong], [0, null]);
    atMost("and reads its paragraph's notes", noted.read, 2, "notes");
    ok("the note says the letter", noted.index[at].text.includes("z"), noted.index[at].text);
    check("and the caret in it is in it", noteAt(d.text, inNote + 1)?.from, noted.index[at].from);

    // Notes come and go without the document being indexed: nothing here is numbered.
    const added = d.type(mid, "#fnote[a new one #subnote[and one on it]] ");
    check("a note typed with a note on it makes no index whole", [added.whole, added.wrong], [0, null]);
    check("two notes more", added.index.length, notes + 2);
    check("the one on the other a step deeper", [added.index[at].depth, added.index[at + 1].depth], [0, 1]);
    atMost("and reads the paragraph's four notes", added.read, 4, "notes");
    const gone = d.type(added.index[at].from, "", added.index[at].to);
    check("a note taken out makes no index whole", [gone.whole, gone.wrong], [0, null]);
    check("two notes fewer", gone.index.length, notes);
    const deep = d.type(mid, "#fnote[one #subnote[on it #subnote[and one on that]]] ");
    check("three notes, each in the last, are each a step deeper", [deep.whole, deep.wrong, deep.index.slice(at, at + 3).map((n) => n.depth)], [0, null, [0, 1, 2]]);
    d.type(deep.index[at].from, "", deep.index[at].to);

    // A note left open runs to the end of the document, and so does the stretch.
    const open = d.type(mid, "#fnote[");
    check("a note left open is indexed as the whole document is", open.wrong, null);
    const closed = d.type(mid + 7, "]");
    check("and closed again", closed.wrong, null);

    // Many keystrokes, one after another: none makes an index whole.
    let whole = 0;
    let read = 0;
    let wrong = null;
    for (let i = 0; i < 40; i += 1) {
      const said = d.type(mid + 4 + i, "k");
      whole += said.whole;
      read += said.read;
      wrong ??= said.wrong;
    }
    check("forty letters typed make no index whole", [whole, wrong], [0, null]);
    atMost("and read their paragraph's notes forty times", read, 80, "notes");

    // Whoever asks about some other text between two keystrokes does not send
    // the next one back to the whole document.
    notesIn("a title #fnote[with a note]");
    notesIn("another");
    const after = d.type(mid, "q");
    check("another text indexed between two keystrokes leaves the next its index", [after.whole, after.wrong], [0, null]);
  }

  // ------------------------------------------------ deferred notes, in place
  //
  // A marker in the prose and its body at the end of the file: two ends, and
  // an edit between them moves one.
  {
    const body = book(60);
    const cut = body.indexOf("The words", body.length >> 2);
    const text = `${edited(body, cut, 'A marker #note_named("d1") here. ')}\n\n#note_body("d1")[the far body]\n`;
    const d = desk(text);
    const was = d.index().find((n) => n.deferred);
    ok("the deferred note has its body", was?.hasBody && was.text === "the far body", was);
    const mid = text.indexOf("The words", text.length >> 1);
    const typed = d.type(mid + 4, "xx");
    check("a letter typed between a marker and its far body makes no index whole", [typed.whole, typed.wrong], [0, null]);
    const now = typed.index.find((n) => n.deferred);
    check("the marker stands where it stood", [now.from, now.to], [was.from, was.to]);
    check("and its body two characters on", [now.bodyFrom, now.deferred.defFrom, now.deferred.defTo], [was.bodyFrom + 2, was.deferred.defFrom + 2, was.deferred.defTo + 2]);
    const again = d.type(mid + 4, "y");
    check("and again, from an index that was itself made from one", [again.whole, again.wrong], [0, null]);
    // The marker after one edit and before the next: the index made from an
    // index still knows which of its notes have a far end.
    const above = d.type(text.indexOf("The words") + 4, "u");
    check("a letter typed above the marker makes no index whole", [above.whole, above.wrong], [0, null]);
    const below = d.type(mid + 4, "t");
    check("and one typed below it after that moves the far body still", [below.whole, below.wrong], [0, null]);

    // The body before its marker: the marker moves and the body stays.
    const early = d.type(0, '#note_body("d2")[written first]\n\n');
    check("a body typed at the top is indexed as the whole document is", early.wrong, null);
    const tailEnd = d.text.lastIndexOf("The words");
    const named = d.type(tailEnd, 'see #note_named("d2") ');
    check("and so is its marker, typed far below", named.wrong, null);
    const far = named.index.find((n) => n.deferred?.name === "d2");
    ok("the note's body stands before its marker", far.hasBody && far.bodyFrom < far.from, far);
    const between = d.type(d.text.indexOf("The words", d.text.length >> 1) + 4, "zz");
    check("a letter typed between that body and its marker makes no index whole", [between.whole, between.wrong], [0, null]);
    const moved = between.index.find((n) => n.deferred?.name === "d2");
    check("the marker two characters on, the body where it was", [moved.from, moved.bodyFrom, moved.deferred.defFrom], [far.from + 2, far.bodyFrom, far.deferred.defFrom]);

    // Typed below both of its ends, a deferred note is the note it was.
    const held = d.index().find((n) => n.deferred?.name === "d2");
    const under = d.type(d.text.lastIndexOf("item[second") + 6, "s");
    check("a letter typed below a marker and its body makes no index whole", [under.whole, under.wrong], [0, null]);
    ok("and the note is the one it was, not one made again", under.index.find((n) => n.deferred?.name === "d2") === held);

    // A deferred call in the stretch: its other half is somewhere else.
    const marker = d.text.indexOf('#note_named("d1")');
    const beside = d.type(marker - 3, "w");
    check("a letter typed in a marker's paragraph indexes the document", [beside.whole, beside.wrong], [1, null]);
    const renamed = d.type(marker + 1 + 14, "9");
    check("a marker named for no body has none, and the index says so", renamed.wrong, null);
    notOk("the renamed marker has no body", renamed.index.find((n) => n.deferred?.name === "d91")?.hasBody ?? true);
    const inBody = d.type(d.text.lastIndexOf("the far body") + 3, "v");
    check("a letter typed in a far body indexes the document", [inBody.whole, inBody.wrong], [1, null]);
    const dropped = d.type(d.text.indexOf("A marker"), "", d.text.indexOf(" here. ") + 7);
    check("a marker taken out indexes the document", [dropped.whole, dropped.wrong], [1, null]);
  }

  // A far body taken out: the marker is nowhere near the edit, and has lost
  // its prose.
  {
    const body = book(60);
    const cut = body.indexOf("The words", body.length >> 2);
    const d = desk(`${edited(body, cut, 'A marker #note_named("d1") here. ')}\n\n#note_body("d1")[the far body]\n\nA last paragraph.\n`);
    const at = d.text.lastIndexOf('#note_body("d1")');
    const bodiless = d.type(at, "", d.text.indexOf("]", at) + 1);
    check("a far body taken out indexes the document", [bodiless.whole, bodiless.wrong], [1, null]);
    check("and leaves its marker without one", bodiless.index.find((n) => n.deferred)?.hasBody, false);
  }

  // ------------------------------------------------ a note in a far body
  //
  // It is filed under the marker, wherever the body is, so the index is not
  // in the order of the file. It is kept through an edit all the same: the
  // stretch's notes are found by the notes of depth 0, which are in order.
  {
    const body = book(60);
    const cut = body.indexOf("The words", body.length >> 2);
    const text = `${edited(body, cut, 'A marker #note_named("d1") here. ')}\n\n#note_body("d1")[the far body #fnote[and a note in it #subnote[with one on it]]]\n`;
    const d = desk(text);
    const at = d.index().findIndex((n) => n.deferred);
    check("the notes in the far body are filed under its marker", d.index().slice(at + 1, at + 3).map((n) => [n.text.slice(0, 13), n.depth]), [["and a note in", 1], ["with one on i", 2]]);
    ok("so the index is not in the order of the file", d.index()[at + 2].from > d.index()[at + 3].from);
    const mid = d.text.indexOf("The words", d.text.length >> 1);
    const held = d.index();
    const insert = "#fnote[typed between] ";
    const typed = d.type(mid, insert);
    check("a note typed between the marker and the body makes no index whole", [typed.whole, typed.wrong], [0, null]);
    atMost("and reads its paragraph's notes, not the book's", typed.read, 3, "notes");
    check("the far body's notes are still filed under the marker, not after the note typed", typed.index.slice(at + 1, at + 3).map((n) => n.depth), [1, 2]);
    check("and stand as far on as was typed", typed.index.slice(at, at + 3).map((n) => [n.from, n.bodyFrom]), [
      [held[at].from, held[at].bodyFrom + insert.length],
      [held[at + 1].from + insert.length, held[at + 1].bodyFrom + insert.length],
      [held[at + 2].from + insert.length, held[at + 2].bodyFrom + insert.length],
    ]);
    ok("a note before the marker is the note it was", typed.index[at - 1] === held[at - 1]);
    const here = typed.index.findIndex((n) => n.text === "typed between");
    ok("the note typed is filed where it was typed, far after them", here > at + 20, here);
    const letter = d.type(mid + 30, "x");
    check("a letter after it makes no index whole", [letter.whole, letter.wrong], [0, null]);
    atMost("and reads its paragraph's notes", letter.read, 3, "notes");

    // Typed over, nothing moves: what the far body holds is what it was.
    const still = d.index();
    const over = d.type(mid + 30, "y", mid + 31);
    check("a letter typed over another makes no index whole", [over.whole, over.wrong], [0, null]);
    ok("and the notes in the far body are the notes they were", over.index[at + 1] === still[at + 1] && over.index[at + 2] === still[at + 2]);

    // Above the marker everything moves, the marker with its body.
    const above = d.type(d.text.indexOf("The words") + 4, "u");
    check("a letter typed above the marker makes no index whole", [above.whole, above.wrong], [0, null]);
    check("the marker and the notes in its body a character on", above.index.slice(at, at + 3).map((n) => n.from), still.slice(at, at + 3).map((n) => n.from + 1));

    // Below the marker and above the body, many times over.
    let whole = 0;
    let read = 0;
    let wrong = null;
    for (let i = 0; i < 40; i += 1) {
      const said = d.type(mid + 34 + i, "k");
      whole += said.whole;
      read += said.read;
      wrong ??= said.wrong;
    }
    check("forty letters typed make no index whole", [whole, wrong], [0, null]);
    atMost("and read their paragraph's notes forty times", read, 120, "notes");

    // The body itself is a deferred call in the stretch, as before.
    const inBody = d.type(d.text.lastIndexOf("the far body") + 3, "v");
    check("a letter typed in the far body indexes the document", [inBody.whole, inBody.wrong], [1, null]);
    const after = d.type(mid + 4, "w");
    check("and the next one elsewhere is made from that index", [after.whole, after.wrong], [0, null]);
  }

  // The body before its marker: the notes in it stand after the stretch in
  // the index and before it in the file, and do not move.
  {
    const body = book(60);
    const text = `#note_body("e1")[written first #fnote[and a note in it]]\n\n${edited(body, body.lastIndexOf("The words"), 'see #note_named("e1") ')}`;
    const d = desk(text);
    const held = d.index();
    const at = held.findIndex((n) => n.deferred);
    ok("the note in the body is filed under the marker, far below where it is written", at > 300 && held[at + 1].from < held[0].from, at);
    const typed = d.type(d.text.indexOf("The words", d.text.length >> 1) + 4, "zz");
    check("a letter typed between that body and its marker makes no index whole", [typed.whole, typed.wrong], [0, null]);
    check("the marker two characters on, its body where it was", [typed.index[at].from, typed.index[at].bodyFrom], [held[at].from + 2, held[at].bodyFrom]);
    ok("and the note in the body is the note it was", typed.index[at + 1] === held[at + 1]);
  }

  // A far body that holds the marker of another: everything under the first
  // marker is filed there, two bodies deep.
  {
    const body = book(60);
    const cut = body.indexOf("The words", body.length >> 2);
    const text =
      `${edited(body, cut, 'A marker #note_named("f1") here. ')}\n\n` +
      '#note_body("f1")[first #note_named("f2") #fnote[beside it]]\n\n#note_body("f2")[second #fnote[deep in it]]\n';
    const d = desk(text);
    const held = d.index();
    const at = held.findIndex((n) => n.deferred);
    check("filed under the first marker: the second, what its body holds, and the note beside it", held.slice(at, at + 4).map((n) => [n.text.slice(0, 6), n.depth]), [["first ", 0], ["second", 1], ["deep i", 2], ["beside", 1]]);
    const typed = d.type(d.text.indexOf("The words", d.text.length >> 1) + 4, "xyz");
    check("a letter typed below the first marker makes no index whole", [typed.whole, typed.wrong], [0, null]);
    check("all that is filed under it three characters on, the marker itself where it was", typed.index.slice(at, at + 4).map((n) => n.from), [held[at].from, held[at + 1].from + 3, held[at + 2].from + 3, held[at + 3].from + 3]);
    check("each with its body", typed.index.slice(at, at + 4).map((n) => n.bodyFrom), held.slice(at, at + 4).map((n) => n.bodyFrom + 3));
  }

  // Two far bodies, each holding the other's marker: a ring the walk never
  // reaches. Its notes are put at the end of the index, in no order with the
  // rest, and the search for the stretch stops short of them.
  {
    const body = book(60);
    const ring =
      '#note_body("g1")[one #note_named("g2") #fnote[in one]]\n\n#note_body("g2")[two #note_named("g1") #fnote[in two]]';
    const d = desk(`${body}\n\n${ring}\n\nA last paragraph.#fnote[the last note]\n\nAnd one after it.#fnote[and its note]\n`);
    const held = d.index();
    const notes = held.length;
    check("the ring's four notes are the last of the index, after notes written below them", held.slice(notes - 6).map((n) => n.text.slice(0, 7)), ["the las", "and its", "two #no", "in one", "one #no", "in two"]);
    const typed = d.type(d.text.indexOf("The words", d.text.length >> 1) + 4, "ab");
    check("a letter typed above a ring makes no index whole", [typed.whole, typed.wrong], [0, null]);
    check("and moves its notes", typed.index.slice(notes - 4).map((n) => n.from), held.slice(notes - 4).map((n) => n.from + 2));
    const kept = d.index();
    const below = d.type(d.text.indexOf("A last paragraph") + 3, "c");
    check("a letter typed below a ring makes no index whole", [below.whole, below.wrong], [0, null]);
    ok("and its notes are the notes they were", below.index.slice(notes - 4).every((n, i) => n === kept[notes - 4 + i]));
    const added = d.type(d.text.indexOf("And one after it"), "#fnote[one more] ");
    check("a note typed below a ring is filed before it", [added.whole, added.wrong, added.index[notes - 5].text], [0, null, "one more"]);
    const gone = d.type(d.text.indexOf("#fnote[the last note]"), "", d.text.indexOf("#fnote[the last note]") + 21);
    check("and a note taken out there leaves the ring where it was", [gone.whole, gone.wrong, gone.index.length], [0, null, notes]);
  }

  // ------------------------------------------------ the answer, held still
  const next = stream(11);
  const deferred = Array.from(
    { length: 220 },
    (_, i) =>
      `Paragraph ${i} #fnote[note ${i} #subnote[on it]] and #endnote[end ${i}] // aside\n` +
      (i % 9 === 0 ? `/* blocked\nmore */ and #bold[strong] words\n` : "") +
      (i % 40 === 7 ? `A marker #note_named("n${i}") here.\n\n#note_body("n${i}")[body ${i}]\n` : ""),
  ).join("\n");
  const docs = {
    "a book": book(40),
    "notes on notes and two series": book(40, { nested: true, series: true }),
    "deferred notes": deferred,
    "a note in a far body": deferred.replace("[body 47]", "[body 47 #fnote[and a note in it]]"),
    "notes in every far body": deferred.replace(/\[body (\d+)\]/g, "[body $1 #fnote[and a note in it #subnote[with one on it]]]"),
    "a far body above its marker, and a ring":
      '#note_body("n127")[written first #fnote[and a note in it]]\n\n' +
      deferred.replace("[body 47]", '[body 47 #note_named("n87") #fnote[beside]]').replace("[body 87]", '[body 87 #note_named("n47") #fnote[in the ring]]'),
    "bracket soup": Array.from({ length: 60 }, () => soup(next, 60)).join("\n\n"),
  };
  for (const [name, doc] of Object.entries(docs)) {
    ok(`${name}: big enough to be scanned incrementally`, doc.length >= 16_384, doc.length);
    let wrong = null;
    let kept = 0;
    let steps = 0;
    for (let seed = 1; seed <= 4; seed += 1) {
      const tally = chain(doc, seed * 7919 + name.length, 120);
      wrong ??= tally.wrong;
      kept += tally.kept;
      steps += tally.steps;
    }
    check(`${name}: every index after an edit is the index made from nothing`, wrong, null);
    // Soup is mostly brackets left open, and is held to the answer alone.
    // Where there are far bodies, a bracket left open anywhere before them
    // takes the stretch down to them for as long as it stays open.
    const share = name === "bracket soup" ? 0 : /far|deferred/.test(name) ? 5 : 3;
    if (share) ok(`${name}: and a good part of them were made from the index before`, kept * share > steps, `${kept} of ${steps}`);
  }
}
