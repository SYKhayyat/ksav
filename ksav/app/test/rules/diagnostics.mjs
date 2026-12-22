// 2 E, the writer can see what went wrong: each error shows, and shows where.
//
// For every corpus document, imported through File ▸ Import from Org, one
// mistake is put in at a known line: a command that does not exist, written at
// the start of a paragraph (a seeded pick, so a red names the same line every
// run). Twice per document, once in Hebrew letters and once in Latin ones. After
// the compile:
//
//   - a row in the problems region (`#diagnostics`) names the mistake, and it
//     is on screen and not covered;
//   - the row says the line the mistake is on;
//   - that line, and no line the document did not already have marked, carries
//     the error mark (`cm-error-line`);
//   - clicking the row puts the caret on that line.
//
// Expected reds are in `expected.mjs` under `diagnostics`, by document.
//
// # mutants: `diagnostics-line-off-by-one`

import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";
import { openApp } from "../pageserve.mjs";
import { openWindow, importFile } from "./window.mjs";

const FILTER = process.argv[2];
const DOCS = corpus().filter((d) => !FILTER || d.name.includes(FILTER));

/** The mistakes: a command name one letter off a real one, and a Latin one. */
const MISTAKES = [
  { script: "Hebrew", name: "הדגשא" },
  { script: "Latin", name: "boldface" },
];

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `diagnostics · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} diagnostics · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** A small stable hash, so the line picked for a document is the same each run. */
const seed = (s) => [...s].reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7);

/**
 * Lines a paragraph starts on: a letter first, a blank line before. A command
 * written there is in markup, not inside code or a raw block. A document with
 * none gets one paragraph added at its end. Run in the page.
 */
const STARTS = () => {
  const v = document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view;
  if (!v) return null;
  const out = [];
  for (let n = 2; n <= v.state.doc.lines; n++) {
    if (/^\p{L}/u.test(v.state.doc.line(n).text) && v.state.doc.line(n - 1).text.trim() === "") out.push(n);
  }
  if (out.length) return out;
  // A document of tables or lists only: a paragraph of its own at the end.
  v.dispatch({ changes: { from: v.state.doc.length, insert: "\n\nסוף.\n" } });
  return [v.state.doc.lines - 1];
};

/** Put `text` at the start of line `n` (or take it away again). Run in the page. */
const WRITE = ([n, text, away]) => {
  const v = document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view;
  const from = v.state.doc.line(n).from;
  v.dispatch(away ? { changes: { from, to: from + text.length } } : { changes: { from, insert: text } });
};

/**
 * The error rows, and the lines carrying the error mark. A mark is read off
 * the editor's DOM after scrolling each line in, so a line counts only if the
 * writer could see it marked. Run in the page.
 */
const SEEN = async (lines) => {
  const views = [...document.querySelectorAll("[data-pane] .cm-content")].map((el) => el.cmView?.rootView?.view).filter(Boolean);
  const rows = [...document.querySelectorAll("#diagnostics .problem[data-severity=error]")].map((row) => {
    const r = row.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + Math.min(r.width / 2, 40), r.top + r.height / 2);
    const onScreen = r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
    return { text: row.textContent ?? "", onScreen, covered: !!hit && !row.contains(hit) };
  });
  const marked = [];
  for (const n of lines) {
    // The note may be shown in the notes box pane while the leader pane folds
    // its lines away, so a line counts as marked if a pane that actually draws
    // it carries the mark (#464).
    //
    // Looked at again for a few seconds: on a loaded machine two frames are not
    // always enough for a long document to be drawn where it was scrolled to.
    look: for (let tries = 0; tries < 30; tries++) {
      for (const v of views) {
        if (n < 1 || n > v.state.doc.lines) continue;
        v.dispatch({ effects: EditorViewScroll(v, n) });
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const dom = v.domAtPos(v.state.doc.line(n).from).node;
        const el = dom.nodeType === 1 ? dom : dom.parentElement;
        const lineEl = el?.closest(".cm-line");
        if (lineEl && v.state.doc.lineAt(v.posAtDOM(lineEl)).number === n && lineEl.classList.contains("cm-error-line")) {
          marked.push(n);
          break look;
        }
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return { rows, marked };
  function EditorViewScroll(view, line) {
    return view.constructor.scrollIntoView(view.state.doc.line(line).from, { y: "center" });
  }
};

/** Every line the editor marks now, by walking the document a screen at a time. Run in the page. */
const ALL_MARKED = async () => {
  const views = [...document.querySelectorAll("[data-pane] .cm-content")].map((el) => el.cmView?.rootView?.view).filter(Boolean);
  const marked = new Set();
  for (const v of views) {
    const s = v.scrollDOM;
    const before = s.scrollTop;
    for (let top = 0; ; top += s.clientHeight * 0.8) {
      s.scrollTop = top;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      for (const el of v.contentDOM.querySelectorAll(".cm-line.cm-error-line")) marked.add(v.state.doc.lineAt(v.posAtDOM(el)).number);
      if (top >= s.scrollHeight - s.clientHeight) break;
    }
    s.scrollTop = before;
  }
  return [...marked].sort((a, b) => a - b);
};

/** The line the caret is on. Run in the page. */
const CARET_LINE = () => {
  const v = document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view;
  return v.state.doc.lineAt(v.state.selection.main.head).number;
};

/**
 * Wait for an error row that names `name`, or the limit.  A corpus sefer can
 * take a while to compile in the browser engine, and the limit is a wait, not
 * a performance claim.
 */
const ROW_LIMIT = 300_000;
async function rowFor(page, name, limit = ROW_LIMIT) {
  const row = page.locator("#diagnostics .problem[data-severity=error]", { hasText: name }).first();
  return row.waitFor({ state: "attached", timeout: limit }).then(() => row, () => null);
}

const app = await openApp({ wait: 1500 });
if (app.skip) {
  console.log(`✗ diagnostics: no app to open: ${app.skip}`);
  process.exit(1);
}

try {
  for (const doc of DOCS) {
    const N = doc.name;
    const { page, close } = await openWindow(app);
    try {
      const failed = await importFile(page, doc.org, "importOrg").catch((e) => String(e?.message ?? e).split("\n")[0]);
      record(`${N} · imports`, failed === null, failed ?? "");
      if (failed !== null) continue;
      const starts = await page.evaluate(STARTS);
      if (!starts?.length) {
        record(`${N} · has a paragraph to put a mistake in`, false, starts ? "no line starts a paragraph" : "no editor");
        continue;
      }
      // What the document marks before any mistake is put in: the rule asks
      // only that the mistake adds its own line, not that the corpus is clean.
      await page.waitForTimeout(3000);
      const before = new Set(await page.evaluate(ALL_MARKED));
      for (const [i, m] of MISTAKES.entries()) {
        const line = starts[(seed(N) + i * 7919) % starts.length];
        const text = `#${m.name} `;
        const at = `${N} · ${m.script} at line ${line}`;
        await page.evaluate(WRITE, [line, text, false]);
        const row = await rowFor(page, m.name);
        record(`${at} · a row names it`, !!row, `no error row named the mistake within ${ROW_LIMIT / 1000} s`);
        if (!row) {
          await page.evaluate(WRITE, [line, text, true]);
          continue;
        }
        await row.scrollIntoViewIfNeeded().catch(() => {});
        const seen = await page.evaluate(SEEN, [line]);
        const mine = seen.rows.find((r) => r.text.includes(m.name));
        record(`${at} · its row is on screen and not covered`, mine?.onScreen && !mine.covered, mine ? `on screen ${mine.onScreen}, covered ${mine.covered}` : "the row went away");
        const said = /שורה (\d+)/u.exec(mine?.text ?? "")?.[1];
        record(`${at} · its row says the line`, Number(said) === line, said ? `says line ${said}` : `names no line: ${(mine?.text ?? "").slice(0, 80)}`);
        const extra = (await page.evaluate(ALL_MARKED)).filter((n) => n !== line && !before.has(n));
        record(`${at} · the line is marked, and only it`, seen.marked.includes(line) && !extra.length, `${seen.marked.includes(line) ? "" : "it is not marked; "}also marked: ${extra.join(", ") || "nothing"}`);
        const go = row.locator(".diag-go").first();
        if (await go.count()) {
          await go.click({ timeout: 10_000 });
          await page.waitForTimeout(300);
          const caret = await page.evaluate(CARET_LINE);
          record(`${at} · clicking it puts the caret there`, caret === line, `caret on line ${caret}`);
        } else record(`${at} · clicking it puts the caret there`, false, "the row has no go button");
        await page.evaluate(WRITE, [line, text, true]);
        await row.waitFor({ state: "detached", timeout: ROW_LIMIT }).catch(() => {});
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

const red = judge("diagnostics", results, { complete: !FILTER });
process.exit(red ? 1 : 0);
