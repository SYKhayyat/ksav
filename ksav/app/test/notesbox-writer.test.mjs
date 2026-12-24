// The notes box as the derived layout opens it: the body in writer mode, the
// notes beside it in writer mode, following by scroll. Driven in the real window.
//
// `notesbox.test.mjs` proves the list on a source pane. This file proves what a
// reader of the notes box was let down by (UAT, 2026-12-07):
//
// - a note's own markup (`#הדגשה`, `#נטוי`) drew raw in the box, because the box
//   masked everything inside a note as if it were a collapsed chip;
// - the whole source paragraph lit, every note in it, through the editor-wide
//   active-line band, and the tag dimming greyed the other notes;
// - a caret in the body's *text* lit nothing, so the box seemed not to follow;
// - a click on a note in the box went nowhere in the body;
// - the box carried a "⊡ untitled heading ×" widen chip, and the context bar
//   called a caret in a note "list · item 1/1".

import { check, ok, notOk } from "./harness.mjs";
import { openApp } from "./pageserve.mjs";

const L = (id, view, link) => ({ kind: "leaf", id, view, link: link ?? { leader: null, mode: "unlinked" }, scrollTop: 0 });
const PANES = {
  kind: "split",
  id: "s1",
  dir: "row",
  frac: 0.65,
  a: L("p1", { scope: { part: "body" }, mode: "writer" }),
  b: L("p2", { scope: { part: "notes", depth: 1 }, mode: "writer" }, { leader: "p1", mode: "scroll" }),
};

const DOC = `= פרק

פסקה עם הערה #הערה[ראשונה עם #הדגשה[מודגש] בתוכה.] ועוד מילים #הערה[שנייה, #נטוי[נטויה].] ושלישית #הערה[שלישית.] בסוף.

פסקה אחרת #הערה[רביעית.] סוף.

#כותרת2[משנה א#הערה[הערת כותרת]]
`;

const VIEW = (id) => document.querySelector(`[data-pane="${id}"] .cm-content`)?.cmView?.rootView?.view;

export async function run() {
  const app = await openApp({ panes: PANES, engine: true });
  if (app.skip) {
    console.log(`SKIPPED notesbox-writer: ${app.skip}`);
    // A skip is not a pass: say what was absent, and check that is what it is.
    ok("notesbox-writer: the window this file drives needs a built application and a browser — the skip names what was absent", /no dist\/|chrom|browser/iu.test(app.skip), app.skip);
    return;
  }
  const { page, close } = app;
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message)));
  await page.setViewportSize({ width: 1400, height: 900 });
  const read = () =>
    page.evaluate((viewSrc) => {
      const view = new Function("id", `return (${viewSrc})(id)`);
      const box = document.querySelector('[data-pane="p2"]');
      const styleOf = (text) => {
        const w = document.createTreeWalker(box.querySelector(".cm-content"), NodeFilter.SHOW_TEXT);
        for (let n; (n = w.nextNode()); ) {
          if (n.data.includes(text) && n.parentElement) {
            const st = getComputedStyle(n.parentElement);
            return { size: st.fontSize, weight: st.fontWeight };
          }
        }
        return null;
      };
      return {
        shown: box.querySelector(".cm-content").textContent,
        lit: [...box.querySelectorAll(".notes-box-caret")].map((h) => h.textContent).join(""),
        band: [...box.querySelectorAll(".cm-activeLine")].map((l) => getComputedStyle(l).backgroundColor),
        dim: [...box.querySelectorAll(".cm-line")].map((l) => getComputedStyle(l).opacity).filter((o) => o !== "1"),
        chip: [...document.querySelectorAll('[data-pane="p2"] [data-narrow]')].length,
        untitled: /untitled heading|כותרת ללא שם/u.test(document.body.innerText),
        lead: view("p1").state.selection.main.head,
        chipLit: [...document.querySelectorAll('[data-pane="p1"] .note-chip-lit')].map((c) => c.textContent).join(""),
        context: document.querySelector(".context-bar-label")?.textContent ?? "",
        bodyNoteStyle: styleOf("שלישית."),
        headNoteStyle: styleOf("הערת כותרת"),
        heads: [...box.querySelectorAll(".notes-box-head")].map((h) => ({ text: h.textContent, size: getComputedStyle(h).fontSize })),
      };
    }, VIEW.toString());
  // The screen point of `word` in pane `id`'s drawn text.
  const at = (id, word) =>
    page.evaluate(
      ([id, word]) => {
        const w = document.createTreeWalker(document.querySelector(`[data-pane="${id}"] .cm-content`), NodeFilter.SHOW_TEXT);
        for (let n; (n = w.nextNode()); ) {
          const i = n.data.indexOf(word);
          if (i < 0) continue;
          const r = document.createRange();
          r.setStart(n, i + 1);
          r.setEnd(n, i + 2);
          const b = r.getBoundingClientRect();
          return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        }
        return null;
      },
      [id, word],
    );
  try {
    await page.evaluate(
      ([viewSrc, doc]) => {
        const v = new Function("id", `return (${viewSrc})(id)`)("p1");
        v.focus();
        v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: doc }, selection: { anchor: 0 } });
      },
      [VIEW.toString(), DOC],
    );
    await page.waitForFunction(() => document.querySelectorAll('[data-pane="p2"] .notes-box-head').length === 5, null, { timeout: 5000 });
    const opened = await read();
    ok("the box draws a note's emphasis as emphasis", opened.shown.includes("מודגש") && opened.shown.includes("נטויה"), opened.shown);
    // #343: a note anchored in a heading is drawn as body text, and every
    // caption is the same small grey label with the same logical order.
    ok("both notes are in the box", !!opened.bodyNoteStyle && !!opened.headNoteStyle, JSON.stringify([opened.bodyNoteStyle, opened.headNoteStyle]));
    check("a note on a heading line draws at body size", opened.headNoteStyle?.size, opened.bodyNoteStyle?.size);
    check("…and at body weight", opened.headNoteStyle?.weight, opened.bodyNoteStyle?.weight);
    ok("every caption reads הערה N", opened.heads.every((h) => /^הערה \d+$/.test(h.text.trim())), JSON.stringify(opened.heads));
    check("every caption has one font size", new Set(opened.heads.map((h) => h.size)).size, 1);
    notOk("…never as raw markup", /#|הדגשה\[|נטוי\[/.test(opened.shown), opened.shown);
    check("the notes box has no widen chip", opened.chip, 0);
    check("…and nothing on screen calls it an untitled heading", opened.untitled, false);

    // A click on the second note: that note, and only it, lights.
    const second = await at("p2", "שנייה");
    ok("the second note is on screen", second !== null);
    await page.mouse.click(second.x, second.y);
    await page.waitForFunction(() => document.querySelector('[data-pane="p1"] .note-chip-lit'), null, { timeout: 3000 }).catch(() => {});
    // The context bar names the place from the engine's answer, a moment later.
    await page.waitForFunction(() => /הערה|[Nn]ote/.test(document.querySelector(".context-bar-label")?.textContent ?? ""), null, { timeout: 5000 }).catch(() => {});
    const clicked = await read();
    check("a click lights the note clicked, and no other", clicked.lit, "שנייה, נטויה.");
    ok("…with no paragraph-wide band behind the rest", clicked.band.every((c) => c === "rgba(0, 0, 0, 0)" || c === "transparent"), clicked.band);
    check("…and no note greyed out", clicked.dim, []);
    check("…and goes to it: the body's caret is just past that note", clicked.lead, DOC.indexOf("] ושלישית") + 1);
    check("…whose chip is lit in the body", clicked.chipLit, "2");
    ok("the context bar calls a caret in a note a note", !/רשימה|List/.test(clicked.context) && clicked.context.length > 0, clicked.context);

    // The body's caret in plain text beside a chip lights that chip's note.
    await page.evaluate(
      ([viewSrc, pos]) => {
        const v = new Function("id", `return (${viewSrc})(id)`)("p1");
        v.focus();
        v.dispatch({ selection: { anchor: pos }, userEvent: "select" });
      },
      [VIEW.toString(), DOC.indexOf("#הערה[שלישית")],
    );
    await page.waitForFunction(() => document.querySelector('[data-pane="p2"] .notes-box-caret')?.textContent === "שלישית.", null, { timeout: 3000 }).catch(() => {});
    const beside = await read();
    check("a body caret just before a chip lights that chip's note", beside.lit, "שלישית.");
    check("…and the chip gone to before is no longer lit", beside.chipLit, "");

    await page.evaluate(
      ([viewSrc, pos]) => new Function("id", `return (${viewSrc})(id)`)("p1").dispatch({ selection: { anchor: pos }, userEvent: "select" }),
      [VIEW.toString(), DOC.indexOf("ועוד מילים") + 2],
    );
    await page.waitForFunction(() => document.querySelector('[data-pane="p2"] .notes-box-caret')?.textContent?.startsWith("ראשונה"), null, { timeout: 3000 }).catch(() => {});
    check("a body caret in text lights the last note before it on its line", (await read()).lit, "ראשונה עם מודגש בתוכה.");

    // #350: F6 reaches the notes box from the keyboard, and Shift-F6 comes back.
    const boxed = () => page.evaluate(() => document.activeElement?.closest("[data-pane]")?.dataset.pane ?? "");
    await page.evaluate((viewSrc) => new Function("id", `return (${viewSrc})(id)`)("p1").focus(), VIEW.toString());
    await page.keyboard.press("F6");
    check("F6 moves the keyboard to the notes box", await boxed(), "p2");
    await page.keyboard.press("Shift+F6");
    check("…and Shift-F6 brings it back to the body", await boxed(), "p1");

    // #118: a marker clicked in the body goes to its note, and Esc comes back.
    await page.locator('[data-pane="p1"] .pm-fn').nth(2).click();
    await page.waitForFunction(() => document.activeElement?.closest("[data-pane]")?.dataset.pane === "p2", null, { timeout: 3000 }).catch(() => {});
    check("a click on a marker moves the keyboard to the notes box", await boxed(), "p2");
    check(
      "…with the caret at the end of that note",
      await page.evaluate((viewSrc) => new Function("id", `return (${viewSrc})(id)`)("p2").state.selection.main.head, VIEW.toString()),
      DOC.indexOf("שלישית.") + "שלישית.".length,
    );
    await page.keyboard.press("Escape");
    check("…and Esc returns to the body", await boxed(), "p1");

    check("no page errors on the way", errors, []);
  } finally {
    await close();
  }
}
