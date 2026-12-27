// A heading key pressed before the heading list has landed still acts.
//
// `onHeading`'s resolve read the heading out of `contextAt`, whose `section()`
// is memoised on the heading list as it stood when the context was built. The
// first key press builds that context while the engine's `headings` ask is
// still out, gets an empty list, and then drops the edit it was claiming the
// key for. The engine's own `headingedit promote` finds the section itself, so
// the resolve does not need the cached list at all.

import { check, ok, fakeView } from "./harness.mjs";
import { stubEdits, settledEdits } from "./fakeedits.mjs";
import { actionById } from "../.tmp-test/structure.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import { runStructureKey } from "../.tmp-test/editoracts.mjs";

export async function run() {
  const wasView = runtime.view;
  // The answer's own path touches two browser globals: the strip's next frame
  // (`requestAnimationFrame`) and the compile timer's (`window.setTimeout`).
  // Node has neither, and the ReferenceError thrown inside the answer's resolve
  // chain sent the key into its fallback after the edit had already been
  // applied. Stubbed for this test, as `caretfollow` and `editgate` do.
  const hadWindow = globalThis.window;
  const hadFrame = globalThis.requestAnimationFrame;
  globalThis.window = { setTimeout: () => 0, clearTimeout: () => {} };
  globalThis.requestAnimationFrame = () => 0;
  const doc = "#כותרת2[א]\nגוף\n";
  const pos = doc.indexOf("א");
  const v = fakeView(doc, pos);
  runtime.setView(v);
  const row = { from: 0, to: 10, bodyFrom: 8, bodyTo: 9, level: 2, levelFixed: false, name: "כותרת2", lang: "he", nameTo: 6 };
  const stub = stubEdits({
    headingEdit: (text, op, args) => {
      if (op === "headings") return { headings: [row] };
      if (op === "can") return { enabled: true };
      if (op === "promote") return { edit: { text: "#כותרת1[א]\nגוף\n", caret: 6 } };
      return {};
    },
  });
  try {
    ok("the heading key is claimed on a fresh document", runStructureKey(actionById("heading.promote"), v));
    await settledEdits();
    await settledEdits();
    check("…and the heading is promoted once the answer lands", v.text(), "#כותרת1[א]\nגוף\n");
    check("…with the caret inside the title", v.caret(), 6);
  } finally {
    stub.restore();
    runtime.setView(wasView);
    if (hadWindow === undefined) delete globalThis.window;
    else globalThis.window = hadWindow;
    if (hadFrame === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = hadFrame;
  }
}
