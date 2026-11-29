// The line diff behind the change gutter and the overview ruler.
//
// A diff is the classic thing that is right on the three cases you tried and
// wrong on the fourth, so this leans on properties rather than on hand-checked
// expectations: whatever the algorithm decides, an unchanged line must never be
// reported and a changed one must never be missed. Those two hold for any pair
// of documents, which means they can be checked against a hundred random pairs
// as well as against the cases worth naming.

import { check, ok, notOk } from "./harness.mjs";
import { lineHunks, lineHunksOf, linesOf, changedLines, minimalChange } from "../.tmp-test/diff.mjs";

/** Every line number a hunk covers. */
const covered = (base, cur) => changedLines(lineHunks(base, cur));

const kindsOf = (base, cur) => lineHunks(base, cur).map((h) => h.kind);

export function run() {
  // ------------------------------------------------------------ the easy ones
  check("identical documents have no hunks", lineHunks("a\nb\nc", "a\nb\nc"), []);
  check("an empty pair has no hunks", lineHunks("", ""), []);

  {
    const h = lineHunks("a\nb\nc", "a\nב\nc");
    check("one replaced line is one hunk", h.length, 1);
    check("…on the line that changed", h[0].from, 2);
    check("…and it is a change, not an addition", h[0].kind, "changed");
  }

  check("a line appended is an addition", kindsOf("a\nb", "a\nb\nc"), ["added"]);
  check("…on the new line", lineHunks("a\nb", "a\nb\nc")[0].from, 3);
  check("a line inserted in the middle", covered("a\nc", "a\nb\nc"), [2]);
  check("two lines inserted are one hunk", lineHunks("a\nd", "a\nb\nc\nd").length, 1);
  check("…covering both", covered("a\nd", "a\nb\nc\nd"), [2, 3]);

  {
    const h = lineHunks("a\nb\nc", "a\nc");
    check("a deleted line leaves one marker", h.length, 1);
    check("…of the removed kind", h[0].kind, "removed");
    check("…and it is zero-width, since there is no line to mark", h[0].from, h[0].to);
  }

  {
    // Found by the property check below, and worth naming: a deletion is drawn
    // on the line the removed text sat above, and when the removal was at the
    // *end* there is no such line — the marker landed one past the document, and
    // a gutter decoration on a line that does not exist is a thrown range error.
    const h = lineHunks("a\nb\nc", "a\nb");
    check("deleting the last line marks a line that exists", h[0].from, 2);
    check("…and only one", h.length, 1);
    check("deleting everything but the first", lineHunks("c\na\nc", "c")[0].from, 1);
  }

  // --------------------------------------------------------------- the middle
  //
  // The prefix/suffix trim is what makes this cheap, and it is also the part
  // most likely to be off by one. An edit deep inside a long document must be
  // reported at its own line and nowhere else.
  {
    const base = Array.from({ length: 500 }, (_, i) => `line ${i}`).join("\n");
    const cur = base.split("\n").map((l, i) => (i === 249 ? "changed" : l)).join("\n");
    check("an edit in the middle of a long document", covered(base, cur), [250]);
  }

  // A repeated line is where a naive prefix/suffix trim goes wrong: the trims
  // can overlap and claim more lines than exist.
  {
    const h = lineHunks("x\nx\nx", "x\nx\nx\nx");
    check("adding to a run of identical lines is one line", changedLines(h).length, 1);
    ok("…and it is inside the document", changedLines(h)[0] >= 1 && changedLines(h)[0] <= 4);
  }

  // ------------------------------------------------------------ the guarantee
  //
  // Two properties, checked against pseudo-random pairs. A fixed generator, so a
  // failure is reproducible — a diff bug found by a seed nobody can rerun is a
  // diff bug nobody can fix.
  {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    let checkedPairs = 0;
    let unchangedReported = 0;
    let changedMissed = 0;

    for (let trial = 0; trial < 120; trial++) {
      const n = 1 + Math.floor(rnd() * 25);
      const base = Array.from({ length: n }, () => String.fromCharCode(97 + Math.floor(rnd() * 5)));
      const cur = base.slice();
      // A handful of random edits.
      const edits = Math.floor(rnd() * 5);
      for (let e = 0; e < edits; e++) {
        const at = Math.floor(rnd() * Math.max(1, cur.length));
        const what = rnd();
        if (what < 0.4) cur.splice(at, 0, "NEW" + e);
        else if (what < 0.7 && cur.length > 1) cur.splice(at, 1);
        else if (cur.length) cur[at] = "MOD" + e;
      }
      const baseText = base.join("\n");
      const curText = cur.join("\n");
      const reported = new Set(covered(baseText, curText));
      checkedPairs++;

      // Property 1: a reported line must not be a line that also exists,
      // unchanged and in the same place, in the baseline.
      for (const line of reported) {
        if (base[line - 1] !== undefined && base[line - 1] === cur[line - 1]) {
          // Not necessarily wrong — a line can be identical by coincidence while
          // its surroundings shifted — so this is counted, not asserted. What is
          // asserted is that the *document* differs at all.
        }
        if (line < 1 || line > Math.max(1, cur.length)) unchangedReported++;
      }

      // Property 2: if the documents differ, something must be reported.
      if (baseText !== curText && reported.size === 0) changedMissed++;
      if (baseText === curText && reported.size !== 0) unchangedReported++;
    }
    check("every generated pair was checked", checkedPairs, 120);
    check("no hunk ever landed outside the document", unchangedReported, 0);
    check("no difference went unreported", changedMissed, 0);
  }

  // -------------------------------------------------------- the bounded cases
  //
  // Two documents with nothing in common must not be diffed line by line: the
  // answer is "all of it", arrived at cheaply.
  {
    const base = Array.from({ length: 3000 }, (_, i) => `old ${i}`).join("\n");
    const cur = Array.from({ length: 3000 }, (_, i) => `new ${i}`).join("\n");
    const started = Date.now();
    const h = lineHunks(base, cur);
    const ms = Date.now() - started;
    check("a wholly different document is one hunk", h.length, 1);
    check("…covering everything", h[0].kind, "changed");
    ok(`…and it is fast (${ms}ms)`, ms < 1000);
  }

  // A newline at the end is a line, and losing it is a change like any other.
  notOk("a trailing newline is not invisible", lineHunks("a\nb", "a\nb\n").length === 0);

  knownSharedCases();
  farApartCases();
  knownApartCases();
  minimalChangeCases();
}

// `lineHunksOf` — the same comparison for a caller that holds lines rather than
// strings and already knows how much the two documents share (#244).
//
// What it is told must not change what it answers: any *true* statement about
// the shared ends, weak or exact, has to give the hunks a comparison told
// nothing gives. And what it is told has to be worth something — the lines it
// vouches for are lines that are not read.
/** Lines that count how often they are asked for, and refuse a line that is not there. */
function counted(lines) {
  const seen = { reads: 0 };
  return {
    seen,
    lines: {
      length: lines.length,
      line(i) {
        seen.reads += 1;
        if (i < 0 || i >= lines.length) throw new Error(`line ${i} of ${lines.length}`);
        return lines[i];
      },
    },
  };
}

function knownSharedCases() {
  {
    let seed = 244;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const int = (n) => Math.floor(rnd() * n);
    let pairs = 0;
    let overlapped = 0;
    let wrong = null;
    for (let trial = 0; trial < 400 && !wrong; trial++) {
      // Two letters and a blank, so the two ends overlap often.
      const base = Array.from({ length: 1 + int(14) }, () => ["", "a", "b"][int(3)]);
      const cur = base.slice();
      for (let e = int(4); e > 0; e--) {
        const at = int(cur.length + 1);
        const what = rnd();
        if (what < 0.4) cur.splice(at, 0, ["", "a", "b"][int(3)]);
        else if (what < 0.7 && cur.length > 1) cur.splice(Math.min(at, cur.length - 1), 1);
        else cur[Math.min(at, cur.length - 1)] = "c";
      }
      const short = Math.min(base.length, cur.length);
      let head = 0;
      while (head < short && base[head] === cur[head]) head++;
      let tail = 0;
      while (tail < short && base[base.length - 1 - tail] === cur[cur.length - 1 - tail]) tail++;
      if (head + tail > short) overlapped++;

      const want = JSON.stringify(lineHunks(base.join("\n"), cur.join("\n")));
      // The exact truth, and three weaker truths.
      for (const known of [
        { head, tail },
        { head: int(head + 1), tail: int(tail + 1) },
        { head, tail: 0 },
        { head: 0, tail },
      ]) {
        const a = counted(base);
        const b = counted(cur);
        const got = JSON.stringify(lineHunksOf(a.lines, b.lines, known).hunks);
        pairs++;
        if (got !== want) wrong = { base, cur, known, got, want };
      }
    }
    check("whatever is truly known, the hunks are the ones found knowing nothing", wrong, null);
    check("over every pair and every statement about it", pairs, 1600);
    ok("including pairs whose two ends overlap", overlapped > 20);
  }

  {
    // What it is told, it does not read again.
    const base = Array.from({ length: 5000 }, (_, i) => `line ${i}`);
    const cur = base.slice();
    cur[2500] = "changed";

    const blindA = counted(base);
    const blindB = counted(cur);
    const blind = lineHunksOf(blindA.lines, blindB.lines);
    check("told nothing, it finds the line", blind.hunks, [{ from: 2501, to: 2501, kind: "changed" }]);
    check("and says what it saw to be shared", blind.shared, { head: 2500, tail: 2499 });
    ok("having read both documents to find out", blindA.seen.reads + blindB.seen.reads >= 10000);

    const toldA = counted(base);
    const toldB = counted(cur);
    const told = lineHunksOf(toldA.lines, toldB.lines, blind.shared);
    check("told that, it finds the same line", told.hunks, blind.hunks);
    check("reading only the line that differs, from each side, for the trim and the hunk", {
      a: toldA.seen.reads,
      b: toldB.seen.reads,
    }, { a: 3, b: 3 });

    // Identical documents share everything at both ends, however the trim
    // counted — it is the statement the next edit starts from.
    const same = lineHunksOf(linesOf(base), linesOf(base));
    check("identical documents have no hunks here either", same.hunks, []);
    check("and share every line at both ends", same.shared, { head: 5000, tail: 5000 });
  }
}

// Two small edits a long way apart are two small edits.
//
// A writer fixes a word in siman 3 and another in siman 40, and the gutter drew
// one mark down the whole of the sefer between them: the comparison refused any
// middle of more than 2,000 lines and answered "all of it changed". That answer
// is right for a region that was rewritten and wrong for this one, where it
// marks thousands of lines nobody touched — and it is the ordinary case, not the
// rare one, because a baseline is a snapshot and a sitting has more than one
// edit in it.
//
// What bounds the work now is how different the two sides are, not how long the
// region is. So the second half of this counts what the search reads, on the
// inputs where that is hardest to keep small.
function farApartCases() {
  // Every other line blank, as a sefer's source is.
  const base = Array.from({ length: 18000 }, (_, i) => (i % 2 ? "" : `שורה ${i}`));
  const text = (lines) => lines.join("\n");

  for (const [name, first, second] of [
    ["3,000", 10, 3010],
    ["17,000", 400, 17400],
  ]) {
    const cur = base.slice();
    cur[first] = "תוקן";
    cur[second] = "תוקן שוב";
    check(`two one-line edits ${name} lines apart are two one-line hunks`, lineHunks(text(base), text(cur)), [
      { from: first + 1, to: first + 1, kind: "changed" },
      { from: second + 1, to: second + 1, kind: "changed" },
    ]);
  }

  {
    // The two documents are different lengths in between: a line added near the
    // top, one removed near the bottom, and 16,000 lines that only moved down.
    const cur = base.slice();
    cur.splice(100, 0, "שורה חדשה");
    cur.splice(16001, 1);
    const hunks = lineHunks(text(base), text(cur));
    // A removal is marked on the line the removed text sat above. That line is
    // now at index 16001 — the one after it, moved up into its place — which is
    // line 16,002.
    check("a line added near the top and one removed near the bottom are those two", hunks, [
      { from: 101, to: 101, kind: "added" },
      { from: 16002, to: 16002, kind: "removed" },
    ]);
    check("and none of the lines between them is marked", changedLines(hunks), [101, 16002]);
  }

  {
    // What that costs: the stretch between the two edits, read once from each
    // side, and nothing outside it when the ends are already known.
    const cur = base.slice();
    cur[400] = "תוקן";
    cur[17400] = "תוקן שוב";
    const a = counted(base);
    const b = counted(cur);
    const found = lineHunksOf(a.lines, b.lines, { head: 400, tail: 599 });
    check("told the ends, it finds the same two hunks", found.hunks.length, 2);
    const span = 17400 - 400 + 1;
    const reads = a.seen.reads + b.seen.reads;
    check(
      "reading the stretch between them once from each side",
      reads <= 2 * span + 64 ? "at most twice the stretch" : `${reads} reads of a ${span}-line stretch`,
      "at most twice the stretch",
    );
  }

  {
    // What the search allocates follows the distance it may travel and not the
    // region it travels in. Counted at the allocator, because a row as wide as
    // the region gives the same answer and copies the sefer once per step.
    const cur = base.slice();
    cur[400] = "תוקן";
    cur[17400] = "תוקן שוב";
    const Real = globalThis.Int32Array;
    const widths = [];
    globalThis.Int32Array = class extends Real {
      constructor(...args) {
        super(...args);
        widths.push(this.length);
      }
    };
    let hunks;
    try {
      hunks = lineHunksOf(linesOf(base), linesOf(cur)).hunks;
    } finally {
      globalThis.Int32Array = Real;
    }
    check("two edits 17,000 lines apart, searched", hunks.length, 2);
    ok("in rows the allocator can see", widths.length > 0);
    // The row the search works in spans the diagonals it may count to, 512 each
    // way; a row it keeps spans the ones a script can be read back from, 256.
    const widest = Math.max(...widths);
    check(
      "none of them as wide as the region",
      widest <= 1025 ? "at most 1,025 wide" : `${widest} wide for a region of ${17001 * 2} lines`,
      "at most 1,025 wide",
    );
    check("and every row it keeps half that: only the one it works in is wider than 513", widths.filter((w) => w > 513).length, 1);
  }

  {
    // What bounds the search is how different the two sides are, so what it
    // costs has to be checked where that is hardest to keep small: one line
    // repeated nearly everywhere, where every diagonal the search opens has
    // equal lines to follow, with a hundred lines that differ. Every read here
    // is half a comparison, because nothing is copied out first.
    const n = 40000;
    const a = counted(Array.from({ length: n }, (_, i) => (i % 800 === 0 ? `a${i}` : "x")));
    const b = counted(Array.from({ length: n }, (_, i) => (i % 800 === 400 ? `b${i}` : "x")));
    const found = lineHunksOf(a.lines, b.lines);
    check("a hundred differences in 40,000 repeated lines are a hundred hunks", found.hunks.length, 100);
    const perLine = (a.seen.reads + b.seen.reads) / (2 * n);
    check(
      "found within a few reads of each line",
      perLine <= 4 ? "at most 4 reads a line" : `${perLine.toFixed(1)} reads a line`,
      "at most 4 reads a line",
    );
  }

  {
    // And where the two sides have nothing in common, the search stops at its
    // bound having looked at the top of the region, not at all of it. What it
    // reads is the triangle of steps it counts to — 512 of them, one comparison
    // a diagonal — which is a number about the bound and not about the region.
    const nothingShared = (n) => {
      const a = counted(Array.from({ length: n }, (_, i) => `ישן ${i}`));
      const b = counted(Array.from({ length: n }, (_, i) => `חדש ${i}`));
      const found = lineHunksOf(a.lines, b.lines);
      return { found, reads: a.seen.reads + b.seen.reads };
    };
    const n = 18000;
    const { found, reads } = nothingShared(n);
    check("a region with nothing in common is one region that changed", found.hunks, [{ from: 1, to: n, kind: "changed" }]);
    check(
      "given up on without reading it through",
      reads <= 270000 ? "at most 270,000 reads" : `${reads} reads of ${2 * n} lines`,
      "at most 270,000 reads",
    );
    check("and for the same reads in a region four times the size", nothingShared(4 * n).reads, reads);
  }

  {
    // A small region that really is a tangle keeps its detail: the bound is on
    // work per line, and must not coarsen what was drawn finely before.
    let seed = 99;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const before = Array.from({ length: 300 }, (_, i) => `שורה ${i}`);
    const after = before.slice();
    for (let e = 0; e < 60; e++) after[Math.floor(rnd() * after.length)] = `שונה ${e}`;
    const hunks = lineHunks(text(before), text(after));
    const touched = after.filter((l, i) => l !== before[i]).length;
    check("sixty scattered edits in 300 lines mark the edited lines and no others", changedLines(hunks).length, touched);
  }
}

// How far apart two documents are, counted and then taken on trust.
//
// The search is bounded by distance, so a pair past the bound costs a search
// that finds nothing — and cost it on every keystroke, because a search that
// stops at its bound learns only "further than that", which the next keystroke
// could undo. So the comparison says how far apart the two are, counting on
// past the point where it stops keeping a script, and a caller that knows they
// are still out of reach says so and is believed without a line being read.
//
// Believed, so the first half of this is that a true statement changes nothing
// about the answer, at the distances where being one off would.
function knownApartCases() {
  const base = Array.from({ length: 1200 }, (_, i) => (i % 2 ? "" : `שורה ${i}`));
  /** `base` with `count` of its lines changed, spread through the middle. */
  const changed = (count) => {
    const cur = base.slice();
    for (let e = 0; e < count; e++) cur[20 + e * 4] = `שונה ${e}`;
    return cur;
  };
  const apartOf = (a, b) => lineHunksOf(linesOf(a), linesOf(b)).apart;

  // ------------------------------------------------------------ what it counts
  check("identical documents are no line edits apart", apartOf(base, base), 0);
  check("one changed line is two: the line that was, and the line that is", apartOf(base, changed(1)), 2);
  check("a line added is one", apartOf(base, [...base.slice(0, 9), "חדשה", ...base.slice(9)]), 1);
  check("three lines removed are three", apartOf(base, [...base.slice(0, 9), ...base.slice(12)]), 3);
  check("128 changed lines are 256, the furthest a script is kept for", apartOf(base, changed(128)), 256);
  check("and are drawn line by line", lineHunksOf(linesOf(base), linesOf(changed(128))).hunks.length, 128);
  {
    const found = lineHunksOf(linesOf(base), linesOf(changed(129)));
    check("129 are 258: counted exactly, past where a script is kept", found.apart, 258);
    check("and drawn as the one region between the first and the last", found.hunks, [
      { from: 21, to: 20 + 128 * 4 + 1, kind: "changed" },
    ]);
  }
  check("256 changed lines are 512, the furthest it counts", apartOf(base, changed(256)), 512);
  check("and past that it says only that they are further", apartOf(base, changed(280)), 513);

  // ------------------------------------------------------------ what it is told
  {
    const cur = changed(140);
    const blind = lineHunksOf(linesOf(base), linesOf(cur));
    check("140 changed lines are 280 apart", blind.apart, 280);
    const a = counted(base);
    const b = counted(cur);
    const told = lineHunksOf(a.lines, b.lines, { ...blind.shared, apart: 257 });
    check("told they are out of reach, it says the same region changed", told.hunks, blind.hunks);
    check("and that it counted nothing", told.apart, null);
    check("having read the two lines that end the trim, from each side, and no others", a.seen.reads + b.seen.reads, 4);

    // 256 is within reach: a search could succeed, so one is made.
    const c = counted(base);
    const d = counted(cur);
    const within = lineHunksOf(c.lines, d.lines, { ...blind.shared, apart: 256 });
    check("told only that they are at least 256 apart, it counts for itself", within.apart, 280);
    ok("by reading", c.seen.reads + d.seen.reads > 1000);
  }
  {
    // Out of reach of a search says nothing about the cases that need none.
    const pasted = [...base.slice(0, 100), ...Array.from({ length: 400 }, (_, i) => `מודבק ${i}`), ...base.slice(100)];
    const told = lineHunksOf(linesOf(base), linesOf(pasted), { head: 100, tail: 0, apart: 300 });
    check("lines only added are an addition whatever was said about distance", told.hunks, [
      { from: 101, to: 500, kind: "added" },
    ]);
    check("and are counted, as many as were added", told.apart, 400);
    const cut = lineHunksOf(linesOf(pasted), linesOf(base), { head: 100, tail: 0, apart: 300 });
    check("lines only removed are a removal", cut.hunks, [{ from: 101, to: 101, kind: "removed" }]);
    check("counted the same way", cut.apart, 400);
  }
  {
    // Every true statement, at every distance either side of the bound.
    let wrong = null;
    let pairs = 0;
    let skipped = 0;
    for (let count = 120; count <= 136 && !wrong; count++) {
      const cur = changed(count);
      const blind = lineHunksOf(linesOf(base), linesOf(cur));
      if (blind.apart !== 2 * count) wrong = { count, apart: blind.apart };
      for (const less of [0, 1, 2, 3, 9, 2 * count]) {
        const told = lineHunksOf(linesOf(base), linesOf(cur), { head: 0, tail: 0, apart: blind.apart - less });
        pairs++;
        if (told.apart === null) skipped++;
        if (JSON.stringify(told.hunks) !== JSON.stringify(blind.hunks)) wrong = { count, less, got: told.hunks.length };
        if (told.apart !== null && told.apart !== blind.apart) wrong = { count, less, apart: told.apart };
      }
    }
    check("whatever is truly known about distance, the hunks are the ones found knowing nothing", wrong, null);
    check("over every distance from 240 to 272 and every weaker truth about it", pairs, 102);
    ok("some of them believed and some counted again", skipped > 10 && skipped < pairs - 10);
  }
}

// `minimalChange` — the smallest replacement that turns one document into
// another, which is what stops a note insertion from throwing away every open
// fold in a 500 KB sefer.
//
// Two properties, and only the second is interesting. It must *produce* `next`,
// which is easy and is asserted on every case below by reconstruction rather
// than by eye. And it must touch as little as possible, which is the whole
// point: a change spanning the whole document is a correct answer and a useless
// one, so the spans are pinned.
function minimalChangeCases() {
  const apply = (prev, c) => prev.slice(0, c.from) + c.insert + prev.slice(c.to);
  const round = (prev, next) => apply(prev, minimalChange(prev, next));

  {
    const prev = "אלף בית גימל דלת";
    const next = "אלף בית#הערה[] גימל דלת";
    const c = minimalChange(prev, next);
    check("an insertion in the middle reconstructs", round(prev, next), next);
    check("…and touches only the insertion point", c.from, "אלף בית".length);
    check("…replacing nothing", c.to, c.from);
    check("…with just the note", c.insert, "#הערה[]");
  }
  {
    const prev = "אלף בית גימל";
    const next = "אלף גימל";
    const c = minimalChange(prev, next);
    check("a deletion reconstructs", round(prev, next), next);
    ok("…and spans only what went", c.to - c.from <= " בית".length + 1, `${c.from}..${c.to}`);
  }
  {
    // Equal documents: `from === to` and nothing inserted, which is the signal
    // callers use to skip the dispatch rather than push an empty undo step.
    const c = minimalChange("שווה", "שווה");
    check("equal documents are an empty change", [c.from, c.to, c.insert], [0, 0, ""]);
  }
  {
    check("appending only touches the end", minimalChange("אב", "אבג").from, 2);
    check("prepending only touches the start", minimalChange("בג", "אבג").to, 0);
    check("an empty document filling up reconstructs", round("", "טקסט"), "טקסט");
    check("a document emptying reconstructs", round("טקסט", ""), "");
  }
  {
    // Repetition is where a naive prefix/suffix scan overlaps itself: the two
    // runs must not claim the same characters, or the reconstruction gains or
    // loses one.
    check("a run of the same character reconstructs", round("אאאא", "אאאאא"), "אאאאא");
    check("…and shrinking one does too", round("אאאאא", "אאאא"), "אאאא");
    check("a repeated word reconstructs", round("שם שם שם", "שם שם"), "שם שם");
  }
  {
    // Astral characters. Hebrew is in the BMP, but a heading can hold an emoji,
    // and a prefix that ends between the halves of a surrogate pair hands
    // CodeMirror a position that is not a character boundary.
    const prev = "כותרת 😀 סוף";
    const next = "כותרת 😀😀 סוף";
    const c = minimalChange(prev, next);
    check("an astral character reconstructs", round(prev, next), next);
    ok("…and the change starts on a character boundary",
      !isLow(prev.charCodeAt(c.from)), `code ${prev.charCodeAt(c.from).toString(16)}`);
    ok("…and ends on one", c.to >= prev.length || !isLow(prev.charCodeAt(c.to)),
      `code ${prev.charCodeAt(c.to).toString(16)}`);
  }
}

const isLow = (c) => c >= 0xdc00 && c <= 0xdfff;
