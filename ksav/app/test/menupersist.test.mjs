// A chrome redraw keeps the menu bar unfolded and the menu open (#459).
//
// `rerenderChrome` replaces the whole header. The replacement is built with
// `data-folded="folded"` and every menu closed, so a writer who had ☰ open —
// or a menu down — while the registries arrived or a setting was applied saw
// the bar fold and the menu vanish under the pointer. The File-menu helper's
// second press (`fileMenu`, `rules/window.mjs`) is what papered over it; this
// is the product half.
//
// The redraw is triggered the way a writer triggers one without touching the
// chrome: `Mod-F1` collapses the ribbon, which writes a setting and calls
// `rerenderChrome`. The menu is open at that moment.

import { check, ok } from "./harness.mjs";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DIST, assertFreshBuild, baseOf, browser, serve } from "./pageserve.mjs";

export async function run() {
  if (!existsSync(join(DIST, "index.html"))) {
    console.log("SKIPPED menupersist: no dist/ — run `npm run build` first");
    ok("menupersist: no dist/ — the built application this file measures is absent", true);
    return;
  }
  if (!assertFreshBuild()) return;
  const { b, why } = await browser();
  if (!b) {
    console.log(`SKIPPED menupersist: ${why}`);
    ok("menupersist: no browser — the skip names what was absent", /chrom|browser|playwright/iu.test(why), why);
    return;
  }
  const { base } = baseOf(await readFile(join(DIST, "index.html"), "utf8"));
  const { server, origin } = await serve(base);
  try {
    const context = await b.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
    await context.addInitScript(() => localStorage.setItem("ksav.onboarded", "1"));
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
    await page.goto(origin, { waitUntil: "networkidle" });
    await page.waitForSelector(".shell-menu-btn", { timeout: 20_000 });
    await page.click(".shell-menu-btn");
    check("☰ unfolds the menu bar", await page.getAttribute("#shell-menubar", "data-folded"), "open");
    await page.click('.menu[data-menu="file"] .menu-btn');
    await page.waitForSelector('.menu-item[data-action="importOrg"]', { timeout: 5_000 });
    ok("the File menu is open before the redraw", await page.locator('.menu-item[data-action="importOrg"]').isVisible());

    // A real redraw: Mod-F1 toggles the ribbon's collapsed setting in `shell`,
    // whose handler rebuilds the header.
    await page.keyboard.press("Control+F1");
    await page.waitForTimeout(200);
    check("the menu bar is still unfolded after the chrome redraw", await page.getAttribute("#shell-menubar", "data-folded"), "open");
    ok(
      "the open File menu is still down and its row still visible after the chrome redraw",
      await page.locator('.menu-item[data-action="importOrg"]').isVisible(),
    );
    check("nothing threw while the header was redrawn", errors, []);

    // Picking a row out of the folded bar ends the menu interaction: the bar
    // folds, and the chrome redraw the document switch causes does not keep it
    // unfolded. #459 is about redraws nobody asked for through a menu row.
    await page.click('.menu[data-menu="docs"] .menu-btn');
    await page.click('.menu[data-menu="docs"] [data-action="newDoc"]');
    await page.waitForSelector('#shell-menubar[data-folded="folded"]', { state: "attached", timeout: 10_000 });
    check("choosing a row from the folded menu bar folds it again", await page.getAttribute("#shell-menubar", "data-folded"), "folded");

    // A document row is the same gesture and goes through its own handler.
    await page.click(".shell-menu-btn");
    await page.click('.menu[data-menu="docs"] .menu-btn');
    await page.click('[data-menu="docs"] [data-doc]:not(.active)');
    await page.waitForSelector('#shell-menubar[data-folded="folded"]', { state: "attached", timeout: 10_000 });
    check("switching documents from the menu rebuilds the bar folded", await page.getAttribute("#shell-menubar", "data-folded"), "folded");
    check("nothing threw while switching documents from the menu", errors, []);
    await context.close();
  } finally {
    await b.close().catch(() => {});
    server.close();
  }
}
