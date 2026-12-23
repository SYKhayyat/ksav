// The view's one door to the engine's eight editing services (#444).
//
// Every editing rule — what Enter does in a list, what promoting a heading does
// to its subtree, which side of a note's marker Backspace takes — is the
// engine's now (`engine/src/edits.rs`, `engine/src/docmodel.rs`). This file is
// how the view asks, and nothing here decides anything: every answer is the
// engine's, and the only thing kept is the answer itself.
//
// # Why a shelf beside the asks
//
// The asks are async on every transport (`fetch` under `ksav serve`, `invoke`
// on the desktop, a worker message in the tab), and most readers are not: a
// CodeMirror key handler has to answer now, and the ribbon, the hydra and the
// context strip ask their predicates on every caret move. So the door keeps the
// last answer for each question, keyed by the text it was about:
//
//   - an **async** reader awaits the ask and gets the answer it needs;
//   - a **synchronous** reader calls `remembered` — a hit is the engine's own
//     answer for this very text; a miss asks once in the background and returns
//     the conservative answer (`null`, `false`, `[]`), which is a control that
//     is grey for a frame, never a second implementation of the rule. When the
//     answer lands, `onEditAnswer` listeners are told, so the surface that
//     asked redraws with it.
//
// The text is compared by identity first: the view memoises the document's
// string on the CodeMirror `Text`, so an untouched document hands over the same
// string object and the hit test costs one pointer compare.
//
// This file refuses to answer for: what any operation means, how an answer is
// drawn, or how the request travels (`transports.ts`).

import type {
  Backend,
  BracketsAnswer,
  CommandEditAnswer,
  HeadingEditAnswer,
  HeadingEditOp,
  InsertEditAnswer,
  ListEditAnswer,
  NoteFlowAnswer,
  StructureAnswer,
  TableEditAnswer,
} from "./api";
import * as runtime from "./runtime";

type Args = Record<string, unknown>;

/** The conservative answer of each service: no structure, no edit, nothing on. */
const NOTHING = {
  listEdit: { list: null, edit: null } as ListEditAnswer,
  tableEdit: { table: null, edit: null } as TableEditAnswer,
  structure: { structure: null } as StructureAnswer,
  commandEdit: {} as CommandEditAnswer,
  noteFlow: { note: null, edit: null } as NoteFlowAnswer,
  insertEdit: {} as InsertEditAnswer,
  brackets: {} as BracketsAnswer,
  headingEdit: {} as HeadingEditAnswer,
};

// ---------------------------------------------------------------- the asks

function backend(): Backend | undefined {
  return runtime.backend;
}

export async function listEdit(text: string, op: string, args: Args = {}): Promise<ListEditAnswer> {
  const b = backend();
  if (!b || typeof b.listEdit !== "function") return NOTHING.listEdit;
  return b.listEdit(text, op, args);
}

export async function tableEdit(text: string, op: string, args: Args = {}): Promise<TableEditAnswer> {
  const b = backend();
  if (!b || typeof b.tableEdit !== "function") return NOTHING.tableEdit;
  return b.tableEdit(text, op, args);
}

export async function structureAt(text: string, pos: number, op: "at" | "near" = "at"): Promise<StructureAnswer> {
  const b = backend();
  if (!b || typeof b.structure !== "function") return NOTHING.structure;
  return b.structure(text, pos, op);
}

export async function commandEdit(text: string, op: string, args: Args = {}): Promise<CommandEditAnswer> {
  const b = backend();
  if (!b || typeof b.commandEdit !== "function") return NOTHING.commandEdit;
  return b.commandEdit(text, op, args);
}

export async function noteFlow(text: string, op: string, args: Args = {}): Promise<NoteFlowAnswer> {
  const b = backend();
  if (!b || typeof b.noteFlow !== "function") return NOTHING.noteFlow;
  return b.noteFlow(text, op, args);
}

export async function insertEdit(text: string, op: string, args: Args = {}): Promise<InsertEditAnswer> {
  const b = backend();
  if (!b || typeof b.insertEdit !== "function") return NOTHING.insertEdit;
  return b.insertEdit(text, op, args);
}

export async function brackets(
  text: string,
  op: "enclosing" | "move-out" | "analyze",
  pos?: number,
  mode?: "innermost" | "outermost",
): Promise<BracketsAnswer> {
  const b = backend();
  if (!b || typeof b.brackets !== "function") return NOTHING.brackets;
  return b.brackets(text, op, pos, mode);
}

export async function headingEdit(
  text: string,
  pos: number | null,
  op: HeadingEditOp,
  args: Args = {},
): Promise<HeadingEditAnswer> {
  const b = backend();
  if (!b || typeof b.headingEdit !== "function") return NOTHING.headingEdit;
  return b.headingEdit(text, pos, op, args);
}

// ---------------------------------------------------------------- the shelf

interface Slot {
  /** The text the answer is about — one string per document version. */
  text: string;
  answer: unknown;
  pending: boolean;
}

/** Requests kept: the caret's questions, not a library of documents. */
const KEPT = 96;

const SHELVES = new WeakMap<Backend, Map<string, Slot>>();

function shelfOf(b: Backend): Map<string, Slot> {
  let shelf = SHELVES.get(b);
  if (!shelf) {
    shelf = new Map();
    SHELVES.set(b, shelf);
  }
  return shelf;
}

function trim(shelf: Map<string, Slot>): void {
  while (shelf.size > KEPT) {
    const oldest = shelf.keys().next().value;
    if (oldest === undefined) break;
    shelf.delete(oldest);
  }
}

const listeners = new Set<() => void>();

/**
 * Be told when a background ask lands, so the surface that read the
 * conservative answer redraws with the engine's. One listener per surface, set
 * where the surface is built (the ribbon, the context strip).
 */
export function onEditAnswer(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let announcing = false;

function announce(): void {
  if (announcing) return;
  announcing = true;
  // One redraw per turn for however many answers landed together: a caret move
  // asks a dozen questions and they come back in the same few milliseconds.
  queueMicrotask(() => {
    announcing = false;
    for (const listener of listeners) listener();
  });
}

/**
 * The engine's answer for `key` over `text`, asked once and kept.
 *
 * `null` while there is nothing yet — the caller answers with its conservative
 * value and the surface redraws when the answer lands. A refused ask (no
 * backend, a dropped request) is not kept, so the next reader asks again.
 */
export function remembered<T>(
  key: string,
  text: string,
  ask: () => Promise<T>,
): T | null {
  const b = backend();
  if (!b) return null;
  const shelf = shelfOf(b);
  const hit = shelf.get(key);
  if (hit && hit.text === text) return hit.pending ? null : (hit.answer as T);
  // A different question, or the same one over a text that has changed: the
  // old answer is no answer for this text.
  const slot: Slot = { text, answer: null, pending: true };
  shelf.set(key, slot);
  trim(shelf);
  void ask().then(
    (answer) => {
      if (shelf.get(key) !== slot) return;
      slot.answer = answer;
      slot.pending = false;
      announce();
    },
    () => {
      if (shelf.get(key) === slot) shelf.delete(key);
    },
  );
  return null;
}

/** Forget every answer kept for the open backend — a document switch, a test. */
export function forgetEdits(): void {
  const b = backend();
  if (b) SHELVES.delete(b);
}
