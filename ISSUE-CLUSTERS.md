# Issue clusters — the queue

Every open issue, placed in one cluster. This is the working order: a cluster is
done when its issues are closed by commits that carry a resolving test. The
clusters are also GitHub labels (`cluster/<id>`), so the issue list reads in the
same order as this page.

The priority is value times tractability: a cluster whose fix is a pure function
with a fence around it comes before one that needs a decision from the owner.
`proposals` is the exception — every item there is a feature or a design gate
that the owner has to rule on, so nothing in it is fixed from a worker session.

| # | cluster | issues | what it is |
|---|---|---|---|
| 1 | `org-roundtrip` | 14 | Org round trip (import, export, fidelity) |
| 2 | `word-import` | 6 | Word import and export |
| 3 | `scanner-model` | 15 | Scanner, lexer and document model |
| 4 | `tex-writers` | 25 | LaTeX and ConTeXt writers |
| 5 | `typst-print` | 8 | Typst engine and print layout |
| 6 | `popups` | 3 | Menus and popups (clamping) |
| 7 | `ribbon-marks` | 3 | Ribbon state and formatting marks |
| 8 | `state-reload` | 6 | Reload, document switch and state |
| 9 | `panes-notesbox` | 15 | Panes, notes box and derived layout |
| 10 | `preview-sync` | 3 | Preview scroll and sync |
| 11 | `keys-modal` | 9 | Keyboard, modal and focus |
| 12 | `exports-dialogs` | 7 | Exports and file dialogs |
| 13 | `security` | 15 | Engine and shell security |
| 14 | `fences-ci` | 23 | Test fences, instruments and CI |
| 15 | `perf` | 5 | Performance on the typing path |
| 16 | `lamdan` | 11 | lamdan structural debt |
| 17 | `emacs` | 1 | Emacs package |
| 18 | `proposals` | 27 | Feature proposals and decision gates (need the owner) |

## 1 · Org round trip (import, export, fidelity) — `cluster/org-roundtrip`

- #353 Org import: a footnote cited inside another footnote leaks as literal [fn:36] and its text lands as a free note on an extra last page
- #364 Org import: a footnote definition keeps only its first line; the rest of the note lands in the body
- #366 Org and Word round trip: fromOrg → toOrg → fromOrg loses a definition's body (#364, #353)
- #374 the Org export writes ksav markup, so importing it back reads a command in the text and loses a level-1 heading
- #375 an escaped bracket becomes display mathematics on a round trip through Org (\[ סוגר \] → #נוסחה)
- #376 a document's title comes back as a level-1 heading after a round trip through Org
- #377 biurim-tos: four of 358 footnote definitions come back in no note, and its first heading imports with the emphasis at the wrong offsets
- #378 Engine comparison: the import of a real sefer produces ksav that does not compile — biurim-tos, 8 diagnostics at 1655
- #391 Org export: a paragraph that opens with a note writes its marker at the start of a line, which Org reads as a second definition
- #392 Org import: a forced line break (\\ at line end) prints as two backslashes and splits the lines into paragraphs
- #393 Org round trip: ksav's escape backslashes are written into the Org and escaped again on import, so they double on every save and reopen
- #394 Org export: a formula in a sentence is written as its own paragraph, which splits the sentence and pushes a formula out of its note
- #396 Org import: a named inline note [fn:name: …] lands in the body as escaped text; [fn:: …] keeps a leading space; a [#A] priority stays in the heading
- #406 Org import: / or * inside a word opens emphasis (1/8000s, On/Off, **bold**)

## 2 · Word import and export — `cluster/word-import`

- #410 HTML and Word exports drop the title, subtitle and every centred or aligned passage (Typst ignores align in HTML)
- #418 Word import: Title/Subtitle become headings 1/2, not the title page (Org gives #שער)
- #419 Word import: nested lists split into one list per level (or flatten), and the report says nothing
- #420 Word import never reads styles.xml: localized, based-on and character styles lose headings and bold
- #421 Word import drops endnotes, text and marker, and reports nothing
- #422 Word import: w:val="off" reads as on (bold/italic/strike/underline)

## 3 · Scanner, lexer and document model — `cluster/scanner-model`

- #304 lamdan: Lexing: two live lexers plus ~6 regex walkers re-decide what .ksav text is; #19 was closed unfinished
- #307 lamdan: Diagnostics parse English prose, including ksav's own panics; emit a structured ksav-err sentinel
- #308 lamdan: emit-engine.mjs still regex-reads the prelude for vocabularies/params/children; #27 fixed only the aliases
- #338 a height in lines: Rust accepts `lines(4)` and the prelude has only `שורות`/`lines_of`, so one spelling reduces the margin and reaches Typst as an unknown name
- #367 two scanners, one document: the TypeScript scan and the engine's scan have never been compared
- #373 retire plaintext.ts to the engine, and the nested-argument answer it gets wrong with it
- #389 a region height in em stops the compile ("cannot compare 7.09em with 92.13pt"), and Rust's reserve has no em either
- #390 a notes reserve written as %, em or a sum stops the compile (a sum as 'duplicate argument')
- #404 import: an English list, table or centred text opens right to left — the direction guess counts ksav's Hebrew markup
- #405 Scanner: a bare ( or { in prose inside [...] swallows the closing ]
- #423 Band/stream heights: a list is cut at the first ')', so a height after שורות(n) is ignored
- #435 A bare #חסר prints the word חסר, and a bare #blank prints "(..) => ..", with no diagnostic
- #436 A stray ( inside a [ … ] body swallows the rest of the call in both scanners; Typst reads it as a character, so the Org export writes the list raw and a note loses its body
- #437 A byte-order mark in a .ksav reaches the engine as content: a JSON file prints its own wrapper, a plain file starts one line low
- #443 Two questions have two owners: spans.ts re-lexes what /scan answers and notes.ts rebuilds the note index the engine already sends

## 4 · LaTeX and ConTeXt writers — `cluster/tex-writers`

- #261 TeX emitters: hoist a note inside a note (mark in place, text after the outer note)
- #262 ksav.sty / ConTeXt env: note apparatus cosmetics from the spike
- #263 Job runner: ConTeXt needs OSFONTDIR and a writable TEXMFCACHE to find the bundled fonts
- #264 ConTeXt column sets run left to right under r2l
- #268 LaTeX writer drops mark and image options
- #269 LaTeX: channel placements other than the foot are set at the foot
- #271 Emitted source has no map back to the document's lines
- #275 Colour and stroke values as model literals, so look overrides reach LaTeX
- #276 A list or map argument has no TeX form
- #277 Parallel texts in sync (reledpar) need chunk anchors between two documents
- #280 ConTeXt: command bodies (prelude and a document's own)
- #305 lamdan: Backends: Q4 asked LaTeX vs ConTeXt and answered both; pick one TeX engine before the stack lands
- #329 both TeX writers build output by hand in 54 places, so escaping is a convention a new field forgets — not a property
- #331 the two TeX writers already disagree about shared identifiers: an anchor is `ksav:` under LaTeX and `ksav-` under ConTeXt
- #332 no test nests a note two deep, and the hoisting/slot code in both TeX writers only runs at depth 1 today
- #354 LaTeX/ConTeXt number every heading (1, 1.1, 1.2) because 'numbering' — page numbers in Typst — also switches section numbers in both TeX writers
- #355 LaTeX: every note that begins with U+200F (RLM) — all Org-imported notes — prints a tofu box □
- #356 ConTeXt: notes never break across pages (16 pages vs Typst's 11 on the real perek) and headings are set at body size
- #357 ConTeXt build with no TeX says 'no LuaLaTeX on this machine' — every no-engine message names LuaLaTeX
- #361 LaTeX: level-2 headings are set at body size (the class loads at 10pt and ksav.sty enlarges only the body)
- #379 ConTeXt has no body for #שער, so every document with a title fails to build under ConTeXt
- #380 LuaLaTeX cannot print #טבלה or Typst source: a document with a table does not build at all
- #383 LuaLaTeX runs 40% longer than Typst on a real perek: 38 pages against 27
- #397 ConTeXt: a note longer than a page ends the book with two blank pages (8 pages, Typst 3)
- #407 LaTeX: a document written as an outline of headings prints an empty page (sikkum-basar-chalav, page 60)

## 5 · Typst engine and print layout — `cluster/typst-print`

- #306 lamdan: The prelude should be a Typst package (@ksav/he), not 10.6k lines concatenated in front of every document
- #333 ksav.sty: the knee's trailing space is `\skip_vertical:n {\baselineskip * (…)}`, which TeX does not evaluate — one baselineskip, and `* (2)` typeset into the page
- #370 engine comparison: hold the note apparatus — placement, page breaks, markers, knob meaning — across all three engines
- #381 Typst sets levels 3-6 at the level-2 heading size, and level 3 larger than level 2 on photography2
- #386 Typst: notes in a run of headings print on the page before their headings (sticky migration leaves the entries behind)
- #387 Typst: a line with several notes moves to the next page and leaves its first note's entry behind (relayout keeps placed footnotes)
- #424 [UAT 24] #גופי_הערות has spacing: 0pt, so the paragraph after it touches the line above (the Article template's closing #מקור)
- #425 PDF text layer: pointed Hebrew copies with doubled letters (Typst splits a mark into its own text object without ActualText)

## 6 · Menus and popups (clamping) — `cluster/popups`

- #438 The ribbon's right-click menu is anchored at the pointer and never clamped: at 1440 px it opens 122 px past the right edge
- #440 The spelling menu opens at the pointer and is never clamped: 55 px past the right edge on both window sizes
- #441 The note menu opens at the pointer and is never clamped: 22 px past the bottom on a 600 px window

## 7 · Ribbon state and formatting marks — `cluster/ribbon-marks`

- #426 Ribbon: B/I stay lit inside a note whose call is inside bold or italic; the note prints regular
- #431 Note on a note: the menu greys it outside a note, its key inserts a note anyway
- #432 Ribbon I is not lit on text that prints italic by its class (#גמרא, #פסוק, #ציון_מקור, #מקור)

## 8 · Reload, document switch and state — `cluster/state-reload`

- #415 context bar (and the caret's tabs, alignment, heading level) is not computed for a state installed without a transaction: empty after a reload
- #416 Save As leaves the title line saying 'no file yet' when nothing was typed this session
- #417 Under 900 px nothing on screen says the file is not saved; the .dirty class is never styled
- #433 A reload puts every box back at the top: the caret and each box's scroll are kept across a document switch, not across a reload
- #434 settings.layout is dead: typed, defaulted to "two", migrated, and read by nothing
- #450 settings.previewSide is stored, drawn and read by nothing: the writer can change which side the preview sits on and the split never changes

## 9 · Panes, notes box and derived layout — `cluster/panes-notesbox`

- #340 notes box: End, Shift+Arrow or a click on a caption puts the caret between notes, and then every keystroke is refused
- #341 opening or importing a document with notes into the current tab keeps the old arrangement — no notes box
- #342 the writer draws escape backslashes: an imported [א] shows as \[א\] in the body and the notes box
- #343 notes box: a note anchored in a heading is drawn at heading size, and its caption reads '3 הערה' at heading size
- #344 a note chip stands apart from its word: 'בפנים ⁵ ,' — padding and margin read as spaces
- #345 the context bar appears and disappears with the caret and shifts the workspace ~40px; on an empty line it offers heading numbering
- #347 after an import the word/char count still describes the previous document
- #348 typing in the notes box fades the body to pale grey — the text being annotated becomes hard to read
- #349 derived layout: the body pane says 'לא מקושר' while the notes box says it scrolls with it
- #350 panes: split-down, close, move-between and balance are mouse-only — no command ids, no F6 to jump body ⇄ notes box
- #351 pane header: seven bare glyphs (⊡ ⊞ ◫ ⊟ ⛶ ⋯ ×) on every pane — show the box's name, ⋯ and ×; words in the menu
- #352 the arrangement belongs to the document: opening keeps the tab's panes instead of this document's last (or derived) layout
- #411 An open drawer covers the menubar: File and its exports cannot be clicked while the notes pane is open
- #414 after a document switch, an open notes box shows the whole document: showInEveryPane drops its narrowing
- #447 Ctrl+Z does nothing in the box a note opens: the box has a fresh state and mirrored changes are not recorded in it

## 10 · Preview scroll and sync — `cluster/preview-sync`

- #163 preview sync is single-preview; a 2-source/2-preview arrangement would silently stop syncing
- #402 preview: a short document still jumps to the bottom of the page when the caret is on its last line (UAT 1, #119 regression)
- #403 preview: Select All throws the preview to the end of the document (UAT 33)

## 11 · Keyboard, modal and focus — `cluster/keys-modal`

- #164 the e.code/e.key split between the window resolver and CodeMirror is decided by record only
- #399 The app's modal overlays are not dialogs: no role, no aria-modal, no name
- #400 Escape meant for any panel turns the minimap off for good, and the settings drawer still shows it on
- #401 A modal opens but the keyboard stays in the document behind it: typing goes under the box
- #408 Escape then Ctrl+Alt+Tab within 2 s does nothing: CodeMirror's tab focus mode swallows modified Tab
- #409 Exceptions inside CodeMirror (commands, update listeners) never reach the crash panel: no exceptionSink
- #428 With Caps Lock on, a Shift-letter key in the editor runs its unshifted twin (Ctrl+Alt+Shift+W closes the document)
- #429 View ▸ Zoom in zooms the preview, even when no preview is shown
- #430 A ksav key that does nothing runs CodeMirror's command for the same key (Ctrl+] indents the line)

## 12 · Exports and file dialogs — `cluster/exports-dialogs`

- #346 import report mixes English into the Hebrew UI: 'לא עברו: nested list levels'
- #388 [UAT 20, again] a forced break written as Typst's \ leaks into .txt and .org, and Markdown drops the command's break
- #395 Test seam: the ksav CLI cannot write HTML, so nothing checks the HTML or Word export on a real document
- #398 A refused file dialog is read as a cancel: Open, Save As and seven exports go silent
- #439 An escaped character keeps its backslash in the .txt export: nothing in a plain file needs escaping
- #451 Six interface strings appear nowhere in src/: foldLede, noErrors, onePanel, rcNarrow, tableMenu, twoPanel
- #456 Needs verification: a refused save picker leaves eight exports with no dialog, no file and no status — the writer sees silence

## 13 · Engine and shell security — `cluster/security`

- #292 TeX builds run a document's Lua with full os/io, network-reachable via /build (reach All), cache in shared /tmp
- #293 TeX build: no deadline, one global cancel across windows, cancel races the next run, job cache never pruned
- #294 LaTeX/ConTeXt: image names go into \ksavimage unescaped and collide by basename (can replace document.tex)
- #295 git service: a repository's core.fsmonitor and hooks run on status/commit (same threat model as the ext:: fix)
- #296 notes service: two pages share 'editor:1', and no document is ever dropped (#291)
- #297 include: the expansion budget counts lines, not bytes — a few KB of parts can ask for gigabytes
- #298 Emacs: ksav-install-engine runs a downloaded binary without checking a checksum
- #299 shell: write_beside — two saves in one process share a temp file, and a save drops the mode and symlink
- #300 shell (Windows): a clicked link goes through cmd /C start — '&' in a URL runs a program
- #301 release: third-party actions run with contents:write on a movable tag
- #302 preview: the SVG cleaner keeps a 'java<TAB>script:' link, and only the CSP stands behind it
- #322 LaTeX/ConTeXt: a document's own settings (font, lang) go into the preamble unescaped, so a .ksav can inject TeX
- #323 texinstall: `curl --location` may land on plain HTTP, and the installer's checksum is fetched from the same channel it checks
- #324 texinstall: the install-tl profile writes the home path raw, so a space or non-ASCII in it breaks the install
- #330 /build is Reach::All, and its harmless source export shares a door with running the document's TeX

## 14 · Test fences, instruments and CI — `cluster/fences-ci`

- #257 compile_curve's ratio fence fails on the macOS runner (1.77x, fence 1.6)
- #326 CI: 'Install wasm-pack' is a curl-piped script from an unpinned URL, and when it 618s the job that enforces the README counts reports nothing
- #327 the assertion-count fence is measured against a stacked PR's base, so a green check can merge a stale count and turn main red
- #328 CI: 'Install Emacs' passes its retry flags to apt-get update only, so one mirror hiccup reddens the current-Emacs job (3 runs today)
- #359 No test runs random action sequences: #352 and #336 (reload loses state) break rules nobody checks
- #360 No check makes every UI action reachable from the keyboard and every message name the engine in use: #350, #357
- #365 test corpus: twelve real documents, chosen for shapes not sizes, and a pointer at the whole bale
- #369 UAT.org: 34 complaints from real use, and not one of them is executable
- #371 no fence here proves it can go red: one declared mutation per fence, nightly
- #372 no generated documents: mutations of the corpus and a grammar walk, no panic and no printed syntax
- #412 expected.mjs: a listed failure mutes its whole rule, so a new break of that rule passes as expected
- #413 window.mjs reads each command's menu by a regex over placement.ts source; entries it misses are silently 'not reached'
- #427 Doc count fences: every test commit turns main red after the push (no fixer, measured only in the browser CI job)
- #446 The ownership table asks 22 questions and leaves 7 model modules unasked: 3,609 lines decide what a document means and no question describes them
- #448 Mod-z is bound twice — bindings.ts:170 and historyKeymap — and a mutant proved the second binding is dead
- #449 The corpus sweep in covered.mjs was measuring the starter document: the file dialog was never answered and the landing test was a length test
- #452 Needs verification: a 33-character insert landed truncated at 15 characters in a browser fence, and whole in isolation
- #453 Needs verification: one Ctrl+Z removes both the typing and the whole-document replacement underneath it
- #454 Needs verification: four backstage focus-order rows failed under load — Home and End both left the focus on Save
- #455 One fence crash read as fourteen missing checks, and a 30 s timeout is a threshold on how busy the machine is
- #457 Two fences imported .tmp-test/, which only exists after test/run.mjs — minigui's import took the whole latex job red
- #458 Needs verification: the fade measurement found 0 of 0 drawn lines in the body pane — three runs, three different subjects
- #459 Needs verification: the retry counter fired for the first time — the File menu needed a second press in the --deep run

## 15 · Performance on the typing path — `cluster/perf`

- #238 the whole-document scan and note index run in TypeScript on the typing path: ~55-540 ms per keystroke at sefer size; move to the engine
- #311 lamdan: jump/reveal/places resend every asset as base64 on each click; route them through CompileCache
- #320 noteindex: the engine's answer rebuilds every note per keystroke (80 ms at 634 KB, 5x the TS walk it replaces)
- #325 indexmirror: one engine request per keystroke and every answer but the last is discarded — at 634 KB the queue outruns typing
- #445 A keystroke re-scans the whole document: six characters cost six whole-document scans, and opening a preview costs 212 for 27 pages

## 16 · lamdan structural debt — `cluster/lamdan`

- #303 state of the branches: 6 unpushed commits, uncommitted work, and a 16-PR stack 6 behind main with a rival #238
- #309 lamdan: Desktop: an opened file lives in IndexedDB and on disk with two truths; make the file the store
- #310 lamdan: Engine-call policy (deadline/cost/background) is written three times; Backend.kind string switches
- #312 lamdan: Delete send_or_legacy, replace the desktop Girsa poll with a Tauri event, move glyph flattening to Rust
- #313 lamdan: Emacs: ksav.el parses the .ksav container itself (4th copy of the format) and claims it parses nothing
- #314 lamdan: Settings wiring and ValueOf defined twice; 6.4k-line pane tree against three fixed layouts
- #315 lamdan: Process mass: 48k lines of Markdown, an 11k-line session log, and prose-count fences that still drift
- #316 lamdan: Tracked junk and dead tooling: .claude/settings.local.json, .preview-tmp/, .freebuff/, moved.mjs, packaging/
- #317 lamdan: git remote_url hand-written scheme grammar; use GIT_ALLOW_PROTOCOL instead
- #318 lamdan: Wrong-but-keep: public model/ with no caller, serve's static UI, two i18n dicts, the Emacs door rule
- #319 lamdan: Issues closed COMPLETED while their claim is still true on main (#19, #27, #32)

## 17 · Emacs package — `cluster/emacs`

- #252 Emacs live tests start whatever ksav is first on exec-path, even a stale desktop install that opens a window

## 18 · Feature proposals and decision gates (need the owner) — `cluster/proposals`

- #8 Provide a first-class LibreOffice-style document workflow and discoverable list editing
- #9 Overhaul the UI for intuitive, LibreOffice-style editing
- #11 Adopt Leo editor-style node workflow for document structure
- #14 User acceptance test (UAT): a real writer's first hours in Ksav
- #37 Ksav Interop A: the prose-tax finding is the same disease in one shared patient (Ksav ↔ Girsa)
- #38 Ksav Interop B: cite the compiler, not the prose (the shared seam)
- #39 Ksav Interop C: product-identity questions only you can answer
- #42 100% Rust rewrite: replace TypeScript/Tauri editor with native Rust UI (variant toggle + Linux-twist vision)
- #43 Proposal: top/bottom independent streams as two half-page documents merged page-aligned
- #44 Print/export: nikud/taamim stripping + shemos kedoshim replacement options
- #64 Proposal: linked commentary ordering — sort a peirush into reference order via linkers
- #65 Proposal: commentary wrapped around a central block (berech / Vilna wrap via measured knees)
- #66 Smart navigation — type what you mean, get what you need
- #68 Proposal: transfer source headings into sorted commentary (companion to #64)
- #69 Proposal: templated headings and lists — per-level prefix and auto number (e.g. 'דף ב')
- #118 Prose-only view mode: footnotes in sidebar, no source visible
- #126 [UAT 14] Source navigation should optionally skip Typst markup
- #128 [UAT 19/25/26/27] Document identity and Documents/File menus are duplicated and icon-only
- #184 frontends and backends: a structured editor, with LuaLaTeX + reledmac (and maybe ConTeXt) as backends for balanced multi-series notes
- #251 Layers: make bindings.ts and the ribbon placements contributions to layers
- #253 ksav-lang: the reveal-on-touch machinery is dead now that prose is writer-only
- #273 A `printed` box mode: the engine's own PDF beside the Typst preview
- #362 most of the registry has no key, and none is marked as deliberately keyless
- #363 Header chips, the heading context bar, the tab strip and the mode line carry no command id
- #368 the model is in the view: ~18,700 lines of TypeScript read the grammar and answer for it — a ratchet
- #442 The core answers 3 of 14 document questions: 7 have no service, 2 are decided by compile and thrown away, and the view answers them itself
- #444 The editing rules — what Enter, Tab, a paste and a promote mean — are pure functions in the view, and a second GUI would have to write them again

