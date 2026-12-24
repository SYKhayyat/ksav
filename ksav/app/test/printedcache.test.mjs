// The printed box's page cache is bounded and lets go of a closed document.
//
// `preview.ts` keeps at most eight documents' pages and forgets a document
// when it is closed. The printed box's cache had neither a cap nor a way to
// forget: every document ever shown in a printed box kept its full SVG page
// set for the life of the tab, and closing the document did not release it.
// A writer who moved through seforim in a printed pane accumulated megabytes
// per document with no way to get them back.

import { check, ok, installChrome } from "./harness.mjs";
import * as printed from "../.tmp-test/printed.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import * as panestate from "../.tmp-test/panestate.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";

export async function run() {
  const host = new globalThis.FakeElement("div");
  host.className = "printed-host";
  const chrome = installChrome({ document: { querySelectorAll: (sel) => (sel === ".printed-host" ? [host] : []) } });
  const wasTree = panestate.paneTree;
  const wasDoc = runtime.currentDoc;
  const wasView = runtime.view;
  const wasBackend = runtime.backend;
  try {
    // The harness's `setTimeout` only returns the callback; the printed build's
    // debounce is what starts each build, so run it as a real timer would.
    window.setTimeout = (fn) => {
      fn();
      return 1;
    };
    panestate.setPaneTree(panes.leaf("printed"));
    runtime.setView({ state: { doc: { toString: () => "דף" } } });
    let builds = 0;
    runtime.setBackend({
      build: async () => {
        builds++;
        return { ok: true, pages_svg: [], report: [], errors: [] };
      },
    });

    // Ten documents, each printed once.
    for (let i = 0; i < 10; i++) {
      runtime.setCurrentDoc({ id: `d${i}`, title: `d${i}`, body: "דף", assets: [], updated: i + 1 });
      printed.fillPrintedPanes();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    check("ten documents were printed", builds, 10);
    ok("the cache stays bounded", printed.printedCount() <= printed.PRINTED_DOCUMENTS);

    const held = printed.printedCount();
    printed.forgetPrinted("d9");
    check("closing a document lets its pages go", printed.printedCount(), held - 1);
  } finally {
    panestate.setPaneTree(wasTree);
    runtime.setCurrentDoc(wasDoc);
    runtime.setView(wasView);
    runtime.setBackend(wasBackend);
    chrome.restore();
  }
}
