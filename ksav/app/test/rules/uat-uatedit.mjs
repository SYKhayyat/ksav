// Everyday writing in the writer view, driven the way a person drives it:
// typing, inserting a list or a table, pressing Enter, folding.
//
//   node test/rules/uat-uatedit.mjs
//
// The owner's report was a footnote bug found "within a second" of using the
// app, and the tests that existed only tried cases somebody had thought of.
// These checks are the same kind of second: what a writer sees right after a
// control is pressed, before an engine round trip has settled.
//
//   - a table inserted with Ctrl+Shift+T can be typed into, and clicking a
//     rendered table puts the caret inside it rather than on top of the widget;
//   - a list typed in immediately after Ctrl+Shift+8 keeps Enter meaning "next
//     item" instead of falling through to a raw line break inside the item;
//   - a folded heading does not say its own title twice on the folded line.

import { chromium } from "playwright-core";
import { openApp } from "../pageserve.mjs";

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `uat-uatedit · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} uat-uatedit · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** The app to drive: the built bundle, or a dev server when one is named. */
async function testApp() {
  const dev = (process.env.KSAV_DEV_URL ?? "").trim();
  if (!dev) return openApp({ wait: 1500 });
  const b = await chromium.launch({
    executablePath: process.env.KSAV_CHROMIUM,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  return { browser: b, origin: dev, close: () => b.close().catch(() => {}) };
}

async function freshWindow(app) {
  const context = await app.browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => localStorage.setItem("ksav.onboarded", "1"));
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
  await page.goto(app.origin, { waitUntil: "networkidle" });
  await page.waitForTimeout(1000);
  // The template an empty window opens with is replaced, as a writer writing a
  // new page does: select the sheet and type over it.
  await page.click(".cm-content");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(200);
  return { context, page, errors, close: () => context.close().catch(() => {}) };
}

const docOf = (page) =>
  page.evaluate(() => {
    const cm = document.querySelector("[data-pane] .cm-content");
    return cm?.cmView?.rootView?.view?.state.doc.toString() ?? "";
  });

const stateOf = (page) =>
  page.evaluate(() => {
    const cm = document.querySelector("[data-pane] .cm-content");
    const v = cm?.cmView?.rootView?.view;
    return {
      doc: v?.state.doc.toString() ?? "",
      head: v?.state.selection.main.head ?? -1,
      text: cm?.innerText ?? "",
      html: cm?.innerHTML ?? "",
      tables: cm?.querySelectorAll(".pm-table-wrap").length ?? 0,
      folds: [...(cm?.querySelectorAll(".cm-foldPlaceholder") ?? [])].map((e) => e.textContent ?? ""),
      lines: [...(cm?.querySelectorAll(".cm-line") ?? [])].map((l) => l.innerText),
    };
  });

const app = await testApp();
if (app.skip) {
  console.log(`✗ uat-uatedit: no app to open: ${app.skip}`);
  process.exit(1);
}

try {
  // ---- a freshly inserted table is editable, and clicking a rendered table
  //      opens it for editing rather than leaving the widget in the way
  {
    const { page, errors, close } = await freshWindow(app);
    try {
      await page.click(".cm-content");
      await page.keyboard.press("Control+Shift+t");
      await page.waitForFunction(
        () =>
          document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc
            .toString()
            .includes("טבלה"),
        null,
        { timeout: 10_000 },
      );
      await page.waitForTimeout(500);
      const before = await stateOf(page);
      // Type into the cell the caret was left in, as the writer does next.
      await page.keyboard.insertText("תא ראשון");
      await page.waitForTimeout(400);
      const after = await stateOf(page);
      record(
        "a table inserted by Ctrl+Shift+T is revealed so the caret's cell can be typed into",
        before.tables === 0 && after.doc.includes("תא ראשון"),
        `tables=${before.tables} doc=${after.doc.replace(/\n/g, "\\n").slice(0, 120)}`,
      );

      // Tab is how every table is filled: the next cell's text must land in the
      // next cell, not run into this one while the registry answers.
      await page.keyboard.press("Tab");
      await page.keyboard.insertText("תא שני");
      await page.waitForTimeout(400);
      const tabbed = await stateOf(page);
      record(
        "Tab in a table moves to the next cell at once, and typing fills that cell",
        tabbed.doc.includes("כותרת_תא[תא ראשון]") && tabbed.doc.includes("כותרת_תא[תא שני]"),
        tabbed.doc.replace(/\n/g, "\\n").slice(0, 180),
      );

      // Take the caret out and back by clicking the drawn table: "click to edit".
      await page.keyboard.press("Control+End");
      await page.waitForTimeout(300);
      const drawn = await stateOf(page);
      const cell = await page.evaluate(() => {
        const td = document.querySelector(".pm-table-wrap td, .pm-table-wrap th");
        if (!td) return null;
        const r = td.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      if (cell) await page.mouse.click(cell.x, cell.y);
      await page.waitForTimeout(400);
      const clicked = await stateOf(page);
      record(
        "clicking a rendered table opens it for editing (no widget hides the cell)",
        drawn.tables > 0 && clicked.tables === 0 && clicked.head > 0,
        `drawn=${drawn.tables} clicked=${clicked.tables} head=${clicked.head}`,
      );
      // The opened table accepts the next word.
      await page.keyboard.insertText("נוסף בטבלה");
      await page.waitForTimeout(400);
      const typed = await stateOf(page);
      record("the opened table takes the typed word", typed.doc.includes("נוסף בטבלה"), typed.doc.slice(0, 140));
      record("table checks: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- fast typing in a fresh list: Enter is "next item" even before the
  //      engine's list answer has landed
  {
    const { page, errors, close } = await freshWindow(app);
    try {
      await page.click(".cm-content");
      await page.keyboard.press("Control+Shift+8");
      await page.waitForFunction(
        () =>
          document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc
            .toString()
            .includes("רשימה"),
        null,
        { timeout: 10_000 },
      );
      // No settled wait: the writer is already typing the first item.
      await page.keyboard.insertText("פריט אלף");
      await page.keyboard.press("Enter");
      await page.keyboard.insertText("פריט בית");
      await page.waitForFunction(
        () =>
          document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc
            .toString()
            .includes("פריט[פריט בית]"),
        null,
        { timeout: 6_000 },
      ).catch(() => {});
      const s = await stateOf(page);
      const two =
        s.doc.includes("פריט[פריט אלף]") &&
        s.doc.includes("פריט[פריט בית]") &&
        !/פריט\[[^\]]*\n/.test(s.doc);
      record(
        "fast typing in a new list: Enter makes the next item, not a line break inside this one",
        two,
        s.doc.replace(/\n/g, "\\n").slice(0, 220),
      );
      // A whole short list typed at speed: every item keeps its own words.
      await page.click(".cm-content");
      await page.keyboard.press("Control+a");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Control+Shift+8");
      await page.waitForFunction(
        () =>
          document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc
            .toString()
            .includes("רשימה"),
        null,
        { timeout: 10_000 },
      );
      await page.keyboard.insertText("אחד");
      await page.keyboard.press("Enter");
      await page.keyboard.insertText("שתיים");
      await page.keyboard.press("Enter");
      await page.keyboard.insertText("שלוש");
      await page.waitForFunction(
        () =>
          document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc
            .toString()
            .includes("פריט[שלוש]"),
        null,
        { timeout: 6_000 },
      ).catch(() => {});
      const many = await docOf(page);
      record(
        "typing three list items at speed gives three items, each with its own word",
        ["פריט[אחד]", "פריט[שתיים]", "פריט[שלוש]"].every((s) => many.includes(s)),
        many.replace(/\n/g, "\\n").slice(0, 220),
      );
      record("list checks: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- pressing a command and typing straight away does not lose the command
  {
    const { page, errors, close } = await freshWindow(app);
    try {
      await page.click(".cm-content");
      await page.keyboard.press("Control+Shift+8");
      await page.keyboard.insertText("פריט");
      await page.waitForFunction(
        () =>
          document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc
            .toString()
            .includes("פריט[פריט]"),
        null,
        { timeout: 8_000 },
      ).catch(() => {});
      const list = await docOf(page);
      record(
        "a list command pressed just before typing still makes the list holding what was typed",
        list.includes("#רשימה(") && list.includes("פריט[פריט]"),
        list.replace(/\n/g, "\\n").slice(0, 180),
      );

      await page.click(".cm-content");
      await page.keyboard.press("Control+a");
      await page.keyboard.press("Backspace");
      await page.keyboard.insertText("מילה");
      await page.waitForTimeout(400);
      await page.keyboard.press("Control+a");
      await page.keyboard.press("Control+b");
      await page.keyboard.insertText("אחרי");
      await page.waitForFunction(
        () =>
          document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc
            .toString()
            .includes("#הדגשה["),
        null,
        { timeout: 8_000 },
      ).catch(() => {});
      const bold = await docOf(page);
      record(
        "bold pressed on a selection and typed over still bolds the replacement",
        bold.includes("#הדגשה[אחרי]"),
        bold.replace(/\n/g, "\\n").slice(0, 180),
      );
      record("fast command checks: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- a folded heading does not repeat its title in the collapsed chip
  {
    const { page, errors, close } = await freshWindow(app);
    try {
      await page.click(".cm-content");
      await page.keyboard.insertText("#כותרת1[פרק א]\nשורה ראשונה\nשורה שנייה\n#כותרת1[פרק ב]\nעוד שורה");
      await page.waitForTimeout(900);
      await page.evaluate(() => {
        const v = document.querySelector("[data-pane] .cm-content").cmView.rootView.view;
        v.dispatch({ selection: { anchor: 1 } });
        v.focus();
      });
      await page.keyboard.press("Control+Alt+1");
      await page.waitForTimeout(500);
      const s = await stateOf(page);
      const first = s.lines[0] ?? "";
      const count = (first.match(/פרק א/g) ?? []).length;
      record(
        "a folded heading shows its title once (its own line already shows it)",
        s.folds.length > 0 && count === 1,
        `line=${JSON.stringify(first)} folds=${JSON.stringify(s.folds)}`,
      );
      record("fold checks: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }
} finally {
  await app.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`  ${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
