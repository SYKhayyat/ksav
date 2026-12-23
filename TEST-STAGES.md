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
| 1 | **Getting input** | typing (keys, both keyboard languages, brackets, Enter, paste); importing Org and Word (Markdown is export only, `fileui.ts:377-379`); opening a file | view takes it in, model decides what it means |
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
| 1 input | ½ `browser-fileactions` (#398) | ✓ `editor-spellings` (Org #396; Word #420, #421, #422) | ✓ `editor-roundtrip` (Org), `editor-wordimport` (Word; #418, #419) | ✓ `editor-roundtrip` (rule 7) | ✓ `browser-typing` (Enter, Ctrl+Enter, brackets, paste, HTML paste) | ✓ corpus | ✓ `keylayout` (letters, digits), `browser-direction` (caret) |
| 2 understanding | ✓ `editor-generated` | ½ `height_spellings.rs` (heights, the reserve) | ✓ `corpus-scanners`, `boundary`, `editor-owners` (18 of 22 decisions outside the core, #442/#443/#444), `editor-readers` (42 readers, 17 of them model; a new one is red), `engine-minigui` (a second GUI: 6 of 10), `browser-incremental` (typing costs work; #445), `browser-undoable` (26 pass, 1 red: #447) | ✓ `corpus-understood` (#436) | ✓ `browser-diagnostics` (#378) | ✓ | ½ `editor-docdir` (#404; the rule is still TypeScript) |
| 3 showing input | ✓ `browser-showing` | ✓ `browser-drawn` (spellings pass) | ½ `browser-drawn` (#342, #405, #406) | ✓ `browser-survives` (#347) | ✓ `browser-legible`, `browser-firstminute` | ✓ `browser-firstlook` (#343, #344, #345, #348) | ✓ `browser-direction` |
| 4 controls | ✓ `browser-explore` (exports, menus; #411), `browser-panewalk` (pane menu, UAT 35) | ✓ `browser-doors` (key, menu, palette, button; #429, #430, #431) | ½ firstminute (#349), `browser-reload` (drawer vs settings, #400), `browser-pagesetup` (#408), `latex-marksprint` (B and I against the page; #405, #425, #426) | ✓ `browser-reload` (#400) | ½ `browser-surfaces`, `browser-toggles`, `browser-dialogs` (#399, #401), `browser-covered`; ✓ `browser-popups` (#438) | ✓ `browser-covered` on three corpus documents | ✓ `browser-covered` in English |
| 5 showing output | ✓ `browser-previewpages` (it compiles) | ✓ `latex-printspellings` (#435) | ✓ `browser-previewpages` (page count), `browser-notepages` (each note's page) | ✓ `browser-previewreload` (#433) | ✓ `browser-scroll` (#402, #403) | ✓ `browser-previewpages` (corpus but biurim-tos, #378) | ✓ `latex-pdfdir` |
| 6 files | ✓ `editor-generated` (exports, PDF, HTML of broken ksav) | ✓ `editor-uatlive` (10 constructs × 3 formats × corpus; #388, #439), `engine-typfile` (the .typ is the document plus a header), `exports.test.mjs` (the Word extension contract) | ✓ `engine-corpus` | ✓ Org `editor-roundtrip` (#393, #394) | ✓ `latex-linegaps` (#424), engines (heading sizes), `assemble.rs` (UAT 21) | ✓ (PDF), ✓ `editor-exports`, `latex-htmlexport` (HTML, Word; #410) | ✓ `latex-pdfdir`, `latex-htmlexport` |
| 7 keeping | ✓ `browser-keeping` (a killed tab) | ✓ `latex-keptspellings` (#437) | ✓ `browser-panewalk` (each pane in one tab) | ✓ `browser-keeping` (text), `browser-reload` (settings), `browser-arrangement` (window, tabs) | ½ `browser-arrangement` (boxes, splitters), `browser-keeping` (the saved line) | ✓ `browser-keeping` (whole corpus) | ✓ `browser-keeping` (inferred and set by hand) |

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
  It also asks it of a band or stream heights list. The list is cut at its
  first `)`, so `(שורות(4), 5cm)` loses the 5cm (#423).
- **C: the core owns every decision about a document.** ✓ `editor-owners`
  (`test/rules/owners.mjs`) and `engine-minigui` (`test/rules/minigui.mjs`): the
  target, not the ratchet.
  - The rule: the client is a *rendering of answers*. Every decision about what a
    document means or should become is the engine's; every decision about what
    the screen looks like is the client's; nothing may be both. The bias is
    model-heavy on purpose — when a decision can plausibly live in the core, this
    file asks for it to.
  - **22 decisions named**, each with the service that must answer it and the
    client code that answers it today, in four groups: what the document is (12),
    what an edit means (5), what is valid (2), and the vocabulary/lexicons (3, the
    only ones the core owns today besides `compile`'s pages and `places`).
  - **18 of 22 are still made outside the core.** That number is the burn-down:
    74 checks, 42 pass, 32 listed under #442 (build the service), #443 (delete
    the client's second answer) and #444 (the editing rules), target 0.
  - **The other direction is asserted too:** the core carries no CSS, no class
    names, no stacking order, no pointer rules, no pixel measurements — a core
    that decides looks is a core a second GUI cannot reuse.
  - **A second GUI, written to prove it** (`tools/minigui/index.html`): one HTML
    file, no build step, not one line from `app/src`, served from its own origin
    and allowed onto the engine by `KSAV_ALLOWED_ORIGINS`. It opens a file, shows
    the markup, the notes and the pages, and saves Markdown. 10 checks: 6 pass, 4
    expected under #442 — and the four reds are the measured answer to "can a
    different GUI be bolted on": it can, minus the words, the direction, and the
    conversion in and out.
  - Traps worth keeping: `/notes` is the one *stateful* service (an id and the
    text once, then edits), which is the shape a typing client needs; `/scan` is
    one-shot, so a second GUI on a big document has no incremental markup to ask
    for — that is why `spans.ts` exists. And a 404 without CORS headers makes
    `fetch` *reject*, so a missing service and a refused origin look alike to a
    page unless it catches.
  - Why these tests are TypeScript while the model's tests are not: ownership is
    the one question that must see both sides at once. The moment a decision is
    the core's, its own tests are the core's, in `engine/tests`.
  - Mutants: `owners-service-the-engine-lacks`,
    `owners-core-decides-looks`, `minigui-imports-the-app`.
- **C1: nothing new reads the document without being classified.** ✓ `editor-readers`
  (`test/rules/readers.mjs`). The fence that closes the door the model used to
  arrive through.
  - The population is **computed from the tree**, not written by hand: every
    module in `app/src` that reads the document (`docTextOf`, `sliceDoc(`, `scan(`,
    `plainText(`) and does not build DOM. 42 modules today.
  - Every one must be **classified here** with a category — `model`, `render`,
    `cache`, `transport`, `plumbing`, `linter` — and a `model` entry must name the
    issue that moves it. A new module that answers a document question is red on
    the push that adds it, which is the moment the decision is cheap.
  - 17 of the 42 are `model`. That count and the total are ratchets that may only
    fall; a stale entry is red (a module that stopped reading, or a name that no
    longer exists).
  - The table is shared with `owners` (one data file, `test/rules/ownership.mjs`), and the two fences
    check each other: every `model` module must be named by a decision question,
    every module a question names must exist, and no question may be answered by
    offset arithmetic. That cross-check is red today — **#446**: seven model
    modules (3,609 lines: `noteflow`, `notedelete`, `editorcommands`,
    `tagselect`, `actionsurface`, `table`, `styles`) are named by no question at all.
  - What it does not see, and why that is written down: a module that draws through
    CodeMirror *decorations* rather than the DOM (`narrowing.ts`, `paneview.ts`)
    is a renderer this rule cannot recognise, so those sit inside `owners`
    instead. Two fences, two ends of one question.
  - Mutant: `readers-a-new-reader-arrives` — a module added by the runner that
    reads the document and draws nothing — killed.
- **C3: a keystroke costs what changed, not the document.** ✓ `browser-incremental`
  (`test/rules/incremental.mjs`), asserted as **work, never as time**.
  - `src/counters.ts` puts the editor's own tallies on the window — layouts asked
    for, lexer passes, whole-document scans, markup walks (`customizeState()` in
    `ribboncustomize.ts:689` is the precedent for a hook that exists for a fence).
  - Ratchets, measured 2026-12-15: one layout per burst of typing (with and
    without a preview), ≤10 lexer passes, ≤2 markup walks, ≤12 whole-document
    scans per page when a preview opens.
  - **The target is red and listed:** `typing takes no whole-document scan` —
    six characters cost six whole-document scans on a 120 KB sefer (**#445**), and
    opening a preview cost 212 for a 27-page document.
  - Why not milliseconds: five corpus documents went red on 2026-12-15 for a fixed
    10 s timeout under load, every one green alone. The counts above are identical
    on an idle machine and a loaded one.
  - Mutant: `incremental-compile-per-keystroke` (debounce set to 0) — killed.
- **C4: the population, and the machine.** `test/rules/budget.mjs`, used by every
  fence that was excluding a document or assuming an idle box.
  - **Tiers, not exclusions.** Every document is measured by the cheap half of a
    rule every push; the expensive half runs over a rotation of the heavy ones
    (over 64 KB), chosen from the commit id, so the whole corpus is covered within
    four pushes and no push pays the worst case. `KSAV_POPULATION=all` runs
    everything (the deep gate), and each rule records which documents it deferred
    and when they come round — a deferral is reported, never silent.
  - **The heavy lock.** Opening a browser, starting the engine binary and
    rebuilding either take an on-disk lock, so no two heavy jobs run at once; it is
    re-entrant per process (a rule that needs both doors must not wait on itself),
    and a lock whose holder died is taken over. This is the mechanism that would
    have prevented the flakes of 2026-12-15.
  - **Load, measured rather than assumed.** `loadFactor(page)` times a reference
    loop in the page it is about to drive and multiplies the fence's waits by the
    ratio, clamped 1–6. Load moves the reference and the work together.
  - **Flakiness as a number.** Every retry in `fileMenu` is counted; the rules that
    use it record `no click in this run needed a second try`, a check that may only
    fall. A green kept by a third attempt is no longer invisible.
  - **A deferral is a fact the judge is told, not a stale claim.** Each rotating
    rule passes its deferred document names to `judge`, and a listed check whose
    document is away is reported as *not measured this push* instead of red. The
    first cut of this was a `rotates: true` flag on one entry, which fixed that
    line and would have been forgotten on the next — the names are the rule's own
    statement, so nothing has to be remembered.
- **C5: no setting and no string outlives the code that used it.** ✓ `editor-registries`
  (`test/rules/registries.mjs`), two registries walked as populations.
  - **Settings** — the 57 keys of `DEFAULTS`. Each must be *read* somewhere other
    than the module that declares it (`settings.key`, `s.key`, `cfg.key`,
    `docConfig().key`, or destructured from one of those); a key that is typed,
    defaulted, stored and drawn, and read by nothing, is a control that does
    nothing. **#434** was found by hand in an hour; **#450** (`previewSide`) fell
    out of the first run in seven seconds. The same fence asks that every default
    is a declared field and that every field with no default is *optional* — a
    required field with no default is `undefined` by promise.
  - **Strings** — the 1,779 keys of both dictionaries. Every key must exist in
    Hebrew and in English, be non-empty, and be **named by the code**: as a
    literal, or as parts a call site assembles (`t("structure." + kind)`,
    `t(cmd + "Lede")`, `t("headingLevel" + n)`). **#451** is the six that appear
    nowhere. The reverse question is asked too — a call site naming a key that does
    not exist prints a raw dotted identifier at the writer — and the first run of
    that half found only a *comment* (`actions.ts:252` explains that
    `t("sc.style.PIRUSH")` would print the raw key), which is why the scanner strips
    comments before reading call sites.
  - What it does not see: a key reached only through a string built from data at
    runtime (`t(map[someSetting])` where `map` holds keys of another name); the
    drawer's own binding is checked in one direction only (a row naming a key that
    is not a setting is reported, a setting with no row is not — `theme`, `lang`
    and the drag-placed panels are drawn by other surfaces).

  - **A deferred row's issue is asked about, on demand.** `node tools/expected-audit.mjs`
    looks up every issue number `expected.mjs` defers to and says which are open,
    closed or missing — CI cannot ask (no tracker, no token) and the suite can only see
    the other half (a row that starts passing). Today: 52 issues, all open, none
    missing. A **closed** one is the smell: either the fix landed and the row is stale,
    or the fix did not do what its title said.
  - **A fence that names an undeclared variable is red before it runs.** `node
    --check` parses and resolves nothing, so a rule using a name its own file had
    renamed parsed clean and threw `ReferenceError` minutes into a CI job (two
    fences at once, 2026-12-15). `rules-lint` runs `no-undef` over
    `test/rules` and `tools`; the rest of the recommended set is off for those
    files on purpose. Proved with a scratch file: an undeclared name is one error.
- **C2: the ratchet under that target.** `boundary` (#368) may only shrink: the
  number of modules reading the grammar (84), the debt list with the service that
  retires each entry, format conversion counted per file and in total (882 code
  lines over `interchange`/`org`/`docx`/`markdown`), and the direction of the
  prose guessed in exactly one place.
  - **The wire, both directions:** every `Backend`/`Sources` method is driven and
    every call names a service the engine has (`services.test.mjs`), and every
    service the engine declares is asked for by a call row, with no row naming a
    service it lacks. A service built and never wired is the registry's own
    failure mode (#228).
  - Still with no engine answer, so no comparison can be written yet: the words
    of a range (#373/#442) and the direction (#404/#442). Both are "build this
    first", not "move this", and both are recorded on their issues.
  - Mutants: `boundary-converter-grows`, `boundary-direction-guessed-twice`,
    `services-service-nobody-asks`.
- **D: the engine reads the same document after an Org round trip.** ✓
  `corpus-understood` (`test/rules/understood.mjs`). For each corpus doc it
  asks `/notes` and `/scan` about `fromOrg(org)` and about
  `fromOrg(toOrg(…))`. The two must have the same notes (command, depth,
  series, body, words) and the same frames (name, context). It does not
  compare offsets; `editor-roundtrip` owns the words. Incremental edits
  against a fresh parse are `engine/tests/note_oracle.rs`. New finding: #436,
  a stray `(` in a body swallows the call in both scanners. Everything else
  is expected under #374, #375 and #376. Mutant `understood-org-notes-inline`.
- **E: each error shows, says its line, and goes there.** ✓
  `browser-diagnostics` (`test/rules/diagnostics.mjs`). In each corpus
  document, an unknown command is put at the start of a paragraph, once in
  Hebrew and once in Latin. Its row must show, uncovered, and say the
  mistake's line. That line must be marked, and no other line. A click must
  put the caret there. biurim-tos is expected under #378: its parse errors
  stop the compile first. Mutant `diagnostics-line-off-by-one`.
- **G: a document opens in its prose's direction.** ½ `editor-docdir`
  (`test/rules/docdir.mjs`). Every corpus document whose direction a person
  has judged (`dir` in `corpus.mjs`; 15 of 16, since `synth-tiny` is an English
  title over a Hebrew line) imports with that direction. Every shape an
  importer writes markup for (Org: prose, headings, table, two lists,
  emphasis, notes, a centred block, a quote; Word: prose, headings, table,
  centred lines), written once in English and once in Hebrew, opens LTR and
  RTL. 41 checks, 33 pass. The 8 that fail are #404: the rule counts the
  *converted* text, and ksav's Hebrew command names (`פריט`, `תא`, `#מרכז`)
  outvote an English item shorter than its wrapping. Half when this was
  written, because the rule lived in the view's own TypeScript and direction
  was a fact the view guessed, not one the model reports (UAT 30); it is the
  engine's `direction` service now (`ksav/engine/src/docmodel.rs`, #442), and
  this file is the comparison.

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
- **B: every spelling of a thing reads as the same thing.** ✓ `editor-spellings`
  (`test/rules/spellings.mjs`). Each other spelling must import to exactly what the plain one does.
  - Org: note, code, heading. Four fail (#396, #364).
  - Word, each a small .docx written by the rule: heading (localized style id, based on Heading 1), note (endnote), bold (`w:val` 1/on, a character style), not bold (`w:val` 0/off). Five fail: styles.xml is never read (#420), endnotes vanish (#421), `off` reads as on (#422).
  - Mutants: `spellings-numbered-labels-only`, `spellings-word-one-is-off`.
  - Markdown has no import, so it has no spellings.
- **B, G: the key table.** ✓ `keylayout.test.mjs` (in the unit suite, so in
  the gate): every shipped chord's keydown is put through CodeMirror itself and
  through the app's own resolver, on QWERTY, QWERTZ, AZERTY, Dvorak and Hebrew,
  and both must name the same action (UAT 5, #164). Letters and digits only:
  what punctuation keys and Alt chords report off a US layout is up to the
  browser and the system, and `bindings.eventToKey` lists the chords that leaves
  open.
- **E: typing does what it shows.** ✓ `browser-typing`
  (`test/rules/typing.mjs`): real keys in the running app. Enter in a
  paragraph, in a bullet, in a note inside a bullet (UAT 10) and in a note in a
  paragraph; each of `[ ( {` typed alone brings its closer and the closer typed
  next steps over it; a `]` typed after an open `[` writes one `]` (UAT 12).
  Ctrl+Enter inside a note, both in a paragraph and in a bullet, starts a new
  paragraph inside that note (UAT 9; the key is `note.paraInNote`'s
  `Mod-Enter`). The caret after Hebrew (UAT 8) is covered by
  `browser-direction`.
  - Paste: the text goes in at the caret, once. It replaces a selection, and one undo takes it away. The ribbon's paste button reads the real clipboard.
  - Mutant: `typing-paste-button-pastes-twice`.
  - A paste from Word or a web page (text/html beside text/plain, `\r\n`) goes in as its plain text, once, and one undo takes it away. An HTML-only paste puts in no tag.
  - Mutant: `typing-paste-takes-the-html`.
- **C:** ✓ `editor-wordimport` (`test/rules/wordimport.mjs`, needs pandoc). Pandoc makes each corpus document into a .docx; its XML says what the import must give back.
  - Every cited footnote is a note and says its footnote's words. Outside the notes, the words are the document's. The heading tree and the title come back. A nested list stays one list, and a level it flattens is reported.
  - Red: a Title paragraph becomes `#כותרת1`, not `#שער` (#418, 6 docs). Nested lists split one list per level and the report says nothing (#419, 5 docs).
  - Mutant: `wordimport-footnote-loses-its-tail`.

### 3. Showing the input

- **A: no way of showing a document throws.** ✓ `browser-showing`
  (`test/rules/showing.mjs`), every corpus document imported.
  - The display commands (minimap, fold, fold all, narrow, notes drawn, isolate, reveal caret, reveal places, zoom, pane zoom, split), each with the caret in a paragraph, a heading and a note, run as a writer would: key, else button, else the command list.
  - Each scrolls the panes to the end and back, then is undone.
  - A page error or a `console.error` is red: CodeMirror only logs what a key's command throws.
  - Mutant: `showing-narrow-throws-in-heading`.
- **D: one Ctrl+Z takes back one thing the writer did.** ✓ `browser-undoable`
  (`test/rules/undoable.mjs`), seven operations through the app's own commands.
  - The operations: a typed character, Enter in a paragraph, Enter in the middle
    of a bullet, a multi-character insert, a note from the ribbon, the bold
    command over a selection, and deleting a range.
  - For each: the text changes, **one** undo puts it back exactly, **one** redo
    returns it. Then the two rules a writer relies on without naming them: typing
    after an undo keeps the undone text undone, and undo after opening another
    document does not bring the old text into the new one's identity — the bug
    `test/undo.test.mjs` describes, asked through the UI rather than of states.
  - **Red, and it is the point of the fence:** Ctrl+Z in the box a note opens does
    nothing at all (**#447**). The box is given a fresh state with an empty
    history (`panehost.ts:250-256`) and changes are mirrored into it without
    history (`paneview.ts:37`), so the caret sits where undo is dead until the
    writer clicks back into the text. The baseline row — the same undo with the
    caret back in the source pane — is green, so a red says which half is broken.
  - One gesture, two bindings: `bindings.ts:170` and CodeMirror's `historyKeymap`
    (`editorstate.ts:197`). A mutant pointed at either survives, because either
    is enough for a Ctrl+Z (**#448**).
  - Mutant: `undoable-the-document-has-no-history` (the state is built without
    `history()`) — killed.
- **C: the view draws what the model says.** For every construct the model
  reports in a corpus document (note, heading, escaped character, region), the
  source pane draws it the agreed way, and draws nothing the model did not
  report (#342, #364).
  ½ `browser-drawn` (`test/rules/drawn.mjs`). Covers the hidden-markup half.
  - It imports each corpus document in writer mode and scrolls the whole source pane.
  - It skips the caret's line, then checks that no drawn line shows a command name the model reported (`#name`) or an escape backslash (`\[`, `\]`, `\#`, `\\`).
  - Escapes are red where #342 is open (5 documents), and in synth-mixed-rtl-ltr under #392.
  - Command names drawn: biurim-tos under #405 (a bare `(` in a note keeps its `]` from closing), and photography2 under #406 (Org import reads `1/8000s` as italics).
  - Every note is one chip: the box with the most chips holds as many as the scan has notes (not counting notes inside notes or tables).
  - Styled text is drawn in its class: a body's first word sits in `pm-bold` for `#הדגשה`, `pm-h2` for a level-2 heading, and so on. The table is written in the test, not read from the app.
  - Mutants: `drawn-command-name-shown`, `drawn-note-drawn-raw`, `drawn-italic-drawn-bold` (3 killed).
- **B: each spelling of a command draws the same way.** ✓ `browser-drawn`, spellings pass.
  - Every writer-box command, Hebrew then English (`COMMAND_EN`, `paramsOf`): styles, notes, breaks, headings 1–6 and `#כותרת(רמה:)`, both lists with their items, a table with its cells.
  - Each pair must draw the same lines: text (digits dropped), `pm-` classes, chips, no `#`.
  - Parameters are sampled (`רמה`, `עמודות`), not all of `PARAM_EN`.
- **D: a reload draws what the import drew.** ✓ `browser-survives`
  (`test/rules/survives.mjs`), every corpus document imported into a window that had the start document open.
  - The word count right after the import equals the count after a reload. Red on all 16 under #347 (`view.setState` runs no update listener).
  - Every pane's top 40 drawn lines (text, `pm-` classes, chips) are the same after the reload. Passes on all 16.
  - Mutant: `survives-startup-joins-paragraphs`.
- **E: every drawn word can be read.** ✓ `browser-legible`
  (`test/rules/legible.mjs`), every corpus document, light theme and dark.
  - Each pane is scrolled through. Every drawn text, table cells included, must meet WCAG contrast against what is behind it, opacity counted: 4.5:1, or 3:1 when large.
  - No line's text runs past the pane's sides.
  - 160 checks, all pass.
  - Mutant: `legible-dark-ink-dim`.
- **F: what a writer sees first holds in every document.** ✓ `browser-firstlook`
  (`test/rules/firstlook.mjs`): caption sizes, chip gaps, the text holding still as the caret moves, and the body keeping its contrast while the box is typed in.
  - It covers every corpus document, not only the perek. #348 is red on every document with notes (10).
  - Caption size is compared against the size most captions have.
  - A document with no chip after a letter is logged as unmeasured, not counted.
  - Mutant: `firstlook-first-caption-own-size` (1 killed). #348 has none: it is red everywhere.
- **G: an English document opens LTR.** ✓ `browser-direction`
  (`test/rules/direction.mjs`), UAT 8, 30, 31. An English, a Hebrew and a mixed
  corpus document, imported through File ▸ Import from Org, open with the source
  pane and the preview in their own direction, and the caret after a typed word
  sits past its last letter. The alignment row reads left, centre, right from
  left to right, and Settings ▸ Direction turns the source pane over. 12 checks,
  12 pass. Two things it found that were not bugs: `synth-tiny` is mostly Latin
  letters by count (its title is English), so it opens LTR by the rule; and the
  preview takes a new document's direction only when that document's first
  compile lands, showing the previous pages in their own direction until then.

### 4. Showing controls

- **A: a control does what it says.** ✓ `explore.mjs` (gate `browser-explore`).
  Seeded walks press commands the way a writer reaches them: key, button on
  the window, menubar, command list. One step in 8 is also an export; with
  the save dialog stubbed, it must write a file of some bytes or say why not
  in the status line. A menu opened from the menubar must be in front of what
  is open (#411: a drawer covers it). Every second walk starts on a corpus
  document. Listed breaks are replayed from their `steps` after the walks
  (#414: a document switch widens an open notes box). Seed 359, 8 walks: 7 pass, 2 expected (#411, #414), 0 red; the arrangement rule is not reached.
- **B: every way in does the same.** ✓ `doors.mjs` (gate `browser-doors`).
  - Who: every command with a key and a menu row in a running window.
  - Each door gets a fresh window, from the same start: a Hebrew text with a word selected. A list, table, heading or note operation starts inside a middle item of its structure.
  - The doors are the key, the menu row, the palette (Ctrl+K), and a button when there is one.
  - Each must leave what the key left: text, selection, tabs, panes, open drawers, root attributes.
  - A greyed row passes only if the key does nothing either.
  - Expected: #429, #430, #431.
  - Mutant: `doors-menu-row-runs-its-neighbour`.
  - Not checked: focus, the status line, whether the key's result is right.
- **E: on looks different from off.** ✓ `browser-toggles`
  (`test/rules/toggles.mjs`), UAT 3, 6. The header's toggle chips
  (`[data-chip][aria-pressed]`: record and nikud) are pressed for real, measured,
  and pressed back: the press flips `aria-pressed`, the two looks differ, and the
  second press restores the first. The ribbon's toggle buttons (7, on every tab)
  follow the caret, so their attribute is set and the look measured. 17 checks,
  all pass. Choices drawn as `.on` (the note presets, the style presets) are not
  toggles and are not asked yet.
- **E: nothing is covered.** ✓ `covered.mjs` (gate `browser-covered`). At
  1920×1080, 1440×900, 1280×720, 1024×768 and 800×600, every visible control of
  the frame (outside the text and the pages) is on the window and is what a
  click at its middle lands on; then 16 panels, each opened from the palette at
  every size, are on the window, on top, and none of their own controls is
  under something else. 22 checks, all pass. What it allows: a control a
  scrolling box clips, or a row under its own box's sticky head, is a scroll
  away, not covered; a closed drawer waits off the window by design. Not in it
  yet: popups that need a place in the text (the spelling menu, the note menu,
  the hydra) and `find-drawer`, which the palette's `find` does not open.
- **E: messages are words.** ½. `i18nkeys.test.mjs` checks every literal
  `t("…")`; `messagekeys.test.mjs` (new) checks the keys that travel as data
  and reach `t(why)`, `t(answer.reason)`, `tf(r.key)`, `t(bad)`: every `why:`,
  `reason:`, `refused:` value, every `{ key: "view.…" }` refusal, and what
  `stateKey`, `styleNameError` and the shell menu return. All of them are in
  both dictionaries today. The import report's dropped-feature names are
  English (#346, held by `browser-firstminute`). The engine's own warnings are
  written in both languages on purpose (`he · en`), so they are not a gap.
  Still open: an external engine's error line (LaTeX's log) is shown as it
  comes. UAT 17's copy-a-link message is now `shareNoHost` ("this build has no
  hosted copy for a link to point at — send the file instead"), which names
  the thing and what to do.
- **E: a popup is on the window.** ✓ `browser-popups` (`test/rules/popups.mjs`).
  - The population is the chrome registry: every surface `src/panels.ts` calls a
    `popup` (7 today), with the class it wears, and each opened by a door a
    writer has — the box's ⋯, a ribbon tab's head, a right-click on a face in
    the ribbon, a right-click on a note in the source.
  - At 1440×900 and 800×600: the box is on the window, and the element at its
    own middle is the box or inside it.
  - 17 checks: 13 pass, 4 expected — one finding, three sites, and it is one
    missing helper: a popup placed at a pointer is never clamped (#438 the
    ribbon's face menu, 122 px past the right edge, `ribboncustomize.ts:618`;
    #440 the spelling menu, 55 px past, `spellcheck.ts:263`; #441 the note menu,
    22 px past the bottom, `rowlists.ts:295`). `panemenu.ts:141` is the one that
    clamps, so the fix is to call what is already written.
  - The spelling menu's door is a real squiggle: the rule writes a document
    carrying a word no lexicon holds, imports it, and waits for the engine's own
    `.cm-spell-error` — three seconds, measured — before right-clicking it.
  - What it allows: two popups have no door and say why, each named by the
    registry rather than by a list here — `minimap` (measured by
    `browser-covered` from the palette) and `mekoros` (needs the Girsa
    application: in a browser tab `sourcesOf` is null, so the door says
    `girsaNeedsApp` and mounts nothing, `girsa.ts:349`). A popup in neither list
    is red: that is the ratchet.
  - Traps: the door for a note has to widen the box to the file first, because a
    body-scoped box refuses `source` on purpose (`views-builtin.ts:50`); Escape
    twice before each door, or the previous box covers the next door's control.
  - Mutant: `popups-pane-menu-off-the-window`.
- **E: a modal is a dialog.** ✓ `browser-dialogs` (`test/rules/dialogs.mjs`).
  Each modal an action opens (palette, switcher, arrangements, history, the
  rename form) is opened by its key or through the palette, and the welcome by
  a first visit. Focus must be inside the box, in a `role="dialog"` with
  `aria-modal="true"` and a name. Then every `.overlay` built, open or not, is
  read for the same three, which covers the four only rare state opens. 58
  checks, 10 pass. 45 are #399: `overlayPanel` builds a bare `div`. Three are
  #401, found by this file: the switcher, the arrangements and the history open
  with the keyboard still in the document, and what the writer types goes in
  under the box.
- **F: the frame holds on a real document, not only on an empty one.** ✓
  `browser-covered`'s third leg. Every other rule here measures the document the
  window opens with — an empty one — and the frame's controls are laid out around
  whatever the document puts on screen.
  - Three corpus documents, each chosen for a shape that moves the frame about:
    `gittin-perek-1` (a long sefer's outline), `shas-2-tables` (a wide table) and
    `photography2` (a title that wraps).
  - Same sweep as above: every visible control of the frame is on the window and
    is what a click at its middle lands on. 3 checks, all pass; 48 in the file.
  - Trap: `importFile` answers the status line, and on a sefer the compile's own
    line (`✓ 1 עמ׳ · 1667ms`) replaces it before it can be read — so what landed
    is asked of the text in the editor instead.
- **G: the English interface is laid out the other way, and nothing is
  covered in it.** ✓ `browser-covered`: `covered.mjs` runs everything above a
  second time with the interface in English (seeded `lang: "en"`), and first
  asks that the frame itself is laid out left to right. 45 checks with the
  Hebrew half, all pass. The mutant `covered-english-frame-laid-out-rtl`
  (`rootDir` answering rtl for English) turns the English half red. Not asked
  yet: that what a drawer says is in English (the key checks above cover the
  dictionaries, not what reaches the screen).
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
  `minimap: false`) without being aimed at it.
  The page half is ✓ `browser-pagesetup` (`test/rules/pagesetup.mjs`): every
  page-setup row (36, read from `PAGE_FIELDS`) is changed on A, then a new
  document B must show the new-document page, `lastDoc` back on A must show
  A's, and a reload on A must show the same. 115 checks, 114 pass. The one red
  is #408: `lastDoc` straight after an Escape does nothing for 2 s
  (CodeMirror's tab focus mode). Mutant `pagesetup-new-doc-takes-last-page`.
- **C: the ribbon's B and I agree with the page.** ✓ `latex-marksprint`
  (`test/rules/marksprint.mjs`): the ribbon lights B and I from the markup, and
  the engine sets the face. For each corpus document and template, every word
  inside `#הדגשה` must print in a Bold face, and every word inside `#נטוי` must
  print slanted. A word that is never inside a command must print upright. Bold
  is not checked the other way, because headings are bold. `#מקור`, `#גמרא`
  and `#פסוק` print italic by style (`_ks_skew`). Pointed text comes one glyph
  cluster to a run, so runs are joined by font, slant and line first.
  81 checks, 78 pass, 3 expected: #425 (kesubah), #426 (sikkum), #405 (photography2). Mutant `marksprint-italic-upright` (`#נטוי` = `body`).
- ✓ Panes and tabs, `browser-panewalk` (`test/rules/panewalk.mjs`, UAT 35):
  - Two tabs, each with its own document. Then 40 seeded steps through the pane head and its ⋯ menu: split, open a preview (⊞), close, swap, move to an edge, move to a new tab or to an existing one, and a tab click.
  - Each seed prints its moves. Seeds 1–3 carry a preview into the other document's tab 3 times, and the target keeps its text. Not checked: which pages the moved preview draws.
  - After each step: every pane is stored in exactly one tab, and the window draws the active tab's panes.
  - The strip matches the stored tabs. Splits add one pane, close removes one, swap and edge keep the set.
  - A pane moved to a tab is added there, and nothing it held is lost. Every source pane shows its tab's own text.
  - Seeds 1–3: 6 checks, 6 pass. Mutant `panewalk-moved-pane-stays-behind`.
  - Found on the way: Shift+letter chords sent as `t`+Shift (Caps Lock) run their unshifted twin in the editor (#428).

### 5. Showing the output

- **E: the scroll rule.** The preview follows the caret, and the source's
  scroll when the two are linked. The rule (#119, #137,
  `decisions/2026-11-13-a-correct-settle-is-a-glide.md`):
  - the caret at the end of a short document does not pin the preview to its
    bottom (UAT 1);
  - Select All does not move the preview (UAT 33);
  - a caret walking down never moves the preview up;
  - scrolling the source to the top reaches the preview's top, and to the
    bottom reaches its bottom (UAT 32).
  Measured as positions over a scripted walk, not by eye. ✓ `browser-scroll`
  (`test/rules/scroll.mjs`): a source box and a linked preview, seeded into the
  window, with a real compile. 9 checks, 7 pass. The two that fail are UAT 1
  and UAT 33, both believed fixed with #119 and both still there:
  a three-line document with the caret on its last line puts the preview at the
  bottom of its page (#402: the follow multiplies a printed-character share by
  the whole paper's height), and Select All puts it on the last page (#403: the
  follow reads the selection's head).
- **B: both spellings print the same.** ✓ `latex-printspellings`
  (`test/rules/printspellings.mjs`).
  - The `SPELLED` blocks (`test/rules/spelled.mjs`, shared with `browser-drawn`), each built as an rtl PDF in Hebrew and in English.
  - Asks: both build, no `#` printed, the same runs page by page (text, size, place).
  - Found #435: a bare `#חסר` prints the word, and a bare `#blank` prints a closure. The check writes `#חסר()`.
  - Mutant: `printspellings-english-bold-unknown`.
- **D: the preview is the same after a reload.** ✓ `browser-previewreload`
  (`test/rules/previewreload.mjs`), every corpus document but `biurim-tos` (#378).
  - Opens a preview box as a writer does: ◫, then the mode line's *preview*. A fresh window is the source alone, by design.
  - Scrolls the box to its middle, then reloads. Asks: the box is still there, the page count is the same, every page drawn both times hashes the same, nothing threw.
  - One check over all documents: each preview is back within 24 px of its place. Expected under #433, because a reload opens every box at the top.
  - Mutant: `previewreload-boot-drops-the-window`.
- **A, C, F: the preview has the PDF's pages.** ✓ `browser-previewpages`
  (`test/rules/previewpages.mjs`). The corpus, every document, with the heavy
  ones (over 64 KB) on the rotation `budget.mjs` keeps — `biurim-tos` is the one
  document whose *preview* does not settle at all in five minutes, and it says so
  with the measurement (#445). Each is imported through File ▸ Import from Org
  in a window of its own, and its preview counted once it has held still for
  four seconds. The same Org file goes through the engine's `format` service
  (`formats.mjs`) and the release binary's `--engine typst`, and the PDF's
  pages are counted. Per document:
  the import lands, the preview shows pages, the PDF builds, the two counts
  are equal, nothing threw. 62 checks on a push's rotation, all pass: the WebAssembly Typst and the
  binary's agree today (synth-long-note is 3 and 3, the rest of the synth
  files 1 and 1). The mutant `previewpages-pdf-page-dropped` (the PDF one page
  short) is killed.
- **C: each note is on the same page in the preview and the PDF.** ✓
  `browser-notepages` (`test/rules/notepages.mjs`).
  - Population: every corpus document with an inline note; the heavy ones rotate
    (`budget.mjs`), so `biurim-tos`' 716 notes are measured once every four pushes.
  - Preview side: the rule resends the preview's own compile with
    `want_text`, then reads the printed note lines and their pages.
  - PDF side: the binary's Typst PDF. Each note line has to be found on the
    same page.
  - Result: 57 checks pass on a push's rotation (10 documents; synth-long-note
    has 107 note lines on 3 pages).
  - Mutant: `notepages-pdf-pages-shifted` (the PDF's first page dropped).
- **G: the PDF is printed in its direction.** ✓ `latex-pdfdir`
  (`test/rules/pdfdir.mjs`). Each document is built with the release binary's
  Typst. The rule finds the short lines (under 60% of the text width) and
  counts how many touch each edge. The edge where lines start must win.
  - Coverage: the corpus rows with a direction, plus prose, headings, a list
    and notes in English (ltr) and Hebrew (rtl), with the direction set so
    #404 does not interfere. Left out: `shas-2-tables` (an rtl table's
    wrapped cells are on the left), `synth-nested-lists` (every line is
    indented) and `biurim-tos`.
  - Result: 17 checks pass on a push's rotation (the heavy documents come round
    every four pushes).
  - Mutant: `pdfdir-ltr-typeset-rtl` (the prelude passes `rtl`).

### 6. Producing files

- **A: a broken document.** `editor-generated` makes the same breaks in the ksav
  the writer edits: a line deleted, a bracket dropped, a note in a note. It asks
  that the text, Markdown and Org exports do not throw, and that the PDF and HTML
  builds come back with a page or with a reason. Mutant: `generated-html-fails-silently`.
- **F: exports over the corpus.** Done for text, Markdown and Org:
  `test/rules/exports.mjs`, gate check `editor-exports`. No command is left,
  no word is lost, and every note arrives, over every corpus document. Its
  first run found #391 (a paragraph that opens with a note becomes a second Org
  definition) and #392 (Org's `\\` imports as printed backslashes). Still to
  come: HTML and Word, which are written in the browser.
- **B: no spelling of a command reaches the file.** ✓ `editor-uatlive`
  (`test/rules/uatlive.mjs`), widened on 2026-12-15 from one forced break to a
  population.
  - 10 writer constructs (title, heading, bold, italic, underline, note, list,
    quote, centred text, an escaped `#`) × 3 text formats (text, Markdown, Org):
    the words are in the file, no `#command` name is, and no backslash is in a
    file that has nothing to escape.
  - The same three formats over all 15 corpus documents, from `synth-tiny` to
    `photography2`: no command name survives into any of them.
  - 84 checks: 80 pass, 4 expected — #388 (a Typst `\` break leaks into .txt
    and .org, and Markdown drops the command's break) and #439 (an escaped
    character keeps its backslash in the text export; Markdown and Org keep
    theirs on purpose, which is what makes the listing precise).
  - Mutant: `uatlive-plain-break-marker` (already in `test/mutants.mjs`).
- **B: the .typ the writer keeps is their document, not the library.** ✓
  `engine-typfile` (`test/rules/typfile.mjs`). UAT 22, "the exported typst file
  is outrageously large".
  - Every corpus document is assembled twice by `POST /assemble`: whole, and
    compact (#130).
  - Measured: a whole export is ~530 KB whatever the document, because the
    prelude is inlined; the compact one is the source plus a **fixed 703-byte
    header**, with the prelude handed over beside it as a sibling `ksav.typ`.
  - Rows: the compact body is at most 1 KB over the document; the whole export
    is larger than the compact one and the prelude is not empty; one prelude,
    the same bytes, for every document; and the prelude stays under 530,000
    bytes.
  - 50 checks, 50 pass.
  - Mutant: `typfile-compact-carries-the-prelude`.
- **B: the Word file says what it is.** ✓ `exports.test.mjs`, the contract #131
  wrote down: a `.doc` name, `application/msword`, and a label naming the
  extension in both languages. UAT 24 asked for `.docx`; the answer is the
  contract, not the extension, and it is now fenced rather than remembered.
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
- **F, G: HTML and Word.** `latex-htmlexport` sends every corpus document to the
  release binary's `/compile` with `format: "html"`, which runs `compile_html`, so
  #395 no longer blocks it. It checks that nothing is lost, no command is left,
  every note arrives, and `<html dir>` matches the document (UAT 23). Its first run
  found #410: the title, the subtitle and every centred line are dropped.
  Mutant: `htmlexport-opens-rtl`.
- **E: no printed line collides with the one above.** ✓ `latex-linegaps`
  (`test/rules/linegaps.mjs`).
  - Population: the templates, and the corpus except `biurim-tos`.
  - Rule: the baseline gap between two overlapping lines is at least 0.8 of the
    lower line's size. Body 1.41, notes 1.16; the lowest that passes is 0.88.
  - Found #424 (UAT 24): the Article's closing source sits 6.7pt under its last
    line (0.66).
  - Mutant: `linegaps-body-leading-negative`.
  - UAT 21 (the compact Typst export has no prelude) is measured by
    `engine/tests/assemble.rs`; the heading sizes by `engines.mjs`.

### 7. Keeping it

- **D:** save, reload and save as keep the text, the settings and the window
  arrangement, byte for byte, over the corpus. ✓ for the text: `browser-keeping`
  (`test/rules/keeping.mjs`) imports every corpus document, then reloads, and
  then Save As and Open, comparing the editor's own text byte for byte each time.
  The settings are `browser-reload`'s (#400). The window arrangement is
  `browser-arrangement` (`test/rules/arrangement.mjs`): from a fresh window, a
  split across and a split down made with the pane head's own buttons, and the
  first splitter dragged; after a reload, the same boxes must show the same
  thing, each within 2% of where it was. Then tabs: `newDocTab` makes a
  second tab with its own document, a click goes back to the first, and after
  a reload there must be as many tabs, the same one active, each showing its own
  document. 20 checks, 20 pass. Mutants `arrangement-drag-forgotten-on-reload`
  and `arrangement-reload-activates-last-tab`.
- **A:** a crash mid-edit loses nothing typed. ✓ `browser-keeping`: after a
  typed line and the autosave's pause, the tab's renderer is crashed and a new
  tab must hold the line. Over the 15 corpus documents: 60 checks, 60 pass.
  Service workers are blocked in its browser context. The wasm build's worker
  died with the crashed renderer, and the next tab's navigation then never
  committed.
- **B: every spelling of a kept file is the same document.** ✓
  `latex-keptspellings` (`test/rules/keptspellings.mjs`). Each corpus body is
  written seven ways: plain, CRLF, a BOM, the JSON wrapper, the wrapper in full
  (title, empty fields, the shipped page setup), the wrapper over CRLF, and the
  wrapper behind a BOM. Each is printed with the release binary, and each must
  print what plain prints, run by run. The app's reader (`Blob.text()`, then
  `parseDoc`) must give the plain body back from each spelling. 305 checks,
  269 pass, 36 expected:
  - #437: a BOM reaches the engine as content. A BOM'd wrapper is read as
    plain text; a plain file starts one line low.
  - #378: biurim-tos does not build, however it is kept.
  CRLF and both wrapper spellings pass everywhere. The app reads all seven.
  Mutants `keptspellings-json-body-ignored` (engine) and
  `keptspellings-app-json-body-ignored` (app).
- **G: the direction is kept.** ✓ `browser-keeping` step 5. After the
  reload, the kill, and Save As then Open, the source pane's `dir` and computed
  `direction` match what they were before. On each document the direction is
  the one read off the text. On the first document (Hebrew) it is set to LTR
  by hand right after the import. On avodah-zarah-mishnayos, gittin-perek-1
  and photography2: 10 checks, 10 pass. Mutant
  `keeping-direction-not-remembered`. Not checked: the preview's direction
  after a reload.
- **E: the writer can see whether it is kept.** ½ `browser-keeping` step 4,
  on the first document, between Save As and Open. Four looks:
  - after Save As, the line under the title names the file;
  - after a keystroke, it says "not saved", whole, not cut by its ellipsis;
  - Save takes those words off;
  - at 800 px something on screen still says it.
  Mutant `keeping-unsaved-never-drawn`. On synth-tiny: 6 pass, 2 expected
  (#416: Save As leaves "no file yet"; #417: under 900 px nothing says "not
  saved").

## How we know a check is real

Every check carries a `# mutants:` header: the product as it is, the bug fixed
(or faked), and a known entry removed. Each one is run, not assumed (L6,
`editor-mutants`).
