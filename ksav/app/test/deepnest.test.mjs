// A note added inside a nested note's box must use that level's existing box,
// not open a duplicate box beside the window.
//
// The derived window gives each nesting level its own box (#484). Boxes below
// level 2 are caret-anchored (`under: "caret"`), so the lookup that finds the
// box for a new note has to recognise them by the box the note was written
// from. Before that, pressing the note key inside a level-3 note opened a new
// absolute-depth box every time, leaving the tree with two boxes for one level.

import { check, ok } from "./harness.mjs";
import { openApp } from "./pageserve.mjs";
import { fileMenu } from "./rules/window.mjs";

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

const DOC = "פתיחה #הערה[רמה1 #הערה[רמה2 #הערה[רמה3 #הערה[רמה4]]]] סוף.\n";

export async function run() {
  const app = await openApp({ wait: 1500, engine: true });
  if (app.skip) {
    ok(
      "deepnest: a built application and an engine are needed — the skip names what was absent",
      /no dist\/|chrom|browser|engine/i.test(app.skip),
      app.skip,
    );
    return;
  }
  const { page, close } = app;
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message)));
  try {
    await page.evaluate(PICK_FILE);
    await page.evaluate(
      ([name, text]) => {
        window.__pick = { name, bytes: [...new TextEncoder().encode(text)] };
      },
      ["deepnest.ksav", DOC],
    );
    await fileMenu(page, "open");
    await page.waitForFunction(
      (needle) =>
        [...document.querySelectorAll("[data-pane] .cm-content")]
          .map((c) => c.cmView?.rootView?.view)
          .filter(Boolean)
          .some((v) => v.state.doc.toString().includes(needle)),
      "רמה1",
      { timeout: 20_000 },
    );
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
    await page.waitForFunction(() => document.querySelectorAll("[data-pane] .cm-notes-list").length >= 4, null, {
      timeout: 15_000,
    });
    await page.waitForTimeout(800);

    const boxes = () =>
      page.evaluate(() =>
        [...document.querySelectorAll("[data-pane]")]
          .filter((p) => p.querySelector(".cm-notes-list"))
          .map((p) => (p.querySelector(".cm-content")?.innerText ?? "").slice(0, 40)),
      );
    const before = await boxes();
    check("deepnest: the derived window opens one box per nesting level", before.length, 4);

    // Put the caret in the level-3 note box after its own words, and add a note
    // on the note with the key a writer uses.
    await page.evaluate(() => {
      const p = [...document.querySelectorAll("[data-pane]")].filter((x) => x.querySelector(".cm-notes-list"))[2];
      const v = p.querySelector(".cm-content").cmView.rootView.view;
      const at = v.state.doc.toString().indexOf("רמה3") + "רמה3".length;
      v.focus();
      v.dispatch({ selection: { anchor: at } });
    });
    await page.waitForTimeout(300);
    await page.keyboard.press("Control+Shift+n");
    await page.waitForFunction(
      (needle) => {
        const views = [...document.querySelectorAll("[data-pane] .cm-content")]
          .map((c) => c.cmView?.rootView?.view)
          .filter(Boolean);
        return views.some((v) => v.state.doc.toString().includes(needle));
      },
      "הערה_ד",
      { timeout: 10_000 },
    );
    await page.waitForTimeout(800);
    const after = await boxes();
    check("deepnest: adding a note inside a level-3 note opens no duplicate box", after.length, 4);
    const docNow = await page.evaluate(() => {
      const p = [...document.querySelectorAll("[data-pane]")].find((x) => !x.querySelector(".cm-notes-list"));
      return p.querySelector(".cm-content").cmView.rootView.view.state.doc.toString();
    });
    ok("deepnest: the new note is in the document at the next tier", docNow.includes("הערה_ד"), docNow.slice(0, 160));
    check("deepnest: nothing threw", errors, []);
  } finally {
    await close();
  }
}
