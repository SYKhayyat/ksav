// The layout a document opens in when it has none of its own (FRONTENDS §3).
//
// Derived from the document rather than shipped as a fixed shape: the body in a
// writer box, and beside it one box per series of notes the document declares
// or uses, each following the body by scroll — so a plain document opens as
// its body and its footnotes, and a sefer with a Rashi and a Tosafot opens with
// a box for each. Notes on notes get a box of their own once there is one.
// Preview and source are not in it: they are a box away, and a writer who
// wants them beside the body says so once and the layout keeps them.
//
// Pure over two facts about the text, so a test can say what a document opens
// as without an editor; `layoutFor` reads those facts off the text.

import * as panes from "./panes";
import { DEFAULT_CHANNEL, declaredChannels } from "./channels";
import { notesIn, type NoteSpan } from "./notes";

/** What the derived layout needs to know about a document. */
export interface LayoutFacts {
  /** Every series with a box: used first, in reading order, then declared. */
  series: string[];
  /** Whether any note is written on another note. */
  nested: boolean;
}

/** The facts, from a document's notes and its declared series. */
export function factsOf(spans: readonly NoteSpan[], declared: readonly string[]): LayoutFacts {
  const series: string[] = [];
  const add = (s: string) => series.includes(s) || series.push(s);
  for (const n of [...spans].sort((a, b) => a.from - b.from)) if (n.depth === 0) add(n.series);
  declared.forEach(add);
  if (!series.length) add(DEFAULT_CHANNEL);
  return { series, nested: spans.some((n) => n.depth > 0) };
}

/**
 * The derived layout: the body, and its notes in a column beside it.
 *
 * Every notes box follows the body by scroll and shows one series' notes on
 * the body (`depth: 1`); the notes-on-notes box shows every series at depth 2.
 * A column of boxes splits its height evenly, which is what a column of
 * nested halves would not do on its own.
 */
function derivedLayout(facts: LayoutFacts): panes.PaneNode {
  const body = panes.leaf({ scope: { part: "body" }, mode: "writer" });
  const follow = { link: { leader: body.id, mode: "scroll" } } as const;
  const boxes: panes.Leaf[] = facts.series.map((s) =>
    panes.leaf({ scope: { part: "notes", series: [s], depth: 1 }, mode: "writer" }, null, follow),
  );
  if (facts.nested) boxes.push(panes.leaf({ scope: { part: "notes", depth: 2 }, mode: "writer" }, null, follow));
  return panes.splitOf("row", body, column(boxes), 0.62);
}

/** Boxes stacked top to bottom, each the same height. */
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
  if (tree.view.scope.doc == null) return tree;
  const { doc: _pinned, ...scope } = tree.view.scope;
  return { ...tree, view: { ...tree.view, scope } };
}

/** The window a document opens in: the one it was saved with, or one from its text. */
export function layoutOf(doc: { body: string; layout?: unknown }): panes.PaneNode {
  const kept = panes.validTree(doc.layout);
  return kept ? panes.freshIds(kept) : layoutFor(doc.body);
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
