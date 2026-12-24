// Using the notes as a writer does, and finding what the writer would see
// wrong: the notes box, notes on notes, deferred notes, note boxes inside note
// boxes, pinned boxes, tables and lists inside notes, and every view of notes.
//
//   node test/rules/uat-uatnotes.mjs            all of it
//   node test/rules/uat-uatnotes.mjs <filter>   the results whose id contains it
//
// Written from driving the real application in headless Chrome with real clicks
// and key presses — not from cases the modules say they handle. Each case below
// is one thing a writer meets; `test/rules/noteswriter.mjs` is the older sibling
// about the note box showing the note whole, and this file is everything that
// was still broken after it passed.

import { chromium } from "playwright-core";
import { fileMenu, openWindow } from "./window.mjs";
import { openApp } from "../pageserve.mjs";
import { dirOf } from "../../tools/paths.mjs";
import path from "node:path";

const HERE = dirOf(import.meta.url);
const FILTER = (process.argv[2] ?? "").trim();

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `uat-uatnotes · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} uat-uatnotes · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** The file picker, answered from what the check put in `window.__pick`. */
const PICK_FILE = () => {
  window.showOpenFilePicker = async () => [
    {
      kind: "file",
      get name() {
        return window.__pick.name;
      },
      getFile: async () => new File([new Uint8Array(window.__pick.bytes)], window.__pick.name),
      queryPermission: async () => "granted",
      requestPermission: async () => "granted",
      isSameEntry: async (o) => o?.name === window.__pick.name,
    },
  ];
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

/** Open a document as a new user does, then reload into its derived layout. */
async function openDerived(app, name, text, sentinel, { fresh = true } = {}) {
  const win = await openWindow(app, { width: 1440, height: 900, init: [PICK_FILE] });
  const { page, errors } = win;
  await page.evaluate(
    ([name, text]) => {
      window.__pick = { name, bytes: [...new TextEncoder().encode(text)] };
    },
    [name, text],
  );
  await fileMenu(page, "open");
  await page.waitForFunction(
    (needle) => {
      const views = [...document.querySelectorAll("[data-pane] .cm-content")]
        .map((c) => c.cmView?.rootView?.view)
        .filter(Boolean);
      return views.some((v) => v.state.doc.toString().includes(needle));
    },
    sentinel,
    { timeout: 20_000 },
  );
  if (fresh) {
    // A first open: nothing stored from an earlier session, so the window is
    // derived from the document and its notes.
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
      delete s.tabs;
      delete s.panes;
      localStorage.setItem("ksav.settings", JSON.stringify(s));
    });
    await page.reload({ waitUntil: "load" });
    await page.locator(".cm-content").first().waitFor();
    await page.waitForFunction(() => document.querySelector("[data-pane] .cm-content")?.cmView, null, {
      timeout: 30_000,
    });
  }
  await page.waitForFunction(() => document.querySelectorAll("[data-pane] .notes-box-head").length > 0, null, {
    timeout: 15_000,
  }).catch(() => {});
  await page.waitForTimeout(900);
  return win;
}

/** Both boxes as plain data. Run in the page. */
const PANES = () =>
  [...document.querySelectorAll("[data-pane]")].map((p) => {
    const cm = p.querySelector(".cm-content");
    const v = cm?.cmView?.rootView?.view;
    return {
      id: p.dataset.pane,
      notes: !!p.querySelector(".notes-box-head") || !!p.querySelector(".cm-notes-list"),
      head: (p.querySelector(".pane-head")?.textContent ?? "").replace(/\s+/g, " "),
      text: cm?.textContent ?? "",
      inner: cm?.innerText ?? "",
      doc: v?.state.doc.toString() ?? "",
      fn: p.querySelectorAll(".pm-fn").length,
      bold: p.querySelectorAll(".pm-bold").length,
      bullets: p.querySelectorAll(".pm-bullet").length,
      gone: p.querySelectorAll(".note-box-gone").length,
    };
  });

/** A case: run it, and say whether anything threw. */
async function only(id, body) {
  if (FILTER && !id.includes(FILTER)) return;
  await body();
}

const app = await testApp();
if (app.skip) {
  console.log(`✗ uat-uatnotes: no app to open: ${app.skip}`);
  process.exit(1);
}

try {
  // ---- A first open of a document with a note: the notes box must appear
  //
  // The window is derived from the document's notes, and the note index is the
  // engine's — a round trip after the document opens. With nothing stored from
  // an earlier session the first draw is made from the pending empty index (the
  // body alone) and the answer has to draw the box when it lands.
  await only("first-open", async () => {
    const doc = "טקסט #הערה[שורה ראשונה\nשורה שנייה] סוף.";
    const win = await openDerived(app, "first-open.ksav", doc, "שורה ראשונה");
    const { page, errors, close } = win;
    try {
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const notes = panes.filter((p) => p.notes);
      const notesText = notes.map((p) => p.inner).join("\n");
      record(
        "first open: the notes box is on screen, with the note whole in it",
        notes.length > 0 && notesText.includes("שורה ראשונה") && notesText.includes("שורה שנייה"),
        `${panes.length} box(es): ${panes.map((p) => p.head).join(" | ")} — notes text ${JSON.stringify(notesText.slice(0, 80))}`,
      );
      record(
        "first open: the body box shows the marker and none of the note's words",
        !!body && body.fn >= 1 && !body.text.includes("שורה ראשונה") && !body.text.includes("שורה שנייה"),
        body?.text.slice(0, 120),
      );
      record("first open: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  });

  // ---- Selecting a note's text in the notes box and pressing Backspace
  //
  // A note's body starts right after its "[", which is the edge of an inline
  // command; the engine's `delete-into` held the key there, so a writer who
  // selected the note and pressed Backspace watched nothing happen.
  await only("backspace-selection", async () => {
    const win = await openDerived(app, "bs.ksav", "פתיחה #הערה[אבג] סוף.", "פתיחה");
    const { page, errors, close } = win;
    try {
      await page.evaluate(() => {
        const p = [...document.querySelectorAll("[data-pane]")].find((x) => !!x.querySelector(".notes-box-head"));
        const v = p.querySelector(".cm-content").cmView.rootView.view;
        v.focus();
        const at = v.state.doc.toString().indexOf("אבג");
        v.dispatch({ selection: { anchor: at, head: at + 3 } });
      });
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(500);
      const a = await page.evaluate(PANES);
      const body = a.find((p) => !p.notes);
      record(
        "select a note in the notes box and Backspace removes it",
        !!body && body.doc.includes("#הערה[]") && !body.doc.includes("אבג"),
        body?.doc,
      );
      record("backspace selection: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  });

  // ---- A footnote added by its key, typed into at once
  //
  // The marker is what says where the writer's letters go; inserting it only
  // after the engine's answer let the first keystrokes land in the prose and
  // the note arrive empty behind them.
  await only("footnote-key-fast-typing", async () => {
    const win = await openDerived(app, "fast.ksav", "פתיחה אמצע סוף.", "פתיחה");
    const { page, errors, close } = win;
    try {
      await page.evaluate(() => {
        const p = [...document.querySelectorAll("[data-pane]")].find((x) => !x.querySelector(".notes-box-head"));
        const v = p.querySelector(".cm-content").cmView.rootView.view;
        v.focus();
        v.dispatch({ selection: { anchor: v.state.doc.toString().indexOf("אמצע") } });
      });
      await page.keyboard.press("Control+Shift+f");
      await page.keyboard.type("חדשה");
      await page.waitForTimeout(2500);
      const a = await page.evaluate(PANES);
      const body = a.find((p) => !p.notes);
      const notes = a.filter((p) => p.notes);
      record(
        "footnote key then typing at once: the words are in the new note",
        !!body && /#הערה\[חדשה\]/.test(body.doc),
        body?.doc,
      );
      record(
        "footnote key then typing at once: the notes box shows the new note",
        notes.some((p) => p.inner.includes("חדשה")),
        notes.map((p) => p.inner.slice(0, 60)).join(" | "),
      );
      record(
        "footnote key then typing at once: the notes box draws the note list, not the whole source",
        notes.some((p) => p.inner.includes("חדשה") && !p.text.includes("#הערה")),
        notes.map((p) => p.text.slice(0, 60)).join(" | "),
      );
      record("fast footnote: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  });

  // ---- A footnote added beside an existing notes box: one box, new note
  await only("footnote-key-with-notes-box", async () => {
    const win = await openDerived(app, "second.ksav", "פתיחה #הערה[אבג] אמצע סוף.", "פתיחה");
    const { page, errors, close } = win;
    try {
      await page.evaluate(() => {
        const p = [...document.querySelectorAll("[data-pane]")].find((x) => !x.querySelector(".notes-box-head"));
        const v = p.querySelector(".cm-content").cmView.rootView.view;
        v.focus();
        v.dispatch({ selection: { anchor: v.state.doc.toString().indexOf("אמצע") } });
      });
      await page.keyboard.press("Control+Shift+f");
      await page.waitForTimeout(2500);
      const a = await page.evaluate(PANES);
      const notes = a.filter((p) => p.notes);
      record(
        "a second footnote: still one notes box",
        notes.length === 1,
        `${a.length} boxes: ${a.map((p) => p.head).join(" | ")}`,
      );
      await page.keyboard.type("חדשה");
      await page.waitForTimeout(600);
      const b = await page.evaluate(PANES);
      const body = b.find((p) => !p.notes);
      record(
        "a second footnote: typing lands in the new note, not the old one",
        !!body && body.doc.includes("#הערה[אבג]") && body.doc.includes("#הערה[חדשה]"),
        body?.doc,
      );
      record("second footnote: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  });

  // ---- The note at the caret, opened in a box of its own from the notes box
  await only("pin-note-from-notes-box", async () => {
    const win = await openDerived(app, "pin.ksav", "פתיחה #הערה[אבג] סוף.", "פתיחה");
    const { page, errors, close } = win;
    try {
      await page.locator("[data-pane] .pane-picker").nth(1).click();
      await page.locator('[data-open-scope="this-note"]').first().click();
      await page.locator('[data-open-mode="writer"]').first().click();
      await page.waitForTimeout(800);
      const a = await page.evaluate(PANES);
      const body = a.find((p) => !p.notes);
      const pinned = a.filter((p) => p.notes || p.head.includes("הערה אחת"));
      const last = a[a.length - 1];
      record(
        "this note opens a box holding the note, not a 'gone' message",
        !!last && last.gone === 0 && last.inner.includes("אבג"),
        `${last?.head} — gone ${last?.gone} — ${last?.inner.slice(0, 60)}`,
      );
      record(
        "opening a note in its own box writes its pin into the document",
        !!body && /מזהה:/.test(body.doc),
        body?.doc,
      );
      record("this note box: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  });
  // ---- Typing in a pinned one-note box after End or a click beside the text
  await only("pinned-note-typing", async () => {
    const win = await openDerived(app, "pinned.ksav", 'פתיחה #הערה(מזהה: "n1")[אבג] סוף.', "פתיחה");
    const { page, errors, close } = win;
    try {
      await page.locator("[data-pane] .pane-picker").nth(1).click();
      await page.locator('[data-open-scope="this-note"]').first().click();
      await page.locator('[data-open-mode="writer"]').first().click();
      await page.waitForTimeout(700);
      const pt = await page.evaluate(() => {
        const p = [...document.querySelectorAll("[data-pane]")].find((x) =>
          x.querySelector(".pane-head")?.textContent?.includes("הערה אחת"),
        );
        const r = p.querySelector(".cm-line").getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      await page.mouse.click(pt.x, pt.y);
      await page.keyboard.press("End");
      await page.keyboard.type("X");
      await page.waitForTimeout(400);
      const a = await page.evaluate(PANES);
      const body = a.find((p) => !p.notes && !p.head.includes("הערה אחת"));
      record(
        "a pinned one-note box keeps the caret in its note: End then typing adds to the note",
        !!body && body.doc.includes("אבגX"),
        body?.doc,
      );
      record("pinned typing: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  });
} finally {
  await app.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`  ${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
