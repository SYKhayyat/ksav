import { lintGutter, type Diagnostic } from "@codemirror/lint";
// The editor half of bracket healing: turns the engine's `brackets` answer into
// a gutter marker, an underline, and a one-click fix.
//
// The point is *where* the error is reported. Typst can only tell you a group is
// unbalanced once it reaches end of file, so its message lands at the bottom of
// the document, nowhere near the mistake. This marks the opener that never
// closes, names its command, and offers to close it — before any compile runs.
//
// The findings themselves are the engine's `brackets` service (#442, #443):
// the unbalanced delimiters, the orphan structural children and the bracket
// lists are all answered there (`engine/src/docmodel.rs`). This module maps an
// answer to a CodeMirror diagnostic and dispatches the edit the engine named.

import { docTextOf } from "./spans";
import type { EditorView } from "@codemirror/view";
import type { BracketProblem } from "./api";
import { t, tf } from "./i18n";
import { scanLinter } from "./lintkit";
import * as runtime from "./runtime";
import { voidAction } from "./asyncaction";

function message(p: BracketProblem): string {
  if (p.kind === "unclosed") {
    return p.cmd ? tf("lintUnclosedCmd", p.cmd) : tf("lintUnclosed", p.ch ?? "");
  }
  if (p.kind === "stray") return tf("lintStray", p.ch ?? "");
  return t("lintUnterminatedComment");
}

/** Repair one problem, leaving the rest of the document alone. */
async function healOne(view: EditorView, p: BracketProblem): Promise<void> {
  const backend = runtime.backend;
  if (!backend) return;
  const text = docTextOf(view.state.doc);
  // Recompute against the current text: the writer may have typed since the
  // lint ran, which moves every position after the edit.
  const answer = await backend.brackets(text, "analyze");
  const fresh = (answer.problems ?? []).find((q) => q.kind === p.kind && q.pos === p.pos) ?? p;
  if (fresh.kind === "unclosed") {
    const at = fresh.healAt ?? fresh.pos;
    view.dispatch({
      changes: { from: at, to: at, insert: fresh.closer ?? "" },
      selection: { anchor: at + 1 },
      scrollIntoView: true,
    });
  } else if (fresh.kind === "stray") {
    view.dispatch({ changes: { from: fresh.pos, to: fresh.pos + 1, insert: "" } });
  } else {
    // Taken from the engine's own edits rather than spelled again here. These
    // were two copies of one repair and they had drifted: this one appended
    // `\n*/` and the batch repair appended `*/`, so healing one problem and
    // healing all of them produced different documents — and only one of them
    // kept the line count the diagnostic mapping depends on.
    const end = view.state.doc.length;
    const edit = (answer.edits ?? []).find((e) => e.from === text.length);
    view.dispatch({ changes: { from: end, to: end, insert: edit?.insert ?? "*/" } });
  }
}

/** Repair everything at once. Returns how many problems it closed. */
export async function healAll(view: EditorView): Promise<number> {
  const backend = runtime.backend;
  if (!backend) return 0;
  const text = docTextOf(view.state.doc);
  const answer = await backend.brackets(text, "analyze");
  if (docTextOf(view.state.doc) !== text) return 0;
  const edits = answer.edits ?? [];
  if (!edits.length) return 0;
  view.dispatch({ changes: edits });
  return (answer.problems ?? []).length;
}

const bracketLinter = scanLinter(
  async (text) => {
    const backend = runtime.backend;
    if (!backend) return [];
    const answer = await backend.brackets(text, "analyze");
    const out: Diagnostic[] = [];
    for (const o of answer.orphans ?? []) {
      out.push({
        from: o.from,
        to: o.to,
        severity: "error" as const,
        source: "ksav",
        message: tf("lintOrphanChild", o.name),
      });
    }
    for (const l of answer.lists ?? []) {
      out.push({
        from: l.from,
        to: l.to,
        severity: "info" as const,
        source: "ksav",
        message: tf("lintBracketList", l.name),
        actions: [
          {
            name: t("lintBracketListAction"),
            apply: (view: EditorView) => {
              voidAction("general", async () => {
                const now = docTextOf(view.state.doc);
                const fresh = await backend.brackets(now, "analyze");
                const row = (fresh.lists ?? []).find((q) => q.from === l.from);
                if (!row) return;
                view.dispatch({
                  changes: { from: row.from, to: row.to, insert: row.text },
                  selection: { anchor: row.from + row.text.length },
                  scrollIntoView: true,
                });
              });
            },
          },
        ],
      });
    }
    const problems = answer.problems ?? [];
    for (const p of problems) {
      const actions = [
        {
          name: t("healAction"),
          apply: (v: EditorView) => voidAction("general", () => healOne(v, p)),
        },
      ];
      if (problems.length > 1) {
        actions.push({
          name: t("healAllAction"),
          apply: (v: EditorView) =>
            voidAction("general", async () => {
              await healAll(v);
            }),
        });
      }
      out.push({
        // A one-character range: the marker sits on the offending delimiter
        // itself, so the squiggle points at a character rather than a region.
        from: p.pos,
        to: Math.min(p.pos + 1, text.length),
        severity: "error",
        source: "ksav",
        message: message(p),
        actions,
      });
    }
    return out;
  },
  // Long enough that it does not fire mid-word while a group is legitimately
  // half-typed — every `#הערה[` is unclosed for the moment before its body.
  { delay: 600 },
);

export const bracketLint = [bracketLinter, lintGutter()];
