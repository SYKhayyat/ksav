// Headings: the client half of the engine's `headingedit`, and nothing else.
//
// The toolbar offered H1, H2, H3 and the engine has always accepted any level —
// `#כותרת(רמה: 9)` compiles, numbers, and enters the table of contents — so a
// writer building a sefer with four levels of siman had to know the markup, or
// believe the product could not do it. That was the feature; **the rules it
// needed are the engine's now** (#444):
//
//   - which headings a document has, and where each one's command, argument list
//     and title are: `headingedit headings`;
//   - what promoting, demoting, re-levelling, moving, deleting, unwrapping,
//     making, marking out of the contents, and setting the contents depth do:
//     `headingedit`'s operations;
//   - whether one applies at a caret: `headingedit can`;
//   - where a table of contents goes, in a document that has one or none:
//     `commandedit add-contents`.
//
// What is left here is the view's half, and nothing more:
//
//   - **the shelf reads.** Every consumer of this file is synchronous — the
//     ribbon's paragraph box, the outline's fold service, the registry's
//     fourteen predicates on every caret move — so each question is remembered
//     per text (`edits.remembered`) and answers conservatively while the ask is
//     out. `onEditAnswer` redraws the surfaces that drew that reading.
//   - **two lookups over the answer**: which heading contains an offset, and
//     where its section ends. Both are one `find` over rows the engine produced,
//     not a judgement about the document.
//   - `MAX_LEVEL`, how many levels the menus list (the model has no ceiling).

import type { HeadingEditAnswer, HeadingEditOp, HeadingRow } from "./api";
import { beginEdit } from "./editgate";
import { commandEdit, headingEdit, remembered, rememberedNow } from "./edits";
import { framesAt, MAX_LEVEL, scan } from "./spans";

export { MAX_LEVEL };
export type HeadingInfo = HeadingRow;

type Args = Record<string, unknown>;

/** One heading's worth of nothing: the conservative answer before the ask lands. */
const NONE: HeadingRow[] = [];

/** Every heading in the document, in source order. */
export function headings(doc: string): HeadingRow[] {
  const answer = remembered<HeadingEditAnswer>("headingedit:headings", doc, () =>
    headingEdit(doc, null, "headings"),
  );
  return answer?.headings ?? NONE;
}

/** The heading `pos` sits on, if any. */
/**
 * Every heading in the document, waiting for the engine when the answer for
 * this text has not landed on the shelf yet.
 *
 * A synchronous reader (the ribbon's level box, the context strip) answers
 * conservatively while the ask is out, and that is right for a keystroke. An
 * action a writer presses — narrow to this section — cannot silently refuse
 * the section because the answer happened to be one round trip away.
 */
export async function headingsNow(doc: string): Promise<HeadingRow[]> {
  const answer = await rememberedNow<HeadingEditAnswer>("headingedit:headings", doc, () =>
    headingEdit(doc, null, "headings"),
  );
  return answer?.headings ?? NONE;
}

export function headingAt(doc: string, pos: number, all: HeadingRow[] = headings(doc)): HeadingRow | null {
  return all.find((h) => pos >= h.from && pos <= h.to) ?? null;
}

/**
 * The heading whose *section* contains `pos` — the one at or above it.
 *
 * This is what "move this section" and "fold this section" mean when the caret
 * is in the body text rather than on the heading line itself: the last heading
 * that starts at or before the caret.
 */
export function sectionAt(doc: string, pos: number, all: HeadingRow[] = headings(doc)): HeadingRow | null {
  let found: HeadingRow | null = null;
  for (const h of all) {
    if (h.from > pos) break;
    found = h;
  }
  return found;
}

/**
 * The closing bracket of the innermost group a heading is written inside, or
 * the end of the document when it stands at the top level.
 *
 * A heading written inside a `#תיבה[…]`, a note or a table cell has its
 * section inside that container too: the bracket is the container's, not the
 * section's. The engine's `headingedit` draws the same line, and a surface that
 * folded or narrowed past it would leave the writer editing outside the box.
 */
function containerEnd(doc: string, h: HeadingRow): number {
  let end = doc.length;
  for (const f of framesAt(scan(doc), h.from)) {
    if (f.open < h.from && f.close >= h.to && f.close < end) end = f.close;
  }
  return end;
}

/**
 * Where a heading's section ends: just before the next heading at the same or a
 * higher level written in this heading's own container, or the closing bracket
 * of the group it is written in, or the end of the document — whichever comes
 * first.
 *
 * A *deeper* heading is part of this section, which is what makes "move the
 * section" carry its subsections with it rather than tearing them off.
 */
export function sectionEnd(doc: string, h: HeadingRow, all: HeadingRow[] = headings(doc)): number {
  const container = containerEnd(doc, h);
  const next = all.find(
    (o) => o.from > h.from && o.level <= h.level && containerEnd(doc, o) >= container,
  );
  return Math.min(next ? next.from : doc.length, container);
}

/**
 * Which sections collapse when the outline is folded **to** a level.
 *
 * The direction is the whole of it: *fold to level 1* leaves the level-1
 * headings on screen and takes everything under them down — so the sections
 * that collapse are the ones at that level **and deeper**.
 */
export function sectionsToFold(doc: string, level: number, all: HeadingRow[] = headings(doc)): HeadingRow[] {
  return all.filter((h) => h.level >= level);
}

export interface Edit {
  text: string;
  caret: number;
}

// ---------------------------------------------------------------- asking

/**
 * One `headingedit` operation, awaited, as the edit it answers.
 *
 * `pos` is the caret it is a question about: a heading's own start when the
 * caller holds a heading row, the caret for the ones that act on the line in
 * hand. A refusal (no heading here, a level the prelude pins, the last section
 * that cannot move) is `null`.
 */
async function act(doc: string, pos: number | null, op: HeadingEditOp, args: Args = {}): Promise<Edit | null> {
  const end = beginEdit();
  try {
    const answer = await headingEdit(doc, pos, op, args);
    const edit = answer.edit ?? null;
    return edit ? { text: edit.text, caret: edit.caret } : null;
  } catch (e) {
    console.warn("ksav: the heading operation did not answer", e);
    return null;
  } finally {
    end();
  }
}

/** Whether the engine says this operation can act at `pos`. */
function can(doc: string, pos: number | null, action: string, args: Args = {}): boolean {
  const answer = remembered<HeadingEditAnswer>(
    `headingedit:can:${action}:${JSON.stringify(args)}:${pos ?? "-"}`,
    doc,
    () => headingEdit(doc, pos, "can", { action, ...args }),
  );
  return answer?.enabled === true;
}

// ---------------------------------------------------------------- the answers

/** Does the document already have a table of contents? */
export function canAddContents(doc: string): boolean {
  return can(doc, null, "add-contents");
}

/** How deep this document's contents goes, or `null` for "every level". */
export function contentsDepth(doc: string): number | null {
  const answer = remembered<HeadingEditAnswer>("headingedit:contents-depth", doc, () =>
    headingEdit(doc, null, "contents-depth"),
  );
  return typeof answer?.depth === "number" ? answer.depth : null;
}

// ---------------------------------------------------------------- the edits

/** Make the line at `pos` a heading at any whole level, 1 or deeper. */
export function makeHeading(doc: string, pos: number, level: number): Promise<Edit | null> {
  return act(doc, pos, "make", { level });
}

/** One level shallower — Shift+Tab on a heading, in every outliner. */
export function promote(doc: string, h: HeadingRow): Promise<Edit | null> {
  return act(doc, h.from, "promote");
}

/** One level deeper. */
export function demote(doc: string, h: HeadingRow): Promise<Edit | null> {
  return act(doc, h.from, "demote");
}

/**
 * Move a whole section — heading, body, and every subsection under it — past
 * its neighbour at the same level. Refused when there is nothing to swap with.
 */
export function moveSection(doc: string, h: HeadingRow, by: -1 | 1, pos = h.from): Promise<Edit | null> {
  return act(doc, pos, "move", { by });
}

/**
 * Turn a heading back into an ordinary line, keeping its words.
 *
 * Refused for a heading whose level the prelude fixes: `#סימן`'s number lives in
 * an argument that unwrapping would throw away.
 */
export function unwrapHeading(doc: string, h: HeadingRow): Promise<Edit | null> {
  return act(doc, h.from, "unwrap");
}

/**
 * Set — or clear — the depth of the contents this document already has.
 *
 * `null` is *every level*, which is written by removing the argument rather than
 * by passing a sentinel. Answering `null` means there is no contents to change,
 * which is what greys the control rather than silently doing nothing.
 */
export function setContentsDepth(doc: string, depth: number | null): Promise<Edit | null> {
  return act(doc, null, "set-contents-depth", { depth });
}

/**
 * Insert a table of contents, once — after the title block, and otherwise at
 * the top. `depth` is how many levels enter it, or `null` for all of them.
 *
 * Two asks when a depth is asked for: `commandedit add-contents` puts the call
 * in, and `headingedit set-contents-depth` writes the argument on it. Both are
 * the engine's, and neither is spelled here.
 */
export async function addContents(
  doc: string,
  lang: "he" | "en" = "he",
  depth: number | null = null,
): Promise<Edit | null> {
  const end = beginEdit();
  try {
    let answer;
    try {
      answer = await commandEdit(doc, "add-contents", { lang });
    } catch (e) {
      console.warn("ksav: the contents call did not answer", e);
      return null;
    }
    const made = answer.edit;
    if (!made || typeof made !== "object" || !("text" in made) || typeof made.text !== "string") {
      return null;
    }
    const base: Edit = { text: made.text, caret: made.caret };
    if (depth === null) return base;
    const withDepth = await act(base.text, null, "set-contents-depth", { depth });
    return withDepth ?? base;
  } finally {
    end();
  }
}

/**
 * One registry entry's two questions under **one** shelf key: whether the engine
 * says it can act here, and the edit it answers with.
 *
 * One key because the control is coloured by the first on every caret move and
 * pressed for the second — asked under separate keys a press would be a miss,
 * and a miss reads as "no edit". `structure.ts` asks its list and table entries
 * the same way.
 */
export function asked(
  doc: string,
  pos: number,
  action: string,
  op: HeadingEditOp,
  args: Args = {},
  /** The caret the *edit* is asked about, when it is not the one the predicate is. */
  at: number = pos,
): { can: boolean; edit: Edit | null } | null {
  return remembered<{ can: boolean; edit: Edit | null }>(
    // Both positions are kept: `pos` is the predicate's caret and `at` the
    // edit's, and they are not always the same one.
    `headingedit:${action}:${JSON.stringify(args)}:${pos}:${at}`,
    doc,
    async () => {
      const yes = await headingEdit(doc, pos, "can", { action, ...args }).catch(() => null);
      const did = await headingEdit(doc, at, op, args).catch(() => null);
      const edit = did?.edit ?? null;
      return {
        can: yes?.enabled === true,
        edit: edit ? { text: edit.text, caret: edit.caret } : null,
      };
    },
  );
}

/**
 * The edit the engine answers for one operation, asked rather than read off the
 * shelf.
 *
 * What `asked` cannot do for a control that has no second press: the paragraph
 * style box is used once and the writer expects the line to change. The shelf
 * answers null until the ask lands, so a heading level picked from the box did
 * nothing at all unless that same question had happened to be asked before.
 */
export async function editNow(
  doc: string,
  at: number,
  op: HeadingEditOp,
  args: Args = {},
): Promise<Edit | null> {
  const end = beginEdit();
  try {
    const did = await headingEdit(doc, at, op, args).catch(() => null);
    const edit = did?.edit ?? null;
    return edit ? { text: edit.text, caret: edit.caret } : null;
  } finally {
    end();
  }
}
