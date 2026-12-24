// A box that shows a list of notes, driven in the real window.
//
// `narrowing.test.mjs` proves the pieces, the refusal between them and the
// block ranges on a bare `EditorState`. This file proves what a writer sees:
// "the notes" opens from the ⊞ menu as the bodies under their headers and
// nothing else, typing in one lands in the document, typing between them is
// refused with a sentence, the caret moving in the leader lights the note it is
// in, and linked `aligned` each note stands level with its marker.
//
// The engine is not needed — the box is the editor's own work — so this runs
// on either bundle.

import { check, ok, notOk } from "./harness.mjs";
import { ONE_SOURCE, openApp } from "./pageserve.mjs";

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
  const app = await openApp({ panes: ONE_SOURCE, engine: true });
  if (app.skip) {
    console.log(`SKIPPED notesbox: ${app.skip}`);
    // A skip is not a pass: say what was absent, and check that is what it is.
    ok("notesbox: the window this file drives needs a built application and a browser — the skip names what was absent", /no dist\/|chrom|browser/iu.test(app.skip), app.skip);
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

    // Aligned: each note stands level with its marker, and the two scroll as
    // one page. Far apart, so the second header needs a pad to get there.
    const FAR = "פתיחה #הערה[ראשונה] אמצע.\n" + "שורה.\n".repeat(40) + "ועוד #הערה[שנייה] סוף.\n" + "שורה.\n".repeat(40);
    await inView(0, (v, doc) => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: doc } }), FAR);
    const box = await page.evaluate(() => [...document.querySelectorAll("[data-pane]")].filter((p) => p.querySelector(".cm-content"))[1].dataset.pane);
    await page.click(`[data-pane="${box}"] [data-ml="link"]`);
    await page.click('[data-ml-link^="aligned:"]:not([disabled])');
    await page.waitForFunction(() => [...document.querySelectorAll(".notes-box-head")].some((h) => parseFloat(h.style.paddingTop) > 0), null, { timeout: 3000 }).catch(() => {});
    const level = await inView(1, (v, far) => {
      const lead = [...document.querySelectorAll("[data-pane] .cm-content")].map((c) => c.cmView?.rootView?.view)[0];
      const y = (view, el) => el.getBoundingClientRect().top - view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.scrollTop;
      const head = [...v.dom.querySelectorAll(".notes-box-head")][1];
      const marker = lead.coordsAtPos(far.indexOf("#הערה[ש"));
      return {
        head: head ? y(v, head) + parseFloat(head.style.paddingTop || "0") : null,
        marker: marker ? marker.top - lead.scrollDOM.getBoundingClientRect().top + lead.scrollDOM.scrollTop : null,
      };
    }, FAR);
    ok("aligned, the second note stands level with its marker", level.head !== null && level.marker !== null && Math.abs(level.head - level.marker) <= 8, level);
    await inView(0, (v) => { v.scrollDOM.scrollTop = 200; });
    await page.waitForFunction(() => {
      const vs = [...document.querySelectorAll("[data-pane] .cm-content")].map((c) => c.cmView?.rootView?.view);
      return vs[1] && Math.abs(vs[1].scrollDOM.scrollTop - vs[0].scrollDOM.scrollTop) <= 1;
    }, null, { timeout: 3000 }).catch(() => {});
    const tops = await page.evaluate((src) => new Function(`return (${src})()`)().map((v) => v.scrollDOM.scrollTop), VIEWS.toString());
    ok("…and the two scroll pixel for pixel", tops[0] > 0 && Math.abs(tops[1] - tops[0]) <= 1, tops);

    notOk("nothing crashed", lit.crash);
    check("no page errors on the way", errors, []);
  } finally {
    await close();
  }
}
