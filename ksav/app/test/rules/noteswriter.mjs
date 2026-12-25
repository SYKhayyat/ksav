// Footnotes in the writing view: the body box shows a marker, the notes box
// shows the note.
//
//   node test/rules/noteswriter.mjs
//
// The owner's report: "there is a note box, which shows the first line, and is
// not wysiwyg, and a base box, which is wysiwyg, but still has part of the fn
// text on bottom" — and "still no wysiwyg for footnotes". So, starting from the
// layout a new user gets (the derived one: body beside a notes box) and from
// UAT.ksav:
//
//   - every note is whole in the notes box, its markup drawn (bold, lists,
//     headings) and never raw, and typing in it edits the document;
//   - the body box holds only the marker: no note text, for inline, multi-line,
//     deferred, unclosed, nested and in-list notes, including when the note is
//     scrolled into view from off screen;
//   - UAT.org lines 9-10 still work in the notes box: Ctrl+Enter makes a new
//     paragraph inside a note, and Enter in a footnote inside a list does not
//     write a literal list-item command.

import { readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { fileMenu, openWindow } from "./window.mjs";
import { openApp } from "../pageserve.mjs";
import { dirOf } from "../../tools/paths.mjs";

const HERE = dirOf(import.meta.url);
const REPO = path.resolve(HERE, "..", "..", "..", "..");
const UAT = readFileSync(path.join(REPO, "UAT.ksav"), "utf8");

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `noteswriter · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} noteswriter · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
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

const count = (s, sub) => s.split(sub).length - 1;

/** Open a document as a new user does, then reload into its derived layout. */
async function openDerived(app, name, text, sentinel) {
  const win = await openWindow(app, { width: 1440, height: 900, init: [PICK_FILE] });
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
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
    delete s.tabs;
    delete s.panes;
    localStorage.setItem("ksav.settings", JSON.stringify(s));
  });
  await page.reload({ waitUntil: "load" });
  await page.locator(".cm-content").first().waitFor();
  await page.waitForFunction(() => document.querySelector("[data-pane] .cm-content")?.cmView, null, { timeout: 30_000 });
  await page.waitForFunction(() => document.querySelectorAll("[data-pane] .notes-box-head").length > 0, null, {
    timeout: 10_000,
  }).catch(() => {});
  await page.waitForTimeout(800);
  return win;
}

/** Both boxes as plain data. Run in the page. */
const PANES = () =>
  [...document.querySelectorAll("[data-pane]")].map((p) => {
    const cm = p.querySelector(".cm-content");
    const v = cm?.cmView?.rootView?.view;
    const inner = cm?.innerText ?? "";
    const html = cm?.innerHTML ?? "";
    const heading = p.querySelector(".pm-in-note");
    return {
      id: p.dataset.pane,
      notes: !!p.querySelector(".notes-box-head") || !!p.querySelector(".cm-notes-list"),
      text: cm?.textContent ?? "",
      inner,
      html,
      doc: v?.state.doc.toString() ?? "",
      fn: p.querySelectorAll(".pm-fn").length,
      bold: p.querySelectorAll(".pm-bold").length,
      bullets: p.querySelectorAll(".pm-bullet").length,
      headingStyle: heading ? Number(getComputedStyle(heading).fontWeight) || 0 : 0,
      styles: [...p.querySelectorAll(".cm-line")].map((l) => l.textContent),
    };
  });

/** Move the caret to the line that holds `phrase` in pane `which` (0 body, 1 notes). */
async function scrollTo(page, which, phrase) {
  await page.evaluate(
    ([which, phrase]) => {
      const panes = [...document.querySelectorAll("[data-pane]")].map((p) => ({
        notes: !!p.querySelector(".notes-box-head") || !!p.querySelector(".cm-notes-list"),
        v: p.querySelector(".cm-content")?.cmView?.rootView?.view,
      }));
      const p = panes.filter((x) => !!x.v).find((x) => x.notes === (which === "notes"));
      if (!p) return;
      const doc = p.v.state.doc.toString();
      const at = doc.indexOf(phrase);
      if (at < 0) return;
      const start = doc.lastIndexOf("#", at) >= 0 ? doc.lastIndexOf("#", at) : at;
      p.v.dispatch({ selection: { anchor: start }, scrollIntoView: true });
    },
    [which, phrase],
  );
  await page.waitForTimeout(300);
}

/** The editor views of both boxes: `notes` true for the notes box(es). */
const VIEWS = () =>
  [...document.querySelectorAll("[data-pane]")].map((p) => ({
    notes: !!p.querySelector(".notes-box-head") || !!p.querySelector(".cm-notes-list"),
    view: p.querySelector(".cm-content")?.cmView?.rootView?.view ?? null,
  }));

/**
 * A paste in `which` box, at the start of `word`: the user event a paste carries.
 *
 * The note index that redraws a notes box is the engine's answer and arrives
 * after the transaction, so wait for the box to show `want` rather than sample
 * it after a fixed pause — a slow engine left the box on its provisional list
 * and the check read a box that had not been told about the paste yet.
 */
async function pasteInto(page, which, word, text, want) {
  await page.evaluate(
    ([which, word, text]) => {
      const box = [...document.querySelectorAll("[data-pane]")]
        .map((p) => ({
          notes: !!p.querySelector(".notes-box-head") || !!p.querySelector(".cm-notes-list"),
          v: p.querySelector(".cm-content")?.cmView?.rootView?.view,
        }))
        .filter((x) => x.v)
        .find((x) => x.notes === (which === "notes"));
      if (!box) return;
      const at = box.v.state.doc.toString().indexOf(word);
      if (at < 0) return;
      box.v.focus();
      box.v.dispatch({
        changes: { from: at, insert: text },
        selection: { anchor: at + text.length },
        userEvent: "input.paste",
      });
    },
    [which, word, text],
  );
  if (want) {
    await page
      .waitForFunction(
        (w) => {
          const boxes = [...document.querySelectorAll("[data-pane]")]
            .filter((p) => p.querySelector(".notes-box-head") || p.querySelector(".cm-notes-list"))
            .map((p) => p.querySelector(".cm-content")?.innerText ?? "")
            .join("\n");
          return boxes.includes(w);
        },
        want,
        { timeout: 8000 },
      )
      .catch(() => {});
  }
  await page.waitForTimeout(200);
}

/** The caret in `which` box at the start of `word`, focused. */
async function caretAt(page, which, word) {
  await page.evaluate(
    ([which, word]) => {
      const box = [...document.querySelectorAll("[data-pane]")]
        .map((p) => ({
          notes: !!p.querySelector(".notes-box-head") || !!p.querySelector(".cm-notes-list"),
          v: p.querySelector(".cm-content")?.cmView?.rootView?.view,
        }))
        .filter((x) => x.v)
        .find((x) => x.notes === (which === "notes"));
      if (!box) return;
      const at = box.v.state.doc.toString().indexOf(word);
      if (at < 0) return;
      box.v.focus();
      box.v.dispatch({ selection: { anchor: at } });
    },
    [which, word],
  );
  await page.waitForTimeout(150);
}

/** Put the caret in the notes box at the start of `word` and focus it. */
async function caretInNotes(page, word) {
  await page.evaluate((word) => {
    const p = [...document.querySelectorAll("[data-pane]")].find(
      (x) => !!x.querySelector(".notes-box-head") || !!x.querySelector(".cm-notes-list"),
    );
    const v = p.querySelector(".cm-content").cmView.rootView.view;
    const at = v.state.doc.toString().indexOf(word);
    v.focus();
    v.dispatch({ selection: { anchor: at } });
  }, word);
  await page.waitForTimeout(150);
}

const bodyDoc = (page) =>
  page.evaluate(() => {
    const p = [...document.querySelectorAll("[data-pane]")].find(
      (x) => !x.querySelector(".notes-box-head") && !x.querySelector(".cm-notes-list"),
    );
    return p?.querySelector(".cm-content")?.cmView?.rootView?.view?.state.doc.toString() ?? "";
  });

const app = await testApp();
if (app.skip) {
  console.log(`✗ noteswriter: no app to open: ${app.skip}`);
  process.exit(1);
}

try {
  // ---- UAT.ksav: every note whole in the notes box, only markers in the body
  {
    const win = await openDerived(app, "UAT.ksav", UAT, "UAT Test Document");
    const { page, errors, close } = win;
    try {
      const notesInUat = [
        "This is a footnote at the page foot.",
        "This is an endnote collected at the end.",
        "הערה בעברית",
        "Margin note text.",
        "עיין רש״י",
        "תורה שבעל פה",
      ];
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const notes = panes.filter((p) => p.notes);
      const notesText = notes.map((p) => p.text).join("\n");
      record("UAT.ksav opens with a body box and its notes box(es)", !!body && notes.length > 0, panes.map((p) => p.id).join(", "));
      const missing = notesInUat.filter((t) => !notesText.includes(t));
      record("UAT.ksav: the notes box shows every note whole", missing.length === 0, missing.join(" | ") || notesText.slice(0, 120));
      record("UAT.ksav: the notes box shows no raw markup", !/#[^\s]/.test(notesText), notesText.slice(0, 120));
      // Scroll the body to each note, as a writer reading UAT does, and read the
      // line that stands there: it holds the marker and none of the note's words.
      let leaked = "";
      for (const text of notesInUat) {
        await scrollTo(page, "body", text);
        const seen = await page.evaluate(PANES);
        const bodySeen = seen.find((p) => !p.notes);
        if (bodySeen?.text.includes(text) || bodySeen?.inner.includes(text)) leaked ||= text;
        if (!bodySeen || bodySeen.fn < 1) leaked ||= `no marker for ${text}`;
      }
      record("UAT.ksav: the body box shows only the marker, at every note", leaked === "", leaked);
      record("UAT.ksav: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- a multi-line note with bold, a list and a heading inside it
  {
    const doc =
      "#כותרת1[פרק]\n\n" +
      "טקסט #הערה[שורה ראשונה\n#הדגשה[שנייה מודגשת]\n#רשימה(\n  פריט[אלף],\n  פריט[בית],\n)\n#כותרת_בהערה[כותרת פנימית]\nשורה אחרונה] סוף.";
    const win = await openDerived(app, "rich.ksav", doc, "שורה ראשונה");
    const { page, errors, close } = win;
    try {
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const notes = panes.find((p) => p.notes);
      record("notes box: the note is whole, not its first line", !!notes && ["שורה ראשונה", "שנייה מודגשת", "אלף", "בית", "כותרת פנימית", "שורה אחרונה"].every((w) => notes.inner.includes(w)), notes?.inner ?? "(no notes box)");
      record("notes box: bold is drawn, not written as markup", !!notes && notes.bold > 0 && !notes.text.includes("#הדגשה"), notes?.text.slice(0, 120));
      record("notes box: the list is bullets, not markup", !!notes && notes.bullets >= 2 && !notes.text.includes("#רשימה"), notes?.text.slice(0, 120));
      record("notes box: a heading inside the note is a heading", !!notes && notes.headingStyle >= 600 && notes.html.includes("pm-in-note"), `weight ${notes?.headingStyle}`);
      record("notes box: no command markup is shown", !!notes && !notes.text.includes("#"), notes?.text.slice(0, 160));
      record("body box: none of the note's text is in it", !!body && !body.text.includes("שורה ראשונה") && !body.text.includes("שורה אחרונה") && !body.text.includes("מודגשת"), body?.text.slice(0, 160));

      // Editable in place: type in the note's second line in the notes box.
      await caretInNotes(page, "שנייה מודגשת");
      await page.keyboard.insertText("נוסף");
      await page.waitForTimeout(300);
      const after = await page.evaluate(PANES);
      const bodyAfter = after.find((p) => !p.notes);
      const notesAfter = after.find((p) => p.notes);
      const docNow = await bodyDoc(page);
      record("notes box: typing in the note edits the document", docNow.includes("נוסףשנייה") || docNow.includes("שנייהנוסף") || docNow.includes("נוסף"), docNow.slice(docNow.indexOf("#הערה"), docNow.indexOf("#הערה") + 90));
      record("notes box: after typing, the note is still whole", !!notesAfter && notesAfter.inner.includes("שורה ראשונה") && notesAfter.inner.includes("שורה אחרונה") && notesAfter.inner.includes("נוסף"), notesAfter?.inner.slice(0, 120));
      record("body box: after typing in the notes box, no note text appears", !!bodyAfter && !bodyAfter.text.includes("נוסף") && !bodyAfter.text.includes("שורה ראשונה") && !bodyAfter.text.includes("שורה אחרונה"), bodyAfter?.text.slice(0, 160));
      record("nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- deferred, nested, unclosed and in-list notes
  for (const [name, doc, sentinel, texts, bodyProse] of [
    [
      "deferred",
      'ראש #הערה_בשם("1") סוף.\n\n#גוף_הערה("1")[שורה ראשונה\nשורה שנייה]',
      "ראש",
      ["שורה ראשונה", "שורה שנייה"],
      ["שורה ראשונה", "שורה שנייה"],
    ],
    [
      "nested",
      "פתיחה #הערה[חיצונית #הערה[פנימית] עוד] סוף.",
      "פתיחה",
      ["חיצונית", "פנימית", "עוד"],
      ["חיצונית", "פנימית", "עוד"],
    ],
    [
      "unclosed",
      "פתיחה #הערה[לא נסגר מילים",
      "פתיחה",
      ["לא נסגר מילים"],
      ["לא נסגר מילים"],
    ],
    [
      "in-list",
      "פתיחה\n#רשימה(\n  פריט[א #הערה[הערה פנימית] ב],\n)\nסוף.",
      "פתיחה",
      ["הערה פנימית"],
      ["הערה פנימית"],
    ],
    [
      "blank-line",
      "פתיחה #הערה[שורה ראשונה\n\nשורה שנייה] סוף.",
      "פתיחה",
      ["שורה ראשונה", "שורה שנייה"],
      ["שורה ראשונה", "שורה שנייה"],
    ],
    [
      "in-table",
      "פתיחה\n#טבלה(\n  עמודות: 2,\n  תא[א #הערה[גוף בטבלה] ב],\n  תא[ג],\n)\nסוף.",
      "פתיחה",
      ["גוף בטבלה"],
      ["גוף בטבלה"],
    ],
    [
      "table-in-note",
      "פתיחה #הערה[לפני #טבלה(עמודות: 2, תא[א], תא[ב]) אחרי] סוף.",
      "פתיחה",
      ["לפני", "אחרי", "א", "ב"],
      ["לפני", "אחרי", "א", "ב"],
    ],
    [
      "table-block-in-note",
      "פתיחה #הערה[לפני\n#טבלה(\n  עמודות: 2,\n  תא[א],\n  תא[ב],\n)\nאחרי] סוף.",
      "פתיחה",
      ["לפני", "אחרי", "א", "ב"],
      ["לפני", "אחרי", "א", "ב"],
    ],
    [
      "nested-table-in-note",
      "טקסט #הערה[לפני\n#טבלה(\n  עמודות: 2,\n  תא[א #הערה[פנימית] ב],\n  תא[ב],\n)\nאחרי] סוף.",
      "טקסט",
      ["לפני", "אחרי", "א", "ב", "פנימית"],
      ["לפני", "אחרי", "א", "ב", "פנימית"],
    ],
    [
      "in-heading",
      "#כותרת1[פרק #הערה[הערה בכותרת]]\nסוף.",
      "פרק",
      ["הערה בכותרת"],
      ["הערה בכותרת"],
    ],
    [
      "channels",
      'א #הערתסיום[סיום] ב #הערת_גיליון[צד] ג #הערת_ימין[ימין] ד #הערה(ערוץ: "סוף")[ערוץ] ה #הערה_זרם("זרם")[זרם] ו #fnote[אנגלית] ז #endnote[אנגלית סיום] ח #sidenote[אנגלית צד] ט #הערת_שמאל[שמאל] י #הערת_מקור[מקור] כ #הערת_תוכן[תוכן] ל #מראה_מקום[מראה] מ #הערה_ב[דרגה] נ #tier2[אנגלית דרגה]',
      "אנגלית סיום",
      ["סיום", "צד", "ימין", "ערוץ", "זרם", "אנגלית", "אנגלית סיום", "אנגלית צד", "שמאל", "מקור", "תוכן", "מראה", "דרגה"],
      ["סיום", "צד", "ימין", "ערוץ", "זרם", "אנגלית", "אנגלית סיום", "אנגלית צד", "שמאל", "מקור", "תוכן", "מראה", "דרגה"],
    ],
    [
      "long-line",
      `פתיחה #הערה[${Array.from({ length: 40 }, (_, i) => `מילה${i}`).join(" ")}] סוף.`,
      "פתיחה",
      ["מילה0", "מילה39"],
      ["מילה0", "מילה39"],
    ],
  ]) {
    const win = await openDerived(app, `${name}.ksav`, doc, sentinel);
    const { page, errors, close } = win;
    try {
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const notes = panes.filter((p) => p.notes);
      const notesText = notes.map((p) => p.inner).join("\n");
      record(`${name}: notes box shows the note whole`, texts.every((t) => notesText.includes(t)) && !notesText.includes("#הערה[") && !notesText.includes("#טבלה"), `missing ${JSON.stringify(texts.filter((t) => !notesText.includes(t)))} in ${notes.length} boxes: ${JSON.stringify(notes.map((p) => p.inner.slice(0, 40)))}`);
      record(`${name}: body box has no note text`, !!body && bodyProse.every((t) => !body.text.includes(t)) && !body.inner.includes("#הערה"), body?.text.slice(0, 160));
      record(`${name}: nothing threw`, errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- a bracket on the next line is not a note, in either box
  {
    const doc = "פתיחה\n#הערה\n[לא הערה] סוף.";
    const win = await openDerived(app, "nextline.ksav", doc, "פתיחה");
    const { page, errors, close } = win;
    try {
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      record("next-line bracket: the body box treats it as plain text, not a chip", !!body && body.fn === 0 && body.text.includes("#הערה") && body.text.includes("[לא הערה]"), body?.text.slice(0, 120));
      record("next-line bracket: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- a saved window with a notes box: the box is drawn before the engine's
  // note index lands and has to draw again when it does
  {
    const doc = "פתיחה #הערה[שורה ראשונה\n#הדגשה[שנייה מודגשת]] סוף.";
    const win = await openDerived(app, "reopen.ksav", doc, "שורה ראשונה");
    const { page, errors, close } = win;
    try {
      await page.reload({ waitUntil: "load" });
  await page.locator(".cm-content").first().waitFor();
      await page.waitForFunction(() => document.querySelector("[data-pane] .cm-content")?.cmView, null, { timeout: 30_000 });
      await page.waitForTimeout(1500);
      const panes = await page.evaluate(PANES);
      const notes = panes.find((p) => p.notes);
      record(
        "reopened: the notes box is drawn, not raw, once the answer lands",
        !!notes && notes.inner.includes("שורה ראשונה") && notes.inner.includes("שנייה מודגשת") && !notes.text.includes("#הדגשה") && notes.bold > 0,
        notes?.text.slice(0, 160),
      );
      record("reopened: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- a note far below the fold, reached by scrolling
  {
    const filler = Array.from({ length: 120 }, (_, i) => `שורה ${i} טקסט רגיל.`).join("\n");
    const doc = `${filler}\n\nסוף #הערה[שורה ראשונה של הערה רחוקה\nשורה שנייה של הערה רחוקה\nשורה שלישית] כאן.\n\n${filler}`;
    const win = await openDerived(app, "far.ksav", doc, "שורה 0 טקסט");
    const { page, errors, close } = win;
    try {
      const before = await page.evaluate(PANES);
      const bodyBefore = before.find((p) => !p.notes);
      record("off-screen note: absent from the body's first screen", !!bodyBefore && !bodyBefore.text.includes("שורה ראשונה של הערה רחוקה"));
      await scrollTo(page, "body", "שורה ראשונה של הערה רחוקה");
      const after = await page.evaluate(PANES);
      const bodyAfter = after.find((p) => !p.notes);
      const notesAfter = after.find((p) => p.notes);
      record(
        "off-screen note: scrolled to, the body box still shows only the marker",
        !!bodyAfter && bodyAfter.fn >= 1 && !bodyAfter.text.includes("שורה ראשונה של הערה רחוקה") && !bodyAfter.text.includes("שורה שנייה של הערה רחוקה") && !bodyAfter.text.includes("שורה שלישית"),
        `${bodyAfter?.fn} marker(s); ${bodyAfter?.text.slice(0, 120)}`,
      );
      record(
        "off-screen note: the notes box shows all of it",
        !!notesAfter && ["שורה ראשונה של הערה רחוקה", "שורה שנייה של הערה רחוקה", "שורה שלישית"].every((t) => notesAfter.inner.includes(t)),
        notesAfter?.inner.slice(0, 160),
      );
      record("off-screen note: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- UAT.org lines 9-10, in the notes box of the derived layout
  {
    const doc = "טקסט #הערה[אחת שתיים] סוף.\n\n#רשימה(\n  פריט[דבר #הערה[הערה פנימית] עוד],\n)\n";
    const win = await openDerived(app, "uat9-10.ksav", doc, "טקסט");
    const { page, errors, close } = win;
    try {
      await caretInNotes(page, "שתיים");
      const before = await bodyDoc(page);
      await page.keyboard.press("Control+Enter");
      await page.waitForTimeout(300);
      const after = await bodyDoc(page);
      const bodyOfPara = after.slice(after.indexOf("#הערה["), after.indexOf("] סוף") + 1);
      record(
        "UAT 9: Ctrl+Enter in a note makes a new paragraph inside it",
        after !== before && count(after, "#הערה[") === 2 && bodyOfPara.includes("\n\n") && bodyOfPara.includes("אחת") && bodyOfPara.includes("שתיים"),
        JSON.stringify(after),
      );

      await caretInNotes(page, "פנימית");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(300);
      const list = await bodyDoc(page);
      record(
        "UAT 10: Enter in a footnote inside a list writes no literal list item",
        count(list, "פריט") === 1 && /#הערה\[[^\]]*\n[^\]]*\]/u.test(list) && list.includes("#רשימה("),
        JSON.stringify(list),
      );
      record("UAT 9-10: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- undo, in whichever box the word was typed in
  {
    const doc = "פתיחה #הערה[שורה ראשונה\nשורה שנייה] סוף.";
    const win = await openDerived(app, "undo.ksav", doc, "שורה ראשונה");
    const { page, errors, close } = win;
    try {
      await caretAt(page, "notes", "שנייה");
      await page.keyboard.insertText("נוסף");
      await page.waitForTimeout(400);
      const typed = await bodyDoc(page);
      record("undo: typing in the notes box reaches the document", typed.includes("נוסף"), typed.slice(0, 120));
      const shown = (await page.evaluate(PANES)).find((p) => p.notes);
      record(
        "undo: while typed, the notes box still shows the note whole",
        !!shown && shown.inner.includes("שורה ראשונה") && shown.inner.includes("נוסף") && shown.inner.includes("שנייה") && !shown.text.includes("#הערה"),
        shown?.inner.slice(0, 140),
      );

      await page.keyboard.press("Control+z");
      await page.waitForTimeout(500);
      const undone = await bodyDoc(page);
      const after = await page.evaluate(PANES);
      const bodyAfter = after.find((p) => !p.notes);
      const notesAfter = after.find((p) => p.notes);
      record("undo: the typing is taken back out of the document", !undone.includes("נוסף"), undone.slice(0, 120));
      record(
        "undo: the notes box shows the note whole again, drawn",
        !!notesAfter && notesAfter.inner.includes("שורה ראשונה") && notesAfter.inner.includes("שורה שנייה") && !notesAfter.text.includes("#הערה") && !notesAfter.text.includes("#"),
        notesAfter?.text.slice(0, 160),
      );
      record(
        "undo: the body box still holds only the marker",
        !!bodyAfter && bodyAfter.fn >= 1 && !bodyAfter.text.includes("שורה ראשונה") && !bodyAfter.text.includes("שורה שנייה"),
        bodyAfter?.text.slice(0, 140),
      );

      // The same in the body box: type in the prose after the note, undo it.
      await caretAt(page, "body", "סוף");
      const beforeBody = await bodyDoc(page);
      await page.keyboard.insertText("גוף");
      await page.waitForTimeout(300);
      const typedBody = await bodyDoc(page);
      await page.keyboard.press("Control+z");
      await page.waitForTimeout(500);
      const bodyUndone = await bodyDoc(page);
      const bodyState = (await page.evaluate(PANES)).find((p) => !p.notes);
      record("undo in the body: the typing is gone", typedBody !== beforeBody && bodyUndone === beforeBody, bodyUndone.slice(0, 120));
      record(
        "undo in the body: the note is still a marker and none of its text shows",
        !!bodyState && bodyState.fn >= 1 && !bodyState.text.includes("שורה ראשונה") && !bodyState.text.includes("שורה שנייה"),
        bodyState?.text.slice(0, 140),
      );
      record("undo: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- a paste: a note pasted into the prose, and markup pasted into a note
  {
    const doc = "פתיחה #הערה[שורה ראשונה\nשורה שנייה] סוף.";
    const win = await openDerived(app, "paste.ksav", doc, "שורה ראשונה");
    const { page, errors, close } = win;
    try {
      await pasteInto(page, "body", "פתיחה", "#הערה[מודבקת כאן] ", "מודבקת כאן");
      const afterBody = await page.evaluate(PANES);
      const body = afterBody.find((p) => !p.notes);
      const notes = afterBody.find((p) => p.notes);
      record(
        "paste in the body: the pasted note is a marker, its words are not in the body box",
        !!body && body.fn >= 2 && !body.text.includes("מודבקת כאן") && !body.inner.includes("מודבקת כאן"),
        body?.text.slice(0, 160),
      );
      record(
        "paste in the body: the pasted note is whole in the notes box",
        !!notes && notes.inner.includes("מודבקת כאן") && !notes.text.includes("#הערה"),
        notes?.inner.slice(0, 160),
      );

      // Markup pasted into a note in the notes box: the box must stay editable.
      await pasteInto(page, "notes", "שנייה", "#הדגשה[מודגש]", "מודגש");
      const afterNotes = await page.evaluate(PANES);
      const notes2 = afterNotes.find((p) => p.notes);
      const body2 = afterNotes.find((p) => !p.notes);
      record(
        "paste in the notes box: the markup is drawn, not written",
        !!notes2 && notes2.inner.includes("מודגש") && notes2.bold > 0 && !notes2.text.includes("#הדגשה"),
        notes2?.text.slice(0, 160),
      );
      record(
        "paste in the notes box: the note is still whole and the body still has only markers",
        !!notes2 && !!body2 && notes2.inner.includes("שורה ראשונה") && notes2.inner.includes("שנייה") && !body2.text.includes("מודגש") && !body2.text.includes("שורה ראשונה"),
        body2?.text.slice(0, 140),
      );
      record("paste: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- a note whose lines wrap, three of them
  {
    const line = (i) => `שורה ${i} ` + Array.from({ length: 24 }, (_, k) => `מלה${i}${k}`).join(" ");
    const doc = `פתיחה #הערה[${line(1)}\n${line(2)}\n${line(3)}] סוף.`;
    const win = await openDerived(app, "wrapped.ksav", doc, "מלה10");
    const { page, errors, close } = win;
    try {
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const notes = panes.find((p) => p.notes);
      const all = ["מלה10", "מלה123", "מלה223", "מלה323"];
      record(
        "wrapped: the whole multi-line note is in the notes box, last line included",
        !!notes && all.every((w) => notes.inner.includes(w)) && !notes.text.includes("#הערה"),
        notes?.inner.slice(0, 180),
      );
      record(
        "wrapped: none of it is in the body box",
        !!body && all.every((w) => !body.text.includes(w) && !body.inner.includes(w)) && body.fn >= 1,
        body?.text.slice(0, 160),
      );
      record("wrapped: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- a notes box scrolled down a long list of its own
  {
    const doc = Array.from({ length: 40 }, (_, i) => `טקסט ${i} #הערה[הערה ${i} ראשונה\nהערה ${i} שנייה] עוד ${i}.`).join("\n\n");
    const win = await openDerived(app, "manymany.ksav", doc, "טקסט 0");
    const { page, errors, close } = win;
    try {
      await scrollTo(page, "notes", "הערה 39 ראשונה");
      await scrollTo(page, "body", "הערה 39 ראשונה");
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const notes = panes.find((p) => p.notes);
      record(
        "scrolled notes box: the last note is whole once it is scrolled to",
        !!notes && notes.inner.includes("הערה 39 ראשונה") && notes.inner.includes("הערה 39 שנייה") && !notes.text.includes("#הערה"),
        notes?.inner.slice(0, 160),
      );
      record(
        "scrolled body box: the last note is a marker and none of its words",
        !!body && body.fn >= 1 && !body.text.includes("הערה 39 ראשונה") && !body.text.includes("הערה 39 שנייה"),
        body?.text.slice(0, 160),
      );
      record("scrolled notes box: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- the derived window of a document with two series: one notes box each
  {
    const doc = 'פתיחה #הערה[ערה ראשית] אמצע #הערה(ערוץ: "ביאור")[ביאור ראשון] סוף.';
    const win = await openDerived(app, "series.ksav", doc, "ערה ראשית");
    const { page, errors, close } = win;
    try {
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const boxes = panes.filter((p) => p.notes);
      const texts = boxes.map((b) => b.inner);
      record("two series: the window opens a notes box for each", boxes.length === 2, panes.map((p) => p.id).join(", "));
      record(
        "two series: each box shows its own note and not the other",
        texts.some((t) => t.includes("ערה ראשית") && !t.includes("ביאור ראשון")) &&
          texts.some((t) => t.includes("ביאור ראשון") && !t.includes("ערה ראשית")),
        texts.map((t) => t.slice(0, 60)).join(" | "),
      );
      record(
        "two series: neither box shows markup, and the body box holds only the markers",
        boxes.every((b) => !b.text.includes("#")) && !!body && body.fn >= 2 && !body.text.includes("ערה ראשית") && !body.text.includes("ביאור ראשון"),
        body?.text.slice(0, 160),
      );
      record("two series: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- the derived window of a document with notes on notes: a box for each depth
  //
  // Four levels (#484): one box per level, with no cap — the body, then a box
  // for the notes on the body and one for each level below it.
  {
    const doc = "פתיחה #הערה[רמה1 #הערה[רמה2 #הערה[רמה3 #הערה[רמה4] עוד3] עוד2] עוד1] סוף.";
    const win = await openDerived(app, "nestedbox.ksav", doc, "רמה1");
    const { page, errors, close } = win;
    try {
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const boxes = panes.filter((p) => p.notes);
      const texts = boxes.map((b) => b.inner);
      record("nested box: the window opens a notes box for each of the four levels", boxes.length === 4, panes.map((p) => p.id).join(", "));
      record(
        "nested box: the outer note is whole in the first box, the deeper ones drawn in it",
        texts.some((t) => ["רמה1", "רמה2", "רמה3", "רמה4", "עוד1", "עוד2", "עוד3"].every((w) => t.includes(w))),
        texts.map((t) => t.slice(0, 70)).join(" | "),
      );
      record(
        "nested box: the level-2 box shows the second level whole and not the first",
        texts.some((t) => t.includes("רמה2") && t.includes("רמה3") && t.includes("רמה4") && !t.includes("רמה1") && !t.includes("עוד1")),
        texts.map((t) => t.slice(0, 70)).join(" | "),
      );
      record(
        "nested box: the deeper levels have boxes of their own, and no box shows markup",
        boxes.every((b) => !b.text.includes("#")),
        texts.map((t) => t.slice(0, 70)).join(" | "),
      );
      record(
        "nested box: the body box holds only markers",
        !!body && body.fn === 1 && !body.text.includes("רמה1") && !body.text.includes("רמה2") && !body.text.includes("עוד1"),
        `${body?.fn ?? 0} marker(s); ${body?.text.slice(0, 160)}`,
      );

      // A caret in a note of one level decides what the box of the level below
      // shows: level 3 follows the caret in the level-2 box, and level 4 the
      // caret in the level-3 box.
      const caretIn = (only, not, phrase) =>
        page.evaluate(
          ([only, not, phrase]) => {
            const boxes = [...document.querySelectorAll("[data-pane]")].filter((p) => {
              const t = p.querySelector(".cm-content")?.innerText ?? "";
              return t.includes(only) && !t.includes(not);
            });
            const v = boxes[0]?.querySelector(".cm-content")?.cmView?.rootView?.view;
            const doc = v?.state.doc.toString() ?? "";
            const at = doc.indexOf(phrase);
            if (!v || at < 0) return false;
            v.dispatch({ selection: { anchor: at + 1 }, scrollIntoView: true });
            v.focus();
            return true;
          },
          [only, not, phrase],
        );
      const boxTexts = async () => (await page.evaluate(PANES)).filter((p) => p.notes).map((b) => b.inner);

      record("nested box: the level-2 box takes a caret in its own note", await caretIn("רמה2", "עוד1", "רמה2"));
      await page.waitForTimeout(400);
      const afterTwo = await boxTexts();
      record(
        "nested box: the level-3 box shows the notes on the level-2 note in view",
        afterTwo.some((t) => t.includes("רמה3") && t.includes("עוד3") && !t.includes("רמה2") && !t.includes("עוד2")),
        afterTwo.map((t) => t.slice(0, 70)).join(" | "),
      );

      record("nested box: the level-3 box takes a caret in its own note", await caretIn("עוד3", "עוד2", "רמה3"));
      await page.waitForTimeout(400);
      const afterThree = await boxTexts();
      record(
        "nested box: the level-4 box shows the notes on the level-3 note in view",
        afterThree.some((t) => t.includes("רמה4") && !t.includes("רמה3") && !t.includes("עוד3")),
        afterThree.map((t) => t.slice(0, 70)).join(" | "),
      );
      record("nested box: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- a space between the note command and its bracket: not a note, in either box
  {
    const doc = "פתיחה #הערה[אמיתית] אמצע #הערה [לא הצעה] סוף.\nועוד #הערה [לא נסגר\nשורה אחרונה של הגוף";
    const win = await openDerived(app, "spaced.ksav", doc, "לא הצעה");
    const { page, errors, close } = win;
    try {
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const notes = panes.find((p) => p.notes);
      record(
        "spaced bracket: the body box keeps the spaced calls as text, not as markers",
        !!body && body.fn === 1 && body.inner.includes("לא הצעה") && body.inner.includes("שורה אחרונה של הגוף"),
        body?.text.slice(0, 200),
      );
      record(
        "spaced bracket: the notes box lists only the note that is one",
        !!notes && notes.inner.includes("אמיתית") && !notes.inner.includes("לא הצעה") && !notes.inner.includes("שורה אחרונה"),
        JSON.stringify(panes.map((p) => [p.notes, p.inner.slice(0, 80)])),
      );
      record("spaced bracket: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- every alias of a note command, in both languages
  {
    const doc =
      "א #הערה[פשוטה] " +
      "ב #fnote[אנגלית פשוטה] " +
      "ג #הערה_א[דרגה אחת] " +
      "ד #tier1[אנגלית דרגה אחת] " +
      "ה #הערה_ב[שתיים] " +
      "ו #tier2[אנגלית שתיים] " +
      "ז #הערה_ג[שלוש] " +
      "ח #הערה_ד[ארבע] " +
      "ט #הערה_ה[חמש מיוחדת] " +
      "י #מדור_א[מדור אל] " +
      "כ #band2[אנגלית מדור שתיים] " +
      "ל #מדף_א[מדף אל] " +
      "מ #pageband[אנגלית דף] " +
      "נ #הערה_בדרגה(3)[בדרגה מפורשת] " +
      "ס #הערה_על_הערה[על הערה] " +
      "ע #subnote[אנגלית על הערה] " +
      "פ #הערת_מקור[מקורות] " +
      "צ #sourcenote_stream[אנגלית מקורות] " +
      "ק #הערת_תוכן[תוכן] " +
      "ר #contentnote[אנגלית תוכן] " +
      "ש #הערה_זרם(\"זרם\")[זרם] " +
      "ת #stream_note(\"זרם\")[אנגלית זרם]";
    const win = await openDerived(app, "aliases.ksav", doc, "פשוטה");
    const { page, errors, close } = win;
    try {
      const wanted = [
        "פשוטה",
        "אנגלית פשוטה",
        "דרגה אחת",
        "אנגלית דרגה אחת",
        "שתיים",
        "אנגלית שתיים",
        "שלוש",
        "ארבע",
        "חמש מיוחדת",
        "מדור אל",
        "אנגלית מדור שתיים",
        "מדף אל",
        "אנגלית דף",
        "בדרגה מפורשת",
        "על הערה",
        "אנגלית על הערה",
        "מקורות",
        "אנגלית מקורות",
        "תוכן",
        "אנגלית תוכן",
        "זרם",
        "אנגלית זרם",
      ];
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const notesText = panes.filter((p) => p.notes).map((p) => p.inner).join("\n");
      const missing = wanted.filter((w) => !notesText.includes(w));
      record("aliases: every note command the engine knows is in a notes box", missing.length === 0, missing.join(" | ") || notesText.slice(0, 120));
      record("aliases: no notes box shows markup", panes.filter((p) => p.notes).every((p) => !p.text.includes("#")), notesText.slice(0, 160));
      record(
        "aliases: the body box holds only markers for every one of them",
        !!body && body.fn >= 20 && wanted.every((w) => !body.text.includes(w)),
        `${body?.fn} marker(s); ${body?.text.slice(0, 160)}`,
      );
      record("aliases: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- the deferred note written in English
  {
    const doc = 'ראש #note_named("e1") סוף.\n\n#note_body("e1")[שורה ראשונה\nשורה שנייה]';
    const win = await openDerived(app, "deferred-en.ksav", doc, "ראש");
    const { page, errors, close } = win;
    try {
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const notesText = panes.filter((p) => p.notes).map((p) => p.inner).join("\n");
      record(
        "deferred (English): the notes box shows the body whole at the end of the file",
        notesText.includes("שורה ראשונה") && notesText.includes("שורה שנייה") && !notesText.includes("#note_body"),
        notesText.slice(0, 160),
      );
      record(
        "deferred (English): the body box holds no note prose",
        !!body && !body.text.includes("שורה ראשונה") && !body.text.includes("שורה שנייה") && body.fn >= 1,
        body?.text.slice(0, 160),
      );
      record("deferred (English): nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- several notes on one line, in both boxes
  {
    const doc = "פתיחה #הערה[ראשונה] #הערה[שנייה] #הערה[שלישית] אמצע #הערה[רביעית] סוף.";
    const win = await openDerived(app, "several.ksav", doc, "ראשונה");
    const { page, errors, close } = win;
    try {
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const notes = panes.filter((p) => p.notes);
      const notesText = notes.map((p) => p.inner).join("\n");
      const words = ["ראשונה", "שנייה", "שלישית", "רביעית"];
      record("several per line: every note is whole in the notes box", words.every((w) => notesText.includes(w)), notesText.slice(0, 180));
      record("several per line: no box shows markup", notes.every((n) => !n.text.includes("#")), notesText.slice(0, 180));
      record(
        "several per line: the body box holds only four markers and none of the words",
        !!body && body.fn >= 4 && words.every((w) => !body.text.includes(w) && !body.inner.includes(w)),
        `${body?.fn} marker(s); ${body?.text.slice(0, 180)}`,
      );
      record("several per line: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- a long note of many lines, in both boxes
  {
    const lines = Array.from({ length: 24 }, (_, i) => `שורה ${i + 1} של הערה ארוכה מאוד עם מלים רבות`);
    const doc = `פתיחה #הערה[${lines.join("\n")}] סוף.`;
    const win = await openDerived(app, "longnote.ksav", doc, "שורה 1 של");
    const { page, errors, close } = win;
    try {
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const notes = panes.filter((p) => p.notes);
      const notesText = notes.map((p) => p.inner).join("\n");
      record(
        "long multi-line: every line of the note is in the notes box",
        lines.every((line) => notesText.includes(line)) && !notesText.includes("#הערה"),
        `${notesText.length} chars; ${lines.filter((line) => !notesText.includes(line)).slice(0, 2).join(" | ")}`,
      );
      record(
        "long multi-line: none of it is in the body box",
        !!body && body.fn >= 1 && lines.every((line) => !body.text.includes(line) && !body.inner.includes(line)),
        `${body?.fn} marker(s); ${body?.text.slice(0, 140)}`,
      );
      record("long multi-line: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- notes in a heading, a list and a table, all in one document
  {
    const doc =
      "#כותרת1[פרק #הערה[הערת כותרת]]\n" +
      "טקסט #הערה[הערת גוף] סוף.\n" +
      "#רשימה(\n  פריט[א #הערה[הערת רשימה] ב],\n)\n" +
      "#טבלה(\n  עמודות: 2,\n  תא[ג #הערה[הערת טבלה] ד],\n  תא[ה],\n)\n";
    const win = await openDerived(app, "places.ksav", doc, "הערת כותרת");
    const { page, errors, close } = win;
    try {
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const notes = panes.filter((p) => p.notes);
      const notesText = notes.map((p) => p.inner).join("\n");
      const words = ["הערת כותרת", "הערת גוף", "הערת רשימה", "הערת טבלה"];
      record("places: notes in a heading, a list and a table are whole in the notes box", words.every((w) => notesText.includes(w)), notesText.slice(0, 180));
      record("places: the notes box shows no markup", notes.every((n) => !n.text.includes("#")), notesText.slice(0, 180));
      record(
        "places: the body box holds markers only, none of the note words",
        !!body && body.fn >= 4 && words.every((w) => !body.text.includes(w) && !body.inner.includes(w)),
        `${body?.fn} marker(s); ${body?.text.slice(0, 180)}`,
      );
      record("places: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- closing the notes box leaves the body with its markers and no note text
  {
    const doc = "פתיחה #הערה[ראשונה\nשנייה] סוף.";
    const win = await openDerived(app, "closed.ksav", doc, "ראשונה");
    const { page, errors, close } = win;
    try {
      const before = await page.evaluate(PANES);
      const boxId = before.find((p) => p.notes)?.id;
      if (boxId) await page.click(`[data-pane="${boxId}"] .pane-close`);
      await page.waitForFunction(() => document.querySelectorAll("[data-pane]").length === 1, null, { timeout: 5000 }).catch(() => {});
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      record("closed: the notes box is gone", panes.length === 1 && panes.every((p) => !p.notes), panes.map((p) => p.id).join(", "));
      record(
        "closed: the body box still holds only the marker and none of the note text",
        !!body && body.fn >= 1 && body.text.includes("פתיחה") && body.text.includes("סוף") && !body.text.includes("ראשונה") && !body.text.includes("שנייה"),
        body?.text.slice(0, 160),
      );
      record("closed: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- resizing the window keeps the notes box whole and the body free of note text
  {
    const doc = "פתיחה #הערה[שורה ראשונה\nשורה שנייה] סוף.";
    const win = await openDerived(app, "resized.ksav", doc, "שורה ראשונה");
    const { page, errors, close } = win;
    try {
      await page.setViewportSize({ width: 900, height: 650 });
      await page.waitForTimeout(500);
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const notes = panes.filter((p) => p.notes);
      const notesText = notes.map((p) => p.inner).join("\n");
      record(
        "resized: the notes box still shows the note whole",
        notes.length > 0 && notesText.includes("שורה ראשונה") && notesText.includes("שורה שנייה") && !notesText.includes("#הערה"),
        notesText.slice(0, 160),
      );
      record(
        "resized: the body box still shows only the marker",
        !!body && body.fn >= 1 && !body.text.includes("שורה ראשונה") && !body.text.includes("שורה שנייה"),
        body?.text.slice(0, 160),
      );
      record("resized: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- a click on a deferred note in the notes box goes to its marker, not its body
  {
    const doc = 'פתיחה #הערה_בשם("d1") סוף.\n\n#גוף_הערה("d1")[שורה ראשונה\nשורה שנייה]';
    const win = await openDerived(app, "deferredclick.ksav", doc, "שורה ראשונה");
    const { page, errors, close } = win;
    try {
      const coords = await page.evaluate(() => {
        const box = [...document.querySelectorAll("[data-pane]")].find(
          (p) => !!p.querySelector(".notes-box-head") || !!p.querySelector(".cm-notes-list"),
        );
        const w = document.createTreeWalker(box.querySelector(".cm-content"), NodeFilter.SHOW_TEXT);
        for (let n; (n = w.nextNode()); ) {
          const i = n.data.indexOf("שורה ראשונה");
          if (i < 0) continue;
          const r = document.createRange();
          r.setStart(n, i + 1);
          r.setEnd(n, i + 2);
          const b = r.getBoundingClientRect();
          return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        }
        return null;
      });
      if (coords) await page.mouse.click(coords.x, coords.y);
      await page.waitForTimeout(400);
      const after = await page.evaluate(() => {
        const body = [...document.querySelectorAll("[data-pane]")].find(
          (p) => !p.querySelector(".notes-box-head") && !p.querySelector(".cm-notes-list"),
        );
        const v = body?.querySelector(".cm-content")?.cmView?.rootView?.view;
        return {
          head: v?.state.selection.main.head ?? -1,
          doc: v?.state.doc.toString() ?? "",
          lit: [...document.querySelectorAll('[data-pane] .note-chip-lit')].map((c) => c.textContent).join(""),
        };
      });
      const markerEnd = after.doc.indexOf('#הערה_בשם("d1")') + '#הערה_בשם("d1")'.length;
      record(
        "deferred click: the body caret is just past the marker in the prose",
        after.head === markerEnd,
        `${after.head} vs ${markerEnd}`,
      );
      record("deferred click: the chip is lit", after.lit.length > 0, after.lit);
      record("deferred click: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- the first note typed into an empty document appears at once
  {
    const win = await openWindow(app, { width: 1440, height: 900, init: [PICK_FILE] });
    const { page, errors, close } = win;
    try {
      await page.evaluate(() => {
        window.__pick = { name: "empty.ksav", bytes: [] };
      });
      await fileMenu(page, "open");
      await page.waitForFunction(
        () => {
          const v = document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view;
          return !!v && v.state.doc.length === 0;
        },
        null,
        { timeout: 20_000 },
      );
      await page.waitForTimeout(500);
      await page.evaluate(() => {
        document.querySelector("[data-pane] .cm-content").cmView.rootView.view.focus();
      });
      await page.keyboard.type("#הערה[");
      await page.waitForFunction(
        () => document.querySelectorAll("[data-pane] .notes-box-head, [data-pane] .cm-notes-list").length > 0,
        null,
        { timeout: 8_000 },
      );
      await page.waitForTimeout(200);
      await page.keyboard.insertText("שלום עולם");
      await page.waitForTimeout(500);
      const panes = await page.evaluate(PANES);
      const body = panes.find((p) => !p.notes);
      const notes = panes.find((p) => p.notes);
      record(
        "first note: the notes box shows it whole at once",
        !!notes && notes.inner.includes("שלום עולם") && !notes.text.includes("#הערה"),
        notes?.inner.slice(0, 120) ?? "(no notes box)",
      );
      record(
        "first note: the body box holds only the marker",
        !!body && body.fn >= 1 && !body.text.includes("שלום עולם"),
        `${body?.fn} marker(s); ${body?.text.slice(0, 120)}`,
      );
      record("first note: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- a mark on an anchor (or another note) does not show in a note's words
  {
    const doc =
      "#הדגשה[מודגש עם #הערה[הערה בתוך הדגשה]]\n\n" +
      "#הערה[רגילה עם #הדגשה[מודגש פנימי]]";
    const win = await openDerived(app, "marks.ksav", doc, "הערה בתוך הדגשה");
    const { page, errors, close } = win;
    try {
      const weight = await page.evaluate(() => {
        const p = [...document.querySelectorAll("[data-pane]")].find(
          (x) => !!x.querySelector(".notes-box-head") || !!x.querySelector(".cm-notes-list"),
        );
        const w = document.createTreeWalker(p.querySelector(".cm-content"), NodeFilter.SHOW_TEXT);
        for (let n; (n = w.nextNode()); ) {
          if (n.data.includes("הערה בתוך הדגשה")) return getComputedStyle(n.parentElement).fontWeight;
        }
        return "missing";
      });
      const panes = await page.evaluate(PANES);
      const notes = panes.find((p) => p.notes);
      record("note marks: an anchor's bold does not show in the note's box", weight === "400", `weight ${weight}`);
      record(
        "note marks: a mark inside the note itself is still drawn",
        !!notes && notes.bold > 0 && !notes.text.includes("#הדגשה"),
        notes?.text.slice(0, 140),
      );
      record("note marks: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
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
