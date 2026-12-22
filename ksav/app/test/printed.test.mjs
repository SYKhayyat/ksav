// The `printed` box mode (#273): the document's own engine's PDF beside the
// Typst preview.
//
// The box is a view like any other — a mode in the registry, a renderer in the
// pane tree, a mode line with the engine chip the emitted box carries — and its
// pages arrive as `pages_svg` from `/build`, drawn by the preview's own page
// renderer. The page drawing itself is the browser's; what can be asserted
// without one is that the mode is offered where it can work, refused where it
// cannot, drawn by a renderer, and named in both dictionaries.

import { check, ok, notOk } from "./harness.mjs";
import * as modeline from "../.tmp-test/modeline.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import * as panestate from "../.tmp-test/panestate.mjs";
import * as printed from "../.tmp-test/printed.mjs";
import * as views from "../.tmp-test/views.mjs";
import { hasKey } from "../.tmp-test/i18n.mjs";
import { viewBoxBox } from "../.tmp-test/jump.mjs";

/** The least document `el()` needs, keeping attributes and children. */
function fakeDom() {
  const doc = {
    createElement: (tag) => ({
      tagName: String(tag).toUpperCase(),
      className: "",
      attrs: {},
      children: [],
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      },
      addEventListener() {},
      append(...c) {
        this.children.push(...c);
      },
    }),
  };
  const had = globalThis.document;
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  return () => {
    if (had === undefined) delete globalThis.document;
    else Object.defineProperty(globalThis, "document", { value: had, configurable: true, writable: true });
  };
}

const all = (n) => (n && typeof n === "object" ? [n, ...(n.children ?? []).flatMap(all)] : []);

export async function run() {
  // ------------------------------------------------------------ the mode
  ok("the printed mode is registered", views.modes().some((m) => m.id === "printed"));
  check(
    "the body in printed is a box",
    modeline.boxRefusal({ scope: { part: "body" }, mode: "printed" }),
    null,
  );
  for (const scope of [{ part: "file" }, { part: "notes" }, { part: "body", within: "siman" }]) {
    ok(
      `printed refuses ${JSON.stringify(scope)} in words`,
      modeline.boxRefusal({ scope, mode: "printed" })?.key === "view.notYet",
    );
  }
  check("printed has a renderer", panes.rendererOf({ scope: { part: "body" }, mode: "printed" }), "printed");
  panes._resetIds();
  const leaf = panes.leaf("printed");
  check("a printed box is drawn as a printed box", panes.drawn(leaf), "printed");
  check("and is a body view", leaf.view, { scope: { part: "body" }, mode: "printed" });

  // ------------------------------------------------------------ what it is
  check("a printed pane has a role name", panestate.PANE_ROLE_NAME.printed, "printedPane");
  for (const key of ["printedPane", "printed", "viewMode.printed", "printedEmpty", "printedNoJump"]) {
    ok(`${key} is in the dictionaries`, hasKey(key));
  }
  {
    const src = panes.leaf("source");
    const both = panes.split(src, src.id, "row", leaf);
    ok(
      "a window with a printed box says it has one",
      printed.hasPrintedPane(both) && !printed.hasPrintedPane(panes.leaf("preview")),
    );
  }

  // ------------------------------------------------------------ its pages
  check("a page hash is stable for the same page", printed.pageHash("<svg/>"), printed.pageHash("<svg/>"));
  notOk("and changes with the page", printed.pageHash("<svg/>") === printed.pageHash("<svg><path/></svg>"));
  check(
    "a page's box comes from its own viewBox, which is what a printed click measures against",
    viewBoxBox("0 0 595.28 841.89"),
    { width: 595.28, height: 841.89 },
  );
  check("…and a malformed one is no box", viewBoxBox("nonsense"), null);

  // ------------------------------------------------------------ the head
  const wasTree = panestate.paneTree;
  const restore = fakeDom();
  try {
    panestate.setPaneTree(leaf);
    const head = modeline.modeLine(leaf, { relinked() {} });
    ok("a printed box carries the engine chip the emitted box has", all(head).some((n) => n.className?.includes("ml-engine")));
    const mode = all(head).find((n) => n.attrs?.["data-ml"] === "mode");
    check("the mode part says printed", mode.attrs["data-i18n"], "viewMode.printed");
  } finally {
    panestate.setPaneTree(wasTree);
    restore();
  }
}
