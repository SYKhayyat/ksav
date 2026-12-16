// The bugs the rule checks already know about, each keyed to its issue.
//
// The checks in this folder (#358, #359, #360) state rules: the three engines
// agree on a real document, a reload brings back what was there, every control
// can be reached from the keyboard. On the day they were written, `main` broke
// several of those rules, and each break already had an issue. A check that is
// red for a known reason teaches people to ignore red, and a check that skips
// the known cases stops looking at them. So each known break is listed here
// with its issue number, and the verdict works three ways:
//
//   a rule fails, and it is listed   expected; printed with its issue, not red
//   a rule fails, and it is not      red: a new bug, so file it and list it
//   a rule passes, and it is listed  red too: the bug looks fixed, so delete
//                                    the line in the same commit as the fix and
//                                    close the issue
//
// The third case is what keeps this list honest. Without it a fixed bug would
// stay "expected" for ever, and the rule would quietly stop guarding it.
//
// An entry names one result by its id, which is what the runner prints beside
// every rule. The ids are data, so a new corpus document or a new engine adds
// results and not code (#32).
//
// An explore entry may also give `steps` (and `start`, a corpus name): explore
// replays them on every run, so the third case does not depend on whether the
// seeded walks happened to reach the break.

/** @type {{ id: string, issue: number, why: string, steps?: string, start?: string }[]} */
export const EXPECTED = [
  // ---- popups.mjs (#438, #440) ----
  {
    id: "popups · ribbon-menu at 1440×900, opened by a right-click on a face in the ribbon, is on the window and on top",
    issue: 438,
    why: "`popup()` (src/ribboncustomize.ts:618) writes the pointer's x into style.left with no clamp; panemenu.ts:141 clamps, so the same box placed from a face 122 px from the edge runs off it",
  },
  ...["1440×900", "800×600"].map((size) => ({
    id: `popups · spell-menu at ${size}, opened by a right-click on a word the lexicon flags, is on the window and on top`,
    issue: 440,
    why: "openSpellMenu (src/spellcheck.ts:263) sets left/top from the pointer before mounting, so a squiggle in the right half gets a menu 55 px past the edge — the same missing clamp as #438, at the second call site",
  })),
  {
    id: "popups · note-menu at 800×600, opened by a right-click on a note in the source, is on the window and on top",
    issue: 441,
    why: "openNoteMenu (src/rowlists.ts:295) sets left/top from the pointer, so a note low on a 600 px window gets a menu 22 px past the bottom — no flip, no clamp",
  },
  // ---- owners.mjs (#442, #443, #444) ----
  //
  // The target: every decision about a document is made once, by the core, and
  // the client only decides how it looks. Each entry is one decision the client
  // still makes, and it goes green only when the service is built (#442), the
  // client's copy is deleted (#443), or the editing rule moves into the engine
  // (#444). The count is the distance; the target is zero.
  { id: "owners · what the document's markup is · the view does not answer it too", issue: 443, why: "spans.ts (a second lexer, 2,533 lines)" },
  { id: "owners · which notes it has, and where each one stands · the view does not answer it too", issue: 443, why: "notes.ts (the note index, rebuilt per keystroke)" },
  { id: "owners · the words a range holds · the core answers it", issue: 442, why: "no service answers this; the view does (plaintext.ts:170 countsOf (#373))" },
  { id: "owners · the words a range holds · the view does not answer it too", issue: 442, why: "plaintext.ts:170 countsOf (#373)" },
  { id: "owners · where the headings are, in order · the core answers it", issue: 442, why: "no service answers this; the view does (ksav-lang.ts:1267 outline)" },
  { id: "owners · where the headings are, in order · the view does not answer it too", issue: 442, why: "ksav-lang.ts:1267 outline" },
  { id: "owners · which ranges are notes, headings, emphasis — and of which kind · the core answers it", issue: 442, why: "no service answers this; the view does (marks.ts:266 marksIn)" },
  { id: "owners · which ranges are notes, headings, emphasis — and of which kind · the view does not answer it too", issue: 442, why: "marks.ts:266 marksIn" },
  { id: "owners · which note the caret is inside · the core answers it", issue: 442, why: "no service answers this; the view does (narrowing.ts:146 notesSpan)" },
  { id: "owners · which note the caret is inside · the view does not answer it too", issue: 442, why: "narrowing.ts:146 notesSpan" },
  { id: "owners · which way the prose runs · the core answers it", issue: 442, why: "no service answers this; the view does (interchange.ts:227 mostlyHebrew (#404))" },
  { id: "owners · which way the prose runs · the view does not answer it too", issue: 442, why: "interchange.ts:227 mostlyHebrew (#404)" },
  { id: "owners · how a numbered list counts · the core answers it", issue: 442, why: "compile decides it and does not hand it over" },
  { id: "owners · how a numbered list counts · the view does not answer it too", issue: 442, why: "numbering.ts:297 sequence" },
  { id: "owners · which page a deferred note prints on · the core answers it", issue: 442, why: "compile decides it and does not hand it over" },
  { id: "owners · which page a deferred note prints on · the view does not answer it too", issue: 442, why: "deferred.ts:465 jump" },
  { id: "owners · where in the pages a source position lands · the view does not answer it too", issue: 443, why: "preview.ts (the caret's page, computed beside the layout)" },
  { id: "owners · what the document is in another format, in and out · the core answers it", issue: 442, why: "no service answers this; the view does (interchange.ts, org.ts, docx.ts, markdown.ts (882 code lines))" },
  { id: "owners · what the document is in another format, in and out · the view does not answer it too", issue: 442, why: "interchange.ts, org.ts, docx.ts, markdown.ts (882 code lines)" },
  { id: "owners · what Enter, Tab and Backspace do in a list · the core answers it", issue: 444, why: "no service answers this; the view does (lists.ts:234 addItem · :286 splitItem · indent · outdent · move · setKind · deleteItem)" },
  { id: "owners · what Enter, Tab and Backspace do in a list · the view does not answer it too", issue: 444, why: "lists.ts:234 addItem · :286 splitItem · indent · outdent · move · setKind · deleteItem" },
  { id: "owners · what a command or snippet becomes at the caret · the core answers it", issue: 444, why: "no service answers this; the view does (insert.ts:93 plan · :226 tieredNoteHere · :59 commandOf)" },
  { id: "owners · what a command or snippet becomes at the caret · the view does not answer it too", issue: 444, why: "insert.ts:93 plan · :226 tieredNoteHere · :59 commandOf" },
  { id: "owners · which bracket closes which, and when a closer is refused · the core answers it", issue: 444, why: "no service answers this; the view does (brackets.ts:124 enclosingGroups · :186 moveOutTarget · bracket-lint.ts)" },
  { id: "owners · which bracket closes which, and when a closer is refused · the view does not answer it too", issue: 444, why: "brackets.ts:124 enclosingGroups · :186 moveOutTarget · bracket-lint.ts" },
  { id: "owners · what promoting or demoting a heading does to its subtree · the core answers it", issue: 444, why: "no service answers this; the view does (headings.ts:208 promote · :213 demote · :622 levelUnder)" },
  { id: "owners · what promoting or demoting a heading does to its subtree · the view does not answer it too", issue: 444, why: "headings.ts:208 promote · :213 demote · :622 levelUnder" },
  { id: "owners · which operation is available at this caret · the core answers it", issue: 444, why: "no service answers this; the view does (structure.ts:1056 structureAt)" },
  { id: "owners · which operation is available at this caret · the view does not answer it too", issue: 444, why: "structure.ts:1056 structureAt" },
  { id: "owners · whether a parameter, a height or a page-setup value is acceptable · the core answers it", issue: 442, why: "compile decides it and does not hand it over" },
  { id: "owners · whether a parameter, a height or a page-setup value is acceptable · the view does not answer it too", issue: 442, why: "settings.ts, pagefields, styles.ts (refusals computed beside the compile)" },
  { id: "owners · what is wrong, where, and in which words · the view does not answer it too", issue: 443, why: "bracket-lint.ts (a linter over the client's own parse)" },
  // ---- incremental.mjs (#445) ----
  //
  // Work, not time: the typing path re-derives the document instead of being told
  // what changed. Measured 2026-12-15 on gittin-perek-1 (120 KB): six characters,
  // six whole-document scans.
  {
    id: "incremental · typing takes no whole-document scan",
    issue: 445,
    why: "the client re-scans from scratch per keystroke (spans.ts:1495 scanMissCount); the engine's incremental note index (#238) is not what the typing path uses",
  },
  // ---- minigui.mjs (#442) ----
  //
  // Nothing listed here on purpose: `minigui.mjs` computes its own expectation from
  // the page's `ask("<path>")` calls and the engine's service list, so a row is
  // expected to fail exactly while the core lacks the service it asks for. A service
  // that lands needs no edit here — which is the point of deriving it.
  // ---- previewreload.mjs (#433) ----
  {
    id: "previewreload · every preview is back at the place it was reloaded at",
    issue: 433,
    why: "paneplaces.ts keeps each box's place in a Map in memory, and the boot applies no leaf scrollTop: a reload opens every preview at page 1",
  },
  // ---- doors.mjs (#429, #430, #431) ----
  ...["zoomIn", "zoomOut"].map((id) => ({
    id: `doors · ${id} · its menu row does what its key does`,
    issue: 429,
    why: "stepZoom asks surfaceOf(view.hasFocus); a menu click takes focus off the editor, so the row zooms the preview, which is not on screen",
  })),
  ...["its menu row", "the command list"].map((door) => ({
    id: `doors · moveOutOfBracket · ${door} does what its key does`,
    issue: 430,
    why: "outside a bracket the action returns false and Mod-] falls through to CodeMirror's indentMore, so only the key indents the line",
  })),
  {
    id: "doors · tieredNote · its menu row is greyed out, and its key does nothing either",
    issue: 431,
    why: "shellmenu.ts's whyNot greys the row outside a note; the action has no such rule, so the key inserts a tier-1 note",
  },
  // ---- linegaps.mjs (#424) ----
  ...["article", "article-en"].map((t) => ({
    id: `linegaps · template ${t} · no line collides with the one above`,
    issue: 424,
    why: "#גופי_הערות is a block with spacing: 0pt, so the closing #מקור line is set 6.7pt under the last body line",
  })),
  // ---- marksprint.mjs (#425) ----
  {
    id: "marksprint · template kesubah · every bold word prints bold",
    issue: 425,
    why: "Typst puts a mark glyph set off the baseline in its own text object without ActualText, so בן, בת, והכל read back with the cluster doubled",
  },
  {
    id: "marksprint · sikkum-basar-chalav · every bold word prints bold",
    issue: 426,
    why: "a #הערה inside #הדגשה prints regular in the footnote, and wrappersIn (which the ribbon and this check read) counts the bold around it",
  },
  {
    id: "marksprint · photography2 · every italic word prints italic",
    issue: 405,
    rotates: true,
    why: "#406's import leaves `1#נטוי[8000s … (1]500`; the `(` takes the `]`, the call has no body, and inBody reads it as half-typed to the end of the document",
  },
  // ---- undoable.mjs (#447) ----
  {
    id: "undoable · a note from the ribbon · undo works where the caret was left, without clicking back",
    issue: 447,
    why: "the note button opens a box for the note (noteflow.ts:96-101), panehost.ts:250-256 gives that box a fresh EditorState with an empty history, and paneview.ts:37 mirrors changes into it with addToHistory:false — so Ctrl+Z in the box the writer is typing in does nothing",
  },
  // ---- interference.mjs (#452, #453: both need verification) ----
  {
    id: "interference · undo during a compile · the source goes back exactly",
    issue: 453,
    why:
      "one Ctrl+Z after typing removes the typing *and* the whole-document replacement the fence made " +
      "first, landing on the stored copy — measured three runs, and the setup is not yet the writer's " +
      "own route (#453 says what would settle it)",
  },
  {
    id: "interference · a second window · the edit lands in the first window",
    issue: 452,
    why: "the same scenario's insert arrived truncated (15 of 33 characters, three runs); in isolation it lands whole, so the measurement is not yet trustworthy enough to call it a bug",
  },
  {
    id: "interference · a second window · a window opened afterwards shows the edit",
    issue: 452,
    why: "there is nothing to hand over while the insert is truncated — the same measurement as the row above",
  },
  // ---- registries.mjs (#450, #451) ----
  {
    id: "registries · every setting is read by something other than the drawer that draws it",
    issue: 450,
    why:
      "settings.previewSide is in the type, in DEFAULTS at 685 and drawn in the drawer, and " +
      "nothing reads it — the only other mentions are a comment and an aria-label (#434's class)",
  },
  {
    id: "registries · every interface string is named somewhere in the code",
    issue: 451,
    why:
      "foldLede, noErrors, onePanel, rcNarrow, tableMenu and twoPanel appear nowhere in src/ in " +
      "either language: no call site can reach them, literal or assembled",
  },
  // ---- owners.mjs (#446) ----
  {
    id: "owners · every module that holds part of the model names a decision that moves it",
    issue: 446,
    why: "7 of the 17 model modules in readers.mjs are named by no question in ownership.mjs: noteflow, notedelete, editorcommands, tagselect, actionsurface, table, styles (3,609 lines). The two hand-written tables check each other now, and this is what the check found",
  },
  // ---- engines.mjs (#358) ----
  {
    id: "engines · siach-shai-shabbos-perek-1 · import · no Org syntax is left",
    issue: 353,
    why: "fn:36 is cited inside fn:35's definition and stays a literal [fn:36]",
  },
  {
    id: "engines · siach-shai-shabbos-perek-1 · latex · every glyph is in its font",
    issue: 355,
    why: "notes imported from Org begin with U+200F, and LuaLaTeX draws it as .notdef",
  },
  {
    id: "engines · siach-shai-shabbos-perek-1 · latex · headings are not numbered",
    issue: 354,
    why: "`numbering` (page numbers) also switches \\section numbers on",
  },
  {
    id: "engines · siach-shai-shabbos-perek-1 · context · headings are not numbered",
    issue: 354,
    why: "`numbering` (page numbers) also switches ConTeXt's head numbers on",
  },
  {
    id: "engines · siach-shai-shabbos-perek-1 · context · page count is within reach of Typst's",
    issue: 356,
    why: "ConTeXt never breaks a note across pages: 16 pages against Typst's 11",
  },
  {
    id: "engines · siach-shai-shabbos-perek-1 · context · each heading level has its own size, above the body's",
    issue: 356,
    why: "ConTeXt sets both heading levels at one size",
  },
  {
    id: "engines · siach-shai-shabbos-perek-1 · typst · no source syntax is printed",
    issue: 353,
    why: "the nested footnote's label is printed as text, fn:36",
  },
  {
    id: "engines · siach-shai-shabbos-perek-1 · latex · no source syntax is printed",
    issue: 353,
    why: "the nested footnote's label is printed as text, [fn:36]",
  },
  {
    id: "engines · siach-shai-shabbos-perek-1 · context · no source syntax is printed",
    issue: 353,
    why: "the nested footnote's label is printed as text, [fn:36]",
  },
  {
    id: "engines · siach-shai-shabbos-perek-1 · latex · each heading level has its own size, above the body's",
    issue: 361,
    why: "the class loads at 10pt and ksav.sty enlarges only the body, so \\subsection is body-sized",
  },
  {
    id: "engines · uat · context · builds",
    issue: 280,
    why: "UAT.org has a horizontal rule, and ConTeXt has no body for #קו_מפריד yet",
  },
  {
    id: "engines · no TeX · context · the message names the engine that was asked for",
    issue: 357,
    why: "every no-engine message says LuaLaTeX",
  },
  // ---- scanners (#367) ----
  //
  // Seven facts agree on all fifteen documents as of #384. The entry that used
  // to sit here is the reason the comparison is worth its minute: the engine
  // reported 49 fewer openings on biurim-tos, because it took both halves of
  // the delimiter list from the recovery pass while the `frames` beside it came
  // from the strict one. See `scan.rs::openers_are_strict_and_closers_are_recovery`.
  // ---- engines, after the corpus grew to fourteen (#365, #370) ----
  //
  // The first run over the new documents found 42 breaks; each is one of six
  // issues filed the same day (#378-#383), and each line here says which shape
  // of the document found it.

  {
    id: "engines · avodah-zarah-mishnayos · context · headings are not numbered",
    issue: 354,
    why: "`numbering` (page numbers) also switches section numbers on",
  },
  {
    id: "engines · avodah-zarah-mishnayos · context · page count is within reach of Typst\'s",
    issue: 356,
    why: "ConTeXt never breaks a note across pages",
  },
  {
    id: "engines · avodah-zarah-mishnayos · latex · headings are not numbered",
    issue: 354,
    why: "`numbering` (page numbers) also switches section numbers on",
  },
  {
    id: "engines · biurim-tos · context · builds",
    issue: 378,
    why: "its import is broken: Typst refuses the ksav it was built from, and both TeX writers refuse a Typst-source node in it",
  },
  {
    id: "engines · biurim-tos · latex · builds",
    issue: 378,
    why: "its import is broken: Typst refuses the ksav it was built from, and both TeX writers refuse a Typst-source node in it",
  },
  {
    id: "engines · biurim-tos · typst · builds",
    issue: 378,
    why: "its import is broken: Typst refuses the ksav it was built from, and both TeX writers refuse a Typst-source node in it",
  },
  {
    id: "engines · chabura-aw · context · each heading level has its own size, above the body\'s",
    issue: 361,
    why: "the class loads at 10pt and ksav.sty enlarges only the body",
  },
  {
    id: "engines · chabura-aw · context · headings are not numbered",
    issue: 354,
    why: "`numbering` (page numbers) also switches section numbers on",
  },
  {
    id: "engines · chabura-aw · latex · each heading level has its own size, above the body\'s",
    issue: 361,
    why: "the class loads at 10pt and ksav.sty enlarges only the body",
  },
  {
    id: "engines · chabura-aw · latex · headings are not numbered",
    issue: 354,
    why: "`numbering` (page numbers) also switches section numbers on",
  },
  {
    id: "engines · gittin-perek-1 · context · every glyph is in its font",
    issue: 355,
    why: "notes imported from Org begin with U+200F, which the font lacks",
  },
  {
    id: "engines · gittin-perek-1 · context · page count is within reach of Typst\'s",
    issue: 356,
    why: "ConTeXt never breaks a note across pages",
  },
  {
    id: "engines · gittin-perek-1 · latex · every glyph is in its font",
    issue: 355,
    why: "notes imported from Org begin with U+200F, which the font lacks",
  },
  {
    id: "engines · gittin-perek-1 · latex · page count is within reach of Typst\'s",
    issue: 383,
    why: "LuaLaTeX runs 38 pages against Typst\'s 27 on this perek",
  },
  {
    id: "engines · photography2 · context · builds",
    issue: 380,
    why: "the table and the Typst-source refusals: this document cannot be printed by this writer at all",
  },
  {
    id: "engines · photography2 · latex · builds",
    issue: 380,
    why: "the table and the Typst-source refusals: this document cannot be printed by this writer at all",
  },
  {
    id: "engines · photography2 · typst · each heading level has its own size, above the body\'s",
    issue: 381,
    why: "the reference itself: levels 3-6 are set at the level-2 size, and level 3 larger than level 2 on photography2",
  },
  {
    id: "engines · shas-2-tables · context · builds",
    issue: 380,
    why: "the table and the Typst-source refusals: this document cannot be printed by this writer at all",
  },
  {
    id: "engines · shas-2-tables · latex · builds",
    issue: 380,
    why: "the table and the Typst-source refusals: this document cannot be printed by this writer at all",
  },
  {
    id: "engines · sikkum-basar-chalav · context · each heading level has its own size, above the body\'s",
    issue: 361,
    why: "the class loads at 10pt and ksav.sty enlarges only the body",
  },
  {
    id: "engines · sikkum-basar-chalav · context · headings are not numbered",
    issue: 354,
    why: "`numbering` (page numbers) also switches section numbers on",
  },
  {
    id: "engines · sikkum-basar-chalav · latex · each heading level has its own size, above the body\'s",
    issue: 361,
    why: "the class loads at 10pt and ksav.sty enlarges only the body",
  },
  {
    id: "engines · sikkum-basar-chalav · latex · every glyph is in its font",
    issue: 355,
    why: "notes imported from Org begin with U+200F, which the font lacks",
  },
  {
    id: "engines · sikkum-basar-chalav · latex · headings are not numbered",
    issue: 354,
    why: "`numbering` (page numbers) also switches section numbers on",
  },
  {
    id: "engines · sikkum-basar-chalav · typst · each heading level has its own size, above the body\'s",
    issue: 381,
    why: "the reference itself: levels 3-6 are set at the level-2 size, and level 3 larger than level 2 on photography2",
  },
  {
    id: "engines · synth-deep-headings · context · builds",
    issue: 379,
    why: "ConTeXt has no body for #שער, which is what a title imports as",
  },
  {
    id: "engines · synth-deep-headings · latex · each heading level has its own size, above the body\'s",
    issue: 361,
    why: "the class loads at 10pt and ksav.sty enlarges only the body",
  },
  {
    id: "engines · synth-deep-headings · latex · headings are not numbered",
    issue: 354,
    why: "`numbering` (page numbers) also switches section numbers on",
  },
  {
    id: "engines · synth-mixed-rtl-ltr · context · builds",
    issue: 379,
    why: "ConTeXt has no body for #שער, which is what a title imports as",
  },
  {
    id: "engines · synth-multiline-note · context · builds",
    issue: 379,
    why: "ConTeXt has no body for #שער, which is what a title imports as",
  },
  {
    id: "engines · synth-multiline-note · latex · headings are not numbered",
    issue: 354,
    why: "`numbering` (page numbers) also switches section numbers on",
  },
  {
    id: "engines · synth-nested-lists · context · builds",
    issue: 379,
    why: "ConTeXt has no body for #שער, which is what a title imports as",
  },
  {
    id: "engines · synth-note-in-note · context · builds",
    issue: 379,
    why: "ConTeXt has no body for #שער, which is what a title imports as",
  },
  {
    id: "engines · synth-note-in-note · import · no Org syntax is left",
    issue: 353,
    why: "a footnote cited inside another footnote stays a literal [fn:N]",
  },
  {
    id: "engines · synth-note-in-note · latex · headings are not numbered",
    issue: 354,
    why: "`numbering` (page numbers) also switches section numbers on",
  },
  {
    id: "engines · synth-note-in-note · latex · no source syntax is printed",
    issue: 353,
    why: "a footnote cited inside another footnote is printed as its label",
  },
  {
    id: "engines · synth-note-in-note · typst · every note is printed",
    issue: 353,
    why: "a footnote cited inside another footnote is printed as its label",
  },
  {
    id: "engines · synth-note-in-note · typst · no source syntax is printed",
    issue: 353,
    why: "a footnote cited inside another footnote is printed as its label",
  },
  {
    id: "engines · synth-tiny · context · builds",
    issue: 379,
    why: "ConTeXt has no body for #שער, which is what a title imports as",
  },

  // ---- engines, the note apparatus and the numbering knob (#370) ----
  //
  // The first run of the placement rules found Typst, the reference, putting
  // notes a page early, by two routes, and both TeX writers reading `numbering`
  // as heading numbers. Typst's placement is upstream: both reproduce with the
  // plain Typst CLI.

  {
    id: "engines · sikkum-basar-chalav · typst · every note starts on its anchor's page or the next",
    issue: 386,
    why: "a run of headings migrates to the next page and leaves its notes' entries behind: 34 notes a page or more early",
  },
  {
    id: "engines · siach-shai-shabbos-perek-1 · typst · every note starts on its anchor's page or the next",
    issue: 386,
    why: "heading משנה ג moves to p3 with its first line; notes 40-42 stay on p2",
  },
  {
    id: "engines · avodah-zarah-mishnayos · typst · every note starts on its anchor's page or the next",
    issue: 387,
    why: "a line with seven notes moves to p7 after a relayout and leaves note 123 on p6; again on p12-13",
  },
  {
    id: "engines · knob numbering · latex · off, no page prints a number",
    issue: 354,
    why: "ksav.sty reads numbering=false as no section numbers only; the page style is never emptied",
  },
  ...["latex", "context"].map((engine) => ({
    id: `engines · knob numbering · ${engine} · the headings are the same either way`,
    issue: 354,
    why: "numbering (page numbers) also switches heading numbers 1, 1.1 in the TeX writers",
  })),
  {
    id: "engines · sikkum-basar-chalav · latex · no page is empty but for its number",
    issue: 407,
    why: "the document is all headings, and LaTeX allows no break between two display headings, so page 60 ships empty",
  },
  // ---- firstminute (#340–#351) ----
  //
  // The owner's first minute with the perek, replayed through the File menu at
  // 1440×900. Each line is one of the bugs the owner saw at once; the fix turns it green.
  {
    id: "firstminute · a document with notes opens with its notes box (#341)",
    issue: 341,
    why: "an import into the current tab keeps the one-pane arrangement; the box appears only after a reload",
  },
  {
    id: "firstminute · the import report is in the interface's language (#346)",
    issue: 346,
    why: "the report lists what did not import in English: 'לא עברו: nested list levels'",
  },
  {
    id: "firstminute · the word count right after an import is the imported document's (#347)",
    issue: 347,
    why: "the count still reads the previous document's 65 words until a reload shows 4094",
  },
  {
    id: "firstminute · the writer draws an escaped bracket without its backslash (#342)",
    issue: 342,
    why: "22 escaped brackets are drawn with their backslash: \\[א\\]",
  },
  {
    id: "firstminute · a pane header holds at most three controls (#351)",
    issue: 351,
    why: "the notes box's header carries eight controls",
  },
  {
    id: "firstminute · no pane says 'not linked' while another follows it (#349)",
    issue: 349,
    why: "the body says לא מקושר while the box says it scrolls with the body",
  },
  {
    id: "firstminute · every note caption in the box is one size (#343)",
    issue: 343,
    why: "a note anchored in a heading has its caption at heading size, 17.2px against 12.75px",
  },
  {
    id: "firstminute · a note chip stands against its word, not a space away (#344)",
    issue: 344,
    why: "the chip's padding and margin put 4px between the word and the digit",
  },
  {
    id: "firstminute · the text does not move as the caret moves (#345)",
    issue: 345,
    why: "the context bar appears on the first caret move and pushes the text down 39px",
  },
  {
    id: "firstminute · an empty line is not offered heading actions (#345)",
    issue: 345,
    why: "on an empty line the bar offers heading level and numbering",
  },
  {
    id: "firstminute · typing in the notes box after End in a note anchored in a heading is not refused (#340)",
    issue: 340,
    why: "End leaves the note, and the keystroke is refused",
  },
  {
    id: "firstminute · typing in the notes box after Shift+Arrow across two notes is not refused (#340)",
    issue: 340,
    why: "a selection across two captions, and the keystroke is refused",
  },
  // ---- firstminute (#348) ----
  {
    id: "firstminute · the body keeps its contrast while the notes box is typed in (#348)",
    issue: 348,
    why:
      "the same open bug the firstlook rows carry, measured from the first minute: with the caret " +
      "in a paragraph 0 of 19 body lines are faded, and with focus in the notes box 18 of 19 are — " +
      "clicking a note caption and typing dims the very text being annotated",
  },
  // ---- firstlook (#343, #344, #345, #348) ----
  //
  // firstminute's sights asked of every corpus document, not only the perek.
  ...["siach-shai-shabbos-perek-1", "sikkum-basar-chalav"].map((doc) => ({
    id: `firstlook · ${doc} · every note caption is one size (#343)`,
    issue: 343,
    why: "a caption is drawn at the size of the line its note is anchored in",
  })),
  ...["avodah-zarah-mishnayos", "biurim-tos", "gittin-perek-1", "siach-shai-shabbos-perek-1",
    "synth-deep-headings", "synth-long-note", "synth-multiline-note", "synth-nested-lists",
    "synth-note-in-note"].map((doc) => ({
    id: `firstlook · ${doc} · a note chip stands against its word (#344)`,
    issue: 344,
    why: "the chip's padding and margin put 4px between the word and the digit",
  })),
  ...["avodah-zarah-mishnayos", "biurim-tos", "chabura-aw", "gittin-perek-1", "photography2",
    "siach-shai-shabbos-perek-1", "sikkum-basar-chalav", "synth-deep-headings", "synth-long-note",
    "synth-multiline-note", "synth-nested-lists", "synth-note-in-note", "uat"].map((doc) => ({
    id: `firstlook · ${doc} · the text does not move as the caret moves (#345)`,
    issue: 345,
    why: "the context bar appears on the first caret move and pushes the text down 39px",
  })),
  ...["avodah-zarah-mishnayos", "biurim-tos", "chabura-aw", "gittin-perek-1", "siach-shai-shabbos-perek-1",
    "sikkum-basar-chalav", "synth-deep-headings", "synth-long-note", "synth-multiline-note",
    "synth-note-in-note"].map((doc) => ({
    id: `firstlook · ${doc} · the body keeps its contrast while the box is typed in (#348)`,
    issue: 348,
    why: "a keystroke forwarded from the box carries the box's caret into the body (paneview.ts:105), and the body dims outside that note",
  })),
  // ---- survives (#347) ----
  ...["avodah-zarah-mishnayos", "biurim-tos", "chabura-aw", "gittin-perek-1", "photography2",
    "shas-2-tables", "siach-shai-shabbos-perek-1", "sikkum-basar-chalav", "synth-deep-headings",
    "synth-long-note", "synth-mixed-rtl-ltr", "synth-multiline-note", "synth-nested-lists",
    "synth-note-in-note", "synth-tiny", "uat"].map((doc) => ({
    id: `survives · ${doc} · the count after the import is the count after a reload (#347)`,
    issue: 347,
    why: "openDoc installs the document with view.setState, which runs no update listener, so updateCounts never runs",
  })),
  // ---- uatlive (#369) ----
  //
  // UAT.org's complaints asked again of today's code, spelled the way the writer
  // met them. #129 closed UAT 20 for the command spelling only.
  {
    id: "uatlive · 20 · text · a forced break written as the Typst backslash leaves no mark",
    issue: 388,
    why: "the export walker knows only #מעבר_שורה, so Typst's \\ is printed in the text file",
  },
  {
    id: "uatlive · 20 · org · a forced break written as the Typst backslash leaves no mark",
    issue: 388,
    why: "one backslash reaches Org, whose break is two",
  },
  {
    id: "uatlive · 20 · markdown · a forced break written as the command leaves no mark",
    issue: 388,
    why: "Markdown gets a bare newline, a soft break that renders as a space",
  },
  {
    id: "uatlive · 20 · text · an escaped # keeps its words and no command name",
    issue: 439,
    why: "interchange.ts:390 copies the source verbatim, so the writer's `\\#` reaches a .txt with its backslash; markdown and org keep theirs on purpose and pass",
  },

  // ---- roundtrip (#366) ----
  //
  // Five findings over the corpus, each its own issue. The ids carry the
  // document because the count of documents that show a finding is the thing
  // worth watching: #364 measured one perek when it was filed and now shows on
  // seven documents, which is the argument for the corpus in the first place.
  {
    id: "roundtrip · siach-shai-shabbos-perek-1 · no Org syntax is left",
    issue: 353,
    why: "fn:36 is cited inside fn:35's definition and stays a literal [fn:36]",
  },
  {
    id: "roundtrip · synth-note-in-note · no Org syntax is left",
    issue: 353,
    why: "written to reproduce #353: a cite inside a definition, and the same note cited twice",
  },
  ...[
    "siach-shai-shabbos-perek-1",
    "gittin-perek-1",
    "sikkum-basar-chalav",
    "biurim-tos",
    "synth-multiline-note",
    "synth-nested-lists",
  ].map((doc) => ({
    id: `roundtrip · ${doc} · no line of a footnote definition stands outside a note`,
    issue: 364,
    why: "a definition keeps only its first line; the rest lands in the body",
  })),
  {
    id: "roundtrip · biurim-tos · the heading tree survives the round trip",
    issue: 377,
    why: "this document's headings do not come back the same, and its first one imports with the emphasis at the wrong offsets",
  },
  // #375: an escape the importer adds is Org's own display-math syntax.
  ...[
    ["uat", "a round trip keeps the text", "a bracket in the notes' prose comes back as #נוסחה(\"…\")"],
    ["uat", "a round trip keeps the markup", "the same, seen as a נוסחה added to the command sequence"],
    ["chabura-aw", "a round trip keeps the text", "מק’ שאם … comes back as מק’ ש (\"אם …\")"],
    ["chabura-aw", "a round trip keeps the markup", "the same, as a נוסחה in the sequence"],
    ["biurim-tos", "a round trip keeps the text", "121 notes changed by the same escape"],
    ["biurim-tos", "a round trip keeps the markup", "the same, as נוסחה tokens in the sequence"],
  ].map(([doc, rule, why]) => ({ id: `roundtrip · ${doc} · ${rule}`, issue: 375, why })),
  // #374: the export writes ksav markup, so the import reads it as text.
  ...[
    ["siach-shai-shabbos-perek-1", "a round trip keeps the text", "a note's text comes back with a command inside it"],
    ["siach-shai-shabbos-perek-1", "a round trip keeps the markup", "58 notes changed and the command sequence with them"],
    ["photography2", "a round trip keeps the text", "a list item comes back as the word פריט inside the sentence"],
    ["photography2", "a round trip keeps the markup", "the רשימה command that marked the list is gone"],
    ["photography2", "the heading tree survives the round trip", "the level-1 heading Part 1 … does not come back"],
    ["sikkum-basar-chalav", "the heading tree survives the round trip", "the level-1 heading איסורי בשר בחלב: does not come back"],
    ["synth-note-in-note", "a round trip keeps the text", "the notes whose text holds a nested cite come back different"],
    ["synth-note-in-note", "a round trip keeps the markup", "the same, as a command sequence that differs"],
  ].map(([doc, rule, why]) => ({ id: `roundtrip · ${doc} · ${rule}`, issue: 374, why })),
  // #376: a title comes back as a level-1 heading.
  ...[
    "synth-tiny",
    "synth-deep-headings",
    "synth-mixed-rtl-ltr",
    "synth-multiline-note",
    "synth-nested-lists",
    "synth-note-in-note",
  ].map((doc) => ({
    id: `roundtrip · ${doc} · the title comes back as a title`,
    issue: 376,
    why: "#+TITLE: imports as #שער and `toOrg` writes it as `* …`, so it comes back #כותרת1",
  })),
  // ---- understood (2 D): the engine's reading across an Org round trip ----
  ...["synth-tiny", "synth-deep-headings", "synth-mixed-rtl-ltr", "synth-multiline-note", "synth-nested-lists", "synth-note-in-note"].map((doc) => ({
    id: `understood · ${doc} · the same commands after a round trip`,
    issue: 376,
    why: "#שער comes back as #כותרת1",
  })),
  ...[
    ["siach-shai-shabbos-perek-1", "commands", "an escaped bracket comes back as #נוסחה"],
    ["chabura-aw", "commands", "an escaped bracket comes back as #נוסחה"],
    ["biurim-tos", "commands", "escaped brackets come back as #נוסחה"],
    ["uat", "commands", "an escaped bracket comes back as #נוסחה"],
    ["synth-note-in-note", "notes", "a note's \\[fn:3\\] comes back as #נוסחה(\"fn:3\")"],
  ].map(([doc, what, why]) => ({ id: `understood · ${doc} · the same ${what} after a round trip`, issue: 375, why })),
  { id: "understood · siach-shai-shabbos-perek-1 · the same notes after a round trip", issue: 374, why: "a note's text comes back with ksav markup in it" },
  { id: "understood · photography2 · the same commands after a round trip", issue: 374, why: "the רשימה that marked a list is gone" },
  { id: "understood · biurim-tos · the same notes after a round trip", issue: 436, why: "a ( left open in a list item's note swallows the list, so toOrg writes it raw and the note comes back #הערה[]" },
  // ---- keptspellings (TEST-STAGES 7 B) ----
  ...[
    "keptspellings · biurim-tos · bom · builds",
    "keptspellings · biurim-tos · crlf · builds",
    "keptspellings · biurim-tos · json · builds",
    "keptspellings · biurim-tos · json, bom · builds",
    "keptspellings · biurim-tos · json, crlf · builds",
    "keptspellings · biurim-tos · json, full · builds",
    "keptspellings · biurim-tos · plain · builds",
  ].map((id) => ({
    id,
    issue: 378,
    why: "its import is broken: a note followed by ( reads as more arguments, and Typst refuses the page, however it is kept",
  })),
  ...[
    "keptspellings · avodah-zarah-mishnayos · json, bom · builds",
    "keptspellings · chabura-aw · json, bom · prints what plain prints",
    "keptspellings · gittin-perek-1 · json, bom · builds",
    "keptspellings · photography2 · json, bom · builds",
    "keptspellings · shas-2-tables · json, bom · builds",
    "keptspellings · siach-shai-shabbos-perek-1 · json, bom · builds",
    "keptspellings · sikkum-basar-chalav · json, bom · builds",
    "keptspellings · synth-deep-headings · json, bom · prints what plain prints",
    "keptspellings · synth-long-note · json, bom · prints what plain prints",
    "keptspellings · synth-mixed-rtl-ltr · json, bom · prints what plain prints",
    "keptspellings · synth-multiline-note · json, bom · builds",
    "keptspellings · synth-nested-lists · json, bom · builds",
    "keptspellings · synth-note-in-note · json, bom · prints what plain prints",
    "keptspellings · synth-tiny · json, bom · prints what plain prints",
    "keptspellings · uat · json, bom · builds",
  ].map((id) => ({
    id,
    issue: 437,
    why: "the engine's JSON test does not skip a byte-order mark, so a BOM'd wrapper is read as plain text and its JSON goes to Typst",
  })),
  ...[
    "keptspellings · avodah-zarah-mishnayos · bom · prints what plain prints",
    "keptspellings · chabura-aw · bom · prints what plain prints",
    "keptspellings · gittin-perek-1 · bom · prints what plain prints",
    "keptspellings · photography2 · bom · prints what plain prints",
    "keptspellings · shas-2-tables · bom · prints what plain prints",
    "keptspellings · siach-shai-shabbos-perek-1 · bom · prints what plain prints",
    "keptspellings · synth-deep-headings · bom · prints what plain prints",
    "keptspellings · synth-long-note · bom · prints what plain prints",
    "keptspellings · synth-mixed-rtl-ltr · bom · prints what plain prints",
    "keptspellings · synth-multiline-note · bom · prints what plain prints",
    "keptspellings · synth-nested-lists · bom · prints what plain prints",
    "keptspellings · synth-note-in-note · bom · prints what plain prints",
    "keptspellings · synth-tiny · bom · prints what plain prints",
    "keptspellings · uat · bom · prints what plain prints",
  ].map((id) => ({
    id,
    issue: 437,
    why: "the engine keeps a leading byte-order mark as a character, a paragraph of its own above the first heading",
  })),
  // ---- explore (#359) ----
  {
    id: "explore · a document comes back in the arrangement it was left in",
    issue: 352,
    why: "opening a document keeps the tab's panes, not the ones it was left in",
  },
  {
    id: "explore · a menu the writer opens is in front",
    issue: 411,
    why: "an open drawer (z 50, top 0) covers the menubar and its lists (z 40)",
    steps: "notesPane exportText",
  },
  {
    // Mutes the whole rule (#412) until #414 is fixed. `steps` is replayed by
    // explore on every run, so the break does not hang on the seed.
    id: "explore · a reload keeps the text",
    issue: 414,
    steps: "endnote newDoc endnote @reload",
    why: "a document switch gives an open notes box the whole document; a reload narrows it again",
  },
  // ---- keeping: the file line (7 E) ----
  {
    id: "keeping · the file line · after Save As the file line names the file",
    issue: 416,
    why: "saveFileAs leaves the redraw to markFileSaved, which redraws only a document that was dirty this session",
  },
  {
    id: "keeping · the file line · at 800 px the window still says it is not saved",
    issue: 417,
    why: "under 900 px the file line is display:none, and no other element on screen carries the state",
  },
  // ---- surfaces (#360) ----
  ...[
    "renumber",
    "columnBreak",
    "ribbonCustomize",
    "replace",
    "foldLevel4",
    "foldLevel5",
    "foldLevel6",
    "foldLevel7",
    "foldLevel8",
    "foldLevel9",
    "foldListDepth1",
    "foldListDepth2",
    "foldListDepth3",
    "renameDoc",
    "duplicateDoc",
    "list.addItem",
    "list.deleteItem",
    "list.bullets",
    "list.numbered",
    "list.hebrew",
    "table.rowAbove",
    "table.rowBelow",
    "table.rowUp",
    "table.rowDown",
    "table.rowDelete",
    "table.colBefore",
    "table.colAfter",
    "table.colStart",
    "table.colEnd",
    "table.colDelete",
    "table.mergeRight",
    "table.splitCell",
    "table.widerColumn",
    "table.narrowerColumn",
    "table.equalColumns",
    "table.autoColumns",
    "table.headerRow",
    "table.delete",
    "heading.level1",
    "heading.level2",
    "heading.level3",
    "heading.level4",
    "heading.level5",
    "heading.level6",
    "heading.level7",
    "heading.level8",
    "heading.level9",
    "heading.delete",
    "heading.inContents",
    "refreshSources",
    "deferAll",
    "deferRecallAll",
    "deferSort",
    "notesChooser",
    "insertImage",
    "insertFormula",
    "sectionSetup",
    "saveAs",
    "importWord",
    "importOrg",
    "shareRead",
    "shareReview",
    "saveAsTemplate",
    "exportPdf",
    "exportWord",
    "copyForWord",
    "exportHtml",
    "exportMarkdown",
    "exportOrg",
    "exportText",
    "exportTypst",
    "exportTypstCompact",
    "exportLatex",
    "print",
    "stylesPanel",
    "outline",
    "notesPane",
    "marksPane",
    "reviewPanel",
    "toggleLang",
    "arrangement",
    "toggleTheme",
    "nikud",
    "history",
    "settingsDrawer",
  ].map((id) => ({
    id: `surfaces · command ${id} · has a key or a reason to have none`,
    issue: 362,
    why: "no key, and not listed as deliberately keyless",
  })),
  ...["open-box", "split-across", "split-down", "zoom", "menu", "close"].map((act) => ({
    id: `surfaces · control pane-act=${act} · runs a registry command`,
    issue: 350,
    why: "the pane strip's buttons run their code directly, with no command id",
  })),
  {
    id: "surfaces · control i18n=previewSide · runs a registry command",
    issue: 350,
    why: "the splitter resizes by drag only; there is no balance command",
  },
  ...[
    ...["save", "undo", "redo", "help", "settings", "git", "language", "record", "nikud", "theme"].map((c) => `chip=${c}`),
    ...["Promote", "Demote", ..."123456789".split("").map((n) => `Level${n}`), "MoveUp", "MoveDown", "Delete", "InContents"].map((h) => `i18n=heading${h}`),
    "i18n=closeTab",
    "i18n=newTab",
    "i18n=narrowLede",
    "mode-line=scope",
    "mode-line=mode",
    "mode-line=link",
    'doc-title-btn "שינוי שם: ללא שם"',
    'tb-btn  "עריכת הסגנון שכאן"',
  ].map((name) => ({
    id: `surfaces · control ${name} · runs a registry command`,
    issue: 363,
    why: "the control runs code directly and carries no data-action",
  })),
  ...["siach-shai-shabbos-perek-1", "sikkum-basar-chalav", "synth-note-in-note"].map((doc) => ({
    id: `exports · ${doc} · org · every note arrives`,
    issue: 391,
    why: "a paragraph that opens with a note (here, one #353's import freed) exports its marker at column 0, which Org reads as a second definition",
  })),
  {
    id: "exports · synth-mixed-rtl-ltr · text · no command is left",
    issue: 392,
    why: "Org's forced break `\\\\` imports as escaped text, so the address's lines end in printed backslashes",
  },
  ...["synth-multiline-note", "synth-note-in-note", "synth-mixed-rtl-ltr", "uat"].map((doc) => ({ id: `roundtrip · ${doc} · a second round trip changes nothing`, issue: 393, why: "toOrg writes ksav's escape backslashes into the Org, and fromOrg escapes them again: they double on every trip" })),
  ...["siach-shai-shabbos-perek-1", "chabura-aw", "biurim-tos"].map((doc) => ({ id: `roundtrip · ${doc} · a second round trip changes nothing`, issue: 394, why: "toOrg sets a formula as its own paragraph, splitting the sentence, or pushing it out of its note" })),
  { id: "roundtrip · photography2 · a second round trip changes nothing", issue: 375, why: "an escaped bracket comes back as #נוסחה on each trip" },
  { id: "spellings · note · inline, anonymous", issue: 396, why: "[fn:: …] keeps the space after ::, so the note opens with a space" },
  { id: "spellings · note · inline, named", issue: 396, why: "[fn:name: …] matches neither footnote pattern, and lands in the body as escaped text" },
  { id: "spellings · heading · with a priority", issue: 396, why: "a [#A] cookie stays in the heading's text" },
  { id: "spellings · note · the definition over two lines", issue: 364, why: "a definition keeps only its first line; the rest lands in the body" },
  {
    id: "engines · synth-long-note · context · page count is within reach of Typst's",
    issue: 397,
    why: "six pages of text, then two empty but for their numbers: 8 against Typst's 3",
  },
  {
    id: "engines · synth-long-note · context · no page is empty but for its number",
    issue: 397,
    why: "pages 7 and 8 hold only their numbers",
  },
  {
    id: "fileactions · refusing · typed · saveAs · answers",
    issue: 398,
    why: "the browser refuses the save dialog (SecurityError) and the bare catch in files.ts reads it as a cancel: nothing is said",
  },
  {
    id: "fileactions · refusing · typed · exportWord · answers",
    issue: 398,
    why: "the browser refuses the save dialog (SecurityError) and the bare catch in files.ts reads it as a cancel: nothing is said",
  },
  {
    id: "fileactions · refusing · typed · exportMarkdown · answers",
    issue: 398,
    why: "the browser refuses the save dialog (SecurityError) and the bare catch in files.ts reads it as a cancel: nothing is said",
  },
  {
    id: "fileactions · refusing · typed · exportOrg · answers",
    issue: 398,
    why: "the browser refuses the save dialog (SecurityError) and the bare catch in files.ts reads it as a cancel: nothing is said",
  },
  {
    id: "fileactions · refusing · typed · exportText · answers",
    issue: 398,
    why: "the browser refuses the save dialog (SecurityError) and the bare catch in files.ts reads it as a cancel: nothing is said",
  },
  {
    id: "fileactions · refusing · typed · exportTypst · answers",
    issue: 398,
    why: "the browser refuses the save dialog (SecurityError) and the bare catch in files.ts reads it as a cancel: nothing is said",
  },
  {
    id: "fileactions · refusing · typed · exportTypstCompact · answers",
    issue: 398,
    why: "the browser refuses the save dialog (SecurityError) and the bare catch in files.ts reads it as a cancel: nothing is said",
  },
  {
    id: "fileactions · refusing · typed · exportLatex · answers",
    issue: 398,
    why: "the browser refuses the save dialog (SecurityError) and the bare catch in files.ts reads it as a cancel: nothing is said",
  },
  {
    id: "fileactions · refusing · typed · open · answers",
    issue: 398,
    why: "the browser refuses the open dialog (SecurityError) and the bare catch in files.ts reads it as a cancel: nothing is said",
  },
  // ---- reload (TEST-STAGES 4 D) ----
  {
    id: "reload · minimap · survives a reload",
    issue: 400,
    why: "the strip is escape: true, so the Escape that closes the settings drawer closes it too, and its close writes minimap = false",
  },
  {
    id: "reload · minimap · the drawer agrees with the stored setting",
    issue: 400,
    why: "checkRow reads the value once when the row is built, so the strip's close leaves the checkbox ticked over minimap = false",
  },
  // ---- pagesetup (TEST-STAGES 4 C) ----
  {
    id: "pagesetup · lastDoc goes back to A straight after an Escape",
    issue: 408,
    why: "CodeMirror's tab focus mode: an Escape in the editor makes it ignore every Tab keydown for 2 s, modifiers or not, so Mod-Alt-Tab never reaches the shortcut keymap",
  },
  // ---- dialogs (TEST-STAGES 4 E) ----
  { id: "dialogs · palette · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · palette · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · palette · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · switcher · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · switcher · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · switcher · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · arrangement · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · arrangement · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · arrangement · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · history · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · history · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · history · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · renameDoc · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · renameDoc · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · renameDoc · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · #form-modal (built) · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · #form-modal (built) · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · #form-modal (built) · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · #notes-chooser (built) · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · #notes-chooser (built) · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · #notes-chooser (built) · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · #palette (built) · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · #palette (built) · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · #palette (built) · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · #switcher (built) · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · #switcher (built) · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · #switcher (built) · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · #arrangement (built) · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · #arrangement (built) · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · #arrangement (built) · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · #preview-modal (built) · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · #preview-modal (built) · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · #preview-modal (built) · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · #history-modal (built) · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · #history-modal (built) · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · #history-modal (built) · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · #places-chooser (built) · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · #places-chooser (built) · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · #places-chooser (built) · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · #refresh-panel (built) · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · #refresh-panel (built) · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · #refresh-panel (built) · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · welcome · is a dialog", issue: 399, why: "overlayPanel builds a bare div.overlay, with no role=dialog" },
  { id: "dialogs · welcome · shuts the page behind (aria-modal)", issue: 399, why: "overlayPanel sets no aria-modal, so the page behind is not shut to a screen reader" },
  { id: "dialogs · welcome · has a name", issue: 399, why: "overlayPanel gives the box no aria-label and no aria-labelledby" },
  { id: "dialogs · switcher · focus is inside the box", issue: 401, why: "openPanel moves no focus into a modal, and docswitch.ts does not either: typing goes into the document behind" },
  { id: "dialogs · arrangement · focus is inside the box", issue: 401, why: "openPanel moves no focus into a modal, and layoutpicker.ts does not either: typing goes into the document behind" },
  { id: "dialogs · history · focus is inside the box", issue: 401, why: "openPanel moves no focus into a modal, and main.ts's history-modal hook does not either: typing goes into the document behind" },
  // scroll.mjs — the preview follows the caret (TEST-STAGES 5 E).
  { id: "scroll · a short document with the caret at its end does not pin the preview to its bottom (UAT 1)", issue: 402, why: "followCaretInPreview multiplies a printed-character share by the preview's whole height, blank paper included: a short document's last line is share ~1, the bottom of the page" },
  { id: "scroll · Select All does not move the preview (UAT 33)", issue: 403, why: "followCaretInPreview follows selection.main.head on every selection change, and Select All puts the head at the end of the document" },
  // docdir.mjs — an imported document opens in its prose's direction (TEST-STAGES 2 G).
  { id: "docdir · org · table · in English opens ltr", issue: 404, why: "mostlyHebrew counts the converted text, and ksav's Hebrew command names outvote short English items" },
  { id: "docdir · org · list · in English opens ltr", issue: 404, why: "mostlyHebrew counts the converted text, and ksav's Hebrew command names outvote short English items" },
  { id: "docdir · org · numbered list · in English opens ltr", issue: 404, why: "mostlyHebrew counts the converted text, and ksav's Hebrew command names outvote short English items" },
  { id: "docdir · org · emphasis · in English opens ltr", issue: 404, why: "mostlyHebrew counts the converted text, and ksav's Hebrew command names outvote short English items" },
  { id: "docdir · org · a centred block · in English opens ltr", issue: 404, why: "mostlyHebrew counts the converted text, and ksav's Hebrew command names outvote short English items" },
  { id: "docdir · org · a quote · in English opens ltr", issue: 404, why: "mostlyHebrew counts the converted text, and ksav's Hebrew command names outvote short English items" },
  { id: "docdir · word · table · in English opens ltr", issue: 404, why: "mostlyHebrew counts the converted text, and ksav's Hebrew command names outvote short English items" },
  { id: "docdir · word · centred lines · in English opens ltr", issue: 404, why: "mostlyHebrew counts the converted text, and ksav's Hebrew command names outvote short English items" },
  { id: "drawn · siach-shai-shabbos-perek-1 · draws no escape backslash", issue: 342, why: "the writer view hides escapes only around commands it draws; an escaped bracket in prose keeps its backslash" },
  { id: "drawn · chabura-aw · draws no escape backslash", issue: 342, why: "the writer view hides escapes only around commands it draws; an escaped bracket in prose keeps its backslash" },
  { id: "drawn · biurim-tos · draws no escape backslash", issue: 342, why: "the writer view hides escapes only around commands it draws; an escaped bracket in prose keeps its backslash" },
  { id: "drawn · photography2 · draws no escape backslash", issue: 342, why: "the writer view hides escapes only around commands it draws; an escaped bracket in prose keeps its backslash" },
  { id: "drawn · uat · draws no escape backslash", issue: 342, why: "the writer view hides escapes only around commands it draws; an escaped bracket in prose keeps its backslash" },
  { id: "drawn · synth-mixed-rtl-ltr · draws no escape backslash", issue: 392, why: "Org import escapes a line-ending \\\\ (forced break) instead of turning it into a break" },
  { id: "drawn · biurim-tos · draws no command name", issue: 405, why: "a bare ( in a note's prose stays on the scanner stack, so the ] never closes and the command has no body to hide around" },
  { id: "drawn · photography2 · draws no command name", issue: 406, why: "Org import reads / inside 1/8000s and On/Off as italics, and the #נטוי[ it opens crosses the list it sits in" },
  // ---- htmlexport (TEST-STAGES 6 F, 6 G) ----
  { id: "htmlexport · biurim-tos · it builds", issue: 378, why: "its import is broken: a note followed by ( reads as more arguments, and Typst refuses the page" },
  ...["synth-deep-headings", "synth-mixed-rtl-ltr", "synth-multiline-note", "synth-nested-lists", "synth-note-in-note",
    "synth-tiny"].map((doc) => ({
    id: `htmlexport · ${doc} · no word is lost`,
    issue: 410,
    why: "the title is drawn through align, and Typst's HTML export drops align and what is in it",
  })),
  // ---- spellings.mjs, the Word families ----
  ...[
    ["word heading · a localized style id", 420, "styles.xml is never read, so berschrift1 named heading 1 is no heading"],
    ["word heading · a style based on Heading 1", 420, "basedOn is never followed"],
    ["word bold · a bold character style", 420, "w:rStyle is never resolved"],
    ["word note · an endnote", 421, "endnotes.xml is never read; text and marker vanish, dropped is []"],
    ['word not bold · w:val="off"', 422, "flagOn counts only 0, false and none as off"],
  ].map(([rest, issue, why]) => ({ id: `spellings · ${rest}`, issue, why })),
  // ---- wordimport.mjs ----
  // #418: a Word Title paragraph becomes #כותרת1, where Org's #+TITLE gives #שער.
  ...["synth-multiline-note", "synth-note-in-note", "synth-nested-lists", "synth-deep-headings", "synth-mixed-rtl-ltr", "synth-tiny"].map((doc) => ({
    id: `wordimport · ${doc} · the Title paragraph is the title`,
    issue: 418,
    why: "HEADING_LEVELS maps title to heading level 1",
  })),
  // #419: w:ilvl is never read; a numId change closes the list, and nothing is reported.
  ...[
    ["avodah-zarah-mishnayos", "19 lists come back as 21"],
    ["gittin-perek-1", "97 lists come back as 126"],
    ["biurim-tos", "72 lists come back as 110"],
    ["photography2", "255 lists come back as 267"],
    ["synth-nested-lists", "4 lists come back as 11"],
  ].flatMap(([doc, why]) => [
    { id: `wordimport · ${doc} · a nested list is one list`, issue: 419, why },
    { id: `wordimport · ${doc} · a flattened list level is reported`, issue: 419, why: "dropped is [] where org.ts says nested list levels" },
  ]),
  // ---- diagnostics.mjs (TEST-STAGES 2 E) ----
  // #378: biurim-tos already stops at its parse errors, so a later unknown command is never named.
  ...["Hebrew at line 2839", "Latin at line 927"].map((at) => ({
    id: `diagnostics · biurim-tos · ${at} · a row names it`,
    issue: 378,
    why: "the import's broken notes stop the compile first, and their errors are the only rows",
  })),
];

/**
 * Print each result and decide the run.
 *
 * @param {string} runner   the prefix of this runner's ids, e.g. "engines"
 * @param {{ id: string, ok: boolean, detail?: string }[]} results
 * @param {{ complete: boolean }} how  `complete` when every leg ran, so an
 *   entry that matched no result is stale rather than merely not reached
 * @returns {number} the number of reds
 */
export function judge(runner, results, { complete, deferred = [], derived = [] }) {
  // `derived` is how a rule states its own expectation from a **registry** instead of
  // from a hand-written list: `minigui` reads the panel it drew and the engine's
  // service list, and every row whose service the core does not have is expected to
  // fail because of that — computed on each run. A service that lands flips its row
  // to passing, and the rule says "passes, but derived says it fails" exactly as a
  // listed entry would, so nothing is hidden by the derivation.
  const mine = [
    ...derived.map((d) => ({ ...d, derived: true })),
    ...EXPECTED.filter((e) => e.id.startsWith(`${runner} · `) && !derived.some((d) => d.id === e.id)),
  ];
  const byId = new Map(mine.map((e) => [e.id, e]));
  let red = 0,
    passed = 0,
    xfail = 0;
  for (const r of results) {
    const known = byId.get(r.id);
    const detail = r.detail ? `\n      ${r.detail}` : "";
    if (r.ok && !known) passed++;
    else if (!r.ok && known) {
      xfail++;
      console.log(`  ~ ${r.id}   expected${known.derived ? " (from the registry)" : ""}, #${known.issue}${detail}`);
    } else if (!r.ok) {
      red++;
      console.log(`  ✗ ${r.id}${detail}\n      a new break: file an issue and list it in test/rules/expected.mjs`);
    } else {
      red++;
      console.log(
        `  ✗ ${r.id}   passes, but #${known.issue} says it fails\n` +
          `      if #${known.issue} is fixed, delete its line in test/rules/expected.mjs and close the issue`,
      );
    }
  }
  if (complete) {
    const seen = new Set(results.map((r) => r.id));
    // A fence that recorded **none** of its listed checks did not get that far: it
    // threw, or its browser never came up. Saying "listed for #341, but no rule has
    // this id any more" fourteen times is fourteen lies about why — measured on
    // 2026-12-15, when `firstminute`'s walk timed out under load and the judge turned
    // one crash into fifteen reds. One row, and it says what happened.
    const mineSeen = mine.filter((e) => seen.has(e.id)).length;
    if (mineSeen === 0 && mine.length > 0) {
      red++;
      console.log(
        `  ✗ ${runner} recorded none of its ${mine.length} listed checks — the fence did not get through\n` +
          `      a run that throws records what it managed and nothing else; read the failure above this line`,
      );
      console.log(`${red ? "✗" : "✓"} ${runner}: ${passed} passed, ${xfail} expected (known issues), ${red} red`);
      return red;
    }
    // A listed check can be **absent** for one honest reason: its document is on
    // another rotation (`budget.mjs`), because a push measures the heavy documents
    // a quarter at a time. The rule says which those are — it records a population
    // row — and passes the names in here, so the match is exact and this cannot be
    // used to hide a check that stopped running for a *different* reason.
    //
    // An entry may also say `rotates: true` (the first cut of this, kept for the
    // entries that are about a document no rotation row names). Prefer the names.
    const away = [];
    for (const e of mine.filter((e) => !seen.has(e.id))) {
      const onAnotherRotation = deferred.find((doc) => e.id.includes(`· ${doc} ·`)) !== undefined;
      if (onAnotherRotation || e.rotates) {
        away.push(`${e.id} (${onAnotherRotation ?? "rotation"})`);
        continue;
      }
      red++;
      console.log(`  ✗ ${e.id}   listed for #${e.issue}, but no rule has this id any more`);
    }
    if (away.length) {
      console.log(`  … ${away.length} listed check(s) not measured this push, their documents deferred: ${away.map((a) => a.replace(/^.*· ([^·]+) ·.*$/, "$1")).join(", ")}`);
    }
  }
  console.log(`${red ? "✗" : "✓"} ${runner}: ${passed} passed, ${xfail} expected (known issues), ${red} red`);
  return red;
}
