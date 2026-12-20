// The window comes back the way it was left (TEST-STAGES 7 D, 7 E).
//
//   node test/rules/arrangement.mjs
//
// # Why
//
// `browser-reload` asks every control in the settings drawer to survive a
// reload, and `browser-keeping` asks it of the text. Neither asks it of the
// window itself: how many boxes, which shows the source and which the pages,
// and where a writer dragged the line between them. `previewboot.test.mjs`
// holds one path of it (#385), with the tree given rather than made. A writer
// who splits the window and drags a splitter every morning is a writer whose
// window did not keep.
//
// # What it does
//
// From a fresh window, the way a writer does it, with the pane head's own
// buttons and a mouse drag:
//
//   1. split the first box across, then split the new box down;
//   2. drag the first splitter a sixth of the window;
//   3. read the window: every box in order, what it shows, and its rectangle
//      as a share of the window;
//   4. reload and read it again.
//
// Each step must do what it says (a box more, a splitter moved), and after the
// reload the window must be the same: as many boxes, each showing what it did,
// each within 2% of where it was. The text must be there too, and nothing may
// throw.
//
// # mutants: verified 2026-12-14 —
//
//   - the product as it is: 20 checks, 20 pass.
//   - `panes.ts`: `validTree` gives every stored split `frac: 0.5`
//     (`arrangement-drag-forgotten-on-reload`): "each where it was" goes red,
//     while the box count and what each shows stay green. Executable:
//     `node test/mutants.mjs arrangement` (needs `KSAV_CHROMIUM`).
//   - `tabs.ts`: `restore` makes the last tab active, whatever was stored
//     (`arrangement-reload-activates-last-tab`): "the same one is active"
//     goes red.
//
// Then tabs, through the keys and the strip:
//
//   5. `newDocTab` makes a second tab with a document of its own;
//   6. a click on the first tab makes it active again, with its document and
//      its boxes;
//   7. reload: as many tabs, the same one active and showing the same
//      document, and the second still holds its own.

import { judge } from "./expected.mjs";
import { openApp } from "../pageserve.mjs";
import { registry } from "./app.mjs";
import { act } from "./window.mjs";

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `arrangement · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} arrangement · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ arrangement: no app to open: ${app.skip}`);
  process.exit(1);
}

const context = await app.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
await context.addInitScript(() => {
  if (!sessionStorage.getItem("seeded")) {
    localStorage.setItem("ksav.onboarded", "1");
    sessionStorage.setItem("seeded", "1");
  }
});
const errors = [];
const page = await context.newPage();
page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
page.on("dialog", (d) => void d.accept().catch(() => {}));
await page.goto(app.origin, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);

/** Every box in the window, in order: what it shows and where it sits, as a share of the window. */
const windowShape = () =>
  page.evaluate(() => {
    const W = window.innerWidth;
    const H = window.innerHeight;
    return [...document.querySelectorAll("section.pane[data-pane]")]
      .filter((s) => s.getBoundingClientRect().width > 0)
      .map((s) => {
        const r = s.getBoundingClientRect();
        const shows = s.classList.contains("preview-pane") ? "preview" : s.classList.contains("source-pane") ? "source" : [...s.classList].join(".");
        return { shows, x: r.left / W, y: r.top / H, w: r.width / W, h: r.height / H };
      });
  });
const brief = (shape) => shape.map((b) => `${b.shows}@${[b.x, b.y, b.w, b.h].map((v) => v.toFixed(3)).join(",")}`).join(" | ");
const sourceText = () =>
  page.evaluate(() => document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc.toString() ?? null);

const TEXT = "חלון שנשמר: שורה ראשונה.\n\nושורה שנייה.";
const TAB2 = "לשונית שנייה, ומסמך משלה.";
/** The tab strip: each tab's label, and which is active. */
const strip = () =>
  page.evaluate(() =>
    [...document.querySelectorAll("#tabstrip .tab")].map((t) => ({ label: t.querySelector(".tab-main")?.textContent ?? "", active: t.classList.contains("active") })),
  );

try {
  await page.locator("[data-pane] .cm-content").first().click();
  await page.evaluate((text) => {
    const view = document.querySelector("[data-pane] .cm-content").cmView.rootView.view;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  }, TEXT);
  await page.waitForTimeout(800);

  const first = await windowShape();
  record("a fresh window shows at least one box", first.length >= 1, brief(first));

  // 1. Split across, then split the new box down.
  await page.locator('section.pane[data-pane] [data-pane-act="menu"]').first().click();
  await page.locator('.pane-menu [data-pane-act="split-across"]').first().click();
  await page.waitForTimeout(800);
  const across = await windowShape();
  record("splitting across adds a box", across.length === first.length + 1, `${first.length} → ${across.length}: ${brief(across)}`);

  await page.locator('section.pane[data-pane] [data-pane-act="menu"]').last().click();
  await page.locator('.pane-menu [data-pane-act="split-down"]').first().click();
  await page.waitForTimeout(800);
  const down = await windowShape();
  record("splitting down adds a box", down.length === across.length + 1, `${across.length} → ${down.length}: ${brief(down)}`);

  // 2. Drag the first splitter a sixth of the window.
  const bar = page.locator(".splitter").first();
  const box = await bar.boundingBox();
  let dragged = down;
  if (box) {
    const vertical = box.height > box.width;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    const dx = vertical ? -240 : 0;
    const dy = vertical ? 0 : -150;
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(cx + (dx * i) / 6, cy + (dy * i) / 6);
      await page.waitForTimeout(40);
    }
    await page.mouse.up();
    await page.waitForTimeout(800);
    dragged = await windowShape();
  }
  const moved = dragged.some((b, i) => down[i] && Math.abs(b.w - down[i].w) + Math.abs(b.h - down[i].h) > 0.05);
  record("dragging a splitter resizes the boxes beside it", !!box && moved, `${brief(down)} → ${brief(dragged)}`);

  // 3, 4. Reload, and read the window again.
  await page.waitForTimeout(1500);
  const thrownBefore = errors.length;
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const after = await windowShape();
  record("the reload throws nothing", errors.length === thrownBefore, errors.slice(thrownBefore).join("; "));
  record("after a reload the window has as many boxes", after.length === dragged.length, `${dragged.length} → ${after.length}: ${brief(after)}`);
  const sameKinds = after.length === dragged.length && after.every((b, i) => b.shows === dragged[i].shows);
  record("…each showing what it showed", sameKinds, `before ${dragged.map((b) => b.shows).join(",")}; after ${after.map((b) => b.shows).join(",")}`);
  const samePlaces =
    after.length === dragged.length &&
    after.every((b, i) => ["x", "y", "w", "h"].every((k) => Math.abs(b[k] - dragged[i][k]) <= 0.02));
  record("…each where it was, within 2% of the window", samePlaces, `before ${brief(dragged)}; after ${brief(after)}`);
  const text = await sourceText();
  record("…and the text is still there", text === TEXT, JSON.stringify(text));

  // 5–7. Tabs: a second arrangement with a document of its own, the first tab
  // made active again, and a reload.
  const reg = await registry();
  await act(page, reg, "newDocTab");
  await page.waitForTimeout(1500);
  const opened = await strip();
  record("newDocTab adds a tab", opened.length === 2, JSON.stringify(opened));
  await page.locator("[data-pane] .cm-content").first().click();
  await page.evaluate((text) => {
    const view = document.querySelector("[data-pane] .cm-content").cmView.rootView.view;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  }, TAB2);
  await page.waitForTimeout(800);
  record("…showing its own document", (await sourceText()) === TAB2, JSON.stringify(await sourceText()));
  await page.locator("#tabstrip .tab .tab-main").first().click();
  await page.waitForTimeout(1500);
  const backToFirst = await strip();
  record("clicking the first tab makes it active", backToFirst.findIndex((t) => t.active) === 0, JSON.stringify(backToFirst));
  record("…and shows the first document again", (await sourceText()) === TEXT, JSON.stringify(await sourceText()));
  const firstShape = await windowShape();
  record("…in the arrangement it had", firstShape.length === dragged.length, `${dragged.length} → ${firstShape.length}: ${brief(firstShape)}`);

  await page.waitForTimeout(1500);
  const thrownBeforeTabs = errors.length;
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const tabsAfter = await strip();
  record("after a reload the tabs throw nothing", errors.length === thrownBeforeTabs, errors.slice(thrownBeforeTabs).join("; "));
  record("after a reload there are as many tabs", tabsAfter.length === backToFirst.length, `${JSON.stringify(backToFirst)} → ${JSON.stringify(tabsAfter)}`);
  record("…the same one is active", tabsAfter.findIndex((t) => t.active) === backToFirst.findIndex((t) => t.active), `${JSON.stringify(backToFirst)} → ${JSON.stringify(tabsAfter)}`);
  record("…showing the same document", (await sourceText()) === TEXT, JSON.stringify(await sourceText()));

  // #352: an arrangement belongs to its document. A plain document opened in
  // the same tab gets its own (one box), and reopening this one brings all
  // three boxes back.
  await act(page, reg, "newDoc");
  await page.waitForTimeout(1500);
  const plainDoc = await windowShape();
  record("a plain document opened in the same tab gets its own one-box window (#352)", plainDoc.length === 1, `${dragged.length} → ${plainDoc.length}: ${brief(plainDoc)}`);
  await act(page, reg, "lastDoc");
  await page.waitForTimeout(1800);
  const reopened = await windowShape();
  record("…and reopening the arranged document brings its boxes back (#352)", reopened.length === dragged.length, `${dragged.length} → ${reopened.length}: ${brief(reopened)}`);
  record("…with its text", (await sourceText()) === TEXT, JSON.stringify(await sourceText()));

  await page.locator("#tabstrip .tab .tab-main").nth(1).click();
  await page.waitForTimeout(1500);
  record("…and the second tab still holds its own", (await sourceText()) === TAB2, JSON.stringify(await sourceText()));
} catch (e) {
  record("the run finished", false, String(e?.message ?? e).split("\n")[0]);
}

record("nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
await context.close();
await app.close();
const red = judge("arrangement", results, { complete: true });
process.exit(red ? 1 : 0);
