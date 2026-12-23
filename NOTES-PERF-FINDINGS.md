# Performance findings

Every performance problem found in the editor while working down the typing
path, fixed or not, with where it is, what it cost when it was measured, and
what holds the fix in place. This page is edited in place: an entry's status is
its status now. The plan's line for each is in [`PLAN.md`](PLAN.md) under
*Debt*; the method and the older findings this continues were in
`AUDIT-perf-and-blocking.md`, retired once every finding in it was fixed or
tracked (#244).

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
- **The window** is part of what is measured, since a keystroke is paid once
  per box. Up to P19 every figure is for the window the sefer opens in, its
  body and one list of notes. `tools/bench-keystroke.mjs --window` types in six
  others as well; *The windows* below has what each costs.
- **A commit named beside "fixed"** is the commit on `main` that holds the fix.
  The first twelve were named, until 1 December 2026, by the hashes they had
  on the branch they were written on, which was rebased before it was merged;
  none of those eight hashes is in this repository.
- **A pause** is what runs after typing stops: the compile at 250 ms, the lints
  at 600–1200 ms, the spell check, the word count and the panes.

## Status

| # | Finding | Where | Runs | Cost at 634 KB | Status |
|---|---|---|---|---|---|
| P1 | Tag dimming copied the document and walked every frame per line on screen | `tagdim.ts::nestingAt` | every keystroke and caret move | 3.1–4.2 ms a keystroke, 3.3–3.6 ms a caret move, caret in a footnote | **fixed** (`11d2440`) |
| P2 | Eight more readers took their own copy of the document | `tagselect.ts`, `sourcemotion.ts`, `indent.ts`, `ksav-lang.ts`, `compile.ts`, `reveal.ts`, `main.ts` | a click, a motion key, a fold, a command | one 649,491-character copy each | **fixed** (`11d2440`) |
| P3 | The orphan lint was quadratic | `mode.ts::orphanChildren`, `spans.ts::framesAt` | every pause | 30 ms; 122 ms at 1.3 MB | **fixed** (`d6137a4`) |
| P4 | The indent view measured the pane inside CodeMirror's content element, on or off | `indent.ts::charsWide` | after every keystroke and scroll | 1.9–3.7 ms after a keystroke, caret mid-document | **fixed** (`6130e9b`) |
| P5 | Prose mode worked out every footnote chip's hover text on every keystroke | `ksav-lang.ts::FootnoteWidget` | every keystroke in prose mode | 3.2 ms a keystroke | **fixed** (`cab9f48`) |
| P6 | One comment anywhere made the line directions blank the whole document, a character at a time | `bidi.ts::withoutComments` | every keystroke and scroll | 6.9 ms in the application, 7.8–11.8 ms in node | **fixed** (`16503a9`) |
| P7 | In prose mode the lines above the screen were resolved once per visible range | `bidi.ts::lineDecorations` | every keystroke and scroll, at any size | 1.6 ms | **fixed** (`16503a9`) |
| P8 | The fold service walked the scan's nodes from the top for every line it was asked about | `ksav-lang.ts::ksavFold` | every keystroke and scroll (the fold gutter), and fold-by-depth | 0.9–1.8 ms a screen; 49 ms to fold lists by depth | **fixed** (`3b30c4d`) |
| P9 | The bidi isolates were worked out for every call in the document and cut to the screen | `bidi.ts::isolateDecorations` | every keystroke and scroll | 1.1 ms | **fixed** (`08cd1fd`) |
| P10 | The syntax colours walked every call and comment in the document and kept the screen's | `ksav-lang.ts::highlightDecorations` | every keystroke and scroll | 0.4–0.6 ms | **fixed** (`08cd1fd`) |
| P11 | The spell check of one paragraph asked which parts of the whole document are prose | `spell.ts::proseRegions` | every pause, 700 ms after typing | 1.5 ms in node | **fixed** (`2c2ff56`) |
| P12 | The word count listed every word in the document to count them | `layout.ts::countNow` | every pause, 200 ms after typing | 2.7 ms in node, more with its garbage | **fixed** (`2c2ff56`) |
| P13 | The writer's drawing asked every body a box of notes shows about every note in the document | `ksav-lang.ts::proseDecorations` (`opened`) | every keystroke, in every box that shows a list of notes | 8 ms of a 26 ms keystroke; quadratic in the notes | **fixed** (#238, `2ff2213`) |
| P14 | The writer's drawing was made again for the whole document on every edit, once in every box | `ksav-lang.ts::proseDecorations` | every keystroke, in every writer box | 6.8 ms of an 18 ms keystroke, beyond the scan | **fixed** (#238, `e4d7a3a`) |
| P15 | Anything else scanned between two keystrokes made the next one a whole scan | `spans.ts::rescan` | every keystroke after a pane, a title or a chip asked for the words of a small string | 7.1 ms for a 3.6 ms scan, in node | **fixed** (#238, `e4d7a3a`) |
| P16 | A box of notes held the drawing of all the text it hides | `ksav-lang.ts::proseDecorations`, `redrawn` | every update of a box that shows a list of notes: a keystroke anywhere, a move of the body's caret | 19,602 of the 34,183 replaced ranges CodeMirror walks there; with P17, 2.8 ms of a 12.6 ms keystroke | **fixed** (`c6f4331`) |
| P17 | A box of notes was told the body's caret after every keystroke, though it had worked it out | `panescroll.ts::followCaretInNotes` | every keystroke in the body, as a second update of every list that follows it | 1.6 ms of a 12.6 ms keystroke | **fixed** (`c6f4331`) |
| P18 | A list of notes was made whole for every keystroke: its bodies listed, and a header and the hidden ranges made for every one | `narrowing.ts::notesSpan`, `hidden` | every keystroke, in every box that shows a list of notes; what it hides again on every move of the body's caret | 2.2 ms of a 10.0 ms keystroke | **fixed** (`d31309f`) |
| P19 | Every box but the first took its own copy of the document, and what is kept by the text was found by comparing the two | `spans.ts::docTextOf`, `notes.ts::notesIn`, `narrowing.ts::notesSpan`, on the `Text` a mirrored change makes | every keystroke, in every box but the first to ask | about 0.5 ms of an 8.0 ms keystroke by profile | **fixed** (`979c31c`) |
| P20 | The index of notes was made from every call in the document for every keystroke | `notes.ts::notesOf`, asked by `noteAt` (the context strip) and by every list of notes | every keystroke, in every window | 1.0–1.2 ms of a keystroke in each of seven windows: 7.5 ms in the default one, 4.8 in a box of raw text | **fixed** |

## All twelve together

`origin/main` (`19d88d4`) against this branch at `4a49032`, the two bundles run
alternately, 100 keystrokes and 100 caret moves each, 634 KB with one comment
in the document and the caret in a footnote. Two rounds of each in source mode;
in prose mode three before and two after. The rounds agree to 0.6 ms.

| | Before | After |
|---|---|---|
| A keystroke, prose mode | 28.6–29.2 ms | 12.5–12.7 ms |
| A keystroke, source mode | 18.8–19.1 ms | 6.5–6.6 ms |
| A caret move, prose mode | 4.9 ms | 1.3 ms |
| A caret move, source mode | 3.0–3.1 ms | 0.2–0.3 ms |
| Copies of the document per keystroke | 2 | 1 |
| Copies of the document per caret move | 1 | 0 |

Measured again on 1 December 2026, for the audit of
[`docs/PLAN-2026-12-01-perf.md`](docs/PLAN-2026-12-01-perf.md): bundles built
from `19d88d4` and `4a49032`, three alternated rounds, the same document and
caret. A keystroke in prose mode 28.9–29.0 → 12.8–13.1 ms and a caret move
5.6 → 1.9–2.0; in source mode a keystroke 18.4–22.7 → 7.4–9.4 ms over two
runs, the second on a loaded machine, and a caret move 3.0–4.0 → 0.3–0.4.
The prose figures are the table's. The source keystroke after reads a
millisecond or two above the table's 6.5–6.6 and was not run down.

What a prose keystroke still cost then is the *Open* table's first five rows: the
scan 5.8 ms, the prose pass over it 3.6, `structureNear` 1.7, the note index 1.4
and CodeMirror's `RangeSet.compare` 1.3, as a profile over ten keystrokes had
them. Prose mode has since been deleted (`c694dbd`); the writer's box is what
P13 onwards measure.

## P13 to P19, commit by commit

Measured on 1 December 2026 for the audit of
[`docs/PLAN-2026-12-01-perf.md`](docs/PLAN-2026-12-01-perf.md): a bundle built
from each commit, the seven run alternately four times each with
`tools/bench-keystroke.mjs --profile`, the default window, 200 keystrokes a
round, on a quiet machine (load average under 2). The clock is a keystroke
with what it queues; the other columns are a function with everything it
calls, by CPU profile. Milliseconds a keystroke, medians.

| Bundle | Holds | Clock | Its rounds | Whole drawing | `redrawn` | CodeMirror's walk | The list told the caret | `hidden` | `narrowedTo` | `docTextOf` |
|---|---|---|---|---|---|---|---|---|---|---|
| `441aeaf` | the boxes, before any of these | 26.56 | 26.18–27.43 | 14.26 | — | 4.24 | 1.85 | 1.25 | 0.90 | 0.22 |
| `2ff2213` | P13 | 20.77 | 20.67–20.82 | 8.70 | — | 4.17 | 1.84 | 1.25 | 0.88 | 0.22 |
| `e4d7a3a` | P14, P15 | 13.09 | 13.03–13.38 | 0 | 2.91 | 4.09 | 1.89 | 1.25 | 0.81 | 0.21 |
| `7c0318c` | #164 and #163, nothing of these | 13.06 | 12.93–13.20 | 0 | 2.93 | 4.02 | 1.85 | 1.25 | 0.80 | 0.20 |
| `c6f4331` | P16, P17 | 10.20 | 10.12–10.45 | 0 | 2.90 | 1.56 | 0.15 | 1.26 | 0.81 | 0.22 |
| `d31309f` | P18 | 7.85 | 7.83–7.89 | 0 | 2.19 | 1.39 | 0 | 0 | 0.34 | 0.21 |
| `979c31c` | P19 | 7.35 | 7.33–7.41 | 0 | 2.14 | 1.40 | 0 | 0 | 0.02 | 0.11 |

`redrawn` is the first to ask for the scan, so it carries the scan's 1.7 ms.

Each entry's own figure against this table: P14 with P15 7.0 ms recorded and
7.7 here; P16 with P17 2.8 and 2.9; P18 2.1 and 2.35; P19 0.55 by profile and
0.50 here by the clock, with no round of one bundle inside the other's range,
which is the quiet run its entry says was owed. P13 is recorded as 7.8 ms by
the clock and 7.2 by profile and reads 5.8 and 5.6 here: the fix is real and
its entry overstates it by about 2 ms, from rounds that spread over 2.5 ms before and 3.4 after.

Each fix was also taken out of the source as it stands, one at a time, and
its fence asked: all seven go red (`notesboxcost.test.mjs` for P13, P16, P17,
P18 and P19; `drawcost.test.mjs` for P14, P15 and P18;
`scanincremental.test.mjs` for P15).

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

### P4 · the indent view measured the pane inside CodeMirror's content element — fixed

`indent.ts`'s plugin measured the pane's width after every update that moved the
geometry — every keystroke, every scroll — whether the indent view was on or
off, and it is off by default. `charsWide` did it by appending a probe span to
CodeMirror's content element and removing it. CodeMirror watches that element
for mutations it did not make, takes one for the writer typing, and reads the
document back out of the DOM from the mutated place to the end to find what
changed.

- **Measured**, built application, 634 KB, caret mid-document, indent view off:
  after each keystroke the editor's mutation observer flushed once with records
  it had not made, 1.9–3.7 ms each, in `applyDOMChange` and `findDiff` — a copy
  of the document from the screen to its end, compared with itself. It also
  forced a layout and a second measure pass. After: no flush with records, on
  or off.
- **Fix**: nothing is measured while the view is off (`owesMeasure`). While it
  is on, the probe is a child of the editor's outer element, in the content's
  own font, and is made once per font rather than once per measurement. In
  Chromium the two probes agree to the thousandth of a pixel.
- **Fence**: `ksav/app/test/indent.test.mjs` (when a measurement is owed; where
  the probe goes, in what font, and how often, against a stand-in editor) and a
  rule in `ksav/app/test/prohibitions.test.mjs` that nothing in `ksav/app/src`
  reaches for `.cm-content` by selector or writes into `contentDOM`.
- **Not fenced**: the observer flush itself, which only a browser can see. It
  was checked by hand in headless Chromium and is not part of the suite.

### P5 · prose mode worked out every chip's hover text on every keystroke — fixed

Prose mode draws each footnote as a numbered chip whose hover text is the
note's words, and it makes every chip again on every edit. The words were
worked out when the chip was made: `plainTextIn` for each of the document's
4,860 notes, and before that one pass over the document's markup to cut them
from — for hover texts nobody was looking at, when a screen shows a few dozen
chips and an edit redraws almost none of them.

- **Measured**, built application, 634 KB, prose mode, by CPU profile:
  `plainTextIn` 2.0–2.1 ms and `markupOf` 1.1–1.2 ms of every keystroke. After,
  neither appears; the prose field's share of a keystroke went 10.1 → 8.4 ms
  and the keystroke's median 18.3 → 17.0 ms (old and new bundles alternately,
  three runs each). The field alone in node: 12.7 → 10.4 ms at 634 KB and
  1.5 → 1.1 ms at 78 KB.
- **Fix**: a chip carries its note's markup and makes the words when it is
  drawn. Two chips are the same chip when label and markup agree, which is
  what lets CodeMirror keep a drawn chip standing.
- **Left**: the first chip drawn from a new version of the document — on a
  scroll, or when the edited line itself holds a chip that has to be redrawn —
  still makes the one pass over that version's markup.
- **Fence**: `ksav/engine/src/words.rs` — the words of a range are the engine's
  `words` service now (#373 retired `plaintext.ts` and its pass counter), and
  `the_words_are_the_long_ways_over_the_corpus` holds them to the long way.

### P6 · one comment made the line directions blank the whole document — fixed

Every line on screen is given a base direction, made again on every edit and
every scroll. A comment must not decide which way its line reads, so the
comments are blanked first — and `bidi.ts::withoutComments` blanked them in the
whole document: `text.split("")`, one string per character, written over and
joined back, to read a screenful of lines out of the result. With no comment
in the document that was free, which is why the sefer fixture never showed it.
With one comment anywhere it was the largest single cost on the typing path.

- **Measured**, built application, source mode, 634 KB with one comment, old
  and new bundles alternately: a keystroke **16.5 → 8.9 ms**; `lineDecorations`
  6.9 → 0.15 ms of it. The same again on every scroll. In node the blanking
  alone was 0.2 ms at 19 KB, 1.0 at 78 KB and 7.8–11.8 at 634 KB; a whole
  screen of directions is now 0.15 ms at every size.
- **Fix**: `proseBetween(scan, from, to)` blanks one stretch, finding the
  comments that reach into it by halving; the directions ask it for each line
  they read. `withoutComments` is the same function over the whole text.
- **Fence**: `ksav/app/test/bidicost.test.mjs` — comments read per line
  counted, ten screens timed against a scan, a stretch held against the long
  way's text over bracket soup, and a screen's directions held against the long
  way's.

### P7 · in prose mode the lines above the screen were resolved once per visible range — fixed

A line with no letter in it reads the way the line before it does, so the
directions for a screen are resolved from two hundred lines above it. Prose
mode hides each footnote behind a chip and every hidden stretch splits the
screen: a screenful is about fourteen visible ranges, two lines apart, and each
was seeded on its own — the same two hundred lines read and resolved fourteen
times over.

- **Measured**, built application, prose mode, by CPU profile:
  `lineDecorations` 1.6 ms of every keystroke and every scroll, the same at
  every document size. After, it is below what the profile lists; the
  keystroke's median went 16.7 → 15.3 ms at 634 KB.
- **Fix**: visible ranges within a seed's reach of each other are one run,
  resolved once, with the lines between them read and not drawn. A range
  further off — below a fold — starts a run of its own rather than reading the
  fold.
- **Changed, deliberately**: a later range in a run is now resolved from
  further back than two hundred lines above itself. It only matters for a line
  with no letter in it whose answer lies more than two hundred lines up — a run
  of letterless lines that long, or the closer of a group opened that far
  above — where the old answer was already an approximation.
- **Fence**: `ksav/app/test/bidicost.test.mjs` — lines looked up for a screen
  in a dozen pieces, and for a piece below a fold.

### P8 · the fold service walked the nodes from the top for every line — fixed

Every collapse goes through one fold service, and the fold gutter asks it about
each line on screen on every edit and every scroll. A heading answers early. For
any other line the service looked for a bracketed command on the line by walking
the scan's nodes from the first one in the document, skipping every node above
the line. Folding lists by depth asks about every list and item line in the
document, so that was quadratic. And a line holding a block comment's opener
copied the document from there to its end to look for the closer.

- **Measured**, in node: a screen of fifty lines 0.94 ms mid-document and
  1.78 ms at the end of a 634 KB sefer (0.23 and 0.39 at 78 KB); after, 0.013 ms
  at either end and either size. Every list and item line of the sefer, as
  fold-by-depth asks: 49.4 ms → 0.6 ms. In the built application the fold
  markers were 1.0–1.2 ms of a keystroke.
- **Fix**: the first node on the line is found by halving; the block comment's
  closer is searched for in the document's shared text.
- **Fence**: `ksav/app/test/fold.test.mjs` — nodes read and characters copied
  for a prose line and a list line at the end of a sefer and a prose line at
  its top, and a block comment's fold; `ksav/app/test/prohibitions.test.mjs`
  now also forbids `sliceString(…, ….length)`.

### P9, P10 · the isolates and the syntax colours were made for the document and cut to the screen — fixed

Two things are drawn over the text on every edit and every scroll: the bidi
isolates, which also feed CodeMirror's caret measurement, and the syntax
colours. Both walked every call and every comment in the document — the
isolates slicing each call's head to find its direction and sorting the lot —
and then kept the few that touched the screen.

- **Measured**, built application, 634 KB, by CPU profile: `isolateDecorations`
  1.13 ms and `highlightDecorations` 0.37–0.39 ms of every keystroke in prose
  mode (the colours 0.6–0.7 ms in an earlier profile), and the same on every
  scroll event. After, neither is listed; in node each is 0.009 ms a screen at
  19 KB and at 634 KB alike. The prose keystroke's median went 14.1 → 13.0 ms.
- **Fix**: `spans.ts::nodesAcross(scan, from, to)` finds the calls whose extent
  touches a stretch — a run of the node list, plus the ancestors of the call
  just before it — and `rangesAcross` does the same for comments. The colours
  read those. The isolates are still decided by the whole document's rule (a
  head inside another's is dropped), but the only heads that can reach a
  stretch or contain one that does belong to those calls, so
  `isolateSpansAcross` gives the whole document's answer for the stretch.
  `isolateSpans` is the same function over the whole text.
- **Fence**: `ksav/app/test/screencost.test.mjs` — calls and comments read for
  a screen at the end of a sefer, fifty screens timed against a scan, and the
  calls, comments, isolates and colours of a stretch held against the walk over
  everything, on a sefer with comments and English in it (whole screens and
  screens in pieces) and on bracket soup.

### P11 · the spell check of one paragraph asked about the whole document — fixed

The spell check runs when typing pauses and sends the engine the one paragraph
that changed. `checkableText` was given that paragraph as a window, and the
window bounded the string it built and nothing before it: `proseRegions`
painted a mask one byte per character of the document — once per call and per
bracket group — and read all of it back, to answer for a paragraph.

- **Measured**, in node, scan already made: one paragraph's checkable text
  0.33 ms at 78 KB and 1.55 ms at 634 KB; after, 0.007 and 0.002 ms. A check of
  the whole document, which a changed word list asks for, is unchanged (8–11 ms
  at 634 KB). The built application could not show the paragraph path here: it
  was run without an engine, and a failed check is retried in full.
- **Fix**: `proseRegions` takes the window. Only calls, groups and comments
  whose extent reaches a stretch can decide what is prose inside it, and they
  are found by `nodesAcross`, `groupsAcross` and `rangesAcross`.
- **Fence**: `ksav/app/test/spellcost.test.mjs` — entries read for a paragraph
  at the end of a sefer, a hundred paragraphs timed against a scan, and the
  regions and text of a stretch held against the whole document's, cut, with
  comments as prose and without, over a sefer and over bracket soup.

### P12 · the word count listed every word to count them — fixed

The status bar's count is made 200 ms after typing stops. It took the plain
text and ran `match(/[^\s]+/g)` over it — an array of every word in the sefer,
made to read its length — and then collapsed the whitespace of a text that
`plainText` had just collapsed, to measure it.

- **Measured**, in node, on the plain text of the 634 KB sefer (105,138 words):
  2.75 ms the long way, 0.75 ms counting spaces. In the built application the
  two regular expressions were 2.7 ms of a 17 ms `countNow`, before the array
  and its garbage.
- **Fix**: `plaintext.ts::tallyOf` — the words are the spaces plus one, the
  characters are the length.
- **Left**: making the plain text itself, about 9 ms at 634 KB, which is most
  of what the count still costs a pause.
- **Fence**: `ksav/app/test/words.test.mjs` and `ksav/engine/src/words.rs` —
  the tally (`wordcount.ts::tallyOf`) and the words it counts over, held to the
  long way since the engine's `words` service took the answer (#373).

### P13 · a box of notes held every note against every note — fixed

A document opens in a window derived from it: the body in one box and each
series of notes in a box beside it, and a keystroke in either is drawn in both.
The writer's drawing collapses every note to a chip unless the box shows that
note's body, and it asked by walking the box's list of bodies from the top
(`shown.some(…)`) — once per note in the document. In a box of all the notes
that is every note against every note: 4,860 notes in the 634 KB sefer, twelve
million comparisons a keystroke. The one cost on the typing path that was not
linear, and it arrived with the boxes (`dcdb802`), after the path was last
measured.

- **Measured**, in the built application, the default window (the body and one
  box of notes), 100 keystrokes in the body mid-document, five rounds of each
  bundle run alternately: a keystroke **25.8 ms → 18.0 ms** (medians of the
  rounds; 24.6–27.1 before, 16.8–20.2 after). By CPU profile the drawing went
  from 16.2 ms to 9.0 ms of it, across the two boxes. In node, the notes box's
  state alone: 6.3 ms at 317 KB and 21.3 ms at 634 KB before, 4.1 and 9.4 ms
  after.
- **Fix**: `narrowing.ts::showsWithin`. The bodies of a list stand in file
  order and apart, so the only one that can lie inside a note is the first to
  begin at or after it, found by halving.
- **Fence**: `ksav/app/test/notesboxcost.test.mjs` — the bodies read per note
  over the sefer, a keystroke in a box of twenty thousand notes timed against a
  scan (about four scans; thirty-one before), and the answer held against the
  walk for every note of three hundred documents of bracket soup under five
  kinds of list, and every stretch of the shorter ones, with the order it
  leans on held for each list. Red on the old
  code; eleven mutants red.
- **Left** then, per keystroke at 634 KB in the default window, by the same
  profile (18.6 ms): the writer's drawing made whole in both boxes 9.0 ms, of
  which the incremental scan is 2.2 — P14, below.

### P14 · the writer's drawing was made again for the whole document — fixed

The writer's box draws the document as the page: notes as chips, lists with
their bullets, tables as grids, markup hidden. For every edit it walked every
call in the document, filled three masks the length of the text and made every
decoration again — thirty thousand at 634 KB — and it did so in every box,
because each box has a drawing of its own. This was O2 of the *Open* table,
left there as "a pass over the scan's output" that would end when the scan was
incremental. The scan became incremental (`9263a9f`) and the drawing did not
follow.

- **Measured**, as P13 was, the bundle with P13 against the bundle with this:
  a keystroke **17.7 ms → 10.7 ms** (medians of five rounds of each, run
  alternately; 16.9–17.9 before, 10.3–10.9 after). By CPU profile the drawing
  beyond the scan went from 6.8 ms to under 1 ms across the two boxes.
- **Fix**: `spans.ts::editBetween` says what an incremental scan is of the scan
  before it — one stretch scanned again, both ends line starts that nothing
  crosses, the rest moved. `ksav-lang.ts::redrawn` draws that stretch
  (`drawStretch`, which the whole document also goes through, as one stretch)
  and keeps the rest of the old drawing, moved. It draws the document instead
  whenever the old drawing cannot say what the new one is elsewhere: the scan
  was not made from this drawing's scan, the notes in the stretch are not as
  many as they were (every later chip has another number), a deferred note is
  in the stretch, the box shows other bodies open than it did, or the drawing
  is not the writer's.
- **What had to change with it**: a chip now outlives the version of the
  document it was made in, so it may hold nothing of that version.
  `FootnoteWidget` takes a copy of its note's markup that is not a slice of
  the document's string, and its hover words are made from that markup alone
  (`plaintext.ts::plainTextApart`) and not from the scan. And a box narrowed to
  other notes is drawn again when it is narrowed; it used to wait for the next
  edit.
- **Fence**: `ksav/app/test/drawcost.test.mjs` — the decorations made for a
  keystroke in a sefer, in the body's box and in the notes', and the copies of
  the document; and the answer held against the document drawn from nothing
  after each of some 1,900 random edits chained in boxes of four kinds over
  three documents, with edits that add and remove notes, break and mend
  brackets and touch deferred notes among them. Twenty-eight mutants, all red.
- **Left**, per keystroke at 634 KB in the default window, by profile
  (12.0 ms): CodeMirror's `RangeSet.compare` 4.0 (O5, over two boxes — a kept
  decoration is the same object in the same chunk, and chunks that hold a
  replaced range are compared all the same); the incremental scan 2.4; the
  context strip 1.8 (`structureNear` 1.5, O3); the notes box following the
  caret 1.7 (`panescroll.ts::followCaretInNotes`); the notes box's hidden
  ranges and headers, made whole, 1.2 (`narrowing.ts::hidden`), and its list of
  notes 0.9 (`narrowing.ts::notesSpan`).

### P15 · anything else scanned between two keystrokes made the next one a whole scan — fixed

An edit is scanned from the scan before it, and "the scan before it" was the
last entry of a memo that every small string goes through as well: a note's
words for a pane, a title, a table cell. One of those between two keystrokes
and the second was scanned as an edit of the small string — the whole document
lexed as the changed stretch, and dearer than a scan from nothing. The suite
did it to itself while P14 was being fenced, by making an empty editor between
two edits.

- **Measured**, in node, a keystroke's scan at 634 KB: 3.6 ms with nothing
  between, 7.1 ms with one small string scanned between, against 5.0 ms from
  nothing; after, 3.7 ms with nothing between and 3.2 ms with one. The
  default window scans nothing between keystrokes, so the built application's
  figure does not move.
- **Fix**: `spans.ts` keeps the last scan of a text long enough to be edited
  incrementally (`RESUME`), and an edit is scanned from that.
- **Fence**: `ksav/app/test/scanincremental.test.mjs` — six small scans, then
  an edit whose prefix is still the old scan's own objects; and
  `drawcost.test.mjs` asks a chip for its words between edits.

### P16 · a box of notes held the drawing of the text it hides — fixed

A list of notes shows the bodies of its notes and hides the rest of the
document behind the headers between them (`narrowing.ts::hidden`). The writer's
drawing was made for the whole document all the same, in that box as in the
body's: at 634 KB, 19,602 hidden brackets, bullets and grids under blocks
nothing is drawn beneath, beside the 14,581 ranges of the list itself. They
cost nothing to draw since P14, and they are not free to hold: on every update
of a box CodeMirror walks every replaced range the box holds, changed or not
(O5), so the list paid for the body's markup on every keystroke and every move
of the body's caret.

- **Measured**, in the built application (headless Chromium, unminified
  bundle, the default window, 100 keystrokes in the body mid-document, the old
  and new bundles run alternately five times each), this and P17 together. A
  keystroke with what it queues to run when its handler returns: **12.6 ms →
  9.8 ms** (medians of the rounds; 12.4–12.9 before, 9.5–10.0 after). The
  dispatch alone, which is what P13 and P14 report: 10.7 → 9.7 ms. By CPU
  profile, CodeMirror's walk in the list's box: 1.54 ms for the mirrored change
  and 1.32 ms for the second update before; 0.62 ms and nothing after.
- **Fix**: `narrowing.ts::showsAny` and `ksav-lang.ts::inSight`. A list holds
  the decorations that are in or against a body it shows — bold around a note
  still reaches into it — and none of the rest. The page is the same: the DOM
  of every box, read out of the built application before and after, on opening
  and after typing, is identical byte for byte. A list of the notes on the note
  the body's caret is in shows other bodies when that caret goes to another
  note, so its drawing is made again then; before, it was left as it was until
  something was typed, with the note just shown still drawn as a chip.
- **Fence**: `ksav/app/test/notesboxcost.test.mjs` — the list's drawing held
  against the body's drawing of the same document, decoration by decoration,
  under four kinds of list and after the caret goes on to other notes; the
  short question held against the walk for every stretch of the soup.
  `drawcost.test.mjs` counts the documents drawn whole
  (`ksav-lang.ts::wholeDrawCount`), since a list may now hold too few
  decorations for their number to say how they were made. Eleven mutants red.
- **Not done**: a box narrowed to one section, or to one pinned note, still
  holds the drawing of everything it hides. Neither is in the default window.

### P17 · a box of notes was told a caret it already held — fixed

A list of notes lights the note the body's caret is in, so it is told where
that caret is (`setLeaderCaret`). After a keystroke it was told in a microtask,
once the change had been mirrored into it — a second update of the list for the
one keystroke. The position it holds is mapped through the mirrored change, so
after typing or deleting at the caret it held the right one already; the second
update changed nothing and CodeMirror walked all 34,183 ranges again to find
that out. It ran after the dispatch had returned, so the figures in P13 and P14
never included it.

- **Measured**, as P16, this change alone, three alternated rounds: a keystroke
  **12.4 ms → 10.8 ms**. By profile the second update was 1.58 ms.
- **Fix**: `panescroll.ts::followCaretInNotes` tells a list only a caret it
  does not hold.
- **Fence**: `notesboxcost.test.mjs` — a body and a list on stand-in views:
  five letters typed and two taken back tell the list nothing and leave it
  holding the caret; a caret moved alone, or left by an edit where the text did
  not carry it, is told once.
- **Left**, per keystroke at 634 KB in the default window, by the same profile
  (8.9 ms inside the dispatch): the body's box 5.4 — the incremental scan 2.0,
  the context strip 1.5, CodeMirror's walk 0.8 and its heights 0.5; the list's
  box 3.5 — its headers and hidden ranges made whole 1.4, its list of bodies
  0.8, CodeMirror's walk 0.6. The Open table has each.

### P18 · a list of notes was made whole for every keystroke — fixed

A box of notes is two things worked out from the document: the bodies it
shows (`narrowing.ts::notesSpan` — every note asked whether the scope takes it,
the taken ones sorted, every note numbered in its series, a piece made for
each) and what hides the text between them (`hidden` — for every body two line
lookups, a header and up to three ranges: 14,581 ranges at 634 KB). Both were
made again for every version of the document, and the second again for every
move of the body's caret, which the list is told and a list of every note does
not hang on. This was O10 of the *Open* table, the largest pass over the whole
document left on a keystroke.

- **Measured**, in the built application with `tools/bench-keystroke.mjs`
  (headless Chromium, unminified bundle, the default window, 200 keystrokes in
  the body mid-document with what each queues, the old and new bundles run
  alternately seven times each): **10.0 ms → 7.9 ms** a keystroke (medians
  10.04 and 7.87; 9.84–10.32 before, 7.70–8.21 after). By CPU profile:
  `hidden` 1.25 ms and `narrowedTo` 0.79 ms before; `rehidden` 0.01 ms and
  `narrowedTo` 0.35 ms after, of which `listAfter` is 0.02.
- **Fix**: `narrowing.ts::listAfter` and `rehidden`. The incremental scan says
  which stretch of the text an edit reached (`spans.ts::editBetween`), and
  outside it the notes are the same notes: the list keeps its pieces before the
  stretch, lists the stretch's notes again, and moves the pieces after it; what
  it hides is kept in a field (`hiding`) and only the gaps between the last
  body before the stretch and the first after it are made again. The list is
  made whole, as before, when the old one cannot say what the new one is: a
  note more or fewer in the stretch or one in another series (every number
  after it changes), a deferred note in the stretch, a scope that asks about a
  section or the caret, an index of notes not in the order of the file, pads
  that no longer fall on the same headers. A list is kept for each scope and
  not in one slot, so two lists in a window do not put each other's out; and a
  box that asks again about a version it has asked about is answered before
  the index of notes is looked at. The page is the same: the DOM of both
  boxes after 240 keystrokes, read out of the old bundle and the new, is
  identical (`--dom`).
- **Fence**: `ksav/app/test/notesboxcost.test.mjs` and `drawcost.test.mjs`.
  The making is counted (`narrowing.ts::wholeListCount`): typing in the body's
  text or in a note makes no list whole and a handful of ranges, with one list
  or two, under pads, beside empty bodies, and under a list that shows nothing
  yet; a caret told to a list of every note leaves what it hides untouched.
  Every list is held against the list made from nothing
  (`notesSpanFromNothing`) and a box made from nothing: after 450 edits at
  random in each of three documents under two kinds of list, and after each of
  the edits a list cannot be kept through. Twenty-five mutants, twenty-two
  red; the three that pass remove checks that no body crosses an end of the
  stretch, which the scan does not let happen — it takes the stretch over a
  whole call, and to the end of the document for one left open.
- **Not done**: a list of one section's notes, or of the notes on the caret's
  note, is still listed whole for every keystroke; neither is in the default
  window, and both are short lists. The list's box still took its own copy of
  the document and had it compared with the body's (P19, below).
- **Left**, per keystroke at 634 KB in the default window, by the same
  profile: the scan 1.7, the context strip 1.3 (the note index 1.0 of it),
  CodeMirror's walk of both boxes' ranges 1.4 and its heights 0.75, and in
  the list's box about 0.5 for its own copy of the text (P19). The Open table
  has each.

### P19 · every box but the first took its own copy of the document — fixed

Every box in a window is an editor over the whole document, and a change typed
in one is applied to the others. Applying it makes a `Text` equal to the first
box's and not the same object. Everything here that is kept by version is kept
by that object or by the string made from it, so the second box was a stranger
on every keystroke: `docTextOf` flattened the document again, and then the
note index, the list of notes and the scan each found the first box's entry by
comparing two strings the length of the document. This was O11 of the *Open*
table, seen while fixing P18. It is first in
[`docs/PLAN-2026-12-01-perf.md`](docs/PLAN-2026-12-01-perf.md) because what is
kept beside the scan from here on is only kept once if every box reaches the
same scan.

- **Measured**, in the built application with `tools/bench-keystroke.mjs`, as
  P18 was, on a machine other people were loading (load average 7 to 12 throughout).
  By CPU profile, three alternated rounds of each bundle, medians: `docTextOf`
  **0.24 → 0.12 ms** a keystroke, two copies of the document to one;
  `narrowedTo` **0.42 → 0.03**, of which `notesSpan` 0.29 → 0.03 and `notesIn`
  0.17 → 0.00; `scanOf` 0.06 → 0.00. Together about 0.55 ms, as O11
  estimated; the scan, the note index and CodeMirror's walk are as they were.
  By the clock, nine alternated rounds of 200 keystrokes: **8.37 → 8.09 ms**
  (medians; quickest 7.94 → 7.57; 7.94–8.88 before, 7.57–8.60 after). The
  ranges overlap: at that load the clock agrees in direction and does not
  settle the size, and the profile is what the figure rests on. Taking
  the profile's figure from the 8.0 ms the bench read before, a keystroke is
  now about 7.5 ms. The quiet run was taken afterwards, bundles built from
  `d31309f` and `979c31c`: **7.85 → 7.35 ms**, four alternated rounds each,
  7.83–7.89 before and 7.33–7.41 after (*P13 to P19, commit by commit*).
- **Fix**: `paneview.ts::mirrored` and `spans.ts::holdsTextOf`. The mirror
  applies one change to two documents that were equal, so it knows the two
  results are equal, and says so before the box is asked anything. A document
  that has been said to hold another's text is answered as the other by
  `docTextOf`, `scanOf` and `delimitersOf`: one string, one scan. A claim that
  cannot be true, a different length or line count, is not taken, and that
  document is flattened for itself as before. The page is the same: the DOM
  of both boxes after 240 keystrokes is identical in the old bundle and the
  new (`--dom`).
- **Fence**: `ksav/app/test/notesboxcost.test.mjs` — the copies of the sefer a
  keystroke takes across the body's box and a list, one with the mirror and
  two with a change handed over bare; the list's scan the body's own object;
  the list and what it hides held against a box that copied for itself and
  against the list made from nothing; a claim followed through a document
  that was itself told, and through a first that is told of another later;
  a longer document and one in other lines refused.
  Red without the fix. Ten mutants: nine red, one of them by never
  returning (the first document sent round to itself); the tenth keeps a
  claim to the document it was made about rather than to the first, which
  only makes the way to the first longer.
- **Not done**: two boxes made from the same text when a document is opened
  may still each flatten it once, at opening. Not looked at; it is not on a
  keystroke.
- **Left**, per keystroke at 634 KB in the default window, by the same
  profile: the scan 1.7, the context strip 1.3 (the note index 1.0 of it),
  CodeMirror's walk of both boxes' ranges 1.4 and its heights. The Open table
  has each, and the plan has the order.

### P20 · the index of notes was made whole for every keystroke — fixed

The index of a document's notes (`notes.ts::notesIn`) is kept for one version
of the text, and a keystroke is another version. So every keystroke made it
again from every call in the document: a span for each of the sefer's 4,860
notes, the deferred calls looked for, a map of all 15,390 calls made to find
each note's parent, and the lot arranged. The context strip asks for it after
every keystroke, to say which note the caret is in (`noteAt`), so it was paid
in every window, a box of raw text included; a list of notes asks too and
shared the build. This was O4 of the *Open* table and item 4 of
[`docs/PLAN-2026-12-01-perf.md`](docs/PLAN-2026-12-01-perf.md). It was taken
before that plan's third item, the ruling on a budget, because the bench of
the windows (below) showed it in full in every one of them, so no ruling
about which window counts could leave it out.

- **Measured**, in the built application with `tools/bench-keystroke.mjs
  --window all`, the bundles built from `979c31c` and from this change run
  alternately, 200 keystrokes a round. By the clock, medians of five rounds, a
  keystroke in the default window **7.54 → 6.45 ms** (quickest 7.19 → 6.26),
  and by the quickest round 0.9 to 1.3 ms less in each of the seven; *The
  windows* has the table. By CPU profile, medians of three rounds, in the
  default window: `noteAt` with what it calls **1.12 → 0.08 ms**, the context
  strip's `structureNear` 1.35 → 0.33; the index itself 1.06 → 0.06, all of it
  `indexAfter`, and no index made whole in any window. Much the same in all
  seven: `noteAt` 1.06–1.21 before and 0.08–0.09 after. The scan, the drawing and CodeMirror's walk are as they
  were, and so is the page: the DOM of every box after 240 keystrokes is
  identical in the old bundle and the new, in each window (`--dom`).
- **Fix**: `notes.ts::indexAfter`. The incremental scan says which stretch of
  the text an edit reached (`spans.ts::editBetween`), no call crosses either
  end of it, and outside it the calls are the same calls. The notes before
  the stretch are kept as they are, the stretch's are read off the scan
  again, each a step deeper than the note around it, and the ones after are
  moved. Notes may come and go in the stretch, since nothing in the index is
  numbered. A deferred note's two ends are moved each by itself: its marker
  may stand before the edit and its prose after. The index is made whole, as
  before, when the old one cannot say what the new one is: the scan was not
  made from the scan the index was read off; a deferred note, marker or
  body, begins in the stretch, before the edit or after it; or some note
  stands in the body of a deferred note, since the index is then not in the
  order of the file. The index the next is made from is the last one read
  off a scan the next scan will be made from (`spans.ts::resumable`), so a
  title or a snippet indexed between two keystrokes does not send the next
  back to the whole document.
- **What had to change with it**: a note kept from one version to the next
  keeps its words, and a slice of a document holds the document. A note made
  by `indexAfter` takes its words as a copy (`spans.ts::ownCopy`, moved there
  from the drawing, which has the same need), so what an index holds of old
  versions is one document, the last to be indexed whole, and not one for
  every paragraph edited since.
- **Fence**: `ksav/app/test/indexmirror.test.mjs` and `ksav/engine/src/noteindex.rs`.
  Indexes made whole and notes read off a scan are counted (`wholeIndexCount`, `notesIndexedCount`):
  a letter typed in the body or in a note, a note typed or taken out, a
  letter typed over another and forty letters in a row make no index whole
  and read their paragraph's notes; a note before the edit is the same
  object and a note after it stands moved. Every index is held against the
  index made from nothing (`notesFromNothing`), note by note and field by
  field: after each of those edits, with a deferred note's marker and body
  on either side of the edit, after each edit it cannot be kept through, and
  after 2,400 edits at random in five documents, bracket soup among them.
  Twenty-three mutants, twenty-two red. The one that passes drops the copy
  of a note's words, which changes what is held in memory and nothing a test
  can read.
- **Not done**: a document with a note written inside a deferred note's body
  is indexed whole for every keystroke, as before. So is one with deferred
  bodies at its end while a bracket above them stands open, since the
  stretch then runs down to them.
- **Left**, per keystroke at 634 KB in the default window, by the same
  profile (6.4 ms by the clock): the scan 1.7, CodeMirror's walk of both
  boxes' ranges 1.4 and its heights 0.75, the context strip 0.33. The Open
  table has each.

## The windows

What a keystroke costs in windows other than the one a document opens in:
item 2 of [`docs/PLAN-2026-12-01-perf.md`](docs/PLAN-2026-12-01-perf.md).
`tools/bench-keystroke.mjs --window all`, 200 keystrokes in the body
mid-document, the bundle before P20 (`979c31c`) and the bundle with it run
alternately. The clock is the median of five rounds with the quickest round
after it; the profile columns are medians of three more rounds, the function
with everything it calls. Milliseconds a keystroke.

| Window | Boxes | Before P20 | With P20 | The mirror into the other boxes | CodeMirror's walk and heights | Of its own |
|---|---|---|---|---|---|---|
| `default`: the body and the list of its notes | 2 | 7.54, 7.19 | 6.45, 6.26 | 1.25 | 1.43 and 0.72 | |
| `two-lists`: a sefer with two series, the body and a list for each (700 KB) | 3 | 9.91, 8.33 | 7.08, 7.00 | 1.82 | 1.44 and 0.73 | |
| `one-of-two`: that sefer with one of its lists closed | 2 | 7.59, 7.35 | 6.40, 6.10 | 1.04 | 1.15 and 0.61 | |
| `section`: default, the body's box narrowed to the caret's section | 2 | 6.02, 5.92 | 4.92, 4.88 | 1.26 | 0.51 and 0.26 | `narrowedTo` 2.25, the first there to ask for the scan (1.7) |
| `section-notes`: the body and a list of one section's notes | 2 | 6.60, 6.58 | 5.90, 5.59 | 0.54 | 0.84 and 0.52 | the list made whole, `narrowedTo` 0.21 |
| `note`: default and a third box pinned to one note | 3 | 7.83, 7.79 | 6.71, 6.66 | 1.69 | 1.33 and 0.76 | `pinnedNote` 0.21 |
| `source`: one box over the raw file | 1 | 4.75, 4.67 | 3.64, 3.55 | — | 0.02 and 0 | |

The `two-lists` rounds before P20 were disturbed (8.33 to 11.33); the three
profile rounds of the same pair read 8.43 → 7.06.

What the table says:

- **No window measured costs much more than the default one.** The dearest
  is a third box that shows a second list: 0.7 ms over the same document with
  that list closed, by the clock, and 0.8 by profile in the mirror, 0.3 of it
  CodeMirror's walk of the list's ranges and 0.1 its heights. Every window is
  now under 7.1 ms at this size.
- **A narrowed box is cheaper, not dearer.** The body narrowed to a section
  is 1.5 ms under the default window: the two ranges that hide the rest of
  the document cover the drawing beneath them, and CodeMirror's walk goes
  from 1.4 ms to 0.5 and its heights from 0.7 to 0.26. A box pinned to one
  note adds 0.26 ms, of which 0.21 is finding the pinned note again (O12).
  The *Not done* of P16, a narrowed box still holding the drawing of what it
  hides, costs nothing that this bench can see.
- **A list of one section's notes** is made whole for every keystroke, the
  *Not done* of P18: 0.21 ms, in a window that is 0.55 ms under the default.
- **A box of raw text** was 4.75 ms, where the state of a source box alone
  forces nothing: the scan 1.7 and the context strip 1.3 were paid there as
  everywhere. It is 3.64 with P20.

## Open

Seen while profiling and not fixed. Each is a pass over a whole version of the
document, made once per version; none is superlinear.

| # | Finding | Where | Runs | Cost at 634 KB | Why it is open |
|---|---|---|---|---|---|
| O1 | The scan itself | `spans.ts::rescan` | every keystroke | 2.0 ms, of which 0.7 is `spliceLex` (4.9 ms before the scan was incremental, `9263a9f`) | Incremental, and still linear in the document: what is left of #238's "option 2" would have to beat 2.0 ms, not 4.9 |
| O3 | The structure around the caret is built from the whole document | `structure.ts::structureNear`, from `updateContextBar` | every keystroke (the context strip) | 0.33 ms since P20 took the note index out of it (1.35 before) | Needs the structure kept per stretch, as the drawing is since P14. Under the spread of the bench between rounds on a loaded machine |
| O5 | CodeMirror walks every replaced range a box holds on every update of the box | `@codemirror/state` `RangeSet.compare`, from `heightRelevantDecoChanges` | every keystroke, caret move and effect, in every box | 0.8 ms in the body's box (24,462 ranges) and 0.6 ms in a list of notes (14,581) since P16 and P17; its height map another 0.5 and 0.25 | Upstream: a chunk that holds a replaced range is never shared between the old set and the new (`findSharedChunks`, 6.7.0), so identical sets are walked too. Only fewer ranges, or fewer updates, shrink it |
| O6 | The plain text of the whole document, for the count | `plaintext.ts::plainText`, from `countNow` | every pause | 6.5 ms in the application; 5.3 ms in node beyond the scan — the markup ranges 2.0, the text 2.7, the tally 0.6 | Counting without making the text would save about 2 ms of it; the rest needs the count kept per paragraph |
| O7 | A spell check that failed is retried over the whole document | `spellcheck.ts::runSpellCheck` | every pause, only while the engine cannot be reached and the first whole-document check has never succeeded | 17 ms, and the request carries the document | The whole document is still owed a check, so the region is right; what is missing is a wait between attempts that fail |
| O8 | The tag index for dimming is made per version | `tagdim.ts::tagsOf` | every keystroke | 0.18 ms in node | One pass over the frames; `spans.ts::frameParents` could serve it |
| O9 | The lint for notes that are collected and never printed makes several passes over every call | `apparatus.ts::unrendered` — `docLang` 0.8 ms, `sites` and `occurrences` once per rule 1.4, `deferred.ts::callsOf` 0.5 | every pause | 2.6 ms in node, 4.6 ms in the application; 0.32 ms at 79 KB, so linear | Each pass filters all the nodes by name; one index of the nodes by name, kept with the scan, would serve them all |
| O12 | A box pinned to one note finds its note again by reading the head of every note before it | `subrange.ts::pinnedNote`, from `narrowing.ts::noteSpan` | every keystroke, in a window with a box pinned to a note | 0.21 ms, the pinned note mid-document | Seen in the `note` window. The index of notes is kept through an edit since P20; the pin could be kept with it |

`AUDIT-perf-and-blocking.md` §A was read again against the code as it stands.
§A1–§A7 and §A9–§A11 are fixed; §A8's loop is still there, with the reason it
was kept written beside it. §B, the things that block, was read again on
1 December 2026 for [`docs/PLAN-2026-12-01-perf.md`](docs/PLAN-2026-12-01-perf.md):
§B1–§B8 are each answered in the source as it stands. That was a reading by
symbol; which test holds each was not looked up.
