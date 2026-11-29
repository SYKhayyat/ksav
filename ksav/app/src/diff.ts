// What has changed since the last snapshot, by line.
//
// Typstify diffs the buffer against `git show HEAD:file` and draws the hunks in
// the gutter. The idea is right and the baseline is wrong for this app: a bochur
// writing a sefer has no git repository, and the question he actually asks is
// *"what did I change since Shabbos"* — which Ksav can already answer, because
// `docs.ts` keeps periodic snapshots of every document.
//
// So: same feature, same gutter, baseline taken from the version history.
//
// Everything here is a pure function of two documents' lines. That is deliberate
// — a diff is exactly the kind of thing that looks right on the three cases you
// tried and is wrong on the fourth, and the only way to know is to be able to run
// it a hundred times without an editor in the way.

export type HunkKind = "added" | "changed" | "removed";

/**
 * A run of lines that differ, in **current-document** line numbers (1-based).
 *
 * A `removed` hunk is zero-width: `from === to` and it marks the line the
 * deleted text used to sit above, because there is no line left to mark.
 */
export interface Hunk {
  from: number;
  to: number;
  kind: HunkKind;
}

/**
 * How much work is worth doing before giving up and saying "this whole region
 * changed".
 *
 * Myers' algorithm is O((N+M)·D) in time and stores one row per edit step, for a
 * gutter decoration, which is a hint. Past these bounds the honest answer is
 * that the middle changed, and it costs the reader nothing because a region
 * that different has no fine structure worth drawing anyway.
 *
 * The bound is on the *difference* and not on the size of the region, because
 * size says nothing about difference: two words changed at either end of a sefer
 * are a region of the whole sefer and a script of four steps. Each stored row is
 * as wide as the search can reach rather than as wide as the region, so what a
 * search may allocate follows this number and not the document.
 */
const MAX_EDIT_DISTANCE = 256;

/**
 * How far a search that has passed {@link MAX_EDIT_DISTANCE} goes on counting.
 *
 * Past the bound there is no script to draw, and the search goes on only to
 * learn *how far* past it the documents are, keeping no rows. That number is
 * what a caller needs in order not to search again: a search that stopped at the
 * bound knows only "more than 256", which the very next keystroke could undo,
 * so every keystroke in a document past the bound would search and find nothing
 * again. One that counted on knows there is room — see {@link Known.apart}.
 */
const MAX_COUNTED_DISTANCE = 2 * MAX_EDIT_DISTANCE;

/**
 * The lines of `current` that differ from `baseline`.
 *
 * Empty when the two are identical, which is the common case and is why the
 * cheap prefix/suffix trim comes first: an edit in the middle of a 4000-line
 * sefer leaves 3990 lines matching, and those never reach the expensive part.
 */
export function lineHunks(baseline: string, current: string): Hunk[] {
  if (baseline === current) return [];
  return lineHunksOf(linesOf(baseline.split("\n")), linesOf(current.split("\n"))).hunks;
}

/**
 * A document as lines that are fetched one at a time, 0-based.
 *
 * The comparison below asks for very few lines of a document it is handed, so a
 * caller that would have to *build* an array of them — CodeMirror's `Text` keeps
 * a tree, not an array — hands over a way to ask instead.
 */
export interface Lines {
  readonly length: number;
  line(index: number): string;
}

/** {@link Lines} over an array that already exists. */
export function linesOf(lines: readonly string[]): Lines {
  return { length: lines.length, line: (index) => lines[index] };
}

/**
 * How many lines two documents share at each end.
 *
 * Each number is a fact on its own — the first `head` lines are equal, the last
 * `tail` lines are equal — and the two may overlap: identical documents of ten
 * lines share ten at both ends.
 */
export interface Shared {
  head: number;
  tail: number;
}

/**
 * What a caller may already know about two documents before comparing them.
 *
 * `apart` is a number of line edits the two are known to be *at least* apart —
 * lines removed plus lines added, which is what a search counts. Where it says
 * they are out of reach of a search, none is made. That is the same answer and
 * not an approximation of it: a search that cannot succeed would have said the
 * whole middle changed too, after reading its way through the middle to find
 * that out.
 */
export interface Known extends Shared {
  apart?: number;
}

/** What {@link lineHunksOf} found: the hunks, and what it learned on the way. */
export interface LineDiff {
  hunks: Hunk[];
  shared: Shared;
  /**
   * How many line edits apart the two documents are, counted exactly as far as
   * a search goes and one more than that for "further". `null` when nothing was
   * counted, because the caller's {@link Known.apart} already put them out of
   * reach.
   */
  apart: number | null;
}

const NOTHING_KNOWN: Known = { head: 0, tail: 0, apart: 0 };

/**
 * {@link lineHunks} for a caller that holds lines rather than strings, and may
 * already know how much the two documents share.
 *
 * `known` is what makes the cost follow the edit instead of the document. The
 * trim compares lines from each end until one differs, so with nothing known it
 * reads every line the documents have in common, which after a keystroke is
 * nearly all of them. A caller that compared these documents one edit ago knows
 * most of the answer already, and the trim starts where that knowledge ends.
 *
 * `known` must be true: the result is the same as with nothing known only as
 * long as the lines it vouches for really are equal — which also means neither
 * number is larger than the shorter document — and the documents really are as
 * far apart as it says.
 */
export function lineHunksOf(a: Lines, b: Lines, known: Known = NOTHING_KNOWN): LineDiff {
  // A deletion is drawn at the line the removed text sat above — and when the
  // removal was at the *end* of the document there is no such line, so the
  // marker lands one past the last one. Every hunk is clamped on the way out
  // rather than each producer remembering to: a gutter decoration on a line
  // that does not exist is a thrown range error in CodeMirror, not a cosmetic
  // problem.
  const clamp = (h: Hunk): Hunk => ({
    ...h,
    from: Math.min(Math.max(h.from, 1), b.length),
    to: Math.min(Math.max(h.to, 1), b.length),
  });
  const out = (hunks: Hunk[]) => {
    const clamped = hunks.map(clamp);
    // Clamping can collide two markers onto the same line; one mark is enough.
    return clamped.filter(
      (h, i) => clamped.findIndex((o) => o.from === h.from && o.to === h.to && o.kind === h.kind) === i,
    );
  };

  // Trim what is common at both ends. In ordinary editing this is nearly
  // everything, and it is what keeps the bounded region below genuinely small.
  const short = Math.min(a.length, b.length);
  let head = known.head;
  // Documents of equal length line up at both ends at once, so the lines known
  // to match at the tail are the same lines a head scan would reach. Stopping
  // there is what keeps an edit that *restores* the baseline from reading on to
  // the end of the document to find that out.
  const stop = a.length === b.length ? Math.max(head, short - known.tail) : short;
  while (head < stop && a.line(head) === b.line(head)) head++;
  // The two ends may overlap — a run of identical lines — and the tail gets
  // only what the head left.
  let tail = Math.min(known.tail, short - head);
  while (tail < short - head && a.line(a.length - 1 - tail) === b.line(b.length - 1 - tail)) {
    tail++;
  }
  const midA = a.length - head - tail;
  const midB = b.length - head - tail;
  // Identical documents share every line at both ends, whichever end the trim
  // happened to count them from — and saying so is what lets the next edit start
  // beside itself instead of at the far end of the document.
  const identical = midA === 0 && midB === 0;
  const shared: Shared = identical ? { head: short, tail: short } : { head, tail };
  const found = (hunks: Hunk[], apart: number | null): LineDiff => ({
    hunks: out(hunks),
    shared,
    apart,
  });

  // Nothing removed: everything in the middle of `current` is new.
  if (midA === 0) {
    return found(identical ? [] : [{ from: head + 1, to: head + midB, kind: "added" }], midB);
  }
  // Nothing added: the removal collapses to a marker where it happened.
  if (midB === 0) {
    return found([{ from: head + 1, to: head + 1, kind: "removed" }], midA);
  }

  // Too big or too different to describe line by line. Saying "all of it" is
  // not a failure to be hidden — it is the true answer at this resolution.
  const allOfIt: Hunk[] = [{ from: head + 1, to: head + midB, kind: "changed" }];
  // Known to be out of reach: the search would end here anyway, having read the
  // middle to get here.
  if ((known.apart ?? 0) > MAX_EDIT_DISTANCE) return found(allOfIt, null);

  // The middle is compared where it lies: the search fetches the lines on the
  // paths it walks and no others, so nothing is copied out for it.
  const { script, steps } = editScript(
    (i) => a.line(head + i),
    midA,
    (i) => b.line(head + i),
    midB,
    MAX_EDIT_DISTANCE,
    MAX_COUNTED_DISTANCE,
  );
  return found(script ? groupHunks(script, head) : allOfIt, steps);
}

/** One elementary edit, in the trimmed region's own coordinates. */
interface Edit {
  /** Index into `current`'s middle, 0-based. A deletion names where it happened. */
  at: number;
  kind: "add" | "del";
}

/**
 * Myers' greedy shortest-edit-script, bounded.
 *
 * `script` is `null` rather than the truth when the two sides are further apart
 * than `maxD` steps — the caller then draws the whole region, which is both
 * cheaper and, at gutter resolution, indistinguishable from the truth. `steps`
 * is how many steps apart they are, counted on as far as `countD` and one more
 * than that when they are further still.
 *
 * `a` and `b` fetch a line of the region by its index in it; `n` and `m` are how
 * many there are.
 */
function editScript(
  a: (i: number) => string,
  n: number,
  b: (i: number) => string,
  m: number,
  maxD: number,
  countD: number,
): { script: Edit[] | null; steps: number } {
  // A search of at most `reach` steps touches diagonals -reach..reach, whatever
  // the size of the region, and a row is kept only for the steps a script could
  // be read back from.
  const kept = Math.min(n + m, maxD);
  const reach = Math.min(n + m, countD);
  const off = reach;
  const v = new Int32Array(2 * reach + 1);
  const trace: Int32Array[] = [];

  for (let d = 0; d <= reach; d++) {
    if (d <= kept) trace.push(v.slice(off - kept, off + kept + 1));
    for (let k = -d; k <= d; k += 2) {
      // Which of the two neighbours to extend from: down (an insertion) when we
      // are on the lower edge or the neighbour below reaches further.
      const down = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]);
      let x = down ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a(x) === b(y)) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        return { script: d <= kept ? backtrack(trace, n, m, kept) : null, steps: d };
      }
    }
  }
  return { script: null, steps: reach + 1 };
}

/** Walk the trace back to the elementary edits, in document order. */
function backtrack(trace: Int32Array[], n: number, m: number, off: number): Edit[] {
  const edits: Edit[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d > 0; d--) {
    const v = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]);
    const prevK = down ? k + 1 : k - 1;
    const prevX = v[off + prevK];
    const prevY = prevX - prevK;
    // The diagonal: lines that matched, and are not edits.
    while (x > prevX && y > prevY) {
      x--;
      y--;
    }
    // `down` moved along k+1, which is an insertion into `b`; otherwise a
    // deletion from `a`. A deletion is recorded at the position in `b` where the
    // removed line used to be, because that is the only place left to draw it.
    edits.push(down ? { at: y - 1, kind: "add" } : { at: y, kind: "del" });
    x = prevX;
    y = prevY;
  }
  return edits.reverse();
}

/** Runs of adjacent edits, as hunks in whole-document line numbers. */
function groupHunks(edits: Edit[], head: number): Hunk[] {
  const added = new Set<number>();
  const deletedAt = new Set<number>();
  for (const e of edits) {
    if (e.kind === "add") added.add(e.at);
    else deletedAt.add(e.at);
  }
  const out: Hunk[] = [];
  const lines = [...added].sort((p, q) => p - q);
  let i = 0;
  while (i < lines.length) {
    let j = i;
    while (j + 1 < lines.length && lines[j + 1] === lines[j] + 1) j++;
    const from = head + lines[i] + 1;
    const to = head + lines[j] + 1;
    // An added run that also swallowed a deletion is a *change*, not an
    // addition — which is the distinction a reader of the gutter actually wants:
    // green for new text, a different colour for text that replaced something.
    const replaced = [...deletedAt].some((d) => d >= lines[i] && d <= lines[j] + 1);
    out.push({ from, to, kind: replaced ? "changed" : "added" });
    for (const d of [...deletedAt]) if (d >= lines[i] && d <= lines[j] + 1) deletedAt.delete(d);
    i = j + 1;
  }
  // Deletions with no neighbouring addition: text removed and nothing put back.
  for (const d of [...deletedAt].sort((p, q) => p - q)) {
    const at = head + d + 1;
    if (!out.some((h) => h.from === at && h.kind === "removed")) {
      out.push({ from: at, to: at, kind: "removed" });
    }
  }
  return out.sort((p, q) => p.from - q.from || p.to - q.to);
}

/** Every line covered by a hunk, for the overview ruler. */
export function changedLines(hunks: Hunk[]): number[] {
  const lines = new Set<number>();
  for (const h of hunks) {
    for (let n = h.from; n <= h.to; n++) lines.add(n);
  }
  return [...lines].sort((a, b) => a - b);
}

/**
 * The smallest single replacement that turns `prev` into `next`.
 *
 * Every producer in this app that rewrites a document returns the **whole new
 * text**, and that is the right shape for a pure function: `applyPick`,
 * `promote`, `moveSection`, `healAll` and the rest are testable precisely
 * because they take a string and give a string back. The mistake was dispatching
 * it as `{from: 0, to: doc.length}`.
 *
 * CodeMirror treats that as "every character in the document was replaced", so
 * it throws away the syntax tree, every decoration, every lint mark and **every
 * open fold** — including the `//{ … //}` regions the app itself invites you to
 * make. On a 500 KB sefer that happened on every `†`. The document ends up
 * identical and the writer's screen does not: everything they had collapsed is
 * open again, and the caret is the only thing that survived.
 *
 * A common prefix and a common suffix is enough to fix it and cannot be wrong:
 * whatever the two strings share at each end is text that did not move, so
 * replacing only the middle produces exactly `next` while leaving the state
 * either side of it addressed by unchanged positions.
 *
 * Deliberately one span rather than a real diff. A note insertion changes one
 * place, and this finds it exactly. A layout that also writes a configuration
 * line at the top and a dump call at the bottom changes three, and this returns
 * one span covering all of them — which is no worse than what it replaces, and
 * happens once per document per layout rather than once per note.
 *
 * `from === to` with an empty insert means the strings are equal; callers use
 * that to skip the dispatch entirely rather than pushing an empty transaction
 * into the history.
 */
export interface Replacement {
  from: number;
  to: number;
  insert: string;
}

export function minimalChange(prev: string, next: string): Replacement {
  if (prev === next) return { from: 0, to: 0, insert: "" };
  const max = Math.min(prev.length, next.length);
  let head = 0;
  while (head < max && prev.charCodeAt(head) === next.charCodeAt(head)) head++;
  // Do not split a surrogate pair: a common prefix ending between the two halves
  // of an astral character would hand CodeMirror a position that is not a
  // character boundary. Hebrew is in the BMP, but a document can hold an emoji
  // in a heading and this must not be the thing that breaks it.
  if (head > 0 && head < max && isLowSurrogate(next.charCodeAt(head))) head--;

  let tail = 0;
  const limit = max - head;
  while (
    tail < limit &&
    prev.charCodeAt(prev.length - 1 - tail) === next.charCodeAt(next.length - 1 - tail)
  ) {
    tail++;
  }
  if (tail > 0 && tail < limit && isLowSurrogate(next.charCodeAt(next.length - tail))) tail--;

  return { from: head, to: prev.length - tail, insert: next.slice(head, next.length - tail) };
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
