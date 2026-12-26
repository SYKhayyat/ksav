// ---------------------------------------------------------------- the open document
//
// The app used to hold one nameless document in one localStorage key. It now
// holds a library; `runtime.currentDoc` is whichever one is open, and
// `runtime.currentBinding` is the real file it saves to, when it has one.
//
// This file refuses to answer for: the document set's metadata and its
// per-document editor states (`opendocs.ts`); the compartments a switched-in
// state must be reconfigured against and the state factory itself (main's
// notebook assembly — they arrive through the wiring); the tab strip and the
// panes (`tabstrip.ts`, `panestate.ts`), which the switch directs rather than
// performs.

import * as docs from "./docs";
import { makeWiring } from "./wiring";
import * as opendocs from "./opendocs";
import * as runtime from "./runtime";
import { setStatus, closeMenus, rerenderChrome } from "./runtime";
import type { EditorState } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import { flushSaves, saveBeforeLeaving, saveNow, hasUnsavedFileChanges } from "./save";
import * as files from "./files";
import * as watch from "./watch";
import { spellCheckFromScratch } from "./spellcheck";
import { forgetDismissed } from "./diagview";
import { rememberPlaces, restorePlaces, showInEveryPane, restorePreviewPlacesSoon, rememberPanes } from "./panestate";
import * as panestate from "./panestate";
import * as panes from "./panes";
import * as layouts from "./layouts";
import * as paneview from "./paneview";
import { rememberPages, showPagesFor, forgetPages } from "./preview";
import { retargetPanes, refreshTabStrip, enterDoc } from "./tabstrip";
import { refreshPaneHeads } from "./panehost";
import { openPanel, closePanel } from "./panels";
import { forgetGit } from "./gitui";
import { scheduleCompile } from "./compile";
import { fillPrintedPanes, forgetPrinted } from "./printed";
import { setBaseline } from "./changes";
import { voidAction } from "./asyncaction";
import * as header from "./header";
import { el } from "./dom";
import { t, tf } from "./i18n";
import { warnForeignCode } from "./codeNotice";
import { ask, askText } from "./formmodal";
import { troubleSaid } from "./diagnostics";
import * as paneplaces from "./paneplaces";
import { updateCounts } from "./wordcount";
import { indexDescribes, noteIndexLanded, notesIn, onIndexInstall, type NoteSpan } from "./notes";

/**
 * What the switch machine borrows from the shell: the state factory (the
 * notebook assembly that builds an editor state, main's by the plan's own
 * holding) and the application-compartment reconfiguration a swap must run.
 */
export interface DocswitchWiring {
  makeState(body: string, writer: boolean, at?: number): EditorState;
  syncGlobals(): void;
}

const W = makeWiring<DocswitchWiring>("wireDocswitch");
export const wireDocswitch = W.wire;
export const docswitchWiring = W.get;

/**
 * How many document switches have been asked for.
 *
 * `openDoc` awaits three times and mutates global state after each of them, and
 * its only guard was an early return for *the same* id — so two switches to
 * **different** documents, which is one click in the switcher panel or one
 * `Mod-1` tab key, interleaved freely. What that produced: `refreshBaseline()`
 * dispatching document A's snapshot baseline into a view now holding B,
 * `rememberPages(leaving)` filing B's on-screen pages under A's id, and
 * `retargetPanes(leaving, id)` relabelling panes for a document that is no
 * longer the one arriving.
 *
 * `setSwitching` looks like the guard and is not one: it is a flag the change
 * listener reads, it is cleared in the middle of the function, and it does not
 * stop a second entry.
 *
 * A ticket, the way `runCompile` and `runSpellCheck` take one — and the way this
 * very function's binding recall already does five lines from the end, which is
 * where the shape was read off. Its comment says *"a newer switch has won"*; the
 * rest of the function did not ask.
 */
let switchGeneration = 0;

export async function openDoc(id: string, opts: { handedOver?: boolean } = {}) {
  const mine = ++switchGeneration;
  const stale = () => mine !== switchGeneration;
  let next: docs.KsavDoc | null;
  try {
    next = await docs.getDoc(id);
  } catch (e) {
    // A desktop document whose file cannot be read (deleted, unplugged, or the
    // writer declined the native access dialog) says so instead of doing
    // nothing at all when its row is clicked.
    if (stale()) return;
    const bad = troubleSaid(e, "general");
    setStatus(`${t("openFailed")} — ${bad.said}`, "err", bad.detail);
    return;
  }
  if (!next || stale()) return;
  // Already on screen — and *fully* so. Both halves are checked because closing
  // a document moves the open set's focus before this runs, so the set can name
  // a document the view is not yet showing.
  if (opendocs.focusedId() === id && runtime.currentDoc?.id === id) return;
  // Leaving a document whose changes cannot be saved would put another sefer
  // over the one whose text never reached storage. Stay where the writer is;
  // the failed save has already put its reason in the failure banner.
  if (!(await saveBeforeLeaving())) return;
  // The last await before the synchronous run of mutations below. Everything
  // from here to `refreshBaseline` happens in one turn, so a newer switch can
  // only overtake at this line and at the one after it.
  if (stale()) return;
  // **Everything between here and the `finally` runs with saving suspended**,
  // so a throw in any of it — a full store refusing the layout write, a view
  // that cannot take the arriving state — used to leave `switching` true for
  // the rest of the session. `scheduleSave` and `saveNow` both return early
  // while it is set, and `saveNow` returns the queue's resolved promise, so
  // every later save reported success and wrote nothing: the writer's text
  // stopped reaching storage with no banner and no dot. The flag says how long
  // a switch is in flight, and a switch that failed is not in flight.
  let leaving: string | null = null;
  runtime.setSwitching(true);
  try {
    stashFocused();
    leaving = runtime.currentDoc?.id ?? null;
    // Leave the departing document the window it was arranged in (#352), before
    // the arriving one replaces it and this tree becomes its own.
    if (leaving && !opts.handedOver) {
      const kept = layouts.portable(panestate.paneTree);
      runtime.currentDoc.layout = kept;
      await docs.rememberLayout(leaving, kept);
      if (stale()) return;
    }
    // Where each pane is standing, before the document is taken out from under
    // them. The open set has one caret per document; a window has one per pane.
    // **Unless the caller has already done it**, which is not an optimisation:
    // this function yields twice before it reaches here, and a caller that has
    // rebuilt the panes cannot wait that long — see `handOverPages`. By the time
    // this line runs for such a caller, the pages on screen are the *arriving*
    // document's, and filing them under the departing one would put one sefer's
    // layout under another sefer's name, which is the defect this whole mechanism
    // exists to close.
    if (!opts.handedOver) {
      rememberPlaces(leaving);
      // Keep this document's pages before anything points somewhere else, so
      // coming back to it shows it rather than a blank pane and a wait. See
      // `showPagesFor` for the other half, and `preview.ts` for why the pages are
      // kept at all.
      if (leaving) rememberPages(leaving);
    }
    runtime.setCurrentDoc(next);
    docs.setCurrentId(next.id);
    warnForeignCode(next.body);
    // The incoming document is a different text; its first spell check must be a
    // full one, and the outgoing document's dirty region has no meaning here.
    spellCheckFromScratch();
    // Same rule, for the same reason, one line further out: a warning the writer
    // waved away is a fact they accepted about *that* sefer — its fonts, its
    // apparatus — and carrying it here would hide a true thing about this one.
    forgetDismissed();
    if (!opendocs.isOpen(id)) {
      // Built raw; `syncGlobals` below gives each box the drawing its mode asks for.
      opendocs.put({ id, state: docswitchWiring().makeState(next.body, false), scrollTop: 0 });
    }
    const entry = opendocs.focus(id)!;
    // `null` is a document in the open set that no editor has held yet — the
    // document a window opened with, when that window's only box is a preview
    // (#385). Built raw here for the same reason the line above builds it raw.
    showInEveryPane(entry.state ?? docswitchWiring().makeState(next.body, false));
    // **A state put into every pane carries the focused pane's scope** (#414).
    // `setState` swaps the whole `EditorState`, narrowing included, so a notes box
    // beside the body came up showing the whole incoming document until the next
    // full render. `panehost.ts` puts each new pane's scope back when it draws
    // one; a document switch has to do the same for every box it restates.
    for (const leaf of panes.leaves(panestate.paneTree)) {
      if (panes.drawn(leaf) !== "source") continue;
      const v = panestate.paneViewOf(leaf.id);
      if (v) paneview.narrowToScope(v, leaf.view.scope);
    }
    // The window the arriving document was last arranged in, or the one its
    // notes give it (#352). An identical arrangement keeps every live view and
    // its place. A caller that handed over has already put its own tree on screen
    // — a tab's arrangement is the tab's, and applying the document's over it
    // threw away the tab's panes and any pane just moved into it.
    // Read before anything below can file a window for this document.
    const ownLayout = next.layout;
    const arriving = layouts.layoutOf(next);
    if (!opts.handedOver && layouts.shape(arriving) !== layouts.shape(panestate.paneTree)) {
      panestate.setPaneTree(arriving);
      panestate.setFocusedPane(null);
      panestate.paneWiring().rebuildPanes();
    }
    // Which arrangement this document opened in, for the note index that lands
    // after this function returns (#443): the derived default when it had no
    // saved window of its own, nothing when it had one.
    windowOpened({ id: next.id, body: next.body, layout: ownLayout }, panestate.paneTree);
    docswitchWiring().syncGlobals();
    if (runtime.view) runtime.view.scrollDOM.scrollTop = entry.scrollTop;
    // …and then each pane that has been in this document before goes back to
    // where it was, which the line above can only answer for the focused one.
    restorePlaces(id);
    // The word and character count describes the text on screen, and a document
    // opened or imported reached no keystroke to ask for it (#347): the status bar
    // went on counting the document that was closed.
    updateCounts();
  } finally {
    runtime.setSwitching(false);
  }
  // The binding and the "as we found it" mtime stamp have no bearing on what is
  // drawn — `markInSync` in particular is a real filesystem stat, over IPC on
  // the desktop, on a path that may be a synced or network drive. Resolve them
  // after the text is on screen and let the title bar catch up when they land,
  // exactly as `boot()` does. Clear the outgoing binding first so nothing reads
  // the *previous* document's while the recall is in flight.
  runtime.setCurrentBinding(null);
  void files.bindingFor(next.id).then((b) => {
    // A newer switch may already have won; only stamp if this is still the doc.
    if (runtime.currentDoc?.id !== next.id) return;
    runtime.setCurrentBinding(b);
    // `markOpened` and not `markInSync`: a document already known to differ
    // from its file keeps that verdict across a switch. Stamping it as agreed
    // here would let the next autosave overwrite the other copy silently.
    return watch.markOpened(next.id, b);
  });
  // **Not** `save.markFileSaved()`. That used to be here, and with one global
  // flag for a library of documents it cleared the mark on the document being
  // *left* as well: switch away from an edited file and back, and the dot in
  // the title bar was gone and the write-back was skipped — a file with unsaved
  // changes reporting itself as saved.
  //
  // The flag is per document now, so there is nothing to clear: whatever was
  // true of this one is still true of it. Opening it says nothing new about
  // whether the file on disk has caught up, and pretending otherwise is what
  // the bug was.
  // The panes in this arrangement now show the incoming document, so the tab
  // can say what it is holding. See `retargetPanes` for why this is a mutation.
  retargetPanes(leaving, id);
  refreshTabStrip();
  // A derived window is not this document's own window: saving it now would keep
  // a sefer's notes boxes shut for good (#480), and a derived window is derived
  // again the next time the document opens (#484) — the writer's own arrangement
  // is what gets saved.
  rememberPanes(derivedWindow?.id !== id);
  await refreshBaseline();
  // `refreshBaseline` reads the document out of the store and dispatches a
  // snapshot baseline into the view. A switch that started while it was in
  // flight has already put a different document there, and everything below —
  // `forgetGit`, `updateTitleBar`, `rerenderChrome`, `refreshPaneHeads`,
  // `showPagesFor`, `restorePreviewPlaces` — describes whichever document that
  // turn believes is current. Let the newer switch finish the job.
  if (stale()) return;
  // A different document is a different folder and possibly a different
  // repository. Anything version control learned about the last one is now a
  // claim about the wrong file, and a chip reporting three uncommitted changes
  // that belong to a sefer you closed is precisely the class of lie this
  // application is being audited for.
  forgetGit();
  updateTitleBar();
  rerenderChrome();
  // Narrowing rides with the document, because it is stored in the document's
  // state and `stashFocused` above put that state away with the anchor still in
  // it. Coming back to a sefer you were working through one siman at a time
  // finds you where you were. The strip has to be told, or it goes on naming the
  // section of the document you just left.
  refreshPaneHeads();
  runtime.view.focus();
  showPagesFor(id);
  // After the pages are drawn, for the reason `restorePreviewPlaces` gives:
  // there is nothing to scroll through until they are.
  restorePreviewPlacesSoon(id);
  // A printed box shows the arriving document's own build or nothing of the
  // one just left (#273).
  fillPrintedPanes();
  scheduleCompile();
}

/**
 * The open documents, as a list a person can look at and choose from.
 *
 * Most recently used first, which makes the *second* row the answer to "the one
 * I was just in" — the same order `lastDoc` jumps by, so the key and the panel
 * cannot disagree about what "last" means.
 */
export function openSwitcher() {
  if (opendocs.count() < 2) {
    setStatus(t("onlyOneOpen"), "");
    return;
  }
  const list = document.getElementById("switcher-list")!;
  list.replaceChildren(
    el("div", { class: "menu-cat" }, [t("openDocs")]),
    ...opendocs.openDocs().map((entry, i) => {
      const meta = docs.library().find((e) => e.id === entry.id);
      return el(
        "button",
        {
          class: "pal-item" + (i === 0 ? " active" : ""),
          onClick: () => {
            closePanel("switcher");
            voidAction("save_file", () => enterDoc(entry.id));
          },
        },
        [
          el("b", {}, [(i === 0 ? "● " : "") + (meta?.title ?? entry.id)]),
          el("span", { class: "menu-desc" }, [meta?.fileName ?? ""]),
        ],
      );
    }),
  );
  openPanel("switcher");
}

/** Straight to the document before this one. Nothing to do with one open. */
export function goToLastDoc() {
  const to = opendocs.previous();
  if (!to) {
    setStatus(t("onlyOneOpen"), "");
    return;
  }
  voidAction("save_file", () => openDoc(to));
}

/**
 * Put what the view currently holds back into the open set, before leaving it.
 *
 * The document is **the one on screen**, not the open set's focused entry.
 * `closeOpenDoc` closes the record before calling `openDoc`, so the open set's
 * focus is already the document being switched *to* while the view still holds
 * the document being closed — and stashing under the focused id wrote the
 * closed document's text into the arriving document's record, which put it on
 * screen under the other document's name and let the next keystroke save it
 * there.
 */
function stashFocused() {
  const id = runtime.currentDoc?.id;
  if (!id || !runtime.view || !opendocs.isOpen(id)) return;
  opendocs.stash(id, runtime.view.state, runtime.view.scrollDOM.scrollTop);
}

/**
 * Close a document — put it away, do not destroy it.
 *
 * The distinction the inventory insists on, and the reason the control that does
 * this must never wear the `×` the Documents menu uses to delete: *"closing and
 * deleting appearing as the same glyph in two strips is not survivable"*. The
 * document stays in the library, with its text, its history and its file
 * binding; what goes is the open state — the caret, the undo stack, the scroll.
 *
 * Saved first, unconditionally. Closing something is exactly the moment a writer
 * assumes their work has been dealt with.
 */
export async function closeOpenDoc(id: string) {
  if (runtime.currentDoc?.id === id) {
    if (!(await saveBeforeLeaving())) return false;
  } else {
    await flushSaves();
  }
  if (opendocs.focusedId() === id) stashFocused();
  // No pane is standing in a document that is not open, and one that is
  // reopened is opened at its own caret. Keeping the rows would put a pane back
  // at a place in a sefer measured against a text edited since.
  paneplaces.forgetDoc(id);
  // And the file stamp — one of the two callers `watch.forget`'s comment names,
  // the other being the delete path below.
  //
  // **This comment used to say "Nothing called it", and it was wrong by the time
  // anyone read it** — the call is the next line. It described the state before
  // the fix, in the present tense, which is how #36 came to be filed: an audit
  // read `watch.forget`, found the call sites in the same file, and filed the
  // claim a second time against a comment that agreed with it. A note recording
  // what used to be true is worse than no note, because it is the kind that gets
  // believed.
  watch.forget(id);
  const next = opendocs.close(id);
  if (next) {
    // `openDoc` does the whole switch, and it proceeds because `runtime.currentDoc`
    // is still the document just closed. One path in, so a document arriving on
    // screen always arrives the same way.
    await openDoc(next);
    // *After* the switch, not before: leaving a document is what files its
    // pages, so releasing them first would be undone one line later. They are
    // megabytes of SVG for a tab that is no longer there.
    forgetPages(id);
    forgetPrinted(id);
    return true;
  }
  // The last one. An editor with no document is not a state this application
  // has, so closing the only open document opens a new empty one rather than
  // leaving a writer looking at nothing.
  await newNamedDoc();
  forgetPages(id);
  forgetPrinted(id);
  return true;
}

/**
 * Point the change gutter at this document's newest snapshot.
 *
 * Called whenever the comparison could have moved: on opening a document, and
 * after a snapshot is taken — at which point everything is unchanged again,
 * which is the honest reading and the reason the gutter clears itself rather
 * than accumulating a session's worth of green.
 *
 * A document with no history yet has no baseline, and the gutter shows nothing.
 * That is right: against nothing, every line is new, and a solid stripe down the
 * whole document says less than an empty gutter does.
 */
export async function refreshBaseline() {
  if (!runtime.currentDoc) return;
  let baseline: string | null = null;
  try {
    baseline = (await docs.latestSnapshot(runtime.currentDoc.id))?.body ?? null;
  } catch {
    // The history store being unreachable is reported by the code that writes
    // to it; a gutter is not the place to raise it a second time.
    baseline = null;
  }
  // A window with no writer box has no gutter to paint (#385). The baseline is
  // read again when an editor appears — `enterDoc` reaches this by the same
  // route — so nothing is lost by saying so here instead of throwing.
  if (!runtime.view) return;
  runtime.view.dispatch({ effects: setBaseline.of(baseline) });
}

/** The blank sefer both new-document doors open; the doors differ only in where
 *  it lands — a full switch, or the arrangement already on screen. */
async function createBlankDoc(): Promise<ReturnType<typeof docs.createDoc> | null> {
  if (!(await saveBeforeLeaving())) return null;
  return docs.createDoc(t("untitled"), "");
}

export async function newNamedDoc() {
  closeMenus();
  const doc = await createBlankDoc();
  if (doc) await openDoc(doc.id);
}

export async function duplicateDoc(id: string) {
  const src = await docs.getDoc(id);
  if (!src) return;
  // A duplicate is the same sefer, which includes how it is laid out. Copying
  // the body and leaving the page setup behind gave the copy this writer's
  // *new-document* default, so duplicating a Letter-sized document produced an
  // A4 one — the same fact going missing that `serializeDoc` used to drop.
  const copy = await docs.createDoc(
    src.title + " ‏(2)",
    src.body,
    src.assets,
    src.customCommands,
    src.config ?? {},
  );
  await enterDoc(copy.id);
}

/**
 * Delete a document from the library.
 *
 * Distinct from [`closeOpenDoc`], and the distinction is the point: this
 * destroys the sefer, that one puts it away. A deleted document also has to
 * leave the open set — an entry pointing at a record that no longer exists is a
 * switcher row that opens nothing.
 */
export async function removeDoc(id: string) {
  const entry = docs.library().find((e) => e.id === id);
  if (!entry) return;
  if (!(await ask(tf("confirmDeleteDoc", entry.title), { danger: true, okLabel: t("delete") }))) return;
  const wasFocused = opendocs.focusedId() === id;
  await docs.deleteDoc(id);
  await files.rememberBinding(id, null);
  paneplaces.forgetDoc(id);
  // The other half of what `watch.forget`'s comment describes: the binding is
  // gone, so the stamp is a claim about a file this document no longer has.
  watch.forget(id);
  const next = opendocs.close(id);
  if (wasFocused) {
    // Whatever was next in the open set, or the library's newest, or a new one.
    // Three fallbacks because all three are reachable: closing the last open
    // document of several, deleting the only open one, and deleting the last
    // document there is.
    const to = next ?? docs.library().find((e) => e.id !== id)?.id;
    if (to) await openDoc(to);
    else await newNamedDoc();
  } else {
    rerenderChrome();
  }
  // A deleted document's kept pages are a layout of text that no longer exists.
  // After the switch, for the reason `closeOpenDoc` gives.
  forgetPages(id);
  forgetPrinted(id);
}

export async function renameDoc() {
  const name = await askText(t("renamePrompt"), runtime.currentDoc.title);
  if (name === null) return;
  runtime.currentDoc.title = name.trim() || t("untitled");
  // The tab is called after the document — `tabs.label` reads the library
  // title — and the library entry is written by the save, which starts in a
  // later tick. So the strip is redrawn when the save lands, not before it:
  // synchronously it read the old title and left the old name at the top.
  void saveNow().then(() => refreshTabStrip());
  updateTitleBar();
  rerenderChrome();
}

/**
 * The document title shown in the header, with what it is bound to and whether
 * that is current.
 *
 * The **sentence** is `header.docTitle`'s, and this function asks for it rather
 * than building a second one (#128). It used to build its own — `"● " +
 * name` — while `buildHeader` drew the bare name, so the header said one thing
 * after a rename and another after a rerender. The dot survives as a state word
 * (`not saved`), which is the difference between *an affordance that needs a
 * hover to explain itself* and *a sentence*.
 */
export function updateTitleBar() {
  const el0 = document.getElementById("doc-title");
  if (!el0 || !runtime.currentDoc) return;
  const binding = runtime.currentBinding;
  const name = header.docTitle(
    runtime.currentDoc.title,
    binding?.name,
    !binding ? "none" : files.canWriteBack(binding) ? (hasUnsavedFileChanges() ? "unsaved" : "saved") : "copy",
  );
  el0.textContent = name.title;
  const sub0 = document.getElementById("doc-file");
  if (sub0) {
    // The name and the state are two spans, not one string (#417): `.doc-file`
    // ellipsizes, and the state is at the end of the line — a long file name
    // cut the words "not saved" off first, which is the one part that must
    // survive. The name shrinks, the state does not.
    sub0.textContent = "";
    if (name.file) {
      sub0.append(
        el("span", { class: "doc-file-name" }, [`${t("fileNameLabel")}: ${name.file}`]),
        ...(name.stateText ? [el("span", { class: "doc-file-state" }, [` · ${name.stateText}`])] : []),
      );
    } else {
      sub0.textContent = name.line;
    }
    // The class stays, because the stylesheet colours the unsaved line with it,
    // and the tooltip keeps the *machine's* own reason (the full path, or why a
    // copy cannot be written back). Both are detail; neither is the only place
    // the state is said any more.
    const real = files.canWriteBack(binding);
    const dirty = real && hasUnsavedFileChanges();
    sub0.classList.toggle("dirty", dirty);
    sub0.title = binding
      ? real
        ? (dirty ? t("unsavedChanges") + " · " : "") + (binding.path || binding.name)
        : t("copyOnly")
      : t("noFileBound");
  }
  document.title =
    (files.canWriteBack(binding) && hasUnsavedFileChanges() ? "● " : "") +
    runtime.currentDoc.title +
    " · Ksav";
}

export function loadBody(body: string) {
  runtime.view.dispatch({
    changes: { from: 0, to: runtime.view.state.doc.length, insert: body },
    selection: { anchor: 0 },
    annotations: isolateHistory.of("full"),
  });
  closeMenus();
  runtime.view.focus();
  scheduleCompile();
}

/**
 * A blank document, opened the way the writer asked documents to open.
 *
 * Separate from `newNamedDoc`, which is the *fallback* after closing or
 * deleting the last open document — that one has to land in the arrangement
 * that is already on screen, because an editor with no document is not a state
 * this application has and a new tab for it is a tab nobody asked for.
 */
async function newBlankDoc() {
  closeMenus();
  const doc = await createBlankDoc();
  if (doc) await enterDoc(doc.id);
}

export function newDoc() {
  voidAction("save_file", () => newBlankDoc());
}

// --------------------------------------------- what the note index redraws
//
// A document with no saved window of its own opens in the arrangement its notes
// give it (`layouts.layoutFor`). The note index is the engine's and lands a
// round trip after the document opens (#238, #443), so the window on screen at
// that moment was derived from the pending empty index — the body alone. When
// the answer installs, the derivation is made again from the answer, unless the
// writer has arranged the window since: that is what comparing the shape the
// window opened with says, the same comparison `#352` uses to leave a live
// arrangement alone.
//
// `derivedWindow` is the whole of that memory — which document is on screen in
// a derived window, and the shape that window has now. `windowOpened` writes it
// and `noteIndexInstalled` reads it.
//
// **The derived window follows the document's notes** (#484): an answer that
// says a level appeared — a note on a note, a level below that — or that the
// last note of a level is gone derives the window again, and keeps the record
// for the next answer. Every level the document nests to has its box, so the
// boxes on screen have to keep up with the nesting that is there.
//
// It is dropped the moment the window on screen is no longer the derived shape:
// that is a window the writer arranged or saved by hand, and no answer about
// the notes rewrites it. A document that arrived with a saved window of its own
// opens with the record null, so its window is never replaced by a derivation.
let derivedWindow: { id: string; shape: string } | null = null;

/**
 * Record the window a document opened in (#443): the derived default when it had
 * no saved window of its own, and nothing when it had one.
 *
 * `tree` is the arrangement on screen after `openDoc` applied
 * `layouts.layoutOf`: a tree whose shape is not the derived one is the writer's
 * own (a tab's arrangement handed over), and is not recorded as a derivation.
 */
export function windowOpened(doc: { id: string; body: string; layout?: unknown }, tree: panes.PaneNode): void {
  const shape = layouts.shape(tree);
  const pending = layouts.shape(layouts.plainLayout());
  const derived = layouts.shape(layouts.layoutFor(doc.body));
  const isDerived = panes.validTree(doc.layout) === null && (shape === derived || shape === pending);
  derivedWindow = isDerived ? { id: doc.id, shape } : null;
  // The note index can land between `layoutOf` (which built the pending
  // body-only tree) and this call, and its install event has then already
  // fired while the window was still being opened. The window is recorded as
  // derived above, but nothing is left to tell it so: draw it now from the
  // answer that is already in hand, or the note boxes never appear at all.
  if (isDerived && shape !== derived && indexDescribes(doc.body)) {
    queueMicrotask(() => {
      if (derivedWindow?.id === doc.id) noteIndexInstalled(doc.body);
    });
  }
}

/**
 * The note index installed a text (`notes.installIndex`): draw again (#443).
 *
 * An answer for a text that is not on screen is about a document the writer has
 * left — the engine answers a round trip late — and nothing here is redrawn
 * from it.
 *
 * Returns whether the default window was derived again.
 */
/** The box a derived window puts a caret at `pos` in: the notes box that takes the note, else the body. */
function restoreCaretAfterDerive(text: string, pos: number, focus: boolean): void {
  const all = notesIn(text);
  let inNote: NoteSpan | null = null;
  for (const n of all) {
    if (!n.hasBody || pos < n.bodyFrom || pos > n.bodyTo) continue;
    if (!inNote || n.depth > inNote.depth) inNote = n;
  }
  const takes = (scope: panes.Leaf["view"]["scope"], n: NoteSpan): boolean => {
    if (scope.part !== "notes") return false;
    if ((scope.under ?? "all") !== "all") return false;
    const [lo, hi] =
      scope.depth === undefined ? [1, Infinity] : typeof scope.depth === "number" ? [scope.depth, scope.depth] : scope.depth;
    const d = n.depth + 1;
    if (d < lo || d > hi) return false;
    return !scope.series || scope.series.includes(n.series);
  };
  const leaves = panes.leaves(panestate.paneTree);
  const target = inNote
    ? leaves.find((l) => l.view.mode !== "preview" && takes(l.view.scope, inNote))
    : leaves.find((l) => l.view.mode !== "preview" && l.view.scope.part === "body");
  const v = target ? panestate.paneViewOf(target.id) : undefined;
  if (!target || !v) return;
  panestate.setFocusedPane(target.id);
  runtime.setView(v);
  v.dispatch({ selection: { anchor: Math.min(pos, v.state.doc.length) }, scrollIntoView: true });
  if (focus) v.focus();
}

export function noteIndexInstalled(text: string): boolean {
  if (text !== runtime.docText()) return false;
  let redrew = false;
  // 1. The default window, derived from the notes the answer describes.
  const cur = runtime.currentDoc;
  if (derivedWindow && cur && derivedWindow.id === cur.id) {
    const opened = derivedWindow;
    if (layouts.shape(panestate.paneTree) === opened.shape) {
      // From the text, never `cur.layout`: a saved window is what this replaces.
      const next = layouts.layoutFor(text);
      const shape = layouts.shape(next);
      if (shape !== opened.shape) {
        // `layoutFor` builds its leaves with no `doc` in the scope, and a box with
        // no document follows whichever is focused, so another tab's document
        // could appear here (#352). Name this document on every box, then draw:
        // `redrawTree` rebuilds the panes, and `setPaneTree` alone does not.
        // Saved only where an earlier save already filed the window on the record.
        const before = runtime.view;
        const caret = before?.state.selection.main.head ?? null;
        const hadFocus = !!before?.hasFocus;
        panestate.setPaneTree(next);
        retargetPanes(null, cur.id);
        panestate.setFocusedPane(null);
        panestate.redrawTree(panestate.paneTree, runtime.currentDoc.layout !== undefined);
        // A new box for the first note typed into an empty document is made a
        // round trip after the keystroke, so the writer is still typing. Keep
        // the caret where it was, in the box that now shows that spot: the
        // notes box when the caret is inside a note body, the body otherwise.
        if (caret !== null) restoreCaretAfterDerive(text, caret, hadFocus);
        refreshTabStrip();
        // The record follows the window it just derived, so the next answer is
        // read against the boxes that are on screen now.
        derivedWindow = { id: cur.id, shape };
        redrew = true;
      }
    } else {
      // The writer has arranged the window since it was opened: that is their
      // window now, and no answer about their notes replaces it.
      derivedWindow = null;
    }
  }
  // 2. Every surface drawn from the index — the notes pane and the context bar
  // (main.ts's update listener), and every box narrowed to a list of notes (the
  // `hiding` field reads `indexGeneration`). The index is not an edit: the text
  // is the same, and the transaction carries the effect and no change.
  const landed = noteIndexLanded.of(null);
  if (panestate.sourceViews().length) panestate.toEveryPane(landed);
  else if (runtime.view) runtime.view.dispatch({ effects: landed });
  return redrew;
}

// Registered here, at the module that owns the window, rather than in a shell
// hook: the answer can land before or after `openDoc` returns, and what it
// redraws is the window this file put on screen.
onIndexInstall(noteIndexInstalled);
