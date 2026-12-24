// Large real documents, driven as a writer drives them.
//
//   node test/rules/uat-uatbig.mjs
//
// The document is built from the corpus: `avodah-zarah-mishnayos.org` imported
// through File ▸ Import from Org (the app's own conversion, so this is the
// document a writer actually gets), then repeated until it has hundreds of
// notes. Against it the checks here ask what the machine does when the document
// is large:
//
//   - a screen of note chips asks the engine for each note's words once, and a
//     settled screen stops asking — the words cache used to hold fewer chips
//     than one screen and ask for the oldest again on every redraw, a hundred
//     requests a second for ever, and a browser out of connections;
//   - a burst of keystrokes does not ask the engine's structure services once
//     per keystroke — the context strip drew itself synchronously on every
//     change, and each of its questions sent the whole document to the engine;
//   - fast typing before the engine answers lands every character, in order,
//     in the body and in the notes box.
//
// Run with the engine behind `KSAV_DEV_URL`:
//
//   KSAV_CHROMIUM=/etc/profiles/per-user/shaul/bin/google-chrome \
//   KSAV_DEV_URL=http://127.0.0.1:7911 node test/rules/uat-uatbig.mjs

import path from "node:path";
import { chromium } from "playwright-core";
import { fileMenu, importFile, openWindow } from "./window.mjs";
import { dirOf } from "../../tools/paths.mjs";

const HERE = dirOf(import.meta.url);
const CORPUS = path.join(HERE, "corpus");
const SOURCE = path.join(CORPUS, "avodah-zarah-mishnayos.org");

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `uatbig · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} uatbig · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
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

/**
 * Count every request the page makes, by path, in `window.__reqs`.
 *
 * A rule about how often the view asks the engine needs the asking counted, not
 * inferred from a timing that moves with the machine's load.
 */
const COUNT_REQUESTS = () => {
  window.__reqs = {};
  window.__asked = { words: [] };
  const real = window.fetch;
  window.fetch = function (url, opts) {
    const key = String(url).split("?")[0].replace(/^https?:\/\/[^/]+/, "");
    window.__reqs[key] = (window.__reqs[key] ?? 0) + 1;
    if (key === "/words") window.__asked.words.push(String(opts?.body ?? ""));
    return real.apply(this, arguments);
  };
};

const requests = (page) => page.evaluate(() => ({ ...window.__reqs }));
const resetRequests = (page) => page.evaluate(() => (window.__reqs = {}));

/** The app as the built bundle at KSAV_DEV_URL, or the local dist when it is not set. */
async function testApp() {
  const dev = (process.env.KSAV_DEV_URL ?? "").trim();
  if (!dev) {
    const { openApp } = await import("../pageserve.mjs");
    const app = await openApp({ wait: 1500 });
    if (app.skip) return app;
    return { browser: app.browser, origin: app.origin, close: () => app.close() };
  }
  const b = await chromium.launch({
    executablePath: process.env.KSAV_CHROMIUM,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  return { browser: b, origin: dev, close: () => b.close().catch(() => {}) };
}

/**
 * The corpus document as the app imports it, repeated `repeats` times.
 *
 * Imported once, the way a writer imports it, and read back out of the view —
 * so the notes are the notes the conversion made, not a hand-written stand-in.
 */
async function corpusDocument(app, repeats) {
  const win = await openWindow(app, { width: 1440, height: 900 });
  try {
    const landed = await importFile(win.page, SOURCE, "importOrg");
    if (landed) throw new Error(`importOrg: ${landed}`);
    await win.page.waitForFunction(
      () => {
        const v = [...document.querySelectorAll(".cm-content")].map((c) => c.cmView?.rootView?.view).find(Boolean);
        return (v?.state.doc.length ?? 0) > 1000;
      },
      null,
      { timeout: 30_000 },
    );
    const one = await win.page.evaluate(() => {
      const v = [...document.querySelectorAll(".cm-content")].map((c) => c.cmView?.rootView?.view).find(Boolean);
      return v.state.doc.toString();
    });
    return Array.from({ length: repeats }, () => one).join("\n\n");
  } finally {
    await win.close();
  }
}

/** Open a document as a new user does, then reload into its derived layout. */
async function openDerived(app, name, text, sentinel, { init = [], settle = 800 } = {}) {
  const win = await openWindow(app, { width: 1440, height: 900, init: [PICK_FILE, ...init] });
  const { page } = win;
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
    { timeout: 60_000 },
  );
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
    delete s.tabs;
    delete s.panes;
    localStorage.setItem("ksav.settings", JSON.stringify(s));
  });
  await page.reload({ waitUntil: "load" });
  await page.locator(".cm-content").first().waitFor();
  await page.waitForFunction(() => document.querySelector("[data-pane] .cm-content")?.cmView, null, { timeout: 60_000 });
  await page.waitForFunction(() => document.querySelectorAll("[data-pane] .notes-box-head").length > 0, null, {
    timeout: 20_000,
  }).catch(() => {});
  await page.waitForTimeout(settle);
  return win;
}

/** The body view's document text. */
const bodyDoc = (page) =>
  page.evaluate(() => {
    const pane = [...document.querySelectorAll("[data-pane]")].find(
      (p) => !p.querySelector(".notes-box-head") && !p.querySelector(".cm-notes-list"),
    );
    return pane?.querySelector(".cm-content")?.cmView?.rootView?.view?.state.doc.toString() ?? "";
  });

/** Put the caret in the body box at `pos` and focus it. */
async function caretInBody(page, pos) {
  await page.evaluate((pos) => {
    const pane = [...document.querySelectorAll("[data-pane]")].find(
      (p) => !p.querySelector(".notes-box-head") && !p.querySelector(".cm-notes-list"),
    );
    const view = pane?.querySelector(".cm-content")?.cmView?.rootView?.view;
    if (!view) return;
    view.focus();
    view.dispatch({ selection: { anchor: Math.min(pos, view.state.doc.length) } });
  }, pos);
  await page.waitForTimeout(50);
}

const app = await testApp();
if (app.skip) {
  console.log(`✗ uatbig: no app to open: ${app.skip}`);
  process.exit(1);
}

try {
  // ---- the document the writer has, built from the corpus
  const big = await corpusDocument(app, 2);
  const noteCount = (big.match(/#הערה\[/g) || []).length;
  record(
    "a large document from the corpus, with hundreds of notes",
    big.length > 80_000 && noteCount > 300,
    `${big.length} chars, ${noteCount} notes`,
  );

  // ---- a settled screen of note chips stops asking for words
  {
    const win = await openDerived(app, "uatbig-words.ksav", big, "לִפְנֵי", { init: [COUNT_REQUESTS] });
    const { page, errors, close } = win;
    try {
      // Let the screen settle: the chips draw, the answers land, and a cache
      // that can hold a screen stops asking. A cache smaller than the screen
      // asks again on every redraw, for ever. So the check waits for three
      // quiet seconds: a storm never finds one.
      let quiet = 0;
      let last = 0;
      for (let waited = 0; waited < 45_000 && quiet < 2; waited += 500) {
        await page.waitForTimeout(500);
        const now = await page.evaluate(() => window.__asked.words.length);
        quiet = now === last ? quiet + 1 : 0;
        last = now;
      }
      const wordAsks = await page.evaluate(() => window.__asked.words.length);
      record(
        "words: a settled screen with hundreds of notes stops asking the engine",
        quiet >= 2,
        `still asking: ${wordAsks} /words requests, no quiet second in 45 s`,
      );
      record(
        "words: each note is asked for its words once, not once per redraw",
        wordAsks <= noteCount * 2 + 20,
        `${wordAsks} asks for ${noteCount} notes`,
      );
      // A redraw of the same screen (a caret move into the body, then a
      // keystroke and its undo) must not become a second round of asks.
      await caretInBody(page, 500);
      await page.keyboard.insertText("א");
      await page.waitForTimeout(300);
      await page.keyboard.press("Control+z");
      await page.waitForTimeout(1500);
      await resetRequests(page);
      await page.waitForTimeout(2500);
      const again = (await requests(page))["/words"] ?? 0;
      record(
        "words: an edit and its undo do not ask for the same notes again",
        again <= 3,
        `${again} /words requests after an edit`,
      );
      record(
        "words: no chip storm error in the console",
        errors.length === 0,
        errors.slice(0, 3).join(" | "),
      );
    } finally {
      await close();
    }
  }

  // ---- a burst of keystrokes does not ask the structure services per key
  {
    const win = await openDerived(app, "uatbig-type.ksav", big, "לִפְנֵי", { init: [COUNT_REQUESTS] });
    const { page, errors, close } = win;
    try {
      await page.waitForTimeout(4000);
      await caretInBody(page, 1200);
      await page.waitForTimeout(600);
      await resetRequests(page);
      const before = await bodyDoc(page);
      const typed = "אבגדהו";
      await page.keyboard.type(typed, { delay: 0 });
      await page.waitForTimeout(200);
      const asked = await requests(page);
      const whole =
        (asked["/structure"] ?? 0) + (asked["/insertedit"] ?? 0) + (asked["/headingedit"] ?? 0);
      record(
        "typing: a burst of six keystrokes does not send the structure questions per key",
        whole <= 8,
        `structure=${asked["/structure"] ?? 0} insertedit=${asked["/insertedit"] ?? 0} headingedit=${asked["/headingedit"] ?? 0}`,
      );
      const after = await bodyDoc(page);
      record(
        "typing: every character of the burst lands, in order",
        after.includes(typed) && after.length === before.length + typed.length,
        `${after.length - before.length} chars added; ${JSON.stringify(after.slice(after.indexOf(typed), after.indexOf(typed) + 8))}`,
      );
      record("typing: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- the notes box of a large document takes typing and undo
  {
    const win = await openDerived(app, "uatbig-notes.ksav", big, "לִפְנֵי");
    const { page, errors, close } = win;
    try {
      await page.waitForTimeout(3000);
      const before = await bodyDoc(page);
      // Type in the notes box, at the start of the first note body it shows.
      await page.evaluate(() => {
        const pane = [...document.querySelectorAll("[data-pane]")].find(
          (p) => !!p.querySelector(".notes-box-head") || !!p.querySelector(".cm-notes-list"),
        );
        const view = pane?.querySelector(".cm-content")?.cmView?.rootView?.view;
        if (!view) return;
        view.focus();
        const at = view.state.doc.toString().indexOf("פרק א:");
        view.dispatch({ selection: { anchor: at >= 0 ? at : 0 } });
      });
      await page.keyboard.insertText("סימן");
      await page.waitForTimeout(600);
      const typed = await bodyDoc(page);
      record(
        "notes box: typing in a note of a large document reaches the document",
        typed.includes("סימן") && typed !== before,
        typed.slice(0, 80),
      );
      await page.keyboard.press("Control+z");
      await page.waitForTimeout(600);
      const undone = await bodyDoc(page);
      record(
        "notes box: undo takes it back out",
        undone === before,
        `${undone.length} vs ${before.length}`,
      );
      record("notes box: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }
} finally {
  await app.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exitCode = 1;
