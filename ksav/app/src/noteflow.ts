// Inserting a note: the caret goes where the note is shown (FRONTENDS §2, Q9).
//
// The marker lands at the caret, in whichever box the writer was typing in.
// The note's body is then wanted **in the box whose scope contains it**: the
// first box in the layout whose query takes the note. A body box in writer mode
// never does — there the note is its marker — so a footnote pressed in the body
// is typed into the footnotes box beside it. If no box takes the note, one
// opens by the derived-layout rule (`layouts.ts`): a box of that series' notes,
// following the body by scroll.
//
// **Esc**, or the note key again, takes the caret back to just after the marker
// in the box it came from. Only for the note just entered, and only while the
// caret is still in it: a writer who has moved on has moved on.

import type { EditorView, KeyBinding } from "@codemirror/view";
import * as panes from "./panes";
import * as panestate from "./panestate";
import { narrowedTo, reaches } from "./narrowing";
import { notesIn, type NoteSpan } from "./notes";
import { docTextOf } from "./spans";
import type * as views from "./views";

/** Whether a box's editor, as it stands, shows a position inside a note. */
function shows(leaf: panes.Leaf, v: EditorView, pos: number): boolean {
  if (leaf.view.mode === "preview") return false;
  // The body's own box draws a note as its marker: the prose is not there to type in.
  if (leaf.view.scope.part === "body") return false;
  const span = narrowedTo(v.state);
  return !span || !reaches(span, pos, pos);
}

/** The innermost note whose body holds `pos`. */
export function noteAt(notes: readonly NoteSpan[], pos: number): NoteSpan | null {
  let best: NoteSpan | null = null;
  for (const n of notes) {
    if (!n.hasBody || pos < n.bodyFrom || pos > n.bodyTo) continue;
    if (!best || n.depth > best.depth) best = n;
  }
  return best;
}

/** The scope of the box a note opens when nothing shows it: the derived layout's rule. */
export function scopeFor(note: NoteSpan): views.Scope {
  return note.depth === 0 ? { part: "notes", series: [note.series], depth: 1 } : { part: "notes", depth: 2 };
}

/**
 * The window with a box for this note beside the one it was written in.
 *
 * Beside, in a row, and following the body box by scroll when there is one:
 * the same box `layouts.layoutFor` would have given the document had the note
 * been there when it opened.
 */
export function withBoxFor(tree: panes.PaneNode, origin: string | null, note: NoteSpan): { tree: panes.PaneNode; box: string } {
  const leaves = panes.leaves(tree);
  const body = leaves.find((l) => l.view.scope.part === "body" && l.view.mode !== "preview");
  const at = (origin && leaves.find((l) => l.id === origin)) || body || leaves[0];
  const fresh = panes.leaf({ scope: scopeFor(note), mode: "writer" }, null, body ? { link: { leader: body.id, mode: "scroll" } } : {});
  return { tree: panes.split(tree, at.id, "row", fresh), box: fresh.id };
}

/** Where the caret goes back to, while it is still in the note it was taken into. */
let back: { from: string | null; at: number; into: string; note: number } | null = null;

/** Put the caret at `pos` in a box, and give that box the keys. */
function caretIn(box: string | null, pos: number): boolean {
  const v = box ? panestate.paneViewOf(box) : panestate.primaryView();
  if (!v) return false;
  v.dispatch({ selection: { anchor: Math.min(pos, v.state.doc.length) }, scrollIntoView: true });
  v.focus();
  return true;
}

/**
 * After a note went in: move the caret into the box that shows it.
 *
 * `origin` is the box the marker was typed in, and its editor holds the caret
 * the insertion left inside the new note's body. Nothing moves when that caret
 * is not in a note (a marker with its body filed elsewhere) or when the box it
 * is in already shows it — a source box shows everything.
 */
export function followIntoNote(origin: string | null, v: EditorView): void {
  back = null;
  const pos = v.state.selection.main.head;
  const note = noteAt(notesIn(docTextOf(v.state.doc)), pos);
  if (note) enter(origin, note, pos);
}

/**
 * A marker clicked in the body: the caret goes to the end of its note, in the
 * box that shows it (#118). Esc brings it back, as after inserting one.
 */
export function followMarker(v: EditorView, chip: Element): boolean {
  const origin = panes.leaves(panestate.paneTree).find((l) => panestate.paneViewOf(l.id) === v);
  if (!origin || origin.view.scope.part !== "body") return false;
  const pos = v.posAtDOM(chip);
  let note: NoteSpan | null = null;
  for (const n of notesIn(docTextOf(v.state.doc))) {
    if (!n.hasBody || pos < n.from || pos > n.bodyFrom) continue;
    if (!note || n.depth > note.depth) note = n;
  }
  if (!note) return false;
  back = null;
  enter(origin.id, note, note.bodyTo);
  return true;
}

function enter(origin: string | null, note: NoteSpan, pos: number): void {
  const tree = panestate.paneTree;
  let into: string | null = null;
  for (const leaf of panes.leaves(tree)) {
    const pv = panestate.paneViewOf(leaf.id);
    if (pv && shows(leaf, pv, pos)) {
      into = leaf.id;
      break;
    }
  }
  if (into === origin) return;
  if (!into) {
    const next = withBoxFor(tree, origin, note);
    panestate.setTree(next.tree);
    into = next.box;
  }
  if (!caretIn(into, pos)) return;
  back = { from: origin, at: note.to, into, note: note.from };
}

/**
 * Back to just after the marker, in the box the note was written from.
 *
 * True when it went back, so the key that asked is spent; false when there is
 * nothing to go back from, and the key does whatever it does otherwise.
 */
export function returnFrom(v: EditorView): boolean {
  if (!back || panestate.paneViewOf(back.into) !== v) return false;
  const note = noteAt(notesIn(docTextOf(v.state.doc)), v.state.selection.main.head);
  // The marker's offset moves as the writer types above it, so the note is
  // found again by where its marker started relative to the caret's note.
  if (!note || note.from !== back.note) {
    back = null;
    return false;
  }
  const { from } = back;
  back = null;
  return caretIn(from, note.to);
}

/** Esc, in the box a note was just entered in. */
export const escapeBack: KeyBinding = { key: "Escape", run: returnFrom };
