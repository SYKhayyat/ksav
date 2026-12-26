// The caret's order across a mixed-direction line.
//
// CodeMirror's own character motion steps from one bidi span into the span
// whose edge it touches, and at the edge of an English word or a number inside
// a Hebrew line the same visual gap is the end of one span and the start of
// the other. Moving from the gap back into the word can loop for ever. Here
// we instead number every offset of the line and order the offsets by the
// visual row they occupy.

import { check, ok } from "./harness.mjs";
import { visualOrder } from "../.tmp-test/visualorder.mjs";
import { __test as viewTest } from "@codemirror/view";

export function run() {
  // An RTL line holding an English word: שלום hello עולם, offsets 0..15.
  const mixed = [
    { from: 0, to: 5, level: 1 },
    { from: 5, to: 10, level: 2 },
    { from: 10, to: 15, level: 1 },
  ];
  check(
    "the English word in a Hebrew line is walked left to right",
    visualOrder(15, mixed, true),
    [15, 14, 13, 12, 11, 5, 6, 7, 8, 9, 10, 4, 3, 2, 1, 0],
  );
  // The same line with a number: שלום 123 עולם, offsets 0..13.
  const numbered = [
    { from: 0, to: 5, level: 1 },
    { from: 5, to: 8, level: 2 },
    { from: 8, to: 13, level: 1 },
  ];
  check(
    "a number inside a Hebrew line is walked left to right",
    visualOrder(13, numbered, true),
    [13, 12, 11, 10, 9, 5, 6, 7, 8, 4, 3, 2, 1, 0],
  );
  // And an LTR line ending in a Hebrew word: hello שלום, offsets 0..10.
  const trailing = [
    { from: 0, to: 6, level: 0 },
    { from: 6, to: 10, level: 1 },
  ];
  check(
    "a Hebrew word at the end of an English line is walked right to left",
    visualOrder(10, trailing, false),
    [0, 1, 2, 3, 4, 5, 10, 9, 8, 7, 6],
  );
  check(
    "a plain Hebrew line is simply reverse order",
    visualOrder(5, [{ from: 0, to: 5, level: 1 }], true),
    [5, 4, 3, 2, 1, 0],
  );
  check(
    "a plain English line is forward order",
    visualOrder(5, [{ from: 0, to: 5, level: 0 }], false),
    [0, 1, 2, 3, 4, 5],
  );
  check("an empty line has one caret position", visualOrder(0, [], true), [0]);
  check(
    "runs that do not cover the line are refused",
    visualOrder(10, [{ from: 0, to: 5, level: 1 }], true),
    null,
  );
  ok(
    "every offset appears exactly once",
    (() => {
      const got = visualOrder(15, mixed, true);
      return !!got && got.length === 16 && new Set(got).size === 16;
    })(),
  );
  // view.bidiSpans returns its spans in visual order, and on a line whose
  // bidi runs nest (an English word with a number in a Hebrew line, or a
  // Hebrew word with a number inside an English line) that order is not the
  // logical order of the runs. A line whose spans are not logically tiled must
  // still be walked: returning null here silently hands the arrow keys back to
  // CodeMirror's own span-edge stepping, which is what this module exists to
  // replace.
  {
    const line = "a שלום 123 b";
    const spans = viewTest.computeOrder(line, 0, []).map((s) => ({ from: s.from, to: s.to, level: s.level }));
    check(
      "a number inside a Hebrew word inside an English line",
      visualOrder(line.length, spans, false),
      [0, 1, 7, 8, 9, 10, 6, 5, 4, 3, 2, 11, 12],
    );
  }
  {
    const line = "a אב 123 גד z";
    const spans = viewTest.computeOrder(line, 0, []).map((s) => ({ from: s.from, to: s.to, level: s.level }));
    const got = visualOrder(line.length, spans, false);
    ok("runs from the bidi pass are not refused for not tiling in array order", got !== null, String(got));
    ok(
      "and every offset is still visited once",
      !!got && got.length === line.length + 1 && new Set(got).size === got.length,
      String(got),
    );
  }
}
