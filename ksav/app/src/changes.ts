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
import { StateEffect, StateField, RangeSet } from "@codemirror/state";
import type { EditorState, Text, Transaction } from "@codemirror/state";
import { lineHunksOf, linesOf } from "./diff";
import type { Hunk, Lines, Shared } from "./diff";

export interface ChangeState {
  /** What the document looked like at the baseline, or null when there is none. */
  baseline: string | null;
  /** The baseline split into lines, cached so no keystroke re-splits it. */
  baselineLines: Lines | null;
  /** How many lines the baseline and the document share at each end. */
  shared: Shared;
  hunks: Hunk[];
}

const EMPTY: ChangeState = {
  baseline: null,
  baselineLines: null,
  shared: { head: 0, tail: 0 },
  hunks: [],
};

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
 */
function docLines(doc: Text): Lines {
  const seen = new Map<number, string>();
  return {
    length: doc.lines,
    line(index) {
      let text = seen.get(index);
      if (text === undefined) seen.set(index, (text = doc.line(index + 1).text));
      return text;
    },
  };
}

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

export const changes = StateField.define<ChangeState>({
  create: () => EMPTY,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setBaseline)) {
        if (e.value === null) return EMPTY;
        const lines = linesOf(e.value.split("\n"));
        return {
          baseline: e.value,
          baselineLines: lines,
          ...lineHunksOf(lines, docLines(tr.state.doc)),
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
    if (tr.docChanged && value.baselineLines !== null) {
      return {
        ...value,
        ...lineHunksOf(value.baselineLines, docLines(tr.state.doc), stillShared(value.shared, tr)),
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
