// Paragraph alignment: which edge the caret's paragraph is already aligned to.
//
// The alignment *rules* are the engine's now (#444): what a press of one of the
// three buttons does to a paragraph — wrap it, retarget the name in place, take
// the call off again, and what that does to a multi-paragraph selection — is
// `insertedit plan`'s `rewrite` answer. The rules' reasoning is in
// `engine/src/edits.rs` (`align_plan`), and the three commands come from the
// prelude's own aliases.
//
// What is left here is the one question the ribbon asks on every caret move to
// decide which of the three buttons is pressed: `insertedit edge-at`. A word
// processor shows the current alignment the way it shows bold, and without it
// the three buttons were a guess. It is a shelf read because the ribbon draws
// synchronously; a miss leaves all three unlit for a frame.

import type { InsertEditAnswer } from "./api";
import { insertEdit, remembered } from "./edits";

/** The three edges, in the order every surface offers them (`settings.ALIGN_ORDER`). */
export const ALIGN_EDGES = ["left", "center", "right"] as const;
export type AlignEdge = (typeof ALIGN_EDGES)[number];

/**
 * Which edge a document position is already aligned to, for the ribbon's own
 * state: `null` in ordinary prose, which is not "left" — it is whatever the
 * document says, and the button that would have to be pressed to change it is
 * nobody's guess.
 */
export function edgeAt(doc: string, pos: number): AlignEdge | null {
  const answer = remembered<InsertEditAnswer>(`insertedit:edge-at:${pos}`, doc, () =>
    insertEdit(doc, "edge-at", { pos }),
  );
  const edge = answer?.edge;
  return edge === "left" || edge === "center" || edge === "right" ? edge : null;
}
