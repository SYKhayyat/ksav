// A closed tab takes its remembered pane places with it.
//
// A tab is an arrangement, and closing one drops every pane in it. The places
// table is keyed by pane id, and a pane that no longer exists can never be
// looked up again — but nothing in `closeTab` swept it. The rows stayed for the
// life of the session (and in the saved `ksav.panePlaces` table), and so did
// the rows of every pane an arrangement replacement dropped on a document
// switch. A writer who opened and closed tabs all day accumulated a place for
// every pane they had ever had, and the save on each one rewrote it.
//
// The sweep exists (`panestate.forgetClosedPanes`) and is what `setTree` and
// `redrawTree` use. `rememberPanes` is the one action every arrangement change
// ends in, after the active tab has been stashed, so it is where the sweep can
// see the live set for what it is.

import { check, ok, installChrome } from "./harness.mjs";
import * as tabs from "../.tmp-test/tabs.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import * as panestate from "../.tmp-test/panestate.mjs";
import * as paneplaces from "../.tmp-test/paneplaces.mjs";
import * as tabstrip from "../.tmp-test/tabstrip.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";

export async function run() {
  const chrome = installChrome();
  try {
    panestate.wirePanes({
      rebuildPanes: () => {},
      refreshHeads: () => {},
      makePaneState: () => {
        throw new Error("no editor is built in this test");
      },
      applyEditingModes: () => {},
      fillSidePanes: () => {},
      refreshSidePanes: async () => {},
      openDocHanded: async () => {},
      askText: async () => null,
    });

    // Two tabs, each with one pane, and a remembered place for both panes.
    panes._resetIds();
    tabs.reset();
    paneplaces.reset();
    const a = panes.leaf("source", "doc-a");
    tabs.add(a, a.id);
    const b = panes.leaf("source", "doc-b");
    const second = tabs.add(b, b.id);
    tabs.select(0);
    tabs.select(1);
    paneplaces.remember(a.id, "doc-a", { anchor: 1, head: 1, scrollTop: 0 });
    paneplaces.remember(b.id, "doc-b", { anchor: 2, head: 2, scrollTop: 0 });
    panestate.setPaneTree(second.tree);
    panestate.setFocusedPane(b.id);
    runtime.setCurrentDoc({ id: "doc-a", title: "a", body: "", assets: [], updated: 1 });
    ok("both live panes have a remembered place", paneplaces.panesKnown().length === 2);

    // Closing the tab with the second pane drops that pane from the window.
    await tabstrip.closeTab(1);

    check("the closed tab's panes are all still in the window", tabs.count(), 1);
    const known = paneplaces.panesKnown();
    ok("the surviving pane keeps its place", known.includes(a.id));
    ok("the closed tab's pane is forgotten", !known.includes(b.id));
  } finally {
    tabs.reset();
    paneplaces.reset();
    panestate.setPaneTree(panes.leaf("source"));
    chrome.restore();
  }
}
