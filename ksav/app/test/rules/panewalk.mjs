// A random walk of split, swap, move and close keeps every pane once, and every
// tab its own document (TEST-STAGES 4 A, 7 C; UAT 35).
//
//   node test/rules/panewalk.mjs [steps] [seed]
//
// # Why
//
// UAT 35: "When I tried to move one window to an empty tab, it moved it twice,
// once with the preview. When I tried to move one to a tab with something, it
// knocked out what was there already, and brought it with another copy and a
// preview." `browser-arrangement` makes one split, one drag and one second
// tab. Nothing walks the pane menu, so nothing sees a pane in two tabs or a
// tab that has lost its document.
//
// # What it does
//
// Two tabs, each with a document of its own text. Then a seeded walk, through
// the pane head's own buttons and its ⋯ menu: split across or down, close,
// swap with a pane, move to an edge, move to a new tab, move to another tab,
// click a tab. After every step:
//
//   - every pane id is in exactly one stored tab (`ksav.settings`.tabs);
//   - the window draws exactly the active tab's panes, once each;
//   - the step did what it says: a split adds one pane, a close takes one, a
//     swap or an edge move keeps the same panes, a move takes one pane out of
//     this tab and puts it in the other;
//   - every source pane on screen shows the active tab's document, and that
//     tab's document is the one it had (a move into a tab does not replace
//     what the tab showed);
//   - nothing threw.
//
// A failure names the step and the seed, so it can be walked again.
//
// # mutants: `panewalk-moved-pane-stays-behind` — verified 2026-12-15, killed
//   (movePaneToTab keeps the pane in the tab it left)

import { judge } from "./expected.mjs";
import { openApp } from "../pageserve.mjs";
import { registry } from "./app.mjs";
import { act, openWindow } from "./window.mjs";

const STEPS = Number(process.argv[2] ?? 40);
const SEEDS = process.argv[3] ? [Number(process.argv[3])] : [1, 2, 3];

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `panewalk · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} panewalk · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** mulberry32: the same walk for the same seed. */
const rng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** What the window and the store say, in one read. */
const look = (page) =>
  page.evaluate(() => {
    const leaves = (n, out = []) => {
      if (!n) return out;
      if (n.kind === "leaf") out.push(n.id);
      else {
        leaves(n.a, out);
        leaves(n.b, out);
      }
      return out;
    };
    const stored = JSON.parse(localStorage.getItem("ksav.settings") ?? "{}").tabs ?? { tabs: [], active: 0 };
    const shown = [...document.querySelectorAll("section.pane[data-pane]")].filter((s) => s.getBoundingClientRect().width > 0);
    const texts = shown
      .filter((s) => s.classList.contains("source-pane"))
      .map((s) => s.querySelector(".cm-content")?.cmView?.rootView?.view?.state.doc.toString() ?? null);
    const status = document.querySelector("#status, .status")?.textContent ?? "";
    return {
      tabs: stored.tabs.map((t) => ({ id: t.id, panes: leaves(t.tree) })),
      active: stored.active,
      shown: shown.map((s) => s.dataset.pane),
      kinds: shown.map((s) => (s.classList.contains("preview-pane") ? "preview" : s.classList.contains("source-pane") ? "source" : "other")),
      texts,
      strip: document.querySelectorAll("#tabstrip .tab").length,
      status,
    };
  });

const setText = (page, text) =>
  page.evaluate((text) => {
    const view = document.querySelector("section.source-pane .cm-content").cmView.rootView.view;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  }, text);

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ panewalk: no app to open: ${app.skip}`);
  process.exit(1);
}
const reg = await registry();

for (const seed of SEEDS) {
  const random = rng(seed);
  const pick = (xs) => xs[Math.floor(random() * xs.length)];
  const { page, errors, close } = await openWindow(app);
  const fails = [];
  const fail = (step, what) => fails.push(`step ${step}: ${what}`);
  try {
    // Two tabs, two documents. `docOf` follows the tab id from here on.
    const TEXT = { first: `מסמך ראשון, זרע ${seed}.`, second: `מסמך שני, זרע ${seed}.` };
    await page.locator("section.source-pane .cm-content").first().click();
    await setText(page, TEXT.first);
    await page.waitForTimeout(800);
    await act(page, reg, "newDocTab");
    await page.waitForTimeout(1500);
    await page.locator("section.source-pane .cm-content").first().click();
    await setText(page, TEXT.second);
    await page.waitForTimeout(800);
    let s = await look(page);
    if (s.tabs.length !== 2) throw new Error(`newDocTab left ${s.tabs.length} tabs`);
    /** tab id → the text its source panes must show. */
    const textOf = { [s.tabs[0].id]: TEXT.first, [s.tabs[1].id]: TEXT.second };
    const walk = [];
    /** What the moves were, so a pass says what it covered. */
    const tally = { "move-tab": 0, refused: 0, "preview to another document": 0, preview: 0, "move-new": 0, swap: 0, edge: 0, close: 0 };

    for (let step = 1; step <= STEPS; step++) {
      const before = s;
      const here = before.tabs[before.active];
      const others = before.tabs.map((t, i) => i).filter((i) => i !== before.active);
      const choices = ["split-across", "split-down", "tab", "preview"];
      if (here.panes.length > 1) choices.push("close", "swap", "edge");
      if (here.panes.length > 1) choices.push("move-new", "move-tab", "move-tab");
      const kind = pick(choices);
      const paneIndex = Math.floor(random() * before.shown.length);
      const pane = before.shown[paneIndex];
      const section = page.locator(`section.pane[data-pane="${pane}"]`);
      const menu = async (row) => {
        await section.locator('[data-pane-act="menu"]').click();
        const items = page.locator(row);
        await items.first().waitFor({ state: "visible", timeout: 3000 });
        const n = await items.count();
        const i = Math.floor(random() * n);
        const label = await items.nth(i).getAttribute(row.slice(1, -1));
        await items.nth(i).click();
        return label;
      };
      let did = kind;
      let target = null;
      if (kind === "split-across" || kind === "split-down") {
        await section.locator('[data-pane-act="menu"]').click();
        await page.locator(`.pane-menu [data-pane-act="${kind}"]`).first().click();
      } else if (kind === "close") {
        await section.locator('[data-pane-act="close"]').click();
      } else if (kind === "preview") {
        // ⊞ → the body → pages: a preview beside this box, naming its document.
        await section.locator('[data-pane-act="open-box"]').click();
        await page.locator(`[data-open-scope='{"part":"body"}']`).first().click();
        await page.locator('[data-open-mode="preview"]').first().click();
      } else if (kind === "swap") {
        did += ` ${await menu("[data-swap-with]")}`;
      } else if (kind === "edge") {
        did += ` ${await menu("[data-move-edge]")}`;
      } else if (kind === "move-new") {
        await section.locator('[data-pane-act="menu"]').click();
        await page.locator('[data-move-tab="new"]').click();
      } else if (kind === "move-tab") {
        target = pick(others);
        await section.locator('[data-pane-act="menu"]').click();
        await page.locator(`[data-move-tab="${target}"]`).click();
        did += ` ${target}`;
      } else {
        target = pick(others);
        await page.locator("#tabstrip .tab .tab-main").nth(target).click();
        did += ` ${target}`;
      }
      await page.keyboard.press("Escape").catch(() => {});
      // A tab switch opens its document asynchronously: give the window up to
      // 4 s to show the text it should before reading it as wrong.
      await page.waitForTimeout(900);
      s = await look(page);
      for (let waited = 0; waited < 4000; waited += 400) {
        const want = textOf[s.tabs[s.active]?.id];
        if (want === undefined || s.texts.every((t) => t === want)) break;
        await page.waitForTimeout(400);
        s = await look(page);
      }
      const label = `${did} on ${kind === "tab" ? "the strip" : `${before.kinds[paneIndex]} pane ${pane}`}`;
      walk.push(label);

      // Every pane once, across every tab.
      const all = s.tabs.flatMap((t) => t.panes);
      const twice = all.filter((p, i) => all.indexOf(p) !== i);
      if (twice.length) fail(step, `${label}: pane ${twice.join(", ")} is stored twice`);
      // The window draws the active tab, once each.
      const now = s.tabs[s.active];
      const drawn = [...s.shown].sort().join(",");
      if (!now || drawn !== [...now.panes].sort().join(",")) fail(step, `${label}: the window draws ${s.shown.join(",")}, the active tab holds ${now?.panes.join(",")}`);
      if (s.strip !== s.tabs.length && s.tabs.length > 1) fail(step, `${label}: the strip shows ${s.strip} tabs, ${s.tabs.length} are stored`);

      // The step did what it says.
      const count = (st) => st.tabs.reduce((n, t) => n + t.panes.length, 0);
      const delta = count(s) - count(before);
      const want = kind.startsWith("split") || kind === "preview" ? 1 : kind === "close" ? -1 : 0;
      if (delta !== want) fail(step, `${label}: ${delta >= 0 ? "+" : ""}${delta} panes, expected ${want >= 0 ? "+" : ""}${want}`);
      if (kind === "swap" || kind === "edge") {
        if ([...now.panes].sort().join() !== [...here.panes].sort().join()) fail(step, `${label}: the tab's panes changed from ${here.panes} to ${now.panes}`);
      }
      if (kind in tally && kind !== "move-tab") tally[kind]++;
      if (kind === "move-new") {
        if (s.tabs.length !== before.tabs.length + 1) fail(step, `${label}: ${before.tabs.length} → ${s.tabs.length} tabs`);
        else if (now.panes.join() !== pane) fail(step, `${label}: the new tab holds ${now.panes}, not just ${pane}`);
        const left = s.tabs.find((t) => t.id === here.id);
        if (left?.panes.includes(pane)) fail(step, `${label}: ${pane} is still in the tab it left`);
        // The new tab shows the document the pane was showing.
        if (now) textOf[now.id] = textOf[here.id];
      }
      if (kind === "move-tab") {
        const to = before.tabs[target];
        const after = s.tabs.find((t) => t.id === to.id);
        const refused = s.tabs.find((t) => t.id === here.id)?.panes.includes(pane);
        tally["move-tab"]++;
        if (refused) tally.refused++;
        else if (before.kinds[paneIndex] === "preview" && textOf[here.id] !== textOf[to.id]) tally["preview to another document"]++;
        if (!refused) {
          const lost = to.panes.filter((p) => !after?.panes.includes(p));
          if (lost.length) fail(step, `${label}: the tab it went into lost ${lost.join(", ")}`);
          if (!after?.panes.includes(pane)) fail(step, `${label}: ${pane} is in neither tab`);
        }
      }

      // Every source pane shows the active tab's own document.
      const expected = textOf[now?.id];
      const wrong = s.texts.filter((t) => t !== expected);
      if (now && expected !== undefined && wrong.length) {
        const whose = Object.entries(TEXT).find(([, v]) => v === wrong[0])?.[0] ?? JSON.stringify(wrong[0]);
        fail(step, `${label}: the tab shows the ${whose} document's text, it had the ${Object.entries(TEXT).find(([, v]) => v === expected)?.[0]}`);
        // Follow the window from here, so one fault is reported once.
        textOf[now.id] = wrong[0];
      }
      if (errors.length) fail(step, `${label}: threw ${errors.join("; ")}`);
      if (fails.length >= 6) break;
    }
    console.log(`    seed ${seed} moves: ${Object.entries(tally).map(([k, n]) => `${k} ${n}`).join(", ")}`);
    record(`seed ${seed} · ${STEPS} steps keep every pane once and every tab its document`, fails.length === 0, `${fails.slice(0, 6).join(" | ")}  [walk: ${walk.join(" → ")}]`);
  } catch (e) {
    record(`seed ${seed} · the walk finished`, false, `${String(e?.message ?? e).split("\n")[0]}; ${fails.join(" | ")}`);
  }
  record(`seed ${seed} · nothing threw`, errors.length === 0, errors.slice(0, 3).join(" | "));
  await close();
}

await app.close();
const red = judge("panewalk", results, { complete: true });
process.exit(red ? 1 : 0);
