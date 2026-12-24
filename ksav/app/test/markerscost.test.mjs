// What matching the printed markers to the notes costs on a sefer with many
// notes.
//
// The notes drawer redraws on a keystroke. Its chip is the glyph the page
// printed, which the engine returns paired with an offset in the prose, and
// `notes.markersFor` decides which note each pair belongs to: the innermost
// note whose body range contains the offset, and the earliest pair for it.
//
// It asked every note about every mark — notes × marks. On a sefer with
// thousands of notes that is tens of millions of comparisons on each redraw:
// measured on the module, 4,000 notes and 4,000 marks took 418 ms, 8,000 took
// 6.7 s. The answer is a sweep over both lists in position order, so each list
// is read once.
//
// Held two ways: the sweep gives the same answer as the pairwise rule on
// documents of nested and overlapping notes, and it reads each note a constant
// number of times however many marks arrive.

import { check, ok } from "./harness.mjs";
import { quickest, withinScans } from "./costs.mjs";
import { markersFor } from "../.tmp-test/notes.mjs";
import { scanFromScratch } from "../.tmp-test/spans.mjs";
import { SEFER_810, sefer } from "../tools/seferfixture.mjs";

/** The rule as it was written: every note against every mark. */
function pairwise(items, marks) {
  const best = new Map();
  for (const mark of marks) {
    let innermost = null;
    for (const n of items) {
      if (!n.hasBody || mark.at < n.bodyFrom || mark.at >= n.bodyTo) continue;
      if (!innermost || n.depth > innermost.depth) innermost = n;
    }
    if (!innermost) continue;
    const held = best.get(innermost);
    if (!held || mark.at < held.at) best.set(innermost, mark);
  }
  return items.map((n) => best.get(n)?.marker ?? null);
}

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s >>> 8;
  };
}

export function run() {
  // --------------------------------------- the same answer as the pairwise rule
  {
    const next = rng(0x5eed);
    let held = 0;
    for (let round = 0; round < 200; round++) {
      // A laminar family of body ranges, with some marks inside the deepest
      // ones and some outside every note; occasionally two notes share a body
      // start or depth, the tie the rule has to settle by list order.
      const items = [];
      let at = 0;
      const count = 1 + next() % 12;
      for (let i = 0; i < count; i++) {
        at += next() % 8;
        const width = 2 + next() % 20;
        const depth = items.length && next() % 3 === 0 ? items[items.length - 1].depth + 1 : next() % 4;
        const hasBody = next() % 5 !== 0;
        items.push({
          bodyFrom: at,
          bodyTo: hasBody ? at + width : at,
          hasBody,
          depth,
          marker: String.fromCharCode(0x5d0 + (next() % 22)),
        });
      }
      const marks = Array.from({ length: next() % 20 }, () => ({ at: next() % 120, marker: "x" }));
      const got = markersFor(items, marks);
      const want = pairwise(items, marks);
      check(`sweep agrees with the pairwise rule (round ${round})`, got, want);
      held++;
    }
    ok("the rule was exercised", held === 200);
  }

  // --------------------------------------- each note is read, not re-read per mark
  {
    const notes = [];
    for (let i = 0; i < 3000; i++) {
      notes.push({ bodyFrom: i * 20 + 10, bodyTo: i * 20 + 18, hasBody: true, depth: 0, marker: "א" });
    }
    const marks = Array.from({ length: 3000 }, (_, i) => ({ at: i * 20 + 10, marker: "א" }));
    let reads = 0;
    const counted = new Proxy(notes, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    const got = markersFor(counted, marks);
    check("the notes list is read about once, not once per mark", reads <= notes.length * 3 ? "linear" : reads, "linear");
    check("every note still gets its marker", got.every((m) => m === "א"), true);
  }

  // --------------------------------------------------------- and the time
  {
    const text = SEFER_810;
    const oneScan = quickest(() => scanFromScratch(text));
    const items = Array.from({ length: 4860 }, (_, i) => ({
      bodyFrom: i * 20 + 10,
      bodyTo: i * 20 + 18,
      hasBody: true,
      depth: 0,
      marker: "א",
    }));
    const marks = items.map((n) => ({ at: n.bodyFrom, marker: "א" }));
    const cost = quickest(() => markersFor(items, marks));
    withinScans("4860 notes and their markers cost a few scans, not hundreds", cost, oneScan, 40);
    check("and the sefer fixture is the size the audit measures", sefer(810).length, text.length);
  }
}
