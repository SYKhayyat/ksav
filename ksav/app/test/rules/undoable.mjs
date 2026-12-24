// Does one Ctrl+Z take back one thing the writer did?
//
// The undo stack is the difference between a document and a document a writer can
// afford to type into. `test/undo.test.mjs` proves the hardest rule over a document
// *swap* — a Ctrl+Z must not bring the previous document's text back into the new
// one's identity — and it does it headlessly, over `EditorState`s. What it cannot
// see is the thing a writer actually presses: the app's own commands, through the
// ribbon and the keyboard, over the history the running editor really has.
//
// # The property, stated so that it can be wrong
//
// For each operation the writer has: it changes the document, **one** Ctrl+Z puts
// the text back exactly as it was, and **one** redo returns it exactly as the
// operation left it. Then, after an undo, a new character must clear the redo —
// an editor where Ctrl+Y resurrects text the writer has since typed over is an
// editor that loses edits in a way nobody can predict.
//
// # Why one press and not "press until it is back"
//
// "Undo eventually gets there" is satisfied by an editor with one undo step for the
// whole session, which is not undo. One operation is one step, or the writer who
// mistypes a word loses the paragraph they wrote before it. Typing several
// characters is the case where that is a judgement: CodeMirror groups input within
// its own window (`newGroupDelay`) into one step, and that grouping is the
// behaviour the last check measures, against a statement of what it should be.
//
// # Why the document is put in place by a dispatch and then let to settle
//
// The operations are driven through the real UI, but the *starting text* is
// dispatched directly, and a short settle follows it, so the operation cannot be
// grouped with the setup into one history step. Grouping is 500 ms of the editor's
// own clock; waiting longer than that is a wait, not a duration assertion — nothing
// here is red for being slow, only for taking the wrong number of undos.
//
//   node test/rules/undoable.mjs            every operation
//   node test/rules/undoable.mjs bold       the checks whose id has it
//   node test/rules/undoable.mjs --expected print the entries for expected.mjs

import { openApp } from "../pageserve.mjs";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { corpus } from "./corpus.mjs";
import { registry } from "./app.mjs";
import { judge } from "./expected.mjs";
import { ANSWER_FILE_DIALOG, loadFactor, press, retries } from "./window.mjs";

const FILTER = process.argv[2] ?? "";
const SETTLE = 620; // ms: longer than CodeMirror's 500 ms input grouping
/** Second tries this fence needed for its own set-up (see the swap check). */
let TRYS = 0;

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `undoable · ${id}`, ok: !!ok, detail });
  if (ok) console.log(`  ✓ undoable · ${id}`);
};

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ undoable: no app to open: ${app.skip}`);
  process.exit(1);
}
const context = await app.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
await context.addInitScript(() => localStorage.setItem("ksav.onboarded", "1"));
// File ▸ Import answers the dialog from `window.__next` (see `importFile`).
await context.addInitScript(ANSWER_FILE_DIALOG);
const errors = [];
const page = await context.newPage();
page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
page.on("dialog", (d) => void d.accept().catch(() => {}));
await page.goto(app.origin, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);

const { ids, keys } = await registry();
const works = corpus();
const load = await loadFactor(page);

/** The pane's text, as the editor holds it. */
const doc = () =>
  page.evaluate(() => document.querySelector("[data-pane] .cm-content").cmView.rootView.view.state.doc.toString());

/** Put `text` in the document with the caret at `at`, as a step of its own. */
async function put(text, at = text.length) {
  await page.evaluate(
    ({ text, at }) => {
      const view = document.querySelector("[data-pane] .cm-content").cmView.rootView.view;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: at } });
      view.focus();
    },
    { text, at },
  );
  await page.waitForTimeout(SETTLE);
}

/** Select `from`…`to`, so a command acts on a range rather than the caret. */
const select = (from, to) =>
  page.evaluate(
    ({ from, to }) => {
      const view = document.querySelector("[data-pane] .cm-content").cmView.rootView.view;
      view.dispatch({ selection: { anchor: from, head: to } });
      view.focus();
    },
    { from, to },
  );

/**
 * Focus the source pane, the way a writer clicks back into the text.
 *
 * Needed because an operation may leave the caret in a box of its own — the note
 * button does — and this fence is about the undo stack, not about where the focus
 * went. Where the focus went is measured separately, as its own claim.
 */
const focusSource = () =>
  page.evaluate(() => document.querySelector("[data-pane] .cm-content").cmView.rootView.view.focus());

/** One undo, through the writer's own way in: the registry's `undo` command. */
const undo = () => press(page, { ids, keys }, "undo");
const redo = () => press(page, { ids, keys }, "redo");

/** How many undos it takes to get back to `want`, and the text it arrived at. */
async function undosTo(want, limit = 8) {
  let n = 0;
  let now;
  do {
    const before = await doc();
    await undo();
    await page.waitForTimeout(60);
    now = await doc();
    n++;
    if (now === before) break; // nothing left to undo
  } while (now !== want && n < limit);
  return { n, text: now };
}

// ---- the operations ------------------------------------------------------
//
// The population is the writer's operations, written as what each one does to the
// text: the check below is the same for every one of them, which is the point —
// undo either treats them alike or it does not.
const OPERATIONS = [
  {
    name: "a typed character",
    before: "שלום עולם",
    at: 4,
    async run() {
      await page.keyboard.type("X");
    },
  },
  {
    name: "Enter in a paragraph",
    before: "אחת שתיים",
    at: 4,
    async run() {
      await page.keyboard.press("Enter");
    },
  },
  {
    name: "Enter in the middle of a bullet",
    before: "#רשימה(פריט[אחד שני])",
    at: "#רשימה(פריט[אחד ".length,
    async run() {
      await page.keyboard.press("Enter");
    },
  },
  {
    name: "several characters in one insert",
    before: "שורה ראשונה",
    at: "שורה ראשונה".length,
    async run() {
      await page.keyboard.insertText(" ועוד שלוש מילים");
    },
  },
  {
    name: "a note from the ribbon",
    before: "טקסט עם סוף",
    at: "טקסט עם ".length,
    async run() {
      await press(page, { ids, keys }, "footnote");
    },
    // The note button opens a box for the note and leaves the caret in it, which is
    // the second claim below: undo has to work *where the writer is typing*, and
    // today it does not (#447). The first claim stays the baseline — with the caret
    // back in the source pane the same undo does work — so a red here says which
    // half is broken instead of saying only "notes".
    focusBack: true,
    alsoUndoInPlace: true,
  },
  {
    name: "a selection over the bold command",
    before: "מילה נטויה כאן",
    at: 0,
    async run() {
      await select("מילה נטויה כאן".indexOf("נטויה"), "מילה נטויה כאן".indexOf("נטויה") + 5);
      await press(page, { ids, keys }, "bold");
    },
  },
  {
    name: "deleting a range",
    before: "אחת שתיים שלוש",
    at: 0,
    async run() {
      await select(0, "אחת ".length);
      await page.keyboard.press("Backspace");
    },
  },
];

for (const op of OPERATIONS) {
  if (FILTER && !`undoable · ${op.name}`.includes(FILTER)) continue;
  await put(op.before, op.at);
  await op.run();
  await page.waitForTimeout(SETTLE);
  if (op.alsoUndoInPlace) {
    const was = await doc();
    await undo();
    await page.waitForTimeout(120);
    const stillThere = (await doc()) === was;
    record(
      `${op.name} · undo works where the caret was left, without clicking back`,
      !stillThere,
      stillThere ? "Ctrl+Z in the focus the operation left changed nothing (#447)" : "",
    );
    await redo();
    await page.waitForTimeout(120);
    if (op.focusBack) await focusSource();
    await page.waitForTimeout(60);
  }
  const after = await doc();
  const changed = after !== op.before;
  record(`${op.name} · changes the document`, changed, changed ? "" : `the text is still ${JSON.stringify(after)}`);
  if (!changed) continue;

  const back = await undosTo(op.before);
  record(
    `${op.name} · one undo puts the text back exactly`,
    back.n === 1 && back.text === op.before,
    `${back.n} undo(s); wanted ${JSON.stringify(op.before)}, got ${JSON.stringify(back.text)}, the operation left ${JSON.stringify(after)}`,
  );

  await redo();
  await page.waitForTimeout(60);
  const again = await doc();
  record(`${op.name} · one redo brings it back exactly`, again === after, JSON.stringify(again));
}

// ---- the redo stack after a new edit -------------------------------------
{
  await put("בסיס", 4);
  await page.keyboard.type(" ראשון");
  await page.waitForTimeout(SETTLE);
  const withFirst = await doc();
  await undo();
  await page.waitForTimeout(SETTLE);
  const undone = await doc();
  await page.keyboard.type(" שני");
  await page.waitForTimeout(SETTLE);
  const withSecond = await doc();
  await redo();
  await page.waitForTimeout(SETTLE);
  const afterRedo = await doc();
  record("typing after an undo keeps the undone text undone", undone !== withFirst && afterRedo === withSecond, `${JSON.stringify({ withFirst, undone, withSecond, afterRedo })}`);
}

// ---- closing the primary pane does not lose the document's history --------
//
// The open set holds one undo history per document, and the primary source pane
// is where it lives. An arrangement change rebuilds every editor: a surviving
// mirror has the text but never recorded the edit, so closing the primary must
// carry its state to the pane that becomes primary or the next Ctrl+Z skips the
// last edit and takes back an older one.
{
  await put("בסיס", 0);
  const focusFirst = () =>
    page.evaluate(() => {
      const v = document.querySelector("[data-pane] .cm-content").cmView.rootView.view;
      v.dispatch({ selection: { anchor: v.state.doc.length } });
      v.focus();
    });
  await focusFirst();
  await page.keyboard.insertText("א");
  await page.waitForTimeout(SETTLE);
  await press(page, { ids, keys }, "pane.splitAcross");
  await page.waitForTimeout(300);
  await focusFirst();
  await page.keyboard.insertText("ב");
  await page.waitForTimeout(SETTLE);
  const beforeClose = await doc();
  await press(page, { ids, keys }, "pane.close");
  await page.waitForTimeout(300);
  const afterClose = await doc();
  await page.evaluate(() => document.querySelector("[data-pane] .cm-content").cmView.rootView.view.focus());
  await undo();
  await page.waitForTimeout(120);
  const afterUndo = await doc();
  record(
    "undo after closing the pane that held the history takes back the last edit",
    beforeClose === "בסיסאב" && afterClose === beforeClose && afterUndo === "בסיסא",
    JSON.stringify({ beforeClose, afterClose, afterUndo }),
  );
}

// ---- undo does not reach across a document swap ---------------------------
//
// The rule `test/undo.test.mjs` proves over states, demanded here through the UI:
// the writer types, opens another document from the corpus through File ▸ Import,
// and a Ctrl+Z in the new document must not bring the old text into its identity.
// That is the bug that once put one document's body inside another's name.
{
  await put("הפתק שלי לפני הפתיחה", 0);
  await page.keyboard.type(" ועוד");
  await page.waitForTimeout(SETTLE);
  const starter = await doc();

  // The menu is a set-up step, not the thing under test: under load it can draw
  // late or be covered by an overlay (three sightings on 2026-12-15), so it is
  // pressed until it takes, and every extra press is counted in the retry row.
  const other = works.find((d) => d.name === "gittin-perek-1") ?? works[0];
  await page.evaluate((n) => (window.__next = n), { name: basename(other.org), bytes: [...readFileSync(other.org)] });
  for (let tries = 1; ; tries++) {
    try {
      await page.keyboard.press("Escape");
      if (await page.locator('#shell-menubar[data-folded="folded"]').count()) await page.click(".shell-menu-btn");
      await page.click('.menu[data-menu="file"] .menu-btn', { timeout: 5_000 });
      await page.locator('.menu-item[data-action="importOrg"]').first().click({ timeout: 10_000 });
      if (tries > 1) TRYS++;
      break;
    } catch (e) {
      TRYS++;
      if (tries === 3) throw new Error(`File ▸ Import Org stayed out of reach: ${String(e?.message ?? e).split("\n")[0]}`);
    }
  }
  await page.waitForTimeout(SETTLE);
  const opened = await doc();
  // The starter text is gone and a sefer is there instead: that is what "another
  // document was opened" means, and it is asked of the text rather than of the
  // status line, which the compile replaces (measured 2026-12-15).
  const isOther = opened !== starter && !opened.includes("הפתק שלי") && opened.length > 200;

  await undo();
  await page.waitForTimeout(120);
  const afterUndo = await doc();
  record(
    "undo after opening another document does not bring the old text back",
    isOther && afterUndo === opened,
    `${JSON.stringify({ isOther, opened: opened.slice(0, 40), afterUndo: afterUndo.slice(0, 40) })}`,
  );
}

record("no errors on the page", errors.length === 0, errors.join("; "));
record("no click in this run needed a second try", retries() + TRYS === 0, `${retries() + TRYS} retries`);
record("the machine's load was measured", load >= 1, `load factor ${load.toFixed(2)}`);

const red = judge("undoable", results, { complete: !FILTER });
await context.close();
await app.close();
process.exit(red ? 1 : 0);
