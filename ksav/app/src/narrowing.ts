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

import { ChangeDesc, EditorState, Prec, StateEffect, StateField, type ChangeSet, type Extension, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { headings, sectionAt, sectionEnd, type HeadingInfo } from "./headings";
import type { LineWindow } from "./preview";
import { docTextOf, editBetween, scan, type Scan } from "./spans";
import * as runtime from "./runtime";
import { wordsCached, wordsOf } from "./words";
import { pinnedNote } from "./subrange";
import { indexDescribes, indexGeneration, notesIn, unclosedBody, type NoteSpan } from "./notes";
import { DEFER_BODY_COMMANDS, DEFER_REF_COMMANDS, opensNoteBody } from "./note-commands";
import { canonicalName } from "./mode";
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
  /**
   * A list of notes the engine's index has not described this text for yet
   * (#443) — pending, not empty.
   *
   * It has no bodies to show for the same reason an empty list has none, and
   * the box says so; but the document is not one with no notes, and the list
   * a keystroke makes pending must not refuse the writer's next letter.
   */
  pending?: true;
}

/** One note's body in a list of notes, and what to call it above it. */
export interface Piece {
  from: number;
  to: number;
  /** The series and the note's running number in it: `הערה 3`. */
  label: string;
  /** Where the note's marker is: what a linked box scrolls to, and from. */
  marker: number;
  /**
   * One past the note's marker call — where a caret can stand beside its chip.
   *
   * For an inline note that is also one past its body (`NoteSpan.to`); a
   * deferred note's marker is in the prose while its body is at the end of the
   * file, so the two differ. The notes box's click-to-go and the highlight it
   * puts on the body's chip both need the marker's own end, not the body's.
   */
  markerTo: number;
  /** A deferred note's definition call, when the prose lives elsewhere. */
  def?: { from: number; to: number };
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
/**
 * The cache key for a list: its scope, and the note the list is anchored on.
 *
 * Two boxes can hold the same scope — `{ depth: 1, under: "caret" }` on every
 * level past the first — while their leaders stand in different notes. Keyed
 * by the scope alone those boxes shared one slot in `LISTS`, so each read
 * overwrote the other's list and both were made whole again on every turn
 * (#484). The anchoring note is part of what the list is, so it is part of the
 * key — and no box can be answered with another box's list.
 */
function listKey(scope: Scope, caretNote: NoteSpan | null): string {
  const base = JSON.stringify(scope);
  if (scope.under !== "caret") return base;
  const anchor = caretNote ? `${caretNote.from}:${caretNote.bodyFrom}:${caretNote.bodyTo}` : "away";
  return `${base}|${anchor}`;
}

/**
 * Made once for a version of the document and a scope, and after an edit made
 * from the list before it (`listAfter`) wherever that list can be trusted.
 */
export function notesSpan(doc: string, scope: Scope, caret: number | null = null): Span {
  const generation = indexGeneration();
  // `under: "caret"` is anchored on the innermost note whose body holds the
  // leader's caret; the memo is keyed on that note, not on the caret, so a
  // caret moving inside one note costs nothing.
  const all = notesIn(doc);
  let caretNote = scope.under === "caret" ? innermostAt(all, caret) : null;
  // The engine's index has not described this text yet, so the rows say
  // nothing about where the caret's note is. The caret has not left the note
  // it was in, and the list this box held a moment ago still names it: without
  // it the box loses its anchor for the frame between a keystroke and the
  // engine's answer, and draws as though the caret were in no note at all.
  if (scope.under === "caret" && !caretNote && caret !== null) caretNote = anchoredNote(scope, caret);
  const key = listKey(scope, caretNote);
  const held = LISTS.get(key);
  // Asked many times of one version, by a box that hands over the same string
  // each time: answered before the list is made again. And the index's
  // generation is part of "the same": the engine's answer landing for a text
  // that was pending is a new list for the same text (#443).
  const same = held !== undefined && held.doc === doc && held.index === generation;
  if (same && held.caretNote === caretNote) return held.span;
  const now = scan(doc);
  const made = (held && !same ? listAfter(doc, held, scope, now, all) : null) ?? wholeList(doc, scope, all, caretNote);
  // The engine's answer has not described this text yet — a keystroke the index
  // shift refused (a `#` or a bracket typed into a note) — and a box drawn
  // from nothing blanked the note the writer was typing in behind the "no
  // notes here" sentence until the answer landed. The list before it, moved
  // across the edit the scan recorded, is what the box showed a moment ago and
  // is still the note being typed in; the engine's answer replaces it.
  const shown =
    (made.span.empty && made.span.pending && held ? provisionalSpan(held, doc, scope) : null) ??
    (made.span.empty && made.span.pending ? provisionalScan(now, doc, scope) : null);
  if (shown) made.span = shown;
  LISTS.delete(key);
  LISTS.set(key, { doc, scan: now, all, caretNote, index: generation, ...made });
  if (LISTS.size > LISTS_KEPT) LISTS.delete(LISTS.keys().next().value!);
  return made.span;
}

/**
 * The list before, moved across the edit between its text and this one, for a
 * text the engine has not answered about yet.
 *
 * Only a stand-in for the round trip (`Span.pending` stays true): it keeps
 * the note the writer is typing in on screen instead of the empty-list
 * sentence. Null when the two texts do not look like one edit of the other (a
 * fresh document) — an honest pending, not a guess.
 */
function provisionalSpan(held: Held, doc: string, scope: Scope): Span | null {
  const was = held.span.pieces;
  if (!was?.length) return null;
  if ((scope.under ?? "all") !== "all" && !held.caretNote) return null;
  const before = held.doc;
  // The change between the two texts, by their common ends: the scan's own
  // window can span a whole note (and a whole document when the note does),
  // which would map every boundary to the same place, while the text itself
  // says exactly which range was replaced.
  let head = 0;
  const shorter = Math.min(before.length, doc.length);
  while (head < shorter && before[head] === doc[head]) head++;
  let tail = 0;
  while (tail < shorter - head && before[before.length - 1 - tail] === doc[doc.length - 1 - tail]) tail++;
  // A different document altogether is not an edit of this one: a local edit
  // keeps almost all of the text, and a replacement of the whole text does not.
  if (head + tail < 1 || Math.abs(doc.length - before.length) > 4096) return null;
  // Nine characters in ten, not one in two: a document that merely opens the
  // same way as the last one this box read is a different document, and its
  // notes box shows nothing rather than the other document's notes.
  if (shorter > 1 && head + tail < shorter * 0.9) return null;
  const oldTail = before.length - tail;
  const newTail = doc.length - tail;
  const delta = doc.length - before.length;
  const start = (p: number) => (p < head ? p : p >= oldTail ? p + delta : head);
  const end = (p: number) => (p <= head ? p : p >= oldTail ? p + delta : newTail);
  const pieces: Piece[] = [];
  for (const p of was) {
    const from = start(p.from);
    const to = end(p.to);
    if (to <= from) continue;
    const def = p.def && { from: start(p.def.from), to: end(p.def.to) };
    pieces.push({
      from,
      to,
      marker: start(p.marker),
      markerTo: end(p.markerTo),
      label: p.label,
      ...(def ? { def } : {}),
    });
  }
  if (!pieces.length) return null;
  const span = spanOfPieces(pieces);
  span.pending = true;
  return span;
}

/**
 * A list for the round trip when there was no list before it.
 *
 * The first note in a document has no earlier piece to move, so
 * `provisionalSpan` could not show it: the notes box stayed on the pending
 * sentence until the engine's index landed, and the writer typed into a box
 * that did not show the note they had just made. The scan already knows note
 * bodies — including the one whose bracket has not been typed yet
 * (`unclosedBody`) — so the same list is made from it until the answer.
 *
 * Only a stand-in: the span is marked pending and the engine's index replaces
 * it. A scope anchored on the leader's caret is left alone, since which note
 * that is is the index's answer.
 */
function provisionalScan(sc: Scan, doc: string, scope: Scope): Span | null {
  if (scope.part !== "notes" || (scope.under ?? "all") !== "all") return null;
  type Row = { from: number; to: number; bodyFrom: number; bodyTo: number; name: string };
  const rows: Row[] = [];
  for (const n of sc.nodes) {
    if (!n.hash) continue;
    const name = canonicalName(n.name);
    if (!opensNoteBody(name)) continue;
    const b = n.bodies.length ? n.bodies[n.bodies.length - 1] : unclosedBody(sc, n);
    if (!b) continue;
    rows.push({ from: n.from, to: n.to, bodyFrom: b.from, bodyTo: b.to, name });
  }
  if (!rows.length) return null;
  const spans: NoteSpan[] = rows.map((r) => ({
    from: r.from,
    to: r.to,
    bodyFrom: r.bodyFrom,
    bodyTo: r.bodyTo,
    hasBody: true,
    command: r.name,
    text: doc.slice(r.bodyFrom, r.bodyTo),
    depth: rows.filter((o) => o !== r && o.bodyFrom <= r.from && r.to <= o.bodyTo).length,
    series: r.name,
    deferred: null,
  }));
  const taken = notesInScope(spans, scope).filter((n) => n.hasBody).sort((a, b) => a.bodyFrom - b.bodyFrom);
  if (!taken.length) return null;
  const counts = new Map<string, number>();
  const numbered = new Map<NoteSpan, number>();
  for (const n of spans) {
    const k = (counts.get(n.series) ?? 0) + 1;
    counts.set(n.series, k);
    numbered.set(n, k);
  }
  const pieces: Piece[] = [];
  for (const n of taken) {
    const last = pieces[pieces.length - 1];
    if (last && n.bodyFrom >= last.from && n.bodyTo <= last.to) continue;
    pieces.push(pieceOf(n, numbered.get(n)));
  }
  if (!pieces.length) return null;
  const span = spanOfPieces(pieces);
  span.pending = true;
  return span;
}

/**
 * The same list, made from the document and from nothing else.
 *
 * What `notesSpan` is held against: it answers from the list before wherever
 * it can, and this never does.
 */
export function notesSpanFromNothing(doc: string, scope: Scope, caret: number | null = null): Span {
  const all = notesIn(doc);
  return wholeList(doc, scope, all, scope.under === "caret" ? innermostAt(all, caret) : null).span;
}

/** A list, and what the next one is made from. */
interface Made {
  span: Span;
  /** The running number of each note in its series, by its place in the index. */
  ordinal: readonly number[];
  /** The index stands in the order of the file: every marker after the last. */
  inOrder: boolean;
  /** Some body stands before its own marker, as a deferred note's may. */
  far: boolean;
}

function wholeList(doc: string, scope: Scope, all: readonly NoteSpan[], caretNote: NoteSpan | null): Made {
  WHOLE_LISTS += 1;
  if (scope.under === "caret" && !caretNote) {
    const span: Span = { from: 0, to: 0, anchor: 0, title: "", kind: "notes", pieces: [], empty: true, away: true };
    return { span, ordinal: [], inOrder: false, far: false };
  }
  /** True while the engine's index has not answered about this text (#443). */
  const pending = !indexDescribes(doc);
  const taken = notesInScope(all, scope, { section: (title) => sectionNamed(doc, title), caretNote })
    .filter((n) => n.hasBody)
    .sort((a, b) => a.bodyFrom - b.bodyFrom);
  // The running number of each note in its series, counted over the whole
  // document in reading order — the number a writer would call it by.
  const ordinal = new Array<number>(all.length);
  const numbered = new Map<NoteSpan, number>();
  const counts = new Map<string, number>();
  let inOrder = true;
  for (let i = 0; i < all.length; i++) {
    const n = all[i];
    const k = (counts.get(n.series) ?? 0) + 1;
    counts.set(n.series, k);
    numbered.set(n, k);
    ordinal[i] = k;
    if (i > 0 && n.from <= all[i - 1].from) inOrder = false;
  }
  const pieces: Piece[] = [];
  let far = false;
  for (const n of taken) {
    const last = pieces[pieces.length - 1];
    if (last && n.bodyFrom >= last.from && n.bodyTo <= last.to) continue;
    pieces.push(pieceOf(n, numbered.get(n)));
    if (n.from > n.bodyFrom) far = true;
  }
  const span = spanOfPieces(pieces);
  // No bodies to show, and no answer yet to show them from: pending, and not
  // the same state as a scope that takes no notes.
  if (span.empty && pending) span.pending = true;
  return { span, ordinal, inOrder, far };
}

function pieceOf(n: NoteSpan, ordinal: number | undefined): Piece {
  const piece: Piece = {
    from: n.bodyFrom,
    to: n.bodyTo,
    marker: n.from,
    markerTo: n.to,
    label: `${n.series} ${ordinal ?? ""}`.trim(),
  };
  if (n.deferred && n.deferred.defFrom >= 0 && n.deferred.defTo >= n.deferred.defFrom) {
    piece.def = { from: n.deferred.defFrom, to: n.deferred.defTo };
  }
  return piece;
}

function spanOfPieces(pieces: Piece[]): Span {
  return pieces.length
    ? { from: pieces[0].from, to: pieces[pieces.length - 1].to, anchor: pieces[0].from, title: "", kind: "notes", pieces }
    : { from: 0, to: 0, anchor: 0, title: "", kind: "notes", pieces, empty: true };
}

/**
 * The list after an edit, made from the list before it: the notes in the
 * stretch the edit reached are listed again and the rest are kept, moved.
 *
 * A keystroke changes one paragraph, and listing a sefer's notes again for it
 * — every note asked whether the scope takes it, sorted, numbered, and a piece
 * made for each — is a pass over all of them in every box that shows a list.
 * What the incremental scan knows makes that unnecessary, as it does for the
 * writer's drawing (`ksav-lang.ts::redrawn`): outside the stretch it scanned
 * again the calls are the same calls (`spans.ts::editBetween`), so the notes
 * are the same notes.
 *
 * Null whenever the old list cannot be trusted to say what the new one is
 * outside that stretch, and the caller lists the document:
 *
 *  - the scope asks about more than a note itself: a section, or the caret;
 *  - the scan was not made from the scan this list was made from;
 *  - a deferred note is in the stretch, before or after: its other half is
 *    somewhere else, and has or loses a body there;
 *  - the notes in the stretch are not as many as they were, or not in the
 *    same series one for one, so every note after them has another number;
 *  - the index of notes is not in the order of the file, as it is not where
 *    a note stands in a deferred body: the stretch's notes are found by
 *    halving.
 */
function listAfter(doc: string, held: Held, scope: Scope, now: Scan, all: readonly NoteSpan[]): Made | null {
  if (scope.within !== undefined || (scope.under ?? "all") !== "all") return null;
  const was = held.span.pieces;
  if (!held.inOrder || !was || all.length !== held.all.length) return null;
  const edit = editBetween(held.scan, now);
  if (!edit) return null;
  const { head, delta } = edit;
  const oldTail = edit.tail;
  const tail = oldTail + delta;
  if (deferredIn(held.scan, head, oldTail) || deferredIn(now, head, tail)) return null;

  const lo = firstAtLeast(held.all, head, markerOf);
  const hi = firstAtLeast(held.all, oldTail, markerOf);
  const numbered = new Map<NoteSpan, number>();
  for (let i = lo; i < hi; i++) {
    if (all[i].series !== held.all[i].series) return null;
    numbered.set(all[i], held.ordinal[i]);
  }

  const a = firstAtLeast(was, head, fromOf);
  const b = firstAtLeast(was, oldTail, fromOf);
  const fresh: Piece[] = [];
  const taken = notesInScope(all.slice(lo, hi), scope)
    .filter((n) => n.hasBody)
    .sort((x, y) => x.bodyFrom - y.bodyFrom);
  for (const n of taken) {
    const last = fresh[fresh.length - 1];
    if (last && n.bodyFrom >= last.from && n.bodyTo <= last.to) continue;
    fresh.push(pieceOf(n, numbered.get(n)));
  }
  // What the scan promises of its calls, asked of the bodies: none crosses an
  // end of the stretch. A note left open is all of it to the end of the
  // document, and the scan takes the stretch that far for it.
  if (a > 0 && was[a - 1].to > head) return null;
  if (b > a && was[b - 1].to > oldTail) return null;
  if (fresh.length && (fresh[0].from < head || fresh[fresh.length - 1].to > tail)) return null;

  // A marker stands where its body does, unless the note is deferred: then it
  // may be on the other side of the stretch, and moves or stays on its own.
  const moved = (p: Piece, by: number): Piece => {
    const shift = (at: number) => (at >= oldTail ? at + delta : at);
    const marker = shift(p.marker);
    const markerTo = shift(p.markerTo);
    const def = p.def ? { from: shift(p.def.from), to: shift(p.def.to) } : undefined;
    const sameDef = def?.from === p.def?.from && def?.to === p.def?.to;
    return by === 0 && marker === p.marker && markerTo === p.markerTo && sameDef
      ? p
      : { from: p.from + by, to: p.to + by, marker, markerTo, label: p.label, ...(def ? { def } : {}) };
  };
  const pieces = held.far && delta !== 0 ? was.slice(0, a).map((p) => moved(p, 0)) : was.slice(0, a);
  for (const p of fresh) pieces.push(p);
  for (let i = b; i < was.length; i++) pieces.push(moved(was[i], delta));
  const span = spanOfPieces(pieces);
  // An edit that takes the last note out of the list leaves it empty for the
  // same reason a box drawn from nothing is: no answer yet about this text is
  // not the claim that the document has no notes (`wholeList`, #480).
  if (span.empty && !indexDescribes(doc)) span.pending = true;
  LIST_EDITS.set(span, { was: held.span, head, tail: oldTail, delta, a, b, fresh: fresh.length });
  return { span, ordinal: held.ordinal, inOrder: true, far: held.far };
}

/**
 * What `listAfter` did to make one list out of another: the stretch
 * `[head, tail)` of the older text was scanned again and everything from
 * `tail` on moved by `delta`; the older list's pieces `[a, b)` stood in it, and
 * `fresh` pieces stand there now.
 */
interface ListEdit {
  head: number;
  tail: number;
  delta: number;
  a: number;
  b: number;
  fresh: number;
}

const LIST_EDITS = new WeakMap<Span, ListEdit & { was: Span }>();

/** The edit that made the list `now` out of the list `was`, or null when it was not made from it. */
function listEditBetween(was: Span | null, now: Span | null): ListEdit | null {
  const edit = now ? LIST_EDITS.get(now) : undefined;
  return edit && edit.was === was ? edit : null;
}

const DEFERRED = new Set([...DEFER_REF_COMMANDS, ...DEFER_BODY_COMMANDS]);

/** Does a call of a deferred note, marker or body, begin in `[from, to)`? */
function deferredIn(s: Scan, from: number, to: number): boolean {
  const nodes = s.nodes;
  for (let i = firstAtLeast(nodes, from, fromOf); i < nodes.length && nodes[i].from < to; i++) {
    if (DEFERRED.has(nodes[i].name)) return true;
  }
  return false;
}

/** The first index whose key is at least `at`, in a list in ascending order. */
function firstAtLeast<T>(list: readonly T[], at: number, key: (item: T) => number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(list[mid]) < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
const fromOf = (r: { from: number }) => r.from;
const markerOf = (n: NoteSpan) => n.from;

let WHOLE_LISTS = 0;

/**
 * How many times a list of notes has been made whole: its bodies listed from
 * the document, or its headers and hidden ranges made for every one of them.
 * A counter and not a timing, as `ksav-lang.ts::wholeDrawCount` is: what the
 * fence asks is that a keystroke adds nothing to it.
 */
export function wholeListCount(): number {
  return WHOLE_LISTS;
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
 * The note an `under: "caret"` list was anchored on, read off the lists this
 * module still holds for that scope, for a text whose rows have not arrived.
 */
function anchoredNote(scope: Scope, caret: number): NoteSpan | null {
  const base = JSON.stringify(scope);
  let found: NoteSpan | null = null;
  for (const [key, held] of LISTS) {
    if (!key.startsWith(base + "|")) continue;
    const note = held.caretNote;
    if (!note) continue;
    if (caret >= note.from && caret <= note.to && (!found || note.depth > found.depth)) found = note;
  }
  return found;
}

/** What `notesSpan` last made for a scope, and what it was made from. */
interface Held extends Made {
  doc: string;
  scan: Scan;
  all: readonly NoteSpan[];
  caretNote: NoteSpan | null;
  /** The installed index's generation when this list was made. */
  index: number;
}

/**
 * One list a scope, each for the version of the document it was last asked
 * about: the decorations, the atomic ranges and the refusal all ask on the
 * same version, and the next version's list is made from this one. A scope
 * and not one slot, because a window may hold a list for every series and
 * each would put the other's out.
 */
const LISTS = new Map<string, Held>();
/** More scopes than a window shows lists; the least lately made goes first. */
const LISTS_KEPT = 8;

/** A section by its title, for a scope's `within`. */
function sectionNamed(doc: string, title: string): { from: number; to: number } | null {
  const all = headings(doc);
  const h = all.find((x) => doc.slice(x.bodyFrom, x.bodyTo).trim() === title);
  return h ? { from: h.from, to: sectionEnd(doc, h, all) } : null;
}

/** How long a sync reader waits before asking for words it has not got yet. */
const NOTE_WORDS_MS = 250;
let noteWordsTimer: ReturnType<typeof setTimeout> | undefined;
let noteWordsPending = "";

/** A note's title, cut to the pane's width, from the engine's cache if it is in. */
function noteTitle(source: string): string {
  const known = wordsCached(source);
  if (known !== null) return known.length > 32 ? known.slice(0, 31).trimEnd() + "…" : known;
  // This runs inside a CodeMirror state update, so it cannot wait. Ask once
  // after the typing stops — never once per keystroke — and the next read of
  // the span gets the engine's answer from the cache.
  if (runtime.backend && typeof runtime.backend.words === "function") {
    noteWordsPending = source;
    if (noteWordsTimer === undefined) {
      noteWordsTimer = setTimeout(() => {
        noteWordsTimer = undefined;
        const text = noteWordsPending;
        if (text) void wordsOf(text);
      }, NOTE_WORDS_MS);
    }
  }
  return "";
}

/** The span of the note pinned with `id`, or the "gone" span. */
export function noteSpan(doc: string, id: string): Span {
  const n = pinnedNote(doc, id);
  // The note may be there and the engine's index not yet arrived — a box
  // opened on a note right after its pin was written, or after a keystroke the
  // shift refused. That is `pending`, not `gone`: saying the note is gone and
  // refusing every keystroke in the box was the same false claim the notes list
  // made before `Span.pending` (#480).
  if (!n) {
    if (!indexDescribes(doc)) return { from: 0, to: 0, anchor: 0, title: "", kind: "note", empty: true, pending: true };
    return { from: 0, to: 0, anchor: 0, title: "", kind: "note", gone: true };
  }
  const title = noteTitle(doc.slice(n.bodyFrom, n.bodyTo));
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
  // A pending list has nothing on screen to protect: what the writer types
  // while the answer is out lands in the note they were in, and the box draws
  // it again when the index lands. Refusing it dropped the letter, and — when
  // the engine's request had failed, since the mirror re-asks only on the next
  // change — left the box refusing every keystroke there ever was.
  // Pending: the index has not caught up with the edit, and the text the
  // writer is typing (a note just inserted) is not in the provisional pieces
  // yet. Allowing it is the whole of "the box does not refuse the next letter".
  if (span.pending) return false;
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
function hiddenBy(state: EditorState, span: Span | null, pads: readonly number[]): DecorationSet {
  if (!span) return Decoration.none;
  // Pending with no pieces: the engine has not described this edit yet and
  // there is nothing to stand in for it, so hiding by nothing hid the note the
  // writer had just inserted behind an empty box, and the first keystroke into
  // that hidden range was swallowed. Show the text as it is for the round trip;
  // the index redraws the list when it lands. A pending span that *has* pieces
  // (the provisional list from the last one, or from the scan) draws them, so a
  // note just typed is on screen before the engine answers.
  if (span.pending && !span.pieces?.length) return Decoration.none;
  const len = state.doc.length;
  if (span.gone || span.empty) {
    // The whole document, behind one sentence. A block widget, so an empty
    // document still has somewhere to say it.
    const gone = { widget: new GoneWidget(span.gone ? "noteBoxGone" : span.away ? "notesBoxNoCaret" : "notesBoxEmpty"), block: true };
    return Decoration.set(len > 0 ? [Decoration.replace(gone).range(0, len)] : [Decoration.widget({ ...gone, side: 1 }).range(0)]);
  }
  if (span.pieces) {
    WHOLE_LISTS += 1;
    const out: Range<Decoration>[] = [];
    let at = 0;
    span.pieces.forEach((p, i) => {
      gap(state, at, p.from, new HeaderWidget(p.label, pads[i] ?? 0), out);
      at = p.to;
    });
    // While the list is pending the note is still being typed: do not hide the
    // text after its body. The closing `]` sits right beside the caret, and a
    // replace decoration over it sent the next letter past it — the note's
    // words came out reordered. The engine's index replaces this list and
    // hides the tail properly.
    if (!span.pending) gap(state, at, len, null, out);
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

/** What a narrowed pane hides, and what that was worked out from. */
interface Hiding {
  span: Span | null;
  pads: readonly number[];
  deco: DecorationSet;
  /** The note index generation this hiding was worked out under (#443). */
  index: number;
}

const NO_PADS: readonly number[] = [];

/** What a pane hides, worked out from its state and nothing before it. */
function hidden(state: EditorState): Hiding {
  const span = narrowedTo(state);
  const pads = state.field(alignPads, false) ?? NO_PADS;
  return { span, pads, deco: hiddenBy(state, span, pads), index: indexGeneration() };
}

/**
 * What a list of notes hides after an edit, made from what it hid before it:
 * the gaps the edit reached are made again and the rest are kept, moved.
 *
 * A list hides the text between its bodies behind a header for each, three
 * ranges a note, and making them all again for a keystroke — two line lookups,
 * a widget and the ranges, for every note of a sefer — cost more than listing
 * the notes did. Where the list itself was made from the list before
 * (`listAfter`), every gap that lies outside the stretch the edit reached
 * stands between the same two bodies as it did, so its ranges are the ranges
 * it had.
 *
 * Null when the list was not made from the one this hiding was made for, or
 * when the notes after the stretch are other notes by number than they were —
 * a body more or fewer in it — and each has a pad of its own to stand under.
 */
function rehidden(prev: Hiding, state: EditorState, span: Span | null, pads: readonly number[]): Hiding | null {
  const edit = listEditBetween(prev.span, span);
  const was = prev.span?.pieces;
  const now = span?.pieces;
  // A list with no bodies hides the document behind one sentence: nothing to keep.
  if (!edit || !was?.length || !now?.length || pads !== prev.pads) return null;
  const more = edit.fresh - (edit.b - edit.a);
  if (more !== 0 && pads.length > 0) return null;
  // The gaps made again are those from the last body before the stretch to
  // the first after it: `[from, to]` of the text. A gap's ranges lie inside
  // the gap, and no range of another gap lies inside these — one that touches
  // them, across a body with nothing in it, begins or ends outside.
  const first = edit.a;
  const last = edit.b;
  const len = state.doc.length;
  const from = first > 0 ? was[first - 1].to : 0;
  const to = last < was.length ? was[last].from + edit.delta : len;

  const add: Range<Decoration>[] = [];
  let at = from;
  for (let g = first; g <= last + more; g++) {
    const p = now[g];
    if (!p) {
      gap(state, at, len, null, add);
      break;
    }
    gap(state, at, p.from, new HeaderWidget(p.label, pads[g] ?? 0), add);
    at = p.to;
  }

  // The old ranges, moved as if the whole stretch had been typed over.
  const oldLength = len - edit.delta;
  const sections: number[] = [];
  if (edit.head > 0) sections.push(edit.head, -1);
  sections.push(edit.tail - edit.head, edit.tail + edit.delta - edit.head);
  if (oldLength > edit.tail) sections.push(oldLength - edit.tail, -1);
  const deco = prev.deco.map(ChangeDesc.fromJSON(sections)).update({
    filterFrom: from,
    filterTo: to,
    filter: (f, t) => f < from || t > to,
    add,
  });
  return { span, pads, deco, index: indexGeneration() };
}

/**
 * What a narrowed pane hides, kept from one version of the document to the
 * next.
 *
 * A field and not a computed facet, so that an edit has the hiding before it
 * to make the next from (`rehidden`). It is made again for what a computed
 * facet would be: the narrowing, the leader's caret, the pads or the text.
 */
export const hiding = StateField.define<Hiding>({
  create: (state) => hidden(state),
  update(prev, tr) {
    const before = tr.startState;
    const state = tr.state;
    const told =
      before.field(narrowAnchor) !== state.field(narrowAnchor) ||
      before.field(leaderCaret) !== state.field(leaderCaret) ||
      before.field(alignPads) !== state.field(alignPads);
    // The engine's note index landing replaces the pending empty rows for the
    // same text (#443): the list a box hides behind its headers is other notes
    // now, and the transaction saying so changes nothing else.
    const landed = prev.index !== indexGeneration();
    if (!tr.docChanged && !told && !landed) return prev;
    const span = narrowedTo(state);
    const pads = state.field(alignPads);
    // A caret the list is told and does not hang on leaves it the list it was.
    if (!tr.docChanged && span === prev.span && pads === prev.pads) return prev;
    if (span === null && prev.span === null) return prev;
    return (tr.docChanged ? rehidden(prev, state, span, pads) : null) ?? hidden(state);
  },
});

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

/**
 * The note a caret in the *text* means: the one whose body it is in, else the
 * last marker on its line at or before it, else the first one after it.
 *
 * In the body a note is a chip, so the leader's caret is never inside one
 * there: it sits beside the chip it was clicked next to. Asking only "which body
 * holds the caret" lit nothing for a caret in the text, which read as the box
 * not following at all.
 */
export function notePieceNear(span: Span | null, pos: number | null, doc: EditorState["doc"]): Piece | null {
  if (!span?.pieces || pos === null || pos > doc.length) return null;
  const inside = caretPiece(span, pos);
  if (inside) return inside;
  // A click on a chip puts the caret on whichever side of it was nearer: either
  // side is that chip's note, and the side before it must not mean the note
  // before. The whole marker call counts (through the closing bracket of an
  // inline note), and a deferred note's definition chip counts as well.
  const onChip = span.pieces.find(
    (p) =>
      (pos >= p.marker && pos <= p.markerTo) ||
      (!!p.def && pos >= p.def.from && pos <= p.def.to),
  );
  if (onChip) return onChip;
  const line = doc.lineAt(pos);
  let before: Piece | null = null;
  let after: Piece | null = null;
  let beforeAt = -Infinity;
  let afterAt = Infinity;
  for (const p of span.pieces) {
    // Either end of the note can stand on the caret's line: the marker in the
    // prose, or a deferred note's definition call at the end of the file.
    for (const at of p.def ? [p.marker, p.def.from] : [p.marker]) {
      if (at < line.from || at > line.to) continue;
      if (at <= pos) {
        if (at > beforeAt) {
          before = p;
          beforeAt = at;
        }
      } else if (at < afterAt) {
        after = p;
        afterAt = at;
      }
    }
  }
  return before ?? after;
}

/**
 * Where this list's own caret was last put by hand: a click or an arrow key in
 * the box itself. It wins over the leader's caret until the leader's caret moves
 * again, so the note lit is the note last pointed at, wherever that was.
 */
export const ownPick = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setLeaderCaret) || e.is(setNarrow)) return null;
    if (tr.selection && (tr.isUserEvent("select") || tr.isUserEvent("input") || tr.isUserEvent("delete"))) {
      return tr.selection.main.head;
    }
    return value === null ? null : tr.changes.mapPos(value, 1);
  },
});

/** The note a list of notes lights: the one last pointed at, here or in its leader. */
export function currentNote(state: EditorState): Piece | null {
  const span = narrowedTo(state);
  const own = state.field(ownPick, false) ?? null;
  if (own !== null) return caretPiece(span, own);
  return notePieceNear(span, state.field(leaderCaret, false) ?? null, state.doc);
}

function highlighted(state: EditorState): DecorationSet {
  const p = currentNote(state);
  return p && p.to > p.from ? Decoration.set([Decoration.mark({ class: "notes-box-caret" }).range(p.from, p.to)]) : Decoration.none;
}

/**
 * The note just gone to from a list of notes, in the box that list follows: its
 * chip is lit until the caret there is moved by hand.
 */
export const setLitNote = StateEffect.define<{ from: number; to: number } | null>();

const litNote = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setLitNote)) return e.value;
    if (value === null) return null;
    if (tr.selection && tr.isUserEvent("select")) return null;
    const from = tr.changes.mapPos(value.from, 1);
    const to = tr.changes.mapPos(value.to, -1);
    return to > from ? { from, to } : null;
  },
  // Lowest, and inclusive: CodeMirror wraps a replaced range (the chip) only in
  // marks ranked *below* the decoration doing the replacing (`activeForPoint`),
  // and only in one already open where the chip starts. Short of either, the
  // mark is there and wraps nothing.
  provide: (f) =>
    Prec.lowest(
      EditorView.decorations.from(f, (v) =>
        v ? Decoration.set([Decoration.mark({ class: "note-chip-lit", inclusive: true }).range(v.from, v.to)]) : Decoration.none,
      ),
    ),
});

/** Is this pane a list of notes? Cheap: reads the anchor, never builds the list. */
function isNotesList(state: EditorState): boolean {
  const at = state.field(narrowAnchor, false);
  return typeof at === "object" && at !== null && "notes" in at;
}

export const narrowing: Extension = [
  narrowAnchor,
  leaderCaret,
  ownPick,
  litNote,
  alignPads,
  // A list of notes is read one note at a time: the editor-wide "active line"
  // band and the dimming of text outside the caret's tag both act on *source*
  // lines, which here hold several notes at once (styles.css, `.cm-notes-list`).
  EditorView.editorAttributes.of((view) => (isNotesList(view.state) ? { class: "cm-notes-list" } : null)),
  // Its own set, and not part of `hidden`: those ranges are atomic, and a
  // highlighted note must stay editable. `hiding` is read as well as the doc,
  // because the note index landing replaces the list the highlight is in
  // without changing the text (#443).
  EditorView.decorations.compute([narrowAnchor, leaderCaret, ownPick, "doc", hiding], highlighted),
  // Held in the state rather than made by a view plugin, and that is a
  // requirement rather than a preference: CodeMirror refuses block decorations
  // that replace line breaks when they come from a plugin, because a plugin
  // cannot be consulted before the viewport is measured. These hide most of the
  // document, which is nothing but line breaks.
  hiding,
  EditorView.decorations.from(hiding, (held) => held.deco),
  EditorView.atomicRanges.of((view) => view.state.field(hiding).deco),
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
