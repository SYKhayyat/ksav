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

import { check, fakeView } from "./harness.mjs";
import { Text } from "@codemirror/state";
import { changes, setBaseline } from "../.tmp-test/changes.mjs";
import { lineHunks } from "../.tmp-test/diff.mjs";
import { sefer, SEFER_810 } from "../tools/seferfixture.mjs";

/**
 * Count what is read out of any CodeMirror document while this is running.
 *
 * `chars` is text copied out (`sliceString`, and so `toString`), `lines` is
 * lines looked up or iterated. Nested calls are counted once: a branch node
 * answers `sliceString` by asking its children.
 */
function meter() {
  const tally = { chars: 0, lines: 0 };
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
      return real.apply(this, args);
    };
  const walking = (real) =>
    function (...args) {
      const cursor = real.apply(this, args);
      const next = cursor.next;
      cursor.next = function (...a) {
        const step = next.apply(this, a);
        if (!this.done) {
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
    let worst = 0;
    for (let i = 0; i < 5; i += 1) {
      worst = Math.max(worst, costOf(view, { changes: { from: at + i, insert: "ז" } }).lines);
    }
    check("typing 17,000 lines below an earlier edit marks the two lines", view.state.field(changes).hunks, [
      { from: 400, to: 400, kind: "changed" },
      { from: 17400, to: 17400, kind: "changed" },
    ]);
    atMost("and reads the stretch between them once, not the document twice", worst, span + 64);
  }

  // A baseline that is another document altogether. The comparison searches,
  // finds no script within its bound and says the whole region changed — having
  // looked at the top of the document, where a bounded search stays, and not at
  // all of it.
  {
    const view = fakeView(big, 0, [changes]);
    view.dispatch({ effects: setBaseline.of(big.split("\n").map((l, i) => `אחר ${i} ${l}`).join("\n")) });
    const at = view.state.doc.line(9000).from;
    const c = costOf(view, { changes: { from: at, insert: "ח" } });
    check("against a wholly different baseline the whole document is one changed region", view.state.field(changes).hunks, [
      { from: 1, to: lines, kind: "changed" },
    ]);
    atMost("found out by looking at a few hundred lines, each once", c.lines, 2000);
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
}
