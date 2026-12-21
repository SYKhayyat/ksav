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

/** @type {{ id: string, issue: number, why: string, steps?: string, start?: string, match?: string }[]} */
export const EXPECTED = [
  // ---- popups.mjs (#441) ----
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
  // ---- doors.mjs (#430, #431) ----
  // ---- linegaps.mjs (#424) ----
  // ---- marksprint.mjs (#425) ----
  {
    id: "marksprint · template kesubah · every bold word prints bold",
    issue: 425,
    why: "Typst puts a mark glyph set off the baseline in its own text object without ActualText, so בן, בת, והכל read back with the cluster doubled",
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
  // ---- owners.mjs (#446) ----
  //
  // The seven model modules that no question named now have questions (#446);
  // the client's answers are the debt of #442 and #444, one row each.
  ...[
    ["what a table cell edit means, and what a row is", 444, "table.ts (cells, rows, and structural table edits)", null],
    ["which document commands a key may run over a range", 444, "editorcommands.ts (the editor command set)", null],
    ["where a note goes when it is hung, moved or split, and what deleting one takes with it", 444, "noteflow.ts (note placement on edit), notedelete.ts (the bytes a note deletion takes)", null],
    ["which tag a selection may be marked with", 442, "tagselect.ts (tag classes at the caret)", null],
    ["what a style class means, and which paragraph style a line has", 442, "styles.ts (style classes and paragraph styles)", null],
    ["what a command is called, in both languages", 443, "actionsurface.ts (a second command vocabulary beside /commands)", "commands"],
  ].flatMap(([question, issue, view, engine]) => [
    ...(engine === null
      ? [{ id: `owners · ${question} · the core answers it`, issue, why: `no service answers this; the view does (${view})` }]
      : []),
    { id: `owners · ${question} · the view does not answer it too`, issue, why: view },
  ]),
  // ---- engines.mjs (#358) ----
  {
    id: "engines · siach-shai-shabbos-perek-1 · latex · every glyph is in its font",
    issue: 355,
    why: "notes imported from Org begin with U+200F, and LuaLaTeX draws it as .notdef",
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
    id: "engines · siach-shai-shabbos-perek-1 · latex · each heading level has its own size, above the body's",
    issue: 361,
    why: "the class loads at 10pt and ksav.sty enlarges only the body, so \\subsection is body-sized",
  },
  {
    id: "engines · sikkum-basar-chalav · context · each heading level has its own size, above the body\'s",
    issue: 361,
    why: "the class loads at 10pt and ksav.sty enlarges only the body",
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

  ...[
    ["typst", "each heading level has its own size, above the body's", 461, "findHeading caches by letters-only key, so repeated heading texts across levels share one size"],
    ["latex", "each heading level has its own size, above the body's", 461, "same repeated-heading measurement as Typst; the writer's five levels do scale (14.35 to 17.22pt)"],
    ["context", "each heading level has its own size, above the body's", 461, "same repeated-heading measurement"],
    ["latex", "headings are not numbered", 461, "a note marker at the heading's font size reads as a number beside the heading"],
    ["typst", "every note starts on its anchor's page or the next", 386, "6 of 116 placed notes print a page before their anchor"],
    ["latex", "page count is within reach of Typst's", 383, "155 pages; Typst 112 (±22)"],
    ["context", "page count is within reach of Typst's", 356, "172 pages; Typst 112 (±22)"],
  ].map(([engine, what, issue, why]) => ({
    id: `engines · biurim-tos · ${engine} · ${what}`,
    issue,
    why,
  })),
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
    id: "engines · sikkum-basar-chalav · latex · no page is empty but for its number",
    issue: 407,
    why: "the document is all headings, and LaTeX allows no break between two display headings, so page 60 ships empty",
  },
  // ---- firstminute (#348) ----
  //
  // Nothing listed here on purpose: the fence measures the fade, and only when the fade
  // actually happened on the machine running it does it record the claim — stating its
  // own expectation for that run from the measurement (#348). A static entry here was
  // red on one machine ("passes, but #348 says it fails") and expected on another, and
  // neither red was about the code.

  // ---- firstlook (#343, #344, #345, #348) ----
  //
  // firstminute's sights asked of every corpus document, not only the perek.
  ...["siach-shai-shabbos-perek-1", "sikkum-basar-chalav"].map((doc) => ({
    id: `firstlook · ${doc} · every note caption is one size (#343)`,
    issue: 343,
    why: "a caption is drawn at the size of the line its note is anchored in",
  })),
  // ---- uatlive (#369) ----
  //
  // UAT.org's complaints asked again of today's code, spelled the way the writer
  // met them. #129 closed UAT 20 for the command spelling only.
  // ---- roundtrip (#366) ----
  //
  // #353 (a cite inside a definition), #364 (a definition keeps only its first
  // line), #374 (the export writes ksav markup), #375 (an escape becomes a
  // formula), #376 (a title comes back as a heading), #377 (a heading survives
  // the round trip), #393/#394 and the scanner (#405, #436) are fixed: none of
  // the round-trip or understood rules has a line left, and every corpus
  // document is green on both.
  // ---- understood (2 D): the engine's reading across an Org round trip ----
  //
  // Its only lines were biurim-tos's two, fixed with the scanner (#405, #436).
  // ---- keptspellings (TEST-STAGES 7 B) ----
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
  // #411 and #414 are fixed: menus are in front of the drawers, and a reload
  // keeps the narrowed notes box.
  // ---- keeping: the file line (7 E) ----
  // ---- surfaces (#360) ----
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
  // ---- reload (TEST-STAGES 4 D) ----
  // ---- pagesetup (TEST-STAGES 4 C) ----
  // ---- dialogs (TEST-STAGES 4 E) ----
  // scroll.mjs — the preview follows the caret (TEST-STAGES 5 E).
  // docdir.mjs — an imported document opens in its prose's direction (TEST-STAGES 2 G).
  // ---- htmlexport (TEST-STAGES 6 F, 6 G) ----
  // ---- spellings.mjs, the Word families ----
  // #420, #421 and #422 are fixed: styles.xml is read (localized ids, basedOn,
  // character styles), endnotes import as notes, and `off` is off. Their lines
  // are gone.
  // ---- wordimport.mjs ----
  // #418 and #419 are fixed: a Title/Subtitle paragraph is `#שער`/`#תת_שער`, and
  // `w:ilvl` keeps a sub-item in the list it is indented under while the report
  // says `nested list levels`. Their lines are gone.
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
    // An entry may narrow its expectation to a detail (`match`, a regex). Without
    // it a listed failure used to mute the whole rule id, so a new break under
    // the same id passed as expected (#412).
    const matched = !known?.match || new RegExp(known.match).test(r.detail ?? "");
    if (r.ok && !known) passed++;
    else if (!r.ok && known && matched) {
      xfail++;
      console.log(`  ~ ${r.id}   expected${known.derived ? " (from the registry)" : ""}, #${known.issue}${detail}`);
    } else if (!r.ok) {
      red++;
      console.log(
        `  ✗ ${r.id}${detail}\n` +
          (known
            ? `      a new break of a listed rule: detail does not match #${known.issue}'s match (${known.match})`
            : `      a new break: file an issue and list it in test/rules/expected.mjs`),
      );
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
