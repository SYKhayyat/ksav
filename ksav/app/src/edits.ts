// The view's one door to the engine's editing services (#444).
//
// What an edit means — where a note goes when it is hung or deleted, what the
// editor's structure commands do to a range, what a command or snippet becomes
// at the caret — is the engine's now (`engine/src/edits.rs`,
// `engine/src/docmodel.rs`). This file is how the view asks, and nothing here
// decides anything: every answer is the engine's, and the only thing kept is
// the answer itself. A door is added here in the commit that deletes the
// TypeScript rules it replaces.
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
//     is grey for a frame, never a second implementation of the rule. The
//     answer that lands is then a hit for the next reader.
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
  InsertEditManyAnswer,
  ListEditAnswer,
  NoteFlowAnswer,
  StructureAnswer,
  TableEditAnswer,
} from "./api";
import { docKeyField } from "./runtime";
import * as runtime from "./runtime";

/**
 * The engine's key for the document on screen (#238), or `undefined` before
 * there is an editor state.
 *
 * The same key the note and scan mirrors send, so a question about this text
 * is answered from the scan and note index the engine already holds for it
 * instead of a fresh whole-document read. With no key the engine builds the
 * answer from the text, which is the same answer and only slower.
 */
function docKey(): string | undefined {
  const state = runtime.view?.state as { field?: (f: unknown, b?: boolean) => unknown } | undefined;
  // A view in the application always holds an `EditorState`; a test's stand-in
  // view need not, and a structure question is still worth asking without the
  // document's name for it.
  if (!state || typeof state.field !== "function") return undefined;
  return state.field(docKeyField, false) as string | undefined;
}

type Args = Record<string, unknown>;

/** The conservative answer of each service: no structure, no edit, nothing on. */
const NOTHING = {
  listEdit: { list: null, edit: null } as ListEditAnswer,
  tableEdit: { table: null, edit: null } as TableEditAnswer,
  commandEdit: {} as CommandEditAnswer,
  noteFlow: { note: null, edit: null } as NoteFlowAnswer,
  insertEdit: {} as InsertEditAnswer,
  brackets: { problems: [], edits: [] } as BracketsAnswer,
  headingEdit: {} as HeadingEditAnswer,
  structure: { structure: null } as StructureAnswer,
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

export async function commandEdit(text: string, op: string, args: Args = {}): Promise<CommandEditAnswer> {
  const b = backend();
  if (!b || typeof b.commandEdit !== "function") return NOTHING.commandEdit;
  return b.commandEdit(text, op, args);
}

export async function noteFlow(text: string, op: string, args: Args = {}): Promise<NoteFlowAnswer> {
  const b = backend();
  if (!b || typeof b.noteFlow !== "function") return NOTHING.noteFlow;
  const doc = docKey();
  return b.noteFlow(text, op, doc === undefined ? args : { ...args, doc });
}

export async function insertEdit(
  text: string,
  op: "plan-many",
  args?: Args,
  opts?: { signal?: AbortSignal },
): Promise<InsertEditManyAnswer>;
export async function insertEdit(
  text: string,
  op: string,
  args?: Args,
  opts?: { signal?: AbortSignal },
): Promise<InsertEditAnswer>;
export async function insertEdit(
  text: string,
  op: string,
  args: Args = {},
  opts: { signal?: AbortSignal } = {},
): Promise<InsertEditAnswer | InsertEditManyAnswer> {
  const b = backend();
  if (!b || typeof b.insertEdit !== "function") return NOTHING.insertEdit;
  return b.insertEdit(text, op, args, opts);
}

export async function headingEdit(
  text: string,
  pos: number | null,
  op: HeadingEditOp = "level-under",
  args: Args = {},
): Promise<HeadingEditAnswer> {
  const b = backend();
  if (!b || typeof b.headingEdit !== "function") return NOTHING.headingEdit;
  return b.headingEdit(text, pos, op, args);
}

export async function tableEdit(text: string, op: string, args: Args = {}): Promise<TableEditAnswer> {
  const b = backend();
  if (!b || typeof b.tableEdit !== "function") return NOTHING.tableEdit;
  return b.tableEdit(text, op, args);
}

/**
 * Which brackets enclose a caret, where moving out of them lands, and what is
 * unbalanced.
 *
 * `analyze` is the one ask with a fixed shape (`problems`, `edits`, `healed`),
 * because the compile path and the linter both read it; `enclosing` and
 * `move-out` are one question each with one `pos`.
 */
export async function brackets(
  text: string,
  op: "enclosing" | "move-out" | "analyze",
  pos?: number,
  mode?: "innermost" | "outermost",
  structure?: boolean,
  echoHealed?: boolean,
): Promise<BracketsAnswer> {
  const b = backend();
  if (!b || typeof b.brackets !== "function") return NOTHING.brackets;
  return b.brackets(text, op, pos, mode, structure, echoHealed);
}

/**
 * Which structure the caret is in, and where it stands in it.
 *
 * `at` is the structure holding the caret; `near` is the same question asked of
 * a caret that has just stepped out of one — the sticky ribbon reads it so the
 * strip does not vanish on the character after the closing bracket.
 */
export async function structure(
  text: string,
  pos: number,
  op: "at" | "near" = "at",
): Promise<StructureAnswer> {
  const b = backend();
  if (!b || typeof b.structure !== "function") return NOTHING.structure;
  return b.structure(text, pos, op, docKey());
}

/** The shelf key for the one fixed-shape `brackets` ask. */
const BRACKET_ANALYSIS = "brackets:analyze";

/**
 * The engine's bracket analysis of `text`, for a reader that cannot await.
 *
 * `null` until the answer lands: an ask is made and the reader answers
 * conservatively ("nothing is wrong that I know of") for that frame. The lens
 * fold chip and the inline repair are the callers; the compile path and the
 * linter await the ask itself rather than reading this.
 */
export function bracketAnalysis(text: string): BracketsAnswer | null {
  return remembered<BracketsAnswer>(BRACKET_ANALYSIS, text, () =>
    brackets(text, "analyze", undefined, undefined, false, false),
  );
}

/**
 * The same analysis, awaited — for a reader that can wait.
 *
 * The compile is the caller, and keeping the answer on the shelf is the point:
 * the synchronous readers (the print banner, the fold chip) then answer from the
 * very answer the compile used, instead of asking a second time or guessing.
 */
export async function bracketAnalysisNow(text: string): Promise<BracketsAnswer> {
  const b = backend();
  // The compile's speculative heal needs the problems and the edits, not the
  // structural findings (`orphans`, `lists`) the linter reads: asking for the
  // call tree on every edit made the browser worker spend seconds rebuilding it
  // before it would answer the notes narrowing behind it.
  const answer = await brackets(text, "analyze", undefined, undefined, false, false);
  if (b) remember(b, BRACKET_ANALYSIS, text, answer);
  return answer;
}

// ---------------------------------------------------------------- the shelf

interface Slot {
  /** The text the answer is about — one string per document version. */
  text: string;
  answer: unknown;
  pending: boolean;
  /**
   * One of a menu's prefetched row questions, which may be given up first.
   *
   * A menu asks for every command row it holds in one burst. Those questions
   * are asked again the next time a menu opens, while the caret's own answers,
   * read while a menu draws, are what its rows are coloured by; so when the
   * shelf is full it is a prefetched row that goes, not a caret answer.
   */
  prefetched?: boolean;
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
    // A prefetched row question is the first thing to give up: the next menu
    // open asks for it again, while a caret answer given up here is read as
    // "nothing" by the very menu that is drawing.
    let drop: string | undefined;
    for (const [key, slot] of shelf) {
      if (slot.prefetched) {
        drop = key;
        break;
      }
    }
    drop ??= shelf.keys().next().value;
    if (drop === undefined) break;
    shelf.delete(drop);
  }
}

/**
 * Put one slot on the shelf as the newest under its key.
 *
 * A bare `Map.set` keeps an existing key where it was, so a question that is
 * being hit or asked again would keep the age of the slot it replaced. The shelf
 * drops from the front, and a menu's prefetch can add a menu's worth of
 * questions in one burst; without this the caret's answers, which every row of
 * that menu reads while it draws, were the first to go and the rows greyed out
 * as if the caret had never been asked about. Touching a slot makes the drop
 * take what nobody has read lately.
 */
function put(shelf: Map<string, Slot>, key: string, slot: Slot): void {
  shelf.delete(key);
  shelf.set(key, slot);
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
  if (hit && hit.text === text) {
    put(shelf, key, hit);
    return hit.pending ? null : (hit.answer as T);
  }
  // A different question, or the same one over a text that has changed: the
  // old answer is no answer for this text.
  const slot: Slot = { text, answer: null, pending: true };
  put(shelf, key, slot);
  trim(shelf);
  void ask().then(
    (answer) => {
      if (shelf.get(key) !== slot) return;
      slot.answer = answer;
      slot.pending = false;
      tell();
    },
    () => {
      if (shelf.get(key) === slot) shelf.delete(key);
    },
  );
  return null;
}

/**
 * The same reading, awaited — for a caller that can wait and wants the answer on
 * the shelf before a synchronous reader asks.
 *
 * `remembered` answers conservatively while the ask is out, and a caller that is
 * itself async (the note path asking what a marker becomes at the caret) would
 * rather hold its own edit than write the conservative answer and correct it a
 * frame later. The answer is kept under the same key `remembered` reads, so the
 * reader that cannot wait gets the engine's answer rather than its own fallback.
 */
export async function rememberedNow<T>(key: string, text: string, ask: () => Promise<T>): Promise<T> {
  const b = backend();
  const answer = await ask();
  if (b) remember(b, key, text, answer);
  return answer;
}

// The shelf also holds answers that arrived in a batch, and slots that are
// waiting on one. A menu asks about every command row at once and then draws
// each row synchronously; without a slot per row the first row's draw would ask
// the question individually and the batching would save nothing.
//
//   - `rememberAnswer` is the batch's landing, under the same key a row reads;
//   - `rememberPending` marks a row as "asked, not answered" so its draw returns
//     the conservative answer instead of starting a second request;
//   - `forget` drops a pending slot when the batch could not be asked (an older
//     engine), so the next reader asks in the ordinary way;
//   - `shelfState` lets the batch ask only for the rows it has no answer for.

/** What the shelf knows about a key for a text. */
export type ShelfState = "hit" | "pending" | "miss";

export function shelfState(key: string, text: string): ShelfState {
  const b = backend();
  if (!b) return "miss";
  const shelf = shelfOf(b);
  const hit = shelf.get(key);
  if (!hit || hit.text !== text) return "miss";
  put(shelf, key, hit);
  return hit.pending ? "pending" : "hit";
}

/** Keep an answer that arrived from a batch, for the row that reads it. */
export function rememberAnswer<T>(key: string, text: string, answer: T): void {
  const b = backend();
  if (b) remember(b, key, text, answer, true);
}

/** Mark a question as out, without making it, so its reader waits. */
export function rememberPending(key: string, text: string): void {
  const b = backend();
  if (!b) return;
  const shelf = shelfOf(b);
  put(shelf, key, { text, answer: null, pending: true, prefetched: true });
  trim(shelf);
}

/** Drop a question from the shelf, so the next reader asks it for itself. */
export function forget(key: string): void {
  const b = backend();
  if (b) shelfOf(b).delete(key);
}

/** Put an answer that has already landed on the shelf, for the synchronous readers. */
function remember<T>(b: Backend, key: string, text: string, answer: T, prefetched = false): void {
  const shelf = shelfOf(b);
  put(shelf, key, { text, answer, pending: false, prefetched });
  trim(shelf);
  tell();
}

// ---------------------------------------------------------------- the telling
//
// A synchronous reader answers conservatively while the ask is out, and that
// answer changes under it when the answer lands. A surface that has already
// drawn the control is told, so it can redraw with the engine's answer instead
// of showing "not enabled" until the next caret move — the one visible cost of
// asking instead of computing, and this is what removes it.

const LISTENERS = new Set<() => void>();
let telling = false;

/** Ask to be told when an answer lands on the shelf. */
export function onEditAnswer(fn: () => void): void {
  LISTENERS.add(fn);
}

/**
 * Set the listeners aside, returning the way to put them back. For a test that
 * reads the shelf right after an answer lands: a listener left by another file
 * redraws, asks the same question of its own text, and takes the one slot.
 */
export function isolateEditListeners(): () => void {
  const held = [...LISTENERS];
  LISTENERS.clear();
  return () => {
    for (const fn of held) LISTENERS.add(fn);
  };
}

/** One redraw per batch of answers: a caret move asks a dozen questions at once. */
function tell(): void {
  if (telling) return;
  telling = true;
  void Promise.resolve().then(() => {
    telling = false;
    for (const fn of LISTENERS) {
      try {
        fn();
      } catch (e) {
        console.warn("ksav: a surface could not redraw on an editing answer", e);
      }
    }
  });
}
