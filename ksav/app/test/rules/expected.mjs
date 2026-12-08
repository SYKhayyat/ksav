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
