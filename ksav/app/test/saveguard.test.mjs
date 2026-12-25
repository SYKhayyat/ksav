// A tab must not close over changes that could not be saved.
//
// Closing an in-app document tab used to switch to another document with no
// prompt even when the save had just failed: the bound file changed on disk, a
// storage conflict with another window, or a full store. The editor state went
// with the tab and the failure was hidden. The three causes are exercised here
// against the real close path.

import { check, ok, notOk, installChrome, resetStorage } from "./harness.mjs";
import * as tabs from "../.tmp-test/tabs.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import * as panestate from "../.tmp-test/panestate.mjs";
import * as tabstrip from "../.tmp-test/tabstrip.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import * as docs from "../.tmp-test/docs.mjs";
import * as files from "../.tmp-test/files.mjs";
import * as watch from "../.tmp-test/watch.mjs";
import * as save from "../.tmp-test/save.mjs";
import * as store from "../.tmp-test/store.mjs";
import * as docswitch from "../.tmp-test/docswitch.mjs";
import * as opendocs from "../.tmp-test/opendocs.mjs";
import { StorageFullError } from "../.tmp-test/store.mjs";

const TAURI = { kind: "tauri", name: "kuntres.ksav", path: "/tmp/kuntres.ksav" };

function wire() {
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
}

async function clearBanner() {
  const d = await docs.createDoc("ניקוי", "x");
  runtime.setCurrentDoc(d);
  runtime.setCurrentBinding(null);
  runtime.setView({
    state: { doc: { toString: () => "x", length: 1 } },
    dispatch() {},
    focus() {},
  });
  await save.saveNow();
}

async function conflicted(current) {
  const record = await store.get(store.DOCS, current.id);
  await store.put(store.DOCS, current.id, {
    ...record,
    body: "העותק של החלון האחר",
    rev: (record.rev ?? 0) + 1,
    writer: "another-window",
  });
}

async function twoTabs(current, other) {
  panes._resetIds();
  tabs.reset();
  const a = panes.leaf("source", other.id);
  tabs.add(a, a.id);
  const b = panes.leaf("source", current.id);
  const second = tabs.add(b, b.id);
  panestate.setPaneTree(second.tree);
  panestate.setFocusedPane(b.id);
  runtime.setCurrentDoc(current);
  runtime.setCurrentBinding(TAURI);
  runtime.setView({
    state: { doc: { toString: () => current.body ?? "מה שכתבתי", length: 9 } },
    dispatch() {},
    focus() {},
  });
  save.scheduleSave();
}

export async function run() {
  const chrome = installChrome();
  try {
    wire();

    // 1. the bound file changed on disk
    {
      await resetStorage();
      const other = await docs.createDoc("אחר", "אחר");
      const current = await docs.createDoc("קונטרס", "גוף", [], undefined, undefined, {
        fileBacked: true,
      });
      await files.rememberBinding(current.id, TAURI);
      watch.markConflicted(current.id);
      await twoTabs(current, other);
      await tabstrip.closeTab(1);
      check("a tab whose bound file changed on disk stays open", tabs.count(), 2);
      ok("the writer is told why through the failure banner", !!save.currentFailure());
      check("the document is still on screen", runtime.currentDoc?.id, current.id);
      watch.forget(current.id);
      runtime.setCurrentBinding(null);
    }

    // 2. a storage conflict with another window
    {
      await resetStorage();
      await clearBanner();
      const other = await docs.createDoc("אחר", "אחר");
      const current = await docs.createDoc("קונטרס", "גוף");
      await conflicted(current);
      await twoTabs(current, other);
      await tabstrip.closeTab(1);
      check("a tab whose save conflicts with another window stays open", tabs.count(), 2);
      ok("the writer is told why through the failure banner", !!save.currentFailure());
      check("the document is still on screen", runtime.currentDoc?.id, current.id);
      runtime.setCurrentBinding(null);

      // Switching tabs is leaving the same document, and it is held for the
      // same reason.
      await tabstrip.selectTab(0);
      check("switching tabs does not leave a document whose changes cannot be saved", tabs.activeIndex(), 1);
      check("…and the same document stays on screen", runtime.currentDoc?.id, current.id);
    }

    // 3. a full store
    {
      await resetStorage();
      const other = await docs.createDoc("אחר", "אחר");
      const current = await docs.createDoc("קונטרס", "גוף", [], undefined, undefined, {
        fileBacked: true,
      });
      await files.rememberBinding(current.id, TAURI);
      globalThis.window.__TAURI_INTERNALS__ = {
        invoke: async (cmd) => {
          if (cmd === "ksav_write_file") throw new StorageFullError();
          return null;
        },
      };
      try {
        await twoTabs(current, other);
        await tabstrip.closeTab(1);
        check("a tab whose store is full stays open", tabs.count(), 2);
        ok("the writer is told why through the failure banner", !!save.currentFailure());
        check("the document is still on screen", runtime.currentDoc?.id, current.id);
      } finally {
        delete globalThis.window.__TAURI_INTERNALS__;
      }
      runtime.setCurrentBinding(null);
    }

    // Opening another document is refused the same way, and so is closing the
    // document itself: neither may drop editor state that never reached storage.
    {
      await resetStorage();
      await clearBanner();
      const other = await docs.createDoc("אחר", "אחר");
      const current = await docs.createDoc("קונטרס", "גוף");
      await conflicted(current);
      runtime.setCurrentDoc(current);
      runtime.setCurrentBinding(null);
      runtime.setView({
        state: { doc: { toString: () => "מה שכתבתי", length: 9 } },
        dispatch() {},
        focus() {},
        scrollDOM: { scrollTop: 0 },
      });
      save.scheduleSave();

      await docswitch.openDoc(other.id).catch(() => {});
      check("opening another document does not replace one whose changes cannot be saved", runtime.currentDoc?.id, current.id);

      opendocs.reset();
      opendocs.put({ id: other.id, state: { doc: { toString: () => "אחר" } }, scrollTop: 0 });
      opendocs.put({ id: current.id, state: { doc: { toString: () => "מה שכתבתי" } }, scrollTop: 0 });
      opendocs.focus(current.id);
      await docswitch.closeOpenDoc(current.id).catch(() => false);
      ok("closing a document whose changes cannot be saved leaves it open", opendocs.isOpen(current.id));
      check("…and still focused", opendocs.focusedId(), current.id);
      runtime.setCurrentBinding(null);
    }

    // A window close or reload asks first while the editor still holds text
    // that has not reached storage, including the debounce window before the
    // next save attempt.
    {
      await resetStorage();
      await clearBanner();
      const listeners = new Map();
      chrome.set("window", {
        setTimeout: (fn) => fn,
        addEventListener(type, fn) {
          listeners.set(type, [...(listeners.get(type) ?? []), fn]);
        },
        removeEventListener() {},
      });
      chrome.set("document", {
        addEventListener() {},
        getElementById: () => null,
      });
      save.wireUnloadGuard();
      const doc = await docs.createDoc("עוזב", "גוף");
      runtime.setCurrentDoc(doc);
      runtime.setCurrentBinding(null);
      runtime.setView({
        state: { doc: { toString: () => "מה שכתבתי", length: 9 } },
        dispatch() {},
        focus() {},
      });
      save.scheduleSave();
      const ev = {
        prevented: false,
        preventDefault() {
          this.prevented = true;
        },
        returnValue: undefined,
      };
      for (const fn of listeners.get("beforeunload") ?? []) fn(ev);
      ok("a window close or reload with unsaved changes asks before leaving", ev.prevented);
      await save.flushSaves();
    }
  } finally {
    opendocs.reset();
    tabs.reset();
    runtime.setCurrentDoc(undefined);
    runtime.setCurrentBinding(null);
    for (const id of save.dirtyDocuments()) save.markFileSaved(id);
    chrome.restore();
  }
}
