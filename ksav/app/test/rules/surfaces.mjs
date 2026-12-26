// Every door is a command, and every command has a key (#360).
//
//   node test/rules/surfaces.mjs
//
// # Why
//
// On 2026-12-08 the owner found that four things done to a pane (split down,
// close, move between panes, resize) can only be done with the mouse (#350),
// and that every no-engine message names LuaLaTeX whichever engine was asked
// for (#357). Both break a rule that was kept only by remembering it:
//
//   1. every clickable control runs a command from the registry, so it can be
//      found in the palette and bound to a key;
//   2. every command has a key, or is listed below as deliberately having none.
//
// The third rule, that an engine message names the engine that was asked for,
// is checked where the engines are: `engines.mjs` builds with each engine and
// no TeX, and reads the message.
//
// # What it does
//
// Rule 2 reads the app's own tables: `actionsurface.ts` for the commands and
// `bindings.ts` for the keys. Rule 1 opens the built app, in the window a
// document with notes opens in (so the pane strips are on screen), and lists
// every visible button that carries neither `data-action` (a registry id) nor
// `data-command` (a registry command it inserts).
//
// Failures are judged by `expected.mjs`: listed ones are known bugs, anything
// else is red.

import { judge } from "./expected.mjs";
import { launch, registry } from "./app.mjs";

/**
 * Commands that deliberately have no key of their own, with the reason.
 *
 * A command belongs here only when the reason is true for every writer. A
 * command that simply has not been given a key yet is not "deliberate": it is
 * listed in `expected.mjs` under the issue that will give it one.
 */
const NO_KEY = {
  cut: "the browser's own Ctrl+X, which the editor leaves alone",
  copy: "the browser's own Ctrl+C",
  paste: "the browser's own Ctrl+V",
  // The registry commands that deliberately ship without a default chord (#362).
  renumber: "a structural/source edit offered by the context bar and the menu beside the structure it changes",
  columnBreak: "a structural/source edit offered by the context bar and the menu beside the structure it changes",
  ribbonCustomize: "a preferences chore, not a writing action",
  replace: "replace lives beside find in the find panel",
  foldLevel4: "a fold depth beyond the three common chords; the palette and menu offer every depth",
  foldLevel5: "a fold depth beyond the three common chords; the palette and menu offer every depth",
  foldLevel6: "a fold depth beyond the three common chords; the palette and menu offer every depth",
  foldLevel7: "a fold depth beyond the three common chords; the palette and menu offer every depth",
  foldLevel8: "a fold depth beyond the three common chords; the palette and menu offer every depth",
  foldLevel9: "a fold depth beyond the three common chords; the palette and menu offer every depth",
  foldListDepth1: "a list fold depth, reached from the menu and palette",
  foldListDepth2: "a list fold depth, reached from the menu and palette",
  foldListDepth3: "a list fold depth, reached from the menu and palette",
  renameDoc: "a document-list action, not a keystroke in the prose",
  duplicateDoc: "a document-list action, not a keystroke in the prose",
  "list.addItem": "a list edit offered by the context bar and the structure menu",
  "list.deleteItem": "a list edit offered by the context bar and the structure menu",
  "list.bullets": "a list edit offered by the context bar and the structure menu",
  "list.numbered": "a list edit offered by the context bar and the structure menu",
  "list.hebrew": "a list edit offered by the context bar and the structure menu",
  "table.rowAbove": "a table edit offered by the context bar and the structure menu",
  "table.rowBelow": "a table edit offered by the context bar and the structure menu",
  "table.rowUp": "a table edit offered by the context bar and the structure menu",
  "table.rowDown": "a table edit offered by the context bar and the structure menu",
  "table.rowDelete": "a table edit offered by the context bar and the structure menu",
  "table.colBefore": "a table edit offered by the context bar and the structure menu",
  "table.colAfter": "a table edit offered by the context bar and the structure menu",
  "table.colStart": "a table edit offered by the context bar and the structure menu",
  "table.colEnd": "a table edit offered by the context bar and the structure menu",
  "table.colDelete": "a table edit offered by the context bar and the structure menu",
  "table.mergeRight": "a table edit offered by the context bar and the structure menu",
  "table.splitCell": "a table edit offered by the context bar and the structure menu",
  "table.widerColumn": "a table edit offered by the context bar and the structure menu",
  "table.narrowerColumn": "a table edit offered by the context bar and the structure menu",
  "table.equalColumns": "a table edit offered by the context bar and the structure menu",
  "table.autoColumns": "a table edit offered by the context bar and the structure menu",
  "table.headerRow": "a table edit offered by the context bar and the structure menu",
  "table.delete": "a table edit offered by the context bar and the structure menu",
  "heading.level1": "heading levels are one dropdown and the context bar; a chord per level would shadow editor and fold keys",
  "heading.level2": "heading levels are one dropdown and the context bar; a chord per level would shadow editor and fold keys",
  "heading.level3": "heading levels are one dropdown and the context bar; a chord per level would shadow editor and fold keys",
  "heading.level4": "heading levels are one dropdown and the context bar; a chord per level would shadow editor and fold keys",
  "heading.level5": "heading levels are one dropdown and the context bar; a chord per level would shadow editor and fold keys",
  "heading.level6": "heading levels are one dropdown and the context bar; a chord per level would shadow editor and fold keys",
  "heading.level7": "heading levels are one dropdown and the context bar; a chord per level would shadow editor and fold keys",
  "heading.level8": "heading levels are one dropdown and the context bar; a chord per level would shadow editor and fold keys",
  "heading.level9": "heading levels are one dropdown and the context bar; a chord per level would shadow editor and fold keys",
  "heading.delete": "a heading edit offered by the context bar and the structure menu",
  "heading.inContents": "a heading edit offered by the context bar and the structure menu",
  refreshSources: "a structural/source edit offered by the context bar and the menu beside the structure it changes",
  deferAll: "a bulk note action in the notes chooser; the per-note defer has its own chord",
  deferRecallAll: "a bulk note action in the notes chooser; the per-note defer has its own chord",
  deferSort: "a bulk note action in the notes chooser; the per-note defer has its own chord",
  // #64/#68: two dialogs over the linked commentary, opened from the menu and
  // the palette like the other dialog openers below.
  linkedSort: "a dialog opener for ordering a commentary by its base text, reached from the menu and palette",
  linkedHeadings: "a dialog opener for copying the base text's headings into the commentary, reached from the menu and palette",
  notesChooser: "a dialog opener, reached from the menu and palette",
  insertImage: "a dialog opener, reached from the menu and palette",
  insertFormula: "a dialog opener, reached from the menu and palette",
  editStyle: "the pencil beside the style box, a menu row and a palette row; no default chord so it cannot shadow an editor key",
  sectionSetup: "a dialog opener, reached from the menu and palette",
  saveAs: "a File or Export menu row, not a writing key",
  importWord: "a File or Export menu row, not a writing key",
  importOrg: "a File or Export menu row, not a writing key",
  shareRead: "a File or Export menu row, not a writing key",
  shareReview: "a File or Export menu row, not a writing key",
  saveAsTemplate: "a File or Export menu row, not a writing key",
  exportPdf: "a File or Export menu row, not a writing key",
  exportWord: "a File or Export menu row, not a writing key",
  copyForWord: "a File or Export menu row, not a writing key",
  exportOdt: "a File or Export menu row, not a writing key",
  exportEpub: "a File or Export menu row, not a writing key",
  exportHtml: "a File or Export menu row, not a writing key",
  exportMarkdown: "a File or Export menu row, not a writing key",
  exportOrg: "a File or Export menu row, not a writing key",
  exportText: "a File or Export menu row, not a writing key",
  exportTypst: "a File or Export menu row, not a writing key",
  exportTypstCompact: "a File or Export menu row, not a writing key",
  exportLatex: "a File or Export menu row, not a writing key",
  print: "a File or Export menu row, not a writing key",
  stylesPanel: "a header or status-bar toggle/drawer, with a button and a palette row; no default chord so it cannot shadow an editor key",
  outline: "a header or status-bar toggle/drawer, with a button and a palette row; no default chord so it cannot shadow an editor key",
  notesPane: "a header or status-bar toggle/drawer, with a button and a palette row; no default chord so it cannot shadow an editor key",
  marksPane: "a header or status-bar toggle/drawer, with a button and a palette row; no default chord so it cannot shadow an editor key",
  reviewPanel: "a header or status-bar toggle/drawer, with a button and a palette row; no default chord so it cannot shadow an editor key",
  toggleLang: "a header or status-bar toggle/drawer, with a button and a palette row; no default chord so it cannot shadow an editor key",
  arrangement: "a header or status-bar toggle/drawer, with a button and a palette row; no default chord so it cannot shadow an editor key",
  "pane.close": "a pane-strip button or pane-menu row; pane chords are user-bound in settings",
  "pane.balance": "a splitter double-click and a pane-menu row; pane chords are user-bound in settings",
  "pane.splitAcross": "a pane-strip button or pane-menu row; pane chords are user-bound in settings",
  "pane.splitDown": "a pane-strip button or pane-menu row; pane chords are user-bound in settings",
  toggleTheme: "a header or status-bar toggle/drawer, with a button and a palette row; no default chord so it cannot shadow an editor key",
  nikud: "a header or status-bar toggle/drawer, with a button and a palette row; no default chord so it cannot shadow an editor key",
  history: "a header or status-bar toggle/drawer, with a button and a palette row; no default chord so it cannot shadow an editor key",
  settingsDrawer: "a header or status-bar toggle/drawer, with a button and a palette row; no default chord so it cannot shadow an editor key",
};

/**
 * Controls that are not commands, by design, with the reason. A selector here
 * is a kind of control, never one control that has not been wired yet.
 */
const NOT_A_COMMAND = [
  ["[role=tab]", "a tab of a tablist: the arrow keys move between tabs (WAI-ARIA tabs)"],
  ["[aria-haspopup], [aria-expanded]", "opens a menu or panel whose rows are the commands"],
  [".outline-item, .tab-main", "a row of a list the document supplies; its verb is the list's (go there)"],
];

/**
 * What a control is, for the report: a name that does not change with the
 * interface language. Run in the page.
 */
const UNCOMMANDED = (exempt) => {
  const seen = new Map();
  // On screen: a closed drawer is still laid out, just beside the window.
  const visible = (b) => {
    const r = b.getBoundingClientRect();
    return (
      r.width > 0 && r.height > 0 && getComputedStyle(b).visibility !== "hidden" &&
      r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
    );
  };
  const selector = "button, [role=button], [role=menuitem], [role=tab], [role=separator]";
  for (const b of document.querySelectorAll(selector)) {
    if (!visible(b) || b.closest(".cm-editor")) continue;
    if (b.closest("[data-action], [data-command]")) continue;
    if (exempt.some((sel) => b.matches(sel))) continue;
    const name =
      (b.dataset.paneAct && `pane-act=${b.dataset.paneAct}`) ||
      (b.dataset.i18nBoth && `i18n=${b.dataset.i18nBoth}`) ||
      (b.id && `#${b.id}`) ||
      (b.dataset.tab && `tab=${b.dataset.tab}`) ||
      (b.dataset.chip && `chip=${b.dataset.chip}`) ||
      (b.dataset.i18nLabel && `i18n=${b.dataset.i18nLabel}`) ||
      (b.dataset.ml && `mode-line=${b.dataset.ml}`) ||
      (b.getAttribute("role") === "separator" && "splitter") ||
      `${b.className || b.tagName.toLowerCase()} "${(b.getAttribute("aria-label") || b.textContent || "").trim().slice(0, 24)}"`;
    if (!seen.has(name)) seen.set(name, (b.getAttribute("aria-label") || b.textContent || "").trim().slice(0, 40));
  }
  return [...seen.entries()];
};

const results = [];
const record = (id, ok, detail) => {
  results.push({ id, ok, detail });
  if (ok) console.log(`  ✓ ${id}`);
};

// ---- rule 2: every command has a key, or a reason not to ----
const { ids, keys } = await registry();
for (const id of ids) {
  record(`surfaces · command ${id} · has a key or a reason to have none`, !!keys[id] || id in NO_KEY);
}
for (const id of Object.keys(NO_KEY)) {
  record(`surfaces · ${id} · listed as keyless and has no key`, ids.includes(id) && !keys[id]);
}

// ---- rule 1: every control on screen runs a command ----
const app = await launch();
if (app.skip) {
  console.log(`✗ surfaces: no app to open: ${app.skip}`);
  process.exit(1);
}
const { page, close } = await app.fresh();
try {
  // A document with a note opens with the notes box beside it, so both pane
  // strips are drawn; the window is the one a writer sees, not a bare default.
  await page.locator(".cm-content").first().click();
  await page.keyboard.type("שלום ");
  await page.keyboard.press("Control+Shift+f");
  await page.keyboard.type("הערה");
  // Two panes, so each strip has its close button and a splitter lies between.
  await page.keyboard.press("Escape");
  await page.locator(".cm-content").first().click();
  await page.keyboard.press("Control+Alt+Backslash");
  await page.waitForTimeout(500);
  const found = await page.evaluate(UNCOMMANDED, NOT_A_COMMAND.map(([sel]) => sel));
  for (const [name, label] of found) {
    record(`surfaces · control ${name} · runs a registry command`, false, label && `labelled "${label}"`);
  }
  record("surfaces · the controls were read", found.length + (await page.locator("[data-action]").count()) > 10);
} finally {
  await close();
  await app.close();
}

// Complete: an expected control that is no longer found was either given a
// command or taken away, and either way its line has to go.
const red = judge("surfaces", results, { complete: true });
process.exit(red ? 1 : 0);
