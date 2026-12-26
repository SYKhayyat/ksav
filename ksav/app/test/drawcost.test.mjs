// What the writer's drawing costs a keystroke.
//
// The writer's box draws the document as the page: notes as numbered chips,
// lists with their bullets, tables as grids, markup hidden. It drew all of it
// again for every edit — every call in the document, three masks the length of
// the text, thirty thousand decorations at 634 KB — and a document opens with
// a box of notes beside its body, each with a drawing of its own, so it did so
// twice: 6.8 ms of an 18 ms keystroke in the built application, beyond the
// scan.
//
// The scan already knows better. After an edit it is the scan before it with
// one stretch scanned again (`spans.ts::editBetween`), so the drawing is the
// drawing before it with that stretch drawn again and the rest kept, moved
// (`ksav-lang.ts::redrawn`).
//
// Counted: the decorations of a drawing that were not in the drawing before
// it. A decoration kept is the same object moved, so the ones made for a
// keystroke can be told apart, and in a sefer they are a paragraph's worth — in
// the body's box and in the notes'.
//
// The other half holds the answer still, and it is most of this file: boxes of
// every kind are edited at random, each edit drawn from the last one's
// drawing, and every drawing is held against the document drawn from nothing —
// decoration by decoration, and the count of notes it keeps for the next one.
// Edits that add a note, take one out, break a bracket or touch a deferred
// note cannot be drawn from the last drawing; they are in the mix, and the
// tally says how many of the rest were.
//
// A chip now outlives the version of the document it was made in, so what it
// holds is fenced too: its words are the engine's answer for its own markup
// (#373), asked through the shared cache and never made by a function the chip
// owns, and asking for them leaves the scan's memo alone.

import { check, ok } from "./harness.mjs";
import { atMost, meter } from "./costs.mjs";
import { EditorState } from "@codemirror/state";
import { FootnoteWidget, proseMode, wholeDrawCount } from "../.tmp-test/ksav-lang.mjs";
import { hiding, leaderCaret, narrowAnchor, narrowedTo, narrowing, notesSpanFromNothing, setLeaderCaret, setNarrow, spanAt, wholeListCount } from "../.tmp-test/narrowing.mjs";
import { carryIndex, notesIn } from "../.tmp-test/notes.mjs";
import { install } from "./noterows.mjs";
import { stubEdits, settledEdits } from "./fakeedits.mjs";
import { wordsOf } from "../.tmp-test/words.mjs";
import { settled, stubWords } from "./fakewords.mjs";
import { clearScanCache, editBetween, scan, scanMissCount } from "../.tmp-test/spans.mjs";
import { SEFER_810, list, sefer, table } from "../tools/seferfixture.mjs";

const WRITER = [narrowing, proseMode];

/**
 * How many decorations of `after` were made for it, and not kept from
 * `before`. The one decoration that hides markup is shared by every drawing
 * and is never counted; a mark, a chip, a bullet or a grid is made each time
 * it is drawn.
 */
function madeAnew(before, after) {
  const kept = new Set();
  for (const it = before.field(proseMode).deco.iter(); it.value; it.next()) kept.add(it.value);
  let made = 0;
  for (const it = after.field(proseMode).deco.iter(); it.value; it.next()) if (!kept.has(it.value)) made += 1;
  return made;
}

/** A drawing as plain data: where each decoration is and what it shows. */
function drawingOf(state) {
  const out = [];
  for (const it = state.field(proseMode).deco.iter(); it.value; it.next()) {
    const { widget, block } = it.value.spec;
    const shows = widget
      ? [widget.constructor.name, widget.label, widget.source, widget.text, widget.cls, widget.html]
      : [it.value.spec.class ?? "hidden"];
    out.push([it.from, it.to, block === true, ...shows]);
  }
  // Two decorations at one place stand in the order they were added, which is
  // not part of what is drawn.
  return out.map((r) => JSON.stringify(r)).sort();
}

/** The notes a drawing counted, series by series. */
function countedIn(state) {
  const counted = state.field(proseMode).basis.counted;
  return JSON.stringify(Object.keys(counted).sort().map((k) => [k, counted[k]]));
}

/** The same document in the same box, drawn from nothing. */
function drawnWhole(state) {
  const fresh = EditorState.create({ doc: state.doc, extensions: WRITER });
  const at = state.field(narrowAnchor);
  if (at === null) return fresh;
  return fresh.update({ effects: [setLeaderCaret.of(state.field(leaderCaret)), setNarrow.of(at)] }).state;
}

/** The first thing two drawings disagree about, or null. */
function disagreement(got, want) {
  const a = drawingOf(got);
  const b = drawingOf(want);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) return { at: i, got: a[i] ?? null, want: b[i] ?? null };
  }
  const counted = [countedIn(got), countedIn(want)];
  return counted[0] === counted[1] ? null : { counted };
}

/** What a box hides as plain data: where each range is, and the header it shows. */
function hidingOf(state) {
  const out = [];
  for (const it = state.field(hiding).deco.iter(); it.value; it.next()) {
    const { widget, block } = it.value.spec;
    out.push(JSON.stringify([it.from, it.to, block === true, it.value.startSide, widget ? [widget.constructor.name, widget.label, widget.pad, widget.key] : null]));
  }
  return out;
}

/**
 * The first thing a list of notes and the same list made from nothing
 * disagree about, or null: its bodies, then what it hides between them.
 */
function listDisagreement(state) {
  const at = state.field(narrowAnchor);
  if (at === null || typeof at !== "object" || !("notes" in at)) return null;
  const got = JSON.stringify(narrowedTo(state));
  const want = JSON.stringify(notesSpanFromNothing(state.doc.toString(), at.notes, state.field(leaderCaret)));
  if (got !== want) return { list: { got: got.slice(0, 400), want: want.slice(0, 400) } };
  const a = hidingOf(state);
  const b = hidingOf(drawnWhole(state));
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) return { hidden: i, got: a[i] ?? null, want: b[i] ?? null };
  }
  return null;
}

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s >>> 8;
  };
}

/** What is typed and pasted: whole things, so a document mostly stays balanced. */
const WHOLE = [
  "א", "ב", "מילה ", " ", "\n", "\n\n",
  "#הדגשה[מודגש]", "#גמרא[ברכות][ב.]", "#הערה[עיין שם]", "#הערה[חיצונית #הערה[פנימית] עוד]",
  "#מדור_א[במדור]", "#הערתסיום[בסוף]", "#מעבר_עמוד", "#קו_מפריד\n",
  " // הערה לעצמי\n", "/* חסום\nעוד */", "\n#כותרת2[סימן חדש]\n", "רש\"י ",
  `\n${table(2)}\n`, `\n${list(2)}\n`, "\n#רשימה(\n  פריט[א #הערה[ברשימה]],\n)\n",
  '#הערה_בשם("ד1")', '\n#גוף_הערה("ד1")[גוף נדחה]\n',
];
/** What breaks a document, and what mends it. */
const HALVES = ["#הערה[", "]", "#רשימה(", ")", "[", "/*", "*/"];

/** One edit of `state`, as changes. */
function edit(state, next) {
  const text = state.doc.toString();
  const s = scan(text);
  const kind = next() % 10;
  const anywhere = () => next() % (text.length + 1);
  const lineStart = () => state.doc.line(1 + (next() % state.doc.lines)).from;
  const piece = () => WHOLE[next() % WHOLE.length];
  if (kind <= 2) return { from: anywhere(), insert: piece() };
  if (kind === 3) return { from: lineStart(), insert: piece() };
  if (kind === 4 && s.roots.length) {
    // A whole call, taken out or typed over.
    const n = s.roots[next() % s.roots.length];
    return { from: n.from, to: n.to, insert: next() % 2 ? "" : piece() };
  }
  if (kind === 5) {
    // A line break taken out, so two lines join; or a whole line.
    const line = state.doc.line(1 + (next() % state.doc.lines));
    if (next() % 2 && line.to < text.length) return { from: line.to, to: line.to + 1 };
    return { from: line.from, to: Math.min(text.length, line.to + 1) };
  }
  if (kind === 6) return { from: next() % 3 === 0 ? 0 : text.length, insert: piece() };
  if (kind === 7) return { from: anywhere(), insert: HALVES[next() % HALVES.length] };
  // A few characters, wherever they are.
  const from = anywhere();
  return { from, to: Math.min(text.length, from + (next() % 4)), insert: next() % 2 ? "א" : "" };
}

/**
 * Edit one box at random, each edit drawn from the last drawing, and hold
 * every drawing against the document drawn from nothing.
 */
function chain(start, narrow, seed, steps) {
  const next = rng(seed);
  clearScanCache();
  let state = EditorState.create({ doc: start, extensions: WRITER });
  if (narrow !== null) state = state.update({ effects: setNarrow.of(narrow(start)) }).state;
  const tally = { wrong: null, kept: 0, steps: 0, listWrong: null, listKept: 0 };
  const step = (changes) => {
    const before = state;
    const whole = wholeDrawCount();
    const wholeList = wholeListCount();
    state = state.update({ changes }).state;
    tally.steps += 1;
    // The list of notes, the same way: made from the list before it when no
    // list was made whole for the edit.
    if (wholeListCount() === wholeList) tally.listKept += 1;
    // Drawn from the last drawing, when the document was not drawn for it.
    // Counted, and not read off how many decorations were made: a list of
    // notes holds only what reaches its bodies, which may be none at all.
    if (wholeDrawCount() === whole) tally.kept += 1;
    // And the list made from nothing, whichever way it was made.
    const listWrong = tally.listWrong ? null : listDisagreement(state);
    if (listWrong) tally.listWrong = { seed, step: tally.steps, ...listWrong };
    const wrong = tally.wrong ? null : disagreement(state, drawnWhole(state));
    if (wrong) tally.wrong = { seed, step: tally.steps, ...wrong };
    return editBetween(before.field(proseMode).basis.scan, state.field(proseMode).basis.scan) !== null;
  };
  for (let i = 0; i < steps; i += 1) {
    const text = state.doc.toString();
    // An edit the scan could not take as an edit broke a bracket. It is put
    // back whole — the document replaced by what it was — so the next edits
    // are of a document that can be edited again.
    if (!step(edit(state, next))) step({ from: 0, to: state.doc.length, insert: text });
  }
  return tally;
}

/**
 * The "notes of every kind" document and the engine's rows for it, built
 * together: the test writes the notes, so it knows where each one is. The node
 * suite has no engine to ask, and the note index is the engine's (#443).
 */
function notesOfEveryKind(count = 200) {
  let text = "";
  const rows = [];
  const row = (from, to, bodyFrom, bodyTo, command, depth = 0, deferred = null) =>
    rows.push({ from, to, bodyFrom, bodyTo, hasBody: true, command, depth, series: "הערה", deferred });
  for (let i = 0; i < count; i++) {
    // The chapters are joined by a blank line, as the fixture always was.
    const gap = i === 0 ? "" : "\n";
    const base = text.length + gap.length;
    const line =
      `פסקה ${i} #הערה[הערה ${i} #הערה_על_הערה[עליה]] ו#מדור_א[מדור ${i}] ו#הערתסיום[סוף ${i}] // הערה\n` +
      (i % 9 === 0 ? `/* חסום\nעוד */ ו#גמרא[שבת][כא.] #מעבר_עמוד\n` : "") +
      (i % 40 === 7 ? `סימן #הערה_בשם("נ${i}") כאן.\n\n#גוף_הערה("נ${i}")[גוף ${i}]\n` : "");
    const idx = (s, from = 0) => line.indexOf(s, from);
    // the outer note, its body ending at the inner call's closing bracket
    const outerFrom = base + idx("#הערה[");
    const innerFrom = base + idx("#הערה_על_הערה[");
    const outerBodyFrom = outerFrom + "#הערה[".length;
    const outerBodyTo = base + idx("]]", innerFrom - base) + 1;
    row(outerFrom, outerBodyTo + 1, outerBodyFrom, outerBodyTo, "הערה");
    // the note written inside it
    const innerBodyFrom = innerFrom + "#הערה_על_הערה[".length;
    row(innerFrom, innerBodyFrom + "עליה".length + 1, innerBodyFrom, innerBodyFrom + "עליה".length, "הערה_על_הערה", 1);
    // the band note and the endnote
    for (const [command, body] of [["מדור_א", `מדור ${i}`], ["הערתסיום", `סוף ${i}`]]) {
      const marker = `#${command}[`;
      const from = base + idx(marker);
      const bodyFrom = from + marker.length;
      row(from, bodyFrom + body.length + 1, bodyFrom, bodyFrom + body.length, command);
    }
    // the deferred pair, when the chapter has one
    if (i % 40 === 7) {
      const marker = `#הערה_בשם("נ${i}")`;
      const def = `#גוף_הערה("נ${i}")[גוף ${i}]`;
      const from = base + idx(marker);
      const defFrom = base + idx(def);
      const bodyFrom = defFrom + `#גוף_הערה("נ${i}")[`.length;
      row(from, from + marker.length, bodyFrom, bodyFrom + `גוף ${i}`.length, "הערה", 0, {
        name: `נ${i}`,
        defFrom,
        defTo: defFrom + def.length,
      });
    }
    text += gap + line;
  }
  return { text, rows };
}

export async function run() {
  // ------------------------------------------------ the answer, held still
  const kind = notesOfEveryKind();
  const docs = {
    sefer: sefer(30),
    "tables and lists": Array.from({ length: 90 }, (_, i) => `#כותרת1[${i}]\n\n${table(3)}\n${list(3)}\nשורה ${i} #הערה[בשורה ${i}] סוף.\n`).join("\n"),
    "notes of every kind": kind.text,
  };
  // A section is the engine's `headingedit headings` now (#442): `spanAt` reads
  // the heading list off the shelf and answers "no section" until it lands, so
  // the "one section" box would narrow to offset 0 and the sweep would only
  // ever measure the whole document. Install the rows the fixture's `#כותרתN`
  // marks stand for, and let the answer land before the box is built.
  const headingRows = (text) =>
    [...text.matchAll(/#כותרת(\d)?\[([^\]\n]*)\](?!\()/gu)].map((m) => {
      const from = m.index;
      const bracket = m[0].indexOf("[");
      const bodyFrom = from + bracket + 1;
      return {
        from,
        to: from + m[0].length,
        bodyFrom,
        bodyTo: bodyFrom + m[2].length,
        level: m[1] ? Number(m[1]) : 1,
        levelFixed: false,
        name: `כותרת${m[1] ?? ""}`,
        lang: /[\u0590-\u05ff]/u.test(text) ? "he" : "en",
        nameTo: from + `#כותרת${m[1] ?? ""}`.length,
        argsFrom: null,
        argsTo: null,
      };
    });
  const headingStub = stubEdits({
    headingEdit: (text, op) => (op === "headings" ? { headings: headingRows(text) } : {}),
  });
  let sectioned = 0;
  const boxes = {
    "the body": null,
    "all the notes": () => ({ notes: { part: "notes" } }),
    "the notes on notes": () => ({ notes: { part: "notes", depth: 2 } }),
    "one section": (text) => {
      const anchor = spanAt(text, text.length >> 1)?.anchor ?? 0;
      if (anchor > 0) sectioned += 1;
      return anchor;
    },
  };
  for (const [name, doc] of Object.entries(docs)) {
    spanAt(doc, doc.length >> 1);
    await settledEdits();
    ok(`${name}: big enough to be scanned incrementally`, doc.length >= 16_384, doc.length);
    for (const [box, narrow] of Object.entries(boxes)) {
      let wrong = null;
      let kept = 0;
      let steps = 0;
      let listWrong = null;
      let listKept = 0;
      for (let seed = 1; seed <= 3; seed += 1) {
        // The +1000 picks the seeds. Which edits a seed makes depends on which
        // ones the scan refuses, so a lexer fix reshuffles every chain: over six
        // offsets the share drawn from the last drawing was 44% with the stray-paren
        // fix and 43% without it, and the unshifted seeds happened to fall to 32%.
        const tally = chain(doc, narrow, seed * 7919 + name.length + 1000, 50);
        wrong ??= tally.wrong;
        kept += tally.kept;
        steps += tally.steps;
        listWrong ??= tally.listWrong;
        listKept += tally.listKept;
      }
      check(`${name}, ${box}: every drawing after an edit is the document drawn from nothing`, wrong, null);
      ok(`${name}, ${box}: and a good part of them were made from the drawing before`, kept * 3 > steps, `${kept} of ${steps}`);
      if (box.includes("notes")) {
        check(`${name}, ${box}: every list after an edit is the list made from nothing, and hides what that hides`, listWrong, null);
        ok(`${name}, ${box}: and a good part of them were made from the list before`, listKept * 3 > steps, `${listKept} of ${steps}`);
      }
    }
  }
  headingStub.restore();
  // The section box is the one that would say nothing if the heading answer
  // never arrived: it then narrows every document to offset 0, which is no
  // section at all.
  ok("the one-section box really narrowed to a section", sectioned >= 2, `${sectioned} documents`);

  // ------------------------------------------------ the edits it cannot keep
  //
  // Each of these changes what is drawn far from where it was typed.
  {
    const doc = docs.sefer;
    const mid = doc.indexOf("דברי הפוסקים", doc.length >> 1);
    const labels = (state) => {
      const out = [];
      for (const it = state.field(proseMode).deco.iter(); it.value; it.next()) {
        if (it.value.spec.widget instanceof FootnoteWidget) out.push(it.value.spec.widget.label);
      }
      return out;
    };
    clearScanCache();
    const start = EditorState.create({ doc, extensions: WRITER });
    const numbers = labels(start).length;
    const typed = start.update({ changes: { from: mid, insert: "א" } }).state;
    check("a letter typed leaves every chip its number", labels(typed), labels(start));
    const added = typed.update({ changes: { from: mid, insert: "#הערה[חדשה]" } }).state;
    check("a note added is a chip more", labels(added).length, numbers + 1);
    check("and every chip after it is numbered again", labels(added).at(-1), String(numbers + 1));
    check("as the document drawn from nothing has them", disagreement(added, drawnWhole(added)), null);
    const open = added.update({ changes: { from: mid, insert: "#הערה[" } }).state;
    check("a note left open is drawn as the whole document is", disagreement(open, drawnWhole(open)), null);
    const closed = open.update({ changes: { from: mid + 8, insert: "]" } }).state;
    check("and closed again", disagreement(closed, drawnWhole(closed)), null);
    const named = closed.update({ changes: { from: doc.length >> 2, insert: '#הערה_בשם("ד") ' } }).state;
    const defined = named.update({ changes: { from: named.doc.length, insert: '\n#גוף_הערה("ד")[גוף נדחה]\n' } }).state;
    check("a deferred note's body, written at the end, reaches its marker's chip", disagreement(defined, drawnWhole(defined)), null);
    const reworded = defined.update({ changes: { from: defined.doc.length - 3, insert: "א" } }).state;
    check("and so does a letter typed in it", disagreement(reworded, drawnWhole(reworded)), null);

    // The narrowing itself: a box turned to the notes shows them open at once.
    const turned = closed.update({ effects: setNarrow.of({ notes: { part: "notes" } }) }).state;
    check("a box narrowed to the notes draws none of them as a chip, before anything is typed", labels(turned), []);
    const back = turned.update({ effects: setNarrow.of(null) }).state;
    check("and widened again, all of them", labels(back).length, numbers + 1);
  }

  // ------------------------------------------------ whose drawing it is
  //
  // The scan before an edit is not always the scan this box drew from: two
  // documents typed in by turns are each scanned as an edit of the other.
  {
    clearScanCache();
    const one = docs.sefer;
    const other = docs.sefer.replace("פרק 3", "פרק שלישי #הערה[נוספת]");
    let a = EditorState.create({ doc: one, extensions: WRITER });
    let b = EditorState.create({ doc: other, extensions: WRITER });
    let wrong = null;
    for (let i = 0; i < 6; i += 1) {
      a = a.update({ changes: { from: 4000 + i, insert: "א" } }).state;
      b = b.update({ changes: { from: 9000 + i, insert: "ב" } }).state;
      wrong ??= disagreement(a, drawnWhole(a)) ?? disagreement(b, drawnWhole(b));
    }
    check("two documents typed in by turns are each drawn as their own", wrong, null);
  }

  // A box of the notes on the note the body's caret is in shows other bodies
  // when that caret moves, and is drawn again then: it holds only what reaches
  // the bodies it shows, and these are other bodies. What is typed next is
  // typed somewhere else, and the bodies that changed are far from it — before
  // it, or after.
  {
    clearScanCache();
    const doc = docs["notes of every kind"];
    install(doc, kind.rows);
    const outer = notesIn(doc).filter((n) => n.depth === 0 && n.hasBody && doc.slice(n.bodyFrom, n.bodyTo).includes("#הערה_על_הערה["));
    ok("the document has notes with notes on them", outer.length > 100, outer.length);
    const mid = doc.indexOf("פסקה", doc.length >> 1) + 2;
    let state = EditorState.create({ doc, extensions: WRITER }).update({
      effects: setNarrow.of({ notes: { part: "notes", under: "caret" } }),
    }).state;
    const wrong = [];
    const stale = [];
    let typed = 0;
    for (const [where, note] of [["early", outer[2]], ["early, in another", outer[5]], ["late", outer.at(-5)], ["late, in another", outer.at(-2)], ["in none", null]]) {
      // Positions before the middle have not moved; the ones after it have, by what was typed.
      const caret = note === null ? null : note.bodyFrom + 1 + (note.from > mid ? typed : 0);
      state = state.update({ effects: setLeaderCaret.of(caret) }).state;
      const s = disagreement(state, drawnWhole(state));
      if (s) stale.push({ where, ...s });
      const told = wholeDrawCount();
      state = state.update({ effects: setLeaderCaret.of(caret === null ? null : caret + 1) }).state;
      if (wholeDrawCount() !== told) stale.push({ where, drawnAgainInsideTheSameNote: true });
      const beforeText = state.doc.toString();
      state = state.update({ changes: { from: mid + typed, insert: "א" } }).state;
      // The mirror's carry: a prose keystroke keeps the installed index for the
      // new text until the engine's answer replaces it.
      carryIndex(beforeText, [{ from: mid + typed, to: mid + typed, insert: "א" }], state.doc.toString());
      typed += 1;
      const d = disagreement(state, drawnWhole(state));
      if (d) wrong.push({ where, ...d });
    }
    check("the body's caret moves to another note and the box draws the bodies it shows now, once", stale, []);
    check("typing after the body's caret moved to another note draws the bodies that box shows now", wrong, []);
  }

  // Nothing is revealed under the caret (#253): the drawing is the same one
  // wherever the caret stands, and typing inside a command leaves it drawn as a
  // fresh state draws it.
  {
    clearScanCache();
    const doc = docs.sefer;
    const inBold = doc.indexOf("#הדגשה[שולחן ערוך]", doc.length >> 1) + 9;
    let state = EditorState.create({ doc, selection: { anchor: inBold }, extensions: WRITER });
    state = state.update({ changes: { from: inBold, insert: "א" }, selection: { anchor: inBold + 1 } }).state;
    const fresh = EditorState.create({ doc: state.doc, selection: { anchor: inBold + 1 }, extensions: WRITER });
    check("typing inside a command leaves the writer's drawing as fresh draws it", drawingOf(state), drawingOf(fresh));
    const elsewhere = EditorState.create({ doc: state.doc, selection: { anchor: doc.indexOf("דברי הפוסקים") + 2 }, extensions: WRITER });
    check("…and a caret elsewhere draws the same drawing", drawingOf(elsewhere), drawingOf(fresh));
  }

  // ------------------------------------------------ what a chip holds
  {
    const words = stubWords();
    try {
      const doc = docs["notes of every kind"];
      clearScanCache();
      install(doc, kind.rows);
      const state = EditorState.create({ doc, extensions: WRITER });
      const chips = [];
      for (const it = state.field(proseMode).deco.iter(); it.value; it.next()) {
        if (it.value.spec.widget instanceof FootnoteWidget) chips.push({ from: it.from, widget: it.value.spec.widget });
      }
      const s = scan(doc);
      const inline = notesIn(doc).filter((n) => n.hasBody && s.byStart.get(n.from)?.bodies[0]?.from === n.bodyFrom);
      const byStart = new Map(inline.map((n) => [n.from, n]));
      const drawn = chips.filter((c) => byStart.has(c.from));
      ok("the document's notes are drawn as chips", drawn.length > 300, drawn.length);
      check("a chip owns no words function of its own", drawn.findIndex((c) => "words" in c.widget), -1);
      check(
        "and a chip carries the source where the note stands",
        drawn.findIndex((c) => {
          const n = byStart.get(c.from);
          return c.widget.source !== doc.slice(n.bodyFrom, n.bodyTo);
        }),
        -1,
      );
      const misses = scanMissCount();
      const chip = drawn[0].widget;
      const had = globalThis.document;
      // A stand-in document, as complete as a chip's drawing needs and no more.
      // `getElementById` answers nothing rather than not existing: the chip's
      // answer redraws surfaces on the editing shelf (`onEditAnswer`), and one
      // of them asks whether its panel is open — without this the redraw threw
      // `document.getElementById is not a function` into the test's log.
      globalThis.document = { createElement: (tag) => ({ tag }), getElementById: () => null };
      try {
        const before = words.asked.length;
        const shown = chip.toDOM();
        check("a chip that is drawn carries its label", [shown.tag, shown.className, shown.textContent], ["sup", "pm-fn", chip.label]);
        await settled();
        const want = await wordsOf(chip.source);
        check("and its note's words on hover are the engine's answer", shown.title, want);
        check("asked once for that source", words.asked.length - before, 1);
        const again = chip.toDOM();
        await settled();
        check("a chip drawn again reads the answer from the cache", again.title, want);
        check("and asks nothing more", words.asked.length - before, 1);
      } finally {
        if (had === undefined) delete globalThis.document;
        else globalThis.document = had;
      }
      check("asking for a chip's words scans nothing into the memo the next edit is scanned from", scanMissCount() - misses, 0);
    } finally {
      words.restore();
    }
  }

  // ------------------------------------------------ a keystroke, counted
  {
    // The tally the rest of this file leans on: a document drawn from nothing
    // adds one to it, and so does an edit the last drawing cannot answer for.
    const before = wholeDrawCount();
    const fresh = EditorState.create({ doc: sefer(30), extensions: WRITER });
    check("a document drawn from nothing is counted once", wholeDrawCount() - before, 1);
    const over = fresh.update({ changes: { from: 0, to: fresh.doc.length, insert: sefer(31) } }).state;
    check("and once more when all of it is typed over", [wholeDrawCount() - before, over.doc.length > fresh.doc.length], [2, true]);
  }
  for (const [box, narrow] of [["the body's box", null], ["a box of all the notes", { notes: { part: "notes" } }]]) {
    clearScanCache();
    let state = EditorState.create({ doc: SEFER_810, extensions: WRITER });
    if (narrow) state = state.update({ effects: setNarrow.of(narrow) }).state;
    const there = state.field(proseMode).deco.size;
    if (narrow) {
      // The sefer's notes stand apart from its markup, and a list of them
      // hides everything else: the thousands of decorations the body's box
      // holds are none of the list's (`notesboxcost.test.mjs` holds the two
      // drawings against each other).
      check(`${box} holds none of the sefer's decorations: they are all in the text it hides`, there, 0);
    } else {
      ok(`${box} draws the sefer in thousands of decorations`, there > 10_000, there);
      const whole = madeAnew(EditorState.create({ doc: "", extensions: WRITER }), state);
      ok("thousands of them made for it", whole > 5_000, whole);
    }
    const drawnWholeBefore = wholeDrawCount();
    const at = SEFER_810.indexOf("עיין שם באריכות", SEFER_810.length >> 1) + 8;
    const keys = 10;
    let made = 0;
    const m = meter();
    try {
      for (let i = 0; i < keys; i += 1) {
        const before = state;
        state = state.update({ changes: { from: at + i, insert: "א" } }).state;
        made += madeAnew(before, state);
      }
    } finally {
      m.stop();
    }
    check(`no keystroke in ${box} draws the sefer`, wholeDrawCount() - drawnWholeBefore, 0);
    atMost(`a keystroke in ${box} makes a paragraph's decorations, not the sefer's`, made / keys, 40, "decorations");
    atMost("and copies the document once, for the scan", m.tally.chars / keys / state.doc.length, 1.01, "copies");
    check("and the drawing is the size it was", state.field(proseMode).deco.size, there);
    check("and is the sefer drawn from nothing", disagreement(state, drawnWhole(state)), null);
  }
}
