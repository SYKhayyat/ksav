// Doors: every way in to a command does the same thing (TEST-STAGES 4 B).
//
//   node test/rules/doors.mjs [command-id ...]
//
// # Why
//
// A command is one thing with several spellings: its key, its row in a menu,
// its row in the command list, a button on the window. The writer picks
// whichever is nearest and expects the same result. #428 found a key that ran
// another command inside the editor (Mod-Alt-Shift-w closed the document with
// Caps Lock on), and nothing compared the doors with each other.
//
// # What it does
//
// The population is every command with a key (`bindings.ts`) and a row in
// one of the menus of a running window. For each one, a fresh window per door, from the same start:
// a short Hebrew text, the word "מילה" selected, the caret in the editor. The
// command runs once by its key, by its menu row, by the command list, and by a
// button when one is on the window. Once the app has answered and the screen
// has stopped moving, the window is read: the
// text and the selection, the tabs and the active one, the kinds of pane on
// screen, which drawers and dialogs are open, and the root element's
// attributes. Every door must leave what the key left.
//
// Not asked: whether what the key does is right; only that the doors agree.
// Focus is not compared: a menu click takes it off the editor.
//
// # mutants: the check goes red when —
//
//   - the product as it is (2026-12-15): see TEST-STAGES.md 4 for the count
//     and `expected.mjs` for any listed issue;
//   - a menu row runs another command: the `footnote` row of the menu runs
//     `endnote` (`doors-menu-row-runs-its-neighbour`). Executable:
//     `node test/mutants.mjs doors` (needs `KSAV_CHROMIUM`; rebuilds the bundle);
//   - a listed line in `expected.mjs` for this runner is deleted: the check it
//     covered is a new break and `judge` is red.

import { judge } from "./expected.mjs";
import { openApp } from "../pageserve.mjs";
import { registry } from "./app.mjs";
import { ROUTES, openWindow } from "./window.mjs";

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `doors · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} doors · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** Where each command starts, and the word selected there. A structural
 * operation starts inside its structure, in a middle item, so every move it
 * has can act (a list item sits in a nested list, so it can also go out):
 * in plain prose it greys out and its key falls through to
 * ordinary editing, which says nothing about its doors. */
const STARTS = {
  "": ["שורה ראשונה עם מילה אחת.\n\nשורה שנייה.\n", "מילה"],
  list: ["#רשימה(\n  פריט[חיצוני\n    #רשימה(\n      פריט[ראשון],\n      פריט[שני],\n      פריט[שלישי],\n    )],\n  פריט[אחרון],\n)\n", "שני"],
  table: ["#טבלה(עמודות: 3,\n  תא[אלף], תא[בית], תא[גימל],\n  תא[דלת], תא[מרכז], תא[וו],\n  תא[זין], תא[חית], תא[טית],\n)\n", "מרכז"],
  heading: ["#כותרת1[ראשי]\n\nגוף.\n\n#כותרת2[משנה]\n\nעוד.\n\n#כותרת2[אמצע]\n\nעוד גוף.\n\n#כותרת2[אחרון]\n\nסוף.\n", "אמצע"],
  note: ["גוף הפסק.\n#הערה[גוף ההערה כאן,\nשורה שניה] המשך.\n", "כאן"],
};
const startOf = (id) => STARTS[id.split(".")[0]] ?? STARTS[""];

/** What the window is left as, read in the page: only what every door should agree on. */
const LOOK = () => {
  const on = (e) => {
    const r = e.getBoundingClientRect();
    const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight && s.visibility !== "hidden" && s.display !== "none";
  };
  const view = document.querySelector("section.source-pane .cm-content")?.cmView?.rootView?.view;
  const sel = view?.state.selection.main;
  const stored = JSON.parse(localStorage.getItem("ksav.settings") ?? "{}").tabs ?? { tabs: [], active: 0 };
  const panes = [...document.querySelectorAll("section.pane[data-pane]")].filter(on)
    .map((s) => (s.classList.contains("preview-pane") ? "preview" : s.classList.contains("source-pane") ? "source" : "other"));
  const open = [...document.querySelectorAll('[id$="-drawer"], [id$="-panel"], [id$="-modal"], [id$="-dialog"], dialog[open], [role="dialog"]')]
    .filter(on)
    .map((e) => e.id || e.getAttribute("aria-label") || e.tagName.toLowerCase())
    .sort();
  const root = document.documentElement;
  return {
    text: view?.state.doc.toString() ?? null,
    selection: sel ? `${sel.anchor}–${sel.head}` : null,
    tabs: `${stored.tabs.length} (active ${stored.active})`,
    panes: panes.join(" "),
    open: [...new Set(open)].join(" "),
    root: [...root.attributes].filter((a) => a.name !== "style" || a.value).map((a) => `${a.name}=${a.value}`).sort().join(" "),
  };
};

/** The fields two looks part on, for a red's detail. */
const parting = (a, b, [as, bs] = ["by key", "here"]) =>
  Object.keys(a).filter((k) => a[k] !== b[k]).map((k) => `${k}: ${JSON.stringify(a[k])} ${as}, ${JSON.stringify(b[k])} ${bs}`).join("; ");

/**
 * Engine calls in flight, counted in the page (both transports).
 *
 * The settle below used to be *four unchanged reads of the screen*, and a
 * screen that has not changed yet is not a screen that has finished: a door
 * whose command asks the engine leaves the window exactly as it found it until
 * the answer lands. On a loaded runner the walk read the start state and
 * called it the door's result — `italic`'s menu row "left" the document
 * unmarked, `fold`'s "left" it unfolded, and both were the same screen the
 * command had not reached yet (CI 2026-12-26, four windows at a time).
 *
 * So the walk waits for the door's own request to be *answered*, and only then
 * for the screen to stop moving. A command with nothing to ask is settled by
 * the screen alone, which is the proof that it had no effect.
 *
 * Counted here rather than asked of the app: `compile` is left out (the
 * preview is not what these checks read, and waiting for a layout on every
 * door would double the walk), and nothing in the product knows a test is
 * watching.
 */
const ENGINE_CALLS = () => {
  let busy = 0;
  const COUNTED = (call) => typeof call === "string" && call !== "compile";
  const Orig = window.Worker;
  if (Orig) {
    window.Worker = class extends Orig {
      constructor(...args) {
        super(...args);
        const post = this.postMessage.bind(this);
        this.postMessage = (m) => {
          if (!m || !COUNTED(m.call)) return post(m);
          busy++;
          const done = (e) => {
            if (e.data?.id !== m.id) return;
            busy--;
            this.removeEventListener("message", done);
          };
          this.addEventListener("message", done);
          return post(m);
        };
      }
    };
  }
  const send = window.fetch?.bind(window);
  if (send) {
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : (input?.url ?? "");
      const service = /^\/([a-z-]+)(?:\?|$)/u.exec(String(url).replace(/^https?:\/\/[^/]+/u, ""))?.[1];
      if (!COUNTED(service)) return send(input, init);
      busy++;
      return send(input, init).finally(() => busy--);
    };
  }
  window.__ksavBusy = () => busy;
};

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ doors: no app to open: ${app.skip}`);
  process.exit(1);
}
const reg = await registry();
const only = process.argv.slice(2);
/**
 * Which menu draws each command's row, read off a running window: a door to a
 * registry command is drawn in the command's menu, not where `ACTION_PLACE`
 * would put it, so the source is not the place to ask.
 */
const MENU = await (async () => {
  const { page, close } = await openWindow(app);
  try {
    if (await page.locator('#shell-menubar[data-folded="folded"]').count()) await page.click(".shell-menu-btn", { timeout: 2000 }).catch(() => {});
    const out = {};
    for (const menu of await page.locator(".menu[data-menu]").evaluateAll((ms) => ms.map((m) => m.dataset.menu))) {
      await page.locator(`.menu[data-menu="${menu}"] .menu-btn`).first().click({ timeout: 2000 }).catch(() => {});
      for (const id of await page.locator(".menu-item[data-action]:visible").evaluateAll((rs) => rs.map((r) => r.dataset.action))) out[id] ??= menu;
      await page.keyboard.press("Escape");
    }
    return out;
  } finally {
    await close();
  }
})();
const IDS = reg.ids.filter((id) => reg.keys[id] && MENU[id]).filter((id) => !only.length || only.includes(id));
console.log(`doors: ${IDS.length} commands with a key and a menu row`);

/**
 * Wait for what the window shows to settle *and* for the app to have finished
 * asking about it.
 *
 * Two conditions, and the second is the one that was missing: no engine call
 * in flight (`ENGINE_CALLS`), and the screen unchanged across the reads that
 * saw it. A door that sends nothing — a command with nothing to do here — is
 * still settled by the screen alone, and that is the proof it had no effect.
 * The cap only exists so a page that never goes quiet still answers.
 */
async function settled(page, target = null, capMs = 30_000) {
  const started = Date.now();
  const wants = target === null ? null : JSON.stringify(target);
  /** What the window shows, and how many engine calls are still waiting. */
  const read = async () => ({ look: await page.evaluate(LOOK), busy: await page.evaluate(() => window.__ksavBusy?.() ?? 0) });
  let last = await read();
  let same = 0;
  for (;;) {
    // The door's own result, as soon as it is on screen: a walk that knows
    // what the key left does not have to wait out a screen that has already
    // agreed with it.
    if (wants !== null && JSON.stringify(last.look) === wants) return last.look;
    await page.waitForTimeout(100);
    const now = await read();
    if (now.busy === 0 && JSON.stringify(now.look) === JSON.stringify(last.look)) {
      if (++same >= 3) return now.look;
    } else {
      same = 0;
    }
    last = now;
    if (Date.now() - started > capMs) return now.look;
  }
}

/**
 * A fresh window at the start, then one door, then what it left.
 *
 * `target` is what the key left, when the walk has already seen it: the door
 * is then read as soon as the screen agrees with it rather than after a fixed
 * quiet window.
 */
async function through(id, door, target = null) {
  let page, errors, close;
  try {
    // A window that could not open is this door's refusal, not the walk's
    // failure: with four commands in flight one `goto` can outwait its timeout,
    // and rejecting here used to abort every other command still running.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        ({ page, errors, close } = await openWindow(app, { init: [ENGINE_CALLS] }));
        break;
      } catch (e) {
        if (attempt === 1) return { refused: String(e?.message ?? e).split("\n")[0] };
      }
    }
    await page.locator("section.source-pane .cm-content").first().click();
    await page.evaluate(([text, word]) => {
      const view = document.querySelector("section.source-pane .cm-content").cmView.rootView.view;
      const at = text.indexOf(word);
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: at, head: at + word.length } });
      view.focus();
    }, startOf(id));
    await settled(page);
    if (door !== "nothing") {
      const done = await ROUTES[door](page, reg, id);
      if (!done) return { none: true };
      if (done.menu?.disabled) return { disabled: done.menu.disabled };
      if (!done.pressed) return { refused: done.menu?.under ?? "the click did not land" };
    }
    return { look: await settled(page, target), errors: [...errors] };
  } catch (e) {
    return { refused: String(e?.message ?? e).split("\n")[0] };
  } finally {
    await close?.();
  }
}

/** What each start looks like, with no door pressed: read once per start, when needed. */
const starts = new Map();

/**
 * One command, all of its doors: its key first, then the menu row, the command
 * list and the button. Never throws: a door that cannot be pressed is a result.
 */
async function command(id) {
  const byKey = await through(id, "key");
  if (!byKey.look) {
    record(`${id} · its key runs`, false, byKey.refused ?? "no key");
    return;
  }
  for (const door of ["menu", "palette", "button"]) {
    const got = await through(id, door, byKey.look);
    if (got.none && door === "button") continue;
    const label = { menu: "its menu row", palette: "the command list", button: "its button" }[door];
    // A greyed row says the command cannot act here; then its key must not
    // act either.
    if (got.disabled) {
      const from = startOf(id);
      // `through` takes a command id (to pick its start and to report), not the
      // start pair itself: passing the pair threw inside it, left the start
      // unread and made `parting(undefined, …)` kill the whole walk.
      if (!starts.has(from)) starts.set(from, (await through(id, "nothing")).look);
      const start = starts.get(from);
      if (!start) {
        record(`${id} · ${label} is greyed out, and its start can be read`, false, `${got.disabled}; the start window gave no look`);
        continue;
      }
      const differ = parting(start, byKey.look, ["at the start", "after the key"]);
      record(`${id} · ${label} is greyed out, and its key does nothing either`, !differ, differ && `${got.disabled}; ${differ}`);
      continue;
    }
    if (!got.look) {
      record(`${id} · ${label} can be pressed`, false, got.refused ?? `${MENU[id]} menu has no row for it`);
      continue;
    }
    const differ = parting(byKey.look, got.look);
    record(`${id} · ${label} does what its key does`, !differ, differ);
  }
}

/**
 * How many commands are walked at once.
 *
 * Each window here is one command, one door, two fixed waits and a read — and
 * every one of them was walked one after another: 128 commands × 4 doors was
 * half an hour of mostly waiting, the single longest check in CI. Two commands
 * share nothing but the browser process (each door opens its own context, with
 * its own storage, from the command's own start), so a few of them can wait at
 * the same time. `KSAV_DOORS_WINDOWS=1` walks them one at a time again.
 */
const AT_ONCE = Number(process.env.KSAV_DOORS_WINDOWS ?? 4) || 1;

/** Run `run` over `items`, `at` of them in flight at a time. */
async function walk(items, at, run) {
  const queue = [...items];
  const worker = async () => {
    for (;;) {
      const item = queue.shift();
      if (item === undefined) return;
      try {
        await run(item);
      } catch (e) {
        // One command's failure is that command's result; it must not reject
        // the walk and close the windows the other workers are still reading.
        record(`${item} · the walk of it failed`, false, String(e?.message ?? e).split("\n")[0]);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(at, queue.length) }, worker));
}

try {
  console.log(`doors: walking ${IDS.length} commands, ${AT_ONCE} at a time`);
  // One command that throws is its own red, not the end of the walk: with
  // several windows in flight, an escaping throw closed the browser under the
  // others and their checks failed for a reason that was not theirs.
  await walk(IDS, AT_ONCE, async (id) => {
    try {
      await command(id);
    } catch (e) {
      record(`${id} · the command was walked`, false, String(e?.message ?? e).split("\n")[0]);
    }
  });
} catch (e) {
  record("the walk finished", false, String(e?.message ?? e).split("\n")[0]);
} finally {
  await app.close();
}

const red = judge("doors", results, { complete: !only.length });
console.log(`\ndoors: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red`);
process.exit(red ? 1 : 0);
