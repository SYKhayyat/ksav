// ------------------------------------------------------- the scan mirror
//
// The engine keeps every open document's scan edit by edit (#238, #443,
// `engine/src/scandoc.rs`). This file is the editor's half: it opens the
// document once with its whole text, sends each change of each transaction as
// one `edit`, applies the changed window the engine answers with to the wire
// facts it holds (the same splice `spans.ts` used to make locally, now over
// the engine's answer), and installs the resulting scan so every synchronous
// `scan`/`scanDoc` on that text reads it without lexing.
//
// Between the keystroke and the answer, a plain prose edit is carried by
// `spans.ts::carryScan` (the analogue of `notes.ts::carryIndex`), so the
// typing path never falls back to a whole-document lex while the writer is
// typing ordinary words.
//
// This file refuses to answer for: what the facts are (`scandoc.rs`), how they
// are spliced into a scan (`spans.ts`), or how the request travels
// (`transports.ts`).

import type { ChangeSet } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { Backend } from "./api";
import { docKeyField, editorKey, editsOf } from "./indexmirror";
import {
  applyScanEdit,
  cachedScan,
  carryScan,
  docTextOf,
  installScan,
  isCarriedScan,
  type Scan,
  type ScanDocAnswer,
} from "./spans";

/** A document as CodeMirror holds it: one object per version. */
type Doc = { toString(): string; readonly length: number };

/** What the engine and this mirror agree the document is, after every answer. */
interface Synced {
  text: string;
  scan: Scan;
}

export interface ScanMirror {
  /** Every view update; one that changed nothing is free. */
  update(u: Pick<ViewUpdate, "docChanged" | "transactions" | "state">): void;
  /** Forget the document in the engine. Later updates are ignored. */
  close(): void;
  /** Settles once everything sent so far has been answered (for tests). */
  settled(): Promise<void>;
}

let opened = 0;

/**
 * This page's identity for the engine's document table (#296), as in
 * `indexmirror.ts`: two tabs on one `ksav serve` must not open the same name.
 */
const PAGE =
  globalThis.crypto?.randomUUID?.() ??
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/**
 * Keep the engine's scan of one editor's document.
 *
 * Requests go out strictly in order on one chain, because each edit is in the
 * coordinates its predecessor left. What is typed while a request is out is
 * composed into one change set and sent when the chain reaches it (#325). A
 * failed request, or an answer whose length disagrees with the text it is meant
 * to describe, makes the mirror start over with the whole text on the next
 * change rather than keep editing a document the engine no longer agrees
 * about.
 */
export function mirrorScan(
  backend: Pick<Backend, "scanDoc">,
  initial: Doc,
  key = `scan:${PAGE}:${++opened}`,
): ScanMirror {
  let chain: Promise<unknown> = Promise.resolve();
  let latest: Doc = initial;
  /** The engine's document, after the last answer applied to it. */
  let synced: Synced | null = null;
  let lost = false;
  let closed = false;
  /** Changes not yet on the wire, and the version they arrive at. */
  let waiting: { changes: ChangeSet; doc: Doc; stale: boolean } | null = null;

  const send = async (batch: NonNullable<typeof waiting>) => {
    if (waiting === batch) waiting = null;
    // Lost while this waited: the next change starts over, and these edits
    // are in the coordinates of a document the engine does not have.
    if (lost || batch.stale) return;
    if (!synced) {
      lost = true;
      return;
    }
    let state: Synced = synced;
    for (const edit of editsOf(batch.changes)) {
      let answer: ScanDocAnswer | undefined;
      try {
        answer = await backend.scanDoc({ doc: key, edit });
      } catch {
        lost = true;
        return;
      }
      if (!answer) {
        lost = true;
        return;
      }
      const nextText = state.text.slice(0, edit.from) + edit.insert + state.text.slice(edit.to);
      if (answer.text_length !== nextText.length) {
        lost = true;
        return;
      }
      // Only the version the editor is on becomes the installed scan: an
      // older batch's text must not push out the carried scan of what is on
      // screen now.
      const remember = nextText === docTextOf(latest);
      // A prose keystroke was carried across before the answer landed, and the
      // carried scan is the scan of the new text from nothing — so the engine
      // has nothing to correct and the whole splice is skipped (#238).
      const carried = remember ? cachedScan(nextText) : null;
      let next: Scan | null;
      if (answer.changed === true && carried && isCarriedScan(carried)) {
        next = carried;
      } else if (answer.changed === true) {
        next = applyScanEdit(state.scan, answer, nextText, remember);
      } else {
        next = installScan(nextText, answer, remember);
      }
      if (!next) {
        lost = true;
        return;
      }
      state = { text: nextText, scan: next };
    }
    synced = state;
  };

  const open = (doc: Doc) => {
    lost = false;
    // The whole text supersedes anything still waiting to be sent as edits.
    if (waiting) waiting.stale = true;
    waiting = null;
    const text = docTextOf(doc);
    chain = chain
      .then(() => backend.scanDoc({ doc: key, text }))
      .then(
        (answer) => {
          if (answer.changed === true) {
            lost = true;
            return;
          }
          if (answer.text_length !== text.length) {
            lost = true;
            return;
          }
          const scan = installScan(text, answer);
          synced = { text, scan };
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
      // Until the engine answers, a keystroke in prose carries the scan
      // instead of making the next synchronous `scan` lex the text whole.
      carryScan(docTextOf(was), edits, docTextOf(doc));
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
        .then(() => backend.scanDoc({ doc: key, close: true }))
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
function mirrorScanWhenReady(
  backend: () => Pick<Backend, "scanDoc"> | undefined,
  initial: Doc,
  key: () => string,
): Pick<ScanMirror, "update" | "close"> {
  let mirror: ScanMirror | null = null;
  let closed = false;
  const start = (doc: Doc) => {
    const b = backend();
    if (b) mirror = mirrorScan(b, doc, key());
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

/**
 * The mirror as an editor extension: one per view, closed with the view.
 *
 * Its document key is the state's (`indexmirror.ts::docKeyField`), the same one
 * the note mirror and a structure question send (#238), so the engine holds
 * one document per editor document and every reader shares it. A view whose
 * state carries no key gets a scan name of its own.
 */
export function scanMirror(backend: () => Pick<Backend, "scanDoc"> | undefined) {
  return ViewPlugin.define((view: EditorView) => {
    const key = () =>
      view.state.field(docKeyField, false) ?? editorKey();
    const m = mirrorScanWhenReady(backend, view.state.doc, key);
    return { update: (u: ViewUpdate) => m.update(u), destroy: () => m.close() };
  });
}
