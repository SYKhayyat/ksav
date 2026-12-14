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

/** @type {{ id: string, issue: number, why: string }[]} */
export const EXPECTED = [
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
    id: "engines · sikkum-basar-chalav · context · every heading is printed",
    issue: 382,
    why: "66 of 741 headings are not in the PDF; measured, not narrowed",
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
    id: "engines · sikkum-basar-chalav · latex · every heading is printed",
    issue: 382,
    why: "66 of 741 headings are not in the PDF; measured, not narrowed",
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
    id: "engines · sikkum-basar-chalav · typst · every heading is printed",
    issue: 382,
    why: "66 of 741 headings are not in the PDF; measured, not narrowed",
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
  {
    id: "roundtrip · siach-shai-shabbos-perek-1 · no definition is dropped",
    issue: 353,
    why: "fn:36 is the nested cite: it has no definition of its own, so no note carries a first line",
  },
  {
    id: "roundtrip · biurim-tos · no definition is dropped",
    issue: 377,
    why: "4 of 358: the cause is not narrowed, and its first heading imports with the emphasis at the wrong offsets",
  },
  ...[
    "siach-shai-shabbos-perek-1",
    "avodah-zarah-mishnayos",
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
  // ---- explore (#359) ----
  {
    id: "explore · a document comes back in the arrangement it was left in",
    issue: 352,
    why: "opening a document keeps the tab's panes, not the ones it was left in",
  },
  {
    id: "explore · a reload keeps the language",
    issue: 336,
    why: "a reload forgets the interface language",
  },
  {
    id: "explore · a reload keeps the direction",
    issue: 336,
    why: "a reload forgets the document's direction",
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
export function judge(runner, results, { complete }) {
  const mine = EXPECTED.filter((e) => e.id.startsWith(`${runner} · `));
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
      console.log(`  ~ ${r.id}   expected, #${known.issue}${detail}`);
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
    for (const e of mine.filter((e) => !seen.has(e.id))) {
      red++;
      console.log(`  ✗ ${e.id}   listed for #${e.issue}, but no rule has this id any more`);
    }
  }
  console.log(`${red ? "✗" : "✓"} ${runner}: ${passed} passed, ${xfail} expected (known issues), ${red} red`);
  return red;
}
