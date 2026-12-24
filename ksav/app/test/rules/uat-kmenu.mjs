// The kmenu UAT: menu command prefetch, notes-box replace/find scope, and a
// find hit inside a hidden note.
//
//   KSAV_CHROMIUM=/etc/profiles/per-user/shaul/bin/google-chrome \
//   KSAV_ENGINE_URL=http://127.0.0.1:7911 node test/rules/uat-kmenu.mjs
//
// Serves ksav/app/dist and proxies the engine services to KSAV_ENGINE_URL.

import { createServer, request as httpRequest } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fileMenu } from "./window.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(HERE, "..", "..", "dist");
const ENGINE = process.env.KSAV_ENGINE_URL ?? "http://127.0.0.1:7911";
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `kmenu · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} kmenu · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

const SERVICE = /^\/(insertedit|scan|compile|notes|noteflow|listedit|tableedit|structure|commandedit|headingedit|narrowing|styles|format|commands|templates|sefarim|spell|suggest|direction|outline|marks|numbering|deferred|tags|validity|brackets|jump|reveal|places|words|linked|inbox|mekoros|linkify|refresh|quote|clipboard-source|saved-here|git|tex|assemble|build|build-tex|docx|odt|epub|docfile|export)\b/;

async function serve() {
  const target = new URL(ENGINE);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (SERVICE.test(url.pathname)) {
      const headers = { ...req.headers, host: target.host, origin: target.origin };
      const up = httpRequest(
        { hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers },
        (r) => {
          res.writeHead(r.statusCode ?? 502, r.headers);
          r.pipe(res);
        },
      );
      req.pipe(up);
      up.on("error", () => {
        res.writeHead(502);
        res.end("engine unreachable");
      });
      return;
    }
    const path = normalize(decodeURIComponent(url.pathname));
    const wants = (req.headers.accept ?? "").includes("text/html");
    const files = [join(DIST, path), ...(wants ? [join(DIST, "index.html")] : [])];
    for (const file of files) {
      try {
        const body = await readFile(file);
        res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
        res.end(body);
        return;
      } catch {
        /* try next */
      }
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

const PICK_FILE = () => {
  window.showOpenFilePicker = async () => [
    {
      kind: "file",
      get name() {
        return window.__pick.name;
      },
      getFile: async () => new File([new Uint8Array(window.__pick.bytes)], window.__pick.name),
      queryPermission: async () => "granted",
      requestPermission: async () => "granted",
      isSameEntry: async (o) => o?.name === window.__pick.name,
    },
  ];
};

async function openDoc(browser, origin, name, text, settings = { lang: "he" }) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  await context.addInitScript(() => localStorage.setItem("ksav.onboarded", "1"));
  await context.addInitScript((s) => localStorage.setItem("ksav.settings", JSON.stringify(s)), settings);
  await context.addInitScript(PICK_FILE);
  const errors = [];
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push("console: " + m.text());
  });
  await page.goto(origin, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.evaluate(([n, t]) => {
    window.__pick = { name: n, bytes: [...new TextEncoder().encode(t)] };
    window.__want = t.slice(0, 12);
  }, [name, text]);
  await fileMenu(page, "open");
  await page.waitForFunction(
    () => {
      const v = document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view;
      return !!v && v.state.doc.toString().includes(window.__want);
    },
    null,
    { timeout: 20_000 },
  );
  await page.waitForTimeout(1800);
  return { page, errors, close: () => context.close().catch(() => {}) };
}

const browser = await chromium.launch({
  executablePath: process.env.KSAV_CHROMIUM,
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});
const { server, origin } = await serve();

try {
  // 1. Opening the Insert menu and clicking a command still works against the
  //    old engine (the batch request is refused and rows fall back to one plan
  //    each), and the command lands.
  {
    const { page, errors, close } = await openDoc(browser, origin, "menu.ksav", "שלום עולם.\n");
    try {
      await page.locator("[data-pane] .cm-content").first().click();
      await page.keyboard.press("End");
      await page.evaluate(() => document.querySelector('[data-menu="insert"] .menu-btn')?.click());
      await page.waitForTimeout(600);
      const row = page.locator('.menu-item[data-action="h1"]').first();
      const found = await row.count();
      record("Insert menu draws its rows", found > 0, `rows ${found}`);
      if (found) {
        await page.evaluate(() => document.querySelector('.menu-item[data-action="h1"]')?.click());
        await page.waitForFunction(
          () => (document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc.toString() ?? "").includes("כותרת"),
          null,
          { timeout: 15_000 },
        ).catch(() => {});
        const doc = await page.evaluate(
          () => document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc.toString() ?? "",
        );
        record("a command clicked in the Insert menu lands in the document", doc.includes("כותרת"), doc.slice(0, 120));
      }
      record("menu click: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // 2/3. Find in the body that lands inside a hidden note takes the caret into
  //      the box that shows it, and replace all there stays inside the box.
  {
    const doc = "פתיחה בטקסט עם מילה ייחודית.\nועוד #הערה[מילה ייחודית נסתרת] סוף.\n";
    const { page, errors, close } = await openDoc(browser, origin, "hidden-note.ksav", doc);
    try {
      await page.locator("[data-pane] .cm-content").first().click();
      await page.keyboard.press("Control+f");
      await page.waitForTimeout(400);
      await page.locator(".cm-search input[name=search]").first().fill("נסתרת");
      await page.waitForTimeout(300);
      await page.locator(".cm-search button[name=next]").first().click();
      await page.waitForTimeout(900);
      const where = await page.evaluate(() => {
        const active = document.activeElement?.closest?.("[data-pane]");
        const v = (active ?? document.querySelector("[data-pane]"))?.querySelector?.(".cm-content")?.cmView?.rootView?.view;
        if (!v) return null;
        const at = v.state.selection.main.head;
        return {
          text: v.state.sliceDoc(Math.max(0, at - 6), at + 8),
          panes: document.querySelectorAll("[data-pane]").length,
          activeIsBody: active === document.querySelector("[data-pane]"),
        };
      });
      record(
        "a find hit inside a hidden note lands in the notes box",
        !!where && /נסתרת|סתרת/.test(where.text) && !where.activeIsBody,
        JSON.stringify(where),
      );
      record("hidden note find: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));

      // Now the notes box has the caret; replace a word that is in both.
      await page.keyboard.press("Control+f");
      await page.waitForTimeout(400);
      const search = page.locator(".cm-search input[name=search]").last();
      await search.fill("ייחודית");
      await page.waitForTimeout(300);
      const replace = page.locator(".cm-search input[name=replace]").last();
      await replace.fill("אחרת");
      await page.waitForTimeout(200);
      await page.locator(".cm-search button[name=replaceAll]").last().click();
      await page.waitForTimeout(1000);
      const body = await page.evaluate(
        () => document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc.toString() ?? "",
      );
      record(
        "replace all in the notes box replaces the note's match",
        body.includes("#הערה[מילה אחרת נסתרת]"),
        body.slice(0, 140),
      );
      record("...and leaves the body's match alone", body.startsWith("פתיחה בטקסט עם מילה ייחודית."), body.slice(0, 70));
      const status = await page.locator("#status").innerText().catch(() => "");
      record("...and says how many matches are outside the box", /מחוץ/.test(status) && /1/.test(status), status);
      record("notes replace: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }
} finally {
  await browser.close().catch(() => {});
  server.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`  ${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
