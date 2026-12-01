// A pane locked to one section, while its neighbour shows the whole sefer.
//
// # What was asked, and what it means here
//
// From the open questions in the marked-up inventory: *"whether narrowing — one
// pane restricted to a single siman while another shows the whole sefer — is
// wanted now"*. It is. What follows is the whole of the model, because the
// obvious reading of "restricted" is the wrong one and the difference matters.
//
// Narrowing is a property of a **pane**, never of the document. The document is
// unchanged, every pane onto it still holds all of it, and — the part that
// decides the design — **the compile is unchanged**. A narrowed pane is a window
// with a smaller opening; it is not a smaller document. Compiling only the
// section would give a preview whose page numbers, note numbers and running
// heads all belong to a sefer nobody has, which is a lie told in the one place
// this application cannot afford one.
//
// The reference is Emacs, and the fidelity is exact in the half that matters:
// the inaccessible portion cannot be seen and **cannot be edited**. That second
// half is not decoration. A pane a writer has deliberately restricted to siman 3
// must not be able to eat siman 40 because a `Ctrl+A` reached further than the
// eye did.
//
// # Where the span lives
//
// In the pane's own `EditorState`, as a field, and not on the `Leaf` in
// `panes.ts`. One reason, and it is decisive: the span has to move when the text
// above it does. A writer narrowed to siman 3 who types a paragraph into siman 1
// — in the other pane, which is the entire point of narrowing — must still be
// narrowed to siman 3 and not to whatever now sits at those offsets. CodeMirror
// maps positions through changes as a matter of course, and every change reaches
// every pane's state (see `mirrorChange`). Keeping the anchor anywhere else means
// writing that mapping again, by hand, and being wrong about it on the day
// somebody pastes.
//
// What is stored is an **anchor**, one position, not a range — and the section is
// re-derived from it on every read. So a section that grows as it is written
// stays narrowed to all of itself, which a stored range could not do.
//
// # What is here and what is in `main.ts`
//
// Everything except the wiring: the span, the anchor's mapping, the decorations
// that hide the rest, the refusal that keeps edits inside, and the question
// "does this change fall outside?" — which `main.ts` asks *before* forwarding a
// mirror's edit to the primary, because by the time a change has been recorded
// on the primary it is too late to refuse it in the pane it came from.

import { EditorState, StateEffect, StateField, type ChangeSet, type Extension, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { headings, sectionAt, sectionEnd, type HeadingInfo } from "./headings";
import type { LineWindow } from "./preview";
import { docTextOf } from "./spans";
import { plainText } from "./plaintext";
import { pinnedNote } from "./subrange";
import { notesIn } from "./notes";
import { notesInScope, sameScope, type Scope } from "./views";
import { t } from "./i18n";

/** The stretch of source a narrowed pane can see, and what to call it. */
export interface Span {
  from: number;
  to: number;
  /**
   * The heading's own start — what gets stored, and not `from`.
   *
   * `from` is snapped back to the start of the line for the block decorations,
   * and in a document where a heading does not begin its line those are two
   * different positions. Storing the snapped one would anchor the pane at a
   * point that resolves to the *previous* section, so narrowing would jump one
   * section up the moment anything moved.
   */
  anchor: number;
  /** The heading's title, for the pane's own strip. */
  title: string;
  /**
   * What the pane is narrowed to: a section (the default), or one note's body.
   *
   * A note's body starts and ends mid-line, so it is hidden with *inline*
   * ranges where a section uses block ones — see `hidden`. A list of notes
   * (`notesSpan`) is several such bodies, in `pieces`.
   */
  kind?: "note" | "notes";
  /**
   * A list of notes: the bodies the pane can see and edit, in document order,
   * each with the header drawn in the gap before it. `from`/`to` are then the
   * first piece's start and the last one's end.
   */
  pieces?: Piece[];
  /**
   * The pinned note is not in the document any more. The pane shows that, and
   * refuses every edit: it never guesses which note was meant.
   */
  gone?: true;
  /** A list of notes the scope takes none of. Shown, and refuses, like `gone`. */
  empty?: true;
  /** An `under: "caret"` list whose leader's caret is in no note. */
  away?: true;
}

/** One note's body in a list of notes, and what to call it above it. */
export interface Piece {
  from: number;
  to: number;
  /** The series and the note's running number in it: `הערה 3`. */
  label: string;
  /** Where the note's marker is: what a linked box scrolls to, and from. */
  marker: number;
}

/**
 * What a pane can be narrowed to: the section a position is in, or the note
 * pinned with an id (`subrange.pinNote`). A note is found by its pin on every
 * read, never by offset, so it survives any edit that keeps its marker — and
 * comes back when an undo restores one that was deleted.
 */
export type NarrowTo = number | { note: string } | { notes: Scope };

/** The note-pin id a pane is narrowed to, if it is narrowed to a note. */
export function narrowedNote(state: EditorState): string | null {
  const at = state.field(narrowAnchor, false);
  return at !== null && at !== undefined && typeof at === "object" && "note" in at ? at.note : null;
}

/** Two narrowings say the same thing. */
export function sameNarrow(a: NarrowTo | null, b: NarrowTo | null): boolean {
  if (a === null || b === null || typeof a === "number" || typeof b === "number") return a === b;
  if ("note" in a || "note" in b) return "note" in a && "note" in b && a.note === b.note;
  return sameScope(a.notes, b.notes);
}

/**
 * The span of every note a scope takes: their bodies, as pieces.
 *
 * A note written inside another note that is also taken is part of its
 * parent's piece, not a piece of its own — it is already on screen, inside the
 * text it belongs to, and drawing it twice would be two editable copies of the
 * same characters. A marker with no body yet has nothing to show. Pieces are in
 * the order their bodies stand in the file, because that is the order
 * decorations must be given in; a deferred note's body is at the end of the
 * file and is shown there.
 */
export function notesSpan(doc: string, scope: Scope, caret: number | null = null): Span {
  const all = notesIn(doc);
  // `under: "caret"` is anchored on the innermost note whose body holds the
  // leader's caret; the memo is keyed on that note, not on the caret, so a
  // caret moving inside one note costs nothing.
  const caretNote = scope.under === "caret" ? innermostAt(all, caret) : null;
  const key = JSON.stringify(scope) + (caretNote ? `@${caretNote.from}` : "");
  if (LIST_MEMO && LIST_MEMO.doc === doc && LIST_MEMO.key === key) return LIST_MEMO.span;
  if (scope.under === "caret" && !caretNote) {
    const span: Span = { from: 0, to: 0, anchor: 0, title: "", kind: "notes", pieces: [], empty: true, away: true };
    LIST_MEMO = { doc, key, span };
    return span;
  }
  const taken = notesInScope(all, scope, { section: (title) => sectionNamed(doc, title), caretNote })
    .filter((n) => n.hasBody)
    .sort((a, b) => a.bodyFrom - b.bodyFrom);
  // The running number of each note in its series, counted over the whole
  // document in reading order — the number a writer would call it by.
  const ordinal = new Map<object, number>();
  const counts = new Map<string, number>();
  for (const n of all) {
    const k = counts.get(n.series) ?? 0;
    counts.set(n.series, k + 1);
    ordinal.set(n, k + 1);
  }
  const pieces: Piece[] = [];
  for (const n of taken) {
    const last = pieces[pieces.length - 1];
    if (last && n.bodyFrom >= last.from && n.bodyTo <= last.to) continue;
    pieces.push({ from: n.bodyFrom, to: n.bodyTo, marker: n.from, label: `${n.series} ${ordinal.get(n) ?? ""}`.trim() });
  }
  const span: Span = pieces.length
    ? { from: pieces[0].from, to: pieces[pieces.length - 1].to, anchor: pieces[0].from, title: "", kind: "notes", pieces }
    : { from: 0, to: 0, anchor: 0, title: "", kind: "notes", pieces, empty: true };
  LIST_MEMO = { doc, key, span };
  return span;
}

/**
 * Does a box of notes show a body that lies inside `[from, to]`?
 *
 * The writer's drawing asks this of every note in the document — a note the
 * box shows is drawn open, the rest as chips — so it is asked as often as
 * there are notes, on every keystroke. Pieces stand in the order of the file
 * and apart from each other (`notesSpan`), so the only one that can lie inside
 * is the first to begin at or after `from`, and that one is found by halving:
 * a walk over the pieces here is every note against every note.
 */
export function showsWithin(span: Span | null, from: number, to: number): boolean {
  if (!span?.kind) return false;
  const pieces = span.pieces;
  if (!pieces) return span.from >= from && span.to <= to;
  let lo = 0;
  let hi = pieces.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pieces[mid].from < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < pieces.length && pieces[lo].to <= to;
}

/**
 * Is any of `[from, to]` on screen in a box narrowed to `span`?
 *
 * A list of notes hides everything between its bodies (`hidden`), and in a
 * sefer that is nearly all of the text. The writer's drawing asks this of
 * each decoration it makes, so that a list holds the ones in and around its
 * bodies and not the body text's as well: CodeMirror walks every replaced
 * range a box holds on every update of it, seen or not. A stretch that only
 * touches a body counts as on screen. Any other box is asked nothing: this
 * says yes.
 */
export function showsAny(span: Span | null, from: number, to: number): boolean {
  const pieces = span?.pieces;
  if (!pieces) return true;
  // In file order and apart, so the ends ascend as the starts do: the first
  // body to end at or after `from` is the only one that can reach the stretch.
  let lo = 0;
  let hi = pieces.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pieces[mid].to < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < pieces.length && pieces[lo].from <= to;
}

/** The innermost note whose body holds `pos`, if any. */
function innermostAt<N extends { bodyFrom: number; bodyTo: number; depth: number; hasBody: boolean }>(
  all: readonly N[],
  pos: number | null,
): N | null {
  if (pos === null) return null;
  let best: N | null = null;
  for (const n of all) if (n.hasBody && pos >= n.bodyFrom && pos <= n.bodyTo && (!best || n.depth > best.depth)) best = n;
  return best;
}

/**
 * One slot, keyed on the text's identity and the scope: the decorations, the
 * atomic ranges and the refusal all ask on the same version of the document.
 */
let LIST_MEMO: { doc: string; key: string; span: Span } | null = null;

/** A section by its title, for a scope's `within`. */
function sectionNamed(doc: string, title: string): { from: number; to: number } | null {
  const all = headings(doc);
  const h = all.find((x) => doc.slice(x.bodyFrom, x.bodyTo).trim() === title);
  return h ? { from: h.from, to: sectionEnd(doc, h, all) } : null;
}

/** The span of the note pinned with `id`, or the "gone" span. */
export function noteSpan(doc: string, id: string): Span {
  const n = pinnedNote(doc, id);
  if (!n) return { from: 0, to: 0, anchor: 0, title: "", kind: "note", gone: true };
  const words = plainText(doc.slice(n.bodyFrom, n.bodyTo)).replace(/\s+/g, " ").trim();
  const title = words.length > 32 ? words.slice(0, 31).trimEnd() + "…" : words;
  return { from: n.bodyFrom, to: n.bodyTo, anchor: n.from, title, kind: "note" };
}

/**
 * The section a position is in, snapped to whole lines.
 *
 * Whole lines because the ranges hidden either side are **block** decorations,
 * and CodeMirror requires those to begin and end at a line boundary — a block
 * range that stops mid-line throws, and it would throw from inside a decoration
 * computation, which is the least legible place in this application for a
 * document to arrive at. A heading call starts its own line in every document
 * anybody has written; the snap is what makes that a fact rather than a hope.
 *
 * `null` when the position is above the first heading. That is a real state — a
 * document that opens with two paragraphs of introduction — and the honest
 * answer is that there is no section here, not that the section is the whole
 * document.
 */
export function spanAt(doc: string, pos: number): Span | null {
  const all = headings(doc);
  const here = sectionAt(doc, pos, all);
  if (!here) return null;
  return spanOf(doc, here, all);
}

function spanOf(doc: string, here: HeadingInfo, all: HeadingInfo[]): Span {
  const end = sectionEnd(doc, here, all);
  return {
    from: lineStart(doc, here.from),
    to: lineEnd(doc, end),
    anchor: here.from,
    title: doc.slice(here.bodyFrom, here.bodyTo).trim(),
  };
}

function lineStart(doc: string, pos: number): number {
  const nl = doc.lastIndexOf("\n", Math.max(0, pos - 1));
  return nl < 0 ? 0 : nl + 1;
}

function lineEnd(doc: string, pos: number): number {
  // A section ends *at* the next heading, which is the start of that heading's
  // line — so the position handed here is already a boundary and walking
  // forward from it would swallow the next section's first line. Back up over
  // the newline that separates them instead.
  if (pos > 0 && doc[pos - 1] === "\n") return pos - 1;
  const nl = doc.indexOf("\n", pos);
  return nl < 0 ? doc.length : nl;
}

/**
 * Does this change reach outside the span?
 *
 * The question `main.ts` asks before letting an edit out of a narrowed pane.
 * Insertions exactly at either edge count as inside: typing at the end of the
 * last line of a section is writing in that section, and a rule that said
 * otherwise would make the last character of every narrowed pane unreachable.
 */
export function reaches(span: Span, from: number, to: number): boolean {
  if (span.gone || span.empty) return true;
  // A list of notes: inside one of them. An edit that spans two notes would
  // reach into the text between them, which the pane does not show.
  if (span.pieces) return !span.pieces.some((p) => from >= p.from && to <= p.to);
  return from < span.from || to > span.to;
}

/** The same question of a whole changeset. */
export function changeReachesOut(span: Span, changes: ChangeSet): boolean {
  let out = false;
  changes.iterChanges((fromA, toA) => {
    if (reaches(span, fromA, toA)) out = true;
  });
  return out;
}

/** Narrow to the section around a position or to a pinned note, or widen with `null`. */
export const setNarrow = StateEffect.define<NarrowTo | null>();

/**
 * The anchor, mapped through every change that reaches this pane.
 *
 * Mapped with an association of `-1` — the anchor is the head of a section, and
 * text inserted exactly at that point belongs to what is above it, not to the
 * section being anchored. Getting that backwards means a paragraph typed at the
 * very top of siman 3 pushes the anchor into siman 4.
 */
export const narrowAnchor = StateField.define<NarrowTo | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setNarrow)) return e.value;
    // A pin or a scope is a name, not a position: nothing to map.
    if (value === null || typeof value === "object") return value;
    return tr.changes.mapPos(value, -1);
  },
});

/** What this pane is narrowed to right now, if anything. */
export function narrowedTo(state: EditorState): Span | null {
  const at = state.field(narrowAnchor, false);
  if (at === null || at === undefined) return null;
  if (typeof at === "object") {
    return "note" in at ? noteSpan(docTextOf(state.doc), at.note) : notesSpan(docTextOf(state.doc), at.notes, state.field(leaderCaret, false) ?? null);
  }
  // `docTextOf` and not `state.doc.toString()`: this runs on every change, and
  // that call allocates the whole sefer as a string each time. The memo is keyed
  // on the `Text` object, which is what makes the scan below free as well.
  return spanAt(docTextOf(state.doc), Math.min(at, state.doc.length));
}

/**
 * The two block ranges that hide everything else.
 *
 * `Decoration.replace` with no widget rather than a widget saying "42 lines
 * hidden": a fold already means *there is more here, click to see it*, and a
 * narrowed pane means *this pane is the section*. Two collapsed things that look
 * alike and behave differently is how the fold, the line comment and the block
 * comment came to be indistinguishable, which is a mistake this repository has
 * already paid for once.
 */
function hidden(state: EditorState): DecorationSet {
  const span = narrowedTo(state);
  if (!span) return Decoration.none;
  const len = state.doc.length;
  if (span.gone || span.empty) {
    // The whole document, behind one sentence. A block widget, so an empty
    // document still has somewhere to say it.
    const gone = { widget: new GoneWidget(span.gone ? "noteBoxGone" : span.away ? "notesBoxNoCaret" : "notesBoxEmpty"), block: true };
    return Decoration.set(len > 0 ? [Decoration.replace(gone).range(0, len)] : [Decoration.widget({ ...gone, side: 1 }).range(0)]);
  }
  if (span.pieces) {
    const out: Range<Decoration>[] = [];
    const pads = state.field(alignPads, false) ?? [];
    let at = 0;
    span.pieces.forEach((p, i) => {
      gap(state, at, p.from, new HeaderWidget(p.label, pads[i] ?? 0), out);
      at = p.to;
    });
    gap(state, at, len, null, out);
    return Decoration.set(out);
  }
  if (span.kind === "note") {
    // Inline ranges: a note's body begins and ends mid-line, where a block
    // range throws. Allowed across line breaks because they come from a
    // state field, not a plugin (the same reason as below).
    const out = [];
    const inline = Decoration.replace({});
    if (span.from > 0) out.push(inline.range(0, span.from));
    if (span.to < len) out.push(inline.range(span.to, len));
    return Decoration.set(out);
  }
  const deco = [];
  const block = Decoration.replace({ block: true });
  // The arithmetic either side is the line-boundary rule and not an off-by-one.
  // `span.from` is a line *start*, so the last hidden position above it is the
  // newline before it — one back. `span.to` is a line *end*, so the first hidden
  // position below is the line start after that newline — one on. Handing
  // CodeMirror a block range that stops mid-line is a throw, and an empty one
  // with no widget is a second throw, which is what both guards are for.
  const above = span.from - 1;
  const below = span.to + 1;
  if (above > 0) deco.push(block.range(0, above));
  if (below < state.doc.length) deco.push(block.range(below, state.doc.length));
  return Decoration.set(deco);
}

/**
 * Hide `[a, b)` in a list of notes, and put the next note's header there.
 *
 * Whole lines inside the gap are hidden with one **block** range, and only the
 * ends of it — the tail of the line the last note ended on, the head of the
 * line the next one starts on — with inline ones. All inline would be simpler
 * and wrong: an inline range across a line break joins the two lines into one
 * visual line, so a list of a thousand notes would be one line a thousand notes
 * long — drawn whole, with no viewport to virtualise and no line height for the
 * scroll link to aim at.
 */
function gap(state: EditorState, a: number, b: number, head: HeaderWidget | null, out: Range<Decoration>[]): void {
  if (b <= a && head === null) return;
  const doc = state.doc;
  const la = doc.lineAt(a);
  const lb = doc.lineAt(b);
  if (la.number === lb.number) {
    if (b > a) out.push(Decoration.replace(head ? { widget: head } : {}).range(a, b));
    else if (head) out.push(Decoration.widget({ widget: head, side: -1 }).range(b));
    return;
  }
  // The line the gap starts on: all of it when the gap starts the line.
  const firstWhole = a === la.from;
  if (!firstWhole && la.to > a) out.push(Decoration.replace({}).range(a, la.to));
  const blockFrom = firstWhole ? la.from : la.to + 1;
  // The line the gap ends on: all of it when the gap is the whole document's tail.
  const lastWhole = head === null && b === lb.to;
  const blockTo = lastWhole ? lb.to : lb.from - 1;
  if (blockTo >= blockFrom) {
    // A block range with no widget may not be empty; the header is the widget
    // when there is one, and an empty line kept on screen is the price of none.
    if (head) out.push(Decoration.replace({ widget: head, block: true }).range(blockFrom, blockTo));
    else if (blockTo > blockFrom || doc.lineAt(blockFrom).length > 0) out.push(Decoration.replace({ block: true }).range(blockFrom, blockTo));
  } else if (head) {
    out.push(Decoration.widget({ widget: head, block: true, side: -1 }).range(lb.from));
  }
  if (!lastWhole && b > lb.from) out.push(Decoration.replace({}).range(lb.from, b));
}

/**
 * Where the header `gap(a, b, …)` draws stands: a position whose line block
 * begins where the header begins. The same three cases as `gap`'s — inline on
 * the body's line, a block over the lines between, a block widget at the
 * body's line — so a measure taken here never includes the header's own pad.
 */
export function headerAt(doc: Text, a: number, b: number): number {
  const la = doc.lineAt(a);
  const lb = doc.lineAt(b);
  if (la.number === lb.number) return b;
  const blockFrom = a === la.from ? la.from : la.to + 1;
  return lb.from - 1 >= blockFrom ? blockFrom : lb.from;
}

/** "This note is gone" (or "no notes here"), re-localised with everything else on screen. */
class GoneWidget extends WidgetType {
  constructor(readonly key: string) {
    super();
  }
  eq(other: GoneWidget): boolean {
    return other.key === this.key;
  }
  toDOM(): HTMLElement {
    const box = document.createElement("div");
    box.className = "note-box-gone";
    box.setAttribute("data-i18n", this.key);
    box.textContent = t(this.key);
    return box;
  }
}

/** A note's header in a list of notes: where one note ends and the next begins. */
class HeaderWidget extends WidgetType {
  /** `pad` is the space above the header that lines it up with its marker. */
  constructor(
    readonly label: string,
    readonly pad: number,
  ) {
    super();
  }
  eq(other: HeaderWidget): boolean {
    return other.label === this.label && other.pad === this.pad;
  }
  toDOM(): HTMLElement {
    const head = document.createElement("div");
    head.className = "notes-box-head";
    this.updateDOM(head);
    return head;
  }
  // Re-padded in place: an aligned list re-pads on every change of the
  // leader's geometry, and a new element each time would flash.
  updateDOM(dom: HTMLElement): boolean {
    dom.textContent = this.label;
    dom.style.paddingTop = this.pad ? `${this.pad}px` : "";
    return true;
  }
}

/**
 * Everything a narrowed source pane needs.
 *
 * The atomic ranges are not a nicety. Without them `Ctrl+Home` puts the caret
 * inside a region the writer cannot see, where the next character they type
 * lands in a part of the sefer they are not looking at — or, with the refusal
 * below, silently does nothing. A hidden range you can still walk into is worse
 * than no hiding at all.
 */
/**
 * The leader's caret, in a list of notes: the note it is in is highlighted.
 *
 * A position, mapped through every change like the section anchor, because the
 * leader's caret moves with the text it is in. Set by the scroll link
 * (`panescroll.followCaretInNotes`), never by this pane's own caret.
 */
export const setLeaderCaret = StateEffect.define<number | null>();

export const leaderCaret = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setLeaderCaret)) return e.value;
    return value === null ? null : tr.changes.mapPos(value, 1);
  },
});

/**
 * The space above each header of an aligned list of notes, in pixels, by
 * piece: what lines each note up with its marker in the box it follows. Set by
 * `panescroll.realignNotes`, which measures both boxes; cleared when the
 * narrowing changes, because the pieces are other pieces then.
 */
export const setAlignPads = StateEffect.define<readonly number[]>();

export const alignPads = StateField.define<readonly number[]>({
  create: () => [],
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setAlignPads)) return e.value;
    for (const e of tr.effects) if (e.is(setNarrow)) return [];
    return value;
  },
});

/** The piece of a list of notes the leader's caret is in, if any. */
export function caretPiece(span: Span | null, pos: number | null): Piece | null {
  if (!span?.pieces || pos === null) return null;
  return span.pieces.find((p) => pos >= p.from && pos <= p.to) ?? null;
}

function highlighted(state: EditorState): DecorationSet {
  const p = caretPiece(narrowedTo(state), state.field(leaderCaret, false) ?? null);
  return p && p.to > p.from ? Decoration.set([Decoration.mark({ class: "notes-box-caret" }).range(p.from, p.to)]) : Decoration.none;
}

export const narrowing: Extension = [
  narrowAnchor,
  leaderCaret,
  alignPads,
  // Its own set, and not part of `hidden`: those ranges are atomic, and a
  // highlighted note must stay editable.
  EditorView.decorations.compute([narrowAnchor, leaderCaret, "doc"], highlighted),
  // Computed from the state rather than from a view plugin, and that is a
  // requirement rather than a preference: CodeMirror refuses block decorations
  // that replace line breaks when they come from a plugin, because a plugin
  // cannot be consulted before the viewport is measured. These hide most of the
  // document, which is nothing but line breaks.
  EditorView.decorations.compute([narrowAnchor, leaderCaret, alignPads, "doc"], hidden),
  EditorView.atomicRanges.of((view) => hidden(view.state)),
];

/**
 * The window a span covers, in the lines of a document.
 *
 * `to` is the line the span's last character is on, not the line after it: a
 * section that ends at the very start of a line does not print on that line,
 * and counting it would hand the next siman's first page to this one.
 */
export function lineWindowOf(doc: string, span: Span, file: string | null = null): LineWindow {
  const upto = (at: number) => doc.slice(0, at).split("\n").length;
  return { file, from: upto(span.from), to: upto(Math.max(span.from, span.to - 1)) };
}

/**
 * Put the caret inside the section, so narrowing does not leave it stranded.
 *
 * Returned rather than dispatched, because the caller is already building the
 * transaction that sets the anchor and two dispatches would put an intermediate
 * state — narrowed, caret outside — on screen for a frame.
 */
export function insideSpan(span: Span, head: number): number {
  // A list of notes: the note the caret is in, or the first one after it, or
  // the last — never a gap, which is hidden.
  if (span.pieces?.length) {
    const p = span.pieces.find((x) => head <= x.to) ?? span.pieces[span.pieces.length - 1];
    return Math.max(p.from, Math.min(p.to, head));
  }
  return Math.max(span.from, Math.min(span.to, head));
}
