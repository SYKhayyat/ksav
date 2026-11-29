# Performance findings

Every performance problem found in the editor while working down the typing
path, fixed or not, with where it is, what it cost when it was measured, and
what holds the fix in place. This page is edited in place: an entry's status is
its status now. The plan's line for each is in [`PLAN.md`](PLAN.md) under
*Debt*; the method and the older findings this continues are in
[`AUDIT-perf-and-blocking.md`](AUDIT-perf-and-blocking.md).

## How the numbers were taken

- **The document** is the sefer fixture, `ksav/app/tools/seferfixture.mjs`:
  `sefer(810)` is 634 KB, about 993 pages, 18,144 lines and 20,250 frames.
  Smaller sizes are the same generator with fewer sections.
- **In node** means the modules as the suite builds them (`ksav/app/.tmp-test`),
  timed as the quickest of several rounds. A function that has been handed a
  counting `Proxy` runs several times slower for the rest of that process, so
  timings and counts are taken in separate processes.
- **In the built application** means headless Chromium on an unminified
  `vite build`, a CPU profile over synchronous `view.dispatch` calls, with the
  old and new bundles run alternately — single runs on this machine differ by
  15% from load alone.
- **A pause** is what runs after typing stops: the compile at 250 ms, the lints
  at 600–1200 ms, the spell check, the word count and the panes.

## Status

| # | Finding | Where | Runs | Cost at 634 KB | Status |
|---|---|---|---|---|---|
| P1 | Tag dimming copied the document and walked every frame per line on screen | `tagdim.ts::nestingAt` | every keystroke and caret move | 3.1–4.2 ms a keystroke, 3.3–3.6 ms a caret move, caret in a footnote | **fixed** (`5550262`) |
| P2 | Eight more readers took their own copy of the document | `tagselect.ts`, `sourcemotion.ts`, `indent.ts`, `ksav-lang.ts`, `compile.ts`, `reveal.ts`, `main.ts` | a click, a motion key, a fold, a command | one 649,491-character copy each | **fixed** (`5550262`) |
| P3 | The orphan lint was quadratic | `mode.ts::orphanChildren`, `spans.ts::framesAt` | every pause | 30 ms; 122 ms at 1.3 MB | **fixed** |

## The findings

### P1 · tag dimming copied the document on every keystroke and caret move — fixed

`tagdim.ts::nestingAt` called `state.doc.toString()` for itself, asked `scan` by
that string (so the memo answered by comparing it with the text of every scan it
held), filtered every frame for the `[` ones, and filtered them again once per
dimmed line on screen. The dimming is on by default.

- **Measured**, built application, caret in a footnote: a caret move 5.2 → 1.5 ms
  in prose mode and 3.1 → 0.3 ms in source mode; a keystroke 22.4 → 19.2 ms and
  12.0 → 9.0 ms. Copies of the document per keystroke 2 → 1, per caret move 1 → 0.
- **Fix**: reads the shared scan (`scanDoc`); the `[` tags of a scan are indexed
  once and kept with it (`tagsOf`), so the tag around a place is a bisection and
  a climb.
- **Left**: one pass over the new scan's frames per keystroke, 0.18 ms in node.
- **Fence**: `ksav/app/test/tagdimcost.test.mjs`.

### P2 · eight more readers took their own copy of the document — fixed

The class behind P1: a reader calling `doc.toString()` instead of asking
`spans.ts::docTextOf`, which flattens one version of the document once and hands
everyone the same string. A click in the text, a typed-over tag selection, a
word-motion key, every keystroke while the indent view is on, each folded
range's label (so folding every heading copied the sefer once per heading), each
background document compiled, and two commands.

- **Fix**: all ask `docTextOf`.
- **Fence**: `ksav/app/test/prohibitions.test.mjs` forbids `doc.toString()` and
  `doc.sliceString(0)` in `ksav/app/src` outside `spans.ts`.

### P3 · the orphan lint was quadratic — fixed

`mode.ts::orphanChildren` asked `framesAt(scan, n.from)` for every `פריט` and
`תא` in the document, and `framesAt` walked the frame list from the top each
time. It runs in the bracket linter, 600 ms after typing stops, on the main
thread.

- **Measured**, in node, scan already made: 0.4 ms at 78 KB, 2.0 at 157, 7.4 at
  317, **29.8 ms** at 634 KB and 122 ms at 1.3 MB — against 5 ms for a scan of
  the 634 KB document. After: 0.06, 0.09, 0.17, **0.37** and 1.1 ms.
- **Fix**: `spans.ts::frameParents` works out, once per scan, the frame each
  frame sits directly inside; `framesAt` and `ctxAt` bisect for the last frame
  to open before the place and climb. Every caller gets it — `modeAt`,
  `legalAt` and `insertionAt` as well as the lint. Frames nest because the
  lexer's stack makes them; a scan that arrives over the wire is checked while
  the parents are worked out, and one whose frames do not nest is answered by
  the old walk.
- **Fence**: `ksav/app/test/framecost.test.mjs` — frames read per item counted
  at two sizes, the lint timed against a scan, and both lookups held against the
  walk at every position of three hundred documents of bracket soup, local and
  over the wire.
