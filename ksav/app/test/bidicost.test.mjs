// What the line directions cost on a keystroke and on a scroll.
//
// Every line on screen is given a base direction, and the answer is made again
// on every edit and every scroll. A comment must not decide which way its line
// reads, so the comments are blanked first — and they were blanked in the
// *whole document*: one string per character of it, written over and joined
// back, to read a screenful of lines out of the result. With no comment in the
// document that was free. With one, anywhere, it was 11.8 ms at 634 KB on every
// keystroke and every scroll — more than the scan.
//
// Counted, as `changecost.test.mjs` counts and for its reason: the scan's
// comment list tallies what is read out of it, and a screen of lines may read a
// few comments per line, not every comment in the document. It is also timed
// against a scan of the same document, because the cost that mattered was never
// in the comment list — it was in the characters.
//
// The other half holds the answer still: a stretch with its comments blanked is
// held against the whole text blanked the long way and then cut, over bracket
// soup with every kind of comment in it; and the directions drawn for a screen
// are held against the directions worked out from the long way's text.

import { check, ok } from "./harness.mjs";
import { atMost, countedIn, meter, quickest, withinScans } from "./costs.mjs";
import { soup, stream } from "./soup.mjs";
import { EditorState } from "@codemirror/state";
import { lineDecorations, proseBetween, resolveLineDirections, withoutComments } from "../.tmp-test/bidi.mjs";
import { scan, scanFromScratch, scanDoc } from "../.tmp-test/spans.mjs";
import { SEFER_810, withNotesToSelf } from "../tools/seferfixture.mjs";

/** Lines on screen, generously. */
const ON_SCREEN = 50;
/** `bidi.ts`'s `SEED_LINES`: how far above the screen the inheritance looks. */
const SEED = 200;

/** The definition, the long way: every character of every comment written over. */
function blankedTheLongWay(text, s) {
  const out = text.split("");
  for (const c of s.comments) {
    for (let i = c.from; i < c.to && i < out.length; i += 1) if (out[i] !== "\n") out[i] = " ";
  }
  return out.join("");
}

/** A state and a screenful of its lines, from `first`. */
function screenFrom(state, first) {
  const doc = state.doc;
  return { state, visibleRanges: [{ from: doc.line(first).from, to: doc.line(Math.min(doc.lines, first + ON_SCREEN - 1)).to }] };
}

/** What was drawn: `[line number, direction]` for each line decoration. */
function drawn(state, set) {
  const out = [];
  for (const cursor = set.iter(); cursor.value; cursor.next()) {
    out.push([state.doc.lineAt(cursor.from).number, cursor.value.spec.attributes.dir]);
  }
  return out;
}

/** The same, from the long way's text. */
function directionsTheLongWay(text, s, first, fallback, count = ON_SCREEN) {
  const lines = blankedTheLongWay(text, s).split("\n");
  const last = Math.min(lines.length, first + count - 1);
  const seedFrom = Math.max(1, first - SEED);
  const dirs = resolveLineDirections(lines.slice(seedFrom - 1, last), fallback);
  const out = [];
  for (let n = first; n <= last; n += 1) out.push([n, dirs[n - seedFrom]]);
  return out;
}

export function run() {
  const commented = withNotesToSelf(SEFER_810);
  const state = EditorState.create({ doc: commented });
  const held = scanDoc(state.doc);
  ok("the fixture has hundreds of comments", held.comments.length > 800);
  // A screen with an English line in the middle of it.
  const top = state.doc.lineAt(commented.indexOf("See the responsa", state.doc.line(9000).from)).number - 10;

  // ------------------------------------------------ a screen of lines
  {
    const comments = countedIn(held, "comments");
    let set;
    try {
      set = lineDecorations(screenFrom(state, 9000), "rtl");
    } finally {
      comments.stop();
    }
    check("a screen of lines is given its directions", set.size, ON_SCREEN);
    atMost(
      "and reads a few comments per line, not the document's",
      comments.seen.reads / (ON_SCREEN + SEED),
      16,
      "comments read a line",
    );
  }

  // ------------------------------------------------ what the count cannot see
  //
  // The cost was in the characters, so it is timed: ten screens against one scan
  // of the same document. Honest, ten are a fifth of a scan; blanking the
  // document for each made them twenty.
  {
    const oneScan = quickest(() => scanFromScratch(commented));
    const tenScreens = quickest(() => {
      for (let i = 0; i < 10; i += 1) lineDecorations(screenFrom(state, 2000 + i * 1500), "rtl");
    });
    withinScans("ten screens of line directions cost less than one scan of the sefer", tenScreens, oneScan, 1);
  }

  // ------------------------------------------------ a screen in pieces
  //
  // Prose mode hides each footnote behind a chip, and every hidden stretch
  // splits the screen: a screenful there is a dozen visible ranges, two lines
  // apart. Each used to be seeded on its own, so the two hundred lines above the
  // screen were read and resolved a dozen times — 1.5 ms a keystroke and a
  // scroll, in a document of any size. Counted in lines looked up.
  {
    const doc = state.doc;
    const pieces = [];
    for (let n = top; n < top + ON_SCREEN; n += 4) pieces.push({ from: doc.line(n).from, to: doc.line(n + 2).to });
    ok("the screen is in a dozen pieces", pieces.length >= 12);
    const m = meter();
    let set;
    try {
      set = lineDecorations({ state, visibleRanges: pieces }, "rtl");
    } finally {
      m.stop();
    }
    check("three lines of every four are drawn", set.size, pieces.length * 3);
    atMost("a screen in pieces looks its lines up once, not once per piece", m.tally.lookups / (ON_SCREEN + SEED), 3, "lookups a line");
    // What is drawn is what one seed for the whole screen gives.
    const want = directionsTheLongWay(commented, held, top, "rtl", ON_SCREEN + 4).filter(([n]) => (n - top) % 4 < 3);
    check("and each piece's lines read the way the whole screen's do", drawn(state, set), want.slice(0, pieces.length * 3));
    ok("not all of them the same way", new Set(want.map((d) => d[1])).size === 2);

    // Two pieces that meet in the middle of a line claim it once.
    const meet = doc.line(top + 2).from + 2;
    const meeting = lineDecorations({ state, visibleRanges: [{ from: doc.line(top).from, to: meet }, { from: meet, to: doc.line(top + 4).to }] }, "rtl");
    check("two pieces that meet on a line draw it once", drawn(state, meeting).map((d) => d[0]), [top, top + 1, top + 2, top + 3, top + 4]);

    // A piece far below the rest — past a fold — is not reached by reading the
    // fold: it is seeded by its own two hundred lines.
    const far = { from: doc.line(15000).from, to: doc.line(15010).to };
    const m2 = meter();
    let both;
    try {
      both = lineDecorations({ state, visibleRanges: [pieces[0], far] }, "rtl");
    } finally {
      m2.stop();
    }
    check("a piece below a fold is drawn too", both.size, 3 + 11);
    atMost("without the six thousand lines between being read", m2.tally.lookups, 4 * (2 * SEED + 14), "lookups");
    const below = directionsTheLongWay(commented, held, 15000, "rtl", 11);
    check("and reads the way its own seed says", drawn(state, both).slice(3), below);
  }

  // ------------------------------------------------ and the directions are the directions
  {
    let wrong = null;
    // `top + 11` is the blank line under the English sentence: a screen that
    // begins on a line with no letter in it, which reads the way the line above
    // the screen does.
    for (const first of [1, 2, 37, 180, top, top + 9, top + 11, 9000, state.doc.lines - ON_SCREEN + 1]) {
      for (const fallback of ["rtl", "ltr"]) {
        const got = drawn(state, lineDecorations(screenFrom(state, first), fallback));
        const want = directionsTheLongWay(commented, held, first, fallback);
        if (!wrong && JSON.stringify(got) !== JSON.stringify(want)) wrong = { first, fallback, got: got.slice(0, 6), want: want.slice(0, 6) };
      }
    }
    check("a screen's directions are the long way's, wherever the screen is", wrong, null);

    // The reason the comments are blanked at all: an English note in a Hebrew
    // file must not turn its own line, or the blank line after it.
    const small = EditorState.create({ doc: "שלום\n// note to self\n\nעולם" });
    check(
      "a comment does not decide its line's direction, nor the next blank line's",
      drawn(small, lineDecorations({ state: small, visibleRanges: [{ from: 0, to: small.doc.length }] }, "ltr")).map((d) => d[1]),
      ["rtl", "rtl", "rtl", "rtl"],
    );
  }

  // ------------------------------------------------ and a stretch is the stretch
  {
    const next = stream(54);
    let wrong = null;
    let asked = 0;
    const met = { line: 0, block: 0, cut: 0 };
    for (let d = 0; d < 300; d += 1) {
      const text = soup(next, 8 + Math.floor(next() * 40));
      const s = scan(text);
      const whole = blankedTheLongWay(text, s);
      if (s.comments.some((c) => text.startsWith("//", c.from))) met.line += 1;
      if (s.comments.some((c) => text.startsWith("/*", c.from))) met.block += 1;
      if (!wrong && withoutComments(text, s) !== whole) wrong = { text, why: "the whole text" };
      for (let k = 0; k < 40; k += 1) {
        const a = Math.floor(next() * (text.length + 1));
        const b = a + Math.floor(next() * (text.length + 1 - a));
        asked += 1;
        if (s.comments.some((c) => (c.from < a && a < c.to) || (c.from < b && b < c.to))) met.cut += 1;
        const got = proseBetween(s, a, b);
        if (!wrong && got !== whole.slice(a, b)) wrong = { text, a, b, got, want: whole.slice(a, b) };
      }
    }
    check(
      "the soup held line comments, block comments and stretches that cut through one",
      { line: met.line > 30, block: met.block > 30, cut: met.cut > 300 },
      { line: true, block: true, cut: true },
    );
    ok("thousands of stretches were asked for", asked > 5000);
    check("and each is the long way's text, cut", wrong, null);
    check("text with no comment in it is returned as it is", proseBetween(scan("שלום עולם"), 0, 9), "שלום עולם");
  }

  // ------------------------------------------------ one long line
  //
  // A pasted chapter on a single line has no newline for the bracket count to
  // stop at, and the iterator over its characters made one line cost five
  // times a whole scan of the document on every keystroke and scroll in it.
  {
    const long = "א".repeat(200_000);
    const oneScan = quickest(() => scanFromScratch(long));
    const cost = quickest(() => resolveLineDirections([long], "rtl"));
    withinScans("a 200,000-character line is resolved for less than a scan of it", cost, oneScan, 1.5);
  }
}
