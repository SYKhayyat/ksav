// The layout a document opens in when it has none of its own (FRONTENDS §3).
//
// Derived from the document rather than shipped as a fixed shape: the body in a
// writer box, and beside it one box per series of notes the document declares
// or uses, each following the body by scroll — so a plain document opens as
// its body and its footnotes, and a sefer with a Rashi and a Tosafot opens with
// a box for each. Notes on notes get a box of their own, and so does every
// deeper level the document nests to, with no cap: one box per level, each
// following the box of the level above it (#484).
// Preview and source are not in it: they are a box away, and a writer who
// wants them beside the body says so once and the layout keeps them.
//
// Pure over two facts about the text, so a test can say what a document opens
// as without an editor; `layoutFor` reads those facts off the text.

import * as panes from "./panes";
import type * as views from "./views";
import { declaredChannels } from "./channels";
import { notesIn, type NoteSpan } from "./notes";

/** What the derived layout needs to know about a document. */
export interface LayoutFacts {
  /** Every series with a box: used first, in reading order, then declared. */
  series: string[];
  /**
   * The note levels past the body's that the document has, as scope depths:
   * 2 for notes on notes, 3 for notes on those, and so on — every level there
   * is, in order, with no cap and no gaps.
   */
  depths: number[];
}

/** The facts, from a document's notes and its declared series. */
export function factsOf(spans: readonly NoteSpan[], declared: readonly string[]): LayoutFacts {
  const series: string[] = [];
  const add = (s: string) => series.includes(s) || series.push(s);
  for (const n of [...spans].sort((a, b) => a.from - b.from)) if (n.depth === 0) add(n.series);
  declared.forEach(add);
  // **No notes, no box.** This used to add the default channel when a document
  // had none, so every plain document opened with an empty column beside it —
  // and since both boxes draw prose in the same type, the writer saw "two
  // panes, and I cannot tell which is which". The window is the body and the
  // notes *there are*; a document with no notes is one box.
  // A note on the body is span depth 0, which is scope depth 1 — the series
  // boxes. Every deeper span depth is a level of its own: span depth 1 is
  // notes on notes (scope depth 2), span depth 2 the level below that, and so
  // on. A document that nests four notes deep therefore has the levels 2, 3
  // and 4 beside its series boxes.
  const deepest = spans.reduce((m, n) => Math.max(m, n.depth), 0);
  const depths: number[] = [];
  for (let d = 2; d <= deepest + 1; d++) depths.push(d);
  return { series, depths };
}

/**
 * The derived layout: the body, and its notes in a column beside it.
 *
 * Every level-1 box follows the body by scroll and shows one series' notes on
 * the body (`depth: 1`). Each deeper level gets its own box — one per level the
 * document nests to, with no cap — and each follows **the box of the level
 * above it**: the level-2 box shows every series' notes on notes, and from
 * level 3 down a box shows the notes directly under the note its leader's
 * caret is in (`under: "caret"`), so a caret moving in level 2 decides what
 * level 3 shows. A column of boxes splits its height evenly, which is what a
 * column of nested halves would not do on its own.
 */
function derivedLayout(facts: LayoutFacts): panes.PaneNode {
  const body = panes.leaf({ scope: { part: "body" }, mode: "writer" });
  const followBody = { link: { leader: body.id, mode: "scroll" } } as const;
  const boxes: panes.Leaf[] = facts.series.map((s) =>
    panes.leaf({ scope: { part: "notes", series: [s], depth: 1 }, mode: "writer" }, null, followBody),
  );
  // Level 2 hangs off the first level-1 box. There is always one when a note is
  // nested, since a nested note lies inside a note on the body; the body is the
  // fallback for a document whose notes are not on it, which cannot happen.
  let leader = (boxes[0] ?? body).id;
  for (const d of facts.depths) {
    const scope: views.Scope = d === 2 ? { part: "notes", depth: 2 } : { part: "notes", depth: 1, under: "caret" };
    const box = panes.leaf({ scope, mode: "writer" }, null, { link: { leader, mode: "scroll" } });
    boxes.push(box);
    leader = box.id;
  }
  // A document with no notes is the body alone — the one box, not a body and an
  // empty column. `column` would have nothing to stack.
  if (!boxes.length) return body;
  return panes.splitOf("row", body, column(boxes), BODY_SHARE);
}

/**
 * How much of the window the body takes.
 *
 * The body is the writing and the notes are the apparatus beside it, so the
 * body gets the larger share — 0.62 was close enough to half that two boxes of
 * prose read as "the same", which is the report this answers.
 */
const BODY_SHARE = 0.7;

/**
 * Boxes stacked top to bottom, each the same height.
 *
 * The whole stack divides the height in `boxes.length` equal parts, however
 * many levels there are — there is no cap on the count, so nothing halves the
 * height level after level and leaves the last box a sliver: a document eight
 * levels deep has eight boxes in the column, each an eighth of its height
 * (about 110px of a 900px window, three or four lines of prose under its mode
 * line), and each still scrolls.
 */
function column(boxes: panes.Leaf[]): panes.PaneNode {
  if (boxes.length === 1) return boxes[0];
  return panes.splitOf("col", boxes[0], column(boxes.slice(1)), 1 / boxes.length);
}

/** The layout a document opens in, from its text. */
export function layoutFor(text: string): panes.PaneNode {
  return derivedLayout(factsOf(notesIn(text), declaredChannels(text)));
}

/** What a window with no document yet opens as: a plain document's layout. */
export function plainLayout(): panes.PaneNode {
  return derivedLayout(factsOf([], []));
}

/**
 * A window as it is kept with a document: every box showing whichever document
 * it is opened with.
 *
 * A box pinned to another library document names an id that means nothing in
 * the file's folder, in git, or on the next machine — so the pin is dropped and
 * the box shows this document's part instead, which is the reading a pin falls
 * back to anyway.
 */
export function portable(tree: panes.PaneNode): panes.PaneNode {
  if (tree.kind === "split") return { ...tree, a: portable(tree.a), b: portable(tree.b) };
  return panes.docOf(tree) === null ? tree : panes.withDoc(tree, null);
}

/** The window a document opens in: the one it was saved with, or one from its text. */
export function layoutOf(doc: { body: string; layout?: unknown }): panes.PaneNode {
  const kept = panes.validTree(doc.layout);
  return kept ? panes.freshIds(kept) : layoutFor(doc.body);
}

/**
 * A tree's arrangement without its per-session ids or document pins (#352).
 *
 * Used to decide whether opening a document actually changes the window: the
 * same boxes in the same splits need no rebuild, which would throw away every
 * editor view and place for nothing.
 */
export function shape(tree: panes.PaneNode): string {
  if (tree.kind === "split") {
    return `S:${tree.dir}:${tree.frac}(${shape(tree.a)},${shape(tree.b)})`;
  }
  const s = tree.view.scope;
  // The document pin is deliberately not part of the shape (#352); the rest is.
  return `L:${tree.view.mode}:${JSON.stringify([s.part, s.series ?? null, s.depth ?? null, s.under ?? null, s.within ?? null])}`;
}

/** A kept layout read back from its file's text; null when it is not one. */
export function parseLayout(text: string | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // silent: a layout file someone broke by hand is a layout derived from the text.
    return null;
  }
}

// ---------------------------------------------------------------- named layouts
//
// A window the writer keeps under a name — "kuntres with commentary" — and
// applies to any document. A series is named by its *role* in the document it
// was saved from, its place in `factsOf`'s order, rather than by its name: the
// commentary box of one sefer is the commentary box of the next one, whatever
// that sefer calls it. A role the arriving document has no series for takes its
// box with it.

/** A box's series, as a named layout keeps them: places in the series order. */
interface RoleScope extends Omit<views.Scope, "series"> {
  roles?: number[];
}

/** A window kept under a name. */
export interface NamedLayout {
  id: string;
  name: string;
  /** The tree, with series by role (see above). Read back through `panes.validTree`. */
  tree: unknown;
  /** The document it was saved from, whose pinned notes mean something only there. */
  from: string | null;
}

/** The series a document has boxes for, in the order roles count them. */
function seriesOf(text: string): string[] {
  return factsOf(notesIn(text), declaredChannels(text)).series;
}

/** Map every leaf's scope; a scope mapped to null takes its box with it. */
function mapScopes(tree: panes.PaneNode, f: (s: views.Scope) => views.Scope | null): panes.PaneNode {
  let t = tree;
  for (const l of panes.leaves(tree)) {
    const scope = f(l.view.scope);
    t = scope ? panes.update(t, l.id, { view: { ...l.view, scope } }) : panes.closePane(t, l.id);
  }
  return t;
}

/** The window as it stands, kept under a name: unpinned, series by role. */
export function named(name: string, tree: panes.PaneNode, text: string, from: string | null): NamedLayout {
  const order = seriesOf(text);
  const kept = mapScopes(panes.freshIds(portable(tree)), (s) => {
    if (!s.series) return s;
    const { series, ...rest } = s;
    const roles = series.map((x) => order.indexOf(x)).filter((i) => i >= 0);
    return { ...rest, roles } as views.Scope;
  });
  return { id: `nl${Date.now().toString(36)}`, name, tree: kept, from };
}

/**
 * A named layout, applied to one document.
 *
 * Roles become that document's series; a box whose roles it has none of is
 * closed, and a window that closes to nothing is the document's own derived
 * one. A box pinned to a note keeps its pin only in the document the pin was
 * made in.
 */
export function applied(n: NamedLayout, text: string, docId: string | null): panes.PaneNode {
  const raw = panes.validTree(n.tree);
  if (!raw) return layoutFor(text);
  const order = seriesOf(text);
  let dropped = 0;
  const tree = mapScopes(raw, (s) => {
    const { roles, ...rest } = s as RoleScope;
    let scope: views.Scope = rest;
    if (roles) {
      const series = roles.map((i) => order[i]).filter((x): x is string => x !== undefined);
      if (!series.length) return dropped++, null;
      scope = { ...scope, series };
    }
    const pinned = scope.under !== undefined && scope.under !== "all" && scope.under !== "caret";
    if (pinned && n.from !== docId) {
      const { under: _pin, ...unpinned } = scope;
      scope = unpinned;
    }
    return scope;
  });
  // Every box's role missing is no window for this document, and the last box
  // is one `closePane` will not close.
  if (dropped === panes.leaves(raw).length) return layoutFor(text);
  return panes.freshIds(tree);
}

/** The named layouts settings holds, the ones this version can read. */
export function namedLayouts(raw: unknown): NamedLayout[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (a): a is NamedLayout =>
      !!a && typeof a === "object" && typeof (a as NamedLayout).name === "string" && typeof (a as NamedLayout).id === "string",
  );
}
