// A document switch that fails must not switch saving off for the session.
//
// `openDoc` sets `runtime.switching` while it moves the window from one sefer
// to another, and both `save.scheduleSave` and `save.saveNow` return early
// while it is set. The flag was cleared on the ordinary path and nowhere else,
// so a throw in the middle of a switch — a full store refusing the layout
// write, a view that cannot take the arriving state — left it `true` for the
// rest of the session. From then on every keystroke scheduled no save, and a
// manual Save returned the resolved queue promise, so the status line said
// saved while nothing was written.

import { check, installChrome, ok } from "./harness.mjs";
import { EditorState } from "@codemirror/state";
import * as runtime from "../.tmp-test/runtime.mjs";
import * as docs from "../.tmp-test/docs.mjs";
import * as save from "../.tmp-test/save.mjs";
import * as docswitch from "../.tmp-test/docswitch.mjs";

const viewOf = (text) => ({
  state: EditorState.create({ doc: text }),
  dispatch() {},
  focus() {},
  scrollDOM: { scrollTop: 0 },
  setState(s) {
    this.state = s;
  },
});

export async function run() {
  const chrome = installChrome();
  try {
    await docs.init("start", "untitled");
    const a = await docs.createDoc("א", "שלום");
    const b = await docs.createDoc("ב", "עולם");
    runtime.setCurrentDoc(a);
    runtime.setSwitching(false);
    runtime.setView(viewOf("שלום"));
    // The one point in the middle of a switch where a throw is easy to cause
    // from here; a storage failure at `rememberLayout` a few lines earlier
    // leaves exactly the same state behind.
    docswitch.wireDocswitch({
      makeState: (body) => EditorState.create({ doc: body }),
      syncGlobals: () => {
        throw new Error("boom");
      },
    });
    let threw = null;
    try {
      await docswitch.openDoc(b.id);
    } catch (e) {
      threw = e;
    }
    ok("the switch failed in the middle, as this test made it", threw !== null);
    check("…and saving is not left switched off", runtime.switching, false);

    // The consequence, stated as the writer meets it: the next save reports
    // success and stores nothing.
    runtime.setCurrentDoc(a);
    runtime.setView(viewOf("מה שכתבתי עכשיו"));
    const saved = await save.saveNow();
    check("a save after a failed switch still lands", (await docs.getDoc(a.id)).body, "מה שכתבתי עכשיו");
    ok("…and answers the truth rather than a silent true", saved === true);
  } finally {
    runtime.setSwitching(false);
    chrome.restore();
  }
}
