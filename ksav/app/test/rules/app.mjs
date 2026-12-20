// What the browser rule checks share: the registry, the doors to it, and a
// fresh copy of the app to walk through.
//
// `explore.mjs` (#359) and `surfaces.mjs` (#360) both ask the same two
// questions: which commands exist, and how a writer reaches each one. The
// answer comes from the app's own tables (`actionsurface.ts`, `bindings.ts`),
// bundled the way `test/run.mjs` bundles them, so a command added to the app is
// walked and checked without a line here changing.

import { build } from "esbuild";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { publicRoot } from "../../tools/publicroot.mjs";
import { APP, openApp } from "../pageserve.mjs";

const OUT = path.join(APP, ".tmp-test", "rules");

/**
 * `{ ids, keys, popups }`: every action id the app can run, its shipped keys, and
 * every surface the chrome registry calls a popup, with the selector it wears.
 */
export async function registry() {
  await build({
    entryPoints: ["actionsurface", "bindings", "panels", "placement"].map((m) => path.join(APP, "src", `${m}.ts`)),
    outdir: OUT,
    outExtension: { ".js": ".mjs" },
    format: "esm",
    bundle: true,
    splitting: true,
    plugins: [publicRoot(APP)],
    platform: "neutral",
    external: ["@codemirror/*", "@lezer/*", "@tauri-apps/*"],
    logLevel: "error",
  });
  const { BUILT_IN } = await import(pathToFileURL(path.join(OUT, "actionsurface.mjs")).href);
  const { DEFAULT_KEYS } = await import(pathToFileURL(path.join(OUT, "bindings.mjs")).href);
  const first = (k) => (Array.isArray(k) ? k[0] : k);
  const keys = Object.fromEntries(Object.entries(DEFAULT_KEYS).map(([id, k]) => [id, first(k)]));
  // A popup is a box with no id of its own: it is mounted, read and dismissed in
  // one gesture, and the registry names the class it wears instead.
  const { PANELS } = await import(pathToFileURL(path.join(OUT, "panels.mjs")).href);
  const popups = PANELS.filter((p) => p.kind === "popup").map((p) => ({ id: p.id, selector: p.selector }));
  // The menu of each command comes from the built placement table, not a
  // regex over its source (#413): every entry, however written, is here.
  const { ACTION_PLACE } = await import(pathToFileURL(path.join(OUT, "placement.mjs")).href);
  const menus = Object.fromEntries(Object.entries(ACTION_PLACE).map(([id, p]) => [id, p.menu]));
  return { ids: BUILT_IN.map((a) => a.id), keys, popups, menus };
}

/** CodeMirror's spelling of a key (`Mod-Alt-\`) in Playwright's (`Control+Alt+\`). */
export function chord(key) {
  const parts = key.split(/-(?!$)/);
  const name = { Mod: "Control", Ctrl: "Control", Cmd: "Meta" };
  // A shifted letter is sent as the capital a keyboard types. Playwright sends
  // `Shift+t` as key "t" with Shift held — what Caps Lock does — and CodeMirror
  // reads that as the chord without Shift: Mod-Alt-Shift-t ran Mod-Alt-t.
  const last = parts.length - 1;
  if (parts.includes("Shift") && /^[a-z]$/.test(parts[last])) parts[last] = parts[last].toUpperCase();
  return parts.map((p) => name[p] ?? p).join("+");
}

/**
 * The browser, once, and a way to get a fresh app from it.
 *
 * Each `fresh()` is a new browser context, so nothing a walk left in storage
 * reaches the next one: a shrink replays a list from the same start every time.
 * Returns `{ skip }` instead when there is no app to open.
 */
export async function launch() {
  const app = await openApp({ ribbon: true, wait: 0 });
  if (app.skip) return { skip: app.skip };
  await app.page.close();
  const fresh = async () => {
    const context = await app.browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
    await page.addInitScript(() => localStorage.setItem("ksav.onboarded", "1"));
    await page.goto(app.origin, { waitUntil: "networkidle" });
    await ready(page);
    return { page, context, errors, close: () => context.close().catch(() => {}) };
  };
  return { fresh, close: app.close };
}

/** Wait until the editor has drawn and the ribbon has its commands. */
export async function ready(page) {
  await page.waitForSelector(".cm-content", { timeout: 30_000 });
  await page.waitForSelector('.ribbon-tab[data-tab="insert"]', { timeout: 30_000 });
  await page.waitForTimeout(300);
}

export const haveDist = () => existsSync(path.join(APP, "dist", "index.html"));
