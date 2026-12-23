// Version history, scoped to a document: snapshots under the doc's own key.
//
// Owns: `takeSnapshot`, `restoreSnapshot`, the history modal's render
// (`renderHistory`), the list's scope label and its cost lines, and the
// history doors (`openHistory`, `closeHistory`).
// Defers: where the records are stored is `docs.ts`'s question and answered
// there; the small modal, the baseline refresh and the body swap arrive as
// the wiring object registered at boot.
// Refuses: a manifest of its own. The cost lines are measured off the same
// list the rows draw from, so the page cannot disagree with the store.

import { el } from "./dom";
import { makeWiring } from "./wiring";
import { t, tf } from "./i18n";
import * as runtime from "./runtime";
import * as docs from "./docs";
import { docTextOf } from "./spans";
import { setStatus } from "./runtime";
import { reportSaveFailure } from "./save";
import { settings } from "./settings";
import { voidAction } from "./asyncaction";
import { openPanel, closePanel, isPanelOpen } from "./panels";
import { drawList, LOOKS } from "./rowlists";
import { historyList } from "./panelrows";

// # The wiring
//
// Snapshotting reaches the document and history asks for two shell-held
// answers: the small modal, the baseline refresh, and the body swap. They
// arrive as one registered object, as the other wirings do — and like them,
// they answer for nothing before boot has registered it.

export interface SnapshotsWiring {
  /** The small modal's promise question. */
  confirm(message: string, opts?: { title?: string; okLabel?: string; danger?: boolean }): Promise<boolean>;
  /** Refresh the undo baseline after a snapshot lands. */
  refreshBaseline(): Promise<void>;
  /** Swap the editor's whole body (the restore). */
  loadBody(body: string): void;
}

const W = makeWiring<SnapshotsWiring>("wireSnapshots");
export const wireSnapshots = W.wire;
export const snapWiring = W.get;

// ---- version history (local snapshots) ----
//
// Scoped to a document. History used to be one `ksav.history` key holding
// `{t, body}` records with no document id in them, so the list shown while you
// were in document A was every snapshot ever taken of every document — and
// restoring one silently replaced A's text with B's, with no way back. There is
// nothing to filter on in a record that does not say what it belongs to, so the
// records now live under the document itself (see `docs.ts`).

export async function takeSnapshot(force = false): Promise<boolean> {
  if (!runtime.view || !runtime.currentDoc) return false;
  const body = docTextOf(runtime.view.state.doc);
  try {
    const stored = await docs.pushSnapshot(runtime.currentDoc.id, body);
    if (!stored && force) {
      // Nothing changed since the last snapshot: the point is already kept.
      setStatus(t("snapshotUnchanged"), "");
    }
    if (isPanelOpen("history-modal")) await renderHistory();
    if (stored) await snapWiring().refreshBaseline();
    return stored;
  } catch (e) {
    // History is a convenience, but a *failed* history write means the store is
    // in trouble, and the writer needs to know that before their text is next.
    reportSaveFailure(e);
    return false;
  }
}

/**
 * Keep the text that is in the editor, before something replaces it.
 *
 * `takeSnapshot` answers *was a new snapshot stored*, so its `false` means two
 * opposite things: nothing had changed since the newest snapshot (the point is
 * already in the history), or the write failed and the point is in no history
 * at all. A restore is the one caller for which that difference is the whole
 * question: it is about to replace the editor's text, and the snapshot is the
 * only thing that makes replacing it reversible. Reading `false` as "nothing
 * changed" there threw the writer's current text away on the strength of a
 * write that had failed — the storage-full banner arrived, and the sefer went.
 *
 * Returns false only when the text could not be kept, and the failure has
 * already been put on screen by `reportSaveFailure`.
 */
export async function keepCurrentText(): Promise<boolean> {
  if (!runtime.view || !runtime.currentDoc) return true;
  const body = docTextOf(runtime.view.state.doc);
  try {
    const stored = await docs.pushSnapshot(runtime.currentDoc.id, body);
    if (stored) await snapWiring().refreshBaseline();
    return true;
  } catch (e) {
    reportSaveFailure(e);
    return false;
  }
}

export async function restoreSnapshot(s: docs.Snapshot) {
  if (!(await snapWiring().confirm(t("confirmRestore")))) return;
  // Snapshot current before restoring, so it is not lost — and if that snapshot
  // cannot be kept, the text it was meant to protect is not replaced.
  if (!(await keepCurrentText())) return;
  snapWiring().loadBody(s.body);
  closeHistory();
}

export function openHistory() {
  openPanel("history-modal");
}
function closeHistory() {
  closePanel("history-modal");
}

export async function renderHistory() {
  const host = document.getElementById("history-list");
  if (!host || !runtime.currentDoc) return;
  const snaps = await docs.snapshots(runtime.currentDoc.id);
  const scope = el("div", { class: "history-scope" }, [tf("historyOf", runtime.currentDoc.title)]);
  // The scope label and the cost/clear controls are owned by this caller, while
  // rows are owned by drawList. Remove the *whole* unmanaged footer before
  // reconciling; deleting only the first empty marker left old cost notes and
  // clear buttons behind on every refresh.
  host.querySelectorAll<HTMLElement>(".history-scope, .history-footer").forEach((node) => node.remove());
  drawList(host, await historyList(snaps), LOOKS.history, snaps);
  // Say whose history this is: with one list per document, the title is the
  // thing that makes "restore" a safe button to press. Prepended after the fact
  // because `drawList` owns the list and this is not part of it.
  host.prepend(scope);
  // **What the history costs, and the way to stop paying it.**
  //
  // Nothing anywhere said. Snapshots hold whole document bodies rather than
  // diffs, so the biggest seforim — the ones whose history matters most — hit
  // the byte ceiling first and end up with the *fewest* restore points, and the
  // only evidence of that was restore points quietly not being there. The
  // number is measured off the same list the rows are drawn from, so it cannot
  // disagree with what is on screen.
  const cost = docs.historyCost(snaps);
  const limit = docs.historyLimits(settings);
  const clear = el("button", { class: "sc-key" }, [t("historyClear")]);
  clear.addEventListener("click", () => {
    if (!runtime.currentDoc) return;
    // The app's own modal, not the browser's. `confirm()` was the last native
    // dialog left in `app/src` and it is the wrong one three ways (#177): it
    // does not follow the interface language's direction or the theme, it
    // blocks the event loop so the preview freezes behind it, and in a Tauri
    // WKWebView `window.confirm` is not implemented at all — so on macOS the
    // button would have done nothing, silently, forever. `restoreSnapshot`
    // twenty lines up already asked through `confirm`; this was the one call
    // that did not.
    //
    // And it is a `voidAction` rather than a bare `void`, because asking, then
    // clearing, then redrawing is three awaits and any of them can fail: the
    // async runner is the module that reports a failure instead of leaving it as
    // an unhandled rejection.
    voidAction("general", async () => {
      const doc = runtime.currentDoc;
      if (!doc) return;
      if (!(await snapWiring().confirm(t("historyClearConfirm"), { danger: true }))) return;
      await docs.clearHistory(doc.id);
      setStatus(t("historyCleared"), "ok");
      await renderHistory();
    });
  });
  host.append(el("div", { class: "history-footer" }, [
    el("p", { class: "styles-note history-cost" }, [
      tf(
        "historyCost",
        String(cost.count),
        String(limit.count),
        (cost.bytes / (1024 * 1024)).toFixed(1),
        (limit.bytes / (1024 * 1024)).toFixed(1),
      ),
    ]),
    el("p", { class: "styles-note" }, [t("historyWholeBodies")]),
    clear,
  ]));
}
