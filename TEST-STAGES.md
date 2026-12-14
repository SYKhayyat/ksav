# TEST-STAGES: every stage, watched for every kind of problem

`TEST-PLAN.md` says *how* ksav is tested (the layers L1–L8). This page says
*what is being watched*. It asks one question per stage a document goes
through: **if anything goes wrong here, which test goes red?**

## Why this page exists

Covering each bug a writer found is not enough. A test written for a bug
catches that bug coming back. It does not catch its sibling. Two cases from
2026-12-14 show the pattern:

- **#338.** A height in lines had three spellings (`שורות(4)`, `lines_of(4)`,
  `lines(4)`). The Rust side and the Typst side each knew a different two.
- **#388.** UAT 20 was closed by #129 and fenced. But the fence spelled a line
  break as the command `#מעבר_שורה`, and the writer had typed Typst's `\`. The
  complaint was still there.

Both are one *kind* of problem: **a spelling the fix did not think of.** A test
that watches the kind lists every spelling every side accepts and checks that
they agree. A test like that would have caught both.

So each stage below is checked against each kind of problem. Each check is a
rule over a population (every document in the corpus, every control, every
spelling), not over one hand-made example.

## The stages

| # | stage | what happens there | owner (MVC) |
|---|---|---|---|
| 1 | **Getting input** | typing (keys, both keyboard languages, brackets, Enter, paste); importing Org, Word, Markdown; opening a file | view takes it in, model decides what it means |
| 2 | **Understanding it** | parsing: what is a note, a heading, a height, an error | **model, Rust only** |
| 3 | **Showing the input** | the source pane: chips, hidden markup, fading, caret, direction | view draws what the model says |
| 4 | **Showing controls** | menus, toolbar, context bar, status line, settings, panes and tabs | view; every control is a command |
| 5 | **Showing the output** | the preview, and how it follows the caret and the scroll | view of the engine's pages |
| 6 | **Producing files** | PDF from Typst, LuaLaTeX, ConTeXt; exports to text, Markdown, Org, HTML, Word, Typst | model (engine) |
| 7 | **Keeping it** | save, save as, reload, autosave, a crash and what survives it | model holds the truth, view restores itself |

## The kinds of problem

| kind | the question every stage must answer | example |
|---|---|---|
| **A. it breaks** | does any action, from any state, throw or crash? | UAT 4, 13, 15, 16 |
| **B. spellings** | does every spelling of one thing mean the same, on every side? | #338, #388 |
| **C. two answers** | when two parts answer the same question (TypeScript and Rust, engine and engine, preview and export), do they agree? | #384, #354, #349 |
| **D. it survives** | is it the same after a reload, a save, a round trip? | #347, #364 |
| **E. the writer can see it** | is it visible, readable, not covered? Does on look different from off? | #343, #348, UAT 3, 11 |
| **F. real documents** | does it hold on the corpus, not only on a two-line example? | #353, #355 |
| **G. direction** | does it hold in Hebrew and English, RTL and LTR, either keyboard? | UAT 5, 8, 23, 30 |

## The grid: what watches each cell today

✓ a gate check watches it · ½ watched in part · **gap** nothing watches it

| stage | A breaks | B spellings | C two answers | D survives | E can see | F real docs | G direction |
|---|---|---|---|---|---|---|---|
| 1 input | ½ `browser-fileactions` (#398) | ½ `editor-spellings` (Org; #396) | ½ `editor-roundtrip` (Org only) | ✓ `editor-roundtrip` (rule 7) | **gap** | ✓ corpus | **gap** (keyboard) |
| 2 understanding | ✓ `editor-generated` | ½ `height_spellings.rs` (heights, the reserve) | ✓ `corpus-scanners`, `boundary` | — | ½ diagnostics | ✓ | **gap** |
| 3 showing input | ½ explore | **gap** | **gap** (view vs model) | ½ firstminute (#347) | ½ `browser-firstminute` | ½ (one document) | **gap** (caret side) |
| 4 controls | ½ explore | — | ½ firstminute (#349), `browser-reload` (drawer vs settings, #400) | ✓ `browser-reload` (#400) | ½ `browser-surfaces`, `browser-toggles` | ½ | **gap** |
| 5 showing output | **gap** | — | **gap** (preview vs PDF) | — | **gap** (scroll) | **gap** | **gap** |
| 6 files | ½ engine tests | ½ `uatlive` (#388) | ✓ `engine-corpus` | ✓ Org `editor-roundtrip` (#393, #394) | ½ engines (heading sizes) | ✓ (PDF), ½ `editor-exports` (not HTML, Word: #395) | **gap** (HTML, LTR docs: #395) |
| 7 keeping | **gap** (save as) | — | — | ½ firstminute reload | **gap** | **gap** | — |

## What fills the gaps, by stage

Each item is one test. It names the rule and the population. Problems already
known go in `expected.mjs` (or `KNOWN` in a Rust test) under their issue, so
the gate stays green while new breaks still turn it red.

**Tech debt first.** The model must be in Rust before the view can be checked
against it. So stage 2 comes first, and its B and C cells decide the rest.

### 2. Understanding (first)

- **B: the vocabulary agrees.** The *tables* already agree, and are fenced:
  `commanden.test.mjs` holds the Hebrew↔English command pairs against Typst's
  own parse of the prelude, and `enginefacts.test.mjs` holds the value words
  (placements, overflow moves) against `_en_values` and Rust's `vocab.rs`. What
  nothing holds is the *spellings inside a value*: units like `lines_of(4)`
  (#338, found by `height_spellings.rs`) and syntax like the Typst `\` for a
  forced break (#388, found by `uatlive.mjs`). `height_spellings.rs` now asks
  it of a region's height: in lines (#338) and as a length written eight ways,
  where `em` and a sum are both broken (#389). It also asks it of the inline
  reserve `#מסמך(אזור_הערות: X)`, given to the refuse policy in six spellings:
  too small must be refused by the policy itself, and ten times larger must
  compile. `%`, `em` and a sum do neither. They stop the compile with Typst's
  own error, which the first draft of the test counted as a refusal (#390).
- **C: no grammar outside Rust.** The `boundary` ratchet (#368) only ever
  shrinks. Each module retired to the engine is first compared with the engine
  over the corpus (the way `scanners.mjs` did it), then deleted. Next up:
  `plaintext.ts` (#373), then the export walker in `interchange.ts` (#388's
  root cause).
- **G:** the same corpus with an English document and a mixed one, so direction
  is a fact the model reports, not one the view guesses (UAT 30).

### 1. Getting input

- **A: every file action from every state.** ✓ `browser-fileactions`
  (`test/rules/fileactions.mjs`): each of the 19 File-menu actions, read from
  `placement.ts`, from a fresh, a typed, an emptied and an imported document,
  with the File System Access pickers and, typed, without them. None may throw
  or leave the status line saying it failed, and each must answer with
  something a writer can see. A third world, **refusing**, has the browser
  refuse the dialog (a `SecurityError`, as Chromium does when an export has
  compiled past the click that asked for it). Save As and every export must
  also end with the file itself, written or downloaded, and a Save after Save
  As must write that file: a status saying "exported" over no file is still
  the bug. 290 checks: 281 pass, so the bugs of UAT 4, 13, 15, 16 and 26
  are fixed and now stay fixed. The other 9
  are #398: when the dialog is refused, Open, Save As and seven exports say
  nothing, because `files.ts` reads any picker error as a cancel. Markdown has
  no importer yet.
- **B: every spelling of a thing reads as the same thing.** ½: `editor-spellings`
  (`test/rules/spellings.mjs`) holds the Org families (note, code, heading). Each
  other spelling must import to exactly what the plain one does. Four Org
  spellings fail today (#396, #364); Markdown and Word spellings are still a gap.
- **B, G: the key table.** Every command's key, pressed with the Hebrew layout
  and with the English one, does the same thing (UAT 5, #164).
- **E: typing does what it shows.** A rule per context: Enter in a paragraph, a
  list, a note, a note inside a list (UAT 9, 10); every bracket typed alone (UAT
  12); the caret after typing Hebrew sits to the left of the last letter (UAT 8).
- **C, D:** Word import round trip over the corpus, as Org has now (#366).

### 3. Showing the input

- **C: the view draws what the model says.** For every construct the model
  reports in a corpus document (note, heading, escaped character, region), the
  source pane draws it the agreed way, and draws nothing the model did not
  report (#342, #364).
- **E:** firstminute's checks (gaps, sizes, fading, nothing moves when the caret
  moves) run over every corpus document, not only the perek.
- **G:** an English document opens LTR, and its caret and alignment buttons
  follow (UAT 30, 31).

### 4. Showing controls

- **E: on looks different from off.** ✓ `browser-toggles`
  (`test/rules/toggles.mjs`), UAT 3, 6. The header's toggle chips
  (`[data-chip][aria-pressed]`: record and nikud) are pressed for real, measured,
  and pressed back: the press flips `aria-pressed`, the two looks differ, and the
  second press restores the first. The ribbon's toggle buttons (7, on every tab)
  follow the caret, so their attribute is set and the look measured. 17 checks,
  all pass. Choices drawn as `.on` (the note presets, the style presets) are not
  toggles and are not asked yet.
- **E: nothing is covered.** Every panel and popup opened in turn, in five window
  sizes: its box is not under the preview or off-screen (UAT 11, #360).
- **E: messages are words.** Every status and error string the app can show is
  listed. Each names the thing and what to do (UAT 17, #346).
- **E: a modal is a dialog.** Every overlay the app opens (the form, the palette,
  the switcher and seven more) is announced as a modal dialog with a name. None is
  today: `overlayPanel` builds a bare `div` (#399).
- **D: every control is the same after a reload.** ✓ `browser-reload`
  (`test/rules/reload.mjs`): every control in the settings drawer (99 today,
  found by their `data-setting` names, so a new row is checked without a line
  changing) is set to a value it did not have, through its own events, and
  the window is reloaded. Each must take the change and come back with it:
  264 checks with the 4 C half below, 262 pass. The two that fail are #400: the Escape that closes the
  drawer also closes the minimap strip, whose close writes the setting off, and
  the drawer goes on showing it ticked. #385's own path (a preview-only window)
  has its fence in `previewboot.test.mjs`.
- **C: the drawer agrees with the settings.** Half of it, in the same file:
  before the reload every drawer control named after a stored setting must show
  what `ksav.settings` holds. It caught #400's second fault (a ticked box over
  `minimap: false`) without being aimed at it. Page setup, which lives in the
  document, is not asked yet.
- Panes and tabs: a random walk of split, swap and move keeps one copy of each
  document (UAT 35).

### 5. Showing the output

- **E: the scroll rule.** The preview moves only when the caret's page leaves
  the view. It never jumps to the end; it can always reach the top (UAT 1, 32,
  33). Measured as positions over a scripted walk, not by eye.
- **C:** the preview's pages agree with the exported PDF's (same page count, same
  page for every note).

### 6. Producing files

- **F: exports over the corpus.** Done for text, Markdown and Org:
  `test/rules/exports.mjs`, gate check `editor-exports`. No command is left,
  no word is lost, and every note arrives, over every corpus document. Its
  first run found #391 (a paragraph that opens with a note becomes a second Org
  definition) and #392 (Org's `\\` imports as printed backslashes). Still to
  come: HTML and Word, which are written in the browser.
- **F: a note that must break.** `synth-long-note.org` has two notes longer than
  a page. Typst builds no real document in which it splits a note (biurim-tos
  does not build, #378), so the engines' break rule had nothing to judge until
  this document existed. Its first run found #397: ConTeXt ends the book with
  two pages that hold only their numbers. The engines' rule "no page is empty
  but for its number" now holds every engine to Typst's count of such pages.
- **D:** export → import → export is stable. ✓ for Org: `editor-roundtrip`'s rule 7,
  "a second round trip changes nothing", found that 9 of 16 documents change on
  every save and reopen: escapes double (#393), a formula leaves its sentence or
  its note (#394), an escaped bracket becomes a formula (#375). Markdown has no
  importer, so there is nothing to round-trip yet.
- **G:** HTML and Word carry the document's direction (UAT 23). Blocked on #395: the CLI cannot write HTML, so a corpus check has no way to reach `compile_html`.
- **E:** an endnote is not crammed against the text (UAT 24), and the Typst
  export is not padded with the whole prelude (UAT 21). Both are measured.

### 7. Keeping it

- **D:** save, reload and save as keep the text, the settings and the window
  arrangement, byte for byte, over the corpus.
- **A:** a crash mid-edit loses nothing typed (a killed tab is reopened).

## How we know a check is real

Every check carries a `# mutants:` header: the product as it is, the bug fixed
(or faked), and a known entry removed. Each one is run, not assumed (L6,
`editor-mutants`).
