// Typing the third character of a fold opener closes the fold.
//
// `editorstate.ts` had the `{` input handler ask the engine's `commandedit
// fold-closer` about the document *before* the keystroke was applied. The
// engine reads the line the brace closes and refuses unless it is exactly
// `//{`; on the pre-keystroke text that line is only `//`, so the answer was
// always `null` and the closer, the blank line and the caret were never
// written. The question is about the document with the typed brace in it.

import { check, notOk, ok, installChrome } from "./harness.mjs";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import * as runtime from "../.tmp-test/runtime.mjs";

export async function run() {
  const chrome = installChrome();
  const wasBackend = runtime.backend;
  try {
    const { wireCompartments } = await import("../.tmp-test/compartments.mjs");
    wireCompartments({ runAction: () => false, actionsForKeys: () => [], structureKeymap: () => [] });
    const { buildExtensions } = await import("../.tmp-test/editorstate.mjs");
    const extensions = buildExtensions(true, { structureKeymap: () => [] });

    const seen = [];
    runtime.setBackend({
      ...(wasBackend ?? {}),
      commandEdit: async (text, op, args = {}) => {
        seen.push({ text, op, args });
        if (op !== "fold-closer") return { edit: null };
        const from = args.from ?? 0;
        const lineStart = from === 0 ? 0 : text.lastIndexOf("\n", from - 1) + 1;
        if (text.slice(lineStart, from).trimStart() !== "//{") return { edit: null };
        if (from < text.length && text[from] !== "\n") return { edit: null };
        return { edit: { insert: " \n\n//}", caret: from + 2 } };
      },
    });

    let state = EditorState.create({ doc: "//\n", selection: { anchor: 2 }, extensions });
    const view = {
      get state() {
        return state;
      },
      dispatch(spec) {
        state = state.update(spec).state;
      },
      focus() {},
    };
    const insert = () => {
      view.dispatch({ changes: { from: 2, insert: "{" }, selection: { anchor: 3 } });
      return view.state.update({});
    };
    const handlers = state.facet(EditorView.inputHandler);
    let claimed = false;
    let foldHandler = null;
    for (const h of handlers) {
      if (h(view, 2, 2, "{", insert)) {
        claimed = true;
        foldHandler = h;
        break;
      }
    }
    ok("the handler claims the brace rather than letting closeBrackets answer it", claimed === true);
    if (!claimed) insert();
    for (let i = 0; i < 5; i++) await Promise.resolve();

    check("the engine was asked about the document with the typed brace", seen.map((s) => s.text), ["//{\n"]);
    check("…at the position just after it", seen.map((s) => s.args.from), [3]);
    check("the closer and the caret are written", view.state.doc.toString(), "//{ \n\n//}\n");
    check("…with the caret inside the fold", view.state.selection.main.head, 5);

    // A `{` that does not open a fold must be left to closeBrackets, which
    // pairs it with a printing `}` exactly as before.
    const seenBefore = seen.length;
    let plain = EditorState.create({ doc: "מילה ", selection: { anchor: 5 }, extensions });
    const plainView = {
      get state() {
        return plain;
      },
      dispatch(spec) {
        plain = plain.update(spec).state;
      },
      focus() {},
    };
    const claimedPlain = foldHandler(plainView, 5, 5, "{", () => plain.update({ changes: { from: 5, insert: "{" } }));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    notOk("a `{` on an ordinary line is not claimed", claimedPlain);
    check("…and the fold closer is not asked about it", seen.length, seenBefore);
  } finally {
    runtime.setBackend(wasBackend);
    chrome.restore();
  }
}
