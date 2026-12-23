// The pane refresh, and the scan it no longer takes (#219).
//
// # The finding
//
// `npm run bench` at the size a sefer actually is (634 KB, ~993 pages) reported a
// keystroke costing ~86 ms of main thread *every 200 ms of typing*: `spans.scan`
// (~55 ms) plus the notes index (~31 ms), paid by the two panes a writer keeps
// open while writing. The panes were debounced, which changed *when* the cost
// landed and not what it was — and the app already had a shared, off-thread scan
// (`scanmemo.ts`) that every other consumer used. The panes were the one place
// that walked the document itself (`ksav-lang.ts`'s `outline`, `notes.ts`'s
// `notesIn`), each calling `spans.scan` on the typing thread.
//
// # What this file holds
//
// Two things, because either one alone can be satisfied while the other rots:
//
// 1. **Shape**: the refresh asks `scanForBackend` for the scan and builds its
//    rows over the answer. A pane that starts scanning locally again is a pane
//    whose cost is back on the typing thread, and no timing assertion here could
//    see it if the document were small.
// 2. **Cost**: with the scan in hand, one refresh stays under one full scan's
//    time — measured in the same process, so a slow machine cancels out. The
//    number to beat is "the walk is the worker's"; a ratio of one means the walk
//    is back here.
//
// The scan itself is not measured as a cost: it belongs to the transport now, and
// `bench-structure.mjs` still prints it so a regression in the engine or the
// worker stays visible.

import { ok } from "./harness.mjs";
import { srcOf } from "./source.mjs";
import { SEFER_810 } from "../tools/seferfixture.mjs";
import { scanFromScratch } from "../.tmp-test/spans.mjs";
import { notesIn } from "../.tmp-test/notes.mjs";

/** Time `fn`, after one warm-up pass. */
function ms(fn, n) {
  fn(0);
  const t0 = performance.now();
  for (let i = 0; i < n; i += 1) fn(i);
  return (performance.now() - t0) / n;
}

/**
 * The cheapest round, not the average one.
 *
 * This fence compares two costs in the same process, which is the right shape,
 * and it still went red twice while the rest of the suite held four browsers
 * open: a scheduling pause inside one timed loop moves an *average*, and the
 * loop it lands in is the one that decides the ratio. The minimum over several
 * rounds is the CPU's own answer to "how long does this take" — noise only ever
 * adds — and it costs a few milliseconds more.
 *
 * Both sides use it, so the ratio stays a comparison of like with like.
 */
function quickest(fn, n, rounds = 5) {
  let best = Infinity;
  for (let r = 0; r < rounds; r += 1) best = Math.min(best, ms(fn, n));
  return best;
}

export async function run() {
  const doc = SEFER_810;

  // ------------------------------------------------------- the shape of it
  {
    const main = srcOf("main.ts");
    const block = /refreshSidePanes: \(\) => \{[\s\S]*?\n    \},/u.exec(main)?.[0] ?? "";
    ok("the side-pane refresh is a promise, so the scan can be waited for", block !== "");
    ok(
      "…and it asks `scanForBackend` rather than walking the document",
      /scanForBackend\(runtime\.backend, text\)/u.test(block),
    );
    ok("…and asks the engine for the outline", /await renderOutline\(\)/u.test(block));
    ok("…and the notes pane takes no scan", /renderNotesPane\(\)/u.test(block) && !/renderNotesPane\(scanned\)/u.test(block));
    ok("…while the marks pane asks the engine itself", /await renderMarksPane\(\)/u.test(block));
    ok("…and to the review panel", /renderReviewPanel\(scanned\)/u.test(block));
    ok(
      "…and drops an answer that arrived after another keystroke",
      /text !== docTextNow\(\)/u.test(block),
    );

    // The renderers that still take a scan build over it; the outline asks the engine.
    const rows = srcOf("rowlists.ts");
    ok("the outline renderer asks the engine", /export async function renderOutline\(\)/u.test(rows) && /backend\.outline\(doc\)/u.test(rows));
    ok("the notes renderer takes no scan", /export async function renderNotesPane\(\)/u.test(rows));
    ok(
      "…and reads the engine's installed rows instead of walking",
      /const notes = notesIn\(doc\)/u.test(rows) && !/notesOf/u.test(rows),
    );
    ok(
      "…and the pane module never scans the document itself",
      !/\bscan\(/u.test(rows) && !/spans\.scan/u.test(rows),
    );

    const lang = srcOf("ksav-lang.ts");
    ok(
      "the outline is not built in the view any more",
      !/export function outline(Of)?\(/u.test(lang),
    );
    const notes = srcOf("notes.ts");
    ok(
      "and so is the notes index: the walk is deleted (#443)",
      !/notesOf|wholeIndex/u.test(notes) && /export function notesIn\(doc: string\)/u.test(notes),
    );
    ok(
      "…and the review marks still build over the scan it was given",
      /export function scanMarks\(doc: string, scanned\?: Scan\)/u.test(srcOf("review.ts")),
    );
    ok(
      "…while the marks pane asks the engine's marks service instead of walking the scan",
      !/marksIn|marksOf/u.test(srcOf("marks.ts")) && /backend\.marks\(doc\)/u.test(rows),
    );
    ok(
      "…and the deferred operations read the deferred scanner's own facts",
      /scanDeferred\(doc\)/u.test(notes),
    );
  }

  // ----------------------------------------------------------- what it costs
  //
  // The document is the one the audit measured, and the four variants are four
  // keystrokes. `notesIn` no longer walks anything — the rows are the engine's,
  // installed by `indexmirror.ts` (#443), and a text no answer has described
  // yet reads empty — so what is timed here is that read against one
  // whole-document scan of the same document.
  {
    const at = Math.floor(doc.length / 2);
    const variants = Array.from({ length: 4 }, (_, i) =>
      [doc.slice(0, at), String.fromCharCode(0x5d0 + i), doc.slice(at)].join(""),
    );

    const paneWork = quickest((i) => {
      notesIn(variants[i % 4]);
    }, 4);

    // The whole-document scan, on the same document, in the same process. Eight
    // distinct texts, because `spans.ts` keeps a four-slot memo of scans keyed on
    // the string: measuring over the same four texts would time the memo's hits
    // and report the scan as 0.08 ms, which is the number a fence would happily
    // believe (it did, once). And from scratch: a `scan` of a text one keystroke
    // from a cached one is a rescan of a window (#238), which is the point of it
    // and not the walk this compares against.
    const walkTexts = Array.from({ length: 8 }, (_, i) =>
      [doc.slice(0, at), String.fromCharCode(0x5d0 + i), doc.slice(at), " "].join(""),
    );
    const walk = quickest((i) => scanFromScratch(walkTexts[i % 8]), 8);

    ok(
      "one index read costs less than one walk of the document",
      paneWork < walk * 0.75,
      `pane ${paneWork.toFixed(1)} ms, walk ${walk.toFixed(1)} ms`,
    );
    ok(
      "…and the ratio is reported, so a drift towards 1 is visible before it arrives",
      paneWork / walk < 0.75,
      `pane/walk = ${(paneWork / walk).toFixed(2)}`,
    );
  }
}
