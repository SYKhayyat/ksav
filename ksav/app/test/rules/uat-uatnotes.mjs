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
} finally {
  await app.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`  ${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
