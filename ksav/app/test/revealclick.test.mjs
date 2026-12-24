// Where a source click reveals, and the box it reveals in (#460).
//
// "Clicking the source jumps the preview" was written when the preview was one
// element with id `#preview`. The window became a tree of panes, `#preview` went
// away, and `revealCursor` went on looking for it — so a click asked the
// compiler where the caret printed, got a real answer, and then found no page to
// put it on. A preview that does not follow the source had no way to be shown
// the corresponding part at all.
//
// The fence drives the real `revealCursor` against a fake document holding one
// `.preview-host` and no `#preview`, and asserts the host was scrolled to the
// answer. Before the fix the query found nothing and the scroll was never made.

import { check, ok } from "./harness.mjs";
import { EditorState } from "@codemirror/state";
import * as preview from "../.tmp-test/preview.mjs";
import * as reveal from "../.tmp-test/reveal.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import { readFileSync } from "node:fs";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 200"><rect width="100" height="200"/></svg>';

export async function run() {
  const was = {
    document: globalThis.document,
    view: runtime.view,
    backend: runtime.backend,
  };
  // The pages on screen, as `revealCursor` reads them.
  preview.drawPages(new globalThis.FakeElement("div"), [SVG], ["h1"]);

  const scroller = {
    scrollTop: 0,
    clientHeight: 100,
    scrollHeight: 2000,
    scrollTo(at) {
      this.scrollTop = at.top;
    },
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 400, height: 400 }),
  };
  const node = {
    getBoundingClientRect: () => ({ top: 50, left: 0, width: 100, height: 200 }),
    closest: (sel) => (sel === ".preview-host" ? scroller : null),
    querySelectorAll: () => [],
    append() {},
  };
  const host = {
    id: "pane-host-p9",
    querySelector: (sel) => (sel.includes('.page[data-page="0"]') ? node : null),
  };
  const document = {
    querySelectorAll: (sel) => (sel === ".preview-host" ? [host] : []),
    querySelector: () => null,
    getElementById: () => null,
    createElement: () => ({ style: {}, className: "", append() {}, remove() {} }),
  };
  globalThis.document = document;
  runtime.setView({
    state: EditorState.create({ doc: "שלום עולם" }),
    lineBlockAt: () => ({ top: 0, height: 20 }),
    coordsAtPos: () => ({ top: 0 }),
    documentTop: 0,
  });
  runtime.setBackend({
    reveal: async () => [{ page: 0, x_pt: 10, y_pt: 80 }],
    places: async () => ({ places: [], first: null, file: null, line: 1 }),
    deferred: async () => ({ anchor: null }),
  });

  try {
    await reveal.revealCursor({ quiet: true });
    ok("a click reveals in the preview box that is on screen, without #preview to find", scroller.scrollTop > 0, String(scroller.scrollTop));
    // 50px page top + 80/200*200 = 130px into the content; centred at the
    // default match point (middle of a 100px viewport) leaves 80px.
    check("…at the spot the engine named, not at the top of the page", Math.round(scroller.scrollTop), 80);

    // The full-screen preview is a preview too. It has no click listener unless
    // the modal wires one, so clicking a word in it did nothing while the same
    // click in a pane jumped to the source.
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    const panehost = readFileSync(new URL("../src/panehost.ts", import.meta.url), "utf8");
    ok("the full-screen preview is wired to click-to-source",
      /wirePreviewClicks\(modalBody\)/.test(main) && /export function wirePreviewClicks\(/.test(panehost));
    ok("…and wiring it twice does not duplicate listeners", /const clickWired = new WeakSet<HTMLElement>\(\)/.test(panehost));
    ok("a preview-only window has no source view to jump into", /if \(!view \|\| line == null \|\| line > view\.state\.doc\.lines\) return;/.test(panehost));
  } finally {
    if (was.document === undefined) delete globalThis.document;
    else globalThis.document = was.document;
    runtime.setView(was.view);
    runtime.setBackend(was.backend);
  }
}
