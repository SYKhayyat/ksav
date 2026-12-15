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
import { lexPassCount, scanMissCount } from "./spans";
import { markupPassCount } from "./plaintext";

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

/** What the editor has done so far, as counts. */
export function counters(): WorkCounters {
  return { compiles: LAYOUTS, lex: lexPassCount(), scanMiss: scanMissCount(), markup: markupPassCount() };
}

/**
 * Put the counters on the window for the browser fences.
 *
 * The whole surface, deliberately: a fence reads it twice and compares, so there
 * is nothing here to keep in step with a product decision.
 */
export function exposeCounters(): void {
  (window as unknown as { __ksavCounters?: () => WorkCounters }).__ksavCounters = counters;
}
