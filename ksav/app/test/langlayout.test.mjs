// The interface's language decides the direction of its panels, not the pane
// tree's physical LTR rule.
//
// `main` is deliberately `direction: ltr` so that "preview on the right" means
// the right of the screen. Everything *inside* a pane that carries the writer's
// text sets its own direction, but CodeMirror's find/replace panel is chrome
// and sits in `.cm-panels` under that same `main`. In a Hebrew window its
// Hebrew labels were laid out left to right — the search box at the left edge,
// the close button at the right — because nothing told the panel which
// interface it belongs to.

import { check, ok } from "./harness.mjs";
import { openApp } from "./pageserve.mjs";

export async function run() {
  const app = await openApp({ wait: 1800 });
  if (app.skip) {
    ok(
      "langlayout: a built application and a browser are needed — the skip names what was absent",
      /no dist\/|chrom|browser/i.test(app.skip),
      app.skip,
    );
    return;
  }
  const { page, close } = app;
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message)));
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator("main .cm-content").first().click({ timeout: 15_000 }).catch(() => {});
    await page.keyboard.press("Control+f");
    await page.waitForTimeout(500);
    const panel = await page.evaluate(() => {
      const search = document.querySelector(".cm-search");
      if (!search) return null;
      const first = search.querySelector("input");
      const last = [...search.querySelectorAll("button")].at(-1);
      return {
        htmlDir: document.documentElement.dir,
        direction: getComputedStyle(search).direction,
        inputX: first ? Math.round(first.getBoundingClientRect().x) : null,
        closeX: last ? Math.round(last.getBoundingClientRect().x) : null,
      };
    });
    ok("the find panel opened", !!panel);
    check("in a Hebrew window the page is right-to-left", panel?.htmlDir, "rtl");
    check("and the find panel reads right-to-left with it", panel?.direction, "rtl");
    ok(
      "so its search field starts on the right, not the left",
      panel?.inputX != null && panel.inputX > 1440 / 2,
      `input at x=${panel?.inputX}`,
    );

    // Two more interface labels that were English literals in the Hebrew window.
    const badge = await page.locator("#engine-badge").getAttribute("title");
    ok(
      "the engine badge's tooltip is in Hebrew",
      /[\u0590-\u05FF]/.test(badge ?? ""),
      badge ?? "(no title)",
    );
    await page.keyboard.press("Escape");
    await page.locator("main .cm-content").first().click({ timeout: 15_000 }).catch(() => {});
    await page.keyboard.press("Control+Alt+Shift+m");
    await page.waitForTimeout(500);
    const minimap = await page.evaluate(() => {
      const m = document.getElementById("minimap");
      return m ? m.getAttribute("aria-label") : null;
    });
    ok(
      "the minimap's accessible name is in Hebrew",
      /[\u0590-\u05FF]/.test(minimap ?? ""),
      minimap ?? "(no minimap)",
    );
  } finally {
    check("the page did not throw while the panel was opened", errors, []);
    await close();
  }
}
