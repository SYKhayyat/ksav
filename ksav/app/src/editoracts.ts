// What the editor's structure commands do to the document.
//
// These are the bodies behind the structure menu, the keymap and the ribbon:
// fold, hide, hidden break, list, contents, entity edits, and running one
// registry operation. They used to decide the edits themselves; every one of
// those rules is the engine's now (#444) — `commandedit` for the fold, the two
// hides, the contents call and the entity operations, `listedit` for making a
// list from the block, `structure` for where a sticky ribbon acts. What is left
// here is the command: claim the key, ask, dispatch what the engine answered,
// and say so when the answer is a refusal.
//
// # Why a command claims its key before the answer is in
//
// The asks are async on every transport and a command is called from a key
// handler, a ribbon button and the palette. Claiming is safe for a *command*
// (unlike Enter in a list) because a command has no editor default to fall
// through to: the key was bound to this operation and to nothing else. A
// refusal is a sentence on the status line, not a silent nothing.

import { unfoldAll, foldEffect, foldService } from "@codemirror/language";
import { indentLess, indentMore, isolateHistory } from "@codemirror/commands";
import type { EditorView, KeyBinding } from "@codemirror/view";
import type { CommandEditAnswer, EditAnswer } from "./api";
import { commandEdit, listEdit } from "./edits";
import { beginEdit } from "./editgate";
import { docLang } from "./insertion";
import { noteAction } from "./macros";
import { scheduleCompile } from "./compile";
import * as runtime from "./runtime";
import { setStatus, editDoc } from "./runtime";
import { docTextOf } from "./spans";
import { t, tf } from "./i18n";
import { updateContextBar } from "./contextbar";
import * as structure from "./structure";
import { keybindings } from "./keyhint";
import { tagAroundCaret, selectTag } from "./tagselect";
import { docConfig } from "./settings";
import { docTextNow } from "./ribbon";

/** A replacement the view dispatches, and where the selection lands in it. */
interface HidingEdit {
  text: string;
  from: number;
  to: number;
  select: [number, number];
}

/** A command is its own undo step: it does not join the typing before it. */
const ISOLATED = { annotations: isolateHistory.of("full") } as const;

/** The document and the selection, as every command here asks about them. */
function selectionText(): { doc: string; from: number; to: number } {
  const sel = runtime.view.state.selection.main;
  return { doc: docTextOf(runtime.view.state.doc), from: sel.from, to: sel.to };
}

/**
 * Start an ask and act on the answer. A failed ask changes nothing and says so
 * on the console: there is nothing a writer could do about a dropped request
 * that the other surfaces do not already report.
 */
function asks<T>(doc: string, promise: Promise<T>, then: (answer: T) => void): void {
  // An editing request holds the gate until its answer has been applied: keys
  // pressed while it is out wait for it (`editgate.ts`). The nested `asks` in
  // `makeListHere` and `entityAct` open their own gate inside the answer, so
  // the outer release cannot drain the queue before the inner answer lands.
  const end = beginEdit();
  const handled = promise
    .then(
      (answer) => {
        // The answer is about the text it was asked over. Dispatching its offsets
        // or its whole-text rewrite onto a document the writer has since typed in
        // would lose those edits or land them in the wrong place.
        if (!runtime.view || docTextOf(runtime.view.state.doc) !== doc) return;
        then(answer);
      },
      (e: unknown) => {
        console.warn("ksav: an editing command did not answer", e);
      },
    )
    .finally(end);
  void handled;
}

/** Whether an answer carries a whole-text edit, and which. */
function isTextEdit(edit: EditAnswer | { insert: string; caret: number } | null | undefined): edit is EditAnswer {
  return !!edit && typeof edit === "object" && "text" in edit && typeof edit.text === "string";
}

/** The `hide`/`fold` answer as the view's edit, or null when it carries none. */
function hidingFrom(answer: CommandEditAnswer): HidingEdit | null {
  if (typeof answer.text !== "string") return null;
  if (typeof answer.from !== "number" || typeof answer.to !== "number") return null;
  const select = answer.select ?? [answer.from, answer.from];
  return { text: answer.text, from: answer.from, to: answer.to, select: [select[0], select[1]] };
}

export function applyHiding(edit: HidingEdit): void {
  runtime.view.dispatch({
    changes: { from: edit.from, to: edit.to, insert: edit.text },
    selection: { anchor: edit.select[0], head: edit.select[1] },
    ...ISOLATED,
  });
  runtime.view.focus();
  scheduleCompile();
}

/** Fold the selection into `//{ … //}` — `commandedit fold`. */
export function insertFold(): boolean {
  if (!runtime.view) return false;
  const { doc, from, to } = selectionText();
  asks(doc, commandEdit(doc, "fold", { from, to, label: t("foldName") }), (answer) => {
    const edit = hidingFrom(answer);
    if (edit) applyHiding(edit);
  });
  return true;
}

/** Hide the block with `/* … *\/`, or reveal the one the caret is in. */
export function hideBlockHere(): boolean {
  if (!runtime.view) return false;
  const { doc, from, to } = selectionText();
  asks(doc, commandEdit(doc, "hide-block", { from, to, label: t("hiddenName") }), (answer) => {
    const edit = hidingFrom(answer);
    if (edit) applyHiding(edit);
  });
  return true;
}

/** Hide the selected lines with `//`, or bring them back. */
export function hideLineHere(): boolean {
  if (!runtime.view) return false;
  const { doc, from, to } = selectionText();
  asks(doc, commandEdit(doc, "hide-lines", { from, to }), (answer) => {
    const edit = hidingFrom(answer);
    if (edit) applyHiding(edit);
  });
  return true;
}

/**
 * A block comment opened on two lines, with the caret between them.
 *
 * With a selection this is the block hide; with none it writes `/*` and `*\/`
 * on two lines and leaves the caret where the writing continues. That blank
 * middle is the command's own text, not a rule about the document.
 */
export function hiddenBreak(): boolean {
  if (!runtime.view) return false;
  const sel = runtime.view.state.selection.main;
  if (!sel.empty) return hideBlockHere();
  const text = "/*\n*/";
  runtime.view.dispatch({
    changes: { from: sel.from, insert: text },
    // After the closer, on the new line: the caret is where the writing
    // continues, and what is typed there joins the word before the break.
    selection: { anchor: sel.from + text.length },
    ...ISOLATED,
  });
  runtime.view.focus();
  scheduleCompile();
  return true;
}

/** Turn the selected paragraphs into a real list — `listedit make`. */
export function makeListHere(): boolean {
  if (!runtime.view) return false;
  const { doc, from, to } = selectionText();
  asks(doc, listEdit(doc, "make", { pos: from, to, kind: "auto", lang: docLang() }), (answer) => {
    const edit = answer.edit;
    if (edit) {
      editDoc(edit.text, edit.caret);
      runtime.view.focus();
      return;
    }
    // Which refusal it is: already a list, or nothing here to make one of. The
    // engine answers both, in the same breath.
    asks(doc, listEdit(doc, "at", { pos: from }), (at) => {
      setStatus(t(at.list ? "why.alreadyAList" : "why.nothingToList"), "warn");
    });
  });
  return true;
}

export function replaceAll(text: string, caret: number): void {
  editDoc(text, caret);
  scheduleCompile();
  runtime.view.focus();
}

/** Put the table of contents call in — `commandedit add-contents`. */
export function addContentsHere(): boolean {
  if (!runtime.view) return false;
  const doc = docTextNow();
  asks(doc, commandEdit(doc, "add-contents", { lang: docLang() }), (answer) => {
    const edit = answer.edit;
    if (!isTextEdit(edit)) {
      setStatus(t("why.contentsAlready"), "warn");
      return;
    }
    editDoc(edit.text, edit.caret);
    runtime.view.focus();
  });
  return true;
}

/** Fold every section at or below `level` — the engine says where they are. */
export function foldToLevel(view: EditorView, level: number): void {
  unfoldAll(view);
  const doc = docTextOf(view.state.doc);
  asks(doc, commandEdit(doc, "fold-sections", { level }), (answer) => {
    const effects = [];
    for (const h of answer.headings ?? []) {
      const line = view.state.doc.lineAt(h.from);
      for (const service of view.state.facet(foldService)) {
        const range = service(view.state, line.from, line.to);
        if (range) {
          effects.push(foldEffect.of(range));
          break;
        }
      }
    }
    if (effects.length) view.dispatch({ effects });
    setStatus(effects.length ? tf("foldLevel", String(level)) : t("noHeadings"), effects.length ? "ok" : "");
  });
}

/** Fold every list at or deeper than `depth` — the engine says which lines. */
export function foldListsToDepth(view: EditorView, depth: number): void {
  unfoldAll(view);
  const doc = docTextOf(view.state.doc);
  asks(doc, commandEdit(doc, "fold-lists", { depth }), (answer) => {
    const effects = [];
    const seen = new Set<number>();
    for (const at of answer.lines ?? []) {
      const line = view.state.doc.lineAt(at);
      if (seen.has(line.from)) continue;
      seen.add(line.from);
      for (const service of view.state.facet(foldService)) {
        const range = service(view.state, line.from, line.to);
        if (range) {
          effects.push(foldEffect.of(range));
          break;
        }
      }
    }
    if (effects.length) view.dispatch({ effects });
    setStatus(
      effects.length ? tf("foldListDepth", String(depth)) : t("noListsToFold"),
      effects.length ? "ok" : "",
    );
  });
}

function columnStepFor(id: string): string {
  const rtl = docConfig().dir !== "ltr";
  if (id === "table.cellStartward") return rtl ? "table.cellStartward" : "table.cellEndward";
  if (id === "table.cellEndward") return rtl ? "table.cellEndward" : "table.cellStartward";
  return id;
}

/**
 * The keymap the structure actions answer to, and the two tag selections.
 *
 * No `preventDefault`: returning false has to let the key through, which is
 * exactly how Enter stays Enter in ordinary prose. The two column arrows are
 * handed to the action the document's direction says they mean, resolved when
 * the keymap is built and again whenever direction changes.
 *
 * The two tag selections are not in `STRUCTURE_ACTIONS`: a tag is not the kind
 * of structure the registry's ribbon view is for. They read the same
 * `keybindings()` registry, so a rebind in Settings moves the click's keyboard
 * twin with it. Returning `false` when the caret is not in a tag is the
 * arrangement the structure keys already use, and the reason `Mod-Shift-]` stays
 * unbound in ordinary prose rather than eating a bracket.
 */
export function structureKeymap(): KeyBinding[] {
  const kb = keybindings();
  const out: KeyBinding[] = [];
  for (const a of structure.STRUCTURE_ACTIONS) {
    const key = kb[a.id];
    if (!key) continue;
    const want = columnStepFor(a.id);
    const act = want === a.id ? a : structure.actionById(want);
    if (act) out.push({ key, run: (view) => runStructureKey(act, view) });
  }
  for (const mode of ["whole", "body"] as const) {
    const key = kb[mode === "whole" ? "selectTagWhole" : "selectTagBody"];
    if (!key) continue;
    out.push({ key, run: (view) => selectTagAtCaret(view, mode) });
  }
  return out;
}

/**
 * Select the tag around the caret, whole or body.
 *
 * The one body behind both the keymap above and the two entries in the action
 * registry (#499), so a click in Help, a palette row and a rebound chord all
 * make the same selection the key does. Returns whether there was a tag to
 * select: a caret in ordinary prose declines, as it does from the key.
 */
export function selectTagAtCaret(view: EditorView, mode: "whole" | "body"): boolean {
  const tag = tagAroundCaret(view.state);
  if (!tag) return false;
  selectTag(view, tag, mode);
  return true;
}

/**
 * Run one registry operation at the caret (`sticky`: at the position a sticky
 * ribbon is acting on).
 *
 * The registry's operation is the engine's; this asks it and applies the edit.
 * Returns whether the operation was claimed — a key bound to a registry
 * operation is bound to nothing else.
 */
export function runStructureAction(action: structure.StructureAction, sticky = false): boolean {
  if (!runtime.view) return false;
  noteAction(action.id);
  const doc = docTextOf(runtime.view.state.doc);
  const caret = runtime.view.state.selection.main.head;
  const pos = sticky ? (structure.structureNear(doc, caret)?.pos ?? caret) : caret;
  // A note body is the innermost structure: a list or table operation at a
  // caret inside one would act on the enclosing row instead of the note.
  if (action.structure !== "note" && structure.likelyStructure(doc, pos, "note")) return false;
  const edit = action.run(doc, pos);
  if (!edit) return false;
  // An operation can apply and still produce the same source — swapping two
  // identical rows is a real edit with no visible result. Dispatching the
  // document over itself would push an empty step onto the undo stack and
  // recompile for nothing, so only the caret moves.
  const changed = edit.text !== doc;
  editDoc(edit.text, edit.caret, { scrollIntoView: true });
  if (changed) scheduleCompile();
  requestAnimationFrame(updateContextBar);
  return true;
}

/**
 * A structural control pressed once — the paragraph style box, a ribbon button,
 * the palette — has no second press to wait for: when the answer for this caret
 * is not on the shelf yet, ask and apply it rather than doing nothing. The
 * keymap keeps its own path so a key it does not own still falls through to
 * the editor.
 */
export function runStructureActionOnce(action: structure.StructureAction, sticky = false): boolean {
  return runStructureAction(action, sticky) || (action.resolve ? runStructureActionWhenReady(action, sticky) : false);
}

/**
 * Run a structural operation whose engine answer has not landed yet.
 *
 * A key pressed on a list the writer has *just* typed arrives before the
 * registry has answered for that caret. The key cannot wait, so it is claimed
 * here and the answer is applied when it lands — Enter then makes the next item
 * instead of falling through to the editor's raw line break. If the writer has
 * kept typing while the answer was on its way, the ask is made again against
 * the text they are actually looking at, at the caret they are actually in.
 */
export function runStructureActionWhenReady(
  action: structure.StructureAction,
  sticky = false,
  fallback?: () => void,
): boolean {
  if (!runtime.view || !action.resolve) return false;
  noteAction(action.id);
  const first = runtime.view;
  const doc = docTextOf(first.state.doc);
  const caret = first.state.selection.main.head;
  const pos = sticky ? (structure.structureNear(doc, caret)?.pos ?? caret) : caret;
  if (action.structure !== "note" && structure.likelyStructure(doc, pos, "note")) return false;
  pendingStructure.push({ action, sticky, fallback });
  if (!structureWorking) void pumpStructure();
  return true;
}

/**
 * Structural operations asked for faster than the registry answers are run one
 * after another, each at the caret the one before left.
 *
 * Tab pressed twice to indent a bullet two levels used to send two asks about
 * the same old text and caret; the answers were computed against a document the
 * first had already changed, and the item came out split in the middle of a
 * word. The key press is still claimed synchronously; only the applying waits
 * its turn.
 */
type PendingStructure = {
  action: structure.StructureAction;
  sticky: boolean;
  fallback?: () => void;
};
const pendingStructure: PendingStructure[] = [];
let structureWorking = false;

function pumpStructure(): Promise<void> {
  const next = pendingStructure.shift();
  if (!next) {
    structureWorking = false;
    return Promise.resolve();
  }
  structureWorking = true;
  const view = runtime.view;
  if (!view || !next.action.resolve) return pumpStructure();
  const action = next.action;
  const doc = docTextOf(view.state.doc);
  const caret = view.state.selection.main.head;
  const pos = next.sticky ? (structure.structureNear(doc, caret)?.pos ?? caret) : caret;
  if (action.structure !== "note" && structure.likelyStructure(doc, pos, "note")) return pumpStructure();
  // The answer is an edit like any other: keys pressed while it is out wait
  // for it to land (`editgate.ts`), so the offsets it carries are still the
  // ones the caret sees when its turn comes.
  const end = beginEdit();
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    end();
  };
  /**
   * What the writer typed while the answer was in flight, if it was a plain
   * insertion at or after the caret where the key was pressed.
   *
   * Enter at the end of an item and the next item's words arriving before the
   * registry answers: the words belong in the *next* item, so the engine's
   * split is applied and the typed run is inserted where the split put the
   * caret, not thrown away or left in front of it.
   */
  const typedAfter = (askedDoc: string, now: string, at: number) => {
    let pre = 0;
    const max = Math.min(askedDoc.length, now.length);
    while (pre < max && askedDoc[pre] === now[pre]) pre++;
    let suf = 0;
    while (
      suf < max - pre &&
      askedDoc[askedDoc.length - 1 - suf] === now[now.length - 1 - suf]
    )
      suf++;
    const removed = askedDoc.length - pre - suf;
    if (removed !== 0 || pre < at) return null;
    return { at: pre, text: now.slice(pre, now.length - suf) };
  };
  const attempt = (askedDoc: string, askedPos: number, depth: number): Promise<void> =>
    action
      .resolve!(askedDoc, askedPos)
      .then((edit) => {
        const v = runtime.view;
        if (!v || !edit) {
          finish();
          return;
        }
        const now = docTextOf(v.state.doc);
        if (now !== askedDoc) {
          const kept = typedAfter(askedDoc, now, askedPos);
          if (kept) {
            const text = edit.text.slice(0, edit.caret) + kept.text + edit.text.slice(edit.caret);
            editDoc(text, edit.caret + kept.text.length, { scrollIntoView: true });
            scheduleCompile();
            requestAnimationFrame(updateContextBar);
            finish();
            return;
          }
          // The writer kept going in a way this cannot place. Ask again for
          // where they are now, a bounded number of times: a key press should
          // not become a loop of rewrites.
          const head = v.state.selection.main.head;
          if (depth < 4 && structure.likelyStructure(now, head, action.structure)) {
            return attempt(now, head, depth + 1);
          }
          finish();
          return;
        }
        const changed = edit.text !== askedDoc;
        editDoc(edit.text, edit.caret, { scrollIntoView: true });
        if (changed) scheduleCompile();
        requestAnimationFrame(updateContextBar);
        finish();
      })
      .catch((e: unknown) => {
        console.warn("ksav: a structural operation did not answer", e);
        // The key was claimed for this operation. If the engine cannot answer,
        // the writer's key must still do what it would have done without the
        // command, rather than disappear into a failed request.
        try {
          next.fallback?.();
        } finally {
          finish();
        }
      });
  return attempt(doc, pos, 0).then(() => pumpStructure());
}

/**
 * The key handler for one structure action: run it when the registry has
 * answered, and otherwise claim the key only when the local scan says the
 * caret really is in this structure. Enter in ordinary prose still makes a
 * newline while Enter in a list typed a moment ago waits for the registry and
 * makes the next item.
 */
export function runStructureKey(act: structure.StructureAction, view: EditorView): boolean {
  if (runStructureAction(act)) return true;
  const doc = docTextOf(view.state.doc);
  const pos = view.state.selection.main.head;
  if (!act.resolve || !structure.likelyStructure(doc, pos, act.structure)) return false;
  const newline = () => {
    const sel = view.state.selection.main;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: "\n" },
      selection: { anchor: sel.from + 1 },
      scrollIntoView: true,
      userEvent: "input",
    });
  };
  const fallback =
    act.id === "list.splitItem" || act.id === "list.paraInItem" || act.id === "note.paraInNote"
      ? newline
      : act.id === "list.indent"
        ? () => indentMore(view)
        : act.id === "list.outdent"
          ? () => indentLess(view)
          : undefined;
  return runStructureActionWhenReady(act, false, fallback);
}

/**
 * Select, unwrap or remove the entity at the caret — `commandedit entity-at`
 * and the three operations that follow it.
 */
export function entityAct(what: "select" | "unwrap" | "remove"): boolean {
  const view = runtime.view;
  if (!view) return false;
  const doc = docTextOf(view.state.doc);
  const sel = view.state.selection.main;
  // A selection that exactly covers the command is the selection entitySelect
  // makes — and the engine's `entity-at` answers "no node" for a range that is
  // the node itself, while the same question at any point inside it answers
  // with the node. So the wide question is tried first, and a miss asks at the
  // caret, and the operation is asked about that point rather than the range.
  const point = sel.head;
  const locate = async () => {
    const wide = await commandEdit(doc, "entity-at", { from: sel.from, to: sel.to });
    if (wide.node || sel.from === sel.to) return { at: wide, point };
    return { at: await commandEdit(doc, "entity-at", { from: point, to: point }), point };
  };
  asks(doc, locate(), ({ at, point: found }) => {
    const node = at.node;
    if (!node) {
      setStatus(t("noEntityHere"), "warn");
      return;
    }
    asks(doc, commandEdit(doc, what, { from: found, to: found }), (answer) => {
      const edit = answer.edit;
      if (what === "select") {
        if (!isTextEdit(edit)) {
          setStatus(t("noEntityHere"), "warn");
          return;
        }
        view.dispatch({ selection: { anchor: edit.caret, head: edit.to ?? edit.caret }, scrollIntoView: true });
        setStatus(tf("entitySelected", String(node.name)), "");
        return;
      }
      if (!isTextEdit(edit)) {
        // The construct whose text is not all in its body — `#סימן("א", […])`
        // carries the siman number as an argument. Unwrapping to the body alone
        // would drop it, which is the writer's text going missing quietly, so
        // the offer is the one that says what it does.
        setStatus(tf("entityKeepsNothing", String(node.name)), "warn");
        return;
      }
      editDoc(edit.text, edit.caret);
      if (edit.to !== undefined) {
        view.dispatch({ selection: { anchor: edit.caret, head: edit.to } });
      }
      scheduleCompile();
      setStatus(tf(what === "unwrap" ? "entityUnwrapped" : "entityRemoved", String(node.name)), "ok");
      view.focus();
    });
  });
  return true;
}
