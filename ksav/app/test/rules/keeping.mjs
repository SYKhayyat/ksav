// Keeping it: a document comes back as it was (TEST-STAGES 7 D, 7 A).
//
//   node test/rules/keeping.mjs [corpus-name ...]
//
// # Why
//
// Every other browser rule asks what the window does with a document. None asks
// whether the document is still there afterwards. The writer's first fear is
// not a crooked heading; it is an evening of text gone. So, over every document
// in the corpus, imported through File ▸ Import from Org in the built app:
//
//   1. a reload: the editor holds the same text, byte for byte (7 D);
//   2. a hard kill: a line typed, the autosave given its pause (600 ms; this
//      waits 1.5 s), and the tab's renderer crashed. A new tab must hold the
//      line (7 A). What a kill inside the pause loses is not asked: no browser
//      write is synchronous enough to win that race, and `crash.ts` says so;
//   3. Save As, then Open of what was written: the same text again (7 D). A
//      file that does not read back as the document is a save that lost it.
//
// Text is compared as the editor's own document (`state.doc`), not as the
// screen, which hides markup on purpose.
//
// # mutants: the check goes red when —
//
//   - the product as it is (2026-12-14): every check run and read; see
//     TEST-STAGES.md 7 for the count and `expected.mjs` for any listed issue;
//   - the library keeps only a document's first write: `putDoc` in `docs.ts`
//     returns early for a document it already holds. The import survives the
//     reload; the line typed before the kill does not. Executable:
//     `node test/mutants.mjs keeping` (needs `KSAV_CHROMIUM`; rebuilds the
//     bundle; runs on `synth-tiny` alone);
//   - a listed line in `expected.mjs` for this runner is deleted: the check it
//     covered is a new break and `judge` is red.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { judge } from "./expected.mjs";
import { CORPUS_FOLDER } from "./corpus.mjs";
import { openApp } from "../pageserve.mjs";

const only = process.argv.slice(2);
const DOCS = readdirSync(CORPUS_FOLDER)
  .filter((f) => f.endsWith(".org"))
  .filter((f) => !only.length || only.some((o) => f.includes(o)))
  .sort();

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `keeping · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} keeping · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/**
 * The file dialogs, for every page of the context, before any of its scripts.
 * `window.__next` is what the next dialog answers with; `window.__written` is
 * the last file a save dialog's handle was given. Both live in
 * `sessionStorage` too, so a reload does not forget a file written before it.
 */
const DIALOGS = () => {
  const next = () => JSON.parse(sessionStorage.getItem("keeping.next") ?? "null");
  const asFile = (n) => new File([new Uint8Array(n.bytes)], n.name, { lastModified: n.at ?? 1_700_000_000_000 });
  const input = HTMLInputElement.prototype;
  const click = input.click;
  input.click = function () {
    const n = next();
    if (this.type !== "file" || !n) return click.call(this);
    const dt = new DataTransfer();
    dt.items.add(asFile(n));
    Object.defineProperty(this, "files", { value: dt.files, configurable: true });
    this.dispatchEvent(new Event("change"));
  };
  let clock = 1_700_000_000_000;
  const handle = (name, start) => {
    let file = start;
    return {
      kind: "file",
      name,
      getFile: async () => file ?? new File([""], name, { lastModified: clock }),
      createWritable: async () => {
        const parts = [];
        return {
          write: async (d) => void parts.push(d),
          close: async () => {
            file = new File(parts, name, { lastModified: (clock += 1000) });
            const bytes = [...new Uint8Array(await file.arrayBuffer())];
            sessionStorage.setItem("keeping.written", JSON.stringify({ name, bytes, at: clock }));
          },
        };
      },
      queryPermission: async () => "granted",
      requestPermission: async () => "granted",
      isSameEntry: async (o) => o?.name === name,
    };
  };
  window.showSaveFilePicker = async (o) => handle(o?.suggestedName ?? "keeping.ksav");
  window.showOpenFilePicker = async () => {
    const n = next();
    return n ? [handle(n.name, asFile(n))] : [];
  };
};

/** The editor's document in the first pane, as text. Run in the page. */
const TEXT = () =>
  document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc.toString() ?? null;

/** Where two texts first part, for a red's detail. */
const parting = (a, b) => {
  if (a === null || b === null) return `one side is ${a === null ? "missing" : "there"}, the other ${b === null ? "missing" : "there"}`;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const at = (s) => JSON.stringify(s.slice(Math.max(0, i - 20), i + 30));
  return `${a.length} vs ${b.length} chars, parting at ${i}: ${at(a)} became ${at(b)}`;
};

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ keeping: no app to open: ${app.skip}`);
  process.exit(1);
}
// A context of its own: the one `openApp`'s page lives in cannot open a second
// page, and the kill below needs a new tab on the same storage.
//
// Service workers blocked. The wasm build installs one, and it runs in the
// renderer that `Page.crash` kills; under the test driver the next tab's
// navigation then waited on the dead worker and never committed (measured
// 2026-12-14 on avodah-zarah-mishnayos: no commit in 30 s while the server
// answered at once). What this rule asks is what IndexedDB and localStorage
// keep, which a worker does not touch; the offline worker is not its subject.
const context = await app.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
await context.addInitScript(() => localStorage.setItem("ksav.onboarded", "1"));
await context.addInitScript(DIALOGS);
const errors = [];
const watch = (page) => {
  page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
  page.on("dialog", (d) => void d.accept().catch(() => {}));
};
let page = await context.newPage();
watch(page);
await page.goto(app.origin, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);

const ready = (p) =>
  p.waitForFunction(() => (document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc.length ?? 0) > 0, null, { timeout: 20_000 }).then(
    () => true,
    () => false,
  );

async function act(id) {
  for (let tries = 1; ; tries++) {
    try {
      await page.keyboard.press("Escape");
      if (await page.locator('#shell-menubar[data-folded="folded"]').count()) await page.click(".shell-menu-btn");
      await page.click('.menu[data-menu="file"] .menu-btn', { timeout: 10_000 });
      await page.locator(`.menu-item[data-action="${id}"]`).first().click({ timeout: 10_000 });
      return;
    } catch (e) {
      if (tries === 3) throw new Error(`${id} stayed out of reach: ${String(e?.message ?? e).split("\n")[0]}`);
    }
  }
}

/** `p`, or a rejection after `ms`: for the steps a dead renderer leaves hanging. */
const within = (ms, p) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`no answer in ${ms} ms`)), ms))]);

const offer = (file) => page.evaluate((f) => sessionStorage.setItem("keeping.next", JSON.stringify(f)), file);

try {
  for (const name of DOCS) {
    const tag = name.replace(/\.org$/u, "");
    const thrown = errors.length;
    // ---- import ----
    await offer({ name, bytes: [...readFileSync(path.join(CORPUS_FOLDER, name))] });
    await act("importOrg");
    const landed = await page
      .waitForFunction(() => (document.getElementById("status")?.textContent ?? "").startsWith("יובא"), null, { timeout: 20_000 })
      .then(() => true, () => false);
    await page.waitForTimeout(2000);
    const imported = await page.evaluate(TEXT);
    if (!landed || !imported) {
      record(`${tag} · imports`, false, `status: ${await page.evaluate(() => document.getElementById("status")?.textContent ?? "")}`);
      continue;
    }

    // ---- 1. a reload ----
    await page.reload({ waitUntil: "load" });
    await ready(page);
    await page.waitForTimeout(1000);
    const reloaded = await page.evaluate(TEXT);
    record(`${tag} · a reload keeps the text`, reloaded === imported, parting(imported, reloaded));

    // ---- 2. a hard kill after the autosave's pause ----
    const line = `שורה שנכתבה לפני הקריסה ${tag}`;
    await page.click("[data-pane] .cm-content");
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(line);
    await page.waitForTimeout(1500);
    const typed = await page.evaluate(TEXT);
    // A crashed renderer answers nothing, so neither the crash nor the close
    // of its page is awaited past a few seconds: each is a step that may hang.
    const cdp = await context.newCDPSession(page);
    await within(5000, cdp.send("Page.crash")).catch(() => {});
    await within(5000, page.close()).catch(() => {});
    page = await context.newPage();
    watch(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(app.origin, { waitUntil: "load" });
    await ready(page);
    await page.waitForTimeout(1000);
    const revived = await page.evaluate(TEXT);
    record(`${tag} · a killed tab keeps what was typed`, revived === typed, parting(typed, revived));

    // ---- 3. Save As, then Open what was written ----
    const kept = revived ?? typed;
    await page.evaluate(() => sessionStorage.removeItem("keeping.written"));
    await act("saveAs");
    const wrote = await page
      .waitForFunction(() => sessionStorage.getItem("keeping.written"), null, { timeout: 20_000 })
      .then(() => true, () => false);
    if (!wrote) {
      record(`${tag} · Save As writes a file`, false, await page.evaluate(() => document.getElementById("status")?.textContent ?? ""));
    } else {
      const written = await page.evaluate(() => JSON.parse(sessionStorage.getItem("keeping.written")));
      await offer({ ...written, name: `reopened-${written.name}` });
      await act("open");
      await page.waitForTimeout(2500);
      const reopened = await page.evaluate(TEXT);
      record(`${tag} · Save As, then Open, gives the text back`, reopened === kept, parting(kept, reopened));
    }
    record(`${tag} · nothing threw`, errors.length === thrown, errors.slice(thrown).join(" | "));
  }
} catch (e) {
  record("the walk finished", false, String(e?.message ?? e).split("\n")[0]);
} finally {
  await page.close().catch(() => {});
  await app.close();
}

const red = judge("keeping", results, { complete: !only.length });
console.log(`\nkeeping: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red`);
process.exit(red ? 1 : 0);
