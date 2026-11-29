// A box that shows a list of notes, driven in the real window.
//
// `narrowing.test.mjs` proves the pieces, the refusal between them and the
// block ranges on a bare `EditorState`. This file proves what a writer sees:
// "the notes" opens from the ⊞ menu as the bodies under their headers and
// nothing else, typing in one lands in the document, typing between them is
// refused with a sentence, and the caret moving in the leader lights the note
// it is in.
//
// The engine is not needed — the box is the editor's own work — so this runs
// on either bundle.

import { check, ok, notOk } from "./harness.mjs";
import { openApp } from "./pageserve.mjs";

const DOC = "פתיחה #הערה[ראשונה] אמצע.\nשורה בלי הערות.\nועוד #הערה[שנייה] סוף.";

const VIEWS = () =>
  [...document.querySelectorAll("[data-pane] .cm-content")].map((c) => c.cmView?.rootView?.view).filter(Boolean);

const READ = (VIEWS_SRC) => {
  const views = new Function(`return (${VIEWS_SRC})()`)();
  return {
    docs: views.map((v) => v.state.doc.toString()),
    shown: [...document.querySelectorAll("[data-pane] .cm-content")].map((c) => c.textContent),
    heads: [...document.querySelectorAll("[data-pane] .notes-box-head")].map((h) => h.textContent),
    lit: [...document.querySelectorAll("[data-pane] .notes-box-caret")].map((h) => h.textContent),
    crash: !!document.getElementById("crash-panel"),
    status: document.getElementById("status")?.textContent ?? "",
  };
};

export async function run() {
  const app = await openApp();
  if (app.skip) {
    console.log(`SKIPPED notesbox: ${app.skip}`);
    return;
  }
  const { page, close } = app;
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message)));
  const read = () => page.evaluate(READ, VIEWS.toString());
  const inView = (i, fn, arg) =>
    page.evaluate(
      ([src, i, fnSrc, arg]) => new Function("v", "arg", `return (${fnSrc})(v, arg)`)(new Function(`return (${src})()`)()[i], arg),
      [VIEWS.toString(), i, fn.toString(), arg],
    );
  try {
    await inView(0, (v, doc) => {
      v.focus();
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: doc }, selection: { anchor: 0 } });
    }, DOC);

    const id = await page.evaluate(() => document.querySelector("[data-pane] .cm-content").closest("[data-pane]").dataset.pane);
    await page.click(`[data-pane="${id}"] [data-pane-act="open-box"]`);
    await page.click(`[data-open-scope='{"part":"notes"}']`);
    await page.click('[data-open-mode="source"]');
    await page.waitForFunction(() => document.querySelectorAll("[data-pane] .cm-content").length === 2, null, { timeout: 5000 });
    const opened = await read();
    check("both panes hold the same document", opened.docs[1], opened.docs[0]);
    check("the box has a header per note", opened.heads.length, 2);
    ok("the box shows both bodies", opened.shown[1].includes("ראשונה") && opened.shown[1].includes("שנייה"), opened.shown[1]);
    notOk("…and none of the text between them", /פתיחה|אמצע|שורה בלי|סוף/.test(opened.shown[1]), opened.shown[1]);

    // Typed in the second note, read in the primary.
    await inView(1, (v, doc) => {
      v.focus();
      v.dispatch({ selection: { anchor: doc.indexOf("שנייה") + 2 } });
    }, DOC);
    await page.keyboard.insertText("חדש");
    const typed = await read();
    ok("what is typed in the list lands inside that note", typed.docs[0].includes("#הערה[שנחדשייה]"), typed.docs[0]);

    // An edit that reaches between two notes is refused, with a sentence.
    const before = typed.docs[0];
    await inView(1, (v) => {
      const d = v.state.doc.toString();
      v.dispatch({ changes: { from: d.indexOf("ראשונה"), to: d.indexOf("שנ") + 1, insert: "" } });
    });
    const refused = await read();
    check("an edit across two notes changes nothing", refused.docs[0], before);
    ok("…and the status says why", refused.status.length > 0, refused.status);

    // The leader's caret, in the first note: the list lights it.
    await inView(0, (v) => {
      v.focus();
      v.dispatch({ selection: { anchor: v.state.doc.toString().indexOf("ראשונה") + 1 } });
    });
    await page.waitForFunction(() => document.querySelectorAll("[data-pane] .notes-box-caret").length > 0, null, { timeout: 3000 }).catch(() => {});
    const lit = await read();
    check("the leader's caret lights its note in the list", lit.lit.join(""), "ראשונה");

    notOk("nothing crashed", lit.crash);
    check("no page errors on the way", errors, []);
  } finally {
    await close();
  }
}
