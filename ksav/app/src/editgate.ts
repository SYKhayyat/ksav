// A key pressed while an engine edit is on its way waits for that edit.
//
// Editing questions are answered by the engine, and the answer arrives later.
// A command that was sent before the writer's next keystroke used to lose the
// race: End moved the caret to the end of the line and the answer then put it
// back inside the command it had just written; a letter typed after Bold landed
// before the bold marker existed; Undo ran before the edit it was undoing. The
// answer is not a second rule in each command — it is one gate around the
// editing requests, and one queue for the keys the writer presses while it is
// closed.
//
// The queue holds only events aimed at an editor. A key pressed in a toolbar
// field, a panel or a dialog still belongs to that control, and blocking it
// would make the rest of the page freeze whenever a list operation was slow.
// When the last pending edit settles the events are replayed in the order they
// were pressed, against the document the edit left behind.

import * as runtime from "./runtime";

type Queued =
  | {
      kind: "key";
      key: string;
      code: string;
      keyCode: number;
      shiftKey: boolean;
      ctrlKey: boolean;
      altKey: boolean;
      metaKey: boolean;
    }
  | { kind: "paste"; text: string }
  | { kind: "beforeinput"; inputType: string; data: string | null };

const LONGEST_HOLD_MS = 10_000;

let pending = 0;
let installedOn: Window | null = null;
let replaying = false;
const queue: Queued[] = [];

/** Begin one engine edit; call the returned function when its answer is in. */
export function beginEdit(): () => void {
  install();
  pending++;
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    clearTimeout(watchdog);
    pending--;
    if (pending === 0) drain();
  };
  // Only a compile has a deadline in the transport. An answer that never comes
  // must not take the keyboard with it.
  const watchdog = setTimeout(() => {
    console.warn("ksav: an edit was not answered in time; releasing the held keys");
    end();
  }, LONGEST_HOLD_MS);
  return end;
}

/** Whether an engine edit is in flight. */
export function editPending(): boolean {
  return pending > 0;
}

function editorTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  // A key pressed in a field belongs to that field. Anything else — the editor
  // itself, a toolbar button the click just left focus on, the body — is the
  // writer aiming at the document, and waits for the edit to land.
  return !target.closest("input, textarea, select, [contenteditable='true']:not(.cm-content)");
}

// Cancelling a clipboard shortcut cancels the clipboard event it would raise,
// and a held Ctrl+V would paste nothing. Let it through: the paste is held.
function clipboardKey(e: KeyboardEvent): boolean {
  if (e.key === "Insert") return true;
  return (e.ctrlKey || e.metaKey) && !e.altKey && ["KeyC", "KeyV", "KeyX"].includes(e.code);
}

function install(): void {
  // The one window is normally the same for the life of the page. Tracking the
  // window rather than a flag also lets a fresh host get the listeners again
  // when a test replaces the global between files in one process.
  if (typeof window === "undefined" || installedOn === window) return;
  if (typeof window.addEventListener !== "function") return;
  installedOn = window;
  const hold = (e: Event): boolean => {
    if (replaying || pending === 0) return false;
    if (!editorTarget(e.target)) return false;
    return true;
  };
  window.addEventListener(
    "keydown",
    (e) => {
      if (!hold(e) || clipboardKey(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      queue.push({
        kind: "key",
        key: e.key,
        code: e.code,
        keyCode: e.keyCode,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
      });
    },
    true,
  );
  window.addEventListener(
    "beforeinput",
    (e) => {
      if (!hold(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      queue.push({ kind: "beforeinput", inputType: e.inputType, data: e.data ?? null });
    },
    true,
  );
  window.addEventListener(
    "paste",
    (e) => {
      if (!hold(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const text = e.clipboardData?.getData("text/plain") ?? "";
      queue.push({ kind: "paste", text });
    },
    true,
  );
}

function insertText(text: string): void {
  const view = runtime.view;
  if (!view) return;
  const sel = view.state.selection.main;
  // The same line-ending rule as the paste handler: CodeMirror stores `\n`,
  // so a queued paste from Word must measure the text it actually inserted.
  const insert = text.replace(/\r\n?/g, "\n");
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert },
    selection: { anchor: sel.from + insert.length },
    scrollIntoView: true,
    userEvent: "input.type",
  });
}

function deleteBack(): void {
  const view = runtime.view;
  if (!view) return;
  const sel = view.state.selection.main;
  if (!sel.empty) {
    view.dispatch({ changes: { from: sel.from, to: sel.to, insert: "" }, userEvent: "delete" });
    return;
  }
  if (sel.from === 0) return;
  const from = Math.max(0, sel.from - 1);
  view.dispatch({ changes: { from, to: sel.from, insert: "" }, userEvent: "delete" });
}

function replayKey(q: Extract<Queued, { kind: "key" }>): void {
  const view = runtime.view;
  if (!view) return;
  const plain = q.key.length === 1 && !q.ctrlKey && !q.metaKey && !q.altKey;
  if (plain) {
    insertText(q.key);
    return;
  }
  // Everything else is the editor's own keymap: a synthetic event reaches the
  // same handlers, so Enter is a list's next item and Mod-z is Undo.
  const ev = new KeyboardEvent("keydown", {
    key: q.key,
    code: q.code,
    bubbles: true,
    cancelable: true,
    shiftKey: q.shiftKey,
    ctrlKey: q.ctrlKey,
    altKey: q.altKey,
    metaKey: q.metaKey,
  });
  // A constructor does not carry the legacy `keyCode`, and CodeMirror reads it
  // to fall back from a character that is not a chord name (a Hebrew letter) to
  // its key position. Without it a held shortcut was replayed as a dead key.
  try {
    Object.defineProperty(ev, "keyCode", { value: q.keyCode, configurable: true });
  } catch {
    // silent: an event that refuses the property falls back to matching by key alone
  }
  view.contentDOM.dispatchEvent(ev);
}

/**
 * Give a held paste to the editor as a paste, not as typing.
 *
 * It used to be replayed with `insertText`, so a source Girsa had put on the
 * clipboard arrived as its plain text — the engine was never asked for the
 * packet — and the macro recorder saw typing where the writer pasted. A
 * synthetic paste event goes through the same handler the writer's Ctrl+V
 * does, and that handler is the one that knows about a packet.
 */
function replayPaste(text: string): void {
  const view = runtime.view;
  if (!view) return;
  const data = new DataTransfer();
  data.setData("text/plain", text);
  const ev = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
  if (view.contentDOM.dispatchEvent(ev)) insertText(text);
}

function replay(q: Queued): void {
  if (q.kind === "paste") {
    replayPaste(q.text);
    return;
  }
  if (q.kind === "beforeinput") {
    if (q.inputType.startsWith("insert") && q.data) insertText(q.data);
    else if (q.inputType === "deleteContentBackward") deleteBack();
    return;
  }
  replayKey(q);
}

function drain(): void {
  if (replaying || pending > 0 || !queue.length) return;
  replaying = true;
  try {
    while (pending === 0 && queue.length) {
      const item = queue.shift()!;
      replay(item);
    }
  } finally {
    replaying = false;
  }
}
