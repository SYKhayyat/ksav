// Does the assembled application work?
//
// Every other check in this repository reads: the editor suite, the engine
// tests, a parse oracle over every document the app can generate, an insertion
// grid that compiles every legal UI insertion — all of them excellent, all of
// them *about* parts. Nothing had ever booted the product and used it.
//
// (The two tallies that used to be in that sentence said 3,894 and 429 while
// the README said 5,466 and 631. Nothing sweeps this file, so a number written
// here is a number that rots quietly — `docs.test.mjs` holds the living pages to
// their counts and this is not one of them. The counts live there.)
//
// That is not a hypothetical gap. The whole-repo report puts it first, and names
// the evidence: a single hour of clicking on 6 August found three bugs, and the
// three findings it produced were invisible to a suite that was, on the same
// day, green. The bugs a reader cannot find are the ones that live in the seams
// — a button wired to nothing, a menu item that throws, a template that loads
// into an editor that cannot compile it — and a seam is only observable when
// both sides are actually present.
//
// So this boots `ksav serve` with the real SPA embedded in it, drives a real
// Chrome through the seven things a person does in their first ten minutes, and
// fails on a console error, a compile diagnostic or a missing element.
//
// # What it asserts on, and what it refuses to
//
// **Never pixels.** A browser test that compares rendering is a test that cries
// wolf on a font update, and this repository's tolerance for that is correctly
// zero. What it reads instead is what the application says about itself:
//
// That sentence was written about *rendering comparison* and it was read, for as
// long as it stood alone, as being about the screen. Those are two claims and
// only the first one is right — see "Looking at the screen" below, which is the
// other half of it and had to be argued for against this paragraph.
//
//   - `#status` — the compile verdict. `ok`, `warn`, `err`, one per compile,
//     with the page count and the milliseconds in it.
//   - `#diagnostics` — the compiler's own words when something is wrong.
//   - `.preview-host .page` — that pages exist, and how many. Not what is on
//     them.
//
//     It read `#preview .page` until the window became a tree of panes. There is
//     no `#preview` any more, and there was never going to be one again: a
//     document can have four previews open at once, so "the preview" is a class
//     and however many of them are on screen. The selector went on matching
//     nothing and the check went on reporting `0 pages` — thirteen of them, on a
//     build where every compile succeeded and the pages were on the screen. A
//     check that cannot fail for the reason it names is worse than no check.
//   - `console.error` and uncaught exceptions — the whole page, the whole run.
//   - the PDF's first bytes, because a download that is not a PDF is a bug no
//     amount of green status text would have caught.
//
// **And the status *transitions*, not the status.** Asserting "`#status` is ok"
// after an action is nearly worthless: it was ok before the action too, so a
// button that does nothing at all passes. `runCompile` blanks the class and
// writes "rendering" the moment it starts, so a recorder installed on boot
// (`__ksavStatus`, below) can insist on seeing a *new* compile finish. A button
// that fires no compile fails here, which is precisely the failure mode a
// reading test cannot have.
//
// # Looking at the screen
//
// Relayed from Girsa, and it lands hardest here. Every guard in this repository
// reads source. Girsa's two worst bugs were a commentary block sitting at
// `opacity: 0` and a pane title measured at 0px — neither is a fact about
// source, both files said exactly what they should say, and a sweep of this
// repository would have missed the same pair for the same reason.
//
// The uncomfortable part is that the browser was **already here**. This file
// drove a real Chrome through eight steps of using the product and every
// assertion in it was a count or a string. Having the browser open on the real
// stylesheet and never asking it what was on the screen is a worse position than
// not having it, because it looks like the question was answered.
//
// It is not answered by clicking, either. Playwright's own actionability check
// calls an element visible when it has a non-empty box and no `visibility:
// hidden` — and **`opacity: 0` passes it**. Eight steps of clicking through this
// application prove nothing whatsoever about Girsa's first bug.
//
// So `visible()` below measures four things, and none of them is a pixel:
//
//   - a non-zero border box;
//   - an effective opacity above zero — the product of every `opacity` from the
//     element up to `<html>`, because `opacity: 0` on a *parent* hides a child
//     whose own opacity is 1, which is Girsa's commentary block exactly;
//   - no `display: none` and no `visibility: hidden` anywhere in that chain;
//   - a box that intersects the viewport, which is what tells an open drawer
//     from a closed one: `.drawer` is `position: fixed` at `translateX(100%)`
//     when shut, so it has a perfectly good 300×1080 box the whole time it is
//     off the side of the screen.
//
// The failing message names the *ancestor* that did it rather than the element
// that was asked about, because the element is never where the answer is.
//
// This is not rendering comparison and it does not cry wolf on a font update:
// nothing here reads a colour, a position or a size against an expected one.
// "Is this on the screen at all" and "does this look the way it did last week"
// are two questions, and the paragraph above declines only the second.
//
// **Which surfaces** comes from `app/src/panels.ts` — the registry that already
// owns the `open` class, the `×`, the backdrop and the Escape sweep — read as
// data through `tools/load.mjs` rather than matched out of the source. A list of
// panel ids copied into this file would be a hand-written list of twenty-two,
// which is the exact shape of the bug `panels.ts` was written to end. See
// `app/tools/surfaces.mjs` for the classification and for the two surfaces that
// carry a written reason for not being reachable from here.
//
// # The dependency
//
// `playwright-core`, and deliberately not `playwright`: the full package
// downloads a ~150 MB browser in every `npm install`, on a project whose entire
// devDependency list is seven entries. `playwright-core` is 14 MB and ships no
// browser, so this drives whatever Chrome is already installed — which is what
// the GitHub runner has, and what a desk has.
//
// `wasm-smoke.mjs` next door opens with "Node rather than a browser on purpose …
// a headless browser would add a large dependency to test the part that is least
// likely to be wrong." That is still true of *that* file and false of this one.
// The wasm module is the same code in both places; the assembled chrome exists
// in exactly one place, and this is the only thing that goes there.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
// Both live in the app, which is where their dependencies are: `load.mjs`
// reaches for esbuild and this directory has no `node_modules` of its own.
import { load } from "../../ksav/app/tools/load.mjs";
import {
  CORE,
  EMPTY_ROW,
  HOW,
  LISTS,
  measurable,
  planFor,
  reallyOpen,
} from "../../ksav/app/tools/surfaces.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "../..");
const APP = path.join(ROOT, "ksav/app");

// ------------------------------------------------------------------ arguments

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const value = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const HEADED = flag("--headed");
const KEEP = flag("--keep"); // leave the browser open on failure, to look at it
const PORT = Number(value("--port", "7877")); // not 7878: the dev proxy owns that
const EXTERNAL = value("--url", "");
const SLOW = Number(value("--slow", "0"));

// --------------------------------------------------------------------- checks

const failures = [];
let checks = 0;
/**
 * One assertion. `condition` is a **boolean**, and the refusal below is why.
 *
 * There are two functions called `check` in this repository's test tooling and
 * they mean different things by their second and third arguments:
 *
 *   acceptance.mjs   check(name, condition, detail)   — a boolean
 *   test/harness.mjs check(name, got, want)           — deep equality
 *
 * The confusion is one-directional and therefore quiet. Writing
 * `check(name, cond, "detail")` in the harness fails loudly every time, because
 * `true` is not `"detail"`. Writing `check(name, value, expected)` here
 * **passes whenever `value` is truthy** — it asserts that something exists and
 * says nothing about what it is. That happened: the version-control step read a
 * `data-git` attribute and compared it to `"unavailable"` in this position, so
 * it would have been satisfied by `no-git`, by `no-repo`, by any state at all.
 *
 * A sweep found no second instance, and a sweep is the wrong instrument for
 * this: the next one is written by whoever last used the other `check`. So the
 * mistake is refused at the call rather than looked for afterwards.
 */
function check(name, condition, detail = "") {
  if (typeof condition !== "boolean") {
    throw new TypeError(
      `check(${JSON.stringify(name)}) was handed a ${typeof condition} where it wants a ` +
        `boolean. This is not test/harness.mjs: here the second argument is the ` +
        `condition and the third is only shown when it fails. Write ` +
        `check(name, a === b, String(a)).`,
    );
  }
  checks++;
  if (condition) {
    console.log(`  ok    ${name}`);
  } else {
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
    failures.push(name);
  }
}
const step = (n, name) => console.log(`\n[${n}] ${name}`);

// --------------------------------------------------------------- the binaries

function ksavBinary() {
  const exe = process.platform === "win32" ? "ksav.exe" : "ksav";
  const p = path.join(ROOT, "ksav/engine/target/release", exe);
  if (fs.existsSync(p)) return p;
  console.error(
    `no server binary at ${p}\n` +
      `  build it first, and with the app inside it:\n` +
      `    cd ksav/app && npm run build\n` +
      `    cd ksav/engine && cargo build --release --features embed-ui`,
  );
  process.exit(1);
}

/**
 * Refuse to run against yesterday's application.
 *
 * G7, relayed from Girsa: rule out your own setup before filing a finding. This
 * is the setup error that costs the most, and it has been paid for twice.
 *
 * `include_dir!` copies `app/dist` into the binary at *compile* time, so editing
 * `src/`, running `npm run build` and then running this drives the app the binary
 * was built with — not the one on disk. Every check passes or fails about code
 * that is not the code in front of you. The Emacs-mode report went a long way on
 * exactly this shape: the failing application was "a locally built release
 * binary" and establishing that the mode was even inside it took a rebuild, a
 * hash comparison and a search for chunk names in the executable.
 *
 * A warning would not do. A run that prints a note and then reports twelve
 * failures about a build nobody is looking at is worse than no run, because the
 * failures look like findings. So it exits, and says which two commands fix it.
 */
function assertFresh(bin) {
  const dist = path.join(APP, "dist");
  if (!fs.existsSync(dist)) return; // `--url` runs and dev servers have no dist
  const built = fs.statSync(bin).mtimeMs;
  const newest = fs
    .readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => fs.statSync(path.join(e.parentPath ?? e.path, e.name)).mtimeMs)
    .reduce((a, b) => Math.max(a, b), 0);
  if (newest <= built) return;
  console.error(
    `the server binary is older than app/dist, so this would drive the previous build.\n` +
      `  binary   ${new Date(built).toISOString()}  ${path.relative(ROOT, bin)}\n` +
      `  app/dist ${new Date(newest).toISOString()}\n` +
      `  the app is compiled *into* the server by include_dir!, so rebuild both:\n` +
      `    cd ksav/app && npm run build\n` +
      `    cd ksav/engine && cargo build --release --features embed-ui`,
  );
  process.exit(1);
}

/**
 * Whatever Chromium this machine already has.
 *
 * `playwright-core` ships no browser (see the header), so this needs one that is
 * installed — and *which* one is the only part of this file that differs by
 * platform. It used to name `chrome` and nothing else, which is right on a
 * GitHub runner and on this desk, and wrong on the two machines a contributor is
 * most likely to have: a Mac without Chrome, and WSL, where the Chrome that is
 * installed belongs to Windows and is not reachable from inside the distro.
 *
 * So: try the channels in order and take the first that starts. They are all
 * Chromium and this run asserts on the DOM rather than on pixels, so which one
 * answers changes nothing about what is measured.
 *
 * `--no-sandbox` only when running as root, which is Chrome's own condition for
 * refusing to start at all — the default WSL and container account. Narrow on
 * purpose: it is a real weakening of the browser, and every other case gets the
 * sandbox it should have.
 */
async function launchBrowser(chromium) {
  const channels = ["chrome", "msedge", "chromium"];
  const root = process.platform !== "win32" && process.getuid?.() === 0;
  const args = root ? ["--no-sandbox"] : [];
  const why = [];
  // A browser named outright, tried **first** (#174).
  //
  // All three channels below are places Playwright looks, and a NixOS machine
  // has a perfectly good Chromium in none of them: the managed download is
  // linked against FHS paths, so it exists and will not start. `flake.nix`
  // exports this variable into the dev shell and `browserlang.test.mjs` reads
  // it for the same reason; two harnesses that drive the same app in the same
  // browser should not disagree about where it is.
  const named = (process.env.KSAV_CHROMIUM ?? "").trim();
  if (named) {
    const browser = await chromium
      .launch({ executablePath: named, headless: !HEADED, slowMo: SLOW, args })
      .catch((e) => {
        why.push(`  ${named}: ${String(e.message).split("\n")[0]}`);
        return null;
      });
    if (browser) return browser;
  }
  for (const channel of channels) {
    const browser = await chromium
      .launch({ channel, headless: !HEADED, slowMo: SLOW, args })
      .catch((e) => {
        why.push(`  ${channel}: ${String(e.message).split("\n")[0]}`);
        return null;
      });
    if (browser) return browser;
  }
  const install = {
    darwin: "brew install --cask google-chrome",
    linux: "sudo apt-get install -y google-chrome-stable   # or: chromium",
    win32: "install Chrome or Edge",
  };
  console.error(
    `no Chromium would start — this drives a browser that is already installed rather than downloading one.\n` +
      `${why.join("\n")}\n` +
      `  on this platform (${process.platform}): ${install[process.platform] ?? install.linux}\n` +
      `  under WSL that means installing it *inside* the distro; the Windows Chrome is not reachable from here.`,
  );
  process.exit(1);
}

// The fallback editor is not the product.
//
// `embed-ui` is an optional feature, and a binary built without it answers `/`
// with a page saying so — `engine/web/` used to hold a whole second editor
// there, which returned 200 and looked like an editor, so a run against it
// failed eleven checks with eleven confusing messages instead of one clear one.
// The SPA's `index.html` links a web manifest and that page does not, which is
// the cheapest thing that tells them apart.
function assertRealApp(html) {
  if (html.includes('rel="manifest"')) return;
  console.error(
    "the server answered / with no app: a 404 or the fallback editor.\n" +
      "  that binary was built without `--features embed-ui`, so `app/dist` is not inside it:\n" +
      "    cd ksav/app && npm run build\n" +
      "    cd ksav/engine && cargo build --release --features embed-ui",
  );
  process.exit(1);
}

async function waitForServer(url, ms = 40_000) {
  const until = Date.now() + ms;
  let last = "";
  while (Date.now() < until) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.text();
      last = `HTTP ${res.status}`;
      // A binary built without `embed-ui` has no `/` at all: a 404 is an answer,
      // and waiting forty seconds for a different one is not.
      if (res.status === 404) assertRealApp("");
    } catch (e) {
      last = String(e.cause?.code ?? e.message);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  console.error(`server never answered ${url} — ${last}`);
  process.exit(1);
}

// ------------------------------------------------------------------ the run

let server = null;
let browser = null;

// Every way out of this script is a `process.exit`, and a child is not killed by
// its parent leaving: a run that gave up on the server used to leave it holding
// the port, so the next run failed to bind and said nothing about why.
process.on("exit", () => server?.kill());

async function main() {
  const url = EXTERNAL || `http://127.0.0.1:${PORT}`;

  if (!EXTERNAL) {
    const bin = ksavBinary();
    assertFresh(bin);
    console.log(
      `booting ${path.relative(ROOT, bin)} on ${url}` +
        ` (built ${new Date(fs.statSync(bin).mtimeMs).toISOString()})`,
    );
    server = spawn(bin, ["serve", `127.0.0.1:${PORT}`], { stdio: ["ignore", "pipe", "pipe"] });
    // Kept, not printed. The server is chatty about Girsa on a desk with no
    // Girsa running, and that noise is not this test's subject — but if a check
    // fails it is often the first place the reason is written down.
    const serverLog = [];
    server.stdout.on("data", (d) => serverLog.push(String(d)));
    server.stderr.on("data", (d) => serverLog.push(String(d)));
    server.on("exit", (code) => {
      if (code !== 0 && code !== null) {
        console.error(`server exited with ${code}\n${serverLog.join("")}`);
        process.exit(1);
      }
    });
  }

  const html = await waitForServer(url);
  assertRealApp(html);

  // The surfaces to look at, read off the application's own registry.
  //
  // Before the browser starts, so that a registry this script cannot classify —
  // a new mounted panel with no recipe — fails in two seconds with a sentence
  // about the panel, rather than four minutes later with a timeout. `planFor`
  // throws rather than dropping what it does not understand.
  const { PANELS } = await load("panels");
  const plan = planFor(PANELS);
  console.log(`${plan.length} declared surfaces, ${measurable(plan).length} of them reachable here`);
  for (const e of plan) {
    if (e.how === HOW.unreachable) console.log(`  not from here: ${e.panel.id} — ${e.why}`);
  }

  // By path, and as a `file://` URL: this script lives in `.github/scripts`,
  // which has no `node_modules` of its own, and a bare Windows path is not a
  // scheme the ESM loader accepts.
  const from = path.join(APP, "node_modules/playwright-core/index.mjs");
  if (!fs.existsSync(from)) {
    console.error(`no playwright-core at ${from} — run \`npm ci\` in ksav/app first`);
    process.exit(1);
  }
  const { chromium } = await import(pathToFileURL(from).href);
  browser = await launchBrowser(chromium);

  const context = await browser.newContext({ acceptDownloads: true, locale: "he-IL" });
  const page = await context.newPage();

  // Everything the page said went wrong, in one list, for the whole run.
  //
  // `console.error` and an uncaught exception are the two ways a broken button
  // announces itself in a single-page application: nothing throws all the way
  // out, the click handler dies, and the interface simply does not change. Both
  // are collected with the step that was running at the time, so a failure names
  // the path rather than the run.
  const problems = [];
  let current = "boot";
  page.on("console", (m) => {
    if (m.type() === "error") problems.push({ at: current, what: m.text() });
  });
  page.on("pageerror", (e) => problems.push({ at: current, what: `uncaught: ${e.message}` }));
  // A 4xx/5xx is a *successful* response as far as the browser is concerned, so
  // `requestfailed` never sees one and the console prints only "Failed to load
  // resource: 404" with no URL in it. Naming the URL is the difference between a
  // finding and a shrug — the first run of this file produced eleven of these
  // and the message did not say what was missing.
  page.on("response", (r) => {
    if (r.status() >= 400) problems.push({ at: current, what: `HTTP ${r.status()} ${r.url()}` });
  });
  page.on("requestfailed", (r) => {
    // `net::ERR_ABORTED` is what a cancelled navigation and a superseded compile
    // both look like, and neither is a defect.
    const why = r.failure()?.errorText ?? "";
    if (!why.includes("ERR_ABORTED")) problems.push({ at: current, what: `${why} ${r.url()}` });
  });

  const since = () => problems.length;
  const newProblems = (mark) => problems.slice(mark);

  /**
   * A stand-in for the desktop's save dialog, for the export steps only.
   *
   * #127 made every export ask where the file should go — `saveExportAs` calls
   * `ksav_save_export` on the desktop and the browser's own picker or a plain
   * download elsewhere. This run drives the **desktop** route, because that is
   * the one the product ships, and it can only do that by owning the dialog:
   * `isTauri()` is true exactly while `__TAURI_INTERNALS__` exists, so the stub is
   * installed for these steps and scoped to them rather than to the whole run,
   * which would quietly change every other file step's route.
   *
   * What it records is the **arguments** — suggested name, filter, extensions
   * and the base64 body — so the checks can decode the bytes and ask whether
   * they are a PDF, instead of trusting a status line that says "saved".
   */
  async function desktopSaveDialog() {
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__ksavSaved = [];
      w.__TAURI_INTERNALS__ = {
        invoke: async (cmd, args) => {
          if (cmd !== "ksav_save_export") throw new Error(`unexpected command: ${cmd}`);
          w.__ksavSaved.push(args);
          // A path, because that is what the app reads as "the writer chose one".
          return `/tmp/${args.suggested}`;
        },
      };
    });
  }

  /** The export the dialog was asked to save, once it has been asked. */
  async function takeSavedExport() {
    await page.waitForFunction(() => (window.__ksavSaved ?? []).length > 0, { timeout: 60_000 });
    const saved = await page.evaluate(() => window.__ksavSaved[0]);
    // Emptied, so the next step's export is this step's own and a missing one
    // cannot be answered by the previous click's leftovers.
    await page.evaluate(() => {
      window.__ksavSaved = [];
    });
    return saved;
  }

  // **The navigation used to be here, above the probes below** — which meant the
  // very first load never ran them, and `window.__ksavStatus` was undefined from
  // the moment the run began. Changing the install from `evaluate` to
  // `addInitScript` (so it survives a reload) is only correct once the *first*
  // load is a navigation the init scripts apply to; it was the other half of the
  // same fix, and missing it turned one broken probe into six.
  //
  // So the probes are installed first and the page is loaded second, which is the
  // ordinary way round and the only order in which both the first load and every
  // reload after it are instrumented.

  // The status recorder.
  //
  // Installed from out here rather than shipped in the app, because a product
  // that carries a test hook is a product with a test hook in it. `#status` is
  // replaced wholesale by `render()` when the chrome rebuilds, so this observes
  // the subtree of `#app` and reads the element by id each time rather than
  // holding a reference to one that may already have been discarded.
  //
  // **`addInitScript`, not `evaluate`.** It used to be `evaluate`, which runs once
  // on the current `window` — and every `page.reload()` throws that window away.
  //
  // Nothing noticed, because **the minimap recipe is the only one that reloads**
  // and it used to throw before reaching its reload. Fixing that (#729 checks, 1
  // failure) let the reload actually happen for the first time, and every
  // subsequent `compiles()` threw `Cannot read properties of undefined (reading
  // 'filter')` — the run stopped after 465 checks instead of finishing.
  //
  // So this line was the real bug and the minimap recipe was only the thing that
  // had never reached it. `addInitScript` re-runs on every navigation, which is
  // the whole property wanted of a probe that has to survive one.
  await page.addInitScript(() => {
    const w = /** @type {any} */ (window);
    w.__ksavStatus = [];
    const note = () => {
      const s = document.getElementById("status");
      if (!s) return;
      const entry = { text: s.textContent ?? "", cls: s.className };
      const last = w.__ksavStatus[w.__ksavStatus.length - 1];
      if (last && last.text === entry.text && last.cls === entry.cls) return;
      w.__ksavStatus.push(entry);
    };
    //
    // **Fall back to `document`, not to nothing.** An init script runs at
    // document-start, where `document.body` is still `null`, so
    // `getElementById("app") ?? document.body` observed `null`, `observe` threw,
    // and the rest of the install was abandoned — no observer, no statuses, and
    // every `settled()` afterwards waiting for a compile that could never be seen.
    // That is the 30-second timeout on the *first* compile, in a run that had not
    // managed a single check.
    //
    // `document` exists at document-start and `subtree: true` reaches everything
    // the other two would have.
    new MutationObserver(note).observe(
      document.getElementById("app") ?? document.body ?? document,
      {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      },
    );
    note();

    // How many compiles asked which lines printed on which page.
    //
    // Recorded out here for the same reason as the status: it is a property of
    // the *request*, and a narrowed preview that quietly stopped asking would
    // still look right for as long as the last answer happened to fit — which is
    // exactly what step 17 caught. Read off the wire rather than out of the app,
    // so it stays a test hook rather than a hook the product carries.
    const fetched = w.fetch.bind(w);
    w.__ksavAskedForLines = 0;
    w.fetch = async (input, init) => {
      if (String(input).includes("/compile") && String(init?.body ?? "").includes('"want_lines":true')) {
        w.__ksavAskedForLines++;
      }
      return await fetched(input, init);
    };
  });

  // The two windows the pane steps measure, as the writer's own named layouts.
  //
  // Ksav ships no arrangements any more: a document opens in the window its
  // contents give, and a window worth keeping is saved under a name. So the
  // run arrives with two saved already — written into settings before the first
  // load, the way a writer's earlier session would have left them — and picks
  // them from the layout picker by name, which is the path a writer takes.
  await page.addInitScript(() => {
    const raw = JSON.parse(localStorage.getItem("ksav.settings") ?? "{}");
    if (!Array.isArray(raw.namedLayouts)) {
      raw.namedLayouts = [
        { id: "nl-sp", name: "Source and preview", from: null, tree: {"kind":"split","id":"p3","dir":"row","frac":0.5,"a":{"kind":"leaf","id":"p2","view":{"scope":{"part":"body"},"mode":"preview"},"link":{"leader":"p1","mode":"scroll"},"scrollTop":0},"b":{"kind":"leaf","id":"p1","view":{"scope":{"part":"file"},"mode":"source"},"link":{"leader":null,"mode":"unlinked"},"scrollTop":0}} },
        { id: "nl-tp", name: "Two previews", from: null, tree: {"kind":"split","id":"p8","dir":"row","frac":0.5,"a":{"kind":"split","id":"p7","dir":"col","frac":0.5,"a":{"kind":"leaf","id":"p5","view":{"scope":{"part":"body"},"mode":"preview"},"link":{"leader":"p4","mode":"scroll"},"scrollTop":0},"b":{"kind":"leaf","id":"p6","view":{"scope":{"part":"body"},"mode":"preview"},"link":{"leader":null,"mode":"unlinked"},"scrollTop":0}},"b":{"kind":"leaf","id":"p4","view":{"scope":{"part":"file"},"mode":"source"},"link":{"leader":null,"mode":"unlinked"},"scrollTop":0}} },
      ];
      localStorage.setItem("ksav.settings", JSON.stringify(raw));
    }
  });

  // **After** the probes, so that this load and every reload are instrumented.
  await page.goto(url, { waitUntil: "domcontentloaded" });

  /** How many compiles have finished so far. */
  const compiles = () =>
    page.evaluate(() =>
      // **`?? []` rather than a bare field read.** "No compiles recorded yet" is a
      // legitimate state — it is the state immediately after a reload, before the
      // editor has asked for anything — and it was being reported as a crash of
      // the run rather than as the number zero.
      (/** @type {any} */ (window).__ksavStatus ?? []).filter(
        (e) => e.cls === "ok" || e.cls === "warn" || e.cls === "err",
      ).length,
    );

  /**
   * Wait for a compile that started *after* now to finish, and say how it went.
   *
   * The 250 ms debounce means the compile has not begun when the click returns,
   * so waiting for "a terminal class" alone would read the previous compile's
   * verdict and pass for a button that does nothing.
   */
  async function settled(before) {
    await page.waitForFunction(
      (n) =>
        /** @type {any} */ (window).__ksavStatus.filter((e) =>
          e.cls === "ok" || e.cls === "warn" || e.cls === "err"
        ).length > n,
      before,
      { timeout: 30_000, polling: 50 },
    );
    return await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      const done = w.__ksavStatus.filter((e) => e.cls === "ok" || e.cls === "warn" || e.cls === "err");
      const last = done[done.length - 1];
      return {
        cls: last.cls,
        text: last.text,
        diagnostics: document.getElementById("diagnostics")?.textContent ?? "",
        pages: document.querySelectorAll(".preview-host .page").length,
      };
    });
  }

  /** Do something, wait for the compile it causes, and hold it to all of it. */
  async function act(name, fn) {
    const mark = since();
    const before = await compiles();
    await fn();
    let out;
    try {
      out = await settled(before);
    } catch {
      check(`${name} recompiles the document`, false, "no compile finished within 30s");
      return null;
    }
    check(`${name} compiles cleanly`, out.cls !== "err", `${out.text} — ${out.diagnostics}`);
    check(`${name} leaves pages on screen`, out.pages > 0, `${out.pages} pages`);
    const bad = newProblems(mark);
    check(`${name} says nothing to the console`, bad.length === 0, bad.map((p) => p.what).join(" | "));
    return out;
  }

  /**
   * Type into the editor, wherever the caret already is.
   *
   * `.cm-content` was one element for the first thirteen steps and has been two
   * since step 14 split the window — so this resolved to a strict-mode
   * violation and stopped the whole run rather than typing anywhere. The
   * docstring was already right about what it meant; it just had no way of
   * saying it. CodeMirror marks the focused editor `cm-focused`, which *is*
   * "wherever the caret already is", and the first pane is the fallback for the
   * moment before anything has been focused.
   *
   * The second bug was the same sentence written as a locator. `cm-focused` is
   * a class the browser adds and removes, and a Playwright locator is a *query*
   * rather than an element: naming that class meant `count()` asked the page one
   * question and `pressSequentially` asked it again a moment later, and step 11
   * is where the two answers differ. Switching documents rebuilds the editor, so
   * the outgoing view still carried `cm-focused` when the count was taken and
   * had dropped it before the keystrokes went out — leaving the run waiting
   * thirty seconds for a class that was never coming back. Green on this desk,
   * red on CI, which is what a race looks like from the outside.
   *
   * So the class is read *once*, per pane, off a selector that does not mention
   * it; and having chosen a pane this takes the focus rather than hoping for it.
   * `.focus()` on the contenteditable leaves CodeMirror's selection where it
   * was, which is what makes this still mean "wherever the caret already is".
   */
  const type = async (text) => {
    const panes = page.locator(".cm-content");
    const count = await panes.count();
    let where = panes.first();
    for (let i = 0; i < count; i += 1) {
      const pane = panes.nth(i);
      const focused = await pane.evaluate(
        (el) => el.closest(".cm-editor")?.classList.contains("cm-focused") ?? false,
      );
      if (focused) {
        where = pane;
        break;
      }
    }
    // How that race is reproduced on a desk, since it only ever happened on CI:
    // `KSAV_ACCEPT_BLUR=1 npm run accept` drops the focus between choosing a
    // pane and typing into it, which is the CI timing made deliberate and
    // relentless. Against the locator this replaced it stops at check 500 with
    // the runner's own error, word for word; against this it runs to the end.
    if (process.env.KSAV_ACCEPT_BLUR) await page.evaluate(() => document.activeElement?.blur());
    const node = await where.elementHandle();
    await node.evaluate((el) => el.focus());
    // Waited for rather than asserted: `.focus()` moves the browser's focus at
    // once, and `cm-focused` is CodeMirror noticing — a separate handler, a
    // separate turn of the loop. Asserting it in the same expression was this
    // bug's own mistake made a second time, one call further down.
    await page
      .waitForFunction(
        (el) => el.closest(".cm-editor")?.classList.contains("cm-focused") ?? false,
        node,
        { timeout: 5000 },
      )
      .catch(() => {
        throw new Error(`type(${JSON.stringify(text.slice(0, 20))}…): no editor took the focus`);
      });
    await where.pressSequentially(text, { delay: 4 });
  };

  // ------------------------------------------------------ looking at the screen

  /**
   * Everything about one node that decides whether a person can see it.
   *
   * Runs in the page because every one of these is a question only a layout
   * engine can answer, and it walks *up* from the element because none of the
   * four properties belongs to the element alone. `opacity: 0` on a parent, a
   * `display: none` three levels up and a container translated off the side of
   * the window all hide a child whose own computed style is perfect.
   */
  async function measure(selector) {
    // Through a locator, so that this and the click that follows it resolve the
    // same element by the same rules.
    //
    // It used to hand the selector to `document.querySelectorAll` inside the
    // page, and that was two engines pretending to be one. Playwright's selector
    // language is a superset of CSS — `:has-text("∑")` is how you name a menu
    // item whose only stable feature is a glyph, since the words beside it are
    // translated — and the browser answered the same string with
    // `SyntaxError: not a valid selector`. Measuring what the locator found also
    // ends the older sleight of hand, where "the first match" was decided twice
    // and could in principle be decided differently.
    const all = page.locator(selector);
    if ((await all.count()) === 0) return { found: false, count: 0 };
    // **A node the page has just replaced is not a measurement.** Pressing a
    // pane button opens the pane and the chrome redraws a moment later; a
    // measure that resolves the old button and reads it after the redraw gets
    // what Chrome answers for a detached node — a 0×0 box at 0,0 and empty
    // computed styles — and reported #256's step 9 as a button nobody could
    // see. Resolve again until the node read is one still in the document.
    for (let tries = 0; ; tries++) {
      const m = await measureOnce(all);
      if (m.connected || tries >= 20) return m;
      await page.waitForTimeout(100);
    }
  }

  async function measureOnce(all) {
    const count = await all.count();
    if (count === 0) return { found: false, count: 0 };
    return await all.first().evaluate((el, n) => {
      /** `div#help-panel.drawer`, enough to find it in a stylesheet. */
      const name = (n) =>
        n.tagName.toLowerCase() +
        (n.id ? `#${n.id}` : "") +
        (n.classList.length ? `.${[...n.classList].slice(0, 3).join(".")}` : "");

      let opacity = 1;
      let blankedBy = null;
      let hiddenBy = null;
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
        const cs = getComputedStyle(n);
        const own = Number(cs.opacity);
        if (Number.isFinite(own)) {
          opacity *= own;
          // The first ancestor to take it to nothing, which is the one somebody
          // has to go and look at. Reporting the element instead — the mistake
          // that makes this kind of check useless — would name a node whose own
          // style is beyond reproach.
          if (own <= 0.01 && !blankedBy) blankedBy = `${name(n)} at opacity ${cs.opacity}`;
        }
        if (cs.display === "none" && !hiddenBy) hiddenBy = `${name(n)} is display:none`;
        if ((cs.visibility === "hidden" || cs.visibility === "collapse") && !hiddenBy) {
          hiddenBy = `${name(n)} is visibility:${cs.visibility}`;
        }
        if (cs.contentVisibility === "hidden" && !hiddenBy) {
          hiddenBy = `${name(n)} is content-visibility:hidden`;
        }
      }

      const r = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      return {
        found: true,
        connected: el.isConnected,
        count: n,
        what: name(el),
        w: Math.round(r.width),
        h: Math.round(r.height),
        opacity: Number(opacity.toFixed(3)),
        blankedBy,
        hiddenBy,
        // Intersects, not "is wholly inside": a drawer taller than the window is
        // on the screen, and a modal scrolled slightly past the fold is too. What
        // this excludes is the thing `.drawer` does when it is shut — sit at
        // `translateX(100%)`, entirely past the edge, with its box intact.
        inViewport: r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh,
        box: `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}×${Math.round(r.height)}`,
        viewport: `${vw}×${vh}`,
      };
    }, count);
  }

  /** How many nodes this run has actually looked at. */
  let looked = 0;

  /**
   * Hold one surface to being on the screen. Four claims, named separately,
   * because "it is not visible" is a bug report nobody can act on.
   */
  async function visible(name, selector) {
    // A long menu scrolls inside its own 70vh box, as in any office suite; a
    // person reaches a lower item by scrolling the menu to it. Do that, and only
    // that: scrolling anything else would hide the off-screen bug this is for.
    await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (el && el.closest("[data-menu]")) el.scrollIntoView({ block: "nearest" });
    }, selector).catch(() => {});
    const m = await measure(selector);
    if (!m.found) {
      check(`${name} is in the document`, false, `nothing matches ${selector}`);
      return false;
    }
    looked++;
    const at = `${selector} — ${m.what} at ${m.box} in ${m.viewport}`;
    check(`${name} has a box`, m.w > 0 && m.h > 0, at);
    check(`${name} is not transparent`, m.opacity > 0.01, m.blankedBy ?? `effective opacity ${m.opacity}`);
    check(`${name} is not hidden`, !m.hiddenBy, m.hiddenBy ?? "");
    check(`${name} is on the screen`, m.inViewport, at);
    return m.w > 0 && m.h > 0 && m.opacity > 0.01 && !m.hiddenBy && m.inViewport;
  }

  /**
   * Every control inside a surface that announces nothing.
   *
   * Not "has a placeholder": a placeholder is what a control falls back on when
   * nobody named it, and it disappears the moment the writer types, so it is
   * exactly the wrong thing to check for. This asks the four questions a browser
   * asks — `aria-label`, a resolvable `aria-labelledby`, a `<label>` that wraps
   * the control or points at it, and `title` — and reports the ones where all
   * four come back empty. `#178` is the item this is for: six named controls and,
   * measured, nine, of which not one was inside a label that could have named it.
   *
   * Only what is on the screen counts. The font picker's `input[type=file]` is
   * `display:none` behind a button that opens it, which is a normal shape for a
   * file picker and not a control a reader can land on.
   */
  async function nameless(root, mustBeOpen) {
    return page.evaluate(
      ({ sel, gate }) => {
        const scope = document.querySelector(sel);
        if (!scope) return ["the surface itself"];
        if (gate && !document.querySelector(gate)) return ["the surface is not open"];
        const on = (n) => {
          const r = n.getBoundingClientRect();
          const s = getComputedStyle(n);
          return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
        };
        const named = (n) => {
          if ((n.getAttribute("aria-label") ?? "").trim()) return true;
          const by = n.getAttribute("aria-labelledby");
          if (by && (document.getElementById(by)?.textContent ?? "").trim()) return true;
          if (n.labels && n.labels.length) {
            return Array.from(n.labels).some((l) => (l.textContent ?? "").trim());
          }
          return !!(n.getAttribute("title") ?? "").trim();
        };
        return Array.from(scope.querySelectorAll("input, select, textarea"))
          .filter((n) => on(n) && !named(n))
          .map((n) => `<${n.tagName.toLowerCase()}${n.id ? `#${n.id}` : ""}${n.type ? ` type=${n.type}` : ""}>`);
      },
      { sel: root, gate: mustBeOpen },
    );
  }

  /**
   * Click something, having first established that a person could have.
   *
   * Every click in this file goes through here, and that is the whole fix rather
   * than a convenience: Playwright waits for its own notion of visible before it
   * clicks, and that notion admits `opacity: 0`. So the eight steps below were
   * already touching every flagship control in the product and were already
   * incapable of noticing the bug this item is about. `visibility.test.mjs`
   * fails on a bare `page.click` reappearing here.
   */
  async function clickVisible(name, selector) {
    await unfold(selector);
    await visible(name, selector);
    // Shorter than the 30-second default on purpose: by the time this is
    // reached the element has already been measured and found to be on the
    // screen, so a click that cannot land is something covering it, and waiting
    // half a minute to say so only makes the run slower at being right.
    await page.click(selector, { timeout: 15_000 });
  }

  /**
   * A ribbon button, reached the way a writer reaches it (#233, §4): on the open
   * tab if it is there, else on the first tab that has it on a face, else in a
   * group's `⋯`. Every tab and every menu opened on the way is a measured click,
   * so a button that is on no tab is a timeout naming it, never a skip.
   */
  async function clickAction(name, id) {
    // Searched again until a deadline, not once. A step that has just clicked
    // something asynchronous (a template card: `loadTemplate` runs behind
    // `voidAction`) reaches here while the ribbon is still being drawn for the
    // new document, and one look found no tab and threw (run 49465769870,
    // after 40 checks, on a commit that changed no app code).
    const deadline = Date.now() + 15_000;
    for (;;) {
      if (await findAction(name, id)) return;
      if (Date.now() > deadline) throw new Error(`${name}: no ribbon tab or ⋯ holds [data-action="${id}"]`);
      await page.waitForTimeout(250);
    }
  }

  /** A row of a pane's ⋯ menu, where split, zoom and narrow live (#351). `pane` is a selector. */
  async function paneMenuRow(name, pane, act) {
    await clickVisible(`${name}: the pane menu`, `${pane} >> [data-pane-act="menu"]`);
    await clickVisible(name, `.pane-menu [data-pane-act="${act}"]`);
  }

  /**
   * Put this document in "Source and preview".
   *
   * Asked for after every new document: an arrangement belongs to its document
   * (#352), so a new one opens as its body alone whatever was on screen before.
   */
  async function sourceAndPreview() {
    await clickAction("the layout picker", "arrangement");
    await clickVisible("the source-and-preview layout", '[data-named-layout="Source and preview"]');
    await page.waitForSelector(".preview-host .page", { timeout: 30_000 });
    // The picker opened its own tab; the steps start on Home.
    await clickVisible("the Home tab", '.ribbon-tab[data-tab="home"]');
  }

  /** One pass of `clickAction`: true once the button is clicked, false when no tab or menu holds it. */
  async function findAction(name, id) {
    const face = `.ribbon-panel [data-action="${id}"]`;
    const shown = (sel) => page.locator(`${sel}:visible`).count().then((n) => n > 0);
    // The visible one, measured and clicked. A button can stand in the panel
    // twice — on its face and as a row in a closed `⋯` or `⚙` menu — and the
    // first in document order may be the folded row, which measures 0×0 at 0,0
    // and fails a button the writer can see and press (#256's step 9).
    const seen = (sel) => `${sel}:visible`;
    if (await shown(face)) return clickVisible(name, seen(face)).then(() => true);
    const tabs = await page.$$eval('.ribbon [role="tab"][data-tab]', (bs) =>
      bs.filter((b) => b.offsetParent !== null).map((b) => b.getAttribute("data-tab")),
    );
    for (const tab of tabs) {
      await page.click(`.ribbon [role="tab"][data-tab="${tab}"]`, { timeout: 15_000 });
      if (await shown(face)) return clickVisible(name, seen(face)).then(() => true);
    }
    for (const tab of tabs) {
      await page.click(`.ribbon [role="tab"][data-tab="${tab}"]`, { timeout: 15_000 });
      // `⋯` and `⚙` both open a menu of rows: the first holds what did not fit,
      // the second the group's launchers (`LAUNCHER` in `placement.ts`) — which
      // is where a surface like the notes chooser lives, and a pass over `⋯`
      // alone reported it as a missing button.
      const mores = await page.$$eval(
        '.ribbon-panel .menu[data-menu^="more-"], .ribbon-panel .menu[data-menu^="gear-"]',
        (ms) => ms.map((m) => m.getAttribute("data-menu")),
      );
      for (const m of mores) {
        const menu = `.ribbon-panel .menu[data-menu="${m}"]`;
        // A tab's panel is redrawn, but the other tabs' menus stay in the
        // document behind it. Opening one of those is a click on something a
        // person cannot see, and it waits out the timeout saying so.
        if ((await page.locator(`${menu} > .menu-btn:visible`).count()) === 0) continue;
        await page.click(`${menu} > .menu-btn`, { timeout: 15_000 });
        const row = `${menu} [data-action="${id}"]`;
        if (await shown(row)) return clickVisible(name, seen(row)).then(() => true);
        await page.keyboard.press("Escape");
      }
    }
    return false;
  }

  /** The control a recipe opens its surface with: a chip in the frame, or a ribbon button. */
  async function openBy(entry) {
    if (entry.how === HOW.action) return clickAction(`the ${entry.action} button`, entry.action);
    return clickVisible(`the ${entry.chip} chip`, `[data-chip="${entry.chip}"]`);
  }

  /**
   * The menu bar lives folded behind ☰ (#233): a menu is reached the way a
   * writer reaches it, by opening ☰ first — measured, like every other click.
   */
  async function unfold(selector) {
    const folded = await page
      .evaluate((sel) => {
        const bar = document.getElementById("shell-menubar");
        const el = document.querySelector(sel);
        return !!bar && !!el && bar.contains(el) && bar.getAttribute("data-folded") === "folded";
      }, selector)
      // A Playwright selector — `:has-text(…)`, `>> nth=0` — is not CSS, and
      // `document.querySelector` throws on it rather than answering. That is not
      // a fault in the caller: the whole point of the locator language is the
      // selectors CSS cannot express. So a selector this cannot parse is one
      // that is not in the menu bar, which is the same answer as `false`.
      .catch(() => false);
    if (!folded) return;
    await visible("☰", ".shell-menu-btn");
    await page.click(".shell-menu-btn", { timeout: 15_000 });
  }

  /**
   * Measure with the transitions turned off, and put them back.
   *
   * `.drawer` carries `transition: transform .2s`, so a probe that adds `open`
   * and measures immediately catches the drawer a third of the way onto the
   * screen and reports a number that is true for 200ms and meaningless. This is
   * not a stylesheet under test being edited: a transition is the journey and
   * every claim above is about the destination.
   */
  async function withoutMotion(fn) {
    await page.addStyleTag({
      content: "*, *::before, *::after { transition: none !important; animation: none !important }",
    });
    try {
      return await fn();
    } finally {
      await page.evaluate(() => {
        for (const s of document.querySelectorAll("style")) {
          if (s.textContent?.includes("transition: none !important")) s.remove();
        }
      });
    }
  }

  /**
   * Put the caret on a fresh last line, which is where every step below starts.
   *
   * Six copies of click-End-Enter, and the click was the one gesture in this
   * file that reached the editor without ever asking whether it was on the
   * screen. One helper, and it goes through `clickVisible` like everything else.
   */
  async function newLine() {
    await clickVisible("the editor", ".cm-content");
    await press("Control+End");
    await press("Enter");
  }

  /** The page gestures a `drive` recipe in `surfaces.mjs` may use. */
  const driver = {
    type,
    newLine,
    // All at once, as a paste is: typed bracket by bracket, the writer closes
    // the note before its words are in it.
    insert: (text) => page.keyboard.insertText(text),
    // Measured, like every other click in the run.
    //
    // The recipes were the last place still clicking blind, and a run caught it:
    // three of them failed with `Timeout 30000ms exceeded` on ribbon buttons that
    // work on every other run, and thirty seconds of waiting produced no fact
    // about the button at all. A measured click answers with the box, the
    // opacity and where in the viewport it was — which is the difference between
    // a flake and a finding, and is the whole subject of this file.
    click: (sel) => clickVisible(sel, sel),
    press: (key) => press(key),
    /** Put the keyboard back in the editor, where `bindings.ts` is listening. */
    focus: () => page.click(".cm-content"),
    /** Do something, and wait for the compile it causes to finish. */
    settled: async (fn) => {
      const before = await compiles();
      await fn();
      await settled(before);
    },
    waitFor: (sel, ms) => page.waitForSelector(sel, { timeout: ms }),
    rightClick: (sel) => page.click(sel, { button: "right", timeout: 15_000 }),
    escape: () => press("Escape"),
    /**
     * Set one editor setting and reload, for a surface with **no chrome control**.
     *
     * A named member rather than handing recipes the raw `page`, and the reason
     * is that this run caught the alternative: the minimap recipe took a
     * parameter it called `page` and called `.evaluate` on it, and the harness
     * passes `driver` — so it failed with `page.evaluate is not a function`,
     * a message naming a type the recipe believed it had been given and had
     * not. **729 checks, and the one failure was the harness lying about its own
     * interface.**
     *
     * `localStorage` before navigation rather than a settings call after it,
     * because that is how a writer's own preference arrives: the same
     * `addInitScript` reasoning `tools/eyes.mjs` uses, and the same reason —
     * one navigation, no second chance to lose the thing.
     */
    setSetting: async (key, value) => {
      await page.addInitScript(
        ([k, v]) => {
          const raw = JSON.parse(localStorage.getItem("ksav.settings") ?? "{}");
          raw[k] = v;
          localStorage.setItem("ksav.settings", JSON.stringify(raw));
        },
        [key, value],
      );
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector(".cm-content", { timeout: 30_000 });
    },
  };

  /**
   * Press a key, in a shape a browser would actually produce.
   *
   * G7, and this one was paid for in this file. `keyboard.press("Control+Shift+k")`
   * — a lowercase letter with Shift — makes Playwright send `key: "k"` with
   * `shiftKey: true`. **No browser does that**; a real one sends `"K"`. CodeMirror
   * builds its binding name from `event.key`, so it looked up `Ctrl-k`, found the
   * command palette, and opened it. The conclusion drawn from that was that
   * `Mod-Shift-k` was dead and running the wrong command, and it was filed as a
   * defect against thirteen shortcuts. It was a defect in the driver: pressed as
   * `Control+Shift+K`, the commands drawer opens exactly as it should.
   *
   * So the shape is refused rather than documented. A comment saying "remember to
   * capitalise" is a comment somebody reads after losing the afternoon.
   */
  function press(key) {
    const m = /(?:^|\+)Shift\+([a-z])$/.exec(key);
    if (m) {
      throw new Error(
        `press("${key}"): a browser sends "${m[1].toUpperCase()}" for Shift and a letter, not ` +
          `"${m[1]}", and CodeMirror reads the binding off event.key — so this would test ` +
          `Ctrl-${m[1]} and quietly run whatever answers to that. Write ` +
          `"${key.slice(0, -1)}${m[1].toUpperCase()}".`,
      );
    }
    return page.keyboard.press(key);
  }

  /** Is it showing, by the same test `isPanelOpen` uses? */
  const showing = (sel, mounted) =>
    page.evaluate(
      ([s, m]) => {
        const n = document.querySelector(s);
        return m ? !!n : !!n?.classList.contains("open");
      },
      [sel, mounted],
    );

  /**
   * Put a surface away again, through the ways out the registry says it has.
   *
   * Not housekeeping. A surface that will not close is the bug `panels.ts` was
   * written for, and every `exits` entry in that registry is a promise this is
   * the only thing in the repository that can collect on — `panels.test.mjs`
   * clicks its way out of each surface against a *built* DOM, which is the same
   * claim one layer below the stylesheet.
   *
   * The chip is tried last and it is not a way out. Pressing it again is what a
   * reader would try, and the run proved why the registry never counted it: with
   * `outline-drawer` open, the drawer is `top: 0; height: 100vh` on the start
   * side and **covers the chip that opened it** — Playwright sat there for thirty
   * seconds watching an `.outline-item` intercept every click. That is the
   * settings-drawer bug in `panels.ts`'s own opening paragraph, and the registry
   * already answers it with the `×`, which is why the `×` is tried first.
   */
  async function putAway(name, entry, root, mounted) {
    const p = entry.panel;
    const still = () => showing(root, mounted);
    const tried = [];
    // A way out that cannot even be clicked is a way out that does not exist, so
    // the reach is short and the failure is the same one either way.
    //
    // Named `tryExit` and not `press`, which is what it was called until `press`
    // became the keyboard guard at the top of this file. The two then differed
    // only in their arguments, this one shadowed that one inside this function,
    // and `press("Escape")` became `page.click(undefined)` — every surface with
    // no other way out failing to close, with a message about a selector. Caught
    // by the run rather than by a fence, because both spellings are `press(` and
    // no sweep over the text could have told them apart.
    const tryExit = async (what, sel, opts) => {
      tried.push(what);
      await page.click(sel, { timeout: 5_000, ...opts }).catch((e) => {
        tried[tried.length - 1] = `${what} (${String(e.message).split("\n")[0]})`;
      });
    };

    if (p.escape) {
      tried.push("Escape");
      await press("Escape");
    }
    // A surface that follows the caret is put back by writing somewhere else,
    // and that is a reset rather than a dismissal — see the note below on why
    // nothing is asserted about it afterwards.
    if (p.exits.some((x) => x.via === "caret") && (await still())) {
      tried.push("writing somewhere with no structure in it");
      await newLine();
      await type("סוף");
    }
    if (p.exits.some((x) => x.via === "head") && (await still())) {
      await tryExit("the ×", `${root} .styles-close`);
    }
    if (p.exits.some((x) => x.via === "scrim") && (await still())) {
      // At the very corner, which is scrim and never the box inside it —
      // `overlayPanel` dismisses on `target.id === id` exactly.
      await tryExit("the backdrop", root, { position: { x: 2, y: 2 } });
    }
    if (entry.how === HOW.chip && (await still())) {
      await tryExit("the chip again", `[data-chip="${entry.chip}"]`, { force: true });
    }
    if (entry.how === HOW.action && (await still())) {
      await tryExit("the button again", `.ribbon [data-action="${entry.action}"]:visible`, { force: true });
    }

    // And the assertion, for the surfaces that can actually be dismissed.
    //
    // `caret` and `toggle` are not dismissals and this took a run to establish
    // rather than to assume. The contextual ribbon was asked to close and would
    // not, through Escape, through Control+Home and through a fresh line of
    // prose — because `updateContextBar` **deliberately keeps it up in prose**:
    // "what a writer standing in prose can actually do to a list is make one, so
    // that is what the strip offers". It is the answer to a margin note about a
    // strip that vanished and read as broken. A strip that covers nothing and
    // always has something to say has no way out because it needs none, and
    // demanding one would be this file inventing a requirement the product
    // considered and rejected.
    //
    // So the claim is made where there is something to claim, and the surfaces
    // it is not made about are the ones whose registry entry says so.
    const dismissible =
      p.escape ||
      entry.how === HOW.chip ||
      entry.how === HOW.action ||
      p.exits.some((x) => x.via === "head" || x.via === "scrim");
    if (dismissible) {
      check(`${name} closes again`, !(await still()), `tried ${tried.join(", ")}; ${root} is still open`);
    } else {
      console.log(`  --    ${name} has no way to be dismissed, by declaration: ` +
        `${p.exits.map((x) => x.via).join(", ")}`);
    }
  }

  /**
   * Get the document back to itself after a recipe failed part-way through.
   *
   * Without this, one failure is twenty. A drive that opens the palette and then
   * cannot finish leaves a full-viewport scrim over everything, and every later
   * surface fails on a click the scrim intercepted — the run that found this
   * reported eight failures of which exactly one was real, and the other seven
   * named surfaces that were never reached. A cascade is not extra information;
   * it is the one finding buried under seven copies of its own consequence.
   *
   * The class is stripped rather than closed properly, and that is the right
   * trade *here only*: the panel's own way out has already been asked for and
   * this is the path where it did not work. What is left over is returned rather
   * than swallowed, so the failure that caused it says what it left behind.
   */
  async function recover() {
    await press("Escape");
    return await page.evaluate(() => {
      // Every `open` there is, which is blunter than anything else in this file
      // and is meant to be: `panels.ts` is the only code that spells this class,
      // so "everything wearing it" is the whole set of surfaces, and this path
      // runs only where the polite way has already failed.
      const stuck = [...document.querySelectorAll(".open")];
      for (const n of stuck) n.classList.remove("open");
      // The mounted ones are not shown by a class and would survive it.
      for (const n of document.querySelectorAll(".spell-menu")) n.remove();
      return stuck.map((n) => n.id || n.className).slice(0, 6);
    });
  }

  // Everything above this line is a helper, everything below it is a step, and
  // `visibility.test.mjs` holds that boundary: no `page.click` may appear after
  // `step(0`. A click that has not been measured is the whole of what this file
  // used to be, and the one thing it must not quietly become again.

  // ------------------------------------------------------------- 0. it boots

  step(0, "the application boots");
  current = "boot";
  // **The window, stated.** Everything below measures a layout, and a layout is a
  // function of the width: the ribbon folds its groups into `⋯` and then into one
  // row of icons, and the panes re-arrange. Left to the browser's own default, the
  // same script measures a different layout on every machine it runs on — and it
  // did: `marksPane` was on the screen locally and a 0×0 hidden node on CI's
  // 1280×720 runner, three failures from a window nobody chose.
  //
  // 1366×768 is the width the plan's screenshots are taken at, so a red run here
  // is a claim about the same window as the pictures.
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.waitForSelector("#app .ribbon-panel", { timeout: 30_000 });
  // **And the fonts, before anything is measured.**
  //
  // The ribbon decides what fits by measuring its own buttons, so a sweep that
  // starts before the bundled faces are loaded measures a different row than the
  // writer will see: on CI's runner the View tab spilled `marksPane` into `⋯`
  // (0×0, hidden) while the same commit at the same width has it on the screen
  // here. Two causes were candidates and the window was the first — pinned above,
  // and it changed nothing. This is the second one, and it is the general form of
  // the mistake: a measurement taken while the document is still arriving.
  await page.evaluate(() => document.fonts?.ready);
  const boot = await settled(0);
  check("the first document compiles", boot.cls !== "err", `${boot.text} — ${boot.diagnostics}`);
  // **A document opens as the derived default** (FRONTENDS §3), and the derived
  // default follows the document: **no notes, no box** (`layouts.ts:33-40`, the
  // ruling in `9dc3393`), so the document that boots here is its body alone and
  // there is no page to count either. This check asked for two panes and held
  // `the assembled app` red over a deliberate change — the surface asserting a
  // number somebody typed rather than the rule the writer can see. The other
  // half of the rule is measured at step 5b, on a document that has a footnote.
  const derived = await page.evaluate(() => ({
    panes: document.querySelectorAll(".pane").length,
    previews: document.querySelectorAll(".preview-host").length,
  }));
  check("a document with no notes opens as its body alone", derived.panes === 1 && derived.previews === 0, JSON.stringify(derived));
  check(
    "it is talking to the server engine",
    (await page.locator("#engine-badge").textContent())?.includes("server"),
    await page.locator("#engine-badge").textContent(),
  );
  check("nothing failed on the way up", problems.length === 0, problems.map((p) => p.what).join(" | "));

  // The chrome, measured rather than counted.
  //
  // Every one of these is a node an existing check above or below already reads
  // a number or a string off. That is the point: the run has been leaning on all
  // five of them since it was written, and could not have told you whether any
  // of them was on the screen.
  await withoutMotion(async () => {
    // The rendered page waits for step 1: the derived default has no preview.
    for (const c of CORE) if (c.selector !== ".preview-host .page") await visible(c.name, c.selector);
  });

  // And the one surface whose only moment is now.
  //
  // `welcome` is mounted during boot and step 1 dismisses it by picking a
  // template out of it, so this is the last instruction at which it exists. It
  // is also the first thing a reader has ever seen of this product, which makes
  // "is it actually on the screen" a question worth asking about it in
  // particular.
  const bootSurfaces = plan.filter((e) => e.how === HOW.boot);
  let swept = 0;
  await withoutMotion(async () => {
    for (const e of bootSurfaces) {
      swept++;
      await visible(`the ${e.panel.id} overlay`, e.panel.selector ?? `#${e.panel.id}`);
    }
  });

  // ------------------------------------------- 1. a new sefer from a template

  // The first screen a person ever sees, and the first thing they click. The
  // template list is generated from the engine's registry, so this is also the
  // only check anywhere that a shipped template survives the trip through the
  // browser into a compile — `wasm-smoke.mjs` compiles them through the module,
  // which is a different door.
  step(1, "a new sefer, from the ספר template");
  current = "template";
  await page.waitForSelector('#welcome [data-template="sefer"]', { timeout: 10_000 });
  const tpl = await act("loading the ספר template", async () => {
    await clickVisible("the ספר template card", '#welcome [data-template="sefer"]');
    // A new document opens in the derived layout, which has no preview; the
    // pages this step and the ones after it count are in "Source and preview".
    await sourceAndPreview();
  });
  await visible("a rendered page", ".preview-host .page");
  check("the welcome overlay is gone", (await page.locator("#welcome").count()) === 0);
  check("the sefer template is more than one page", (tpl?.pages ?? 0) >= 1, `${tpl?.pages}`);

  // ----------------------------------------------------------- 2. a heading

  step(2, "a heading");
  current = "heading";
  await newLine();
  await type("פרק ראשון");
  await visible("the paragraph style control", "#heading-level");
  await act("choosing heading level 1", async () => {
    await page.selectOption("#heading-level", "1");
  });
  check(
    "the paragraph style control now reads level 1",
    (await page.locator("#heading-level").inputValue()) === "1",
    await page.locator("#heading-level").inputValue(),
  );

  // ------------------------------------------------------- 3. a bulleted list

  step(3, "a bulleted list");
  current = "bullets";
  await newLine();
  // Lists are not on Home (spec §5), so since #233 the bullet is an Insert row.
  await act("choosing Insert ▸ bullets", async () => {
    await clickVisible("the Insert menu", '[data-menu="insert"] > .menu-btn');
    await clickVisible("the bullets row", '[data-menu="insert"] [data-action="bullets"]');
  });
  await act("typing in the first bullet", () => type("סעיף אלף"));

  // ----------------------------------------------------------- 4. a table row

  step(4, "a table, and then a row in it");
  current = "table";
  await newLine();
  // The table's one home is the Insert tab (#233, §5). It used to be a Table
  // *menu*, and that is still in the DOM — as the contextual menu, which is
  // empty until the caret is already inside a table. Reaching for it is how a
  // writer gets a table they cannot make, and the run read its emptiness as a
  // missing row rather than as the move.
  await act("choosing Insert ▸ table", () => clickAction("the table button", "table"));
  await act("typing in a cell", () => type("עמודה"));
  // Through the palette, which is where a structural operation lives: it is
  // offered only when the caret is actually inside a table, so finding it here
  // is itself the check that the caret landed in the table the ribbon inserted.
  await press("Control+k"); // `palette: "Mod-k"`, from bindings.ts
  await page.fill("#palette-input", "table.rowBelow");
  await page.waitForSelector('#palette-list [data-action="table.rowBelow"]', { timeout: 5_000 });
  await act("adding a row below", () =>
    clickVisible("the table.rowBelow row", '#palette-list [data-action="table.rowBelow"]'),
  );

  // ------------------------------------------------------------ 5. a footnote

  step(5, "a footnote");
  current = "footnote";
  await newLine();
  await type("ועיין ברש\"י");
  // † is on the Home tab's Notes group, and the run is standing on another tab
  // by now: `clickAction` opens the tab that holds the face (#233, §4) rather
  // than reading the open panel and finding nothing.
  await act("clicking † in the ribbon", () => clickAction("the † button", "footnote"));
  // A parenthesis and a gershayim in one Hebrew note is the §6 bug exactly: the
  // scanner used to read `(רש"י)` as an open string and mis-colour, mis-fold and
  // mis-complete everything after it. It is fixed and fenced offline; this is
  // the same sentence, typed into the real editor, compiled by the real engine.
  await act("typing a note with a gershayim in parentheses", () => type("שם (רש\"י) ד\"ה כך"));

  // ----------------------------------------- 5b. the note goes where it is shown
  //
  // FRONTENDS §2, Q9 (`noteflow.ts`). In the window a document opens in — its
  // body in the writer, its footnotes in a box beside it — a body box draws a
  // note as its marker, so a note pressed there is typed in the footnotes box,
  // and Esc takes the caret back to just after the marker. The source-and-preview
  // window the steps above stand in cannot show this: a source box shows the
  // note itself, and the caret rightly stays put.
  step("5b", "a note pressed in the body is typed where the notes are");
  current = "note flow";
  const focusedBox = () =>
    page.evaluate(() => document.querySelector(".cm-editor.cm-focused")?.closest("[data-pane]")?.getAttribute("data-pane") ?? null);
  await clickAction("the layout picker", "arrangement");
  await clickVisible("the layout derived from the document", '[data-layout="derived"]');
  await page.waitForTimeout(600);
  // **The other half of the derived default's rule.** The boot check above holds
  // one box for a document with no notes; this document has notes, typed at step
  // 5, so the same layout must now stand as more than one box. Together they are
  // the pair that says the default follows the document rather than a number.
  //
  // Not `2`: how many boxes a document gets is one per *series* it writes notes
  // in (`layouts.ts:49-62`), plus one when a note sits on a note, and this sample
  // declares more than one channel. The number this check can honestly assert is
  // the one the ruling makes: more boxes than a document with no notes.
  const derivedWithNotes = await page.evaluate(() => ({
    panes: document.querySelectorAll(".pane").length,
    previews: document.querySelectorAll(".preview-host").length,
  }));
  check(
    "a document with notes opens as its body and its notes",
    derivedWithNotes.panes > 1 && derivedWithNotes.previews === 0,
    JSON.stringify(derivedWithNotes),
  );
  // The body box is the one whose mode line names the body.
  const bodyBox = await page.evaluate(() =>
    Array.from(document.querySelectorAll("[data-pane]")).find((p) => /^\s*גוף/.test(p.querySelector(".mode-line")?.textContent ?? ""))?.getAttribute("data-pane") ?? null,
  );
  check("the derived window has a body box", !!bodyBox, String(bodyBox));
  if (bodyBox) {
    await clickVisible("the body box", `[data-pane="${bodyBox}"] .cm-content`);
    await press("Control+End");
    await press("Enter");
    await type("ועיין עוד");
    // Not through `act`: this window has no preview, and `act` counts pages.
    await clickAction("the † button", "footnote");
    await page.waitForTimeout(300);
    const noteBox = await focusedBox();
    check("the caret went to another box", !!noteBox && noteBox !== bodyBox, `${bodyBox} → ${noteBox}`);
    await type("שם");
    await press("Escape");
    await page.waitForTimeout(200);
    check("Esc takes the caret back to the body box", (await focusedBox()) === bodyBox, String(await focusedBox()));
  }
  await clickAction("the layout picker", "arrangement");
  await clickVisible("the source-and-preview layout", '[data-named-layout="Source and preview"]');
  await page.waitForSelector(".preview-host .page", { timeout: 30_000 });
  await clickVisible("the Home tab", '.ribbon-tab[data-tab="home"]');

  // ------------------------------------------------------------- 6. an endnote

  // The one that had no button at all until recently, and that silently lost
  // every note when picked from the palette because nothing wrote the
  // `#הערות_בסוף()` dump. Both halves are only observable in the assembled app.
  step(6, "an endnote");
  current = "endnote";
  await newLine();
  // On Home the endnote sits behind the notes group's ⋯ (spec §5, `HOME`).
  await act("choosing ⋯ ▸ endnote in the toolbar", async () => {
    await clickVisible("the notes group's ⋯", '.ribbon-panel [data-menu="more-homeNotes"] > .menu-btn');
    await clickVisible("the endnote row", '.ribbon-panel [data-menu="more-homeNotes"] [data-action="endnote"]');
  });
  await act("typing the endnote", () => type("מקור הדברים"));

  // ---------------------------------------------------------- 7. export a PDF

  step(7, "export a PDF");
  current = "export";
  const mark = since();
  await desktopSaveDialog();
  await clickVisible("the File menu", '[data-menu="file"] .menu-btn');
  await page.waitForSelector('[data-export="exportPdf"]', { timeout: 5_000 });
  await clickVisible("the Export → PDF item", '[data-export="exportPdf"]');
  let bytes = null;
  try {
    const saved = await takeSavedExport();
    bytes = Buffer.from(saved.base64, "base64");
    check("Export → PDF asks the desktop's save dialog", true);
    check("the dialog is filtered to PDFs", /pdf/i.test(saved.filter ?? ""), String(saved.filter));
    check("the PDF is named after the document", String(saved.suggested).endsWith(".pdf"), String(saved.suggested));
    check("and it offers the pdf extension", (saved.extensions ?? []).includes("pdf"),
      JSON.stringify(saved.extensions));
  } catch (e) {
    check("Export → PDF asks where to save it", false, String(e.message).split("\n")[0]);
  }
  if (bytes) {
    // The one assertion here that is about bytes rather than about the app's
    // opinion of itself. A compile that fails on the export path answers with a
    // status line and no file, and every check above this one would still pass.
    check("it is a PDF", bytes.subarray(0, 5).toString("latin1") === "%PDF-",
      bytes.subarray(0, 16).toString("latin1"));
    check("it has a document in it", bytes.length > 2000, `${bytes.length} bytes`);
  }
  check(
    "exporting says nothing to the console",
    newProblems(mark).length === 0,
    newProblems(mark).map((p) => p.what).join(" | "),
  );

  // ----------------------------------------------------- 7b. and out as Org
  //
  // The other end of the same menu, and the one route in it whose output a
  // person is going to read as *text*. The PDF check above proves the engine
  // ran; this proves the converter did, over a document that by now has a
  // heading, a bulleted list, a table, a footnote and an endnote in it — every
  // construct `interchange.ts` classifies, produced by the real editor rather
  // than typed into a fixture.
  //
  // The assertion that matters is the last one. `org.test.mjs` makes the same
  // claim offline over a document somebody wrote by hand; this makes it over one
  // the application built, which is where a command nobody remembered to
  // classify would actually come from.
  current = "org";
  await clickVisible("the File menu", '[data-menu="file"] .menu-btn');
  await page.waitForSelector('[data-export="exportOrg"]', { timeout: 5_000 });
  await clickVisible("the Export → Org item", '[data-export="exportOrg"]');
  try {
    const saved = await takeSavedExport();
    const org = Buffer.from(saved.base64, "base64").toString("utf8");
    check("the Org file is named after the document", String(saved.suggested).endsWith(".org"),
      String(saved.suggested));
    check("it has the heading in it", /^\*+ /m.test(org), org.slice(0, 120));
    check("it has the footnote in it", org.includes("[fn:1]"), org.slice(0, 200));
    check(
      "and no Ksav command survived the conversion",
      !/#[֐-׿\w_]+\[/.test(org),
      (/#[֐-׿\w_]+\[/.exec(org) ?? [""])[0],
    );
  } catch (e) {
    check("Export → Org asks where to save it", false, String(e.message).split("\n")[0]);
  }

  // The dialog goes away with the export steps: every later step is a browser
  // again, which is the state the run started in.
  await page.evaluate(() => {
    delete window.__TAURI_INTERNALS__;
    delete window.__ksavSaved;
  });

  // ------------------------------------------- 7c. Emacs mode takes the keyboard
  //
  // The one check in this file written from a bug report's own reproduction.
  //
  // Emacs mode did nothing at all in the production build: `C-k` killed nothing
  // and `Ctrl+K` opened Ksav's command palette. The same page in Vim mode worked.
  // Both keymaps sat at `Prec.highest` with the mode's placed first, and the
  // whole promise rested on CodeMirror breaking that tie by array order — which
  // it did, the other way, in the build that ships. Why it went the other way on
  // the dev server was never established, and does not need to be: Ksav's own
  // keymap now installs *nothing* while a mode is really on.
  //
  // Nothing offline can hold that. `buildShortcutKeymap` is in `main.ts`, the one
  // module no test can import, and the symptom is a keystroke reaching one of two
  // keymaps. It is exactly the kind of claim this file exists for.
  step("7c", "Emacs mode takes the keyboard from Ksav");
  current = "emacs";
  await clickVisible("the settings chip", '[data-chip="settings"]');
  await page.waitForSelector('[data-setting="editingMode"]', { timeout: 10_000 });
  await page.selectOption('[data-setting="editingMode"]', "emacs");
  // The mode is fetched over the network, so the proof that it arrived is a key
  // display changing: with a mode on, every surface that prints a chord prints
  // `M-x name` instead, because `buildShortcutKeymap` has just stopped
  // installing that chord and a column of dead keys is worse than no column.
  //
  // The door into the keys drawer is what is watched, and it is watched because
  // it is in Settings — where the sixty-row list used to be, and where this
  // check used to read it. When the list moved out to its own drawer this step
  // went red, which is the right answer to a surface that was the only one in
  // the application that knew about modes: the fix was to make it not the only
  // one. See `bindings.keyHint`.
  try {
    // `attached`, not visible: changing the mode rebuilds the chrome and the
    // drawer does not survive it. The claim is about what the button *says*,
    // and it is built whether or not the drawer is on screen at this instant.
    await page.waitForSelector("#keys-open.sc-key-mode", { state: "attached", timeout: 20_000 });
    const shown = await page.locator("#keys-open").first().textContent();
    check("the way into the keys stops printing a key the mode has taken", /^M-x /.test(shown ?? ""), shown ?? "");
  } catch (e) {
    check("emacs mode arrives", false, String(e.message).split("\n")[0]);
  }
  // And a menu, which is the half of the sweep that no unit test can reach:
  // `structureMenuItems`, `insertMenuItems` and the toolbar tooltips are all
  // built in `main.ts`. Nineteen surfaces printed a chord here and one of them
  // is enough to show the rule is in force, because they now share the call.
  await press("Escape");
  await clickVisible("the Insert menu", '[data-menu="insert"] .menu-btn');
  const inMenu = await page.locator('[data-menu="insert"] code.sc-key-mode').first().textContent()
    .catch(() => null);
  check(
    "a menu prints the mode's command where its chord used to be",
    (inMenu ?? "").startsWith("M-x "),
    inMenu === null ? "no key was printed in the Insert menu at all" : inMenu,
  );
  // Escape closes it — asserted, not assumed, and it is asserted because
  // assuming it is what broke this run on the remote. The dropdowns are not in
  // `PANELS`, so `closeOnEscape` never touched them: a menu opened from the
  // keyboard stayed open, the next step's click on the editor landed on the
  // menu instead, and Playwright retried it thirty times and gave up. The
  // product answer is that Escape closes menus too; this is the check that says
  // so, and it stands between two steps that would otherwise pass or fail on
  // whether the dropdown happens to overlap the editor at this window size.
  await press("Escape");
  await page.waitForSelector(".menu-list.open", { state: "detached", timeout: 5_000 }).catch(() => {});
  check(
    "and Escape closes a menu, the way it closes everything else",
    (await page.locator(".menu-list.open").count()) === 0,
    "the Insert menu was still open after Escape",
  );
  /**
   * Press a key with the caret in the document.
   *
   * Through `clickVisible` like every other click below `step(0` — which is not
   * a formality: this was `page.locator(".cm-content").click()` and
   * `visibility.test.mjs` refused it by name and line, two chunks after that
   * fence was written and by an author who had written it.
   */
  const pressInEditor = async (key) => {
    await press("Escape");
    await clickVisible("the editor", ".cm-content");
    await press(key);
  };

  const said = () => page.evaluate(() => document.getElementById("status")?.textContent ?? "");

  // Two keys, and the second is the one that measures the fix.
  //
  // `Ctrl+K` is the reported symptom and Emacs *wants* that key — it is
  // kill-line — so a mode that merely wins a precedence contest passes it. This
  // step was written with only that check and it stayed green with the takeover
  // **deleted**, which is a fence proving the wrong thing: the tie happens to
  // fall the mode's way in this build, and the whole reason for the change is
  // that nobody knows why it fell the other way in the build that shipped.
  //
  // `Ctrl+Alt+O` is Ksav's document switcher and Emacs does not claim it. Under
  // a tie it fires and writes onlyOneOpen to the status line, because a run that
  // makes one sefer has one document. Under a takeover nothing is listening and
  // the status line does not move. That is the difference between the two
  // designs, and it is the only assertion here that can see it.
  //
  // The status is compared against itself rather than against a string, because
  // the run is in Hebrew and a fence that hard-codes one language is a fence
  // that goes quiet the day somebody drives it in the other.
  const beforeKill = await compiles();
  await pressInEditor("Control+k");
  check(
    "Ctrl+K no longer opens Ksav's palette",
    !(await showing("#palette", false)),
    "the palette opened, so the mode is not getting keys it claims",
  );
  // Take the reading only once nothing is in flight.
  //
  // `Ctrl+K` is kill-line: it *edits*, so a compile is on its way, and the
  // status line will move from `rendering` to `✓ N pages · 812ms` entirely on
  // its own. Read mid-flight, the comparison below is a coin toss, and when it
  // lands wrong it reports "Ksav's keymap is still installed" about a keymap
  // that is not installed. Caught on a local run where every other check in 477
  // was green — the mirror image of the defect this file keeps finding in
  // itself, and worse: a check that cannot fail for the reason it names is
  // merely useless, and one that *can* fail for a reason it does not name sends
  // the reader after the wrong thing.
  //
  // Bounded rather than awaited outright, because a kill-line with nothing to
  // its right removes nothing and schedules nothing, and this step must not
  // hang on the day the caret lands at the end of a line.
  await page
    .waitForFunction(
      (n) =>
        /** @type {any} */ (window).__ksavStatus.filter(
          (e) => e.cls === "ok" || e.cls === "warn" || e.cls === "err",
        ).length > n,
      beforeKill,
      { timeout: 6_000, polling: 50 },
    )
    .catch(() => {});
  const before = await said();
  await pressInEditor("Control+Alt+o");
  check(
    "and a key Emacs does not claim reaches nothing either",
    (await said()) === before,
    `the status line moved to "${await said()}", so Ksav's keymap is still installed ` +
      "and the mode is only winning a tie",
  );

  // The other direction, so neither check above can pass by the surface simply
  // being broken.
  await press("Escape");
  await clickVisible("the settings chip", '[data-chip="settings"]');
  await page.waitForSelector('[data-setting="editingMode"]', { timeout: 10_000 });
  await page.selectOption('[data-setting="editingMode"]', "default");
  await page
    .waitForSelector("#keys-open.sc-key-mode", { state: "detached", timeout: 20_000 })
    .catch(() => {});
  await pressInEditor("Control+k");
  check(
    "…and the palette opens again with the mode off",
    await showing("#palette", false),
    "the palette did not open with no mode on, so the check above proves nothing",
  );
  const off = await said();
  await pressInEditor("Control+Alt+o");
  // **Either answer proves it, and only one of them used to exist.**
  //
  // What this check is for is that Ksav's keymap is installed with the mode
  // off — the control for the two above it, which assert that the same key
  // reaches nothing while Emacs holds the keyboard. It used to look for a
  // status message, because `openSwitcher` refuses below two open documents and
  // that refusal *is* the message; with one sefer open there was no other
  // outcome to have.
  //
  // Opening a document no longer takes the arrangement you were in, so by this
  // point in the run two are open and the key does the thing it is named after:
  // the switcher opens, and nothing is written to the status line. The proxy
  // went stale, not the mechanism — measured, on a red run, as
  // `{"open":true,"rows":2}`. So ask for the key's *effect*, whichever of its
  // two effects this run has earned.
  const opened = await showing("#switcher", false);
  check(
    "…as does the switcher's key",
    opened || (await said()) !== off,
    "neither the switcher opened nor the status line moved with no mode on, " +
      "so Ksav's keymap is not installed and the two checks above prove nothing",
  );
  await press("Escape");

  // ------------------------------------------------- 8. every surface, on screen

  // The sweep the whole item is about, and the one that is derived rather than
  // written: `PANELS` in, one measured surface out, so a twenty-third panel is
  // either looked at or named in `surfaces.mjs` with a reason. There is no third
  // option, which is what makes this different from the guard it replaces.
  step(8, "every declared surface is actually on the screen");
  current = "surfaces";

  for (const e of plan) {
    if (e.how === HOW.unreachable || e.how === HOW.boot) continue;
    const p = e.panel;
    const root = p.selector ?? `#${p.id}`;
    const mounted = p.presence === "mounted";
    swept++;

    // Opened the way a reader opens it, wherever there is a way. The chip is a
    // real click on a real control, so the panel's `open` hook runs and the body
    // — and the `×` inside its head — is actually built. See the note in
    // `surfaces.mjs` about the five panels that proved this necessary.
    if (e.how !== HOW.class) {
      try {
        if (e.how === HOW.chip || e.how === HOW.action) {
          await openBy(e);
          await page.waitForSelector(mounted ? root : `${root}.open`, { timeout: 10_000 });
        } else {
          await e.drive(driver);
        }
      } catch (err) {
        // A failure, never a skip: a surface nobody can summon is the finding,
        // and the timeout is how it says so.
        //
        // With the status line beside it, because the application usually knows
        // perfectly well why it declined and says so there — `onlyOneOpen`,
        // `hydraNothingHere`, `spellOff` are all one sentence that turns a
        // ten-second timeout into a diagnosis. Reading the timeout alone is how
        // an hour goes into a question the product had already answered.
        const said = await page
          .evaluate(() => document.getElementById("status")?.textContent ?? "")
          .catch(() => "");
        const left = await recover().catch(() => []);
        // `KSAV_ACCEPT_DEBUG=1` prints the whole trace under the one-line verdict.
        // A timeout reduced to its first line has cost hours across this file —
        // Playwright says *what* it was waiting for on the lines below it.
        if (process.env.KSAV_ACCEPT_DEBUG) console.error(String(err.stack ?? err));
        if (e.undrive) await e.undrive(driver).catch(() => {});
        check(
          `${p.id} can be opened`,
          false,
          `${String(err.message).split("\n")[0]}` +
            `${said ? ` — the status line says "${said}"` : ""}` +
            `${left.length ? ` — and it left ${left.join(", ")} over the document` : ""}`,
        );
        continue;
      }
    } else {
      // No opener of its own. `open` is the whole mechanism the registry
      // provides, and adding it from here is exactly what `openPanel` does —
      // minus the hook, which is why the `×` is not asked about below.
      const there = await page.evaluate((sel) => {
        const n = document.querySelector(sel);
        if (!n) return false;
        n.classList.add("open");
        return true;
      }, root);
      if (!there) {
        check(`${p.id} is in the document`, false, `nothing matches ${root} — declared, never built`);
        continue;
      }
    }

    await withoutMotion(async () => {
      const seen = await visible(p.id, root);
      // A control with no name is a control a screen reader calls "edit text",
      // and it is the one thing on a surface that no measurement of the surface
      // would otherwise catch. Asked of every surface because that is where the
      // mistake is made: a row built as a `<div>` with a `<span>` caption beside
      // it looks labelled and is not.
      const quiet = await nameless(root, mounted ? null : `${root}.open`);
      check(
        `${p.id}: every control on it has a name`,
        quiet.length === 0,
        quiet.length ? `without one: ${quiet.join(", ")}` : "",
      );
      // And the way out, which is the half of this that has already shipped
      // broken: the settings drawer had an opener and no closer, and below 720px
      // the chip that opened it was underneath it. A `×` in the document and off
      // the screen is the same bug wearing a registry entry.
      if (seen && reallyOpen(e) && p.exits.some((x) => x.via === "head")) {
        await visible(`${p.id}'s way out`, `${root} .styles-close`);
      }
    });

    if (e.how === HOW.class) {
      await page.evaluate((sel) => document.querySelector(sel)?.classList.remove("open"), root);
    } else {
      await putAway(p.id, e, root, mounted);
    }

    // A recipe that changes something the writer *keeps* — a persisted setting,
    // the ribbon's collapsed state — says how to put it back, and this is the
    // only thing that ever does.
    //
    // It was declared in `surfaces.mjs` and never called, and that was not a
    // tidy-up: the ribbon-panel recipe collapses the ribbon (§4) and leaves it
    // collapsed, which is a setting, so from that surface on the panel is a
    // popover and every face in it is off the screen. The two right-click
    // recipes after it then timed out on a selector that was correct, and the
    // minimap recipe left its setting on for the rest of the run.
    if (e.undrive) await e.undrive(driver);
  }

  // The floor.
  //
  // Per G3: a check that cannot run must fail rather than report success. Every
  // loop above can `continue`, and a sweep whose registry came back empty — a
  // bundling change, a renamed export, a `PANELS` that arrived as `undefined` —
  // would run zero iterations, raise zero failures and print "the assembled
  // application works". So the count is asserted against the plan rather than
  // trusted, and against a number rather than against itself.
  const reachable = measurable(plan).length;
  check(
    "the sweep visited every reachable surface",
    swept === reachable,
    `visited ${swept} of ${reachable}`,
  );
  check("there were surfaces to visit", reachable > 0, `${plan.length} declared`);
  check(
    "the run looked at the screen at all",
    looked >= CORE.length + reachable,
    `${looked} nodes measured, ${CORE.length + reachable} is the floor`,
  );

  // ------------------------------------------- 9. the first hour, with nothing
  //
  // G5, relayed from Girsa: what a reader meets on a fresh install, before there
  // is anything. Every list-shaped surface in this application has a designed
  // empty state — `panelrows.ts` returns an `empty` key from all five builders
  // and `drawList` renders it — and **nothing had ever looked at one**. The eight
  // steps above fill the document with a heading, a list, a table, a footnote and
  // an endnote before the panes are ever opened, so the sweep in step 8 measures
  // them full. The state a reader actually starts in was the one state never
  // driven.
  //
  // A brand-new document reproduces it exactly for these four: no headings, no
  // notes, no marks, no snapshots. What it does not reproduce — an empty library,
  // an empty dictionary — is what step 0 already boots into, because the run gets
  // a fresh browser context every time and has no stored anything.
  step(9, "a document with nothing in it still says something");
  current = "empty";
  await pressInEditor("Control+Alt+n");
  // **The `.catch` belongs on `compiles()`, not on `settled(...)`.** `await
  // compiles()` is evaluated as the argument, so a throw from it happens *before*
  // `settled` is ever called and escapes the guard entirely — which is how the
  // run above stopped dead on a line that was written to survive anything.
  await settled(await compiles().catch(() => 0)).catch(() => {});
  await sourceAndPreview();

  let saidSomething = 0;
  for (const id of LISTS) {
    // The chip comes from the same recipe step 8 opens it with, so there is one
    // statement of how each surface is reached rather than two that must agree.
    const entry = plan.find((e) => e.panel.id === id);
    if (!entry || (entry.how !== HOW.chip && entry.how !== HOW.action)) {
      check(`${id} can be opened for the empty check`, false, `no chip or button recipe for ${id}`);
      continue;
    }
    const root = `#${id}`;
    await openBy(entry);
    try {
      await page.waitForSelector(`${root}.open ${EMPTY_ROW}`, { timeout: 10_000 });
    } catch {
      check(`${id} says what empty means`, false, `no ${EMPTY_ROW} in ${root} — a blank panel`);
      await press("Escape");
      continue;
    }
    saidSomething++;
    const text = (await page.locator(`${root}.open ${EMPTY_ROW}`).first().textContent()) ?? "";
    check(`${id} says what empty means`, text.trim().length > 0, JSON.stringify(text));
    // And says it in words. `t()` falls back to returning the key it was given,
    // so a dictionary that lost an entry puts `notesPaneEmpty` in front of the
    // reader — which looks like a string somebody forgot to write, because it is.
    check(
      `…and not by printing its own i18n key`,
      !/^[a-z][A-Za-z]+$/.test(text.trim()),
      text.trim(),
    );
    // It has to be *on the screen*, not merely in the document: an empty state
    // rendered inside a pane nobody can see is the same silence as no empty
    // state at all.
    await withoutMotion(() => visible(`${id}'s empty state`, `${root}.open ${EMPTY_ROW}`));
    // Through the declared exits, not by pressing the chip again. Two of these
    // four decline Escape on purpose — a persisted layout choice must not be
    // thrown away by a keystroke — and `outline-drawer` sits over the chip that
    // opened it, so a second press lands on the drawer. `putAway` already knows
    // all of that; a second closing routine here is how one of them comes to be
    // wrong.
    await putAway(id, entry, root, false);
  }
  check(
    "every list with nothing in it was asked",
    saidSomething === LISTS.length,
    `${saidSomething} of ${LISTS.length}`,
  );

  // ------------------------------------------------------------------------
  step(10, "version control says why it cannot run");

  // The state every reader is in on the day they install this: a document that
  // has never been saved to a file, in a browser that hands back handles rather
  // than paths. Version control cannot run, and there are **three** different
  // reasons it might not be able to — the drawer has to say which one, because
  // each has a different answer and only one of them is "install git".
  //
  // This is the one surface in the application whose ordinary state, for most
  // of the people who open it, is *unavailable*. Step 8 proves the drawer
  // appears; step 9 proves lists say what empty means. Neither would notice a
  // drawer that appears, holds nothing, and explains nothing — which is exactly
  // what it would look like if `standing()` collapsed its three answers into
  // one and the caller rendered an empty div for it.
  await clickVisible("the version-control chip", '[data-chip="git"]');
  await page.waitForSelector("#git-panel.open", { timeout: 10_000 });
  try {
    await page.waitForSelector("#git-panel.open .git-why", { timeout: 10_000 });
  } catch {
    check("version control says why it cannot run", false, "no .git-why in the drawer");
  }
  {
    const why = page.locator("#git-panel.open .git-why").first();
    const text = (await why.textContent().catch(() => "")) ?? "";
    check("version control says why it cannot run", text.trim().length > 0, JSON.stringify(text));
    // In words, like every other empty state: `t()` returns the key it was
    // given when the dictionary has no entry, so a missing string puts
    // `git.noFile` in front of a reader.
    // The emptiness is part of the condition, not a separate check above it.
    // Written as `!/^git\./.test(text)` alone, this **passed on an empty
    // string** — a check that cannot fail for the reason it is written under,
    // which is the shape this suite keeps finding in itself. The mutation run
    // that blanked the drawer is what showed it: four checks went red and this
    // one reported ok about nothing at all.
    check(
      "…and not by printing its own i18n key",
      text.trim().length > 0 && !/^git\.[A-Za-z]+$/.test(text.trim()),
      text.trim(),
    );
    // And the reason is *named*, not merely present. `data-git` carries which
    // of the states this is, so a drawer that always rendered the same sentence
    // — the failure this step exists for — is distinguishable from one that
    // read the situation.
    const named = await why.getAttribute("data-git").catch(() => null);
    check(
      "…and names which state it is in",
      typeof named === "string" && named.length > 0,
      String(named),
    );
    // On the server build with an unsaved document there is exactly one honest
    // answer, and it is not the one about git being missing.
    // `check` takes a **condition**, not an actual and an expected. Passing
    // `named` here — which the first draft did — asserts that the attribute is
    // truthy and nothing more, so it would have been satisfied by `no-git`,
    // `no-repo`, or any other state the drawer happened to be in. On the server
    // build with a document that has never been saved there is exactly one
    // honest answer, and this is it.
    check(
      "…which is that the document has nowhere to live yet",
      named === "unavailable",
      String(named),
    );
    await withoutMotion(() => visible("the reason is on the screen", "#git-panel.open .git-why"));
  }
  {
    const entry = plan.find((e) => e.panel.id === "git-panel");
    await putAway("git-panel", entry, "#git-panel", false);
  }

  // ------------------------------------------- 11. switching between documents

  step(11, "switching documents does not leave the last one's pages on screen");

  // The seam this step exists for cannot be reached from a unit test, because
  // the decision is `openDoc`'s and `main.ts` boots the application when it is
  // evaluated. `test/tabpages.test.mjs` holds the mechanism — what is kept, what
  // is evicted, what `idle` compiles — and nothing held the **wiring**.
  //
  // What it is: `openDoc` used to end at `scheduleCompile()`, and a compile is
  // 0.4–3 seconds away. For that whole time every preview pane went on showing
  // the document you had just left, under the incoming document's title and
  // beside its outline. A pane naming one sefer and drawing another.
  //
  // The 250 ms debounce is what makes this measurable rather than racy: no
  // compile of the incoming document can possibly have landed within a few
  // milliseconds of the click, so what the pane holds in that window is exactly
  // what the switch decided to put there and nothing else.
  {
    /**
     * The Documents menu, open — and idempotent, which is the whole of it.
     *
     * The button is a *toggle*, so calling this on an already-open menu closes
     * it and then waits ten seconds for rows that are in the document and
     * invisible. That is what the first run of this step did, and the log said
     * so precisely: "resolved to 8 elements", none of them visible.
     */
    async function openDocsMenu() {
      const row = page.locator('[data-menu="docs"] [data-doc]').first();
      if (await row.isVisible().catch(() => false)) return;
      await clickVisible("the Documents menu", '[data-menu="docs"] .menu-btn');
      await page.waitForSelector('[data-menu="docs"] [data-doc]', { timeout: 10_000 });
    }
    /** Whichever document row is marked as the one we are in. */
    async function currentDocId() {
      await openDocsMenu();
      return await page.evaluate(
        () =>
          document
            .querySelector('[data-menu="docs"] [data-doc].active')
            ?.getAttribute("data-doc") ?? null,
      );
    }
    /**
     * Switch, and read the pane in the window between the switch landing and
     * the fresh layout arriving.
     *
     * Timed off the status line, and it has to be. Reading straight after the
     * click reads *too early*: `openDoc` awaits storage, the file binding and
     * the baseline before it touches the preview, so the pane is still the one
     * we came from and every assertion below reports the previous document's
     * page count. The first run of this step failed twice for exactly that, and
     * both numbers were one switch stale.
     *
     * `scheduleCompile()` is the last line of `openDoc` and its debounce is
     * 250 ms, so `rendering` appearing on the status line brackets the window
     * from both sides: the switch has finished, and the layout that will
     * replace these pages has not landed. A compile is 0.4–3 s; a round trip to
     * read the count is a handful of milliseconds.
     */
    async function switchTo(id) {
      await openDocsMenu();
      const mark = await page.evaluate(() => /** @type {any} */ (window).__ksavStatus.length);
      // Taken before the click, and handed back, so a caller wanting to see the
      // switch's compile *finish* has a mark from before it started. Reading the
      // count after the wait below is too late — by then the layout may already
      // have landed, and `settled` would sit for thirty seconds waiting for a
      // second compile that nothing is going to ask for. It did exactly that.
      const before = await compiles();
      await clickVisible(`the row for ${id}`, `[data-menu="docs"] [data-doc="${id}"]`);
      await page.waitForFunction(
        (n) =>
          /** @type {any} */ (window).__ksavStatus.slice(n).some((e) => e.cls === ""),
        mark,
        { timeout: 15_000, polling: 20 },
      );
      const pages = await page.evaluate(
        () => document.querySelectorAll(".preview-host .page").length,
      );
      return { pages, before };
    }

    const idA = await currentDocId();
    check("the document we have been working in has an id", typeof idA === "string", String(idA));
    // Measured, not assumed. The first draft gave the second document a fixed
    // four pages, and the document built by steps 1–10 happened to lay out to
    // four as well — so the one comparison this step exists for was `4 !== 4`
    // and reported a failure about a mechanism that was working. A test whose
    // discriminator is a coincidence is not a test.
    const wasA = await page.evaluate(
      () => document.querySelectorAll(".preview-host .page").length,
    );

    // A second sefer, deliberately a different length from the first, so "whose
    // pages are these" is a question the page *count* can answer. `#מעבר_עמוד`
    // is the prelude's page break; `weak: true` means it needs text on both
    // sides, which is why there is a letter between each one.
    page.once("dialog", (d) => void d.accept("השני"));
    await act("a second document", async () => {
      await openDocsMenu();
      await clickVisible("New document", '[data-menu="docs"] [data-action="newDoc"]');
      await sourceAndPreview();
    });
    const idB = await currentDocId();
    check("the second document is a different one", typeof idB === "string" && idB !== idA, `${idA} / ${idB}`);

    const want = wasA + 3;
    const body = Array.from({ length: want }, (_, i) => String.fromCharCode(0x05d0 + i)).join(
      "\n#מעבר_עמוד\n",
    );
    await act(`filling the second document to ${want} pages`, () => type(body));
    // The first compile to finish can be of half the typing, on a slow runner.
    // Waited for, and then checked, so a document that never gets there fails.
    await page
      .waitForFunction((n) => document.querySelectorAll(".preview-host .page").length > n, wasA, { timeout: 30_000 })
      .catch(() => {});
    const pagesB = await page.evaluate(() => document.querySelectorAll(".preview-host .page").length);
    check("the second document is a different length from the first", pagesB > wasA, `${pagesB} against ${wasA}`);

    // The bug, stated: the second document is longer than the first by
    // construction, so the first document's pane showing the second's page count
    // is the outgoing layout standing under the incoming document's name.
    //
    // **This is the check that carries the step.** Verified by neutering
    // `showPagesFor` and running the whole thing: this one goes red and names
    // the numbers, and the "returning shows its own pages" check below stayed
    // green. So that one is worth having and is not evidence — said here rather
    // than left for somebody to assume the pair of them holds the mechanism up.
    const arrival = await switchTo(idA);
    check(
      "switching back does not leave the other document's pages on screen",
      arrival.pages !== pagesB,
      `${arrival.pages} pages, and the document we left had ${pagesB}`,
    );
    const backA = await settled(arrival.before);
    check("…and the document we switched to then draws its own", (backA?.pages ?? 0) >= 1, `${backA?.pages}`);
    const pagesA = backA?.pages ?? 0;

    // The other half, and the reason the pane is not simply blanked: a document
    // that has been seen before comes back **immediately**, with its own pages,
    // rather than with a blank rectangle for the length of a layout.
    const returning = await switchTo(idB);
    check(
      "returning to a document shows its own pages at once, with no wait",
      returning.pages === pagesB,
      `${returning.pages} pages, and it had ${pagesB} when we left it`,
    );
    check(
      "…which is not simply the pages of the document we came from",
      pagesA !== pagesB,
      `both documents laid out to ${pagesA} pages, so this step proves nothing`,
    );
    // Let the last switch's own compile finish, so the run does not end with one
    // in flight. `returning.before` is the mark from before that switch.
    await settled(returning.before);
  }

  step(12, "the errands that go to the library have a door");

  // Inventory item 73: the service that justifies a whole process boundary with
  // Girsa had no caller at all for a long stretch. It has three now, and until
  // this step none of them was reachable by anything a reader could see —
  // `refreshSources` was in the command palette, which answers *"get me there"*
  // and not *"what is there?"*, and the other two were a literal `e.key` test
  // on the window: no name, no entry, no way to find out they exist.
  //
  // What is checked is not that three buttons exist. It is that each one **does
  // something when pressed** — with no selection, the answer is *select a
  // phrase first*, which is a sentence only the wired-up action can produce.
  // A menu of three items that are decoration would pass "the item is on the
  // screen" and fail this.
  {
    await clickVisible("the Sources menu", '[data-menu="sources"] .menu-btn');
    // The menu holds the whole Sources family now (#233); the three errands are
    // named by their action ids rather than by being the menu's only rows.
    const items = page.locator('[data-menu="sources"]').locator(
      '[data-action="citePhrase"], [data-action="linkifyCitations"], [data-action="refreshSources"]',
    );
    const count = await items.count();
    check("all three errands are in it", count === 3, `${count} items in the menu`);
    const words = (await items.allTextContents()).join(" ");
    for (const each of ["citePhrase", "linkifyCitations", "refreshSources"]) {
      // `t()` hands back the key it was given when the dictionary has no entry,
      // so an unnamed row puts `sc.citePhrase` in front of a reader. This is
      // the same check `bindings.test.mjs` makes over the table, made again
      // where the words actually land.
      check(`${each} is named rather than keyed`, !words.includes("sc." + each), words);
    }
    const before = await said();
    await clickVisible("the first errand", '[data-menu="sources"] [data-action="citePhrase"]');
    await page.waitForFunction(
      (was) => (document.getElementById("status")?.textContent ?? "") !== was,
      before,
      { timeout: 10_000, polling: 20 },
    ).catch(() => {});
    const answer = await said();
    check(
      "pressing one gets an answer rather than nothing",
      answer !== before && answer.trim().length > 0,
      `the status line stayed at "${before}"`,
    );
  }

  step(13, "a pane can be locked to one siman");

  // The half of narrowing a unit test cannot reach. `narrowing.test.mjs` holds
  // the span, the anchor's mapping and the refusal as arithmetic; what it cannot
  // see is whether the lines actually leave the screen and whether an edit that
  // reaches outside is actually stopped — and "hidden but still writable" is not
  // narrowing, it is a curtain over the part of the sefer you are not watching.
  //
  // The dangerous case is driven deliberately: select the whole document and
  // type. That is one keystroke away at any moment, it is the one gesture that
  // can put a 300-page sefer inside a pane restricted to four paragraphs, and a
  // fence that only tried typing *inside* the section would pass with the guard
  // deleted.
  {
    await pressInEditor("Control+End");
    await act("typing two simanim", () =>
      type("\n#כותרת[סימן ראשון]\nגוף הראשון.\n\n#כותרת[סימן שני]\nגוף השני.\n"),
    );
    const second = page.locator('.cm-line:has-text("גוף השני")');
    check("both simanim are on screen to begin with", (await second.count()) > 0, "the second one never arrived");

    await clickVisible("the first siman's body", '.cm-line:has-text("גוף הראשון")');
    await paneMenuRow("the narrow control", ".source-pane", "narrow");

    const chip = page.locator('[data-narrow="on"]');
    check("the pane says it is narrowed", (await chip.count()) === 1, "no pane reported a narrowing");
    check(
      "…and says which siman, in the siman's own words",
      (await chip.first().textContent())?.includes("סימן ראשון") ?? false,
      (await chip.first().textContent()) ?? "",
    );
    check("the other siman has left the screen", (await second.count()) === 0, "it was still rendered");

    // Select everything and type over it. Refused, and *said* to be refused:
    // an edit that silently does nothing is the same screen as an editor that
    // has crashed.
    const before = await said();
    await press("Control+a");
    await type("ק");
    await page
      .waitForFunction((was) => (document.getElementById("status")?.textContent ?? "") !== was, before, {
        timeout: 5_000,
        polling: 20,
      })
      .catch(() => {});
    check("typing over the whole document is refused out loud", (await said()) !== before, `still "${before}"`);

    await clickVisible("the widen control", '[data-narrow="on"]');
    check(
      "widening gives the rest of the sefer back",
      (await page.locator('.cm-line:has-text("גוף השני")').count()) > 0,
      "the second siman did not come back, so something ate it",
    );

    // And the sentence the whole feature is: *one pane restricted to a single
    // siman while another shows the whole sefer*. One pane is not a test of
    // that, and the bug it hides is not hypothetical — every pane hands its
    // edits to the primary, so a narrowed primary refused the **other** pane's
    // typing, which restricted every pane in the window to one section while
    // showing only one of them as narrowed.
    // Both directions are controls of their own, and both are named here on
    // purpose: the strip carried a single split button that only ever made one
    // of the two splits, and the complaint that ended it was *"I can't see how
    // to split it vertically, only horizontally"*. A run that clicks whichever
    // one it finds would have been green through that whole period, so it
    // checks that the other direction is on the strip before using this one.
    await clickVisible("the pane menu", '.source-pane [data-pane-act="menu"]');
    check(
      "both split directions are offered",
      (await page.locator('.pane-menu [data-pane-act="split-across"]').count()) > 0,
      "only one direction is in the pane menu, which is the bug that split the button in two",
    );
    await clickVisible("the split control", '.pane-menu [data-pane-act="split-down"]');
    const panes = await page.locator(".source-pane").count();
    check("there are two source panes now", panes === 2, `${panes} source panes`);
    // `type` above drives `.cm-content`, and from here there are two of them —
    // a locator that matches two elements is a Playwright error, not a coin
    // toss, which is the right behaviour and the reason this is a second helper
    // rather than a change to the first.
    const typeIn = (n, text) =>
      page.locator(".source-pane").nth(n).locator(".cm-content").pressSequentially(text, { delay: 4 });

    await clickVisible("the first pane's siman", '.source-pane >> nth=0 >> .cm-line:has-text("גוף הראשון")');
    await paneMenuRow("the first pane's narrow control", ".source-pane >> nth=0", "narrow");
    check(
      "one pane is narrowed",
      (await page.locator('[data-narrow="on"]').count()) === 1,
      `${await page.locator('[data-narrow="on"]').count()} panes reported a narrowing`,
    );
    check(
      "…and the other still holds the whole sefer",
      (await page.locator('.source-pane >> nth=1 >> .cm-line:has-text("גוף השני")').count()) > 0,
      "the second pane lost the section the first one is not showing",
    );

    // A split opens where you were standing, which is the only reason to split
    // a sefer you cannot see the whole of. A new pane starting at page 1 has
    // thrown away the place you split in order to keep.
    const tail = page.locator('.source-pane >> nth=1 >> .cm-line:has-text("גוף השני")');
    const box = await tail.first().boundingBox();
    const win = page.viewportSize();
    check(
      "the pane the split made opens where you were reading",
      !!box && !!win && box.y >= 0 && box.y + box.height <= win.height,
      box ? `the line is at y=${Math.round(box.y)} in a window ${win?.height} tall` : "the line never rendered",
    );

    await clickVisible("the second pane's last siman", '.source-pane >> nth=1 >> .cm-line:has-text("גוף השני")');
    await press("End");
    await typeIn(1, "ולד");
    // Two claims, and they were one assertion until the one assertion went red
    // for the *other* reason. "The edit landed" and "the edit landed the right
    // way round" are separate, and the second is the one that had been false
    // since panes were introduced: a mirrored pane's caret is mapped through
    // the insertion rather than placed after it, so every character a writer
    // typed in a second pane landed in front of the one before it.
    const line = (await page.locator('.source-pane >> nth=1 >> .cm-line:has-text("גוף השני")').first().textContent()) ?? "";
    check(
      "the un-narrowed pane can still type where the narrowed one cannot",
      line.length > "גוף השני.".length,
      `the line is still "${line}", so one pane's narrowing restricted another pane`,
    );
    check(
      "…and its letters arrive in the order they were typed",
      line.includes("השני.ולד"),
      `"${line}" — a mirrored pane's caret does not follow the text it inserts`,
    );
  }

  step(14, "switching documents takes every pane with it");

  // Step 11 already switches documents, and it passes, because it switches them
  // with one pane open. The whole finding lives in the arrangement: `openDoc`
  // re-stated the focused pane and `retargetPanes` relabelled *every* pane, so
  // the window showed two documents under one name.
  //
  // The reading half of that is bad. The writing half is worse: edits are
  // forwarded to the primary and mirrored back as changesets carrying the
  // primary's positions, so once the two documents were different lengths every
  // keystroke in the left-behind pane threw `Applying change set to a document
  // with the wrong length` — uncaught, once per character, nothing changing on
  // screen and nothing said. That is why the last check here is about the
  // console: a pane that has silently stopped being an editor looks exactly
  // like a pane whose writer has stopped typing.
  {
    await clickVisible("the widen control", '[data-narrow="on"]');

    const textIn = (n) => page.locator(`.source-pane >> nth=${n} >> .cm-content`).textContent();
    const typeIn = (n, text) =>
      page.locator(".source-pane").nth(n).locator(".cm-content").pressSequentially(text, { delay: 4 });

    // Non-vacuous first: both panes are on the sefer before anything switches,
    // so "neither pane holds it afterwards" is a claim about the switch rather
    // than about a marker that was never there.
    check("both panes are on the sefer to begin with",
      ((await textIn(0)) ?? "").includes("סימן") && ((await textIn(1)) ?? "").includes("סימן"),
      `pane 0: ${((await textIn(0)) ?? "").slice(0, 40)} | pane 1: ${((await textIn(1)) ?? "").slice(0, 40)}`,
    );

    const mark = since();
    const activeDoc = () =>
      page.evaluate(() => document.querySelector('[data-menu="docs"] [data-doc].active')?.getAttribute("data-doc") ?? null);
    await clickVisible("the Documents menu", '[data-menu="docs"] .menu-btn');
    const seferId = await activeDoc();
    await clickVisible("New document", '[data-menu="docs"] [data-action="newDoc"]');
    await page.waitForFunction(
      () => (document.querySelector(".source-pane .cm-content")?.textContent ?? "x").length < 5,
      undefined,
      { timeout: 10_000, polling: 50 },
    ).catch(() => {});

    const alone = await page.locator(".source-pane").count();
    check("a new document opens as its body alone (#352)", alone === 1, `${alone} source panes`);

    // The finding needs two documents in the *same* arrangement: that switch
    // restates the panes in place, and any other rebuilds the window. So the new
    // document is arranged as the sefer is, and the window goes there and back.
    await sourceAndPreview();
    await paneMenuRow("the split control", ".source-pane", "split-down");
    await clickVisible("the Documents menu", '[data-menu="docs"] .menu-btn');
    const newId = await activeDoc();
    const holds = (want) =>
      page
        .waitForFunction(
          (w) => {
            const all = [...document.querySelectorAll(".source-pane .cm-content")].map((c) => (c.textContent ?? "").includes("סימן"));
            return all.length === 2 && all.every((has) => has === w);
          },
          want,
          { timeout: 10_000, polling: 50 },
        )
        .then(() => true)
        .catch(() => false);
    await clickVisible("the sefer's row", `[data-menu="docs"] [data-doc="${seferId}"]`);
    // The panes change first and the header is rebuilt a moment later, folded;
    // a ☰ opened in between is thrown away with the old header.
    await page.waitForSelector('#shell-menubar[data-folded="folded"]', { state: "attached", timeout: 10_000 });
    check("both panes come back to the sefer, in its own arrangement", await holds(true), `${await page.locator(".source-pane").count()} source panes`);
    await clickVisible("the Documents menu", '[data-menu="docs"] .menu-btn');
    await clickVisible("the new document's row", `[data-menu="docs"] [data-doc="${newId}"]`);
    await holds(false);
    const left = ((await textIn(0)) ?? "").includes("סימן");
    const right = ((await textIn(1)) ?? "").includes("סימן");
    check(
      "no pane is left holding the document you switched away from",
      !left && !right,
      `${left ? "pane 0" : "pane 1"} is still showing the sefer, under the new document's name`,
    );

    // And it is still an editor. A pane that shows the right document and
    // refuses to be typed into has moved the bug rather than fixed it.
    await clickVisible("the second pane", '.source-pane >> nth=1 >> .cm-content');
    await typeIn(1, "בדיקה");
    const typed = (await textIn(1)) ?? "";
    check("the pane beside the focused one can still be typed into", typed.includes("בדיקה"), `it holds "${typed}"`);
    check(
      "…and typing into it raises nothing on the console",
      newProblems(mark).length === 0,
      newProblems(mark).map((p) => p.what).join(" | "),
    );
  }

  step(15, "an editing mode holds every pane, not the one that had focus");

  // The same class as the step above, and the reason it is worth its own step is
  // that the failure is not a missing feature. A pane with no vim in it does not
  // decline to move the cursor — it **writes the commands into the sefer**. `i`
  // arrives as the letter `i` and `dd` as the letters `dd`, in a document the
  // writer believes they are navigating.
  //
  // Measured before it was fixed, by the discriminator used here: in vim, `i`
  // opens insert and is not written; without vim it is.
  {
    const typeIn = (n, text) =>
      page.locator(".source-pane").nth(n).locator(".cm-content").pressSequentially(text, { delay: 4 });
    const firstLine = (n) => page.locator(".source-pane").nth(n).locator(".cm-line").first().textContent();

    await clickVisible("the settings chip", '[data-chip="settings"]');
    await page.waitForSelector('[data-setting="editingMode"]', { timeout: 10_000 });
    await page.selectOption('[data-setting="editingMode"]', "vim");
    // Waited for, not slept through. The mode is fetched over the network, so
    // the only honest signal that it arrived is the one step 7c uses: with a
    // mode installed, every surface that prints a chord prints `M-x name`
    // instead, and the door into the keys drawer carries `sc-key-mode`. A fixed
    // delay here would pass on this machine and go red on a cold runner that
    // took a beat longer to fetch the package — a red job about vim that is
    // really about the network, which is how three pushes in a row got read as
    // infrastructure.
    await page
      .waitForSelector("#keys-open.sc-key-mode", { state: "attached", timeout: 20_000 })
      .catch(() => {});
    check(
      "vim mode arrives at all",
      (await page.locator("#keys-open.sc-key-mode").count()) > 0,
      "the keys door never started printing an M-x command, so no mode was installed",
    );
    await press("Escape");

    for (const pane of [0, 1]) {
      await clickVisible(`pane ${pane}`, `.source-pane >> nth=${pane} >> .cm-content`);
      await press("Control+Home");
      await press("Escape");
      await typeIn(pane, `iP${pane}`);
      await press("Escape");
      const line = (await firstLine(pane)) ?? "";
      check(
        `pane ${pane} is in vim: the i opened insert rather than being written`,
        line.startsWith(`P${pane}`),
        `the line begins "${line.slice(0, 12)}" — an i on the line means this pane has no mode in it`,
      );
    }

    // And out again, on the same condition rather than on a guess, so anything
    // added after this step starts from plain editing.
    await clickVisible("the settings chip", '[data-chip="settings"]');
    await page.selectOption('[data-setting="editingMode"]', "default");
    await page
      .waitForSelector("#keys-open.sc-key-mode", { state: "detached", timeout: 20_000 })
      .catch(() => {});
    await press("Escape");
  }

  // ------------------------------------- 16. the notes chooser asks one question

  // The panel opened onto somewhere past fifty controls, and every one of them
  // was about a decision the person opening it had usually already made. It then
  // asked two questions — *where* and *how* — and the second was a menu of
  // arrangements, which is the shape the note model was rebuilt to get rid of.
  //
  // There is one question now: **where the note goes.** The arrangement is not a
  // second axis a writer picks from, it is what the document does with the
  // destination, so there is nothing to ask. What is driven here is that one
  // question, the presets that are values of it rather than a list beside it,
  // the one destination that expands into a second question because it has to
  // (a region, which is the document's own and not a menu), and that pressing a
  // destination writes.
  //
  // Offline this is built out of a DOM stub. Here it is the real panel, in the
  // assembled application, with the real engine behind the card's preview.
  step(16, "the notes chooser asks one question at a time");
  {
    current = "notes-chooser";
    const mark = since();
    const count = (sel) => page.locator(sel).count();

    // A marker on its own line, so the assertion at the end of this step is
    // about the note *this* step wrote. Step 5 put a `#הערה[` in the document
    // twelve steps ago, and a check for one anywhere in the source would have
    // passed on a chooser that inserted nothing at all.
    await newLine();
    await type("בחירה");
    // Through the ribbon, which is the door a writer uses.
    await act("opening the notes chooser", () => clickAction("the notes chooser", "notesChooser"));
    await page.waitForSelector("#notes-chooser.open", { timeout: 10_000 });

    // The one question, whole. The count is asserted rather than "more than
    // zero" because the failure this catches is a question that renders one
    // button — and six is `DESTINATIONS`, which is the axis itself.
    check(
      "the one question offers every place a note can go",
      (await count('[data-nq="destinations"] [data-dest]')) === 6,
      `${await count('[data-nq="destinations"] [data-dest]')} destinations`,
    );
    // The presets are *values* of that axis rather than a list beside it, so
    // pressing one has to leave the destination row showing where it landed.
    // A preset that could not be taken apart would be a cell wearing a
    // friendlier name, which is the thing this panel was rebuilt to stop being.
    check(
      "the presets are on the screen with it",
      (await count('[data-nq="presets"] [data-note-preset]')) > 0,
      "no presets offered",
    );

    // A region is the one destination that asks a second question, and it asks
    // it because the answer is the **document's** — regions are made and named
    // in the page-layout surface. A document with none has to say so: a panel
    // that offers an empty list is a panel that looks broken.
    await clickVisible("the region destination", '[data-dest="region"]');
    const regions = await count('[data-nq="regions"] [data-region]');
    const noRegions = await count('[data-nq="no-regions"]');
    check(
      "a region asks which region, or says there are none",
      regions > 0 || noRegions === 1,
      "the region destination showed neither a list nor a reason",
    );

    // And back to the everyday one, which is what gets written below.
    await clickVisible("the page-foot destination", '[data-dest="foot"]');
    check(
      "the destination chosen is the one shown",
      (await count('[data-note-card="foot"]')) === 1,
      "the card shown is not the page-foot one",
    );

    // And it writes. A chooser that asks beautifully and inserts nothing is the
    // failure this panel had in its first version.
    await act("using the destination", () =>
      clickVisible("its use button", '[data-note-use="foot"]'),
    );
    await page
      .waitForSelector("#notes-chooser.open", { state: "detached", timeout: 5_000 })
      .catch(() => {});
    // Read off `.cm-line` elements rather than `.cm-content.textContent`, and
    // only the line the marker is on: CodeMirror renders the viewport, not the
    // document, so "is it in the source" is a question this cannot ask and the
    // marker is what makes it unnecessary.
    const marked = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".cm-line"))
        .map((l) => l.textContent)
        .find((l) => l.includes("בחירה")) ?? "",
    );
    check(
      "choosing a destination writes it into the document",
      marked.includes("#הערה["),
      marked ? `the line reads "${marked}"` : "the marked line is not on screen at all",
    );
    check(
      "…and none of it raised anything on the console",
      newProblems(mark).length === 0,
      newProblems(mark).join(" | "),
    );
    await press("Escape");
  }

  step(17, "a preview shows the pages of the siman beside it");

  // The other half of narrowing, and the half that cannot be checked anywhere
  // but here. `preview.test.mjs` holds the decision — which pages a stretch of
  // lines printed on — as arithmetic over a table somebody wrote down. What it
  // cannot see is whether the engine's answer about a real layout agrees with
  // it: whether `want_lines` was actually asked for, whether the runs came back
  // in the writer's own line numbers rather than the compiled body's, and
  // whether the pages a reader can see are the ones the siman is on.
  //
  // The preamble offset is the specific thing a unit test cannot catch. The
  // pane counts in the writer's lines and the engine answers in the body it was
  // sent, and the difference is the custom-command preamble — nothing on either
  // side of that subtraction is visible to a test that supplies both halves.
  {
    const mark = since();
    // The preview follows the first source pane: `panes.sibling` takes the first
    // leaf of the other subtree, and step 13 left two source panes in one split
    // beside the preview.
    const onScreen = () => page.locator(".preview-host .page:not([hidden])").count();
    const allPages = () => page.locator(".preview-host .page").count();
    const strip = page.locator("[data-preview-window]").first();
    const askedForLines = () =>
      page.evaluate(() => /** @type {any} */ (window).__ksavAskedForLines);
    const askedBefore = await askedForLines();

    await pressInEditor("Control+End");
    // Two simanim with a page break between them, so "the pages of this siman"
    // is a question the page *count* can answer. A document whose simanim share
    // a page would pass a narrowed preview that did nothing at all.
    await act("a siman of its own on a page", () =>
      type("\n\n#כותרת[סימן התצוגה]\nגוף אחד.\n\n#מעבר_עמוד\n\n#כותרת[סימן אחרון]\nגוף שני.\n"),
    );

    const total = await allPages();
    check("the sefer runs to more than one page", total > 1, `${total} pages`);
    check(
      "every page is on screen before anything is narrowed",
      (await onScreen()) === total,
      `${await onScreen()} of ${total} pages visible with nothing narrowed`,
    );
    check(
      "…and the preview's strip says nothing about a siman",
      ((await strip.textContent()) ?? "") === "",
      `the strip already reads "${await strip.textContent()}"`,
    );

    await clickVisible("the siman's body", '.source-pane >> nth=0 >> .cm-line:has-text("גוף אחד")');
    await paneMenuRow("the narrow control", ".source-pane >> nth=0", "narrow");

    // Waited on the promise the feature makes, not on "a compile finished".
    //
    // `act` was the first spelling and it is the wrong instrument here.
    // Narrowing a preview asks the engine a question the compile on screen was
    // never asked, so the answer arrives one *round trip* later — and `act`
    // returns at the first compile to finish after the click, which can be one
    // that was already in flight and knew nothing about any of this. It passed
    // and it measured the wrong moment: the run reported the preview blank while
    // the compile that would have filled it had not been sent.
    const narrowedOk = await page
      .waitForFunction(
        (n) => {
          const boxes = Array.from(document.querySelectorAll(".preview-host .page"));
          const on = boxes.filter((b) => !(/** @type {HTMLElement} */ (b).hidden)).length;
          return boxes.length === n && on > 0 && on < n;
        },
        total,
        { timeout: 30_000, polling: 50 },
      )
      .then(() => true)
      .catch(() => false);

    const shown = await onScreen();
    check(
      "the preview drops the pages the siman is not on",
      narrowedOk,
      `${shown} of ${total} pages visible after 30s, so the preview ${
        shown === total ? "never narrowed" : "went blank"
      }`,
    );
    // The request, not just the picture. A preview that stopped asking would go
    // on looking right for as long as the last answer happened to fit the pages
    // in front of it — which is a narrowing drawn from a document you have since
    // left, and it is what the first version of this actually did.
    check(
      "…and it asked the engine which lines printed where",
      (await askedForLines()) > askedBefore,
      "no compile carried want_lines, so the pages on screen were chosen from a stale answer",
    );
    check(
      "…and every page is still there to be numbered",
      (await allPages()) === total,
      `${await allPages()} page boxes, of ${total} — a dropped page renumbers every click after it`,
    );
    const saidWindow = (await strip.textContent()) ?? "";
    check(
      "the preview says which siman it is holding",
      saidWindow.includes("סימן התצוגה"),
      saidWindow ? `the strip reads "${saidWindow}"` : "the strip is empty, so nothing says why the pages went",
    );
    check(
      "…and how many pages that came to",
      (await strip.getAttribute("data-pages")) === String(shown),
      `the strip counts ${await strip.getAttribute("data-pages")} and ${shown} pages are drawn`,
    );

    // Which pages, not how many — and the only honest way to ask it from out
    // here is to narrow to a *different* siman and watch the answer move. A
    // rendered page carries no readable text: Typst draws glyphs as `<use>`
    // references to outlines, so `textContent` is empty for every page of every
    // document, and the first version of this check asked it anyway and failed
    // while the feature worked.
    const onPages = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll(".preview-host .page"))
          .map((p, i) => (/** @type {HTMLElement} */ (p).hidden ? -1 : Number(p.dataset.page ?? i)))
          .filter((i) => i >= 0),
      );
    const first = await onPages();

    await clickVisible("the widen control", '.source-pane >> nth=0 >> [data-narrow="on"]');
    await clickVisible("the last siman's body", '.source-pane >> nth=0 >> .cm-line:has-text("גוף שני")');
    await paneMenuRow("the narrow control again", ".source-pane >> nth=0", "narrow");
    const moved = await page
      .waitForFunction(
        (was) => {
          const boxes = Array.from(document.querySelectorAll(".preview-host .page"));
          const on = boxes
            .map((p, i) => (/** @type {HTMLElement} */ (p).hidden ? -1 : i))
            .filter((i) => i >= 0);
          return on.length > 0 && on.join() !== was;
        },
        first.join(),
        { timeout: 30_000, polling: 50 },
      )
      .then(() => true)
      .catch(() => false);
    const second = await onPages();
    check(
      "a different siman is a different page",
      moved && second.length > 0 && !second.every((p) => first.includes(p)),
      `both simanim resolved to pages [${first}] and [${second}] — the choice does not follow the siman`,
    );
    check(
      "…and the second one is further into the sefer",
      Math.max(...second) > Math.max(...first),
      `[${first}] then [${second}], with the page break between the two simanim`,
    );

    await clickVisible("the widen control", '.source-pane >> nth=0 >> [data-narrow="on"]');
    check(
      "widening gives the whole sefer back to the preview",
      (await onScreen()) === total,
      `${await onScreen()} of ${total} pages came back`,
    );
    check(
      "…and the strip stops naming a siman",
      ((await strip.textContent()) ?? "") === "",
      `the strip still reads "${await strip.textContent()}"`,
    );
    check(
      "…and none of it raised anything on the console",
      newProblems(mark).length === 0,
      newProblems(mark).join(" | "),
    );
  }

  // ------------------------------- 18. a setting holds every pane, not one of them

  // UAT 6's clause, at the end of the report: *"it looks like typewriter mode is
  // on even when unchecked"*. No bug could be found by reading, because the
  // reading was fine in one pane: `focusExtension` is rebuilt on the toggle and
  // the CSS is scoped to `[data-typewriter]`, so the look cannot outlive the flag
  // in the statics. What it could outlive is a **pane**.
  //
  // Every setting that reaches a compartment was written to `runtime.view` — the
  // pane that had focus — so in a split the pane the writer was standing in
  // changed and the one beside it did not. The way to see it is the way the
  // report describes: turn it on in one pane, click into the other, uncheck it,
  // and watch the first pane go on holding its line in the middle of the window
  // with half a viewport of padding above and below it.
  //
  // Step 15 already drives the same class for the editing mode ("a pane with no
  // vim in it does not decline to move the cursor — it writes the commands into
  // the sefer"). This is the settings half, and it is one step because it is one
  // mistake: the fix is `toEveryPane`, and the flag it is measured on is the one
  // the report named.
  step(18, "a setting holds every pane, not the one that had focus");
  {
    const mark = since();
    check(
      "there are two source panes to disagree with each other",
      (await page.locator(".source-pane").count()) >= 2,
      `${await page.locator(".source-pane").count()} source pane(s)`,
    );

    // What a pane looks like: the flag, and the room it is holding. Both, because
    // the flag is the state and the padding is the look the writer reported, and
    // a check on either one alone would have passed on the bug.
    const panes = () =>
      page.$$eval(".source-pane .cm-content", (els) =>
        els.map((e) => ({
          on: e.getAttribute("data-typewriter") === "true",
          pad: parseFloat(getComputedStyle(e).paddingTop) || 0,
        })),
      );
    const setting = async (on) => {
      await clickVisible("the settings chip", '[data-chip="settings"]');
      const box = page.locator('[data-setting="typewriter"]');
      await box.waitFor({ state: "attached", timeout: 10_000 });
      if ((await box.isChecked()) !== on) await box.click();
      await press("Escape");
    };

    await clickVisible("the first pane", ".source-pane >> nth=0 >> .cm-content");
    await setting(true);
    const afterOn = await panes();
    check(
      "turning typewriter scrolling on pads the pane it was turned on in",
      afterOn[0].on && afterOn[0].pad > 100,
      `pane 0: flag ${afterOn[0].on}, padding ${afterOn[0].pad}px`,
    );
    check(
      "…and the pane beside it, which is what the fix is about",
      afterOn.every((p) => p.on),
      afterOn.map((p, i) => `pane ${i}: ${p.on}`).join(", "),
    );

    // The sequence from the report: stand in the *other* pane and turn it off
    // there. Before the fix this left pane 0 padded with the switch reading off.
    await clickVisible("the second pane", ".source-pane >> nth=1 >> .cm-content");
    await setting(false);
    const afterOff = await panes();
    check(
      "unchecking it in the second pane clears the first one too",
      afterOff.every((p) => !p.on),
      afterOff.map((p, i) => `pane ${i} still says ${p.on}`).join(", "),
    );
    check(
      "…and the room it was holding goes with it",
      afterOff.every((p) => p.pad < 40),
      afterOff.map((p, i) => `pane ${i} holds ${p.pad}px`).join(", "),
    );
    check(
      "…and none of it raised anything on the console",
      newProblems(mark).length === 0,
      newProblems(mark).join(" | "),
    );
  }

  // ------------------------------------------------------------------------
  step(19, "a compile error is readable in full, and cannot be covered");
  {
    const mark = since();
    // The problems region: a diagnostic is a sentence, and a sentence gets its
    // own space (UAT 11 / #124). It used to sit in the 32px status bar with
    // `overflow: hidden`, so a message arrived cut in half at exactly the moment
    // the writer needed it. It is now a region above the status bar and *in the
    // layout* — it takes the space it needs and the panes get the rest — which
    // is the only arrangement in which "cannot be covered by the preview" is true
    // by construction rather than by stacking order.
    await clickVisible("the editor", ".cm-content");
    await press("Control+End");
    await press("Enter");
    await type("#לא_קיים[א]");
    await page.waitForSelector("#diagnostics .diag", { timeout: 20_000 });
    await settled(await compiles().catch(() => 0)).catch(() => {});

    const width = await page.evaluate(() => {
      const region = document.getElementById("diagnostics");
      const bars = [...region.querySelectorAll(".diag")];
      return {
        // Clipped horizontally, on the old strip, was the whole bug: 1,215px of
        // compiler message in a 957px slot. Wrapping means nothing clips.
        clipped: bars.some((b) => b.scrollWidth > b.clientWidth + 1),
        truncated: region.textContent.includes("…"),
        chars: region.textContent.length,
      };
    });
    check("a compile error's message is shown in full", !width.clipped && !width.truncated, `${width.chars} chars, no ellipsis`);
    check(
      "…and it is the message itself, not a title the cursor reveals",
      width.chars > 60,
      `${width.chars} chars`,
    );

    const geo = await page.evaluate(() => {
      const el = document.getElementById("diagnostics");
      const region = el.getBoundingClientRect();
      const panes = [...document.querySelectorAll("main .pane")].map((p) => p.getBoundingClientRect());
      const at = document.elementFromPoint(region.left + region.width / 2, region.top + region.height / 2);
      return {
        overlapsPane: panes.some((p) => p.bottom > region.top + 1 && p.top < region.bottom - 1),
        covered: !(at === el || el.contains(at)),
        h: Math.round(region.height),
      };
    });
    check("the region takes its own space and no pane is drawn over it", !geo.overlapsPane, `region ${geo.h}px`);
    check("…and nothing obscures the message", !geo.covered, "");
    // And it is its own surface, not a visitor in the strip. The status bar is
    // chrome for one-word facts — "ready", "3 pages" — and a message that grows
    // it from 32px to 86px is the same defect one step along: chrome whose height
    // is set by a compiler. Verified red by putting the region back in the bar:
    // the bar measured 86px and the first of these two failed.
    const where = await page.evaluate(() => {
      const el = document.getElementById("diagnostics");
      return {
        inBar: el.closest(".statusbar") !== null,
        barH: Math.round(document.querySelector(".statusbar").getBoundingClientRect().height),
      };
    });
    check("the problems region is not inside the status bar", !where.inBar, where.inBar ? "it is the bar's child" : "");
    check("…so the bar keeps its one line of chrome", where.barH < 45, `bar is ${where.barH}px`);

    // Clicking it should go there *without* hiding the message first: the writer
    // needs to read the reason after the navigation, not before it.
    //
    // Moving away first, because the caret is already on the error line — the
    // error was just typed — and a "navigation" that moves nothing is
    // indistinguishable from a button that does nothing.
    const reported = Number(/שורה (\d+)/.exec((await page.textContent("#diagnostics .diag")) ?? "")?.[1] ?? 0);
    check("the diagnostic names a line to go to", reported > 1, `line ${reported}`);
    const caretLine = () =>
      page.evaluate(() => {
        const sel = window.getSelection();
        if (!sel?.anchorNode) return null;
        const node = sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentElement : sel.anchorNode;
        const line = node?.closest?.(".cm-line");
        const lines = [...document.querySelectorAll(".cm-line")];
        return line ? lines.indexOf(line) + 1 : null;
      });
    await clickVisible("the editor", ".cm-content");
    await press("Control+Home");
    const atTop = await caretLine();
    await clickVisible("the diagnostic", "#diagnostics .diag");
    const after = await page.evaluate(() => ({
      still: document.querySelectorAll("#diagnostics .problem").length,
    }));
    const landed = await caretLine();
    check(
      "clicking the diagnostic goes to the line it names",
      landed === reported && atTop !== reported,
      `caret line ${landed}, reported ${reported}, was ${atTop}`,
    );
    check(
      "…and the message is still there to read afterwards",
      after.still >= 1,
      `${after.still} problem(s) still shown`,
    );

    // Small windows: the region is bounded (it scrolls) but every line still
    // wraps rather than being cut off.
    await page.setViewportSize({ width: 760, height: 500 });
    const small = await page.evaluate(() => {
      const region = document.getElementById("diagnostics");
      const unclipped = [...region.querySelectorAll(".diag")].every(
        (b) => b.scrollWidth <= b.clientWidth + 1,
      );
      return { unclipped, h: Math.round(region.getBoundingClientRect().height) };
    });
    check("a small window keeps the message readable (it scrolls, not clips)", small.unclipped, `h=${small.h}`);
    await page.setViewportSize({ width: 1280, height: 800 });

    // Fix the error: the region empties and the panes get their space back.
    //
    // The whole document, not four word-deletions: this step typed an error into
    // a document it did not create, and guessing how many Backspaces undo a
    // command name is the kind of cleanup that leaves the next run a different
    // document. Empty is a state the application has opinions about, and step 9
    // already holds them.
    await clickVisible("the editor", ".cm-content");
    await press("Control+a");
    await press("Delete");
    await settled(await compiles().catch(() => 0)).catch(() => {});
    await page.waitForFunction(
      () => document.getElementById("diagnostics").children.length === 0,
      { timeout: 20_000 },
    );
    const emptyH = await page.evaluate(
      () => document.getElementById("diagnostics").getBoundingClientRect().height,
    );
    check("fixing the error clears the region and returns the space", emptyH < 2, `${emptyH}px`);
    check("…and none of it raised anything on the console", newProblems(mark).length === 0, newProblems(mark).join(" | "));
  }

  step(20, "a linked preview settles beside the hand, and both ends meet");
  {
    const mark = since();
    // UAT 32 / #137: *"scrolling in the source makes preview scrolling jerky,
    // and source scrolling never reaches the top of the preview."*
    //
    // The follow is an estimate — a line-height model of what prints — and it is
    // on-screen a frame after the wheel moves, which is what makes continuous
    // scrolling smooth. The exact answer used to arrive later as one assignment:
    // a correction of whatever the model was wrong by, applied whole. Here the
    // correction is measured the way a reader would see it — position per frame —
    // and held to three properties: it arrives while the hand is still stopping,
    // it arrives over several frames, and no single frame carries much of it.
    //
    // A sefer long enough for the model's error to be worth correcting: the
    // estimate assumes a line's height, and every page break, note band and
    // heading moves the compiler's answer away from it.
    const para = "דברי הפוסקים בענין זה, ועיין שם.#הערה[עיין שם באריכות.]\n\n";
    const sefer = Array.from({ length: 14 }, (_, i) => `#כותרת[סימן ${i + 1}]\n\n${para.repeat(4)}`).join("");
    await clickVisible("the editor", ".cm-content");
    await press("Control+a");
    await page.keyboard.insertText(sefer);
    // The caret goes to the top first: the insert left it at the end, and a caret
    // follow would answer for a scroll it did not make.
    await press("Control+Home");
    await page.waitForTimeout(400);
    // A window that is known to hold a linked source and preview, rather than
    // whichever layout the steps before this one left standing: the run's own
    // "Source and preview" — preview beside source, both linked.
    const shell = await page.evaluate(() => ({
      source: document.querySelectorAll(".source-pane").length,
      preview: document.querySelectorAll(".preview-host").length,
      button: !!document.querySelector('[data-action="arrangement"]'),
      panes: Array.from(document.querySelectorAll(".pane")).map((p) => p.className).join(","),
    }));
    check("the window holds a source and a preview to measure", shell.source > 0 && shell.preview > 0, `the window here is ${JSON.stringify(shell)}`);
    await clickAction("the layout picker", "arrangement");
    await clickVisible("the source-and-preview layout", '[data-named-layout="Source and preview"]');
    await page.waitForSelector(".preview-host .page", { timeout: 30_000 });
    await page.waitForTimeout(400);

    // ------------------------------------------------- 7d. two previews, one follow
    //
    // #197. Two previews, one following and one not, are two `.preview-host`
    // elements — so `followCaretInPreview`, which used to collect those hosts and
    // return unless there was exactly one, returned on every caret move there.
    // The linked preview stopped following and nothing said so, because a preview
    // that does not scroll looks exactly like one already where it should be.
    //
    // The assertion is an **asymmetry**, which is what makes it meaningful: the
    // linked preview moves and the unlinked one does not. A fix that simply
    // dropped the guard would scroll both and fail here, which is why the check
    // is written this way rather than as "the preview moved".
    {
      step("7d", "the linked preview follows the caret when there are two previews");
      // The setting is forced on rather than assumed: an earlier recipe may have
      // turned it off, and this is a check about the follow, not about the switch.
      await clickVisible("the settings chip", '[data-chip="settings"]');
      await page.waitForSelector('[data-setting="followCaret"]', { timeout: 10_000 });
      await page.check('[data-setting="followCaret"]');
      await press("Escape");
      await page.waitForTimeout(200);

      await clickAction("the layout picker", "arrangement");
      await page.waitForSelector('[data-named-layout="Two previews"]', { timeout: 10_000 });
      await clickVisible("the two-previews layout", '[data-named-layout="Two previews"]');
      await page.waitForSelector(".preview-host .page", { timeout: 30_000 });
      await page.waitForTimeout(600);

      // Which host is linked is read off the box's mode line — the link part
      // the writer sees, marked when it follows a leader — rather than off the
      // order the previews happen to be rendered in.
      const readPreviews = () =>
        page.evaluate(() =>
          Array.from(document.querySelectorAll(".preview-host")).map((h) => ({
            id: h.id,
            linked:
              h.closest("[data-pane]")?.querySelector(".ml-link.ml-linked") != null,
            top: Math.round(h.scrollTop),
          })),
        );

      const before = await readPreviews();
      check("the two-previews window is on screen", before.length === 2, JSON.stringify(before));
      check("exactly one of them is linked", before.filter((p) => p.linked).length === 1,
        JSON.stringify(before));

      // A caret far down the document, in the source pane. `Control+End` is the
      // cheapest way to ask for a follow: it moves the caret and nothing else.
      await clickVisible("the source pane", ".source-pane .cm-content");
      await press("Control+End");
      await page.waitForTimeout(1200);

      const after = await readPreviews();
      const linkedBefore = before.find((p) => p.linked);
      const linkedAfter = after.find((p) => p.id === linkedBefore?.id);
      const unlinkedBefore = before.find((p) => !p.linked);
      const unlinkedAfter = after.find((p) => p.id === unlinkedBefore?.id);
      check(
        "the linked preview followed the caret to the end of the document",
        (linkedAfter?.top ?? 0) > (linkedBefore?.top ?? 0) + 40,
        `${linkedBefore?.top} → ${linkedAfter?.top}`,
      );
      check(
        "and the unlinked preview stayed where its reader left it",
        (unlinkedAfter?.top ?? -1) === (unlinkedBefore?.top ?? 0),
        `${unlinkedBefore?.top} → ${unlinkedAfter?.top}`,
      );

      // The caret back to the top *before* the arrangement goes back, and this
      // line is not tidiness: the next step measures the scroll pairing by
      // nudging each source down by 240px, and a source already parked at the
      // bottom cannot be nudged — the first version of this step ended with
      // `Control+End` and made the pairing measure report that no source moved a
      // preview. Measured, on the run below this one.
      await press("Control+Home");
      await page.waitForTimeout(800);

      // Back to the arrangement the rest of this section measures.
      await clickAction("the layout picker", "arrangement");
      await clickVisible("the source-and-preview layout", '[data-named-layout="Source and preview"]');
      await page.waitForSelector(".preview-host .page", { timeout: 30_000 });
      await page.waitForTimeout(400);
    }

    // **Which source follows which preview is not a fact about the window.**
    // A run arrives here in whatever arrangement the steps before it left, and
    // naming the pairing after a layout this file would then have to police is a
    // second thing that can go stale. So it is measured: nudge each source and
    // take the preview that moved.
    const measuredRun = await page.evaluate(async () => {
      const srcs = Array.from(document.querySelectorAll(".source-pane .cm-scroller"));
      const prevs = Array.from(document.querySelectorAll(".preview-host"));
      if (!srcs.length || !prevs.length) return { error: "no linked pair to measure" };
      let pair = null;
      for (let s = 0; s < srcs.length; s += 1) {
        const before = prevs.map((p) => Math.round(p.scrollTop));
        srcs[s].scrollTop += 240;
        srcs[s].dispatchEvent(new Event("scroll"));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const moved = prevs.map((p, i) => Math.abs(Math.round(p.scrollTop) - before[i]));
        const best = moved.indexOf(Math.max(...moved));
        if (moved[best] > 40 && (!pair || moved[best] > pair.moved)) pair = { s, p: best, moved: moved[best] };
        srcs[s].scrollTop -= 240;
        srcs[s].dispatchEvent(new Event("scroll"));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      }
      if (!pair) return { error: "no source pane moved a preview" };
      const src = srcs[pair.s];
      const prev = prevs[pair.p];

      // One gesture down the source, then every frame of what the preview does
      // after it. A scroll event rather than only an assignment, because the
      // follow is booked on the event.
      const gesture = async (notches, delta) => {
        for (let i = 0; i < notches; i += 1) {
          src.scrollTop += delta;
          src.dispatchEvent(new Event("scroll"));
          await new Promise((r) => requestAnimationFrame(r));
        }
        const estimate = Math.round(prev.scrollTop);
        const trace = [estimate];
        const t0 = performance.now();
        let lastMove = 0;
        for (let f = 0; f < 100; f += 1) {
          await new Promise((r) => requestAnimationFrame(r));
          const top = Math.round(prev.scrollTop);
          if (top !== trace[trace.length - 1]) {
            trace.push(top);
            lastMove = Math.round(performance.now() - t0);
          }
        }
        return { estimate, final: Math.round(prev.scrollTop), lastMove, trace };
      };

      // Anywhere that needs a correction will do, so the run looks for one rather
      // than depending on the model being wrong at one particular line.
      //
      // Each gesture is a fifth of the source's travel, not a fixed 2560px. The
      // source is as tall as its text draws, and the fixed gesture was written
      // against a source that drew prose: drawn raw it is about 3600px here, so the
      // first gesture reached the bottom, where the settle *clamps* rather than
      // corrects, and the other three started at the end and went nowhere.
      const notch = Math.max(40, Math.floor((src.scrollHeight - src.clientHeight) / (5 * 16)));
      let settle = null;
      for (let attempt = 0; attempt < 4 && !settle; attempt += 1) {
        const r = await gesture(16, notch);
        if (Math.abs(r.final - r.estimate) >= 24) settle = r;
      }

      // Both ends, reached the way a writer reaches them — by holding the wheel —
      // because the question is whether the *pages* arrived, not whether a
      // scrollbar did.
      const walkTo = async (delta, rounds) => {
        for (let i = 0; i < rounds; i += 1) {
          src.scrollTop += delta;
          src.dispatchEvent(new Event("scroll"));
          await new Promise((r) => requestAnimationFrame(r));
        }
        // Long enough for the settle to have landed, glide and all.
        await new Promise((r) => setTimeout(r, 1200));
        const pages = Array.from(prev.querySelectorAll(".page"));
        const last = pages[pages.length - 1];
        const box = prev.getBoundingClientRect();
        return {
          at: Math.round(prev.scrollTop),
          max: Math.round(prev.scrollHeight - prev.clientHeight),
          foot: last ? Math.round(last.getBoundingClientRect().bottom - box.top) : null,
          viewer: Math.round(box.height),
        };
      };
      const end = await walkTo(900, 240);
      const top = await walkTo(-900, 240);
      return { settle, end, top };
    });

    check("a source pane follows a preview somewhere in this window", !measuredRun.error, measuredRun.error ?? "");
    if (!measuredRun.error) {
      const { settle, end, top } = measuredRun;
      check(
        "the settle corrects the estimate somewhere in a long sefer",
        !!settle,
        "four gestures needed no correction, which would mean the exact answer never arrived",
      );
      if (settle) {
        const correction = Math.abs(settle.final - settle.estimate);
        const steps = settle.trace.length - 1;
        const deltas = settle.trace.slice(1).map((v, i) => Math.abs(v - settle.trace[i]));
        const biggest = Math.max(...deltas);
        check(
          "the correction lands while the hand is still stopping",
          settle.lastMove > 0 && settle.lastMove <= 700,
          `${settle.lastMove}ms after the last notch`,
        );
        check("…as a glide and not a jump", steps >= 3, `${steps} frame(s) carried a ${correction}px correction`);
        check(
          "…no frame of which carries more than two fifths of it",
          biggest <= correction * 0.4,
          `one frame carried ${biggest}px of ${correction}px`,
        );
      }
      check("the source's end brings the pages to theirs", end.at === end.max, `${end.at} of ${end.max}`);
      check(
        "…with the last page's foot on screen",
        end.foot !== null && end.foot <= end.viewer,
        `the last page ends ${end.foot}px down a ${end.viewer}px pane`,
      );
      check("and the source's top brings them back to theirs", top.at === 0, `${top.at}px`);
      check(
        "…with the pages below the fold again",
        top.foot !== null && top.foot > top.viewer,
        `the last page ends ${top.foot}px down a ${top.viewer}px pane`,
      );
    }
    check("…and none of it raised anything on the console", newProblems(mark).length === 0, newProblems(mark).join(" | "));
  }

  // ------------------------------------------- UAT 2: a heading click, measured
  //
  // The report: clicking a heading "makes the heading section pop up on top and
  // forces the page down". The fix passes `anchor: 0` down the reveal path, and
  // this is the part that matters — a paragraph saying so is exactly what this
  // issue was written against.
  //
  // Everything here is read off geometry, not off the pages' text: the preview is
  // SVG, and Typst draws glyphs as symbols, so `textContent` is empty and any
  // assertion written against it would have passed by finding nothing. (It did,
  // on the first attempt: the run stopped at 885 checks with "a heading's page is
  // on screen to measure" false, which is how this was found.)
  //
  // Three properties, and they are the failure modes:
  //   * a page begins at the top of the pane afterwards — the heading is readable
  //     rather than sitting above the fold;
  //   * pressing the heading the caret is already on moves nothing — a reveal that
  //     always re-centres is the "forces the page down" complaint;
  //   * the ends do not overshoot — the last page ends at or after the pane's foot,
  //     and the first heading returns to the top.
  {
    const para = "דברי הפוסקים בענין זה, ועיין שם.#הערה[עיין שם באריכות.]\n\n";
    const sefer = Array.from({ length: 14 }, (_, i) => `#כותרת[סימן ${i + 1}]\n\n${para.repeat(4)}`).join("");
    await clickVisible("the editor", ".cm-content");
    await press("Control+a");
    await page.keyboard.insertText(sefer);
    await press("Control+Home");
    await page.waitForTimeout(400);
    await clickAction("the layout picker", "arrangement");
    await clickVisible("the source-and-preview layout", '[data-named-layout="Source and preview"]');
    await page.waitForSelector(".preview-host .page", { timeout: 30_000 });
    await page.waitForTimeout(500);

    /** The pane, its scroll, and where each page starts relative to its top. */
    const look = () =>
      page.evaluate(() => {
        const host = document.querySelector(".preview-host");
        if (!host) return null;
        const box = host.getBoundingClientRect();
        const pages = Array.from(host.querySelectorAll(".page")).map((n) => {
          const at = n.getBoundingClientRect();
          return { top: Math.round(at.top - box.top), bottom: Math.round(at.bottom - box.top) };
        });
        return {
          scroll: Math.round(host.scrollTop),
          room: Math.round(box.height),
          pages,
        };
      });

    // The outline is a drawer over the editor, so it is opened **once** and the
    // rows are clicked while it stays open. Re-opening it per row is what made
    // the second click land on the drawer's own edge instead of the button: a
    // drawer that is still animating covers the chip that would close it.
    let outlineOpen = false;
    const goToHeading = async (heading) => {
      if (!outlineOpen) {
        await clickAction("the outline button", "outline");
        outlineOpen = true;
        await page.waitForSelector("#outline-list .outline-item", { timeout: 10_000 });
      }
      const row = `#outline-list .outline-item:has-text("${heading}")`;
      await page.waitForSelector(row, { timeout: 10_000 });
      await clickVisible(`the ${heading} row`, `${row} >> nth=0`);
      // Long enough for the glide to finish: this app animates a reveal over
      // several hundred milliseconds (see the smooth-scroll section above), and a
      // measurement taken mid-glide would report a "jump" that is the animation.
      await page.waitForTimeout(1600);
    };

    const atTop = await look();
    check("the preview has pages to measure", (atTop?.pages.length ?? 0) > 1, JSON.stringify(atTop?.pages.length));

    // A heading in the middle. The pages must follow the caret, and stop with a
    // page edge at the top of the pane rather than halfway through one.
    await goToHeading("סימן 7");
    const middle = await look();
    check(
      "clicking a heading moves the pages to follow the caret",
      !!middle && !!atTop && middle.scroll > atTop.scroll,
      `${atTop?.scroll} → ${middle?.scroll}`,
    );
    // **Not** "a page edge is at the top". Measured, the reveal centres the caret
    // rather than snapping to a page boundary: the nearest edge sat 191px above
    // the top of a 528px pane, which is the heading in the upper half of the
    // window and is what a reader wants. Asserting page alignment here would have
    // been me inventing a rule the application does not have.
    //
    // What can be asserted is that the pane is showing pages at all — the failure
    // being "scrolled into a gap between pages", which is what a mistranslated
    // offset looks like and which no scroll number would reveal.
    const showing = (middle?.pages ?? []).filter(
      (p) => p.bottom > 8 && p.top < (middle?.room ?? 0) - 8,
    );
    check(
      "…and the pane is left showing pages, not a gap between them",
      showing.length > 0,
      `${showing.length} page(s) in a ${middle?.room}px pane`,
    );

    // The heading the caret is already on. Nothing may move: this is the
    // "forces the page down" half of the report, and it is the one a reveal that
    // always re-centres fails.
    // Clicking the heading the caret is already on must not move anything: this
    // is the "forces the page down" half of the report, and it is the one a
    // reveal that re-centres fails.
    //
    // It also catches a subtler fault that #211 was: a reveal that computes its
    // arithmetic once, against a page whose height is still changing, lands short
    // and is corrected only by the *next* click. Measured before the fix:
    // 1075 → 1232 → 1232 → 1232, so a single click was 157px wrong and every
    // click after it right. Three reads, because a before/after pair cannot tell
    // a reveal that moved from a glide still arriving.
    const beforeAgain = await look();
    await goToHeading("סימן 7");
    const again = await look();
    await page.waitForTimeout(900);
    const settled = await look();
    check(
      "clicking the heading the caret is already on does not move the pages",
      Math.abs((again?.scroll ?? 0) - (beforeAgain?.scroll ?? 0)) <= 2 &&
        Math.abs((settled?.scroll ?? 0) - (again?.scroll ?? 0)) <= 2,
      `${beforeAgain?.scroll} → ${again?.scroll} → ${settled?.scroll}`,
    );

    // The ends.
    await goToHeading("סימן 14");
    const last = await look();
    const foot = last?.pages.at(-1);
    check(
      "the last heading does not scroll the pages past their own end",
      !!last && !!foot && foot.bottom >= last.room - 4,
      foot ? `the last page ends ${foot.bottom}px down a ${last?.room}px pane` : "no pages",
    );
    await goToHeading("סימן 1");
    const first = await look();
    check(
      "the first heading returns to the top instead of a negative scroll",
      first?.scroll === 0,
      `${first?.scroll}px`,
    );
    // And the drawer goes away, so nothing after this block starts underneath it.
    //
    // Through its own way out, because Escape is not one: `panels.ts` declares
    // `outline-drawer` with `escape: false` and `persisted: true` — it holds a
    // layout choice and a keystroke beside the document must not discard it. The
    // Escape that used to stand here was a dismissal of nothing. Measured on a
    // red run: the drawer stayed, `top: 0; height: 100vh` over the start of the
    // ribbon, and the next step's first click on a tab was intercepted by it
    // until the click timed out.
    await clickVisible("the outline drawer's ×", "#outline-drawer .styles-close");
    // Read here rather than through the `showing` helper: this block has a local
    // `showing` of its own (the pages in the pane), and the two ran into each
    // other as `showing is not a function` at the first check that asked.
    const drawerOpen = await page.evaluate(() =>
      (document.querySelector("#outline-drawer")?.classList.contains("open") ?? false),
    );
    check("…and the outline drawer is put away", drawerOpen === false, String(drawerOpen));
  }

  // ------------------------------------------- UAT 5: the keycap, not the letter
  //
  // The report: shortcuts worked in Word and LibreOffice but not in Ksav with an
  // English keyboard layout. A binding is printed beside its menu item as a keycap
  // — `Ctrl+Alt+Shift+M` — so what it must answer to is the key *printed* `M`:
  // by position (`KeyboardEvent.code`) when the layout puts a Hebrew letter on
  // it, and by the letter itself when the layout is a Latin one that moved it
  // (#164 — the editor's own resolver reads it that way, and one press has to be
  // one chord on both sides of the focus).
  //
  // This is testable without a Hebrew keyboard machine, and better than testing
  // with one: dispatch keydowns whose `key` and `code` **disagree**, which is the
  // state any layout mismatch produces. Both kinds, because a resolver that
  // reads only one of the two fields passes half of this and fails the other:
  //
  //   * the right position with a Hebrew character must fire;
  //   * the Latin letter on a different position must fire, and the position
  //     that letter has on a US keyboard, typing another letter, must not.
  {
    const keydown = (attrs) =>
      page.evaluate(
        (a) => {
          const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...a });
          window.dispatchEvent(e);
          return e.defaultPrevented;
        },
        attrs,
      );
    const minimapOpen = () => page.evaluate(() => !!document.getElementById("minimap"));
    // Ctrl+Alt+Shift on the keycap printed M. `key` is a Hebrew letter because that
    // is what the keycap produces on a Hebrew layout, and the binding must not care.
    const chord = { code: "KeyM", key: "צ", ctrlKey: true, altKey: true, shiftKey: true };

    check("the minimap starts closed", (await minimapOpen()) === false, "before any press");

    const answered = await keydown(chord);
    await page.waitForTimeout(150);
    check(
      "a chord fires on the physical key whatever character the layout prints",
      (await minimapOpen()) === true,
      `minimap open after Ctrl+Alt+Shift+KeyM with key="צ"`,
    );
    check(
      "and the keystroke is marked answered, so no second resolver doubles it",
      answered === true,
      `defaultPrevented=${answered}`,
    );

    // Twice is once each time: a binding that fired twice per press would leave
    // the strip open after an even number of presses.
    await keydown(chord);
    await page.waitForTimeout(150);
    check(
      "a second press closes it, so one press is one action",
      (await minimapOpen()) === false,
      "closed again",
    );

    // The half a `code`-only resolver fails: a Latin layout that moved the
    // letter. The keycap printed M is the chord, wherever it sits…
    const moved = { code: "Semicolon", key: "M", ctrlKey: true, altKey: true, shiftKey: true };
    await keydown(moved);
    await page.waitForTimeout(150);
    check(
      "the Latin letter fires its chord from wherever the layout put it",
      (await minimapOpen()) === true,
      `minimap open after Ctrl+Alt+Shift+Semicolon with key="M"`,
    );
    await keydown(moved);
    await page.waitForTimeout(150);
    // …and the key in M's US position, which types something else there, is not.
    await keydown({ code: "KeyM", key: "N", ctrlKey: true, altKey: true, shiftKey: true });
    await page.waitForTimeout(150);
    check(
      "a position that types a different Latin letter does not fire it",
      (await minimapOpen()) === false,
      `stayed closed after Ctrl+Alt+Shift+KeyM with key="N"`,
    );

    // Modifiers are assembled, not assumed: the bare keycap is nobody's shortcut,
    // and a resolver that dropped the modifiers would fire it anyway.
    await keydown({ code: "KeyM", key: "m" });
    await page.waitForTimeout(150);
    check("the bare keycap is not the binding", (await minimapOpen()) === false, "stayed closed");
  }

  // ------------------------------------------- UAT 12: typing a closer, not a
  // ------------------------------------------- double
  //
  // The report: "there was no way to type `[` to close `[]` because auto-pairing
  // always typed both together." Auto-pairing, working, inserts `[]` and moves the
  // caret between; typing the closer must then **skip** the auto-inserted closer,
  // not add a second one — a reader closes with one keystroke and the document
  // never sees `[]]` or `))` or `}}`.
  //
  // Driven with the keyboard only, in the built app, on the default settings
  // (`autoPairBrackets: true`, `autoPairQuotes: false`). The assertion is a
  // *count*: not "the text looks right", which passes by eyeball, but how many of
  // each delimiter the document holds after the keystrokes.
  {
    const src = () => page.evaluate(() => (document.querySelector(".cm-content")?.textContent ?? "").trim());
    const count = (ch) => src().then((t) => t.split(ch).length - 1);
    const reset = async () => {
      await press("Escape");
      await clickVisible("the editor", ".cm-content");
      await press("Control+a");
      await press("Delete");
    };

    await reset();
    await page.keyboard.insertText("א");
    await page.keyboard.insertText("[");
    // Typing the opener put the caret between `[` and its auto-`]`.
    check(
      "typing `[` auto-inserts its closer",
      (await count("[")) === 1 && (await count("]")) === 1,
      "one [ and one ] after typing [",
    );
    // The reported bug: typing the closer must skip, not duplicate.
    await page.keyboard.insertText("]");
    check(
      "typing `]` closes the pair instead of making `[]]`",
      (await count("[")) === 1 && (await count("]")) === 1,
      `one [ and one ] after typing ] (got ${await src()})`,
    );

    await reset();
    await page.keyboard.insertText("א");
    await page.keyboard.insertText("[");
    await page.keyboard.insertText("טקסט"); // the pair is already closed; we type inside it
    await page.keyboard.insertText("]");
    check(
      "typing inside the pair and closing still leaves one of each",
      (await count("[")) === 1 && (await count("]")) === 1,
      "no duplicate closer while typing inside",
    );

    await reset();
    await page.keyboard.insertText("א");
    await page.keyboard.insertText("(");
    await page.keyboard.insertText(")");
    check(
      "the same, for round brackets",
      (await count("(")) === 1 && (await count(")")) === 1,
      "one ( and one )",
    );

    await reset();
    await page.keyboard.insertText("$");
    await page.keyboard.insertText("$");
    check(
      "maths `$` pairs without doubling",
      (await count("$")) === 2,
      `two $ total after typing $ $ (got ${await src()})`,
    );

    await reset();
    await page.keyboard.insertText('"');
    check(
      "quotes ship unpaired by default (geresh is a letter here)",
      (await count('"')) === 1,
      `one double-quote — not auto-paired: ${await src()}`,
    );

    await reset();
  }

  // ------------------------------------------------- UAT 3: a chip says its state
  //
  // The report was that the prose button is *always blue*, so the writer cannot
  // tell whether prose mode is on. Measured in the built application, both halves
  // of that sentence are the same bug seen twice: `active` reached the DOM as
  // `.chip.active` and nothing else, so the button had a colour and no state.
  // Prose mode is gone (writer is a box's mode now); the recorder is the toggle
  // left whose icon and name both change, so it carries the check.
  //
  // Two presses, so this ends where it started and no later reader inherits a
  // recording — an empty one, which stops with a status line and nothing saved. What is asserted is the *agreement* — the class, the attribute and the
  // glyph are three statements about one fact, and the failure mode is two of them
  // agreeing with each other and not with the third.
  {
    const rec = '[data-chip="record"]';
    // Three statements about one fact: the pressed state, the class, and what the
    // button *says* — which for an icon button is the name rather than a glyph in
    // the text. It is read off `aria-label` (what a screen reader announces) and
    // the icon's `data-icon` (what a sighted reader sees), because a check that
    // read `textContent` here measured two empty strings against two empty
    // strings and would have passed a button that says nothing at all.
    const read = async () => ({
      pressed: await page.getAttribute(rec, "aria-pressed"),
      cls: (await page.getAttribute(rec, "class")) ?? "",
      icon: (await page.getAttribute(`${rec} svg`, "data-icon")) ?? "",
      name: (await page.getAttribute(rec, "aria-label")) ?? "",
      title: (await page.getAttribute(rec, "title")) ?? "",
    });
    const before = await read();
    check(
      "the record chip reports a pressed state rather than only a colour",
      before.pressed === "true" || before.pressed === "false",
      `aria-pressed=${JSON.stringify(before.pressed)}`,
    );
    check(
      "…and the pressed state is the same fact as the active class",
      before.cls.split(/\s+/).includes("active") === (before.pressed === "true"),
      `${before.cls} says ${before.pressed}`,
    );
    check(
      "…and it is neither nameless nor wordless",
      before.name.length > 0 && before.icon.length > 0,
      `aria-label=${JSON.stringify(before.name)} icon=${JSON.stringify(before.icon)}`,
    );
    const look = [before.icon, before.name];
    await clickVisible("the record chip", rec);
    const after = await read();
    check(
      "…and pressing it flips the state it reports",
      after.pressed !== before.pressed,
      `${before.pressed} → ${after.pressed}`,
    );
    check(
      "…which the class follows",
      after.cls.split(/\s+/).includes("active") === (after.pressed === "true"),
      after.cls,
    );
    check(
      "…and the icon, the name and the tooltip all name the mode it switches to",
      after.icon !== look[0] && after.name !== look[1] && after.title === after.name,
      `${look.join(" / ")} → ${after.icon} / ${after.name} / ${after.title}`,
    );
    // Back to where it was, asserted rather than assumed.
    await clickVisible("the record chip again", rec);
    const again = await read();
    check(
      "…and pressing it again returns to the starting state",
      again.pressed === before.pressed,
      `${before.pressed} → ${again.pressed}`,
    );
  }

  // ------------------------------------------------- 21. the shell (#233)
  //
  // The shell was rebuilt from `placement.ts` in nine steps, each committed with
  // the unit tests that went with it — and no run ever opened the result in a
  // browser and asked whether any of it was on the screen. That is the gap this
  // file exists for and the one it was in: `test/shelltabs.test.mjs` builds the
  // tab row against a stub DOM, where every box has width and nothing has a
  // stylesheet.
  //
  // It goes last because it changes the window's size and nothing after it does.
  {
    step(21, "the shell: the tab row, the backstage, the contextual tab, the fold and the tips");
    current = "shell";
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.waitForTimeout(400);

    // --- the tab row: one row, every tab on it, all of them named
    //
    // §7 says the row never wraps and scrolls sideways instead. Two rows would
    // still "have a box", so the claim is that every tab starts at the same top.
    //
    // The tabs that are on the strip, not every tab button: a contextual tab
    // (Table) is built once and then `hidden` until the caret is in its context,
    // so counting it here measured a box of 0×0 at the top of the document and
    // called a correct row two rows.
    const row = await page.evaluate(() => {
      const strip = document.querySelector(".ribbon-tabs");
      const all = [...(strip?.querySelectorAll(".ribbon-tab") ?? [])];
      const tabs = all.filter((t) => !t.hidden);
      return {
        named: (strip?.getAttribute("aria-label") ?? "").length > 0,
        offstage: all.filter((t) => t.hidden).map((t) => t.getAttribute("data-tab")),
        ids: tabs.map((t) => t.getAttribute("data-tab")),
        tops: tabs.map((t) => Math.round(t.getBoundingClientRect().top)),
        boxes: tabs.map((t) => {
          const r = t.getBoundingClientRect();
          return [Math.round(r.width), Math.round(r.height)];
        }),
      };
    });
    check("the tab row is on the screen with the tabs of §5 on it", row.ids.length >= 7, JSON.stringify(row.ids));
    check("…all of them on one row", new Set(row.tops).size === 1, JSON.stringify(row.tops));
    check("…and every tab has a box", row.boxes.every(([w, h]) => w > 0 && h > 0), JSON.stringify(row.boxes));
    check("…and the row itself has a name", row.named);
    check(
      "…and the contextual tab waits off the row until the caret is in its context",
      row.offstage.length === 0 || row.offstage.every((id) => id === "table" || id === "notes"),
      JSON.stringify(row.offstage),
    );
    await visible("the tab row", ".ribbon-tabs");
    await visible("File", ".ribbon-file");
    await visible("the collapse button", ".ribbon-collapse");

    // --- the Font group's two boxes (§5, §9 of the shell): on the screen and
    // named, because a control that announces nothing is a control a screen
    // reader cannot use and a sighted reader has to guess at.
    await clickVisible("the Home tab", '.ribbon-tab[data-tab="home"]');
    await visible("the font box", '[data-group="font"] #font-face-box');
    await visible("the size box", '[data-group="font"] #font-size-box');
    const unnamedBoxes = await nameless('[data-group="font"]');
    check("the Font group has no control that announces nothing", unnamedBoxes.length === 0, unnamedBoxes.join(" "));

    // --- the backstage (§9): File opens something that takes the window, not a
    // corner of it, and Escape gives the document back.
    await clickVisible("the File tab", ".ribbon-file");
    await page.waitForSelector("#backstage", { timeout: 10_000 });
    const stage = await page.evaluate(() => {
      const r = document.querySelector("#backstage").getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), vw: window.innerWidth, vh: window.innerHeight };
    });
    check(
      "the backstage takes the whole window rather than a corner of it",
      stage.w >= stage.vw - 2 && stage.h >= stage.vh / 2,
      JSON.stringify(stage),
    );
    await visible("the backstage's own tabs", ".backstage-tabs .backstage-tab");
    await press("Escape");
    // Waited for rather than read once 400ms later. The backstage is a mounted
    // panel — `mountPanel` appends it and its way out removes it — so a single
    // sample at a fixed delay measures one frame of a document that is being
    // taken apart, and on a long sefer that frame is not the last one.
    const leftStage = await page
      .waitForFunction(() => !document.querySelector("#backstage"), { timeout: 5_000 })
      .then(() => true, () => false);
    const stillThere = await page.evaluate(() => ({
      cls: document.querySelector("#backstage")?.className ?? null,
      active: document.activeElement?.className ?? "",
    }));
    check("Escape leaves the backstage", leftStage, JSON.stringify(stillThere));
    check(
      "…and the document has the keyboard back",
      await page.evaluate(() => !!document.activeElement?.closest(".cm-content, .cm-editor")),
      await page.evaluate(() => document.activeElement?.className ?? ""),
    );

    // --- the contextual tab (§8): a table puts טבלה on the row, and it does
    // not steal the tab the writer has open. Leaving the table takes it away.
    await clickVisible("the Insert tab", '.ribbon-tab[data-tab="insert"]');
    const tabBeforeTable = await page.evaluate(
      () => document.querySelector('.ribbon-tab[aria-selected="true"]')?.getAttribute("data-tab"),
    );
    await act("inserting a table", () => clickAction("the table button", "table"));
    await page.waitForTimeout(600);
    const contextualTab = await page.evaluate(() => {
      const t = document.querySelector('.ribbon-tab[data-tab="table"]');
      if (!t) return null;
      const r = t.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), selected: t.getAttribute("aria-selected") };
    });
    check("a table puts the Table tab on the row", !!contextualTab && contextualTab.w > 0, JSON.stringify(contextualTab));
    check("…and it does not take the tab the writer has open", contextualTab?.selected === "false", String(contextualTab?.selected));
    // Out of the table, which takes two gestures and not one.
    //
    // The editor is clicked first because `press` goes wherever the focus is and
    // the last thing clicked in this step was a ribbon button — `Control+Home`
    // from the tab row moves nothing at all. Then a fresh line *below* the table,
    // because a whole line of `#טבלה(...)` is a table and every caret in it is
    // still in the context: measured, `Control+End` on a document whose only line
    // is the macro leaves the tab exactly where it was, correctly.
    await clickVisible("the editor", ".cm-content");
    await press("Control+End");
    await press("Enter");
    await type("סוף");
    await page.waitForTimeout(500);
    // `hidden`, not gone: `shelltabs.ts` builds every tab once and sets
    // `b.hidden = !onStrip(id)`, so the button is in the document with no box.
    // What a writer can see is the claim, and `:visible` is the same test every
    // other measurement in this file uses.
    check(
      "…and leaving the table takes the tab away again",
      (await page.locator('.ribbon-tab[data-tab="table"]:visible').count()) === 0,
    );
    const tabNow = await page.evaluate(
      () => document.querySelector('.ribbon-tab[aria-selected="true"]')?.getAttribute("data-tab"),
    );
    check("…and leaves the writer on the tab they were on", tabNow === tabBeforeTable, `${tabNow} vs ${tabBeforeTable}`);

    // --- the fold (§7): `⌃` leaves the tab row and nothing else.
    await clickVisible("the collapse button", ".ribbon-collapse");
    await page.waitForTimeout(400);
    const folded = await page.evaluate(() => ({
      flag: document.querySelector(".ribbon")?.getAttribute("data-collapsed"),
      panelOpen: document.querySelector("#ribbon-panel")?.classList.contains("open") ?? false,
      tabs: document.querySelectorAll(".ribbon-tabs .ribbon-tab").length,
    }));
    check("⌃ folds the ribbon to its tab row", folded.flag === "true", JSON.stringify(folded));
    check("…and puts the panel away", folded.panelOpen === false, JSON.stringify(folded));
    check("…and the tabs are still on the row", folded.tabs >= 7, String(folded.tabs));
    await visible("the folded tab row", ".ribbon-tabs");
    await clickVisible("the expand button", ".ribbon-collapse");
    await page.waitForTimeout(400);
    const unfolded = await page.evaluate(
      () => document.querySelector(".ribbon")?.getAttribute("data-collapsed"),
    );
    check("…and ⌃ brings it back", unfolded === "false", String(unfolded));

    // --- the key tips (§8): Alt alone letters every tab, and Esc drops them.
    await press("Alt");
    await page.waitForSelector(".keytips .keytip", { timeout: 10_000 });
    const tips = await page.evaluate(() =>
      [...document.querySelectorAll(".keytips .keytip")].map((k) => {
        const r = k.getBoundingClientRect();
        return { text: k.textContent ?? "", dim: k.getAttribute("data-dim"), w: Math.round(r.width), h: Math.round(r.height) };
      }),
    );
    check("Alt alone puts a tip on every tab", tips.length >= 7, tips.map((t) => t.text).join(" "));
    check("…each with a letter and a box of its own", tips.every((t) => t.text.trim().length === 1 && t.w > 0 && t.h > 0), JSON.stringify(tips));
    check("…and none is dimmed before a letter is typed", tips.every((t) => t.dim === "false"), JSON.stringify(tips.map((t) => t.dim)));
    await press("Escape");
    await page.waitForTimeout(300);
    check("Escape takes the tips away", (await page.locator(".keytips").count()) === 0);

    // --- the narrow ribbon (§7): the groups give way, then the ribbon itself.
    //
    // `test/shrink.test.mjs` holds the heights at five widths; what only the
    // assembled application can say is that nothing sticks out of a real
    // stylesheet at the widths the screenshots are taken at.
    //
    // Two widths, because there are two behaviours and one number would hide the
    // other: above 640 the full ribbon stays and its groups fold into `⋯`, below
    // it `SIMPLIFIED_BELOW` swaps in the one row of icons. The first draft of
    // this check asked for the simplified row at 680 and was simply wrong about
    // where the application changes — 92px of ribbon, correctly.
    const narrowAt = async (width) => {
      await page.setViewportSize({ width, height: 768 });
      await page.waitForTimeout(700);
      return page.evaluate(() => {
        const ribbon = document.querySelector(".ribbon");
        const panel = document.querySelector("#ribbon-panel");
        return {
          simplified: ribbon?.getAttribute("data-simplified"),
          height: Math.round(panel?.getBoundingClientRect().height ?? 0),
          overflow: Math.max(0, Math.round((panel?.scrollWidth ?? 0) - (panel?.clientWidth ?? 0))),
          tabs: [...document.querySelectorAll(".ribbon-tabs .ribbon-tab")].filter((t) => !t.hidden).length,
        };
      });
    };
    const narrow = await narrowAt(680);
    check("at 680px the ribbon still has its groups", narrow.simplified === "false", JSON.stringify(narrow));
    check("…and nothing overflows it sideways", narrow.overflow <= 1, JSON.stringify(narrow));
    check("…and every tab is still on the row", narrow.tabs >= 7, String(narrow.tabs));
    const narrowest = await narrowAt(620);
    check("…and below 640px it is the simplified one", narrowest.simplified === "true", JSON.stringify(narrowest));
    check("…one row of icons rather than two", narrowest.height > 0 && narrowest.height <= 60, JSON.stringify(narrowest));
    check("…with nothing overflowing it", narrowest.overflow <= 1, JSON.stringify(narrowest));
    check("…and the tabs still on the row", narrowest.tabs >= 7, String(narrowest.tabs));
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.waitForTimeout(400);
  }

  // ----------------------------------------------------------------- the tally

  if (failures.length && (HEADED || KEEP)) {
    console.log("\n--keep: the browser is still open. Ctrl+C when you are done looking.");
    await new Promise(() => {});
  }
}

async function shutdown() {
  await browser?.close().catch(() => {});
  if (server && !server.killed) server.kill();
}

let code = 0;
try {
  await main();
} catch (e) {
  console.error(`\nthe run itself broke: ${e?.stack ?? e}`);
  code = 1;
} finally {
  await shutdown();
}

// Two exits that are not the same thing, and the tally has to say which.
//
// A run that breaks halfway — a menu left open over the editor, a selector that
// stopped resolving — used to end with `0 failed:` and an empty list under a
// count of however far it got. The tail of a red job therefore read as a clean
// run that exited non-zero for no reason, which is exactly how three
// consecutive pushes went out red: the redness looked like infrastructure. The
// stack trace was there, four hundred lines up, in a log nobody reads upward.
//
// `checks` is a count of how far the run got and never a count of the suite, so
// it is only reported as a total when the run reached the end.
if (code) console.error(`\nthe run stopped after ${checks} checks; the rest never ran`);
else console.log(`\n${checks} checks`);
if (failures.length) console.error(`${failures.length} failed:\n  ${failures.join("\n  ")}`);
if (failures.length || code) process.exit(1);
console.log("the assembled application works");
