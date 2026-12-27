// What happens when two things happen at once (TEST-STAGES 7 D, 7 A).
//
// Every other browser fence does one thing at a time: type, wait, look. A writer
// does not. They type and hit reload before the preview has caught up; they undo
// while a compile is running; they have the same sefer open in two windows.
//
// # Why this is not already covered
//
// `keeping.mjs` asks whether a reload keeps the text *after* the app has settled, and
// `previewreload.mjs` whether the preview comes back the same. Both wait first. The
// questions here are the ones waiting hides:
//
//   1. a reload **during** a compile: is the character typed one moment ago still
//      there when the page comes back, and does the app come back at all;
//   2. an undo **during** a compile: does the document go back, and does the preview
//      end up showing the document that is now on screen rather than the one that was
//      compiled a moment before;
//   3. a **second window** on the same sefer: does the edit made in the first reach
//      it, and does editing in the second lose the first's work.
//
// # The rule about assertions
//
// Nothing here is a duration. Each claim is about *text* — what the writer would see —
// so a slow machine makes these checks slower and never red. Where a value has to
// reach a settled state (an autosave landing in storage, a preview being redrawn) the
// fence reads until two readings agree, bounded, and says "did not settle" rather than
// failing on a clock.
//
//   node test/rules/interference.mjs            every scenario
//   node test/rules/interference.mjs reload     the checks whose id has it
//   node test/rules/interference.mjs --expected print the entries for expected.mjs

import { openApp } from "../pageserve.mjs";
import { judge } from "./expected.mjs";
import { loadFactor, retries, showPreview } from "./window.mjs";

const FILTER = process.argv[2] ?? "";

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `interference · ${id}`, ok: !!ok, detail });
  if (ok) console.log(`  ✓ interference · ${id}`);
};

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ interference: no app to open: ${app.skip}`);
  process.exit(1);
}
const context = await app.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
await context.addInitScript(() => localStorage.setItem("ksav.onboarded", "1"));
const errors = [];

/**
 * A window of its own, past the welcome, with the editor up.
 *
 * One per scenario, deliberately. A keystroke still in flight when a scenario ends
 * arrived in the next one and changed its document (measured: the character typed
 * just before a reload reappeared in the undo scenario's `before`), and a fence whose
 * scenarios contaminate each other reports the previous scenario's document. Two
 * seconds of page load apiece is the cheap way to keep each claim about its own setup.
 */
async function fresh() {
  const p = await context.newPage();
  p.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
  p.on("dialog", (d) => void d.accept().catch(() => {}));
  await p.goto(app.origin, { waitUntil: "networkidle" });
  await p.waitForFunction(() => !!document.querySelector("[data-pane] .cm-content"), null, { timeout: 30_000 });
  await p.waitForTimeout(700);
  return p;
}

let page = await fresh();

const load = await loadFactor(page);

/**
 * The text of the editor the writer is **in**, falling back to the first one.
 *
 * Not `[data-pane] .cm-content` flat: once a preview is open there are two panes, and
 * the first in document order is not always the one with the caret. Reading the wrong
 * pane is how this fence first reported a document from the scenario before it.
 */
const textOf = (p) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-editor.cm-focused .cm-content") ?? document.querySelector("[data-pane] .cm-content");
    return el?.cmView?.rootView?.view?.state.doc.toString() ?? "";
  });

/** Put `body` in the document with the caret at its end. */
async function put(p, body) {
  await p.evaluate(
    (text) => {
      const el = document.querySelector(".cm-editor.cm-focused .cm-content") ?? document.querySelector("[data-pane] .cm-content");
      const v = el.cmView.rootView.view;
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text }, selection: { anchor: text.length } });
      v.focus();
    },
    body,
  );
  // Longer than CodeMirror's 500 ms input grouping: the *setup* must be its own undo
  // step, or a Ctrl+Z after the operation takes the setup back too and the fence
  // measures a document from two scenarios ago (measured: `before` ending in the
  // previous scenario's character).
  await p.waitForTimeout(620);
}

/**
 * Read `read` until `ok` accepts the value, or the limit runs out — then hand back
 * whatever it last read.
 *
 * **Two equal readings are not a settle for a value that grows.** The first cut of this
 * fence read the text twice in a row and accepted the answer; a typed sentence arrives
 * over more than two polls, so the fence measured a half-inserted word and called it
 * the document (15 of 33 characters, twice, consistently). Polling for the *claim* is
 * what a writer's expectation actually is, and whatever was observed is what a red
 * reports.
 */
async function until(read, ok, limit = 60) {
  let last = await read();
  for (let i = 0; i < limit && !ok(last); i++) {
    await page.waitForTimeout(150 * load);
    last = await read();
  }
  return last;
}

/** Read `read` until two readings agree; bounded, and honest when it does not. */
async function settled(read, limit = 60) {
  let last = await read();
  for (let i = 0; i < limit; i++) {
    await page.waitForTimeout(150 * load);
    const now = await read();
    if (now === last) return now;
    last = now;
  }
  return `${last} (did not settle)`;
}

/** A body long enough that laying it out is work: 24 paragraphs of Hebrew. */
const LONG = Array.from({ length: 24 }, (_, i) => `פסקה ${i + 1}: ${"מילה ".repeat(24)}`).join("\n\n");

// ---- 1. a reload during a compile ---------------------------------------
//
// The character is typed and the page reloaded in the same breath: no settle, no
// waiting for the preview, no waiting for the autosave that a settle would give time
// to run. What survives is what the writer would actually still have.
{
  await put(page, LONG);
  await page.waitForTimeout(200 * load);
  await page.keyboard.type("ץ");
  const typed = await textOf(page);
  record("reload during a compile · the character is in the document before the reload", typed.endsWith("ץ"), JSON.stringify(typed.slice(-12)));

  await page.reload({ waitUntil: "load" });
  const came = await page.waitForFunction(() => !!document.querySelector("[data-pane] .cm-content"), null, { timeout: 30_000 }).then(() => true, () => false);
  record("reload during a compile · the app comes back", came, "no editor in the page after the reload");
  if (!came) {
    record("reload during a compile · the document is not lost", false, "there is no document to read");
  } else {
    await page.waitForTimeout(400 * load);
    const back = await settled(() => textOf(page));
    record(
      "reload during a compile · the document is not lost",
      back.startsWith(LONG.slice(0, 40)) && back.length >= LONG.length,
      `${LONG.length} characters before, ${back.length} after`,
    );
  }
}

// ---- 2. an undo during a compile ----------------------------------------
//
// The preview is open and compiling when the writer presses Ctrl+Z. Two things have
// to be true afterwards: the source goes back, and a layout is produced for the text
// that is now on screen — a preview left showing the text that was just undone is the
// page the writer is about to print from.
{
  page = await fresh();
  await put(page, LONG);
  await showPreview(page, { load });
  await page.waitForTimeout(400 * load);
  const before = await textOf(page);
  const layoutsBefore = await page.evaluate(() => window.__ksavCounters?.().compiles ?? -1);

  // `showPreview` clicks buttons, and a button keeps the focus: the next keystroke
  // went nowhere, the document never held the typing, and the undo took back the
  // fence's *setup* instead of the typing (measured locally: `before` → the stored
  // copy the previous scenario had saved). Put the caret back in the editor, the
  // way scenario 3 does before it types.
  await page.evaluate(() =>
    (document.querySelector(".cm-editor.cm-focused .cm-content") ?? document.querySelector("[data-pane] .cm-content")).cmView.rootView.view.focus(),
  );
  const TYPED = "שורה שנוספה ואחר כך בוטלה";
  await page.keyboard.type(TYPED);
  // Wait for the typing to land before the undo, so what the undo is measured
  // against is the typing and not a keystroke still on its way.
  await until(() => textOf(page), (t) => String(t).includes(TYPED));
  await page.waitForTimeout(120);
  await page.keyboard.press("Control+z");
  const after = await until(() => textOf(page), (t) => t === before);
  record("undo during a compile · the source goes back exactly", after === before, `${JSON.stringify(before.slice(-16))} → ${JSON.stringify(String(after).slice(-16))}`);

  // Poll for the claim, not for two equal readings. The layout is scheduled on a
  // 250 ms debounce, so two readings taken 150 ms apart can agree on the old
  // count simply because the timer has not fired yet (measured on run 52081436080:
  // "3 layouts before the typing, 3 after the undo settled"). What the writer's
  // expectation is, is that a layout is asked for after the undo; `until` waits
  // for it and reports whatever was last seen when it never comes.
  const layoutsAfter = await until(
    () => page.evaluate(() => window.__ksavCounters?.().compiles ?? -1),
    (n) => Number(n) > layoutsBefore,
  );
  record(
    "undo during a compile · a layout is produced for the text left on screen",
    layoutsBefore >= 0 && Number(layoutsAfter) > layoutsBefore,
    `${layoutsBefore} layouts before the typing, ${layoutsAfter} after the undo`,
  );
}

// ---- 3. a second window on the same sefer -------------------------------
//
// The writer opens the sefer again while the first window is still open. What has to
// be true is that the *edit* is not lost: a window opened afterwards shows it.
{
  page = await fresh();
  await put(page, "שורה ראשונה של המסמך הזה\n");
  await settled(() => textOf(page));
  await page.evaluate(() => (document.querySelector(".cm-editor.cm-focused .cm-content") ?? document.querySelector("[data-pane] .cm-content")).cmView.rootView.view.focus());
  // `insertText` rather than `type`: one event, so a lost keystroke cannot be mistaken
  // for a lost document.
  const ADDED = "ועוד מילים שנכתבו בחלון הראשון";
  await page.keyboard.insertText(ADDED);
  const first = await until(() => textOf(page), (t) => String(t).includes(ADDED));
  record("a second window · the edit lands in the first window", String(first).includes("החלון הראשון"), JSON.stringify(String(first).slice(0, 40)));
  if (!String(first).includes("החלון הראשון")) {
    record("a second window · a window opened afterwards shows the edit", false, "the edit never landed, so there is nothing to hand over");
  } else {
    // Give the autosave its own chance to reach storage, then open a *new* page — a
    // second tab reads what is stored, not what the first tab remembers.
    await page.waitForTimeout(1500 * load);
    const second = await context.newPage();
    second.on("pageerror", (e) => errors.push(`second: ${String(e.message ?? e).split("\n")[0]}`));
    await second.goto(app.origin, { waitUntil: "networkidle" });
    await second.waitForTimeout(700 * load);
    const other = await settled(() => textOf(second));
    record(
      "a second window · a window opened afterwards shows the edit",
      String(other).includes("החלון הראשון"),
      JSON.stringify(String(other).slice(0, 40)),
    );
    await second.close();
  }
}

record("no errors on the page", errors.length === 0, errors.slice(0, 3).join(" | "));
record("no click in this run needed a second try", retries() === 0, `${retries()} retries`);
record("the machine's load was measured", load >= 1, `load factor ${load.toFixed(2)}`);

const red = judge("interference", results, { complete: !FILTER });
await context.close();
await app.close();
process.exit(red ? 1 : 0);
