// What the application redraws when the engine's note index lands (#238, #443).
//
// The index arrives a round trip after a document opens, and everything drawn
// before it landed was drawn from the pending empty rows: a document with no
// saved window opens as the body alone, the notes pane shows the empty state,
// the context bar has no Notes tab. `notes.ts` tells the wiring the text an
// answer is for (`onIndexInstall`), `docswitch.ts` derives the default window
// again and dispatches one update, `narrowing.ts` works the narrowed boxes out
// again (keyed on `indexGeneration`), and `main.ts`'s update listener redraws
// the notes pane and the context bar.
//
// The panes are the real modules; the editor views are fakes that record the
// dispatch, because what is asserted is the wiring and the state field, not the
// DOM. The file also carries source-shape assertions for the two files no test
// may import (`main.ts` boots the app) and for the two hooks, in the style
// `paneRefresh.test.mjs` uses.
//
// Sorted after `panesystem`: the pane wiring is one global, and that file
// asserts it refuses to answer before `main.ts` registers it — which is only
// true while nothing has registered it yet.

import { check, ok } from "./harness.mjs";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import * as runtime from "../.tmp-test/runtime.mjs";
import * as panestate from "../.tmp-test/panestate.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import * as layouts from "../.tmp-test/layouts.mjs";
import * as narrowing from "../.tmp-test/narrowing.mjs";
import { windowOpened } from "../.tmp-test/docswitch.mjs";
import { noteIndexLanded, notesIn } from "../.tmp-test/notes.mjs";
import { install, inline } from "./noterows.mjs";
import { stubNarrowing } from "./fakenarrow.mjs";
import { srcOf } from "./source.mjs";

/** Each box as its mode and scope, in tree order. */
const boxes = (t) => panes.leaves(t).map((l) => [l.view.mode, l.view.scope]);

/** A fake editor view: `state.doc` is the string `runtime.docText()` reads, and `dispatch` records. */
function fakeView(doc) {
  const disp = [];
  return {
    disp,
    // `selection` is here because the view can outlive the file that made it:
    // the editing-answer listeners redraw the ribbon and the context strip from
    // `runtime.view`, and they read `state.selection.main.head`.
    state: { doc, selection: { main: { head: 0, from: 0, to: 0 } } },
    dispatch(spec) {
      disp.push(spec);
    },
  };
}

/** The headers a hiding draws: one per note a list shows. */
function headers(held) {
  const out = [];
  for (const it = held.deco.iter(); it.value; it.next()) {
    if (it.value.spec.widget?.label !== undefined) out.push(it.value.spec.widget.label);
  }
  return out;
}

/** A window the writer arranged: the body beside a preview, not a derived default. */
const arrangedWindow = () =>
  panes.splitOf(
    "row",
    panes.leaf({ scope: { part: "body" }, mode: "writer" }),
    panes.leaf({ scope: { part: "body" }, mode: "preview" }),
    0.5,
  );

const rebuilt = { n: 0 };

const WIRING = {
  rebuildPanes: () => {
    rebuilt.n += 1;
  },
  refreshHeads: () => {},
  makePaneState: () => ({}),
  applyEditingModes: () => {},
  fillSidePanes: () => {},
  refreshSidePanes: async () => {},
  openDocHanded: async () => {},
  askText: async () => null,
};

const recordOf = (id, body, layout) => ({ id, title: id, body, assets: [], updated: 0, ...(layout === undefined ? {} : { layout }) });

export async function run() {
  const wasView = runtime.view;
  const wasTree = panestate.paneTree;
  const wasFocused = panestate.focusedPane;
  const wasViews = [...panestate.paneViewEntries()];
  const wasDoc = runtime.currentDoc;
  panestate.wirePanes(WIRING);
  const narrowStub = stubNarrowing();

  try {
    // ------------------------------------------- the default window, derived again
    {
      const doc = "פתיחה #הערה[ראשונה] סוף.";
      const rows = [inline(doc, "#הערה[", "ראשונה")];
      // Some other text holds the slot: the answer for `doc` has not landed.
      install("טקסט שאיננו המסמך", []);
      panestate.forgetPaneViews();
      panestate.setPaneTree(layouts.plainLayout());
      const record = recordOf("d-notes", doc);
      const view = fakeView(doc);
      runtime.setCurrentDoc(record);
      runtime.setView(view);
      windowOpened(record, panestate.paneTree);
      check(
        "a document with no saved window opens as the body alone while the index is pending",
        boxes(panestate.paneTree),
        [["writer", { part: "body" }]],
      );

      const before = rebuilt.n;
      install(doc, rows);
      check("the answer derives the default window again", boxes(panestate.paneTree), [
        ["writer", { part: "body", doc: "d-notes" }],
        ["writer", { part: "notes", series: ["הערה"], depth: 1, doc: "d-notes" }],
      ]);
      check("…and the window was rebuilt for it", rebuilt.n - before, 1);
      check("the notes surfaces were told to redraw", view.disp.length, 1);
      ok(
        "…with the landing effect and no change to the text",
        view.disp[0]?.effects?.is?.(noteIndexLanded) === true && view.disp[0]?.changes === undefined,
        view.disp[0],
      );
      check("…and the document's record was not given a saved window by it", record.layout, undefined);
    }

    // -------------------------- the derived window follows the notes' levels
    {
      const doc = "גוף בלי הערות כלל.";
      install("טקסט אחר לגמרי שוב", []);
      panestate.forgetPaneViews();
      panestate.setPaneTree(layouts.plainLayout());
      const record = recordOf("d-first-note", doc);
      runtime.setCurrentDoc(record);
      runtime.setView(fakeView(doc));
      windowOpened(record, panestate.paneTree);
      const opened = panestate.paneTree;
      const before = rebuilt.n;

      // The first answer for this document has no notes in it, so the shape
      // does not change and nothing is rebuilt — but the window is still the
      // document's derived one.
      install(doc, []);
      ok("the first answer leaves a matching derived window alone", panestate.paneTree === opened);
      check("…without rebuilding it", rebuilt.n - before, 0);

      // A note typed in the text answers again for the edited text, and the
      // window follows the note that is there.
      const one = "גוף עם #הערה[ראשונה] וסוף.";
      runtime.setView(fakeView(one));
      install(one, [inline(one, "#הערה[", "ראשונה")]);
      check("a note added after the first answer grows its box", boxes(panestate.paneTree), [
        ["writer", { part: "body", doc: "d-first-note" }],
        ["writer", { part: "notes", series: ["הערה"], depth: 1, doc: "d-first-note" }],
      ]);
      check("…and the window was rebuilt once for it", rebuilt.n - before, 1);

      // A note on that note is a new, deeper level: a box of its own (#484).
      const two = "גוף עם #הערה[ראשונה #הערה[פנימית]] וסוף.";
      runtime.setView(fakeView(two));
      install(two, [
        inline(two, "#הערה[", "ראשונה #הערה[פנימית]]"),
        inline(two, "#הערה[", "פנימית", { depth: 1, after: two.indexOf("ראשונה") }),
      ]);
      check("a new deeper level gets its box", boxes(panestate.paneTree), [
        ["writer", { part: "body", doc: "d-first-note" }],
        ["writer", { part: "notes", series: ["הערה"], depth: 1, doc: "d-first-note" }],
        ["writer", { part: "notes", depth: 2, doc: "d-first-note" }],
      ]);
      check("…which follows the box of the level above it", panes.leaves(panestate.paneTree)[2].link.leader, panes.leaves(panestate.paneTree)[1].id);

      // The last note of that level goes: its box goes with it.
      runtime.setView(fakeView(one));
      install(one, [inline(one, "#הערה[", "ראשונה")]);
      check("the last note of a level going takes its box", boxes(panestate.paneTree), [
        ["writer", { part: "body", doc: "d-first-note" }],
        ["writer", { part: "notes", series: ["הערה"], depth: 1, doc: "d-first-note" }],
      ]);

      // Once the writer arranges the window themselves, no answer rewrites it.
      panestate.setPaneTree(arrangedWindow());
      const arranged = panestate.paneTree;
      const rebuiltBefore = rebuilt.n;
      install(two, [
        inline(two, "#הערה[", "ראשונה #הערה[פנימית]]"),
        inline(two, "#הערה[", "פנימית", { depth: 1, after: two.indexOf("ראשונה") }),
      ]);
      ok("a window the writer arranged after deriving is not rewritten by a further level", panestate.paneTree === arranged);
      check("…and nothing rebuilt it", rebuilt.n - rebuiltBefore, 0);
    }

    // ----------------------------------- a window the writer arranged before the answer
    {
      const doc = "גוף עם #הערה[אחת] ועוד.";
      install("טקסט אחר לגמרי", []);
      panestate.forgetPaneViews();
      panestate.setPaneTree(layouts.plainLayout());
      const record = recordOf("d-split", doc);
      const view = fakeView(doc);
      runtime.setCurrentDoc(record);
      runtime.setView(view);
      windowOpened(record, panestate.paneTree);
      panestate.setPaneTree(arrangedWindow());
      const arranged = panestate.paneTree;
      const before = rebuilt.n;

      install(doc, [inline(doc, "#הערה[", "אחת")]);
      ok("a window the writer arranged before the answer is not replaced by it", panestate.paneTree === arranged);
      check("…and nothing rebuilt it", rebuilt.n - before, 0);
      // The memory went with the arrangement, so a later answer does not
      // re-derive over a window the writer now owns either.
      install(doc, [inline(doc, "#הערה[", "אחת")]);
      ok("…nor by a later answer", panestate.paneTree === arranged);
    }

    // ------------------------------------------------- a document with a saved window
    {
      const doc = "מסמך עם #הערה[שמורה] וגוף.";
      install("טקסט אחר עדיין", []);
      const saved = JSON.parse(
        JSON.stringify(
          layouts.portable(
            panes.splitOf(
              "col",
              panes.leaf({ scope: { part: "body" }, mode: "writer" }),
              panes.leaf({ scope: { part: "file" }, mode: "source" }),
              0.4,
            ),
          ),
        ),
      );
      panestate.setPaneTree(layouts.plainLayout());
      const record = recordOf("d-saved", doc, saved);
      runtime.setCurrentDoc(record);
      runtime.setView(fakeView(doc));
      windowOpened(record, panestate.paneTree);
      panestate.setPaneTree(layouts.layoutOf(record));
      const applied = panestate.paneTree;
      const before = rebuilt.n;

      install(doc, [inline(doc, "#הערה[", "שמורה")]);
      ok("a document with a saved window keeps it when the index lands", panestate.paneTree === applied);
      check("…and nothing rebuilt it", rebuilt.n - before, 0);
    }

    // --------------------------------------- a stale answer for a document left open
    {
      const docA = "טקסט #הערה[א] של מסמך א.";
      const docB = "טקסט #הערה[ב] של מסמך ב.";
      install("מה שהיה", []);
      panestate.forgetPaneViews();
      panestate.setPaneTree(layouts.plainLayout());
      const recA = recordOf("d-a", docA);
      runtime.setCurrentDoc(recA);
      runtime.setView(fakeView(docA));
      windowOpened(recA, panestate.paneTree);
      // B opens over it before A's answer arrives.
      panestate.setPaneTree(layouts.plainLayout());
      const recB = recordOf("d-b", docB);
      const viewB = fakeView(docB);
      runtime.setCurrentDoc(recB);
      runtime.setView(viewB);
      windowOpened(recB, panestate.paneTree);
      const windowB = panestate.paneTree;
      const before = rebuilt.n;

      install(docA, [inline(docA, "#הערה[", "א")]);
      ok("an answer for a document no longer open does not change the window", panestate.paneTree === windowB);
      check("…does not rebuild it", rebuilt.n - before, 0);
      check("…and is not dispatched to this document's editor", viewB.disp.length, 0);

      // And B's own answer still derives B's window: the stale one did not
      // consume the memory of what B opened with.
      install(docB, [inline(docB, "#הערה[", "ב")]);
      check("…while B's own answer derives B's window", boxes(panestate.paneTree), [
        ["writer", { part: "body", doc: "d-b" }],
        ["writer", { part: "notes", series: ["הערה"], depth: 1, doc: "d-b" }],
      ]);
    }

    // ------------------------- the update redraws a box narrowed to a list of notes
    {
      const doc = "פתיחה #הערה[ראשונה] אמצע #הערה[שנייה] סוף.";
      install("טקסט שאיננו המסמך", []);
      let st = EditorState.create({ doc, extensions: [narrowing.narrowing] }).update({
        effects: narrowing.setNarrow.of({ notes: { part: "notes" } }),
      }).state;
      const held = st.field(narrowing.hiding);
      ok("narrowed to a list of notes while the index is pending, there is no list yet", !held.span?.pieces?.length, held.span);
      ok(
        "a transaction that is not the answer leaves the hiding as it was",
        st.update({}).state.field(narrowing.hiding) === held,
      );

      install(doc, [inline(doc, "#הערה[", "ראשונה"), inline(doc, "#הערה[", "שנייה")]);
      check("the answer describes both of the document's notes", notesIn(doc).length, 2);
      narrowing.notesSpan(doc, { part: "notes" });
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      const after = st.update({ effects: noteIndexLanded.of(null) }).state;
      const redrawn = after.field(narrowing.hiding);
      ok(
        "the update the wiring dispatches works the list's hiding out again",
        redrawn !== held && redrawn.span?.pieces?.length === 2,
        redrawn.span,
      );
      check("…with a header above each note", headers(redrawn).length, 2);
    }

    // --------------------------------------- the update reaches every source pane
    {
      const doc = "גוף #הערה[אחת] ועוד.";
      install("טקסט אחר שוב", []);
      const body = panes.leaf({ scope: { part: "body" }, mode: "writer" });
      const notesBox = panes.leaf(
        { scope: { part: "notes", series: ["הערה"], depth: 1 }, mode: "writer" },
        null,
        { link: { leader: body.id, mode: "scroll" } },
      );
      panestate.forgetPaneViews();
      panestate.setPaneTree(panes.splitOf("row", body, notesBox, 0.7));
      const inBody = fakeView(doc);
      const inNotes = fakeView(doc);
      panestate.registerPaneView(body.id, inBody);
      panestate.registerPaneView(notesBox.id, inNotes);
      const record = recordOf("d-two", doc);
      const shell = fakeView(doc);
      runtime.setCurrentDoc(record);
      runtime.setView(shell);
      windowOpened(record, panestate.paneTree);

      install(doc, [inline(doc, "#הערה[", "אחת")]);
      check("the update reaches every source pane", [inBody.disp.length, inNotes.disp.length], [1, 1]);
      ok(
        "…and each carries the landing effect",
        [inBody, inNotes].every((v) => v.disp[0]?.effects?.is?.(noteIndexLanded) === true),
        [inBody.disp, inNotes.disp],
      );
      check("…and the shell's own view is not dispatched to as well", shell.disp.length, 0);
    }

    // ------------------- a narrowing answer landing redraws a narrowed box
    {
      const doc = 'פתיחה #הערה(מזהה: "n1")[גוף] סוף.';
      const body = panes.leaf({ scope: { part: "body" }, mode: "writer" });
      const box = panes.leaf({ scope: { part: "notes" }, mode: "writer" });
      panestate.forgetPaneViews();
      panestate.setPaneTree(panes.splitOf("row", body, box, 0.5));
      let state = EditorState.create({ doc, extensions: [narrowing.narrowing] }).update({
        effects: narrowing.setNarrow.of({ note: "n1" }),
      }).state;
      const pending = state.field(narrowing.hiding);
      ok("a pinned box opened before the answer lands hides nothing yet", pending.span?.pending === true || !pending.span?.pieces?.length, pending.span);
      const told = [];
      const view = {
        get state() {
          return state;
        },
        dispatch(spec) {
          told.push(spec);
          state = state.update(spec).state;
        },
      };
      panestate.registerPaneView(box.id, view);

      install(doc, [inline(doc, "#הערה(", "גוף")]);
      narrowing.noteSpan(doc, "n1");
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      const redrawn = state.field(narrowing.hiding);
      ok("the answer landing tells the box, and it draws the note", redrawn !== pending && redrawn.span?.kind === "note" && !redrawn.span?.pending, redrawn.span);
      check("…the note's body and nothing else", doc.slice(redrawn.span?.from, redrawn.span?.to), "גוף");

      // The note index landing for the same text is not a new question.
      narrowing.notesSpan(doc, { part: "notes" });
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      const listed = narrowing.notesSpan(doc, { part: "notes" });
      install(doc, [inline(doc, "#הערה(", "גוף")]);
      const again = narrowing.notesSpan(doc, { part: "notes" });
      ok("the index landing does not make the same list pending again", listed === again && again.pending !== true && again.pieces.length === 1, again);
    }

    // ------------------- a list box opened pending gets its caret put inside it
    {
      // A box narrowed to a list while the engine's answer is still out could
      // not be given its caret (there were no pieces yet), so it stood at the
      // top of the document, outside every note. The box that follows that
      // caret (`under: "caret"`, #484) then showed nothing and refused every
      // edit. The answer landing places the caret in the list's first note.
      const doc = "פתיחה #הערה[ראשונה] אמצע #הערה[שנייה] סוף.";
      install("טקסט שאיננו המסמך", []);
      const body = panes.leaf({ scope: { part: "body" }, mode: "writer" });
      const box = panes.leaf({ scope: { part: "notes" }, mode: "writer" });
      panestate.forgetPaneViews();
      panestate.setPaneTree(panes.splitOf("row", body, box, 0.5));
      let state = EditorState.create({ doc, extensions: [narrowing.narrowing] }).update({
        effects: narrowing.setNarrow.of({ notes: { part: "notes" } }),
      }).state;
      const view = {
        get state() {
          return state;
        },
        dispatch(spec) {
          state = state.update(spec).state;
        },
      };
      panestate.registerPaneView(box.id, view);
      check("a list box opened while the list is pending stands at the top of the document", state.selection.main.head, 0);
      install(doc, [inline(doc, "#הערה[", "ראשונה"), inline(doc, "#הערה[", "שנייה")]);
      narrowing.notesSpan(doc, { part: "notes" });
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      const span = state.field(narrowing.hiding).span;
      const first = span?.pieces?.[0];
      check("the answer landing puts the caret in the first note the list shows", state.selection.main.head, first?.from);
      ok(
        "…so typing in the box lands in that note's body",
        first && doc.slice(state.selection.main.head, first.to) === "ראשונה",
        first,
      );
    }

    // ----------------------------------------------- what the wiring is made of
    {
      const main = srcOf("main.ts");
      const listener = /EditorView\.updateListener\.of\(\(u\) => \{[\s\S]*?\n    \}\),/u.exec(main)?.[0] ?? "";
      ok("the update listener watches for the index landing", /e\.is\(noteIndexLanded\)/u.test(listener));
      ok(
        "…and redraws the notes pane and the context bar when it lands",
        /landed && u\.view === runtime\.view[\s\S]{0,200}renderNotesPane\(\)[\s\S]{0,200}updateContextBar\(\)/u.test(listener),
        listener,
      );
      ok(
        "the narrowed box keys its hiding on the index generation",
        /const landed = prev\.index !== indexGeneration\(\)/u.test(srcOf("narrowing.ts")),
      );
      const docswitch = srcOf("docswitch.ts");
      ok("the window's own module hears the install", /onIndexInstall\(noteIndexInstalled\)/u.test(docswitch));
      ok(
        "…remembers what the window opened as",
        /windowOpened\(\{ id: next\.id, body: next\.body, layout: ownLayout \}, panestate\.paneTree\)/u.test(docswitch),
      );
      const layout = srcOf("layout.ts");
      ok("boot imports the record from the window's own module", /import \{ windowOpened \} from "\.\/docswitch"/u.test(layout));
      ok(
        "…and records the window it draws itself, restored tabs included",
        /\n {2}windowOpened\(runtime\.currentDoc, tabs\.current\(\)!\.tree\)/u.test(layout),
      );
    }
  } finally {
    narrowStub.restore();
    panestate.forgetPaneViews();
    for (const [id, v] of wasViews) panestate.registerPaneView(id, v);
    panestate.setPaneTree(wasTree);
    panestate.setFocusedPane(wasFocused);
    runtime.setCurrentDoc(wasDoc);
    // The view is shared module state; leave the one this file found.
    runtime.setView(wasView);
  }
}
