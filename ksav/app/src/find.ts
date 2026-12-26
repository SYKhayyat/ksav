/**
 * Searching the sefer, and the choice of *which* sefer is being searched.
 *
 * # The report
 *
 * > *"Search should be configurable to search the source, the preview, or
 * > both."*
 *
 * The trap the item names is worth quoting too: built off the source string
 * under a new label, "search the preview" becomes a fake — a control that
 * appears to do a second thing and does the first one twice.
 *
 * So the printed text is read off the laid-out page. The engine's
 * `pagetext` module answers what each page says, in reading order, riding on
 * the compile that has already happened; nothing here reconstructs a page from
 * the source, and when the printed text is not available the preview scope says
 * so rather than quietly falling back.
 *
 * # Why the two scopes find different things, which is the point
 *
 * The source has text that never prints — command names, argument names,
 * comments — and the page has text nobody typed: a note's marker, a running
 * head repeating a heading from forty pages back, an auto-numbered siman, the
 * whole of an included chapter. A writer looking for a phrase they *read* and a
 * writer looking for a phrase they *wrote* are asking different questions, and
 * before this they could only ask the second one.
 *
 * # No DOM, no engine, no settings
 *
 * Rules only: what counts as a hit and how the hits are ordered. The shell
 * fetches the pages, reads the setting and draws the rows.
 */

// The wire's own definition rather than a second one that agrees with it
// today. A type-only import, so nothing here depends on `api` at runtime.
import type { PrintedLine } from "./api";
// The Hebrew marks and the four characters in that block that break words,
// from the one generated table (`girsa-hebrew` by way of the engine's facts).
import { HEBREW } from "./engine.gen";
export type { PrintedLine };

/** Which document a search reads. */
export type SearchScope = "source" | "preview" | "both";

export interface FindOptions {
  scope: SearchScope;
  /** Off by default: Hebrew has no case, and the writers who need it are
   *  working in the English half of a bilingual sefer. */
  caseSensitive?: boolean;
  /** How many hits to return before giving up and saying how many were left. */
  limit?: number;
  /**
   * How many lines the compiled body has in front of the writer's first line —
   * the custom-command preamble (`compile.preambleOffset`).
   *
   * A printed line's number is counted in the body the engine laid out, so a
   * line traced to this document is that many lines further down than the
   * writer's own. Lines of an included chapter are already in that file's own
   * numbering and are not shifted. Defaults to none.
   */
  lineOffset?: number;
}

/** Where a hit is, precisely enough to be gone to. */
export interface Hit {
  where: "source" | "preview";
  /** Byte-agnostic offset into the source body. Absent for a printed line that
   *  cannot be traced back to the writer's own text. */
  at?: number;
  /** 1-based line of the source, when there is one. */
  line?: number;
  /** The included file the line belongs to, when it is not this document. */
  file?: string | null;
  /** 1-based page, for a printed hit. */
  page?: number;
  /** Baseline on that page, in points — what the preview is scrolled to. */
  y?: number;
  /** The whole line the hit sits on, for reading it in place. */
  text: string;
  /** Where in `text` the query matched. */
  from: number;
  to: number;
}

export interface FindResult {
  hits: Hit[];
  /** How many hits the limit dropped. A list that stops without saying it
   *  stopped reads as complete — the same rule `panelrows` follows. */
  hidden: number;
  /**
   * Why the preview half is empty, when it is.
   *
   * `null` when nothing is wrong. A scope that includes the preview and finds
   * no printed text has either not compiled yet or failed to, and the
   * difference between *"no matches"* and *"nothing to match against"* is the
   * difference between an answer and a surface that lies about one.
   */
  previewUnavailable: null | "not-compiled";
}

const DEFAULT_LIMIT = 500;

/** Every start offset of `needle` in `hay`, non-overlapping, in order. */
export function occurrences(hay: string, needle: string): number[] {
  const out: number[] = [];
  if (!needle) return out;
  let at = hay.indexOf(needle);
  while (at >= 0) {
    out.push(at);
    at = hay.indexOf(needle, at + needle.length);
  }
  return out;
}

/**
 * The Hebrew points and cantillation marks that point a letter without being
 * one — the combining marks of the block, less the four characters in it that
 * separate words (the table is `HEBREW` in `engine.gen.ts`).
 *
 * A sefer is written pointed and searched from the keyboard, where a writer
 * types `שלום` and not `שָׁלוֹם`; a search that treated the marks as letters
 * reported "no match" for the word on the page. So a search folds them away on
 * both sides — the text and the query — while keeping the writer's own offsets
 * for the hit it reports.
 */
const MARK_LO = HEBREW.markRange[0].codePointAt(0) ?? 0;
const MARK_HI = HEBREW.markRange[1].codePointAt(0) ?? 0;
const WORD_BREAKING = new Set([...HEBREW.wordBreaking].map((c) => c.codePointAt(0) ?? 0));
const isHebrewMark = (cp: number): boolean =>
  cp >= MARK_LO && cp <= MARK_HI && !WORD_BREAKING.has(cp);

/**
 * Final letters fold to the medial form that letter has inside a word.
 *
 * Which shape a letter takes is decided by where it sits, not by what it
 * means: `מלך` and `מלכים` are one word to a writer searching for it, and the
 * corpus normalizer (`girsa-hebrew`) folds them the same way.
 */
const FINAL_LETTERS: Record<string, string> = { "ך": "כ", "ם": "מ", "ן": "נ", "ף": "פ", "ץ": "צ" };

/** Every spelling of the geresh and gershayim, folded to one character each. */
const GERESH_FORMS = new Set([...HEBREW.geresh[0]]);
const GERSHAYIM_FORMS = new Set([...HEBREW.gershayim[0]]);
const GERESH = HEBREW.geresh[1];
const GERSHAYIM = HEBREW.gershayim[1];

/**
 * The same tables by code point, for the fold's fast path.
 *
 * A sefer is written in the Hebrew block and in ASCII punctuation, and neither
 * needs `normalize` or `toLowerCase` to fold: a Hebrew letter is its own
 * compatibility decomposition, and the five final forms are a one-step table.
 * The sets are the string tables above, read once, so the two cannot drift.
 */
const FINAL_CP = new Map<number, number>(
  Object.entries(FINAL_LETTERS).map(([from, to]) => [from.codePointAt(0) ?? 0, to.codePointAt(0) ?? 0]),
);
const GERESH_CP = new Set([...HEBREW.geresh[0]].map((c) => c.codePointAt(0) ?? 0));
const GERSHAYIM_CP = new Set([...HEBREW.gershayim[0]].map((c) => c.codePointAt(0) ?? 0));
const HEB_LETTER_LO = 0x5d0;
const HEB_LETTER_HI = 0x5ea;

/** One original character as the normal form for matching, or the same character. */
function foldPiece(piece: string): string {
  const final = FINAL_LETTERS[piece];
  if (final) return final;
  if (GERESH_FORMS.has(piece)) return GERESH;
  if (GERSHAYIM_FORMS.has(piece)) return GERSHAYIM;
  // The four word-breaking marks in the Hebrew block separate words; a query
  // typed with a space finds `ראש־השנה` too. They are one character, so the
  // offsets of what follows do not move.
  const cp = piece.codePointAt(0) ?? 0;
  if (WORD_BREAKING.has(cp)) return " ";
  return piece;
}

/** A string folded for matching, with where each folded unit sat in the original. */
interface Folded {
  text: string;
  /** `starts[i]` is the original UTF-16 offset of folded unit `i`. */
  starts: number[];
  /** `ends[i]` is the original offset just after folded unit `i`. */
  ends: number[];
}

export function foldText(s: string, caseSensitive: boolean): Folded {
  let text = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;
  // Where the folded units of the last kept character begin; a mark after it
  // belongs to the same stretch of text, so the match does not end before the
  // point that sits on its last letter.
  let lastUnits = 0;
  while (i < s.length) {
    const cp = s.codePointAt(i)!;
    const len = cp > 0xffff ? 2 : 1;
    const at = i;
    i += len;
    if (isHebrewMark(cp)) {
      for (let k = lastUnits; k < ends.length; k++) ends[k] = i;
      continue;
    }
    let shown: string;
    if (cp < 0x80) {
      // ASCII: its own decomposition, and only the capital letters fold.
      shown = cp >= 0x41 && cp <= 0x5a && !caseSensitive ? String.fromCharCode(cp + 32) : String.fromCharCode(cp);
    } else if (cp >= HEB_LETTER_LO && cp <= HEB_LETTER_HI) {
      // A Hebrew letter: no case and no compatibility form, except the five
      // final letters, which fold to the medial shape.
      shown = String.fromCharCode(FINAL_CP.get(cp) ?? cp);
    } else if (GERESH_CP.has(cp)) {
      shown = GERESH;
    } else if (GERSHAYIM_CP.has(cp)) {
      shown = GERSHAYIM;
    } else if (WORD_BREAKING.has(cp)) {
      shown = " ";
    } else {
      // CodeMirror's own string search compares text in compatibility
      // decomposition, so a precomposed `é` and an `e` with its point agree.
      // The fold keeps that, dropping Hebrew points that a presentation form
      // decomposes into.
      let folded = "";
      for (const unit of s.slice(at, at + len).normalize("NFKD")) {
        const cpUnit = unit.codePointAt(0) ?? 0;
        if (!isHebrewMark(cpUnit)) folded += foldPiece(unit);
      }
      if (!folded) {
        for (let k = lastUnits; k < ends.length; k++) ends[k] = i;
        continue;
      }
      shown = caseSensitive ? folded : folded.toLowerCase();
    }
    const first = ends.length;
    text += shown;
    // One mapping entry per UTF-16 unit of the folded text, not per code
    // point: an astral character is two units and would otherwise shift every
    // offset after it by one.
    for (let k = 0; k < shown.length; k++) {
      starts.push(at);
      ends.push(i);
    }
    lastUnits = first;
  }
  return { text, starts, ends };
}

/** Folded query — the same folding the haystack got. */
function foldQuery(q: string, caseSensitive: boolean): string {
  return foldText(q, caseSensitive).text;
}

/**
 * Every hit for `query`, source first and then the pages in page order.
 *
 * Source before preview because the source is where a writer edits, and a hit
 * in the preview that traces to a line of the source is the *same* hit seen
 * from the other side. They are both listed rather than deduplicated: telling a
 * writer their phrase is on page 12 is the half of the answer the source list
 * cannot give, and dropping the printed hit because a source hit matched it
 * would silently empty the preview list for every phrase that was typed
 * literally, which is most of them.
 */
export function findIn(
  body: string,
  pages: readonly (readonly PrintedLine[])[] | null,
  query: string,
  opts: FindOptions,
): FindResult {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const empty: FindResult = { hits: [], hidden: 0, previewUnavailable: null };
  if (!query) return empty;

  const caseSensitive = !!opts.caseSensitive;
  const foldedQuery = foldQuery(query, caseSensitive);
  if (!foldedQuery) return empty;
  const wantsSource = opts.scope === "source" || opts.scope === "both";
  const wantsPreview = opts.scope === "preview" || opts.scope === "both";

  const hits: Hit[] = [];
  let hidden = 0;
  const push = (h: Hit) => {
    if (hits.length < limit) hits.push(h);
    else hidden += 1;
  };

  if (wantsSource) {
    // Offsets are tracked rather than recomputed with `indexOf` per line: a
    // line that repeats earlier in the document would otherwise be found at the
    // first copy's offset and send the caret to the wrong paragraph.
    let offset = 0;
    let number = 1;
    for (const line of body.split("\n")) {
      const folded = foldText(line, caseSensitive);
      for (const at of occurrences(folded.text, foldedQuery)) {
        const from = folded.starts[at];
        const to = folded.ends[at + foldedQuery.length - 1];
        push({
          where: "source",
          // The writer's own offset, on the unfolded line.
          at: offset + from,
          line: number,
          text: line,
          from,
          to,
        });
      }
      offset += line.length + 1;
      number += 1;
    }
  }

  if (wantsPreview) {
    if (!pages || pages.length === 0) {
      return { hits, hidden, previewUnavailable: "not-compiled" };
    }
    // Where each line of the writer's own document begins, for a printed hit
    // that traces to one: its line number is enough to name the line, and the
    // caret needs an offset. Built only when a traced line asks for it, and
    // never for a line of an included chapter, whose number means a line in a
    // different document.
    let ownLineStarts: number[] | null = null;
    const ownLineOffset = (line: number | undefined): number | undefined => {
      if (line === undefined) return undefined;
      if (!ownLineStarts) {
        ownLineStarts = [0];
        for (let k = 0; k < body.length; k++) {
          if (body.charCodeAt(k) === 10) ownLineStarts.push(k + 1);
        }
      }
      return line >= 1 && line <= ownLineStarts.length ? ownLineStarts[line - 1] : undefined;
    };
    // **Across the line break, not within one line.**
    //
    // The item names this trap by hand: *"in the laid-out text, words break
    // across lines"*. A phrase the reader sees plainly on the page is, on the
    // page's own terms, the tail of one line and the head of the next — and a
    // per-line search finds nothing at all for it, on the surface whose entire
    // job is finding things. So each page is matched as one string, with the
    // lines joined by a space, and a hit is reported against the line it
    // *starts* on, which is where the eye goes and where the caret belongs.
    for (const [i, page] of pages.entries()) {
      // Where each line begins inside the joined page. Built alongside the join
      // rather than recomputed, so a repeated line cannot be found at the first
      // copy's offset — the same bug the source half is written to avoid.
      const starts: number[] = [];
      let joined = "";
      for (const printed of page) {
        if (joined) joined += " ";
        starts.push(joined.length);
        joined += printed.text;
      }
      const folded = foldText(joined, caseSensitive);
      for (const at of occurrences(folded.text, foldedQuery)) {
        // The writer's own offset in the joined page, then the line it starts on.
        const origFrom = folded.starts[at];
        const origTo = folded.ends[at + foldedQuery.length - 1];
        // The last line that begins at or before the match.
        let which = 0;
        while (which + 1 < starts.length && starts[which + 1] <= origFrom) which += 1;
        const printed = page[which];
        const from = origFrom - starts[which];
        // A line of this document is numbered in the body the engine laid out;
        // a line of an included chapter is in that file's own numbering.
        const ownLine = !printed.file && printed.line != null ? printed.line - (opts.lineOffset ?? 0) : null;
        const line = printed.file ? (printed.line ?? undefined) : ownLine != null && ownLine >= 1 ? ownLine : undefined;
        const own = ownLine != null && ownLine >= 1 ? ownLineOffset(ownLine) : undefined;
        push({
          where: "preview",
          // The line's own offset in this body, for ink the writer typed: a
          // printed hit is then a place to put the caret as well as a page to
          // show. A line of an included chapter has no offset in this text.
          ...(own !== undefined ? { at: own } : {}),
          page: i + 1,
          y: printed.y,
          line,
          file: printed.file ?? undefined,
          text: printed.text,
          from,
          // Clamped to the line it started on: a phrase that runs over the
          // break has no end *on this line*, and an index past the string
          // would light up nothing or, worse, be trusted by a caller slicing
          // with it.
          to: Math.min(from + (origTo - origFrom), printed.text.length),
        });
      }
    }
  }

  return { hits, hidden, previewUnavailable: null };
}

/**
 * Can this hit be gone to in the source?
 *
 * A printed hit that traces to a line of the writer's own text can; a running
 * head, an auto-numbered siman and a note's marker cannot, because the words
 * are not in the source at all. Saying so is the whole of it — a row that
 * jumps to "somewhere near" would put the caret in the wrong sentence and look
 * exactly like working software.
 */
export function isEditable(hit: Hit): boolean {
  if (hit.where === "source") return hit.at !== undefined;
  return hit.line !== undefined && !hit.file;
}
