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
import { sefer } from "./seferfixture.mjs";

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
const DISTS = args.map((d) => resolve(d));

if (!DISTS.length) {
  console.error("usage: node tools/bench-keystroke.mjs <dist> [<dist> ...] [--rounds N] [--keys N] [--profile]");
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

/** One run: the application opened on the sefer, typed into, timed. */
async function run(b, dir, text) {
  const { server, origin } = await serve(dir);
  const page = await b.newPage();
  try {
    await page.addInitScript((doc) => {
      localStorage.setItem("ksav.onboarded", "1");
      localStorage.setItem("ksav.doc", doc);
    }, text);
    await page.goto(origin, { waitUntil: "networkidle" });
    await page.waitForTimeout(2500);
    const info = await page.evaluate(`(${boxes})().views.map((v) => ({ chars: v.state.doc.length, heads: v.dom.querySelectorAll(".notes-box-head").length }))`);
    if (!info.length || info[0].chars < text.length / 2) throw new Error(`the application did not open the sefer: ${JSON.stringify(info)}`);
    // The caret goes mid-document, into the prose of a paragraph of the body.
    await page.evaluate(`(() => {
      const { body } = (${boxes})();
      const text = body.state.doc.toString();
      let at = text.indexOf("\\n\\n", text.length >> 1) + 2;
      while (/[#\\s)]/.test(text[at])) at = text.indexOf("\\n", at) + 1;
      body.focus();
      body.dispatch({ selection: { anchor: at + 5 }, scrollIntoView: true });
      window.__bench = { body };
    })()`);
    await page.waitForTimeout(800);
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
const text = sefer(SECTIONS);
console.log(`sefer(${SECTIONS}): ${(text.length / 1024).toFixed(0)} KB (${text.length} characters), ${KEYS} keystrokes a run, ${ROUNDS} rounds, bundles alternated`);
const times = DISTS.map(() => []);
const watched = DISTS.map(() => new Map());
const owned = DISTS.map(() => new Map());
try {
  for (let round = 0; round < ROUNDS; round++) {
    for (let d = 0; d < DISTS.length; d++) {
      const { ms, info, profile, drawn } = await run(b, DISTS[d], text);
      if (round === 0) console.log(`  ${DISTS[d]}: ${info.length} boxes, ${info.map((i) => `${i.chars} characters and ${i.heads} note headers drawn`).join("; ")}`);
      if (drawn) console.log(`  ${DISTS[d]}: after ${KEYS + 40} keystrokes the boxes draw ${drawn.join(" and ")}`);
      times[d].push(ms);
      if (profile) {
        const { own, withCalls } = tally(profile);
        for (const name of WATCH) {
          const list = watched[d].get(name) ?? [];
          list.push((withCalls.get(name) ?? 0) / 1000 / KEYS);
          watched[d].set(name, list);
        }
        for (const [name, us] of own) {
          const list = owned[d].get(name) ?? [];
          list.push(us / 1000 / KEYS);
          owned[d].set(name, list);
        }
      }
    }
  }
} finally {
  await b.close().catch(() => {});
}

console.log("\nms a keystroke");
for (let d = 0; d < DISTS.length; d++) {
  console.log(`  ${DISTS[d]}\n    median ${fmt(median(times[d]))}   quickest ${fmt(Math.min(...times[d]))}   rounds ${times[d].map(fmt).join(" ")}`);
}
if (PROFILE) {
  console.log("\nms a keystroke by profile, with everything each calls (median of the rounds)");
  for (let d = 0; d < DISTS.length; d++) {
    console.log(`  ${DISTS[d]}`);
    for (const name of WATCH) console.log(`    ${name.padEnd(16)} ${fmt(median(watched[d].get(name) ?? [0]))}`);
  }
}
if (TOP > 0) {
  console.log(`\nms a keystroke by profile, each function's own time, the ${TOP} largest (median of the rounds)`);
  for (let d = 0; d < DISTS.length; d++) {
    console.log(`  ${DISTS[d]}`);
    const rows = [...owned[d]].map(([name, list]) => [name, median(list)]).sort((x, y) => y[1] - x[1]).slice(0, TOP);
    for (const [name, ms] of rows) console.log(`    ${name.padEnd(28)} ${fmt(ms)}`);
  }
}
