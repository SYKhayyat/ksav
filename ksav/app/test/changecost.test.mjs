// What one keystroke costs the change gutter (#244).
//
// The gutter's field recomputes its comparison on every document change, on
// purpose: a hunk is a comparison, not a range, and `editormarks.test.mjs` holds
// that decision. What nothing held was the *price*. The field flattened the
// whole document to a string and split it into one string per line, on every
// keystroke, and then the prefix/suffix trim discarded everything outside the
// edited line — 649,491 characters copied and 18,144 lines made at sefer size to
// learn that line 9,000 had changed.
//
// So this counts the work rather than timing it, which is what
// `AUDIT-perf-and-blocking.md` asks of §A1: a stopwatch moves with the machine,
// and a count of what was read out of the document does not. The meter sits on
// CodeMirror's `Text` itself — every way there is to get text out of one — so
// the fence does not depend on which of them the field happens to use.
//
// The second half is the other side of the same change. A comparison that only
// looks near the edit is only right if what it skipped really was untouched, so
// the incremental answer is held against the from-scratch one over a few
// thousand random edits, on documents built to make the two ends overlap.

import { check, ok, fakeView } from "./harness.mjs";
import { Text } from "@codemirror/state";
import { changes, setBaseline } from "../.tmp-test/changes.mjs";
import { lineHunks } from "../.tmp-test/diff.mjs";
import { sefer, SEFER_810 } from "../tools/seferfixture.mjs";

/**
 * Count what is read out of any CodeMirror document while this is running.
 *
 * `chars` is text copied out (`sliceString`, and so `toString`), `lines` is
 * lines looked up or iterated, and `lookups` is the part of `lines` that was
 * looked up by number — a walk down the tree each, where a line reached by
 * iterating costs a step. Nested calls are counted once: a branch node
 * answers `sliceString` by asking its children, and `iterLines` walks a cursor
 * of its own making.
 */
function meter() {
  const tally = { chars: 0, lines: 0, lookups: 0 };
  const leaf = Object.getPrototypeOf(Text.of([""]));
  const node = Object.getPrototypeOf(Text.of(Array.from({ length: 4096 }, () => "")));
  if (leaf === node) throw new Error("the meter found one Text class where there are two");

  const undo = [];
  const patch = (proto, name, wrap) => {
    const real = proto[name];
    if (typeof real !== "function") throw new Error(`Text has no ${name} to meter`);
    proto[name] = wrap(real);
    undo.push(() => {
      proto[name] = real;
    });
  };

  let depth = 0;
  const copying = (real) =>
    function (...args) {
      depth += 1;
      try {
        const said = real.apply(this, args);
        if (depth === 1) tally.chars += said.length;
        return said;
      } finally {
        depth -= 1;
      }
    };
  const looking = (real) =>
    function (...args) {
      tally.lines += 1;
      tally.lookups += 1;
      return real.apply(this, args);
    };
  // A line cursor is built on a range cursor and steps it several times a
  // line, so a cursor made while another is being made is the first one's
  // business: only the outermost counts.
  let making = 0;
  const walking = (real) =>
    function (...args) {
      making += 1;
      let cursor;
      try {
        cursor = real.apply(this, args);
      } finally {
        making -= 1;
      }
      if (making > 0) return cursor;
      const next = cursor.next;
      // A line cursor steps itself again when it lands on a line break.
      let stepping = 0;
      cursor.next = function (...a) {
        stepping += 1;
        let step;
        try {
          step = next.apply(this, a);
        } finally {
          stepping -= 1;
        }
        if (stepping === 0 && !this.done) {
          tally.lines += 1;
          tally.chars += this.value.length;
        }
        return step;
      };
      return cursor;
    };
  const flattening = (real) =>
    function (...args) {
      const said = real.apply(this, args);
      tally.lines += said.length;
      return said;
    };

  patch(leaf, "sliceString", copying);
  patch(node, "sliceString", copying);
  patch(Text.prototype, "line", looking);
  patch(Text.prototype, "lineAt", looking);
  patch(Text.prototype, "iter", walking);
  patch(Text.prototype, "iterRange", walking);
  patch(Text.prototype, "iterLines", walking);
  patch(Text.prototype, "toJSON", flattening);

  return {
    tally,
    stop() {
      for (const put of undo.reverse()) put();
    },
  };
}

/** An editor with the gutter on and the document as its own baseline. */
function gutterOn(text) {
  const view = fakeView(text, 0, [changes]);
  view.dispatch({ effects: setBaseline.of(text) });
  return view;
}

/** What one transaction read out of the document. */
function costOf(view, spec) {
  const m = meter();
  try {
    view.dispatch(spec);
  } finally {
    m.stop();
  }
  return m.tally;
}

/** `check`, for a ceiling — so a red one prints the count and not `false`. */
function atMost(name, got, ceiling) {
  check(name, got <= ceiling ? `at most ${ceiling}` : got, `at most ${ceiling}`);
}

/** The from-scratch answer the field has to agree with. */
const fresh = (view) => lineHunks(view.state.field(changes).baseline, view.text());

/** Deterministic, so a red run is the same red run twice. */
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

export function run() {
  // ------------------------------------------------ the meter measures at all
  //
  // A counter that reads zero for everything would pass every ceiling below.
  {
    const doc = Text.of(SEFER_810.split("\n"));
    const m = meter();
    let whole;
    try {
      whole = doc.toString();
      doc.line(7);
    } finally {
      m.stop();
    }
    check("the meter sees a whole-document copy", m.tally.chars, whole.length);
    check("and a line lookup", m.tally.lines, 1);
    {
      const walk = meter();
      try {
        const cursor = doc.iterLines(101, 141);
        while (!cursor.next().done);
      } finally {
        walk.stop();
      }
      // Forty steps, and the two lookups `iterLines` makes to find its ends.
      check("and forty lines walked, once each", walk.tally.lines, 42);
    }
    const after = meter();
    after.stop();
    doc.toString();
    check("and stops counting when it is stopped", after.tally.chars, 0);
  }

  // ------------------------------------------------ one keystroke at sefer size

  const big = SEFER_810;
  const lines = big.split("\n").length;
  // A hundredth of the document. The old field copied all of it; an edit to one
  // line has no business reading more than a few.
  const CHARS = Math.floor(big.length / 100);
  const LINES = Math.floor(lines / 100);

  {
    const view = gutterOn(big);
    const at = view.state.doc.line(9000).from;
    const baselineLines = view.state.field(changes).baselineLines;

    const first = costOf(view, { changes: { from: at, insert: "א" } });
    // The meter watches the document. The other side of the comparison is a
    // string, which it cannot watch — so that half is held by identity: the
    // baseline's lines after a keystroke are the ones made when it landed.
    check("the baseline is not split again by a keystroke", view.state.field(changes).baselineLines === baselineLines, true);
    atMost("the first keystroke copies almost none of a 634 KB sefer", first.chars, CHARS);
    atMost("and reads almost none of its 18,144 lines", first.lines, LINES);
    check("and marks the line it was on", view.state.field(changes).hunks, [
      { from: 9000, to: 9000, kind: "changed" },
    ]);

    // Steady typing: the gutter already has a hunk, which is the state a writer
    // is in for every keystroke after the first.
    let worst = { chars: 0, lines: 0 };
    for (let i = 1; i <= 30; i += 1) {
      const c = costOf(view, { changes: { from: at + i, insert: "ב" } });
      worst = { chars: Math.max(worst.chars, c.chars), lines: Math.max(worst.lines, c.lines) };
    }
    atMost("thirty more keystrokes on that line copy no more each", worst.chars, CHARS);
    atMost("and read no more lines each", worst.lines, LINES);
    check("and the answer is the from-scratch one", view.state.field(changes).hunks, fresh(view));

    const enter = costOf(view, { changes: { from: at + 10, insert: "\n" } });
    atMost("Enter in the middle of the line copies no more", enter.chars, CHARS);
    atMost("and reads no more lines", enter.lines, LINES);
    check("and splits the hunk the way a full comparison does", view.state.field(changes).hunks, fresh(view));

    // Taking it all back is the edit that makes the two documents *more* alike,
    // which is where a comparison that starts from the edit could run on to the
    // end of the document looking for the next difference.
    const back = costOf(view, { changes: { from: at, to: at + 32, insert: "" } });
    atMost("deleting it all again copies no more", back.chars, CHARS);
    atMost("and reads no more lines", back.lines, LINES);
    check("and leaves no hunk", view.state.field(changes).hunks, []);

    // And the keystroke after that, somewhere else entirely: a document that is
    // the baseline again is known to match it from both ends, wherever the last
    // comparison happened to stop counting.
    for (const [where, n] of [
      ["below", 15000],
      ["above", 3000],
    ]) {
      const far = view.state.doc.line(n).from;
      const next = costOf(view, { changes: { from: far, insert: "ה" } });
      atMost(`the next keystroke, far ${where}, copies no more`, next.chars, CHARS);
      atMost(`and reads no more lines (far ${where})`, next.lines, LINES);
      view.dispatch({ changes: { from: far, to: far + 1, insert: "" } });
      check(`and is gone when it is taken back (far ${where})`, view.state.field(changes).hunks, []);
    }
  }

  for (const [where, pick] of [
    ["first", () => 0],
    ["last", (doc) => doc.length],
  ]) {
    const view = gutterOn(big);
    const c = costOf(view, { changes: { from: pick(view.state.doc), insert: "ג" } });
    atMost(`a keystroke on the ${where} line copies no more`, c.chars, CHARS);
    atMost(`and reads no more lines (${where})`, c.lines, LINES);
    check(`and is marked where it is (${where})`, view.state.field(changes).hunks, fresh(view));
  }

  // ------------------------------------------------ the claim itself
  //
  // Proportional to the edit, not to the document: the same keystroke, in a
  // sefer an eighth the size, has to cost the same.
  {
    const cost = (text) => {
      const view = gutterOn(text);
      const at = view.state.doc.line(1200).from;
      return costOf(view, { changes: { from: at, insert: "ד" } });
    };
    check("a keystroke costs the same in a sefer eight times the size", cost(big), cost(sefer(101)));
  }

  // A paste is a bigger edit and may cost more — in proportion to itself.
  {
    const view = gutterOn(big);
    const at = view.state.doc.line(9000).from;
    const pasted = 40;
    const text = Array.from({ length: pasted }, (_, i) => `שורה מודבקת ${i}\n`).join("");
    const c = costOf(view, { changes: { from: at, insert: text } });
    atMost("a forty-line paste reads lines in proportion to the paste", c.lines, 4 * pasted + 16);
    atMost("and copies no more than a keystroke may", c.chars, CHARS);
    check("and is marked as forty added lines", view.state.field(changes).hunks, [
      { from: 9000, to: 9000 + pasted - 1, kind: "added" },
    ]);
  }

  // ------------------------------------------------ two edits, far apart
  //
  // The state a sitting is usually in: something was changed up there, and the
  // writer is typing down here. The gutter has to mark those two places and not
  // the sefer between them, and what it reads to know that is the stretch
  // between them — not free, and not more.
  {
    const view = gutterOn(big);
    view.dispatch({ changes: { from: view.state.doc.line(400).from, insert: "ו" } });
    const at = view.state.doc.line(17400).from;
    const span = 17400 - 400 + 1;
    let worst = { lines: 0, lookups: 0 };
    for (let i = 0; i < 5; i += 1) {
      const c = costOf(view, { changes: { from: at + i, insert: "ז" } });
      worst = { lines: Math.max(worst.lines, c.lines), lookups: Math.max(worst.lookups, c.lookups) };
    }
    check("typing 17,000 lines below an earlier edit marks the two lines", view.state.field(changes).hunks, [
      { from: 400, to: 400, kind: "changed" },
      { from: 17400, to: 17400, kind: "changed" },
    ]);
    // Once each, and then what it takes to get at them: a long run of lines is
    // walked in blocks of 64, each found by two lookups, and a run may end
    // anywhere in its last block.
    atMost("and reads the stretch between them once, not the document twice", worst.lines, span + Math.ceil(span / 32) + 4 * 64);
    // A line looked up by number is a walk down the document's tree, and
    // seventeen thousand of them were most of what this keystroke cost.
    atMost("walking it, not looking each line of it up", worst.lookups, Math.ceil(span / 16));
  }

  // A baseline landing has nothing to start from, so it reads the document to
  // either side of the one line that differs — down from the top and up from
  // the bottom — and both are runs to walk.
  {
    const view = fakeView(big, 0, [changes]);
    view.dispatch({ changes: { from: view.state.doc.line(9000).from, insert: "מ" } });
    const landed = costOf(view, { effects: setBaseline.of(big) });
    check("a baseline landing on a document one line from it marks that line", view.state.field(changes).hunks, [
      { from: 9000, to: 9000, kind: "changed" },
    ]);
    atMost("having read each line once", landed.lines, lines + Math.ceil(lines / 32) + 4 * 64);
    atMost("by walking, in both directions", landed.lookups, Math.ceil(lines / 16));
  }

  // ------------------------------------------------ past the comparison's reach
  //
  // A search is bounded by how different the two documents are, and past the
  // bound the answer is one region from the first difference to the last. The
  // price of that answer is the point here. A search that finds nothing has
  // still read its way into the document, and it was made again on every
  // keystroke — up to 2.5 ms each at this size, for a mark that was already on
  // the screen. So the field keeps how far apart the two were when it last
  // counted and what has been touched since, and searches again only when the
  // document can have come back within reach.
  //
  // Sixteen lines is the ceiling for a keystroke that has no search to make:
  // what `stillShared` and the trim look up, and what it takes to find the line
  // touched in one place since the count and read it. Each further place
  // touched since is as much again, written `PLACE` where a case has them.
  const QUIET = 16;
  const PLACE = 4;

  // A baseline that is another document altogether: counted once, when it
  // lands, by looking at the top of the document where a bounded search stays.
  {
    const view = fakeView(big, 0, [changes]);
    const landed = costOf(view, { effects: setBaseline.of(big.split("\n").map((l, i) => `אחר ${i} ${l}`).join("\n")) });
    check("against a wholly different baseline the whole document is one changed region", view.state.field(changes).hunks, [
      { from: 1, to: lines, kind: "changed" },
    ]);
    atMost("found out by looking at a few hundred lines, each once", landed.lines, 2000);
    const at = view.state.doc.line(9000).from;
    let worst = 0;
    for (let i = 0; i < 30; i += 1) {
      worst = Math.max(worst, costOf(view, { changes: { from: at + i, insert: "ח" } }).lines);
    }
    atMost("and not looked for again by the keystrokes after it", worst, QUIET);
    check("which leave the region as it was", view.state.field(changes).hunks, [
      { from: 1, to: lines, kind: "changed" },
    ]);
  }

  // The ordinary keystroke is on a line the baseline does not have, and such a
  // line brings the document no nearer its baseline however near it already
  // is. 129 changed lines are 258 line edits, two past what a search reaches:
  // as near as out of reach gets, and where a field that only counted touched
  // lines would search again on every keystroke, in case this one was the line
  // put back.
  {
    const base = sefer(101).split("\n");
    const cur = base.slice();
    const moved = Array.from({ length: 129 }, (_, i) => 40 + i * 16);
    for (const i of moved) cur[i] = `${cur[i]} שינוי`;
    const view = fakeView(cur.join("\n"), 0, [changes]);
    view.dispatch({ effects: setBaseline.of(base.join("\n")) });
    const region = [{ from: moved[0] + 1, to: moved[128] + 1, kind: "changed" }];
    check("129 changed lines are one region", view.state.field(changes).hunks, region);
    let worst = 0;
    for (const i of [moved[50], moved[50], moved[50], moved[51], moved[90], moved[50]]) {
      const at = view.state.doc.line(i + 1).to;
      worst = Math.max(worst, costOf(view, { changes: { from: at, insert: "נ" } }).lines);
    }
    atMost("typing on its changed lines, two line edits out of reach, searches for nothing", worst, QUIET + 2 * PLACE);
    check("and leaves the region", view.state.field(changes).hunks, region);

    // A line emptied is a line the baseline has — every other line of it is
    // empty — so that keystroke is the one that could have brought it back.
    const line = view.state.doc.line(moved[50] + 1);
    const emptied = costOf(view, { changes: { from: line.from, to: line.to, insert: "" } });
    ok("a changed line emptied is looked into: the baseline has empty lines", emptied.lines > 1000);
    check("and drawn as a full comparison draws it", view.state.field(changes).hunks, fresh(view));
  }

  // Lines added are line edits too, one each, and taking them away again is the
  // other way a document comes back within reach.
  {
    const base = sefer(101).split("\n");
    const cur = base.slice();
    cur[40] = `${cur[40]} שינוי`;
    const added = Array.from({ length: 300 }, (_, i) => `שורה נוספת ${i}`);
    cur.splice(1000, 0, ...added);
    const view = fakeView(cur.join("\n"), 0, [changes]);
    view.dispatch({ effects: setBaseline.of(base.join("\n")) });
    check("a changed line and 300 added far below it are one region", view.state.field(changes).hunks, [
      { from: 41, to: 1300, kind: "changed" },
    ]);
    const from = view.state.doc.line(1001).from;
    const to = view.state.doc.line(1061).from;
    view.dispatch({ changes: { from, to, insert: "" } });
    check("sixty of them taken away again and each of the two has its own mark", view.state.field(changes).hunks, [
      { from: 41, to: 41, kind: "changed" },
      { from: 1001, to: 1240, kind: "added" },
    ]);
  }

  // What has been touched since the count is remembered up to a point, and
  // past it the field must count again rather than go by the part it kept: 400
  // changed lines, and 300 of them put back by one edit.
  {
    const base = sefer(101).split("\n");
    const cur = base.slice();
    const moved = Array.from({ length: 400 }, (_, i) => 40 + i * 5);
    for (const i of moved) cur[i] = `${cur[i]} שינוי`;
    const view = fakeView(cur.join("\n"), 0, [changes]);
    view.dispatch({ effects: setBaseline.of(base.join("\n")) });
    check("400 changed lines are one region", view.state.field(changes).hunks.length, 1);
    view.dispatch({
      changes: moved.slice(50, 350).map((i) => {
        const line = view.state.doc.line(i + 1);
        return { from: line.from, to: line.to, insert: base[i] };
      }),
    });
    ok("300 of them put back at once leave the hundred marked, not the region", view.state.field(changes).hunks.length >= 100);
    check("as a full comparison marks them", view.state.field(changes).hunks, fresh(view));
  }

  // One edit can put several lines back. Two runs of changed lines, 135 in all;
  // seven of them, side by side, pasted over with what the baseline has there.
  {
    const base = sefer(101).split("\n");
    const cur = base.slice();
    for (let i = 100; i < 200; i += 1) cur[i] = `${cur[i]} שינוי`;
    for (let i = 1000; i < 1035; i += 1) cur[i] = `${cur[i]} שינוי`;
    const view = fakeView(cur.join("\n"), 0, [changes]);
    view.dispatch({ effects: setBaseline.of(base.join("\n")) });
    check("two runs of changed lines, 135 in all, are one region", view.state.field(changes).hunks, [
      { from: 101, to: 1035, kind: "changed" },
    ]);
    const from = view.state.doc.line(151).from;
    const to = view.state.doc.line(157).to;
    view.dispatch({ changes: { from, to, insert: base.slice(150, 157).join("\n") } });
    check("seven lines put back by one paste bring it within reach", view.state.field(changes).hunks, [
      { from: 101, to: 150, kind: "changed" },
      { from: 158, to: 200, kind: "changed" },
      { from: 1001, to: 1035, kind: "changed" },
    ]);
  }

  // The document goes out of reach by being edited: a word replaced everywhere
  // it stands, in one transaction, as find-and-replace makes it.
  {
    const view = gutterOn(big);
    const swaps = [];
    for (const found of big.matchAll(/הפוסקים/g)) {
      swaps.push({ from: found.index, to: found.index + found[0].length, insert: "הראשונים" });
    }
    ok("a word that stands on thousands of lines", swaps.length > 4000);
    const replaced = costOf(view, { changes: swaps });
    atMost("replacing it everywhere is counted once, at the top of the document", replaced.lines, 2000);
    const region = fresh(view);
    check("and is one changed region", region.length, 1);

    let worst = 0;
    for (const n of [9000, 9000, 9000, 300, 17000, 9000]) {
      const at = view.state.doc.line(n).from;
      worst = Math.max(worst, costOf(view, { changes: { from: at, insert: "ט" } }).lines);
    }
    atMost("typing after it, here and far above and far below, searches for nothing", worst, QUIET);
    check("and the region is the one a full comparison draws", view.state.field(changes).hunks, fresh(view));
  }

  // A chapter pasted in, and then a word fixed a long way below it.
  {
    const view = gutterOn(big);
    const chapter = Array.from({ length: 3000 }, (_, i) => `שורה מודבקת ${i}\n`).join("");
    view.dispatch({ changes: { from: view.state.doc.line(2000).from, insert: chapter } });
    check("a pasted chapter is three thousand added lines", view.state.field(changes).hunks, [
      { from: 2000, to: 4999, kind: "added" },
    ]);
    const at = view.state.doc.line(20000).from;
    let worst = 0;
    for (let i = 0; i < 10; i += 1) {
      worst = Math.max(worst, costOf(view, { changes: { from: at + i, insert: "י" } }).lines);
    }
    atMost("a word fixed far below it searches for nothing either", worst, QUIET);
    check("and is drawn as a full comparison draws it", view.state.field(changes).hunks, fresh(view));

    // What has been touched since the count is looked up on every keystroke, so
    // it must not be let grow: a word changed in two hundred places leaves the
    // chapter three thousand lines from its baseline and still out of reach, and
    // the keystrokes after it are not to pay for two hundred places each.
    const places = [];
    for (let n = 6000; n < 6000 + 200 * 8; n += 8) places.push({ from: view.state.doc.line(n).to, insert: " ל" });
    view.dispatch({ changes: places });
    worst = 0;
    for (let i = 10; i < 20; i += 1) {
      worst = Math.max(worst, costOf(view, { changes: { from: at + i, insert: "י" } }).lines);
    }
    atMost("nor do the keystrokes after an edit in two hundred places", worst, QUIET);
    check("which is drawn as a full comparison draws it too", view.state.field(changes).hunks, fresh(view));
  }

  // Out of reach is not for good. 135 changed lines are 270 line edits from the
  // baseline; put seven of them back and the document is 256 from it, which a
  // search reaches — and that has to be noticed on the keystroke it happens,
  // not some keystrokes later.
  {
    const base = sefer(101).split("\n");
    const cur = base.slice();
    const moved = Array.from({ length: 135 }, (_, i) => 40 + i * 16);
    for (const i of moved) cur[i] = `${cur[i]} שינוי`;
    const view = fakeView(cur.join("\n"), 0, [changes]);
    view.dispatch({ effects: setBaseline.of(base.join("\n")) });
    const region = [{ from: moved[0] + 1, to: moved[134] + 1, kind: "changed" }];
    check("135 changed lines are one region", view.state.field(changes).hunks, region);

    const restore = (i) => {
      const line = view.state.doc.line(i + 1);
      return { changes: { from: line.from, to: line.to, insert: base[i] } };
    };
    // From the middle, so that the ends of the region stay where they are.
    let worst = 0;
    let still = true;
    for (const i of moved.slice(60, 66)) {
      worst = Math.max(worst, costOf(view, restore(i)).lines);
      still &&= JSON.stringify(view.state.field(changes).hunks) === JSON.stringify(region);
    }
    atMost("six of them put back search for nothing: the document is still out of reach", worst, QUIET + 5 * PLACE);
    ok("and it is still that region", still);
    check("the one a full comparison draws", view.state.field(changes).hunks, fresh(view));

    view.dispatch(restore(moved[66]));
    check("the seventh brings it within reach, and every changed line gets its own mark", view.state.field(changes).hunks.length, 128);
    check("the ones a full comparison draws", view.state.field(changes).hunks, fresh(view));

    // And out again, the same way: ten of the lines between the marks changed.
    for (const i of moved.slice(60, 70)) {
      const line = view.state.doc.line(i + 2);
      view.dispatch({ changes: { from: line.to, insert: "שוב" } });
    }
    check("ten more changed lines and it is one region again", view.state.field(changes).hunks, region);
    // The first keystroke on a line may be the one that has the field count
    // again; the ones after it, on that line, are not.
    const at = view.state.doc.line(moved[100] + 1).to;
    view.dispatch({ changes: { from: at, insert: "כ" } });
    worst = 0;
    for (let i = 1; i <= 10; i += 1) {
      worst = Math.max(worst, costOf(view, { changes: { from: at + i, insert: "כ" } }).lines);
    }
    atMost("which typing on searches for nothing", worst, QUIET + 10 * PLACE);
    check("and a full comparison agrees", view.state.field(changes).hunks, fresh(view));
  }

  // ------------------------------------------------ and it is still right
  //
  // Few distinct lines and many repeats, so a common prefix can swallow the
  // common suffix and an edit can make a far-away line match again — the cases
  // where carrying what is known from one edit to the next could be wrong.
  {
    const rand = seeded(244);
    const int = (n) => Math.floor(rand() * n);
    const WORDS = ["", "", "א", "ב", "א ב", "#הערה[ג]"];
    const line = () => WORDS[int(WORDS.length)];
    const block = (n) => Array.from({ length: n }, line).join("\n");

    let steps = 0;
    let wrong = null;
    for (let round = 0; round < 60 && !wrong; round += 1) {
      const base = block(1 + int(40));
      const view = fakeView(base, 0, [changes]);
      // Half the rounds start from a baseline the document already differs from.
      view.dispatch({ effects: setBaseline.of(round % 2 ? block(1 + int(40)) : base) });

      for (let step = 0; step < 60 && !wrong; step += 1) {
        const len = view.state.doc.length;
        const kind = int(10);
        let spec;
        if (kind === 0) {
          // Put the baseline back whole.
          spec = { changes: { from: 0, to: len, insert: view.state.field(changes).baseline } };
        } else if (kind <= 2) {
          // Several ranges in one transaction, in document order.
          const cuts = [int(len + 1), int(len + 1), int(len + 1), int(len + 1)].sort((p, q) => p - q);
          spec = {
            changes: [
              { from: cuts[0], to: cuts[1], insert: block(int(3)) },
              { from: cuts[2], to: cuts[3], insert: rand() < 0.5 ? "\n" : line() },
            ],
          };
        } else {
          const from = int(len + 1);
          const to = Math.min(len, from + (rand() < 0.5 ? 0 : int(12)));
          const insert = ["", "\n", "א", line(), block(1 + int(4)), "\n" + line() + "\n"][int(6)];
          spec = { changes: { from, to, insert } };
        }
        view.dispatch(spec);
        steps += 1;
        const got = JSON.stringify(view.state.field(changes).hunks);
        const want = JSON.stringify(fresh(view));
        if (got !== want) {
          wrong = { round, step, spec, got, want, doc: view.text() };
        }
      }
    }
    check("the incremental comparison never disagrees with a full one", wrong, null);
    check("over every one of the random edits", steps, 3600);
  }

  // The same, where the documents are about as far apart as a search reaches —
  // which the walk above never is, forty lines being too few. Here the field
  // decides on every edit whether it still knows the answer or has to count
  // again, and one line edit too many or too few in what it believes is a
  // region drawn where marks belong, or marks where the region does.
  {
    const rand = seeded(256);
    const int = (n) => Math.floor(rand() * n);
    const base = Array.from({ length: 520 }, (_, i) => (i % 2 ? "" : `שורה ${i}`));
    const start = base.slice();
    for (let e = 0; e < 127; e += 1) start[6 + e * 4] = `שונה ${e}`;
    const view = fakeView(start.join("\n"), 0, [changes]);
    view.dispatch({ effects: setBaseline.of(base.join("\n")) });
    // Which line of the baseline each line of the document is, or -1 for a line
    // that was added: what lets the walk put a line back as it was after lines
    // have been added above it.
    const origin = base.map((_, i) => i);

    let counting = 0;
    let believing = 0;
    let marks = 0;
    let region = 0;
    let wrong = null;
    const STEPS = 900;
    for (let step = 0; step < STEPS && !wrong; step += 1) {
      const doc = view.state.doc;
      const cur = doc.toString().split("\n");
      const differing = [];
      const matching = [];
      const added = [];
      origin.forEach((o, i) => (o < 0 ? added : cur[i] === base[o] ? matching : differing).push(i));
      // Held near the bound, on a slow swing from one side of it to the other:
      // a line is changed while the document is nearer the baseline than the
      // swing says, and put back while it is further.
      const apart = 2 * differing.length + added.length;
      const far = apart > 256 + Math.round(24 * Math.sin(step / 40)) + int(5) - 2;
      const put = (i, text) => {
        const line = doc.line(i + 1);
        return { from: line.from, to: line.to, insert: text };
      };
      const one = () =>
        far
          ? ((i) => put(i, base[origin[i]]))(differing[int(differing.length)])
          : ((i) => put(i, `שונה ${step}.${i}`))(matching[int(matching.length)]);
      const kind = int(20);
      let spec;
      if (kind === 0 && (!far || added.length)) {
        // A line added, or an added one taken away, so that the two documents
        // stop lining up index for index.
        if (far) {
          const i = added[int(added.length)];
          const line = doc.line(i + 1);
          spec = { changes: { from: line.from, to: line.to + 1, insert: "" } };
          origin.splice(i, 1);
        } else {
          const i = int(cur.length - 1);
          spec = { changes: { from: doc.line(i + 1).from, insert: `חדשה ${step}\n` } };
          origin.splice(i, 0, -1);
        }
      } else if (kind === 1) {
        // A keystroke on some line, which may or may not have differed already.
        spec = { changes: { from: doc.line(1 + int(doc.lines)).to, insert: "ז" } };
      } else if (kind <= 3) {
        // Three lines in one transaction.
        const byLine = new Map();
        for (let n = 0; n < 3; n += 1) {
          const c = one();
          byLine.set(c.from, c);
        }
        spec = { changes: [...byLine.values()].sort((p, q) => p.from - q.from) };
      } else {
        spec = { changes: one() };
      }
      view.dispatch(spec);
      const field = view.state.field(changes);
      if (field.counted.since.empty) counting += 1;
      else believing += 1;
      if (field.hunks.length > 1) marks += 1;
      else region += 1;
      const got = JSON.stringify(field.hunks);
      const want = JSON.stringify(fresh(view));
      if (got !== want) wrong = { step, spec, got: got.slice(0, 200), want: want.slice(0, 200) };
    }
    check("at the edge of its reach the field never disagrees with a full comparison", wrong, null);
    check("over every one of these edits too", counting + believing, STEPS);
    ok("sometimes counting again and sometimes believing what it knew", counting > STEPS / 5 && believing > STEPS / 5);
    ok("sometimes drawing marks and sometimes the region", marks > STEPS / 5 && region > STEPS / 5);
  }
}
