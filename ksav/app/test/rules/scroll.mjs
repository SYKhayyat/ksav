// The preview follows, in the running app (stage 5 E; UAT 1, 32, 33).
//
//   node test/rules/scroll.mjs
//
// # Why
//
// `caretfollow.test.mjs` and `scrollmap.test.mjs` hold the arithmetic: where a
// caret's line lands in the preview, and how a fraction of one pane maps to the
// other. They stand two boxes in with a height and a `scrollTop`. Neither has a
// compiled preview, a real line height, a real `coordsAtPos`, or the settle that
// lands after the engine answers, and every one of UAT 1, 32 and 33 lived in
// that gap: the module answered and the pane went somewhere else.
//
// # What it does
//
// The window is seeded with two boxes: the source, and a preview linked to it.
// The text is set straight into the editor, the compile is waited for, and
// every reading is the preview's own `scrollTop` against its own range:
//
//   1. a short document with the caret at its end does not pin the preview to
//      its bottom (UAT 1);
//   2. in a long document, the caret walking down never moves the preview up,
//      and it moves at all;
//   3. Select All does not move the preview (UAT 33);
//   4. the source scrolled to its top brings the preview to its top, and to its
//      bottom brings the preview to its bottom (UAT 32);
//   5. nothing threw.
//
// The rule is stated in `TEST-STAGES.md`, stage 5, and comes from #119, #137 and
// `decisions/2026-11-13-a-correct-settle-is-a-glide.md`.
//
// # mutants: verified 2026-12-14 —
//
//   - the product as it is: 9 checks, 7 pass, 2 expected (#402 the short
//     document pinned to its bottom, #403 Select All).
//   - `scrollmap.ts`: `endOfScroller` never answers "bottom"
//     (`scroll-bottom-not-clamped`): the rule goes red. Breaking only
//     the follow's clamp in `syncLinkedScroll` survives, rightly: the settle
//     clamps the same end again.
//   - `panescroll.ts`: `followCaretInPreview` returns before it does anything
//     (`scroll-caret-follow-never-runs`):
//     the rule goes red.
//   Executable: `node test/mutants.mjs scroll` (needs `KSAV_CHROMIUM`).

import { judge } from "./expected.mjs";
import { openApp } from "../pageserve.mjs";

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `scroll · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} scroll · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ scroll: no app to open: ${app.skip}`);
  process.exit(1);
}

/** A source box and a preview that scrolls with it, as `panes.validTree` reads one. */
const TREE = {
  kind: "split",
  id: "p3",
  dir: "row",
  frac: 0.5,
  a: { kind: "leaf", id: "p1", view: { scope: { part: "file" }, mode: "source" }, link: { leader: null, mode: "unlinked" }, scrollTop: 0 },
  b: { kind: "leaf", id: "p2", view: { scope: { part: "body" }, mode: "preview" }, link: { leader: "p1", mode: "scroll" }, scrollTop: 0 },
};

const context = await app.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
await context.addInitScript((tree) => {
  localStorage.setItem("ksav.onboarded", "1");
  const s = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
  delete s.tabs;
  s.panes = tree;
  s.syncScroll = true;
  s.followCaret = true;
  localStorage.setItem("ksav.settings", JSON.stringify(s));
}, TREE);
const errors = [];
const page = await context.newPage();
page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
page.on("dialog", (d) => void d.accept().catch(() => {}));
await page.goto(app.origin, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);

const VIEW = () => document.querySelector("[data-pane] .cm-content").cmView.rootView.view;

/** The preview box's scroll, and its range. */
const preview = () =>
  page.evaluate(() => {
    const h = document.querySelector(".preview-host");
    if (!h) return null;
    return { top: Math.round(h.scrollTop), max: Math.max(0, h.scrollHeight - h.clientHeight), pages: h.querySelectorAll("svg, .page, img").length };
  });

/** Put `text` in the source and wait for its pages to be drawn. */
async function put(text, pagesAtLeast) {
  await page.locator("[data-pane] .cm-content").first().click();
  const before = await page.evaluate(() => ({
    compiles: window.__ksavCounters?.().compiles ?? 0,
    status: document.getElementById("status")?.textContent ?? "",
  }));
  await page.evaluate(
    ({ text, VIEW }) => {
      const view = new Function(`return (${VIEW})()`)();
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: 0 } });
      view.scrollDOM.scrollTop = 0;
      view.focus();
    },
    { text, VIEW: VIEW.toString() },
  );
  // The pages measured must be the pages of `text`, not the ones already on
  // screen. This used to wait only for a scrollable preview, which the previous
  // document already was: under load the walk then ran while the new layout was
  // still landing, and a caret step could read a position from the old pages.
  // Wait for this text's own compile to finish (the compile counter and a
  // finished status line) and for at least `pagesAtLeast` pages to be drawn.
  const drawn = await page
    .waitForFunction(
      ({ pagesAtLeast, before }) => {
        const h = document.querySelector(".preview-host");
        const status = document.getElementById("status")?.textContent ?? "";
        const compiles = window.__ksavCounters?.().compiles ?? 0;
        const finished = /^[✓⚠✗]/u.test(status);
        return !!h && compiles > before.compiles && finished &&
          h.querySelectorAll(".page").length >= pagesAtLeast &&
          h.scrollHeight - h.clientHeight > (pagesAtLeast > 1 ? 200 : -1);
      },
      { pagesAtLeast, before },
      { timeout: 60_000 },
    )
    .then(() => true, () => false);
  await page.waitForTimeout(800);
  return drawn;
}

/** Move the caret to the start of line `n` (1-based) and let the follow land. */
async function caretTo(n) {
  await page.evaluate(
    ({ n, VIEW }) => {
      const view = new Function(`return (${VIEW})()`)();
      const line = view.state.doc.line(Math.min(n, view.state.doc.lines));
      view.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
      view.focus();
    },
    { n, VIEW: VIEW.toString() },
  );
  await page.waitForTimeout(700);
}

const near = (a, b, tol = 24) => Math.abs(a - b) <= tol;

try {
  const hosts = await page.evaluate(() => document.querySelectorAll(".preview-host").length);
  record("the seeded window shows a preview box beside the source", hosts === 1, `${hosts} preview boxes`);
  if (hosts !== 1) throw new Error("no preview box: nothing to measure");

  // 1. A short document, the caret at its end (UAT 1).
  {
    const text = "שורה ראשונה של מסמך קצר.\n\nשורה שנייה.\n\nושלישית, אחרונה.";
    await put(text, 1);
    await page.evaluate((VIEW) => {
      const view = new Function(`return (${VIEW})()`)();
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      view.focus();
    }, VIEW.toString());
    await page.keyboard.type(" עוד");
    await page.waitForTimeout(2500);
    const p = await preview();
    record(
      "a short document with the caret at its end does not pin the preview to its bottom (UAT 1)",
      p && (p.max < 50 || p.top < p.max / 2),
      JSON.stringify(p),
    );
  }

  // A long document: enough paragraphs for several pages.
  const para = (i) =>
    `פסקה ${i}: ` + "זהו משפט ארוך שנכתב כדי למלא את העמוד בטקסט רב ולבדוק כיצד התצוגה המקדימה עוקבת אחרי הסמן. ".repeat(3);
  const long = Array.from({ length: 160 }, (_, i) => para(i + 1)).join("\n\n");
  const drawn = await put(long, 4);
  const start = await preview();
  record("the long document draws pages taller than the box", drawn, JSON.stringify(start));
  if (!drawn) throw new Error("the long document did not compile into a scrollable preview");

  // 2. The caret walks down.
  {
    const lines = await page.evaluate((VIEW) => new Function(`return (${VIEW})()`)().state.doc.lines, VIEW.toString());
    const tops = [];
    for (let k = 1; k <= 8; k++) {
      await caretTo(Math.round((lines * k) / 8));
      tops.push((await preview()).top);
    }
    const back = tops.findIndex((t, i) => i > 0 && t < tops[i - 1] - 4);
    record("the caret walking down never moves the preview up", back < 0, `tops: ${tops.join(", ")}`);
    record("…and the preview does move as it walks", tops[tops.length - 1] > tops[0] + 200, `tops: ${tops.join(", ")}`);
  }

  // 3. Select All (UAT 33): from the top, the preview stays where it is.
  {
    await caretTo(1);
    await page.waitForTimeout(800);
    const before = (await preview()).top;
    await page.keyboard.press("Control+a");
    await page.waitForTimeout(1500);
    const after = await preview();
    record("Select All does not move the preview (UAT 33)", near(after.top, before, 40), `before ${before}, after ${after.top} of ${after.max}`);
    await caretTo(1);
  }

  // 4. The linked scroll reaches both ends (UAT 32).
  {
    const scrollSource = (to) =>
      page.evaluate(
        ({ to, VIEW }) => {
          const s = new Function(`return (${VIEW})()`)().scrollDOM;
          s.scrollTop = to === "end" ? s.scrollHeight : 0;
          s.dispatchEvent(new Event("scroll"));
        },
        { to, VIEW: VIEW.toString() },
      );
    await page.mouse.move(300, 450);
    await scrollSource("end");
    await page.waitForTimeout(3000);
    const bottom = await preview();
    record("the source scrolled to its bottom brings the preview to its bottom (UAT 32)", near(bottom.top, bottom.max, 40), JSON.stringify(bottom));
    await scrollSource("top");
    await page.waitForTimeout(3000);
    const top = await preview();
    record("the source scrolled to its top brings the preview to its top (UAT 32)", top.top <= 4, JSON.stringify(top));
  }
} catch (e) {
  record("the run finished", false, String(e?.message ?? e).split("\n")[0]);
}

record("nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
await context.close();
await app.close();
const red = judge("scroll", results, { complete: true });
process.exit(red ? 1 : 0);
