// UAT-nav: using the real app the way a writer moves around and selects.
//
//   node test/rules/uat-uatnav.mjs
//
// The owner's reminder is the reason this file exists: a green suite is a list
// of cases somebody thought of. This drives the built app with real clicks and
// real key presses — Hebrew with niqqud, mixed direction, notes, lists, tables,
// headings, and the default, Vim and Emacs key styles — and asks what a person
// looking at the caret would see.
//
// Every check here went red before its fix; the report beside the source is
// /home/shaul/.cache/ksav-crew/pi/uatnav-report.md.

import { chromium } from "playwright-core";
import { fileMenu, openWindow } from "./window.mjs";
import { openApp } from "../pageserve.mjs";
import path from "node:path";
import { dirOf } from "../../tools/paths.mjs";

const HERE = dirOf(import.meta.url);
const REPO = path.resolve(HERE, "..", "..", "..", "..");

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `uatnav · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} uatnav · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** Never reuse a saved window: every reload derives the window from the document. */
const NO_SAVED_TABS = () => {
  try {
    const s = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
    delete s.tabs;
    delete s.panes;
    localStorage.setItem("ksav.settings", JSON.stringify(s));
  } catch {
    /* an unreadable setting is the app's problem, not the check's */
  }
};

/** The file picker, answered from what the check put in `window.__pick`. */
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

/** The app to drive: the built bundle, or a dev server when one is named. */
async function testApp() {
  const dev = (process.env.KSAV_DEV_URL ?? "").trim();
  if (!dev) return openApp({ wait: 1500 });
  const b = await chromium.launch({
    executablePath: process.env.KSAV_CHROMIUM,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  return { browser: b, origin: dev, close: () => b.close().catch(() => {}) };
}

/**
 * Open a document as a new user does, then reload into its derived layout.
 * `settings` is merged into the stored settings before the reload — that is how
 * the Vim and Emacs key styles are switched on.
 */
async function openDerived(app, name, text, sentinel, settings = null, settle = 900) {
  const win = await openWindow(app, { width: 1440, height: 900, init: [PICK_FILE, NO_SAVED_TABS] });
  const { page, errors } = win;
  await page.evaluate(
    ([name, text]) => {
      window.__pick = { name, bytes: [...new TextEncoder().encode(text)] };
    },
    [name, text],
  );
  await fileMenu(page, "open");
  await page.waitForFunction(
    (needle) => {
      const views = [...document.querySelectorAll("[data-pane] .cm-content")]
        .map((c) => c.cmView?.rootView?.view)
        .filter(Boolean);
      return views.some((v) => v.state.doc.toString().includes(needle));
    },
    sentinel,
    { timeout: 20_000 },
  );
  await page.evaluate((s) => {
    const cur = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
    delete cur.tabs;
    delete cur.panes;
    if (s) Object.assign(cur, s);
    localStorage.setItem("ksav.settings", JSON.stringify(cur));
  }, settings);
  // Reapply the asked-for settings before the reloaded page boots. A settings
  // save from the open can land after the write above and put the mode back
  // to default; this runs before the app on the reloaded document.
  if (settings) {
    await win.context.addInitScript((wanted) => {
      try {
        const cur = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
        delete cur.tabs;
        delete cur.panes;
        Object.assign(cur, wanted);
        localStorage.setItem("ksav.settings", JSON.stringify(cur));
      } catch {
        /* an unreadable setting is the app's problem, not the check's */
      }
    }, settings);
  }
  await page.reload({ waitUntil: "load" });
  await page.locator(".cm-content").first().waitFor();
  await page.waitForFunction(() => document.querySelector("[data-pane] .cm-content")?.cmView, null, { timeout: 30_000 });
  await page.waitForFunction(() => document.querySelectorAll("[data-pane] .notes-box-head").length > 0, null, {
    timeout: 10_000,
  }).catch(() => {});
  await page.waitForTimeout(settle);
  return win;
}

/** The body box's state: selection, document and which box has the keyboard. */
const body = (page) =>
  page.evaluate(() => {
    const panes = [...document.querySelectorAll("[data-pane]")].map((p) => {
      const cm = p.querySelector(".cm-content");
      const v = cm?.cmView?.rootView?.view;
      return {
        id: p.dataset.pane,
        notes: !!p.querySelector(".notes-box-head") || !!p.querySelector(".cm-notes-list"),
        cm,
        v,
      };
    });
    const b = panes.find((p) => !p.notes);
    const n = panes.find((p) => p.notes);
    return {
      a: b?.v?.state.selection.main.anchor ?? -1,
      h: b?.v?.state.selection.main.head ?? -1,
      from: b?.v?.state.selection.main.from ?? -1,
      to: b?.v?.state.selection.main.to ?? -1,
      sel: b?.v ? b.v.state.sliceDoc(b.v.state.selection.main.from, b.v.state.selection.main.to) : "",
      doc: b?.v?.state.doc.toString() ?? "",
      bodyFocused: !!b?.cm && document.activeElement === b.cm,
      notesHead: n?.v?.state.selection.main.head ?? -1,
      notesFocused: !!n?.cm && document.activeElement === n.cm,
      paneCount: panes.length,
    };
  });

/** Put the caret at `pos` in the body box, focused, with no wait. */
async function caretAt(page, pos) {
  await page.evaluate((pos) => {
    const p = [...document.querySelectorAll("[data-pane]")].find(
      (x) => !x.querySelector(".notes-box-head") && !x.querySelector(".cm-notes-list"),
    );
    const v = p.querySelector(".cm-content").cmView.rootView.view;
    v.focus();
    v.dispatch({ selection: { anchor: pos } });
  }, pos);
}

const app = await testApp();
if (app.skip) {
  console.log(`✗ uatnav: no app to open: ${app.skip}`);
  process.exit(1);
}

try {
  // ---- Esc after clicking a note marker returns to the body, once
  {
    const doc = "פתיחה #הערה[שורה ראשונה של הערה] סוף.";
    const win = await openDerived(app, "escape.ksav", doc, "פתיחה");
    const { page, errors, close } = win;
    try {
      // Show the document's derived window from the View menu when the reload
      // has not drawn the notes box beside the body yet.
      const hasNotes = await page.evaluate(() =>
        [...document.querySelectorAll("[data-pane]")].some(
          (p) => !!p.querySelector(".notes-box-head") || !!p.querySelector(".cm-notes-list"),
        ),
      );
      if (!hasNotes) {
        await page.keyboard.press("Escape");
        if (await page.locator('#shell-menubar[data-folded="folded"]').count()) await page.click(".shell-menu-btn");
        await page.click('.menu[data-menu="view"] .menu-btn');
        await page.locator('.menu-item[data-action="arrangement"]').first().click();
        await page.waitForTimeout(250);
        await page.locator('[data-layout="derived"]').click();
        await page.waitForTimeout(400);
      }
      const chip = await page.evaluate(() => {
        const p = [...document.querySelectorAll("[data-pane]")].find(
          (x) => !x.querySelector(".notes-box-head") && !x.querySelector(".cm-notes-list"),
        );
        const el = p.querySelector(".pm-fn");
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      record("note marker is on screen in the body", !!chip, chip ? "" : "no .pm-fn");
      if (chip) {
        await page.mouse.click(chip.x, chip.y);
        await page
          .waitForFunction(
            () => {
              const p = [...document.querySelectorAll("[data-pane]")].find(
                (x) => !!x.querySelector(".notes-box-head") || !!x.querySelector(".cm-notes-list"),
              );
              return !!p && document.activeElement === p.querySelector(".cm-content");
            },
            null,
            { timeout: 3000 },
          )
          .catch(() => {});
        const atNote = await body(page);
        record("clicking the marker puts the caret in the notes box", atNote.notesFocused, `body ${atNote.bodyFocused}, notes ${atNote.notesFocused}`);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(500);
        const back = await body(page);
        const markerEnd = doc.indexOf("]") + 1;
        record(
          "Esc returns to just past the marker in the body",
          back.bodyFocused && back.h === markerEnd,
          `head ${back.h} (want ${markerEnd}), bodyFocused ${back.bodyFocused}, notesFocused ${back.notesFocused}`,
        );
      }
      record("note escape: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- Home and End on a right-to-left line with a left-to-right run inside
  {
    const doc = "שורה שתיים hello world\nשנייה";
    const win = await openDerived(app, "end.ksav", doc, "שורה");
    const { page, errors, close } = win;
    try {
      const lineEnd = doc.indexOf("\n"); // 22
      const places = [
        ["in the Hebrew run", 5],
        ["at the start of the English run", 11],
        ["inside the English run", 15],
      ];
      for (const [where, at] of places) {
        await caretAt(page, at);
        await page.keyboard.press("End");
        await page.waitForTimeout(120);
        const end = await body(page);
        record(`End reaches the end of the line in one press (${where})`, end.h === lineEnd, `from ${at} -> ${end.h}, want ${lineEnd}`);
      }
      // A second End must leave the caret at the end rather than bounce back.
      await caretAt(page, 11);
      await page.keyboard.press("End");
      await page.waitForTimeout(100);
      await page.keyboard.press("End");
      await page.waitForTimeout(100);
      const twice = await body(page);
      record("End twice stays at the end of the line", twice.h === lineEnd, `head ${twice.h}, want ${lineEnd}`);

      await caretAt(page, 5);
      await page.keyboard.press("Shift+End");
      await page.waitForTimeout(150);
      const shiftEnd = await body(page);
      record(
        "Shift+End selects from the caret to the line end",
        shiftEnd.from === 5 && shiftEnd.to === lineEnd,
        `${shiftEnd.from}..${shiftEnd.to}, want 5..${lineEnd}`,
      );

      await caretAt(page, 16);
      await page.keyboard.press("Home");
      await page.waitForTimeout(120);
      const home = await body(page);
      record("Home reaches the start of a mixed line in one press", home.h === 0, `head ${home.h}`);
      record("home/end: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- Emacs word motion in a right-to-left line
  {
    const doc = "בָּרוּךְ אַתָּה שָׁלוֹם";
    const win = await openDerived(app, "emacs.ksav", doc, "בָּרוּךְ", { editingMode: "emacs" }, 2800);
    const { page, errors, close } = win;
    try {
      const wordEnd = doc.indexOf(" "); // 8, after the marks of בָּרוּךְ
      await caretAt(page, 0);
      await page.keyboard.press("Alt+f");
      await page.waitForTimeout(200);
      const fwd = await body(page);
      record("Emacs M-f moves to the end of the word in an RTL line", fwd.h === wordEnd, `head ${fwd.h}, want ${wordEnd}`);

      await caretAt(page, wordEnd);
      await page.keyboard.press("Alt+b");
      await page.waitForTimeout(200);
      const back = await body(page);
      record("Emacs M-b moves back to the start of the word in an RTL line", back.h === 0, `head ${back.h}, want 0`);

      await caretAt(page, 0);
      await page.keyboard.press("Control+f");
      await page.waitForTimeout(150);
      const cf = await body(page);
      record("Emacs C-f moves one cluster forward in an RTL line", cf.h === 3, `head ${cf.h}, want 3`);
      record("emacs: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- unwrap and remove a command the writer has selected whole
  {
    const doc = "לפני #הדגשה[מילה בתוך תג] אחרי.";
    const win = await openDerived(app, "entity.ksav", doc, "לפני");
    const { page, errors, close } = win;
    try {
      const at = doc.indexOf("מילה") + 2;
      await caretAt(page, at);
      await page.keyboard.press("Control+Alt+a");
      await page.waitForTimeout(300);
      const selected = await body(page);
      record(
        "entitySelect selects the whole command",
        selected.sel === "#הדגשה[מילה בתוך תג]",
        JSON.stringify(selected.sel),
      );
      await page.keyboard.press("Control+Alt+u");
      await page.waitForTimeout(400);
      const unwrapped = await body(page);
      const want = "לפני מילה בתוך תג אחרי.";
      record("Ctrl+Alt+U unwraps the command that is selected whole", unwrapped.doc === want, JSON.stringify(unwrapped.doc));

      await page.keyboard.press("Control+z");
      await page.waitForTimeout(350);
      await caretAt(page, at);
      await page.keyboard.press("Control+Alt+a");
      await page.waitForTimeout(300);
      await page.keyboard.press("Control+Alt+Backspace");
      await page.waitForTimeout(400);
      const removed = await body(page);
      record("Ctrl+Alt+Backspace removes the command that is selected whole", removed.doc === "לפני  אחרי.", JSON.stringify(removed.doc));
      record("entity selection: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- the first press of a structure shortcut, before the engine's answer
  {
    const doc = "פתיחה\n#טבלה(\n  עמודות: 3,\n  תא[א],\n  תא[ב],\n  תא[ג],\n  תא[ד],\n  תא[ה],\n  תא[ו],\n)\nסוף.";
    const win = await openDerived(app, "tablefast.ksav", doc, "פתיחה", null, 1500);
    const { page, errors, close } = win;
    try {
      const cell = (ch) => doc.indexOf("תא[" + ch + "]") + 3;
      // Place the caret and press at once: the engine has not answered for the
      // new caret yet, and the key still has to do what it says.
      await caretAt(page, cell("א"));
      await page.keyboard.press("Control+Alt+ArrowLeft");
      await page.waitForTimeout(500);
      const moved = await body(page);
      record(
        "Ctrl+Alt+ArrowLeft moves to the next cell on the first press",
        moved.h === cell("ב"),
        `head ${moved.h}, want ${cell("ב")}`,
      );
      record("...and it leaves the source alone", moved.doc === doc, "the table source changed");

      // Tab in a cell: the next cell, and never an indented source line.
      await caretAt(page, cell("א"));
      await page.keyboard.press("Tab");
      await page.waitForTimeout(500);
      const tab = await body(page);
      record(
        "Tab in a table cell moves to the next cell and never indents the source",
        tab.doc === doc && tab.h === cell("ב"),
        `docChanged ${tab.doc !== doc}, head ${tab.h}, want ${cell("ב")}`,
      );
      record("table first press: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- the first press of a heading shortcut, before the engine's answer
  {
    const doc = "#כותרת1[פרק]\nטקסט\n#כותרת2[סעיף]\nעוד";
    const win = await openDerived(app, "headingfast.ksav", doc, "פרק", null, 1500);
    const { page, errors, close } = win;
    try {
      await caretAt(page, doc.indexOf("פרק") + 1);
      await page.keyboard.press("Alt+Shift+ArrowRight");
      await page.waitForTimeout(500);
      const demoted = await body(page);
      record(
        "Alt+Shift+ArrowRight demotes the heading on the first press",
        demoted.doc.startsWith("#כותרת2[פרק]"),
        JSON.stringify(demoted.doc.slice(0, 40)),
      );
      record("heading first press: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- Vim h/l cross a hidden note marker in one step, as the arrows do
  {
    const doc = "פתיחה #הערה[שורה ראשונה של הערה\nשורה שנייה] סוף.";
    const win = await openDerived(app, "vimmove.ksav", doc, "פתיחה", { editingMode: "vim" }, 2800);
    const { page, errors, close } = win;
    try {
      const start = doc.indexOf("#");
      const end = doc.indexOf("]") + 1;
      await caretAt(page, start - 1);
      await page.keyboard.press("l");
      await page.waitForTimeout(300);
      const right = await body(page);
      record(
        "Vim l crosses a hidden note marker in one step",
        right.h === end,
        `head ${right.h}, want ${end}`,
      );
      await caretAt(page, end);
      await page.keyboard.press("h");
      await page.waitForTimeout(300);
      const back = await body(page);
      record("Vim h crosses back to before the marker in one step", back.h === start, `head ${back.h}, want ${start}`);
      record("vim movement: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }
} finally {
  await app.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`  ${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
