// firstminute's screen checks, over every corpus document (TEST-STAGES 3 E).
//
//   node test/rules/firstlook.mjs [name-substring]
//
// # Why
//
// `firstminute.mjs` asks its questions of one perek. A gap, a size, a fade or
// a jump that shows only in a list, a table or an English document passes
// there. This file asks the same four of every document in `corpus()`:
//
// - every note caption in the box is one size (#343);
// - a note chip stands against its word (#344);
// - the text does not move as the caret walks paragraph → heading → empty
//   line → note (#345);
// - the body keeps its contrast while the notes box is typed in (#348).
//
// Each document gets a fresh window. It is imported through the File menu,
// then reloaded with the stored arrangement gone, so the window is the one the
// document derives (body and notes box), as in firstminute. A document with
// no notes gets only the caret walk.
//
// Expected reds are in `expected.mjs` under `firstlook`, by document.
//
// # mutants: verified 2026-12-14 — 1 killed (`--apart`)
//
// `firstlook-first-caption-own-size` in `src/styles.css`. #348 has no mutant:
// it is red on every document with notes, so a mutant there is the product.
// Run: `node test/mutants.mjs firstlook` (needs `KSAV_CHROMIUM`).

import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";
import { openApp } from "../pageserve.mjs";
import { openWindow, importFile } from "./window.mjs";

const FILTER = process.argv[2];
const DOCS = corpus().filter((d) => !FILTER || d.name.includes(FILTER));

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `firstlook · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} firstlook · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** The panes: which holds the notes box, which the body. Run in the page. */
const PANES = () =>
  [...document.querySelectorAll("[data-pane]")].map((p) => ({ id: p.dataset.pane, box: !!p.querySelector(".notes-box-head") }));

/** The editor view of pane `id`. Run in the page. */
const view = (id) => document.querySelector(`[data-pane="${id}"] .cm-content`)?.cmView?.rootView?.view;

/** Where the caret stops: the first of each kind the body's text has. Run in the page. */
const STOPS = ([viewSrc, id]) => {
  const v = new Function("id", `return (${viewSrc})(id)`)(id);
  const s = v.state.doc.toString();
  const at = (re, skip) => {
    const m = re.exec(s);
    return m ? m.index + skip : -1;
  };
  return Object.fromEntries(
    Object.entries({
      paragraph: at(/^[\p{L}][^\n]{4}/mu, 2),
      heading: at(/#כותרת\d*(?:\([^)]*\))?\[/u, 0),
      empty: at(/\n\n/u, 1),
      note: at(/#הערה\[/u, 7),
    })
      .filter(([, n]) => n >= 0)
      .map(([k, n]) => [k, k === "heading" ? s.indexOf("[", n) + 2 : n]),
  );
};

/** Put the caret at `at` in pane `id`, as a click would. Run in the page. */
const CARET = ([viewSrc, id, at, scroll]) => {
  const v = new Function("id", `return (${viewSrc})(id)`)(id);
  v.focus();
  v.dispatch({ selection: { anchor: at }, userEvent: "select.pointer", scrollIntoView: scroll });
};

/**
 * Where the pane's text area starts on the screen. A stop far down the
 * document scrolls the text, and that is the writer's own move; #345 is the
 * workspace pushed down by a bar that comes and goes, so the scroller's top
 * is what must hold still. Run in the page.
 */
const TOP = (id) => Math.round(document.querySelector(`[data-pane="${id}"] .cm-scroller`).getBoundingClientRect().top);

/** The caption sizes in the box, as [text, size]. Run in the page. */
const CAPTIONS = (id) =>
  [...document.querySelectorAll(`[data-pane="${id}"] .notes-box-head`)].map((h) => [h.textContent, getComputedStyle(h).fontSize]);

/**
 * The gap in px between a chip's digit and the last letter of its word, for
 * the first five chips drawn after a letter. Run in the page. The direction
 * is the line's: in RTL the digit stands left of the letter, in LTR right.
 */
const GAPS = (id) => {
  const out = [];
  for (const chip of document.querySelectorAll(`[data-pane="${id}"] .pm-fn`)) {
    const line = chip.closest(".cm-line");
    if (!line) continue;
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    let prev = null;
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (chip.contains(t)) break;
      if (chip.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_PRECEDING && t.data.length) prev = t;
    }
    if (!prev || !/[\p{L}]$/u.test(prev.data)) continue;
    const word = document.createRange();
    word.setStart(prev, prev.data.length - 1);
    word.setEnd(prev, prev.data.length);
    const digit = document.createRange();
    digit.selectNodeContents(chip);
    const a = word.getBoundingClientRect(),
      b = digit.getBoundingClientRect();
    const rtl = getComputedStyle(line).direction === "rtl";
    out.push(Math.round((rtl ? a.left - b.right : b.left - a.right) * 10) / 10);
    if (out.length >= 5) break;
  }
  return out;
};

/** How many of the body's drawn lines are below full strength. Run in the page. */
const INK = (id) => {
  const lines = [...document.querySelectorAll(`[data-pane="${id}"] .cm-line`)].filter((l) => l.textContent.trim());
  const faded = lines.filter((line) => {
    let o = 1;
    for (let n = line; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
    return o < 0.95;
  });
  return `${faded.length} of ${lines.length} lines faded`;
};

const app = await openApp({ wait: 1500 });
if (app.skip) {
  console.log(`✗ firstlook: no app to open: ${app.skip}`);
  process.exit(1);
}

try {
  for (const doc of DOCS) {
    const { page, errors, close } = await openWindow(app);
    const N = doc.name;
    try {
      const failed = await importFile(page, doc.org, "importOrg").catch((e) => String(e?.message ?? e).split("\n")[0]);
      record(`${N} · imports`, failed === null, failed ?? "");
      if (failed !== null) continue;
      await page.waitForTimeout(1000);
      // the window the document derives: the stored arrangement gone
      await page.evaluate(() => {
        const s = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
        delete s.tabs;
        delete s.panes;
        localStorage.setItem("ksav.settings", JSON.stringify(s));
      });
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForFunction(() => document.querySelector("[data-pane] .cm-content")?.cmView, null, { timeout: 30_000 });
      await page.waitForTimeout(2000);
      const panes = await page.evaluate(PANES);
      const box = panes.find((p) => p.box);
      const body = panes.find((p) => !p.box) ?? panes[0];
      console.log(`    ${N}: ${panes.length} pane(s), ${box ? "a notes box" : "no notes box"}`);

      if (box) {
        const captions = await page.evaluate(CAPTIONS, box.id);
        // Against the size most captions have, so the odd ones are the few.
        const tally = new Map();
        for (const [, s] of captions) tally.set(s, (tally.get(s) ?? 0) + 1);
        const usual = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0];
        const odd = captions.filter(([, s]) => s !== usual).map(([t, s]) => `${t} ${s}`);
        record(`${N} · every note caption is one size (#343)`, odd.length === 0, `${odd.length} of ${captions.length} not ${usual}: ${odd.slice(0, 3).join(", ")}`);
        const gaps = await page.evaluate(GAPS, body.id);
        // A chip after a space or a mark has no word to stand against; with
        // none after a letter on screen there is nothing to measure, and the
        // run says so instead of counting it either way.
        if (gaps.length) record(`${N} · a note chip stands against its word (#344)`, gaps.every((g) => g <= 1.5), `gaps ${gaps.join(", ")} px`);
        else console.log(`  – ${N}: no note chip after a letter on screen, so #344 is not measured here`);
      }

      const stops = await page.evaluate(STOPS, [view.toString(), body.id]);
      const walk = [{ where: "start", top: await page.evaluate(TOP, body.id) }];
      for (const [where, at] of Object.entries(stops)) {
        await page.evaluate(CARET, [view.toString(), body.id, at, true]);
        await page.waitForTimeout(350);
        walk.push({ where, top: await page.evaluate(TOP, body.id) });
      }
      const tops = [...new Set(walk.map((w) => w.top))];
      record(`${N} · the text does not move as the caret moves (#345)`, tops.length === 1, walk.map((w) => `${w.where}@${w.top}`).join(" "));

      if (box && stops.paragraph !== undefined && stops.note !== undefined) {
        await page.evaluate(CARET, [view.toString(), body.id, stops.paragraph, false]);
        await page.waitForTimeout(600);
        const focused = await page.evaluate(INK, body.id);
        const length = () => page.evaluate(([src, id]) => new Function("id", `return (${src})(id)`)(id).state.doc.length, [view.toString(), body.id]);
        const before = await length();
        // Into the first note's text, placed and not clicked: a click on a
        // caption can leave the caret outside the note, where the box refuses.
        const inNote = (await page.evaluate(STOPS, [view.toString(), box.id])).note;
        await page.evaluate(CARET, [view.toString(), box.id, inNote, true]);
        await page.keyboard.type("ט");
        await page.waitForTimeout(600);
        // #348 is a change from the box reaching the body. A keystroke the box
        // refuses (#340) changes nothing, so there is nothing to judge.
        if ((await length()) === before) console.log(`  – ${N}: the box refused the keystroke, so #348 is not measured here`);
        else {
          const away = await page.evaluate(INK, body.id);
          // With the caret in the body, focus mode deliberately fades the
          // lines around the current paragraph; the claim of #348 is that the
          // body is at full contrast once the writer is typing in the notes
          // box, not that it keeps the focused paragraph's dimming.
          record(`${N} · the body keeps its contrast while the box is typed in (#348)`, away.startsWith("0 of "), `body focused ${focused} · typing in the box ${away}`);
          await page.keyboard.press("Control+z");
        }
      }
      record(`${N} · nothing threw`, errors.length === 0, errors.slice(0, 3).join(" | "));
    } catch (e) {
      record(`${N} · the walk finished`, false, String(e.message ?? e).split("\n")[0]);
    } finally {
      await close();
    }
  }
} finally {
  await app.close();
}

const red = judge("firstlook", results, { complete: !FILTER });
process.exit(red ? 1 : 0);
