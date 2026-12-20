// ------------------------------------------------------- the note index mirror
//
// The engine keeps every open document's note index edit by edit (#238,
// `engine/src/noteindex.rs`). This file is the editor's half: it opens the
// document once with its whole text, sends each change of each transaction as
// one `edit`, and when the answer for the newest version comes back it installs
// the engine's rows as that version's index (`notes.installIndex`), so every
// synchronous `notesIn` on it reads the engine's answer.
//
// What a reader asks for before the answer lands still gets `notesOf`'s walk;
// what a miss should cost is the bench's question (spike/drafts/238-part2.md).
//
// This file refuses to answer for: what a note is (`noteindex.rs`, by the rules
// `noteindex.ts` writes) or how the request travels (`transports.ts`).

import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { Backend } from "./api";
import type { NoteRowWire, NotesAnswer } from "./noteindex";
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

/** The engine's rows as `NoteSpan`s: the same fields, copied so nothing is shared. */
export function spansOf(rows: readonly NoteRowWire[]): NoteSpan[] {
  return rows.map((r) => ({ ...r, deferred: r.deferred && { ...r.deferred } }));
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
 * Keep the engine's index of one editor's document.
 *
 * Requests go out strictly in order on one chain, because each edit is in the
 * coordinates its predecessor left. A failed request, or an answer whose length
 * disagrees with the text it is meant to describe, makes the mirror start over
 * with the whole text on the next change rather than keep editing a document
 * the engine no longer agrees about.
 */
export function mirrorNotes(
  backend: Pick<Backend, "notes">,
  initial: Doc,
  key = `editor:${PAGE}:${++opened}`,
): NoteMirror {
  let chain: Promise<unknown> = Promise.resolve();
  let latest: Doc = initial;
  let lost = false;
  let closed = false;

  const install = (doc: Doc, answer: NotesAnswer) => {
    // Only the newest version: an answer for one the writer has typed past is
    // right about a text nobody will ask about again, and installing it would
    // push out an index somebody may already have built for the current one.
    if (doc !== latest) return;
    const text = docTextOf(doc);
    if (answer.length !== text.length) {
      lost = true;
      return;
    }
    installIndex(text, spansOf(answer.notes));
  };

  const open = (doc: Doc) => {
    lost = false;
    chain = chain
      .then(() => backend.notes({ doc: key, text: docTextOf(doc) }))
      .then(
        (answer) => install(doc, answer),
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
      // instead of making the next `notesIn` walk the text (`shiftIndex`).
      carryIndex(docTextOf(was), edits, docTextOf(doc));
      chain = chain.then(async () => {
        // Lost while this waited: the next change starts over, and these edits
        // are in the coordinates of a document the engine does not have.
        if (lost) return;
        let answer: NotesAnswer | undefined;
        try {
          for (const edit of edits)
            answer = await backend.notes({ doc: key, edit });
        } catch {
          lost = true;
          return;
        }
        if (answer) install(doc, answer);
      });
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

/**
 * A mirror that waits for its engine. `backend` is asked, not held, because the
 * engine can arrive after the first editor does: a document opened before it
 * starts mirroring on its first change, with the whole text as it is then.
 */
export function mirrorWhenReady(
  backend: () => Pick<Backend, "notes"> | undefined,
  initial: Doc,
): Pick<NoteMirror, "update" | "close"> {
  let mirror: NoteMirror | null = null;
  let closed = false;
  const start = (doc: Doc) => {
    const b = backend();
    if (b) mirror = mirrorNotes(b, doc);
  };
  start(initial);
  return {
    update(u) {
      if (closed) return;
      if (mirror) mirror.update(u);
      else if (u.docChanged) start(u.state.doc);
    },
    close() {
      closed = true;
      mirror?.close();
    },
  };
}

/** The mirror as an editor extension: one per view, closed with the view. */
export function noteMirror(backend: () => Pick<Backend, "notes"> | undefined) {
  return ViewPlugin.define((view: EditorView) => {
    const m = mirrorWhenReady(backend, view.state.doc);
    return { update: (u: ViewUpdate) => m.update(u), destroy: () => m.close() };
  });
}
