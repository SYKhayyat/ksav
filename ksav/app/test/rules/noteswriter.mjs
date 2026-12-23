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
  await page.reload({ waitUntil: "networkidle" });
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
      "in-heading",
      "#כותרת1[פרק #הערה[הערה בכותרת]]\nסוף.",
      "פרק",
      ["הערה בכותרת"],
      ["הערה בכותרת"],
    ],
    [
      "channels",
      'א #הערתסיום[סיום] ב #הערת_גיליון[צד] ג #הערת_ימין[ימין] ד #הערה(ערוץ: "סוף")[ערוץ] ה #הערה_זרם("זרם")[זרם] ו #fnote[אנגלית] ז #endnote[אנגלית סיום] ח #sidenote[אנגלית צד] ט #הערת_שמאל[שמאל] י #הערת_מקור[מקור] כ #הערת_תוכן[תוכן] ל #מראה_מקום[מראה] מ #הערה_ב[דרגה] נ #tier2[אנגלית דרגה]',
      "אנגלית",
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
      record(`${name}: notes box shows the note whole`, texts.every((t) => notesText.includes(t)) && !notesText.includes("#הערה["), notesText.slice(0, 140));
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
      await page.reload({ waitUntil: "networkidle" });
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
} finally {
  await app.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`  ${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
