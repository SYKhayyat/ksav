// Writing a note is one pick: which destination.
//
// # What this replaced, and why it had to go
//
// This file used to hold `NOTE_CHOICES` — eleven cards over a `where` x `how`
// grid, five places by six arrangements, thirty cells of which eleven were
// filled and nineteen were refusals. It was a real improvement on the ~25 raw
// command names it replaced, and it was still the wrong shape: **the cells were
// the product**. Every arrangement anybody wanted had to be somebody's card, so
// a mechanism the engine had and no card named was unreachable — which happened
// three times, each time to code that was already written, tested and aliased.
//
// The model underneath is one axis, not two. A note goes **somewhere**, and
// where it goes decides everything else: its numbering, its size, whether it
// runs in, what it does when the box is full. Notes that share a destination
// share those things because they *are the same stream* — so there is nothing
// to declare before writing a note, and nothing to choose beside the place.
//
//     #הערה[…]                        the live page foot
//     #הערה(ערוץ: "סוף")[…]           the back of the sefer
//     #הערה(ערוץ: "סוף_מדור")[…]      the end of this section
//     #הערה(ערוץ: "צד")[…]            the side column
//     #הערה(ערוץ: "קובץ")[…]          a companion volume
//     #הערה(אזור: "שער_הציון")[…]     a named region
//
// Four singular destinations and a named list. The list is what recovers the one
// case a flat five forecloses — two separately-numbered apparatuses in the same
// place — because two regions placed at the back are two apparatuses at the
// back, and one destination is one.
//
// The vocabulary and the table live in `channels.ts`, which is the editor's half
// of one authority with the prelude. This file is the *writing* half: it turns a
// pick into markup, files the prose wherever the writer keeps it, and adds
// whatever the destination needs in order to actually print.
//
// # A sub-note's parent is not a pick
//
// It is whatever note the caret is inside — determined, never chosen, which is
// what a writer means anyway. `tieredNoteAt` reads the caret; nothing asks.
//
// # The one thing the cards got right
//
// The small page sketches. They are kept, in `channels.DESTINATIONS`, because a
// pick has to show what it builds and four rows of `▤` say more about where a
// note lands than any sentence does.

import { StateEffect } from "@codemirror/state";
import {
  deferSnippet,
  fileNewBody,
  nextName,
  removePair,
  retargetRef,
  scan as scanDeferred,
  type BodyHome,
  type Errand,
} from "./deferred";
import type { NoteMarker } from "./api";
import type { HeadingInfo } from "./headings";
import {
  PLACEMENTS,
  channelLine,
  destinationArg,
  destinationChannelName,
  destinationOf,
  pickFor,
  pickLine,
  presetLines,
  declarationsIn,
  regionPlacement,
  regionsIn,
  regionsShownIn,
  showRegionLine,
  type NotePick,
  type Placement,
  type Preset,
} from "./channels";
import { dumpFor } from "./apparatus";
import { canonicalName, translated } from "./mode";
import { docLangAt, snippetAt } from "./insertion";
import { DEFAULT_NOTE_KIND, opensNoteBody, tieredNoteSnippet } from "./note-commands";
import {
  commandAt,
  inBody,
  scan as scanSpans,
  splitArgsRaw,
  topLevelColon,
  type Node,
  type Scan,
} from "./spans";

export type { NotePick } from "./channels";

// ---------------------------------------------------------------- one path in
//
// §1.5 of the plan, and the complaint that produced it: *"I have to go into the
// menu to pick an org-mode one each time."* `settings.deferNoteBodies` was
// persisted correctly and read by exactly one caller — the Notes chooser. The
// toolbar `†`, `Ctrl+Shift+F` and the command palette each spliced `#הערה[|]`
// straight into the buffer, so a writer who had said "note bodies at the end of
// the file" got it only when they went through the modal.
//
// Four call sites, four authors, one preference honoured once. The fix is not to
// wire the other three: it is that there is one producer of note markup, and
// every surface reaches it *by inserting the ordinary snippet*. `noteFor` is
// what makes that possible — it recognises a raw registry snippet as a note, so
// `insertSnippet` can route it without any of its callers knowing that notes are
// special.

/**
 * The destination a raw snippet writes into, if it is a note at all.
 *
 * **Said in Hebrew before it is asked.** Snippets arrive in either language —
 * the toolbar's fixed buttons pass Hebrew literals, and `tieredNoteAt` quite
 * deliberately passes `#fnote[|]` in an English document — and a table walked in
 * one language only is the defect family this repository is named for. Matched
 * against Hebrew literals, an English tiered note was **not a note at all**, so
 * `plan` fell through to a plain splice and the two things only the note path
 * does were skipped: the destination's scaffolding, and `deferNoteBodies`.
 *
 * The marker comes back **in Hebrew**, for the reason it is matched in Hebrew:
 * `applyPick` spells it for the document as its first act, and handing it a form
 * already in that language would be the one path that skips the translation.
 *
 * There is no table of markers any more, and that is the point: *any* command
 * that opens a note body is a note, and where it prints comes off the call. A
 * mechanism the engine grows is reachable the day `note-commands.ts` learns its
 * name, rather than the day somebody writes it a card.
 */
export function noteFor(snippet: string): { pick: NotePick; marker: string } | null {
  const s = translated(snippet.trim(), "he");
  const sc = scanSpans(s);
  // The call the snippet *is*, not one buried in it: `#רשימה(פריט[|])` holds a
  // node at offset 0 and one inside it, and only the outer one is what the
  // writer pressed.
  const n = sc.nodes.find((x) => x.hash && x.from === 0);
  if (!n) return null;
  const name = canonicalName(n.name);
  if (!opensNoteBody(name)) return null;
  const args = n.args ? s.slice(n.args.from, n.args.to) : "";
  return { pick: pickFor(name, args), marker: s };
}


/**
 * How many notes enclose this position. 0 in ordinary prose.
 *
 * Read off the index rather than off the enclosing command names, because a
 * deferred body is inside a note and does not look like it: the caret sits in
 * `#גוף_הערה("1")[…]` at the end of the file, and the note it belongs to is a
 * marker three pages up. Counting command names answered 0 there.
 *
 * Pending (`EMPTY`) answers 0, which is what prose answers: the tier a key
 * writes for a text the engine has not answered about yet is tier א.
 */
export function noteDepthAt(doc: string, pos: number): number {
  // The index is the answer once it describes this text; before the engine's
  // answer lands (a note marker typed a moment ago, refused by the shift), the
  // scan is the same containment question the index asks, and answering 0
  // there made `Ctrl+Shift+N` insert tier א beside the note instead of tier ב
  // inside it. It is the depth the caret stands in, not a claim about the list.
  if (!indexDescribes(doc)) {
    const sc = scanSpans(doc);
    let depth = 0;
    for (const n of sc.nodes) {
      if (!n.hash) continue;
      const name = canonicalName(n.name);
      if (!opensNoteBody(name)) continue;
      if (inBody(sc, n, pos)) depth++;
    }
    return depth;
  }
  let best = -1;
  for (const n of notesIn(doc)) {
    if (n.hasBody && n.bodyFrom <= pos && pos <= n.bodyTo && n.depth > best) best = n.depth;
  }
  return best + 1;
}

/**
 * The tiered-note command to write here.
 *
 * The toolbar's `⁑` used to insert `#הערה_על_הערה`, which is a cosmetic alias —
 * `footnote(text(size: 0.94em, style: "italic", …))`, measured at 10.2pt against
 * a plain nested footnote's 9.6pt, in the same block with the same rhythm. The
 * real tiered mechanism had no button at all. Now the button writes the real
 * thing, and it reads the caret: a tiered note inside one note is tier ב, inside
 * two is tier ג, and standing in ordinary prose it is tier א.
 *
 * `lang` is the document's direction, not the interface's: an English document
 * gets `#tier2`. Reading the caret was always the point of this function, and
 * until the shared list arrived it could not read an English one — every
 * `#fnote[…]` around the caret counted as zero, so this wrote tier א from inside
 * a note.
 */
/**
 * Does a note on a note make sense at `pos` — is the caret inside a note?
 *
 * **One answer for every door (#431).** The context menu greyed *Note on a note*
 * outside a note while Ctrl+Shift+N and the palette row wrapped the selection
 * in a plain `#הערה[…]`, and `tieredNoteAt` quietly read depth 0 as tier א. The
 * menu's rule was the right one; it lived in the one door that happened to say
 * it. The action, the key, the palette and the menu ask this now.
 */
export function canTierNoteAt(doc: string, pos: number): boolean {
  return noteDepthAt(doc, pos) > 0;
}

export function tieredNoteAt(doc: string, pos: number, lang: "he" | "en" = "he"): string {
  // No ceiling (#484): a note inside seven notes is tier 8 and gets the
  // explicit-tier command, `#הערה_בדרגה(8)[|]` / `#tier(8)[|]`.
  return tieredNoteSnippet(noteDepthAt(doc, pos) + 1, lang);
}

// ---------------------------------------------------------------- the index
//
// Word's navigation pane, for notes. Anyone with more than ten notes works by
// scanning the list and jumping, not by scrolling the source looking for the
// one that started "ועיין". Ksav had no such list, and the notes are exactly the
// text a writer most often needs to get back to.

export interface NoteSpan {
  /**
   * Offset of the `#` of the note's *marker* — where the note prints.
   *
   * For a deferred note that is the `#הערה_בשם(…)` in the prose, not the
   * `#גוף_הערה(…)[…]` at the end of the file: the marker is the note as far as
   * the page and the reader are concerned, and it is what a right-click, a
   * conversion and a deletion have to act on.
   */
  from: number;
  /** One past the end of the marker. */
  to: number;
  /** Offset of the first character of the prose, wherever it lives. */
  bodyFrom: number;
  /** One past the last character of the prose. */
  bodyTo: number;
  /**
   * False for a marker whose body has not been written yet.
   *
   * `bodyFrom`/`bodyTo` then both sit just past the marker, so a jump still
   * lands somewhere sensible — but a caret there is in prose, not in a note.
   */
  hasBody: boolean;
  /** The layout command, without the hash — `הערה`, `הערתסיום`, `מדור_בדרגה`. */
  command: string;
  /** The note's text, brackets and nested markup included. */
  text: string;
  /** How many notes enclose this one: 0 for a note on the body. */
  depth: number;
  /**
   * The series this note is numbered in — see `channels.seriesOf`.
   *
   * Carried here rather than worked out by each reader: the engine's row says
   * which stream the note prints in, and a second parse of the same markup is
   * the defect family this repository is named for.
   */
  series: string;
  /**
   * Where the prose lives, when it does not live in the marker.
   *
   * Present exactly when the note is written the deferred way. `defFrom`/
   * `defTo` cover the whole `#גוף_הערה(…)[…]` call, which is what has to go
   * when the note is deleted.
   */
  deferred: { name: string; defFrom: number; defTo: number } | null;
}

/**
 * The engine's note index, as this module reads it (#238, #443).
 *
 * A note can be written two ways — the prose inline, or a marker here and the
 * prose at the end of the file — and the engine answers both from one walk of
 * Typst's own syntax tree (`engine/src/noteindex.rs`). The rows arrive through
 * the `notes` service and `indexmirror.ts` installs them here by text; this
 * file no longer builds an index of its own.
 *
 * The properties that used to be this file's — both spellings in one list, the
 * order a reader meets the notes in, depth counted by enclosing *notes* rather
 * than by bytes — are the engine's rules now, held by `engine/tests/
 * note_oracle.rs`: the corpus against the answers the TypeScript walk was
 * recorded giving, the edit-independence property, and the hostile nesting
 * shapes (three notes deep, a deferred body inside a nested note).
 *
 * # The one slot, and what a miss answers
 *
 * `installIndex` writes the engine's rows for one text; `carryIndex` shifts
 * them across a prose keystroke until the next answer lands. The array is
 * frozen: the same instance is handed to every reader on the document.
 *
 * A text no answer has described yet — the first frame of a document, a
 * snippet, a string a test wrote down — reads **empty** (`EMPTY`). That is the
 * pending state, not a claim that the document has no notes: the alternative
 * was a second walk in this file, which is the copy #443 exists to remove.
 */
let NOTE_INDEX: Dated | null = null;
/** Bumped whenever the installed index changes, so a cache kept by text alone knows. */
let INDEX_GENERATION = 0;

/**
 * An index and the text it is of, with nothing said of how it was made.
 *
 * What `notesIn` reads and `installIndex`/`carryIndex` write: an index the
 * engine built, or one shifted across a keystroke, is complete on its own.
 */
interface Dated {
  text: string;
  index: readonly NoteSpan[];
}

/**
 * What `notesIn` answers for a text the engine's index has not described yet.
 *
 * Frozen and shared, so a caller that reads it pays nothing and a caller that
 * pushes to it fails loudly rather than poisoning the next reader.
 */
const EMPTY: readonly NoteSpan[] = Object.freeze([]);

/**
 * Told when the engine's index installs, with the text it describes (#443).
 *
 * The generation answers "is what I hold still the index"; this answers "the
 * index is here, draw what was drawn from the pending empty list" — the
 * default window, the notes pane, the context bar. `installIndex` is the only
 * event: `carryIndex` shifts rows for a keystroke, and a keystroke is already a
 * transaction everything redraws on.
 */
type IndexTold = (text: string) => void;
const INDEX_TOLD = new Set<IndexTold>();

/** Register a listener for the engine's index landing; the returned function withdraws it. */
export function onIndexInstall(told: IndexTold): () => void {
  INDEX_TOLD.add(told);
  return () => {
    INDEX_TOLD.delete(told);
  };
}

/**
 * Put the engine's index into the slot (#238, #443): the rows `indexmirror.ts`
 * holds for `doc`. Every `notesIn` on the same text then reads them, and every
 * listener of `onIndexInstall` hears the text the answer is about.
 *
 * The caller vouches that `index` is the index of `doc`; `note_oracle.rs` is
 * what vouches that the engine's rows are the ones the retired TypeScript walk
 * was recorded giving, and `noteindex.rs`'s own tests hold the incremental
 * answers to a fresh parse.
 */
export function installIndex(doc: string, index: NoteSpan[]): void {
  NOTE_INDEX = { text: doc, index: Object.freeze(index) };
  INDEX_GENERATION += 1;
  for (const told of [...INDEX_TOLD]) told(doc);
}

/**
 * Which index is installed, as a number that changes whenever one is.
 *
 * A reader that caches a list built from the rows for a text (`narrowing.ts`)
 * has to know when the engine's answer replaced the pending empty list for the
 * same text: the text did not change, and the rows did.
 */
export function indexGeneration(): number {
  return INDEX_GENERATION;
}

/**
 * Has the engine's index described this text (#443)?
 *
 * False while the answer is still out (or after a request failed), when
 * `notesIn` answers the pending empty list. That is not the same claim as "a
 * document with no notes": a notes box drawn from it has no bodies yet, and a
 * reader that treats the two alike says "no notes here" about a sefer full of
 * them — and, worse, refuses the writer's keystrokes in that box.
 */
export function indexDescribes(doc: string): boolean {
  return NOTE_INDEX?.text === doc;
}

/**
 * *The note index landed — draw the notes surfaces again.* (#443)
 *
 * The engine's answer arrives a round trip after the document opens and changes
 * no text, so the surfaces built from the pending empty rows — the notes pane,
 * every box narrowed to a list of notes, the context bar's Notes tab — are told
 * to redraw by one transaction carrying this effect. Nothing else uses it.
 */
export const noteIndexLanded = StateEffect.define<null>();

/** One change, in the coordinates of the text before it. */
export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

/**
 * Characters an edit may add or remove and still leave every note where it
 * was: letters, marks, digits, spaces and the punctuation prose is made of.
 * Everything else (`#`, brackets, quotes, `\`, `$`, `*`, `_`, `/`, `<`, `=`,
 * `@` …) can open or close markup, so an edit carrying one is not shifted.
 */
const PROSE = /^[\p{L}\p{M}\p{N}\s.,;:!?'‘’“”„–—־׳״%-]*$/u;
/** What an identifier is made of, `-` and `_` included as Typst has them. */
const IDENT = /[\p{L}\p{M}\p{N}_-]/u;

/** Whether the word around `[a, b)` of `text` is, or could become, a call. */
function touchesCall(text: string, a: number, b: number): boolean {
  let lo = a;
  while (lo > 0 && IDENT.test(text[lo - 1])) lo--;
  let hi = b;
  while (hi < text.length && IDENT.test(text[hi])) hi++;
  return text[lo - 1] === "#" || "[(.".includes(text[hi] ?? " ");
}

/** Whether `[a, b)` (or, when empty, the point `a`) reaches into the characters `[lo, hi)`. */
function reaches(a: number, b: number, lo: number, hi: number): boolean {
  return a === b ? lo < a && a < hi : a < hi && b > lo;
}

/**
 * The index of the text after `edits`, worked out from the index before them
 * without reading the text again, or `null` when an edit could have changed
 * what is a note (#238).
 *
 * This is the keystroke between the engine's answers: a letter typed in prose
 * or in a note's body moves every offset after it and lengthens the body it is
 * in, and nothing else. An edit is not shifted when it adds or removes a markup
 * character, reaches into a note's head (`#הערה(…)[`), closing bracket or
 * deferred body's head, touches a word that a `#` precedes or a bracket
 * follows, or types at the end of a note that runs off the end of the text.
 * The caller then reads empty (`EMPTY`) until the engine's answer lands.
 *
 * `edits` apply one after another, each in the coordinates the one before it
 * left (`indexmirror.editsOf` gives them that way). `noteshift.test.mjs` holds
 * this to the engine's recorded rows over `note_oracle`'s corpus.
 */
export function shiftIndex(
  before: string,
  index: readonly NoteSpan[],
  edits: readonly TextEdit[],
  after: string,
): NoteSpan[] | null {
  let text = before;
  const spans = index.map((s) => ({
    ...s,
    deferred: s.deferred && { ...s.deferred },
  }));
  for (const [i, { from: a, to: b, insert }] of edits.entries()) {
    if (!PROSE.test(insert) || !PROSE.test(text.slice(a, b))) return null;
    // The last edit leaves `after` itself, so a keystroke builds no text.
    const last = i === edits.length - 1;
    if (last && after.length !== text.length + insert.length - (b - a)) return null;
    const next = last ? after : text.slice(0, a) + insert + text.slice(b);
    // A raw block's fence, an escape and a comment's slashes change meaning
    // when what stands between them, or next to them, changes.
    if (/[`\\/]/.test((text[a - 1] ?? "") + (text[b] ?? ""))) return null;
    // A line break ends a `//` comment, so one typed or deleted on a line
    // with a slash before it can bring markup out of the comment or into it.
    const line = text.slice(text.lastIndexOf("\n", a - 1) + 1, a);
    if ((insert + text.slice(a, b)).includes("\n") && line.includes("/")) return null;
    if (touchesCall(text, a, b) || touchesCall(next, a, a + insert.length)) return null;
    for (const s of spans) {
      const heads: [number, number][] = !s.hasBody
        ? [[s.from, s.to]]
        : s.deferred
          ? [
              [s.from, s.to],
              [s.deferred.defFrom, s.bodyFrom],
              [s.bodyTo, s.deferred.defTo],
            ]
          : [
              [s.from, s.bodyFrom],
              [s.bodyTo, s.to],
            ];
      if (heads.some(([lo, hi]) => reaches(a, b, lo, hi))) return null;
      if (s.to === text.length && b === text.length) return null;
      // Offsets inside what was removed would have nowhere to go.
      const all = [s.from, s.to, s.bodyFrom, s.bodyTo];
      if (s.deferred) all.push(s.deferred.defFrom, s.deferred.defTo);
      if (all.some((p) => a < p && p < b)) return null;
    }
    const delta = insert.length - (b - a);
    // An edit at a boundary lands on the side the text it adds belongs to: a
    // letter typed at a marker's `#` goes before the note, one typed before a
    // `]` into the body, one typed after a `]` or `[` outside or inside it.
    // (Nothing lies strictly inside `(a, b)`.)
    const right = (p: number) => (p >= b ? p + delta : p);
    const left = (p: number) => (p > a ? p + delta : p);
    for (const s of spans) {
      s.from = right(s.from);
      s.to = left(s.to);
      s.bodyFrom = left(s.bodyFrom);
      s.bodyTo = s.hasBody ? right(s.bodyTo) : left(s.bodyTo);
      if (s.deferred) {
        s.deferred.defFrom = right(s.deferred.defFrom);
        s.deferred.defTo = left(s.deferred.defTo);
      }
    }
    text = next;
  }
  if (text.length !== after.length) return null;
  for (const s of spans) s.text = s.hasBody ? after.slice(s.bodyFrom, s.bodyTo) : "";
  return spans;
}

/**
 * Carry the installed index across `edits` when `shiftIndex` can (#238): the
 * keystroke's `notesIn` then reads it, until the engine's answer for the same
 * text replaces it. True when it did.
 */
export function carryIndex(before: string, edits: readonly TextEdit[], after: string): boolean {
  if (NOTE_INDEX?.text !== before) return false;
  const shifted = shiftIndex(before, NOTE_INDEX.index, edits, after);
  if (!shifted) return false;
  NOTE_INDEX = { text: after, index: Object.freeze(shifted) };
  // The generation is *not* bumped here: it says "the answer for this very
  // text is another answer" (#443), which is what `installIndex` does. A shift
  // describes a new text, and every reader that caches by text already sees
  // that. Bumping it here made every keystroke look like an index landing, and
  // `proseMode` and `hiding` both redraw the whole sefer for one of those.
  return true;
}

/**
 * The notes of `doc`, in reading order — the engine's index, once it has
 * described this text (#238, #443).
 *
 * A miss answers `EMPTY`: the pending state. There is no second walk here; the
 * engine is the only implementation, and `indexmirror.ts` is what brings its
 * answer. A caller that cannot show an empty list for one round trip (the notes
 * pane, the tier a key writes, a narrowed notes box after an edit the shift
 * refused) needs a pending state of its own, named in the report rather than
 * papered over with a guess.
 */
export function notesIn(doc: string): readonly NoteSpan[] {
  if (NOTE_INDEX?.text === doc) return NOTE_INDEX.index;
  return EMPTY;
}

/**
 * The marker each note actually printed, or `null` where the page cannot say.
 *
 * One entry per note, in the order given. This is the client half of
 * `engine/src/notemarks.rs`: the engine hands back every marker the layout
 * printed paired with the offset of the prose beside it, and has no idea which
 * of those pairs is a note. This does, because it is holding the scan.
 *
 * # Why the innermost note wins
 *
 * A note written inside another note's prose sits **inside its parent's body
 * range**, textually — `#הערה[אבג#הערה_בדרגה(2)[דהו]]` has the outer body
 * covering the inner call and everything in it. So an offset in `דהו` is inside
 * two notes, and only the deeper one printed a marker beside it. Matching
 * against the first containing note would give the tier-2 note's marker to its
 * parent and lose the parent's own.
 *
 * # Why the earliest offset wins
 *
 * An entry prints its marker and then its body from the beginning, so the pair
 * that lands on a note's *first* words is the one the entry made. The marker
 * printed in the prose is followed by whatever comes after the note — usually
 * ordinary text, which is inside no body and drops out here — but inside a
 * parent's body it is followed by the rest of that parent, which is a real pair
 * about the wrong note. It is always later than the parent's own first word, so
 * taking the earliest settles it without a rule about which kind of pair this is.
 *
 * # Why a missing marker is not filled in
 *
 * A note whose body is empty prints a marker over nothing, so there is no prose
 * to pair with and no honest answer. It comes back `null` and the drawer falls
 * back to counting. The one thing this must never do is produce a plausible
 * number, which is the failure this whole path exists to end.
 */
export function markersFor(
  items: readonly NoteSpan[],
  marks: readonly NoteMarker[],
): (string | null)[] {
  const out: (string | null)[] = new Array(items.length).fill(null);
  if (!marks.length || !items.length) return out;

  // A sweep over the notes' body ranges and the marks, rather than asking every
  // note about every mark: the notes box redraws on a keystroke in a sefer with
  // thousands of notes, and the cross-product of the two lists was tens of
  // millions of comparisons on every redraw. Bodies nest or stand apart, so
  // the innermost note at a point is the deepest active range; the heap holds
  // the active ones by depth (then by position in `items`, which keeps the
  // first answer when two somehow tie). Expired notes are dropped lazily as
  // they reach the top. The result is the same answer as the pairwise scan:
  // the deepest note containing the mark, and its earliest mark.
  const depth = new Float64Array(items.length);
  const bodyFrom = new Float64Array(items.length);
  const bodyTo = new Float64Array(items.length);
  const starts: number[] = [];
  for (let i = 0; i < items.length; i++) {
    const n = items[i];
    depth[i] = n.depth;
    bodyFrom[i] = n.bodyFrom;
    bodyTo[i] = n.bodyTo;
    if (n.hasBody) starts.push(i);
  }
  starts.sort((a, b) => bodyFrom[a] - bodyFrom[b] || a - b);
  const queries = marks.map((mark, j) => ({ at: mark.at, j })).sort((a, b) => a.at - b.at || a.j - b.j);

  /** Max-heap of note indices: deeper first, then the earlier note. */
  const heap: number[] = [];
  const before = (a: number, b: number): boolean =>
    depth[a] > depth[b] || (depth[a] === depth[b] && a < b);
  const push = (i: number) => {
    let k = heap.length;
    heap.push(i);
    while (k > 0) {
      const up = (k - 1) >> 1;
      if (!before(heap[k], heap[up])) break;
      [heap[k], heap[up]] = [heap[up], heap[k]];
      k = up;
    }
  };
  const pop = () => {
    const last = heap.pop()!;
    if (!heap.length) return;
    heap[0] = last;
    let k = 0;
    for (;;) {
      const l = k * 2 + 1;
      const r = l + 1;
      let top = k;
      if (l < heap.length && before(heap[l], heap[top])) top = l;
      if (r < heap.length && before(heap[r], heap[top])) top = r;
      if (top === k) break;
      [heap[k], heap[top]] = [heap[top], heap[k]];
      k = top;
    }
  };

  let next = 0;
  for (const { at, j } of queries) {
    while (next < starts.length && bodyFrom[starts[next]] <= at) push(starts[next++]);
    while (heap.length && bodyTo[heap[0]] <= at) pop();
    if (!heap.length) continue;
    const i = heap[0];
    // Marks are visited by position, so the first one a note receives is its
    // earliest; a later mark at the same offset does not displace it.
    if (out[i] === null) out[i] = marks[j].marker;
  }
  return out;
}

/**
 * The body of a note that is still being typed.
 *
 * `spans.ts` gives a call no body until its bracket closes, which is the right
 * answer for a renderer and the wrong one for a list: a half-typed note is the
 * ordinary state of the document a writer is looking at, and dropping it out of
 * the pane mid-word is how a pane teaches people not to trust it. Whether the
 * bracket closed is still `spans.ts`'s answer — `closes` — and not a second
 * opinion about it.
 */
export function unclosedBody(s: Scan, n: Node): { from: number; to: number } | null {
  let at = n.to;
  while (s.text[at] === " " || s.text[at] === "\t") at++;
  if (s.text[at] !== "[" || s.closes.has(at)) return null;
  return { from: at + 1, to: s.text.length };
}

/**
// `canParaInNote` and `paraInNote` were here. Whether a paragraph break may go
// in at a caret — a blank line inside a note's body, and only there — is the
// engine's `noteflow` operation `para-in-note` now (#444); the structure
// registry asks it through `edits.ts`.

/**
 * The innermost note at `pos`, if any.
 *
 * Either end counts: the marker in the prose and the `#גוף_הערה` at the end of
 * the file are two views of one note, and a right-click on either of them is
 * pointing at the same thing.
 */
export function noteAt(doc: string, pos: number): NoteSpan | null {
  let best: NoteSpan | null = null;
  for (const n of notesIn(doc)) {
    const here =
      (n.from <= pos && pos <= n.to) ||
      (n.hasBody && n.bodyFrom <= pos && pos <= n.bodyTo) ||
      (!!n.deferred && n.deferred.defFrom >= 0 && n.deferred.defFrom <= pos && pos <= n.deferred.defTo);
    if (here && (!best || n.depth > best.depth || (n.depth === best.depth && n.from > best.from))) {
      best = n;
    }
  }
  return best;
}

/**
 * Delete a note and its marker, leaving the surrounding prose joined up.
 *
 * A deferred note is deleted from both ends. Taking the marker alone would
 * leave the prose behind as an orphan — a paragraph at the end of the file that
 * prints nowhere — which is a worse document than the one the writer asked to
 * be rid of.
 */
export function deleteNote(doc: string, note: NoteSpan): { text: string; caret: number } {
  if (note.deferred) {
    const { refs, defs } = scanDeferred(doc);
    const ref = refs.find((r) => r.from === note.from);
    if (!ref) return { text: doc, caret: note.from };
    return removePair(doc, ref, defs.find((d) => d.name === ref.name) ?? null);
  }
  return { text: doc.slice(0, note.from) + doc.slice(note.to), caret: note.from };
}

/**
 * Does the document already end with (or contain) this scaffolding line?
 *
 * Asked in **both spellings**, because the document may be written in either
 * and this decides whether to add the line again. An English document holding
 * `#endnotes()` answered "no" to `#הערות_בסוף` and got a second dump call in
 * the other language — two apparatus footers, one document, and the second one
 * printing the notes a second time.
 */
export function hasLine(doc: string, line: string): boolean {
  const head = line.split("(")[0].trim();
  if (!head) return false;
  // A command name ends where the identifier ends: `#הערות_בסוף_צד` is a
  // different call from `#הערות_בסוף`, and `#endnotes_side` from `#endnotes`.
  const hasCommand = (name: string) =>
    new RegExp(
      `(?:^|[^\\p{L}\\p{N}_-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_-])`,
      "u",
    ).test(doc);
  return (
    hasCommand(head) ||
    hasCommand(translated(head, "he")) ||
    hasCommand(translated(head, "en"))
  );
}

/**
 * Every line a destination needs before its notes will print, in order.
 *
 * Two of them, and forgetting either is the same failure — *collected and never
 * rendered*, the one this application has performed on its own writers twice and
 * then reported back to them as a lint:
 *
 *   - **the placement.** A destination is a stream and a stream has to be told
 *     where it prints. `#ערוץ("סוף", מיקום: "סוף")` is that, and it is written
 *     once per document rather than once per note — which is the whole payoff of
 *     the model, because moving three hundred haaros to the back is then this
 *     one word.
 *   - **the dump call.** A stream that is not at the page foot is *collected*,
 *     and collected notes print where `#הצג_אזור` asks for them and nowhere
 *     else.
 *
 * The page foot needs neither: the default channel already lives there, which is
 * why `pickLine` writes a bare `#הערה[…]` for it.
 *
 * **Derived from `PLACEMENTS`, not hand-listed.** The engine validates a
 * placement against `_ch_places` and panics on one it does not know, so a line
 * written for a destination the engine cannot yet place would stop the compile
 * rather than move a note. `PLACEMENTS` is this side's copy of that set, held
 * against the prelude in both directions by `enginefacts.test.mjs` — so this
 * grows a destination the day the engine does, and refuses to write markup the
 * engine would reject in the meantime. `channels.caveatsFor` is what tells the
 * writer, in words, that the destination is not placed yet.
 */
export function destinationLines(
  pick: NotePick,
  lang: "he" | "en" = "he",
  /**
   * Where the region prints, for a pick that names one — `channels.
   * regionPlacement` against the document, or the placement a preset is about
   * to declare.
   *
   * It decides whether the region needs a dump call at all, and getting it
   * wrong is wrong in both directions: a region at the page foot is painted by
   * the page furniture, so calling for it renders its notes a second time, and
   * a region anywhere else prints only where it is called for.
   */
  regionPlace: Placement = "רגל",
): { head: string[]; tail: string[] } {
  const name = destinationChannelName(pick, lang);
  if (!name) return { head: [], tail: [] };
  const place = pick.dest === "region" ? null : destinationOf(pick.dest).channel;
  // A region is declared in the page-layout surface and carries its own
  // placement; this only makes sure the block gets printed.
  if (pick.dest === "region") {
    return { head: [], tail: regionPlace === "רגל" ? [] : [showRegionLine(name, lang)] };
  }
  if (!place || place === "רגל") return { head: [], tail: [] };
  if (!(PLACEMENTS as readonly string[]).includes(place)) return { head: [], tail: [] };
  return {
    head: [channelLine(name, { placement: place as (typeof PLACEMENTS)[number] }, lang)],
    tail: [showRegionLine(name, lang)],
  };
}

/**
 * Add whatever a destination needs, if the document has not got it already.
 *
 * Separate from `applyPick` because **inserting a note is not the only way a
 * document acquires one.** Right-clicking a footnote and sending it to the back
 * produced a stream with nothing printing it — the same failure by a different
 * door — so the conversion path runs this too, and there is one answer to "what
 * does this destination need" rather than one per entry point.
 *
 * A preset's region comes first, because the dump call for a region the document
 * has not declared is a call naming nothing.
 */
export function scaffold(
  doc: string,
  caret: number,
  pick: NotePick,
  /** What the page direction says, for a document that has said nothing yet. */
  _whenSilent: "he" | "en" = "he",
  /** The preset this pick came from, when it came from one. */
  preset: Preset | null = null,
  /**
   * The marker that was actually written, when it was not the pick's own.
   *
   * The collecting commands — `#הערתסיום`, `#מדור_א…ז` — are still in the
   * registry and still work, and each needs a dump call of its own or its prose
   * is collected and never printed. `apparatus.dumpFor` is the one place that
   * knows which, and the lint reads the same rules from the other side: a writer
   * who reaches for one of these by name gets the command they asked for *and*
   * the call that renders it, rather than the command they asked for and a
   * warning about it.
   */
  marker: string | null = null,
): { text: string; caret: number } {
  // Every string a destination writes is spelt in the *document's* language, not
  // in the one this table happens to be written in. A scaffolding line is source
  // the writer has to read and edit, and Hebrew lines wrapped around an English
  // document is the report *"everything is coming in in Hebrew"* with the
  // application doing the inserting.
  //
  // Derived from the document rather than passed in, for the reason `insertionAt`
  // gives about the same decision: the callers forgot the mode three separate
  // times in one day, and there is no version of "each surface remembers" that
  // survives a fourth surface.
  const lang = docLangAt(doc, caret);
  const made = preset ? presetLines(preset, lang) : { head: [], tail: [] };
  // A preset declares its region in this same act, so its placement is the one
  // to ask about — the document does not carry it yet.
  const rgPlace =
    preset?.makes?.placement ?? (pick.region ? regionPlacement(doc, pick.region) : "רגל");
  const needed = destinationLines(pick, lang, rgPlace);
  let text = doc;

  // First line of the file, before anything else: a `#ערוץ` line is read with
  // `.final()` and may sit anywhere, but a region declaration is not, and a
  // reader looks for a document's apparatus at the top either way.
  for (const line of [...made.head, ...needed.head].reverse()) {
    if (scaffoldPresent(text, line)) continue;
    text = line + "\n\n" + text;
    caret += line.length + 2;
  }

  const named = marker ? (commandAt(marker)?.name ?? null) : null;
  const legacy = named ? dumpFor(canonicalName(named), lang) : null;
  for (const line of [...made.tail, ...needed.tail, ...(legacy ? [legacy] : [])]) {
    if (scaffoldPresent(text, line)) continue;
    text = text.replace(/\s*$/, "") + "\n\n" + line + "\n";
  }
  return { text, caret };
}

/**
 * Is this destination's block already printed somewhere in the document?
 *
 * Asked of the *region*, not of the line, because `hasLine` compares command
 * names and a document with two regions has two `#הצג_אזור` calls that differ
 * only in their argument. Answering "yes, there is a dump call" for the wrong
 * one is the collected-and-never-rendered failure with an alibi.
 */
export function regionShown(doc: string, name: string): boolean {
  return regionsShownIn(doc).some((r) => r.region === name);
}

/**
 * Does the document already carry this scaffolding line?
 *
 * **By the call it is, not by the command it starts with.** `hasLine` compares
 * command *names*, which is right for `#הערות_בסוף()` — there is one of those
 * per document — and wrong for every line this model writes, because they all
 * name something: a document with notes at the back and notes at the end of each
 * section wants **two** `#ערוץ` lines and two `#הצג_אזור` calls, differing only
 * in their argument.
 *
 * Asked the loose way, the second destination got no placement line and no dump
 * call: its notes were collected into a stream the engine had never been told
 * where to print, and never rendered. That is the failure this application has
 * performed on its own writers twice already, arriving a third time through the
 * one function whose job is to prevent it.
 *
 * Both spellings, because the document may be written in either.
 */
function scaffoldPresent(doc: string, line: string): boolean {
  const command = commandAt(line)?.name;
  // The argument's string literal, read off the scan rather than a regex over
  // quotes: inside a `[…]` body a `"` is a gershayim, not a delimiter (#304).
  const str = scanSpans(line).strings[0];
  const name = str ? line.slice(str.from, str.to) : undefined;
  if (!command) return false;
  // A call with no name is a whole-document line — the legacy dump calls — and
  // one of those per document is the answer `hasLine` was written for.
  if (name === undefined) return hasLine(doc, line);
  return declarationsIn(doc, canonicalName(command)).some((d) => d.name === name);
}

/**
 * The destinations a note that already exists could be sent to instead.
 *
 * The right-click menu's list, and it is the whole conversion story now: a note
 * does not change *command* to move, it changes **argument**. `#הערתסיום`,
 * `#מדור_א` and `#הערת_גיליון` were eighteen commands for what is one command
 * and one word, and offering a writer a list of near-identical Hebrew names was
 * the original complaint this work answers.
 *
 * Its own destination is excluded, because a conversion that changes nothing is
 * a menu item that lies. The regions come from the document, so the list is the
 * *document's* rather than a fixed menu.
 */
export function destinationTargets(doc: string, note: NoteSpan): NotePick[] {
  const own = noteDestination(doc, note);
  const out: NotePick[] = [];
  for (const d of ["foot", "end", "section", "side", "file"] as const) {
    if (own.dest === d) continue;
    out.push({ dest: d, region: null });
  }
  for (const r of regionsIn(doc)) {
    if (own.dest === "region" && own.region === r.name) continue;
    out.push({ dest: "region", region: r.name });
  }
  return out;
}

/**
 * Where a note in the document is printing now.
 *
 * Off the note's own call, through the one reader — `channels.pickFor` — rather
 * than by a second parse of the same markup here. `NoteSpan` already carries the
 * series the note is numbered in for the same reason.
 */
export function noteDestination(doc: string, note: NoteSpan): NotePick {
  const n = scanSpans(doc).byStart.get(note.from);
  const args = n?.args ? doc.slice(n.args.from, n.args.to) : "";
  return pickFor(note.command, args);
}

/**
 * Send an existing note to a different destination, keeping its prose.
 *
 * The argument changes and the command does not, which is the difference between
 * this model and the eighteen it replaced: a note is `#הערה[…]` wherever it
 * prints, so moving it is an edit to one word and never a retype.
 *
 * For a deferred note the prose does not move either — what changes is the
 * marker, because the marker is the whole of where a deferred note prints.
 */
export function retargetNote(
  doc: string,
  note: NoteSpan,
  pick: NotePick,
  _whenSilent: "he" | "en" = "he",
): { text: string; caret: number } {
  const lang = docLangAt(doc, note.from);
  if (note.deferred) {
    const ref = scanDeferred(doc).refs.find((r) => r.from === note.from);
    if (!ref) return { text: doc, caret: note.from };
    // The destination rides on the marker as a named argument, so moving a
    // deferred note is a rewrite of one argument in `rest` and nothing else —
    // the prose at the end of the file is not touched, and the note keeps its
    // layout, its name and every other argument it was carrying.
    const kind = ref.kind ?? DEFAULT_NOTE_KIND[ref.lang];
    // A legacy kind names its destination by itself (`סוג: הערתסיום`), and the
    // foot has no channel argument to say otherwise. Moving such a note to the
    // foot therefore has to drop the kind, or the edit changes nothing.
    const command =
      pick.dest === "foot" && pickFor(kind, "").dest !== "foot"
        ? DEFAULT_NOTE_KIND[ref.lang]
        : kind;
    return retargetRef(doc, ref, command, destRest(ref.rest, pick, lang));
  }
  // An inline note keeps its command (a tier command included), every other
  // argument and its body: only the destination arguments change, through the
  // same `destRest` the deferred path uses (#485). `pickLine` would have
  // rewritten the marker as a plain `#הערה` and dropped both.
  const n = scanSpans(doc).byStart.get(note.from);
  const body = doc.slice(note.bodyFrom, note.bodyTo);
  const lead = n ? doc.slice(n.from, n.nameFrom) : "#";
  const written = n ? doc.slice(n.nameFrom, n.nameTo) : note.command;
  const args = n?.args ? doc.slice(n.args.from, n.args.to) : "";
  // As in the deferred branch: a command whose own name says it prints at the
  // back or the side has to give way when sent to the foot, because the foot is
  // the absence of a channel argument.
  const command =
    pick.dest === "foot" && pickFor(written, "").dest !== "foot"
      ? DEFAULT_NOTE_KIND[lang]
      : written;
  const rest = destRest(args, pick, lang);
  const replacement = `${lead}${command}${rest ? `(${rest})` : ""}[${body}]`;
  return {
    text: doc.slice(0, note.from) + replacement + doc.slice(note.to),
    caret: note.from + replacement.length - 1,
  };
}

/**
 * A deferred marker's other arguments, with its destination replaced.
 *
 * `deferred.ts` deliberately does not know the destination vocabulary — a second
 * module knowing it is how two spellings of one rule get written — so it hands
 * back `rest` verbatim and this puts the one argument back, through
 * `channels.destinationArg`, which is the only thing that spells it.
 */
/** The arguments that say where a note prints, either spelling. */
const DEST_ARGS = ["ערוץ", "channel", "אזור", "region"];

function destRest(rest: string, pick: NotePick, lang: "he" | "en"): string {
  // Split into arguments with `spans`, not with a regex over commas and quotes:
  // a channel named in a content body or a string is not an argument (#304).
  //
  // The destination the note already carries gives the spelling back: its own
  // argument name (`channel:` or `ערוץ:`) is the language this note is written
  // in, one fact rather than a guess from the document. An English note sent
  // somewhere else stays English even when the language answer has not landed.
  let wrote = lang;
  const kept: string[] = [];
  for (const g of splitArgsRaw(rest, 0, rest.length)) {
    const colon = topLevelColon(rest, g.from, g.to);
    const key = colon < 0 ? null : rest.slice(g.from, colon).trim();
    if (key !== null && DEST_ARGS.includes(key)) {
      wrote = key === "channel" || key === "region" ? "en" : "he";
      continue;
    }
    const raw = rest.slice(g.from, g.to).trim();
    if (raw) kept.push(raw);
  }
  return [...kept, destinationArg(pick, wrote)].filter(Boolean).join(", ");
}

/**
 * The note's marker as this pick spells it, before the engine's `insertedit plan`
 * has had it.
 *
 * A pick is built in the target language rather than translated into it, and
 * that is not a shortcut: a **region's name is the writer's own word**, and
 * `translated` localises whole string values on purpose — so a note sent to
 * `#הערה(אזור: "מקורות")` would have come out `#fnote(region: "Sources")`,
 * naming a region that does not exist. A marker handed in from a toolbar is a
 * snippet of ours and still goes through the table.
 *
 * One function, because `applyPick` writes this marker and `applyNotePick` asks
 * the engine about the very same string before it does (`snippetAtNow`): two
 * spellings would warm the shelf under a key whose answer is about other text.
 */
function noteChosen(doc: string, selectionFrom: number, pick: NotePick, sel: { marker?: string } = {}): string {
  const lang = docLangAt(doc, selectionFrom);
  return sel.marker ? translated(sel.marker, lang) : pickLine(pick, lang);
}

/**
 * The marker `applyPick` splices, after the deferred rewrite when the body is
 * filed elsewhere.
 *
 * The deferred name comes from the document (`nextName`), so this is a pure
 * function of the same arguments `applyPick` takes — which is what lets a
 * caller that can await ask the engine about it first.
 */
export function noteMarker(
  doc: string,
  selectionFrom: number,
  pick: NotePick,
  sel: { marker?: string } = {},
  deferred = false,
): string {
  const chosen = noteChosen(doc, selectionFrom, pick, sel);
  return deferred ? (deferSnippet(chosen, nextName(doc))?.marker ?? chosen) : chosen;
}

/**
 * Write a note into the document. The only place that does.
 *
 * Returns the new text plus where the caret should land.
 */
export function applyPick(
  doc: string,
  selectionFrom: number,
  pick: NotePick,
  deferred = false,
  /**
   * The writer's selection, when they had one.
   *
   * A toolbar button pressed with text selected wraps that text — which is what
   * every word processor does. Routing the toolbar through this producer would
   * have quietly dropped it, so the producer learns about selections instead.
   *
   * `marker` overrides what the pick would have written: a tiered note is the
   * same destination as an ordinary one and wants the same scaffolding, but not
   * the same command.
   *
   * With deferred bodies the selected text goes into the *body* at the end of the
   * file, not into the marker: the marker is a name, and there is nothing to wrap
   * there.
   */
  sel: { to?: number; text?: string; marker?: string } = {},
  /** What the page direction says, for a document that has said nothing yet. */
  _whenSilent: "he" | "en" = "he",
  /**
   * Whether the deferred bodies at the foot of the file are kept in one block
   * per apparatus.
   *
   * Threaded down to `fileNewBody` rather than read from a setting here, because
   * this module has never imported one — and because the option is only true
   * tomorrow if the *filing* knows about the blocks. A tidy that groups and an
   * insertion that appends is a setting that lies about itself the first time the
   * writer adds a note.
   */
  grouped = false,
  /** The preset this pick came from, whose region has to exist first. */
  preset: Preset | null = null,
  /** Where the prose goes in the file. See `deferred.BODY_HOMES`. */
  home: BodyHome = "file",
  /** The engine's `headingedit headings` answer for the text with the marker in it, when the caller awaited it. */
  heads: HeadingInfo[] | null = null,
): { text: string; caret: number; errand?: Errand } {
  const prepared = preparePick(doc, selectionFrom, pick, deferred, sel, _whenSilent, preset);
  let { text, caret } = prepared;
  // The body last, so it is filed *after* the destination's own scaffolding
  // rather than being pushed below it — and the caret follows the writer to it,
  // since the prose is what they are about to type.
  if (deferred) {
    const body = prepared.body;
    // The name, which is the whole reason `fileNewBody` takes one. Without it
    // `neighbours` has nothing to place this body relative to and falls through
    // to "after the last one", so bodies come out in the order they were created
    // rather than the order their markers are read in.
    const filed = fileNewBody(text, body.replace("|", ""), prepared.name, grouped, home, caret, undefined, heads);
    text = filed.text;
    // A body filed in a companion document is not in this text, so there is
    // nothing here for the caret to land on: it stays where the marker was
    // written, and `fileNewBody` says so by handing `near` straight back.
    caret = filed.errand ? filed.at : filed.at + body.indexOf("|");
    if (filed.errand) return { text, caret, errand: filed.errand };
  }

  return { text, caret };
}

/**
 * The text a pick writes before its body is filed, and the deferred body it
 * would file.
 *
 * Split out of `applyPick` because filing at the end of the section is the
 * engine's `headingedit headings` answer (#444), and the caller that can await
 * it (`applyNotePick`) has to ask about the text with the marker already in it,
 * then hand the answer back to the synchronous one-string-in producer.
 */
export function preparePick(
  doc: string,
  selectionFrom: number,
  pick: NotePick,
  deferred = false,
  sel: { to?: number; text?: string; marker?: string } = {},
  _whenSilent: "he" | "en" = "he",
  preset: Preset | null = null,
): { text: string; caret: number; name: string; body: string } {
  // Spelt in the document's language before anything else happens to it, so the
  // deferred pair, the caret arithmetic and `scaffold`'s own reading of the
  // document all see the string that is actually going in (`noteChosen`).
  const chosen = noteChosen(doc, selectionFrom, pick, sel);
  // Where the prose is written is orthogonal to where the note prints, so it is a
  // rewrite of the snippet rather than a seventh destination: the same six picks,
  // each available with the prose anywhere the writer keeps it.
  //
  // Named once and kept, because the body has to be filed *next to its own
  // marker* and cannot ask which name that was after the fact.
  const name = deferred ? nextName(doc) : "";
  const pair = deferred ? deferSnippet(chosen, name) : null;
  const taken = sel.text ?? "";
  const bare = pair ? pair.marker : chosen;
  // Through the same door every other insertion uses.
  //
  // `insertionAt` is the function that knows a document has *modes*: inside
  // `#רשימה(…)` or `#טבלה(…)` the caret is already in code, where a leading `#`
  // is not a hash but a syntax error, and an element spliced between two others
  // needs its comma. Every other command learned this when the insertion sweep
  // found 384 broken documents; the note path did not, because `plan`
  // short-circuits here — and 288 of 1,248 swept documents did not compile.
  //
  // Applied to the marker only, and deliberately. The `|` passes through
  // untouched — that is `insertionAt`'s contract — so the caret arithmetic below
  // is unchanged. The *body* is a different question: it is filed at top level,
  // which is never code mode, so putting it through here would add a comma to a
  // line that has no argument list.
  const snippet = snippetAt(doc, selectionFrom, sel.to ?? selectionFrom, bare);
  const filled = pair ? snippet : snippet.replace("|", taken + "|");
  const caretInSnippet = filled.indexOf("|");
  const clean = filled.replace("|", "");

  const to = Math.max(selectionFrom, sel.to ?? selectionFrom);
  let text = doc.slice(0, selectionFrom) + clean + doc.slice(to);
  let caret = selectionFrom + (caretInSnippet < 0 ? clean.length : caretInSnippet);

  ({ text, caret } = scaffold(text, caret, pick, _whenSilent, preset, sel.marker ?? null));
  return { text, caret, name, body: pair ? pair.body.replace("|", taken + "|") : "" };
}
