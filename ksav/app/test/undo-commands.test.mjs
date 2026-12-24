// A command typed after a keystroke is one undo step of its own.
//
// CodeMirror groups edits that land inside its 500 ms input window into one
// history event unless the transaction says otherwise. `runtime.editDoc` does
// say so (`isolateHistory.of("full")`), and `test/undo.test.mjs` proves that for
// a structural edit. The command paths that dispatch a change directly did not
// say so, so a writer who pressed a toolbar button or a repair right after
// typing watched one Ctrl+Z take away both the command and the word typed
// before it.
//
// These are the engine-backed paths that reach the history through those direct
// dispatches: a snippet insertion, a fold/hide answer (`commandedit`), a note
// deletion (`noteFlow delete-into`), and a bracket heal (`brackets analyze`).
// Each case starts with a typed character in its own history event and asks
// what one undo reaches.

import { check, ok, fakeView } from "./harness.mjs";
import { undo } from "@codemirror/commands";
import * as runtime from "../.tmp-test/runtime.mjs";
import { insertSnippet, wireInsert } from "../.tmp-test/insertion.mjs";
import { applyHiding } from "../.tmp-test/editoracts.mjs";
import { deleteIntoNote } from "../.tmp-test/notenav.mjs";
import { healAll } from "../.tmp-test/bracket-lint.mjs";

/** Let `undo` run against `state` and return the state it produced. */
function undid(state) {
  let next = state;
  undo({ state, dispatch: (tr) => (next = tr.state) });
  return next;
}

export async function run() {
  const wasWindow = globalThis.window;
  const wasFrame = globalThis.requestAnimationFrame;
  globalThis.window = { setTimeout: () => 0, clearTimeout() {} };
  globalThis.requestAnimationFrame = () => 0;
  wireInsert({
    noteSnippet() {},
    applyNotePick() {},
    returnFromNote: () => false,
  });
  try {
    // ---- a plain snippet insertion through the engine-backed plan -----------
    {
      const v = fakeView("abc", 3, [runtime.historyExtension()]);
      runtime.setView(v);
      v.dispatch({ changes: { from: 3, insert: "d" }, selection: { anchor: 4 }, userEvent: "input.type" });
      await insertSnippet("#הדגשה[|]");
      ok("an insertion changes the document", v.text() !== "abc" && v.text().includes("abcd"), v.text());
      const once = undid(v.state);
      check("one undo after a snippet insertion keeps the word typed before it", once.doc.toString(), "abcd");
      const twice = undid(once);
      check("…and a second undo takes the typed word", twice.doc.toString(), "abc");
    }

    // ---- a hiding answer from commandedit -----------------------------------
    {
      const v = fakeView("abc", 3, [runtime.historyExtension()]);
      runtime.setView(v);
      v.dispatch({ changes: { from: 3, insert: "d" }, selection: { anchor: 4 }, userEvent: "input.type" });
      applyHiding({ text: "/*x*/", from: 4, to: 4, select: [4, 4] });
      ok("a hiding answer changes the document", v.text() === "abcd/*x*/", v.text());
      const once = undid(v.state);
      check("one undo after hide-block keeps the word typed before it", once.doc.toString(), "abcd");
    }

    // ---- a note deletion answered by noteFlow -------------------------------
    {
      runtime.setBackend({
        noteFlow: async () => ({
          edit: { text: "abd", caret: 2, change: { from: 2, to: 3, insert: "" } },
        }),
      });
      const v = fakeView("abX", 3, [runtime.historyExtension()]);
      runtime.setView(v);
      v.dispatch({ changes: { from: 3, insert: "d" }, selection: { anchor: 4 }, userEvent: "input.type" });
      deleteIntoNote(v, false, "immediate", () => {});
      await new Promise((done) => setTimeout(done, 0));
      ok("a note deletion changes the document", v.text() === "abd", v.text());
      const once = undid(v.state);
      check("one undo after a note deletion keeps the word typed before it", once.doc.toString(), "abXd");
    }

    // ---- a heal answered by the brackets service ----------------------------
    {
      runtime.setBackend({
        brackets: async () => ({
          problems: [{ kind: "unclosed", pos: 0, ch: "[" }],
          edits: [{ from: 4, to: 4, insert: "]" }],
        }),
      });
      const v = fakeView("abc", 3, [runtime.historyExtension()]);
      runtime.setView(v);
      v.dispatch({ changes: { from: 3, insert: "d" }, selection: { anchor: 4 }, userEvent: "input.type" });
      await healAll(v);
      ok("a bracket heal changes the document", v.text() === "abcd]", v.text());
      const once = undid(v.state);
      check("one undo after a bracket heal keeps the word typed before it", once.doc.toString(), "abcd");
    }
  } finally {
    runtime.setBackend(undefined);
    if (wasWindow === undefined) delete globalThis.window;
    else globalThis.window = wasWindow;
    if (wasFrame === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = wasFrame;
  }
}
