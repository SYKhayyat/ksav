// The order in which the caret visits a line on screen.
//
// Layout puts a line's characters in an order of its own: a Hebrew sentence is
// right to left, an English word inside it runs left to right, and a number in
// a Hebrew sentence is its own left-to-right run too. CodeMirror exposes those
// runs as bidi spans, and its own arrow movement walks them by stepping into
// the run the current position touches. That walk cannot visit every position
// once: at the edge of an LTR run inside an RTL line the same visual gap is
// the end of one run and the start of another, so pressing the arrow key can
// skip a character, or step back into the run it just left and go round in a
// circle for ever.
//
// The answer is to number every logical offset of the line — a caret can stand
// before any character and after the last — and sort the offsets by where they
// are seen. A boundary offset shared by two runs belongs to the run nested
// deeper (the LTR word inside the RTL line, the RTL word inside an LTR one):
// that is the run whose own first or last character the caret is next to, and
// the outer run's copy of that boundary is a different offset at the other end
// of the nested run. Every offset is owned by exactly one run, each run is
// walked in its own direction, and the runs are read in the order the base
// direction of the line lays them out.

/** One bidi run of a line: offsets relative to the line's start. */
export interface Run {
  from: number;
  to: number;
  /** Even runs read left to right (0 is the base LTR level); odd runs read
   *  right to left. A number or an English word inside a Hebrew line is level
   *  2, and an RTL word inside an English line is level 1. */
  level: number;
}

/**
 * Every caret offset of a line, in the order the eye meets them from left to
 * right. Null when `runs` do not cover `length` end to end — an answer from
 * somewhere that was not a line, which the caller must not mistake for one.
 */
export function visualOrder(length: number, runs: readonly Run[], baseRtl: boolean): number[] | null {
  if (length === 0) return [0];
  if (!runs.length) return null;
  // The runs must tile the line exactly: each begins where the previous ended
  // and the last ends at the line's end. Anything else is not a bidi layout.
  let at = 0;
  for (const r of runs) {
    if (r.from !== at || r.to < r.from) return null;
    at = r.to;
  }
  if (at !== length) return null;

  const owned: number[][] = runs.map(() => []);
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    for (let pos = r.from + 1; pos < r.to; pos++) owned[i].push(pos);
  }
  // The two ends of the line belong to the runs that touch them.
  owned[0].push(runs[0].from);
  owned[runs.length - 1].push(runs[runs.length - 1].to);
  // A boundary between two runs belongs to the deeper run. When the levels are
  // equal the two runs are of the same direction and the boundary is an
  // ordinary one; the left run keeps it.
  for (let i = 0; i + 1 < runs.length; i++) {
    const boundary = runs[i].to;
    const owner = runs[i + 1].level > runs[i].level ? i + 1 : i;
    owned[owner].push(boundary);
  }
  // Inside a run the eye moves in the run's direction.
  for (let i = 0; i < runs.length; i++) {
    if (runs[i].level % 2) owned[i].sort((a, b) => b - a);
    else owned[i].sort((a, b) => a - b);
  }
  // And the runs themselves stand in the base direction's order: an RTL line
  // starts with its logical first run on the right, so the eye meets the last
  // run first.
  const out: number[] = [];
  if (baseRtl) for (let i = runs.length - 1; i >= 0; i--) out.push(...owned[i]);
  else for (let i = 0; i < runs.length; i++) out.push(...owned[i]);

  // Every offset exactly once is the promise the caller relies on.
  if (out.length !== length + 1) return null;
  const seen = new Set(out);
  if (seen.size !== out.length) return null;
  for (const pos of out) if (pos < 0 || pos > length) return null;
  return out;
}
