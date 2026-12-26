// The writer's work, and the two places it is kept.
//
// `save.ts` and `files.ts` had no test between them, and they are the modules
// where a bug costs an evening rather than a re-render. Both were missing from
// `run.mjs`'s list.
//
// `save.ts`'s own header records why it exists: `runCompile` used to write the
// document to storage on its way to the renderer, before its own try block, so a
// storage failure stopped the render, was never caught, and **silently stopped
// every save after it**. The split is the fix. What was never asserted is the
// part of the fix a person would notice — that a failure is announced and stays
// announced, that a background write stands down rather than overwriting a file
// somebody else changed, and that the dot in the title bar means what it says.
//
// The autosave conflict check is the one to read closely. It is the guard the
// module was missing, and its comment is exact: "a background timer overwriting
// a file that somebody else changed is the quietest data loss there is: no
// error, no prompt, nothing in the log, and the other copy simply gone."

import { check, ok, notOk, installChrome } from "./harness.mjs";
import {
  hasUnsavedChanges,
  hasUnsavedFileChanges,
  markFileSaved,
  markFileDirty,
  dirtyDocuments,
  currentFailure,
  saveNow,
  scheduleSave,
  flushSaves,
  serialized,
  onUpdateTitleBar,
  reportSaveFailure,
  autosaveToFile,
  saveRoute,
  wireUnloadGuard,
  FILE_AUTOSAVE_MS,
} from "../.tmp-test/save.mjs";
import { recovery, clearRecovery, clearFor } from "../.tmp-test/crash.mjs";
import { canWriteBack, supportsRealFiles, fileStamp, saveTo, saveAs, openFile } from "../.tmp-test/files.mjs";
import { troubleSaid } from "../.tmp-test/diagnostics.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import * as docs from "../.tmp-test/docs.mjs";
import * as watch from "../.tmp-test/watch.mjs";
import * as assets from "../.tmp-test/assets.mjs";

const TAURI = { kind: "tauri", name: "kuntres.ksav", path: "/tmp/kuntres.ksav" };
const DOWNLOAD = { kind: "download", name: "kuntres.ksav" };

export async function run() {
  const chrome = installChrome();
  try {
    // ------------------------------------------------ which tier a binding is

    {
      // The three tiers are not interchangeable and the difference is exactly
      // "can this be written back to". The download tier never wrote a file
      // anywhere Ksav can find again, which is why every path that would write
      // to it has to ask first.
      ok("a desktop path can be written back to", canWriteBack(TAURI));
      ok("and a browser handle can", canWriteBack({ kind: "handle", name: "a", handle: {} }));
      notOk("a download cannot", canWriteBack(DOWNLOAD));
      notOk("and neither can no binding at all", canWriteBack(null));
      ok("the platform test answers without a window", typeof supportsRealFiles() === "boolean");
    }

    // ------------------------------------------------ what Ctrl+S can do
    //
    // The whole table, because the bug was in the composition and not in any of
    // its parts: *"Saving in browser is weird. I keep downloading. There is no
    // way to save it without many downloads of one file."*
    //
    // Every row below was individually correct before. `canWriteBack` was right
    // that a download binding cannot be written to; `saveAs` was right to fall
    // back to a download where there is no picker; and `saveFile` was right that
    // a document with nowhere to go should offer a Save As. Composed, they made
    // Ctrl+S download a new copy every time it was pressed — for ever, since no
    // number of downloads ever produces a binding that can be written back to.

    {
      const HANDLE = { kind: "handle", name: "kuntres.ksav", handle: {} };
      // A real file, and the platform that has it.
      check("a desktop path is written to", saveRoute(TAURI, true), "writeBack");
      check("so is a browser handle", saveRoute(HANDLE, true), "writeBack");

      // No file yet, on a platform that has them: ask where it goes. Once.
      check("an unbound document asks where to save", saveRoute(null, true), "pickAFile");

      // **The row this whole change is about.** Firefox: no picker, so nothing
      // can ever become writable, so Save keeps the text where it already is.
      check("with no file access, Save keeps it here", saveRoute(null, false), "libraryOnly");
      check(
        "and a downloaded copy does not make Save download another one",
        saveRoute(DOWNLOAD, false),
        "libraryOnly",
      );
      // On a browser that *does* have the picker, a leftover download binding is
      // not a file either — but there it can be made into one, so it asks.
      check("where a real file is possible, a copy is an invitation to make one",
        saveRoute(DOWNLOAD, true), "pickAFile");

      // Stated as the property rather than as three examples: no combination of
      // inputs routes a browser without file access anywhere but the library.
      const everyBinding = [null, DOWNLOAD, TAURI, HANDLE];
      check(
        "nothing routes to a picker where there is no picker",
        everyBinding.map((b) => saveRoute(b, false)).filter((r) => r === "pickAFile"),
        [],
      );
    }

    {
      // `fileStamp` answers null for every way it can fail, on the stated
      // grounds that every caller answers all of them the same way: there is
      // nothing to compare, so do not claim a conflict. A throw here would be a
      // *false* conflict, which stops a save that should have happened.
      check("a download tier has no stamp", await fileStamp(DOWNLOAD), null);
      check("a path that cannot be read has none either", await fileStamp({ kind: "tauri", name: "x" }), null);
      check(
        "and a handle that throws is null, not an exception",
        await fileStamp({
          kind: "handle",
          name: "x",
          handle: { getFile: () => Promise.reject(new Error("gone")) },
        }),
        null,
      );
    }

    // ------------------------------------------------ the dot in the title bar

    {
      // The flag is **per document** now, so these need one open. It was a
      // single global boolean for a library of documents, twelve lines from
      // `watch.known` — a `Map` keyed by document id, holding the other half of
      // the same question.
      runtime.setCurrentDoc({ id: "one", title: "one", body: "" });
      let redraws = 0;
      onUpdateTitleBar(() => redraws++);
      markFileSaved();
      check("a saved file is not dirty", hasUnsavedFileChanges(), false);

      redraws = 0;
      markFileDirty();
      ok("the first edit since a save shows the dot", hasUnsavedFileChanges());
      check("and redraws the title bar exactly once", redraws, 1);

      markFileDirty();
      check("a second edit does not redraw it again", redraws, 1);

      markFileSaved();
      notOk("saving clears the dot", hasUnsavedFileChanges());
      check("and redraws once more", redraws, 2);

      markFileSaved();
      check("saving an already-clean file redraws nothing", redraws, 2);
    }

    // ------------------------------------- and the dot belongs to a document
    //
    // The bug: one global boolean for a library. `openDoc` cleared it on every
    // switch, so editing a file, opening a second document and coming back lost
    // the dot **and** skipped the write-back — a file with unsaved changes
    // reporting itself as saved, on the one route where that costs the writer
    // their work.
    {
      runtime.setCurrentDoc({ id: "one", title: "one", body: "" });
      markFileDirty();
      ok("document one is dirty", hasUnsavedFileChanges());

      runtime.setCurrentDoc({ id: "two", title: "two", body: "" });
      notOk("switching to another document does not inherit the dot", hasUnsavedFileChanges());
      ok("…and one is still dirty, asked by name", hasUnsavedFileChanges("one"));

      markFileSaved();
      ok("saving two leaves one alone", hasUnsavedFileChanges("one"));

      runtime.setCurrentDoc({ id: "one", title: "one", body: "" });
      ok("coming back to one, the dot is still there", hasUnsavedFileChanges());
      check("and exactly one document is unwritten", dirtyDocuments(), ["one"]);

      markFileSaved();
      check("saving it clears only it", dirtyDocuments(), []);
    }

    // ------------------------------------------------ a failure that stays put

    {
      const removed = [];
      const appended = [];
      chrome.set("document", {
        getElementById: (id) => (id === "save-error" ? { remove: () => removed.push(id) } : chrome.nodes[id] ?? null),
        createElement: () => ({
          className: "",
          children: [],
          setAttribute() {},
          addEventListener() {},
          append(...c) { this.children.push(...c); },
        }),
        querySelectorAll: () => [],
        body: { append: (n) => appended.push(n) },
      });

      check("nothing has failed yet", currentFailure(), null);
      reportSaveFailure(new Error("disk on fire"));
      ok("a failure is recorded", !!currentFailure());
      ok("and it is a sentence, not a stack", !currentFailure().includes("    at "));

      const first = currentFailure();
      const removedBefore = removed.length;
      reportSaveFailure(new Error("disk on fire"));
      check("the same failure twice does not stack a second banner", removed.length, removedBefore);
      check("and the recorded failure is unchanged", currentFailure(), first);
    }

    // ------------------------------------------------ the background write

    {
      // Every reason to stand down, one at a time, because each of them is a
      // separate way for the timer to overwrite something it should not.
      markFileSaved();
      runtime.setCurrentBinding(TAURI);
      check(
        "a clean document is not written",
        await autosaveToFile(true, async () => "טקסט"),
        false,
      );

      markFileDirty();
      check(
        "and neither is a dirty one when autosave is off",
        await autosaveToFile(false, async () => "טקסט"),
        false,
      );

      runtime.setCurrentBinding(DOWNLOAD);
      check(
        "nor one bound to a tier that cannot be written to",
        await autosaveToFile(true, async () => "טקסט"),
        false,
      );

      runtime.setCurrentBinding(null);
      check(
        "nor one with no file at all",
        await autosaveToFile(true, async () => "טקסט"),
        false,
      );
    }

    {
      // The interval is a fact the file watcher and the settings text both
      // depend on, so it is stated once and asserted to be a sane one.
      check("the background write is every thirty seconds", FILE_AUTOSAVE_MS, 30_000);
    }

    // ------------------------------------- a write that lands behind the writer
    //
    // #177. `saveNow` read the text, awaited the write, and then said
    // *nothing is unsaved* — unconditionally. A keystroke arriving while that
    // write was in flight set the flag and the older write cleared it, so the
    // newest text was unsaved while the module said otherwise, and the three
    // readers of that flag are all *leaving* hooks: closing or hiding the tab in
    // that window skipped the flush.
    //
    // An IndexedDB transaction commits on its own event-loop turn, never in a
    // microtask, so "the write has not landed yet" below is a fact rather than a
    // sleep — which is what makes the race testable at all.
    {
      const doc = { id: "race", title: "מרוץ", body: "אחד\n", updated: 1, assets: [] };
      runtime.setCurrentDoc(doc);
      runtime.setCurrentBinding(null);
      runtime.setView({
        state: { doc: { toString: () => "אחד\n", length: 4 } },
        dispatch() {},
        focus() {},
      });
      scheduleSave(); // an edit: the flag is set and the timer is armed
      ok("a keystroke marks the document unsaved", hasUnsavedChanges());
      const p = saveNow(); // …and this write carries it
      await Promise.resolve();
      await Promise.resolve();
      ok("the queued write has not landed yet", hasUnsavedChanges());
      scheduleSave(); // the writer types again, with that write still in flight
      await p;
      ok("a keystroke during a write leaves the document unsaved (#177)", hasUnsavedChanges());
      await saveNow(); // the newer text is written, and only then is it clean
      notOk("…and the next save clears it", hasUnsavedChanges());
    }

    // A library-only document has no file to be behind. `scheduleSave` marked
    // it dirty for the dot, and the save never cleared that because the file
    // write was assumed to be the thing that does. The mark outlived the save
    // and kept telling the leaving hooks that a saved document was unsaved.
    {
      const doc = { id: "library-only", title: "ספרייה", body: "שמור", updated: 1, assets: [] };
      runtime.setCurrentDoc(doc);
      runtime.setCurrentBinding(null);
      runtime.setView({
        state: { doc: { toString: () => "שמור", length: 4 } },
        dispatch() {},
        focus() {},
      });
      markFileSaved("library-only");
      scheduleSave();
      await saveNow();
      notOk("a saved library-only document is not a file behind", hasUnsavedFileChanges("library-only"));
      check("…and it is not left in the dirty set", dirtyDocuments().includes("library-only"), false);
    }

    // The same race on the *bound file*, which had it too: the dot in the title
    // bar was dropped by an autosave that had already read the text when the
    // writer typed again, so a document that was behind its file said it was
    // not. The fake handle is the only tier a test can actually write through —
    // its `createWritable` is plain JavaScript.
    {
      runtime.setCurrentDoc({ id: "dot", title: "dot", body: "" });
      let began;
      const started = new Promise((r) => (began = r));
      let release;
      const gate = new Promise((r) => (release = r));
      const handle = {
        queryPermission: async () => "granted",
        getFile: async () => ({ lastModified: 1, size: 4 }),
        createWritable: async () => ({
          write: async () => {
            began();
            await gate;
          },
          close: async () => {},
        }),
      };
      runtime.setCurrentBinding({ kind: "handle", name: "k.ksav", handle });
      markFileSaved();
      markFileDirty();
      const p = autosaveToFile(true, async () => "טקסט");
      await started; // the write is in flight, holding the text it read then
      markFileDirty(); // the writer types before it lands
      release();
      check("the autosave wrote the file", await p, true);
      ok("an edit during the write leaves the dot (#177)", hasUnsavedFileChanges());
    }

    // ------------------------------------------------ flushing before reading

    {
      // `flushSaves` is what export, Save-to-file and opening another document
      // await. With no open document it must resolve rather than hang — the
      // export path calls it before the writer has opened anything.
      runtime.setCurrentDoc(undefined);
      await flushSaves();
      ok("flushing with nothing open resolves", true);

      const doc = { id: "d1", title: "קונטרס", body: "פתיחה\n", updated: 1, assets: [] };
      runtime.setCurrentDoc(doc);
      runtime.setView({
        state: { doc: { toString: () => "פתיחה חדשה\n", length: 11 } },
        dispatch() {},
        focus() {},
      });
      await saveNow();
      const stored = await docs.getDoc("d1");
      ok("the open document reaches storage", !!stored);
      check("with the editor's text, not the stale copy", stored.body, "פתיחה חדשה\n");
      notOk("and nothing is left unsaved", hasUnsavedChanges());
    }

    {
      // A document write that is not a save — attaching an asset writes the
      // document record itself — runs in the save queue, so it cannot land
      // after a save that carried newer text and put the older body back.
      const doc = { id: "att", title: "רץ", body: "ישן\n", updated: 1, assets: [] };
      runtime.setCurrentDoc(doc);
      runtime.setCurrentBinding(null);
      runtime.setView({
        state: { doc: { toString: () => "חדש\n", length: 6 } },
        dispatch() {},
        focus() {},
      });
      const saving = saveNow();
      // What `attachAsset` does before queueing its write.
      doc.body = runtime.docText();
      const attached = serialized(() => docs.putDoc(doc));
      await Promise.all([saving, attached]);
      const back = await docs.getDoc("att");
      check("a document write queued behind a save keeps the newer text", back.body, "חדש\n");
    }

    {
      // Attaching an asset names its document before the file is read and the
      // write is queued. Both awaits can outlive a switch: reading
      // `runtime.currentDoc` after them attached the image to the arriving
      // document and left the one the writer attached it to without it.
      const a = await docs.createDoc("מקור", "גוף א");
      const b = await docs.createDoc("אחר", "גוף ב");
      runtime.setCurrentDoc(a);
      runtime.setCurrentBinding(null);
      runtime.setView({
        state: { doc: { toString: () => "גוף א", length: 5 } },
        dispatch() {},
        focus() {},
      });
      const RealFileReader = globalThis.FileReader;
      globalThis.FileReader = class {
        readAsDataURL() {
          this.result = "data:image/png;base64,YQ==";
          queueMicrotask(() => this.onload());
        }
      };
      try {
        let release;
        const holding = serialized(() => new Promise((r) => { release = r; }));
        await new Promise((r) => setTimeout(r, 0));
        const attaching = assets.attachAsset({ name: "pic.png", size: 4 }, "image");
        await new Promise((r) => setTimeout(r, 0));
        // The writer opens another sefer while the attachment waits its turn.
        runtime.setCurrentDoc(b);
        runtime.setView({
          state: { doc: { toString: () => "גוף ב", length: 5 } },
          dispatch() {},
          focus() {},
        });
        release();
        await Promise.all([holding, attaching]);
        const backA = await docs.getDoc(a.id);
        const backB = await docs.getDoc(b.id);
        ok(
          "an asset attached just before a switch lands on the document it was attached to",
          !!backA && backA.assets.some((x) => x.name === "pic.png"),
        );
        ok(
          "…and not on the document that arrived while it was reading",
          !backB || !backB.assets.some((x) => x.name === "pic.png"),
        );
      } finally {
        globalThis.FileReader = RealFileReader;
      }
    }

    {
      // Switching documents suspends saving, so the outgoing document's text
      // cannot be written over the incoming one. That flag is the whole reason
      // `runtime.switching` exists and nothing asserted it.
      const doc = { id: "d2", title: "אחר", body: "מקורי\n", updated: 1, assets: [] };
      runtime.setCurrentDoc(doc);
      runtime.setSwitching(true);
      await saveNow();
      check("nothing is written while switching", await docs.getDoc("d2"), null);
      runtime.setSwitching(false);
      await saveNow();
      ok("and it is written once the switch is done", !!(await docs.getDoc("d2")));
    }

    // ------------------------------- the two refusals a desktop save can meet
    //
    // `ksav_write_file` answers one of two ways and the answers are opposite:
    // *this path was never chosen in a dialog* is a Save-As, and *the disk
    // refused* is a sentence for the writer. `saveTo` caught both and returned
    // `false`, so a full disk produced a Save-As dialog, then another, and never
    // a word about the disk — while `fileui.saveFile`'s `catch`, which does name
    // it, was unreachable on the desktop because this function never threw.
    //
    // The stub is `@tauri-apps/api`'s real `invoke`, which reads
    // `window.__TAURI_INTERNALS__.invoke` — so what is asserted below is the
    // route that ships, not a mock of it.
    {
      let answer = async () => null;
      const asked = [];
      globalThis.window.__TAURI_INTERNALS__ = {
        invoke: async (cmd) => {
          asked.push(cmd);
          return answer();
        },
      };
      try {
        ok("the stub is a desktop window", supportsRealFiles(), "no __TAURI_INTERNALS__");
        answer = async () => {
          throw "path-not-allowed: refusing to write to a path that was not chosen in a dialog: /tmp/kuntres.ksav";
        };
        check("a path this session never chose is not a fault", await saveTo(TAURI, "טקסט"), false);

        const disk = "No space left on device (os error 28)";
        answer = async () => {
          throw disk;
        };
        let caught = null;
        try {
          await saveTo(TAURI, "טקסט");
        } catch (e) {
          caught = e;
        }
        check("the disk's refusal is thrown, not turned into a false", caught, disk);
        ok(
          "…and it reaches the writer as a sentence about the disk",
          troubleSaid(caught, "save_file").said.includes("no room left on the disk"),
          troubleSaid(caught, "save_file").said,
        );
        check("both refusals were asked of the shell", asked.length, 2);
      } finally {
        delete globalThis.window.__TAURI_INTERNALS__;
      }
    }

    // ------------------------ the autosave stands down on a file somebody else changed
    //
    // This is the guard the module was missing, and it is the quietest data loss
    // there is: a thirty-second timer overwriting a file that another program
    // changed — no error, no prompt, nothing in the log, the other copy simply
    // gone. Its comment said so and nothing asserted it, so the *next* refactor of
    // `autosaveToFile` could have dropped the check and the suite would have stayed
    // green.
    //
    // The conflict is set through `watch.markConflicted`, which is the same state
    // the watcher records when it sees the file move: a manual Save asks the
    // writer, an automatic one must not decide for them.
    {
      const asked = [];
      // Two commands, and each answer matters: `ksav_path_allowed` is the shell's
      // allow-list (the desktop build asks it *before* every automatic write, and a
      // `false` there stops the timer for a reason that has nothing to do with
      // conflicts), and `ksav_write_file` is the write itself.
      globalThis.window.__TAURI_INTERNALS__ = {
        invoke: async (cmd) => {
          asked.push(cmd);
          if (cmd === "ksav_path_allowed") return true;
          // A real stamp, because `checkFile` answers `changed` only when there
          // are two stamps to compare: with `null` here a conflicted document
          // reads as `unknown`, which the callers treat as safe.
          if (cmd === "ksav_file_stamp") return { mtime: 1_700_000_000, size: 42 };
          return null;
        },
      };
      try {
        runtime.setCurrentDoc({ id: "autosave-conflict", title: "kuntres", text: "טקסט" });
        runtime.setCurrentBinding(TAURI);
        watch.markInSync("autosave-conflict", TAURI);

        // First the positive half, because "it refused" means nothing if the timer
        // was not going to write anything anyway: a document in sync and dirty is
        // written by the timer.
        markFileDirty();
        check(
          "a document in sync and dirty is written by the timer",
          await autosaveToFile(true, async () => "טקסט"),
          true,
        );
        check(
          "…once",
          asked.filter((c) => c === "ksav_write_file").length,
          1,
        );

        // Now a file somebody else has changed, and the same timer.
        markFileDirty();
        watch.markConflicted("autosave-conflict");
        check(
          "an autosave refuses a file that changed outside",
          await autosaveToFile(true, async () => "טקסט"),
          false,
        );
        check(
          "…and writes nothing more",
          asked.filter((c) => c === "ksav_write_file").length,
          1,
        );

      } finally {
        delete globalThis.window.__TAURI_INTERNALS__;
        watch.forget("autosave-conflict");
        runtime.setCurrentBinding(null);
      }
    }

    // -------------------------- a document switch during the background write
    //
    // The timer fires every thirty seconds and does not wait for a switch. It
    // captured `runtime.currentBinding` first and read the text after awaiting
    // permission and the stamp, so a document switch in that window wrote B's
    // text into A's file and cleared the wrong document's dirty mark.
    {
      const writes = [];
      const handle = {
        queryPermission: async () => "granted",
        getFile: async () => ({ lastModified: 5, size: 10 }),
        createWritable: async () => ({
          write: async (t) => writes.push(t),
          close: async () => {},
        }),
      };
      const binding = { kind: "handle", name: "a.ksav", handle };
      runtime.setCurrentDoc({ id: "auto-a", title: "א", body: "", assets: [] });
      runtime.setCurrentBinding(binding);
      watch.markInSync("auto-a", binding);
      markFileSaved("auto-a");
      markFileDirty("auto-a");
      const landed = await autosaveToFile(true, async () => {
        runtime.setCurrentDoc({ id: "auto-b", title: "ב", body: "", assets: [] });
        return "הטקסט של א";
      });
      check("a switch during the read stops the file autosave", landed, false);
      check("…so nothing was written to the old binding", writes.length, 0);
      ok("…and the old document is still unwritten", hasUnsavedFileChanges("auto-a"));
      watch.forget("auto-a");
      runtime.setCurrentBinding(null);
    }

    // ---------------------- removing an asset marks its bound file as behind too
    //
    // `attachAsset` records that the bound file has changed; `removeAsset` did
    // not. `saveNow` wrote the library copy, left the dirty mark clear, and the
    // file autosave saw nothing to write — so the image the writer removed
    // stayed in the bound `.ksav` on disk for good.
    {
      const doc = await docs.createDoc("מסיר", "שלום", [
        { name: "pic.png", data: "YQ==", kind: "image" },
      ]);
      const live = { ...doc, assets: [{ name: "pic.png", data: "YQ==", kind: "image" }] };
      runtime.setCurrentDoc(live);
      let fileText = docs.serializeDoc(live, "");
      const handle = {
        queryPermission: async () => "granted",
        getFile: async () => ({ lastModified: 7, size: fileText.length }),
        createWritable: async () => ({
          write: async (t) => {
            fileText = t;
          },
          close: async () => {},
        }),
      };
      const binding = { kind: "handle", name: "m.ksav", handle };
      runtime.setCurrentBinding(binding);
      runtime.setView({
        state: { doc: { toString: () => "שלום", length: 4 } },
        dispatch() {},
        focus() {},
      });
      watch.markInSync(live.id, binding);
      markFileSaved(live.id);

      await assets.removeAsset("pic.png");
      ok("removing an asset marks the bound file behind", hasUnsavedFileChanges(live.id));
      check("…and the library copy is updated", (await docs.getDoc(live.id)).assets.length, 0);
      check(
        "the file autosave writes the removal",
        await autosaveToFile(true, async () => docs.serializeDoc(runtime.currentDoc, "")),
        true,
      );
      ok("…and the bound file no longer carries the image", !fileText.includes("pic.png"));
      watch.forget(live.id);
      runtime.setCurrentBinding(null);
    }

    // --------------- and the browser tier: a dismissed dialog is not a refusal
    //
    // `saveAs` had one `try` around both the picker and the write, so a
    // destination the writer chose and the disk then refused came back as
    // `null` — indistinguishable from "they closed the dialog", and nothing was
    // said. A Save-As that did not happen looked exactly like one called off.
    {
      globalThis.window.showSaveFilePicker = async () => ({
        name: "kuntres.ksav",
        createWritable: async () => ({
          write: async () => {
            throw "QuotaExceededError: quota exceeded";
          },
          close: async () => {},
        }),
      });
      try {
        let caught = null;
        try {
          await saveAs("kuntres", "טקסט");
        } catch (e) {
          caught = e;
        }
        ok(
          "a chosen destination the disk refuses is a fault, not a dismissal",
          caught !== null,
          "saveAs returned as if the dialog had been closed",
        );
        check("…and null still means dismissed", await (async () => {
          globalThis.window.showSaveFilePicker = async () => {
            throw new DOMException("cancelled", "AbortError");
          };
          return saveAs("kuntres", "טקסט");
        })(), null);
      } finally {
        delete globalThis.window.showSaveFilePicker;
      }
    }
    // ----------------- a picked file that cannot be read is not a dismissal
    //
    // On the tier with no File System Access API (Firefox, Safari) Open reads
    // the chosen file with a FileReader. Its `onerror` resolved `null` — the
    // same answer a cancelled dialog gives — so a file the browser could not
    // read (permission gone, removed since it was listed, a disk error) made
    // Open do nothing at all: no document, no sentence, nothing on screen to
    // say the file had been picked and not read. That is the rule the pickers
    // already learned (#398): only `AbortError` is a dismissal, everything
    // else is a fault the writer must hear about.
    {
      const readError = new DOMException("The file could not be read", "NotReadableError");
      const baseDoc = globalThis.document;
      const input = {
        style: {},
        listeners: {},
        addEventListener(type, fn) {
          (this.listeners[type] ??= []).push(fn);
        },
        click() {
          this.files = [{ name: "ספר.ksav" }];
          for (const fn of this.listeners.change ?? []) fn();
        },
        remove() {},
      };
      chrome.set("document", { ...baseDoc, createElement: () => input });
      const RealFileReader = globalThis.FileReader;
      globalThis.FileReader = class {
        readAsText() {
          queueMicrotask(() => {
            this.error = readError;
            this.onerror();
          });
        }
      };
      try {
        let outcome = "unsettled";
        try {
          outcome = await openFile();
        } catch (e) {
          outcome = e;
        }
        ok(
          "a chosen file the browser cannot read is an error, not a dismissed open",
          outcome !== null && typeof outcome === "object" && outcome.message === readError.message,
          `openFile resolved ${String(outcome)}`,
        );
      } finally {
        globalThis.FileReader = RealFileReader;
      }
    }

    // ------------------------- closing a tab with unsaved text leaves a copy
    //
    // The flush on the way out starts an IndexedDB transaction the browser may
    // abandon, so the leaving hooks park the text synchronously as well. This
    // is the last line of defence for closing a tab inside the 600 ms debounce.
    {
      const listeners = new Map();
      const fakeWindow = {
        setTimeout: () => 0,
        addEventListener(type, fn) {
          listeners.set(type, [...(listeners.get(type) ?? []), fn]);
        },
        removeEventListener() {},
      };
      chrome.set("window", fakeWindow);
      chrome.set("document", {
        addEventListener() {},
        getElementById: () => null,
      });
      wireUnloadGuard();
      clearRecovery();
      runtime.setCurrentDoc({ id: "leave-1", title: "עוזב", body: "", assets: [] });
      runtime.setCurrentBinding(null);
      runtime.setView({
        state: { doc: { toString: () => "מה שכתבתי", length: 9 } },
        dispatch() {},
        focus() {},
      });
      markFileSaved("leave-1");
      scheduleSave();
      for (const fn of listeners.get("pagehide") ?? []) fn({});
      check("closing the tab stashes the unsaved text", recovery()?.body, "מה שכתבתי");
      check("…with the document's id, so a save can clear it", recovery()?.id, "leave-1");
      clearFor("leave-1");
      check("and a landed save clears it", recovery(), null);
    }
  } finally {
    runtime.setSwitching(false);
    runtime.setCurrentBinding(null);
    chrome.restore();
  }
}
