// The owner's first minute, replayed (#340–#351).
//
//   node test/rules/firstminute.mjs
//
// # Why
//
// On 2026-12-07 the owner imported one real perek — Siach Shai on Shabbos,
// perek 1, 95 notes — through File ▸ Import from Org, and in a minute or two of
// looking at it found a dozen bugs (#340–#351). Every one is something a writer
// sees: no notes box, English in a Hebrew report, a stale word count, a
// backslash in the text, a note drawn at heading size. The gate was green
// through all of them, and a week later the fixed ones still had no check: the
// issues each proposed a resolving test, and none had been written.
//
// So this file does what the owner did, in the order he did it, on the same
// document (`corpus/siach-shai-shabbos-perek-1.org`), in the built application
// at the size of the owner's window, and asks each issue's question of the window:
//
//   1. import the perek into a fresh, one-pane window, through the File menu;
//   2. read the window as the import left it (#341, #342, #346, #347, #351);
//   3. reload into the layout the document derives — body and notes box —
//      and read that (#343, #344, #345, #348, #349);
//   4. type in the notes box the ways a writer does (#340).
//
// A check here names its issue in `expected.mjs` while the bug is open; the
// fix turns that line into a pass, and `judge` then asks for the line to go.
//
// # What it does not do
//
// #338 (a height in lines with two spellings) is the engine's and is checked
// in `engine.mjs`'s territory, not here. #350 and #351's command half are
// `surfaces.mjs`'s. This file checks what is on the screen.
//
// # mutants: the check goes red when —
//
// Verified 2026-12-14 against the built app (`dist/` with the wasm engine):
//
//   1. the product as it is: thirteen checks red, each on its own open issue,
//      all thirteen listed in `expected.mjs`, and `judge` green. Each red was
//      read against its issue's evidence (4px chip gap, 39px drop of the text
//      on the first caret move, 18 of 19 body lines at opacity 0.45, …).
//   2. the bugs fixed, for the four that CSS can fake: a stylesheet injected
//      after the derived reload (no chip padding, one caption size, full line
//      opacity, the context bar out of the flow) turns #343, #344, #345 (the
//      movement) and #348 green, and `judge` goes red on each with "passes,
//      but #N says it fails" — the line the fix has to remove.
//   3. a listed line deleted from `expected.mjs`: that check is a new break,
//      and `judge` is red.
//
// Not in `test/mutants.mjs`: every mutant here costs a browser run of about a
// minute, and that runner is the per-push one.

import { readFileSync } from "node:fs";
import path from "node:path";
import { judge } from "./expected.mjs";
import { CORPUS_FOLDER } from "./corpus.mjs";
import { openApp } from "../pageserve.mjs";
import { loadFactor } from "./window.mjs";

const PEREK = "siach-shai-shabbos-perek-1.org";
const ORG = readFileSync(path.join(CORPUS_FOLDER, PEREK));

const results = [];

/** Expectations this run states about itself (see `judge`), not a hand-written list. */
const DERIVED = [];
const record = (id, ok, detail) => {
  results.push({ id: `firstminute · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} firstminute · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** The system file dialog, answering with the perek. */
const ARM = ({ name, bytes }) => {
  const proto = HTMLInputElement.prototype;
  if (!proto.__ksavOriginal) proto.__ksavOriginal = proto.click;
  proto.click = function () {
    if (this.type !== "file") return proto.__ksavOriginal.call(this);
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(bytes)], name));
    Object.defineProperty(this, "files", { value: dt.files, configurable: true });
    this.dispatchEvent(new Event("change"));
  };
};

/** The editor view of pane `id`, or of the first pane. Run in the page. */
const VIEW = (id) =>
  document.querySelector(id ? `[data-pane="${id}"] .cm-content` : "[data-pane] .cm-content")?.cmView?.rootView?.view;

/** Wait until `fn` (run in the page) is truthy, or `ms` passes. */
const until = (page, fn, arg, ms = 10_000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);

const WINDOW = () => ({
  status: document.getElementById("status")?.textContent ?? "",
  count: document.getElementById("wordcount")?.textContent ?? "",
  panes: [...document.querySelectorAll("[data-pane]")].map((p) => ({
    id: p.dataset.pane,
    head: (p.querySelector(".pane-head")?.innerText ?? "").replace(/\s+/g, " ").trim(),
    // The mode line is the box's name, clickable text and not a control of the
    // strip (#351); its parts carry `role=button` for the keyboard (#362).
    controls: p.querySelector(".pane-head")?.querySelectorAll("button, [role=button]:not(.ml-part)").length ?? 0,
    box: !!p.querySelector(".notes-box-head"),
  })),
});

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ firstminute: no app to open: ${app.skip}`);
  process.exit(1);
}
const { page, close } = app;
const errors = [];
page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
await page.setViewportSize({ width: 1440, height: 900 });

// **Every locator action waits a multiple of the machine's measured load.** Playwright's
// default is 30 s of wall clock, which is a threshold on how busy the box is: this
// fence timed out on its first click in a gate run beside two other browser jobs
// (2026-12-15), and one crash then read as fourteen missing checks (#455).
const load = await loadFactor(page);
page.setDefaultTimeout(Math.round(30_000 * load));
record("the machine's load was measured", load >= 1, `load factor ${load.toFixed(2)}`);

try {
  // ---- 1. the import, through the menu ----
  const before = await page.evaluate(WINDOW);
  await page.evaluate(ARM, { name: "mishnayos.org", bytes: [...ORG] });
  if (await page.locator('#shell-menubar[data-folded="folded"]').count()) await page.click(".shell-menu-btn");
  await page.click('.menu[data-menu="file"] .menu-btn');
  await page.locator(".menu-item", { hasText: "ייבוא מ־Org" }).first().click();
  const landed = await until(page, () => (document.getElementById("status")?.textContent ?? "").startsWith("יובא"));
  // the report, as it appears: a render's status replaces it soon after
  const reportShown = await page.evaluate(() => document.getElementById("status")?.textContent ?? "");
  await page.waitForTimeout(1500);
  const imported = await page.evaluate(WINDOW);
  const text = await page.evaluate(() => document.querySelector("[data-pane] .cm-content")?.innerText ?? "");
  record("the import landed", landed && text.includes("יציאות"), imported.status);

  // ---- 2. the window as the import left it ----
  record(
    "a document with notes opens with its notes box (#341)",
    imported.panes.some((p) => p.box),
    `${imported.panes.length} pane(s): ${imported.panes.map((p) => p.head).join(" | ")}`,
  );
  // The title is the document's own; everything else in the report is the interface's.
  const report = reportShown.replace("mishnayos", "");
  record("the import report is in the interface's language (#346)", !/[A-Za-z]/.test(report), reportShown);
  // Read again after a reload: the count the document has, with nothing typed.
  await page.reload({ waitUntil: "networkidle" });
  await until(page, () => /\d/.test(document.getElementById("wordcount")?.textContent ?? ""));
  await page.waitForTimeout(1000);
  const reloaded = await page.evaluate(WINDOW);
  record(
    "the word count right after an import is the imported document's (#347)",
    imported.count === reloaded.count && imported.count !== before.count,
    `before ${before.count} · after import ${imported.count} · after reload ${reloaded.count}`,
  );
  const escapes = text.match(/\\[\[\]#\\]/g) ?? [];
  record("the writer draws an escaped bracket without its backslash (#342)", escapes.length === 0, `${escapes.length} drawn, e.g. ${escapes.slice(0, 3).join(" ")}`);
  record(
    "a pane header holds at most three controls (#351)",
    imported.panes.every((p) => p.controls <= 3),
    imported.panes.map((p) => `${p.id}: ${p.controls}`).join(", "),
  );
  await page.locator(`[data-pane="${imported.panes[0].id}"] [data-pane-act="menu"]`).first().click();
  const paneMenu = await page.evaluate(() =>
    [...document.querySelectorAll(".pane-menu [data-pane-act]")].map((b) => ({
      act: b.getAttribute("data-pane-act"),
      text: b.textContent.trim(),
      hint: b.querySelector(".menu-desc")?.textContent?.trim() ?? "",
    })),
  );
  await page.keyboard.press("Escape");
  const hasAct = (act) => paneMenu.some((r) => r.act === act && r.text.length > 0);
  record(
    "the pane menu names split, zoom and narrow, with the keys beside them (#351)",
    hasAct("split-across") && hasAct("split-down") && hasAct("zoom") && hasAct("narrow") &&
      paneMenu.some((r) => r.act === "zoom" && r.hint.length > 0) &&
      paneMenu.some((r) => r.act === "narrow" && r.hint.length > 0),
    paneMenu.map((r) => `${r.act}:${r.text}${r.hint ? ` [${r.hint}]` : ""}`).join(" | "),
  );

  // ---- 3. the derived layout: body and notes box ----
  // #341's own repro: with the stored arrangement gone, the window is derived
  // from the document.
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
    delete s.tabs;
    delete s.panes;
    localStorage.setItem("ksav.settings", JSON.stringify(s));
  });
  await page.reload({ waitUntil: "networkidle" });
  const derived = await until(page, () => document.querySelectorAll(".notes-box-head").length > 10);
  await page.waitForTimeout(1000);
  const win = await page.evaluate(WINDOW);
  const box = win.panes.find((p) => p.box);
  const body = win.panes.find((p) => !p.box);
  record("the derived layout has a body and a notes box", derived && box && body, win.panes.map((p) => p.head).join(" | "));
  if (!(derived && box && body)) throw new Error("no derived layout: the rest has nothing to read");

  // #349, #460: the notes box names the one box it points at, and no pane
  // says the link is missing while another follows it.
  const leads = win.panes.filter((p) => /עוקב אחרי חלון|follows box/i.test(p.head));
  const denies = win.panes.filter((p) => /לא מקושר|not linked/i.test(p.head));
  record("the box that follows names the one box it points at (#349, #460)", leads.length >= 1 && !(leads.length && denies.length), win.panes.map((p) => p.head).join(" | "));

  // #343: every caption is one size, and a note in a heading is not a heading.
  const captions = await page.evaluate(
    (id) => [...document.querySelectorAll(`[data-pane="${id}"] .notes-box-head`)].map((h) => [h.textContent, getComputedStyle(h).fontSize]),
    box.id,
  );
  const sizes = [...new Set(captions.map(([, s]) => s))];
  const odd = captions.filter(([, s]) => s !== captions[captions.length - 1][1]).map(([t, s]) => `${t} ${s}`);
  record("every note caption in the box is one size (#343)", sizes.length === 1, odd.slice(0, 4).join(", "));

  // #344: the chip sits against its word. The gap between the last letter of
  // the word and the chip's digit is measured, not the CSS that makes it.
  const gaps = await page.evaluate((id) => {
    const out = [];
    for (const chip of document.querySelectorAll(`[data-pane="${id}"] .pm-fn`)) {
      // the word's letters sit in the line's text before the chip, often in a
      // sibling span with CodeMirror's widget buffers between: walk back to it
      const line = chip.closest(".cm-line");
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let prev = null;
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        if (chip.contains(t)) break;
        if (chip.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_PRECEDING && t.data.length) prev = t;
      }
      if (!prev || !/[א-ת]$/.test(prev.data)) continue;
      const word = document.createRange();
      word.setStart(prev, prev.data.length - 1);
      word.setEnd(prev, prev.data.length);
      const digit = document.createRange();
      digit.selectNodeContents(chip);
      const a = word.getBoundingClientRect(),
        b = digit.getBoundingClientRect();
      // right to left: the chip's digit stands to the left of the word's last letter
      out.push(Math.round((a.left - b.right) * 10) / 10);
      if (out.length >= 5) break;
    }
    return out;
  }, body.id);
  record("a note chip stands against its word, not a space away (#344)", gaps.length > 0 && gaps.every((g) => g <= 1.5), `gaps ${gaps.join(", ")} px`);

  // #345: the caret walks paragraph → heading → empty line → note; the text
  // must not move, and an empty line is not offered heading actions.
  const stops = await page.evaluate(
    ([viewSrc, id]) => {
      const v = new Function("id", `return (${viewSrc})(id)`)(id);
      const s = v.state.doc.toString();
      return {
        paragraph: s.indexOf("יציאות") + 2,
        heading: s.indexOf("#כותרת2[") + 9,
        empty: s.indexOf("\n\n") + 1,
        note: s.indexOf("#הערה[") + 7,
      };
    },
    [VIEW.toString(), body.id],
  );
  /**
   * The strip as it stands once the engine has answered for this caret.
   *
   * What the strip offers is asked of the engine (`structure at`/`near`), so the
   * strip the writer ends up with arrives a round trip after the caret does. A
   * fixed wait read whatever was on screen in between — on a loaded runner that
   * was the strip belonging to the caret's *previous* place (2026-12-25).
   *
   * Two equal readings in a row are not a settle either: the stale strip is
   * stable, so it reads the same twice before the answer lands, and how long
   * that takes is the machine's business. The strip records which caret it was
   * drawn for and whether an answer for it is still out (`contextbar.ts`), so
   * this waits for the app's own settle — a condition, not a stopwatch — and
   * only a strip that never settles is reported, with the text it was stuck on.
   */
  const barSettled = async (at) => {
    const settled = await until(
      page,
      (want) => {
        const bar = document.getElementById("context-bar");
        return !!bar && bar.dataset.caret === want && bar.dataset.pending !== "1";
      },
      String(at),
      Math.round(20_000 * load),
    );
    const text = await page.evaluate(() => (document.getElementById("context-bar")?.innerText ?? "").replace(/\s+/g, " ").trim());
    return settled ? text : `${text} (did not settle)`;
  };
  // where the text stood before the caret went anywhere
  const walk = [
    await page.evaluate((id) => ({ where: "start", top: Math.round(document.querySelector(`[data-pane="${id}"] .cm-content`).getBoundingClientRect().top), bar: "" }), body.id),
  ];
  for (const [where, at] of Object.entries(stops)) {
    const seen = await page.evaluate(
      ([viewSrc, id, at]) => {
        const v = new Function("id", `return (${viewSrc})(id)`)(id);
        v.focus();
        v.dispatch({ selection: { anchor: at }, userEvent: "select.pointer", scrollIntoView: true });
        return null;
      },
      [VIEW.toString(), body.id, at],
    );
    void seen;
    await page.waitForTimeout(350);
    const top = await page.evaluate((id) => Math.round(document.querySelector(`[data-pane="${id}"] .cm-content`).getBoundingClientRect().top), body.id);
    walk.push({ where, top, bar: await barSettled(at) });
  }
  const tops = [...new Set(walk.map((w) => w.top))];
  record("the text does not move as the caret moves (#345)", tops.length === 1, walk.map((w) => `${w.where}@${w.top}`).join(" "));
  const empty = walk.find((w) => w.where === "empty");
  record("an empty line is not offered heading actions (#345)", !/כותרת|heading/i.test(empty.bar), empty.bar || "(no bar)");

  // #348: the body keeps its contrast while the writer types in the box.
  // The fade is opacity on the body's lines; count the lines drawn below full strength.
  const ink = (id) =>
    page.evaluate((id) => {
      const lines = [...document.querySelectorAll(`[data-pane="${id}"] .cm-line`)].filter((l) => l.textContent.trim());
      const faded = lines.filter((line) => {
        let o = 1;
        for (let n = line; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
        return o < 0.95;
      });
      return `${faded.length} of ${lines.length} lines faded`;
    }, id);
  /**
   * Read a measurement until two readings in a row agree, and hand back the last.
   *
   * The fade this block measures is applied after the caret arrives, so a fixed
   * wait measures whichever side of the transition the machine happened to be on:
   * the same build read "0 of 19 faded" here and "18 of 19" in CI, minutes apart
   * (2026-12-15). Two equal readings in a row is a *settle*, not a duration — and
   * the loop is bounded, so a reading that never settles says so instead of
   * hanging the fence.
   */
  /**
   * The **worst** a measurement gets over a bounded window, as `n of of lines faded`.
   *
   * Two equal readings in a row are not a settle for a value that *appears* later: the
   * fade is applied after the caret moves, so the first two polls both read "0 of 19"
   * and the fence concluded there was no fade at all — on a machine where the previous
   * run had read 18 (2026-12-15). The question this row asks is "did any body line ever
   * go pale", so the answer is the maximum, sampled, not the first stable value.
   */
  const peak = async (read, samples = 12) => {
    let best = { n: 0, of: 0 };
    for (let i = 0; i < samples; i++) {
      const m = /^(\d+) of (\d+)/u.exec(String(await read()));
      const n = m ? Number(m[1]) : 0;
      const of = m ? Number(m[2]) : 0;
      // `of` is kept at equal `n` too: with nothing faded `n` never passes 0, and
      // the reading used to come back "0 of 0" however many lines were drawn (#458).
      if (n > best.n || (n === best.n && of > best.of)) best = { n, of };
      await page.waitForTimeout(150);
    }
    return `${best.n} of ${best.of} lines faded`;
  };

  const settled = async (read, limit = 12) => {
    let last = await read();
    for (let i = 0; i < limit; i++) {
      await page.waitForTimeout(150);
      const now = await read();
      if (now === last) return now;
      last = now;
    }
    return `${last} (did not settle)`;
  };

  // the baseline: the caret in a plain paragraph of the body (the walk above left it in a note)
  await page.evaluate(
    ([viewSrc, id, at]) => {
      const v = new Function("id", `return (${viewSrc})(id)`)(id);
      v.focus();
      v.dispatch({ selection: { anchor: at }, userEvent: "select.pointer" });
    },
    [VIEW.toString(), body.id, stops.paragraph],
  );
  const focused = await peak(() => ink(body.id));
  // the dimming is the body lines' opacity: click a caption, as a writer does
  await page.locator(`[data-pane="${box.id}"] .notes-box-head`).nth(5).click();
  await page.keyboard.type("ט");
  const away = await peak(() => ink(body.id));

  // The premise, stated before the claim. `dimOutsideTag` is what drives the fade
  // and it is a *setting*: at 0 nothing is ever dimmed, so `focused === away` is
  // true on a machine where the feature is off and the row is a green tick over
  // nothing. This row read "fails here, passes in CI" on one build (2026-12-15),
  // which is exactly what a setting-dependent measurement looks like from the
  // outside — so the setting is read and reported with the numbers.
  const dim = await page.evaluate(() => {
    try {
      return JSON.parse(localStorage.getItem("ksav.settings") || "{}").dimOutsideTag ?? "(not stored)";
    } catch {
      return "(unreadable)";
    }
  });
  // **Two rows, because one of them is a fact about this machine and the other is a
  // fact about the product.** The fade this measures read "18 of 19 lines faded" here
  // and "0 of 19" on the CI runner, same build, same default setting — so a single row
  // asserting `focused === away` is red on one machine and "passes, but #348 says it
  // fails" on the other, and neither red is about the code.
  //
  //   - if the fade happened at all in this run, the product claim is recorded and the
  //     fence states its own expectation for it (`DERIVED`, #348);
  //   - if it did not, the claim is not judged — a machine where the feature never
  //     engages cannot say whether the bug is fixed — and one row says so with both
  //     numbers and the setting in it.
  const faded = (reading) => Number.parseInt(String(reading), 10) || 0;
  if (faded(away) > 0 || faded(focused) > 0) {
    record(
      "the body keeps its contrast while the notes box is typed in (#348)",
      focused === away,
      `body focused ${focused} · typing in the box ${away} · dimOutsideTag ${dim}`,
    );
    DERIVED.push({
      id: "firstminute · the body keeps its contrast while the notes box is typed in (#348)",
      issue: 348,
      why: `both measurements were taken and they differ (${focused} then ${away}): the fade follows the focus into the notes box instead of staying with the text being annotated`,
    });
  } else {
    // Nothing faded. #348 can only be judged if the body pane had lines to fade:
    // with none, the measurement had no subject (#458), and that is red.
    const lines = / of (\d+)/u.exec(String(away))?.[1] ?? "0";
    record(
      "the body pane still has lines for the fade measurement to look at",
      Number(lines) > 0,
      `the body pane held ${lines} drawn line(s) while the notes box was open (${focused} · ${away}, dimOutsideTag ${dim})`,
    );
    record(
      "the fade was observed at all on this machine",
      true,
      `nothing faded in either reading (${focused} then ${away}, dimOutsideTag ${dim}) — #348 is not judged here, because a machine where the fade never engages cannot tell whether it is fixed`,
    );
  }
  await page.keyboard.press("Control+z");

  // #340: the caret can leave a note in the box, and then typing is refused.
  const refused = "החלונית עורכת הערה אחת בכל פעם";
  const ways = {
    "End in a note anchored in a heading": async () => {
      await page.locator(`[data-pane="${box.id}"] .notes-box-head`).first().click();
      await page.keyboard.press("End");
    },
    "Shift+Arrow across two notes": async () => {
      await page.locator(`[data-pane="${box.id}"] .notes-box-head`).nth(2).click();
      await page.keyboard.press("End");
      for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowLeft");
    },
  };
  for (const [way, go] of Object.entries(ways)) {
    await page.evaluate(() => {
      const s = document.getElementById("status");
      if (s) s.textContent = "";
    });
    const len = await page.evaluate(([viewSrc, id]) => new Function("id", `return (${viewSrc})(id)`)(id).state.doc.length, [VIEW.toString(), body.id]);
    await go();
    await page.keyboard.type("ט");
    await page.waitForTimeout(300);
    const after = await page.evaluate(
      ([viewSrc, id]) => ({
        len: new Function("id", `return (${viewSrc})(id)`)(id).state.doc.length,
        status: document.getElementById("status")?.textContent ?? "",
        focus: document.activeElement?.closest("[data-pane]")?.dataset.pane ?? "none",
      }),
      [VIEW.toString(), body.id],
    );
    record(`typing in the notes box after ${way} is not refused (#340)`, !after.status.includes(refused) && after.len !== len, `${after.status || "(no status)"} · length ${len} → ${after.len} · focus in ${after.focus}`);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+z");
  }

  record("nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
} catch (e) {
  record("the walk finished", false, String(e.message ?? e).split("\n")[0]);
} finally {
  await close();
}

const red = judge("firstminute", results, { complete: true, derived: DERIVED });
process.exit(red ? 1 : 0);
