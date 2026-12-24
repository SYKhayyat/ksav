// ---------------------------------------------------------------- the note box
//
// Where the caret goes when it enters a note, and which bytes Backspace takes
// when it lands on a marker (FRONTENDS §2, Q9).
//
// Inserting a note: the marker lands at the caret, in whichever box the writer
// was typing in. The note's body is then wanted **in the box whose scope
// contains it**: the first box in the layout whose query takes the note. A body
// box in writer mode never does — there the note is its marker — so a footnote
// pressed in the body is typed into the footnotes box beside it. If no box
// takes the note, one opens by the derived-layout rule (`layouts.ts`): a box of
// that series' notes, following the body by scroll.
//
// **Esc**, or the note key again, takes the caret back to just after the marker
// in the box it came from. Only for the note just entered, and only while the
// caret is still in it: a writer who has moved on has moved on.
//
// # What is the engine's
//
// Every rule about a note is the engine's `noteflow` service now (#444): which
// note holds a position, whether a paragraph break may go in and where, and what
// one Backspace or Delete onto a marker takes with it. This module decides only
// which box *shows* a note, which box the caret came from, and how a key press
// is handed to the engine. It answers nothing about a note itself.

import type { EditorView, KeyBinding } from "@codemirror/view";
import { deleteCharBackward, deleteCharForward, isolateHistory } from "@codemirror/commands";
import type { NoteFlowAnswer } from "./api";
import { minimalChange } from "./diff";
import { beginEdit } from "./editgate";
import { noteFlow, remembered } from "./edits";
import * as panes from "./panes";
import * as panestate from "./panestate";
import * as tabs from "./tabs";
import { narrowedTo, reaches } from "./narrowing";
import { docTextOf, scan as scanSpans, stackAt } from "./spans";
import { canonicalName } from "./mode";
import { opensNoteBody } from "./note-commands";
import type * as views from "./views";

type NoteDelete = "twoStep" | "immediate";

/** The note the engine answered about: the fields the box routing reads. */
export interface NoteHere {
  from: number;
  to: number;
  bodyFrom: number;
  bodyTo: number;
  hasBody: boolean;
  depth: number;
  series: string;
}

/** The engine's note in its answer, or null when the answer carries none. */
function noteOf(raw: unknown): NoteHere | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const from = typeof r.from === "number" ? r.from : null;
  if (from === null) return null;
  return {
    from,
    to: typeof r.to === "number" ? r.to : from,
    bodyFrom: typeof r.bodyFrom === "number" ? r.bodyFrom : from,
    bodyTo: typeof r.bodyTo === "number" ? r.bodyTo : from,
    hasBody: r.hasBody === true,
    depth: typeof r.depth === "number" ? r.depth : 0,
    series: typeof r.series === "string" ? r.series : "",
  };
}

/**
 * Does this notes scope take this note, by depth and series?
 *
 * Read from the note the engine just answered about, so a box that will hold
 * it can be recognised before the note index catches up with the edit.
 */
function scopeTakes(scope: views.Scope, note: NoteHere): boolean {
  if (scope.part !== "notes") return false;
  if ((scope.under ?? "all") !== "all") return false;
  const [lo, hi] =
    scope.depth === undefined
      ? [1, Infinity]
      : typeof scope.depth === "number"
        ? [scope.depth, scope.depth]
        : scope.depth;
  const d = note.depth + 1;
  if (d < lo || d > hi) return false;
  if (scope.series && !scope.series.includes(note.series)) return false;
  return true;
}

/** Whether a box's editor, as it stands, shows a position inside a note. */
function shows(leaf: panes.Leaf, v: EditorView, pos: number, note: NoteHere): boolean {
  if (leaf.view.mode === "preview") return false;
  // The body's own box draws a note as its marker: the prose is not there to type in.
  if (leaf.view.scope.part === "body") return false;
  const span = narrowedTo(v.state);
  // The index is still answering this edit. A notes box whose scope takes the
  // note already shows it — opening a second one beside it was a duplicate box
  // the writer never asked for, and the caret in it was pulled into the last
  // note the stale list knew about.
  if (span?.pending && scopeTakes(leaf.view.scope, note)) return true;
  return !span || !reaches(span, pos, pos);
}

/**
 * The scope of the box a note opens when nothing shows it: the derived layout's
 * rule, for any depth (#484).
 *
 * `note.depth` counts enclosing notes, so a note on the body is 0 and its box
 * is that series' level-1 box; a note at depth N lives in the box of level
 * N + 1 — `{part: "notes", depth: N + 1}`, which is the scope the derived
 * window has a box for at that level. Each depth gets its own box and no depth
 * is refused for being deeper than some other.
 */
export function scopeFor(note: NoteHere): views.Scope {
  return note.depth === 0 ? { part: "notes", series: [note.series], depth: 1 } : { part: "notes", depth: note.depth + 1 };
}

/**
 * The window with a box for this note beside the one it was written in.
 *
 * Beside, in a row, and following the body box by scroll when there is one:
 * the same box `layouts.layoutFor` would have given the document had the note
 * been there when it opened.
 */
export function withBoxFor(
  tree: panes.PaneNode,
  origin: string | null,
  note: NoteHere,
): { tree: panes.PaneNode; box: string } {
  const leaves = panes.leaves(tree);
  const body = leaves.find((l) => l.view.scope.part === "body" && l.view.mode !== "preview");
  const at = (origin && leaves.find((l) => l.id === origin)) || body || leaves[0];
  const fresh = panes.leaf(
    { scope: scopeFor(note), mode: "writer" },
    null,
    body ? { link: { leader: body.id, mode: "scroll" } } : {},
  );
  return { tree: panes.split(tree, at.id, "row", fresh), box: fresh.id };
}

/** Where the caret goes back to, while it is still in the note it was taken into. */
interface Back {
  from: string | null;
  at: number;
  into: string;
  note: number;
}
/**
 * The ways back, innermost last. A note inside a note pushes a second one; Esc
 * from the inner note returns to the outer one and leaves the outer note's way
 * back in place for the next Esc. One slot made the outer way back vanish for
 * good the moment a note on a note was written.
 */
let backs: Back[] = [];
const top = (): Back | null => backs[backs.length - 1] ?? null;
const remember = (b: Back): void => {
  const last = top();
  if (last && last.from === b.from && last.into === b.into && last.note === b.note) backs[backs.length - 1] = b;
  else backs.push(b);
};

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
export async function followIntoNote(origin: string | null, v: EditorView): Promise<void> {
  // The way back was recorded synchronously by `applyNotePick`, before the
  // writer's next key; this later answer must not clear it when it arrives
  // (a stale answer returns early here, and used to leave Esc with nowhere to
  // go after a note was typed in fast enough).
  const pos = v.state.selection.main.head;
  const doc = docTextOf(v.state.doc);
  try {
    const answer = await noteFlow(doc, "at", { pos });
    if (docTextOf(v.state.doc) !== doc) return;
    const note = noteOf(answer.note);
    if (note) enter(origin, note, pos);
  } catch (e) {
    // A note whose placement could not be asked about leaves the caret where
    // the insertion put it: the words are in the document, only the box that
    // shows them is the one it was typed in, and the next keystroke works.
    console.warn("ksav: note placement failed", e);
  }
}

/**
 * A marker clicked in the body: the caret goes to the end of its note, in the
 * box that shows it (#118). Esc brings it back, as after inserting one.
 */
export async function followMarker(v: EditorView, chip: Element): Promise<boolean> {
  const origin = panes.leaves(panestate.paneTree).find((l) => panestate.paneViewOf(l.id) === v);
  if (!origin || origin.view.scope.part !== "body") return false;
  const pos = v.posAtDOM(chip);
  const doc = docTextOf(v.state.doc);
  let answer: NoteFlowAnswer;
  try {
    answer = await noteFlow(doc, "at", { pos });
  } catch (e) {
    // A click that could not be asked about is the ordinary click: the reveal
    // it fell back to is the caller's, and nothing is left dangling.
    console.warn("ksav: note lookup failed", e);
    return false;
  }
  if (docTextOf(v.state.doc) !== doc) return false;
  const note = noteOf(answer.note);
  // The chip is the marker itself: the note whose marker reaches it, never the
  // outer note whose body merely surrounds it.
  if (!note || !note.hasBody || pos < note.from || pos > note.bodyFrom) return false;
  backs = [];
  enter(origin.id, note, note.bodyTo);
  return true;
}

/**
 * Show the note a position in this box is hiding, the way a note's own key does.
 *
 * A body box in writer mode draws a note as its marker and hides the prose, so a
 * find that lands inside a note selects text the writer cannot see. The note is
 * found through the same `noteflow at` the note keys ask, and the caret is taken
 * to the box that shows it — an existing notes box, or a new one by the derived
 * layout rule (`withBoxFor`) beside the one the find was in.
 */
export async function revealNoteAt(v: EditorView, pos?: number): Promise<boolean> {
  const hostId = (v.dom as HTMLElement | undefined)?.closest?.("[data-pane]")?.getAttribute("data-pane");
  let leaf = hostId ? panes.find(panestate.paneTree, hostId) : undefined;
  if (!leaf && hostId) {
    for (const tab of tabs.all()) {
      const found = panes.find(tab.tree, hostId);
      if (found) {
        leaf = found;
        panestate.setPaneTree(tab.tree);
        break;
      }
    }
  }
  if (!leaf) leaf = panes.leaves(panestate.paneTree).find((l) => panestate.paneViewOf(l.id) === v);
  if (leaf?.view.mode === "preview") return false;
  const where = pos ?? v.state.selection.main.head;
  const span = narrowedTo(v.state);
  // A box narrowed to the note's own piece already shows it; the case this is
  // for is the body box, where the note is drawn as its marker.
  if (span && !reaches(span, where, where)) return false;
  const doc = docTextOf(v.state.doc);
  try {
    const answer = await noteFlow(doc, "at", { pos: where });
    if (docTextOf(v.state.doc) !== doc) return false;
    const note = noteOf(answer.note);
    if (!note || !note.hasBody || where < note.bodyFrom || where > note.bodyTo) return false;
    if (leaf && shows(leaf, v, where, note)) return false;
    backs = [];
    if (leaf) {
      enter(leaf.id, note, where);
    } else {
      // The live view is not in the tree the pane registry names (a document
      // opened in a fresh tab before its tree is drawn): open the box beside
      // the body there, and put the caret in it.
      const next = withBoxFor(panestate.paneTree, null, note);
      panestate.setTree(next.tree);
      caretIn(next.box, where);
    }
    return true;
  } catch (e) {
    console.warn("ksav: the note under the caret could not be asked about", e);
    return false;
  }
}

function enter(origin: string | null, note: NoteHere, pos: number): void {
  const tree = panestate.paneTree;
  let into: string | null = null;
  for (const leaf of panes.leaves(tree)) {
    const pv = panestate.paneViewOf(leaf.id);
    if (pv && shows(leaf, pv, pos, note)) {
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
  remember({ from: origin, at: note.to, into, note: note.from });
}

/**
 * Back to just after the marker, in the box the note was written from.
 *
 * True when it went back, so the key that asked is spent; false when there is
 * nothing to go back from, and the key does whatever it does otherwise.
 *
 * Esc is a key press, so the question — is the caret still in the note it was
 * taken into — is answered from the engine's last answer for this caret
 * (`edits.remembered`); a miss asks, and the key is the editor's own this once.
 */
export function returnFrom(v: EditorView): boolean {
  const back = top();
  if (!back || panestate.paneViewOf(back.into) !== v) return false;
  const doc = docTextOf(v.state.doc);
  const pos = v.state.selection.main.head;
  // The caret is still in the note it was taken into — asked of the scan, not
  // of the engine. The old ask went through the shelf, so an Esc pressed before
  // the note index answered did nothing and threw the way back away: a writer
  // who pressed the note key and then Esc had to click back into the body.
  const marker = stackAt(scanSpans(doc), pos).find(
    (n) => n.hash && n.from === back.note && opensNoteBody(canonicalName(n.name)),
  );
  if (!marker) {
    backs = [];
    return false;
  }
  const { from } = back;
  backs.pop();
  // Where the marker ends now, which is further on if the note was typed in.
  return caretIn(from, marker.to);
}

/** Record the way back to the marker now, before any engine answer lands. */
export function setNoteBack(origin: string | null, into: string, noteFrom: number, noteAfter: number): void {
  remember({ from: origin, at: noteAfter, into, note: noteFrom });
}

/** Esc, in the box a note was just entered in. */
export const escapeBack: KeyBinding = { key: "Escape", run: returnFrom };

/**
 * Backspace (`forward` false) or Delete onto a marker. False when the caret
 * is not at one, so the ordinary key runs.
 *
 * The decision is the engine's `delete-into` (#444), asked with the selection,
 * the direction and the writer's `noteDelete` setting: it answers a selection
 * and the note's first words (`twoStep`, the default), a whole-note deletion
 * (either setting), a held key at the edge of a note, or the unwrap of a
 * formatting command's edge. While the ask is out the key is claimed and the
 * editor's own Backspace/Delete runs if the engine answers "no marker here" —
 * so nothing a writer types is swallowed waiting for an answer.
 */
export function deleteIntoNote(
  view: EditorView,
  forward: boolean,
  mode: NoteDelete,
  hint: (words: string) => void,
): boolean {
  const doc = docTextOf(view.state.doc);
  const ask = (sel: { from: number; to: number }) => {
    const args = { pos: sel.from, to: sel.to, forward, mode };
    return noteFlow(doc, "delete-into", args);
  };
  const apply = (answer: NoteFlowAnswer): boolean => {
    if (answer.select) {
      view.dispatch({
        selection: { anchor: answer.select.anchor, head: answer.select.head },
        scrollIntoView: true,
      });
      if (answer.hint) hint(answer.hint);
      return true;
    }
    // A held key at the edge of a command is right for a caret standing
    // there, and never for a selection: selecting a note's text and pressing
    // Backspace started at the note body's first character — the edge of the
    // marker — and the hold swallowed the key so nothing was deleted.
    if (answer.hold) return view.state.selection.main.from === view.state.selection.main.to;
    if (!answer.edit) return false;
    // An answer about a *part* of the selection is not a deletion of the
    // selection. Selecting the whole document and pressing Delete asked the
    // engine about a selection holding a title and a note, and it answered with
    // the title unwrapped — leaving its words behind in a document the writer
    // had just cleared. The note delete applies when it covers what was
    // selected; anything narrower is the editor's own delete.
    const selNow = view.state.selection.main;
    const change = answer.edit.change ?? minimalChange(doc, answer.edit.text);
    if (!selNow.empty && change && (change.from > selNow.from || change.to < selNow.to)) return false;
    view.dispatch({
      changes: change,
      selection: { anchor: answer.edit.caret },
      userEvent: "delete.note",
      annotations: isolateHistory.of("full"),
    });
    return true;
  };
  const sel = view.state.selection.main;
  const key = `delete-into:${sel.from}:${sel.to}:${forward ? 1 : 0}:${mode}`;
  const ready = remembered<NoteFlowAnswer>(key, doc, () => ask(sel));
  if (ready) return apply(ready);
  // The key is claimed while the engine answers, and the editor's own key runs
  // when the answer is "the caret is not at a marker" — never a swallowed key.
  const fallback = forward ? deleteCharForward : deleteCharBackward;
  const end = beginEdit();
  const answered = ask(sel)
    .then(
      (answer) => {
        // The offsets in an answer are about the text it was asked over; a
        // writer who typed in the meantime has moved every one of them.
        if (docTextOf(view.state.doc) !== doc) return;
        if (!apply(answer)) fallback(view);
      },
      () => {
        if (docTextOf(view.state.doc) === doc) fallback(view);
      },
    )
    .finally(end);
  void answered;
  return true;
}

/** The writer's two keys, reading the setting when pressed. */
export function noteDeleteKeys(mode: () => NoteDelete, hint: (words: string) => void): KeyBinding[] {
  return [
    { key: "Backspace", run: (v) => deleteIntoNote(v, false, mode(), hint) },
    { key: "Delete", run: (v) => deleteIntoNote(v, true, mode(), hint) },
  ];
}
