// The pane's editing lane: how a pane becomes a live editor, and how a change
// made in one pane reaches the others.
// Owns: the pane `EditorView` factory and its dispatch policy — the narrowed
// pushback, the primary hand-off, the caret carried back — the mirrored-change
// engine, and the narrow/widen commands on the focused pane.
// Defers: the tree, the focus flags and the views map to `panestate`; the
// head strips that hold the narrow chip to `panehost`.
// Refuses: reaching around `panestate`. It reads the flags and the views map
// only through the functions this module owns relationships with, and it
// hands nothing back — narrowing answers through the wiring object.

import { EditorView } from "@codemirror/view";
import { EditorState, Transaction, type StateCommand } from "@codemirror/state";
import { undo, redo, isolateHistory } from "@codemirror/commands";
import { forwardedEdit, withoutTyping } from "./ksav-lang";
import * as panestate from "./panestate";
import { narrowedTo, narrowAnchor, sameNarrow, changeReachesOut, spanAt, insideSpan, setNarrow, type NarrowTo } from "./narrowing";
import { notesList, onePinned, type Scope } from "./views";
import { docTextOf, holdsTextOf } from "./spans";
import { t, tf } from "./i18n";
import { setStatus } from "./runtime";
import { revealNoteAt } from "./notenav";
import { headingsNow } from "./headings";
import { shelfState } from "./edits";

/**
 * Put a change into every other source pane, without recording it again.
 *
 * `addToHistory.of(false)`, and that is the whole of "one undo history per
 * document": the primary has already recorded this edit, and a mirror that
 * recorded it too would build a second stack that diverges the moment anybody
 * undoes anything.
 */
/**
 * The transaction that puts one box's change into another box.
 *
 * The two boxes held the same text and are given the same change, so the text
 * this makes is the text `tr` made; `holdsTextOf` is told, and the box reads
 * the first box's string and scan instead of making and matching its own.
 */
export function mirrored(state: EditorState, tr: Transaction): Transaction {
  const into = state.update({ changes: tr.changes, annotations: Transaction.addToHistory.of(false) });
  holdsTextOf(into.newDoc, tr.newDoc);
  return into;
}

function mirrorChange(from: EditorView, tr: Transaction) {
  if (!tr.docChanged || panestate.mirroring) return;
  panestate.setMirroring(true);
  try {
    for (const v of panestate.paneViewsAll()) {
      if (v === from) continue;
      v.dispatch(mirrored(v.state, tr));
    }
  } finally {
    panestate.setMirroring(false);
  }
}

/**
 * Undo or redo from whichever box the caret is in (#447).
 *
 * One document has one history and the primary box holds it: what is typed into
 * another box is forwarded there, and comes back with `addToHistory` off. So a
 * box asked to undo has nothing of its own to take back. It asks the primary,
 * the change mirrors back, and the caret follows it here.
 */
function inHistory(command: StateCommand, v: EditorView): boolean {
  const primary = panestate.primaryView();
  if (!primary || primary === v || !panestate.paneViewsAll().includes(v)) return command(v);
  panestate.setForwarding(true);
  try {
    // The primary is not the box being typed in: the undo the writer asked
    // for here must not leave a note open as raw markup in the body's box.
    if (!withoutTyping(() => command(primary))) return false;
  } finally {
    panestate.setForwarding(false);
  }
  v.dispatch({
    selection: primary.state.selection,
    scrollIntoView: true,
    annotations: Transaction.addToHistory.of(false),
  });
  return true;
}
export const undoHere = (v: EditorView): boolean => inHistory(undo, v);
export const redoHere = (v: EditorView): boolean => inHistory(redo, v);

/** One source pane's editor. */
export function makePaneView(host: HTMLElement, state: EditorState): EditorView {
  const view: EditorView = new EditorView({
    state,
    parent: host,
    dispatch: (tr) => {
      // A narrowed pane cannot edit outside its section, and **here** is the
      // only place that can be enforced.
      //
      // Not in a `transactionFilter` inside the state, which is where it
      // belongs by shape: every pane's state receives every change, mirrored
      // from the primary (see `mirrorChange`), so a filter there would refuse
      // the *other* panes' perfectly legal edits and leave this pane holding a
      // different document from everybody else. That is the document-eating bug
      // this whole model was built to prevent, reintroduced by a guard.
      //
      // `mirroring` and `forwarding` are what tell the three cases apart, and
      // all three arrive here as the same kind of transaction. Only a change
      // that is neither — one that started in *this* pane, under this writer's
      // hands — is this pane's to refuse. Refused before the forward below,
      // because once the primary has recorded it there is nothing left to
      // refuse; and skipped for a forward, or a narrowed primary would refuse
      // the edits of every other pane in the window.
      if (tr.docChanged && !panestate.mirroring && !panestate.forwarding) {
        const span = narrowedTo(view.state);
        if (span && changeReachesOut(span, tr.changes)) {
          setStatus(
            span.gone
              ? t("noteBoxGone")
              : span.empty
                ? t("notesBoxEmpty")
                : span.pieces
                  ? t("notesBoxRefused")
                  : tf("narrowedRefused", panestate.titleOfSpan(span)),
            "warn",
          );
          return;
        }
      }
      // A mirror that is typed into hands the change to the primary, so the
      // edit is recorded once. Everything that is not a document change —
      // moving the caret, folding, scrolling into view — stays local, because
      // those are exactly the things a pane owns.
      // **A box that edits one note at a time keeps the caret in a note** (#340).
      // End, Shift+Arrow or a click on a caption moved the selection into the
      // hidden gap between pieces — and then every later keystroke or Ctrl+B was
      // refused, which to the writer is a box that stopped typing. The selection
      // is pulled back to the piece it left before it is applied.
      if (tr.selection && !tr.docChanged && !panestate.mirroring && !panestate.forwarding) {
        const span = narrowedTo(view.state);
        // A pending list does not hold the note just inserted, so clamping the
        // caret into its pieces put the writer's next letters into the last
        // note the old index knew about.
        if (span?.pieces?.length && !span.pending) {
          const main = tr.state.selection.main;
          const head = insideSpan(span, main.head);
          const piece = span.pieces.find((p) => head >= p.from && head <= p.to) ?? span.pieces[0];
          let anchor = main.anchor;
          if (anchor < piece.from || anchor > piece.to) anchor = anchor <= head ? piece.from : piece.to;
          if (head !== main.head || anchor !== main.anchor) {
            view.update([tr]);
            view.dispatch({
              selection: { anchor, head },
              annotations: Transaction.addToHistory.of(false),
            });
            return;
          }
        } else if (span && span.kind === "note" && !span.empty && !span.gone && !span.away) {
          // A box pinned to one note: the hidden text around it shares the
          // same line, so a click beside the note or an End lands outside the
          // span, where every keystroke was refused as "not the note". Keep
          // the caret in the note the box is pinned to.
          const main = tr.state.selection.main;
          const clamp = (p: number) => Math.max(span.from, Math.min(span.to, p));
          const head = clamp(main.head);
          const anchor = clamp(main.anchor);
          if (head !== main.head || anchor !== main.anchor) {
            view.update([tr]);
            view.dispatch({
              selection: { anchor, head },
              annotations: Transaction.addToHistory.of(false),
            });
            return;
          }
        }
      }
      const primary = panestate.primaryView();
      if (tr.docChanged && !panestate.mirroring && !panestate.forwarding && primary && primary !== view) {
        const was = tr.annotation(Transaction.userEvent);
        const iso = tr.annotation(isolateHistory);
        panestate.setForwarding(true);
        try {
          primary.dispatch({
            changes: tr.changes,
            selection: tr.selection,
            annotations: iso ? [forwardedEdit.of(true), isolateHistory.of(iso)] : forwardedEdit.of(true),
            ...(was ? { userEvent: was } : {}),
          });
        } finally {
          panestate.setForwarding(false);
        }
        // The caret comes back, and it has to be given back by hand.
        //
        // The change reaches this pane again through `mirrorChange`, which
        // sends a changeset and nothing else — so this pane's selection is
        // *mapped* through the insertion rather than placed after it, and a
        // cursor sitting exactly where text is inserted maps to before it. The
        // caret therefore did not move, and the next keystroke landed in front
        // of the last one: typing `ולד` into a second pane produced `דלו`.
        //
        // Every character, in reverse, in any pane but the first — since panes
        // were introduced. It survived because a mirrored pane is the one thing
        // a unit test on `panes.ts` cannot hold: the tree was right, the text
        // was right, and the order was decided by a selection nobody sent.
        if (tr.selection) {
          view.dispatch({
            selection: tr.selection,
            annotations: Transaction.addToHistory.of(false),
            ...(was ? { userEvent: was } : {}),
          });
        }
        return;
      }
      view.update([tr]);
      mirrorChange(view, tr);
      // A find that lands inside a note the box hides shows the note: the same
      // door the note's own key opens, so the writer reads the match instead of
      // seeing a caret in text the box does not draw.
      const userEvent = tr.annotation(Transaction.userEvent);
      if (!tr.docChanged && tr.selection && userEvent?.startsWith("select.search")) {
        void revealNoteAt(view, view.state.selection.main.head);
      }
    },
  });
  return view;
}

/** What a scope narrows a source box to: one note, a list of notes, or nothing. */
function scopeNarrow(scope: Scope): NarrowTo | null {
  const pin = onePinned(scope);
  if (pin) return { note: pin };
  if (notesList(scope)) {
    // The document is the box's, not the narrowing's: the same box follows
    // whichever document it shows.
    const { doc: _doc, ...rest } = scope;
    return { notes: rest };
  }
  return null;
}

/** Whether the pane is narrowed by its scope rather than by the writer. */
function scopeDriven(at: NarrowTo | null | undefined): boolean {
  return at !== null && at !== undefined && typeof at === "object";
}

/**
 * Make a pane's narrowing say what its scope says.
 *
 * A box whose scope is one pinned note, or a list of notes, is narrowed to
 * them; a box that was one and is not any more (its scope changed, and its
 * state was carried across the redraw) is widened. A section narrowing on any
 * other box is the writer's own and is left alone. Not recorded in history: it
 * is the box's shape, not an edit.
 */
export function narrowToScope(v: EditorView, scope: Scope): void {
  const want = scopeNarrow(scope);
  const now = v.state.field(narrowAnchor, false) ?? null;
  if (sameNarrow(want, now)) return;
  if (!want) {
    if (scopeDriven(now)) v.dispatch({ effects: setNarrow.of(null), annotations: Transaction.addToHistory.of(false) });
    return;
  }
  const next = v.state.update({ effects: setNarrow.of(want) }).state;
  const span = narrowedTo(next);
  const head = v.state.selection.main.head;
  v.dispatch({
    effects: setNarrow.of(want),
    ...(span && !span.gone && !span.empty ? { selection: { anchor: insideSpan(span, head) } } : {}),
    annotations: Transaction.addToHistory.of(false),
  });
}

/**
 * Lock the focused pane to the section the caret is in.
 *
 * The anchor and the caret move in one transaction. Two dispatches would put a
 * state on screen — narrowed, with the caret outside the accessible portion —
 * that this feature exists to make impossible, and it would be visible for a
 * frame every single time.
 */
export async function narrowHere(v: EditorView): Promise<void> {
  if (scopeDriven(v.state.field(narrowAnchor, false))) {
    setStatus(t("noteBoxIsOneNote"), "warn");
    return;
  }
  const at = v.state.selection.main.head;
  const doc = docTextOf(v.state.doc);
  // The context strip asks for the heading rows as soon as the text changes, so
  // the answer is normally already on the shelf: reading it there makes
  // narrowing the one synchronous transaction it always was, and the pane's
  // chip is drawn in the frame of the click. Only while the answer is still out
  // (or has never been asked) is there anything to wait for — and then waiting
  // is the right thing, because the synchronous read would say "there is no
  // section here" about the section the writer is standing in.
  if (shelfState("headingedit:headings", doc) !== "hit") {
    await headingsNow(doc).catch(() => null);
    // An edit in between makes this answer about a text nobody is looking at
    // any more.
    if (docTextOf(v.state.doc) !== doc) return;
  }
  const span = spanAt(doc, at);
  // Above the first heading there is no section, and saying so is the answer.
  // "Narrow to the whole document" would be a narrowing that narrows nothing,
  // reported as success.
  if (!span) {
    setStatus(t("narrowNoSection"), "warn");
    return;
  }
  v.dispatch({ effects: setNarrow.of(span.anchor), selection: { anchor: insideSpan(span, at) } });
  setStatus(tf("narrowedTo", panestate.titleOfSpan(span)), "ok");
  panestate.paneWiring().refreshHeads();
  panestate.applyPreviewWindows();
}

/** Let it out again. */
export function widenHere(v: EditorView): void {
  if (scopeDriven(v.state.field(narrowAnchor, false))) {
    setStatus(t("noteBoxIsOneNote"), "warn");
    return;
  }
  if (!narrowedTo(v.state)) {
    setStatus(t("notNarrowed"));
    return;
  }
  v.dispatch({ effects: setNarrow.of(null) });
  setStatus(t("widened"), "ok");
  panestate.paneWiring().refreshHeads();
  panestate.applyPreviewWindows();
}
