// Direction: an English document reads left to right (TEST-STAGES 3 G).
//
//   node test/rules/direction.mjs
//
// # Why
//
// UAT 30: *"An english ksav doc open RTL. It should be LTR."* UAT 31: *"The
// right align button is the one on the left … I even tried setting LTR in
// settings, but it did not work."* Every other browser rule opens Hebrew, so
// nothing asked what the window does with a document in English. This imports
// three corpus documents through File ▸ Import from Org in the built app — one
// English (`photography2`), one Hebrew (`gittin-perek-1`), one Hebrew with English
// inside it (`synth-mixed-rtl-ltr`) — and asks, of each:
//
//   1. the source pane is laid out in the document's direction: its `dir`
//      attribute and its computed `direction`;
//   2. the preview reads in that direction too, once a compile of this
//      document has landed (until then it shows the last one's pages);
//   3. the caret after a typed word sits past its last letter, on the side the
//      line runs to: right of it in an English line, left of it in a Hebrew
//      one (UAT 8);
//
// and, once:
//
//   4. the alignment row reads left, centre, right from left to right: the
//      button that aligns left is the leftmost (UAT 31);
//   5. Settings ▸ Direction, changed by hand on the Hebrew document, turns the
//      source pane over (UAT 31's second half).
//
// # mutants: the check goes red when —
//
//   - the product as it is (2026-12-14): see TEST-STAGES.md 3 for the count and
//     `expected.mjs` for any listed issue;
//   - an imported document's direction is not read off its text:
//     `mostlyHebrew` in `interchange.ts` answers yes for everything. The English document opens
//     right to left, as UAT 30 found it. Executable: `node test/mutants.mjs
//     direction` (needs `KSAV_CHROMIUM`; rebuilds the bundle);
//   - a listed line in `expected.mjs` for this runner is deleted: the check it
//     covered is a new break and `judge` is red.

import { readFileSync } from "node:fs";
import path from "node:path";
import { judge } from "./expected.mjs";
import { CORPUS_FOLDER } from "./corpus.mjs";
import { openApp } from "../pageserve.mjs";
import { loadFactor, showPreview } from "./window.mjs";

const DOCS = [
  { name: "photography2", dir: "ltr", word: "plain" },
  { name: "gittin-perek-1", dir: "rtl", word: "אבג" },
  { name: "synth-mixed-rtl-ltr", dir: "rtl", word: "אבג" },
];

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `direction · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} direction · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** The import dialog answers with `window.__next` (bytes and a name). */
const DIALOG = () => {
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

/** What the page says about direction, read in the page. */
const READ = () => {
  const content = document.querySelector("[data-pane] .cm-content");
  const view = content?.cmView?.rootView?.view;
  const hosts = [...document.querySelectorAll(".preview-host"), document.getElementById("preview-modal-body")].filter(Boolean);
  const previews = hosts.map((p) => getComputedStyle(p).direction);
  return {
    attr: content?.getAttribute("dir") ?? null,
    computed: content ? getComputedStyle(content).direction : null,
    previews,
    text: view?.state.doc.toString() ?? null,
  };
};

/**
 * The caret against the last letter before it, in screen pixels: `side` is
 * `right` when the caret is right of the letter's middle.
 */
const CARET = () => {
  const view = document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view;
  if (!view) return null;
  const head = view.state.selection.main.head;
  const caret = document.querySelector("[data-pane] .cm-cursor")?.getBoundingClientRect();
  const letter = view.coordsAtPos(head - 1, 1);
  if (!caret || !letter) return { head, caret: !!caret, letter: !!letter };
  const mid = (letter.left + letter.right) / 2;
  return { side: caret.left > mid ? "right" : "left", caretX: Math.round(caret.left), mid: Math.round(mid) };
};

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ direction: no app to open: ${app.skip}`);
  process.exit(1);
}
const context = await app.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
await context.addInitScript(() => localStorage.setItem("ksav.onboarded", "1"));
// A large English document (photography2) is 276 KB; under a loaded machine
// the default 20 s compile budget can expire before its pages land, which
// would make this a timing check rather than a direction one.
await context.addInitScript(() => {
  const s = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
  s.compileBudgetS = 120;
  localStorage.setItem("ksav.settings", JSON.stringify(s));
});
await context.addInitScript(DIALOG);
const errors = [];
const page = await context.newPage();
page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
page.on("dialog", (d) => void d.accept().catch(() => {}));
await page.goto(app.origin, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);

async function fileMenu(id) {
  await page.keyboard.press("Escape");
  if (await page.locator('#shell-menubar[data-folded="folded"]').count()) await page.click(".shell-menu-btn");
  await page.click('.menu[data-menu="file"] .menu-btn', { timeout: 10_000 });
  await page.locator(`.menu-item[data-action="${id}"]`).first().click({ timeout: 10_000 });
}

async function importDoc(name) {
  const bytes = [...readFileSync(path.join(CORPUS_FOLDER, `${name}.org`))];
  await page.evaluate((n) => (window.__next = n), { name: `${name}.org`, bytes });
  await fileMenu("importOrg");
  const landed = await page
    .waitForFunction(() => (document.getElementById("status")?.textContent ?? "").startsWith("יובא"), null, { timeout: 20_000 })
    .then(() => true, () => false);
  await page.evaluate(() => (window.__next = null));
  await page.waitForTimeout(2500);
  return landed;
}

try {
  for (const doc of DOCS) {
    if (!(await importDoc(doc.name))) {
      record(`${doc.name} · imports`, false, await page.evaluate(() => document.getElementById("status")?.textContent ?? ""));
      continue;
    }
    // Open a real preview pane, the way the writer does — split the box and set
    // the new box to preview. (The floating 📄 button is display:none at this
    // width, so clicking it only timed out; the old check then read the hidden
    // modal, which carried the direction of whatever had compiled last.)
    await showPreview(page, { load: await loadFactor(page) });
    const shaped = await page
      .waitForFunction(
        (dir) => {
          const hosts = [...document.querySelectorAll(".preview-host")];
          return hosts.length > 0 && hosts.every((h) => h.querySelector(".page") && getComputedStyle(h).direction === dir);
        },
        doc.dir,
        { timeout: 150_000 },
      )
      .then(() => true, () => false);
    const r = await page.evaluate(READ);
    await page.keyboard.press("Escape");
    record(`${doc.name} · the source pane is ${doc.dir}`, r.attr === doc.dir && r.computed === doc.dir, `dir="${r.attr}", computed ${r.computed}`);
    record(
      `${doc.name} · the preview reads ${doc.dir}`,
      shaped && r.previews.length > 0 && r.previews.every((d) => d === doc.dir),
      `${r.previews.length ? `previews: ${r.previews.join(", ")}` : "no preview pane"}${shaped ? "" : " (the preview's pages did not land in that direction)"}`,
    );

    // The caret after a word typed at the end of the first line.
    await page.locator("[data-pane] .cm-content").first().click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(doc.word);
    await page.waitForTimeout(400);
    const c = await page.evaluate(CARET);
    const want = doc.dir === "ltr" ? "right" : "left";
    record(
      `${doc.name} · the caret sits past the last letter typed`,
      c?.side === want,
      c?.side ? `caret at x=${c.caretX}, letter's middle at ${c.mid}: ${c.side} of it, wants ${want}` : `not measured: ${JSON.stringify(c)}`,
    );
    for (let i = 0; i < doc.word.length + 2; i++) await page.keyboard.press("Backspace");
  }

  // ---- the alignment row ----
  await page.click('.ribbon-tab[data-tab="home"]').catch(() => {});
  await page.waitForTimeout(300);
  const xs = await page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll(".tb-align-btn[data-align]")]
        .filter((b) => b.getBoundingClientRect().width > 0)
        .map((b) => [b.getAttribute("data-align"), Math.round(b.getBoundingClientRect().left)]),
    ),
  );
  record(
    "the align-left button is left of centre, centre left of align-right",
    xs.left !== undefined && xs.left < xs.center && xs.center < xs.right,
    `x: ${JSON.stringify(xs)}`,
  );

  // ---- Settings ▸ Direction, by hand, on the Hebrew document ----
  await importDoc("gittin-perek-1");
  await page.locator('[data-chip="settings"]').first().click({ timeout: 5000 });
  const sel = page.locator("#settings-drawer select").filter({ has: page.locator('option[value="ltr"]') }).first();
  const set = await sel.selectOption("ltr", { timeout: 5000 }).then(() => true, (e) => String(e?.message ?? e).split("\n")[0]);
  await page.waitForTimeout(800);
  const after = await page.evaluate(READ);
  record(
    "Settings ▸ Direction ▸ LTR turns the source pane over",
    set === true && after.attr === "ltr" && after.computed === "ltr",
    set === true ? `dir="${after.attr}", computed ${after.computed}` : `no direction control: ${set}`,
  );
  await page.keyboard.press("Escape");

  record("nothing threw", errors.length === 0, errors.join(" | "));
} catch (e) {
  record("the walk finished", false, String(e?.message ?? e).split("\n")[0]);
} finally {
  await page.close().catch(() => {});
  await app.close();
}

const red = judge("direction", results, { complete: true });
console.log(`\ndirection: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red`);
process.exit(red ? 1 : 0);
