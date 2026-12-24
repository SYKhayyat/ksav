// The number a new siman or seif gets, and the series it belongs to — asked of
// the engine's `numbering` service (#442).
//
// **Found by writing a kuntres.** `commands.rs` spells the siman snippet
// `#סימן[א׳][|]` and the seif snippet `#סעיף[א][|]` — the number is a literal
// in the registry and the caret (`|`) is placed *past* it, in the title. So a
// writer building a sefer the way the toolbar invites them to gets סימן א׳,
// סימן א׳, סימן א׳, and never sees the field that is wrong, because the caret
// never visits it. The outline pane shows it plainly and nothing says a word.
//
// The model — which members a series has, how each one counts, which restarts
// apply, what the next numeral is and what the resequenced document reads —
// used to be this file. It is `engine/src/docmodel.rs`'s `numbering` service now:
// gematria, the restart rules, continuing a snippet and resequencing the whole
// document are one implementation, and this module is the client half of that
// service. What stays here is `inSeries`, the question "is this snippet a member
// of a running series at all", which is about the snippet and not the document.

import { commandAt } from "./spans";
import type { NumberedSpan } from "./api";
import * as runtime from "./runtime";

/** One member of a series, and what its number ought to be, as the engine answers it. */
export type Numbered = NumberedSpan;

/** The running series commands the engine counts: both spellings of each. */
const SERIES_COMMANDS: readonly string[] = ["סימן", "siman", "סעיף", "seif"];

/** Is this snippet a member of a running series? For the caller that resequences. */
export function inSeries(snippet: string): boolean {
  const s = snippet.trim();
  const head = commandAt(s);
  return !!head && s[head.to] === "[" && SERIES_COMMANDS.includes(head.name);
}

/**
 * The snippet, with its number continued from the document.
 *
 * Returns the snippet unchanged when there is nothing to continue from — a
 * first siman, a series the writer numbers some other way (`#סימן[1]`,
 * `#סימן[פתיחה]`), or a command that carries no series at all. Declining is
 * the right answer to all three: the alternative is renumbering somebody's
 * sefer into a scheme they did not choose.
 */
export async function continueSeries(doc: string, at: number, snippet: string): Promise<string> {
  const backend = runtime.backend;
  if (!backend) return snippet;
  return backend.numberingContinue(doc, at, snippet);
}

/**
 * Every series member in the document, each with the number it should carry.
 *
 * **A body that is not a Hebrew numeral is not counted and not touched** — the
 * engine's rule, the same one `continueSeries` follows: `#סימן[פתיחה]` is an
 * introduction, `#סימן[1]` is a writer numbering in digits, and renumbering
 * either into a scheme they did not choose is worse than leaving a gap.
 */
async function sequence(doc: string): Promise<Numbered[]> {
  const backend = runtime.backend;
  if (!backend) return [];
  // This feeds a lint that runs as the writer types. No answer means no
  // numbers to complain about, not a crashed window.
  try {
    return await backend.numbering(doc);
  } catch (e) {
    console.warn("ksav: the numbering analysis did not answer", e);
    return [];
  }
}

/** The members whose number disagrees with their position. */
export async function outOfSequence(doc: string): Promise<Numbered[]> {
  return (await sequence(doc)).filter((n) => n.written !== n.wanted);
}

/**
 * The document with every series counting from one again.
 *
 * Returns the text unchanged when nothing was wrong, which is what lets the
 * caller skip a transaction rather than push an identity edit onto the undo
 * stack.
 */
export async function resequence(doc: string): Promise<{ text: string; changed: number }> {
  const backend = runtime.backend;
  if (!backend) return { text: doc, changed: 0 };
  const out = await backend.numberingResequence(doc);
  return { text: out.text, changed: out.changed };
}

/**
 * Resequence, and say where the caret ended up.
 *
 * The caret matters because this runs **immediately after an insertion**: the
 * writer has just added a siman in the middle and is about to type its title,
 * and a renumber that moved them somewhere else would be worse than not
 * renumbering at all. A numeral can change length — `ט` to `י`, `יט` to `כ` —
 * so every edit before the caret shifts it.
 */
export async function resequenceAt(
  doc: string,
  caret: number,
): Promise<{ text: string; caret: number; changed: number }> {
  const backend = runtime.backend;
  if (!backend) return { text: doc, caret, changed: 0 };
  const out = await backend.numberingResequence(doc, caret);
  return { text: out.text, caret: Math.min(out.caret ?? caret, out.text.length), changed: out.changed };
}
