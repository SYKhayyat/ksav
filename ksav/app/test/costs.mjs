// The instruments the cost fences share.
//
// A cost fence that times a keystroke moves with the machine; one that counts
// what was taken out of the document does not. So the first instrument is a
// meter on CodeMirror's `Text` itself — every way there is to get text out of
// one — and a fence built on it does not depend on which of them the code under
// test happens to use.
//
// A count cannot see work done on what was read, so the second is a stopwatch
// that is never read as milliseconds: the quickest of several rounds, stated as
// a multiple of a scan of the same document in the same process.

import { Text } from "@codemirror/state";
import { check } from "./harness.mjs";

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
export function meter() {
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

/** The quickest of several rounds: noise only ever adds. */
export function quickest(fn, rounds = 5) {
  let best = Infinity;
  for (let r = 0; r < rounds; r += 1) {
    const began = performance.now();
    fn(r);
    best = Math.min(best, performance.now() - began);
  }
  return best;
}

/** `check`, for a ceiling — so a red one prints what was measured and not `false`. */
export function atMost(name, measured, ceiling, unit) {
  const held = `at most ${ceiling} ${unit}`;
  check(name, measured <= ceiling ? held : `${Number.isInteger(measured) ? measured : measured.toFixed(1)} ${unit}`, held);
}

/** The same, for a time stated as a multiple of one scan. */
export function withinScans(name, cost, oneScan, ceiling) {
  atMost(name, cost / oneScan, ceiling, "scans");
}

/**
 * A list that tallies every element taken out of it, in `seen.reads`.
 *
 * For the lists a scan hands out: what a consumer reads of them is the work it
 * does per document, and a pass it makes twice shows as twice the count.
 */
export function counting(list, seen) {
  return new Proxy(list, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) seen.reads += 1;
      return Reflect.get(target, key, receiver);
    },
  });
}

/**
 * Tally what is read out of one list of a scan the code under test will find
 * for itself, until `stop()`.
 *
 * For code that takes a document and asks for its scan: the scan is the
 * memoised one, so the list is swapped in place and put back afterwards.
 */
export function countedIn(scan, list) {
  const real = scan[list];
  const seen = { reads: 0 };
  scan[list] = counting(real, seen);
  return {
    seen,
    length: real.length,
    stop() {
      scan[list] = real;
    },
  };
}
