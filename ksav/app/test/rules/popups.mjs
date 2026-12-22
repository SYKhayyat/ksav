// Every popup a writer opens is on the window and on top (TEST-STAGES 4 E).
//
//   node test/rules/popups.mjs
//   node test/rules/popups.mjs pane-menu      one popup, by id
//
// # Why
//
// `browser-covered` says what it does not cover: "popups that need a place in
// the text (the spelling menu, the note menu, the hydra), and `find-drawer`".
// Those are the surfaces that sit *under the pointer*, and a box placed at a
// click near an edge is exactly where an off-window menu happens: the ribbon's
// right-click menu that opens past the right edge, the pane menu that opens
// under the drawer the writer just came from. Nothing measured one.
//
// # What it does
//
// The population is the chrome registry, not a list here: every surface
// `src/panels.ts` calls a `popup`, with the class it wears. It has no id of its
// own — it is mounted, read and dismissed in one gesture — which is why the
// registry names a selector.
//
// For each, one door (`DOORS`), then at two window sizes: the box is on the
// window, and the element at its own middle is the box or inside it.
//
// A popup with no door yet is in `NO_DOOR` with the reason. A popup in neither
// list is red — that is the ratchet: a new popup arrives with a door, or it
// arrives unwatched and this says so on the push that adds it.
//
// # mutants: written 2026-12-15, not yet run
//
//   - `popups-pane-menu-off-the-window` moves the pane menu 400 px past the
//     right edge, which is what an unclamped pointer anchor does.
//   Executable: `node test/mutants.mjs popups` (needs `KSAV_CHROMIUM`).

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { corpus } from "./corpus.mjs";
import { judge } from "./expected.mjs";
import { openApp } from "../pageserve.mjs";
import { importFile, openWindow, placeOf } from "./window.mjs";
import { registry } from "./app.mjs";

const ONLY = process.argv[2] ?? "";

/**
 * The door each popup is opened by, and what that door is.
 *
 * A door is the gesture a writer makes, not a call into the app: right-click the
 * note, press the ⋯, click the tab's head. `prepare` runs first, for a popup
 * that needs a document before its door exists at all.
 */
const DOORS = {
  "pane-menu": {
    how: "the box's own ⋯",
    open: (page) => page.locator('[data-pane-act="menu"]').first().click({ timeout: 5000 }),
  },
  "ribbon-panel": {
    how: "a ribbon tab's head",
    open: (page) => page.locator('[aria-controls="ribbon-panel"]').first().click({ timeout: 5000 }),
  },
  "ribbon-menu": {
    how: "a right-click on a face in the ribbon",
    prepare: async (page) => {
      // The panel is the ribbon's rows; a collapsed ribbon keeps them behind its
      // tab head, and a face is only there to right-click once it is open.
      const head = page.locator('[aria-controls="ribbon-panel"]').first();
      if (await head.isVisible()) await head.click({ timeout: 5000 }).catch(() => {});
    },
    open: (page) => page.locator("#ribbon-panel [data-action]").first().click({ button: "right", timeout: 5000 }),
  },
  "spell-menu": {
    how: "a right-click on a word the lexicon flags",
    prepare: async (page) => {
      // A word no lexicon holds, in a sentence that compiles: the squiggle is the
      // engine's answer, not a fixture's claim about one. Measured 2026-12-15 —
      // one `.cm-spell-error` three seconds after the import, in the browser
      // build, with no setting touched.
      writeFileSync(SPELL_FILE, "* בדיקה\n\nהגמרא אומרת בבבב שאמר ומכאן ראיה.\n");
      const failed = await importFile(page, SPELL_FILE, "importOrg");
      if (failed !== null) throw new Error(`the import did not land: ${failed}`);
      await page.locator(".cm-spell-error").first().waitFor({ timeout: 30_000 });
    },
    open: async (page) => {
      const box = await page.locator(".cm-spell-error").first().boundingBox({ timeout: 5000 });
      if (!box) throw new Error("the squiggle has no box");
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
    },
  },
  "note-menu": {
    how: "a right-click on a note in the source",
    prepare: async (page) => {
      const failed = await importFile(page, corpus().find((d) => d.name === "synth-multiline-note").org, "importOrg");
      if (failed !== null) throw new Error(`the import did not land: ${failed}`);
      // A window draws the writer's view, where a note is a chip and its prose
      // is not in the text at all (measured: `hasPhrase: false`, three chips
      // numbered 1–3). The note menu is on the *source*, and a body-scoped box
      // refuses source on purpose (`views-builtin.ts:50`: "the body without its
      // notes is a projection, not built yet" — the mode row is drawn disabled,
      // which is what the first door's 20 s timeout was), so the box is widened
      // to the file first, then set to draw the source.
      await page.locator('[data-ml="scope"]').last().click({ timeout: 20_000 });
      await page.locator('[data-ml-scope*="file"]').first().click({ timeout: 20_000 });
      await page.waitForTimeout(400);
      await page.locator('[data-ml="mode"]').last().click({ timeout: 20_000 });
      await page.locator('[data-ml-mode="source"]').first().click({ timeout: 20_000 });
      await page.waitForTimeout(600);
    },
    open: async (page) => {
      // The note is inline in the imported source (`…#הערה[שורה ראשונה…],`), so
      // the click has to land on text the note owns. The first door clicked 12 px
      // into the first line that contains "הערה" — which is body text *before*
      // the note — and opened nothing. This finds a phrase the note's body holds
      // and clicks its middle, across however many text nodes CodeMirror split
      // it into (a command name and its body are separate spans).
      const at = await page.evaluate((needle) => {
        for (const line of document.querySelectorAll(".cm-line")) {
          const nodes = [];
          let text = "";
          const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            nodes.push({ n, start: text.length });
            text += n.textContent ?? "";
          }
          const i = text.indexOf(needle);
          if (i < 0) continue;
          // In a short window the line can be scrolled out of its own pane, and
          // the point measured then belongs to whatever is drawn there instead.
          line.scrollIntoView({ block: "center" });
          const pick = (pos) => {
            for (let k = nodes.length - 1; k >= 0; k--) {
              if (pos >= nodes[k].start) return { n: nodes[k].n, o: pos - nodes[k].start };
            }
            return null;
          };
          const a = pick(i);
          const b = pick(i + needle.length);
          if (!a || !b) continue;
          const r = document.createRange();
          r.setStart(a.n, a.o);
          r.setEnd(b.n, b.o);
          const box = r.getBoundingClientRect();
          if (box.width < 1) continue;
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        }
        return null;
      }, "שורה ראשונה");
      if (!at) throw new Error("no noted phrase in the source");
      await page.mouse.click(at.x, at.y, { button: "right" });
    },
  },
};

/**
 * The popups with no door yet, and the reason each has none. Both need a
 * document that carries the thing being clicked: a squiggle the engine's lexicon
 * put there, and a mekoros citation a popup hangs off.
 */
const NO_DOOR = {
  minimap: "opened from the palette, so `browser-covered` measures it there; a palette row is not a pointer anchor",
  mekoros: "needs the Girsa application: in a browser tab `sourcesOf` is null, so the door says girsaNeedsApp and mounts nothing (girsa.ts:349); its placement clamps like the pane menu's, by reading",
};

/** A document carrying a word no lexicon holds, written where a temp file can hold it. */
const SPELL_FILE = path.join(mkdtempSync(path.join(tmpdir(), "ksav-popups-")), "spell.org");

const SIZES = [
  [1440, 900],
  [800, 600],
];

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `popups · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} popups · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ popups: no app to open: ${app.skip}`);
  process.exit(1);
}

const { popups } = await registry();
const known = new Set(popups.map((p) => p.id));
const wanted = (p) => !ONLY || p.id === ONLY;

// ---- the ratchet: the registry's popups are all answered for ----
record(
  "every popup in the registry has a door or a reason it has none",
  popups.filter((p) => wanted(p) && !DOORS[p.id] && !NO_DOOR[p.id]).map((p) => p.id),
  [],
);
record(
  "no door is left for a popup the registry has dropped",
  [...Object.keys(DOORS), ...Object.keys(NO_DOOR)].filter((id) => !known.has(id) && (!ONLY || id === ONLY)),
  [],
);

const errors = [];
for (const [w, h] of SIZES) {
  const { page, close } = await openWindow(app, { width: w, height: h });
  page.on("pageerror", (e) => errors.push(`${w}×${h}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${w}×${h}: ${m.text()}`));
  try {
    for (const popup of popups.filter(wanted)) {
      if (NO_DOOR[popup.id]) {
        record(`${popup.id} at ${w}×${h} · no door yet`, true, "");
        continue;
      }
      const door = DOORS[popup.id];
      let threw = "";
      try {
        // A box an earlier door left open covers the control this door needs: the
        // ribbon panel drawn by the previous iteration sat over the mode line and
        // the click timed out at 20 s (measured, 2026-12-15). Escape twice, and
        // give the sweep a beat, so each door starts from the plain window.
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(200);
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(250);
        if (door.prepare) await door.prepare(page);
        await door.open(page);
        await page.waitForTimeout(350);
      } catch (e) {
        threw = `${door.how}: ${String(e?.message ?? e).split("\n")[0]}`;
      }
      const place = threw ? threw : await placeOf(page, popup.selector ?? `#${popup.id}`);
      record(`${popup.id} at ${w}×${h}, opened by ${door.how}, is on the window and on top`, place === "", place);
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(200);
    }
  } finally {
    await close();
  }
}

record("nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));

await app.close();
const red = judge("popups", results, { complete: !ONLY });
process.exit(red ? 1 : 0);
