// Deep nesting in the writing window: notes on notes to depth, and headings
// past level 9.
//
//   KSAV_DEV_URL=http://127.0.0.1:7905 node test/rules/uat-uatdeep.mjs
//
// The owner's requirement is nesting without limit. The existing fences reach
// four levels of notes and nine levels of headings; these use the real window
// at twenty levels and twelve-plus, and check what a writer sees: readable
// boxes, kept text, and controls that act.

import { chromium } from "playwright-core";
import { fileMenu, openWindow } from "./window.mjs";

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `uatdeep · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} uatdeep · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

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

async function testApp() {
  const dev = (process.env.KSAV_DEV_URL ?? "").trim();
  if (!dev) return { skip: "set KSAV_DEV_URL to the served build" };
  const b = await chromium.launch({
    executablePath: process.env.KSAV_CHROMIUM,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  return { browser: b, origin: dev, close: () => b.close().catch(() => {}) };
}

async function openDerived(app, name, text, sentinel) {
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
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
    delete s.tabs;
    delete s.panes;
    localStorage.setItem("ksav.settings", JSON.stringify(s));
  });
  await page.reload({ waitUntil: "load" });
  await page.locator(".cm-content").first().waitFor();
  await page.waitForFunction(() => document.querySelector("[data-pane] .cm-content")?.cmView, null, { timeout: 30_000 });
  await page.waitForFunction(() => document.querySelectorAll("[data-pane] .cm-notes-list").length > 0, null, {
    timeout: 15_000,
  }).catch(() => {});
  await page.waitForTimeout(1200);
  return win;
}

const deepDoc = (n) => {
  let doc = "פתיחה ";
  for (let i = 1; i <= n; i++) doc += `#הערה[רמה${i} `;
  doc += "סוף";
  for (let i = n; i >= 1; i--) doc += ` עוד${i}]`;
  return doc;
};

const app = await testApp();
if (app.skip) {
  console.log(`✗ uatdeep: no app to open: ${app.skip}`);
  process.exit(1);
}

try {
  // ---- twenty levels of notes: every box is readable, not squeezed to nothing
  {
    const N = 20;
    const win = await openDerived(app, "deep20.ksav", deepDoc(N), "רמה1");
    const { page, errors, close } = win;
    try {
      const boxes = await page.evaluate(() =>
        [...document.querySelectorAll("[data-pane]")]
          .filter((p) => p.querySelector(".cm-notes-list"))
          .map((p) => {
            const scroller = p.querySelector(".cm-scroller");
            return {
              id: p.dataset.pane,
              height: Math.round(p.getBoundingClientRect().height),
              clientH: scroller?.clientHeight ?? 0,
              text: (p.querySelector(".cm-content")?.innerText ?? "").slice(0, 30),
            };
          }),
      );
      record("twenty levels: one notes box per level", boxes.length === N, `${boxes.length} boxes`);
      const squeezed = boxes.filter((b) => b.clientH < 12);
      record(
        "twenty levels: no notes box is squeezed past reading — every one keeps a visible text area",
        squeezed.length === 0,
        squeezed.slice(0, 4).map((b) => `${b.id}: ${b.clientH}px of ${b.height}px`).join(" | ") ||
          boxes.map((b) => `${b.id}: ${b.clientH}px`).join(" "),
      );
      record(
        "twenty levels: the first box shows its note, not raw markup",
        boxes[0]?.text.includes("רמה1") && !boxes[0]?.text.includes("#"),
        boxes[0]?.text ?? "(none)",
      );
      const openedAt = await page.evaluate(() => {
        const col = document.querySelector("main > .pane-split > .pane-split[data-dir=\"col\"]");
        return col && col.querySelector(".cm-notes-list") ? col.scrollTop : -1;
      });
      record("twenty levels: the notes column opens at its first box, not scrolled to the bottom", openedAt === 0, `scrollTop ${openedAt}`);
      record("twenty levels: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- a heading at a level past 9, applied through the paragraph clone box
  {
    const doc = "#כותרת1[ראשון]\nטקסט ראשון\nשורה שהופכת לכותרת עמוקה\n";
    const win = await openDerived(app, "head12.ksav", doc, "ראשון");
    const { page, errors, close } = win;
    try {
      await page.evaluate(() => {
        const body = [...document.querySelectorAll("[data-pane]")].find((p) => !p.querySelector(".cm-notes-list"));
        const v = body.querySelector(".cm-content").cmView.rootView.view;
        const at = v.state.doc.toString().indexOf("שורה שהופכת") + 2;
        v.focus();
        v.dispatch({ selection: { anchor: at } });
      });
      await page.waitForTimeout(300);
      const input = page.locator("#heading-level-number");
      record("heading level: the number box is on screen", (await input.count()) === 1);
      await input.click();
      await input.fill("12");
      await input.press("Tab");
      await page.waitForTimeout(1000);
      const after = await page.evaluate(() => {
        const body = [...document.querySelectorAll("[data-pane]")].find((p) => !p.querySelector(".cm-notes-list"));
        return body.querySelector(".cm-content").cmView.rootView.view.state.doc.toString();
      });
      record(
        "heading level 12: the number box writes a heading at level 12",
        /#כותרת\(רמה:\s*12\)\[שורה שהופכת לכותרת עמוקה\]/u.test(after) ||
          /#hlevel\(level:\s*12\)\[שורה שהופכת לכותרת עמוקה\]/u.test(after),
        after.slice(0, 220),
      );
      record("heading level 12: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- notes inside tables inside notes inside tables, several levels deep
  {
    const doc =
      "פתיחה\n" +
      "#טבלה(\n" +
      "  עמודות: 2,\n" +
      "  תא[תא1 #הערה[רמה1\n" +
      "    #רשימה(\n" +
      "      פריט[פריט1 #הערה[רמה2\n" +
      "        #טבלה(\n" +
      "          עמודות: 2,\n" +
      "          תא[ת2 #הערה[רמה3\n" +
      "            #הערה[רמה4 #הערה[רמה5]]\n" +
      "          ],\n" +
      "          תא[ב],\n" +
      "        )\n" +
      "      ],\n" +
      "    )\n" +
      "  ],\n" +
      "  תא[ג],\n" +
      ")\n" +
      "סוף.\n";
    const win = await openDerived(app, "combo.ksav", doc, "רמה1");
    const { page, errors, close } = win;
    try {
      const boxes = await page.evaluate(() =>
        [...document.querySelectorAll("[data-pane]")]
          .filter((p) => p.querySelector(".cm-notes-list"))
          .map((p) => (p.querySelector(".cm-content")?.innerText ?? "").replace(/\n/g, " ")),
      );
      const all = boxes.join("\n");
      record("tables in notes in tables: the outer note box shows its words", all.includes("רמה1") && all.includes("רמה2"), all.slice(0, 140));
      record("tables in notes in tables: no box shows raw command markup", boxes.every((t) => !t.includes("#טבלה") && !t.includes("#הערה")), all.slice(0, 140));
      record(
        "tables in notes in tables: the window opens a box for each of the five levels",
        boxes.length >= 5,
        `${boxes.length} boxes`,
      );
      record("tables in notes in tables: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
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
