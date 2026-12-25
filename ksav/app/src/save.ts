// Keeping the writer's text.
//
// Saving is its own concern, on its own timer, with its own error handling.
//
// It used to be a side effect of compiling: `runCompile` wrote the document to
// storage on its way to the renderer, *before* the try block. So when storage
// filled up, the write threw, the compile never ran, nothing caught it, the
// status line said "rendering…" forever — and every keystroke after that was
// discarded in silence. A writer typed four hundred thousand characters into a
// buffer that had stopped being persisted and had no way to know.
//
// Two rules come out of that, and they are the whole design here:
//   • Saving must not depend on rendering. A render is a convenience; a save is
//     the writer's work.
//   • A save that fails must be impossible to miss. Not a console line, not a
//     status flicker — a banner that stays until the problem is fixed.

import * as docs from "./docs";
import * as files from "./files";
import { el, noticeHost } from "./dom";
import { t } from "./i18n";
import * as runtime from "./runtime";
import { settings } from "./settings";
import { troubleSaid } from "./diagnostics";
import * as watch from "./watch";
import * as crash from "./crash";

const SAVE_DEBOUNCE_MS = 600;

let saveTimer: number | undefined;
/** Resolves when no save is in flight — awaited before anything reads storage. */
let savePending: Promise<boolean> = Promise.resolve(true);
/** True while the editor holds text that has not reached durable storage. */
let unsavedChanges = false;
/**
 * How many times the document has changed, ever.
 *
 * The counter `unsavedChanges` needed and did not have (#177). A save captures
 * the text, awaits the write, and then announces *nothing is unsaved* — and that
 * announcement was unconditional, so a keystroke landing while the write was in
 * flight set the flag and the older write then cleared it. For up to the 600 ms
 * debounce the newest text was unsaved while the module said otherwise, and the
 * only readers of that flag are the three leaving hooks: closing or hiding the
 * tab in that window skipped the flush.
 *
 * Serialising the writes (`savePending`) does not help — the two writes are in
 * order, and it is the older one's *answer* that is wrong. What identifies the
 * answer is which document state it wrote, so the state is numbered and the flag
 * is cleared only if the number has not moved.
 *
 * Bumped by `markFileDirty`, which is what an edit does — in this module, and in
 * `assets.attachAsset`, because a document whose assets changed is a document
 * whose bytes changed whatever the caret did.
 */
let editGeneration = 0;
/**
 * Which documents differ from the file they are bound to, by id.
 *
 * **A `Set`, not a boolean.** It was one global flag for a library of
 * documents, and `watch.known` — a `Map` keyed by document id, twelve lines
 * away in another module — is the same fact kept the other way. `openDoc`
 * cleared the flag on every switch, so opening a second document and coming
 * back lost the dot in the title bar *and* skipped the write-back: a file with
 * unsaved changes reported itself as saved.
 *
 * Keyed the same way `watch.known` is, because they answer two halves of one
 * question — has the editor moved, and has the file moved — and a boolean could
 * only ever answer the first one for whichever document was last touched.
 */
const dirtyDocs = new Set<string>();

/** The document these questions are about, unless one is named. */
function docId(id?: string): string | undefined {
  return id ?? runtime.currentDoc?.id;
}
/** The failure currently on screen, so it is only rendered once. */
let saveFailure: string | null = null;

/**
 * The bound file changed on disk before this save could write it.
 *
 * A background write stands down silently (the watcher raises its own notice),
 * but a save the writer asked for by leaving the document has to say why it did
 * not happen, through the same failure banner as a full store or a conflict.
 */
export class FileChangedOnDiskError extends Error {
  constructor(name: string) {
    super(`the file "${name}" changed on disk since Ksav opened it`);
    this.name = "FileChangedOnDiskError";
  }
}

export function hasUnsavedChanges(): boolean {
  return unsavedChanges;
}
/** Does `id` — the open document by default — differ from its file? */
export function hasUnsavedFileChanges(id?: string): boolean {
  const doc = docId(id);
  return !!doc && dirtyDocs.has(doc);
}
export function markFileSaved(id?: string) {
  const doc = docId(id);
  if (!doc) return;
  if (dirtyDocs.delete(doc)) updateTitleBar(); // the dot in the title bar clears
}
export function markFileDirty(id?: string) {
  const doc = docId(id);
  // Every edit counts, including one made while a write is in flight — that is
  // what `saveNow` compares against before it clears the unsaved flag (#177).
  editGeneration += 1;
  if (!doc) return;
  const was = dirtyDocs.has(doc);
  dirtyDocs.add(doc);
  if (!was) updateTitleBar();
}
/** Every document with unwritten changes, for a test to look at. */
export function dirtyDocuments(): readonly string[] {
  return [...dirtyDocs];
}
export function currentFailure(): string | null {
  return saveFailure;
}

// ---------------------------------------------------------------- what Ctrl+S can do
//
// Three things, and which one it is depends on two facts that live in two other
// modules — hence one function here that takes both and answers.

/**
 * What a manual Save can actually do for this document.
 *
 *   `writeBack`   — there is a file and Ksav may write to it. The ordinary case.
 *   `pickAFile`   — this platform has files, and this document is not bound to
 *                   one (or is bound to one it may no longer write to). Ask.
 *   `libraryOnly` — this platform has no writable files at all. The text is kept
 *                   where it already is, and nothing is downloaded.
 *
 * # Why the third one exists
 *
 * It is a bug report: *"Saving in browser is weird. I keep downloading. There is
 * no way to save it without many downloads of one file."*
 *
 * Firefox and Safari have no `showSaveFilePicker`, so `files.saveAs` there falls
 * to the download tier — a copy pushed into the downloads folder, with no handle
 * and nothing to write back to. `saveFile` used to end in an unconditional Save
 * As, so **every Ctrl+S downloaded another copy**: `sefer.ksav`,
 * `sefer(1).ksav`, `sefer(2).ksav`, and no way to tell which of them was
 * current. Each one also left a `download` binding behind, which made the title
 * bar name a file Ksav could never write and hang a permanent unsaved-changes
 * dot beside it.
 *
 * The chain that produced that is the reason this is a function and not three
 * `if`s in the shell: `canWriteBack(binding)` is false for the download tier
 * *and* `saveAs` silently degrades to a download, so the two honest halves
 * composed into a dishonest whole, and neither half was wrong on its own. Here
 * the composition is one expression with a name, and `save.test.mjs` states the
 * whole table — including the row that says a download binding in a browser
 * without file access must never route to another download.
 */
export type SaveRoute = "writeBack" | "pickAFile" | "libraryOnly";

export function saveRoute(binding: files.FileBinding | null, realFiles: boolean): SaveRoute {
  if (files.canWriteBack(binding)) return "writeBack";
  return realFiles ? "pickAFile" : "libraryOnly";
}

/** Queue a save of the open document. Cheap to call on every keystroke. */
export function scheduleSave() {
  if (!runtime.currentDoc || runtime.switching) return;
  unsavedChanges = true;
  markFileDirty(); // first edit since the last file save: show the dot
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void saveNow(), SAVE_DEBOUNCE_MS);
}

/**
 * Write the open document to storage now.
 *
 * Serialised through `savePending` so two saves can never interleave, and so
 * callers that need the stored copy to be current (export, Save-to-file, opening
 * another document) can simply await it.
 *
 * On the desktop a bound document's **file** is its store (#309): `putDoc` writes
 * the file and leaves only metadata in IndexedDB, so "saved" in the UI means the
 * file on disk, not a browser database a thirty-second timer copies out later.
 * The browser build keeps its IndexedDB record unchanged.
 *
 * `force` is a manual Save that has already asked the writer about a file that
 * changed outside Ksav: an automatic save must stand down, but the writer has
 * answered the question and the overwrite is theirs to choose.
 */
export function saveNow(opts: { force?: boolean } = {}): Promise<boolean> {
  clearTimeout(saveTimer);
  if (!runtime.currentDoc || runtime.switching) return savePending;
  savePending = savePending.then(async () => {
    const doc = runtime.currentDoc;
    if (!doc || runtime.switching) return true;
    doc.body = runtime.view ? runtime.docText() : doc.body;
    // A document the writer never renamed takes its title from its own first
    // heading, so the library is readable either way.
    if (doc.title === t("untitled")) {
      const guess = docs.guessTitle(doc.body, t("untitled"));
      if (guess && guess !== t("untitled")) {
        doc.title = guess;
        updateTitleBar();
      }
    }
    try {
      // Read **before** the write is awaited, so `gen` names the document state
      // this write actually carried. A keystroke after this point bumps it and
      // the flag stays set (#177).
      const gen = editGeneration;
      if (doc.fileBacked) {
        // `openDoc` recalls the binding a moment after the text is on screen;
        // a save scheduled right then still knows which file the document is.
        let binding = runtime.currentBinding;
        if (!binding || binding.kind !== "tauri") binding = await files.bindingFor(doc.id);
        if (!binding || !files.canWriteBack(binding)) {
          reportSaveFailure(
            new Error("NotAllowedError: this document is bound to a file that cannot be written"),
          );
          return false;
        }
        // A background write must never resolve a conflict: the file moved
        // underneath, so stand down and leave it to the writer (the watcher's
        // notice and the unsaved dot are both up). A save that stands down with
        // unsaved text in hand also has to say why through the failure banner,
        // or leaving the document would look as if it had succeeded.
        if (!opts.force && (await watch.checkFile(doc.id, binding)) === "changed") {
          if (unsavedChanges || hasUnsavedFileChanges(doc.id)) {
            reportSaveFailure(new FileChangedOnDiskError(binding.name));
          }
          return false;
        }
        await docs.putDoc(doc);
        if (editGeneration === gen) {
          unsavedChanges = false;
          markFileSaved(doc.id);
          updateTitleBar();
        }
        await watch.markInSync(doc.id, binding);
        fileWritten();
        clearSaveFailure();
        crash.clearFor(doc.id);
        return true;
      }
      await docs.putDoc(doc);
      if (editGeneration === gen) {
        unsavedChanges = false;
        // A document with no writable file has nothing for the dot to be
        // behind. `scheduleSave` marked it dirty to show the dot for a bound
        // file, but this write is its whole store — leaving the id in
        // `dirtyDocs` made a saved library document claim unsaved file changes
        // forever, so the leaving hooks kept stashing it as a recovery and
        // could overwrite the rescue of a document that really was in danger.
        if (!files.canWriteBack(runtime.currentBinding)) markFileSaved(doc.id);
      }
      clearSaveFailure();
      crash.clearFor(doc.id);
      return true;
    } catch (e) {
      reportSaveFailure(e);
      return false;
    }
  });
  return savePending;
}

/** Everything that must be in the store before we read it back out. */
export async function flushSaves(): Promise<void> {
  await saveNow();
}

/**
 * May the writer leave this document?
 *
 * Tries the save the same way `flushSaves` does and answers whether the document
 * is safe to leave behind. A clean document may always be left: there is nothing
 * for a stand-down (a file that moved, say) to lose. A document with unsaved
 * changes is held where it is when the save failed, and the failure banner is
 * already up from `reportSaveFailure` so the writer is told why.
 */
export async function saveBeforeLeaving(): Promise<boolean> {
  const landed = await saveNow();
  if (landed) return true;
  return !unsavedChanges && !hasUnsavedFileChanges();
}

/**
 * Run a document write in the same queue the saves use.
 *
 * `saveNow` serialises itself through `savePending` so two saves cannot
 * interleave, and a write that goes straight to `docs.putDoc` — attaching an
 * asset does — stands outside that queue. The two then land in whatever order
 * the store answers: the asset write carries the body the document object held
 * when the image was picked, which the 600 ms debounce had not yet caught up
 * with, and if it lands after the save that carried the newer text it puts the
 * older body back. Every character typed since the previous save was gone,
 * which is the same loss `store.update` closed for page-setup and layout writes.
 *
 * The caller is expected to have put the live text on the document first (what
 * `saveNow` does from the view); this only orders the write.
 */
export function serialized<T>(work: () => Promise<T>): Promise<T> {
  const mine = savePending.then(work, work);
  // The queue carries on either way: a write that failed has been reported to
  // its own caller, and the next save must not be blocked behind it.
  savePending = mine.then(
    () => true,
    () => false,
  );
  return mine;
}

/** The shell's title bar, refreshed when a document is auto-titled. */
let updateTitleBar: () => void = () => {};
/**
 * Called after a background write lands, so the shell can tell Girsa where the
 * document is (spec.md §10.4).
 *
 * A hook rather than a direct call, for the reason every other one in this
 * module is: `save.ts` is a pure module the suite imports, and reaching into
 * the backend from here would put the loopback inside the save path. The shell
 * wires it; a build with no Girsa half wires nothing.
 */
let fileWritten: () => void = () => {};
export function onFileWritten(fn: () => void) {
  fileWritten = fn;
}

export function onUpdateTitleBar(fn: () => void) {
  updateTitleBar = fn;
}

/**
 * Put a storage failure in front of the writer and keep it there.
 *
 * Deliberately a modal-weight banner rather than a status message: the failure
 * mode this replaces was silent data loss, and the only safe response is to stop
 * the writer and tell them their text is not being kept.
 */
export function reportSaveFailure(e: unknown) {
  const full = e instanceof docs.StorageFullError;
  const bad = troubleSaid(e, "save_file");
  const msg = full ? t("storageFull") : `${t("saveFailed")} — ${bad.said}`;
  if (saveFailure === msg) return;
  saveFailure = msg;
  document.getElementById("save-error")?.remove();
  const banner = el("div", { id: "save-error", class: "save-error", role: "alert" }, [
    // The banner shows the sentence; the machine's own string is on the hover,
    // because the writer needs to know their text is not being kept and the bug
    // report needs the rest.
    el("span", { class: "save-error-text", title: bad.detail }, [msg]),
    // **A key, not `t("retrySave")`.** The banner is built once, when the save
    // fails, and then lives in the DOM for as long as the problem does — so the
    // resolved string stayed in the language it was born in. `browserlang`'s
    // residue fence named this one specifically: it has an English value, so
    // nothing about it is legitimately Hebrew. The *sentence* beside it is
    // composed and has no key, and stays literal.
    el(
      "button",
      { class: "save-error-act", type: "button", "data-i18n": "retrySave", onClick: () => void saveNow() },
      [t("retrySave")],
    ),
    el("button", { class: "save-error-act", type: "button", onClick: exportBackup }, [
      t("downloadBackup"),
    ]),
  ]);
  noticeHost().append(banner);
}

function clearSaveFailure() {
  if (!saveFailure) return;
  saveFailure = null;
  document.getElementById("save-error")?.remove();
}

/**
 * The escape hatch from a full store: get the text out of the browser entirely.
 *
 * Offered on the failure banner itself, because "your work is not being saved"
 * is only half an answer without a way to rescue it.
 */
export function exportBackup() {
  const doc = runtime.currentDoc;
  files.download(
    `${runtime.fileStem()}.ksav`,
    docs.serializeDoc({ ...doc, body: runtime.docText() }, settings.customCommands),
  );
}

// ---------------------------------------------------------------- the bound file
//
// Keeping the bound file up to date on its own, the way the library copy is.
// Manual-only file saving means the .ksav on disk drifts behind the document
// every session, and the writer discovers it at the worst moment — when they
// open the file somewhere else.

export const FILE_AUTOSAVE_MS = 30_000;

/**
 * Write back to the bound file, if there is one and it is already authorised.
 *
 * Only ever writes to a binding that can be written back to and whose permission
 * is already granted: prompting for filesystem access out of a background timer
 * would be its own bug.
 */
export async function autosaveToFile(enabled: boolean, text: () => Promise<string>) {
  const doc = runtime.currentDoc;
  const binding = runtime.currentBinding;
  if (!doc || !hasUnsavedFileChanges(doc.id) || !enabled || !binding || !files.canWriteBack(binding)) {
    return false;
  }
  const docId = doc.id;
  // The document and its binding can both move while this is awaiting: the
  // timer fires every thirty seconds, and opening another sefer does not wait
  // for it. A write that captured A's binding and then read B's text puts one
  // sefer's words into another sefer's file, and clears B's dirty mark. So the
  // identity is checked again on the far side of every await that could have
  // let a switch in, and the write only lands if both still name the same doc.
  const samePlace = () => runtime.currentDoc?.id === docId && runtime.currentBinding === binding;
  if (!(await files.hasWritePermission(binding))) return false;
  if (!samePlace()) return false;
  // The check this whole module was missing. A background timer overwriting a
  // file that somebody else changed is the quietest data loss there is: no
  // error, no prompt, nothing in the log, and the other copy simply gone. An
  // *automatic* write must never resolve a conflict — it stands down and leaves
  // it to the writer, who is told by the watcher.
  if ((await watch.checkFile(docId, binding)) === "changed") {
    return false;
  }
  if (!samePlace()) return false;
  try {
    const gen = editGeneration;
    const body = await text();
    if (!samePlace()) return false;
    if (!(await files.saveTo(binding, body))) return false;
    // The dot in the title bar means *the file is behind the editor*, and an
    // edit that arrived while this write was in flight is behind too — so the
    // dot stays. Same race as the library copy's flag, same counter (#177).
    const moved = editGeneration !== gen;
    // Named, not the current doc: this write belongs to `docId` whatever the
    // window switched to while it was in flight.
    if (!moved) markFileSaved(docId);
    await watch.markInSync(docId, binding);
    if (!moved) updateTitleBar(); // the background write cleared the file: drop the dot
    clearSaveFailure();
    crash.clearFor(docId);
    // …and the library learns where the document is, on an autosave as much as
    // on a Ctrl+S. A registry that only heard about the saves a writer made by
    // hand would answer *nothing cites this* for every document they left the
    // autosave to look after — which is most of them.
    fileWritten();
    return true;
  } catch (e) {
    // A background save that cannot write is still a save that failed. It used
    // to be swallowed here, so a full disk or a lapsed permission looked like a
    // quiet thirty-second timer while the bound file fell further behind the
    // editor. The failure banner is the same one a manual save raises, and it
    // stays until a later write lands (`clearSaveFailure` above).
    reportSaveFailure(e);
    return false;
  }
}

// ---------------------------------------------------------------- leaving

/**
 * Don't let a close throw work away.
 *
 * Two different things can be unsaved, and they need different treatment. The
 * library copy is written on a short debounce, so on the way out we simply flush
 * it — no prompt, because there is nothing for the writer to decide. The *file*
 * on disk is another matter: only the writer knows whether they meant to save
 * it, so that one asks. Closing a tab with unsaved changes to a bound file used
 * to lose them with no prompt at all.
 */
export function wireUnloadGuard() {
  /**
   * Park the unsaved text in localStorage before anything asynchronous runs.
   *
   * `saveNow` on the way out starts an IndexedDB transaction, and the browser is
   * free to abandon it when the page goes away — so the flush is best effort and
   * this is the copy that survives. It is synchronous on purpose, the same
   * reason `crash.ts`'s rescue is. `crash.clearFor` removes it once a real save
   * lands, and `worthOffering` refuses to offer text the document already has.
   */
  const stashLeaving = () => {
    if (!unsavedChanges && !hasUnsavedFileChanges()) return;
    const doc = runtime.currentDoc;
    if (!doc) return;
    crash.stash(doc.title, runtime.docText(), doc.id);
  };
  window.addEventListener("beforeunload", (e) => {
    stashLeaving();
    if (unsavedChanges) void saveNow();
    const binding = runtime.currentBinding;
    // The asynchronous save above cannot be awaited before the page goes away,
    // so a document the editor still holds — even in the 600 ms debounce, and
    // especially when the last save failed — is a close or reload the browser
    // has to ask about. The library copy is not lost on the ordinary path (the
    // flush runs on its own), but a full store or a conflict is exactly the
    // moment the flush may not land and the rescue stash is the only copy.
    if (
      saveFailure ||
      unsavedChanges ||
      (hasUnsavedFileChanges() && binding && files.canWriteBack(binding))
    ) {
      e.preventDefault();
      // Browsers ignore the string and show their own wording, but returnValue
      // still has to be set for the prompt to appear at all.
      e.returnValue = "";
      return "";
    }
    return undefined;
  });
  // `beforeunload` is not guaranteed on mobile or when a tab is discarded;
  // `pagehide` is the one that actually fires there.
  window.addEventListener("pagehide", () => {
    stashLeaving();
    if (unsavedChanges) void saveNow();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") return;
    stashLeaving();
    if (unsavedChanges) void saveNow();
  });
}
