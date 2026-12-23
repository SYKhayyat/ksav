import { lintGutter, type Diagnostic } from "@codemirror/lint";
// The editor half of bracket healing: an engine finding drawn as a gutter
// marker, an underline, and a one-click fix.
//
// The point is *where* the error is reported. Typst can only tell you a group is
// unbalanced once it reaches end of file, so its message lands at the bottom of
// the document, nowhere near the mistake. This marks the opener that never
// closes, names its command, and offers to close it — before any compile runs.
//
// Which delimiter is unclosed, where the missing closer belongs and what
// repairs each problem is the engine's `brackets analyze` now (#444): this file
// asks, and draws the answer. Nothing here decides anything — not which opener
// is the orphan, not where a `]` belongs, not which of the three repairs an
// unterminated comment takes.

import { docTextOf } from "./spans";
import type { EditorView } from "@codemirror/view";
import type { BracketListAnswer, BracketProblem, BracketsAnswer } from "./api";
import { brackets, listEdit } from "./edits";
import { orphanChildren } from "./mode";
import { t, tf } from "./i18n";
import { scanLinter } from "./lintkit";

function message(p: BracketProblem): string {
  if (p.kind === "unclosed") {
    return p.cmd ? tf("lintUnclosedCmd", p.cmd) : tf("lintUnclosed", p.ch ?? "");
  }
  if (p.kind === "stray") return tf("lintStray", p.ch ?? "");
  return t("lintUnterminatedComment");
}

/**
 * What the engine says is unbalanced in `text`.
 *
 * A dropped ask answers "nothing wrong": a lint that invents a finding no rule
 * stands behind is worse than a lint that says nothing for a frame. The repair
 * paths below check the same answer for the edit before dispatching, so a
 * dropped ask there repairs nothing rather than the wrong thing.
 */
async function analysis(text: string): Promise<BracketsAnswer> {
  try {
    return await brackets(text, "analyze");
  } catch (e) {
    console.warn("ksav: the bracket analysis did not answer", e);
    return { problems: [], edits: [] };
  }
}

/** Repair one problem, leaving the rest of the document alone. */
async function healOne(view: EditorView, p: BracketProblem): Promise<void> {
  const text = docTextOf(view.state.doc);
  // Asked again against the text the dispatch will land on: the writer may have
  // typed since the lint ran, which moves every position after the edit.
  const answer = await analysis(text);
  if (docTextOf(view.state.doc) !== text) return;
  const problems = answer.problems ?? [];
  const fresh = problems.find((q) => q.kind === p.kind && q.pos === p.pos) ?? p;
  if (fresh.kind === "unclosed" && fresh.closer != null && fresh.healAt != null) {
    view.dispatch({
      changes: { from: fresh.healAt, to: fresh.healAt, insert: fresh.closer },
      selection: { anchor: fresh.healAt + 1 },
      scrollIntoView: true,
    });
  } else if (fresh.kind === "stray") {
    view.dispatch({ changes: { from: fresh.pos, to: fresh.pos + 1, insert: "" } });
  } else {
    // The unterminated comment. Taken from the engine's own `edits` rather than
    // spelled again here: these were two copies of one repair and they had
    // drifted — one appended `\n*/` and the other `*/`, so healing one problem
    // and healing all of them produced different documents, and only one of them
    // kept the line count the diagnostic mapping depends on.
    const end = view.state.doc.length;
    const edit = (answer.edits ?? []).find((e) => e.from === text.length);
    if (!edit) return;
    view.dispatch({ changes: { from: end, to: end, insert: edit.insert } });
  }
}

/**
 * Repair everything at once, and say how many problems it closed.
 *
 * A promise now: the edits are the engine's `brackets analyze` answer, and the
 * surfaces that call it say what was fixed when the answer lands.
 */
export async function healAll(view: EditorView): Promise<number> {
  const text = docTextOf(view.state.doc);
  const { problems, edits } = await analysis(text);
  if (!edits || !edits.length) return 0;
  if (docTextOf(view.state.doc) !== text) return 0;
  view.dispatch({ changes: edits });
  return problems?.length ?? 0;
}

/**
 * A `#פריט` or a `#תא` with no list or table around it.
 *
 * The engine draws a badge on one of these now, so the preview says so — but
 * the preview says it *where the page is*, and this says it where the writing
 * is, which for a mistake made while typing is the difference between noticing
 * and not. Same argument as the module opening: report it at the mistake.
 *
 * No `actions`. There is no one repair — the writer may have meant to open a
 * list around it, or to have typed something else entirely, and a quick fix
 * that guesses wrong on a structural command is worse than none.
 */
function orphanDiagnostics(text: string, spans?: import("./spans").Scan): Diagnostic[] {
  return orphanChildren(text, spans).map((o) => ({
    from: o.from,
    to: o.to,
    severity: "error" as const,
    source: "ksav",
    message: tf("lintOrphanChild", o.name),
  }));
}

/**
 * A list whose items are in its body rather than its argument list.
 *
 * Not an error: the engine lays all three spellings out identically, and saying
 * "error" about a list that prints correctly is how a writer learns to ignore
 * the gutter. It is an *offer* — the list ribbon writes into the argument list,
 * so add-item, split, indent, outdent and both moves are grey until the list is
 * in that form, and this is the one click that puts it there.
 */
async function bracketListDiagnostics(text: string): Promise<Diagnostic[]> {
  let lists: BracketListAnswer[] = [];
  try {
    // Which lists are in the body-bracket form, and what the argument form of
    // each one is, is the engine's `listedit bracket-lists` (#444).
    lists = (await listEdit(text, "bracket-lists")).lists ?? [];
  } catch (e) {
    console.warn("ksav: the bracket-list ask did not answer", e);
    return [];
  }
  return lists.map((l) => ({
    from: l.from,
    to: l.to,
    severity: "info" as const,
    source: "ksav",
    message: tf("lintBracketList", l.name),
    actions: [
      {
        name: t("lintBracketListAction"),
        apply: (view: EditorView) => {
          void applyBracketList(view, l.from);
        },
      },
    ],
  }));
}

/**
 * Put one bracket-form list into the argument form, from the engine's answer.
 *
 * Asked again against the live document: the writer may have typed since the
 * lint ran, which moves every position after the edit. A dropped ask changes
 * nothing.
 */
async function applyBracketList(view: EditorView, from: number): Promise<void> {
  const text = docTextOf(view.state.doc);
  const answer = await listEdit(text, "bracket-lists").catch(() => null);
  if (!answer || docTextOf(view.state.doc) !== text) return;
  const now = (answer.lists ?? []).find((q) => q.from === from);
  if (!now) return;
  view.dispatch({
    changes: { from: now.from, to: now.to, insert: now.text },
    selection: { anchor: now.from + now.text.length },
    scrollIntoView: true,
  });
}

const bracketLinter = scanLinter(
  async (text, spans) => {
    const orphans = orphanDiagnostics(text, spans).concat(await bracketListDiagnostics(text));
    const { problems } = await analysis(text);
    if (!problems || !problems.length) return orphans;
    return orphans.concat(
      problems.map((p): Diagnostic => {
        const actions = [
          { name: t("healAction"), apply: (v: EditorView) => void healOne(v, p) },
        ];
        if (problems.length > 1) {
          actions.push({
            name: t("healAllAction"),
            apply: (v: EditorView) => {
              void healAll(v);
            },
          });
        }
        return {
          // A one-character range: the marker sits on the offending delimiter
          // itself, so the squiggle points at a character rather than a region.
          from: p.pos,
          to: Math.min(p.pos + 1, text.length),
          severity: "error",
          source: "ksav",
          message: message(p),
          actions,
        };
      }),
    );
  },
  // Long enough that it does not fire mid-word while a group is legitimately
  // half-typed — every `#הערה[` is unclosed for the moment before its body.
  { delay: 600 },
);

export const bracketLint = [bracketLinter, lintGutter()];
