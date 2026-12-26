// Selecting a tag, from a click on its bracket or from a key.
//
// #84 makes nesting legible; this makes it grabbable. #84's guide says a note is
// three levels deep, and the obvious next want is *"select that note"* — which
// today is a careful drag from a column you are guessing at, on a line you are
// guessing the width of.
//
// Three ways in, and one range underneath all of them:
//
//   · **click** an opening `[` — selects per the setting (`body` or `whole`)
//   · **`Alt`+click** — always selects the other one, so both are reachable
//     without ever touching the setting
//   · **two key bindings**, one per answer, in `DEFAULT_KEYS` like every action
//
// # Two sources of truth that already exist
//
// `scan()` pairs delimiters into `Frame { open, close }`. `delimiters()` walks the
// same document and reports every bracket with an `opener` flag. Both know which
// `]` closes which `[`, they were written separately, and `deferred.ts:1520`
// records what happens when two answers to "where does this end?" sit next to each
// other: a rewriter silently reshaped the writer's own source and nothing said so.
//
// So this module reads **one** of them — `scan()`, which already skips comments
// and code samples, where a `[` is prose — and `delimits.test.mjs` asserts the
// other one reaches the same answer for every tag in a document. Not a comment.
// A test, on every bracket in the file. (The file was once named `brackets-agree`
// and was renamed; the sentence naming it was not, which is
// why `documentation.test.mjs` now checks that every test file named in the
// sources exists.)

import { docTextOf, scan, type Frame } from "./spans";
import type { EditorState, Extension, TransactionSpec } from "@codemirror/state";
import { EditorSelection, StateEffect, StateField } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import * as runtime from "./runtime";

/** Which of the two answers a selection should be. */
export type TagSelection = "body" | "whole";

/** What `Alt`+click does to the setting: give me the other one. */
export const otherSelection = (mode: TagSelection): TagSelection =>
  mode === "body" ? "whole" : "body";

/**
 * A tag, as a range.
 *
 * `body` is the words between the brackets — selecting it and typing replaces the
 * note's contents and leaves the note a note. `whole` is the call including its
 * brackets, which is what *moving* a note needs, and which is why typing over it
 * has to put the brackets back: see `typingRestoresBrackets`.
 */
export interface TagRange {
  /** Between the brackets, brackets excluded. `from === to` for `#הערה[]`. */
  body: { from: number; to: number };
  /** The whole call, `#הערה[…]`, brackets included. Equals `body` for a bare group. */
  whole: { from: number; to: number };
  /** The command that owns the tag; `""` for a bare `[…]`. */
  name: string;
  /** The frame, so a caller can ask whether it ever closes. */
  frame: Frame;
  /**
   * Does this tag have a `]`?
   *
   * Settled once, here, because this is the only place the document's own length
   * is known — `Frame.close` is `text.length` for a group that never closes, so
   * the question cannot be answered by looking at the frame alone afterwards.
   */
  closed: boolean;
}

/** The selection `mode` means, as a range into the document. */
export function rangeFor(tag: TagRange, mode: TagSelection): { from: number; to: number } {
  return mode === "body" ? tag.body : tag.whole;
}

// ---------------------------------------------------- the engine's tag answer
//
// Which tag an opener or a caret belongs to is the engine's `tags` service
// (#442). It used to be `tagAtOpener`/`tagContaining` walking the scan here;
// those walkers are deleted. What is left is the selection: an async ask, a
// short-lived cache for the key binding, and the typing rule below.

/** The wire's tag, as `docmodel.rs::tags_request` writes it. */
interface WireTag {
  body?: { from: number; to: number };
  whole?: { from: number; to: number };
  name?: string;
  frame?: Frame;
  closed?: boolean;
}

function asTag(value: unknown): TagRange | null {
  if (!value || typeof value !== "object") return null;
  const v = value as WireTag;
  if (!v.body || !v.whole || !v.frame) return null;
  return { body: v.body, whole: v.whole, name: v.name ?? "", frame: v.frame, closed: !!v.closed };
}

async function askTag(
  text: string,
  pos: number,
  op: "at-opener" | "containing",
): Promise<TagRange | null> {
  const backend = runtime.backend;
  if (!backend || typeof backend.tags !== "function") return null;
  try {
    return asTag((await backend.tags(text, pos, op)).tag);
  } catch {
    // silent: the tag answer only shapes what the selection keys act on; a
    // dropped ask leaves them with no tag rather than reporting a failure.
    return null;
  }
}

/** The last engine answer for the caret, kept so a key press can read it sync. */
let cached: { doc: string; pos: number; tag: TagRange | null } | null = null;
let prefetchTimer: ReturnType<typeof setTimeout> | undefined;

/** The innermost tag around the caret of `state` — what the selection keys ask. */
export function tagAroundCaret(state: EditorState): TagRange | null {
  const doc = docTextOf(state.doc);
  const pos = state.selection.main.head;
  return cached && cached.doc === doc && cached.pos === pos ? cached.tag : null;
}

/** One engine ask after a pause in moving the caret, never one per keystroke. */
function prefetchTag(view: EditorView): void {
  clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(() => {
    const doc = docTextOf(view.state.doc);
    const pos = view.state.selection.main.head;
    if (cached && cached.doc === doc && cached.pos === pos) return;
    void askTag(doc, pos, "containing").then((tag) => {
      if (docTextOf(view.state.doc) === doc && view.state.selection.main.head === pos) {
        cached = { doc, pos, tag };
      }
    });
  }, 120);
}

/**
 # Typing over a whole-tag selection puts the brackets back.

 Decided, and unchanged: selecting `#הערה[…]` whole and typing over it would
 otherwise leave plain text where a note was. That is the bracket rule's *"the
 worst moment in Ksav"* happening **as a feature** — the one place this application
 is allowed to delete a bracket silently should be the one place it never does.

 So a whole-tag selection types back as `#הערה[` + what you typed + `]`.

 And the test that holds this is not "the brackets are still there afterwards",
 which a string comparison proves while the selection has quietly become a cursor.
 It is that the replacement is **symmetric**: apply it, and the tag is still a tag
 with the same body — so undo, re-select and delete all still work, because the
 thing on screen was never a bare string.

 ## Why `whole` only

 Selecting the **body** and typing should replace the words and nothing else.
 Wrapping body-typed text back in brackets would put a note inside every note the
 writer ever retyped one word in, which is not a restore — it is a second edit
 nobody asked for. The rule is about not *losing* structure, never about adding
 it.
 */
export function typingRestoresBrackets(
  tag: TagRange,
  mode: TagSelection,
  text: string,
  doc?: string,
): TransactionSpec | null {
  if (mode !== "whole") return null;
  // No `]` to put back. Printing one the writer never typed is the mirror image of
  // the bug this rule exists to prevent: inventing structure rather than losing it.
  if (!tag.closed) return null;
  const open = `[`;
  const close = `]`;
  // The head is the command and any arguments (`#הערה(ערוץ: "סוף")`), not
  // just its name: rebuilding it from `tag.name` alone silently dropped the
  // arguments and any later bodies (`#גמרא[ברכות][ב.]`) when the writer typed
  // over the whole selection. With the document in hand, keep everything the
  // call had except the body that is being replaced.
  const head = doc
    ? doc.slice(tag.whole.from, tag.frame.open) + open
    : tag.name
      ? `#${tag.name}${open}`
      : open;
  const tail = doc ? doc.slice(tag.frame.close + 1, tag.whole.to) : "";
  return {
    changes: { from: tag.whole.from, to: tag.whole.to, insert: `${head}${text}${close}${tail}` },
  };
}

// The selection made by a click or a key, remembered so that typing over it can be
// recognised as typing over *this* thing rather than over an arbitrary range the
// writer dragged to exactly the same offsets.
const TAG_SELECTION = StateEffect.define<{
  from: number;
  to: number;
  mode: TagSelection;
  tag: TagRange;
} | null>();

/** Set by `selectTag`; read by the input handler. Cleared on any other selection. */
const tagSelectionField = StateField.define<{
  from: number;
  to: number;
  mode: TagSelection;
  tag: TagRange;
} | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(TAG_SELECTION)) return e.value;
    // Any selection the writer made themselves stops being ours. A `Transaction`
    // reports a changed selection as `tr.selection` being set at all — there is no
    // `selectionSet` on this type — and the field is cleared by moving the caret,
    // which is what must happen when the writer clicks elsewhere by hand.
    if (tr.selection && !tr.isUserEvent("selectTag")) return null;
    return value;
  },
});

/**
 * The transaction that selects `tag` as `mode`.
 *
 * A spec rather than a dispatch, so the selection can be built and read in a test
 * with no view in it — and so there is exactly one place that knows what selecting
 * a tag *is*, whether the writer clicked, pressed a key, or ran a macro.
 */
function tagSelectionSpec(tag: TagRange, mode: TagSelection): TransactionSpec {
  const { from, to } = rangeFor(tag, mode);
  return {
    selection: EditorSelection.range(from, to),
    // Marked, so typing over it can tell a tag selection from a range the writer
    // dragged to exactly the same offsets.
    effects: TAG_SELECTION.of({ from, to, mode, tag }),
    scrollIntoView: true,
  };
}

/** Select `tag` as `mode` in `view`. */
export function selectTag(view: EditorView, tag: TagRange, mode: TagSelection): boolean {
  view.dispatch(tagSelectionSpec(tag, mode));
  return true;
}

/**
 * Do the click-and-type wiring. Kept apart from the pure geometry above so that
 * everything above can be tested without a `DOM`, which this suite has none of.
 */
export function tagSelectExtension(mode: () => TagSelection): Extension {
  return [
    tagSelectionField,
    ViewPlugin.define((view: EditorView) => {
      prefetchTag(view);
      return {
        update(u: ViewUpdate) {
          if (u.selectionSet || u.docChanged) prefetchTag(u.view);
        },
      };
    }),
    // `Alt` is free here: `main.ts:10810` and `main.ts:14235` both let modified
    // keys through so `Mod-S` still saves with a hydra up, and `Shift`+click
    // already selects a range in the preview (`jump.ts:isPlainClick`) — it had a
    // job before this.
    EditorView.domEventHandlers({
      // **The view is the second parameter, not `this`.** #90.
      //
      // CodeMirror 6's `domEventHandlers` types every handler as
      // `(event, view) => boolean | void` and calls it that way — it does **not**
      // bind `this`. In an ES module that means `this` is `undefined`, so the
      // three uses below were `this.posAtCoords`, `this.state` and
      // `selectTag(this, …)`, and the first one threw
      // `TypeError: this.posAtCoords is not a function` on every left-click on a
      // `[`. The handler never got past its second line.
      //
      // It survived because `main.ts:2251` does the identical thing **correctly**
      // (`v.posAtCoords(…)`), so the pattern is present in the codebase and reads
      // as settled. Nothing compared the two call sites. That is the whole of
      // #90, and it is the same shape as `spans.ts`'s eleven delimiter matchers:
      // a rule that is right somewhere is not a rule.
      //
      // And it survived locally because this file is deliberately split so that
      // "everything above can be tested without a `DOM`, which this suite has none
      // of" — the geometry is covered, and this wiring is exactly the part that
      // is not. Only the assembled-app CI job, which opens a real browser, saw it.
      mousedown(event, view) {
        if (event.button !== 0) return false;
        const pos = (event.target as HTMLElement | null)?.closest?.(".cm-content")
          ? view.posAtCoords({ x: event.clientX, y: event.clientY })
          : null;
        if (pos == null) return false;
        const doc = docTextOf(view.state.doc);
        // Whether this click is on a tag opener is the engine lexer's own fact
        // (`scan` is its wasm projection); the tag's ranges come from `tags`.
        if (!scan(doc).frames.some((f) => f.open === pos && doc[pos] === "[")) return false;
        if (!runtime.backend || typeof runtime.backend.tags !== "function") return false;
        event.preventDefault();
        const want = event.altKey ? otherSelection(mode()) : mode();
        void askTag(doc, pos, "at-opener").then((tag) => {
          if (tag && docTextOf(view.state.doc) === doc) selectTag(view, tag, want);
        });
        return true;
      },
    }),
    EditorView.inputHandler.of((view, from, to, text) => {
      const marked = view.state.field(tagSelectionField, false);
      if (!marked || !text) return false;
      // Only ours, and only if the writer has not moved the caret since.
      if (from !== marked.from || to !== marked.to) return false;
      if (marked.mode !== "whole") return false;
      const spec = typingRestoresBrackets(marked.tag, marked.mode, text, docTextOf(view.state.doc));
      if (!spec) return false;
      view.dispatch({ ...spec, userEvent: "input.type" });
      return true;
    }),
  ];
}