// Every File-menu action, from every state a writer reaches it in (TEST-STAGES 1 A).
//
// The file actions are where a writer's work enters and leaves ksav, and they
// were tested one at a time from the one state each test set up. The owner's
// first minute found an import that crashed from the menu (UAT 4), an Open that
// half-read a `.org` (UAT 13), and exports that said nothing (UAT 15, 16, 26):
// each was an action reached from a state no test had put it in.
//
// So this file reaches every action on the File menu (the list is `placement.ts`'s,
// read at run time, not copied) from each of:
//
//   - **fresh**: the window as it opens;
//   - **typed**: a short document typed in;
//   - **emptied**: everything selected and deleted;
//   - **imported**: a real perek imported through the menu, 95 notes;
//
// in a browser whose file dialogs are the File System Access pickers (the
// **picker** world, Chromium's), and, from the typed state, in one that has
// none and downloads instead (the **download** world, Firefox's and Safari's),
// and, typed, in one whose pickers exist but refuse with a `SecurityError` (the
// **refusing** world: Chromium when the click has expired, #398). The dialogs
// are stubs that answer with a file, or refuse, and write down what was asked
// of them; nothing else is stubbed. A refusal written down is not an answer:
// the writer saw nothing of it.
//
// Two checks per action, and a third for a save or an export:
//
//   1. **no failure**: no uncaught error in the page, and the status line is
//      not left saying the action failed (`class="err"`);
//   2. **it answers**: something a writer can see happens. A dialog is asked
//      for, a file is written or downloaded, the print dialog opens, the
//      clipboard is written, the status line changes, a dialog of the app's
//      own opens, or the row is disabled with its reason on it. A row that
//      does nothing is the bug: the writer cannot tell it from a broken one.
//   3. **it makes the file**: Save As or an export, where the dialogs answer,
//      ends with its file written and closed, or downloaded. A status that
//      says "exported" over no file answers, and is still the bug. A plain
//      Save of a document tied to no file keeps it in the library, by design;
//      so the picker world runs Save once more after Save As, and that Save
//      must write the file Save As chose.
//
// Open and the two imports replace the document, so each runs in a window of
// its own, set up to its state; the others share one window per state.
//
// # mutants: the check goes red when —
//
//   1. "it answers" ignores what was written down (the pickers, the file input,
//      the clipboard, the print window) and counts only the status line and
//      dialogs: red, 14 "nothing happened". These are Share for review and Print
//      in every state, and Open and Import Org from fresh: actions whose only
//      answer is a dialog of the browser's.
//   2. the refusing world turned off (its pickers answer as the picker world's
//      do): red, 9 "passes, but #398 says it fails".
//   3. `files.ts`'s download never clicked (`test/mutants.mjs`,
//      `fileactions-download-never-clicked`): red. In the download world every
//      export still says it is done, so only "it makes the file" sees it. It
//      survived until that check was written.
//
// Three earlier drafts were caught by these same runs. One read the log for the
// whole window, so later actions passed on earlier actions' entries; now each
// action counts only what it added. Another could not see the app's own
// modal (`.overlay.open`, #399), so Save as template was red everywhere. The
// third had a handle that read back an empty file with a new time on every
// read, so ksav took it for a file changed on disk and Save after Save As
// stopped to ask.

import { readFileSync } from "node:fs";
import path from "node:path";
import { judge } from "./expected.mjs";
import { CORPUS_FOLDER } from "./corpus.mjs";
import { openApp } from "../pageserve.mjs";
import { docx } from "../tinydocx.mjs";
import { dirOf } from "../../tools/paths.mjs";

const APP = path.resolve(dirOf(import.meta.url), "../..");
const PEREK = readFileSync(path.join(CORPUS_FOLDER, "siach-shai-shabbos-perek-1.org"));
const KSAV = "שורה ראשונה של מסמך שנפתח מן הדיסק.\n";

/** The File menu's actions, in the order `placement.ts` gives them. */
const ACTIONS = [...readFileSync(path.join(APP, "src/placement.ts"), "utf8").matchAll(/^\s+(\w+): \{ menu: "file"/gm)].map((m) => m[1]);
/** The actions that replace the document: each gets a window of its own. */
const REPLACING = new Set(["open", "importWord", "importOrg"]);
/**
 * The actions whose answer is a file: Save As and every export. A plain Save of
 * a document tied to no file keeps it in the library and says so (`fileui.ts`,
 * `saveFile`): that is the design, not a lost file. Once Save As has tied it to
 * a file, Save must write that file, and the picker world asks exactly that,
 * as `save again`, after the rest.
 */
const MAKES_FILE = (id) => id === "saveAs" || id === "save again" || id.startsWith("export");

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `fileactions · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} fileactions · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/**
 * The world's file dialogs, and a log of what was asked of them. Run in the page.
 *
 * `picker`: `showOpenFilePicker` and `showSaveFilePicker` answer with a handle
 * that reads `files.ksav` and records every write. `download`: both are gone,
 * so the app falls back to the hidden input and to a download. In both worlds
 * an `<input type=file>` is answered by its `accept`, and a download, the print
 * dialog, the clipboard and a new window are written down instead of happening.
 */
const WORLD = ({ world, files }) => {
  const log = (window.__fa = []);
  const fileFor = (accept = "") => {
    const ext = [".docx", ".org"].find((e) => accept.includes(e)) ?? ".ksav";
    const f = files[ext];
    return new File([new Uint8Array(f.bytes)], f.name);
  };
  // A handle is a file: it reads back what was last written to it, and its
  // time changes only when it is written. A fresh `File` on every read looked,
  // to ksav's on-disk check, like a file somebody else had changed, and Save
  // stopped to ask about it.
  let clock = 1_700_000_000_000;
  const handle = (name, start) => {
    let file = start ?? new File([""], name, { lastModified: clock });
    return {
      kind: "file",
      name,
      getFile: async () => file,
      createWritable: async () => {
        const parts = [];
        return {
          write: async (d) => (parts.push(d), log.push(["write", name, d?.size ?? d?.byteLength ?? d?.length ?? 0])),
          close: async () => {
            file = new File(parts, name, { lastModified: (clock += 1000) });
            log.push(["close", name]);
          },
        };
      },
      queryPermission: async () => "granted",
      requestPermission: async () => "granted",
      isSameEntry: async (o) => o?.name === name,
    };
  };
  if (world === "refusing") {
    // The browser refuses the dialog, as Chromium does when the click that asked
    // for it has expired (an export that compiles first) or the folder is a
    // system one. A cancel is an `AbortError`; this is not a cancel.
    const refuse = (what) => async () => {
      log.push([`${what} refused`]);
      throw new DOMException("Must be handling a user gesture to show a file picker.", "SecurityError");
    };
    window.showOpenFilePicker = refuse("openPicker");
    window.showSaveFilePicker = refuse("savePicker");
  } else if (world === "picker") {
    window.showOpenFilePicker = async () => (log.push(["openPicker"]), [handle(files[".ksav"].name, fileFor(".ksav"))]);
    window.showSaveFilePicker = async (o) => (log.push(["savePicker", o?.suggestedName ?? ""]), handle(o?.suggestedName ?? "x"));
  } else {
    for (const o of [window, Window.prototype]) {
      delete o.showOpenFilePicker;
      delete o.showSaveFilePicker;
    }
  }
  const input = HTMLInputElement.prototype;
  if (!input.__faClick) input.__faClick = input.click;
  input.click = function () {
    if (this.type !== "file") return input.__faClick.call(this);
    log.push(["input", this.accept]);
    const dt = new DataTransfer();
    dt.items.add(fileFor(this.accept));
    Object.defineProperty(this, "files", { value: dt.files, configurable: true });
    this.dispatchEvent(new Event("change"));
  };
  const anchor = HTMLAnchorElement.prototype;
  if (!anchor.__faClick) anchor.__faClick = anchor.click;
  anchor.click = function () {
    if (this.download) return void log.push(["download", this.download]);
    return anchor.__faClick.call(this);
  };
  window.print = () => void log.push(["print"]);
  window.open = (...a) => (log.push(["window", String(a[0] ?? "")]), null);
  if (navigator.clipboard) {
    navigator.clipboard.writeText = async (s) => void log.push(["clipboard", s.length]);
    navigator.clipboard.write = async () => void log.push(["clipboard"]);
  }
  return "showSaveFilePicker" in window;
};

/** What a writer can see, now. Run in the page. */
const SEEN = () => ({
  status: document.getElementById("status")?.textContent ?? "",
  err: document.getElementById("status")?.className === "err",
  why: document.getElementById("status")?.title ?? "",
  // Only a dialog the writer can see: the hidden overlays carry role=dialog
  // too, so counting them by attribute made opening Save as template look like
  // no change at all (before and after were both 9).
  dialogs: [...document.querySelectorAll('dialog[open], [role="dialog"], [aria-modal="true"], .overlay.open')].filter(
    (el) => el.classList.contains("open") || (el.tagName === "DIALOG" && el.open) || (el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden"),
  ).length,
  log: (window.__fa ?? []).map((e) => e.join(" ")),
});

const FILES = {
  ".ksav": { name: "files.ksav", bytes: [...new TextEncoder().encode(KSAV)] },
  ".org": { name: "perek.org", bytes: [...PEREK] },
  ".docx": { name: "מסמך.docx", bytes: docx("שלום מעולם, מסמך של Word.") },
};

async function openMenu(page) {
  if (await page.locator('#shell-menubar[data-folded="folded"]').count()) await page.click(".shell-menu-btn");
  await page.click('.menu[data-menu="file"] .menu-btn');
}

/** Bring a fresh window to `state`. */
async function reach(page, state) {
  if (state === "fresh") return;
  if (state === "imported") {
    // Set-up, not a check: under load the menu can draw late or an overlay can
    // be over it, so it is tried three times before the window is called red.
    for (let tries = 1; ; tries++) {
      try {
        await page.keyboard.press("Escape");
        await openMenu(page);
        await page.locator('.menu-item[data-action="importOrg"]').first().click({ timeout: 10_000 });
        break;
      } catch (e) {
        if (tries === 3) throw new Error(`Import Org stayed out of reach while setting up the imported state: ${String(e?.message ?? e).split("\n")[0]}`);
      }
    }
    await page.waitForFunction(() => (document.getElementById("status")?.textContent ?? "").startsWith("יובא"), null, { timeout: 15_000 });
    await page.waitForTimeout(1500);
    await page.evaluate(() => (window.__fa.length = 0));
    return;
  }
  await page.click("[data-pane] .cm-content");
  await page.keyboard.press("Control+a");
  if (state === "typed") await page.keyboard.insertText("כותרת קצרה\n\nפסקה ראשונה של מסמך קצר, ועוד מעט טקסט.\n");
  else await page.keyboard.press("Backspace");
  await page.waitForTimeout(1200);
}

/** Run one action from the File menu and judge it. */
async function run(page, errors, world, state, step) {
  const id = step === "save again" ? "save" : step;
  const tag = `${world} · ${state} · ${step}`;
  await page.keyboard.press("Escape");
  // Each action is judged on its own answer: a refusal line left by the
  // previous action must not make the next refusal look like no change (#398).
  await page.evaluate(() => {
    const s = document.getElementById("status");
    if (s) {
      s.textContent = "";
      s.className = "";
      s.title = "";
    }
  });
  const before = await page.evaluate(SEEN);
  const errs = errors.length;
  await openMenu(page);
  const row = page.locator(`.menu-item[data-action="${id}"]`).first();
  // The menu draws after the click; a fresh window under load takes a moment.
  await row.waitFor({ state: "attached", timeout: 3000 }).catch(() => {});
  if (!(await row.count())) {
    record(`${tag} · answers`, false, "no such row on the File menu");
    return;
  }
  if ((await row.getAttribute("disabled")) === "true") {
    const reason = (await row.getAttribute("title")) ?? "";
    record(`${tag} · no failure`, true, "");
    record(`${tag} · answers`, reason.trim() !== "", reason ? "" : "disabled, and no reason given");
    await page.keyboard.press("Escape");
    return;
  }
  await row.click();
  // Until something is seen, or 15 s: an export compiles first.
  await page
    .waitForFunction(
      (b) => {
        const s = document.getElementById("status");
        return (window.__fa ?? []).length > 0 || (s?.textContent ?? "") !== b.status ||
          document.querySelectorAll('dialog[open], [role="dialog"], [aria-modal="true"], .overlay.open').length > b.dialogs;
      },
      before,
      { timeout: 15_000 },
    )
    .catch(() => {});
  // A save or an export answers at once ("compiling…") and writes later: a
  // long document's LaTeX zip is 2 MB. So wait for the file itself, up to 60 s.
  if (MAKES_FILE(step) && world !== "refusing") {
    await page
      .waitForFunction(
        ([n, mark]) => (window.__fa ?? []).slice(n).some((e) => e[0] === mark),
        [before.log.length, world === "download" ? "download" : "close"],
        { timeout: 60_000 },
      )
      .catch(() => {});
  }
  await page.waitForTimeout(600);
  const after = await page.evaluate(SEEN);
  const thrown = errors.slice(errs);
  // A refused dialog is written down, but the writer saw nothing of it.
  // Only what this action added: the log runs the whole window long.
  const added = after.log.slice(before.log.length);
  // In the refusing world a picker refusal is supposed to reach the writer as
  // a failure that names the cause (#398); any other red status is a failure.
  const refused = added.some((e) => e.endsWith(" refused"));
  const toldWhy = after.err && refused && after.status.trim() !== "" && after.why.trim() !== "";
  record(
    `${tag} · no failure`,
    thrown.length === 0 && (!after.err || toldWhy),
    [after.err ? `status: ${after.status}${after.why ? ` (${after.why.slice(0, 160)})` : ""}` : "", ...thrown].filter(Boolean).join("; "),
  );
  const seen = added.filter((e) => !e.endsWith(" refused"));
  const answered = seen.length > 0 || after.status !== before.status || after.dialogs > before.dialogs;
  record(`${tag} · answers`, answered, `nothing happened: no dialog, no file, no status${added.length ? ` (${added.join(", ")})` : ""}`);
  // A save or an export must end with the file itself: written and closed
  // through the picker, or downloaded. A status line that says it is done
  // answers, but a writer who finds no file has lost the export.
  if (MAKES_FILE(step) && world !== "refusing") {
    const file = added.some((e) => e.startsWith(world === "download" ? "download " : "close "));
    record(`${tag} · makes the file`, file, `no file was ${world === "download" ? "downloaded" : "written"}${added.length ? ` (${added.join(", ")})` : ""}`);
  }
  if (added.length) console.log(`      ${added.join(" · ")}`);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
}

/** One window: open it, set its world, reach its state, run `ids`. */
async function window_(world, state, ids) {
  const app = await openApp({ ribbon: true, wait: 1500 });
  if (app.skip) {
    console.log(`✗ fileactions: no app to open: ${app.skip}`);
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
    const hasPickers = await page.evaluate(WORLD, { world, files: FILES });
    if (hasPickers !== (world !== "download")) throw new Error(`the ${world} world did not take: pickers ${hasPickers}`);
    await reach(page, state);
    for (const id of ids) await run(page, errors, world, state, id);
    // Save As has tied the document to a file: now Save writes it.
    if (world === "picker" && ids.includes("saveAs")) await run(page, errors, world, state, "save again");
  } catch (e) {
    record(`${world} · ${state} · the window`, false, String(e?.message ?? e).split("\n")[0]);
  } finally {
    await close();
  }
}

if (ACTIONS.length < 15) {
  console.log(`✗ fileactions: placement.ts gave ${ACTIONS.length} File-menu actions; the reading is broken`);
  process.exit(1);
}
const PLAN = [
  ...["fresh", "typed", "emptied", "imported"].map((state) => ["picker", state]),
  ["download", "typed"],
  ["refusing", "typed"],
];
for (const [world, state] of PLAN) {
  await window_(world, state, ACTIONS.filter((a) => !REPLACING.has(a)));
  for (const id of ACTIONS.filter((a) => REPLACING.has(a))) await window_(world, state, [id]);
}

const red = judge("fileactions", results, { complete: true });
process.exit(red ? 1 : 0);
