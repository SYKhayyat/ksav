// A series whose numbers no longer say where its members are.
//
// The engine's `numbering` service is the model — which members there are and
// what each ought to be numbered (#442). This is the mark on the line and the
// one click that fixes it.
//
// # Why a lint and not only an automatic renumber
//
// The insertion path resequences when a series member is inserted. That covers
// *insert*. It cannot cover the other two the margin note names — **delete** and
// **move** — because those are not an insertion path. A writer deletes a siman
// by selecting it and pressing a key, and drags one by cut and paste, and there
// is no moment in either where this application is asked a question.
//
// So the document is watched instead of the gesture. That is also the honest
// shape for a document opened from a file, or edited by somebody else, or
// merged: whatever put the numbers out of order, they are out of order now.
//
// # Why `warning` and not `info`
//
// Because unlike a source note without a ref, this is not a capability being
// pointed at. Two simanim numbered ב׳ is wrong on the page, in the printed
// sefer, in the index and in the outline — and it is wrong in a way that reads
// as a typo the writer made rather than as a consequence of the edit they made
// three screens ago.

import type { EditorView } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import { t, tf } from "./i18n";
import { outOfSequence, resequenceAt } from "./numbering";
import { docTextOf } from "./spans";
import { settings } from "./settings";
import { scanLinter } from "./lintkit";
import * as runtime from "./runtime";
import { voidAction } from "./asyncaction";

/** One number that disagrees with its position: a range and what it should say. */
export interface NumberMark {
  from: number;
  to: number;
  written: string;
  wanted: string;
}

/**
 * Every number in the document that disagrees with its position.
 *
 * Separated from the `linter()` below so the answer can be asserted without an
 * editor — the split `insertion.ts` makes, for the same class of bug: a model that
 * is right and a mark on the wrong span is a defect no test of the model
 * catches, and here the span is a numeral three characters wide.
 */
export async function numberMarks(text: string): Promise<NumberMark[]> {
  return (await outOfSequence(text)).map((n) => ({
    from: n.from,
    to: n.to,
    written: n.written,
    wanted: n.wanted,
  }));
}

/** Put every series back in sequence. Returns how many numbers changed. */
export async function renumberAll(view: EditorView): Promise<number> {
  const text = docTextOf(view.state.doc);
  const { text: next, caret: moved, changed } = await resequenceAt(text, view.state.selection.main.head);
  if (!changed) return 0;
  if (docTextOf(view.state.doc) !== text) return 0;
  view.dispatch({
    changes: { from: 0, to: text.length, insert: next },
    selection: { anchor: Math.min(moved, next.length) },
    annotations: isolateHistory.of("full"),
  });
  return changed;
}

const numberingLinter = scanLinter(async (text) =>
  (await numberMarks(text)).map((m) => ({
    from: m.from,
    to: m.to,
    severity: "warning" as const,
    message: tf("numberOutOfSequence", m.written, m.wanted),
    actions: [
      {
        name: t("renumberSeries"),
        apply: (v: EditorView) => {
          voidAction("general", async () => {
            await renumberAll(v);
          });
        },
      },
    ],
  })),
);

export const numberingMarks = [numberingLinter];

// ------------------------------------------------------- keeping a series in order
//
// A siman's number is written into the source by hand, because that is what a
// siman *is*. Insert one in the middle and `insertSnippet` renumbers the rest;
// delete one, or move one, and nothing did — there was a warning on the line
// and a click to take it.
//
// The wait is deliberately long. This rewrites the writer's own characters, and
// doing it between two keystrokes of a numeral they are in the middle of typing
// would be a fight rather than a help; a second of quiet is the difference
// between "I finished an edit" and "I am mid-word".
let renumberTimer: number | undefined;
const RENUMBER_DEBOUNCE_MS = 1000;

/** The debounced keeper of the series, called from the shell's change path. */
export function scheduleRenumber() {
  clearTimeout(renumberTimer);
  if (settings.renumberAuto === false) return;
  renumberTimer = window.setTimeout(() => voidAction("general", renumberNow), RENUMBER_DEBOUNCE_MS);
}

/**
 * Put every series back in order, if any of it is out.
 *
 * Two refusals, and both are about not fighting the writer. A selection that
 * covers a number being rewritten is an edit in progress — leave it. And a
 * caret **inside** one of the numerals about to change is somebody typing that
 * numeral, which is the one case where the document is out of order *on
 * purpose*, for as long as it takes to finish the word.
 */
export async function renumberNow(): Promise<void> {
  const view = runtime.view;
  if (!view || settings.renumberAuto === false) return;
  const text = docTextOf(view.state.doc);
  const wrong = await outOfSequence(text);
  if (!wrong.length) return;
  const sel = view.state.selection.main;
  if (wrong.some((n) => sel.from <= n.to && sel.to >= n.from)) return;
  if (docTextOf(view.state.doc) !== text) return;
  const changed = await renumberAll(view);
  // Said out loud, and configurably so — the item asks for it in those words.
  // Software that rewrites the writer's own characters and says nothing is
  // software the writer cannot trust, however right it is.
  if (changed && settings.renumberReport !== false) {
    runtime.setStatus(tf("renumbered", changed), "ok");
  }
}
