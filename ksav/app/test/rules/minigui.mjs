// A second GUI, written against the wire and nothing else (TEST-STAGES 2 C,
// #368, #442).
//
//   node test/rules/minigui.mjs
//
// # What this proves that a list of questions cannot
//
// `owners.mjs` says which decisions the core does not own. This one *is* a
// client: one HTML file (`tools/minigui/index.html`) with no build step and no
// import from `app/src`, served from its own origin, allowed onto the engine by
// `KSAV_ALLOWED_ORIGINS` — which is the mechanism a second front end needs and
// which nothing had exercised. If this page can open a document, read its notes,
// and write it back out, then a different GUI can be bolted on. Where it cannot,
// the panel says which service is missing, and that is the list.
//
// # What it asserts
//
//   1. the page is a client: no import, no reference to `app/src`, and in the
//      browser it fetches **nothing** from the product's own bundle;
//   2. every row of its panel, read as a writer would: markup, notes, words,
//      direction, pages, open, save;
//   3. the rows the core cannot answer are exactly the ones listed in
//      `expected.mjs` under #442 — so a service that lands turns its row green,
//      and a row that starts passing while listed is red until the line goes.
//
// # The trap this had to work around
//
// When the core cannot read Org, the page falls back to showing the Org text —
// and then every later row fails for the wrong reason (Org text is not ksav
// markup, so nothing compiles). So the test types a document in by hand, the way
// a writer would, before asking for the pages. A cascade is not a finding.
//
// Needs: `KSAV_CHROMIUM` and a fresh release binary.
//
// # mutants: verified 2026-12-15 — 1 killed, 0 survived
//
//   - `minigui-imports-the-app` adds `import "../../app/src/api.ts"` to the page:
//     the first row of this file goes red, which is the whole point of the page.
//   Executable: `node test/mutants.mjs minigui-imports-the-app` (needs
//   `KSAV_CHROMIUM`).

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { judge } from "./expected.mjs";
import { browser as launchBrowser } from "../pageserve.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "../..");
const PAGE = path.resolve(APP, "../tools/minigui/index.html");
const BIN = path.resolve(APP, "../engine/target/release/ksav");
const ORG = path.join(APP, "test/rules/corpus/synth-multiline-note.org");

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `minigui · ${id}`, ok: !!ok, detail });
  if (ok) console.log(`  ✓ minigui · ${id}`);
  else console.log(`  ✗ minigui · ${id}  — ${detail}`);
};

// ---- 1. it is a client, by inspection ----
const html = readFileSync(PAGE, "utf8");
record(
  "the page imports nothing from the app",
  !/^\s*import\s|\bfrom\s+["'][^"']*src\//mu.test(html) && !/src\//u.test(html.replace(/app\/src/u, "")),
  "the page references app/src, so it is not a second client",
);

if (!existsSync(BIN)) {
  console.log("✗ minigui: no ksav release binary (cargo build --release in ksav/engine)");
  process.exit(1);
}

// ---- 2. serve the page, and let the engine know this origin ----
const ui = createServer((req, res) => {
  try {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(readFileSync(PAGE));
  } catch (e) {
    res.writeHead(500);
    res.end(String(e));
  }
});
await new Promise((r) => ui.listen(0, "127.0.0.1", r));
const uiUrl = `http://127.0.0.1:${ui.address().port}`;

const enginePort = 7600 + (process.pid % 100);
const engineUrl = `http://127.0.0.1:${enginePort}`;
const engine = spawn(BIN, ["serve", `127.0.0.1:${enginePort}`], {
  stdio: "ignore",
  env: { ...process.env, KSAV_ALLOWED_ORIGINS: uiUrl },
});
for (let i = 0; i < 240; i++) {
  try {
    const r = await fetch(`${engineUrl}/commands`, { signal: AbortSignal.timeout(1000) });
    if (r.ok) break;
  } catch {
    /* the port is not bound yet */
  }
  await new Promise((r) => setTimeout(r, 250));
}

// ---- 3. drive it like a writer ----
//
// The browser comes from `pageserve.browser()`, which tries the one this machine
// names, then the three channels the runner already has, then playwright's own
// download — in that order, and for the reason written there at length: a CI
// runner downloads no browser, so asking playwright for `executablePath()` here
// threw `Executable doesn't exist at …/chrome-headless-shell` and took the `latex`
// job down on every push (2026-12-15). A fence that cannot start its browser must
// say so as a *skip with a reason*, never as a crash in the middle of a gate.
const launched = await launchBrowser();
if (launched.why) {
  console.log(`✗ minigui: no browser to drive it with: ${launched.why}`);
  process.exit(1);
}
const browser = launched.b;
const page = await browser.newPage();
const resources = [];
page.on("request", (r) => resources.push(r.url()));

/** The panel, as the page wrote it: id → the row's own words and whether it is green. */
const panel = () => page.evaluate(() => [...document.querySelectorAll("#panel li")].map((li) => ({
  id: li.id,
  ok: li.className === "ok",
  said: li.textContent,
})));

try {
  await page.goto(`${uiUrl}/?engine=${encodeURIComponent(engineUrl)}`, { waitUntil: "load" });
  const rowOf = (id, from) => from.find((r) => r.id === id);

  // First a document typed in, which is the one journey that does not depend on
  // the core reading Org: what the markup is, the notes, the pages. Asking these
  // through the Org fallback would fail for the fallback's reason, and a cascade
  // is not a finding.
  const TYPED = "#שער[בדיקה]\n\nהגמרא מקשה#הערה[הערה], ותירצה.\n";
  await page.fill("#text", TYPED);
  await page.click("#reload");
  await page.waitForFunction(() => document.body.dataset.looked === "1", null, { timeout: 60_000 });
  const typed = await panel();
  record("the page shows what the markup is", rowOf("scan", typed)?.ok === true, rowOf("scan", typed)?.said ?? "no row");
  record("the page shows the notes the core reports", rowOf("notes", typed)?.ok === true, rowOf("notes", typed)?.said ?? "no row");
  record("the page can ask for the pages", rowOf("pages", typed)?.ok === true, rowOf("pages", typed)?.said ?? "no row");
  record("the page can ask for the words", rowOf("words", typed)?.ok === true, rowOf("words", typed)?.said ?? "no row");
  record("the page can ask which way the prose runs", rowOf("direction", typed)?.ok === true, rowOf("direction", typed)?.said ?? "no row");

  // Then the writer's own file, and the file they keep.
  // `dataset.looked` is already "1" from the last look, so the wait has to be for
  // the *next* one: a panel read too early is a panel from the previous document.
  const before = await page.evaluate(() => document.body.dataset.lookedAt ?? "0");
  await page.setInputFiles("#file", ORG);
  await page.waitForFunction((was) => (document.body.dataset.lookedAt ?? "0") !== was, before, { timeout: 60_000 });
  const opened = await panel();
  record("a writer can open an Org file on this page", rowOf("open", opened)?.ok === true, rowOf("open", opened)?.said ?? "no row");

  await page.click("#save");
  await page.waitForTimeout(1500);
  const afterSave = await panel();
  record("the page can write the document back out", rowOf("save", afterSave)?.ok === true, rowOf("save", afterSave)?.said ?? "no row");

  // ---- 4. and it really is a client ----
  const borrowed = resources.filter((u) => /\/src\/|\/assets\/|ksav_wasm/u.test(u) && !u.startsWith(uiUrl));
  record("the page fetched nothing from the product's own bundle", borrowed.length === 0, borrowed.slice(0, 3).join(", "));
  record("the page is the only origin it uses", resources.every((u) => u.startsWith(uiUrl) || u.startsWith(engineUrl)), `${resources.length} requests`);
} finally {
  await browser.close();
  engine.kill();
  ui.close();
}

const red = judge("minigui", results, { complete: true });
console.log(`\nminigui: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red`);
process.exit(red ? 1 : 0);
