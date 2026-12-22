// What one keystroke costs in the built application, at the size the
// performance findings are measured at.
//
//   npx vite build --minify false --outDir /tmp/before      (on the old code)
//   npx vite build --minify false --outDir /tmp/after       (on the new code)
//   KSAV_CHROMIUM=<chrome-headless-shell> node tools/bench-keystroke.mjs /tmp/before /tmp/after
//
// `NOTES-PERF-FINDINGS.md` says how its numbers were taken: headless Chromium
// on an unminified build, the sefer fixture at 634 KB in the window a document
// opens in, the bundles run alternately because single runs on a loaded
// machine differ by 15% from load alone. This is that, kept in the repository
// so the next finding is measured the way the last one was.
//
// A keystroke is one `view.dispatch` in the body's box and the microtasks it
// queues: the change is mirrored into every other box inside the dispatch,
// and what a box is told afterwards (`panescroll.ts::followNotes`) runs in a
// microtask. Nothing is drawn between two keystrokes, so this is the state's
// cost and the view's update, not layout or paint.
//
// Options:
//   --window a,b   the windows to type in (default: `default`; `all` is every
//                  one). Every figure in the findings page up to P19 is for
//                  the window a document opens in, and a keystroke is paid
//                  once per box, so a window is part of what is measured:
//                    default        the body and the list of its notes
//                    two-lists      a sefer with two series of notes, as it
//                                   opens: the body and a list for each
//                    one-of-two     that sefer with one of its lists closed,
//                                   so the third box can be told from the
//                                   51 KB the second series adds
//                    section        default, the body's box narrowed to the
//                                   section the caret is in
//                    section-notes  the body and a list of one section's notes
//                    note           default, and a third box pinned to one note
//                    source         one box over the raw file
//                    far-notes      default, 81 of the sefer's notes written the
//                                   deferred way, each with a note in its far
//                                   body: the index of notes is then not in
//                                   the order of the file
//   --rounds N     how many times each bundle is run (default 5)
//   --keys N       keystrokes timed in a run (default 200)
//   --sections N   size of the sefer (default 810: 634 KB)
//   --profile      also take a CPU profile of each run and print what the
//                  functions named in --watch cost per keystroke, with
//                  everything they call
//   --watch a,b    the functions to print (default: the notes box's list)
//   --top N        with --profile, the N functions with the most time of
//                  their own
//   --dom          after each run, print a fingerprint of what every box
//                  draws: two bundles that draw the same print the same

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { baseOf, browser } from "../test/pageserve.mjs";
import { sefer, withNotesInFarBodies, withTwoSeries } from "./seferfixture.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const value = args[i + 1];
  args.splice(i, 2);
  return value;
};
const has = (name) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
};
const ROUNDS = Number(flag("rounds", 5));
const KEYS = Number(flag("keys", 200));
const SECTIONS = Number(flag("sections", 810));
const WATCH = String(flag("watch", "hidden,hide,rehidden,notesSpan,notesOf,rescan,structureNear,redrawn,compare")).split(",");
const TOP = Number(flag("top", 0));
const PROFILE = has("profile") || TOP > 0;
const DOM = has("dom");
const WINDOW = String(flag("window", "default"));
const DISTS = args.map((d) => resolve(d));

if (!DISTS.length) {
  console.error("usage: node tools/bench-keystroke.mjs <dist> [<dist> ...] [--window a,b|all] [--rounds N] [--keys N] [--profile]");
  process.exit(2);
}
for (const d of DISTS) {
  if (!existsSync(join(d, "index.html"))) {
    console.error(`${d} holds no index.html: build it with \`npx vite build --minify false --outDir ${d}\``);
    process.exit(2);
  }
}

const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".wasm": "application/wasm",
  ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2",
};

/** `pageserve.mjs::serve`, of any directory: that one serves `dist/` only. */
async function serve(dir) {
  const { base } = baseOf(await readFile(join(dir, "index.html"), "utf8"));
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname));
    const rel = base === "/" ? path : path.replace(new RegExp(`^${base}(?=/|$)`), "");
    const wantsDocument = (req.headers.accept ?? "").includes("text/html");
    for (const file of [join(dir, rel), ...(wantsDocument ? [join(dir, "index.html")] : [])]) {
      try {
        const body = await readFile(file);
        res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
        return res.end(body);
      } catch {
        /* try the next candidate */
      }
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { server, origin: `http://127.0.0.1:${server.address().port}${base === "/" ? "" : base}/` };
}

/** In the page: the boxes on screen, and the one the typing goes into. */
function boxes() {
  const views = [...document.querySelectorAll(".cm-content")].map((el) => el.cmView?.view).filter(Boolean);
  // The body's box is the one that hides nothing: a list of notes hides the
  // text between its bodies, so it draws far fewer lines than it holds.
  const body = views.find((v) => !v.dom.closest("[data-scope-part='notes']") && !v.dom.querySelector(".notes-box-head")) ?? views[0];
  return { views, body };
}

// ------------------------------------------------------------------ the windows

/** Where the typing goes: mid-document, in the prose of a paragraph of the body. */
function caretIn(text) {
  let at = text.indexOf("\n\n", text.length >> 1) + 2;
  while (/[#\s)]/.test(text[at])) at = text.indexOf("\n", at) + 1;
  return at + 5;
}

/** The title of the section a position is in: the last heading above it. */
function sectionAt(text, at) {
  let title = null;
  for (const m of text.matchAll(/^#[^\s#[(]+\[([^\][]*)\]$/gm)) {
    if (m.index > at) break;
    title = m[1].trim();
  }
  if (title === null) throw new Error("no heading stands above the caret");
  return title;
}

/** Inside the body of the first note written after a position. */
function noteAfter(text, at) {
  // A call that ends a line it did not begin, as `seferfixture.mjs` finds one.
  const m = /(?<=\S)#[^\s#[(]+\[(?=[^\][]*\]$)/gm;
  m.lastIndex = at;
  const found = m.exec(text);
  if (!found) throw new Error("no note is written after the caret");
  return found.index + found[0].length + 2;
}

// A stored window, as `src/panes.ts::validTree` reads one back.
const box = (id, scope, mode, leader = null) => ({
  kind: "leaf", id, view: { scope, mode }, scrollTop: 0,
  link: leader ? { leader, mode: "scroll" } : { leader: null, mode: "unlinked" },
});
const beside = (a, b) => ({ kind: "split", id: "p9", dir: "row", frac: 0.62, a, b });
const bodyAnd = (scope) => beside(box("p1", { part: "body" }, "writer"), box("p2", scope, "writer", "p1"));

/**
 * The windows. `text` makes the document from the sefer, `panes` is a window
 * kept in the settings (without one the application derives the window from
 * the document, `src/layouts.ts::layoutFor`), and `arrange` is what a writer
 * does to the window once it is open, done through the page as they would.
 */
const WINDOWS = {
  default: {},
  "two-lists": { text: withTwoSeries },
  "one-of-two": { text: withTwoSeries, panes: () => bodyAnd({ part: "notes", series: ["sources"], depth: 1 }) },
  section: {
    arrange: async (page, pane) => {
      await page.click(`[data-pane="${pane}"] [data-pane-act="menu"]`);
      await page.click('.pane-menu [data-pane-act="narrow"]');
      await page.waitForSelector(`[data-pane="${pane}"] [data-narrow="on"]`, { timeout: 5000 });
    },
  },
  "section-notes": { panes: (text, at) => bodyAnd({ part: "notes", within: sectionAt(text, at) }) },
  note: {
    arrange: async (page, pane, text, at) => {
      const had = await page.evaluate(() => document.querySelectorAll(".cm-content").length);
      // The box is opened on the note the caret is in, and pins it: the
      // document is one argument longer for it, after where the typing goes.
      await page.evaluate(`window.__bench.body.dispatch({ selection: { anchor: ${noteAfter(text, at)} } })`);
      await page.click(`[data-pane="${pane}"] [data-pane-act="open-box"]`);
      await page.click('[data-open-scope="this-note"]');
      await page.click('[data-open-mode="writer"]');
      await page.waitForFunction((n) => document.querySelectorAll(".cm-content").length === n + 1, had, { timeout: 5000 });
    },
  },
  source: { panes: () => box("p1", { part: "file" }, "source") },
  "far-notes": { text: withNotesInFarBodies },
};

const NAMES = WINDOW === "all" ? Object.keys(WINDOWS) : WINDOW.split(",");
for (const name of NAMES) {
  if (!WINDOWS[name]) {
    console.error(`no window is called ${name}: ${Object.keys(WINDOWS).join(", ")}, or all`);
    process.exit(2);
  }
}

/** In the page: the editor of the box with this id. */
const VIEW_OF = `((id) => document.querySelector('[data-pane="' + id + '"] .cm-content').cmView.view)`;

/** One run: the application opened on the sefer in a window, typed into, timed. */
async function run(b, dir, win, text) {
  const { server, origin } = await serve(dir);
  const page = await b.newPage();
  const at = caretIn(text);
  try {
    await page.addInitScript(
      ([doc, panes]) => {
        localStorage.setItem("ksav.onboarded", "1");
        localStorage.setItem("ksav.doc", doc);
        if (panes) localStorage.setItem("ksav.settings", JSON.stringify({ panes }));
      },
      [text, win.panes ? win.panes(text, at) : null],
    );
    await page.goto(origin, { waitUntil: "networkidle" });
    await page.waitForTimeout(2500);
    const opened = await page.evaluate(`(${boxes})().views.map((v) => v.state.doc.length)`);
    if (!opened.length || opened[0] < text.length / 2) throw new Error(`the application did not open the sefer: ${JSON.stringify(opened)}`);
    const pane = await page.evaluate(`(() => {
      const { body } = (${boxes})();
      body.focus();
      body.dispatch({ selection: { anchor: ${at} }, scrollIntoView: true });
      window.__bench = { body };
      return body.dom.closest("[data-pane]").dataset.pane;
    })()`);
    if (win.arrange) {
      await win.arrange(page, pane, text, at);
      // The window may have been drawn again: the body's box is asked for by
      // its id, and the caret put back where the typing goes.
      await page.evaluate(`(() => {
        const body = ${VIEW_OF}(${JSON.stringify(pane)});
        body.focus();
        body.dispatch({ selection: { anchor: ${at} }, scrollIntoView: true });
        window.__bench = { body };
      })()`);
    }
    await page.waitForTimeout(800);
    const info = await page.evaluate(`(${boxes})().views.map((v) => ({
      chars: v.state.doc.length,
      heads: v.dom.querySelectorAll(".notes-box-head").length,
      lines: v.contentDOM.querySelectorAll(".cm-line").length,
    }))`);
    const type = (keys) =>
      page.evaluate(`(async () => {
        const view = window.__bench.body;
        const t0 = performance.now();
        for (let i = 0; i < ${keys}; i++) {
          const at = view.state.selection.main.head;
          view.dispatch({ changes: { from: at, insert: "a" }, selection: { anchor: at + 1 }, userEvent: "input.type" });
          await null;
          await null;
        }
        return performance.now() - t0;
      })()`);
    await type(40);
    await page.waitForTimeout(1500);
    let cdp = null;
    if (PROFILE) {
      cdp = await page.context().newCDPSession(page);
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
      await cdp.send("Profiler.start");
    }
    const ms = await type(KEYS);
    const profile = cdp ? (await cdp.send("Profiler.stop")).profile : null;
    let drawn = null;
    if (DOM) {
      await page.waitForTimeout(800);
      drawn = await page.evaluate(`(${boxes})().views.map((v) => {
        const html = v.contentDOM.innerHTML;
        let h = 2166136261;
        for (let i = 0; i < html.length; i++) h = Math.imul(h ^ html.charCodeAt(i), 16777619) >>> 0;
        return html.length + ":" + h.toString(16);
      })`);
    }
    return { ms: ms / KEYS, info, profile, drawn };
  } finally {
    await page.close().catch(() => {});
    server.close();
  }
}

/** Time per function out of a CPU profile: its own, and with what it calls. */
function tally(profile) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  const step = profile.timeDeltas;
  for (let i = 0; i < profile.samples.length; i++) self.set(profile.samples[i], (self.get(profile.samples[i]) ?? 0) + (step[i] ?? 0));
  const own = new Map();
  const withCalls = new Map();
  const walk = (node, open) => {
    // The bundler numbers a name it has met before (`hidden$1`), and not the
    // same way in two bundles.
    const name = (node.callFrame.functionName || "(anonymous)").replace(/\$\d+$/, "");
    let total = self.get(node.id) ?? 0;
    own.set(name, (own.get(name) ?? 0) + total);
    const first = !open.has(name);
    if (first) open.add(name);
    for (const id of node.children ?? []) total += walk(byId.get(id), open);
    // Counted once where a function calls itself, at the outermost call.
    if (first) {
      open.delete(name);
      withCalls.set(name, (withCalls.get(name) ?? 0) + total);
    }
    return total;
  };
  walk(profile.nodes[0], new Set());
  return { own, withCalls };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const fmt = (ms) => ms.toFixed(2);

const { b, why } = await browser();
if (!b) {
  console.error(`no browser: ${why}`);
  process.exit(1);
}
const plain = sefer(SECTIONS);
console.log(`sefer(${SECTIONS}), ${KEYS} keystrokes a run, ${ROUNDS} rounds, bundles alternated`);
const summary = [];
try {
  for (const name of NAMES) {
    const win = WINDOWS[name];
    const text = win.text ? win.text(plain) : plain;
    console.log(`\nwindow ${name}: ${(text.length / 1024).toFixed(0)} KB (${text.length} characters)`);
    const times = DISTS.map(() => []);
    const watched = DISTS.map(() => new Map());
    const owned = DISTS.map(() => new Map());
    for (let round = 0; round < ROUNDS; round++) {
      for (let d = 0; d < DISTS.length; d++) {
        const { ms, info, profile, drawn } = await run(b, DISTS[d], win, text);
        if (round === 0) console.log(`  ${DISTS[d]}: ${info.length} boxes, ${info.map((i) => `${i.lines} lines and ${i.heads} note headers drawn`).join("; ")}`);
        if (drawn) console.log(`  ${DISTS[d]}: after ${KEYS + 40} keystrokes the boxes draw ${drawn.join(" and ")}`);
        times[d].push(ms);
        if (profile) {
          const { own, withCalls } = tally(profile);
          for (const fn of WATCH) {
            const list = watched[d].get(fn) ?? [];
            list.push((withCalls.get(fn) ?? 0) / 1000 / KEYS);
            watched[d].set(fn, list);
          }
          for (const [fn, us] of own) {
            const list = owned[d].get(fn) ?? [];
            list.push(us / 1000 / KEYS);
            owned[d].set(fn, list);
          }
        }
      }
    }
    console.log("  ms a keystroke");
    for (let d = 0; d < DISTS.length; d++) {
      console.log(`    ${DISTS[d]}\n      median ${fmt(median(times[d]))}   quickest ${fmt(Math.min(...times[d]))}   rounds ${times[d].map(fmt).join(" ")}`);
      summary.push([name, DISTS[d], median(times[d]), Math.min(...times[d])]);
    }
    if (PROFILE) {
      console.log("  ms a keystroke by profile, with everything each calls (median of the rounds)");
      for (let d = 0; d < DISTS.length; d++) {
        console.log(`    ${DISTS[d]}`);
        for (const fn of WATCH) console.log(`      ${fn.padEnd(16)} ${fmt(median(watched[d].get(fn) ?? [0]))}`);
      }
    }
    if (TOP > 0) {
      console.log(`  ms a keystroke by profile, each function's own time, the ${TOP} largest (median of the rounds)`);
      for (let d = 0; d < DISTS.length; d++) {
        console.log(`    ${DISTS[d]}`);
        const rows = [...owned[d]].map(([fn, list]) => [fn, median(list)]).sort((x, y) => y[1] - x[1]).slice(0, TOP);
        for (const [fn, ms] of rows) console.log(`      ${fn.padEnd(28)} ${fmt(ms)}`);
      }
    }
  }
} finally {
  await b.close().catch(() => {});
}

if (NAMES.length > 1) {
  console.log("\nms a keystroke, every window (median, quickest)");
  for (const [name, dist, mid, low] of summary) console.log(`  ${name.padEnd(14)} ${fmt(mid).padStart(6)} ${fmt(low).padStart(6)}   ${dist}`);
}
