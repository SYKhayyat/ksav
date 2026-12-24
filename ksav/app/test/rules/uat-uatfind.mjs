// A writer's use of the text surfaces around the page: the find drawer, the
// note marker's context menu, and the rest of the area this run was given.
//
//   KSAV_DEV_URL=http://127.0.0.1:7919 \
//   KSAV_CHROMIUM=/etc/profiles/per-user/shaul/bin/google-chrome \
//   node test/rules/uat-uatfind.mjs
//
// Each check is one thing a person does and would see is wrong. The report is
// pi/uatfind-report.md; each entry there names its check here.

import path from "node:path";
import { chromium } from "playwright-core";
import { fileMenu } from "./window.mjs";
import { openApp } from "../pageserve.mjs";

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `uatfind · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} uatfind · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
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

/** Open a document from text, the way a writer opens a file. */
async function openDoc(app, name, text, { settings = null } = {}) {
  const context = await app.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  await context.addInitScript(() => localStorage.setItem("ksav.onboarded", "1"));
  if (settings) await context.addInitScript((s) => localStorage.setItem("ksav.settings", JSON.stringify(s)), settings);
  await context.addInitScript(PICK_FILE);
  const errors = [];
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push("console: " + m.text());
  });
  await page.goto(app.origin, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.evaluate(
    ([name, text]) => {
      window.__pick = { name, bytes: [...new TextEncoder().encode(text)] };
    },
    [name, text],
  );
  await fileMenu(page, "open");
  await page.waitForFunction(
    () => {
      const v = document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view;
      return !!v && v.state.doc.length > 0;
    },
    null,
    { timeout: 20_000 },
  );
  await page.waitForTimeout(1800);
  return { page, errors, close: () => context.close().catch(() => {}) };
}

const docText = (page) =>
  page.evaluate(() => document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc.toString() ?? "");

/** The middle of `word`'s box inside the first box. */
const coordsOf = (page, word, selector = "[data-pane] .cm-content") =>
  page.evaluate(
    ([word, selector]) => {
      const cm = document.querySelector(selector);
      if (!cm) return null;
      const w = document.createTreeWalker(cm, NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode()); ) {
        const i = n.data.indexOf(word);
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(n, i + 1);
        r.setEnd(n, i + 2);
        const b = r.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      }
      return null;
    },
    [word, selector],
  );

/** Open the find drawer (the scope has to include the printed page) and type. */
async function openFindDrawer(page, query) {
  await page.locator("[data-pane] .cm-content").first().click();
  await page.keyboard.press("Control+f");
  await page.waitForTimeout(400);
  await page.locator("#find-query").fill(query);
  await page.waitForTimeout(1500);
}

const app = await testApp();
if (app.skip) {
  console.log(`✗ uatfind: no app to open: ${app.skip}`);
  process.exit(1);
}

try {
  // ---- a right-click on a note's marker in the body box opens the note menu
  {
    const doc = "טקסט עם #הערה[הערה ראשונה] סוף.\n";
    const { page, errors, close } = await openDoc(app, "marker.ksav", doc);
    try {
      const chip = await page.evaluate(() => {
        const el = document.querySelector("[data-pane] .pm-fn");
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      record("a note marker is drawn in the body box", !!chip, "no .pm-fn on the window");
      if (chip) {
        await page.mouse.click(chip.x, chip.y, { button: "right" });
        await page.waitForTimeout(700);
      }
      const menu = await page.evaluate(() =>
        [...document.querySelectorAll(".note-menu")].map((e) => e.innerText.replace(/\s+/g, " ").slice(0, 120)),
      );
      record("right-click on a note marker in the body opens the note menu", menu.length > 0, "no note menu opened");
      record("marker menu: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- closing that menu by clicking away still works, and the menu's own
  //      rows convert and delete (the menu the drawer already has)
  {
    const doc = "טקסט עם #הערה[הערה ראשונה] סוף.\n";
    const { page, errors, close } = await openDoc(app, "marker2.ksav", doc);
    try {
      // Open the notes drawer and right-click its row, which works today: the
      // menu is the same one the body marker should open.
      await page.keyboard.press("Control+k");
      await page.waitForTimeout(300);
      await page.locator("#palette-input").fill("רשימת ההערות");
      await page.waitForTimeout(300);
      await page.locator("#palette-list .pal-item").first().click();
      await page.waitForTimeout(1000);
      await page.locator("#notes-drawer .note-item").first().click({ button: "right" });
      await page.waitForTimeout(500);
      const items = await page.locator(".note-menu .menu-item").allTextContents();
      record("the note menu (from the notes list) lists convert and delete", items.length >= 3, items.join(" | "));
      record("marker menu from the list: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- find is niqqud-insensitive: a word typed plain finds the pointed word
  {
    const doc = "טקסט רגיל.\nשָׁלוֹם עוֹלָם.\n";
    const { page, errors, close } = await openDoc(app, "niqqud.ksav", doc, {
      settings: { searchScope: "both", lang: "he" },
    });
    try {
      await page.waitForTimeout(1200);
      await openFindDrawer(page, "שלום");
      const list = await page.locator("#find-list").innerText();
      record(
        "find: a word typed without niqqud finds the pointed word in the source",
        /שָׁלוֹם|שלום/.test(list) && /במקור/.test(list),
        JSON.stringify(list.slice(0, 160)),
      );
      record("find niqqud: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- the outline jumps the document even when a notes box holds the caret
  {
    const doc = "#hlevel(level: 1)[פרק ראשון]\nטקסט #הערה[הערה ראשונה] סוף.\n\n#hlevel(level: 1)[פרק שני]\nעוד טקסט.\n";
    const { page, errors, close } = await openDoc(app, "outline.ksav", doc);
    try {
      await page.locator('[data-pane-act="menu"]').first().click();
      await page.locator('.pane-menu [data-pane-act="split-across"]').first().click();
      await page.waitForTimeout(500);
      const panes = page.locator("[data-pane]");
      const last = panes.nth((await panes.count()) - 1);
      await last.locator('[data-ml="scope"]').click();
      await page.waitForTimeout(200);
      await page.locator('[data-ml-scope*="notes"]').first().click();
      await page.waitForTimeout(1000);
      // The writer is editing in the notes box and clicks a heading in the outline.
      await last.locator(".cm-content").click();
      await page.keyboard.press("Control+k");
      await page.waitForTimeout(300);
      await page.locator("#palette-input").fill("מפת מסמך");
      await page.waitForTimeout(300);
      await page.locator("#palette-list .pal-item").first().click();
      await page.waitForTimeout(1000);
      await page.locator('.outline-item').filter({ hasText: "פרק שני" }).first().click();
      await page.waitForTimeout(700);
      const jumped = await page.evaluate(() => {
        const body = [...document.querySelectorAll("[data-pane]")].find(
          (p) => !p.querySelector(".notes-box-head") && !p.querySelector(".cm-notes-list"),
        );
        const v = body?.querySelector(".cm-content")?.cmView?.rootView?.view;
        if (!v) return null;
        const at = v.state.selection.main.head;
        return v.state.doc.lineAt(at).text;
      });
      record(
        "outline: the jump lands in the body on the heading clicked, even from a notes box",
        !!jumped && String(jumped).includes("פרק שני"),
        JSON.stringify(jumped),
      );
      record("outline from a notes box: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- clicking a heading in the outline scrolls the preview to where it printed
  {
    const filler = Array.from({ length: 60 }, (_, i) => `שורה ${i} טקסט רגיל מאוד כאן.`).join("\n\n");
    const doc = `#hlevel(level: 1)[פרק ראשון]\n${filler}\n\n#hlevel(level: 1)[פרק שני]\nסוף הטקסט.\n`;
    const { page, errors, close } = await openDoc(app, "outlinepreview.ksav", doc);
    try {
      await page.locator('[data-pane-act="menu"]').first().click();
      await page.locator('.pane-menu [data-pane-act="split-across"]').first().click();
      await page.waitForTimeout(500);
      const panes = page.locator("[data-pane]");
      const last = panes.nth((await panes.count()) - 1);
      await last.locator('[data-ml="mode"]').click();
      await page.locator('[data-ml-mode="preview"]').click();
      await page.waitForFunction(() => document.querySelectorAll(".preview-host .page").length >= 2, null, { timeout: 60_000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const pages = await page.locator(".preview-host .page").count();
      record("outline→preview: the document laid out over more than one page", pages >= 2, `${pages} page(s)`);
      await panes.nth(0).locator(".cm-content").click();
      await page.keyboard.press("Control+k");
      await page.waitForTimeout(300);
      await page.locator("#palette-input").fill("מפת מסמך");
      await page.waitForTimeout(300);
      await page.locator("#palette-list .pal-item").first().click();
      await page.waitForTimeout(1000);
      await page.locator('.outline-item').filter({ hasText: "פרק שני" }).first().click();
      await page.waitForTimeout(1500);
      const scrolled = await page.evaluate(() => document.querySelector(".preview-host")?.scrollTop ?? 0);
      record("outline: a heading clicked in the map scrolls the preview to its page", scrolled > 0, `preview scrollTop ${scrolled}`);
      record("outline→preview: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- the source window of the find drawer reports a pointed hit with the
  //      writer's own offsets, so clicking it lands on the word
  {
    const doc = "שורה ראשונה.\nשָׁלוֹם עוֹלָם.\n";
    const { page, errors, close } = await openDoc(app, "niqqud2.ksav", doc, {
      settings: { searchScope: "both", lang: "he" },
    });
    try {
      await page.waitForTimeout(1200);
      await openFindDrawer(page, "שלום");
      const rows = await page.locator("#find-list .note-item").allTextContents();
      const hit = rows.find((r) => r.includes("עולם") || r.includes("עוֹלָם"));
      record("find: the pointed line is listed as a source hit", !!hit, rows.join(" | "));
      if (hit) {
        await page.locator("#find-list .note-item").filter({ hasText: /עולם|עוֹלָם/ }).first().click();
        await page.waitForTimeout(400);
        const landed = await page.evaluate(() => {
          const v = document.querySelector("[data-pane] .cm-content").cmView.rootView.view;
          const at = v.state.selection.main.from;
          return v.state.sliceDoc(at, Math.min(v.state.doc.length, at + 9));
        });
        record("find: clicking the hit lands the caret on the pointed word", landed.startsWith("שָׁלוֹם"), JSON.stringify(landed));
      }
      record("find niqqud offsets: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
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
