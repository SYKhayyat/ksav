// The change gutter: what has moved since the last snapshot.
//
// The CodeMirror half of `diff.ts`. Same shape as `spell.ts` and
// `errorlines.ts` — an effect, a state field, decorations built from it —
// because a third mechanism for "mark something in the editor" would be a third
// mechanism to keep in step with prose mode's replace ranges.
//
// The baseline is the newest version-history snapshot rather than a git HEAD.
// That is not a compromise: "what did I change since Shabbos" is the question a
// bochur actually asks, and the snapshots are already being taken.

import { Decoration, EditorView, ViewPlugin, gutter, GutterMarker } from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { ChangeSet, StateEffect, StateField, RangeSet } from "@codemirror/state";
import type { EditorState, Text, Transaction } from "@codemirror/state";
import { lineHunksOf, linesOf } from "./diff";
import type { Hunk, LineDiff, Lines, Shared } from "./diff";

export interface ChangeState {
  /** What the document looked like at the baseline, or null when there is none. */
  baseline: string | null;
  /** The baseline split into lines, cached so no keystroke re-splits it. */
  baselineLines: Lines | null;
  /** Whether the baseline has this line anywhere in it. */
  baselineHas: (line: string) => boolean;
  /** How many lines the baseline and the document share at each end. */
  shared: Shared;
  /** How far apart the two were when that was last counted; null with no baseline. */
  counted: Counted | null;
  hunks: Hunk[];
}

/**
 * How far the document was from the baseline the last time a comparison
 * counted, and what has been typed since.
 *
 * It is what keeps a document that is past the comparison's reach from being
 * searched on every keystroke. Such a search reads its way into the document,
 * finds no script, and says what was already on the screen: the whole region
 * changed. Knowing how far past its reach the document was, and what has been
 * done to it since, is knowing whether it can have come back.
 */
interface Counted {
  /** Line edits between the baseline and the document, as `LineDiff.apart` counts them. */
  apart: number;
  /** How many lines the document had when that was counted. */
  lines: number;
  /** Every edit since, as one set of changes from that document to this one. */
  since: ChangeSet;
}

const EMPTY: ChangeState = {
  baseline: null,
  baselineLines: null,
  baselineHas: () => false,
  shared: { head: 0, tail: 0 },
  counted: null,
  hunks: [],
};

/**
 * Whether a document has a line, asked many times.
 *
 * Made when first asked and not when the baseline lands: most baselines are
 * never further from their document than a search reaches, and those are never
 * asked.
 */
function membership(lines: readonly string[]): (line: string) => boolean {
  let all: Set<string> | undefined;
  return (line) => (all ??= new Set(lines)).has(line);
}

/** Replace the baseline and recompute against the current document. */
export const setBaseline = StateEffect.define<string | null>();

/**
 * The document's lines, asked for one at a time.
 *
 * `Text` is a tree whose leaves already hold each line as a string, so a line
 * fetched this way is a lookup and not a copy — unlike `toString().split("\n")`,
 * which copies the document and then makes every line of it a second time.
 *
 * A lookup is a walk down the tree, and a comparison that has to search asks
 * for the same few hundred lines many times over, so a line is looked up once
 * per comparison and remembered.
 *
 * And a comparison that reads on — down the unchanged stretch between two
 * edits, or to either side of the one difference when a baseline lands — asks
 * for one line after another, which a walk down the tree each is the slow way
 * to answer: 1.75 ms for a 17,000-line stretch, of which 0.9 was the walking
 * down. So after {@link RUN} lines in a row have had to be fetched, the rest of
 * the block they are in is fetched in one pass along the leaves. A keystroke
 * that reads the three lines around itself never gets that far, and still
 * looks up those three and nothing else.
 */
function docLines(doc: Text): Lines {
  const blocks = new Map<number, (string | undefined)[]>();
  let last = -2;
  let run = 0;
  return {
    length: doc.lines,
    line(index) {
      const key = index >> BLOCK_BITS;
      let block = blocks.get(key);
      const have = block?.[index & BLOCK_MASK];
      if (have !== undefined) return have;
      if (!block) blocks.set(key, (block = new Array<string | undefined>(BLOCK)));
      const step = index - last;
      run = step === 1 || step === -1 ? run + 1 : 0;
      last = index;
      if (run < RUN) return (block[index & BLOCK_MASK] = doc.line(index + 1).text);
      const first = key << BLOCK_BITS;
      const cursor = doc.iterLines(first + 1, Math.min(doc.lines, first + BLOCK) + 1);
      for (let i = 0; !cursor.next().done; i++) block[i] = cursor.value;
      // Where the run will miss next is the line past this block's far end.
      last = step === 1 ? first + BLOCK - 1 : first;
      return block[index & BLOCK_MASK] as string;
    },
  };
}

/** Lines are remembered, and fetched once a run is seen, in blocks of 64. */
const BLOCK_BITS = 6;
const BLOCK = 1 << BLOCK_BITS;
const BLOCK_MASK = BLOCK - 1;
/** How many lines in a row have to be fetched before the reads are taken for a run. */
const RUN = 4;

/**
 * What is still known to be shared after an edit.
 *
 * The lines above the first one the transaction touched are the lines they were,
 * and so are the lines below the last one. Whatever of those matched the
 * baseline before still does — which is the whole of what a keystroke leaves
 * unknown: the lines it touched.
 */
function stillShared(shared: Shared, tr: Transaction): Shared {
  let first = Infinity;
  let last = 0;
  tr.changes.iterChangedRanges((from, to) => {
    first = Math.min(first, from);
    last = Math.max(last, to);
  });
  if (first === Infinity) return shared;
  const before = tr.startState.doc;
  return {
    head: Math.min(shared.head, before.lineAt(first).number - 1),
    tail: Math.min(shared.tail, before.lines - before.lineAt(last).number),
  };
}

/**
 * The fewest line edits the document can now be from the baseline.
 *
 * Line edits are the lines of both documents less twice the lines they have in
 * common, so the edits since the count can have brought the two closer in two
 * ways only. They can have taken lines away, which is the difference in length.
 * And they can have left a line that the baseline has: a line touched since
 * then is in common with the baseline only if the baseline has that line
 * somewhere, and is two line edits fewer if it is. A line typed that the
 * baseline has nowhere brings the document no closer, which is the ordinary
 * keystroke, and why the ordinary keystroke needs no search.
 *
 * That is a floor and not a count, and a floor is all a comparison needs to
 * know not to search. The changes are kept composed rather than added up as
 * they come, so a hundred keystrokes on one line are one touched line and not
 * a hundred.
 *
 * Every line touched is read again on every keystroke after it, so past
 * {@link LINES_REMEMBERED} of them the answer is that nothing is known, and
 * the comparison counts afresh — once, instead of a little more each time.
 */
function leastApart(
  counted: Counted,
  since: ChangeSet,
  now: Text,
  baselineHas: (line: string) => boolean,
): number {
  let touched = 0;
  let regained = 0;
  since.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    if (touched > LINES_REMEMBERED) return;
    const first = now.lineAt(fromB).number;
    const last = now.lineAt(toB).number;
    touched += last - first + 1;
    if (touched > LINES_REMEMBERED) return;
    for (let n = first; n <= last; n++) if (baselineHas(now.line(n).text)) regained++;
  });
  if (touched > LINES_REMEMBERED) return 0;
  return Math.max(counted.apart + (now.lines - counted.lines) - 2 * regained, 0);
}

const LINES_REMEMBERED = 128;

/** The field's half of a comparison: what was found, and what was counted when. */
function compared(found: LineDiff, doc: Text, before: Counted | null, since: ChangeSet | null) {
  const counted: Counted =
    found.apart === null && before && since
      ? { ...before, since }
      : { apart: found.apart ?? 0, lines: doc.lines, since: ChangeSet.empty(doc.length) };
  return { hunks: found.hunks, shared: found.shared, counted };
}

export const changes = StateField.define<ChangeState>({
  create: () => EMPTY,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setBaseline)) {
        if (e.value === null) return EMPTY;
        const split = e.value.split("\n");
        const lines = linesOf(split);
        return {
          baseline: e.value,
          baselineLines: lines,
          baselineHas: membership(split),
          ...compared(lineHunksOf(lines, docLines(tr.state.doc)), tr.state.doc, null, null),
        };
      }
    }
    // Recomputed on every document change rather than mapped through it. A hunk
    // is a *comparison*, not a range the writer placed: mapping the old answer
    // through an edit gives a plausible, wrong answer that drifts further from
    // the truth with every keystroke.
    //
    // What is carried from one edit to the next is not the answer but where to
    // start looking for it: the lines the edit did not touch, which matched the
    // baseline before and so still do. The comparison then reads the lines the
    // edit touched and the stretch between the first and last difference, and
    // nothing else — it is exact, and its cost follows the edit rather than the
    // size of the document (#244).
    //
    // The stretch between is read only when a search could succeed. A document
    // counted as further from the baseline than a search reaches stays out of
    // reach until what has been done to it since could have brought it back,
    // and until then the answer is known without reading anything: the region
    // changed.
    if (tr.docChanged && value.baselineLines !== null && value.counted !== null) {
      const doc = tr.state.doc;
      const since = value.counted.since.compose(tr.changes);
      const apart = leastApart(value.counted, since, doc, value.baselineHas);
      const known = { ...stillShared(value.shared, tr), apart };
      return {
        ...value,
        ...compared(lineHunksOf(value.baselineLines, docLines(doc), known), doc, value.counted, since),
      };
    }
    return value;
  },
});

/**
 * What each mark means, in the reader's language.
 *
 * Injected rather than looked up, for the reason `spellTooltip` gives: this
 * module keeps no opinion about the interface's language, and `main.ts` owns
 * `i18n`. Empty until the shell says otherwise, which is also what a test
 * without a shell sees.
 *
 * It exists at all because a coloured wedge in the margin is a claim nobody can
 * check. Three of them — green, blue, and a wedge for text that is no longer
 * there — and the inventory's note was simply *the change gutter's red wedge
 * means something exact and is unlabelled*.
 */
let nameKeys: Record<Hunk["kind"], string> | undefined;
let names: Partial<Record<Hunk["kind"], string>> = {};

/** Name the three marks. Called by the shell at boot and on a language change. */
export function nameMarks(
  said: Record<Hunk["kind"], string>,
  /** The keys beside them, so a language switch can re-render the marker.
   *
   *  The mark is built by CodeMirror and lands in the document's DOM, and it was
   *  one of the two strings still standing in Hebrew after a switch to English:
   *  `nameGutterMarks` handed `changes.ts` a *translated* string, so by the time
   *  the marker existed the key was gone and nothing could re-localise it. The
   *  keys are optional so a caller with a string from somewhere else still works.
   */
  keys?: Record<Hunk["kind"], string>,
): void {
  names = said;
  nameKeys = keys;
}

class ChangeMarker extends GutterMarker {
  constructor(readonly kind: Hunk["kind"]) {
    super();
  }
  eq(other: ChangeMarker) {
    return other.kind === this.kind;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = `cm-change-mark cm-change-${this.kind}`;
    const said = names[this.kind];
    if (said) el.title = said;
    // The attribute as well as the property: `localise` reads attributes, and a
    // CodeMirror-built node is never handed back to a builder that would know to
    // tag it.
    const key = nameKeys?.[this.kind];
    if (key) el.setAttribute("data-i18n-title", key);
    return el;
  }
}

const MARKERS: Record<Hunk["kind"], ChangeMarker> = {
  added: new ChangeMarker("added"),
  changed: new ChangeMarker("changed"),
  removed: new ChangeMarker("removed"),
};

/** The hunk covering a line, if any. */
export function hunkAtLine(state: EditorState, line: number): Hunk | null {
  return state.field(changes, false)?.hunks.find((h) => line >= h.from && line <= h.to) ?? null;
}

export const changeGutter = gutter({
  class: "cm-change-gutter",
  lineMarker(view, block) {
    const line = view.state.doc.lineAt(block.from).number;
    const hunk = hunkAtLine(view.state, line);
    return hunk ? MARKERS[hunk.kind] : null;
  },
  // Rebuilt when the comparison changes, and not otherwise.
  lineMarkerChange: (u) => u.state.field(changes, false) !== u.startState.field(changes, false),
  initialSpacer: () => MARKERS.added,
});

// A changed line also gets a faint background, so the change is visible when the
// gutter is scrolled out of view in the narrow layout.
const changedLine = Decoration.line({ class: "cm-changed-line" });

export const changeHighlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view.state);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.state.field(changes, false) !== u.startState.field(changes, false)) {
        this.decorations = build(u.state);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

function build(state: EditorState): DecorationSet {
  const hunks = state.field(changes, false)?.hunks ?? [];
  const total = state.doc.lines;
  const ranges = [];
  for (const h of hunks) {
    // `removed` is a marker with no text behind it: highlighting the line below
    // a deletion would claim that line changed, and it did not.
    if (h.kind === "removed") continue;
    for (let n = h.from; n <= Math.min(h.to, total); n++) {
      ranges.push(changedLine.range(state.doc.line(n).from));
    }
  }
  return ranges.length ? Decoration.set(ranges, true) : RangeSet.empty;
}
