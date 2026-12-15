// 4 C, showing controls gives two answers: the settings drawer's page setup
// is the open document's, whichever way the document was reached.
//
// Page setup lives in the document (B26). In a fresh window, document A's
// page-setup rows are each changed, then:
// - a new document B shows the page a new document starts with, not A's;
// - back on A (`lastDoc`), the drawer shows what was set on A (and `lastDoc`
//   is asked straight after an Escape, which is #408);
// - after a reload with A open, it shows the same again.
// The rows are the drawer's `[data-setting]` controls named in `PAGE_FIELDS`
// (`src/settings.ts`), so a new page field is asked without a line here.
//
// Expected reds are in `expected.mjs` under `pagesetup`.
//
// # mutants: verified 2026-12-14 — 1 killed (`--apart`)

import { readFileSync } from "node:fs";
import { judge } from "./expected.mjs";
import { registry } from "./app.mjs";
import { openApp } from "../pageserve.mjs";
import { openWindow, act, openDrawer, READ_DRAWER, CHANGE_CONTROL } from "./window.mjs";

const SRC = readFileSync(new URL("../../src/settings.ts", import.meta.url), "utf8");
const list = /export const PAGE_FIELDS = \[([\s\S]*?)\]/u.exec(SRC)?.[1] ?? "";
const PAGE_FIELDS = [...list.replace(/\/\/.*$/gmu, "").matchAll(/"([^"]+)"/gu)].map((m) => m[1]);

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `pagesetup · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} pagesetup · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** The page-setup rows of a drawer reading. */
const page = (all) => Object.fromEntries(Object.entries(all).filter(([k]) => PAGE_FIELDS.includes(k.split("#")[0])));
/** The open document's id. Run in the page. */
const CURRENT = () => localStorage.getItem("ksav.currentDoc");

const drawer = async (p) => {
  await openDrawer(p);
  const out = page(await p.evaluate(READ_DRAWER));
  await p.keyboard.press("Escape");
  return out;
};

record("PAGE_FIELDS is read from settings.ts", PAGE_FIELDS.length > 0, "no `export const PAGE_FIELDS = [` in src/settings.ts");

const reg = await registry();
const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ pagesetup: no app to open: ${app.skip}`);
  process.exit(1);
}

try {
  const { page: p, errors, close } = await openWindow(app);
  try {
    const start = await drawer(p);
    const keys = Object.keys(start);
    console.log(`    ${keys.length} page-setup rows: ${keys.join(", ")}`);
    record("the drawer has page-setup rows", keys.length > 0, `none of ${PAGE_FIELDS.join(", ")} is a [data-setting] in the drawer`);

    const asked = [];
    for (const key of keys) {
      await openDrawer(p);
      if ((await p.evaluate(CHANGE_CONTROL, key)) !== null) asked.push(key);
      await p.waitForTimeout(150);
    }
    const setOnA = await drawer(p);
    const A = await p.evaluate(CURRENT);
    // Only rows the change took are asked of: `reload.mjs` (4 D) asks the taking.
    const moved = asked.filter((k) => setOnA[k]?.value !== start[k]?.value);
    console.log(`    changed on A: ${moved.join(", ")}`);
    record("a page-setup change takes on A", moved.length > 0, `none of ${asked.length} changed rows reads back changed: nothing below would be asked`);

    await act(p, reg, "newDoc");
    await p.waitForTimeout(1500);
    const onB = await drawer(p);
    record("newDoc opens another document", (await p.evaluate(CURRENT)) !== A, `still on ${A}`);
    for (const k of moved)
      record(`${k} · a new document starts from the new-document page, not the last one's`, onB[k]?.value === start[k]?.value,
        `B shows ${JSON.stringify(onB[k]?.value)}, a new document starts at ${JSON.stringify(start[k]?.value)}, A has ${JSON.stringify(setOnA[k]?.value)}`);

    // The drawer was just closed with Escape, so this asks #408 as well:
    // CodeMirror ignores a Tab chord for 2 s after an Escape.
    const status = () => p.evaluate(() => document.getElementById("status")?.textContent ?? "");
    await act(p, reg, "lastDoc");
    await p.waitForTimeout(1500);
    let back = await p.evaluate(CURRENT);
    record("lastDoc goes back to A straight after an Escape", back === A, `on ${back}, A is ${A}; the status line says ${JSON.stringify(await status())}`);
    // The page checks below are about page setup, not #408: once the 2 s are
    // over (the Tab itself does not end them), the same key again.
    if (back !== A) {
      await p.waitForTimeout(2100);
      await act(p, reg, "lastDoc");
      await p.waitForTimeout(1500);
      back = await p.evaluate(CURRENT);
    }
    record("lastDoc goes back to A", back === A, `on ${back}, A is ${A}; the status line says ${JSON.stringify(await status())}`);
    const backOnA = await drawer(p);
    for (const k of moved)
      record(`${k} · back on A, the drawer shows A's page`, backOnA[k]?.value === setOnA[k]?.value,
        `it shows ${JSON.stringify(backOnA[k]?.value)}, A was set to ${JSON.stringify(setOnA[k]?.value)}`);

    await p.reload({ waitUntil: "networkidle" });
    await p.waitForSelector(".cm-content", { timeout: 30_000 });
    await p.waitForTimeout(1500);
    const reloaded = await drawer(p);
    for (const k of moved)
      record(`${k} · after a reload on A, the drawer shows what the switch showed`, reloaded[k]?.value === backOnA[k]?.value,
        `the reload shows ${JSON.stringify(reloaded[k]?.value)}, the switch showed ${JSON.stringify(backOnA[k]?.value)}`);
    record("nothing threw", errors.length === 0, [...new Set(errors)].slice(0, 3).join(" | "));
  } finally {
    await close();
  }
} finally {
  await app.close();
}

const red = judge("pagesetup", results, { complete: true });
process.exit(red ? 1 : 0);
