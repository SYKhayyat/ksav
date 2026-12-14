// A box that shuts the page is a dialog, and says so (TEST-STAGES 4 E, #399).
//
//   node test/rules/dialogs.mjs
//
// # Why
//
// A screen reader tells the writer that a dialog opened only when the box
// carries `role="dialog"`. It treats the page behind as shut only with
// `aria-modal="true"`, and it can say which dialog only when the box has a name.
// A box drawn over a dimmed page that carries none of the three is, to that
// writer, focus jumping somewhere unnamed. Tests that wait for "a dialog
// opened" cannot see it either (#399, met while writing `fileactions.mjs`).
//
// # What it does
//
// It opens the built app. Then two passes.
//
//   1. **Opened by the writer's doors.** Each modal an action opens (the
//      palette, the switcher, the arrangements, the history, a form that asks
//      for a name), run by its shipped key or, with none, through the palette,
//      and the welcome on a first visit. With the box open, focus must be inside
//      it (#401: elsewhere, typing goes into the document behind), and inside a
//      `role="dialog"` with `aria-modal="true"` and a non-empty name
//      (`aria-label`, or the text of `aria-labelledby`). That is what a screen
//      reader announces as focus enters.
//   2. **Every overlay in the page.** Every `.overlay` the app has built, open
//      or not, is checked for the same three. A box that only rare state opens
//      (the notes chooser, the places chooser, the refresh panel, the preview)
//      is still built at startup by `overlayPanel`, so its attributes can be read
//      without staging that state.
//
// The dialog role may sit on the overlay or on its box (its first child). The
// name and `aria-modal` must sit on the same element as the role.
//
// # mutants: the check goes red when —
//
//   - the product as it is (2026-12-14): no overlay carries any of the three,
//     and those 45 checks are listed in `expected.mjs` under #399; the
//     switcher, the arrangements and the history leave focus in the document,
//     listed under #401. When #399 is
//     fixed, the mutant to add is the attributes taken out of `overlayPanel()`
//     in `panels.ts`;
//   - a listed line in `expected.mjs` for this runner is deleted: the check it
//     covered is a new break and `judge` is red.

import { judge } from "./expected.mjs";
import { chord, registry } from "./app.mjs";
import { openApp } from "../pageserve.mjs";

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `dialogs · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} dialogs · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** Role, modality and name of a dialog element, read in the page. */
const READ = (where) => {
  const nameOf = (e) => {
    const label = (e.getAttribute("aria-label") ?? "").trim();
    if (label) return label;
    const ids = (e.getAttribute("aria-labelledby") ?? "").split(/\s+/u).filter(Boolean);
    return ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ").trim();
  };
  const describe = (e) => ({
    role: e.getAttribute("role"),
    modal: e.getAttribute("aria-modal"),
    name: nameOf(e),
  });
  const of = (overlay) => {
    const box = overlay.firstElementChild;
    const d = overlay.getAttribute("role") === "dialog" ? overlay : box?.getAttribute("role") === "dialog" ? box : overlay;
    return { id: overlay.id, ...describe(d) };
  };
  if (where === "focus") {
    const f = document.activeElement;
    const d = f?.closest?.('[role="dialog"]');
    const overlay = f?.closest?.(".overlay, #welcome");
    return { inside: overlay?.id ?? null, focus: f ? `${f.tagName.toLowerCase()}${f.id ? `#${f.id}` : ""}` : null, ...(d ? describe(d) : { role: null, modal: null, name: "" }) };
  }
  return [...document.querySelectorAll(".overlay")].map(of);
};

const judgeOne = (label, d) => {
  record(`${label} · is a dialog`, d.role === "dialog", `role is ${d.role ?? "missing"}`);
  record(`${label} · shuts the page behind (aria-modal)`, d.modal === "true", `aria-modal is ${d.modal ?? "missing"}`);
  record(`${label} · has a name`, d.name.length > 0, "no aria-label, and no aria-labelledby with text");
};

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ dialogs: no app to open: ${app.skip}`);
  process.exit(1);
}
const { page } = app;
const errors = [];
page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
page.on("dialog", (d) => {
  errors.push(`a ${d.type()} dialog: ${d.message().slice(0, 120)}`);
  d.dismiss().catch(() => {});
});
await page.setViewportSize({ width: 1440, height: 900 });

const { keys } = await registry();

/**
 * The doors: each modal a writer opens, the overlay it opens, and the action
 * that opens it. The action is run by its shipped key when it has one, and
 * through the palette (Ctrl+K, its id typed, its row clicked) otherwise: the
 * door every action has.
 */
const DOORS = [
  ["palette", "palette"],
  ["switcher", "switcher"],
  ["arrangement", "arrangement"],
  ["history-modal", "history"],
  ["form-modal", "renameDoc"],
];

/** Run an action the way a writer can; the words of how, or null. */
async function run(id) {
  await page.locator("[data-pane] .cm-content").first().click({ timeout: 5000 }).catch(() => {});
  if (keys[id]) {
    await page.keyboard.press(chord(keys[id]));
    return `key ${keys[id]}`;
  }
  await page.keyboard.press(chord(keys.palette));
  await page.locator("#palette-input").fill(id, { timeout: 5000 });
  const row = page.locator(`#palette-list [data-action="${id}"]`).first();
  const ok = await row.click({ timeout: 5000 }).then(() => true, () => false);
  return ok ? `the palette's ${id} row` : null;
}

try {
  // The switcher lists the open documents and opens only for two or more.
  await run("newDoc");
  await page.waitForTimeout(800);
  for (const [overlay, id] of DOORS) {
    const label = id;
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    const how = await run(id);
    if (!how) {
      record(`${label} · has a door to open it`, false, `no key for ${id}, and no palette row`);
      continue;
    }
    await page.waitForTimeout(500);
    const open = await page.evaluate((id) => document.getElementById(id)?.classList.contains("open") ?? false, overlay);
    record(`${label} · opens (${how})`, open, `#${overlay} is not .open after ${how}`);
    if (!open) continue;
    const f = await page.evaluate(READ, "focus");
    record(`${label} · focus is inside the box`, f.inside === overlay, `focus is on ${f.focus}, inside ${f.inside ?? "no overlay"}`);
    judgeOne(label, f);
  }
  await page.keyboard.press("Escape");

  // ---- every overlay the app built
  const all = await page.evaluate(READ, "all");
  record("the app builds overlays", all.length > 0, "no .overlay in the page");
  for (const d of all) judgeOne(`#${d.id} (built)`, d);

  // ---- the welcome, on a first visit
  const context = await app.browser.newContext({ viewport: { width: 1440, height: 900 } });
  const first = await context.newPage();
  first.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
  await first.goto(app.origin, { waitUntil: "networkidle" });
  const shown = await first.waitForSelector("#welcome", { timeout: 8000 }).then(() => true, () => false);
  record("welcome · shows on a first visit", shown, "no #welcome within 8 s");
  if (shown) {
    await first.waitForTimeout(400);
    const w = await first.evaluate(() => {
      const o = document.getElementById("welcome");
      const box = o.firstElementChild;
      const d = o.getAttribute("role") === "dialog" ? o : box?.getAttribute("role") === "dialog" ? box : o;
      const label = (d.getAttribute("aria-label") ?? "").trim();
      const ids = (d.getAttribute("aria-labelledby") ?? "").split(/\s+/u).filter(Boolean);
      const name = label || ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ").trim();
      return { role: d.getAttribute("role"), modal: d.getAttribute("aria-modal"), name };
    });
    judgeOne("welcome", w);
  }
  await context.close();

  record("nothing threw", errors.length === 0, errors.join("; "));
} finally {
  await app.close();
}

const red = judge("dialogs", results, { complete: true });
const passed = results.filter((r) => r.ok).length;
console.log(`\ndialogs: ${results.length} checks, ${passed} pass, ${red} red`);
process.exit(red ? 1 : 0);
