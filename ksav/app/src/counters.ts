// The work the editor has done, for fences that must measure work and not time
// (TEST-STAGES 2 C; TEST-PLAN §1, shape 4).
//
// # Why a hook, and why counts rather than milliseconds
//
// "Typing stays cheap" cannot be asserted in seconds. The machines this is tested
// on are shared, CI included, and a threshold in milliseconds turns a rule into a
// flake the first time the box is busy — which is what happened to five corpus
// documents on 2026-12-15, all green when run alone.
//
// What can be asserted is *work*: how many times the lexer ran, how many
// whole-document scans were taken, how many times the markup was walked. Those
// numbers are the same on a fast machine and a loaded one, and they are the thing
// the writer actually feels — a keystroke that re-lexes a 500 KB sefer is slow on
// every machine there will ever be.
//
// The counters came first and were written for exactly this (`lexPassCount` in
// `spans.ts:994`, `markupPassCount` in `plaintext.ts:44`); what did not exist was
// a way for a *browser* fence to read the page's own copy, which is the copy that
// did the work. `customizeState()` in `ribboncustomize.ts:689` is the precedent:
// a named export whose doc comment says it is for a fence.
//
// # Why this module imports no grammar
//
// The first version read `lexPassCount` from `spans.ts` and `markupPassCount`
// from `plaintext.ts` itself, which made it the 83rd module importing the
// grammar — and `boundary.test.mjs` counts exactly those, because the count is
// the measure of how much of the model still lives in the view. A module that
// *tallies work* answers no document question and must not pay that price, so the
// reading functions are handed in by the one caller that already imports both
// (`compile.ts`) and this file keeps only the arithmetic.

export interface WorkCounters {
  /** Times the editor asked for a layout of the document on screen. */
  compiles: number;
  /** Times the lexer ran over any text. */
  lex: number;
  /** Times a whole-document scan was taken rather than an incremental one. */
  scanMiss: number;
  /** Times the markup of a whole document was worked out for the plain text. */
  markup: number;
}

/**
 * Layouts the editor has asked for.
 *
 * Kept here rather than in `compile.ts` because a counter is not a compile: the
 * one thing this module owns is the tally a fence reads.
 */
let LAYOUTS = 0;

/** Count one layout request. Called by `compile.ts` at the moment it starts one. */
export function countCompile(): void {
  LAYOUTS++;
}

/** Where the three taller counts live. Handed in, not imported — see the header. */
export interface Sources {
  lex: () => number;
  scanMiss: () => number;
  markup: () => number;
}

let SOURCES: Sources | null = null;

/** What the editor has done so far, as counts. Zero before the sources arrive. */
export function counters(): WorkCounters {
  return {
    compiles: LAYOUTS,
    lex: SOURCES?.lex() ?? 0,
    scanMiss: SOURCES?.scanMiss() ?? 0,
    markup: SOURCES?.markup() ?? 0,
  };
}

/**
 * Put the counters on the window for the browser fences.
 *
 * The whole surface, deliberately: a fence reads it twice and compares, so there
 * is nothing here to keep in step with a product decision.
 */
export function exposeCounters(sources: Sources): void {
  SOURCES = sources;
  // `globalThis`, not `window`: the same function is registered in the page and
  // called by `test/counters.test.mjs` under node, where the instrument itself has
  // to be proved before any fence reads it.
  (globalThis as unknown as { __ksavCounters?: () => WorkCounters }).__ksavCounters = counters;
}
