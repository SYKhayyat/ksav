// The view's one door to the engine's `words` service (#373).
//
// The question is the words a range of a document would print, with the markup
// taken out. It used to be answered in the view by `plaintext.ts`; the engine
// answers it now, and this asks and keeps the answer for the view's pace.
//
// Two kinds of caller reach for it. The async ones — the word count, the notes
// pane, the review excerpt, the note chooser — ask and wait. The synchronous
// ones — a prose chip's hover text, a pinned note's title — read the cache
// (`wordsCached`) and never wait: a miss is a reason to ask once in the
// background, never a second implementation of the answer in TypeScript.
//
// The cache is per backend instance, like `scanmemo.ts` (a fresh backend is a
// fresh engine), bounded by request count and by the characters of text held,
// and shares one request among every caller asking for the same range.

import type { Backend } from "./api";
import * as runtime from "./runtime";

/** One answer, or the request that will become one. */
interface Held {
  words?: string;
  pending?: Promise<string>;
}

interface Slot {
  text: string;
  range: string;
  held: Held;
}

interface Shelf {
  byText: Map<string, Map<string, Slot>>;
  order: Slot[];
  weight: number;
}

const SHELVES = new WeakMap<Backend, Shelf>();
/** Requests kept: enough for a screen of chips and notes, small enough to forget. */
const KEPT = 48;
/** Characters of text held: the whole-document count does not keep a library. */
const WEIGHT = 4_000_000;

function rangeKey(from: number | undefined, to: number | undefined): string {
  return `${from ?? ""}:${to ?? ""}`;
}

function shelfOf(backend: Backend): Shelf {
  let shelf = SHELVES.get(backend);
  if (!shelf) {
    shelf = { byText: new Map(), order: [], weight: 0 };
    SHELVES.set(backend, shelf);
  }
  return shelf;
}

function trim(shelf: Shelf): void {
  while (shelf.order.length > KEPT || shelf.weight > WEIGHT) {
    const slot = shelf.order.shift()!;
    const by = shelf.byText.get(slot.text);
    if (by?.get(slot.range) !== slot) continue;
    by.delete(slot.range);
    shelf.weight -= slot.text.length;
    if (!by.size) shelf.byText.delete(slot.text);
  }
}

function place(shelf: Shelf, text: string, range: string, held: Held): Slot {
  let by = shelf.byText.get(text);
  if (!by) {
    by = new Map();
    shelf.byText.set(text, by);
  }
  let slot = by.get(range);
  if (slot) slot.held = held;
  else {
    slot = { text, range, held };
    by.set(range, slot);
    shelf.order.push(slot);
    shelf.weight += text.length;
  }
  trim(shelf);
  return slot;
}

function remove(shelf: Shelf, slot: Slot): void {
  const by = shelf.byText.get(slot.text);
  if (by?.get(slot.range) !== slot) return;
  by.delete(slot.range);
  shelf.weight -= slot.text.length;
  if (!by.size) shelf.byText.delete(slot.text);
}

/**
 * The words of a range, asked of the engine once and kept.
 *
 * `from` and `to` are UTF-16 offsets into `text`; the whole text when absent.
 * A missing backend or a refused ask answers `""` and is not kept — the reader
 * shows no words rather than a guess, and the next ask may succeed.
 */
export async function wordsOf(text: string, from?: number, to?: number): Promise<string> {
  const backend = runtime.backend;
  if (!backend || typeof backend.words !== "function") return "";
  const shelf = shelfOf(backend);
  const range = rangeKey(from, to);
  const existing = shelf.byText.get(text)?.get(range);
  if (existing?.held.words !== undefined) return existing.held.words;
  if (existing?.held.pending) return existing.held.pending;
  const held: Held = {};
  const slot = place(shelf, text, range, held);
  const pending = Promise.resolve()
    .then(() => backend.words(text, from, to))
    .then(
      (words) => {
        held.words = words;
        held.pending = undefined;
        return words;
      },
      () => {
        held.pending = undefined;
        remove(shelf, slot);
        return "";
      },
    );
  held.pending = pending;
  return pending;
}

/** The cached answer for this range, or `null` — this function never asks. */
export function wordsCached(text: string, from?: number, to?: number): string | null {
  const backend = runtime.backend;
  if (!backend) return null;
  const slot = SHELVES.get(backend)?.byText.get(text)?.get(rangeKey(from, to));
  return slot?.held.words ?? null;
}
