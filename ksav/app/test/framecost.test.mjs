// What it costs to ask which frames a place is in.
//
// `framesAt(scan, pos)` and `ctxAt(scan, pos)` walked the frame list from its
// top to `pos`, which is nothing for a caret and a great deal for a caller that
// asks about every node in a document. The orphan lint is that caller: once per
// `פריט` and `תא`, each time from the top, 600 ms after every pause in typing.
// It grew with the square of the document — 0.5 ms at 78 KB, 30 ms at 634 KB,
// 125 ms at 1.3 MB — and at sefer size it cost five scans of the document to
// say that nothing was wrong.
//
// Counted, as `changecost.test.mjs` counts and for its reason: the scan handed
// in here has a frame list that tallies every element taken out of it, and the
// claim is that a lint over the whole sefer reads the list a few times over
// and then a few dozen frames per item, not the list once per item. It is also timed against a scan of the same document in
// the same process, because a count on the frame list cannot see what is done
// with a frame once it is out.
//
// The other half holds the answer still. The lookups lean on frames nesting, so
// they are held against the walk they replaced at every position of a few
// hundred documents of bracket soup, as the lexer scans them and as the same
// facts come back over the wire — and against a frame list that does *not*
// nest, which only the wire could deliver and which must still be answered the
// way the walk answers it.

import { check, ok } from "./harness.mjs";
import { atMost, counting, quickest, withinScans } from "./costs.mjs";
import { soup, stream } from "./soup.mjs";
import { scan, scanFromScratch, framesAt, ctxAt, frameParents, hydrateScan } from "../.tmp-test/spans.mjs";
import { serviceOf } from "../tools/scanwire.mjs";
import { orphanChildren } from "../.tmp-test/mode.mjs";
import { sefer } from "../tools/seferfixture.mjs";

/** The definition: every frame before `pos`, asked whether it still holds it. */
function framesTheLongWay(frames, pos) {
  return frames.filter((f) => f.open < pos && pos <= f.close);
}

/** A copy of a scan whose frame list counts what is read out of it. */
function countedFrames(s) {
  const seen = { reads: 0 };
  return { seen, scan: { ...s, frames: counting(s.frames, seen) } };
}

export function run() {
  // ------------------------------------------------ the lint over a sefer
  //
  // Stated against the size of the frame list, so the ceiling moves with the
  // document and not with the number of items and cells in it.
  const lintOver = (sections) => {
    const text = sefer(sections);
    const c = countedFrames(scan(text));
    frameParents(c.scan);
    const parents = c.seen.reads;
    const found = orphanChildren(text, c.scan);
    const asked = c.scan.nodes.filter((n) => n.name === "פריט" || n.name === "תא").length;
    return {
      text, c, found, asked,
      passes: parents / c.scan.frames.length,
      perItem: (c.seen.reads - parents) / asked,
    };
  };

  const small = lintOver(101);
  const large = lintOver(810);
  ok("the fixture has items and cells to ask about", small.asked >= 300 && large.asked >= 3000);
  check("and none of them is an orphan", [small.found.length, large.found.length], [0, 0]);
  atMost("the parents of a sefer's frames are worked out in a few passes over them", large.passes, 6, "passes");
  atMost("after which an item's frames are found in a few dozen reads", small.perItem, 40, "reads an item");
  atMost("and in a sefer eight times the size, a few dozen still", large.perItem, 40, "reads an item");

  // Asked again of the same scan — the next lint of an unchanged document, or
  // the next asker — the parents are already worked out.
  {
    const before = large.c.seen.reads;
    frameParents(large.c.scan);
    check("asked for again, the parents are not worked out again", large.c.seen.reads - before, 0);
  }

  {
    const found = orphanChildren("#רשימה(פריט[א])\n".repeat(50) + "יתום: #פריט[בודד]\n" + "#טבלה(עמודות: 1, תא[ב])\n".repeat(50));
    check("an orphan among a hundred that are not is still the one found", found.map((o) => o.name), ["פריט"]);
  }

  // ------------------------------------------------ what the count cannot see
  //
  // A fresh scan every round, as an edit makes one, so the parents are worked
  // out each time and what is timed is a whole lint.
  {
    const text = sefer(810);
    const oneScan = quickest(() => scanFromScratch(text));
    const scans = Array.from({ length: 5 }, (_, r) => scan(text + " ".repeat(r + 101)));
    const lint = quickest((r) => orphanChildren(scans[r].text, scans[r]));
    withinScans("the orphan lint over a sefer costs less than one scan of it", lint, oneScan, 1);
  }

  // ------------------------------------------------ and the frames are the frames
  {
    const next = stream(238);
    let wrong = null;
    let asked = 0;
    const met = { deep: 0, unclosed: 0, statements: 0, wire: 0 };
    for (let d = 0; d < 300; d += 1) {
      const text = soup(next, 8 + Math.floor(next() * 40));
      const local = scan(text);
      // Every fourth document also goes out over the wire and comes back.
      const scans = d % 4 === 0 ? [local, hydrateScan(text, JSON.parse(JSON.stringify(serviceOf(scanFromScratch(text)))))] : [local];
      if (scans.length > 1) met.wire += 1;
      if (local.frames.some((f) => f.close === text.length)) met.unclosed += 1;
      if (local.frames.some((f) => text[f.open] === "#")) met.statements += 1;
      for (const s of scans) {
        if (frameParents(s) === null && !wrong) wrong = { text, why: "the lexer's frames were taken not to nest" };
        for (let pos = 0; pos <= text.length + 1; pos += 1) {
          const want = framesTheLongWay(s.frames, pos);
          const got = framesAt(s, pos);
          asked += 1;
          if (want.length >= 3) met.deep += 1;
          const same = got.length === want.length && got.every((f, i) => f === want[i]);
          const ctx = want.length ? want[want.length - 1].ctx : "content";
          if (!wrong && (!same || ctxAt(s, pos) !== ctx)) {
            wrong = { text, pos, got: got.map((f) => f.open), want: want.map((f) => f.open), ctx: [ctxAt(s, pos), ctx] };
          }
        }
      }
    }
    check(
      "the soup held deep nesting, unclosed frames, statements and wire scans",
      { deep: met.deep > 100, unclosed: met.unclosed > 30, statements: met.statements > 30, wire: met.wire > 30 },
      { deep: true, unclosed: true, statements: true, wire: true },
    );
    ok("thousands of places were asked about", asked > 5000);
    check("and each one's frames and context are the walk's", wrong, null);
  }

  // ------------------------------------------------ frames that do not nest
  //
  // Not a document: no text scans to this. It is what a scan handed in from
  // outside could hold, and the answer has to be the walk's, not a guess.
  {
    const frame = (open, close, ctx) => ({ open, close, ctx, name: "" });
    const crossing = { frames: [frame(0, 10, "content"), frame(4, 20, "code"), frame(6, 8, "content"), frame(30, 40, "code")] };
    check("frames that cross are seen to", frameParents(crossing), null);
    let wrong = null;
    for (let pos = 0; pos <= 42 && !wrong; pos += 1) {
      const want = framesTheLongWay(crossing.frames, pos);
      const got = framesAt(crossing, pos);
      const ctx = want.length ? want[want.length - 1].ctx : "content";
      if (JSON.stringify(got) !== JSON.stringify(want) || ctxAt(crossing, pos) !== ctx) wrong = { pos, got, want };
    }
    check("and are still answered the way the walk answers", wrong, null);

    const outOfOrder = { frames: [frame(5, 9, "content"), frame(2, 3, "code")] };
    check("frames out of order are seen to as well", frameParents(outOfOrder), null);
    const nested = { frames: [frame(0, 10, "content"), frame(2, 10, "code"), frame(3, 5, "content"), frame(12, 14, "code")] };
    check("and frames that nest have their parents", Array.from(frameParents(nested)), [-1, 0, 1, -1]);
  }
}
