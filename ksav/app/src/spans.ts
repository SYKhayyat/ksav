// One scan of the markup, for everybody.
//
// # The finding this file answers
//
// `README.md` states the architectural centre of the project:
//
// > *"Because Typst itself parses the document, we never reimplement a parser —
// > and arbitrary cross-nesting works for free."*
//
// True of the engine, and it was false of everything in front of it. Ten private
// delimiter matchers lived in `src/`, plus a bracket walk in `bidi.ts` and the
// balance scanner in `brackets.ts`, and they disagreed about all four of the
// questions a scanner has to answer:
//
// | | `"` | `\` | `//` | `{}` |
// |---|---|---|---|---|
// | `ksav-lang` ×3 | no | no | no | no |
// | `headings` | no | **yes** | no | no |
// | `lists` | **yes** | **yes** | no | no |
// | `table` | at depth 0 | no | no | no |
// | `markdown` | no | no | no | no |
// | `spell` | no | no | no | no |
// | `deferred` | at value start | no | via `brackets` | no |
// | `apparatus` | yes | no | no | no |
//
// `brackets.ts` had already written the invariant down — *"the two scanners must
// agree or the lint would contradict the renderer"* — and there were ten more.
// Six one-click contradictions were reproduced from those disagreements, the
// worst of which is that a gershayim (רש״י — the most common word in a sefer)
// silently switched off every list operation in the ribbon.
//
// # There is a right answer, and it is not a compromise
//
// The scanners split over `"` because each had picked a side of a real trade-off:
// treat it as a string delimiter and a Hebrew abbreviation swallows the document;
// treat it as an ordinary character and `#הערה_זרם("a)b")` never closes. Both
// were wrong, because **Typst does not have one rule** — it has two, chosen by
// context, and neither scanner tracked context:
//
//   - inside `[…]` Typst is in *content* mode: `"` is an ordinary character
//     (rendered as a curly quote), and `\` escapes the character after it;
//   - inside `(…)` and `{…}` it is in *code* mode: `"` opens a string literal, in
//     which `\` escapes and every bracket is inert.
//
// Both halves were checked against the real compiler rather than reasoned about
// (`cargo run --example probe`):
//
//   - `#רשימה(פריט[דברי רש"י],)` lays out two bullets — so the gershayim rule
//     `lists.ts` enforced was not merely inconvenient, it disagreed with the
//     engine;
//   - `#הערה_זרם("a)b")[גוף]` lays out a footnote — so the `)` inside the string
//     really is inert, which `ksav-lang.ts` could not see;
//   - `#הדגשה[סוגר \] בתוך גוף]` prints a literal `]` — so the escape is real;
//   - `#הדגשה[אלף // בית]` **fails to compile**, because `//` runs to end of line
//     in content mode too and eats the closing bracket.
//
// So one context-tracked scanner is strictly better than every matcher it
// replaces: it keeps gershayim safe *and* reads strings correctly, which no
// single-rule scanner could do. The disagreements are not arbitrated, they are
// made unrepresentable.
//
// # The correction, and it is the same bug one level down
//
// The paragraph above was right about `"` and wrong about `(`. This file used to
// open code mode on **every** `(`, which meant the gershayim rule it was written
// to enforce switched itself back off the moment a writer put a parenthesis in
// front of one — and `(רש"י)`, `(שו"ע סי' ב')`, `(ע"ב)` are not an edge case in a
// sefer, they are the register. `#הדגשה[ראה (רש"י) כאן]` lost its body, ate the
// rest of the document as a string literal, reported two `unclosed` problems in a
// document the compiler accepts, and `analyze()` spliced `)]` into it — which
// `compile.ts` then compiled speculatively, so the preview showed a page built
// from text nobody typed.
//
// Typst's rule, checked against the compiler rather than reasoned about:
//
//   - `#הדגשה[ראה (רש"י) כאן]`  lays out `ראה (רש”י) כאן` — a bare `(` in markup
//     is a character, no more meaningful than `ג`;
//   - `#הדגשה[ראה(רש"י) כאן]`  lays out `ראה(רש”י) כאן` **too**, so not even a
//     name running up to a `(` makes a call in content mode. The `#` does;
//   - `#let זוג = ("אלף", "בית")` … `#זוג.at(0)` prints `אלף`, so a `#let`
//     statement really is code and its quotes really are string delimiters.
//
// Hence the two rules `lex()` now applies: `(` and `{` open code when the `#` is
// there or when we are already in code, and `#let`/`#set`/`#show`/… put the rest
// of their line in code mode. `mode.ts` had the first half right and this file
// did not, which is how the app ended up with two context walkers disagreeing
// about the commonest construction in the language. There is one now, here, and
// `mode.ts` reads its frame stack off this scan.
//
// # What it does not do
//
// It does not reprint anything. Every structural edit in the app is still a
// textual splice over ranges — `table.ts` is still the one place that
// pretty-prints, for the reason its own comment gives — so a writer's
// whitespace, comments and argument order survive an edit exactly as before.
// This file only answers *where things are*, which is the half that was
// duplicated.
//
// It is also deliberately pure (text in, spans out), so it tests without a
// browser, a CodeMirror instance or a compiler. Its imports are data and derived
// structures, never machinery: `engine.gen.ts` — a generated table of literals
// with no imports of its own, carrying the Hebrew↔English pairing that the
// *engine's* prelude makes, which is the difference between this file knowing
// what the engine defines and this file having a second opinion about it — and
// `delimits.ts`, which turns the numbers this file records into the
// `Delimiter[]` the bracket lint reads (see its header for why that is late).

import { COMMAND_EN, bothSpellings, withAliases } from "./engine.gen";
import { delimsOf, delimsOfLex, demandDelims, type RecordedBrackets } from "./delimits";
import { LEX_HEADER, readLexWasm, type LexImage } from "./lexwasm";

// ---------------------------------------------------------------- characters

/**
 * Whether a character may begin a Typst name — the one rule every reader of a
 * command name asks (#304).
 *
 * It is a function over character codes rather than a regex class in each
 * caller for a reason: sixteen modules used to spell `[A-Za-z0-9֐-׿_]` for
 * themselves, so a change to what a name is would have had to reach sixteen
 * copies, and the one file that decides what markup is did not own it.
 */
export function isNameStart(c: number): boolean {
  return (
    (c >= 0x41 && c <= 0x5a) || // A-Z
    (c >= 0x61 && c <= 0x7a) || // a-z
    (c >= 0x0590 && c <= 0x05ff) || // Hebrew
    c === 0x5f // _
  );
}

/** Whether a character may continue a Typst name: a start character or a digit. */
export function isNameCh(c: number): boolean {
  return isNameStart(c) || (c >= 0x30 && c <= 0x39);
}

/** One past the end of the name that begins at `at`, or `at` when none does. */
export function nameEnd(text: string, at: number): number {
  if (at >= text.length || !isNameStart(text.charCodeAt(at))) return at;
  let e = at + 1;
  while (e < text.length && isNameCh(text.charCodeAt(e))) e++;
  return e;
}

/** The start of the name that ends at `end`, or `end` when there is none. */
export function nameStartBefore(text: string, end: number): number {
  let i = end;
  while (i > 0 && isNameCh(text.charCodeAt(i - 1))) i--;
  return i < end && isNameStart(text.charCodeAt(i)) ? i : end;
}

/** A command name read off the text: `#name`, or a bare `name` in code. */
export interface CommandName {
  /** Offset of the `#` when there was one, otherwise of the name. */
  from: number;
  /** One past the last character of the name. */
  to: number;
  name: string;
  hash: boolean;
}

/**
 * The command written at `at`: a `#` and a name, or a bare name when `bare`
 * says so (how Typst writes a call inside an argument list). Null otherwise.
 *
 * `notes.ts`, `mode.ts`, `lists.ts`, `headings.ts`, `deferred.ts` and every
 * other reader of a command name ask here, so the rule about what a name is
 * lives in this file and is checked by a sweep (`spans.test.mjs`).
 */
export function commandAt(text: string, at = 0, bare = false): CommandName | null {
  let start = at;
  let hash = false;
  if (text[at] === "#") {
    hash = true;
    start = at + 1;
  } else if (!bare) return null;
  const end = nameEnd(text, start);
  return end > start ? { from: at, to: end, name: text.slice(start, end), hash } : null;
}

// ---------------------------------------------------------------- the model

/**
 * Which of Typst's two worlds a position sits in.
 *
 * The distinction the ten matchers were missing. A document starts in content;
 * `(` and `{` open code, `[` opens content, and the two nest arbitrarily.
 */
export type Ctx = "content" | "code";

/** A range inside a pair of delimiters — the text, not the brackets. */
export interface Group {
  from: number;
  to: number;
}

/**
 * What a call *is*, as far as the surfaces are concerned.
 *
 * This is the second half of the finding. Six alternations of command names
 * disagreed about which names exist — `ממוספרת_עברית` was a list to the ribbon
 * and not to prose mode, `hlevel` was a heading to the demote button and not to
 * the outline — so a role lives on the node and is derived from one table below.
 * `other` is not a failure: most commands are styling and need no role.
 */
export type Role = "heading" | "list" | "item" | "table" | "cell" | "other";

/** How a list numbers itself. */
export type ListKind = "bullets" | "numbered" | "hebrew";

export interface Node {
  /** The `#`, or the first letter of a call written bare inside an argument list. */
  from: number;
  /** One past the end of the whole call, bodies included. */
  to: number;
  name: string;
  /** Written with a leading `#`. Bare calls are how Typst writes them in code. */
  hash: boolean;
  /** Which spelling of the command this is, so a rewrite keeps the document's language. */
  lang: "he" | "en";
  nameFrom: number;
  nameTo: number;
  /** Inside the `(…)`, or null when the call takes no argument list. */
  args: Group | null;
  /**
   * Every trailing `[…]` group, in order.
   *
   * More than one is real and not a curiosity: `#גוף_הערה[א][…]` names a
   * deferred note in the first and carries its prose in the second, and every
   * scanner that captured only one group had to special-case it by hand.
   */
  bodies: Group[];
  /** The context the call itself sits in — content for `#`-calls, code for bare ones. */
  ctx: Ctx;
  /** Nesting depth among calls, 0 for a call inside no other. */
  depth: number;
  parent: Node | null;
  children: Node[];

  role: Role;
  /** `heading`: the outline level it produces. */
  level?: number;
  /**
   * `heading`: the prelude pins this level and a rewrite cannot change it.
   *
   * `#סימן` is `heading(level: 1, …)` with the level written into the
   * definition, so "demote" has no spelling that keeps the command. Saying so
   * is what lets the surfaces grey the control out instead of rewriting a siman
   * into a `#כותרת2` and losing its numbering.
   */
  levelFixed?: boolean;
  /** `heading`: where the words are, which is not always a body. */
  titleGroups?: Group[];
  /** `list`: how it numbers. */
  listKind?: ListKind;
  /** `table`: the declared column count, track list resolved. */
  cols?: number;
  /** `table`: per-column track sizes when it declares them — `("2fr", "1fr")`. */
  widths?: string[] | null;
  /** `table`: the range of the whole `עמודות: …` argument, for a rewrite. */
  colsArg?: Group;
  /**
   * `table`: this table's own cells, and every argument that is not one.
   *
   * Computed once per scan rather than per question, and that is not
   * micro-optimisation — `tableAt` is on the path of every caret move, and
   * splitting the argument list there cost 1.5 ms on a six-hundred-row table.
   * Splitting it here costs it once and the memo hands it back. (It used to be
   * eighteen times worse still: `structure.availableAt` decided which of the
   * eighteen table controls were enabled by *running* all eighteen. It asks
   * them now — see the note at the top of `structure.ts`.)
   */
  cells?: Node[];
  /** `table`: every named argument that is not a cell and not `עמודות`. */
  options?: string[];
  /** `cell`: written as a header cell. */
  header?: boolean;
  /** `cell`: columns spanned; 1 unless written with `מיזוג`. */
  span?: number;
}

export interface Comment {
  from: number;
  to: number;
  /** A `/*` that never terminates: it silently eats the rest of the document. */
  unterminated?: boolean;
}

/**
 * A region with a mode of its own, and the command that opened it.
 *
 * The frame stack `mode.ts` used to walk the document character-by-character to
 * rebuild. Three of them are brackets — `[…]`, `(…)`, `{…}` — and the fourth is
 * a `#let`/`#set`/`#show` statement, which has no closing delimiter and ends at
 * the newline it started on.
 *
 * `close` is `text.length` for a group that never closes, which is not a
 * degenerate case to be tolerated: half of `#רשימה(` is the normal state of a
 * document being written, and the insertion path has to answer *while* it is.
 */
export interface Frame {
  /** The opening delimiter, or the `#` of a statement. */
  open: number;
  /** The closing delimiter, or `text.length` when nothing closes it. */
  close: number;
  /** The mode **inside** this frame. */
  ctx: Ctx;
  /** The command whose argument list or body this is; `""` for a bare group. */
  name: string;
}

export interface Scan {
  /** Every call, in document order — which is outermost-first. */
  nodes: Node[];
  /** The calls that sit inside no other call. */
  roots: Node[];
  comments: Comment[];
  /** Recovery-mode comments, paired with `delims` for bracket analysis. */
  recoveryComments: Comment[];
  delims: Delimiter[];
  /**
   * Raw regions — `` `…` `` and ```` ```…``` ```` — backticks included.
   *
   * Literal text to Typst, and now to this scanner: a command written inside a
   * code sample is not a call. Kept apart from `comments` because a code sample
   * **prints**, so `plainText` must keep it and colouring it as a comment would
   * grey out the one thing the writer put there to be read.
   */
  raws: Comment[];
  /** Code-mode string literals, contents only. Brackets in here are inert. */
  strings: Group[];
  /**
   * Every `[…]` group that closes, contents only, in document order.
   *
   * A superset of the calls' bodies, and the difference matters: `#סימן("א",
   * [דיני תפילה])` puts its words in a content argument that belongs to no
   * nested call at all. This is the honest definition of "the parts of the
   * document that are prose", which is the question the spell checker is really
   * asking and had been answering with a private recursive walker.
   */
  contentGroups: Group[];
  /** By `from`, for a walker that has a position and wants the call starting there. */
  byStart: Map<number, Node>;
  /** Opener index → closer index, for every delimiter that closes. */
  closes: Map<number, number>;
  /**
   * Every mode-bearing region, in document order — which is outermost-first.
   *
   * This is what makes "one scanner" true of *context* and not only of
   * delimiters. `mode.ts` had its own walker for exactly this, the two
   * disagreed about `(`, and the disagreement was the worst bug in the app.
   */
  frames: Frame[];
  /** The text that was scanned, so a consumer can slice without carrying it. */
  text: string;
}

// ------------------------------------------------------------ the name table
//
// One table, read by every surface. The alternations it replaces disagreed six
// ways; the fence for it is `spans.test.mjs` §4, which checks it in **both**
// directions — every name here is a command the engine defines, and every
// `heading()`-producing command in the prelude is one this table classifies as a
// heading, which is the direction that actually rots.
//
// (This paragraph used to name a second fence, `test/names.test.mjs`, for the
// second direction. That file has never existed. The check it described is real
// and is the one above; the citation was a guarantee pointing at nothing, which
// is a worse failure than a missing test because it stops anybody looking.)

// Every table below is keyed by the **Hebrew** name and paired through
// `engine.gen.ts`, which reads the prelude's own `#let` lines. The English half
// used to be typed beside each entry, and it is the same duplication this file
// was written to end, one level up: §1 replaced fourteen scanners of the markup
// with one, and left the *names* the one scanner recognises stated twice.

/** `#כותרתN` / `#hN` — the level is in the name. */
const NAMED_HEADINGS: Record<string, number> = withAliases({
  "כותרת1": 1,
  "כותרת2": 2,
  "כותרת3": 3,
  "כותרת4": 4,
  "כותרת5": 5,
  "כותרת6": 6,
});

/** The generic form, which is the only way past level 6. */
const GENERIC_HEADINGS = new Set(bothSpellings("כותרת"));

/**
 * Headings whose level the prelude fixes.
 *
 * `#סימן(מספר, כותרת)` is `heading(level: 1, [סימן #מספר — #כותרת])`. It really
 * is a heading — it numbers, it folds, and it enters `#תוכן` — so leaving it out
 * of the outline would be wrong, and so would offering to demote it.
 */
const FIXED_HEADINGS: Record<string, number> = withAliases({ "סימן": 1 });

/**
 * Commands that look like headings and are not.
 *
 * `#שער` is `align(center, text(size: 2em, weight: "bold", body))` — big centred
 * words with no `heading()` anywhere in it. It does not number, and it does not
 * appear in a compiled `#תוכן`; the editor's outline listed it at level 1
 * anyway, so the outline pane and the printed table of contents disagreed about
 * what the document's sections were. Verified against the compiler: a document
 * of `#תוכן()`, `#שער[…]` and `#כותרת1[…]` prints exactly one contents entry.
 *
 * Named rather than merely omitted, because "not a heading" is the finding.
 */
export const NOT_HEADINGS = new Set([...bothSpellings("שער"), ...bothSpellings("תת_שער")]);

/** Every command the scanner will call a heading — the fence reads this table
 * rather than re-deriving "produces a heading" from prelude text. */
export const HEADINGS: string[] = [
  ...Object.keys(NAMED_HEADINGS),
  ...GENERIC_HEADINGS,
  ...Object.keys(FIXED_HEADINGS),
];

/**
 * A `(a|b|…)` alternation over names, longest first.
 *
 * Longest first because `תא` is a prefix of nothing but `cell` is a suffix of
 * `headcell`: an alternation that offered `cell` before `headcell` would match
 * the tail of the wrong command. Building these from the tables rather than
 * writing them out is the whole point — the four regexes below used to spell
 * both languages by hand, which is the same list a fourth and fifth time.
 */
const alt = (names: Iterable<string>) =>
  [...names].sort((a, b) => b.length - a.length).join("|");

/** Parameter names, which the prelude translates through `_en` rather than `#let`. */
const PARAM = { level: "רמה|level", cols: "עמודות|columns" };

/** The argument that carries a generic heading's level. */
const LEVEL_ARG = new RegExp(`(?:^|,)\\s*(?:${PARAM.level})\\s*:\\s*(\\d+)`, "u");

const LIST_KINDS: Record<string, ListKind> = withAliases<ListKind>({
  "רשימה": "bullets",
  "ממוספרת": "numbered",
  "ממוספרת_עברית": "hebrew",
});

const ITEM_NAMES = new Set(bothSpellings("פריט"));
const TABLE_NAMES = new Set(bothSpellings("טבלה"));

/** Cell commands, and what each one means. */
const CELL_KINDS: Record<string, { header: boolean; merge: boolean }> = withAliases<{
  header: boolean;
  merge: boolean;
}>({
  "תא": { header: false, merge: false },
  "כותרת_תא": { header: true, merge: false },
  "מיזוג": { header: false, merge: true },
});

/** The declared column count or track list. */
const COLS_ARG = new RegExp(`(?:^|,)\\s*(?:${PARAM.cols})\\s*:\\s*`, "u");
/** An argument that is a cell rather than a setting. */
const CELL_ARG = new RegExp(`^(?:${alt(Object.keys(CELL_KINDS))})\\s*[([]`, "u");
const COLS_ARG_HEAD = new RegExp(`^(?:${PARAM.cols})\\s*:`, "u");

/**
 * The command each concept is written as, in each language.
 *
 * The write side of the same table: `lists.ts` and `headings.ts` rebuild calls
 * and must not turn an English document Hebrew on a ribbon click.
 */
const spelt = (he: string) => ({ he, en: COMMAND_EN[he] ?? he }) as const;

export const SPELLING = {
  list: {
    bullets: spelt("רשימה"),
    numbered: spelt("ממוספרת"),
    hebrew: spelt("ממוספרת_עברית"),
  },
  item: spelt("פריט"),
  table: spelt("טבלה"),
  cell: spelt("תא"),
  headcell: spelt("כותרת_תא"),
  merge: spelt("מיזוג"),
  headingGeneric: spelt("כותרת"),
  // The last three are not commands, so the prelude's `#let` table has nothing
  // to say about them and they stay written out. `עמודות`/`רמה` are *parameter*
  // names, translated by the prelude's `_en` wrapper rather than aliased; and
  // `כותרת`/`h` is a **prefix** — the command is `#כותרת3`, and there is no
  // `#h` to pair with anything.
  cols: { he: "עמודות", en: "columns" },
  headingLevel: { he: "רמה", en: "level" },
  headingNamed: { he: "כותרת", en: "h" },
} as const;

/** Every name the table knows, for the fence that checks it against the engine. */
export const STRUCTURAL_NAMES: string[] = [
  ...Object.keys(NAMED_HEADINGS),
  ...GENERIC_HEADINGS,
  ...Object.keys(FIXED_HEADINGS),
  ...NOT_HEADINGS,
  ...Object.keys(LIST_KINDS),
  ...ITEM_NAMES,
  ...TABLE_NAMES,
  ...Object.keys(CELL_KINDS),
];

/** Ksav writes levels 1–6 as `#כותרתN`, and anything deeper generically. */
export const MAX_NAMED_LEVEL = 6;

/**
 * Nine, matching what the page can now show.
 *
 * Typst itself has no ceiling, and neither does the outline — but past nine the
 * indent ramp runs into the text and one more level of nesting stops being a
 * thing a reader can see. A limit the page can honour beats a promise it cannot.
 */
export const MAX_LEVEL = 9;

/** Which spelling of a command this is. Latin first letter means the English one. */
export function langOf(name: string): "he" | "en" {
  const c = name.charCodeAt(0);
  return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) ? "en" : "he";
}

// -------------------------------------------------------------------- lexing

export interface Head {
  from: number;
  nameFrom: number;
  nameTo: number;
  hash: boolean;
  ctx: Ctx;
}

/** A structural bracket: one that Typst would read as a delimiter. */
export interface Delimiter {
  pos: number;
  ch: "[" | "(" | "{" | "]" | ")" | "}";
  opener: boolean;
  /**
   * The command this opener belongs to, `""` for a bare group and for closers.
   *
   * Carried out of the scan because `brackets.ts` wants it for a lint message —
   * *"#הערה נפתח כאן ואינו נסגר"* reads as an instruction and *"unclosed [ at
   * offset 8412"* does not — and answering it separately is what made
   * `callNameBefore` a fourth context walker that knew nothing about strings,
   * escapes or comments.
   */
  name: string;
  /**
   * Whether this delimiter is structure, or a character in somebody's prose.
   *
   * `[` and `]` are always structure. `(`, `)`, `{` and `}` are structure only
   * in code — after a `#name`, or inside an argument list, an array or a block.
   * **A bare `(` in markup is a parenthesis**, which the scan above has always
   * known (see the frame it opens: the context inside it is the context
   * outside) and reported anyway.
   *
   * The cost of not saying so was a real complaint about the Word import:
   * *"reports missing brackets and then renders correctly"*. It renders because
   * the document is fine. Hebrew typed in visual order — the way a good deal of
   * older Word material was — stores a parenthetical as `)טקסט(`, which reads
   * as a stray closer and an unclosed opener, twice per parenthetical, in a
   * document Typst has no complaint about. And the lint offered to repair it,
   * which would have inserted brackets into the writer's sentences.
   */
  structural: boolean;
}

/**
 * Keywords after which Typst is in code mode for the rest of the statement.
 *
 * `#let זוג = ("אלף", "בית")` is code, so its parentheses are an array and its
 * quotes are string delimiters — verified by compiling it and reading `אלף` off
 * the page. Without this the `(` rule below would read a writer's own command
 * definitions as prose, which is the one construct Ksav explicitly invites them
 * to write (Settings ▸ "Your commands").
 *
 * All lower-case ASCII and at most seven characters, which is what lets the hot
 * loop reject every Hebrew command on its first character without slicing.
 */
const CODE_KEYWORDS = new Set([
  "let", "set", "show", "import", "include", "context",
  "return", "if", "else", "for", "while",
]);

/** Nothing runs up to this bracket. */
const NO_HEAD = { name: "", hash: false } as const;

/**
 * The command whose argument list or body opens at `i`, and whether it was
 * written with the hash.
 *
 * Skips back over complete groups already written, so the second bracket of
 * `#כותרת(רמה: 2)[…]` and of `#גמרא[ברכות][ב.]` still knows whose it is.
 * `openAt` makes that a table lookup rather than a backwards bracket walk, so
 * the whole routine stays bounded by identifier length on the hot path.
 *
 * `base` is the position `openAt` starts at, and the reason this takes a
 * parameter rather than always reading absolute positions: the lexer allocates
 * one table for the whole document and passes 0, while `walkArgs` starts
 * mid-document — sometimes a half-megabyte in, where a table's argument list
 * begins — and sizes its own table to the range it walks.
 *
 * The hash is the half `mode.ts` did not have and needs. In **content** mode a
 * name running up to a `(` is still prose — `#הדגשה[ראה(רש"י) כאן]` lays out as
 * the four words it looks like — so it is the `#`, not the name, that opens an
 * argument list. `#(1, 2)` and `#{ … }` have no name at all and are code.
 */
function headBefore(
  text: string,
  i: number,
  openAt: Int32Array,
  base: number,
): { name: string; hash: boolean } {
  let j = i - 1;
  for (;;) {
    if (j < 0) return NO_HEAD;
    const c = text.charCodeAt(j);
    if (c !== 0x29 /* ) */ && c !== 0x5d /* ] */) break;
    // Stored plus one, so the array's zero fill is the "no opener" answer.
    const at = openAt[j - base];
    if (at === 0) return NO_HEAD;
    j = at - 2;
  }
  if (!isNameCh(text.charCodeAt(j))) {
    return text.charCodeAt(j) === 0x23 /* # */ ? { name: "", hash: true } : NO_HEAD;
  }
  const end = j + 1;
  while (j >= 0 && isNameCh(text.charCodeAt(j))) j--;
  const start = j + 1;
  // `רמה: 2(x)` is a number, not a call. A name has to start like one.
  if (!isNameStart(text.charCodeAt(start))) return NO_HEAD;
  return { name: text.slice(start, end), hash: j >= 0 && text.charCodeAt(j) === 0x23 };
}

/**
 * Lex again from a safe newline, and stop as soon as the old lex can take over.
 *
 * Why a newline at rest is a seam, rule by rule: a comment, a raw block and a
 * string are skipped whole, so a newline the loop *visits* is inside none of
 * them; a `//` comment ends at the newline; a statement ends at it; nothing is
 * open, so no group spans it; and every look *back* — `headBefore`'s hop over
 * written groups and its name, the `:` before `//`, the name before a bare call
 * — stops at a newline, because a newline is neither a name character nor a
 * closer. So what the lexer produces after such a newline is a function of the
 * text after it alone, and what it produced before is a function of the text
 * before it alone.
 */
interface Resume {
  /** The first position to lex: one past a safe newline of the old lex, or 0. */
  start: number;
  /** The first position, in the new text, past the edit. */
  stopFrom: number;
  /** The old lex's safe newlines, in old positions. */
  oldSafe: number[];
  /** New length minus old length. */
  delta: number;
}

interface LexOpts {
  /**
   * Pop on any closer, matching or not.
   *
   * The one place `lex()` and `delimiters()` genuinely differed, and they
   * differed silently: on `#f(] "רש"י ) עוד` the two produced different context
   * states over the same sixteen characters, breaking the invariant this file
   * quotes `brackets.ts` for — *"the two scanners must agree or the lint would
   * contradict the renderer"*. It is a parameter now, so the divergence has to
   * be asked for.
   *
   * `false` describes a document; `true` keeps the rest of an **unbalanced** one
   * being read in a plausible context instead of the one an unclosed group left
   * behind, which is the only honest thing available to a lint.
   */
  recover: boolean;
}
//
// There was a second option here, `delims: boolean`, meaning "push a `Delimiter`
// object per bracket". #182 found what that cost — 30,780 allocations per
// keystroke, for an array only the pause paths read — and the recording is now
// one packed number per closer, which is cheap enough that "record it" is not a
// choice worth offering: a lex without `closers` would be a lex that some other
// reader's cache entry could not answer from.

/**
 * One left-to-right pass: comments, strings, matched delimiters, the mode of
 * every region, and the positions where a call begins.
 *
 * Everything downstream is assembly over what this produces, so there is exactly
 * one place in the app that decides what a `"` means — and, since the correction
 * at the top of this file, exactly one that decides what a `(` means.
 */
function lexCore(
  text: string,
  opts: LexOpts,
  resume?: Resume,
): {
  comments: Comment[];
  raws: Comment[];
  strings: Group[];
  contentGroups: Group[];
  /** Opener index → closer index, for every delimiter that closes. */
  closes: Map<number, number>;
  heads: Head[];
  frames: Frame[];
  /**
   * Every closer, packed as `position * 2 + (structural ? 1 : 0)`, ascending.
   *
   * Numbers in an array rather than 15,390 objects: this is the half of the
   * delimiter list that `frames` cannot give for free, recorded so that
   * `delimsOf` can rebuild the whole list the moment somebody asks. See #182.
   */
  closers: number[];
  /**
   * Every newline after which nothing is open — no group, no statement — in
   * ascending order. Nothing the lexer reads crosses one (see `Resume`), so
   * these are where an edited document can be lexed again from, and where the
   * old lex can be taken up again after the edit.
   */
  safe: number[];
  /** With `resume`: the safe newline the pass stopped at, or −1 if it ran to the end. */
  stoppedAt: number;
  needsRecovery: boolean;
} {
  LEX_PASSES++;
  const comments: Comment[] = [];
  /** Raw regions — literal text, and not commands. See the backtick branch. */
  const raws: Comment[] = [];
  const strings: Group[] = [];
  const contentGroups: Group[] = [];
  const closes = new Map<number, number>();
  // `closer position → opener position + 1`, and 0 for "nothing opens here".
  //
  // This was a `Map`. It is read by `headBefore` on every opener and written on
  // every matched closer, so it was a second 15,390-entry hash table built per
  // lex purely to answer a backwards hop over the group just written — and at
  // 1,000 pages that was **5.9% of the whole scan**, most of it the table
  // growing. A dense array is the right shape for it: the keys are positions in
  // a range that is known up front, the writes arrive in document order so the
  // pages are touched forwards, and a fresh `Int32Array` is zero-filled by the
  // allocator rather than by a loop. The `+1` is what lets that zero fill mean
  // "no opener" without a pass to write −1 everywhere.
  //
  // It does not outlive the lex, so it costs 4 bytes a character transiently and
  // nothing in the cache. The `closes` map beside it stays a `Map`: it is part of
  // `Scan`, consumers ask it `.get`/`.has`, and a typed array is *slower* there
  // — measured at 2.7 ms to rebuild a 2.5 MB one from the map's 15,390 entries
  // against 1.1 ms for the 30,000 lookups the assembly then makes.
  // A resumed pass starts at `base` and never looks back past it, so its table
  // is sized from there and indexed relative to it.
  const base = resume ? resume.start : 0;
  const openOf = new Int32Array(text.length + 1 - base);
  const heads: Head[] = [];
  const frames: Frame[] = [];
  const closers: number[] = [];
  const safe: number[] = [];
  let stoppedAt = -1;
  // Where the old lex's safe points are read from while looking for one to stop at.
  let oldAt = 0;
  const stack: { pos: number; code: number; ctx: Ctx; frame: Frame; structural: boolean }[] = [];
  let ctx: Ctx = "content";
  let needsRecovery = false;
  // An open `#let`/`#set`/`#show` statement: code mode until the first newline
  // at the bracket depth it started on, so a definition whose value spans a
  // `{…}` or a `(…)` still ends where the statement does.
  //
  // The frame is carried along so it can be *closed*. It used to be pushed with
  // `close: n` and left there, and the running `ctx` was restored at the newline
  // while the frame it belonged to still claimed the rest of the document. That
  // is not an internal detail: `frames` is what `ctxAt`, `framesAt`, `modeAt`,
  // `legalAt` and `insertionAt` read, so in any document with a `#set` or a
  // `#let` in it — which is any document that configures anything — every
  // surface downstream of the scan believed the prose after that line was code
  // mode. Found by `engine/tests/scan_oracle.rs` on its first sweep, in
  // `#let ר = [רבי]` followed by an ordinary Hebrew sentence.
  let codeLine: { depth: number; restore: Ctx; frame: Frame } | null = null;

  const n = text.length;
  for (let i = base; i < n; i++) {
    const c = text.charCodeAt(i);

    if (c === 0x0a /* \n */) {
      if (codeLine && stack.length === codeLine.depth) {
        ctx = codeLine.restore;
        codeLine.frame.close = i;
        codeLine = null;
      }
      if (stack.length === 0 && codeLine === null) {
        safe.push(i);
        // Past the edit, at a newline the old lex was also at rest on: from
        // here on the old lex *is* this one, moved by the edit's length.
        if (resume && i >= resume.stopFrom) {
          const was = i - resume.delta;
          const old = resume.oldSafe;
          while (oldAt < old.length && old[oldAt] < was) oldAt++;
          if (old[oldAt] === was) {
            stoppedAt = i;
            break;
          }
        }
      }
      continue;
    }

    // ---- comments, in both contexts ----
    // Verified: `#הדגשה[אלף // בית]` does not compile, because the `//` eats the
    // closing bracket. A scanner that treated `//` as prose inside a body would
    // report that document as balanced and the compiler would not.
    if (c === 0x2f /* / */) {
      const next = text.charCodeAt(i + 1);
      if (next === 0x2f /* / */ && text.charCodeAt(i - 1) !== 0x3a /* : */) {
        const nl = text.indexOf("\n", i);
        const to = nl < 0 ? n : nl;
        comments.push({ from: i, to });
        i = to - 1;
        continue;
      }
      if (next === 0x2a /* * */) {
        const end = text.indexOf("*/", i + 2);
        if (end < 0) {
          comments.push({ from: i, to: n, unterminated: true });
          break;
        }
        comments.push({ from: i, to: end + 2 });
        i = end + 1;
        continue;
      }
    }

    // ---- raw, where nothing is a command ----
    //
    // A run of backticks opens a raw block and the next run of the same length
    // closes it, and everything between is *literal text* — that is Typst's
    // rule, and this scanner did not have it. So `` `#הדגשה[x]` `` was read as
    // a call: coloured as one, folded as one, offered completions as one,
    // counted by the notes pane when the sample happened to contain `#הערה`,
    // and converted by the Markdown and Org exporters into emphasis a reader
    // never asked for. Every one of those is a document that shows its own
    // documentation wrong.
    //
    // Skipped the way a comment is skipped — by moving `i` past it — so no
    // head, delimiter or group inside it exists to be filtered out later. The
    // region is recorded separately rather than added to `comments`, because a
    // code sample **prints**: `plainText` must keep it, and colouring it as a
    // comment would grey out the one thing the writer put there to be read.
    //
    // In both contexts: a raw block is an expression too, so
    // `#לטך(```latex …```)` holds one in code, and a `)` or `"` inside it is
    // as inert there as a `]` is in content.
    if (c === 0x60 /* ` */) {
      let run = 1;
      while (text.charCodeAt(i + run) === 0x60) run++;
      const fence = "`".repeat(run);
      // The closer is a run of *exactly* this length: in ```` ```…``` ```` a
      // stray double backtick inside is not the end.
      let end = -1;
      for (let at = text.indexOf(fence, i + run); at >= 0; at = text.indexOf(fence, at + 1)) {
        if (text.charCodeAt(at + run) === 0x60) continue;
        end = at + run;
        break;
      }
      if (end < 0) {
        // Unterminated, and it runs to the end of the document — which is what
        // Typst does with it too, so the editor and the compiler agree about
        // where the writer's mistake begins.
        raws.push({ from: i, to: n, unterminated: true });
        break;
      }
      raws.push({ from: i, to: end });
      i = end - 1;
      continue;
    }

    if (ctx === "content") {
      // A backslash escapes the character after it, so `\]` is a literal `]` and
      // not a closer. `headings.ts` and `lists.ts` knew this; the other eight did
      // not, which is why the same document had two different shapes.
      if (c === 0x5c /* \ */) {
        i++;
        continue;
      }
      // `"` is an ordinary character here. This is the gershayim rule, and it is
      // Typst's rule rather than a concession: רש"י, שו"ע, ע"ב.
    } else {
      // ---- code: `"` opens a string, in which nothing else counts ----
      if (c === 0x22 /* " */) {
        let j = i + 1;
        while (j < n) {
          const s = text.charCodeAt(j);
          if (s === 0x5c) j += 2;
          else if (s === 0x22) break;
          else j++;
        }
        strings.push({ from: i + 1, to: Math.min(j, n) });
        i = Math.min(j, n);
        continue;
      }
    }

    // ---- delimiters ----
    if (c === 0x5b /* [ */ || c === 0x28 /* ( */ || c === 0x7b /* { */) {
      const head = headBefore(text, i, openOf, base);
      // `[` is always content. `(` and `{` open code when the `#` is there, or
      // when we are already in code and they are an array, a block or a nested
      // argument list. **A bare `(` in markup is a character** — see the
      // correction at the top of this file, and the three compiled documents
      // that settle it.
      const inner: Ctx =
        c === 0x5b ? "content" : ctx === "code" || head.hash ? "code" : ctx;
      const frame: Frame = { open: i, close: n, ctx: inner, name: head.name };
      frames.push(frame);
      // `[` is structure wherever it appears; the other two only in code.
      const structural = c === 0x5b || inner === "code";
      stack.push({ pos: i, code: c, ctx, frame, structural });
      ctx = inner;
      continue;
    }
    if (c === 0x5d /* ] */ || c === 0x29 /* ) */ || c === 0x7d /* } */) {
      const want = c === 0x5d ? 0x5b : c === 0x29 ? 0x28 : 0x7b;
      // **A bare `(` or `{` in prose is a character, and the matching stack has
      // to agree.** It was pushed non-structural and still sat on top, so a `]`
      // met a `(` it could not match and the `[` around it never closed (#405,
      // #436): `#ממוספרת(פריט[א (ב],)` swallowed the rest of the call. A closer
      // skips the non-structural frames it cannot match — a `)` still closes a
      // prose `(`, so `(ג)` inside a body is unchanged.
      let skipped = false;
      while (
        stack.length &&
        !stack[stack.length - 1].structural &&
        stack[stack.length - 1].code !== want
      ) {
        // The frame it was ends at the closer that dropped it, or its interval
        // would cross its parent's and `frameParents` would refuse the list
        // (framecost: "the lexer's frames were taken not to nest").
        stack[stack.length - 1].frame.close = i;
        stack.pop();
        skipped = true;
      }
      // Skipping frames is the loose reading, kept for the document description
      // and for the recovery pass. A pass that had to skip is still "not a
      // balanced document", which is what stops the incremental rescan splicing
      // across a stretch it cannot describe — the resumed lex starts at a safe
      // newline with content mode and an empty stack, and that is not this text.
      if (skipped) needsRecovery = true;
      const top = stack[stack.length - 1];
      // A closer is structure if the opener it answers was. With nothing open to
      // answer, the context it stands in decides: a `)` in code is a mistake, and
      // a `)` in a sentence is punctuation.
      const structural =
        c === 0x5d || (top && top.code === want ? top.structural : ctx === "code");
      closers.push(i * 2 + (structural ? 1 : 0));
      if (top && top.code === want) {
        closes.set(top.pos, i);
        openOf[i - base] = top.pos + 1;
        top.frame.close = i;
        if (want === 0x5b) contentGroups.push({ from: top.pos + 1, to: i });
        stack.pop();
        ctx = top.ctx;
      } else {
        // A `)` or `}` in prose is a character, not a closer of the `[` around
        // it: a stray one in a note's body leaves the body open (#405).
        const strayProse = c !== 0x5d && ctx === "content" && !!top && top.structural;
        // Recovery changes the state only when there is a frame to unwind or
        // code mode to leave. A stray closer in top-level prose needs no re-lex;
        // one that met an open frame still does — it is not a balanced document.
        // A stray one in prose changes nothing in either reading, so it asks for
        // no second pass (which every keystroke in such a document would pay).
        if (top ? !strayProse : ctx !== "content") needsRecovery = true;
        // Whatever the closer was, unwind one level. On a balanced document this
        // is exactly the branch above; on an unbalanced one it is what keeps the
        // lint reading the rest of the text the way the renderer will.
        if (opts.recover && !strayProse && top) {
          top.frame.close = i;
          stack.pop();
          ctx = top.ctx;
        } else if (opts.recover && !top) {
          ctx = "content";
        }
      }
      // Without `recover`, a closer with nothing open or of the wrong kind is
      // left alone: this scan describes a document, and `brackets.ts` is the one
      // that judges it.
      // `#הדגשה[#let x = 1]` — the group the statement was written inside
      // closed before its newline arrived, so the statement ends here, and its
      // frame has to end here too.
      if (codeLine && stack.length < codeLine.depth) {
        codeLine.frame.close = i;
        codeLine = null;
      }
      continue;
    }

    // ---- call heads ----
    if (c === 0x23 /* # */) {
      const s = i + 1;
      if (s < n && isNameStart(text.charCodeAt(s))) {
        let e = s + 1;
        while (e < n && isNameCh(text.charCodeAt(e))) e++;
        heads.push({ from: i, nameFrom: s, nameTo: e, hash: true, ctx });
        // A keyword puts the rest of the line in code mode. The two cheap tests
        // in front of the slice reject every Hebrew command — and every command
        // longer than `include` — without allocating.
        const k = text.charCodeAt(s);
        if (
          !codeLine &&
          ctx === "content" &&
          e - s <= 7 &&
          k >= 0x61 /* a */ &&
          k <= 0x7a /* z */ &&
          CODE_KEYWORDS.has(text.slice(s, e))
        ) {
          const frame: Frame = { open: i, close: n, ctx: "code", name: "" };
          codeLine = { depth: stack.length, restore: ctx, frame };
          ctx = "code";
          frames.push(frame);
        }
        i = e - 1;
        continue;
      }
      continue;
    }
    if (ctx === "code" && isNameStart(c)) {
      // A bare call — how Typst writes one inside an argument list, and the
      // reason `#רשימה(פריט[…])` has no hash on the item. Four modules had a
      // private regex for this and `spell.ts` had a recursive walker.
      if (i > 0 && isNameCh(text.charCodeAt(i - 1))) continue;
      let e = i;
      while (e < n && isNameCh(text.charCodeAt(e))) e++;
      let j = e;
      while (j < n && (text.charCodeAt(j) === 0x20 || text.charCodeAt(j) === 0x09)) j++;
      const after = text.charCodeAt(j);
      // Only a name that is actually *called*. `עמודות: 2` is a setting, not a
      // call, and counting it as one is how a scanner ends up with a node per
      // argument name.
      if (after === 0x28 /* ( */ || after === 0x5b /* [ */) {
        heads.push({ from: i, nameFrom: i, nameTo: e, hash: false, ctx });
      }
      i = e - 1;
      continue;
    }
  }

  // A statement that runs to the end of the text closes there; `close` is
  // already `n` for every frame that never closed, so nothing to do.

  // Pushed as each group closes, so the list arrives innermost-first; document
  // order is what every consumer wants, and it is what makes "blank the head,
  // then expose the content inside it" come out right by iteration alone.
  contentGroups.sort((a, b) => a.from - b.from);
  // `frames` is already in document order: a frame is pushed at its opener, and
  // openers arrive left to right. Nested frames therefore run outermost-first,
  // which is the order `framesAt` hands back.
  return { comments, raws, strings, contentGroups, closes, heads, frames, closers, safe, stoppedAt, needsRecovery };
}

type Lex = ReturnType<typeof lexCore>;
const LEX_CACHE: { text: string; strict: Lex; recovery?: Lex }[] = [];
let LEX_PASSES = 0;

function lexical(text: string): (typeof LEX_CACHE)[number] {
  const at = LEX_CACHE.findIndex((entry) => entry.text === text);
  if (at >= 0) {
    const hit = LEX_CACHE.splice(at, 1)[0];
    LEX_CACHE.push(hit);
    return hit;
  }
  return remember({ text, strict: lexCore(text, { recover: false }) });
}

function remember(entry: (typeof LEX_CACHE)[number]): (typeof LEX_CACHE)[number] {
  LEX_CACHE.push(entry);
  if (LEX_CACHE.length > CACHE_SIZE) LEX_CACHE.shift();
  return entry;
}

/** Actual full lexer passes, including the exceptional recovery pass. */
export function lexPassCount(): number { return LEX_PASSES; }

/** Version-one service facts. All offsets are JavaScript UTF-16 positions. */
export interface ScanWire extends Delimiters {
  version: 1;
  text_length: number;
  strictComments: Comment[];
  raws: Comment[];
  strings: Group[];
  contentGroups: Group[];
  closes: [number, number][];
  heads: Head[];
  frames: Frame[];
}

/** TS lexical projection used by the cross-language parity fixture. */
export function scanWire(text: string): ScanWire {
  const { strict } = lexical(text);
  return {
    version: 1, text_length: text.length, ...delimiters(text),
    strictComments: strict.comments, raws: strict.raws, strings: strict.strings,
    contentGroups: strict.contentGroups, closes: [...strict.closes],
    heads: strict.heads, frames: strict.frames,
  };
}

/** The wire facts each scan was assembled from, when the engine supplied them. */
const WIRE_OF = new WeakMap<Scan, ScanWire>();

/** Scans the wasm lexer built: their wire projection is derived on first ask. */
const WASM_SCAN = new WeakSet<Scan>();

/** A scan's wire facts: the stored ones, or a wasm scan's built on first ask. */
function wireOf(scan: Scan): ScanWire | undefined {
  const held = WIRE_OF.get(scan);
  if (held !== undefined) return held;
  if (!WASM_SCAN.has(scan)) return undefined;
  const built = lazyWire(scan);
  WIRE_OF.set(scan, built);
  return built;
}

/** Validate a wire projection without re-lexing it, then use normal assembly. */
export function hydrateScan(text: string, value: unknown): Scan {
  const bad = (): never => { throw new Error("scan returned invalid lexical facts"); };
  if (!value || typeof value !== "object") return bad();
  const v = value as ScanWire;
  if (v.version !== 1 || v.text_length !== text.length) return bad();
  const offset = (n: number, end = text.length) => Number.isInteger(n) && n >= 0 && n <= end;
  const context = (ctx: Ctx) => ctx === "code" || ctx === "content";
  const ranges = (items: Group[], comment = false) => {
    if (!Array.isArray(items)) return bad();
    let previous = -1;
    for (const g of items) {
      if (!g || !offset(g.from) || !offset(g.to) || g.to < g.from || g.from < previous ||
          (comment && (g as Comment).unterminated !== undefined &&
            typeof (g as Comment).unterminated !== "boolean")) return bad();
      previous = g.from;
    }
  };
  ranges(v.comments, true);
  ranges(v.strictComments, true);
  ranges(v.raws, true);
  ranges(v.strings);
  ranges(v.contentGroups);
  if (!Array.isArray(v.delims) || !Array.isArray(v.closes) ||
      !Array.isArray(v.heads) || !Array.isArray(v.frames)) return bad();
  let previous = -1;
  for (const d of v.delims) {
    if (!d || !offset(d.pos, text.length - 1) || d.pos <= previous ||
        !"[({])}".includes(d.ch) || d.ch.length !== 1 || text[d.pos] !== d.ch ||
        typeof d.opener !== "boolean" || d.opener !== "[({".includes(d.ch) ||
        typeof d.structural !== "boolean" || typeof d.name !== "string" ||
        (!d.opener && d.name !== "")) return bad();
    previous = d.pos;
  }
  const closes = new Map<number, number>();
  const closePositions = new Set<number>();
  const closeFor = ["]", ")", "}"];
  for (const pair of v.closes) {
    if (!Array.isArray(pair) || pair.length !== 2) return bad();
    const [open, close] = pair;
    if (!offset(open, text.length - 1) || !offset(close, text.length - 1) || open >= close ||
        closes.has(open) || closePositions.has(close) ||
        !"[({".includes(text[open]) || closeFor["[({".indexOf(text[open])] !== text[close]) return bad();
    closes.set(open, close);
    closePositions.add(close);
  }
  previous = -1;
  for (const h of v.heads) {
    if (!h || !offset(h.from) || !offset(h.nameFrom) || !offset(h.nameTo) ||
        h.from <= previous || h.nameTo <= h.nameFrom || typeof h.hash !== "boolean" ||
        h.nameFrom !== h.from + (h.hash ? 1 : 0) || (h.hash && text[h.from] !== "#") ||
        !context(h.ctx) || !isNameStart(text.charCodeAt(h.nameFrom))) return bad();
    for (let i = h.nameFrom; i < h.nameTo; i++) if (!isNameCh(text.charCodeAt(i))) return bad();
    previous = h.from;
  }
  previous = -1;
  for (const f of v.frames) {
    if (!f || !offset(f.open, text.length - 1) || !offset(f.close) || f.open <= previous ||
        f.close <= f.open || !context(f.ctx) || typeof f.name !== "string" ||
        !"[({#".includes(text[f.open])) return bad();
    previous = f.open;
  }
  for (const g of v.contentGroups) {
    if (text[g.from - 1] !== "[" || closes.get(g.from - 1) !== g.to) return bad();
  }
  const scan = assembleScan(text, { comments: v.strictComments, raws: v.raws,
    strings: v.strings, contentGroups: v.contentGroups, closes, heads: v.heads, frames: v.frames }, v.comments, true, v.delims);
  WIRE_OF.set(scan, copyWire(text, v));
  return scan;
}

/** A wire answer's facts as owned copies, so a splice never mutates the one it was given. */
function copyWire(text: string, v: ScanWire): ScanWire {
  return {
    version: 1,
    text_length: text.length,
    delims: v.delims.map((d) => ({ ...d })),
    comments: v.comments.map((c) => ({ ...c })),
    strictComments: v.strictComments.map((c) => ({ ...c })),
    raws: v.raws.map((c) => ({ ...c })),
    strings: v.strings.map((g) => ({ from: g.from, to: g.to })),
    contentGroups: v.contentGroups.map((g) => ({ from: g.from, to: g.to })),
    closes: v.closes.map(([a, b]) => [a, b] as [number, number]),
    heads: v.heads.map((h) => ({ ...h })),
    frames: v.frames.map((f) => ({ ...f })),
  };
}

// ------------------------------------------------- the stateful scan (#238)
//
// The engine keeps the open document and answers each edit with the facts of
// the window it rescanned -- or, when the window could not be shown safe, the
// whole document's facts (`scandoc.rs`). These are the client's half: the
// splice over the cached wire facts, and the same splice applied to a plain
// prose keystroke before the engine's answer lands, so a synchronous reader
// never re-lexes the document on the typing path.

/** One request to the stateful `scan` service (#238). */
export interface ScanDocRequest {
  doc: string;
  /** The whole text: opens the document, or starts it over. */
  text?: string;
  /** One change, in the UTF-16 offsets CodeMirror gives. */
  edit?: { from: number; to: number; insert: string };
  /** Forget the document. */
  close?: boolean;
}

/** A whole-document answer: the service's opening answer, or its fallback. */
export type ScanWhole = ScanWire & { changed?: false };

/** An edit's answer when the engine rescanned a window and the client splices. */
export interface ScanChanged {
  changed: true;
  version: 1;
  text_length: number;
  /** Start of the changed stretch, in the old text's UTF-16 offsets. */
  head: number;
  /** One past its end, in the old text. */
  tail: number;
  /** The UTF-16 length change: what old facts from `tail` on move by. */
  shift: number;
  /** The window's own scan, offsets relative to the window. */
  window: ScanWire;
}

export type ScanDocAnswer = ScanWhole | ScanChanged;

/** Old items keyed below `head`, then the window's, then old items from `tail` on, moved. */
function spliceList<T>(old: readonly T[], win: readonly T[], key: (t: T) => number, head: number, tail: number, at: (t: T, by: number) => T, shift: number): T[] {
  const out: T[] = [];
  for (const x of old) if (key(x) < head) out.push(x);
  for (const x of win) out.push(at(x, head));
  for (const x of old) if (key(x) >= tail) out.push(at(x, shift));
  return out;
}

function spliceWire(old: ScanWire, win: ScanWire, head: number, tail: number, shift: number, textLength: number): ScanWire {
  const oldLen = old.text_length;
  const frames: Frame[] = [];
  for (const f of old.frames) {
    if (f.open < head) frames.push(f.close === oldLen && oldLen !== textLength ? { ...f, close: textLength } : f);
  }
  for (const f of win.frames) frames.push({ ...f, open: f.open + head, close: f.close + head });
  for (const f of old.frames) {
    if (f.open >= tail) frames.push({ ...f, open: f.open + shift, close: f.close + shift });
  }
  const closes: [number, number][] = [];
  for (const [a, b] of old.closes) if (a < head) closes.push([a, b]);
  for (const [a, b] of win.closes) closes.push([a + head, b + head]);
  for (const [a, b] of old.closes) if (a >= tail) closes.push([a + shift, b + shift]);
  const delims = spliceList(old.delims, win.delims, (d) => d.pos, head, tail, (d, by) => ({ ...d, pos: d.pos + by }), shift);
  const heads = spliceList(old.heads, win.heads, (h) => h.from, head, tail, (h, by) => ({ ...h, from: h.from + by, nameFrom: h.nameFrom + by, nameTo: h.nameTo + by }), shift);
  const range = <T extends { from: number; to: number }>(a: readonly T[], b: readonly T[]): T[] =>
    spliceList(a, b, (r) => r.from, head, tail, (r, by) => ({ ...r, from: r.from + by, to: r.to + by }), shift);
  return {
    version: 1,
    text_length: textLength,
    delims,
    comments: range(old.comments, win.comments),
    strictComments: range(old.strictComments, win.strictComments),
    raws: range(old.raws, win.raws),
    strings: range(old.strings, win.strings),
    contentGroups: range(old.contentGroups, win.contentGroups),
    closes,
    heads,
    frames,
  };
}

/**
 * The scan the engine last answered for the open document — one slot, not
 * subject to the four-entry snippet cache: a title or a note's words scanned
 * between two keystrokes must not evict the document and send the next
 * synchronous `scan(doc)` back to a whole-document lex.
 */
let INSTALLED: Scan | null = null;

/** Remember an engine answer for a text, so `scan(text)` finds it without lexing. */
function rememberScan(scan: Scan): void {
  INSTALLED = scan;
  CACHE.push(scan);
  if (CACHE.length > CACHE_SIZE) CACHE.shift();
  if (scan.text.length >= INCREMENTAL_FROM) RESUME = scan;
}

/** Install a whole wire answer as the scan of `text`, and remember it. */
export function installScan(text: string, wire: ScanWire, remember = true): Scan {
  const scan = hydrateScan(text, wire);
  if (remember) rememberScan(scan);
  return scan;
}

/** The scan already held for `text`, or null. Never lexes. */
export function cachedScan(text: string): Scan | null {
  if (INSTALLED?.text === text) return INSTALLED;
  for (const s of CACHE) if (s.text === text) return s;
  return null;
}

/**
 * Apply one changed-window answer to the previous scan of the document,
 * splicing the facts and reusing the nodes outside the window: the client's
 * half of the stateful `scan` service. Null when the previous scan did not
 * come from the engine (no wire facts to splice) or the answer does not fit
 * the new text.
 */
export function applyScanEdit(old: Scan, answer: ScanChanged, newText: string, remember = true): Scan | null {
  const fresh = spliceScan(old, answer, newText);
  if (fresh && remember) rememberScan(fresh);
  return fresh;
}

function spliceScan(old: Scan, answer: ScanChanged, newText: string): Scan | null {
  const oldWire = wireOf(old);
  if (!oldWire || answer.version !== 1 || answer.text_length !== newText.length) return null;
  const { head, tail, shift } = answer;
  const win = answer.window;
  if (!win || win.version !== 1 || win.text_length !== tail - head + shift) return null;
  if (!(head >= 0 && head <= tail && tail <= oldWire.text_length)) return null;
  if (oldWire.text_length + shift !== newText.length) return null;
  const newWire = spliceWire(oldWire, win, head, tail, shift, newText.length);
  const closes = new Map<number, number>();
  for (const [o, c] of newWire.closes) closes.set(o, c);

  // Nodes: none crosses a window boundary the engine called safe, so the three
  // runs are three forests and the window's heads are the only new nodes.
  const nodes: Node[] = old.nodes.slice(0, lowerBound(old.nodes, head, (n) => n.from));
  const roots: Node[] = old.roots.slice(0, lowerBound(old.roots, head, (n) => n.from));
  const mid = win.heads.map((h) => buildNode(newText, h.from + head, h.nameFrom + head, h.nameTo + head, h.hash, h.ctx, closes));
  contain(mid, roots);
  tableParts(newText, mid);
  for (const n of mid) nodes.push(n);
  const from = lowerBound(old.nodes, tail, (n) => n.from);
  if (shift === 0) {
    for (let i = from; i < old.nodes.length; i++) nodes.push(old.nodes[i]);
    for (let i = lowerBound(old.roots, tail, (n) => n.from); i < old.roots.length; i++) roots.push(old.roots[i]);
  } else {
    const moved: Node[] = [];
    for (let i = from; i < old.nodes.length; i++) moved.push(moveNode(old.nodes[i], shift));
    contain(moved, roots);
    for (const n of moved) {
      if (n.cells) n.cells = n.children.filter((c) => c.role === "cell");
      nodes.push(n);
    }
  }
  const fresh: Scan = {
    nodes,
    roots,
    comments: newWire.strictComments,
    recoveryComments: newWire.comments,
    delims: newWire.delims,
    raws: newWire.raws,
    strings: newWire.strings,
    contentGroups: newWire.contentGroups,
    byStart: new Map(),
    closes,
    frames: newWire.frames,
    text: newText,
  };
  demandByStart(fresh);
  WIRE_OF.set(fresh, newWire);
  let mark = MARK_OF.get(old);
  if (!mark) MARK_OF.set(old, (mark = {}));
  EDIT_OF.set(fresh, { was: mark, head, tail: Math.min(tail, oldWire.text_length), delta: shift });
  return fresh;
}

/** One change, in the coordinates of the text before it. */
export interface ScanChange {
  from: number;
  to: number;
  insert: string;
}

const PROSE_INSERT = /^[\p{L}\p{M}\p{N}\s.,;:!?'‘’“”„–—ֽ׳״%-]*$/u;
const WORD_CHAR = /[\p{L}\p{M}\p{N}_-]/u;
const MARKUP_CHAR = /[#`\\\/"'()\[\]{}:*_@<>=~$|]/;

/** Whether a fact of `wire`, or a call, touches the stretch an edit changes. */
function editTouchesMarkup(wire: ScanWire, nodes: readonly Node[], a: number, b: number): boolean {
  const touches = (s: number, e: number): boolean => (a === b ? s < a && e > a : s < b && e > a);
  for (const r of wire.comments) if (touches(r.from, r.to)) return true;
  for (const r of wire.strictComments) if (touches(r.from, r.to)) return true;
  for (const r of wire.raws) if (touches(r.from, r.to)) return true;
  for (const r of wire.strings) if (touches(r.from, r.to)) return true;
  for (const r of wire.contentGroups) if (touches(r.from, r.to)) return true;
  for (const f of wire.frames) if (touches(f.open, f.close)) return true;
  for (const [o, c] of wire.closes) if (touches(o, c)) return true;
  for (const h of wire.heads) if (touches(h.from, h.nameTo)) return true;
  for (const n of nodes) if (touches(n.from, n.to)) return true;
  // Only a replacement or deletion looks inside the delimiter list, which the
  // wasm scan keeps lazy until somebody asks for it.
  if (a !== b) for (const d of wire.delims) if (d.pos > a && d.pos < b) return true;
  return false;
}

/**
 * Carry the held scan across plain prose edits before the engine's answer
 * lands -- the keystroke between answers, as `notes.ts::carryIndex` does for
 * the note index. True when the shifted scan was installed for `after`.
 *
 * Only an edit whose text and neighbours are prose, and which no fact of the
 * scan touches, is carried: a `#`, a bracket, a fence, a comment or an edit
 * inside a group is left for the engine's answer.
 */
export function carryScan(before: string, edits: readonly ScanChange[], after: string): boolean {
  let current = before;
  let scan = cachedScan(before);
  if (!scan) return false;
  for (let i = 0; i < edits.length; i++) {
    const { from: a, to: b, insert } = edits[i];
    if (a > b || b > current.length) return false;
    if (!PROSE_INSERT.test(insert) || !PROSE_INSERT.test(current.slice(a, b))) return false;
    if (MARKUP_CHAR.test((current[a - 1] ?? "") + (current[b] ?? ""))) return false;
    let lo = a;
    while (lo > 0 && WORD_CHAR.test(current[lo - 1] ?? "")) lo--;
    let hi = b;
    while (hi < current.length && WORD_CHAR.test(current[hi] ?? "")) hi++;
    if (current[lo - 1] === "#" || "[(.".includes(current[hi] ?? " ")) return false;
    const wire = wireOf(scan);
    if (!wire || editTouchesMarkup(wire, scan.nodes, a, b)) return false;
    const next = i === edits.length - 1 ? after : current.slice(0, a) + insert + current.slice(b);
    if (i === edits.length - 1 && next.length !== current.length - (b - a) + insert.length) return false;
    const delta = insert.length - (b - a);
    const empty: ScanWire = {
      version: 1,
      text_length: insert.length,
      delims: [],
      comments: [],
      strictComments: [],
      raws: [],
      strings: [],
      contentGroups: [],
      closes: [],
      heads: [],
      frames: [],
    };
    const answer: ScanChanged = { changed: true, version: 1, text_length: next.length, head: a, tail: b, shift: delta, window: empty };
    const fresh = spliceScan(scan, answer, next);
    if (!fresh) return false;
    scan = fresh;
    current = next;
  }
  if (current !== after) return false;
  rememberScan(scan);
  return true;
}

// ----------------------------------------------------------------- assembly

function skipSpaceTab(text: string, i: number): number {
  const n = text.length;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c !== 0x20 && c !== 0x09) break;
    i++;
  }
  return i;
}

/**
 * Split an argument list at its top-level commas.
 *
 * Depth- and string-aware through the same rules as the scan, so a cell body
 * full of commas and a `יישור: (left, right)` both survive.
 */
export function splitArgs(text: string, from: number, to: number): Group[] {
  return splitArgsRaw(text, from, to).filter((g) => text.slice(g.from, g.to).trim() !== "");
}

/**
 * The same split, keeping empty segments.
 *
 * A trailing comma is idiomatic Typst (`#רשימה(פריט[א],)`), so an empty final
 * segment is normal and most callers want it dropped. `deferred.ts` does not:
 * it rewrites one argument of a call in place and needs every segment's real
 * position, including the blank ones it is going to write into.
 */
export function splitArgsRaw(text: string, from: number, to: number): Group[] {
  const out: Group[] = [];
  let start = from;
  walkArgs(text, from, to, (i, c) => {
    if (c !== ",") return false;
    out.push({ from: start, to: i });
    start = i + 1;
    return false;
  });
  out.push({ from: start, to });
  return out;
}

/**
 * The index of the `:` that makes this argument a named one, or -1.
 *
 * Top level only: `יישור: (left, right)` names one argument, and the colon
 * inside a nested group names nothing.
 */
export function topLevelColon(text: string, from: number, to: number): number {
  let found = -1;
  walkArgs(text, from, to, (i, c) => {
    if (c !== ":") return false;
    found = i;
    return true; // stop
  });
  return found;
}

/**
 * Walk `[from, to)` at argument-list top level, calling `visit` on each
 * character that is neither nested, quoted, escaped nor commented.
 *
 * The shared body of every "split this argument list" routine in `src/`. There
 * were four of them in `styles.ts` alone — none of which the survey that
 * started this work counted — plus one in `table.ts`, one in `deferred.ts` and
 * one here, and all four of the `styles.ts` ones opened a string on any `"`
 * including inside a `[…]` body, where Typst does not.
 */
function walkArgs(
  text: string,
  from: number,
  to: number,
  visit: (i: number, ch: string) => boolean,
): void {
  let depth = 0;
  let ctx: Ctx = "code";
  const stack: Ctx[] = [];
  // Local, because this walk starts mid-document: a `)` here may close a group
  // that opened before `from`, and then there is no opener to skip back over.
  // `headBefore` answers `NO_HEAD` for that, which in code mode changes nothing.
  // Its own `closer → opener` table, over its own range: absolute positions
  // minus `from`, because this walk starts mid-document and a table's argument
  // list can end a half-megabyte into the file. `Math.max` because a caller with
  // a reversed range gets an empty walk rather than a `RangeError` from the
  // length, which is what the map this replaced would have done.
  const openAt = new Int32Array(Math.max(0, to - from + 1));
  const opens: number[] = [];
  for (let i = from; i < to; i++) {
    const c = text[i];
    if (c === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
      if (text[i + 1] === "/" && text[i - 1] !== ":") {
        const nl = text.indexOf("\n", i);
        i = (nl < 0 || nl > to ? to : nl) - 1;
        continue;
      }
      if (text[i + 1] === "*") {
        const end = text.indexOf("*/", i + 2);
        i = (end < 0 || end + 2 > to ? to : end + 2) - 1;
        continue;
      }
    }
    if (ctx === "content" && c === "\\") {
      i++;
      continue;
    }
    if (ctx === "code" && c === '"') {
      let j = i + 1;
      while (j < to && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      i = j;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      stack.push(ctx);
      // The same `(` rule the lexer applies, for the same reason: an argument
      // list holding `פריט[דברי (רש"י) כאן]` used to put everything after the
      // parenthesis into code mode, where the gershayim opened a string and the
      // commas inside it stopped separating arguments — so `splitArgs` merged
      // two list items into one.
      ctx =
        c === "["
          ? "content"
          : ctx === "code" || headBefore(text, i, openAt, from).hash
            ? "code"
            : ctx;
      opens.push(i);
      depth++;
    } else if (c === ")" || c === "]" || c === "}") {
      if (depth > 0) {
        depth--;
        ctx = stack.pop() ?? "code";
        const open = opens.pop();
        if (open != null) openAt[i - from] = open + 1;
      }
    } else if (depth === 0) {
      if (visit(i, c)) return;
    }
  }
}

/** Trim a range down to the text inside it, whitespace excluded. */
function trimmed(text: string, g: Group): Group {
  let { from, to } = g;
  while (from < to && /\s/.test(text[from])) from++;
  while (to > from && /\s/.test(text[to - 1])) to--;
  return { from, to };
}

type AssemblyLex = Pick<
  Lex,
  "comments" | "raws" | "strings" | "contentGroups" | "closes" | "heads" | "frames"
> & {
  /** Present when the lex came off the wire; the scanner's own lexes carry `closers`. */
  closers?: number[];
  /** Delimiters supplied *whole* by a caller that has them already (`hydrateScan`). */
  delims?: Delimiter[];
};

/** What assembly asks of the close pairs: opener position to closer position. */
interface Closes {
  get(open: number): number | undefined;
}

interface ArgFacts {
  closes: Closes;
  ignored: Map<number, number>;
}

/** Prepared once for all calls; a nested body is one lookup, not another walk. */
function argumentFacts(
  facts: { comments: Comment[]; raws: Comment[]; strings: Group[]; closes: Closes },
  length: number,
): ArgFacts {
  const ignored = new Map<number, number>();
  for (const g of facts.comments) ignored.set(g.from, g.to);
  for (const g of facts.raws) ignored.set(g.from, g.to);
  for (const g of facts.strings) ignored.set(g.from - 1, Math.min(length, g.to + 1));
  return { closes: facts.closes, ignored };
}

function splitArgsFromFacts(text: string, from: number, to: number, facts: ArgFacts): Group[] {
  const out: Group[] = [];
  let depth = 0;
  let start = from;
  for (let i = from; i < to; i++) {
    const ignoredEnd = facts.ignored.get(i);
    if (ignoredEnd !== undefined) {
      i = Math.min(to, ignoredEnd) - 1;
      continue;
    }
    const close = facts.closes.get(i);
    if (close !== undefined && close < to) { i = close; continue; }
    // Unpaired groups can occur inside a call with balanced outer delimiters.
    // Keep the argument walk's pop-on-any-closer behavior for those groups.
    if ("[({".includes(text[i])) depth++;
    else if ("])}".includes(text[i])) depth = Math.max(0, depth - 1);
    else if (depth === 0 && text[i] === ",") {
      out.push({ from: start, to: i });
      start = i + 1;
    }
  }
  out.push({ from: start, to });
  return out.filter((g) => text.slice(g.from, g.to).trim() !== "");
}

/**
 * What a name *is*, decided once per distinct name rather than once per node.
 *
 * The ladder below used to run against the node: `NOT_HEADINGS.has`, then three
 * `Record` reads, then three `Set.has` calls, then `CELL_KINDS` — up to eight
 * hash lookups for a single `#תא`, on a document where `הערה` and `פריט` and
 * `תא` are each written thousands of times. A sefer has a vocabulary of dozens
 * of command names and 15,390 nodes, so the answer for a name cannot change
 * inside a document, and it cannot change between documents either: every table
 * this reads is a module constant with no writer. Profiling at 1,000 pages put
 * the ladder at **4.5% of the whole scan**, most of it in those lookups.
 *
 * The tables stay exactly where they were, exported and documented; this only
 * remembers what they said. `role: "other"` is the memo of "nothing here
 * matches", which is the common case for a span or a `#ברכה`.
 */
interface Kind {
  role: Role;
  /** Heading level, for a heading whose level is fixed or implied by the name. */
  level?: number;
  levelFixed?: boolean;
  listKind?: ListKind;
  header?: boolean;
  merge?: boolean;
}

const KINDS = new Map<string, Kind>();

function kindOf(name: string): Kind {
  const hit = KINDS.get(name);
  if (hit) return hit;
  const kind = decide(name);
  KINDS.set(name, kind);
  return kind;
}

function decide(name: string): Kind {
  // `#שער` is not a heading, and that is a decision rather than an omission.
  if (NOT_HEADINGS.has(name)) return { role: "other" };

  const fixed = FIXED_HEADINGS[name];
  if (fixed != null) return { role: "heading", level: fixed, levelFixed: true };

  const named = NAMED_HEADINGS[name];
  if (named != null) return { role: "heading", level: named, levelFixed: false };

  if (GENERIC_HEADINGS.has(name)) return { role: "heading", levelFixed: false };

  const listKind = LIST_KINDS[name];
  if (listKind) return { role: "list", listKind };

  if (ITEM_NAMES.has(name)) return { role: "item" };
  if (TABLE_NAMES.has(name)) return { role: "table" };

  const cell = CELL_KINDS[name];
  if (cell) return { role: "cell", header: cell.header, merge: cell.merge };

  return { role: "other" };
}

function classify(text: string, node: Node, closes: Closes, facts?: ArgFacts): void {
  const kind = kindOf(node.name);

  if (kind.role === "other") return;

  if (kind.role === "heading" && kind.level != null && kind.levelFixed) {
    node.role = "heading";
    node.level = kind.level;
    node.levelFixed = true;
    // `#סימן("א", [דיני תפילה])` — the words are in the content argument, not in
    // a body, which is why an outline built from `[…]` groups on the line found
    // the title and an editing model built from `#name[…]` found nothing at all.
    node.titleGroups = node.args
      ? (facts ? splitArgsFromFacts(text, node.args.from, node.args.to, facts) : splitArgs(text, node.args.from, node.args.to))
          .map((g) => trimmed(text, g))
          .filter((g) => text[g.from] === "[")
          .map((g) => ({ from: g.from + 1, to: g.to - 1 }))
      : [];
    if (node.titleGroups.length === 0 && node.bodies.length) node.titleGroups = node.bodies;
    return;
  }

  if (kind.role === "heading") {
    node.role = "heading";
    // A generic `#כותרת(רמה: 2)[…]` carries its level in the argument; a named
    // one carries it in the table. Both are the heading the writer asked for.
    const m = kind.level == null && node.args ? LEVEL_ARG.exec(text.slice(node.args.from, node.args.to)) : null;
    node.level = kind.level ?? (m ? Math.max(1, parseInt(m[1], 10)) : 1);
    node.levelFixed = false;
    node.titleGroups = node.bodies.slice(0, 1);
    return;
  }

  if (kind.role === "list") {
    node.role = "list";
    node.listKind = kind.listKind;
    return;
  }

  if (kind.role === "item") {
    node.role = "item";
    return;
  }

  if (kind.role === "table") {
    node.role = "table";
    readColumns(text, node, closes, facts);
    return;
  }

  // `#מיזוג(2)[…]` — the span is the one positional argument.
  node.role = "cell";
  node.header = kind.header ?? false;
  let span = 1;
  if (kind.merge && node.args) {
    const m = /^\s*(\d+)\s*$/.exec(text.slice(node.args.from, node.args.to));
    if (m) span = Math.max(1, parseInt(m[1], 10));
  }
  node.span = span;
}

/**
 * A table's declared width, in either of the two forms Typst accepts.
 *
 * `columns:` takes a count *or* a list of track sizes, and the engine passes the
 * argument straight through — so `#טבלה(עמודות: (2fr, 1fr, 1fr))` has always
 * rendered as three columns. Two readers only understood `\d+`: prose mode drew
 * it as a two-column grid, and one ribbon click on `table.widerColumn` — which
 * is the control that *produces* a track list — rewrote a three-column table as
 * `עמודות: 2` with the cells reflowed into the wrong rows.
 */
function readColumns(text: string, node: Node, closes: Closes, facts?: ArgFacts): void {
  node.cols = 2;
  node.widths = null;
  if (!node.args) return;
  const args = text.slice(node.args.from, node.args.to);
  const m = COLS_ARG.exec(args);
  if (!m) return;
  const valueAt = node.args.from + m.index + m[0].length;
  node.colsArg = { from: node.args.from + m.index + (m[0].length - m[0].trimStart().length), to: valueAt };
  if (text[valueAt] === "(") {
    const shut = closes.get(valueAt);
    if (shut == null) return;
     const widths = (facts ? splitArgsFromFacts(text, valueAt + 1, shut, facts) : splitArgs(text, valueAt + 1, shut)).filter((g) => text.slice(g.from, g.to).trim() !== "").map((g) => text.slice(g.from, g.to).trim());
    if (widths.length) {
      node.widths = widths;
      node.cols = widths.length;
    }
    return;
  }
  const digits = /^\d+/.exec(text.slice(valueAt));
  if (digits) node.cols = Math.max(1, parseInt(digits[0], 10));
}

/**
 * Scan a document once.
 *
 * The result is a flat list in document order (outermost first), a root list,
 * and the comment and string regions the scan resolved on the way. Every
 * consumer in `src/` reads this and nothing else.
 *
 * Memoised, and that is not an optimisation detail — it is what makes "one
 * scan" true at runtime rather than only in the source. Prose mode, the notes
 * pane, the ribbon's eighteen table controls and the spell checker all answer
 * questions about the same document within one keystroke; each calling `scan`
 * for itself would be the old duplication with a nicer spelling and a bigger
 * bill. A handful of entries covers a keystroke and the speculative healed copy
 * compiled beside it.
 */
export function scan(text: string): Scan {
  return scanBy(text, false);
}

/**
 * Scan through the engine's wasm lexer when its module is installed, and
 * through the local TypeScript scanner when it is not.
 *
 * Only the callers explicitly switched to this (`plaintext.ts::plainText`,
 * `deferred.ts`'s default span scan) use it: the module is a prototype proof of
 * the seam, not yet the scanner every caller reads. The answer is assembled
 * straight from the module's typed-array answer (`scanFromImage`).
 */
export function scanLexed(text: string): Scan {
  return scanBy(text, true);
}

function scanBy(text: string, throughWasm: boolean): Scan {
  if (INSTALLED?.text === text) {
    if (text.length >= INCREMENTAL_FROM) RESUME = INSTALLED;
    return INSTALLED;
  }
  for (let i = 0; i < CACHE.length; i++) {
    if (CACHE[i].text === text) {
      // Most-recent last, so the eviction below drops the coldest entry.
      const hit = CACHE.splice(i, 1)[0];
      CACHE.push(hit);
      if (text.length >= INCREMENTAL_FROM) RESUME = hit;
      return hit;
    }
  }
  // An edit of the text just held: carry the facts across the changed stretch
  // before considering a whole-document lex. The mirror does the same on each
  // update; doing it here as well keeps a reader that asks between the
  // keystroke and the plugin's update on the carried splice rather than on a
  // whole lex.
  if (INSTALLED && INSTALLED.text !== text) {
    const before = INSTALLED.text;
    const room = Math.min(before.length, text.length);
    let p = 0;
    while (p < room && before.charCodeAt(p) === text.charCodeAt(p)) p++;
    let q = 0;
    while (q < room - p && before.charCodeAt(before.length - 1 - q) === text.charCodeAt(text.length - 1 - q)) q++;
    const insert = text.slice(p, text.length - q);
    if (carryScan(before, [{ from: p, to: before.length - q, insert }], text)) {
      const carried = cachedScan(text);
      if (carried) return carried;
    }
  }
  // The engine's stateful scan owns the document's answer (#238): the mirror
  // installs what the engine answered (or the splice carried across the
  // keystroke). What is left for a text no answer is held for -- a snippet, a
  // title, the frame before the engine replied, a unit test with no backend --
  // is the local scanner below, including its windowed rescan.
  // A switched caller asks the in-editor wasm lexer (the engine's own Rust
  // lexer) first; a null answer means the module is absent or failed, and the
  // local scanner below is the fallback.
  if (throughWasm) {
    const lexed = readLexWasm(text, (image) => scanFromImage(text, image));
    if (lexed !== null) {
      CACHE.push(lexed);
      if (CACHE.length > CACHE_SIZE) CACHE.shift();
      if (text.length >= INCREMENTAL_FROM) RESUME = lexed;
      return lexed;
    }
  }
  const resumed = rescan(text);
  if (resumed === null) SCAN_MISSES++;
  const fresh = resumed ?? scanUncached(text);
  CACHE.push(fresh);
  if (CACHE.length > CACHE_SIZE) CACHE.shift();
  if (text.length >= INCREMENTAL_FROM) RESUME = fresh;
  return fresh;
}

/**
 * The scan the next edit is scanned from: the last one asked for whose text is
 * long enough to be edited incrementally.
 *
 * Not simply the last one asked for. The memo above is shared with every
 * small string anything scans — a note's words for a pane, a title, a cell —
 * and one of those between two keystrokes would make the second keystroke an
 * "edit" of a title: the whole document lexed as the changed stretch.
 */
let RESUME: Scan | null = null;

const CACHE_SIZE = 4;
const CACHE: Scan[] = [];
let SCAN_MISSES = 0;

/**
 * Number of whole-document scans since the last test reset: scans taken from
 * nothing rather than from the last scan of the document by the window the
 * edit changed.
 *
 * This is deliberately a counter rather than a timing assertion: the useful
 * boundary is that the typing path does not re-derive the document, not that a
 * shared runner has a particular speed today. It is read by the focused
 * scan-seam regression and by the browser's `incremental` fence (#445).
 */
export function scanMissCount(): number {
  return SCAN_MISSES;
}

/** Reset the scan counters, without evicting any scan. */
export function resetScanInstrumentation(): void {
  SCAN_MISSES = 0;
  LEX_PASSES = 0;
}

/**
 * Check that a supplied scan was built for the text a consumer is reading.
 *
 * A Scan carries all offsets as positions in its own text. Accepting one for a
 * different document turns those offsets into plausible but wrong edits, which
 * is substantially worse than refusing the call at the seam.
 */
export function assertScanText(text: string, supplied: Scan): Scan {
  if (supplied.text !== text) {
    throw new Error("supplied Scan belongs to different text");
  }
  return supplied;
}

/**
 * The same answer, for a document identified by a stable object.
 *
 * **The memo above is O(document) to *look in*, and typing is its worst case.**
 * It linear-probes four slots with `CACHE[i].text === text`, and while somebody
 * is writing, every slot holds a document of the *same length* differing by one
 * character — the previous keystroke, the speculative healed copy, the current
 * text. V8's length and pointer fast paths both miss, so each probe is a full
 * comparison. Measured on a 420 KB document: **0.002 ms with one entry, 0.435 ms
 * with the editing set.** The comment above calls a handful of entries free, and
 * that handful is precisely the pathological one.
 *
 * There is no cheaper *string* test — a fingerprint that could miss a one-
 * character edit would return a stale scan, which is a far worse bug than a slow
 * one. So the hot callers stop asking by value. CodeMirror's `Text` is immutable
 * and shared between states that did not change it, which makes it a key: same
 * object, same content, always.
 *
 * `text` is a thunk because `doc.toString()` is itself an O(document) allocation
 * and a hit must not pay it. Two different `Text` objects holding identical
 * content are simply two misses — never a wrong answer.
 */
let KEYED = new WeakMap<object, Scan>();

export function scanOf(key: object, text: () => string): Scan {
  key = firstOf(key);
  const hit = KEYED.get(key);
  if (hit) return hit;
  const fresh = scan(text());
  KEYED.set(key, fresh);
  return fresh;
}

/**
 * Say that one document holds the text another already holds.
 *
 * Every box in a window is an editor over the whole document, and a change
 * made in one is applied to each of the others. Applying it makes a `Text`
 * that is equal to the first box's and is not the same object. Keyed on the
 * object, such a document is a stranger: it is flattened again, and each memo
 * that answers by the string — the scan's, the note index's, a list's — finds
 * the first box's entry only by comparing two strings of the whole document's
 * length, character by character.
 *
 * Whoever applies the change knows the two are equal, and says so here before
 * the box is asked anything. The later document is then answered as the
 * earlier one: one string and one scan for a version, however many boxes hold
 * it.
 *
 * A claim that cannot be true is not taken — the two differ in length or in
 * lines — and that document is flattened for itself. Equal length is not
 * equal text: the claim is the caller's to make only where one change has
 * been applied to two documents that were equal.
 */
let SAME = new WeakMap<object, object>();

export function holdsTextOf(doc: Sized, source: Sized): void {
  const first = firstOf(source);
  if (first === doc || doc.length !== source.length || doc.lines !== source.lines) return;
  SAME.set(doc, first);
}

/** The first document that held this one's text: itself, unless it was said to hold another's. */
function firstOf<T extends object>(doc: T): T {
  let first: object = doc;
  for (let said = SAME.get(first); said !== undefined; said = SAME.get(first)) first = said;
  return first as T;
}

interface Sized {
  readonly length: number;
  readonly lines: number;
}

/**
 * The document as a string — **once per version of it**.
 *
 * `doc.toString()` walks a rope and allocates. Thirty-five call sites in `src/`
 * each did their own, so one keystroke in a 200 KB sefer allocated and copied it
 * a dozen times over: the context bar, the three lints, the notes pane, the
 * outline, the review panel, the compile, the save. That is the obvious half of
 * the cost.
 *
 * The half that is not obvious is what it does to every *memo* downstream. Both
 * `scan`'s four-slot cache and `structure.contextAt`'s single slot decide a hit
 * with `===` on the text. Two strings with identical content and different
 * identities are `===` — after a full character-by-character comparison, because
 * a length check cannot separate them and there is no pointer to match. So a
 * dozen independent `toString()`s per keystroke turned every cache probe in the
 * application into a 200 KB `memcmp`. Hand every caller the *same* string and
 * each of those probes is a pointer compare that succeeds immediately.
 *
 * Keyed on the `Text` itself, which CodeMirror shares between states that did
 * not change it, so same object always means same content. Two `Text` objects
 * holding identical text are simply two entries — never a wrong answer.
 *
 * Duck-typed rather than importing `Text`, for the same reason `scanOf` takes a
 * bare `object`: this module is the one every other module depends on, and it
 * depends on nothing.
 */
let TEXTS = new WeakMap<object, string>();

export function docTextOf(doc: { toString(): string } | string): string {
  // A string is already the answer, and it is not a legal `WeakMap` key.
  //
  // Not defensiveness: the declared parameter is *anything with a `toString`*,
  // which a string satisfies, and `WeakMap.set` throws on one. So the signature
  // invited a call that the body could not survive — and `docTextOf(view?.state
  // .doc ?? "")`, which reads as the careful spelling, is exactly that call. It
  // took the whole application down at boot, with a blank page and an empty
  // console, because the throw landed in an unawaited `boot()`.
  //
  // A string caller gets no memo, which is the honest cost of not having a
  // `Text` to key on.
  if (typeof doc === "string") return doc;
  doc = firstOf(doc);
  const hit = TEXTS.get(doc);
  if (hit !== undefined) return hit;
  const fresh = doc.toString();
  TEXTS.set(doc, fresh);
  return fresh;
}

/** The scan of a CodeMirror document, paying for its text at most once. */
export function scanDoc(doc: { toString(): string }): Scan {
  return scanOf(doc, () => docTextOf(doc));
}

/** Drop every memo. Only tests need this — a scan is a pure function of its text. */
export function clearScanCache(): void {
  CACHE.length = 0;
  INSTALLED = null;
  LEX_CACHE.length = 0;
  RESUME = null;
  KEYED = new WeakMap();
  TEXTS = new WeakMap();
  SAME = new WeakMap();
  DELIM_KEYED = new WeakMap();
  resetScanInstrumentation();
}

/** One call, from its head and the delimiters that close. */
function buildNode(
  text: string,
  from: number,
  nameFrom: number,
  nameTo: number,
  hash: boolean,
  ctx: Ctx,
  closes: Closes,
  preparedArgs?: ArgFacts,
): Node {
  const name = text.slice(nameFrom, nameTo);
  let at = skipSpaceTab(text, nameTo);
  let args: Group | null = null;
  if (text[at] === "(") {
    const close = closes.get(at);
    // An argument list that never closes leaves the call head-only rather than
    // swallowing the document — the same choice every matcher here made, kept.
    if (close != null) {
      args = { from: at + 1, to: close };
      at = skipSpaceTab(text, close + 1);
    }
  }
  const bodies: Group[] = [];
  while (text[at] === "[") {
    const close = closes.get(at);
    if (close == null) break;
    bodies.push({ from: at + 1, to: close });
    at = skipSpaceTab(text, close + 1);
  }
  const to =
    bodies.length > 0
      ? bodies[bodies.length - 1].to + 1
      : args != null
        ? args.to + 1
        : nameTo;

  const node: Node = {
    from,
    to,
    name,
    hash,
    lang: langOf(name),
    nameFrom,
    nameTo,
    args,
    bodies,
    ctx,
    depth: 0,
    parent: null,
    children: [],
    role: "other",
  };
  classify(text, node, closes, preparedArgs);
  return node;
}

/**
 * Containment, from the flat list. `heads` is already in document order, so a
 * stack of still-open ancestors is enough and no sorting is needed.
 */
function contain(nodes: Node[], roots: Node[]): void {
  const open: Node[] = [];
  for (const node of nodes) {
    while (open.length && open[open.length - 1].to <= node.from) open.pop();
    const parent = open[open.length - 1] ?? null;
    node.parent = parent;
    node.depth = parent ? parent.depth + 1 : 0;
    if (parent) parent.children.push(node);
    else roots.push(node);
    open.push(node);
  }
}

/**
 * A table's cells and its non-cell arguments, once per scan. This needs the
 * containment tree, so it cannot happen in `classify`.
 */
function tableParts(text: string, nodes: Node[], preparedArgs?: ArgFacts): void {
  for (const node of nodes) {
    if (node.role !== "table" || !node.args) continue;
    node.cells = node.children.filter((c) => c.role === "cell");
    node.options = (preparedArgs ? splitArgsFromFacts(text, node.args.from, node.args.to, preparedArgs) : splitArgs(text, node.args.from, node.args.to))
      .map((g) => text.slice(g.from, g.to).trim())
      .filter((a) => !CELL_ARG.test(a) && !COLS_ARG_HEAD.test(a));
  }
}

function assembleScan(
  text: string,
  lex: AssemblyLex,
  recoveryComments: Comment[],
  suppliedFacts = false,
  suppliedDelims?: Delimiter[],
): Scan {
  const { comments, raws, strings, contentGroups, closes, heads, frames } = lex;
  const nodes: Node[] = [];
  const byStart = new Map<number, Node>();
  const preparedArgs = suppliedFacts ? argumentFacts(lex, text.length) : undefined;

  for (const h of heads) {
    const node = buildNode(text, h.from, h.nameFrom, h.nameTo, h.hash, h.ctx, closes, preparedArgs);
    nodes.push(node);
    byStart.set(node.from, node);
  }

  const roots: Node[] = [];
  contain(nodes, roots);
  tableParts(text, nodes, preparedArgs);

  const scan: Scan = {
    nodes, roots, comments, recoveryComments,
    // Filled below, one way or the other: whole, or on demand.
    delims: suppliedDelims ?? [],
    raws, strings, contentGroups, byStart, closes, frames, text,
  };
  if (!suppliedDelims && lex.closers) demandDelims(scan, lex as { frames: Frame[]; closers: number[] }, text);
  return scan;
}

// ------------------------------------------------- the wasm lexer's answer

/** The first word of a section, checked to lie inside the module's answer. */
function sectionAt(words: Int32Array, at: number, stride: number): number {
  const count = words[at];
  const offset = words[at + 1];
  if (count < 0 || offset < 0 || offset + count * stride > words.length) {
    throw new Error("lexwasm: section outside the answer");
  }
  return offset;
}

/** A range section of the wasm answer as comment objects (`to` bit 31: unterminated). */
function commentsFromLex(words: Int32Array, at: number, count: number, length: number): Comment[] {
  const out = new Array<Comment>(count);
  let previous = -1;
  for (let i = 0; i < count; i++) {
    const index = at + i * 2;
    const from = words[index];
    const raw = words[index + 1];
    const to = raw & 0x7fffffff;
    if (from < previous || to < from || to > length) {
      throw new Error("lexwasm: comment range out of bounds");
    }
    previous = from;
    out[i] = raw < 0 ? { from, to, unterminated: true } : { from, to };
  }
  return out;
}

/** A range section of the wasm answer as plain groups. */
function groupsFromLex(words: Int32Array, at: number, count: number, length: number): Group[] {
  const out = new Array<Group>(count);
  let previous = -1;
  for (let i = 0; i < count; i++) {
    const index = at + i * 2;
    const from = words[index];
    const to = words[index + 1];
    if (from < previous || to < from || to > length) {
      throw new Error("lexwasm: group range out of bounds");
    }
    previous = from;
    out[i] = { from, to };
  }
  return out;
}

/** One UTF-8 name out of the module's name blob (packed little-endian words). */
function nameFromUtf8(blob: Int32Array, base: number, from: number, to: number): string {
  const byte = (at: number): number => (blob[base + (at >> 2)] >>> ((at & 3) * 8)) & 0xff;
  let out = "";
  let i = from;
  while (i < to) {
    const b0 = byte(i);
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if (b0 < 0xe0) {
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (byte(i + 1) & 0x3f));
      i += 2;
    } else if (b0 < 0xf0) {
      out += String.fromCharCode(
        ((b0 & 0x0f) << 12) | ((byte(i + 1) & 0x3f) << 6) | (byte(i + 2) & 0x3f),
      );
      i += 3;
    } else {
      const point =
        ((b0 & 0x07) << 18) |
        ((byte(i + 1) & 0x3f) << 12) |
        ((byte(i + 2) & 0x3f) << 6) |
        (byte(i + 3) & 0x3f);
      const v = point - 0x10000;
      out += String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
      i += 4;
    }
  }
  return out;
}

/**
 * The scan assembled straight from the wasm lexer's ABI-3 answer (#443).
 *
 * No intermediate wire objects and no second validating/copying pass: the
 * typed arrays the module wrote are read once into the scan's own facts, and
 * the node tree is built from the head records directly. The facts nobody
 * reads on the keystroke path -- the delimiter list, the frame list, the close
 * map, the node-start index, and the wire a splice splices -- are built on
 * first read out of small copied arrays, the way the TypeScript scanner built
 * its own delimiter list lazily (`delimits.ts`). A small document builds
 * everything eagerly: that is cheaper than dressing it in lazy accessors.
 */
function scanFromImage(text: string, image: LexImage): Scan {
  const length = text.length;
  const words = image.words;
  if (words[LEX_HEADER.textLength] !== length) throw new Error("lexwasm: text length does not match");
  const frameCount = words[LEX_HEADER.frameCount];
  const frameAt = sectionAt(words, LEX_HEADER.frameCount, 4);
  const closerCount = words[LEX_HEADER.closerCount];
  const closerAt = sectionAt(words, LEX_HEADER.closerCount, 1);
  const commentCount = words[LEX_HEADER.commentCount];
  const commentAt = sectionAt(words, LEX_HEADER.commentCount, 2);
  const strictCount = words[LEX_HEADER.strictCommentCount];
  const strictAt = sectionAt(words, LEX_HEADER.strictCommentCount, 2);
  const rawCount = words[LEX_HEADER.rawCount];
  const rawAt = sectionAt(words, LEX_HEADER.rawCount, 2);
  const stringCount = words[LEX_HEADER.stringCount];
  const stringAt = sectionAt(words, LEX_HEADER.stringCount, 2);
  const groupCount = words[LEX_HEADER.groupCount];
  const groupAt = sectionAt(words, LEX_HEADER.groupCount, 2);
  const closeCount = words[LEX_HEADER.closeCount];
  const closeAt = sectionAt(words, LEX_HEADER.closeCount, 2);
  const headCount = words[LEX_HEADER.headCount];
  const headAt = sectionAt(words, LEX_HEADER.headCount, 4);
  const nameCount = words[LEX_HEADER.nameCount];
  const nameOffsetsAt = words[LEX_HEADER.nameOffsetOffset];
  const blobLength = words[LEX_HEADER.nameBlobLength];
  const blobAt = words[LEX_HEADER.nameBlobOffset];
  if (nameCount < 0 || blobLength < 0 || nameOffsetsAt < 0 || blobAt < 0 ||
      nameOffsetsAt + nameCount + 1 > words.length || blobAt * 4 + blobLength > words.length * 4) {
    throw new Error("lexwasm: name table outside the answer");
  }

  const comments = commentsFromLex(words, commentAt, commentCount, length);
  const strictComments = commentsFromLex(words, strictAt, strictCount, length);
  const raws = commentsFromLex(words, rawAt, rawCount, length);
  const strings = groupsFromLex(words, stringAt, stringCount, length);
  const contentGroups = groupsFromLex(words, groupAt, groupCount, length);

  // Small documents are cheaper to build eagerly than to dress in four lazy
  // accessors and copy the sections out of the module's memory: a snippet has
  // a handful of facts (#443).
  const small = frameCount <= 256 && closeCount <= 256 && headCount <= 256 && closerCount <= 256;

  // The close pairs: a Map for a small document, a dense lookup for assembling
  // a big one (the Map is built only if somebody reads `scan.closes`).
  let closesMap: Map<number, number> | null = null;
  let closeLookup: Closes;
  let closeData: Int32Array | null = null;
  if (small) {
    closesMap = new Map<number, number>();
    for (let i = 0; i < closeCount; i++) {
      const open = words[closeAt + i * 2];
      const close = words[closeAt + i * 2 + 1];
      if (open < 0 || close <= open || close > length) {
        throw new Error("lexwasm: close pair out of bounds");
      }
      closesMap.set(open, close);
    }
    closeLookup = closesMap;
  } else {
    closeData = words.slice(closeAt, closeAt + closeCount * 2);
    const closeTable = new Int32Array(length + 1);
    for (let i = 0; i < closeData.length; i += 2) {
      const open = closeData[i];
      const close = closeData[i + 1];
      if (open < 0 || close <= open || close > length) {
        throw new Error("lexwasm: close pair out of bounds");
      }
      closeTable[open] = close;
    }
    closeLookup = {
      get(open: number): number | undefined {
        const close = closeTable[open];
        return close === 0 ? undefined : close;
      },
    };
  }

  let previousOpen = -1;
  for (let i = 0; i < frameCount; i++) {
    const at = frameAt + i * 4;
    const open = words[at];
    if (open <= previousOpen || words[at + 1] <= open || words[at + 1] > length) {
      throw new Error("lexwasm: frame out of bounds");
    }
    previousOpen = open;
  }
  for (let i = 0; i < closerCount; i++) {
    const packed = words[closerAt + i];
    if (packed < 0 || packed >> 1 >= length) throw new Error("lexwasm: closer out of bounds");
  }

  const argFacts: ArgFacts | undefined = small
    ? undefined
    : argumentFacts({ comments: strictComments, raws, strings, closes: closeLookup }, length);
  const nodes: Node[] = new Array(headCount);
  const byStart = small ? new Map<number, Node>() : null;
  let previousFrom = -1;
  for (let i = 0; i < headCount; i++) {
    const at = headAt + i * 4;
    const from = words[at];
    const nameFrom = words[at + 1];
    const nameTo = words[at + 2];
    const flags = words[at + 3];
    if (from <= previousFrom || nameFrom < from || nameTo <= nameFrom || nameTo > length) {
      throw new Error("lexwasm: head out of bounds");
    }
    previousFrom = from;
    const node = buildNode(
      text,
      from,
      nameFrom,
      nameTo,
      (flags & 1) === 1,
      (flags & 2) === 2 ? "code" : "content",
      closeLookup,
      argFacts,
    );
    nodes[i] = node;
    if (byStart !== null) byStart.set(node.from, node);
  }
  const roots: Node[] = [];
  contain(nodes, roots);
  tableParts(text, nodes, argFacts);

  if (small) {
    const frames = framesFromLex(
      words,
      frameAt,
      frameCount,
      words,
      nameOffsetsAt,
      nameCount,
      words,
      blobAt,
      blobLength,
    );
    const closers = words.subarray(closerAt, closerAt + closerCount);
    const scan: Scan = {
      nodes,
      roots,
      comments: strictComments,
      recoveryComments: comments,
      delims: delimsOf({ frames, closers }, text),
      raws,
      strings,
      contentGroups,
      byStart: byStart as Map<number, Node>,
      closes: closesMap as Map<number, number>,
      frames,
      text,
    };
    WASM_SCAN.add(scan);
    return scan;
  }

  // The views die with the next scan, so the lazy facts keep copies.
  const frameData = words.slice(frameAt, frameAt + frameCount * 4);
  const nameOffsets = words.slice(nameOffsetsAt, nameOffsetsAt + nameCount + 1);
  const blobWords = words.slice(blobAt, blobAt + ((blobLength + 3) >> 2));
  const closerData = words.slice(closerAt, closerAt + closerCount);
  const scan: Scan = {
    nodes,
    roots,
    comments: strictComments,
    recoveryComments: comments,
    delims: [],
    raws,
    strings,
    contentGroups,
    byStart: new Map(),
    closes: new Map(),
    frames: [],
    text,
  };
  demandFrames(scan, frameData, nameOffsets, blobWords, blobLength);
  demandCloses(scan, closeData as Int32Array);
  demandByStart(scan);
  const bracketRecord = {
    get frames(): Frame[] {
      return scan.frames;
    },
    closers: closerData,
  } as RecordedBrackets;
  demandDelims(scan, bracketRecord, text);
  WASM_SCAN.add(scan);
  return scan;
}

/** The frame objects from the module's frame records. */
function framesFromLex(
  data: Int32Array,
  dataAt: number,
  count: number,
  nameOffsets: Int32Array,
  offsetsAt: number,
  nameCount: number,
  blob: Int32Array,
  blobAt: number,
  blobLength: number,
): Frame[] {
  const names: (string | undefined)[] = new Array(nameCount);
  const nameOf = (index: number): string => {
    if (index < 0 || index >= nameCount) throw new Error("lexwasm: name index out of bounds");
    const held = names[index];
    if (held !== undefined) return held;
    const from = nameOffsets[offsetsAt + index];
    const to = nameOffsets[offsetsAt + index + 1];
    if (from < 0 || to < from || to > blobLength) {
      throw new Error("lexwasm: name slice out of bounds");
    }
    const value = to === from ? "" : nameFromUtf8(blob, blobAt, from, to);
    names[index] = value;
    return value;
  };
  const out: Frame[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const at = dataAt + i * 4;
    out[i] = {
      open: data[at],
      close: data[at + 1],
      ctx: (data[at + 3] & 1) === 1 ? "code" : "content",
      name: nameOf(data[at + 2]),
    };
  }
  return out;
}

/** The close map from the module's close pairs. */
function closesFromPairs(pairs: Int32Array): Map<number, number> {
  const built = new Map<number, number>();
  for (let i = 0; i < pairs.length; i += 2) built.set(pairs[i], pairs[i + 1]);
  return built;
}

/** Make `scan.frames` answer from the module's records on first read. */
function demandFrames(
  scan: Scan,
  data: Int32Array,
  nameOffsets: Int32Array,
  blob: Int32Array,
  blobLength: number,
): void {
  Object.defineProperty(scan, "frames", {
    configurable: true,
    enumerable: true,
    get(this: Scan) {
      const out = framesFromLex(
        data,
        0,
        data.length >> 2,
        nameOffsets,
        0,
        nameOffsets.length - 1,
        blob,
        0,
        blobLength,
      );
      Object.defineProperty(this, "frames", {
        configurable: true,
        enumerable: true,
        writable: true,
        value: out,
      });
      return out;
    },
  });
}

/** Make `scan.closes` answer from the module's close pairs on first read. */
function demandCloses(scan: Scan, pairs: Int32Array): void {
  Object.defineProperty(scan, "closes", {
    configurable: true,
    enumerable: true,
    get(this: Scan) {
      const built = closesFromPairs(pairs);
      Object.defineProperty(this, "closes", {
        configurable: true,
        enumerable: true,
        writable: true,
        value: built,
      });
      return built;
    },
  });
}

/** The wire projection a splice needs, built from a wasm scan's facts on first read. */
function lazyWire(scan: Scan): ScanWire {
  let delims: Delimiter[] | null = null;
  let heads: Head[] | null = null;
  let closes: [number, number][] | null = null;
  return {
    version: 1,
    text_length: scan.text.length,
    get delims(): Delimiter[] {
      return (delims ??= scan.delims);
    },
    comments: scan.recoveryComments,
    strictComments: scan.comments,
    raws: scan.raws,
    strings: scan.strings,
    contentGroups: scan.contentGroups,
    get closes(): [number, number][] {
      if (closes === null) closes = [...scan.closes];
      return closes;
    },
    get heads(): Head[] {
      if (heads === null) {
        // One node per head record, in the same order (`assembleScan`).
        heads = scan.nodes.map((node) => ({
          from: node.from,
          nameFrom: node.nameFrom,
          nameTo: node.nameTo,
          hash: node.hash,
          ctx: node.ctx,
        }));
      }
      return heads;
    },
    get frames(): Frame[] {
      return scan.frames;
    },
  };
}

function scanUncached(text: string): Scan {
  // One cache probe, one lex. This used to be `lexical(text)` followed by
  // `delimiters(text)`, which is the *same* cache probed a second time — four
  // full-string comparisons of a half-megabyte document each — and then a spread
  // of ten arrays into a copy of the lex that was already in hand.
  //
  // The copy was there for `delims`/`comments`, and on a balanced document —
  // every document that compiles, which is every document somebody is typing in
  // — `delimiters` answers out of the *strict* pass (see its comment: "Only a
  // mismatched closer/unwind asks for the recovery pass"). So on that path the
  // strict lex already is the lex this needs, and nothing is copied.
  //
  // An unbalanced document keeps the old split exactly: its nodes are assembled
  // from the strict facts, because a node tree is a description of the document
  // as written, while `delims`/`comments` come from the recovery pass because
  // they are what the bracket lint reads. `scan-oracle.json` pins that split.
  const entry = lexical(text);
  if (!entry.strict.needsRecovery) {
    const fresh = assembleScan(text, entry.strict, entry.strict.comments);
    LEX_OF.set(fresh, entry.strict);
    return fresh;
  }
  const recovery = recoveryLex(entry, text);
  // Nodes from the strict pass, delimiters from the recovery one: a node tree
  // describes the document as written, while the delimiter list is what the
  // bracket lint reads. `scan-oracle.json` pins the split.
  return assembleScan(text, { ...entry.strict, closers: recovery.closers }, recovery.comments);
}

/**
 * The scan of `text` from nothing, reading and writing no cache — the oracle
 * the incremental path is held to, and the scan of a string that is not a
 * document (`plaintext.ts::plainTextApart`).
 */
export function scanFromScratch(text: string): Scan {
  const strict = lexCore(text, { recover: false });
  if (!strict.needsRecovery) return assembleScan(text, strict, strict.comments);
  const recovery = lexCore(text, { recover: true });
  return assembleScan(text, { ...strict, closers: recovery.closers }, recovery.comments);
}

/** The recovery-mode lex of `text`, lexed at most once per cache entry. */
function recoveryLex(entry: { recovery?: Lex }, text: string): Lex {
  return entry.recovery ?? (entry.recovery = lexCore(text, { recover: true }));
}

// ---------------------------------------------------------------- an edit
//
// #238. A keystroke changes a few characters and the scan above re-lexed and
// re-assembled all of them: 23 ms at 634 KB, on the editor's own keystroke path
// (`ksav-lang.ts` decorates from `scan(text)` synchronously). Most of a
// document is the same document it was a keystroke ago, and `Resume` says why
// the lex of it is too: nothing crosses a newline at rest. So a miss whose
// text is the most recent scan's text with one region changed lexes from the
// last such newline before the change to the first one after it that the old
// lex also rested on, and takes the rest from the old scan — the prefix as the
// very same objects, the tail moved by the change's length.
//
// The answer is exactly the answer `scanUncached` gives, and that is the whole
// of the contract: `scanincremental.test.mjs` edits documents at random and
// compares every field. Anything this cannot splice — a document the strict
// lex calls unbalanced, which takes the recovery pass — goes the long way.

/**
 * Below this a whole scan is cheaper than finding the edit. Measured at the
 * crossover: a 16 KB document scans in well under a millisecond.
 */
const INCREMENTAL_FROM = 16_384;

/** The strict lex each scan was assembled from, for the next edit to resume. */
const LEX_OF = new WeakMap<Scan, Lex>();

/** The first index whose key is at least `at`, in a list sorted by key. */
function lowerBound<T>(items: readonly T[], at: number, key: (t: T) => number): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (key(items[mid]) < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const ident = (n: number) => n;

/** Old items keyed below `head`, then the window's, then old items keyed from `tail` on, moved. */
function splice<T>(old: readonly T[], mid: readonly T[], key: (t: T) => number, head: number, tail: number, move: ((t: T) => T) | null): T[] {
  const out = old.slice(0, lowerBound(old, head, key));
  for (const x of mid) out.push(x);
  for (let i = tail === Infinity ? old.length : lowerBound(old, tail, key); i < old.length; i++) {
    out.push(move ? move(old[i]) : old[i]);
  }
  return out;
}

function spliceLex(
  old: Lex,
  win: Lex,
  head: number,
  tail: number,
  delta: number,
  oldLen: number,
  newLen: number,
): Lex {
  const moved = delta !== 0;
  const range = <T extends Group>(g: T): T => ({ ...g, from: g.from + delta, to: g.to + delta });
  const ranges = <T extends Group>(a: T[], w: T[]) => splice(a, w, (g) => g.from, head, tail, moved ? range : null);
  // In closing order, as the lexer wrote it: the prefix's groups all closed
  // before the window's opened, and the tail's all after the window's closed.
  const closes = new Map<number, number>();
  for (const [o, c] of old.closes) {
    if (o >= head) break;
    closes.set(o, c);
  }
  for (const [o, c] of win.closes) closes.set(o, c);
  if (tail !== Infinity) for (const [o, c] of old.closes) if (o >= tail) closes.set(o + delta, c + delta);
  return {
    comments: ranges(old.comments, win.comments),
    raws: ranges(old.raws, win.raws),
    strings: ranges(old.strings, win.strings),
    contentGroups: ranges(old.contentGroups, win.contentGroups),
    closes,
    heads: splice(old.heads, win.heads, (h) => h.from, head, tail, moved
      ? (h) => ({ ...h, from: h.from + delta, nameFrom: h.nameFrom + delta, nameTo: h.nameTo + delta })
      : null),
    // **An unclosed frame's `close` is the text's length, not a position.** Every
    // frame is born with `close: n`, and one the lexer never closed keeps it. A
    // *prefix* frame kept from the old lex therefore still said the old length
    // after an edit that changed the document's length, while the same scan from
    // nothing said the new one — `scanincremental` caught it on `כך{` inside a
    // sentence, an unclosed prose brace (#405's sibling). Only the prefix: a
    // close recorded by the window or by the moved tail belongs to the new text,
    // where a real closer can stand exactly where the old length was.
    frames: spliceFrames(old.frames, win.frames, head, tail, delta, moved, oldLen, newLen),
    closers: splice(old.closers, win.closers, (x) => x >> 1, head, tail, moved ? (x) => x + 2 * delta : null),
    safe: splice(old.safe, win.safe, ident, head, tail, moved ? (x) => x + delta : null),
    stoppedAt: -1,
    needsRecovery: false,
  };
}

/** The three runs of `frames`, with the prefix's unclosed-end sentinel re-stamped. */
function spliceFrames(
  oldFrames: readonly Frame[],
  winFrames: readonly Frame[],
  head: number,
  tail: number,
  delta: number,
  moved: boolean,
  oldLen: number,
  newLen: number,
): Frame[] {
  const out: Frame[] = [];
  for (const f of oldFrames.slice(0, lowerBound(oldFrames, head, (f) => f.open))) {
    out.push(f.close === oldLen && oldLen !== newLen ? { ...f, close: newLen } : f);
  }
  for (const f of winFrames) out.push(f);
  if (tail !== Infinity) {
    for (let i = lowerBound(oldFrames, tail, (f) => f.open); i < oldFrames.length; i++) {
      const f = oldFrames[i];
      out.push(moved ? { ...f, open: f.open + delta, close: f.close + delta } : f);
    }
  }
  return out;
}

/**
 * `byStart`, built when first read: most keystrokes never look a node up by
 * its start, and a map of every node is a third of what a rescan would cost.
 */
function demandByStart(scan: Scan): void {
  Object.defineProperty(scan, "byStart", {
    configurable: true,
    enumerable: true,
    get(this: Scan) {
      const built = new Map<number, Node>();
      for (const n of this.nodes) built.set(n.from, n);
      Object.defineProperty(this, "byStart", { configurable: true, enumerable: true, writable: true, value: built });
      return built;
    },
  });
}

/** A tail node, moved. Its tree is rebuilt by `contain`; `options` are text and do not move. */
function moveNode(o: Node, delta: number): Node {
  const g = (r: Group): Group => ({ from: r.from + delta, to: r.to + delta });
  const bodies = o.bodies.map(g);
  const n: Node = {
    from: o.from + delta,
    to: o.to + delta,
    name: o.name,
    hash: o.hash,
    lang: o.lang,
    nameFrom: o.nameFrom + delta,
    nameTo: o.nameTo + delta,
    args: o.args && g(o.args),
    bodies,
    ctx: o.ctx,
    depth: 0,
    parent: null,
    children: [],
    role: o.role,
  };
  // In the order `classify` and `tableParts` write them, so a moved node has the
  // shape a fresh one has.
  if (o.level !== undefined) n.level = o.level;
  if (o.levelFixed !== undefined) n.levelFixed = o.levelFixed;
  if (o.titleGroups !== undefined) n.titleGroups = o.titleGroups === o.bodies ? bodies : o.titleGroups.map(g);
  if (o.listKind !== undefined) n.listKind = o.listKind;
  if (o.cols !== undefined) n.cols = o.cols;
  if (o.widths !== undefined) n.widths = o.widths;
  if (o.colsArg !== undefined) n.colsArg = g(o.colsArg);
  if (o.cells !== undefined) n.cells = [];
  if (o.options !== undefined) n.options = o.options;
  if (o.header !== undefined) n.header = o.header;
  if (o.span !== undefined) n.span = o.span;
  return n;
}

/**
 * The scan of `text`, from the most recent scan and a lex of only the part of
 * the document the edit could have changed — or null, to scan it whole.
 */
function rescan(text: string): Scan | null {
  if (text.length < INCREMENTAL_FROM) return null;
  const was = RESUME;
  const lex = was && LEX_OF.get(was);
  if (!was || !lex) return null;
  const old = was.text;

  // The edit: what is left between the longest common prefix and suffix.
  const room = Math.min(old.length, text.length);
  const delta = text.length - old.length;
  let p = 0;
  while (p < room && old.charCodeAt(p) === text.charCodeAt(p)) p++;
  // The suffix by native comparison of ever longer tails first: a keystroke
  // near the top would otherwise walk the whole rest of the document in a
  // `charCodeAt` loop, which is most of what a keystroke cost.
  let q = 0;
  for (let m = 16; ; m *= 2) {
    const a = p + m;
    const b = a + delta;
    if (a >= old.length || b >= text.length) break;
    if (b >= p && old.slice(a) === text.slice(b)) {
      q = old.length - a;
      break;
    }
  }
  while (q < room - p && old.charCodeAt(old.length - 1 - q) === text.charCodeAt(text.length - 1 - q)) q++;

  // From the last newline at rest before the edit; the newline itself is the
  // old lex's and stays in the prefix.
  const k = lowerBound(lex.safe, p, ident) - 1;
  const s = k >= 0 ? lex.safe[k] : -1;
  const win = lexCore(text, { recover: false }, { start: s + 1, stopFrom: text.length - q, oldSafe: lex.safe, delta });
  if (win.needsRecovery) return null;
  const head = s + 1;
  const tail = win.stoppedAt < 0 ? Infinity : win.stoppedAt - delta + 1;
  const strict = spliceLex(lex, win, head, tail, delta, old.length, text.length);
  remember({ text, strict });

  // Nodes: none crosses a newline at rest — a call's groups are closed and
  // only spaces and tabs sit between them — so the three runs are three
  // forests, and a tree rebuilt over each is the tree over all of them.
  const nodes = was.nodes.slice(0, lowerBound(was.nodes, head, (n) => n.from));
  const roots = was.roots.slice(0, lowerBound(was.roots, head, (n) => n.from));
  const mid = win.heads.map((h) => buildNode(text, h.from, h.nameFrom, h.nameTo, h.hash, h.ctx, strict.closes));
  contain(mid, roots);
  tableParts(text, mid);
  for (const n of mid) nodes.push(n);
  if (tail !== Infinity) {
    const from = lowerBound(was.nodes, tail, (n) => n.from);
    if (delta === 0) {
      for (let i = from; i < was.nodes.length; i++) nodes.push(was.nodes[i]);
      for (let i = lowerBound(was.roots, tail, (n) => n.from); i < was.roots.length; i++) roots.push(was.roots[i]);
    } else {
      const moved: Node[] = [];
      for (let i = from; i < was.nodes.length; i++) moved.push(moveNode(was.nodes[i], delta));
      contain(moved, roots);
      for (const n of moved) {
        if (n.cells) n.cells = n.children.filter((c) => c.role === "cell");
        nodes.push(n);
      }
    }
  }
  const fresh: Scan = {
    nodes, roots, comments: strict.comments, recoveryComments: strict.comments, delims: [],
    raws: strict.raws, strings: strict.strings, contentGroups: strict.contentGroups,
    byStart: new Map(), closes: strict.closes, frames: strict.frames, text,
  };
  demandByStart(fresh);
  demandDelims(fresh, strict, text);
  LEX_OF.set(fresh, strict);
  let mark = MARK_OF.get(was);
  if (!mark) MARK_OF.set(was, (mark = {}));
  EDIT_OF.set(fresh, { was: mark, head, tail: Math.min(tail, old.length), delta });
  return fresh;
}

/**
 * What an incremental scan is, said of the scan it was made from: the same
 * scan with the stretch `[head, tail)` of its text scanned again, and
 * everything from `tail` on moved by `delta`. Both ends are line starts, and no
 * call, comment or group crosses either.
 */
export interface ScanEdit {
  head: number;
  tail: number;
  delta: number;
}

/**
 * Which scan an edit was made from, by a mark and not by the scan: an edit
 * that held its scan would keep every version of the document alive behind the
 * newest one.
 */
const MARK_OF = new WeakMap<Scan, object>();
const EDIT_OF = new WeakMap<Scan, ScanEdit & { was: object }>();

/**
 * The edit that made `now` out of `was`, or null when it was not made from it
 * — scanned whole, or from some other scan.
 *
 * For whoever keeps something worked out from a scan (the writer's drawing):
 * what lies outside the stretch is the same in both, moved, so only the
 * stretch has to be worked out again.
 */
export function editBetween(was: Scan, now: Scan): ScanEdit | null {
  const edit = EDIT_OF.get(now);
  if (!edit || edit.was !== MARK_OF.get(was)) return null;
  return { head: edit.head, tail: edit.tail, delta: edit.delta };
}

/**
 * A string with its own characters, cut loose from the string it was sliced
 * out of.
 *
 * A slice is a window onto its parent in every engine this runs in, and the
 * parent here is the whole document. What is kept from one version of the
 * document to the next for as long as nobody types near it — a chip of the
 * writer's drawing (`ksav-lang.ts::redrawn`), a note of the index
 * (`notes.ts::indexAfter`) — would, holding a slice, hold that version's
 * text: a megabyte each, one for every paragraph edited since. Joining two
 * halves is the spelling that
 * copies in both V8 and JavaScriptCore: `(" " + s).slice(1)` lets go of the
 * parent in the first and not in the second.
 */
export function ownCopy(s: string): string {
  const half = s.length >> 1;
  return [s.slice(0, half), s.slice(half)].join("");
}

// ------------------------------------------------------------------- context
//
// `mode.ts` used to answer these by walking the document from character zero on
// every call — its own scanner, its own `(` rule, and the two disagreed. They
// are lookups over the frame list now, and there is no second opinion left to
// diverge.
//
// A lookup, not a walk. Frames arrive in the order they open, and two of them
// either nest or stand apart, so each has one frame it sits directly inside.
// With that worked out once per scan, the frames around a place are found by
// bisecting for the last one to open before it and climbing: the cost is the
// logarithm of the frame count plus the depth, where a walk from the top cost
// every frame before the place — and a caller asking about every node in a
// document paid that for each of them.

const PARENTS = new WeakMap<Scan, Int32Array | null>();

/**
 * For each frame, the index of the frame it sits directly inside, or -1.
 *
 * `null` when the frames do not nest. The lexer's stack cannot produce that,
 * but a scan can also arrive over the wire, where `hydrateScan` checks each
 * frame and not how two of them stand to each other — and an index that
 * assumed nesting would then answer wrongly where a walk answers rightly. The
 * check is the loop's own comparison, so it is made here rather than trusted.
 */
export function frameParents(scan: Scan): Int32Array | null {
  const hit = PARENTS.get(scan);
  if (hit !== undefined) return hit;
  const made = parentsOf(scan.frames);
  PARENTS.set(scan, made);
  return made;
}

function parentsOf(frames: Frame[]): Int32Array | null {
  const parent = new Int32Array(frames.length);
  // The innermost frame still open where the next one opens; its `parent`
  // chain is the rest of the stack.
  let around = -1;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (i > 0 && f.open <= frames[i - 1].open) return null;
    while (around >= 0 && frames[around].close < f.open) around = parent[around];
    if (around >= 0 && f.close > frames[around].close) return null;
    parent[i] = around;
    around = i;
  }
  return parent;
}

/**
 * The index of the innermost frame around `pos`, or -1.
 *
 * Half-open the way an editor needs it: a caret *at* a closer is still inside
 * the group, and a caret one past it is not. The last frame to open before
 * `pos` is found by bisection; if it has closed already, whatever holds `pos`
 * holds it too, so the answer is the first of its ancestors that has not.
 */
function frameAround(scan: Scan, parent: Int32Array, pos: number): number {
  const frames = scan.frames;
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].open < pos) lo = mid + 1;
    else hi = mid;
  }
  let i = lo - 1;
  while (i >= 0 && frames[i].close < pos) i = parent[i];
  return i;
}

/** The frames containing `pos`, outermost first. */
export function framesAt(scan: Scan, pos: number): Frame[] {
  const out: Frame[] = [];
  const parent = frameParents(scan);
  if (!parent) {
    for (const f of scan.frames) {
      if (f.open >= pos) break; // opens ascend, so nothing later can contain `pos`
      if (f.close >= pos) out.push(f);
    }
    return out;
  }
  for (let i = frameAround(scan, parent, pos); i >= 0; i = parent[i]) out.push(scan.frames[i]);
  return out.reverse();
}

/** Which of Typst's two worlds `pos` sits in. Top level is content. */
export function ctxAt(scan: Scan, pos: number): Ctx {
  const parent = frameParents(scan);
  if (parent) {
    const i = frameAround(scan, parent, pos);
    return i < 0 ? "content" : scan.frames[i].ctx;
  }
  let ctx: Ctx = "content";
  for (const f of scan.frames) {
    if (f.open >= pos) break;
    if (f.close >= pos) ctx = f.ctx; // the last one that contains `pos` is the innermost
  }
  return ctx;
}

// ------------------------------------------------------------------- windows
//
// What is on screen is a few dozen lines of a document that may be a thousand
// pages, and the things drawn over it — syntax colours, bidi isolates — are
// made again on every edit and every scroll. Each of them walked every call
// and every comment in the document and kept the few that touched the screen.
// Calls are in document order and nest, and comments are in document order and
// do not overlap, so the ones that touch a stretch are found by halving.

/**
 * Every call whose extent touches `[from, to]`, in document order.
 *
 * Two kinds: the calls that begin inside the stretch, which are a run of
 * `scan.nodes`; and the calls that began before it and have not ended — which
 * are the last call to begin before the stretch and its ancestors, because a
 * call that contains a place contains every call that begins before that place
 * and reaches it. Touching counts at both ends, the way a decoration that ends
 * where the screen begins still counts as on it.
 */
export function nodesAcross(scan: Scan, from: number, to: number): Node[] {
  const nodes = scan.nodes;
  // The first call that begins at or after `from`.
  let lo = 0;
  let hi = nodes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (nodes[mid].from < from) lo = mid + 1;
    else hi = mid;
  }
  const out: Node[] = [];
  for (let n: Node | null = lo > 0 ? nodes[lo - 1] : null; n; n = n.parent) {
    if (n.to >= from) out.push(n);
  }
  out.reverse();
  for (let i = lo; i < nodes.length && nodes[i].from <= to; i++) out.push(nodes[i]);
  return out;
}

/**
 * Every `[…]` group whose contents touch `[from, to]`, in document order.
 *
 * Groups nest, so — like calls — they are a run of the list that begins inside
 * the stretch, plus the groups already open where it begins. Those are the `[`
 * frames around `from`, and a frame that closes is one group.
 */
export function groupsAcross(scan: Scan, from: number, to: number): Group[] {
  const groups = scan.contentGroups;
  // The first group that begins at or after `from`.
  let lo = 0;
  let hi = groups.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (groups[mid].from < from) lo = mid + 1;
    else hi = mid;
  }
  const out: Group[] = [];
  for (const f of framesAt(scan, from)) {
    // `open + 1 < from`: one that begins exactly at `from` is in the run below.
    if (scan.text.charCodeAt(f.open) === 0x5b /* [ */ && f.open + 1 < from && scan.closes.get(f.open) === f.close) {
      out.push({ from: f.open + 1, to: f.close });
    }
  }
  for (let i = lo; i < groups.length && groups[i].from <= to; i++) out.push(groups[i]);
  return out;
}

/** Every one of `ranges` — in order, not overlapping — that touches `[from, to]`. */
export function rangesAcross<T extends { from: number; to: number }>(ranges: T[], from: number, to: number): T[] {
  // The first range that ends at or after `from`.
  let lo = 0;
  let hi = ranges.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid].to < from) lo = mid + 1;
    else hi = mid;
  }
  const out: T[] = [];
  for (let i = lo; i < ranges.length && ranges[i].from <= to; i++) out.push(ranges[i]);
  return out;
}

// ------------------------------------------------------------------ helpers

/**
 * The index of the delimiter matching the one at `at`, or null.
 *
 * The replacement for all ten private matchers. It costs a scan of the text
 * before `at` as well as after, because a `"` two lines up decides whether the
 * bracket in hand is structure or prose — which is exactly the context the
 * matchers that took only `(text, at)` could not have.
 */
export function matchGroup(text: string, at: number): number | null {
  return scan(text).closes.get(at) ?? null;
}

/**
 * Every bracket in `text` that is structure rather than prose, in order.
 *
 * The one thing `brackets.ts` needs and cannot get from the node tree: a node
 * tree is a description of a *balanced* document, and the whole job over there
 * is to describe an unbalanced one. So the balance judgement stays in that file
 * and the question of what counts as a bracket comes from here — which is the
 * split that had been missing, and it was not free. Its own scanner skipped
 * comments and nothing else, so on three documents the compiler accepts:
 *
 *   - `#הערה_זרם("a)b")[גוף]` — the `)` inside the string was read as a real
 *     closer, the lint reported a stray `)`, and the one-click heal **deleted
 *     the call's actual closing paren**;
 *   - `#הדגשה[סוגר \] בתוך]` — the escaped `]` was read as a closer and the heal
 *     deleted the real one;
 *   - `#f("x[y")[ok]` — a `[` inside a string was reported unclosed and a `]`
 *     appended at end of file.
 *
 * In each case a correct document was marked broken and the repair broke it,
 * and because `compile.ts` compiles the *healed* copy speculatively, the
 * preview was rendering the corrupted text.
 *
 * It is the same loop as the scan, with `recover` on — see `LexOpts`. It used to
 * be a second copy of it, and the copy had drifted: this one popped on any
 * closer and the scan ignored a mismatched one, so on `#f(] "רש"י ) עוד` the
 * lint and the renderer read the same sixteen characters in different modes.
 */
export type Delimiters = { delims: Delimiter[]; comments: Comment[] };

/**
 * The second full lex of the document, and — until this memo — the one with no
 * cache at all. `scan` sits a few hundred lines up with a four-slot value cache
 * and a `WeakMap` keyed on `Text`; `delimiters` is the *other* whole-document
 * lex (same loop, `recover`/`delims` on) and every caller re-ran it: a single
 * pause in typing lexed the document at least twice — compile's `analyze`, then
 * the bracket linter — plus once per fold or export. The same two layers apply
 * verbatim, and because every caller hands in the shared `docTextOf` string the
 * value probe below is a pointer compare that hits immediately.
 */
export function delimiters(text: string): Delimiters {
  const held = cachedScan(text);
  if (held) return { delims: held.delims, comments: held.recoveryComments };
  const entry = lexical(text);
  // Balanced documents use exactly the same lexical result as scan(). Only a
  // mismatched closer/unwind asks for the recovery pass used by the lint.
  const lex = entry.strict.needsRecovery ? recoveryLex(entry, text) : entry.strict;
  return { delims: delimsOfLex(lex, text), comments: lex.comments };
}

/** The delimiters of a CodeMirror document, paying for its text at most once. */
let DELIM_KEYED = new WeakMap<object, Delimiters>();

export function delimitersOf(doc: { toString(): string }): Delimiters {
  const key = firstOf(doc);
  const hit = DELIM_KEYED.get(key);
  if (hit) return hit;
  const fresh = delimiters(docTextOf(doc));
  DELIM_KEYED.set(key, fresh);
  return fresh;
}

/**
 * The per-depth index over one scan's nodes.
 *
 * Containment is the query, and it used to be answered by walking the whole
 * node list per call — 6.3 ms per caret move at 1,000 pages, growing faster
 * than the document (the audit's #157, measured through #159's fixture: ×5.8
 * cost for a ×4.3 document). Two facts make a cheap index:
 *
 *   - the scan's node list is in document order — `from` ascending, and among
 *     equal `from` the parent before the child, so **each depth level is
 *     sorted by `from` on its own**;
 *   - nodes at the same depth are disjoint and in order, so **at most one of
 *     them contains any position**.
 *
 * So the index is one bucket per depth, each sorted as the scan's own list
 * already is, built once per scan (a WeakMap keyed on the Scan — never on the
 * text, which is the expensive identity) and shared by every query. One
 * containment answer is a binary search plus one bounds check, and "the stack"
 * is the handful of levels that have an answer, collected from the deepest
 * outward.
 */
interface NodeIndex {
  /** Nodes at each depth. Level `d` is sorted by `from`; levels are disjoint. */
  levels: Node[][];
  maxDepth: number;
}

const NODE_INDEX = new WeakMap<Scan, NodeIndex>();

function nodeIndex(s: Scan): NodeIndex {
  let idx = NODE_INDEX.get(s);
  if (idx) return idx;
  const levels: Node[][] = [];
  for (const n of s.nodes) {
    // Growing by length leaves holes at depths a document never reaches, and
    // pushing into one is the same crash with a shorter trace.
    while (levels.length <= n.depth) levels.push([]);
    levels[n.depth].push(n);
  }
  const maxDepth = levels.length - 1;
  idx = { levels, maxDepth };
  NODE_INDEX.set(s, idx);
  return idx;
}

const BY_NAME = new WeakMap<Scan, Map<string, Node[]>>();

/**
 * Every call spelt with one of these names, in document order.
 *
 * "Where is `#הערות_בסוף` called" was asked by filtering the node list, once
 * per question: the lint for notes that are collected and never printed asked
 * four times, the deferred scan under it three times more, and the channel
 * declarations three after that — each a pass over every call in the sefer to
 * find a handful, or none. The calls of a scan by name are worked out in one
 * pass and kept with it, so a question costs what it finds.
 *
 * Whether a call has its `#` is the asker's to check: the names are what is
 * indexed, and a bare name inside an argument list is a call too.
 */
export function nodesNamed(s: Scan, names: readonly string[]): readonly Node[] {
  let byName = BY_NAME.get(s);
  if (!byName) {
    byName = new Map();
    for (const n of s.nodes) {
      const held = byName.get(n.name);
      if (held) held.push(n);
      else byName.set(n.name, [n]);
    }
    BY_NAME.set(s, byName);
  }
  let only: Node[] | null = null;
  let several: Node[] | null = null;
  const asked = new Set<string>();
  for (const name of names) {
    if (asked.has(name)) continue;
    asked.add(name);
    const held = byName.get(name);
    if (!held) continue;
    if (!only) only = held;
    else several = (several ?? only.slice()).concat(held);
  }
  if (!several) return only ?? [];
  // Each name's calls are in the scan's order already; two names' are not in
  // each other's. The scan's order is by `from`, and of two calls at one
  // offset the parent comes first.
  return several.sort((a, b) => a.from - b.from || a.depth - b.depth);
}

/** The node at this level containing `pos`, or none — one binary search. */
function atLevel(nodes: Node[], pos: number): Node | null {
  let lo = 0;
  let hi = nodes.length - 1;
  let ans: Node | null = null;
  // Rightmost `from <= pos`. Equal-from nodes are parent-first, so the last
  // match at this level is the one to bounds-check.
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (nodes[mid].from <= pos) {
      ans = nodes[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans && pos <= ans.to ? ans : null;
}

/** Every call containing `pos`, outermost first. */
export function stackAt(scan: Scan, pos: number): Node[] {
  const { levels } = nodeIndex(scan);
  const out: Node[] = [];
  for (let d = 0; d < levels.length; d++) {
    const n = atLevel(levels[d] ?? [], pos);
    if (n) out.push(n);
  }
  return out;
}

/** The innermost call containing `pos`. */
export function nodeAt(scan: Scan, pos: number): Node | null {
  const { levels } = nodeIndex(scan);
  for (let d = levels.length - 1; d >= 0; d--) {
    const n = atLevel(levels[d] ?? [], pos);
    if (n) return n;
  }
  return null;
}

/**
 * Is `pos` inside this call's body — including a body whose `]` has not been
 * typed yet?
 *
 * `node.to` cannot answer this, and the reason is a decision worth keeping: a
 * call whose argument list or body never closed is **head-only**, because a
 * half-typed mark must never be *acted* on (`review.ts` states the same rule as
 * "an unclosed mark is not a mark" — accepting one would remove text nobody
 * selected). A reader of *state* wants the other answer, though. A writer who has
 * typed `#הדגשה[של` is inside bold and every keystroke until the `]` is, which is
 * what the frame scan already says: a `[` with no closer stays open to the end of
 * the text. Reading `node.bodies` alone said no, so B showed unpressed on the
 * line where the writer was plainly bold (#247).
 *
 * The two are read together here, in one place: a closed body by its range, and a
 * single unclosed one by the bracket the scan itself would have used — after the
 * argument list, when there is one.
 */
export function inBody(scan: Scan, n: Node, pos: number): boolean {
  if (n.bodies.some((b) => pos >= b.from && pos <= b.to)) return true;
  // Bodies that exist and do not hold `pos` settle it: nothing about the text
  // makes the caret inside one of them.
  if (n.bodies.length > 0) return false;
  let at = skipSpaceTab(scan.text, n.nameTo);
  if (n.args != null) at = skipSpaceTab(scan.text, n.args.to + 1);
  else if (scan.text[at] === "(") return false; // an unclosed argument list is not a body
  return scan.text[at] === "[" && pos > at;
}

/** Is `pos` inside a comment? */
export function inComment(scan: Scan, pos: number): boolean {
  return scan.comments.some((c) => pos >= c.from && pos < c.to);
}

/**
 * The calls of a role that belong *directly* to this one — its own items or
 * cells, not those of a list nested inside it.
 */
export function childrenOfRole(node: Node, role: Role): Node[] {
  return node.children.filter((c) => c.role === role);
}

/** The whole `[…]` body a position sits in, if any. */
export function bodyAt(scan: Scan, pos: number): Group | null {
  const { levels } = nodeIndex(scan);
  // Innermost wins, so walk from the deepest level out; a level holds at most
  // one containing node, and its bodies are in order (only one can hold `pos`).
  for (let d = levels.length - 1; d >= 0; d--) {
    const n = atLevel(levels[d] ?? [], pos);
    if (!n) continue;
    for (const b of n.bodies) if (pos >= b.from && pos <= b.to) return b;
  }
  return null;
}

