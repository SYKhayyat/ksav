// UAT — documents and windows: what a writer does with the window and the file.
//
//   node test/rules/uat-uatfiles.mjs [filter]
//
// Each case drives the real app with real clicks and key presses, then reads
// the DOM and the stored state the way an eye would: what is on screen, in which
// box, and which document it belongs to. A case that fails names the bug; the
// fix is in src/ beside it.

import { chromium } from "playwright-core";
import { openWindow } from "./window.mjs";
import { openApp } from "../pageserve.mjs";

const FILTER = (process.env.UAT_FILTER ?? "").trim();

/** The file pickers and clipboard, answered by the check. */
const PICKERS = () => {
  window.__next = { name: "doc.ksav", bytes: [] };
  window.__written = [];
  window.showOpenFilePicker = async () => {
    const n = window.__next;
    return [
      {
        kind: "file",
        name: n.name,
        getFile: async () => new File([new Uint8Array(n.bytes)], n.name),
        queryPermission: async () => "granted",
        requestPermission: async () => "granted",
        isSameEntry: async (o) => o?.name === n.name,
      },
    ];
  };
  window.showSaveFilePicker = async (opts) => {
    const name = opts?.suggestedName ?? "out.bin";
    const rec = { name, writes: [], closed: false };
    window.__written.push(rec);
    return {
      name,
      createWritable: async () => ({
        write: async (d) => {
          rec.writes.push(d);
        },
        close: async () => {
          rec.closed = true;
        },
      }),
      getFile: async () => new File([String(rec.writes.at(-1) ?? "")], name),
      queryPermission: async () => "granted",
    };
  };
};

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `uat-uatfiles · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} uat-uatfiles · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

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

const app = await testApp();
if (app.skip) {
  console.log(`✗ uat-uatfiles: no app to open: ${app.skip}`);
  process.exit(1);
}

/** Open a menu by name and press one of its rows. */
async function menu(page, name, action) {
  await page.keyboard.press("Escape");
  if (await page.locator('#shell-menubar[data-folded="folded"]').count()) await page.click(".shell-menu-btn");
  await page.click(`.menu[data-menu="${name}"] .menu-btn`);
  await page.waitForTimeout(150);
  if (action) await page.locator(`.menu-item[data-action="${action}"]`).first().click();
}

/** What each pane holds and which document it is showing, from the page. */
const PANES = () =>
  [...document.querySelectorAll("[data-pane]")].map((p) => {
    const v = p.querySelector(".cm-content")?.cmView?.rootView?.view;
    return {
      id: p.dataset.pane,
      notes: !!p.querySelector(".notes-box-head, .cm-notes-list"),
      text: v?.state.doc.toString() ?? "",
      inner: p.querySelector(".cm-content")?.innerText ?? "",
    };
  });

const TABS = () =>
  [...document.querySelectorAll("#tabstrip .tab")].map((t) => ({
    label: (t.querySelector(".tab-main")?.textContent ?? "").trim(),
    active: t.classList.contains("active"),
  }));

const STORED_TABS = () => {
  try {
    return JSON.parse(localStorage.getItem("ksav.settings") || "{}").tabs ?? null;
  } catch {
    return null;
  }
};

/** Type `text` into the focused editor, as a writer does. */
async function typeInto(page, text) {
  await page.locator("[data-pane] .cm-content").first().click();
  await page.keyboard.insertText(text);
  await page.waitForTimeout(800);
}

/** A fresh window with `lang` and the pickers stub. */
async function openCase(opts = {}) {
  const win = await openWindow(app, { width: 1440, height: 900, lang: "he", init: [PICKERS], ...opts });
  await win.page.waitForTimeout(1500);
  return win;
}

const cases = [];
const uat = (name, fn) => cases.push([name, fn]);
const wanted = (name) => !FILTER || name.includes(FILTER);

uat("a note typed in a new document opens its derived notes box", async () => {
  const win = await openCase();
  const { page, errors } = win;
  try {
    await menu(page, "docs", "newDocTab");
    await page.waitForTimeout(900);
    await typeInto(page, "פתיחה #הערה[הערת שוליים] סוף.");
    await page.waitForFunction(() => document.querySelectorAll("[data-pane]").length > 1, null, { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const panes = await page.evaluate(PANES);
    const boxes = panes.filter((p) => p.notes);
    record("derived box: typing a note opens the notes box beside the body", boxes.length === 1, panes.map((p) => `${p.id}:${p.notes ? "notes" : "body"}`).join(", "));
    record(
      "derived box: the notes box shows the note and the body holds only the marker",
      boxes.length === 1 && boxes[0].inner.includes("הערת שוליים") && !boxes[0].inner.includes("#הערה"),
      boxes[0]?.inner.slice(0, 80) || "(no notes box)",
    );
    const body = panes.find((p) => !p.notes);
    record("derived box: the body still shows the prose, not raw markup", !!body && body.inner.includes("פתיחה") && !body.inner.includes("#הערה"), body?.inner.slice(0, 80));
    record("derived box: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
  } finally {
    await win.close();
  }
});

uat("closing a document leaves the document it switches to on screen", async () => {
  const win = await openCase();
  const { page, errors } = win;
  try {
    for (const word of ["מסמך א", "מסמך ב"]) {
      await menu(page, "docs", "newDocTab");
      await page.waitForTimeout(800);
      await typeInto(page, word);
      await page.waitForTimeout(1000);
    }
    const before = await page.evaluate(PANES);
    record("closeDoc: the second document is on screen before closing", before.some((p) => p.text.includes("מסמך ב")), before.map((p) => p.text).join(" | "));
    await menu(page, "docs", "closeDoc");
    await page.waitForTimeout(2000);
    const after = await page.evaluate(PANES);
    const title = await page.title();
    const shown = after.map((p) => p.text).join(" | ");
    record(
      "closeDoc: the box shows the document the title names, not the closed one",
      title.includes("מסמך א") && shown.includes("מסמך א") && !shown.includes("מסמך ב"),
      `title ${title}; box ${shown.slice(0, 80)}`,
    );
    record("closeDoc: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
  } finally {
    await win.close();
  }
});

uat("opening a file into a window that has a notes box draws the new document", async () => {
  const win = await openCase();
  const { page, errors } = win;
  try {
    await menu(page, "docs", "newDocTab");
    await page.waitForTimeout(800);
    await typeInto(page, "#כותרת1[ראשון]\n\nטקסט עם #הדגשה[הדגשה] והערה #הערה[הערת ראשון] סוף.");
    await page.waitForFunction(() => document.querySelectorAll(".notes-box-head, .cm-notes-list").length > 0, null, { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(1200);
    const next = "#כותרת1[שני]\n\nמסמך אחר עם #הדגשה[הדגשה אחרת] והערה #הערה[הערת שני] סוף.\n";
    await page.evaluate((s) => (window.__next = { name: "other.ksav", bytes: [...new TextEncoder().encode(s)] }), next);
    await menu(page, "file", "open");
    await page.waitForTimeout(4000);
    const panes = await page.evaluate(PANES);
    const body = panes.find((p) => !p.notes);
    record("open over derived: the body shows the new document, drawn, not raw markup", !!body && body.inner.includes("מסמך אחר") && !body.inner.includes("#הדגשה"), body?.inner.slice(0, 70));
    record("open over derived: the body shows no raw command text", !!body && !body.inner.includes("#כותרת1") && !body.inner.includes("#הערה"), body?.inner.slice(0, 70));
    record("open over derived: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
  } finally {
    await win.close();
  }
});

uat("the export menu's own controls stay open while you use them", async () => {
  const win = await openCase();
  const { page, errors } = win;
  try {
    await menu(page, "docs", "newDocTab");
    await page.waitForTimeout(800);
    await typeInto(page, "#כותרת1[פרק]\n\nשָׁלוֹם עוֹלָם.\n");
    await page.waitForTimeout(1200);
    await menu(page, "file");
    await page.waitForTimeout(200);
    await page.locator("#export-stripNikud").click();
    await page.waitForTimeout(200);
    const openAfterTick = await page.locator('.menu[data-menu="file"] .menu-btn').getAttribute("aria-expanded");
    record("export menu: ticking the strip-nikud box leaves the menu open", openAfterTick === "true", `aria-expanded=${openAfterTick}`);
    record("export menu: the box is ticked", await page.locator("#export-stripNikud").isChecked(), "not checked");
    if (openAfterTick === "true") {
      await page.locator("#export-pages").click();
      await page.keyboard.type("1");
      await page.waitForTimeout(200);
      const kept = await page.locator("#export-pages").inputValue();
      const stillOpen = await page.locator('.menu[data-menu="file"] .menu-btn').getAttribute("aria-expanded");
      record("export menu: typing a page range keeps the menu open and the value", stillOpen === "true" && kept === "1", `open=${stillOpen} value=${JSON.stringify(kept)}`);
    } else {
      record("export menu: typing a page range keeps the menu open and the value", false, "menu closed on the tick");
    }
    record("export menu: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
  } finally {
    await win.close();
  }
});

uat("renaming a document renames its tab", async () => {
  const win = await openCase();
  const { page, errors } = win;
  try {
    await menu(page, "docs", "newDocTab");
    await page.waitForTimeout(800);
    await typeInto(page, "מסמך א");
    await page.waitForTimeout(900);
    await menu(page, "docs", "renameDoc");
    await page.waitForTimeout(400);
    const box = page.locator(".form-modal input, #form-modal input").first();
    await box.fill("שם חדש");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(800);
    const tabs = await page.evaluate(TABS);
    const title = await page.title();
    record(
      "rename: the tab shows the new name",
      title.includes("שם חדש") && tabs.some((t) => t.active && t.label.includes("שם חדש")),
      `title ${title}; tabs ${tabs.map((t) => `${t.active ? "*" : ""}${t.label}`).join(" | ")}`,
    );
    record("rename: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
  } finally {
    await win.close();
  }
});

uat("the settings drawer names every control in words, not keys", async () => {
  const win = await openCase();
  const { page, errors } = win;
  try {
    await menu(page, "tools", "settingsDrawer");
    await page.waitForTimeout(800);
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll("#settings-drawer .set-row")].map((r) => ({
        key: r.querySelector("[data-setting]")?.dataset.setting ?? "",
        label: (r.querySelector("span")?.textContent ?? "").trim(),
      })),
    );
    const raw = rows.filter((r) => /^[a-z][A-Za-z0-9]*$/.test(r.label));
    record("settings: no row shows a raw label key", raw.length === 0, raw.map((r) => `${r.key}=${r.label}`).join(", "));
    const w = rows.find((r) => r.key === "page_width_cm");
    record("settings: the custom page width row has a real label", !!w && w.label.length > 0 && !/^[a-z]/.test(w.label), w?.label ?? "(no row)");
    record("settings: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
  } finally {
    await win.close();
  }
});

uat("a tab keeps its own document after its notes box is derived", async () => {
  const win = await openCase();
  const { page, errors } = win;
  try {
    await menu(page, "docs", "newDocTab");
    await page.waitForTimeout(900);
    await typeInto(page, "פרק ראשון #הערה[הערת שוליים] סוף.");
    // The note index lands a round trip late; the derived notes layout splits
    // the window a moment after that.
    await page.waitForFunction(() => document.querySelectorAll(".notes-box-head, .cm-notes-list").length > 0, null, {
      timeout: 15_000,
    }).catch(() => {});
    await page.waitForTimeout(1200);

    const before = await page.evaluate(PANES);
    const beforeBody = before.find((p) => !p.notes);
    record("tabs: the typed document is in its body box", !!beforeBody && beforeBody.text.includes("פרק ראשון"), beforeBody?.text.slice(0, 60));

    // The derived window's panes are the document's; switching away and back
    // must find it again.
    await page.locator("#tabstrip .tab .tab-main").first().click();
    await page.waitForTimeout(1200);
    await page.locator("#tabstrip .tab .tab-main").nth(1).click();
    await page.waitForTimeout(1500);
    const after = await page.evaluate(PANES);
    const afterBody = after.find((p) => !p.notes);
    record(
      "tabs: switching away and back shows the same document again",
      !!afterBody && afterBody.text.includes("פרק ראשון"),
      afterBody?.text.slice(0, 80) || "(no body box)",
    );
    const tabs = await page.evaluate(TABS);
    record("tabs: the tab still names its own document", tabs[1]?.active && !tabs[1].label.includes("ברוכים"), tabs.map((t) => `${t.active ? "*" : ""}${t.label}`).join(" | "));
    record("tabs: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
  } finally {
    await win.close();
  }
});

try {
  for (const [name, fn] of cases) {
    if (!wanted(name)) continue;
    await fn();
  }
} finally {
  await app.close().catch(() => {});
}

const failed = results.filter((r) => !r.ok);
console.log(`  ${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
