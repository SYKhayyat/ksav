// Every setting a writer changes is still changed after a reload (TEST-STAGES 4 D).
//
//   node test/rules/reload.mjs
//
// # Why
//
// #385 was a reload that came back with no toolbar and the wrong language, and
// it had a fence of its own written with the fix (`previewboot.test.mjs`). That
// fence holds one path: one window arrangement, one setting. The rule behind it
// is wider: **what a writer set is what they get back.** A checkbox that unticks
// itself on the next start is a setting the writer has to make every morning, and
// nothing in the gate asked it of any control but the language and the panes.
//
// So this file asks it of every control in the settings drawer. The list is the
// drawer's own: every element carrying `data-setting`, the stable name each row
// builder in `settingsdrawer.ts` gives its control. A row added to the drawer is
// checked without a line here changing.
//
// # What it does
//
//   1. open a fresh window, open the drawer, read every control's value;
//   2. change each control to a value it does not have, the way a writer does
//      (tick or untick, the next option, one step up or down, a word typed),
//      through the control's own events, so the row's handler does the write;
//   3. read the drawer again: this is what the writer set;
//   4. reload, open the drawer, read it once more.
//
// Two checks per control, and a third for an app setting:
//
//   - **takes**: after the change the control shows the new value. A control
//     that springs back as it is changed is a control that cannot be set.
//   - **survives**: after the reload it shows what the writer set.
//   - **agrees** (TEST-STAGES 4 C): before the reload, a control whose name is
//     a key of the stored settings (`ksav.settings`) shows the stored value.
//     The drawer claims to hold no second opinion; this asks it.
//
// Page-setup rows write to the open document (B26) and the rest to the app's
// settings; the reload reopens the same document, so both halves must hold.
//
// # mutants: the check goes red when —
//
//   - `src/settings.ts` stops writing the settings it is given (`saveSettings`
//     returns before its `localStorage.setItem`). Every app setting then takes
//     and does not survive. Executable: `node test/mutants.mjs reload` (needs
//     `KSAV_CHROMIUM`; rebuilds the bundle, since this measures the built app).
//   - the product as it is (2026-12-14): 264 checks, 262 pass; the two that
//     fail are #400's (minimap), listed in `expected.mjs`, and each was read
//     against a by-hand repro of the issue.
//   - a listed line in `expected.mjs` for this runner is deleted: the check it
//     covered is a new break and `judge` is red.

import { judge } from "./expected.mjs";
import { openApp } from "../pageserve.mjs";

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `reload · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} reload · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** Open the settings drawer through the File menu, as a writer does. */
async function openDrawer(page) {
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
const READ = () => {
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
const CHANGE = (key) => {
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

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ reload: no app to open: ${app.skip}`);
  process.exit(1);
}
const { page, close } = app;
const errors = [];
page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
page.on("dialog", (d) => {
  errors.push(`a ${d.type()} dialog: ${d.message().slice(0, 120)}`);
  d.dismiss().catch(() => {});
});
await page.setViewportSize({ width: 1440, height: 900 });

try {
  await openDrawer(page);
  const before = await page.evaluate(READ);
  const keys = Object.keys(before);
  console.log(`  ${keys.length} controls in the settings drawer`);
  record("the drawer has controls", keys.length > 0, "no [data-setting] control in #settings-drawer");

  const asked = {};
  for (const key of keys) {
    // A write can rebuild the drawer, or close it: find the control afresh.
    await openDrawer(page);
    const want = await page.evaluate(CHANGE, key);
    if (want === null) {
      console.log(`    ${key}: no other value to set (${before[key].kind})`);
      continue;
    }
    asked[key] = want;
    await page.waitForTimeout(150);
  }
  // Settings are written at once, a document's page setup on the next save.
  await page.waitForTimeout(2500);
  await openDrawer(page);
  const set = await page.evaluate(READ);
  // The drawer against the model (4 C): every control whose name is a stored
  // setting shows what is stored. Page setup lives in the document and is not
  // in this record, so it is not asked here.
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("ksav.settings") ?? "{}"));
  for (const key of keys) {
    if (key.includes("#")) continue;
    const v = key.split(".").reduce((o, k) => (o == null ? undefined : o[k]), stored);
    if (v === undefined || (typeof v === "object" && !Array.isArray(v))) continue;
    const shown = set[key]?.value;
    const want = set[key]?.kind === "checkbox" ? (v ? "on" : "off") : Array.isArray(v) ? v.join(", ") : String(v);
    record(`${key} · the drawer agrees with the stored setting`, shown === want, `the drawer shows ${JSON.stringify(shown)}, the setting is ${JSON.stringify(v)}`);
  }
  const thrownBefore = errors.length;
  record("changing every control throws nothing", thrownBefore === 0, errors.join("; "));

  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector(".cm-content, .preview", { timeout: 30_000 });
  await page.waitForTimeout(1500);
  await openDrawer(page);
  const after = await page.evaluate(READ);
  record("the reload throws nothing", errors.length === thrownBefore, errors.slice(thrownBefore).join("; "));

  for (const key of Object.keys(asked)) {
    const was = before[key].value;
    const now = set[key]?.value;
    record(
      `${key} · takes`,
      now !== undefined && now !== was,
      now === undefined ? "the control is gone after the change" : `set to ${JSON.stringify(asked[key])}, shows ${JSON.stringify(now)}`,
    );
    // Only what took can be asked to survive; what did not is the line above.
    if (now === undefined || now === was) continue;
    const back = after[key]?.value;
    record(
      `${key} · survives a reload`,
      back === now,
      back === undefined ? "the control is gone after the reload" : `was ${JSON.stringify(now)}, came back ${JSON.stringify(back)}`,
    );
  }
} catch (e) {
  record("the window", false, String(e?.message ?? e).split("\n")[0]);
} finally {
  await close();
}

const red = judge("reload", results, { complete: true });
const passed = results.filter((r) => r.ok).length;
console.log(`\nreload: ${results.length} checks, ${passed} pass, ${red} red`);
process.exit(red ? 1 : 0);
