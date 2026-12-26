// What searching a sefer-sized document costs.
//
// `findIn` folds every line of the source — and, for the page scope, every page
// — into the normal form matching uses. The fold was a `normalize("NFKD")` and
// a `toLowerCase` per character, so a 634 KB sefer paid for a million and a
// half string operations per query: **664 ms** for one search in node, which is
// six whole-document scans to answer a question a writer asks on every
// keystroke of the find drawer.
//
// Plain Latin and the Hebrew block — the letters and points a sefer is written
// in — need neither a normalise nor a case call, and are folded straight away.
// Held against a scan of the same document, in the same process.

import { ok } from "./harness.mjs";
import { quickest, withinScans } from "./costs.mjs";
import { findIn } from "../.tmp-test/find.mjs";
import { scanFromScratch } from "../.tmp-test/spans.mjs";
import { sefer } from "../tools/seferfixture.mjs";

export function run() {
  const text = sefer(810);
  const oneScan = quickest(() => scanFromScratch(text), 3);
  let hits = 0;
  const cost = quickest(() => {
    hits = findIn(text, null, "עיין", { scope: "source", limit: 500 }).hits.length;
  }, 3);
  ok("the sefer has hits to find", hits === 500);
  withinScans("searching a sefer costs a couple of scans, not six", cost, oneScan, 3);
}
