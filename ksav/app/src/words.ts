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
/** Requests kept: enough for a screen of chips and notes, small enough to forget.
 *
 * A screen of a sefer with many notes on each line holds more chips than 48 —
 * 59 at 240 notes — and a box is drawn again for every answer that lands. With
 * a shelf smaller than the screen, each drawing found the oldest chips evicted
 * and asked for them again: a loop of a hundred requests a second, and on a
 * larger sefer a browser out of connections (`ERR_INSUFFICIENT_RESOURCES`). The
 * shelf holds a few screens now.
 */
const KEPT = 512;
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
 * How many word asks may be in the air at once.
 *
 * Every note chip on screen asks for its words the first time it is drawn, and
 * a sefer with many notes on each line draws fifty or more chips on the first
 * screen, again for every redraw while the document settles. A few hundred
 * requests made at once ran the browser out of connections
 * (`net::ERR_INSUFFICIENT_RESOURCES`), which failed the spell check, the
 * bracket analysis and the compile with it. The rest wait their turn a few at a
 * time; each is a small request and the queue drains in a blink.
 */
const IN_FLIGHT = 6;
let flying = 0;
const waiting: (() => void)[] = [];

function slotGo(): Promise<void> {
  if (flying < IN_FLIGHT) {
    flying++;
    return Promise.resolve();
  }
  return new Promise((go) => waiting.push(go));
}

function slotDone(): void {
  const next = waiting.shift();
  if (next) next();
  else flying--;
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
    .then(() => slotGo())
    .then(() => backend.words(text, from, to))
    .then(
      (words) => {
        slotDone();
        held.words = words;
        held.pending = undefined;
        return words;
      },
      () => {
        slotDone();
        held.pending = undefined;
        remove(shelf, slot);
        return "";
      },
    );
  held.pending = pending;
  return pending;
}

/**
 * The words of many ranges of one text.
 *
 * The notes pane asks for the words of every note in the sefer, so this is one
 * request to the engine's `words` service with one answer per range (the engine
 * scans the text once) rather than a round trip per note. A backend that does
 * not have the batch call is asked range by range through the same shelf, so
 * every caller gets the same answers either way. A refused ask answers empty
 * strings, as `wordsOf` answers "".
 */
export async function wordsOfMany(
  text: string,
  ranges: readonly (readonly [number, number])[],
): Promise<string[]> {
  if (!ranges.length) return [];
  const backend = runtime.backend;
  if (!backend || typeof backend.words !== "function") return ranges.map(() => "");
  if (typeof backend.wordsMany === "function") {
    try {
      const answers = await backend.wordsMany(text, ranges);
      return ranges.map((_, i) => (typeof answers[i] === "string" ? answers[i] : ""));
    } catch {
      return ranges.map(() => "");
    }
  }
  return Promise.all(ranges.map(([from, to]) => wordsOf(text, from, to)));
}

/** The cached answer for this range, or `null` — this function never asks. */
export function wordsCached(text: string, from?: number, to?: number): string | null {
  const backend = runtime.backend;
  if (!backend) return null;
  const slot = SHELVES.get(backend)?.byText.get(text)?.get(rangeKey(from, to));
  return slot?.held.words ?? null;
}
