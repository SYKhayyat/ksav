// The words a document would print, with the markup taken out.
//
// One question asked of the one scanner. It lives beside `spans.ts` rather than
// in it because it is an answer built *on* a scan, not part of making one: the
// scanner says where the calls, groups and comments are, and this says which of
// the characters between them are the document's prose.
//
// "Strip the markup, leave the words" was asked in four places and answered
// four different ways: `countableText` (the word count), the notes pane's gist,
// the note-chooser's live preview, `review.ts`'s excerpt, and two more inside
// the highlighter's footnote widgets. Six regexes, one question — and each was
// wrong in its own direction. Two never removed comments, so `// עוד מעט` was
// counted as three words a writer had not written. Three used `\([^()]*\)` to
// eat an argument list, which stops at the first inner `)` — so
// `#צבע(rgb("#b91c1c"))[…]` left a stray `)` in the count and in the preview.
// One removed `|` from the document because a *snippet* format uses it. And
// none of them knew a string from a bracket, which is the whole finding of §1
// arriving one level up: the scanner was unified and the questions asked *of*
// the scanner were not.

import { scanFromScratch, scanLexed } from "./spans";
import type { Scan } from "./spans";

/**
 * Every range of a scan's text that is markup rather than words, merged and
 * sorted.
 *
 * Of the whole document, and kept with the scan: finding the markup inside one
 * range takes a pass over every comment, call and group whatever the range is,
 * and prose mode asks for the words of each footnote on each edit. All the
 * markup clipped to a range is the same set as each piece clipped to it, so one
 * pass serves every range and a range is a search into it.
 */
const MARKUP = new WeakMap<Scan, [number, number][]>();
let MARKUP_PASSES = 0;

/**
 * How many times the markup of a whole document has been worked out.
 *
 * A counter and not a timing, for the reason `scanMissCount` gives: the useful
 * boundary is that a path does not make the pass at all, not how long the pass
 * takes on the machine running the suite. Read by `plaintextcost.test.mjs`.
 */
export function markupPassCount(): number {
  return MARKUP_PASSES;
}

function markupOf(scan: Scan): [number, number][] {
  const kept = MARKUP.get(scan);
  if (kept) return kept;
  MARKUP_PASSES++;
  const end = scan.text.length;
  const out: [number, number][] = [];
  const add = (a: number, b: number) => {
    const lo = Math.max(a, 0);
    const hi = Math.min(b, end);
    if (hi > lo) out.push([lo, hi]);
  };
  for (const c of scan.comments) add(c.from, c.to);
  const groups = scan.contentGroups;
  for (const n of scan.nodes) {
    // The `#` and the name. A bare call inside an argument list has no `#`,
    // and `from` is already its first letter.
    add(n.from, n.nameTo);
    // The argument list, brackets and all: it carries settings, colours, stream
    // names and daf numbers, none of which are the document's prose. A `[…]`
    // *inside* it is content and is left alone — `#סימן("א", [דיני תפילה])`
    // prints those words — so the argument list is masked from its opening
    // paren up to the first content group inside it, and the rest is left to
    // the loop below.
    if (n.args) {
      let at = n.args.from - 1;
      // `contentGroups` is in document order, so the groups inside this list
      // are a run of it that begins at the first one opening after the paren.
      const open = n.args.from;
      for (let i = firstIndex(groups.length, (g) => groups[g].from > open); i < groups.length; i++) {
        const g = groups[i];
        if (g.from > n.args.to) break;
        // A group inside the one just passed is content already kept: masking
        // from `at` to it would eat the words between the two.
        if (g.to > n.args.to || g.from < at) continue;
        add(at, g.from);
        at = g.to;
      }
      add(at, n.args.to + 1);
    }
  }
  // The brackets around every content group, but not what is inside them.
  for (const g of groups) {
    add(g.from - 1, g.from);
    add(g.to, g.to + 1);
  }
  out.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  MARKUP.set(scan, merged);
  return merged;
}

/** The first index below `n` at which `past` holds, for a `past` that never goes back to false. */
function firstIndex(n: number, past: (i: number) => boolean): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (past(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * The words a range of the document would print, with the markup taken out.
 *
 * Everything that is not prose becomes a single space — never nothing — because
 * `#הדגשה[א]#הדגשה[ב]` is two words and deleting the markup outright would
 * make it one. Runs of whitespace then collapse, which is what Typst does to
 * them on the page anyway.
 *
 * `scan` is taken rather than made so a caller that already has one does not pay
 * for a second: prose mode asks this of every footnote body on every edit.
 */
export function plainTextIn(scan: Scan, from: number, to: number): string {
  const markup = markupOf(scan);
  // Merged ranges do not overlap, so their ends are in order too: the first one
  // that reaches past `from` is found by halving.
  const first = firstIndex(markup.length, (i) => markup[i][1] > from);
  let out = "";
  let at = from;
  for (let i = first; i < markup.length && markup[i][0] < to; i++) {
    out += scan.text.slice(at, Math.max(markup[i][0], from)) + " ";
    at = Math.max(at, Math.min(markup[i][1], to));
  }
  out += scan.text.slice(at, to);
  return (
    out
      // Typst's own native heading markers, which are markup in every sense a
      // reader cares about even though they are not calls.
      .replace(/^\s*=+\s/gm, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/** The words a document would print, with the markup taken out. */
export function plainText(text: string): string {
  return plainTextIn(scanLexed(text), 0, text.length);
}

/**
 * The words of markup that stands apart from any document: a note's own
 * source, held by its chip.
 *
 * Scanned for itself and not remembered. The scan's memo holds a handful of
 * texts and the next edit is scanned from the last of them, so a chip asking
 * through it, between two keystrokes, would have the writer's document
 * scanned whole on the second.
 */
export function plainTextApart(source: string): string {
  return plainTextIn(scanFromScratch(source), 0, source.length);
}

/**
 * How many words and characters a document would print.
 *
 * Counted off the plain text without making anything of it — see `tallyOf`.
 */
export function countsOf(text: string): { words: number; chars: number } {
  return tallyOf(plainText(text));
}

/**
 * The words and characters of a text `plainText` made.
 *
 * `plainTextIn` ends by collapsing every run of whitespace to one space and
 * trimming, so the words are the spaces plus one and the characters are the
 * length — which is what the status bar's count always meant, said without a
 * list of every word in the sefer (a hundred thousand strings, made to be
 * counted and dropped) and a second collapse of whitespace that had none left
 * to collapse.
 */
export function tallyOf(plain: string): { words: number; chars: number } {
  if (!plain) return { words: 0, chars: 0 };
  let words = 1;
  for (let i = 0; i < plain.length; i++) if (plain.charCodeAt(i) === 0x20) words++;
  return { words, chars: plain.length };
}
