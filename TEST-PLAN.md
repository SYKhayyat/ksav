# TEST-PLAN — what a check is for, and the checks this tree is missing

Standing brief, 2026-12-13: the owner's role for this line of work is *tester*.
The deliverable is this page, then the checks it names, in the order it names
them. The target is the class of defect that survives a green gate: the thing a
writer finds in the first minute of using the product (#336–#364), the model
logic sitting in the view, and the rule that two places implement and nobody
compares.

This page is a living page, not a record. It changes as the checks land. The
records it produces are `decisions/2026-12-13-the-test-plan.md` (the stance) and
the dated `AUDIT-*.md` reports when a layer finishes.

---

## 1. The finding, measured

On 2026-12-08 the owner used each app for a minute or two and found about ten
bugs in each. Twenty-five of them are still open, and every one is visible to a
writer. The gate was green through all of them: 207 `*.test.mjs` files, a
twenty-four-check gate, a browser suite, three cargo test binaries, an Emacs
suite.

The suite is not thin. It is **shaped** so that this class of bug cannot be
seen. Six shapes, each with the issues it let through:

**1. Two implementations, one rule, never compared.** `engine/src/model/latex.rs`
and `engine/src/model/context.rs` are separate emitters of the same model.
Nothing put their PDFs side by side until `test/rules/engines.mjs` (#358) did,
and in its first run it found five bugs at once: #354 (both TeX writers number
headings because `numbering` means page numbers), #355 (a tofu box on every
Org-imported note, because the note begins with U+200F), #356 (ConTeXt never
breaks a note across a page — 16 pages against Typst's 11 — and sets both
heading levels at one size), #361 (level-2 headings in LaTeX are set at body
size), #357 (every no-engine message names LuaLaTeX whichever engine was asked).
The same shape sits outside the engines: `fromOrg`/`toOrg`, the TS scan against
the engine's scan, the Emacs client against the wire.

**2. Fixtures instead of documents.** Every importer test is a string the test's
author wrote, so it carries the shapes the author thought of. The one real
document in the corpus carries what they did not: a footnote cited inside
another footnote's definition (#353), 93 continuation lines under 94 footnote
definitions (#364), an RLM at the start of every note (#355). One real perek
found five engine bugs the hand-made fixtures could not.

**3. A path instead of a rule.** Each test does the thing once, in the order its
author had in mind. #336 (a reload forgets the interface language and the
document's direction) and #352 (a document comes back in the tab's arrangement
rather than its own) are not one action breaking; they are a relation between
two states, and no test ever held one. `test/rules/explore.mjs` (#359) walks
random sequences and checks eight such rules today.

**4. A fence that asks a proxy question.** `lintconfig.test.mjs` asserted that
the *word* `wasmpkg` appeared in the ignore list, not that the pattern matched a
file — so an ignore that matched nothing stayed green for weeks. `harness.mjs`'s
`ok`/`notOk` took a third argument in 842 call sites and threw it away, so the
red #235 printed `got false` while the call site held the compile's own error
text. #236, #237, #327 are the same shape found three more times.

**5. An implemented surface that is not an offered surface.** `coverage.test.mjs`
exists because `#העתקתסיום` compiled correctly and no surface offered it.
Its finding repeats in #350 (four pane actions are mouse-only), #362 (85 of the
registry's commands have no key, and none is marked as deliberately keyless),
#363 (about thirty on-screen controls carry no command id).

**6. The model lives in the view.** 75,065 lines of TypeScript in `app/src`
against 25,263 in `engine/src`. The document's grammar is one of those TS
modules: 70 of the 185 modules in `app/src` import `./spans` to find out what
the document says, and 18,660 lines across 33 modules read the grammar and
answer semantic questions from it — the note index, which note is nearest the
caret, what a stretch of text says in words, which list item a line belongs to,
what number a `פריט` takes. The engine already answers all of this over the wire
(`scan`, `markup`, `notes`, `points`, `assemble` in `engine/src/services.rs`).
Two answers to one question is #238 (the TS scan on the typing path), #304 (two
live lexers plus about six regex walkers), #308 (tools reading the prelude as
text), #320 (the engine's note answer rebuilt per keystroke). It is also why a
rule can be true in Rust and false in the writer's hands.

None of the six is a missing test file. Each is a missing **kind** of check, and
a file per bug is the shape that produced the problem.

---

## 2. The stance

Four words, used the same way everywhere below.

- A **rule** is a sentence that must be true of the product, in the present
  tense, with no scenario in it: *a document comes back in the arrangement it
  was left in*; *each heading level has a size above the body's*; *every control
  on screen runs a command from the registry*.
- A **population** is the set a rule is held over: every engine × every document
  in the corpus × every heading in it; every command in the registry; every
  visible button in a two-pane window; every step of a random walk.
- A **fence** is the file that holds the rule over the population and names the
  failures. A fence is not a test of one path; if it has a scenario in it, the
  scenario is the population's *seed*, not its subject.
- A **known break** is a failure that already has an issue, listed in
  `app/test/rules/expected.mjs` with its number. The verdict is three-way:
  failing and listed prints with its issue and is not red; failing and unlisted
  is red, and the work is to file it; passing and listed is red too, because a
  fix that leaves its line behind stops the rule guarding anything.

To those four this plan adds one more, because the sixth shape needs it:

- A **ratchet** is a fence over a set that may only shrink. The set is written
  down in the fence, each member carries the file and the reason it is still
  there, and the check fails if the set grows *or* if a member is gone without
  the list being shortened in the same commit. DEBT is the name for it here.

The two standing rules from `PLAN.md` apply to every check below, and they have
each cost a red run already:

- **A fence that can be green on an idle machine and red on a busy one is
  measuring the wrong thing** (`browserlang.test.mjs` waited 2500 ms;
  `paneRefresh.test.mjs` compared two costs in one process).
- **A fence that asks whether a string appears where the question was whether a
  pattern matches is not a fence** (`lintconfig.test.mjs`).

---

## 3. The layers

Eight, ordered by defects found per hour of work. A fence named below without a
folder lives beside the three rule checks that exist (`app/test/rules/`). Each names the rule it states,
the population it holds it over, the file it lives in, what it costs, and the
open issues it would have caught. A layer is done when its exit test is true and
it runs in the gate or in the nightly.

### L1 — Differential: one rule, every implementation

**Rule.** Where two implementations claim the same thing, they answer the same
thing, and the answer is compared rather than trusted.

**Why.** Shape 1. Five of the twenty-five came from the first comparison anyone
ran, and it compared only what the PDFs show: glyphs, page count, heading text,
heading size, note text.

**Population.** Four comparisons, each a table:

1. **Engines**: `{typst, latex, context}` × corpus documents × rules. Exists
   (`test/rules/engines.mjs`, seven rules). Grows to the note apparatus
   (a note's placement, its height, its marker, its page — not just that the
   note's words appear), the chapter apparatus, and the two things #331 and #354
   already prove are different: shared identifiers, and what a knob means.
2. **Importer round trip**: `fromOrg` then `toOrg` then `fromOrg` over every
   corpus document — the note count, the body text outside notes, the heading
   tree, the list tree, all equal. Same for `.docx`. #364 is a round trip that
   loses everything after a definition's first line.
3. **Scanners**: the TS `scan` (`spans.ts`) against the engine's `scan` service
   over the corpus, place by place. Where they disagree, one of them is wrong
   and the answer is a decision, not a tolerance. This is also L7's oracle.
4. **Front ends**: the Emacs client against the wire, already fenced for shape
   (#237); grows to the same rule the browser app holds — a service's answer
   drives the same visible state.

**Fence.** `test/rules/engines.mjs` extended, plus two new checks beside them,
`roundtrip.mjs` and `scanners.mjs`, all reading `expected.mjs` for known breaks.

**Cost.** Engines: the slow one (one release build, two TeX engines, minutes).
Round trip and scanners: seconds to a minute in node, no browser.

**Catches.** #353, #355, #356, #331, #354, #329, #269, #268, #276, #364, #304.

**Exit test.** A document with a two-paragraph note, a `+` list inside a note, a
note inside a note, and a table gets to all three engines with the note's words
in the note, once; and the round trip returns it unchanged.

### L2 — The corpus is real documents, and it is a table

**Rule.** Every rule about reading or writing a document is held over documents
the owner wrote, not documents the test wrote. A hand-made fixture is allowed
only where a real document cannot be committed, and it says why in its header.

**Why.** Shape 2. One real perek: five bugs. The corpus is a table of two; the
machine has 715 Org files of the owner's own seforim under
`~/Documents/siach_shai`, 45 `.docx` files, and 112 `.ksav` files in the tree
already.

**Population.** Twelve to fifteen documents, chosen for the shapes that break
things rather than for size: mishnayos and iyun (note density differs by an
order of magnitude), a document with tables, one with nested lists, one with
`#כותרת3` and deeper, the English left-to-right UAT notes, one imported from
`.docx`, one from a real Word publisher, one trimmed to a few lines, and one at
sefer size (the 634 KB fixture is measured by hand today, not by a check).

**Where it lives.** `test/rules/corpus/`, each file with a line in a `SOURCES.md`
saying what it is for and what shape it carries. Size budget: under 2 MB total.
The whole bale is not committed: a check with `KSAV_CORPUS_DIR` set runs the
same rules over every document in it, so the owner can point a nightly at the
real tree and the repo stays cloneable.

**Cost.** The committed corpus adds seconds to node checks and a couple of
minutes to the three-engine run.

**Catches.** #364, #353, #346, #342, #340, #347, and every unread shape in the
bale that this list has not guessed.

**Exit test.** Twelve documents, three engines, every rule in L1 green or listed
with an issue; and one document imported from `.docx` whose text survives the
round trip.

### L3 — State rules over random walks

**Rule.** A relation between two states holds after any sequence of actions, not
in one sequence someone wrote down: what was opened comes back, what was set
survives a reload, the box the writer is in has the caret, a message is in the
language the interface is in.

**Why.** Shape 3. #336 and #352 are both of this kind, and `explore.mjs` was
built for them and checks eight rules. The remaining issues in this class —
#341, #349, #347, #340 — are one rule each that nobody holds.

**Population.** Every command in the registry the walk can run (the ones that
leave the app are named with their reason in `NOT_WALKED`), plus `@type` and
`@reload`, weighted toward the window, document, and language commands; walks of
thirty to sixty steps; a fixed seed per push and a new seed nightly. Walks that
are not reached do not pass — the run is "complete" only when every rule was
exercised.

**New rules to add, in order:**

- import: the word and character count describes the document that is open
  (#347), and the import report is in the interface language (#346);
- a document's own settings survive close and reopen, and opening B then A
  brings back A's;
- after any command, the pane the caret was in still exists;
- a note edited in the notes box and the same note edited in the body give the
  same document (the two boxes are one model, stated as a rule);
- nothing in the status strip and nothing in a notice is a raw translation key;
- every step leaves the document undoable in one keystroke.

**Fence.** `test/rules/explore.mjs` (rules as data, so the file barely moves).

**Cost.** About a minute a walk in the browser; the per-push run stops when
every rule is reached, the nightly runs longer and shrinks new breaks.

**Catches.** #336, #352, #341, #349, #347, #346, #340, #345.

**Exit test.** The per-push seed breaks #336 and #352 with a shrunk step list,
and after the fixes the same seed is green.

### L4 — The surface map

**Rule.** Every road into the product is visible from outside it: every control
on screen carries a command id, every command has a key or a written reason for
none, every message about an engine is built from the engine that was asked for,
and every command the help offers exists.

**Why.** Shape 5. `surfaces.mjs` holds two of these rules over the DOM and the
registry; it found #350, #362 and #363 on its first run.

**Population.** The built app in a two-pane window with notes on screen; the
registry; `DEFAULT_KEYS`; the shortcut card; every engine-selected and
engine-missing message.

**What grows:** the control map is read in more windows than one (a narrow
window, the settings drawer open, a document with no notes, the preview pane
alone, the commands list open), and each control's id is checked to be a *live*
command and not just a string. `boxlayers.ts:80` hides a control by
`[data-action=…]`, so an id that names nothing is a hidden command nobody can
reach.

**Fence.** `test/rules/surfaces.mjs`.

**Cost.** Seconds of browser time.

**Catches.** #350, #351, #362, #363, #128, #357, #345.

**Exit test.** Every on-screen control in every window carries a live command
id, and the keyless list is exactly the deliberate one.

### L5 — Documents nobody wrote

**Rule.** A document in the language's own grammar either compiles and prints
its own text, or it is refused with a diagnostic that points at a place in it.
Nothing in between — no silent drop, no printed source syntax, no panic.

**Why.** Every other layer is bounded by the documents somebody thought to save.
A generator is bounded by the grammar. `scanfuzz.test.mjs` already generates
input for the scanner; the engine has `parse.rs` and `diagnostics.rs` with a
source-located error type, and no check runs generated documents through all
three engines.

**Population.** Generated `.ksav`, in two families:

1. **Near-miss**: take a corpus document, apply one mutation from a fixed list —
   drop a bracket, close the wrong bracket, nest a note two deep (#332), put a
   note in a list item, a call in a call's argument, an empty argument, an
   unbalanced quote, a `#` with no name, a name from the wrong language, a knob
   with a value of the wrong type, a 400-character argument, a tab, a lone RLM,
   a CRLF. Must compile or diagnose; never panic, never print source syntax, and
   its diagnostic must carry a line.
2. **Grammar walk**: random well-formed documents from the same tables the
   prelude is generated from, so every command and every argument shape occurs.
   Must compile in all three engines and print the text it was given.

The first family is the bug-finder; the second is the regression keeper for the
commands nothing exercises.

**Fence.** `generated.mjs`, nightly, seed printed and replayable, plus a Rust test
beside the parser's own for the panic half (`parse_fuzz.rs`, in `engine/tests/`;
fast, per push).

**Cost.** The panic half is seconds. The three-engine half is minutes and belongs
to the nightly.

**Catches.** #332 (no test nests a note two deep), #297, #59, #57, #58, #62, and
whatever the mutations turn up.

**Exit test.** Ten thousand mutations of the corpus and two thousand generated
documents: no panic, no engine printing source syntax, and every refusal naming
a line.

### L6 — A fence has to be able to go red

**Rule.** Every fence in this tree has been shown to fail when the thing it
guards is broken, and the demonstration is part of the fence.

**Why.** Shape 4. `lintconfig.test.mjs` was green over an ignore that matched no
file; `harness.mjs` was green while discarding 842 observations. Both were
written by someone who believed they worked. A green check that cannot go red is
a comment with a clock cost.

**Population.** Every fence added by this plan, and the twenty-two gate checks in
turn. One mutation per fence minimum, stored beside it:

```js
// mutants: the check goes red when —
//   1. `showsWithin` returns the first body instead of the nearest
//   2. the corpus row for `uat` is deleted (a document that cannot be dropped)
```

**How it runs.** `mutants.mjs` copies the tree, applies each declared
mutation, runs the one fence, and fails if the fence stays green. Nightly for the
whole list; per push for the fences this change touched (read from `git diff`).

**Cost.** One run of one fence per mutant. Nightly over all of them is the long
job; per push it is a handful.

**Catches.** #327 and #236 for certain; and it is the only mechanism that makes
the rest of this plan worth writing, because it is what stops a fence from
rotting into a comment.

**Exit test.** Every rule check in `test/rules/` has at least one declared
mutation and goes red under it.

### L7 — The boundary: the model is Rust, the view is TypeScript

**Rule.** TypeScript may not decide what the document *means*. It may decide what
to draw and where, ask the engine what the document says, and hold the answer.

**Why.** Shape 6, and the owner's own reading: this wants to be MVC, and part of
the M is in the V. The consequence is not tidiness. A model with two homes has
two answers, and the writer gets whichever one the path reached — which is
exactly how #238, #304, #308 and #320 are still open. It is also why a rule can
hold in the engine's tests and break in the writer's hands: the app does not use
the engine's answer.

**What is debt, measured.** 18,660 lines across 33 modules read the document's
grammar and answer semantic questions. They sort into four kinds, and only the
fourth is acceptable:

| kind | example | verdict |
|---|---|---|
| re-implements a rule the engine has | `plaintext.ts` words of a range; `numbering.ts` list numbers; `notes.ts` the note index | move to the engine |
| reads the grammar to draw | `ksav-lang.ts` decorations, `bidi.ts`, `tagdim.ts` | keep, but over the engine's marks, not its own lexer |
| reads the grammar to edit | `insert.ts`, `lists.ts`, `table.ts`, `headings.ts` — the writer's own gestures | keep, on the engine's parse |
| holds a cache of an engine answer | `scanmemo.ts`, `indexmirror.ts` | keep, and prove it equals the engine |

**The fences.** Three, and they are the reason this layer is a layer rather than
a resolution:

1. **DEBT, a ratchet** (`boundary.test.mjs`, in `app/test`): a written list of the modules
   that read the document's grammar for a semantic answer, each with its reason
   and the issue that retires it. The list may shrink; it may not grow. A new
   module that imports `./spans` and returns a semantic answer fails the check
   until it is either moved to the engine or added with a reason.
2. **Vocabulary from the wire** (`grammar.test.mjs`): the command names,
   argument shapes, note kinds and destination names the app knows come from
   `engine.gen.ts`, which is generated from the engine's own tables. A literal
   `#הערה` in a module that is not a generated file, an insertion table or a
   test is red. This is #308's finding, held as a rule.
3. **Two answers must agree** (`scanners.mjs`, shared with L1): for
   every place in every corpus document, the TS scan and the engine's scan say
   the same thing. A module that caches an engine answer is held to the engine;
   the day the engine is the only answer, the check turns from *they agree* into
   *there is one*.

**Order of retirement** (each its own issue, nothing moves without its fence):
`plaintext.ts` (small, pure, already has an oracle in `plaintextcost.test.mjs`)
→ `numbering.ts` → `notes.ts`'s index (blocked on #320) → `deferred.ts` → the
scanner itself (blocked on the engine's incremental `answer`, #238).

**Cost.** The ratchet is a source sweep: seconds. The agreement check is node
over the corpus: under a minute.

**Catches.** #238, #304, #308, #320, #238's class, and the general case the owner
named: M in the V.

**Exit test.** The DEBT list is shorter at every milestone, never longer, and
`plaintext.ts` is deleted with the engine answering in its place.

### L8 — UAT, as rules

**Rule.** Every complaint the owner wrote after using the product is either a
rule in one of the layers above, or it is marked as a wish, with the issue that
carries it.

**Why.** `UAT.org` holds 34 complaints from real use, and not one of them is
executable. It is the cheapest list of real bugs in the repository and the only
one written by the person the product is for. #128 is a UAT line that became an
issue and then a bug report on its own.

**Population.** Every line of `UAT.org`, numbered, each with a row in
`uat.mjs` (in `test/rules/`): the complaint, the rule that would catch a regression, and
where that rule lives — or `wish`, named as such, so the list stops being a
mixture of bugs and hopes.

**Fence.** `uat.mjs` reads `UAT.org` itself, so a new line with no row
is red. That is what keeps the list alive after this plan is finished.

**Cost.** Reading and classifying: one sitting. The checks themselves land in
L1–L4.

**Catches.** The UAT lines that are still open bugs under other names, and
any future one the moment it is written down.

**Exit test.** Every line of `UAT.org` has a row; every row that is a bug has a
fence or an issue.

---

## 4. The rule catalogue

One table for the whole plan, `catalog.mjs`: `{ id, rule, population,
fence, issue }`, and the runners read it so a rule is data and adding one is a
row (#32's rule, which the three existing checks already follow). The three-way
verdict stays; the ratchet adds a fourth outcome, **shrunk**, printed when a
member of a list has gone without the list being shortened.

`expected.mjs` stays the one place a known break is written down, whatever layer
found it.

## 5. The order of work

Dependency-ordered. Each step is one issue, filed with its evidence before it
starts, and each names the fence it lands.

| # | step | layer | why now |
|---|---|---|---|
| 1 | corpus to twelve documents, with `SOURCES.md` and `KSAV_CORPUS_DIR` (#365) | L2 | everything else measures over it |
| 2 | importer round trip (`org`, `docx`) (#366) | L1 | #364 and #353 are open bugs it closes |
| 3 | scanners agree over the corpus (#367) | L1/L7 | it is both a bug-finder and the model's oracle |
| 4 | the DEBT ratchet and the vocabulary sweep (#368) | L7 | stops the model growing while the rest is built |
| 5 | `UAT.org` to rows (#369) | L8 | turns a document into a work list |
| 6 | six new state rules in the walks (#359) | L3 | #336, #352, #341, #347, #346, #340 |
| 7 | surface map in five windows (#360) | L4 | #350, #351, #362, #363 |
| 8 | apparatus rules in the engine comparison (#370) | L1 | #356, #331, #354's family |
| 9 | mutants: one per fence, per push for touched fences (#371) | L6 | makes 1–8 worth having |
| 10 | generated documents: the near-miss family, per push (#372) | L5 | #332 and the parser's edges |
| 11 | generated documents: the grammar walk, nightly (#372) | L5 | the registry's own table becomes the population |
| 12 | retire `plaintext.ts` to the engine (#373) | L7 | the first M that goes back where it belongs |

**Landed**, each in the gate with its known breaks listed:

| # | fence | what it found |
|---|---|---|
| 1 (#365) | `editor-corpus` | 14 documents, 1.2 MB of a 2 MB budget, a row each |
| 2 (#366) | `editor-roundtrip` | #374–#377 |
| 3 (#367) | `editor-scanners` | six of seven facts agreed on all 15 documents, and the seventh (#384) was the engine taking both halves of the delimiter list from the recovery pass while its `frames` came from the strict one — fixed, so all seven agree |
| 4 (#368) | `boundary` + `grammar` | 82 modules read the grammar, 5 are debt, 1 has no service |
| 5 (#369) | `editor-uat` | 34 complaints; 8 carried by an issue, 25 nobody watching |
| 9 (#371) | `editor-mutants` | the offering-list mutant survived until its names were real |
| 8 (#370) | `engines` | Typst, the reference, prints notes a page early by two routes (#386 sticky headings, #387 a relayout); both TeX writers read `numbering` as heading numbers, and LaTeX never empties the page style (#354); every note's entry marker reaches the page; an unknown heading knob is refused by both TeX writers, and a height in lines is one height in Typst and refused in so many words by TeX |
| 10 (#372) | `editor-generated` + `parse_fuzz` | 400 mutations, nothing refused, nothing thrown; the near-miss list L5 names (a dropped bracket, the wrong closer, a note two deep, a note in a list item, a call in an argument list, an empty argument, an unbalanced quote, a `#` with no name, a name from the wrong language, a knob with the wrong value type, a 400-character argument, a tab, a lone RLM, a CRLF) in both the node walk and the Rust parser/compile half, with a refusal required to name a line and no source syntax allowed on the page |
| 11 (#372) | `editor-grammarwalk` | well-formed documents from the registry's own table, seeded and replayable: every command the capability table says an engine prints occurs, builds, and prints its witness words, and a command the table refuses is refused by `ksav report` with a line — Typst compiles all of them, the TeX engines build the covering prefix |

Step 3's oracle is why step 4 could be written: the boundary's `MODEL` entries can
be *retired* only when a second implementation is compared and agrees, and that is
what `scanners.mjs` does.

Step 11 is its own check (`grammarwalk.mjs`) rather than only `npm run fuzz`: the
near-miss family and the grammar walk are different populations, and the 2000
document sweep rides `KSAV_GRAMMAR=2000 KSAV_GRAMMAR_SEED=random` on the schedule
in the latex job beside `KSAV_FUZZ=400`; per push the defaults are 24 and 24.

Step 8 (#370) is landed: a note's page (on its anchor's page or the next),
that no note is printed twice, that every note's entry marker is set smaller
than the note's own text, that an engine breaks notes across pages where Typst
does, and what `numbering` means (a built pair per engine, on and off) are rules
over the corpus in `engines.mjs`; `pdf.mjs` reads Typst's `ActualText` and each
run's position so a page can be read in both directions. The two knob blocks
ask the rest: an unknown heading knob is a refusal naming the knob in all three
engines, and a height in lines (`שורות(2)`/`lines(2)`) is one height in Typst
and refused in so many words by both TeX writers.

**One more thing landed outside the plan's numbering**: the suite is green end to
end for the first time (`fac2397`), which is what let the documentation fence
speak again and name two counts in `ksav/README.md` that had been left eight files
behind. (The totals live in that README, where a fence re-measures them; restating
them here is how a document acquires a number nothing checks.) Two of the four
reds were the check (#337's shape) and two were a new bug (#385: a reload with the
window in preview came back with an empty toolbar and no way to get it).

Steps 1–5 are machinery; 6–8 are the ones that close open bugs; 9 makes them
stick; 10–12 are the growth.

## 6. What this plan does not do

- **No coverage percentage.** A line covered is a line executed, not a rule held.
  The one number worth having here is how many of the DEBT list's modules are
  still there.
- **No screenshot diffing.** It would fail every week on font and antialiasing
  noise and teach the same lesson the timing fences did.
- **No end-to-end run of the file pickers, print dialog or share sheet.** They
  are named with their reason in `explore.mjs` and stay named.
- **No new framework.** Every check above is node or Rust, in the shape of
  `test/rules/`, `test/harness.mjs` and `engine/tests/`.
- **No re-testing of what a fence already holds well.** The note layout oracles
  (`engine/tests/deferred_notes.rs`) and the change-cost meters are not the
  problem; a rule already held by a fence that can go red is left alone.

## 7. Risks

- **Flaky fences.** The two standing rules above, applied before any fence is
  committed: wait for a condition, never for a duration; compare one process
  against itself, never two machines.
- **A slow gate is a gate people skip.** L1's engine run and L5's grammar walk
  are nightly; the per-push set is L3's fixed seed, L4, L7, and the panic half of
  L5.
- **TeX availability.** The engine comparison needs LuaLaTeX and ConTeXt and
  names that in its failure, as `engines.mjs` already does.
- **The corpus is the owner's words.** Committed documents are public in the
  repository. The selection is his; each row in `SOURCES.md` says so.
- **A ratchet can be gamed** by adding a row with a reason. The reason is checked
  for two things: an issue number, and that the module does not merely re-export
  another member.

## 8. Next

**By stage.** `TEST-STAGES.md` reads this plan the other way round: for each
stage a document goes through (input, understanding, showing it, controls,
the preview, files, keeping it), which test goes red for each kind of problem,
and which cells nothing watches yet. New work is ordered from there.

The record of the stance is `decisions/2026-12-13-the-test-plan.md`, and the
debt it names is the first section of `PLAN.md`. Every step in §5 is filed
(#365–#373, and #359 with #360 for steps 6 and 7), with its evidence and its
exit test in the issue. This page's layer sections are edited in place as the
layers land: a layer that is done says so, with the run that shows it.
