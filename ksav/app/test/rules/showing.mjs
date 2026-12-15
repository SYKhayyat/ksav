// 3 A, showing the input breaks: no way of showing a document throws.
//
// For every corpus document, imported through File ▸ Import from Org: each
// command that changes how the text is shown (SHOW) is run with the caret in
// a paragraph, a heading and a note, the way a writer would (its key, else a
// button, else the command list). The pane is scrolled to the end and back,
// and the command is undone (its pair in SHOW). One check per document and
// command: nothing it did threw.
//
// Expected reds are in `expected.mjs` under `showing`, by document.
//
// # mutants: verified 2026-12-14 — 1 killed (`--apart`)

import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";
import { registry } from "./app.mjs";
import { openApp } from "../pageserve.mjs";
import { openWindow, importFile, act } from "./window.mjs";

const FILTER = process.argv[2];
const DOCS = corpus().filter((d) => !FILTER || d.name.includes(FILTER));

/** Each command that changes the showing, and what takes it back. */
const SHOW = {
  minimap: "minimap",
  fold: "unfoldAll",
  foldAll: "unfoldAll",
  narrow: "widen",
  renderNotes: "renderNotes",
  isolate: "isolate",
  revealCursor: null,
  revealPlaces: "@escape",
  zoomIn: "zoomReset",
  zoomOut: "zoomReset",
  "pane.zoom": "pane.zoom",
  splitBeside: null,
};

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `showing · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} showing · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** Where the caret goes in the first pane: a paragraph, a heading, a note. Run in the page. */
const PLACES = () => {
  const v = document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view;
  if (!v) return {};
  const s = v.state.doc.toString();
  const at = (re, skip) => {
    const m = re.exec(s);
    return m ? m.index + skip : -1;
  };
  // A heading is `#כותרת2[…]` or `#כותרת(רמה: n)[…]`, a siman `#סימן[…]`, a note `#הערה[…]`.
  const found = { paragraph: at(/^[\p{L}][^\n]{4}/mu, 2), heading: at(/#(?:כותרת\d*|סימן)[([]/u, 0), note: at(/#הערה\[/u, 7) };
  if (found.heading >= 0) found.heading = s.indexOf("[", found.heading) + 2;
  return Object.fromEntries(Object.entries(found).filter(([, n]) => n >= 0));
};

/** Put the caret at `at` in the first pane. Run in the page. */
const CARET = (at) => {
  const v = document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view;
  if (!v) return;
  v.focus();
  v.dispatch({ selection: { anchor: Math.min(at, v.state.doc.length) }, userEvent: "select.pointer", scrollIntoView: true });
};

/** Scroll every pane to `f` of its height (0 the top, 1 the end). Run in the page. */
const SCROLL = (f) => {
  for (const s of document.querySelectorAll("[data-pane] .cm-scroller")) s.scrollTop = f * (s.scrollHeight - s.clientHeight);
};

const reg = await registry();
const missing = Object.keys(SHOW).filter((id) => !reg.ids.includes(id));
if (missing.length) {
  console.log(`✗ showing: not in the registry: ${missing.join(", ")}`);
  process.exit(1);
}

const app = await openApp({ wait: 1500 });
if (app.skip) {
  console.log(`✗ showing: no app to open: ${app.skip}`);
  process.exit(1);
}

try {
  for (const doc of DOCS) {
    const { page, errors, close } = await openWindow(app);
    const N = doc.name;
    // CodeMirror catches what a key's command throws and only logs it, as
    // ksav sets no `window.onerror`: the command does nothing, silently.
    page.on("console", (m) => {
      if (m.type() === "error" && !/Failed to load resource/u.test(m.text())) errors.push(m.text().split("\n")[0]);
    });
    try {
      const failed = await importFile(page, doc.org, "importOrg").catch((e) => String(e?.message ?? e).split("\n")[0]);
      record(`${N} · imports`, failed === null, failed ?? "");
      if (failed !== null) continue;
      await page.waitForTimeout(1500);
      const places = await page.evaluate(PLACES);
      console.log(`    ${N}: caret at ${Object.keys(places).join(", ")}`);
      for (const [id, back] of Object.entries(SHOW)) {
        const before = errors.length;
        let missed = 0;
        for (const at of Object.values(places)) {
          await page.evaluate(CARET, at);
          if (!(await act(page, reg, id))?.pressed) missed++;
          await page.waitForTimeout(300);
          for (const f of [1, 0.5, 0]) {
            await page.evaluate(SCROLL, f);
            await page.waitForTimeout(150);
          }
          if (back) {
            await act(page, reg, back);
            await page.waitForTimeout(200);
          }
          await page.keyboard.press("Escape");
        }
        // A command no door reaches would pass "throws nothing" over nothing.
        record(`${N} · ${id} is pressed`, missed === 0, missed ? `${missed} of ${Object.keys(places).length} presses found no door` : "");
        record(`${N} · ${id} throws nothing`, errors.length === before, [...new Set(errors.slice(before))].slice(0, 3).join(" | "));
      }
    } catch (e) {
      record(`${N} · the walk finished`, false, String(e.message ?? e).split("\n")[0]);
    } finally {
      await close();
    }
  }
} finally {
  await app.close();
}

const red = judge("showing", results, { complete: !FILTER });
process.exit(red ? 1 : 0);
