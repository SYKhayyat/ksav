// Making a mixed-direction source file sit still.
//
// Typesetting input is a strange kind of text: it is source code, but it is
// mostly natural language, and here that language runs right to left. The
// Unicode bidi algorithm is doing exactly what it is told, and the result is
// still unreadable, because the thing it is told is wrong in two specific ways
// that this module corrects. Both come from Katvan (github.com/IgKh/katvan), a
// Qt editor with the same problem; the mechanisms are CodeMirror's and the
// diagnoses are its author's.
//
// ## 1. The whole file is given one direction
//
// The editor sets `dir` once, from the document's own setting, and every line
// inherits it. So an English paragraph inside a Hebrew document is laid out in
// an RTL paragraph: its full stop moves to the left of the sentence, and a line
// that wraps wraps from the wrong side. The fix is a base direction *per line*,
// which is what `EditorView.perLineTextDirection` measures against and what the
// `dir` attribute on each line supplies.
//
// A line with any letter in it answers for itself. The interesting case is the
// line with no strong character at all — a blank one, or a line holding nothing
// but `]` — because "no answer" is where every editor quietly falls back to the
// application's locale, and on an LTR system that means a blank line between two
// Hebrew paragraphs is LTR. The visible symptom is the caret getting stuck: you
// press Home on the blank line and land somewhere that makes no sense, because
// that line reads the other way from its neighbours. Katvan lists fixing this as
// a 1.0 blocker, which is a good sign it is not a theoretical problem.
//
// So a directionless line inherits, in this order:
//
//   1. the direction of the line that opened the group it is inside — so the
//      blank lines and the closing `]` of a `#הערה[…]` read the way its opener
//      does, rather than the way the last line of its body happened to;
//   2. the previous line's resolved direction;
//   3. the document's own.
//
// The blast radius is deliberately tiny: this chain is consulted only for lines
// containing no letter in any script. Anything with a letter uses its own.
//
// ## 2. The syntax is not separated from the prose
//
// `#צבע(rgb("#b91c1c"))[טקסט]` in a right-to-left paragraph does not display in
// that order. The Latin run, the digits, and the brackets around them are laid
// out by an algorithm that has no idea `(` belongs to `rgb` — so the parentheses
// migrate, and editing the argument means chasing a caret that jumps across the
// call. The cure is to isolate each piece of syntax so it is one opaque object
// to the surrounding paragraph, which is what Unicode isolates are for.
//
// Katvan does this by building a shadow copy of every line with LRI/RLI/FSI and
// PDI characters injected, plus an offset map to keep cursor positions meaning
// something — genuinely unpleasant code (`core/katvan_editorlayout.cpp`).
// CodeMirror has the mechanism built in: a mark decoration carrying
// `bidiIsolate`, registered through `EditorView.bidiIsolatedRanges`, both styles
// the range and tells CodeMirror's own bidi pass about it. Both halves matter.
// The CSS alone would reorder the text on screen while the editor still computed
// caret positions from the unisolated order, which is a worse bug than the one
// being fixed: the text would look right and the cursor would lie.
//
// `bidiIsolates()` from `@codemirror/language` would do this for free, but it
// works off Lezer nodes marked as isolating, and Ksav has no Lezer grammar. The
// ranges therefore come from `spans.ts`, which is now a real containment tree
// rather than a regex sweep — so the isolates, the highlighter, prose mode and
// the structural editors all agree about where a command is by construction
// rather than by everybody's private matcher happening to concur.
//
// Everything above the CodeMirror section is pure text in, answers out.

import { Decoration, EditorView, ViewPlugin, highlightSpecialChars } from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { Direction } from "@codemirror/view";
import { RangeSetBuilder } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { assertScanText, nodesAcross, rangesAcross, scan, scanDoc, type Scan } from "./spans";

export type Dir = "rtl" | "ltr";

/**
 * The scripts whose letters are strongly right-to-left.
 *
 * Scripts rather than code-point ranges, so this says what it means and stays
 * right when Unicode adds a block. Combining marks are excluded by the `\p{L}`
 * test below, which is not an oversight but the rule: nikud is bidi class NSM —
 * it takes the direction of the letter it sits on and has none of its own, so a
 * word of pure nikud (which does not exist, but a truncated paste can be one)
 * must not decide a line's direction.
 */
const RTL_LETTER =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}]/u;
const LETTER = /\p{L}/u;

/** The isolate controls, which delimit a run whose direction is its own. */
const ISOLATE_START = /[⁦⁧⁨]/; // LRI, RLI, FSI
const PDI = "⁩";
/** The group delimiters the inheritance stack counts. */
const GROUP_DELIM = /[()[\]{}]/gu;
/** The explicit directional marks: strong like a letter, and invisible. */
const LRM = "\u200e";
const RLM = "\u200f";
const ALM = "\u061c";

/**
 * How far into a line to look for the character that decides its direction.
 *
 * A base direction is decided by the *first* strong character, so the answer is
 * almost always in the first few. The cap is for the pathological line — a
 * 200 KB single-line paste — where scanning to the end on every keystroke is the
 * only cost this module could ever impose. Katvan caps at 100; the number is not
 * load-bearing, having one is.
 */
export const SCAN_LIMIT = 200;

/**
 * The direction a run of text has of its own accord, or `null` for one that has
 * none.
 *
 * `null` is a real answer and the reason this returns three things rather than
 * two. "This line does not say" is what the inheritance chain exists to answer,
 * and collapsing it into a default here would make that chain unreachable.
 *
 * Text inside an isolate is skipped, because that is what an isolate means: a
 * `#הערה` wrapped in LRI…PDI must not make the paragraph around it left-to-right.
 */
export function naturalDirection(text: string, limit = SCAN_LIMIT): Dir | null {
  let depth = 0;
  let seen = 0;
  for (const ch of text) {
    if (seen++ >= limit) break;
    if (ISOLATE_START.test(ch)) {
      depth++;
      continue;
    }
    if (ch === PDI) {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth > 0) continue;
    // LRM, RLM and ALM are Unicode bidi class L, R and AL: a strong character
    // that happens to be invisible. A writer places one at the head of a line
    // precisely to say which way it reads, so it must decide the line rather
    // than fall through to the inheritance chain.
    if (ch === LRM) return "ltr";
    if (ch === RLM || ch === ALM) return "rtl";
    if (!LETTER.test(ch)) continue;
    return RTL_LETTER.test(ch) ? "rtl" : "ltr";
  }
  return null;
}

/**
 * A base direction for every line, resolving the ones that have none.
 *
 * The group stack is the part worth explaining. It is built from a bare count of
 * `[({` against `])}`, with no idea about strings or comments — a bracket inside
 * a Typst string literal will push a level that never pops. That is tolerable
 * here in a way it would not be in the bracket linter, because of what the stack
 * is *used for*: it only ever supplies a direction to a line that has no letter
 * in it, and only when the previous line would otherwise. The worst a miscount
 * can do is make a blank line inherit from the wrong earlier line, in a document
 * where those two lines usually read the same way anyway.
 *
 * `spans.ts` knows how to do this properly and is deliberately not used here:
 * it scans a whole document, and this runs against a viewport on every scroll.
 * It is the one bracket count in `src/` that is allowed to be approximate, and
 * `spans.test.mjs` names it as the single exemption rather than leaving it to
 * look like one more scanner nobody got round to.
 */
/** The brackets the group stack counts. */
const BRACKET = /[()[\]{}]/;

export function resolveLineDirections(lines: string[], fallback: Dir, seed: Dir | null = null): Dir[] {
  const out: Dir[] = [];
  const openers: Dir[] = [];
  let previous: Dir | null = seed;
  for (const line of lines) {
    const own = naturalDirection(line);
    // The group's opener before the previous line: a closing `]` should read the
    // way the call it closes reads, not the way the last line of the body did.
    const dir = own ?? openers[openers.length - 1] ?? previous ?? fallback;
    out.push(dir);
    previous = dir;
    // Applied after this line has been given its direction, so the line holding
    // the closer still sees the group it is closing. Scanned by a native
    // delimiter search rather than one JavaScript step per character: a
    // single-line chapter is 200,000 characters, and a per-character loop there
    // cost several scans of the document whenever the JIT had not optimised it.
    // A line with no bracket in it at all is skipped by one native test rather
    // than searched at all.
    if (!BRACKET.test(line)) continue;
    GROUP_DELIM.lastIndex = 0;
    let delim: RegExpExecArray | null;
    while ((delim = GROUP_DELIM.exec(line))) {
      const c = line.charCodeAt(delim.index);
      if (c === 91 /* [ */ || c === 40 /* ( */ || c === 123 /* { */) openers.push(dir);
      else openers.pop();
    }
  }
  return out;
}

/**
 * The same text with every comment blanked out, character for character.
 *
 * A comment is a note to the writer, not part of the document, and it must not
 * decide which way the line it sits on reads — nor, through the inheritance
 * chain, which way the blank lines after it read. A file whose comments are in
 * English and whose prose is in Hebrew was flipping whole runs of lines to
 * left-to-right on the strength of a note that never prints.
 *
 * Blanked rather than removed so that every offset still lines up with `text`,
 * and newlines are kept so the line count does not move. The brackets inside a
 * comment go with it, which is a second small correction: the approximate group
 * stack in `resolveLineDirections` was counting them.
 */
export function withoutComments(text: string, s: Scan = scan(text)): string {
  assertScanText(text, s);
  return proseBetween(s, 0, text.length);
}

/**
 * One stretch of a scan's text with the comments in it blanked — what
 * `withoutComments` says of that stretch, without making the rest.
 *
 * The line directions are asked for a screenful of lines on every keystroke
 * and every scroll, and the answer used to begin by blanking the comments of
 * the *whole document*: one string per character of it, written over and
 * joined back, as soon as the document held a single comment. A stretch needs
 * only the comments that reach into it, and those are found by halving,
 * because comments are in document order and do not overlap.
 */
export function proseBetween(s: Scan, from: number, to: number): string {
  const text = s.text;
  const comments = s.comments;
  // The first comment that ends after `from`.
  let lo = 0;
  let hi = comments.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (comments[mid].to > from) hi = mid;
    else lo = mid + 1;
  }
  if (lo === comments.length || comments[lo].from >= to) return text.slice(from, to);
  let out = "";
  let at = from;
  for (let i = lo; i < comments.length && comments[i].from < to; i++) {
    const a = Math.max(comments[i].from, at);
    const b = Math.min(comments[i].to, to);
    if (b <= a) continue;
    out += text.slice(at, a) + text.slice(a, b).replace(/[^\n]/g, " ");
    at = b;
  }
  return out + text.slice(at, to);
}

/** A run of syntax to hold apart from the prose around it. */
export interface Isolate {
  from: number;
  to: number;
  /** `null` means "decide from the run's own first strong character" — Unicode's
   *  FSI, and the right answer for a call whose name is Hebrew but whose
   *  arguments are not, or the reverse. */
  dir: Dir | null;
}

/**
 * The runs of `text` that should be isolated from the paragraph they sit in.
 *
 * Two kinds, and no more: a comment, and a command's *head* — `#name` together
 * with its `(…)` arguments, but never its `[…]` body. The body is the writer's
 * prose and belongs to the paragraph; the head is machinery.
 *
 * The result is sorted and strictly non-overlapping. Nesting is real —
 * `#צבע(rgb("#b91c1c"))` contains a call inside its own argument list — and an
 * inner isolate buys nothing once its container is isolated, so only the
 * outermost is kept. (`#b91c1c` itself is no longer among them: the scanner
 * tracks code-mode strings, so a colour literal is text rather than a command
 * that happens to start with a hash.)
 *
 * `s` defaults to scanning `text`, and is passed in by the CodeMirror layer so
 * that a caller which already holds this document's scan does not pay a memo
 * probe — which is O(document) while typing, for the reason `scanOf` gives.
 */
export function isolateSpans(text: string, s: Scan = scan(text)): Isolate[] {
  assertScanText(text, s);
  return isolateSpansAcross(s, 0, text.length);
}

/**
 * The isolates that touch `[from, to]` — what `isolateSpans` says of that
 * stretch, without making the rest.
 *
 * Which runs are isolated is still decided by the whole document: a call's head
 * is dropped when it sits inside another's, and the other may have begun a
 * thousand lines up. But the only heads that can reach a stretch, or contain a
 * head that does, belong to calls whose extent touches it, and those are found
 * rather than walked to (`nodesAcross`). So the answer for the stretch is the
 * whole document's answer, cut — at the cost of the stretch.
 */
export function isolateSpansAcross(s: Scan, from: number, to: number): Isolate[] {
  const text = s.text;
  const spans: Isolate[] = [];
  for (const c of rangesAcross(s.comments, from, to)) {
    // The marker is left outside the isolate, and that is the whole of the
    // reported defect. `//` is neutral in the bidi algorithm, so inside an
    // isolate it takes the *comment's* direction: an English note in a Hebrew
    // file drew its slashes on the left of the line while a Hebrew note drew
    // them on the right, in the same document, on adjacent lines. Outside the
    // isolate they take the line's direction instead, which is where the line
    // starts — which is where they were typed, and the same side every time.
    const start = c.from + 2;
    const end = c.to - (text.startsWith("/*", c.from) && !c.unterminated ? 2 : 0);
    if (end > start) spans.push({ from: start, to: end, dir: naturalDirection(text.slice(start, end)) });
  }
  for (const n of nodesAcross(s, from, to)) {
    const end = n.args ? n.args.to + 1 : n.nameTo;
    spans.push({ from: n.from, to: end, dir: naturalDirection(text.slice(n.from, end)) });
  }
  spans.sort((a, b) => a.from - b.from || b.to - a.to);
  const kept: Isolate[] = [];
  for (const span of spans) {
    if (span.to <= span.from) continue;
    const last = kept[kept.length - 1];
    if (last && span.from < last.to) continue; // inside, or straddling, one already kept
    kept.push(span);
  }
  return kept.filter((span) => span.from <= to && span.to >= from);
}

// ------------------------------------------------------------- the CodeMirror

/**
 * How far back to look for the direction a viewport's first line inherits.
 *
 * The chain is transitive, so answering "which way does line 4,000 read?"
 * strictly means resolving lines 1 to 3,999. That would make every scroll cost a
 * pass over the document. In practice the answer is settled by the nearest line
 * with a letter in it, and a run of two hundred consecutive letterless lines is
 * not a document anybody is writing. Past that the document's own direction is
 * used, which is what happens today for every line.
 */
const SEED_LINES = 200;

export function lineDecorations(view: Pick<EditorView, "state" | "visibleRanges">, fallback: Dir): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const doc = view.state.doc;
  // Off the memoised scan, and over the whole document rather than the
  // viewport, for the reason `isolateDecorations` gives at length: the answer a
  // line gets must not depend on where the writer has scrolled to.
  const s = scanDoc(doc);
  // The visible ranges, as runs of lines to resolve together.
  //
  // Prose mode hides every footnote behind a chip, and each hidden stretch
  // splits the screen: a screenful there is a dozen visible ranges, two lines
  // apart. Seeding each one separately resolved the same two hundred lines
  // above the screen a dozen times over, on every keystroke and every scroll.
  // Ranges that lie within a seed's reach of each other are one run, resolved
  // once, with the lines between them read and not drawn; a range further off
  // — below a fold — starts a run of its own rather than reading the fold.
  //
  // Two visible ranges can also meet on one line — the end of one is the start
  // of the next — and a builder rejects the same position twice, so each range
  // begins after the last line already claimed.
  const runs: { seedFrom: number; last: number; drawn: [number, number][] }[] = [];
  let claimed = 0;
  for (const { from, to } of view.visibleRanges) {
    const first = Math.max(doc.lineAt(from).number, claimed + 1);
    const last = doc.lineAt(to).number;
    if (last < first) continue;
    const run = runs[runs.length - 1];
    if (run && first - run.last <= SEED_LINES) {
      run.last = last;
      run.drawn.push([first, last]);
    } else {
      runs.push({ seedFrom: Math.max(1, first - SEED_LINES), last, drawn: [[first, last]] });
    }
    claimed = last;
  }
  for (const run of runs) {
    const starts: number[] = [];
    const lines: string[] = [];
    // A command's head is isolated, so its letters do not decide the direction
    // of the prose around it (see the top of this file). The line direction
    // asked the raw text, so `#color(...)[שלום]` read as an English line in a
    // Hebrew document. Blank the heads before asking, and fall back to the raw
    // line only when the prose outside them has no letter at all — a bare
    // `#raw(...)[` still opens its block the way its own name reads.
    const heads = nodesAcross(s, doc.line(run.seedFrom).from, doc.line(run.last).to)
      .map((n) => ({ from: n.from, to: n.args ? n.args.to + 1 : n.nameTo }))
      .sort((a, b) => a.from - b.from);
    let firstHead = 0;
    for (let n = run.seedFrom; n <= run.last; n++) {
      const line = doc.line(n);
      starts.push(line.from);
      const prose = proseBetween(s, line.from, line.to);
      while (firstHead < heads.length && heads[firstHead].to <= line.from) firstHead++;
      let chars: string[] | null = null;
      for (let h = firstHead; h < heads.length && heads[h].from < line.to; h++) {
        const a = Math.max(heads[h].from, line.from) - line.from;
        const b = Math.min(heads[h].to, line.to) - line.from;
        if (b <= a) continue;
        if (!chars) chars = prose.split("");
        for (let i = a; i < b; i++) if (chars[i] !== "\n") chars[i] = " ";
      }
      const masked = chars ? chars.join("") : prose;
      lines.push(naturalDirection(masked) !== null ? masked : prose);
    }
    const dirs = resolveLineDirections(lines, fallback);
    for (const [first, last] of run.drawn) {
      for (let n = first; n <= last; n++) {
        const at = starts[n - run.seedFrom];
        builder.add(at, at, LINE_DIR[dirs[n - run.seedFrom]]);
      }
    }
  }
  return builder.finish();
}

const LINE_DIR: Record<Dir, Decoration> = {
  rtl: Decoration.line({ attributes: { dir: "rtl" } }),
  ltr: Decoration.line({ attributes: { dir: "ltr" } }),
};

// The `dir` attribute and the `bidiIsolate` spec have to say the same thing:
// one is what the browser lays out, the other is what CodeMirror measures. The
// class supplies `unicode-bidi: isolate`, which is the half that makes `dir`
// mean "this run is its own" rather than "override everything from here on".
const ISOLATE_DECO = {
  rtl: Decoration.mark({ class: "ksav-isolate", attributes: { dir: "rtl" }, bidiIsolate: Direction.RTL }),
  ltr: Decoration.mark({ class: "ksav-isolate", attributes: { dir: "ltr" }, bidiIsolate: Direction.LTR }),
  // `bidiIsolate: null` is CodeMirror's spelling of `dir=auto`.
  auto: Decoration.mark({ class: "ksav-isolate", attributes: { dir: "auto" }, bidiIsolate: null }),
};

export function isolateDecorations(view: Pick<EditorView, "state" | "visibleRanges">): DecorationSet {
  // Isolates are decided over the **whole document** and then filtered to what
  // is on screen, and here that is a correctness rule rather than a tidiness
  // one. This used to run `isolateSpans` over `doc.sliceString(from, to)`, so
  // the set of isolated runs changed as the writer scrolled — and an isolate
  // feeds CodeMirror's caret measurement. The comment at the top of this file
  // names that exact outcome as *"a worse bug than the one being fixed: the text
  // would look right and the cursor would lie."*
  //
  // `isolateSpans` reads the memoised scan, which `proseMode` has already taken
  // for this document in this frame, so scanning more text costs less work than
  // slicing it did.
  const s = scanDoc(view.state.doc);
  const visible = view.visibleRanges;
  if (!visible.length) return Decoration.none;
  const ranges = isolateSpansAcross(s, visible[0].from, visible[visible.length - 1].to)
    .filter((s) => visible.some((v) => s.from <= v.to && s.to >= v.from))
    .map((s) => ({
      from: s.from,
      to: s.to,
      deco: s.dir ? ISOLATE_DECO[s.dir] : ISOLATE_DECO.auto,
    }));
  ranges.sort((a, b) => a.from - b.from || a.to - b.to);
  return Decoration.set(ranges.map((r) => r.deco.range(r.from, r.to)), true);
}

// -------------------------------------------------- the marks you cannot see
//
// When the heuristics above get it wrong — and on a line that is one Hebrew
// word, one English word and a bracket, they eventually will — the writer's only
// recourse is to place a Unicode control character by hand. Which is a fine
// escape hatch and a terrible one to debug, because the characters are invisible
// and take a cursor keypress to step over: a file with a stray RLM in it looks
// exactly like a file without one, and behaves differently.
//
// So the marks are drawn. Katvan ships a whole font for this
// (`assets/KatvanControl.otf`) to get real glyphs; a small labelled chip in the
// text costs nothing and says more, since the point is to tell RLM from LRM
// rather than to admire either.

/** Every bidi control character, by code point, with what to call it. */
export const BIDI_MARKS: Record<number, { tag: string; he: string; en: string }> = {
  0x200e: { tag: "LRM", he: "סימון שמאל־לימין", en: "left-to-right mark" },
  0x200f: { tag: "RLM", he: "סימון ימין־לשמאל", en: "right-to-left mark" },
  0x061c: { tag: "ALM", he: "סימון ערבי", en: "Arabic letter mark" },
  0x202a: { tag: "LRE", he: "הטמעה שמאל־לימין", en: "left-to-right embedding" },
  0x202b: { tag: "RLE", he: "הטמעה ימין־לשמאל", en: "right-to-left embedding" },
  0x202c: { tag: "PDF", he: "סוף הטמעה", en: "pop directional formatting" },
  0x202d: { tag: "LRO", he: "כפיית שמאל־לימין", en: "left-to-right override" },
  0x202e: { tag: "RLO", he: "כפיית ימין־לשמאל", en: "right-to-left override" },
  0x2066: { tag: "LRI", he: "בידוד שמאל־לימין", en: "left-to-right isolate" },
  0x2067: { tag: "RLI", he: "בידוד ימין־לשמאל", en: "right-to-left isolate" },
  0x2068: { tag: "FSI", he: "בידוד לפי התוכן", en: "first-strong isolate" },
  0x2069: { tag: "PDI", he: "סוף בידוד", en: "pop directional isolate" },
};

/** The same set as a regex, built from the table so the two cannot drift. */
export const BIDI_MARK_RE = new RegExp(
  "[" + Object.keys(BIDI_MARKS).map((c) => "\\u" + Number(c).toString(16).padStart(4, "0")).join("") + "]",
  "gu",
);

/** The characters an isolate is written with: open, and the one closer. */
const ISOLATE_OPEN: Record<Dir | "auto", string> = {
  ltr: "⁦",
  rtl: "⁧",
  auto: "⁨",
};
const ISOLATE_CLOSE = "⁩";

/**
 * Wrap `text` in an isolate, or unwrap it if it is already wrapped in one.
 *
 * A toggle rather than an insert, because the mistake this exists to fix is
 * usually made twice: you isolate a run, the line still looks wrong because the
 * problem was elsewhere, and now there is an invisible pair in the file that
 * nobody will ever find by reading it.
 */
export function toggleIsolate(text: string, kind: Dir | "auto" = "auto"): string {
  const open = Object.values(ISOLATE_OPEN);
  if (text.length >= 2 && open.includes(text[0]) && text[text.length - 1] === ISOLATE_CLOSE) {
    // The first opener and the last PDI are an outer pair only when the first
    // opener is still open at the end. `⁦x⁩y⁩` starts with an opener and ends
    // with a PDI, but that PDI closes the opener at the start, not the string;
    // unwrapping it would leave a stray PDI behind and delete a real opener.
    let depth = 0;
    let closesAtEnd = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (open.includes(ch)) depth++;
      else if (ch === ISOLATE_CLOSE) {
        depth -= 1;
        if (depth === 0) {
          closesAtEnd = i === text.length - 1;
          break;
        }
      }
    }
    if (closesAtEnd) return text.slice(1, -1);
  }
  return ISOLATE_OPEN[kind] + text + ISOLATE_CLOSE;
}

/**
 * Per-line direction and isolated syntax, for a document whose own direction is
 * `defaultDir()`.
 *
 * A function rather than a value because the document's direction is a setting
 * the writer can change while the editor is open, and reading it once at
 * construction would leave the fallback pointing at whatever it was at boot.
 */
export function bidiSupport(defaultDir: () => Dir): Extension {
  const isolates = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = isolateDecorations(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = isolateDecorations(u.view);
      }
    },
    {
      decorations: (v) => v.decorations,
      // The same set, twice, on purpose: once so the ranges are drawn with the
      // isolating style, and once so CodeMirror's own bidi computation knows
      // about them. Registering only the first is the bug described at the top —
      // text that looks right with a caret that does not follow it.
      provide: (plugin) =>
        EditorView.bidiIsolatedRanges.of((view) => view.plugin(plugin)?.decorations ?? Decoration.none),
    },
  );

  const perLine = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = lineDecorations(view, defaultDir());
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged)
          this.decorations = lineDecorations(u.view, defaultDir());
      }
    },
    { decorations: (v) => v.decorations },
  );

  return [EditorView.perLineTextDirection.of(true), perLine, isolates];
}

/**
 * Draw every bidi control character as a labelled chip.
 *
 * Deliberately *not* part of [`bidiSupport`]: it must never be on at the same
 * time as prose mode. Both work by replacing ranges of the document, and two
 * replacements over one range is not a cosmetic clash — CodeMirror rejects the
 * decoration set outright ("Ran out of text content") and the editor goes blank.
 * Prose mode hides command syntax, a mark can sit inside command syntax, so the
 * overlap is reachable. The caller puts the two in one compartment, which makes
 * "never both" a fact about the code rather than a rule somebody has to keep.
 */
export function visibleBidiMarks(name: (code: number) => string): Extension {
  return highlightSpecialChars({
    addSpecialChars: BIDI_MARK_RE,
    render: (code, _description, placeholder) => {
      const mark = BIDI_MARKS[code];
      const span = document.createElement("span");
      span.className = mark ? "cm-specialChar ksav-bidi-mark" : "cm-specialChar";
      span.textContent = mark ? mark.tag : placeholder;
      span.title = name(code);
      // The chip is scenery around a real character. Without this a screen
      // reader announces "RLM" as text the document does not contain.
      span.setAttribute("aria-hidden", "true");
      return span;
    },
  });
}
