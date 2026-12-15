// Nothing a writer needs is off the window or under something else, in the
// Hebrew interface and in the English one (TEST-STAGES 4 E and 4 G).
//
//   node test/rules/covered.mjs
//
// # Why
//
// UAT 11 (#124) was a control that sat under another one; #360 was a bar that
// ran off the right edge on a narrow window. Each was fixed where it was
// found, and nothing asks the question in general: at the sizes writers use,
// is every control on the window, and is it the thing a click at its middle
// lands on? The gate looks at one window size, and only at the controls a
// rule happens to click.
//
// # What it does
//
// At five window sizes, from a wide desktop down to 800×600:
//
//   1. every visible control of the frame (a button, anything with
//      role=button, a select, an input) outside the text and the pages is
//      inside the window, and the element at its middle is the control or
//      inside it — unless a scrolling box it lives in clips it, which is a
//      scroll away, not covered;
//   2. each drawer and panel opened from the command palette is on the
//      window, and is the element at its own middle.
//
// A failure names the control (its id, label or text) and what covers it.
//
// All of it runs twice: in the Hebrew interface (the default; its ids carry no
// prefix) and in the English one (ids start "in English ·"). The English run
// also checks that the frame itself is laid out left to right, since a frame
// that mirrors the wrong way puts every drawer on the far side of the window.
//
// # mutants: verified 2026-12-14 —
//
//   - the product as it is: 45 checks, 45 pass (22 Hebrew, 22 English, one
//     "nothing threw").
//   - `styles.css`: the drawers lose their layer (`z-index: -1`,
//     `covered-drawer-under-the-panes`): the rule goes red.
//   - `styles.css`: a drawer 1700px wide
//     (`covered-drawer-wider-than-the-window`): the rule goes red.
//   - `direction.ts`: `rootDir` answers rtl for the English interface too
//     (`covered-english-frame-laid-out-rtl`): the English half goes red.
//   Executable: `node test/mutants.mjs covered` (needs `KSAV_CHROMIUM`).
//
// Not in it yet: popups that need a place in the text — the spelling menu and
// the mekoros popup, which `browser-popups` opens and says why it cannot — and
// `find-drawer`.

import { readFileSync } from "node:fs";
import { judge } from "./expected.mjs";
import { openApp } from "../pageserve.mjs";
import { registry, chord } from "./app.mjs";
import { ANSWER_FILE_DIALOG, importFile } from "./window.mjs";
import { corpus } from "./corpus.mjs";

/**
 * Each panel, and the command that opens it from the palette. Found by
 * opening every panel-ish command and reading which box gained `.open`.
 * `find` is not here: from the palette it opens the find bar of the editor,
 * not `find-drawer`.
 */
const PANELS = [
  ["settingsDrawer", "settings-drawer"],
  ["outline", "outline-drawer"],
  ["notesPane", "notes-drawer"],
  ["marksPane", "marks-drawer"],
  ["commandsDrawer", "commands-drawer"],
  ["help", "help-panel"],
  ["keysDrawer", "keys-drawer"],
  ["ribbonCustomize", "ribbon-drawer"],
  ["stylesPanel", "styles-panel"],
  ["reviewPanel", "review-panel"],
  ["gitPanel", "git-panel"],
  ["revealPlaces", "places-chooser"],
  ["notesChooser", "notes-chooser"],
  ["arrangement", "arrangement"],
  ["history", "history-modal"],
  ["minimap", "minimap"],
];

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `covered · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} covered · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ covered: no app to open: ${app.skip}`);
  process.exit(1);
}

const SIZES = [
  [1920, 1080],
  [1440, 900],
  [1280, 720],
  [1024, 768],
  [800, 600],
];

/** Controls of the frame that are off the window or under something else. */
const coveredControls = (page, within = null) =>
  page.evaluate((within) => {
    const scope = within ? document.getElementById(within) : document;
    const W = window.innerWidth;
    const H = window.innerHeight;
    const name = (e) =>
      (e.id && `#${e.id}`) ||
      e.getAttribute("aria-label") ||
      e.getAttribute("title") ||
      e.getAttribute("data-pane-act") ||
      e.getAttribute("data-action") ||
      (e.textContent || "").trim().slice(0, 24) ||
      e.tagName.toLowerCase();
    const shown = (e) => {
      const s = getComputedStyle(e);
      if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) return false;
      const r = e.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    // A control a scrolling box hides is a scroll away, not covered.
    const clipped = (e, r) => {
      for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (/(auto|scroll|hidden)/.test(s.overflow + s.overflowX + s.overflowY)) {
          const b = a.getBoundingClientRect();
          const cx = (r.left + r.right) / 2;
          const cy = (r.top + r.bottom) / 2;
          if (cx < b.left || cx > b.right || cy < b.top || cy > b.bottom) return true;
        }
      }
      return false;
    };
    const bad = [];
    for (const e of scope.querySelectorAll("button, [role=button], select, input:not([type=hidden])")) {
      if (e.closest(".cm-content, .preview-host, .cm-tooltip")) continue;
      // A closed drawer waits off the window; it is asked about open, below.
      if (e.closest(".drawer:not(.open), .drawer-start:not(.open)")) continue;
      if (!shown(e)) continue;
      // Hidden by an ancestor that is itself closed.
      let hiddenUp = false;
      for (let a = e.parentElement; a; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) {
          hiddenUp = true;
          break;
        }
      }
      if (hiddenUp) continue;
      const r = e.getBoundingClientRect();
      if (clipped(e, r)) continue;
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      if (cx < 0 || cy < 0 || cx > W || cy > H) {
        bad.push(`${name(e)} off the window at (${Math.round(cx)},${Math.round(cy)})`);
        continue;
      }
      const top = document.elementFromPoint(cx, cy);
      if (!top || e === top || e.contains(top) || top.contains(e)) continue;
      // A label wrapping an input is the input's own.
      if (top.tagName === "LABEL" && (top.control === e || top.contains(e))) continue;
      // A sticky head over the rows of its own scrolling box: a scroll away.
      let sticky = top;
      while (sticky && sticky !== document.body && getComputedStyle(sticky).position !== "sticky") sticky = sticky.parentElement;
      if (sticky && sticky !== document.body && sticky.parentElement?.contains(e)) continue;
      bad.push(`${name(e)} under ${name(top)}`);
    }
    return bad;
  }, within);

/** A class-presence panel without `.open`; a mounted one that is gone. */
const isClosed = (page, id) =>
  page.evaluate((id) => {
    const box = document.getElementById(id);
    if (!box) return true;
    if (box.classList.contains("open")) return false;
    return box.matches(".drawer, .drawer-start, .modal, [class*=modal]") || box.getBoundingClientRect().width < 2;
  }, id);

/** Where a panel's box is: on the window, and on top at its middle. */
const panelPlace = (page, id) =>
  page.evaluate((id) => {
    const box = document.getElementById(id);
    if (!box) return "no box";
    const r = box.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return "not shown";
    const W = window.innerWidth;
    const H = window.innerHeight;
    const out = [];
    if (r.left < -1 || r.top < -1 || r.right > W + 1 || r.bottom > H + 1) out.push(`runs off the window (${Math.round(r.left)},${Math.round(r.top)})–(${Math.round(r.right)},${Math.round(r.bottom)}) of ${W}×${H}`);
    const cx = Math.min(Math.max((r.left + r.right) / 2, 0), W - 1);
    const cy = Math.min(Math.max((r.top + r.bottom) / 2, 0), H - 1);
    const top = document.elementFromPoint(cx, cy);
    if (top && !box.contains(top)) out.push(`under ${top.id ? "#" + top.id : top.className || top.tagName}`);
    return out.join("; ");
  }, id);

const errors = [];
const { keys } = await registry();

/**
 * The interface languages, each with the prefix its checks carry. Hebrew is the
 * window as it opens, so its checks keep the ids they had; English turns the
 * whole frame over (TEST-STAGES 4 G), and a drawer that sits on the start side
 * moves to the other edge of the window.
 */
const LANGS = [
  ["he", ""],
  ["en", "in English · "],
];

async function measure(lang, prefix) {
  const context = await app.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  await context.addInitScript((lang) => {
    localStorage.setItem("ksav.onboarded", "1");
    if (!localStorage.getItem("ksav.settings")) localStorage.setItem("ksav.settings", JSON.stringify({ lang }));
  }, lang);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`${lang}: ${String(e.message ?? e).split("\n")[0]}`));
  page.on("dialog", (d) => void d.accept().catch(() => {}));
  await page.goto(app.origin, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  const uiDir = await page.evaluate(() => getComputedStyle(document.body).direction);
  record(`${prefix}the frame is laid out ${lang === "en" ? "ltr" : "rtl"}`, uiDir === (lang === "en" ? "ltr" : "rtl"), `body is ${uiDir}`);

  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(600);
    const bad = await coveredControls(page);
    record(`${prefix}at ${w}×${h} every control of the frame is on the window and on top`, bad.length === 0, bad.slice(0, 6).join("; ") + (bad.length > 6 ? ` (+${bad.length - 6})` : ""));
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [action, id] of PANELS) {
    const bad = [];
    for (const [w, h] of SIZES) {
      await page.setViewportSize({ width: w, height: h });
      for (let i = 0; i < 3; i++) await page.keyboard.press("Escape");
      await page.waitForTimeout(250);
      await page.locator("[data-pane] .cm-content").first().click({ timeout: 3000 }).catch(() => {});
      await page.keyboard.press(chord(keys.palette));
      const opened = await page
        .locator("#palette-input")
        .fill(action, { timeout: 3000 })
        .then(() => page.locator(`#palette-list [data-action="${action}"]`).first().click({ timeout: 3000 }))
        .then(() => true, () => false);
      if (!opened) {
        bad.push(`${w}×${h}: no palette row for ${action}`);
        continue;
      }
      await page.waitForTimeout(450);
      // The outline, notes and marks panes stay open through Escape on purpose
      // (panels.ts: persisted), so the press may have closed one left open.
      if (await isClosed(page, id)) {
        await page.keyboard.press(chord(keys.palette));
        await page.locator("#palette-input").fill(action, { timeout: 3000 }).catch(() => {});
        await page.locator(`#palette-list [data-action="${action}"]`).first().click({ timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(450);
      }
      const place = await panelPlace(page, id);
      if (place) bad.push(`${w}×${h}: ${place}`);
      const under = await coveredControls(page, id);
      if (under.length) bad.push(`${w}×${h}: ${under.slice(0, 3).join(", ")}`);
    }
    if (!(await isClosed(page, id))) {
      await page.keyboard.press(chord(keys.palette));
      await page.locator("#palette-input").fill(action, { timeout: 3000 }).catch(() => {});
      await page.locator(`#palette-list [data-action="${action}"]`).first().click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(300);
    }
    record(`${prefix}${id} opened at every size is on the window and on top`, bad.length === 0, bad.slice(0, 4).join(" | ") + (bad.length > 4 ? ` (+${bad.length - 4})` : ""));
  }
  for (let i = 0; i < 3; i++) await page.keyboard.press("Escape");

  await context.close();
}

for (const [lang, prefix] of LANGS) await measure(lang, prefix);

/**
 * The same question on a real document (TEST-STAGES 4 F).
 *
 * Every rule above measures the document the window opens with — an empty one —
 * and the frame's controls are laid out around whatever the document puts on
 * screen: a long sefer's outline, a wide table, a title that wraps. So the same
 * sweep runs on three corpus documents, each chosen for one of those shapes.
 */
const DOCS = ["gittin-perek-1", "shas-2-tables", "photography2"];
async function onDocuments() {
  const context = await app.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  await context.addInitScript(() => localStorage.setItem("ksav.onboarded", "1"));
  // Without this the import opens a real file dialog that nothing answers: the
  // status never says "יובא", `importFile` waits its full 30 s and returns the
  // status text, and the check below passed on the *starter* document's length.
  // Measured 2026-12-15 — the three corpus checks had been sweeping the starter.
  await context.addInitScript(ANSWER_FILE_DIALOG);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`document: ${String(e.message ?? e).split("\n")[0]}`));
  await page.goto(app.origin, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  try {
    for (const name of DOCS) {
      const doc = corpus().find((d) => d.name === name);
      const bad = [];
      if (!doc) bad.push("no such corpus document");
      else {
        // `importFile` answers the status line, and on a sefer the status is
        // replaced by the compile's own line (`✓ 1 עמ׳ · 1667ms`) before it can
        // be read — measured on gittin-perek-1, 2026-12-15. So what landed is
        // asked of the text itself: the editor holds the document's first words
        // or it does not.
        const answer = await importFile(page, doc.org, "importOrg");
        await page.waitForTimeout(2500);
        // The document's own words, not its length — and read from the editor's
        // **text**, not from its DOM: a CodeMirror content element holds only the
        // lines it has drawn, so a long sefer's `.cm-content` never has the whole
        // text in it. The word asked for is the document's longest plain word,
        // which survives the Org import (a `#+title:` line does not).
        const words = (readFileSync(doc.org, "utf8").match(/[\p{L}]{6,}/gu) ?? []).sort((a, b) => b.length - a.length)[0] ?? "";
        const landed = await page.evaluate(
          (w) => (document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc.toString() ?? "").includes(w),
          words,
        );
        if (!landed) bad.push(`the document is not in the editor${answer ? ` (status: ${answer})` : ""}`);
        else bad.push(...(await coveredControls(page)));
      }
      record(
        `imported ${name} · every control of the frame is on the window and on top`,
        bad.length === 0,
        bad.slice(0, 6).join("; ") + (bad.length > 6 ? ` (+${bad.length - 6})` : ""),
      );
    }
  } finally {
    await context.close();
  }
}

await onDocuments();

record("nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));

await app.close();
const red = judge("covered", results, { complete: true });
process.exit(red ? 1 : 0);
