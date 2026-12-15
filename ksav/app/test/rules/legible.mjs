// 3 E, the writer can see the text: every drawn word can be read, in both themes.
//
//   node test/rules/legible.mjs [name-substring]
//
// For every corpus document, imported through File ▸ Import from Org, in the
// light theme and then the dark one, each pane's text is scrolled through a
// screen at a time. At every stop, every element that holds drawn text is
// asked:
//
//   - its text has the contrast WCAG asks of it against what is behind it
//     (4.5:1, or 3:1 at 24px, or 18.66px bold), opacity included;
//   - its line is not cut off at the pane's sides.
//
// Each check names the worst offender: its classes, its ratio, its words.
//
// Expected reds are in `expected.mjs` under `legible`, by document.
//
// # mutants: `legible-dark-ink-dim`

import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";
import { openApp } from "../pageserve.mjs";
import { openWindow, importFile } from "./window.mjs";

const FILTER = process.argv[2];
const DOCS = corpus().filter((d) => !FILTER || d.name.includes(FILTER));
const THEMES = ["light", "dark"];

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `legible · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} legible · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/**
 * Scroll every pane's text through and read each drawn word's contrast and
 * each line's sides. Returns the worst of each, or null. Run in the page.
 */
const READ = async () => {
  const rgba = (s) => {
    const m = s.match(/rgba?\(([^)]+)\)/);
    if (!m) return [0, 0, 0, 0];
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  };
  const over = (top, under) => {
    const a = top[3];
    return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1);
  };
  // What is behind an element: its own background and its ancestors', laid
  // one over the other, down to the page's.
  const behind = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const c = rgba(getComputedStyle(e).backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] >= 1) break;
    }
    let base = [255, 255, 255, 1];
    for (const c of layers.reverse()) base = over(c, base);
    return base;
  };
  const opacity = (el) => {
    let o = 1;
    for (let e = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
    return o;
  };
  const lum = (c) => {
    const ch = c.slice(0, 3).map((v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  let worst = null;
  let cut = null;
  let words = 0;
  const read = (scroller) => {
    const sb = scroller.getBoundingClientRect();
    for (const line of scroller.querySelectorAll(".cm-line")) {
      const lb = line.getBoundingClientRect();
      if (lb.bottom < sb.top || lb.top > sb.bottom || !line.textContent.trim()) continue;
      // A line's sides, by its text: a wrapped line stays inside the pane.
      const range = document.createRange();
      range.selectNodeContents(line);
      const tb = range.getBoundingClientRect();
      if (tb.width && (tb.left < sb.left - 1 || tb.right > sb.right + 1) && !cut) {
        cut = `${line.textContent.trim().slice(0, 40)} · text ${Math.round(tb.left)}–${Math.round(tb.right)}, pane ${Math.round(sb.left)}–${Math.round(sb.right)}`;
      }
    }
    // The words: every text in the pane's content, a table widget's cells too.
    const content = scroller.querySelector(".cm-content");
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.textContent.trim()) continue;
      const el = t.parentElement;
      const eb = el.getBoundingClientRect();
      if (eb.bottom < sb.top || eb.top > sb.bottom || !eb.width) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") continue;
      words++;
      const size = parseFloat(cs.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
      const back = behind(el);
      const fore = rgba(cs.color);
      const seen = over([fore[0], fore[1], fore[2], fore[3] * opacity(el)], back);
      const r = ratio(seen, back);
      const need = large ? 3 : 4.5;
      if (r < need && (!worst || r / need < worst.short)) {
        worst = {
          short: r / need,
          text: `${r.toFixed(2)}:1, needs ${need} · .${[...el.classList].join(".") || el.tagName.toLowerCase()} · ${t.textContent.trim().slice(0, 30)}`,
        };
      }
    }
  };
  for (const scroller of document.querySelectorAll("[data-pane] .cm-scroller")) {
    for (let top = 0; ; top += Math.max(200, scroller.clientHeight - 40)) {
      scroller.scrollTop = top;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      read(scroller);
      if (top + scroller.clientHeight >= scroller.scrollHeight) break;
    }
    scroller.scrollTop = 0;
  }
  return { worst: worst?.text ?? null, cut, words };
};

const app = await openApp({ wait: 1500 });
try {
  for (const doc of DOCS) {
    for (const theme of THEMES) {
      const at = `${doc.name} · ${theme}`;
      const { page, errors, close } = await openWindow(app);
      try {
        await page.evaluate((t) => {
          const s = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
          localStorage.setItem("ksav.settings", JSON.stringify({ ...s, theme: t }));
        }, theme);
        await page.reload({ waitUntil: "networkidle" });
        await page.waitForTimeout(1000);
        const now = await page.evaluate(() => document.documentElement.dataset.theme);
        record(`${at} · the window is in the theme`, now === theme, `data-theme is ${now}`);
        const failed = await importFile(page, doc.org, "importOrg");
        if (failed) {
          record(`${at} · it imports`, false, failed);
          continue;
        }
        await page.waitForTimeout(1500);
        const { worst, cut, words } = await page.evaluate(READ);
        record(`${at} · it read the drawn text`, words > 0, `${words} pieces`);
        record(`${at} · every drawn word has its contrast`, !worst, worst);
        record(`${at} · no line is cut off at the sides`, !cut, cut);
        record(`${at} · nothing threw`, errors.length === 0, errors.slice(0, 2).join(" | "));
      } catch (e) {
        record(`${at} · the walk finished`, false, String(e.message ?? e).split("\n")[0]);
      } finally {
        await close();
      }
    }
  }
} finally {
  await app.close();
}

process.exit(judge("legible", results, { complete: !FILTER }) ? 1 : 0);
