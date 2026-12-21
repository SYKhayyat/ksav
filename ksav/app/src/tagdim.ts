// #85 — dim every line outside the tag the caret is in.
//
// Focus mode (`focus.ts`) dims outside the **paragraph**. This is the same idea one
// size up: it dims outside the **tag**, which answers a question a paragraph cannot —
// *"which `#הערה[` am I inside?"* — without a hover.
//
// # Three decisions, and the two that were mine to pick
//
// **The strength is a setting, not a constant.** Dimming is calibrated for code. In a
// Hebrew sefer a long line is *already* hard — RTL, Latin in the middle, gershayim,
// foreign phrases — and dimming most of the screen adds a second burden to a reader
// who is carrying the first. Focus mode is what you turn on when you want to be
// *elsewhere*; this is for when you are working inside a note and want the rest of
// the apparatus present but quiet. One mechanism, two numbers.
//
// **There are levels, and they come from nesting rather than from a setting.** A caret
// three notes deep sits inside three tags. The lines of the *middle* one are outside
// the caret's tag but inside an enclosing one, and they should not be as faint as the
// lines outside every tag — otherwise the block you are in loses its shape at exactly
// the depth where the shape matters. So the fade is graded by how many enclosing tags
// a line has, relative to how many the caret has.
//
// **With focus mode as well, both are satisfied.** The caret's paragraph is inside the
// caret's tag, so the intersection is the paragraph: focus mode stays the strong rule
// and this is the weak one, and neither needs to know about the other.
//
// # Why it costs nothing while it is off
//
// `strength === 0` returns an empty set, and an empty `DecorationSet` skips the whole
// block.
//
// # What it may cost while it is on
//
// It is on by default and it runs on every keystroke **and every caret move**, so it
// may not do anything that grows with the document on a caret move, and on a
// keystroke it may add one pass over the scan's frame list and nothing else. It
// reads the document's shared scan (`scanDoc`) and never the document's text: a
// string of its own is a copy of the whole sefer per arrow key, and a scan asked
// for by that string is found by comparing it, character by character, with the
// text of every scan already held. `tagdimcost.test.mjs` counts both.

import { Decoration, EditorView, ViewPlugin } from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { RangeSet } from "@codemirror/state";
import type { Range } from "@codemirror/state";
import type { EditorState, Extension } from "@codemirror/state";
import { scanDoc } from "./spans";
import type { Frame, Scan } from "./spans";

/** The nesting, at a line, in `[`, that the caret's tag sits at. */
export interface TagNesting {
  /** The caret's innermost tag, as line numbers. `null` when the caret is in none. */
  caret: { from: number; to: number } | null;
  /** How many `[` enclose the caret. */
  caretDepth: number;
  /** How many enclose a line, by line number. */
  depthAtLine: (line: number) => number;
}

/**
 * What the fade should be for one line, as a fraction of full dimming.
 *
 * `0` is undimmed, `1` is fully dimmed. Pure arithmetic over depths, so it is
 * testable without a `DOM` — which this suite cannot build.
 *
 * The scale is **relative to the caret's depth**, so it behaves the same at one tag
 * deep and at nine: the lines just outside are always a fraction of the way out, and
 * the lines outside everything are always fully out. An absolute step per level would
 * make a single-tag document dim almost nothing at full strength.
 */
export function dimAmount(
  nesting: TagNesting,
  line: number,
  strength: number,
): number {
  if (!nesting.caret) return 0; // nowhere to be "outside of" — dim nothing
  if (line >= nesting.caret.from && line <= nesting.caret.to) return 0;
  // Normalised by the caret's own depth, so the scale is *relative*: a line in an
  // enclosing tag is `1/caretDepth` of the way out, and a line outside every tag is
  // all the way out.
  //
  // The first version had this **inverted** — it multiplied the gap by a step and
  // subtracted it, so the further out a line was the *brighter* it got, and the
  // outermost lines came out at zero. A test caught it, which is the only reason it
  // was caught: "levels are strictly ordered" is an assertion a subtly reversed
  // grader fails, and a screenshot at one nesting depth would not have.
  const gap = nesting.caretDepth - nesting.depthAtLine(line);
  return Math.max(0, Math.min(1, strength * Math.min(1, gap / Math.max(1, nesting.caretDepth))));
}

/**
 * The `[` tags of one scan, with the tag each sits in and how deep it is.
 *
 * Built once per scan and kept beside it, the way `headings.ts` keeps its list:
 * the scan is already the memo for one version of the document, so a caret move
 * finds this made and a keystroke makes it in one pass over the frames.
 *
 * Only `[` tags: a parenthesis in a sentence is a parenthesis in a sentence.
 */
interface Tags {
  frames: Frame[];
  /** The index of the tag each one sits directly inside, or -1. */
  parent: Int32Array;
  /** How many tags enclose each one, itself included. */
  depth: Int32Array;
}

const TAGS = new WeakMap<Scan, Tags>();

function tagsOf(s: Scan): Tags {
  const hit = TAGS.get(s);
  if (hit) return hit;
  const frames = s.frames.filter((f) => s.text.charCodeAt(f.open) === 0x5b /* [ */);
  const parent = new Int32Array(frames.length);
  const depth = new Int32Array(frames.length);
  // Frames arrive in the order they open, and two of them either nest or stand
  // apart, so the tag a new one sits in is the nearest earlier one that has not
  // closed yet. `around` is that one, and its `parent` chain is the rest of the
  // stack.
  let around = -1;
  for (let i = 0; i < frames.length; i++) {
    while (around >= 0 && frames[around].close < frames[i].open) around = parent[around];
    parent[i] = around;
    depth[i] = around < 0 ? 1 : depth[around] + 1;
    around = i;
  }
  const made = { frames, parent, depth };
  TAGS.set(s, made);
  return made;
}

/**
 * The index of the innermost tag around `pos`, or -1.
 *
 * Half-open the way `framesAt` is: a caret *at* a closer is still inside, and a
 * caret at the opener is not. The last tag to open before `pos` is found by
 * bisection; if it has closed already, whatever holds `pos` holds it too, so the
 * answer is the first of its ancestors that has not.
 */
function tagAround(tags: Tags, pos: number): number {
  const { frames, parent } = tags;
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].open < pos) lo = mid + 1;
    else hi = mid;
  }
  let i = lo - 1;
  while (i >= 0 && frames[i].close < pos) i = parent[i];
  return i;
}

/** The tag nesting the caret is in, for the whole document. */
export function nestingAt(state: EditorState, pos: number): TagNesting {
  const doc = state.doc;
  const tags = tagsOf(scanDoc(doc));
  const lineOf = (at: number) => doc.lineAt(Math.max(0, Math.min(at, doc.length))).number;
  const depthAt = (at: number) => {
    const i = tagAround(tags, at);
    return i < 0 ? 0 : tags.depth[i];
  };
  const caret = tagAround(tags, pos);
  const frame = caret < 0 ? null : tags.frames[caret];
  return {
    caret: frame ? { from: lineOf(frame.open), to: lineOf(frame.close) } : null,
    caretDepth: caret < 0 ? 0 : tags.depth[caret],
    depthAtLine: (line: number) => depthAt(doc.line(line).from),
  };
}

/**
 * Dimmed lines over the **viewport**, never the document.
 *
 * The same argument as `focus.ts` makes: a decoration for a line nobody can see costs
 * the same as one they can, and a 4000-line sefer would pay for 3960 of them on every
 * caret movement.
 */
export function tagDimDecorations(view: EditorView, strength: number): DecorationSet {
  if (!strength) return RangeSet.empty;
  const { state } = view;
  const nesting = nestingAt(state, state.selection.main.head);
  if (!nesting.caret) return RangeSet.empty;
  const ranges: Range<Decoration>[] = [];
  for (const range of view.visibleRanges) {
    let line = state.doc.lineAt(range.from);
    while (line.from <= range.to) {
      const amount = dimAmount(nesting, line.number, strength);
      if (amount > 0) ranges.push(dimLine(amount).range(line.from));
      if (line.to + 1 > state.doc.length) break;
      line = state.doc.lineAt(line.to + 1);
    }
  }
  return ranges.length ? Decoration.set(ranges, true) : RangeSet.empty;
}

/** One step's worth of fade, as an inline opacity so `strength` is a real dial. */
const dimLine = (amount: number) =>
  Decoration.line({ attributes: { style: `opacity:${(1 - amount).toFixed(3)}` } });

/**
 * The dimming itself.
 *
 * `strength` is read per rebuild rather than captured, so the setting reconfigures
 * instead of needing the view to be thrown away and made again.
 */
export function tagDim(read: () => number): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        // An unfocused pane does not fade its text (#348): the writer is
        // reading the body while typing a note in the box beside it.
        this.decorations = view.hasFocus ? tagDimDecorations(view, read()) : RangeSet.empty;
      }
      update(u: ViewUpdate) {
        // An unfocused pane stays undimmed on every later transaction too: the
        // body still receives selection/viewport updates while the writer types
        // in the notes box, and recomputing there used to fade it again (#348).
        if (!u.view.hasFocus) {
          this.decorations = RangeSet.empty;
          return;
        }
        if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged) {
          this.decorations = tagDimDecorations(u.view, read());
        }
      }
    },
    { decorations: (v) => v.decorations },
  );
}