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

import { EditorState, Prec, StateEffect, StateField, type ChangeSet, type Extension, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { headings, sectionAt, sectionEnd, type HeadingInfo } from "./headings";
import type { LineWindow } from "./preview";
import { docTextOf } from "./spans";
import * as runtime from "./runtime";
import { forget, remembered, shelfState } from "./edits";
import { indexGeneration } from "./notes";
import { sameScope, type Scope } from "./views";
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
/** Ask the engine's narrowing service for one note or one notes list. */
function askNarrowing(doc: string, op: "notes" | "note", args: Record<string, unknown>): Promise<Span> {
  const backend = runtime.backend;
  if (!backend || typeof backend.narrowing !== "function") return Promise.resolve(emptyNotesSpan(false));
  return backend.narrowing(doc, op, args).then((answer) => spanFromWire(answer.span));
}

/** The conservative answer while the engine's answer is on its way. */
function emptyNotesSpan(pending: boolean, away = false): Span {
  const span: Span = { from: 0, to: 0, anchor: 0, title: "", kind: "notes", pieces: [], empty: true };
  if (away) span.away = true;
  if (pending) span.pending = true;
  return span;
}

/** One answer as the engine wrote it, as the view reads it. */
function spanFromWire(raw: Record<string, unknown> | undefined): Span {
  const out = raw ?? {};
  const pieces = Array.isArray(out.pieces)
    ? (out.pieces as Record<string, unknown>[]).map((p): Piece => ({
        from: Number(p.from ?? 0),
        to: Number(p.to ?? 0),
        marker: Number(p.marker ?? 0),
        markerTo: Number(p.markerTo ?? p.marker ?? 0),
        label: String(p.label ?? ""),
        ...(p.def && typeof p.def === "object"
          ? {
              def: {
                from: Number((p.def as Record<string, unknown>).from ?? 0),
                to: Number((p.def as Record<string, unknown>).to ?? 0),
              },
            }
          : {}),
      }))
    : undefined;
  return {
    from: Number(out.from ?? 0),
    to: Number(out.to ?? 0),
    anchor: Number(out.anchor ?? 0),
    title: String(out.title ?? ""),
    ...(out.kind === "note" || out.kind === "notes" ? { kind: out.kind } : {}),
    ...(pieces ? { pieces } : {}),
    ...(out.gone === true ? { gone: true as const } : {}),
    ...(out.empty === true ? { empty: true as const } : {}),
    ...(out.away === true ? { away: true as const } : {}),
    ...(out.pending === true ? { pending: true as const } : {}),
  };
}

/**
 * The span of every note a scope takes: their bodies, as pieces — the engine's
 * narrowing notes answer (#442).
 *
 * The ask is made once per text, scope and caret and kept on the shelf; a
 * synchronous reader gets the conservative empty list while it is out. A box
 * that reads the same version again costs nothing.
 */
export function notesSpan(doc: string, scope: Scope, caret: number | null = null): Span {
  // A list of every note does not depend on where the caret is; only an
  // `under: "caret"` list is anchored on it (the key `listKey` made before
  // the answer moved to the engine). Keeping the caret out of the key means a
  // caret move in an ordinary list is the same question, not a new one.
  // The answer is the engine's over the text and nothing else (#442): the note
  // index generation is not part of the question, and keying it in re-asked
  // the same question when the index landed for the same text — the box
  // blinked back to pending between the two answers.
  const key =
    "narrowing:notes:" +
    JSON.stringify(scope) +
    (scope.under === "caret" ? ":" + (caret ?? "-") : "");
  if (staleAsk(key, doc)) forget(key);
  const hit = shelfState(key, doc) === "hit";
  const answer = remembered<Span>(key, doc, () => {
    ASKED_AT.set(key, indexGeneration());
    return askNarrowing(doc, "notes", { scope, ...(caret === null ? {} : { caret }) });
  });
  if (answer) {
    if (!hit) WHOLE_LISTS += 1;
    return answer;
  }
  return emptyNotesSpan(true, scope.under === "caret" && caret === null);
}

/** The same list, made from the document and from nothing else (the engine's answer). */
export function notesSpanFromNothing(doc: string, scope: Scope, caret: number | null = null): Span {
  return notesSpan(doc, scope, caret);
}

let WHOLE_LISTS = 0;

/**
 * How many times a list of notes was read whole from the engine. A counter and
 * not a timing, as ksav-lang.ts's wholeDrawCount is.
 */
export function wholeListCount(): number {
  return WHOLE_LISTS;
}

/**
 * Does a box of notes show a body that lies inside [from, to]?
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
 * Is any of [from, to] on screen in a box narrowed to span?
 */
export function showsAny(span: Span | null, from: number, to: number): boolean {
  const pieces = span?.pieces;
  if (!pieces) return true;
  let lo = 0;
  let hi = pieces.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pieces[mid].to < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < pieces.length && pieces[lo].from <= to;
}

/**
 * The note index generation an ask was made in, by key.
 *
 * The engine's answer is over the text and nothing else, so the generation is
 * no part of a key: a list that landed for a text is the list for that text
 * whatever the index does afterwards. But an ask still out was made against
 * the index as it stood, and when the index moves (the rows installed after
 * it was sent) that ask was answered no — the question is put again instead of
 * waiting on it.
 */
const ASKED_AT = new Map<string, number>();

/** The shelf slot under `key` is pending from before the index last moved. */
function staleAsk(key: string, doc: string): boolean {
  return shelfState(key, doc) === "pending" && ASKED_AT.get(key) !== indexGeneration();
}

/** The span of the note pinned with id — the engine's narrowing note answer. */
export function noteSpan(doc: string, id: string): Span {
  // Keyed on the note's id and the text, not the note index generation: the
  // engine's answer for a text does not change when the index lands.
  const key = "narrowing:note:" + id;
  if (staleAsk(key, doc)) forget(key);
  const answer = remembered<Span>(key, doc, () => {
    ASKED_AT.set(key, indexGeneration());
    return askNarrowing(doc, "note", { id }).then((span) => ({ ...span, kind: "note" as const }));
  });
  if (answer) return answer;
  return { from: 0, to: 0, anchor: 0, title: "", kind: "note", empty: true, pending: true };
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
 * Mapped with an association of `1` — the anchor is the heading itself, and
 * text inserted exactly at that point is above it: the anchor has to move past
 * the insertion so it still resolves to the same section. Non-associative
 * mapping left the anchor on the inserted text, which `spanAt` then read as the
 * section above — typing at the very start of a narrowed siman jumped to the
 * previous siman.
 */
export const narrowAnchor = StateField.define<NarrowTo | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setNarrow)) return e.value;
    // A pin or a scope is a name, not a position: nothing to map.
    if (value === null || typeof value === "object") return value;
    return tr.changes.mapPos(value, 1);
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

/**
 * The answer to a narrowing ask has landed on the shelf (#442).
 *
 * `notesSpan` and `noteSpan` read the engine's answer off the shelf, and the
 * answer is out until the round trip lands: the pane that asked was drawn from
 * the conservative pending span, and no edit happened when the answer arrived.
 * Dispatching this to a narrowed pane recomputes what it hides, so the box
 * draws the note or the list the engine answered instead of the whole text.
 */
export const narrowAnswered = StateEffect.define<null>();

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
    // The engine's answer for a note or a list of notes arriving on the shelf
    // is no edit and moves nothing: the span it answers with is the change.
    const answered = tr.effects.some((e) => e.is(narrowAnswered));
    if (!tr.docChanged && !told && !landed && !answered) return prev;
    const span = narrowedTo(state);
    const pads = state.field(alignPads);
    // A caret the list is told and does not hang on leaves it the list it was.
    if (!tr.docChanged && span === prev.span && pads === prev.pads) return prev;
    if (span === null && prev.span === null) return prev;
    return hidden(state);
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
