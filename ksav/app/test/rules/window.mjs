// A writer's window, for browser rules: past the welcome, the File menu, an
// import, the preview. (`app.mjs` holds the registry and the launch.)
//
//   const app = await openApp({ wait: 1500 });
//   const { page, errors, close } = await openWindow(app, { lang: "en" });
//   await importFile(page, "corpus/x.org", "importOrg");
//   const { pages } = await page.evaluate(PREVIEW_PAGES);
//
// New rules use this. `direction.mjs` still has its own copy, to move over when
// it is next touched. `keeping.mjs` and `fileactions.mjs` keep their own
// dialog stubs: they capture what is written, too.

import { readFileSync } from "node:fs";
import path from "node:path";

/** The file dialog, answered by the check: `window.__next` is the file to give. */
const ANSWER_FILE_DIALOG = () => {
  const input = HTMLInputElement.prototype;
  const click = input.click;
  input.click = function () {
    const n = window.__next;
    if (this.type !== "file" || !n) return click.call(this);
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(n.bytes)], n.name));
    Object.defineProperty(this, "files", { value: dt.files, configurable: true });
    this.dispatchEvent(new Event("change"));
  };
};

/**
 * A fresh window (its own storage) past the welcome, with the file dialog
 * answered by `importFile`. `lang` seeds the interface language.
 */
export async function openWindow(app, { width = 1440, height = 900, lang = null } = {}) {
  const context = await app.browser.newContext({ viewport: { width, height }, serviceWorkers: "block" });
  await context.addInitScript(() => localStorage.setItem("ksav.onboarded", "1"));
  if (lang) {
    await context.addInitScript((l) => {
      if (!localStorage.getItem("ksav.settings")) localStorage.setItem("ksav.settings", JSON.stringify({ lang: l }));
    }, lang);
  }
  await context.addInitScript(ANSWER_FILE_DIALOG);
  const errors = [];
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
  page.on("dialog", (d) => void d.accept().catch(() => {}));
  await page.goto(app.origin, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  return { context, page, errors, close: () => context.close().catch(() => {}) };
}

/** Pick an item of the File menu by its action id, unfolding the menu bar first. */
export async function fileMenu(page, id) {
  // A click on the menu button can land while the page is still busy with the
  // last document and toggle nothing, so the menu is opened again, up to three
  // times, until the item shows.
  const item = page.locator(`.menu-item[data-action="${id}"]`).first();
  for (let attempt = 1; ; attempt++) {
    await page.keyboard.press("Escape");
    if (await page.locator('#shell-menubar[data-folded="folded"]').count()) await page.click(".shell-menu-btn");
    await page.click('.menu[data-menu="file"] .menu-btn', { timeout: 10_000 });
    const shown = await item.waitFor({ state: "visible", timeout: 5_000 }).then(() => true, () => false);
    if (shown || attempt === 3) break;
  }
  await item.click({ timeout: 10_000 });
}

/**
 * Import a file through the File menu the way a writer does. Resolves to
 * `null` when the status line says it landed, else to what the status says.
 */
export async function importFile(page, file, action = "importOrg") {
  const bytes = [...readFileSync(file)];
  await page.evaluate((n) => (window.__next = n), { name: path.basename(file), bytes });
  await fileMenu(page, action);
  const landed = await page
    .waitForFunction(() => /^(יובא|Imported)/u.test(document.getElementById("status")?.textContent ?? ""), null, { timeout: 30_000 })
    .then(() => true, () => false);
  await page.evaluate(() => (window.__next = null));
  return landed ? null : await page.evaluate(() => document.getElementById("status")?.textContent ?? "");
}

/** Show the preview: the 📄 button, when the window has no preview pane. */
export async function showPreview(page) {
  const button = page.locator(".float-preview-btn").first();
  if (await button.isVisible()) await button.click({ timeout: 10_000 });
}

/**
 * The pages the preview holds and how many it hides: the preview pane's when
 * the window shows one, else the floating preview's. Run in the page.
 */
export const PREVIEW_PAGES = () => {
  const hosts = [...document.querySelectorAll(".preview-host"), document.getElementById("preview-modal-body")].filter(Boolean);
  const counted = hosts.map((host) => {
    const pages = [...host.querySelectorAll(".page[data-page]")];
    return { pages: pages.length, hidden: pages.filter((p) => p.hidden).length, text: (host.textContent ?? "").trim().slice(0, 120) };
  });
  return counted.find((c) => c.pages > 0) ?? counted[0] ?? { pages: 0, hidden: 0, text: "(no preview on the window)" };
};

/** Wait until the preview has pages and the count holds for `still` seconds. */
export async function settledPreview(page, { still = 4, limit = 180_000 } = {}) {
  let last = null;
  let held = 0;
  for (let waited = 0; waited < limit; waited += 1000) {
    const now = await page.evaluate(PREVIEW_PAGES);
    held = last && now.pages > 0 && now.pages === last.pages ? held + 1 : 0;
    last = now;
    if (held >= still) break;
    await page.waitForTimeout(1000);
  }
  return last;
}
