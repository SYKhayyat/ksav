// A box that shows one note, driven in the real window.
//
// `narrowing.test.mjs` proves the span, the refusal and the decorations on a
// bare `EditorState`; `modeline.test.mjs` proves the picker offers the scope and
// the pin it writes. Neither proves the thing a writer sees: that *this note*
// opens from the ⊞ menu, that what is typed in the box lands in the document the
// other pane shows, and that deleting the marker over there turns the box into a
// sentence rather than a stack trace. Those three are this file.
//
// The engine is not needed — the box is the editor's own work — so this runs
// on either bundle.

import { check, ok, notOk } from "./harness.mjs";
import { ONE_SOURCE, openApp } from "./pageserve.mjs";

const DOC = "פתיחה #הערה[גוף ההערה] סוף.";

/** The `EditorView` of the n-th pane in the window (0 is the first drawn). */
const VIEWS = () =>
  [...document.querySelectorAll("[data-pane] .cm-content")].map((c) => c.cmView?.rootView?.view).filter(Boolean);

const READ = (VIEWS_SRC) => {
  const views = new Function(`return (${VIEWS_SRC})()`)();
  return {
    panes: document.querySelectorAll("[data-pane]").length,
    docs: views.map((v) => v.state.doc.toString()),
    shown: [...document.querySelectorAll("[data-pane] .cm-content")].map((c) => c.textContent),
    gone: [...document.querySelectorAll("[data-pane] .note-box-gone")].map((g) => g.textContent),
    crash: !!document.getElementById("crash-panel"),
    status: document.getElementById("status")?.textContent ?? "",
  };
};

export async function run() {
  const app = await openApp({ panes: ONE_SOURCE, engine: true });
  if (app.skip) {
    console.log(`SKIPPED notebox: ${app.skip}`);
    // A skip is not a pass: say what was absent, and check that is what it is.
    ok("notebox: the window this file drives needs a built application and a browser — the skip names what was absent", /no dist\/|chrom|browser/iu.test(app.skip), app.skip);
    return;
  }
  const { page, close } = app;
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message)));
  const read = () => page.evaluate(READ, VIEWS.toString());
  try {
    // The document, and the caret inside the note's body.
    await page.evaluate(
      ([src, doc]) => {
        const v = new Function(`return (${src})()`)()[0];
        v.focus();
        v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: doc }, selection: { anchor: doc.indexOf("ההערה") } });
      },
      [VIEWS.toString(), DOC],
    );
    const before = await read();
    check("one pane holds the document", before.docs, [DOC]);

    // The window may already hold more than one box (a preview beside the
    // source); the ⊞ that matters is the one on the pane holding the editor.
    const id = await page.evaluate(() => document.querySelector("[data-pane] .cm-content").closest("[data-pane]").dataset.pane);
    // The note at the caret is the engine's note index now (#443): until the
    // first answer lands the picker has no note to pin and refuses. Ask again
    // as it does in a writer's window that was open for a moment longer.
    let modes = 0;
    for (let attempt = 0; attempt < 50 && !modes; attempt++) {
      await page.click(`[data-pane="${id}"] [data-pane-act="open-box"]`);
      await page.click('[data-open-scope="this-note"]');
      await page.waitForTimeout(100);
      modes = await page.locator("[data-open-mode]").count();
    }
    await page.click('[data-open-mode="source"]');
    await page.waitForFunction(() => document.querySelectorAll("[data-pane] .cm-content").length === 2, null, { timeout: 5000 });
    // The box is drawn at once and narrowed when the note index the narrowing
    // reads has landed; wait for that state before measuring it.
    await page
      .waitForFunction(
        () => document.querySelectorAll("[data-pane] .cm-content")[1]?.textContent === "גוף ההערה",
        null,
        { timeout: 5000 },
      )
      .catch(() => {});
    const opened = await read();
    check("the box opened beside it", opened.panes, before.panes + 1);
    ok("the note was pinned in the document, once", (opened.docs[0].match(/מזהה: "n[0-9a-f]{5}"/g) ?? []).length === 1, opened.docs[0]);
    check("both panes hold the same document", opened.docs[1], opened.docs[0]);
    check("the box shows the note's body and nothing else", opened.shown[1], "גוף ההערה");

    // Typed in the box, read in the primary.
    await page.evaluate((src) => new Function(`return (${src})()`)()[1].focus(), VIEWS.toString());
    await page.keyboard.insertText("חדש ");
    await page
      .waitForFunction(
        () => document.querySelectorAll("[data-pane] .cm-content")[1]?.textContent.includes("חדש"),
        null,
        { timeout: 5000 },
      )
      .catch(() => {});
    const typed = await read();
    ok("what is typed in the box is in the primary", typed.docs[0].includes("חדש "), typed.docs[0]);
    ok("…inside the note", /\[[^\]]*חדש [^\]]*\]/.test(typed.docs[0]), typed.docs[0]);
    ok("…and the box still shows only the note", typed.shown[1].includes("חדש") && !typed.shown[1].includes("פתיחה"), typed.shown[1]);

    // The marker deleted in the primary: the box says so, and refuses.
    await page.evaluate((src) => {
      const v = new Function(`return (${src})()`)()[0];
      const d = v.state.doc.toString();
      v.dispatch({ changes: { from: d.indexOf("#הערה"), to: d.indexOf("]") + 1 } });
    }, VIEWS.toString());
    // The box hears of it from the engine, a moment later.
    await page.waitForSelector("[data-pane] .note-box-gone", { timeout: 5000 }).catch(() => {});
    const gone = await read();
    check("the note is out of the document", gone.docs[0], "פתיחה  סוף.");
    check("the box says the note is gone", gone.gone.length, 1);
    ok("…in words", gone.gone[0]?.length > 0, gone.gone);
    await page.evaluate((src) => new Function(`return (${src})()`)()[1].focus(), VIEWS.toString());
    await page.keyboard.insertText("x");
    const refused = await read();
    check("typing in a gone box changes nothing", refused.docs[0], gone.docs[0]);
    notOk("and nothing crashed", refused.crash);
    check("no page errors on the way", errors, []);
  } finally {
    await close();
  }
}
