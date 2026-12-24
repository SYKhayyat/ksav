// ------------------------------------------------------- the note index mirror
//
// The engine keeps every open document's note index edit by edit (#238,
// `engine/src/noteindex.rs`). This file is the editor's half: it opens the
// document once with its whole text, sends each change of each transaction as
// one `edit`, and when the answer for the newest version comes back it installs
// the engine's rows as that version's index (`notes.installIndex`), so every
// synchronous `notesIn` on it reads the engine's answer.
//
// What a reader asks for before the answer lands gets the empty pending list
// (`notes.ts::EMPTY`); there is no second walk in the view (#443).
//
// This file refuses to answer for: what a note is (`noteindex.rs`, by the rules
// `noteindex.ts` writes) or how the request travels (`transports.ts`).

import { StateField, type ChangeSet } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { Backend } from "./api";
import type { NoteRowWire, NotesAnswer, NotesWhole } from "./noteindex";
import { carryIndex, installIndex, type NoteSpan } from "./notes";
import { docTextOf } from "./spans";

/** A document as CodeMirror holds it: one object per version. */
type Doc = { toString(): string; readonly length: number };

/** One change, in the coordinates of the text before it. */
export interface NoteEdit {
  from: number;
  to: number;
  insert: string;
}

export interface NoteMirror {
  /** Every view update; one that changed nothing is free. */
  update(u: Pick<ViewUpdate, "docChanged" | "transactions" | "state">): void;
  /** Forget the document in the engine. Later updates are ignored. */
  close(): void;
  /** Settles once everything sent so far has been answered (for tests). */
  settled(): Promise<void>;
}

/** A row of the kept tail, moved by the text's length change. */
function shiftRow(r: NoteRowWire, delta: number): NoteRowWire {
  const deferred = r.deferred && {
    ...r.deferred,
    defFrom: r.deferred.defFrom < 0 ? r.deferred.defFrom : r.deferred.defFrom + delta,
    defTo: r.deferred.defTo < 0 ? r.deferred.defTo : r.deferred.defTo + delta,
  };
  return {
    ...r,
    from: r.from + delta,
    to: r.to + delta,
    bodyFrom: r.bodyFrom + delta,
    bodyTo: r.bodyTo + delta,
    deferred,
  };
}

/** The engine's rows over `text` as `NoteSpan`s, copied so nothing is shared. */
export function spansOf(rows: readonly NoteRowWire[], text: string): NoteSpan[] {
  return rows.map((r) => ({
    ...r,
    text: text.slice(r.bodyFrom, r.bodyTo),
    deferred: r.deferred && { ...r.deferred },
  }));
}

/**
 * A transaction's changes as edits the engine can apply one after another.
 *
 * `iterChanges` gives every change in the coordinates of the text *before* the
 * transaction, front to back. Applied back to front, each one's offsets are
 * still right when it arrives, because nothing before it has moved yet.
 */
export function editsOf(changes: {
  iterChanges(
    f: (
      fromA: number,
      toA: number,
      fromB: number,
      toB: number,
      inserted: { toString(): string },
    ) => void,
  ): void;
}): NoteEdit[] {
  const out: NoteEdit[] = [];
  changes.iterChanges((from, to, _fb, _tb, inserted) =>
    out.push({ from, to, insert: inserted.toString() }),
  );
  return out.reverse();
}

let opened = 0;

/**
 * This page's identity for the engine's document table (#296).
 *
 * The counter below starts at 0 in every tab, so two tabs on one `ksav serve`
 * both called their first editor `editor:1` and overwrote each other's document
 * in the engine. A random per-page prefix makes the name unique across tabs.
 */
const PAGE =
  globalThis.crypto?.randomUUID?.() ??
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/**
 * The engine's name for one editor document (#238).
 *
 * One name per document, not one per mirror: the note index, the scan and the
 * questions about the document's structure (`edits.ts`) are all asked under
 * it, so the engine holds one document per name and every reader of it shares
 * the held scan and note index instead of building its own.
 */
export function editorKey(): string {
  return `editor:${PAGE}:${++opened}`;
}

/**
 * The engine's key for one editor document, carried in its state.
 *
 * A state field and not a module variable, because a document is a state
 * (`opendocs.ts`): two documents open in one window each carry their own, and
 * a mirror, the scan and a structure question about the same document read
 * back the same name.
 */
export const docKeyField = StateField.define<string>({
  create: () => editorKey(),
  update: (key) => key,
});

/**
 * Keep the engine's index of one editor's document.
 *
 * Requests go out strictly in order on one chain, because each edit is in the
 * coordinates its predecessor left. What is typed while a request is out is
 * composed into one change set and sent when the chain reaches it (#325).
 * Each edit's answer is changed rows only (#443) — a stretch replaced and the
 * kept tail moved by the length change — applied to the engine's own rows;
 * only the answer for the text on screen is installed as the index. A failed request, or an answer whose length
 * disagrees with the text it is meant to describe, makes the mirror start over
 * with the whole text on the next change rather than keep editing a document
 * the engine no longer agrees about.
 */
export function mirrorNotes(
  backend: Pick<Backend, "notes">,
  initial: Doc,
  key = editorKey(),
): NoteMirror {
  let chain: Promise<unknown> = Promise.resolve();
  let latest: Doc = initial;
  let lost = false;
  let closed = false;
  /**
   * The engine's document: its text and the rows its last answer described.
   * Kept beside the installed index because an edit's answer is a delta
   * against exactly these rows, not against whatever `carryIndex` shifted for
   * a synchronous reader meanwhile.
   */
  let engine: { text: string; rows: NoteRowWire[] } | null = null;
  /** Changes not yet on the wire, and the version they arrive at. */
  let waiting: { changes: ChangeSet; doc: Doc; stale: boolean } | null = null;

  const installFor = (doc: Doc, text: string, rows: readonly NoteRowWire[]) => {
    // Only the newest version: an answer for one the writer has typed past is
    // right about a text nobody will ask about again, and installing it would
    // push out an index somebody may already have built for the current one.
    if (doc !== latest) return;
    installIndex(text, spansOf(rows, text));
  };

  /**
   * An answer that could not be applied — a delta whose length disagrees with
   * the text, or a range past the rows — left the index not describing the text
   * on screen until the writer's *next* edit triggered `open`. After a note was
   * inserted (an edit `carryIndex` refuses) that meant the notes box stayed on
   * its pending stand-in, showing the whole source, until another key was
   * pressed. Ask for the whole text as it is now instead, with a small limit so
   * a permanently disagreeing engine cannot loop.
   */
  let retries = 0;
  function retry(): void {
    if (closed || retries++ > 3) return;
    open(latest);
  }

  const send = async (batch: NonNullable<typeof waiting>) => {
    if (waiting === batch) waiting = null;
    // Lost while this waited: the next change starts over, and these edits
    // are in the coordinates of a document the engine does not have.
    if (lost || batch.stale) return;
    for (const edit of editsOf(batch.changes)) {
      let answer: NotesAnswer | undefined;
      try {
        answer = await backend.notes({ doc: key, edit });
      } catch {
        lost = true;
        return;
      }
      if (!answer || !engine) {
        lost = true;
        retry();
        return;
      }
      const oldText = engine.text;
      const text = oldText.slice(0, edit.from) + edit.insert + oldText.slice(edit.to);
      if (answer.length !== text.length) {
        lost = true;
        retry();
        return;
      }
      if ("inserted" in answer) {
        if (answer.from + answer.removed > engine.rows.length) {
          lost = true;
          retry();
          return;
        }
        const shift = text.length - oldText.length;
        const kept = engine.rows.slice(answer.from + answer.removed);
        const rows = engine.rows.slice(0, answer.from);
        for (const row of answer.inserted) rows.push(row);
        for (const row of kept) rows.push(shift === 0 ? row : shiftRow(row, shift));
        engine = { text, rows };
      } else {
        engine = { text, rows: answer.notes };
      }
      if (batch.doc === latest && docTextOf(latest) === text) {
        installFor(batch.doc, text, engine.rows);
      }
    }
  };

  const acceptWhole = (doc: Doc, text: string, answer: NotesWhole) => {
    if (answer.length !== text.length) {
      lost = true;
      retry();
      return;
    }
    retries = 0;
    engine = { text, rows: answer.notes };
    installFor(doc, text, answer.notes);
  };

  const open = (doc: Doc) => {
    lost = false;
    // The whole text supersedes anything still waiting to be sent as edits.
    if (waiting) waiting.stale = true;
    waiting = null;
    const text = docTextOf(doc);
    chain = chain
      .then(() => backend.notes({ doc: key, text }))
      .then(
        (answer) => {
          if ("inserted" in answer) {
            lost = true;
            return;
          }
          acceptWhole(doc, text, answer);
        },
        () => {
          lost = true;
        },
      );
  };

  open(initial);

  return {
    update(u) {
      if (closed || !u.docChanged) return;
      const doc = u.state.doc as Doc;
      const was = latest;
      latest = doc;
      if (lost) return open(doc);
      const edits = u.transactions.flatMap((tr) => editsOf(tr.changes));
      // Until the engine answers, a keystroke in prose carries the index
      // (`shiftIndex`), so the next `notesIn` still reads rows for the text on
      // screen; an edit the shift refuses reads empty until the answer lands.
      carryIndex(docTextOf(was), edits, docTextOf(doc));
      const changes = u.transactions
        .map((tr) => tr.changes)
        .reduce((a, b) => a.compose(b));
      if (waiting) {
        waiting.changes = waiting.changes.compose(changes);
        waiting.doc = doc;
      } else {
        const batch = (waiting = { changes, doc, stale: false });
        chain = chain.then(() => send(batch));
      }
    },
    close() {
      if (closed) return;
      closed = true;
      chain = chain
        .then(() => backend.notes({ doc: key, close: true }))
        .catch(() => {});
    },
    settled: () => chain.then(() => {}),
  };
}

/** Mirrors whose editor was built before there was an engine. */
const WAITING = new Set<() => void>();

/**
 * The engine is here: open every waiting mirror's document now. Without this a
 * document reopened at boot has no note index until the writer types in it, and
 * its notes box stands empty (#480).
 */
export function engineArrived(): void {
  for (const start of [...WAITING]) start();
}

/**
 * A mirror that waits for its engine. `backend` is asked, not held, because the
 * engine can arrive after the first editor does: a document opened before it
 * starts mirroring at `engineArrived` (or on its first change), with the whole
 * text as it is then.
 */
export function mirrorWhenReady(
  backend: () => Pick<Backend, "notes"> | undefined,
  initial: Doc,
  key: () => string = editorKey,
): Pick<NoteMirror, "update" | "close"> {
  let mirror: NoteMirror | null = null;
  let closed = false;
  let latest = initial;
  const start = (doc: Doc) => {
    const b = backend();
    if (!b) return;
    mirror = mirrorNotes(b, doc, key());
    WAITING.delete(arrived);
  };
  const arrived = () => start(latest);
  WAITING.add(arrived);
  start(initial);
  return {
    update(u) {
      if (closed) return;
      latest = u.state.doc;
      if (mirror) mirror.update(u);
      else if (u.docChanged) start(u.state.doc);
    },
    close() {
      closed = true;
      WAITING.delete(arrived);
      mirror?.close();
    },
  };
}

/**
 * The mirror as an editor extension: one per view, closed with the view.
 *
 * The document key is the one in the state when it carries one — the same key
 * `edits.ts` sends with a structure question — and a fresh name otherwise.
 */
export function noteMirror(backend: () => Pick<Backend, "notes"> | undefined) {
  return ViewPlugin.define((view: EditorView) => {
    const key = () => view.state.field(docKeyField, false) ?? editorKey();
    const m = mirrorWhenReady(backend, view.state.doc, key);
    return { update: (u: ViewUpdate) => m.update(u), destroy: () => m.close() };
  });
}
