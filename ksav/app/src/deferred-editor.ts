import { type Diagnostic } from "@codemirror/lint";
// The editor half of deferred note bodies: the jump, the hover, the lint.
//
// `deferred.ts` is the model — pure text in, edits out. This is the part that
// touches CodeMirror: a key that bounces between a marker and its prose, a
// hover that shows the prose without moving, and a lint for the two failures
// that deferring introduces and that the *page* cannot show you (a marker whose
// body was never written prints a red `?`; a body no marker points at prints
// nothing at all, which is worse).

import { docTextOf, nodesNamed, scan as scanSpans } from "./spans";
import { settings } from "./settings";

/**
 * Whether the bodies at the foot of the file are kept in one block per
 * apparatus.
 *
 * Read here, once, and handed to `deferred.ts` — which has never imported a
 * setting and is not going to start. Every path that *files* a body asks, and
 * that is the whole of the item's second sentence: a tidy that groups and an
 * insertion that appends is a setting that lies about itself.
 */
function grouping(): boolean {
  return settings.deferGrouped === true;
}
import { EditorView, hoverTooltip } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import {
  deferredNear,
  jump,
  NOTE_COMMANDS,
  problems,
  scan,
  sortBodies,
  type Elsewhere,
  type Ref,
} from "./deferred";
import { noteFlow } from "./edits";
import type { Problem } from "./deferred";
import * as runtime from "./runtime";
import { setStatus } from "./runtime";
import { beginEdit } from "./editgate";
import { scanLinter } from "./lintkit";
import { voidAction } from "./asyncaction";
import { t, tf } from "./i18n";

/** Replace the whole document and put the caret somewhere. */
function apply(view: EditorView, text: string, caret: number) {
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    selection: { anchor: Math.min(caret, text.length) },
    scrollIntoView: true,
    annotations: isolateHistory.of("full"),
  });
}

function goTo(view: EditorView, pos: number) {
  view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
  view.focus();
}

/**
 * The one key: go to the other half of whatever the caret is on.
 *
 * A marker sends you to its prose, the prose sends you back to its marker, and
 * a marker with no prose yet gets the line written for it rather than an error
 * message — the same three behaviours `C-c C-c` has in org-mode, which is the
 * entire reason anybody tolerates writing footnotes that way.
 */
export function jumpDeferred(view: EditorView): boolean {
  const text = docTextOf(view.state.doc);
  const pos = view.state.selection.main.head;
  // The presence question is the scan's and is synchronous, so a key with no
  // deferred note under it still declines in the same frame. Where the other
  // half is, is the engine's `deferred` answer (#442).
  if (!deferredNear(text, pos)) {
    setStatus(t("deferNothingHere"), "");
    return false;
  }
  // The jump is a caret move the engine answers: a key pressed while it is
  // out waits for it (`editgate.ts`) instead of typing at the old caret and
  // then being moved away from.
  const end = beginEdit();
  voidAction("general", async () => {
    try {
      const j = await jump(text, pos);
      // The writer may have typed while the answer was on its way: its offsets
      // are about the text it was asked about, not the one on screen now.
      if (docTextOf(view.state.doc) !== text) return;
      if (!j) {
        setStatus(t("deferNothingHere"), "");
        return;
      }
      if (j.kind === "toBody" || j.kind === "toMarker") {
        goTo(view, j.pos);
        setStatus(tf(j.kind === "toBody" ? "deferWentToBody" : "deferWentToMarker", j.name), "");
        return;
      }
      if (j.kind === "bodyMissing") {
        const answer = await noteFlow(text, "create-body", { name: j.name, grouped: grouping() });
        const c = answer.edit;
        if (!c || docTextOf(view.state.doc) !== text) return;
        apply(view, c.text, c.caret ?? 0);
        setStatus(tf("deferWroteBody", j.name), "ok");
        return;
      }
      // A body nothing points at: the marker is what is missing, and only the
      // writer knows where in the sentence it belongs.
      setStatus(tf("deferOrphanHere", j.name), "warn");
    } finally {
      end();
    }
  });
  return true;
}

/**
 * Send the note under the caret to the end — or, with the caret in ordinary
 * text, start a new deferred note there.
 *
 * One action rather than two, because the answer to "what did you mean" is
 * always the same: leave a marker here and put me where the prose goes.
 */
export function deferHere(view: EditorView, lang: "he" | "en" = "he"): boolean {
  const text = docTextOf(view.state.doc);
  const pos = view.state.selection.main.head;
  const end = beginEdit();
  voidAction("general", async () => {
    try {
      const answer = await noteFlow(text, "defer", { pos, lang, grouped: grouping() });
      const c = answer.edit as ({ text: string; caret?: number; moved?: boolean } | null) | undefined;
      if (!c || docTextOf(view.state.doc) !== text) return;
      apply(view, c.text, c.caret ?? 0);
      setStatus(t(c.moved ? "deferMoved" : "deferStarted"), "ok");
    } finally {
      end();
    }
  });
  return true;
}

/** Bring the deferred note under the caret back inline. */
export function recallHere(view: EditorView): boolean {
  const text = docTextOf(view.state.doc);
  const pos = view.state.selection.main.head;
  // Nothing deferred under the caret: decline in the same frame, so the key
  // falls through instead of swallowing the keystroke for an answer that can
  // only be "nothing".
  if (!deferredNear(text, pos)) {
    setStatus(t("deferCannotRecall"), "warn");
    return false;
  }
  const end = beginEdit();
  voidAction("general", async () => {
    try {
      const answer = await noteFlow(text, "inline", { pos });
      const c = answer.edit;
      if (docTextOf(view.state.doc) !== text) return;
      if (!c) {
        setStatus(t("deferCannotRecall"), "warn");
        return;
      }
      apply(view, c.text, c.caret ?? pos);
      setStatus(t("deferRecalled"), "ok");
    } finally {
      end();
    }
  });
  return true;
}

/** Send every inline note in the document to the end. */
export function deferAll(view: EditorView): boolean {
  const text = docTextOf(view.state.doc);
  if (!nodesNamed(scanSpans(text), NOTE_COMMANDS).some((n) => n.bodies.length)) {
    setStatus(t("deferNothingToMove"), "");
    return false;
  }
  const end = beginEdit();
  voidAction("general", async () => {
    try {
      const answer = await noteFlow(text, "defer-all", { grouped: grouping() });
      const c = answer.edit as ({ text: string; moved?: number } | null) | undefined;
      if (docTextOf(view.state.doc) !== text) return;
      if (!c || !c.moved) {
        setStatus(t("deferNothingToMove"), "");
        return;
      }
      apply(view, c.text, view.state.selection.main.head);
      setStatus(tf("deferMovedCount", c.moved), "ok");
    } finally {
      end();
    }
  });
  return true;
}

/** Bring every deferred note back into its sentence. */
export function inlineAll(view: EditorView): boolean {
  const text = docTextOf(view.state.doc);
  const s = scan(text);
  if (!s.refs.some((r) => s.defs.some((d) => d.name === r.name))) {
    setStatus(t("deferNothingToRecall"), "");
    return false;
  }
  const end = beginEdit();
  voidAction("general", async () => {
    try {
      const answer = await noteFlow(text, "inline", { all: true });
      const c = answer.edit as ({ text: string; moved?: number } | null) | undefined;
      if (docTextOf(view.state.doc) !== text) return;
      if (!c || !c.moved) {
        setStatus(t("deferNothingToRecall"), "");
        return;
      }
      apply(view, c.text, view.state.selection.main.head);
      setStatus(tf("deferRecalledCount", c.moved), "ok");
    } finally {
      end();
    }
  });
  return true;
}

/**
 * Put the list at the foot of the file back into reading order.
 *
 * The caret is left where it was rather than followed to a body: this is a tidy
 * of a part of the file the writer is not looking at, and yanking the view down
 * to the note list to prove it happened would be the opposite of the point. The
 * status line says how many moved.
 */
export function sortDeferredBodies(view: EditorView): boolean {
  const before = docTextOf(view.state.doc);
  const { text, moved } = sortBodies(before, settings.deferGrouped === true);
  if (text === before) {
    setStatus(t("deferAlreadySorted"), "");
    return false;
  }
  apply(view, text, view.state.selection.main.head);
  setStatus(moved ? tf("deferSortedCount", moved) : t("deferRenumbered"), "ok");
  return true;
}

// ---------------------------------------------------------------- the lint

function message(p: Problem): string {
  if (p.kind === "dangling") return tf("deferLintDangling", p.name);
  if (p.kind === "orphan") return tf("deferLintOrphan", p.name);
  return tf("deferLintDuplicate", p.name);
}

/** Remove a body, recomputing its span first — the writer may have typed since. */
function deleteBody(view: EditorView, name: string, which: "first" | "last") {
  const text = docTextOf(view.state.doc);
  const all = scan(text).defs.filter((d) => d.name === name);
  const d = which === "first" ? all[0] : all[all.length - 1];
  if (!d) return;
  // Take the whole line when the definition has one to itself, so removing a
  // body does not leave a blank line behind in the region.
  const ls = text.lastIndexOf("\n", d.from - 1) + 1;
  const leNext = text.indexOf("\n", d.to);
  const le = leNext < 0 ? text.length : leNext;
  const alone = text.slice(ls, d.from).trim() === "" && text.slice(d.to, le).trim() === "";
  view.dispatch({
    changes: alone
      ? { from: ls === 0 ? 0 : ls - 1, to: le, insert: "" }
      : { from: d.from, to: d.to, insert: "" },
    annotations: isolateHistory.of("full"),
  });
}

/**
 * What the rest of the sefer answers for, for the lint to read.
 *
 * A note whose prose is filed in a companion document is one pair written across
 * two files, and each half read alone is a fault — the marker with no body here,
 * the body with no marker there. Both squiggles would be wrong.
 *
 * A holder rather than a lookup because a CodeMirror linter runs synchronously
 * and the other documents live in IndexedDB. It is filled by the compile path,
 * which already reads every included document to build the request, so this
 * costs nothing and is never staler than the last compile.
 */
let elsewhere: Elsewhere = {};

/** Told by whoever last collected the sefer's other documents. */
export function noteNamesElsewhere(next: Elsewhere): void {
  elsewhere = next;
}

const deferredLinter = scanLinter((text, spans) =>
  problems(text, elsewhere, spans).map((p): Diagnostic => {
      const actions =
        p.kind === "dangling"
          ? [
              {
                name: t("deferWriteBodyAction"),
                apply: (v: EditorView) => {
                  const doc = docTextOf(v.state.doc);
                  void noteFlow(doc, "create-body", { name: p.name, grouped: grouping() }).then((answer) => {
                    const c = answer.edit;
                    if (c && docTextOf(v.state.doc) === doc) apply(v, c.text, c.caret ?? 0);
                  });
                },
              },
            ]
          : [
              {
                name: t("deferDeleteBodyAction"),
                apply: (v: EditorView) =>
                  deleteBody(v, p.name, p.kind === "duplicate" ? "last" : "first"),
              },
            ];
      return {
        from: p.from,
        to: Math.max(p.to, p.from + 1),
        // An orphan body is a note nobody will ever read, but the document is
        // otherwise sound — a warning, where a dangling marker prints a red `?`
        // on the page and is an error.
        severity: p.kind === "dangling" ? "error" : "warning",
        source: "ksav",
        message: message(p),
        actions,
      };
    }),
  // The same delay as the bracket lint: long enough not to fire while a name is
  // half-typed, since every name is dangling for the moment before its body.
  { delay: 600 });

// ---------------------------------------------------------------- the hover

/** As much of a body as belongs in a tooltip. */
function excerpt(s: string): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > 240 ? `${one.slice(0, 240)}…` : one;
}

/**
 * Show the prose without going to it.
 *
 * The point of deferring is that the body is not in front of you; the cost is
 * that you cannot see it while you read the sentence. This gives it back for
 * the two seconds it takes to check, which is most of what the jump is used for.
 */
const deferredHover = hoverTooltip(async (view, pos) => {
  const backend = runtime.backend;
  if (!backend) return null;
  const text = docTextOf(view.state.doc);
  try {
    const scanned = await backend.deferred(text, "scan");
    const ref = ((scanned.refs ?? []) as Ref[])
      .filter((r) => pos >= r.from && pos <= r.to)
      .sort((a, b) => b.from - a.from)[0];
    if (!ref) return null;
    const answer = await backend.deferred(text, "body", undefined, ref.name);
    const body = answer.body ?? null;
  return {
    pos: ref.from,
    end: ref.to,
    above: true,
    create: () => {
      const dom = document.createElement("div");
      dom.className = "cm-tooltip-defer";
      dom.textContent = body == null ? tf("deferLintDangling", ref.name) : excerpt(body);
      if (body == null) dom.classList.add("missing");
      return { dom };
    },
  };
  } catch (e) {
    // A dropped hover ask is no tooltip, not an unhandled rejection.
    console.warn("ksav: the deferred note hover did not answer", e);
    return null;
  }
});

const deferredTheme = EditorView.baseTheme({
  ".cm-tooltip-defer": {
    maxWidth: "34em",
    padding: "6px 9px",
    lineHeight: "1.45",
    fontSize: "0.92em",
  },
  ".cm-tooltip-defer.missing": { color: "#b91c1c" },
});

// No `lintGutter()` here: `bracketLint` already installs one, and a second
// would put two gutters side by side showing the same marks.
export const deferredNotes = [deferredLinter, deferredHover, deferredTheme];
