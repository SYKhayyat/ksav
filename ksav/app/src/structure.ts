// What can be done to the thing the caret is inside — as data.
//
// This is deliberately a registry rather than a set of buttons. The product has
// to be configurable the way Emacs is: a person rebinds a key, reorders a
// ribbon, puts an operation in a hydra, records a macro out of three of them.
// None of that is possible if "insert row below" exists only as a `<button>`
// with an `onClick` in the middle of a five-thousand-line file — which is what
// the table bar was, four operations wide, parked at the bottom of the window
// where nobody found it.
//
// So every structural operation is one entry with a stable id, and every
// surface — the contextual ribbon, the menus, the keymap, the palette, the
// hydras, the macro recorder — is a *view* over this list. A new operation
// appears everywhere at once, and nothing can be built and then hidden, which is
// the failure this codebase keeps producing.
//
// Everything here is pure: (document, caret) in, (document, caret) out. The
// tests are real tests, and `engine/tests/structure.rs` compiles the output.
//
// **Two questions, not one.** Every surface asks each operation two things:
// *can you act here* (to grey the control) and *act* (when it is pressed). The
// first used to be answered with the second — `run(doc, pos) !== null` — so
// standing in a table laid it out eighteen times, re-rendered it eighteen times
// and built eighteen copies of the whole document on **every caret move**, to
// decide the colour of some arrows. On a six-hundred-row table that was 93 ms
// per arrow key: the caret visibly lagging behind the keyboard, in a table, which
// is precisely where a writer is holding an arrow key down.
//
// So an action carries `enabled(ctx)` beside `run`, answered from a context that
// resolves the caret's list, table geometry and heading **once** and hands the
// same answer to all of them. The two are not allowed to drift: every predicate
// lives next to the operation it guards, in this file's list, table and heading
// entries and in `headings.ts`, and each operation asks its own before doing anything — so
// "the control is enabled" and "the operation acts" are one sentence. What keeps
// them honest is `test/structure.test.mjs`, which sweeps every action over every
// caret position of a corpus and fails if `enabled` and `run` ever disagree.

import type {
  HeadingEditOp,
  ListEditAnswer,
  ListInfoAnswer,
  ListItemInfo,
  NoteFlowAnswer,
  StructureAnswer,
  TableEditAnswer,
  TableInfoAnswer,
} from "./api";
import { listEdit, noteFlow, onEditAnswer, remembered, rememberedNow, shelfState, structure, tableEdit } from "./edits";
import * as heads from "./headings";
import { inBody, scan, stackAt } from "./spans";
import { canonicalName } from "./mode";
import { opensNoteBody } from "./note-commands";

/** One item of a list, and where it stands in its list. */
type Here = { item: ListItemInfo; index: number } | null;

/** A cell of a table's grid: which row, which column. */
interface Cell {
  row: number;
  col: number;
}

/** The arguments an engine operation takes beyond the caret. */
type Args = Record<string, unknown>;

export interface Edit {
  text: string;
  caret: number;
}

/** Which structure the caret is inside. */
export type Structure = "list" | "table" | "heading" | "note";

export interface StructureAction {
  /** Stable identifier: the key binding, the macro step, the config entry. */
  id: string;
  structure: Structure;
  /** Ribbon grouping, so related operations sit together. */
  group: string;
  /** Compact label for a dense ribbon. */
  glyph: string;
  /** i18n key for the full name. */
  label: string;
  /**
   * Show the name beside the glyph, not only in the tooltip.
   *
   * The ribbon's tooltips are good and a Word user does not discover a feature
   * by hovering eleven arrows — Word labels its ribbon. Labelling all eighteen
   * table operations would be a wall of text, so the two or three each writer
   * actually reaches for carry their name and the rest stay compact.
   */
  primary?: boolean;
  /**
   * Can it act where this context points?
   *
   * What every surface uses to disable a control rather than offering one that
   * silently does nothing — and the *only* thing they should use, because it
   * costs a comparison or two against an already-resolved caret. `isEnabled`
   * below is the one-shot form for a surface that has a document and a position
   * rather than a context.
   */
  enabled(ctx: StructureContext): boolean;
  /**
   * Why it cannot, when the caret **is** in the structure it acts on — an i18n
   * key, read off this operation's own `can*` predicate.
   *
   * A greyed control is information: *this exists, and not here*. It stops being
   * information the moment the writer cannot tell which half of that sentence
   * they are looking at. Eighteen table operations grey out at once when the
   * caret leaves a table, and one greys out on its own when it is the top row,
   * and until now those looked identical: 38% opacity and nothing else.
   *
   * Static rather than computed, because each predicate has one failure mode.
   * Where a predicate has two — moving a column refuses at the edge *and*
   * across a merge — the string says both. A reason that is true half the time
   * is worse than the grey it replaces.
   *
   * When the caret is outside the structure entirely, `whyNot` answers with
   * that instead: the operation is not the thing that has gone wrong.
   */
  why: string;
  /**
   * This one moves the caret and leaves the document alone.
   *
   * Every other operation here changes the text, and the sweep in
   * `structure.test.mjs` holds them to it: *nothing is offered that cannot
   * change the document* is what stops a live control from silently doing
   * nothing. Cell navigation is the one thing a writer asks a structure for
   * that is not an edit, so it is marked rather than quietly excused — and the
   * same sweep asserts the inverse of it, that an action marked this way never
   * changes the text.
   */
  moves?: boolean;
  /**
   * Do it. Returns null exactly when `enabled` says no — the last item cannot
   * move down, the first cannot indent — so a surface that ignores `enabled` and
   * just calls this still cannot be lied to.
   */
  run(doc: string, pos: number): Edit | null;
  /**
   * The same operation awaited, for a key pressed before the answer has landed.
   *
   * A key handler cannot wait — Enter must decide now whether it is a list's
   * "next item" or a newline — so a structural key that has not got an answer
   * yet is claimed here and applied when the engine answers. A surface that
   * cannot wait (the ribbon, the palette) uses `run`.
   */
  resolve?(doc: string, pos: number): Promise<Edit | null>;
}

// ---------------------------------------------------------------- the context
//
// One caret position, resolved once and shared by everything that asks about it.

/**
 * Everything the operations need to know about one (document, caret), computed
 * on demand and at most once each.
 *
 * Lazy rather than eager, because the ribbon in a list must not pay to lay out a
 * table it is not in, and the fields differ in what they cost: `item()` is part
 * of the `listedit at` answer, `table()` asks `tableedit at` once, and
 * `headings()` walks the document. Lazy also means this stays cheap to
 * construct, which is what lets `run` build one for a single click without
 * anybody having to thread a context through the call.
 */
export interface StructureContext {
  readonly doc: string;
  readonly pos: number;
  /** The innermost list containing the caret. */
  list(): ListInfoAnswer | null;
  /** The item of that list the caret is in, and its index. */
  item(): Here;
  /** The innermost table containing the caret, laid out. */
  table(): TableInfoAnswer | null;
  /**
   * The grid cell the table operations act on.
   *
   * With the caret between cells rather than in one, that is the last row and
   * column instead of nothing: "add a row" should always mean something while
   * the caret is inside a table.
   */
  cursor(): Cell;
  /** Every heading in the document, in source order. */
  headings(): heads.HeadingInfo[];
  /** The heading whose section contains the caret — the one at or above it. */
  section(): heads.HeadingInfo | null;
  /** The heading the caret is *on*, which is a different question. */
  headingHere(): heads.HeadingInfo | null;
}

/** Compute once, on first ask. */
function once<T>(compute: () => T): () => T {
  let done = false;
  let value: T;
  return () => {
    if (!done) {
      value = compute();
      done = true;
    }
    return value;
  };
}

function makeContext(doc: string, pos: number): StructureContext {
  // The list around the caret and the item it is in are one question to the
  // engine (`listedit at`, #444), which answers both or neither. Read off the
  // shelf: the ribbon asks eleven predicates on every caret move, and a miss
  // asks once and answers "no list" for that frame.
  const listAnswer = once(() =>
    remembered<ListEditAnswer>(`listedit:at:${pos}`, doc, () => listEdit(doc, "at", { pos })),
  );
  const list = once(() => listAnswer()?.list ?? null);
  const item = once<Here>(() => listAnswer()?.item ?? null);
  // The table around the caret and the cell the caret is in are one question to
  // the engine (`tableedit at`, #444), which answers both or neither.
  const tableAnswer = once(() => tableAtAnswer(doc, pos));
  const table = once(() => tableAnswer()?.table ?? null);
  const cursor = once<Cell>(() => ({
    row: tableAnswer()?.row ?? 0,
    col: tableAnswer()?.col ?? 0,
  }));
  const all = once(() => heads.headings(doc));
  return {
    doc,
    pos,
    list,
    item,
    table,
    cursor,
    headings: all,
    section: once(() => heads.sectionAt(doc, pos, all())),
    headingHere: once(() => heads.headingAt(doc, pos, all())),
  };
}

// One entry, because the callers all ask about the same caret in a burst: the
// ribbon asks `availableAt` and then `whereAmI`, the menu asks eighteen
// operations in a loop, and the click that follows asks one of them to act. A
// context is a pure function of (doc, pos), so handing the same one back is
// never wrong — only cheaper.
let last: StructureContext | null = null;

/** The resolved caret, shared by every question asked about this position. */
export function contextAt(doc: string, pos: number): StructureContext {
  if (last && last.pos === pos && last.doc === doc) return last;
  last = makeContext(doc, pos);
  return last;
}

// A context resolves each question once, so one built before an answer landed
// would keep that answer's conservative reading for as long as the caret stayed
// there. The shelf says when an answer lands; the resolved caret is dropped so
// the redraw that follows asks again and gets the engine's answer.
onEditAnswer(() => {
  last = null;
});

/** Can this operation act here? For a surface holding a document, not a context. */
export function isEnabled(action: StructureAction, doc: string, pos: number): boolean {
  return action.enabled(contextAt(doc, pos));
}

/**
 * Why this operation cannot act here — an i18n key — or null when it can.
 *
 * Two different sentences, and telling them apart is the whole value: *you are
 * not in a table* is about where the caret is, and *this is the top row* is
 * about this operation at this caret. A surface that shows only the second when
 * the first is true sends the writer looking for a top row they are nowhere
 * near.
 */
export function whyNot(action: StructureAction, doc: string, pos: number): string | null {
  const ctx = contextAt(doc, pos);
  if (action.enabled(ctx)) return null;
  // *you are not in a table* is about where the caret is, and *this is the top
  // row* is about this operation at this caret: the first is the engine's
  // answer for the caret, the second is this entry's own `why`.
  const inside = structureAt(doc, pos) === action.structure;
  return inside ? action.why : `why.notIn.${action.structure}`;
}

// ---------------------------------------------------------------- lists

/**
 * A list operation that is one `listedit` operation (#444).
 *
 * `can` is the engine's own predicate for this caret and this action, and the
 * edit is the engine's answer for the same caret — so "the control is enabled"
 * and "the operation acts" cannot drift apart, they are one question asked
 * twice. Both are shelf reads: the registry is asked on every caret move and a
 * key handler has to answer now.
 */
/**
 * What one registry entry asks the engine: two questions under **one** key.
 *
 * The enablement question and the edit are asked together and kept together,
 * because the control is coloured by the first on every caret move and pressed
 * for the second. Asked under separate keys, a press would be a miss on the
 * shelf — and an answer that has not arrived is "no edit", so the button would
 * do nothing the first time it was pressed. One key means "this control is
 * live" and "pressing it does this" are the same landed answer.
 */
interface Asked {
  can: boolean;
  edit: Edit | null;
}

/** The next list item written right after `item`, when it is empty. */
function emptyItemAfter(doc: string, item: { to: number; name: string }): number | null {
  const after = doc.slice(item.to);
  const m = /^\s*,?\s*([^\s[\]]+)\s*\[([^\]]*)\]/u.exec(after);
  if (!m || m[1] !== item.name || m[2].trim() !== "") return null;
  return item.to + m[0].indexOf("[") + 1;
}

/**
 * Enter on an empty last item ends the list: the item is removed and the caret
 * goes into a new paragraph after the list, in the note or body it sits in.
 */
function localListExit(
  doc: string,
  item: { from: number; to: number; children: readonly { role?: string }[] },
  list: { from: number; to: number; children: readonly { role?: string }[] },
): Edit | null {
  const items = list.children.filter((c) => c.role === "item");
  if (items.length <= 1) {
    return { text: doc.slice(0, list.from) + doc.slice(list.to), caret: list.from };
  }
  const lineStart = doc.lastIndexOf("\n", item.from - 1) + 1;
  const nl = doc.indexOf("\n", item.to);
  const lineEnd = nl < 0 ? doc.length : nl;
  const before = doc.slice(lineStart, item.from);
  const after = doc.slice(item.to, lineEnd);
  let cutFrom = lineStart;
  let cutTo = nl < 0 ? lineEnd : nl + 1;
  if (before.trim() !== "" || !/^\s*,?\s*$/u.test(after)) {
    // An item written inline in a one-line list: take the comma before it
    // (or after it when it is first) with it.
    let back = item.from - 1;
    while (back >= list.from && /\s/u.test(doc[back])) back--;
    if (back >= list.from && doc[back] === ",") {
      cutFrom = back;
      cutTo = item.to;
    } else {
      let fwd = item.to;
      while (fwd < list.to && /\s/u.test(doc[fwd])) fwd++;
      if (doc[fwd] === ",") fwd++;
      cutFrom = item.from;
      cutTo = fwd;
    }
  }
  const removed = cutTo - cutFrom;
  let text = doc.slice(0, cutFrom) + doc.slice(cutTo);
  const listEnd = list.to - (cutTo <= list.to ? removed : 0);
  // The list usually already ends its line; consuming that newline keeps the
  // paragraph after it one blank line away instead of two.
  const tailAt = text[listEnd] === "\n" ? listEnd + 1 : listEnd;
  text = text.slice(0, listEnd) + "\n\n" + text.slice(tailAt);
  return { text, caret: listEnd + 2 };
}

/**
 * The indentation of a list's own items, as the engine's `indent_of` reads it:
 * the whitespace the first item's line begins with when it is all whitespace,
 * and two spaces per list level otherwise. Reading the line up to whichever
 * item was being edited put the previous item's text into the indent when two
 * items were written on one line.
 */
function listIndentOf(
  doc: string,
  list: { children: readonly { role?: string; from: number }[] },
  depth: number,
): string {
  const fallback = "  ".repeat(depth);
  const first = list.children.find((c) => c.role === "item");
  if (!first) return fallback;
  const line = doc.lastIndexOf("\n", first.from - 1) + 1;
  const lead = doc.slice(line, first.from);
  return lead.trim() === "" ? lead : fallback;
}

/**
 * Split the list item at the caret without an engine round trip.
 *
 * Enter at the end of a bullet and the next line's words arrive long before the
 * registry answers; a writer filling a list is already typing in the next item.
 * The item's own text is in the scan, so the closed item and the new `פריט[` are
 * spliced in now. A fresh list already carries a second, empty item — Enter at
 * the end of the first carries the caret into it instead of adding a third. And
 * Enter on an empty last item ends the list into a paragraph after it, which is
 * the only way out of a list inside a note (the closer it would step past is
 * hidden). Anything the local shape does not cover is left to the registry.
 */
function localListSplit(doc: string, pos: number): Edit | null {
  const nodes = stackAt(scan(doc), pos);
  if (nodes.length < 2) return null;
  const item = nodes[nodes.length - 1];
  const list = nodes[nodes.length - 2];
  if (item.role !== "item" || list.role !== "list") return null;
  const body = item.bodies[0];
  if (!body || pos < body.from || pos > body.to) return null;
  // The list's own indentation, not the current line's: two items written on
  // one line must not carry the first item's text into the second's newline.
  const depth = nodes.slice(0, nodes.length - 1).filter((n) => n.role === "list").length;
  const indent = listIndentOf(doc, list, depth);
  const text = doc.slice(body.from, body.to);
  if (text.trim() === "") {
    const next = emptyItemAfter(doc, item);
    if (next !== null) return { text: doc, caret: next };
    const items = list.children.filter((c) => c.role === "item");
    // Only the last item leaves the list on Enter. An empty item in the middle
    // is just another item with nothing in it: Enter adds an item after it.
    if (items.length === 0 || items[items.length - 1].from === item.from) {
      return localListExit(doc, item, list);
    }
  }
  if (pos === body.to) {
    const next = emptyItemAfter(doc, item);
    if (next !== null) return { text: doc, caret: next };
  }
  // A nested list written on one line separates its items with `, `, not the
  // multiline `],\n<indent>`. Only a multiline list has an indent to keep.
  const multiline = list.args ? doc.slice(list.args.from, list.args.to).includes("\n") : true;
  const lead = multiline ? `,\n${indent}` : ", ";
  const insert = `]${lead}${item.name}[`;
  return { text: doc.slice(0, pos) + insert + doc.slice(pos), caret: pos + insert.length };
}

/**
 * Where a line's own item source begins: its indentation when the item sits
 * alone on its line, and the item itself when it shares the line with the
 * separator before it. Leaving the old line's spaces behind doubled the next
 * item's indentation on every move.
 */
function lineIndentStart(doc: string, from: number): number {
  const lineStart = doc.lastIndexOf("\n", from - 1) + 1;
  return doc.slice(lineStart, from).trim() === "" ? lineStart : from;
}

/**
 * Indent one list item under the item before it, without a round trip.
 *
 * Tab is pressed in bursts — twice or three times to sink a bullet two or three
 * levels — and each of those presses must see the item the one before left,
 * not the text and caret all of them were asked about. Ported from the engine's
 * `indent_item`: move the item into the previous item's nested list, making one
 * when the previous item has none yet.
 */
function localListIndent(doc: string, pos: number): Edit | null {
  const sc = scan(doc);
  const stack = stackAt(sc, pos);
  let itemIndex = -1;
  let listIndex = -1;
  for (let i = stack.length - 1; i >= 0; i--) {
    if (itemIndex < 0 && stack[i].role === "item") itemIndex = i;
    else if (itemIndex >= 0 && stack[i].role === "list") {
      listIndex = i;
      break;
    }
  }
  if (itemIndex < 0 || listIndex < 0) return null;
  const item = stack[itemIndex];
  const list = stack[listIndex];
  const items = list.children.filter((c) => c.role === "item");
  const index = items.indexOf(item);
  if (index <= 0) return null;
  const prev = items[index - 1];
  const prevBody = prev.bodies[0];
  if (!prevBody) return null;
  const argsTo = list.args?.to ?? list.to;
  // The item's source without the leading `#`: inside a nested list's argument
  // list the name is an item, and `#פריט` there is a command where a bare name
  // belongs.
  const raw = doc.slice(item.from, item.to).replace(/^#/u, "");
  let cut = item.to;
  while (cut < argsTo && (doc[cut] === "," || doc[cut] === " ")) cut++;
  if (doc[cut] === "\n") cut++;
  const from = lineIndentStart(doc, item.from);
  const without = doc.slice(0, from) + doc.slice(cut);
  const shift = (n: number) => (n > from ? n - (cut - from) : n);
  const nested = prev.children.find(
    (c) => c.role === "list" && c.from > prevBody.from && c.to <= prevBody.to,
  );
  if (nested?.args) {
    const at = shift(nested.args.to);
    const snippet = ` ${raw},`;
    return {
      text: without.slice(0, at) + snippet + without.slice(at),
      caret: at + snippet.length - 2,
    };
  }
  const at = shift(prevBody.to);
  // The indent of the list's own items: read off the first item's line, which
  // is what the engine does — not the edited item's line, which may hold the
  // previous item's text when the list was written on one line.
  const listDepth = stack.slice(0, listIndex + 1).filter((n) => n.role === "list").length;
  const indent = listIndentOf(doc, list, listDepth);
  const kind = list.listKind ?? "bullets";
  const cmd =
    list.lang === "en"
      ? kind === "numbered"
        ? "numbered"
        : kind === "hebrew"
          ? "henum"
          : "bullets"
      : kind === "numbered"
        ? "ממוספרת"
        : kind === "hebrew"
          ? "ממוספרת_עברית"
          : "רשימה";
  const spacer = doc.slice(prevBody.from, prevBody.to).trim() === "" ? "" : `\n${indent}  `;
  const snippet = `${spacer}#${cmd}(${raw},)`;
  return {
    text: without.slice(0, at) + snippet + without.slice(at),
    caret: at + snippet.length - 3,
  };
}

/** Outdent one list item into its parent list, ported from the engine. */
function localListOutdent(doc: string, pos: number): Edit | null {
  const sc = scan(doc);
  const stack = stackAt(sc, pos);
  let itemIndex = -1;
  let listIndex = -1;
  for (let i = stack.length - 1; i >= 0; i--) {
    if (itemIndex < 0 && stack[i].role === "item") itemIndex = i;
    else if (itemIndex >= 0 && stack[i].role === "list") {
      listIndex = i;
      break;
    }
  }
  if (itemIndex < 0 || listIndex < 0) return null;
  let outerIndex = -1;
  for (let i = listIndex - 1; i >= 0; i--) {
    if (stack[i].role === "list") {
      outerIndex = i;
      break;
    }
  }
  if (outerIndex < 0) return null;
  const item = stack[itemIndex];
  const list = stack[listIndex];
  const outer = stack[outerIndex];
  const items = list.children.filter((c) => c.role === "item");
  const raw = doc.slice(item.from, item.to).replace(/^#/u, "");
  const argsTo = list.args?.to ?? list.to;
  let cut = item.to;
  while (cut < argsTo && (doc[cut] === "," || doc[cut] === " ")) cut++;
  if (doc[cut] === "\n") cut++;
  const emptied = items.length === 1;
  const from = emptied ? list.from : lineIndentStart(doc, item.from);
  const to = emptied ? list.to : cut;
  const without = doc.slice(0, from) + doc.slice(to);
  const shift = (n: number) => (n > from ? n - (to - from) : n);
  const holder = stack.slice(outerIndex + 1, listIndex).find((n) => n.role === "item");
  const at = shift(holder ? holder.to : (outer.args?.to ?? outer.to));
  const outerArgs = outer.args ? doc.slice(outer.args.from, outer.args.to) : "";
  const multiline = outerArgs.includes("\n");
  const outerDepth = stack.slice(0, outerIndex + 1).filter((n) => n.role === "list").length;
  const lead = multiline ? `,\n${listIndentOf(doc, outer, outerDepth)}` : ", ";
  const snippet = `${lead}${raw}`;
  return {
    text: without.slice(0, at) + snippet + without.slice(at),
    caret: at + snippet.length - 1,
  };
}

function onList(
  op: string,
  action: string,
  args: (doc: string, pos: number) => Args = () => ({}),
): Pick<StructureAction, "enabled" | "run" | "resolve"> {
  const shelfKey = (doc: string, pos: number) => {
    const extra = args(doc, pos);
    return `listedit:${action}:${JSON.stringify(extra)}:${pos}`;
  };
  const fetch = async (doc: string, pos: number): Promise<Asked> => {
    const extra = args(doc, pos);
    const can = await listEdit(doc, "can", { pos, action, ...extra });
    const edit = await listEdit(doc, op, { pos, ...extra });
    const found = edit.edit ?? null;
    return {
      can: can.enabled === true,
      edit: found ? { text: found.text, caret: found.caret } : null,
    };
  };
  const ask = (doc: string, pos: number): Asked | null =>
    remembered<Asked>(shelfKey(doc, pos), doc, () => fetch(doc, pos));
  return {
    enabled(ctx) {
      return ctx.list() !== null && ask(ctx.doc, ctx.pos)?.can === true;
    },
    run(doc, pos) {
      if (op === "split" && action === "splitItem") {
        const local = localListSplit(doc, pos);
        if (local) return local;
      }
      if (op === "indent" && action === "indentItem") {
        const local = localListIndent(doc, pos);
        if (local) return local;
      }
      if (op === "outdent" && action === "outdentItem") {
        const local = localListOutdent(doc, pos);
        if (local) return local;
      }
      return ask(doc, pos)?.edit ?? null;
    },
    async resolve(doc, pos) {
      if (op === "split" && action === "splitItem") {
        const local = localListSplit(doc, pos);
        if (local) return local;
      }
      if (op === "indent" && action === "indentItem") {
        const local = localListIndent(doc, pos);
        if (local) return local;
      }
      if (op === "outdent" && action === "outdentItem") {
        const local = localListOutdent(doc, pos);
        if (local) return local;
      }
      const answer = await rememberedNow<Asked>(shelfKey(doc, pos), doc, () => fetch(doc, pos));
      return answer?.edit ?? null;
    },
  };
}

const LIST_ACTIONS: StructureAction[] = [
  {
    id: "list.addItem",
    why: "why.notIn.list",
    primary: true,
    structure: "list",
    group: "items",
    glyph: "＋",
    label: "listAddItem",
    ...onList("add", "addItem"),
  },
  {
    id: "list.splitItem",
    why: "why.inNestedBody",
    primary: true,
    structure: "list",
    group: "items",
    glyph: "⤶",
    label: "listSplitItem",
    // Not `addItem`, which is always offered inside a list: splitting declines
    // inside a nested body of an item, where Enter is the editor's line break
    // and this is not a list operation at all. The reason says which case it is,
    // because "the caret is not inside a list" would be false there.
    ...onList("split", "splitItem"),
  },
  {
    id: "list.breakInItem",
    why: "why.notOnItem",
    structure: "list",
    group: "items",
    glyph: "↵",
    label: "listBreakInItem",
    // The one the writer asked for by name: a newline *inside* a bullet — and
    // only inside one. `\` is content markup, so in the list's argument list it
    // is a syntax error rather than a line break.
    ...onList("break", "breakInItem"),
  },
  {
    id: "list.paraInItem",
    why: "why.notOnItem",
    structure: "list",
    group: "items",
    glyph: "¶",
    label: "listParaInItem",
    // The third thing Enter can mean in a list, and the one that had no key:
    // a second *paragraph* under one number, which is what a se'if with two
    // paragraphs needs. Enter makes the next item and Shift+Enter makes a line
    // in this one; neither of those is this.
    ...onList("para", "paraInItem"),
  },
  {
    id: "list.deleteItem",
    why: "why.notOnItem",
    structure: "list",
    group: "items",
    glyph: "✕",
    label: "listDeleteItem",
    ...onList("delete", "deleteItem"),
  },
  {
    id: "list.indent",
    why: "why.firstItemNoNest",
    primary: true,
    structure: "list",
    group: "level",
    glyph: "⇥",
    label: "listIndentItem",
    ...onList("indent", "indentItem"),
  },
  {
    id: "list.outdent",
    why: "why.notNestedList",
    structure: "list",
    group: "level",
    glyph: "⇤",
    label: "listOutdentItem",
    ...onList("outdent", "outdentItem"),
  },
  {
    id: "list.moveUp",
    why: "why.noItemAbove",
    structure: "list",
    group: "order",
    glyph: "▲",
    label: "listMoveUp",
    ...onList("move", "moveUp", () => ({ by: -1 })),
  },
  {
    id: "list.moveDown",
    why: "why.noItemBelow",
    structure: "list",
    group: "order",
    glyph: "▼",
    label: "listMoveDown",
    ...onList("move", "moveDown", () => ({ by: 1 })),
  },
  {
    id: "list.bullets",
    why: "why.alreadyThisKind",
    structure: "list",
    group: "kind",
    glyph: "•",
    label: "listAsBullets",
    ...onList("set-kind", "setKind", () => ({ kind: "bullets" })),
  },
  {
    id: "list.numbered",
    why: "why.alreadyThisKind",
    structure: "list",
    group: "kind",
    glyph: "1.",
    label: "listAsNumbered",
    ...onList("set-kind", "setKind", () => ({ kind: "numbered" })),
  },
  {
    id: "list.hebrew",
    why: "why.alreadyThisKind",
    structure: "list",
    group: "kind",
    glyph: "א.",
    label: "listAsHebrew",
    ...onList("set-kind", "setKind", () => ({ kind: "hebrew" })),
  },
];

// ---------------------------------------------------------------- tables

/**
 * A table operation that is one `tableedit` operation (#444).
 *
 * `can` is the engine's own predicate for this cell, and the edit is its answer
 * for the same cell. The engine's table edits return the document and no caret,
 * so where the caret goes is its second answer — `tableedit caret-in`, asked
 * against the text the edit produced: the sentences "the caret's distance from
 * the end of its cell" is the distance the rebuilt cell still has, and "the row
 * the writer was in" is `moves` below. Nothing here clamps an offset: that is how
 * a caret came to sit inside a command name and turn a table back into prose.
 *
 * Both are shelf reads, like the list operations: the registry is asked
 * eighteen times per caret move, and a key handler has to answer now.
 */
function onTable(
  action: string,
  op: string,
  /**
   * The arguments the operation takes beside the caret: which row, which column,
   * how far. `row` and `col` are the caret's own cell unless this overrides them.
   */
  args: (cell: Cell, t: TableInfoAnswer) => Args = () => ({}),
  /**
   * Where the writer's own cell ended up, when the operation moved it.
   *
   * Defaults to "where it was", which is the answer for most of these: adding a
   * row below, merging, splitting, toggling the header and every width control
   * leave the caret's cell exactly where it was in the grid. The six that do
   * move it say so, and the engine's `caret-in` does the rest.
   */
  moves: (cell: Cell) => Cell = (cell) => cell,
): Pick<StructureAction, "enabled" | "run" | "resolve"> {
  const packed = (cell: Cell, t: TableInfoAnswer) => ({ row: cell.row, col: cell.col, ...args(cell, t) });
  const key = (cell: Cell, t: TableInfoAnswer) => JSON.stringify(packed(cell, t));
  // One key for the enablement question and the edit — see `Asked`.
  // `fromEnd` is part of the key: it is what the engine's `caret-in` is asked,
  // and two carets in the same cell at different distances ask different things.
  const fetch = async (
    doc: string,
    pos: number,
    t: TableInfoAnswer,
    cell: Cell,
    fromEnd: number,
  ): Promise<Asked> => {
    const can = await tableEdit(doc, "can", { pos, action, ...packed(cell, t) }).catch(() => null);
    const edited = await tableEdit(doc, op, { pos, ...packed(cell, t) }).catch(() => null);
    const text = edited?.edit?.text;
    const yes = can?.enabled === true;
    if (typeof text !== "string") return { can: yes, edit: null };
    const where = moves(cell);
    const put = await tableEdit(text, "caret-in", {
      pos: t.from,
      row: where.row,
      col: where.col,
      fromEnd,
    }).catch(() => null);
    const edit = typeof put?.caret === "number" ? { text, caret: put.caret } : null;
    return { can: yes, edit };
  };
  const shelfKey = (pos: number, t: TableInfoAnswer, cell: Cell, fromEnd: number) =>
    `tableedit:${action}:${pos}:${key(cell, t)}:${fromEnd}`;
  const ask = (doc: string, pos: number, t: TableInfoAnswer, cell: Cell, fromEnd: number): Asked | null =>
    remembered<Asked>(shelfKey(pos, t, cell, fromEnd), doc, () => fetch(doc, pos, t, cell, fromEnd));
  const params = (pos: number, at: TableEditAnswer | null) => {
    const t = at?.table ?? null;
    if (!t) return null;
    const cell = { row: at?.row ?? 0, col: at?.col ?? 0 };
    const index = at?.cellIndex ?? null;
    // Distance from the end of the cell, not from its start: the closing
    // bracket is the fixed point a rebuilt cell keeps.
    const fromEnd = index === null ? 1 : Math.max(0, t.cells[index].to - pos);
    return { t, cell, fromEnd };
  };
  return {
    enabled(ctx) {
      const t = ctx.table();
      if (!t) return false;
      const cell = ctx.cursor();
      return ask(ctx.doc, ctx.pos, t, cell, 1)?.can === true;
    },
    run(doc, pos) {
      const ctx = contextAt(doc, pos);
      const t = ctx.table();
      if (!t) return null;
      const cell = ctx.cursor();
      const index = contextAnswer(doc, pos)?.cellIndex ?? null;
      // Distance from the end of the cell, not from its start: the closing
      // bracket is the fixed point a rebuilt cell keeps.
      const fromEnd = index === null ? 1 : Math.max(0, t.cells[index].to - pos);
      return ask(doc, pos, t, cell, fromEnd)?.edit ?? null;
    },
    async resolve(doc, pos) {
      const at = await rememberedNow<TableEditAnswer>(`tableedit:at:${pos}`, doc, () =>
        tableEdit(doc, "at", { pos }),
      ).catch(() => null);
      const p = params(pos, at);
      if (!p) return null;
      const answer = await rememberedNow<Asked>(
        shelfKey(pos, p.t, p.cell, p.fromEnd),
        doc,
        () => fetch(doc, pos, p.t, p.cell, p.fromEnd),
      ).catch(() => null);
      return answer?.edit ?? null;
    },
  };
}

/** The `tableedit at` answer, on the shelf under one key. */
function tableAtAnswer(doc: string, pos: number): TableEditAnswer | null {
  return remembered<TableEditAnswer>(`tableedit:at:${pos}`, doc, () => tableEdit(doc, "at", { pos }));
}

/** The `tableedit at` answer a context was built from — for the cell index. */
function contextAnswer(doc: string, pos: number): TableEditAnswer | null {
  return tableAtAnswer(doc, pos);
}

/**
 * A table operation that only moves the caret: `step-cell` and `step-grid`.
 *
 * The text is the document itself and the caret is the engine's `caret`
 * answer, which is why these are marked `moves` rather than excused.
 */
/**
 * Move to the next/previous cell without an engine round trip, for Tab.
 *
 * A writer types in a cell, presses Tab and is already typing in the next cell
 * before a round trip could answer. The cells are in the scan already, so the
 * caret can move now; leaving it to the registry put the second cell's word
 * into the first.
 */
function localCellStep(doc: string, pos: number, dir: number): Edit | null {
  const nodes = stackAt(scan(doc), pos);
  let table: (typeof nodes)[number] | null = null;
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (nodes[i].role === "table") {
      table = nodes[i];
      break;
    }
  }
  if (!table) return null;
  const cells = table.children.filter((c) => c.role === "cell" && c.bodies[0]);
  const idx = cells.findIndex((c) => {
    const b = c.bodies[0];
    return (b.from <= pos && pos <= b.to) || (c.from <= pos && pos <= c.to);
  });
  if (idx < 0) return null;
  const next = cells[idx + dir];
  if (!next) return null;
  return { text: doc, caret: next.bodies[0].from };
}

function tableCaret(
  action: string,
  op: string,
  args: () => Args,
): Pick<StructureAction, "enabled" | "run" | "resolve"> {
  const shelfKey = (pos: number) => `tableedit:${action}:${JSON.stringify(args())}:${pos}`;
  const fetch = async (doc: string, pos: number): Promise<Asked> => {
    const can = await tableEdit(doc, "can", { pos, action, ...args() }).catch(() => null);
    const step = await tableEdit(doc, op, { pos, ...args() }).catch(() => null);
    return {
      can: can?.enabled === true,
      edit: typeof step?.caret === "number" ? { text: doc, caret: step.caret } : null,
    };
  };
  const ask = (doc: string, pos: number): Asked | null =>
    remembered<Asked>(shelfKey(pos), doc, () => fetch(doc, pos));
  return {
    enabled(ctx) {
      if (!ctx.table()) return false;
      return ask(ctx.doc, ctx.pos)?.can === true;
    },
    run(doc, pos) {
      const a = args();
      const by = typeof a.by === "number" ? a.by : 0;
      // Only the written-order cell walk (Tab and Shift+Tab) answers from the
      // scan. A horizontal grid step needs the table's geometry to stop at the
      // edge of its row; walking the cells linearly wrapped into the next row.
      if (by === 1 || by === -1) {
        const local = localCellStep(doc, pos, by);
        if (local) return local;
      }
      if (!contextAt(doc, pos).table()) return null;
      return ask(doc, pos)?.edit ?? null;
    },
    async resolve(doc, pos) {
      const a = args();
      const by = typeof a.by === "number" ? a.by : 0;
      if (by === 1 || by === -1) {
        const local = localCellStep(doc, pos, by);
        if (local) return local;
      }
      const answer = await rememberedNow<Asked>(shelfKey(pos), doc, () => fetch(doc, pos)).catch(
        () => null,
      );
      return answer?.edit ?? null;
    },
  };
}

/**
 * One notch wider or narrower, in `fr` units.
 *
 * `fr` rather than centimetres because a table should still fit the page after
 * the margins change: a column pinned at 6cm on A4 is a column that overflows
 * the moment the document is printed on Letter. A column with no declared track
 * starts from 1fr, which is what `auto` looks like once its neighbours are
 * sized.
 */
function stepWidth(t: TableInfoAnswer, col: number, by: 1 | -1): string {
  const current = t.widths?.[col] ?? "auto";
  const m = /^([\d.]+)fr$/.exec(current);
  const n = m ? parseFloat(m[1]) : 1;
  // Never below a quarter: a zero-width column cannot be clicked back open.
  return `${Math.max(0.25, Math.round((n + by * 0.5) * 100) / 100)}fr`;
}

const TABLE_ACTIONS: StructureAction[] = [
  {
    id: "table.rowAbove",
    why: "why.notIn.table",
    structure: "table",
    group: "rows",
    glyph: "↑＋",
    label: "insertRowAbove",
    // The new row goes in above, so the writer's row is one further down.
    ...onTable("insertRow", "insert-row", ({ row }) => ({ index: row - 1 }), (c) => ({ ...c, row: c.row + 1 })),
  },
  {
    id: "table.rowBelow",
    why: "why.notIn.table",
    primary: true,
    structure: "table",
    group: "rows",
    glyph: "↓＋",
    label: "insertRowBelow",
    ...onTable("insertRow", "insert-row", ({ row }) => ({ index: row })),
  },
  {
    id: "table.rowUp",
    why: "why.topRow",
    structure: "table",
    group: "rows",
    glyph: "▲",
    label: "moveRowUp",
    // The caret follows the row it moved, which is the point of pressing it.
    ...onTable("moveRow", "move-row", ({ row }) => ({ row, by: -1 }), (c) => ({ ...c, row: c.row - 1 })),
  },
  {
    id: "table.rowDown",
    why: "why.bottomRow",
    structure: "table",
    group: "rows",
    glyph: "▼",
    label: "moveRowDown",
    ...onTable("moveRow", "move-row", ({ row }) => ({ row, by: 1 }), (c) => ({ ...c, row: c.row + 1 })),
  },
  {
    id: "table.rowDelete",
    why: "why.lastRowLeft",
    structure: "table",
    group: "rows",
    glyph: "⊖",
    label: "deleteRow",
    ...onTable("deleteRow", "delete-row"),
  },
  {
    id: "table.colBefore",
    why: "why.notIn.table",
    structure: "table",
    group: "cols",
    glyph: "＋←",
    label: "insertColBefore",
    // As with a row above: the new column pushes the writer's one along.
    ...onTable("insertColumn", "insert-column", ({ col }) => ({ index: col - 1 }), (c) => ({ ...c, col: c.col + 1 })),
  },
  {
    id: "table.colAfter",
    why: "why.notIn.table",
    primary: true,
    structure: "table",
    group: "cols",
    glyph: "→＋",
    label: "insertColAfter",
    ...onTable("insertColumn", "insert-column", ({ col }) => ({ index: col })),
  },
  {
    id: "table.colStart",
    why: "why.columnCannotMove",
    structure: "table",
    group: "cols",
    glyph: "◀",
    label: "moveColStart",
    ...onTable("moveColumn", "move-column", ({ col }) => ({ col, by: -1 }), (c) => ({ ...c, col: c.col - 1 })),
  },
  {
    id: "table.colEnd",
    why: "why.columnCannotMove",
    structure: "table",
    group: "cols",
    glyph: "▶",
    label: "moveColEnd",
    ...onTable("moveColumn", "move-column", ({ col }) => ({ col, by: 1 }), (c) => ({ ...c, col: c.col + 1 })),
  },
  {
    id: "table.colDelete",
    why: "why.lastColumnLeft",
    structure: "table",
    group: "cols",
    glyph: "⊗",
    label: "deleteCol",
    ...onTable("deleteColumn", "delete-column"),
  },
  // Moving through the table, which is the thing a writer does most and the one
  // thing a table had no key for: `tableedit step-cell`.
  {
    id: "table.nextCell",
    why: "why.lastCell",
    primary: true,
    structure: "table",
    group: "cells",
    glyph: "⇥",
    label: "nextCell",
    moves: true,
    ...tableCaret("stepCell", "step-cell", () => ({ by: 1 })),
  },
  {
    id: "table.prevCell",
    why: "why.firstCell",
    structure: "table",
    group: "cells",
    glyph: "⇤",
    label: "prevCell",
    moves: true,
    ...tableCaret("stepCell", "step-cell", () => ({ by: -1 })),
  },
  // Through the **grid**, which is a different question from through the cells.
  //
  // `Tab` walks the cells in the order they are written, which is the order a
  // table is filled in. It is not the order one is read: a writer checking the
  // third column of every row is moving down a column, and following the
  // sequence to get there costs a keystroke per column. Reported as *"table row
  // and column navigation"*, and it was the one thing the table's twenty
  // operations could not do.
  //
  // **Startward and endward, not left and right.** Which arrow means "the next
  // column" depends on the direction the sefer is set in — in a Hebrew table
  // column 0 is the rightmost — and this registry has no business holding an
  // opinion about that. The shell binds the arrows, because the shell is what
  // knows the document's direction; see `structureKeymap`.
  {
    id: "table.cellUp",
    why: "why.topRow",
    structure: "table",
    group: "cells",
    glyph: "↑",
    label: "cellUp",
    moves: true,
    ...tableCaret("stepGrid", "step-grid", () => ({ drow: -1, dcol: 0 })),
  },
  {
    id: "table.cellDown",
    why: "why.bottomRow",
    structure: "table",
    group: "cells",
    glyph: "↓",
    label: "cellDown",
    moves: true,
    ...tableCaret("stepGrid", "step-grid", () => ({ drow: 1, dcol: 0 })),
  },
  {
    id: "table.cellStartward",
    why: "why.firstCol",
    structure: "table",
    group: "cells",
    glyph: "⇤",
    label: "cellStartward",
    moves: true,
    ...tableCaret("stepGrid", "step-grid", () => ({ drow: 0, dcol: -1 })),
  },
  {
    id: "table.cellEndward",
    why: "why.lastCol",
    structure: "table",
    group: "cells",
    glyph: "⇥",
    label: "cellEndward",
    moves: true,
    ...tableCaret("stepGrid", "step-grid", () => ({ drow: 0, dcol: 1 })),
  },
  {
    id: "table.mergeRight",
    why: "why.noCellRight",
    structure: "table",
    group: "cells",
    glyph: "⇥⇤",
    label: "mergeRight",
    ...onTable("mergeRight", "merge"),
  },
  {
    id: "table.splitCell",
    why: "why.notMerged",
    structure: "table",
    group: "cells",
    glyph: "⇤⇥",
    label: "splitCell",
    ...onTable("splitCell", "split"),
  },
  {
    id: "table.widerColumn",
    why: "why.widthUnchanged",
    structure: "table",
    group: "width",
    glyph: "↔＋",
    label: "widerColumn",
    ...onTable(
      "setColumnWidth",
      "set-width",
      ({ col }, t) => ({ col, width: stepWidth(t, col, 1) }),
    ),
  },
  {
    id: "table.narrowerColumn",
    why: "why.widthUnchanged",
    structure: "table",
    group: "width",
    glyph: "↔－",
    label: "narrowerColumn",
    // Greyed at the floor rather than clamping silently: a quarter-width column
    // pressed narrower again would look like the button had stopped working.
    ...onTable(
      "setColumnWidth",
      "set-width",
      ({ col }, t) => ({ col, width: stepWidth(t, col, -1) }),
    ),
  },
  {
    id: "table.equalColumns",
    why: "why.alreadyEqual",
    structure: "table",
    group: "width",
    glyph: "≡",
    label: "equalColumns",
    ...onTable("equalColumns", "equal-columns"),
  },
  {
    id: "table.autoColumns",
    why: "why.alreadyAuto",
    structure: "table",
    group: "width",
    glyph: "⤢",
    label: "autoColumns",
    ...onTable("autoColumns", "auto-columns"),
  },
  {
    id: "table.headerRow",
    why: "why.headerRowNoChange",
    primary: true,
    structure: "table",
    group: "whole",
    glyph: "H",
    label: "toggleHeaderRow",
    ...onTable("toggleHeaderRow", "toggle-header"),
  },
  {
    id: "table.delete",
    why: "why.notIn.table",
    structure: "table",
    group: "whole",
    glyph: "🗑",
    label: "deleteTable",
    ...onTable("deleteTable", "delete"),
  },
];

// ---------------------------------------------------------------- headings

/**
 * Wrap a heading operation.
 *
 * The caret does not have to be *on* the heading: standing in the body text and
 * saying "move this section up" is the ordinary case, and refusing there would
 * make the operation useless exactly when it is wanted.
 */
/**
 * A heading operation that is one `headingedit` operation (#444).
 *
 * `where` says which heading the operation is about: the section the caret is
 * *inside* (promote, demote, move, delete — standing in the body text and
 * saying "move this section" is the ordinary case), or the heading the caret is
 * *on* (the level buttons and the contents mark, which act on the line in hand
 * and nowhere else).
 */
function onHeading(
  action: string,
  op: HeadingEditOp,
  where: "section" | "here" = "section",
  args: () => Args = () => ({}),
): Pick<StructureAction, "enabled" | "run" | "resolve"> {
  const posOf = (ctx: StructureContext): number | null => {
    // `make` is the one action on "here" that must reach a line which is not a
    // heading yet: the paragraph style control turns a prose line into a
    // heading, and requiring `headingHere()` first made every level button a
    // no-op on the line the writer was standing on.
    if (where === "here") return op === "make" || ctx.headingHere() ? ctx.pos : null;
    return ctx.section() ? ctx.pos : null;
  };
  const ask = (doc: string, pos: number) => {
    const ctx = contextAt(doc, pos);
    const at = posOf(ctx);
    if (at === null) return null;
    return heads.asked(doc, at, action, op, args(), at);
  };
  return {
    enabled(ctx) {
      const at = posOf(ctx);
      if (at === null) return false;
      return heads.asked(ctx.doc, at, action, op, args(), at)?.can === true;
    },
    run(doc, pos) {
      return ask(doc, pos)?.edit ?? null;
    },
    async resolve(doc, pos) {
      // Asked at the caret, not at the section read off the memoised context:
      // the engine's own `promote`, `demote`, `move` and `delete` find the
      // section above the caret, and `make`/`toggle-in-contents` find the
      // heading on it. Reading `contextAt` here answered from a heading list
      // that had not landed yet on a fresh document, so the first key press
      // was claimed and then dropped.
      return heads.editNow(doc, pos, op, args());
    },
  };
}

const HEADING_ACTIONS: StructureAction[] = [
  {
    id: "heading.promote",
    why: "why.headingTopLevel",
    primary: true,
    structure: "heading",
    group: "level",
    glyph: "⇤",
    label: "headingPromote",
    ...onHeading("promote", "promote"),
  },
  {
    id: "heading.demote",
    why: "why.headingDeepest",
    primary: true,
    structure: "heading",
    group: "level",
    glyph: "⇥",
    label: "headingDemote",
    ...onHeading("demote", "demote"),
  },
  ...Array.from({ length: heads.MAX_LEVEL }, (_, i) => ({
    // All nine, because the engine has always had all nine and the toolbar
    // showed three. Generated rather than listed: a level that exists in the
    // model should not also need a hand-written entry here to be reachable.
    id: `heading.level${i + 1}`,
    why: "why.lineNotHeadable",
    structure: "heading" as const,
    group: "levels",
    glyph: `${i + 1}`,
    label: `headingLevel${i + 1}`,
    // Not the section: this one applies to the line in hand, exactly as a style
    // button does in a word processor. Wrapped in the section it would restyle
    // the heading *above* the caret while the writer looked at their paragraph.
    ...onHeading("make", "make", "here", () => ({ level: i + 1 })),
  })),
  {
    id: "heading.moveUp",
    why: "why.noSectionToSwap",
    structure: "heading",
    group: "order",
    glyph: "▲",
    label: "headingMoveUp",
    ...onHeading("move", "move", "section", () => ({ by: -1 })),
  },
  {
    id: "heading.moveDown",
    why: "why.noSectionToSwap",
    structure: "heading",
    group: "order",
    glyph: "▼",
    label: "headingMoveDown",
    ...onHeading("move", "move", "section", () => ({ by: 1 })),
  },
  {
    id: "heading.delete",
    why: "why.notIn.heading",
    structure: "heading",
    group: "whole",
    glyph: "🗑",
    label: "headingDelete",
    ...onHeading("delete", "delete"),
  },
  {
    // *"Choose exactly what enters the table of contents, including excluding
    // individual headings."* This is the "individual headings" half, and it is a
    // heading operation in the way `heading.contents` never was: it acts on the
    // heading the caret is on and changes nothing else about it.
    //
    // The heading in hand rather than the section, for the same reason the level
    // buttons use it: the section the caret is *inside* would have marked the
    // heading above — silently, and three lines away from where the writer was
    // looking.
    id: "heading.inContents",
    why: "why.notOnHeading",
    structure: "heading",
    group: "whole",
    glyph: "☰",
    label: "headingInContents",
    ...onHeading("toggle-in-contents", "toggle-in-contents", "here"),
  },
  // `heading.contents` was here, and a table of contents is not a heading
  // operation. It was wrapped in `onHeading`, which means it required the caret
  // to be *inside a section* — so in a document with headings, standing at the
  // top of the file where a table of contents actually goes, the only door to it
  // was greyed out and said "you are not in a heading". That is the receipt.
  //
  // It also made two implementations of one thing: this one, and the `toc`
  // action on `Ctrl+Shift+O` which spliced `#תוכן()` in at the caret wherever
  // that happened to be, mid-sentence included. `toc` now runs
  // `headings.addContents` — the good half — and it is offered from Insert,
  // where a thing that puts something new on the page belongs. See `menus.ts`.
];

// ---------------------------------------------------------------- notes
//
// A note body is a structure in the strictest sense the registry serves: the
// ribbon greys operations the caret cannot reach, and until the note was one of
// them its only operation — the paragraph break — was hand-bound in `main.ts`,
// invisible to the palette, the settings drawer, the help list and the keymap
// gate that certifies which actions may share a key.

/**
 * The engine's `noteflow` operation as a registry entry.
 *
 * The registry's two questions are synchronous — `enabled(ctx)` colours a
 * control on every caret move, and `run` is called from a key handler — and the
 * service is asked asynchronously. `edits.remembered` answers with the engine's
 * last answer for this text and caret and asks once when it has none, so a
 * control is grey for the frame before the answer lands and is never wrong; a
 * key pressed before it lands does nothing rather than guess.
 */
function onNoteParabreak(): Pick<StructureAction, "enabled" | "run" | "resolve"> {
  // Inside a note body (and not in a list in it) the paragraph break is a
  // blank line at the caret. Writing it now rather than after the engine's
  // answer is what keeps the writer's next key — the list they start, the
  // first words of the next paragraph — in the paragraph they just made.
  const local = (doc: string, pos: number): Edit | null =>
    likelyStructure(doc, pos, "note")
      ? { text: doc.slice(0, pos) + "\n\n" + doc.slice(pos), caret: pos + 2 }
      : null;
  const ask = (doc: string, pos: number) =>
    remembered<NoteFlowAnswer>(`para-in-note:${pos}`, doc, () =>
      noteFlow(doc, "para-in-note", { pos }),
    );
  const editOf = (answer: NoteFlowAnswer | null) =>
    !answer || answer.enabled !== true || !answer.edit
      ? null
      : { text: answer.edit.text, caret: answer.edit.caret };
  return {
    enabled(ctx) {
      return local(ctx.doc, ctx.pos) !== null || ask(ctx.doc, ctx.pos)?.enabled === true;
    },
    run(doc, pos) {
      const here = local(doc, pos);
      if (here) return here;
      return editOf(ask(doc, pos));
    },
    async resolve(doc, pos) {
      const here = local(doc, pos);
      if (here) return here;
      const answer = await rememberedNow<NoteFlowAnswer>(`para-in-note:${pos}`, doc, () =>
        noteFlow(doc, "para-in-note", { pos }),
      );
      return editOf(answer);
    },
  };
}

const NOTE_ACTIONS: StructureAction[] = [
  {
    id: "note.paraInNote",
    why: "why.notOnNoteBody",
    structure: "note",
    group: "notes",
    glyph: "¶",
    label: "noteParaInNote",
    ...onNoteParabreak(),
  },
];

export const STRUCTURE_ACTIONS: StructureAction[] = [
  ...LIST_ACTIONS,
  ...TABLE_ACTIONS,
  ...HEADING_ACTIONS,
  ...NOTE_ACTIONS,
];

/** Look one up by id — what a key binding, a macro step or a hydra holds. */
export function actionById(id: string): StructureAction | undefined {
  return STRUCTURE_ACTIONS.find((a) => a.id === id);
}

/**
 * Which structure the caret is in — the engine's `structure` service (#444).
 *
 * Innermost wins: a list inside a table cell is a list, a note inside one of
 * those is a note, and a heading is the last answer because every position
 * after the first heading is inside *some* section. Which of them wins was a
 * rule of the view until #444; it is asked now, and read off the shelf because
 * the ribbon asks it on every caret move.
 */
export function structureAt(doc: string, pos: number): Structure | null {
  return asStructure(structureAnswer(doc, pos, "at")?.structure);
}

/**
 * Is the engine's `structure at` answer for this caret still on its way?
 *
 * `structureAt` answers null both for "in prose" and for "not asked yet", and
 * a surface that redraws on `onEditAnswer` needs to tell them apart: drawing a
 * pending question as prose closed the context strip and then reopened it a
 * frame later, a visible blink every time the caret moved into a structure.
 * The shelf records which question is out, so the reader can wait for the
 * answer the same way `onEditAnswer` will tell it.
 */
export function structurePending(doc: string, pos: number): boolean {
  return shelfState(`structure:at:${pos}`, doc) === "pending";
}

/**
 * Is `pos` inside `structure` according to the scanner already in hand?
 *
 * This is the local half of the question, for a key handler that must decide
 * *now* whether Enter belongs to a list or to a line break. It reads the same
 * scan the editor draws from, so a list the writer has just typed is a list
 * here before the engine has answered; `structureAt` stays the authority for
 * what the engine offers once its answer lands.
 */
export function structureNow(doc: string, pos: number): Structure | null {
  const sc = scan(doc);
  const stack = stackAt(sc, pos);
  // Innermost wins, read off the nesting order the scan already has: a note
  // inside a list item is a note, and a list inside a note body is a list.
  // Taking the note whenever one appears anywhere in the stack made Enter
  // inside a list in a note into a newline in the note and refused the list's
  // own operations there.
  for (let i = stack.length - 1; i >= 0; i--) {
    const n = stack[i];
    if (n.hash && opensNoteBody(canonicalName(n.name))) {
      if (inBody(sc, n, pos)) return "note";
      continue;
    }
    if (n.role === "list" || n.role === "table" || n.role === "heading") {
      // `n.to` is one past the closing bracket: a caret just after the list is
      // outside it. Treating that boundary as inside claimed Enter at the end
      // of a list and swallowed the new paragraph the writer was starting.
      if (pos < n.to) return n.role;
      continue;
    }
  }
  return null;
}

export function likelyStructure(doc: string, pos: number, structure: Structure): boolean {
  return structureNow(doc, pos) === structure;
}

function asStructure(name: string | null | undefined): Structure | null {
  return name === "list" || name === "table" || name === "heading" || name === "note" ? name : null;
}

/** The engine's `structure` answer, kept for the question it was asked. */
function structureAnswer(doc: string, pos: number, op: "at" | "near"): StructureAnswer | null {
  return remembered<StructureAnswer>(`structure:${op}:${pos}`, doc, () => structure(doc, pos, op));
}

/**
 * The nearest position that is inside a structure — the caret's own, or one
 * just inside the thing it has just stepped out of.
 *
 * Finish typing a list and the caret rests after the closing `)`, where
 * `structureAt` correctly answers "nowhere" and the ribbon empties. Correct by
 * the model, and wrong for the writer: Word keeps the table and list tools up
 * while you are anywhere near the thing, and a ribbon that vanishes on the
 * character *after* the one you were just editing reads as a bug.
 *
 * So a caret sitting on trailing whitespace after a closer looks one character
 * further in. The **position** is returned rather than only the structure,
 * because a sticky ribbon whose buttons then do nothing would be worse than no
 * ribbon: every surface acts at this position too.
 */
export function structureNear(doc: string, pos: number): { structure: Structure; pos: number } | null {
  const answer = structureAnswer(doc, pos, "near");
  const structure = asStructure(answer?.structure);
  if (!structure) return null;
  return { structure, pos: answer?.at ?? pos };
}

/**
 * The operations offered here, each marked with whether it can act.
 *
 * One context for all of them — see the note at the top of this file about what
 * this used to cost.
 */
export function availableAt(
  doc: string,
  pos: number,
): { action: StructureAction; enabled: boolean }[] {
  const ctx = contextAt(doc, pos);
  const structure = structureAt(doc, pos);
  if (!structure) return [];
  return STRUCTURE_ACTIONS.filter((a) => a.structure === structure).map((action) => ({
    action,
    enabled: action.enabled(ctx),
  }));
}

/** A short description of where the caret is, for the ribbon's label. */
export function whereAmI(
  doc: string,
  pos: number,
): { structure: Structure; row: number; rows: number; col: number; cols: number } | null {
  const answer = structureAnswer(doc, pos, "at");
  const structure = asStructure(answer?.structure);
  const where = answer?.where;
  if (!structure || !where) return null;
  return { structure, row: where.row, rows: where.rows, col: where.col, cols: where.cols };
}
