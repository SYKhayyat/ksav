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
import { chord } from "./app.mjs";
import path from "node:path";

/** The file dialog, answered by the check: `window.__next` is the file to give. */
export const ANSWER_FILE_DIALOG = () => {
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
export async function openWindow(app, { width = 1440, height = 900, lang = null, init = [] } = {}) {
  const context = await app.browser.newContext({ viewport: { width, height }, serviceWorkers: "block" });
  try {
    await context.addInitScript(() => localStorage.setItem("ksav.onboarded", "1"));
    if (lang) {
      await context.addInitScript((l) => {
        if (!localStorage.getItem("ksav.settings")) localStorage.setItem("ksav.settings", JSON.stringify({ lang: l }));
      }, lang);
    }
    await context.addInitScript(ANSWER_FILE_DIALOG);
    // `init`: scripts a rule needs in the page before the app's own run.
    for (const script of init) await context.addInitScript(script);
    const errors = [];
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
    page.on("dialog", (d) => void d.accept().catch(() => {}));
    await page.goto(app.origin, { waitUntil: "networkidle" });
    await page.waitForTimeout(1500);
    return { context, page, errors, close: () => context.close().catch(() => {}) };
  } catch (e) {
    // A window that never opened must not keep its browser context alive.
    await context.close().catch(() => {});
    throw e;
  }
}

/** Pick an item of the File menu by its action id, unfolding the menu bar first. */
/**
 * Clicks that had to be made twice, for the fences that say so out loud.
 *
 * A helper that retries keeps a fence green through machine load, which is right —
 * but a retry is still something that went wrong, and a suite where the same click
 * needs three tries on every push is one that will one day need four. So every
 * retry is counted, and a rule records `no click needed a second try`: a check that
 * may only fall, which turns flakiness into a number on the wall.
 */
let RETRIES = 0;

/** How many clicks a helper had to make twice (or more) in this process. */
export function retries() {
  return RETRIES;
}

export async function fileMenu(page, id) {
  // A click on the menu button can land while the page is still busy with the
  // last document and toggle nothing, so the menu is opened again, up to three
  // times, until the item shows.
  // The File button can be hidden too: the bar folded again between the ☰
  // press and the click (seen three times on a fresh window, 2026-12-15). So
  // the File click is retried as well, and the last failure says what the bar
  // showed.
  //
  // A retry that says nothing keeps the fence green and leaves the cause a
  // rumour (#459): the first press that fails logs the two facts that tell the
  // two known races apart — the status line (still the previous document's
  // line means the menu is waiting on the app) and the bar's `data-folded`
  // (`folded` means the bar folded between the ☰ press and the File click, and
  // the re-press is the right answer).
  const item = page.locator(`.menu-item[data-action="${id}"]`).first();
  for (let attempt = 1; ; attempt++) {
    await page.keyboard.press("Escape");
    if (await page.locator('#shell-menubar[data-folded="folded"]').count()) await page.click(".shell-menu-btn");
    const opened = await page.click('.menu[data-menu="file"] .menu-btn', { timeout: 5_000 }).then(() => true, () => false);
    const shown = opened && (await item.waitFor({ state: "visible", timeout: 5_000 }).then(() => true, () => false));
    if (shown) {
      if (attempt > 1) RETRIES++; // the menu took a second press: counted once, not hidden
      break;
    }
    const state = await page.evaluate(() => ({
      status: document.getElementById("status")?.textContent?.trim() ?? "",
      folded: document.getElementById("shell-menubar")?.dataset.folded ?? "(no bar)",
    }));
    if (attempt === 1)
      console.log(`  ↻ fileMenu: "${id}" did not show on the first press — status: ${JSON.stringify(state.status)}; menubar: ${JSON.stringify(state.folded)}`);
    if (attempt === 3) {
      const bar = await page.evaluate(() => ({
        bars: document.querySelectorAll("#shell-menubar").length,
        folded: document.getElementById("shell-menubar")?.dataset.folded ?? "(no bar)",
        toggle: document.querySelector(".shell-menu-btn")?.getAttribute("aria-expanded") ?? "(no ☰)",
      }));
      throw new Error(`fileMenu: ${opened ? `the File menu opened but has no visible ${id}` : "the File button never took a click"} after 3 tries; first press: ${JSON.stringify(state)}; the bar: ${JSON.stringify(bar)}`);
    }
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

/**
 * Show the preview the way a writer opens one: split the box, set the new
 * box's mode to preview. A fresh window is the source alone (decisions/
 * 2026-11-23, "preview and source are not in the default"), and its 📄 button
 * is hidden there, so a check that only pressed 📄 counted the hidden floating
 * preview's page slots, which are never drawn. The 📄 button is still the route
 * on a window too narrow to show the split buttons.
 */
/**
 * How slow this machine is, right now, as a multiplier on this fence's own waits.
 *
 * A fixed 10 seconds assumes an idle box. On 2026-12-15 five corpus documents
 * timed out in one run and every one of them was green alone — the machine was
 * busy, not the product. So a rule measures a reference cost in the page it is
 * about to drive and multiplies its waits by the ratio: load moves the
 * measurement and the work together, and the ratio survives it.
 *
 * Clamped between 1 and 6, so a wild reading cannot buy a ten-minute wait.
 */
export async function loadFactor(page) {
  const ms = await page.evaluate(() => {
    const t0 = performance.now();
    let x = 0;
    for (let i = 0; i < 300_000; i++) x = (x + (i % 7)) | 0;
    return performance.now() - t0 + (x & 0);
  });
  // A few milliseconds on an idle machine; the divisor is the reference, not a budget.
  return Math.min(6, Math.max(1, ms / 4));
}

export async function showPreview(page, { load = 1 } = {}) {
  if (await page.locator(".preview-host").count()) return;
  // 20 s, not 10: these three clicks are on a window that is still compiling the
  // document it just imported, and a big document under another browser's load
  // took the split buttons past ten (2026-12-15: five of fifteen corpus
  // documents timed out in one run, each green in a run of its own).
  const wait = Math.round(20_000 * load);
  const split = page.locator('[data-pane-act="split-across"]').first();
  if (await page.locator('[data-pane-act="menu"]').count()) {
    // The split menu row lives in ⋯, and inserts the new box beside the one it
    // splits; the notes box can be the last box in the DOM already, so its mode
    // button is not the new box's button. Remember the boxes there were and use
    // the one that appeared.
    const before = await page.locator("[data-node]").evaluateAll((els) => els.map((e) => e.getAttribute("data-node")));
    await page.locator('[data-pane-act="menu"]').first().click({ timeout: wait });
    await page.locator('.pane-menu [data-pane-act="split-across"]').first().click({ timeout: wait });
    const added = await page.evaluate((ids) => {
      const node = [...document.querySelectorAll("[data-node]")].find(
        (n) => !ids.includes(n.getAttribute("data-node")) && n.querySelector('[data-ml="mode"]'),
      );
      return node ? node.getAttribute("data-node") : null;
    }, before);
    const mode = added
      ? page.locator(`[data-node="${added}"] [data-ml="mode"]`).first()
      : page.locator('[data-ml="mode"]').last();
    await mode.click({ timeout: wait });
    await page.locator('[data-ml-mode="preview"]').first().click({ timeout: wait });
    await page.locator(".preview-host").first().waitFor({ timeout: wait });
    return;
  }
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
    return {
      pages: pages.length,
      hidden: pages.filter((p) => p.hidden).length,
      // Drawn: holds its SVG. A page slot can exist before (or without) its drawing.
      drawn: pages.filter((p) => p.querySelector("svg")).length,
      text: (host.textContent ?? "").trim().slice(0, 120),
    };
  });
  return counted.find((c) => c.pages > 0) ?? counted[0] ?? { pages: 0, hidden: 0, text: "(no preview on the window)" };
};

/** Wait until the preview has pages and the count holds for `still` seconds. */
export async function settledPreview(page, { still = 4, limit = 180_000, load = 1 } = {}) {
  limit = Math.round(limit * load);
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

/** Do one command the way a writer would (see `press`). `@escape` presses Escape. */
export async function act(page, reg, id) {
  if (id === "@escape") return page.keyboard.press("Escape");
  return press(page, reg, id);
}


/**
 * The writer's ways in to one command, each on its own: `key`, `button` (on the
 * window), `menu` (the menu that holds it), `palette` (the action palette,
 * Mod-k). Each resolves to `{ pressed }`, or to null when the command has
 * no such way in. The menu route adds `menu: { under }`, naming what covers the
 * menu when a writer's click would not land on it.
 */
export const ROUTES = {
  async key(page, reg, id) {
    if (!reg.keys[id]) return null;
    await page.keyboard.press(chord(reg.keys[id]));
    return { pressed: true };
  },
  async button(page, reg, id) {
    // On the window, not only drawn: a closed drawer waits off the window and
    // keeps its rows (the ribbon customizer lists every command), and a click
    // there is not a writer's click.
    const doors = page.locator(`[data-action="${id}"]:visible`);
    const view = page.viewportSize();
    for (let k = 0, n = await doors.count(); k < n; k++) {
      const b = await doors.nth(k).boundingBox().catch(() => null);
      if (b && b.x >= 0 && b.y >= 0 && b.x + b.width <= view.width && b.y + b.height <= view.height)
        return doors.nth(k).click({ timeout: 2000 }).then(() => ({ pressed: true }), () => ({ pressed: false }));
    }
    return null;
  },
  async menu(page, reg, id) {
    // A menu the writer opens must be in front of what is already open (the
    // rule styles.css states over its z-index scale), or its rows are drawn
    // and cannot be pressed.
    if (await page.locator('#shell-menubar[data-folded="folded"]').count()) await page.click(".shell-menu-btn", { timeout: 2000 }).catch(() => {});
    // The built placement table's menu for this command (#413): read from the
    // registry the rule already loaded, not from a regex over the source. A
    // door to a registry command is drawn in the command's menu instead
    // (`placed`), so the writer who does not find it there looks in the other
    // menus.
    const home = reg.menus?.[id];
    const others = await page.locator(".menu[data-menu]").evaluateAll((ms) => ms.map((m) => m.dataset.menu));
    let under = null;
    for (const menu of home ? [home, ...others.filter((m) => m !== home)] : others) {
      const btn = page.locator(`.menu[data-menu="${menu}"] .menu-btn`).first();
      under = await coveredBy(btn);
      if (under) break;
      await btn.click({ timeout: 2000 }).catch(() => {});
      const row = page.locator(`.menu-item[data-action="${id}"]`).first();
      if (await row.isVisible().catch(() => false)) {
        // A row greyed out with its reason on screen is the menu saying no.
        if (await row.getAttribute("disabled")) {
          const why = await row.getAttribute("title");
          await page.keyboard.press("Escape");
          return { pressed: false, menu: { disabled: why || "greyed out" } };
        }
        // A long menu scrolls inside its list (Tools: 860 px in 538 at
        // 1366×768); the writer scrolls to the row before pressing it.
        await row.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
        under = await coveredBy(row);
        if (!under) return row.click({ timeout: 2000 }).then(() => ({ pressed: true, menu: {} }), () => ({ pressed: false, menu: {} }));
        break;
      }
      await page.keyboard.press("Escape");
    }
    await page.keyboard.press("Escape");
    return under ? { pressed: false, menu: { under } } : null;
  },
  // The action palette (Mod-k), filtered by the id. The commands drawer
  // (Mod-Shift-k) lists document commands to insert and holds no actions.
  async palette(page, reg, id) {
    await page.keyboard.press(chord(reg.keys.palette));
    return page.locator("#palette-input").fill(id, { timeout: 2000 })
      .then(() => page.locator(`#palette-list [data-action="${id}"]`).first().click({ timeout: 2000 }))
      .then(() => ({ pressed: true }), async () => { await page.keyboard.press("Escape"); return { pressed: false }; });
  },
};

/**
 * Press one command the way a writer reaches it: the first of `ROUTES` that
 * has a way in, in the order a writer reaches for them.
 */
export async function press(page, reg, id) {
  for (const route of [ROUTES.key, ROUTES.button, ROUTES.menu]) {
    const done = await route(page, reg, id);
    if (done) return done;
  }
  return ROUTES.palette(page, reg, id);
}

/** What covers the middle of `loc`, or null when the writer's click lands on it. */
async function coveredBy(loc) {
  const b = await loc.boundingBox().catch(() => null);
  if (!b) return null;
  return loc.evaluate((t, [x, y]) => {
    const e = document.elementFromPoint(x, y);
    if (!e || t.contains(e)) return null;
    const host = e.closest("[id]");
    return `${t.textContent.trim()} is under ${host ? "#" + host.id : e.tagName.toLowerCase()}`;
  }, [b.x + b.width / 2, b.y + b.height / 2]).catch(() => null);
}


// The settings drawer, shared by `reload.mjs` (4 D) and `pagesetup.mjs` (4 C).

/** Open the settings drawer through the File menu, as a writer does. */
/**
 * Where a box found by `selector` is: on the window, and what a click at its
 * middle lands on. A popup has no id of its own — the registry names the class
 * it wears — so this takes the selector, not an id.
 *
 * Returns "" when the box is where it should be, else what is wrong.
 */
export const placeOf = (page, selector) =>
  page.evaluate((selector) => {
    const box = document.querySelector(selector);
    if (!box) return "no box";
    const r = box.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return "not shown";
    const W = window.innerWidth;
    const H = window.innerHeight;
    const out = [];
    if (r.left < -1 || r.top < -1 || r.right > W + 1 || r.bottom > H + 1) {
      out.push(
        `runs off the window (${Math.round(r.left)},${Math.round(r.top)})–(${Math.round(r.right)},${Math.round(r.bottom)}) of ${W}×${H}`,
      );
    }
    const cx = Math.min(Math.max((r.left + r.right) / 2, 0), W - 1);
    const cy = Math.min(Math.max((r.top + r.bottom) / 2, 0), H - 1);
    const top = document.elementFromPoint(cx, cy);
    if (top && !box.contains(top)) out.push(`under ${top.id ? "#" + top.id : top.className || top.tagName}`);
    return out.join("; ");
  }, selector);

export async function openDrawer(page) {
  await page.keyboard.press("Escape");
  const open = () => page.evaluate(() => !!document.getElementById("settings-drawer")?.classList.contains("open"));
  if (await open()) return;
  await page.locator(".ribbon-head > .ribbon-file[data-backstage]").click({ timeout: 10_000 });
  await page.locator('.backstage-tab[data-section="settings"]').click({ timeout: 10_000 });
  await page.waitForFunction(() => document.getElementById("settings-drawer")?.classList.contains("open"), null, {
    timeout: 10_000,
  });
  await page.waitForTimeout(300);
}

/**
 * Every control in the drawer, keyed `name` or `name#n` when a name repeats.
 * A checkbox reads as "on"/"off", anything else as its value.
 */
export const READ_DRAWER = () => {
  const out = {};
  const seen = {};
  for (const c of document.querySelectorAll("#settings-drawer [data-setting]")) {
    const name = c.getAttribute("data-setting");
    const n = (seen[name] = (seen[name] ?? 0) + 1);
    const key = n === 1 ? name : `${name}#${n}`;
    const kind = c.tagName === "INPUT" ? c.type : c.tagName.toLowerCase();
    const value = kind === "checkbox" ? (c.checked ? "on" : "off") : String(c.value ?? "");
    out[key] = { kind, value };
  }
  return out;
};

/**
 * Change one control to a value it does not have, through its own events.
 * Returns the value asked for, or null when there is no other value to ask.
 */
export const CHANGE_CONTROL = (key) => {
  const [name, nth] = key.split("#");
  const all = [...document.querySelectorAll("#settings-drawer [data-setting]")].filter(
    (c) => c.getAttribute("data-setting") === name,
  );
  const c = all[(Number(nth) || 1) - 1];
  if (!c) return null;
  const fire = () => {
    c.dispatchEvent(new Event("input", { bubbles: true }));
    c.dispatchEvent(new Event("change", { bubbles: true }));
  };
  if (c.tagName === "SELECT") {
    const other = [...c.options].find((o) => o.value !== c.value && !o.disabled);
    if (!other) return null;
    c.value = other.value;
    fire();
    return other.value;
  }
  if (c.type === "checkbox") {
    c.checked = !c.checked;
    fire();
    return c.checked ? "on" : "off";
  }
  if (c.type === "number" || c.type === "range") {
    const step = Number(c.step) > 0 ? Number(c.step) : 1;
    const min = c.min === "" ? -Infinity : Number(c.min);
    const max = c.max === "" ? Infinity : Number(c.max);
    const now = c.value === "" ? (Number.isFinite(min) ? min : 0) : Number(c.value);
    let next = now + step <= max ? now + step : now - step;
    if (next < min) return null;
    // Step arithmetic in floats: 0.1 + 0.2 is not 0.3, and the box would say so.
    next = Number(next.toFixed(6));
    c.value = String(next);
    fire();
    return c.value;
  }
  if (c.type === "text" || c.tagName === "TEXTAREA" || c.type === "search" || c.type === "") {
    c.value = c.value === "ksav" ? "ksav two" : "ksav";
    fire();
    return c.value;
  }
  return null;
};
