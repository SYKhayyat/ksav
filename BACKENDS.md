# Backends — the plan (draft, 2026-11-30, not yet a decision record)

The backend half of #184; `FRONTENDS.md` is the frontend half. Written
question by question with the owner; answers are **Q1…Q6**.

**The idea:** no engine is best at everything. Typst is instant, scriptable and
runs in a browser tab. LuaLaTeX has reledmac, reledpar and forty years of
packages. ConTeXt has one coherent system with grids, note classes and page
areas. Ksav does not choose for the writer. It lets each **document** pick its
engine, says plainly what that costs, and keeps every document a `.ksav`.

**The one concept:** a Ksav command is a *name with an implementation per
engine*. `ksav.typ` is the Typst implementation of the vocabulary; a LaTeX
implementation and (maybe) a ConTeXt one sit beside it. A writer's own custom
commands are rows in the same table. Everything below is that concept applied.

---

## 1. Decisions so far

| | Question | Answer |
|---|---|---|
| Q1 | Where is the engine chosen? | **Per document**, with a compatibility report. The frontend may depend on the engine (§6). |
| Q2 | A document holds something its engine cannot print. | **The writer picks**, per document: *refuse* (with the reason and the place) or *degrade* (nearest equivalent, with a list of what changed). Escape blocks exist either way (§4). |
| Q3 | Where does TeX come from? | **Detect a system install**; otherwise a **button in Ksav downloads** the engine, one button per engine. Nothing downloads without the button. |
| Q4 | Which engines? | **Both: LuaLaTeX first, ConTeXt after** (Phase 0, `decisions/2026-11-30-backends-spike.md`). The plan records each engine's strengths (§3), not only the note apparatus. A note inside a note is hoisted by the emitter in both. |
| Q5 | What is a LaTeX document's file? | **Always a `.ksav`**, the same format for every engine, and it keeps **full LaTeX power** (§4). No `.tex` documents. |
| Q6 | What does the paged preview show for a slow engine? | **A user setting**: the chosen engine's real pages (default), or a Typst draft swapped for the real pages when they arrive. Picking the draft shows a **warning** that the pages will jump and differ (§7). |
| Q7 | What does the file hold? | **Ksav commands.** Write one file; export it as Typst, LaTeX or ConTeXt (pages *or* standalone source). A file that uses only Ksav commands is **portable**; escape blocks, raw Typst code, or a command with no body for an engine make it engine-specific, and the report says which line does it (§4, §8a). |

---

## 2. The shape

```
 .ksav ──read──▶ Document model ──emit──▶ Typst   ──typst (in process)──▶ pages
                 (engine/src/model)   ├──▶ LaTeX  ──lualatex (job)──────▶ pages
                                      └──▶ ConTeXt──context (job)───────▶ pages
                        │
                        └──▶ capability check ──▶ compatibility report
```

What already exists: `engine/src/model/` reads a body into a renderer-neutral
tree (`lower`), writes it back to Typst (`model::typst::emit`), and
`tests/model.rs` proves the pages written from the model are the pages. Typed so
far: prose, eight marks, numbered headings, three list kinds, notes with
channel/region/nesting, channel and region declarations, `#הצג_אזור`, anchors,
references and images. Everything else is `Raw`, with a reason.

So the work is not "invent a model". It is:

1. **Widen the typed vocabulary** until the templates (`engine/templates/*.ksav`)
   lower with no `Raw` that a second engine needs to understand.
2. **Add emitters** (LaTeX, then maybe ConTeXt) over the same tree.
3. **Add capabilities**, so each engine says what it prints, approximates or refuses.
4. **Run the slow engines as jobs**, out of process, cached and cancellable.

The `.ksav` source stays the truth. The model is derived from it on every read,
and is never stored.

### Capabilities, not `if engine == latex`

Each engine declares, per model feature, one of:

- **native**: printed as asked;
- **approximate(how)**: printed differently, with a sentence (e.g. *"two foot
  series become fixed-height slots; nothing balances across pages"*);
- **refused(why)**: cannot be printed.

The feature list is the model's own vocabulary (node kinds, `Placement`s,
channel options, marks), plus the intents §5 adds. A test holds the table and
the emitters together. An emitter that handles a feature the table calls
refused, or that panics on one it calls native, fails the build.

The **compatibility report** is that table evaluated over one document: *"this
document uses 2 foot series and line numbers; Typst approximates the first and
refuses the second; LaTeX prints both"*. It is shown in the document settings
next to the engine choice, and as a one-line hint when the document starts
using a feature its engine does worse than another.

---

## 3. What each engine is good at

The owner asked for strengths, not just the note apparatus. Items marked
*verify* are claims Phase 0 must measure before anything is built on them.

### Typst (the default; nothing changes for existing documents)

- Compiles in **20–90 ms**, incrementally. It is the only engine fast enough to
  preview while typing.
- Runs **in the browser** (wasm) with nothing to install; the only engine there.
- A real scripting language: templates are programs, and Ksav's 10.6k-line
  prelude already exists and is fenced.
- In-process, one binary, structured diagnostics with spans. The preview,
  click-to-jump and error lines are built on it already.
- Modern layout primitives (grid, place, measure).

### LuaLaTeX + packages

- **reledmac**: several page-foot series (A–E…), each **balanced across page
  breaks**; long notes run on; line numbers; lemmata; a critical apparatus.
  This removes `spec.md`'s ground rule ("one page-foot series"), the thing
  `peirush.ksav` works around today by sending both streams to the end of
  the page side by side.
- **reledpar**: parallel texts kept in sync chunk by chunk, on facing columns
  or pages (original ‖ translation).
- **bigfoot / manyfoot**: an alternative multi-series foot apparatus
  (paragraph-style notes). *Verify* which of the two behaves better in RTL.
- **`\parshape` and friends (`cutwin`, `shapepar`)**: paragraph shapes with a
  hole in them. This is the primitive for Vilna-style commentary wrapped around
  a central block (#65). *Verify.*
- **flowfram**: chained frames, the feature
  `decisions/2026-08-21-what-the-engine-will-not-do.md` says Typst lacks. It is
  relevant to #43 (top/bottom independent streams). *Verify.*
- **microtype**: character protrusion and font expansion for better justified
  columns.
- **Lua callbacks** on the node list: Ksav could do its own Hebrew justification
  (letter widening, as in ktav STaM) at the engine level. *Verify; a later idea.*
- Ecosystem: biblatex, and an answer on TeX.SE for almost anything.

### ConTeXt LMTX (only if Phase 0 earns it)

- **One coherent system** (LuaMetaTeX), with no package-order conflicts; built-in
  bidi (`\setupdirections[bidi=global]`).
- **Note classes** (`\definenote`): several independent foot series. *Verify*
  balancing and nesting across classes.
- **Grid typesetting**: lines on a baseline grid, so text and commentary
  columns line up line for line. *Verify with Hebrew.*
- **Column sets and page areas**: fixed regions of a page with their own flows,
  a second candidate for #43 and for the gemara page. Under `r2l` the columns
  run left to right unless the set says `direction=reverse` (#264).
- **Small standalone distribution**: the one non-Typst engine Ksav could
  plausibly download in one piece (§8).
- MetaFun graphics, XML input. *Probably out of scope; recorded.*

### Costs, stated plainly

| | Typst | LuaLaTeX | ConTeXt |
|---|---|---|---|
| Preview round-trip | 20–90 ms | seconds, several passes (line numbers need reruns) | seconds, multi-pass, *measure* |
| Browser build | yes | no | no |
| Install | none | TeX Live / MiKTeX, or the Ksav button | ConTeXt standalone, or the Ksav button |
| Raw Typst in the body | yes | refused or degraded (Q2) | refused or degraded (Q2) |
| Hebrew RTL | built in | LuaLaTeX + babel/polyglossia; reledmac's RTL `\sameword` requires LuaTeX | built in, *verify with notes* |

**Tectonic is out**: it is XeTeX-only, and reledmac's RTL support needs LuaTeX.

---

## 4. Full engine power, still only a `.ksav` (Q5)

The file never stops being a `.ksav`. Full LaTeX (or ConTeXt) power comes from
three places, smallest first:

1. **The shared vocabulary.** `#הערה(זרם: "מקורות")[…]` means the same thing
   on every engine; each engine's implementation decides how. Most documents
   never need more.
2. **Per-engine command implementations.** A command row may carry a body per
   engine. Ksav's own vocabulary is the first user. A writer's custom commands
   (`customCommands`, already in the file format) gain the same: a Typst body
   and a LaTeX body under one name. A command with no body for the document's
   engine is a capability gap like any other (Q2 applies).
3. **Escape blocks.** `#לטך[…]` / `#latex[…]` (and `#קונטקסט` / `#context`) hold
   engine source verbatim, printed only by that engine. A **preamble** (packages,
   `\setmainfont`, reledmac setup) lives in the document's settings under that
   engine's name, beside the existing page setup. On any other engine an escape
   block is a gap: refused or degraded per Q2, and "degraded" here means "left
   out, and listed".

In the model, an escape block is a new node, `Foreign { engine, source }`,
distinct from `Raw` (which is always Typst the model could not type). A
document's Typst `Raw` nodes are, to a LaTeX emitter, exactly what a `Foreign`
LaTeX block is to the Typst emitter: someone else's source.

**Portability is a reported property, not a hope.** The compatibility report
opens with one line: *"portable: Typst, LaTeX, ConTeXt"* or *"Typst and LaTeX
only — line 212 (`#latex[…]`)"*. Ksav commands are the way to stay portable,
so the palette, toolbar and writer insert only Ksav commands; escape blocks are
inserted only when asked for by name.

Switching a document's engine is changing one setting. Whatever does not carry
over shows up in the compatibility report *before* the switch, not after.

---

## 5. New vocabulary the second engine makes possible

Today's vocabulary was written to what Typst can do. Some intents need words
of their own, even though Typst will approximate or refuse them:

- **Balanced foot series**: a channel option on the existing `Placement::Foot`
  (e.g. `מאוזן: true`). LaTeX: a reledmac series; Typst: today's fixed slots or
  end-of-section, with a sentence.
- **Line numbers** and **lemmata** (`#למה[text][note]`): critical-edition
  features. LaTeX native; Typst refuses until #184's "line numbers are a
  question about Ksav's engine" is answered.
- **Parallel texts in sync**: chunk markers pairing two flows (FRONTENDS.md Q11
  already makes them separate documents). LaTeX: reledpar; Typst: side-by-side
  streams, unsynced.
- **Wrapped commentary** (#65): a central block and the text that flows round
  it. LaTeX: `\parshape`; Typst: measured knees (#65's own proposal).
  **Done for one knee (step 6d):** `ברך` has a LaTeX body in `ksav.sty` that
  sets the text beside its neighbour with wrapfig, line by line, and clears a
  neighbour taller than the text. That is the page Typst's grid makes. The
  neighbour sits on the reading side's far edge, as in Typst.
  **Where the neighbour sits, per engine (step 6e):** `ברך`'s `מיקום` names it —
  `"צד"` (the default) at the reading side's far edge, `"מרכז"` in the middle
  of the measure with the text down **both** sides of it, and on at full width
  under both — the Vilna daf.
  - **Typst sets both.** `"מרכז"` is `_ct_fit` twice: the reading side's near
    column, the far one, then the rest at full width. `רוחב` is the side column
    in either placement and the neighbour takes the measure left over.
  - **LaTeX sets the edge knee only.** wrapfig places the neighbour at one edge
    and nothing beside it; the route to the middle is cutwin's `\opencutcenter`,
    verified for Hebrew in the spike (§3) and not loaded by `ksav.sty`. A
    central knee is **refused**: the emitter writes `\ksavrefused`, the report
    names it, and a hand-written `\ksavcall` is refused by the package rather
    than printing the edge knee under the wrong name.
  - **ConTeXt sets the edge knee only.** `\starthanging` is one-sided. Its
    verified route to a middle span (a three-column column set with
    `direction=reverse` and the neighbour in the middle column, §3) is a page of
    columns, not a knee — no flow continues full width under the neighbour — so
    `"מרכז"` is refused there as well.
- **Streams in the page body** (#79 beside the text, #43 under it): a channel
  placed `מיקום: "גוף"` with a `רוחב` is a column beside the text; the same
  placement with a `גובה` is a band **under** it — #43's top/bottom independent
  streams, set as two half-page documents and merged page-aligned. The sheet is
  divided one way, each flow is a document of its own, and page `i` of every
  flow is sheet `i`. **Typst sets both** (`bodystream.rs`), because no one
  Typst document can hold two independent page flows: the compositor is the
  engine's. **LaTeX and ConTeXt set neither**: the stream's notes print at the
  page foot as a series of their own, and the report says so. LaTeX's recorded
  route to a top/bottom division is `flowfram` (§3), which was never
  tried.

Each new word goes through the normal registry (`commands.rs`), with a
description, an English alias, and a capability row per engine.

---

## 6. The frontend depends on the engine (Q1)

In FRONTENDS.md terms (views = scope × mode, in boxes), the engine changes:

- **Completion, palette and toolbar** offer what the document's engine supports.
  Commands the engine refuses are shown greyed with the reason, never hidden
  (FRONTENDS.md's rule: impossible combinations are refused with a sentence).
- **Source mode** still edits the `.ksav`. Typst *code* completion (`#let`,
  `#set`, function calls outside the vocabulary) is offered only on Typst
  documents, because elsewhere it would produce `Raw` the engine refuses.
- **A new read-only mode, `emitted`**: `{part:"file"}` with mode `emitted` shows
  the generated LaTeX/ConTeXt. It is how a power user checks what an escape
  block lands next to, and how bugs get reported.
- **Gap marks**: a construct the engine refuses (or degrades) gets a diagnostic
  in the writer and source boxes at its span, the same channel compile errors
  use.
- **Mode line** shows the engine and, for job engines, the job state
  (`LaTeX · compiling 2/3` / `pages 4 s old`).

---

## 7. Preview and running jobs (Q6)

**Setting: preview pages from**

- **the document's engine** (default): the paged preview shows the real pages.
  A compile starts after a typing pause, the old pages stay up meanwhile, and
  the mode line says how old they are.
- **a Typst draft, then the engine**: instant Typst pages while typing, replaced
  by the engine's pages when its compile finishes. Choosing it shows a warning:
  *"The draft is laid out by a different engine. Page breaks, note placement and
  line numbers will change when the real pages arrive."* Only offered when the
  document has no refused features on Typst.

**The job runner** (engine crate, Rust, used by `serve`, desktop and the CLI;
never in wasm):

- Out of process: `lualatex` (via `latexmk`) or `context`, with a timeout, and
  cancelled when a newer edit supersedes it.
- A **persistent build directory per document**, so reruns reuse `.aux` and
  multi-pass engines converge in one pass on small edits. Outputs are cached by
  content hash (emitted source + preamble + fonts + engine version).
- **Errors map back to the `.ksav`.** The emitter records a span map
  (output line → model `Span`); log errors and SyncTeX positions go through it,
  so the error panel and click-to-jump work as they do for Typst.
- **Pages for the preview**: PDF → per-page images. *Phase 0 measures* the
  candidates (a Rust PDF renderer in process, `pdftocairo`/`mutool`, or a DVI
  route with `dvisvgm`), for speed and for Hebrew fidelity.
- **Fonts**: the emitter points the engine at the same font files Typst uses
  (bundled and document assets), so comparisons between engines are fair.

---

## 8. Getting the engines (Q3)

- **Detect** first: `lualatex`, `latexmk`, `kpsewhich` on PATH, then check each
  required package (`reledmac`, `reledpar`, `polyglossia`/`babel-hebrew`,
  `fontspec`, …). Report exactly what is missing and the one command that
  installs it on this system (TeX Live `tlmgr`, MiKTeX, nix).
- Otherwise, **an "Install LaTeX for Ksav" button**, and a separate one for
  ConTeXt. It says the size and source before starting, downloads into Ksav's
  own data folder (TeX Live's `install-tl` with a minimal profile plus the
  package list; the ConTeXt standalone installer), verifies checksums, and can
  be removed from the same page. The README's "uploads nothing" stays true, and
  its "downloads nothing" gains one honest exception: the button.
- **Browser build**: the engine choice shows LaTeX and ConTeXt as unavailable,
  with the reason (*"needs the desktop app or `ksav serve`"*). A LaTeX document
  opened in the browser still opens and edits; only its pages are unavailable,
  or come from the Typst draft if the writer allows it.

---

## 8a. Export: pages or source, for any engine (Q7)

From one `.ksav`, Export offers each engine the document is portable to:

- **PDF** from that engine (whatever the document's own engine setting says).
- **Source**: a standalone folder that compiles without Ksav, for a publisher,
  a typesetter or an archive. A `.tex` with Ksav's LaTeX implementation as a
  `ksav.sty` beside it, the preamble, the fonts and the assets; the ConTeXt
  equivalent; or a `.typ` with `ksav.typ` beside it. A `README` in the folder
  says the one command that builds it.

Exported source is generated and one-way: it is not read back. The `.ksav` stays
the file the writer edits.

---

## 9. Order of work

Each step is its own PR, and the earlier ones are useful alone.

0. **Spike (no Ksav code; stop if it fails).** #184's five tests, hand-written,
   in LuaLaTeX + reledmac and in ConTeXt, from the same Hebrew text. Add the §3
   *verify* items that matter most: bigfoot vs reledmac in RTL, `\parshape`
   wrap, ConTeXt grid and page areas. Measure compile time and passes at 10,
   100 and 500 pages, and the PDF→preview options. Needs a `nix develop` shell
   with TeX Live and ConTeXt. Output: `decisions/2026-xx-xx-backends-spike.md`,
   which also decides Q4 (whether ConTeXt goes ahead).
   **Done:** `decisions/2026-11-30-backends-spike.md`; ConTeXt goes ahead.
1. **The capability table and `Foreign` node**, with Typst as the only engine.
   The report already says something useful ("this `Raw` would not carry to
   another engine").
   **Done:** `engine/src/model/capability.rs` (the table, `Report`,
   `portable`), the escape blocks `#לטך`/`#latex` and `#קונטקסט`/`#ConTeXt`
   as `Inline::Foreign` (source verbatim, a string or a raw block; markup is
   refused in the model and stops the Typst build), and `ksav report <file>
   [--engine E]`, which exits 1 when that engine refuses something.
   `tests/capability.rs` holds the Typst column to every template.
2. **Widen the model** until every template lowers to typed nodes, keeping the
   pages-are-the-pages proof. This overlaps with #238 option 2 (the scan and
   note index in Rust): build that index from the model, not beside it.
   **Done (the model part):** any command in the registry that has no node
   of its own is `Inline::Call`, a name with literal arguments. A literal can
   be a command written in code (`Value::Inline`: a table's `תא[…]`). A bare
   `#קו_מפריד` keeps its end, and a list holds entries that are not items
   (`ListEntry::Other`, #265). On LaTeX and ConTeXt a call is
   `Feature::Command(name)`, refused until step 5 gives it a body, so
   `ksav report --engine latex` is now step 5's to-do list. The scan and note
   index from the model (#238 option 2) is still to do.
3. **LaTeX emitter + job runner + detection.** CLI first (`ksav build
   --engine latex`), then `serve`. Golden tests on emitted source, and CI
   compiles the templates with TeX Live from the flake. The standalone source
   export (§8a) comes in the same step, because the CI compile *is* that
   export built outside Ksav.
4. **Frontend**: engine setting, compatibility report, gap marks, filtered
   completion, `emitted` mode, preview setting with its warning.
5. **Per-engine command bodies and the preamble**, for Ksav's vocabulary and
   then for writers' custom commands.
6. **The §5 vocabulary** (balanced series first, then line numbers/lemmata,
   then parallel texts), each with Typst's approximation or refusal.
7. **The install buttons.**
   **Done for LaTeX:** `tex::detect` looks for Ksav's own TeX Live first
   (`<data dir>/ksav/tex`, or `KSAV_TEX_HOME`), then `lualatex` on PATH, and
   names where it came from (`Source`: Ksav, TeX Live, MiKTeX, nix, other)
   so `Install::fix` can give the one command that adds what is missing on
   *that* installation. `texinstall.rs` is the button: it fetches
   `install-tl` from the CTAN mirror, checks it against the mirror's SHA-512,
   installs `scheme-basic` with no docs or sources and no changes outside its
   folder, then `tlmgr install`s the flake's package list (`TL_PACKAGES`,
   which a test holds equal to `flake.nix`). It runs on a thread of its own
   behind the native-only `tex` service (status, install, cancel, remove) and
   `ksav tex [install|remove]`. Settings ▸ Printing engine shows it
   (`texpanel.ts`), and the engine chip turns into "needs TeX" and opens it
   when a build answers `install` or `missing`. A browser tab says LaTeX
   needs the app. ConTeXt's button comes with step 8.
8. **ConTeXt emitter**, only if step 0 earned it. Same model, same capability
   table. If it needs a second model, the model has leaked LaTeX assumptions,
   and the fix goes there. *Done:* `engine/src/model/context.rs` writes the same model
   with `ksav-env.tex`; the channel bookkeeping both TeX writers share moved
   to `engine/src/model/channels.rs`. Channels are ConTeXt note series of their own
   (`\definenote` with no parent, so each counts alone), with columns and
   run-in as series settings; a note in a note is `\note[ref]` plus a
   `\setnotetext` after the outer one. A critical channel is approximated
   (a marked note led by its quotation), and command bodies are refused
   until #280. **Deviation from §8:** no separate ConTeXt button or
   standalone installer. TeX Live's `context` package (LuaMetaTeX, `mtxrun`)
   is added to `TL_PACKAGES` and the flake, so the one button installs both
   engines, and the runner finds `context` beside `lualatex`. One TeX, one
   update path; the standalone installer would be a second downloader to
   verify and remove for the same engine.

---

## 10. Open questions

- **Default for the Q2 policy**: refuse or degrade? *Proposed: refuse*, because
  a silently different book is worse than a sentence.
- **Raw Typst in a LaTeX document**: refuse/degrade only, or also try a small
  translation for common shorthand (`*bold*`, `_x_`, `- item`)? *Proposed:* the
  model already types Typst's shorthand where it can; what remains is code, and
  code is refused.
- **Mixed engines in one book**: a sefer of several files, one chapter on LaTeX?
  *Proposed: no*; the engine is per document, and a book is one document.
- **Is "line numbers" a Typst feature to build** (#184's residue from #80), or a
  LaTeX-only feature? Decide after step 6 shows how much it is used.
- **#43 and #65**: if flowfram, `\parshape` or ConTeXt page areas solve them
  natively, do they still get a Typst implementation, or does the capability
  table say "LaTeX only"?

## Related

#184 (this plan), #80 and `decisions/2026-10-02-reledmac-verified-the-claims-are-false.md`
(what was rejected and why), #238 (the Rust index; build it from the model),
#43 and #65 (layouts a second engine may solve), #42 (the native frontend; it
inherits all of this), `FRONTENDS.md`, `spec.md` (the one-foot-series ground
rule), `PLAN.md` (the frontend/backend decision point after M2).
