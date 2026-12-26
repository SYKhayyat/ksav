// A window whose only box is a preview, reloaded (#385).
//
// # What this file is for
//
// A writer who leaves the box in preview and reloads gets that window back — the
// arrangement is a saved preference (`ksav.settings.panes`) and it is restored on
// purpose. What came back was a window with **no toolbar at all**: seven ribbon
// groups standing in a normal window, zero in this one, and a status line reading
// *"the operation failed"*.
//
// One throw, four symptoms. `render()` recorded the document's editor state at
// `layout.ts`, and a preview-only window has no editor to ask — `runtime.view` is
// undefined — so `render` threw **inside `boot()`**, and everything after it never
// ran: the settings banner, the engine badge, the registry fetch that builds the
// ribbon, the first compile. The interface also stayed Hebrew, because `setLang`
// is called before that point only from the chip: the stored choice is applied in
// `boot`, before the throw, and `applyUiDir` reads what `setLang` set — so
// `lang="he"` with `"lang":"en"` in storage looked like a second bug and was the
// same one, one line further on.
//
// # What is asserted
//
// The window is *the window a writer is in*: it has its ribbon, its first compile
// answers, nothing throws, and the language is the one that was stored. Then the
// same measurements on a window with a source box, so a fence that started
// passing because **everything** had broken — no box at all, no compile, no
// notice — would not be green for the wrong reason.
//
// The one number that is deliberately *not* asserted is a preview box count: what
// a preview draws is `preview.ts`'s business and #381/#382/#383 measure it. What
// this file holds is that a window with no writer box is still a working window.
//
// # mutants: the check goes red when —
//
//   - `src/layout.ts` asks the view for a state a preview-only window does not
//     have (`state: runtime.view!.state`). Verified 2026-12-13: the reload comes
//     back with `groups: 0` and no compile. This one is executable —
//     `node test/mutants.mjs previewboot`, which needs `KSAV_CHROMIUM` and
//     rebuilds the bundle because this fence measures the built application
//     (#371).
//
// # Skips
//
// No `dist/`, no Chromium, no wasm engine in the bundle → the ribbon cannot exist
// here for a reason that is not the application's, so the file says which and
// returns (`pageserve.mjs` carries the same three).

import { check, ok, summary } from "./harness.mjs";
import { DIST, assertFreshBuild, browser, engineInBundle, openApp } from "./pageserve.mjs";
import { ROOT } from "./docfacts.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** One box, in preview. What a writer comes back to after leaving it that way. */
const PREVIEW_ONLY = {
  kind: "leaf",
  id: "p1",
  view: { scope: { part: "body" }, mode: "preview" },
  link: { leader: null, mode: "unlinked" },
  scrollTop: 0,
};

/** The same window, one mode away: the baseline the counts are read against. */
const SOURCE_ONLY = {
  ...PREVIEW_ONLY,
  view: { scope: { part: "body" }, mode: "source" },
};

/** What a window shows, in the terms the three claims are made in. */
const read = (page) =>
  page.evaluate(() => {
    const status = document.getElementById("status");
    return {
      groups: document.querySelectorAll("header .tb-group").length,
      buttons: document.querySelectorAll("header button").length,
      notice: document.querySelector(".chrome-notice")?.textContent?.trim() ?? null,
      badge: document.getElementById("engine-badge")?.textContent?.trim() ?? "",
      lang: document.documentElement.lang,
      dir: document.documentElement.dir,
      status: status?.textContent?.trim() ?? "",
      // The status line says `✗ …` on a failure and `✓ …` on a page count; the
      // class is the machine-readable half of the same fact.
      statusKind: status?.className ?? "",
      // Every text surface the window holds. A preview box holds none, which is
      // the whole reason the boot below it used to throw.
      text: document.querySelectorAll(".cm-content").length,
    };
  });

/** Open a window, wait for its ribbon, reload it, and read what came back. */
async function reloadInto(app, { lang }) {
  const { page } = app;
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // **A condition, not a stopwatch.** The ribbon is built from the registries,
  // which arrive after the backend — and a fixed wait was enough on an idle
  // machine and not enough under the suite (#235's lesson, learned in
  // `browserlang.test.mjs`).
  // `.catch` on both waits: a ribbon that never arrives must reach the assertion
  // as `groups: 0`, which says what is wrong. Left to throw, it reaches it as a
  // twenty-second timeout that names the wait and not the window.
  const ribbon = () =>
    page
      .waitForFunction(() => document.querySelectorAll("header .tb-group").length > 0, undefined, { timeout: 20_000 })
      .catch(() => {});
  await ribbon();
  const before = await read(page);
  await page.reload({ waitUntil: "networkidle" });
  await ribbon();
  // **The compile's verdict, as a condition.** Read once at a fixed moment, the
  // status line is whatever the last tick wrote — under the full suite the first
  // compile was still `rendering` here and the assertion named the product for a
  // race. Wait for a verdict (`✓` or `✗`) and let a window that never reaches one
  // fail the ribbon wait above, which names the window rather than the compile.
  await page
    .waitForFunction(() => /^[✓✗]/u.test(document.getElementById("status")?.textContent?.trim() ?? ""), undefined, {
      timeout: 20_000,
    })
    .catch(() => {});
  const after = await read(page);
  return { before, after, errors, lang };
}

export async function run() {
  if (!existsSync(join(DIST, "index.html"))) {
    console.log("SKIPPED previewboot: no dist/ — run `npm run build` first");
    // A skip is not a pass: say what was absent, and check that is what it is.
    ok("previewboot: no dist/ — the built application this file measures is absent", !existsSync(join(DIST, "index.html")));
    return;
  }
  if (!assertFreshBuild()) return;
  // The wire bundle has no ribbon to check, and its skip says the browser engine
  // job checks it instead. That much it can assert, so the skip is not silent.
  if (!engineInBundle()) {
    const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    console.log("SKIPPED previewboot (browser): this bundle keeps the engine at the other end of a wire, so there is no ribbon");
    // #497 split the browser gate into one leg per check id, so there is no
    // `gate.mjs browser --require` line any more: the legs name their checks in
    // the matrix's `checks:` rows. This file runs with the whole suite, so the
    // leg that gives it a ribbon is the one whose row names `browser-suite`.
    const legs = ci
      .split(/\r?\n/u)
      .flatMap((line) => {
        const m = /^\s+checks:\s*(.+?)\s*$/u.exec(line);
        return m ? m[1].split(/\s+/u).filter(Boolean) : [];
      });
    ok(
      "previewboot: a CI job runs the browser group, where this file has a ribbon",
      legs.includes("browser-suite"),
      legs.join(" ") || "(no browser checks named in ci.yml)",
    );
    return;
  }
  const { b, why } = await browser();
  if (!b) {
    console.log(`SKIPPED previewboot: ${why}`);
    ok("previewboot: no browser — the skip names what was absent", /chrom|browser|playwright/iu.test(why), why);
    return;
  }
  const ran = [];
  try {
    for (const [name, panes] of [
      ["preview", PREVIEW_ONLY],
      ["source", SOURCE_ONLY],
    ]) {
      // `ribbon: true`: the wire bundle has no commands and so no ribbon, and
      // `base` is "/" in every bundle, so it could not say which one this is.
      const app = await openApp({ panes, settings: { lang: "en" }, wait: 0, ribbon: true });
      if (app.skip) {
        console.log(`SKIPPED previewboot: ${app.skip}`);
        ok("previewboot: the window this file drives needs a built application and a browser — the skip names what was absent", /no dist\/|chrom|browser/iu.test(app.skip), app.skip);
        return;
      }
      try {
        ran.push(await reloadInto(app, { lang: "en" }));
      } finally {
        await app.close();
      }
    }
    const [preview, source] = ran;

    // 1. The ribbon. This is the symptom the issue was filed with: seven groups
    //    before the reload, none after it.
    check("previewboot: a preview window's ribbon survives a reload", preview.after.groups, preview.before.groups);
    ok("previewboot: the ribbon is not empty", preview.after.groups > 0, `groups=${preview.after.groups}`);
    // 2. The first compile answers. A boot that throws never reaches it, and the
    //    status line is where that showed.
    check("previewboot: the first compile answers in a preview window", /^✓/u.test(preview.after.status), true);
    // 3. Nothing throws on the way.
    check("previewboot: a preview window reloads without a thrown error", preview.errors, []);
    // 4. The stored interface language is the one on the page. This is the
    //    symptom that read as a second bug: `lang="he"` over `"lang":"en"` in
    //    storage.
    check("previewboot: the stored language reaches a preview window", [preview.after.lang, preview.after.dir], ["en", "ltr"]);
    // 5. And the baseline, so green cannot mean "everything is empty".
    check("previewboot: a source window's ribbon survives a reload", source.after.groups, source.before.groups);
    check("previewboot: a source window still holds its editor", source.after.text > 0, true);
    ok("previewboot: the preview window has no editor to ask about", preview.after.text === 0, `text=${preview.after.text}`);
    check("previewboot: a source window reloads without a thrown error", source.errors, []);
  } finally {
    await b.close();
  }
}

// Run directly (`node test/previewboot.test.mjs`), and not when the suite imports
// this module and calls `run()` itself: `summary` counts the whole process, so
// calling it from inside a suite run reports the suite's tally as this file's.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await run();
  process.exitCode = summary("previewboot") ? 1 : 0;
}
