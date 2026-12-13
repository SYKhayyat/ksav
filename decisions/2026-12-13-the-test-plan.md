# A check is a rule held over a population, not a path someone walked

On 2026-12-08 the owner used each app for a minute or two and found about ten
bugs in each. Twenty-five of them are still open (#336–#364), every one visible
to a writer, and the gate was green through all of them: 207 `*.test.mjs` files,
a twenty-two-check gate, a browser suite, three cargo test binaries, an Emacs
suite. `TEST-PLAN.md` is the answer to *why*, and this record is the stance it
takes, so a later session can be held to it.

## Decided

- **A check is a rule over a population.** A rule is a present-tense sentence
  with no scenario in it (*a document comes back in the arrangement it was left
  in*). A population is the set it is held over (every engine × every corpus
  document; every visible control; every step of a walk). A test that names one
  path is a seed for a population, or it is the shape that let twenty-five bugs
  through.

- **Real documents before fixtures.** A fixture carries the shapes its author
  thought of. One real perek carried a footnote cited inside another footnote's
  definition (#353), 93 continuation lines under 94 definitions (#364) and an
  RLM at the start of every note (#355), and found five engine bugs that no
  hand-written fixture had. The corpus is a table and the owner's own files are
  its source; it is committed as a sample, and the whole bale is reachable with
  `KSAV_CORPUS_DIR` so the repository stays cloneable.

- **Two implementations of one rule are compared, not trusted.** The first
  three-engine comparison found five bugs in one run (#354, #355, #356, #357,
  #361). The same comparison is owed to `fromOrg`/`toOrg`, to the TS scan
  against the engine's scan, and to the Emacs client against the wire.

- **A fence must be shown able to go red.** `lintconfig.test.mjs` was green over
  an ignore that matched no file; `harness.mjs` was green while discarding 842
  third arguments. Both were written by someone who believed they worked. Every
  fence added from here declares at least one mutation that turns it red, and
  the mutants run nightly for the whole list and per push for the fences a change
  touches.

- **The model is Rust; the view is TypeScript; the boundary is a ratchet.**
  Measured: 75,065 lines of TypeScript in `app/src` against 25,263 in
  `engine/src`, and 18,660 lines across 33 TS modules that read the document's
  grammar and answer semantic questions from it — the note index, nearness to
  the caret, a range's words, a list item's number. The engine already answers
  those over the wire (`scan`, `markup`, `notes`, `points`, `assemble` in
  `engine/src/services.rs`). Two answers to one question is #238, #304, #308 and
  #320, and it is why a rule can hold in the engine's own tests and break in the
  writer's hands. So: a written list of the modules that still read the grammar
  for a semantic answer, each with its retiring issue; the list may shrink and
  may not grow (`test/boundary.test.mjs`). Retiring `plaintext.ts` first, then
  `numbering.ts`, then the note index once #320 lands, then `deferred.ts`, then
  the scanner itself when the engine's `answer` is incremental (#238).

- **`UAT.org` becomes executable.** 34 complaints from real use, none of them
  checked. Each gets a row: the rule that would catch it, or `wish`. A new line
  with no row is red, so the list stays alive after the plan is finished.

- **The gate stays cheap and the nightly does the long work.** Per push: the
  fixed random seed, the surface map, the boundary sweeps, the parser's panic
  half. Nightly: the three-engine comparison, the new seed's walks, the grammar
  walk, the whole mutant list.

## Evidence

`TEST-PLAN.md` §1 carries the six shapes and the file:line for each, measured on
this tree on 13 December 2026. The engine comparison's own numbers are in
`app/test/rules/engines.mjs` and `expected.mjs` (21 known breaks across two
corpus documents and three engines).

## What this replaces

Nothing. `test/rules/` (#358, #359, #360) was the first instance of the stance
and this record generalises it; the twenty-two gate checks that hold a local
property well — the change-cost meters, the note layout oracles, the wire
comparison — are left alone, because a fence that can go red is not the problem.
