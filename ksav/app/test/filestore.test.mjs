// On the desktop the bound file is the document's store (#309).
//
// A document opened from a path the writer can see lives in two stores if the
// browser database keeps a copy: the app writes IndexedDB on a 600 ms debounce
// and the file on a thirty-second timer, and two copies of one sefer reconciled
// by timestamps is how work gets lost. For `kind: "tauri"` bindings the file is
// the store now — the library record keeps the path and metadata, `saveNow`
// writes the file — and the browser build keeps IndexedDB unchanged.
//
// The shell is stubbed at `window.__TAURI_INTERNALS__`, which is what
// `@tauri-apps/api`'s `invoke` reads, so what runs below is the shipping path
// and not a mock of it.

import { check, ok, installChrome, resetStorage } from "./harness.mjs";
import * as docs from "../.tmp-test/docs.mjs";
import * as files from "../.tmp-test/files.mjs";
import * as store from "../.tmp-test/store.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import * as watch from "../.tmp-test/watch.mjs";
import {
  saveNow,
  hasUnsavedChanges,
  hasUnsavedFileChanges,
  markFileDirty,
  markFileSaved,
} from "../.tmp-test/save.mjs";

const PATH = "/tmp/ksav-filestore-test.ksav";
const TAURI = { kind: "tauri", name: "kuntres.ksav", path: PATH };

export async function run() {
  const wasView = runtime.view;
  const chrome = installChrome();
  const disk = new Map();
  let allowed = true;
  let mtime = 1_000;
  globalThis.window.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args = {}) => {
      switch (cmd) {
        case "ksav_path_allowed":
          return allowed;
        case "ksav_confirm_write":
          return true;
        case "ksav_write_file":
          if (!allowed) throw "path-not-allowed: refusing to write";
          disk.set(args.path, args.contents);
          mtime += 1_000;
          return null;
        case "ksav_read_file":
          if (!allowed) throw "path-not-allowed: refusing to read";
          if (!disk.has(args.path)) throw "No such file or directory (os error 2)";
          return disk.get(args.path);
        case "ksav_file_stamp": {
          if (!allowed || !disk.has(args.path)) return null;
          return { mtime, size: disk.get(args.path).length };
        }
        case "ksav_layout_read":
        case "ksav_layout_write":
          return null;
        default:
          throw new Error(`unexpected shell command ${cmd}`);
      }
    },
  };

  try {
    await resetStorage();
    await docs.init("STARTER", "Untitled");

    // ------------------------------------- the browser build keeps IndexedDB
    {
      const browser = await docs.createDoc("browser", "text", [], undefined, {});
      const raw = await store.get(store.DOCS, browser.id);
      check("a browser document still keeps its body in the store", raw.body, "text");
      ok("and is not marked file-backed", !raw.fileBacked);
    }

    // --------------------------- a desktop document keeps metadata, not a copy
    {
      const doc = await docs.createDoc(
        "kuntres",
        "one\n",
        [],
        undefined,
        { dir: "rtl" },
        { fileBacked: true },
      );
      await files.rememberBinding(doc.id, TAURI);
      let raw = await store.get(store.DOCS, doc.id);
      check("a file-backed record holds no body", raw.body, "");
      check("and no assets", raw.assets, []);
      check("and says it is file-backed", raw.fileBacked, true);
      ok(
        "the library entry keeps the document",
        docs.library().some((e) => e.id === doc.id && e.title === "kuntres"),
      );

      doc.body = "two\n";
      await docs.putDoc(doc);
      check("putDoc writes the bound file", disk.get(PATH), docs.serializeDoc(doc, ""));
      raw = await store.get(store.DOCS, doc.id);
      check("and the record still holds no body", raw.body, "");
      const back = await docs.getDoc(doc.id);
      check("getDoc reads the text back from the file", back.body, "two\n");
      check("and comes back file-backed", back.fileBacked, true);

      // --------------------------------------- saveNow writes the file itself
      runtime.setCurrentDoc({ ...back, body: "two\n" });
      runtime.setCurrentBinding(TAURI);
      runtime.setView({
        state: { doc: { toString: () => "three\n", length: 6 } },
        dispatch() {},
        focus() {},
      });
      watch.markInSync(doc.id, TAURI);
      markFileSaved();
      markFileDirty();
      check("saveNow succeeds for a file-backed document", await saveNow(), true);
      check(
        "…and writes the editor's text to the file",
        disk.get(PATH),
        docs.serializeDoc({ ...runtime.currentDoc, body: "three\n" }, ""),
      );
      raw = await store.get(store.DOCS, doc.id);
      check("…leaving no body in the store", raw.body, "");
      check("…and nothing unsaved", hasUnsavedChanges(), false);
      check("…and no dot in the title bar", hasUnsavedFileChanges(), false);

      // A file changed outside Ksav stands the automatic save down.
      markFileDirty();
      watch.markConflicted(doc.id);
      const before = disk.get(PATH);
      check("a changed file makes saveNow stand down", await saveNow(), false);
      check("…and writes nothing", disk.get(PATH), before);
      // Leave no document of ours marked dirty for the next file in the suite.
      markFileSaved(doc.id);
    }

    // ------------------------------- the one-time migration of bound records
    {
      await resetStorage();
      await docs.init("STARTER", "Untitled");
      localStorage.clear();
      // The app's record is newer than the file: its text is written out, then
      // dropped from the store.
      const legacy = { id: "legacy-newer", title: "חדש", body: "שורה חדשה\n", assets: [], updated: 5_000 };
      await store.put(store.DOCS, legacy.id, legacy);
      localStorage.setItem(
        "ksav.library",
        JSON.stringify([{ id: legacy.id, title: legacy.title, updated: legacy.updated }]),
      );
      localStorage.setItem("ksav.currentDoc", legacy.id);
      await files.rememberBinding(legacy.id, TAURI);
      disk.set(PATH, "שורה ישנה\n");
      mtime = 1_000;
      const opened = await docs.init("STARTER", "Untitled");
      check("the legacy document opens", opened.id, legacy.id);
      check("with Ksav's text, the newer one", opened.body, "שורה חדשה\n");
      check("the file was written with it", disk.get(PATH), "שורה חדשה\n");
      const raw = await store.get(store.DOCS, legacy.id);
      check("and the body is dropped from the store", raw.body, "");
      check("…and the record is file-backed", raw.fileBacked, true);

      // The record and the file agree already: no write, just the drop.
      await resetStorage();
      await docs.init("STARTER", "Untitled");
      localStorage.clear();
      const same = { id: "legacy-same", title: "זהה", body: "אותו טקסט\n", assets: [], updated: 1_000 };
      await store.put(store.DOCS, same.id, same);
      localStorage.setItem(
        "ksav.library",
        JSON.stringify([{ id: same.id, title: same.title, updated: same.updated }]),
      );
      localStorage.setItem("ksav.currentDoc", same.id);
      await files.rememberBinding(same.id, TAURI);
      disk.set(PATH, "אותו טקסט\n");
      mtime = 1_000;
      const reopened = await docs.init("STARTER", "Untitled");
      check("the agreeing record opens from its file", reopened.body, "אותו טקסט\n");
      const dropped = await store.get(store.DOCS, same.id);
      check("and its body is dropped from the store", dropped.body, "");
    }

    // A `.ksav` written by an editor that adds a UTF-8 byte-order mark is still
    // the same document. `trimStart` ignores the mark when deciding it looks like
    // JSON, but `JSON.parse` refused the mark in the string it was handed, so the
    // file fell through to the plain-text branch and opened as raw JSON.
    {
      const withAsset = docs.serializeDoc({
        title: "ספר",
        body: "תוכן",
        assets: [{ name: "a.png", data: "YQ==", kind: "image" }],
      });
      const bomParsed = docs.parseDoc("\uFEFF" + withAsset, "fallback");
      check("a .ksav file with a BOM still parses as a document", bomParsed.assets.length, 1);
      check("…keeping its title", bomParsed.title, "ספר");
      check("…and its body", bomParsed.body, "תוכן");
      check("a plain text file's BOM is not part of the text", docs.parseDoc("\uFEFFשלום", "F").body, "שלום");
    }

    // Deleting the open document removes it from the library, but the switch to
    // the next document flushes saves first — and the deleted document is still
    // `runtime.currentDoc` at that moment. Its stale object was written straight
    // back into the library with its text, resurrecting the document the writer
    // had just deleted.
    {
      const doomed = await docs.createDoc("נמחק", "הטקסט שלו");
      runtime.setCurrentDoc(doomed);
      runtime.setCurrentBinding(null);
      runtime.setView({
        state: { doc: { toString: () => "הטקסט שלו", length: 11 } },
        dispatch() {},
        focus() {},
      });
      await docs.deleteDoc(doomed.id);
      await saveNow();
      check(
        "a deleted document's queued save does not bring it back",
        docs.library().some((e) => e.id === doomed.id),
        false,
      );
      check("and nothing is stored under its id", await docs.getDoc(doomed.id), null);
    }
  } finally {
    delete globalThis.window.__TAURI_INTERNALS__;
    runtime.setCurrentBinding(null);
    runtime.setSwitching(false);
    chrome.restore();
    runtime.setView(wasView);
  }
}
