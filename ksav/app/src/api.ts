// The backend contract, and the wire vocabulary it speaks.
//
// This file is the *what*: every shape one of the engine's answers arrives in
// (the audit's wire vocabulary), the two capability contracts (`Backend` for
// the engine, `Sources` for Girsa), and the two questions every module asks
// about them (`scanForBackend`'s caller-facing half and `sourcesOf`). The *how* —
// the three transports — is `transports.ts`; the two caches they share are
// `compilecache.ts`; the shared scan memo is `scanmemo.ts`.
//
// What none of them name anymore is the engine's services themselves. Routes
// and command names come from `services.gen.ts`, generated from the engine's own
// registry — because when they were spelled out here, the wasm one spelled
// `sefarim` in a way the worker had never heard of and nothing but a writer
// noticing could have found it.
//
// This file refuses to answer for: how any transport honours the contract
// (`transports.ts`), or the per-backend caches (`compilecache.ts`).

import type { GitOp } from "./services.gen";
import { type Scan, type ScanDocAnswer, type ScanDocRequest, type ScanWire } from "./spans";
import type { NotesAnswer, NotesRequest } from "./noteindex";

export interface DocConfig {
  font: string;
  size_pt: number;
  margin_cm: number;
  dir: "rtl" | "ltr";
  /**
   * The language the document is written in, as a BCP-47 tag.
   *
   * Empty means "follow the direction" — the engine reads `ltr` as English and
   * `rtl` as Hebrew. It matters because Typst hyphenates, shapes quotation marks
   * and names its own generated headings by language, so an English document
   * typeset as Hebrew gets no hyphenation and the wrong quotes.
   */
  lang?: string;
  numbering: boolean;
  /**
   * Justify paragraphs — half of one control.
   *
   * The other half is `text_align`, which holds the three edges and wins when it
   * says anything. `settings.alignChoice` / `alignSetup` are the only two places
   * that know the pair exists; everything else asks them.
   */
  justify: boolean;
  /** Where unjustified text sits: `right`, `center`, `left`, or `""` for "take `justify`". */
  text_align: string;
  line_spacing_em: number;
  para_spacing_em: number;
  first_line_indent_em: number;
  columns: number;
  /** Number every n-th line in the margin; 0 numbers none. */
  line_numbers: number;
  paper: string;
  /**
   * A page size in centimetres, when a named paper is not what is wanted.
   *
   * **Both or neither.** Typst's `width`/`height` override `paper` entirely, so
   * a width with no height would keep the named paper's height and produce a
   * shape nobody asked for — the engine reads them as a pair or ignores them.
   * Absent means *use `paper`*, which is what every document written before
   * these existed says.
   *
   * A sefer is routinely printed at a size no standard names — 17×24, 20×27 —
   * and until now the only answer was the nearest A-size and living with the
   * margins.
   */
  page_width_cm?: number;
  page_height_cm?: number;
  hebrew_numbering: boolean;
  header: string;
  footer: string;
  /**
   * Per-edge margins, in cm. Absent means "use `margin_cm`" — which is not the
   * same as zero, and is why these are optional rather than defaulted.
   *
   * `inner`/`outer` are relative to the **binding**, not to the paper: on a
   * two-sided document they swap sides every page, so the text block keeps the
   * same distance from the fold on both leaves. That is the whole reason they
   * are not called left and right.
   */
  margin_top_cm?: number;
  margin_bottom_cm?: number;
  margin_inner_cm?: number;
  margin_outer_cm?: number;
  /** Extra width on the inner margin alone — the strip the binding swallows. */
  gutter_cm?: number;
  /** Print on both sides: mirror the margins, allow verso/recto heads to differ. */
  two_sided?: boolean;
  /** Running heads for even (verso) and odd (recto) pages. Empty = use header/footer. */
  header_even?: string;
  header_odd?: string;
  footer_even?: string;
  footer_odd?: string;
  /** Where the running head sits. Only means anything once `two_sided` is on. */
  head_align?: "center" | "outside" | "inside";
  /**
   * Height in cm reserved at the foot of every page for the page-foot
   * apparatus. Absent = the engine decides from the document.
   */
  notes_region_cm?: number;
  /**
   * What happens when that reserve (or the document's own inline one) is
   * smaller than its foot regions declare: `"grow"` raises it, `"refuse"`
   * stops with both numbers, `"flow"` keeps it and lets entries continue.
   */
  reserve_overflow: string;
  /** The two ceilings on a `#כלול` expansion (#63). Below the soft one nothing is
   * said; above it the document is reported and still produced; above the hard
   * one the walk stops. The engine default applies until the editor offers a row
   * for it — see the plan. */
  max_lines_warn: number;
  max_lines_refuse: number;
  /** PDF metadata. Without a title the file opens nameless in every reader. */
  title?: string;
  author?: string;
  keywords?: string[];
  /** A PDF standard to enforce, spelled as Typst spells it: `a-2b`, `ua-1`, … */
  pdf_standard?: string;
  /**
   * The engine that prints the document (BACKENDS.md Q1). The preview is
   * always Typst; an export asks `/build`, which runs this one.
   */
  engine?: Engine;
  /** What an export does with a construct its engine cannot print (Q2). */
  unprintable?: Unprintable;
  /** Emit the PDF accessibility tree. On by default, as in Typst. */
  pdf_tagged?: boolean;
  /**
   * Keep a one-letter Hebrew word off the end of a line.
   *
   * Off by default, and that is a decision rather than an oversight: it changes
   * where lines break, so turning it on for every document ever written would
   * silently repaginate all of them.
   */
  prevent_orphans?: boolean;
  /**
   * One page, as tall as the sefer is — the digital output mode.
   *
   * **Overflow is impossible by definition** when the page grows: a note that
   * will not fit is a sentence about a page bottom, and this has none. Off by
   * default, because a sefer is a printed object and this is the other thing it
   * can be.
   */
  continuous?: boolean;
  /**
   * A companion volume — a channel at `מיקום: "קובץ"` — written as its own
   * file rather than bound behind the body.
   *
   * The same content either way, which is the point: the choice is made after
   * the sefer is written and changing it does not touch a note.
   */
  separate_volume?: boolean;
  /**
   * Which pages to export, `1,3,5-9`. A property of one export rather than of
   * the document, so it is set at the moment of exporting and never persisted.
   */
  pdf_pages?: string;
  /**
   * Take the vowel points off the printed page, leaving the source pointed.
   * Per-export, like `pdf_pages`, and never persisted.
   */
  strip_nikud?: boolean;
  /** Take the cantillation accents off the printed page. */
  strip_taamim?: boolean;
  /**
   * Replace sacred names on the printed page. The legacy one-word style is
   * `"he"` (the four-letter name as ה׳) or `"yod"` (as י״י), both with the
   * Elokim family as אלקים; empty leaves everything written. The granular form
   * is the five built-in rules — switched on one by one, each with a changeable
   * replacement — plus the writer's own "this becomes that" table. Per-export,
   * like `strip_nikud`, and never persisted.
   */
  shemos?: ShemosStyle | ShemosRules;
}

/** The legacy one-word sacred-name style: ה׳ or י״י. Empty means as written. */
export type ShemosStyle = "" | "he" | "yod";

/** One built-in sacred-name rule: on or off, and what it prints instead. */
export interface ShemosRule {
  /** True or absent-with-a-replacement switches the rule on; false keeps it off. */
  on?: boolean;
  /** What the name prints as. For `elokim` this replaces the letter He. */
  replacement?: string;
}

/** One pair of the writer's own replacement table. */
export interface PrintReplacement {
  from: string;
  to: string;
}

/**
 * The five built-in rules and the writer's replace table, all off by default.
 *
 * `adnus` is `אדני`, `elokim` the `אלהים` family, `shakai` is `שדי`, and
 * `tzevakos` is `צבאות` only after a divine name (`יהוה צבאות`); `צבאות` alone
 * is "armies" and is never touched. Ambiguous words such as `אל` are not rules.
 */
export interface ShemosRules {
  havayah?: boolean | ShemosRule;
  adnus?: boolean | ShemosRule;
  elokim?: boolean | ShemosRule;
  shakai?: boolean | ShemosRule;
  tzevakos?: boolean | ShemosRule;
  replace?: PrintReplacement[];
}

/**
 * Files that travel with the document on every compile.
 *
 * The engine has no file system — it may be a wasm module in this very tab — so
 * `#תמונה("logo.png")` can only work if the bytes are on the request. `data` is
 * base64, with or without a `data:` URL prefix.
 */
/**
 * One asset on a compile request.
 *
 * `hash` identifies the bytes; `data` (base64) is sent only when the engine is
 * not known to hold that hash already. An 8 MB image is ~11 MB of base64, and it
 * used to ride along on every keystroke-driven compile — so a hash-only entry,
 * resolved from the engine's content cache, is the difference between a tiny
 * request and an 11 MB one on every pause in typing.
 */
export interface RequestAsset {
  name: string;
  hash: string;
  /** base64; present only the first time the engine needs to see these bytes. */
  data?: string;
}

export interface RequestAssets {
  /** Images and other files the document refers to by name. */
  assets: RequestAsset[];
  /**
   * The other documents this one includes (`#כלול`), by title.
   *
   * Sent whole rather than by hash, unlike an image: a chapter is text the
   * writer is editing right now, so it changes on the very keystrokes that
   * trigger the compile and a content cache would miss every time.
   */
  parts?: { name: string; body: string }[];
  /** Extra fonts to make available for this compile. */
  fonts: RequestAsset[];
  /**
   * "html" asks for Typst's native HTML export instead of paged output, in
   * which case the result carries `html` rather than `pages_svg`/`pdf_base64`.
   */
  format?: "html";
  /**
   * Ask for the PDF as well as the previews.
   *
   * Off by default. The engine used to render a PDF on every compile and
   * base64 it into the response — around 300 KB per keystroke-triggered
   * preview, of which nothing on screen read a single byte. Only export and
   * print actually need it.
   */
  want_pdf?: boolean;
  /**
   * Ask for the assembled Typst source as well as the previews.
   *
   * Off by default, and for the same reason as `want_pdf`. The source is the 75 KB
   * prelude plus the document: of an 84 KB response for a one-page preview, 75 KB
   * was this, and the only thing that reads it is "export .typ", which compiles
   * for itself.
   */
  want_source?: boolean;
  /**
   * Ask which of the writer's lines printed on each page.
   *
   * Off by default, and the third flag with this shape. One preview asks for it:
   * the one following a source pane narrowed to a siman, which has to know which
   * pages that siman reached. The alternative was two `reveal` calls — a full
   * layout each, restated on every keystroke — so this rides on the layout that
   * has already happened. See `engine/src/pagelines.rs`.
   */
  want_lines?: boolean;
  /**
   * Ask what each note's marker printed as.
   *
   * Off by default, and the fourth flag with this shape. One surface asks for
   * it: the notes drawer, while it is open. It shares `want_lines`'s walk over
   * the laid-out frames and its re-parse of the source, so a document with both
   * on pays for the parse once. See `engine/src/notemarks.rs`.
   */
  want_markers?: boolean;
  /**
   * Ask what each page actually *says*.
   *
   * Off by default, and the fifth flag with this shape. One surface asks for
   * it: the find drawer, while it is searching the preview. It shares the walk
   * over the laid-out frames and the re-parse of the source with the two flags
   * above.
   *
   * The reason it is an engine answer at all rather than a client one is the
   * whole of the feature it serves: the printed page has words nobody typed — a
   * note's marker, a running head, an auto-numbered siman, an included chapter
   * — and searching the source string under the label "search the preview"
   * would be a different answer wearing the name of the one that was asked for.
   * See `engine/src/pagetext.rs`.
   */
  want_text?: boolean;
}

export const NO_ASSETS: RequestAssets = { assets: [], fonts: [] };

export interface Diagnostic {
  severity: "error" | "warning";
  /** What the writer reads. Bilingual, and about their command rather than
   *  Typst's type names — the engine rephrases it (`engine/src/diagnostics.rs`),
   *  so every backend and anything else talking to `/compile` gets the same
   *  sentence rather than depending on this front end to make it legible. */
  message: string;
  /** Typst's own words, for the details affordance. Never the message. */
  raw?: string;
  /** 1-based line **in the body that was sent**, which carries the custom-command
   *  preamble in front of the writer's document. `diagview.ts` subtracts it. */
  line?: number | null;
  /** 1-based column, counted in characters. */
  column?: number | null;
  /** The command this is about, when one can be named. */
  about?: string | null;
  /** The nearest real command name, when the one written does not exist. */
  did_you_mean?: string | null;
  /**
   * The included document this line came from, when the sefer is many files.
   *
   * `null` for the document the writer has open. Without it every error in a
   * twelve-chapter sefer reports a line number in a concatenation that exists
   * nowhere.
   */
  file?: string | null;
}

/**
 * A stretch of one file that printed on a page: 1-based lines, inclusive.
 *
 * `file` is the included document (`#כלול`) the lines belong to, or `null` for
 * the writer's own open document. It is not decoration: a page can hold the end
 * of one chapter and the head of the next, and without the name, lines 10–20 of
 * a chapter would be indistinguishable from lines 10–20 of the sefer that
 * included it.
 */
export interface LineRun {
  file: string | null;
  from: number;
  to: number;
}

/**
 * One printed line of one page: what it says, and where it came from.
 *
 * `y` is the baseline in points from the top of the page, which is what a hit
 * is revealed at. `file` and `line` are the source it can be traced back to,
 * and both are absent when it cannot be — a running head, a note's marker and
 * an auto-numbered siman are ink the writer never typed, and naming a nearby
 * line for them would put the caret in the wrong sentence with total
 * confidence.
 */
export interface PrintedLine {
  y: number;
  text: string;
  file?: string | null;
  line?: number | null;
}

/**
 * One marker the page printed, and where the prose it introduces begins.
 *
 * `marker` is the string as it was set — `1`, `א`, `1.` — so a numbering scheme
 * the prelude gains tomorrow arrives here with no work on this side. `at` is a
 * byte offset into the writer's own text; markers whose prose lives in an
 * included chapter are dropped by the engine, because that offset would mean
 * something else entirely in the document this client has open.
 */
export interface NoteMarker {
  marker: string;
  at: number;
}

export interface CompileResult {
  ok: boolean;
  /** Every page of the document, in order — filled in by `CompileCache` for any
   *  the engine left out because this client already had it. */
  pages_svg: string[];
  /** One fingerprint per page, naming what is at each position. The client keeps
   *  its pages under these names and sends them back on the next compile, and the
   *  preview compares them to decide which page nodes to touch. */
  pages_hash?: string[];
  pdf_base64: string | null;
  diagnostics: Diagnostic[];
  /** The assembled Typst source — empty unless `want_source` asked for it. */
  typst_source: string;
  /** Set only for a `format: "html"` request. */
  html?: string;
  /**
   * Which of the writer's lines printed on each page, one entry per page.
   *
   * Empty unless `want_lines` asked. A page reports *runs* rather than one
   * range because a running head repeats a heading from far above it, and a
   * page collapsed to a minimum and a maximum would claim to hold everything in
   * between. See `engine/src/pagelines.rs`.
   */
  pages_lines?: LineRun[][];
  /**
   * Every marker the layout printed, paired with the prose beside it.
   *
   * Empty unless `want_markers` asked. **Not a list of notes**: the engine has
   * no idea what a note is, and the pairs that belong to no note — the marker
   * printed in the prose, followed by the sentence it interrupts — are in here
   * too. `notes.markerFor` intersects them with the note bodies this client
   * already scanned. See `engine/src/notemarks.rs`.
   */
  note_markers?: NoteMarker[];
  /**
   * What each page says, in reading order, one entry per page.
   *
   * Empty unless `want_text` asked. Each line carries the source line it can be
   * traced back to, or nothing at all where the ink was not the writer's own
   * text — which is why a find drawer can offer to *edit* some printed hits and
   * only reveal the others. See `engine/src/pagetext.rs`.
   */
  pages_text?: PrintedLine[][];
  /** Hashes the client omitted bytes for but the engine did not hold; the client
   *  re-sends them. Absent from older engines, which is treated as "none". */
  missing_assets?: string[];
  /** The asset-cache protocol this engine supports. Absent on pre-SHA engines. */
  asset_cache?: "sha256";
}

/**
 * What the engine actually puts on the wire: a page is `null` when the client
 * said it already holds the page with that fingerprint.
 *
 * Deliberately not the shape the rest of the app sees. Everything downstream of
 * [`CompileCache`] gets a complete `pages_svg`, because a preview that has to
 * remember which of its pages are real is a preview that will one day draw a
 * `null`.
 */
/** The rendered pages and confirmed assets this client holds —
 * `compilecache.ts`. */


/**
 * The compile answer **as the engine sends it**, before the client expands it.
 *
 * `pages_svg` carries a `null` for every page the client said it already holds
 * (`have_pages`), so `(string | null)[]` is the wire and `string[]` is what a
 * caller sees — `compilecache` fills the holes from its own copy by
 * `pages_hash[i]` and answers `CompileResult`. Declaring the wire as `string[]`
 * and casting at the one reader was the one `as unknown as` in `src/` that
 * described a shape the engine really sends (`#221`).
 */
export interface WireCompileResult extends Omit<CompileResult, "pages_svg"> {
  pages_svg: (string | null)[];
}

export interface CommandDef {
  he: string;
  en: string;
  category: string;
  desc_he: string;
  desc_en: string;
  insert: string;
  /**
   * Still compiles, no longer offered.
   *
   * A command in documents cannot be deleted; a command that misleads cannot
   * keep a toolbar button. `הערה_על_הערה` is the case — it names the tiered
   * mechanism and is a cosmetic alias for a slightly smaller, slanted footnote.
   * Deprecated commands stay out of the toolbar, the Insert menu and the
   * palette, and keep working wherever they are already written.
   *
   * Optional because an older engine build does not send it.
   */
  deprecated?: boolean;
}

/**
 * One sefer in the catalogue the source index sorts by.
 *
 * `order` is its place in the traditional sequence — Tanach, then Shas in seder
 * order, then the poskim — and is the reason the index can put בבא בתרא after
 * בבא מציעא rather than before it.
 */
export interface SeferDef {
  canonical: string;
  kind: string;
  order: number;
  aliases: string[];
}

/** What `sefarim` answers: the catalogue, under the one key it travels in. */
export interface SefarimAnswer {
  sefarim: SeferDef[];
}

/**
 * The three answers that are a **list under a name** (#228).
 *
 * A body's one shape is an object (`Reply` in `engine/src/services.rs`), so a list
 * cannot be the answer itself — it is carried under the name of the thing it is.
 * These three were the lists that arrived as bare arrays, and the engine refused
 * them as "something that is not an object" from every transport: the toolbar had
 * no registry, and the Girsa handoff arrived nowhere, silently.
 *
 * Declared here rather than inline at the three `await`s, because the names are a
 * contract with `services.rs::relayed_list` — and `test/wire.test.mjs` reads these
 * keys against that literal, so a rename on one side goes red instead of becoming
 * an empty ribbon.
 */
export interface CommandList {
  commands?: CommandDef[];
}
export interface TemplateList {
  templates?: TemplateDef[];
}
export interface InboxList {
  inbox?: Arrival[];
}

/**
 * One template, as `engine/src/templates.rs` shapes it.
 *
 * **Re-exported, not re-declared.** This was a hand-written mirror of that
 * struct — the one Rust→TypeScript table with none of `facts.gen.json`'s
 * protection, which is §1 #8's finding: `facts.rs` says *"a value crossed a
 * language boundary as source text… so it stops crossing as text"*, and was
 * applied to four tables while this one went on being typed out.
 *
 * A field added in Rust never reached the client; a field renamed became
 * `undefined` at every use, silently, because the Rust value always wins on the
 * wire. `engine.gen.ts` generates it from the field names `facts.rs` measures by
 * serialising a real `Template`.
 *
 * `lang` is the language the body is written in: `"he"` or `"en"`. Loading a
 * template switches the document to the direction that goes with it — an English
 * letter set flush right is nobody's letter.
 */
import type { TemplateDef } from "./engine.gen";
export type { TemplateDef };

/** One word the checker does not recognise, positioned in the text it checked. */
export interface Misspelling {
  start: number;
  len: number;
  word: string;
  /** Which lexicon flagged it: "he" or "en". */
  lang?: string;
  suggestions?: string[];
}

export interface SpellResult {
  misspellings: Misspelling[];
  /** Both lexicons together. */
  lexicon_size: number;
  /** Per language, so the interface can name what it is actually checking
   *  rather than repeat a claim the engine might not be able to keep. */
  lexicon_sizes?: { he: number; en: number };
}

/**
 * What `suggest` answers: words near one the checker does not know.
 *
 * Its own interface rather than an inline one at the call site, because
 * `wire.test.mjs` compares the engine's answer against a *declared* shape and
 * an inline object type is not one it can find — the same reason `Told` and
 * `Linkified` are named (`#225`).
 */
export interface Suggestions {
  suggestions: string[];
}

/** A source that arrived from Girsa and is waiting for the cursor
 *  (spec.md §10.6). Already real Ksav markup: the packet is rendered in Rust
 *  the moment it lands, so there is no second renderer here to drift from it. */
export interface Arrival {
  /** Names this arrival while it is in flight, so a poll can acknowledge it. */
  id: string;
  markup: string;
  display: string;
  reference: string;
  /** A whole document handed over from Girsa's buffer, rather than a quote to
   *  drop in at the caret. The editor asks before replacing what is open. */
  whole: boolean;
}

/** One place a phrase turns up, as the library answered (spec.md §10.4). */
export interface Mekor {
  id: string;
  ref: string;
  /** The citation, printed by the library — the pen does not know what a
   *  siman is, and does not have to. */
  display: string;
  he_title: string;
  /** The words around the match, with the match in `[brackets]` and any elision
   *  shown as `…`. **Not the whole segment** — the largest in the corpus is
   *  1,275,307 characters, and this used to be all of it, cut to 90 characters
   *  from the start on arrival. See `girsa_search::snippet`. */
  shown: string;
  /** How long the whole segment is, so a window into it does not read as all of
   *  it. */
  characters: number;
  /**
   * Which characters of the place this citation actually is, if the library
   * said. Half-open, counted in the text as the reader was shown it; `to: null`
   * is *from there to the end*, which is what a highlight running off the last
   * word means.
   *
   * Optional because a Girsa older than `girsa-source` 0.5.1 does not send one,
   * and because a whole-se'if citation says so by saying nothing — `{from: 0,
   * to: null}` is the whole place and is written as no `תווים:` at all, which
   * is what every document written before the field existed already says.
   *
   * It is here because it was **structurally unreachable**: the field shipped in
   * the shared crate, the Rust door (`ksav_engine::source`) wrote it, and
   * `citation.ts` — the editor's own insertion path, and the *only* producer of
   * a citation on this side — had no way to express it. One feature, two doors,
   * one of them missing an argument.
   */
  range?: { from: number; to: number | null };
}

/** What Girsa says about a phrase. `total` first, because a phrase in four
 *  thousand places has no source — it has a language, and offering the first
 *  as "the mekor" would be an invention. */
export interface Mekoros {
  phrase: string;
  total: number;
  is_a_quotation: boolean;
  /** The one-line answer, in the library's own words. */
  said: string;
  places: Mekor[];
  error?: string;
}

/**
 * A point on a rendered page, in Typst points.
 *
 * Points rather than pixels, because that is the unit the page's own SVG
 * `viewBox` is written in — so the client converts with the drawn element's
 * width and nothing else, and neither zoom nor the fit-to-width setting can
 * make the two sides disagree about where something is.
 */
export interface PagePoint {
  /** 0-based, matching `pages_svg`. */
  page: number;
  x_pt: number;
  y_pt: number;
}

/** A place in the body that was sent: 1-based line, 1-based character column.
 *  The same convention as [`Diagnostic`], so the same preamble subtraction
 *  applies (`diagview.lineInDocument`). */
export interface BodySpot {
  line: number;
  column: number;
}

/** What `assemble` answers: the document as Typst, and anything `#כלול` could
 *  not resolve. No pages, because nothing was laid out. */
export interface AssembledSource {
  ok: boolean;
  typst_source: string;
  /**
   * The prelude module's text, and the name it goes by — sent only when the
   * request asked for the **compact** export (#130), empty otherwise.
   *
   * A compact export is a pair: the document, which `#import`s its prelude, and
   * this text, which is that prelude's bytes. The engine sends both from one
   * response so the two cannot be different documents, and the name is read
   * rather than spelled here, because a document importing `ksav.typ` while the
   * file beside it is called something else is exactly the failure the compact
   * option is meant to avoid.
   */
  prelude?: string;
  prelude_name?: string;
  diagnostics: Diagnostic[];
}

/** What an `assemble` request can ask for beyond the document itself. */
export interface AssembleOpts {
  /**
   * Send the prelude beside the document instead of inside it (#130).
   *
   * The self-contained file is still the default and still compiles on its own;
   * this is the answer for a writer who wants a `.typ` they can read.
   */
  compact?: boolean;
}

/* ── The seven shapes that crossed the wire undeclared ──────────────────────
 *
 * Each of these was an inline `{ text?: string; error?: string }` written at
 * one call site, or nothing at all. The 9 August report gave Girsa the wire row
 * — *"a generator catches a stale copy of a registry, never a wrong one"* — and
 * `test/wire.test.mjs` is the comparator this repository took from it: it reads
 * every `serde_json::json!` response literal in the engine and asks whether an
 * interface here declares its keys.
 *
 * A shape declared at one call site is a shape nothing can be compared against.
 * These are the declarations, and the fence covers all seventeen literals. */

/** Every response can be a refusal: `error_json` is a superset of the compile
 *  shape with an `error` on it, so *"a refusal never has to be told apart from
 *  the failure of the thing refused"* (`services.rs`). */
/**
 * `/mekoros` with `search: true`: Girsa's own search was brought up.
 *
 * The answer to *run that search* rather than *find that phrase*. It carries one
 * field and the editor ignores it — the errand is the point — but it has a name
 * so the wire comparator can hold the engine's literal against something. An
 * answer no interface describes is a shape nobody is checking (`#215`).
 */
export interface Opened {
  opened: boolean;
}

export interface Refusable {
  error?: string;
}

/** `jump`, `reveal` and `places`, when a picture the request only named by its
 *  hash is one the engine no longer holds: send the bytes and ask again. */
export interface AssetsGone {
  missing_assets: string[];
}

/** `jump`: where in the body a point on a page came from, and which file — the
 *  answer is `{}` when the point is not over any of the writer's own text. */
export interface Located {
  line: number;
  column: number;
  /** The included file the line came from, or null for the main document. */
  file: string | null;
}

/** What `places` answers: where a line of a part landed, and the first of them.
 *
 *  `places` is 1-based lines of the **expanded** body, ascending, so they read as
 *  a writer would read the document. `first` is always `places[0]` when the line
 *  is in a part at all, and `null` when it is in none — which is why it is a
 *  field and not something the caller derives. */
export interface Places {
  places: number[];
  /** `null` for a line that is in no part, which is a different answer from a
   *  line that is the main body. */
  first: number | null;
  file: string | null;
  line: number;
}

/** `reveal`: everywhere on the rendered pages one place in the body ended up. */
export interface Revealed {
  points: PagePoint[];
}

/** `linkify`: the same markup with the mareh mekomos turned into links. */
export interface Linkified {
  text: string;
}

/** `refresh`: every citation in a document as the library has it now
 *  (spec.md §10.2), with the two counts the panel draws its line from. */
export interface RefreshResult {
  quotes: Refreshed[];
  total: number;
  /** How many of them could not be refreshed. */
  trouble: number;
  /**
   * The citations whose place upstream re-segmented, and where each points now.
   *
   * A refresh already returned the *right words* for these — Girsa's `Open::at`
   * walks the corpus's redirect rows — and said nothing about the document
   * holding a name that only resolves because those rows exist on that machine,
   * against that shelf. A document is a file somebody emails.
   */
  moved: Moved[];
  /**
   * The document with those citations rewritten, or null when there is nothing
   * to offer.
   *
   * Offered, never applied: a mareh makom is the writer's sentence, and a
   * correction in somebody else's library silently changing what a document
   * *says* is the surprise spec.md §7.1 exists to avoid. A place that became
   * several is reported in `moved` and deliberately not rewritten — there is no
   * single new name to put, and inventing one would cite words nobody quoted.
   */
  retargeted: string | null;
}

/** What a refresh came back with: the rows, and what moved. */
export interface Refreshing {
  quotes: Refreshed[];
  moved: Moved[];
  retargeted: string | null;
}

/** One row of `girsa_ref::RedirectTable`: an old ref, and where it went. */
export interface Moved {
  from: string;
  to: string[];
}

/** `saved-here`: whether Girsa took the errand. False is an answer — Girsa not
 *  running is the ordinary case, not a failure. When it is false and the build
 *  has a loopback, `why` is what Girsa said. */
export interface Told {
  told: boolean;
  why?: string;
}

/** `clipboard-source`: a Girsa source packet on the clipboard, rendered to Ksav
 *  markup in Rust, or null for *there is no packet, paste as text*. */
export interface ClipboardSource {
  markup: string | null;
}

/** One place in a smart-navigation answer (#66). The library answers either
 *  with the words and how the citation prints, or with why it would not. */
export interface QuotePlace {
  /** The `girsa:` ref the place was asked for by. */
  ref: string;
  /** The citation as it prints, when the library answered. */
  display?: string;
  /** The words, when the library answered. */
  text?: string;
  /** Why the library would not answer this place. */
  trouble?: string;
}

/** How a piece of the query failed to name a place. */
export type QuoteUnreadWhy = "unknown" | "whichSefer" | "notOnShelf";

/** A piece of the query that named no place, and which way it failed. */
export interface QuoteUnread {
  text: string;
  why: QuoteUnreadWhy;
}

/** The question a daf with no masechet leaves open. */
export interface QuoteAsk {
  kind: "whichSefer";
  daf: string;
}

/** The markup for each amount of the source, rendered once in Rust. */
export interface QuoteForms {
  both: string;
  words: string;
  citation: string;
}

/**
 * What `quote` answers (#66): the places a free-form reference names, and the
 * markup for each amount of them the writer may insert.
 */
export interface QuoteAnswer {
  form: "one" | "blocks" | "combined";
  places: QuotePlace[];
  unread: QuoteUnread[];
  ask: QuoteAsk | null;
  forms: QuoteForms;
}

/** One row of `services`: the registry describing itself, so a caller can ask
 *  rather than keep a copy. Generated into `services.gen.ts` as well — this is
 *  the shape of what the engine puts on the wire, and that is the shape the
 *  build reads at compile time. Both, deliberately: the generator cannot tell
 *  you the original is wrong. */
// ---------------------------------------------------------------- version control
//
// The wire shapes of the one `git` service. They live here with `Mekoros` and
// `RefreshResult` because this file is where what-the-engine-puts-on-the-wire
// is written down; what to *do* about them — whether this build can ask at all,
// what a status amounts to — is `git.ts`.

/** One path git has something to say about. */
export interface GitFile {
  path: string;
  /** The index against HEAD: `M`, `A`, `D`, `R`, `?`, or `.` for unchanged. */
  staged: string;
  /** The working tree against the index, same alphabet. */
  worktree: string;
  kind: "ordinary" | "renamed" | "unmerged" | "untracked";
  /** Where a rename came from. */
  from?: string;
}

/** The document itself, which is what the drawer is actually about. */
export interface GitThis {
  path: string;
  /** Has this document ever been committed. Absent from `files` means either
   *  *unchanged and tracked* or *not in the repository at all*, and those are
   *  the opposite answer for a reader — so the engine asks separately. */
  tracked: boolean;
  staged: string;
  worktree: string;
  kind: GitFile["kind"];
}

/** Who git will record as the author.
 *
 * Both halves or nothing: `identity()` answers `{name, email}` when it has both
 * and `null` when it has either one alone, because a commit with half an
 * identity fails at git's own door with a lecture instead of here with a form.
 */
export interface GitWho {
  name: string;
  email: string;
}

export interface GitStatus {
  ok: boolean;
  /** The installed git's version. `null` is answered when there is none, and
   *  is the first thing the drawer says rather than the last thing it fails on. */
  git: string | null;
  /** The repository root, or `null` when the document is not inside one. */
  root: string | null;
  branch?: string | null;
  head?: string | null;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  detached?: boolean;
  /** Mid-merge: there is a `MERGE_HEAD`, and the writer has work to do. */
  merging?: boolean;
  files?: GitFile[];
  this?: GitThis | null;
  /** Who git will record as the author, or `null` when it has not been told —
   *  which is worth asking, because the alternative is a first commit failing
   *  with git's own nine-line lecture about `user.email`. */
  who?: GitWho | null;
  /** Which files `files` covers: the document alone, or the whole repository.
   *
   * Echoed from the request because the request may not have named one —
   * `gitui.ts` asks for `status` bare and the engine defaults to `file` — and a
   * panel drawing a subset it cannot name would be lying about the repository.
   * The `wire` test found it sent and undeclared (`#225`); it stays because a
   * caller that asks both scopes has to tell the two answers apart. */
  scope?: "file" | "repo";
  error?: string;
}

export interface GitCommit {
  hash: string;
  short: string;
  author: string;
  email: string;
  /** Unix seconds. */
  when: number;
  /** `HEAD -> main, origin/main`, as git formats it. */
  refs: string;
  subject: string;
}

export interface GitBranch {
  name: string;
  upstream: string | null;
  current: boolean;
  short: string;
  subject: string;
}

export interface GitRemote {
  name: string;
  url: string;
}

/**
 * Any answer from the `git` service.
 *
 * One shape for eighteen operations, because every one of them can also be a
 * refusal and the refusal shape is shared. `merged: false` with a `conflicts`
 * list is **not** a failure — see `engine/src/git.rs`.
 */
export interface GitAnswer extends GitStatus {
  commits?: GitCommit[];
  branches?: GitBranch[];
  remotes?: GitRemote[];
  /** The document at some commit, for `show`. */
  text?: string;
  /** git's own words. Never rephrased: "Permission denied (publickey)" is the
   *  one string a reader can search for. */
  said?: string;
  hash?: string | null;
  merged?: boolean;
  conflicts?: string[];
}

export interface ServiceRow {
  name: string;
  method: string;
  path: string;
  cost: string;
  nativeOnly: boolean;
}

/** The editor-facing portion of the Rust lexical scan service. */
export interface ScanResult extends ScanWire {
  /** Normal node assembly/classification over validated Rust lexical facts. */
  scan: Scan;
}

/**
 * Per-compile hints the two transports need for different reasons.
 *
 * `background` is the wasm build's answer to one worker, one queue: a background
 * layout or spell check marked this way is never posted while a foreground
 * compile is outstanding, so the writer's compile is not stuck behind work
 * nobody asked for. `signal` is the HTTP build's: a superseded compile is
 * aborted rather than left to occupy a server thread and one of the browser's
 * six connections until it finishes and its result is discarded. Each backend
 * uses the one it can act on and ignores the other — wasm-bindgen cannot yield
 * to abort mid-compile, and a browser tab has no worker queue to jump.
 */
export interface CompileOpts {
  background?: boolean;
  signal?: AbortSignal;
}

export type Engine = "typst" | "latex" | "context";
export type Unprintable = "stop" | "omit";

/** One construct the document's engine does not print as written. */
export interface BuildGap {
  kind: "refused" | "approximate";
  feature: string;
  detail: string | null;
  why: string;
  line: number;
  from: number;
  to: number;
}

/**
 * `/report`'s answer: the compatibility report — what each engine prints of
 * this document as written, and where it refuses or approximates
 * (`BACKENDS.md` §2). `portable` names the engines that refuse nothing; the
 * gaps under `engines` are the same rows `/build` reports for that engine.
 * Nothing is laid out to answer it.
 */
export interface CompatAnswer {
  portable: Engine[];
  engines: Record<Engine, BuildGap[]>;
}

/**
 * `/build`'s answer: the document printed by its own engine. `report` is there
 * whether or not the build succeeded — it is the reason a stopped build stopped.
 */
export interface BuildResult {
  ok: boolean;
  engine: Engine;
  unprintable: Unprintable;
  report: BuildGap[];
  pdf_base64?: string | null;
  /** The built PDF's pages as SVG, in page order (#273). */
  pages_svg?: string[];
  /** Why the PDF could not be turned into SVG pages, when it could not. */
  pages_error?: string | null;
  /** `format: "source"`: the files the engine reads — text, or bytes as base64. */
  files?: { name: string; text?: string; base64?: string }[];
  line_map?: number[];
  errors?: string[];
  /** Set when no installation of this engine was found: which one to offer. */
  install?: Engine;
  /** Packages the installation lacks (§8). */
  missing?: string[];
  passes?: number;
  cancelled?: boolean;
}

/** A construct the export format has no equivalent for, and what became of its text (#482). */
export interface DocxWarning {
  feature: string;
  detail: string;
  line?: number;
}

/** `/docx`'s answer: a real OOXML package (base64) and its warnings (#482). */
export interface DocxAnswer {
  ok: boolean;
  mime: string;
  docx_base64: string;
  warnings: DocxWarning[];
  /** The engine's refusal sentence when `ok` is false. */
  error?: string;
}

/** `/odt`'s answer: an OpenDocument package (base64) and its warnings. */
export interface OdtAnswer {
  ok: boolean;
  mime: string;
  odt_base64: string;
  warnings: DocxWarning[];
  error?: string;
}

/** `/epub`'s answer: an EPUB package (base64) and its warnings. */
export interface EpubAnswer {
  ok: boolean;
  mime: string;
  epub_base64: string;
  warnings: DocxWarning[];
  error?: string;
}

/** Where the TeX that `/build` uses came from (§8). */
export type TexSource = "ksav" | "texlive" | "miktex" | "nix" | "system";

/** Ksav's own TeX Live install, as the engine's job reports it. */
export type TexInstallState =
  | { state: "idle" }
  | { state: "running"; step: string; log: string[] }
  | { state: "done" }
  | { state: "failed"; error: string; log: string[] }
  | { state: "cancelled" };

/** What `/tex` answers: the TeX this machine has, and Ksav's own install. */
export interface TexStatus {
  /** The `lualatex` a build would run, or null when there is none. */
  found: string | null;
  source: TexSource | null;
  /** Packages that installation lacks. */
  missing: string[];
  /** The command that installs them, for the installation that was found. */
  fix: string | null;
  /** Where Ksav keeps its own TeX Live. */
  home: string | null;
  /** Whether Ksav's own TeX Live is installed. */
  own: boolean;
  size_mb: number;
  source_url: string;
  install: TexInstallState;
}

export type TexAction = "status" | "install" | "cancel" | "remove";

export interface OutlineRow {
  level: number;
  title: string;
  from: number;
  section: boolean;
}

export interface MarkSpan {
  cls: string;
  command: string;
  from: number;
  to: number;
  text: string;
}

export interface NumberedSpan {
  name: string;
  from: number;
  to: number;
  written: string;
  wanted: string;
}

export interface DeferredAnswer {
  refs?: unknown[];
  defs?: unknown[];
  region?: unknown;
  jump?: unknown;
  anchor?: number | null;
  body?: string | null;
}

export interface TagAnswer {
  tag: unknown;
}

export interface ValidityAnswer {
  valid: boolean;
  refusals: { key: string; asked: number; used: number }[];
  spec_refusals: { key: string; asked: string; used: string }[];
}

/** One unbalanced delimiter the engine's `brackets analyze` reports. */
export interface BracketProblem {
  kind: "unclosed" | "stray" | "unterminatedComment";
  /** Offset of the delimiter (or of the unterminated comment's opener). */
  pos: number;
  /** Which delimiter, for `unclosed` and `stray`. */
  ch?: string;
  /** What would close it, for `unclosed`. */
  closer?: string;
  /** The `#command` the opener belongs to, for a lint message. */
  cmd?: string | null;
  /** Where a missing closer belongs, for `unclosed`. */
  healAt?: number;
}

/** A list written in body brackets, as the engine's `brackets analyze` names it. */
export interface BracketList {
  from: number;
  to: number;
  name: string;
  text: string;
}

/** A structural child with no list or table around it, as `brackets analyze` names it. */
export interface BracketOrphan {
  from: number;
  to: number;
  name: string;
}
export interface BracketsAnswer {
  groups?: { opener: number; ch: string; closer: string }[];
  target?: number | null;
  problems?: BracketProblem[];
  edits?: { from: number; to: number; insert: string }[];
  healed?: string;
  orphans?: BracketOrphan[];
  lists?: BracketList[];
}

/** What `headingedit` can be asked (#444). */
export type HeadingEditOp =
  | "promote"
  | "demote"
  | "set-level"
  | "move"
  | "delete"
  | "unwrap"
  | "make"
  | "level-under"
  | "in-contents"
  | "toggle-in-contents"
  | "contents-depth"
  | "set-contents-depth"
  | "can"
  | "headings";

/** One heading, with where its command, its arguments and its title are. */
export interface HeadingRow {
  /** Range of the whole call. */
  from: number;
  to: number;
  /** Range of the title, inside the brackets. */
  bodyFrom: number;
  bodyTo: number;
  level: number;
  /** The prelude pins this level and no rewrite can change it (`#סימן`). */
  levelFixed: boolean;
  /** The command as written, so a rewrite keeps the document's language. */
  name: string;
  lang: "he" | "en";
  /** One past the command's name — where an argument list would start. */
  nameTo: number;
  /** Inside the `(…)`, when the call has one; null when it does not. */
  argsFrom: number | null;
  argsTo: number | null;
  /** Where this heading's section ends: the next same-or-higher heading or its container's close. */
  sectionEnd: number;
}

export interface HeadingEditAnswer {
  edit?: { text: string; caret: number } | null;
  level?: number;
  /** `in-contents`: whether this heading enters the table of contents. */
  inContents?: boolean | null;
  /** `contents-depth`: how many levels enter it, or null for every level. */
  depth?: number | null;
  /** `can`: whether the caret could run the operation named. */
  enabled?: boolean;
  /** `headings`: every heading in the document, in source order. */
  headings?: HeadingRow[];
}

/** `narrowing`: the span of the notes a scope takes, or the pinned note (#442). */
export interface NarrowingAnswer {
  span: Record<string, unknown>;
  length?: number;
}

/** `styles`: the custom styles a document defines, or the one at a caret (#442). */
export interface StylesAnswer {
  styles?: Record<string, unknown>[];
  style?: Record<string, unknown> | null;
  error?: string | null;
}

/**
 * `format`: a document in another dialect, or the result of reading one (#442).
 *
 * `body` and `dropped` are the import answers (Org or Word in); `text` is the
 * export answer (`ksav` out to Markdown, plain text or Org) and is echoed beside
 * `body` on an import. For `docx` in, the request's `text` is the `.docx` file's
 * bytes in base64 — the service is JSON, and a Word document is a zip of binary
 * (`engine/src/docx.rs`).
 */
export interface FormatAnswer {
  /** The envelope's verdict: `false` is a refusal, with the sentence in `error`. */
  ok?: boolean;
  error?: string;
  text?: string;
  body?: string;
  dir?: "rtl" | "ltr";
  dropped?: string[];
}

/**
 * What an import route hands back: the Ksav body, and what did not come across.
 *
 * Shared rather than per-format because one sentence reports the gaps for every
 * import route there is. The direction is not here: which way the prose runs is
 * the engine's answer (`direction`), asked of the converted text.
 */
export interface ImportResult {
  body: string;
  /** What was in the file and did not come across, for the writer to be told. */
  dropped: string[];
}

/** An edit a service decided, as the text it leaves and where the caret goes. */
export interface EditAnswer {
  text: string;
  caret: number;
  to?: number;
  change?: { from: number; to: number; insert: string };
}

/** One item of a list, as `listedit` reports it. */
export interface ListItemInfo {
  from: number;
  to: number;
  bodyFrom: number;
  bodyTo: number;
}

/** A list around a caret, as `listedit at` reports it. */
export interface ListInfoAnswer {
  from: number;
  to: number;
  argsFrom: number;
  argsTo: number;
  /** `bullets` | `numbered` | `hebrew` — what the list numbers with. */
  kind: string;
  /** The name it was written with, so a rewrite keeps its language. */
  name: string;
  lang: "he" | "en";
  /** Nesting depth among lists, 0 for one that is not inside another. */
  depth: number;
  indent: string;
  items: ListItemInfo[];
}

/** A list written in body brackets, and the same list as an argument list. */
export interface BracketListAnswer {
  from: number;
  to: number;
  name: string;
  text: string;
}

/** `listedit`: a list around a caret, or the edit an operation means (#444). */
export interface ListEditAnswer {
  list?: ListInfoAnswer | null;
  /** The item the caret is in, and its index in the list. */
  item?: { item: ListItemInfo; index: number } | null;
  enabled?: boolean;
  edit?: EditAnswer | null;
  lists?: BracketListAnswer[];
}

/** One cell of a table, as `tableedit at` reports it. */
export interface TableCellAnswer {
  from: number;
  to: number;
  body: string;
  header: boolean;
  /** How many columns it spans. */
  span: number;
}

/** The table around a caret, laid out, as `tableedit at` reports it. */
export interface TableInfoAnswer {
  from: number;
  to: number;
  argsFrom: number;
  argsTo: number;
  cols: number;
  rows: number;
  /** The declared track widths, or null when the columns are `auto`. */
  widths: string[] | null;
  options: string[];
  names: { table: string; cell: string; header: string; merge: string; cols: string };
  cells: TableCellAnswer[];
}

/** `tableedit`: the table around a caret and its grid (#444). */
export interface TableEditAnswer {
  table?: TableInfoAnswer | null;
  /** The cell the caret is in, or null between cells. */
  cellIndex?: number | null;
  row?: number;
  col?: number;
  /** Where `caret-in`, `step-cell` and `step-grid` say to go. */
  caret?: number | null;
  edit?: { text: string } | null;
  enabled?: boolean;
}

/** `structure`: which structure the caret is in and where it stands (#444). */
/** Where the caret stands in the structure it is in: which row, of how many. */
export interface StructureWhere {
  structure: string;
  row: number;
  rows: number;
  col: number;
  cols: number;
}

export interface StructureAnswer {
  structure: string | null;
  /** `near`: the position just inside the structure the caret stepped out of. */
  at?: number;
  where?: StructureWhere | null;
}

/** `commandedit`: a document command's rewrite of a range (#444). */
export interface CommandEditAnswer {
  text?: string;
  from?: number;
  to?: number;
  select?: [number, number];
  edit?: EditAnswer | { insert: string; caret: number } | null;
  node?: Record<string, unknown> | null;
  headings?: { from: number; level: number }[];
  lines?: number[];
}

/** `noteflow`: where a note goes, and what deleting one takes with it (#444). */
export interface NoteFlowAnswer {
  note?: Record<string, unknown> | null;
  inBody?: Record<string, unknown> | null;
  scope?: Record<string, unknown> | null;
  edit?: EditAnswer | null;
  select?: { anchor: number; head: number };
  hint?: string;
  hold?: boolean;
  /** `para-in-note`: whether the caret is inside a note body. */
  enabled?: boolean;
}

/** `insertedit plan-many`: one answer per snippet at the same caret. */
export interface InsertEditManyAnswer {
  results?: InsertEditAnswer[];
  ok?: boolean;
  error?: string;
}

/** `insertedit`: what a command or snippet becomes at the caret (#444). */
export interface InsertEditAnswer {
  command?: string | null;
  snippet?: string;
  lang?: string;
  /** `edge-at`: which edge the paragraph is already aligned to, or null. */
  edge?: "left" | "center" | "right" | null;
  result?:
    | { kind: "refuse"; reason: string }
    | { kind: "note"; pick: Record<string, unknown>; marker?: string }
    | { kind: "edit"; text: string; cursor: number }
    | { kind: "rewrite"; text: string; caret: number };
}

/** One heading in a base text's reference order (#64). */
export interface LinkedHeading {
  level: number;
  title: string;
  key: string;
  from: number;
  to: number;
  titleFrom: number;
  titleTo: number;
  levelFixed: boolean;
}

/** One place in a base text a commentary unit can be ordered by (#64). */
export interface LinkedReference {
  key: string;
  title: string;
  rank: number;
  /** Source range in the base text; -1 for an explicit order. */
  from: number;
  to: number;
  /** The place it ranks at: its marker's when it stands in a deferred footnote's body. */
  rankFrom: number;
  kind: "anchor" | "heading" | "explicit";
  level: number | null;
  inNote: number | null;
  path: LinkedHeading[];
}

/** A note of the base text, in source order (#64). */
export interface LinkedNote {
  index: number;
  from: number;
  to: number;
  command: string;
  channel: string;
  depth: number;
  parent: number | null;
}

/** A base text's reference order and its notes (#64). */
export interface LinkedOrder {
  references: LinkedReference[];
  notes: LinkedNote[];
  headings: LinkedHeading[];
}

/** One commentary unit as a sort reports it (#64). */
export interface LinkedUnit {
  index: number;
  from: number;
  to: number;
  key: string | null;
  source: "set" | "anchor" | "heading" | "none";
  rank: number | null;
  inScope: boolean;
  placed: number;
  moved: boolean;
}

/** One note as the combined document places and numbers it (#64). */
export interface LinkedPlannedNote {
  side: "base" | "commentary";
  unit: number | null;
  from: number;
  to: number;
  command: string;
  series: string;
  number: number;
  under: number | null;
  placement: "foot" | "end" | "unchanged";
}

/** One heading a transfer placed, with where it landed (#68). */
export interface LinkedPlacedHeading {
  from: number;
  to: number;
  level: number;
  title: string;
  baseFrom: number;
  baseTo: number;
  unit: number;
}

/** What a `linked` request may ask (#64, #68). */
export interface LinkedRequest {
  op: "base-order" | "explicit-order" | "sort" | "note-plan" | "transfer-headings" | "write-declaration";
  /** The commentary text, for `sort`, `note-plan` and `transfer-headings`. */
  commentary?: string;
  /** The document text, for `write-declaration`. */
  text?: string;
  /** The channel and declaration line to write, for `write-declaration`. */
  channel?: string;
  declaration?: string | null;
  /** The base text, or a list of titles for an explicit order. */
  base?: string | string[];
  /** The titles an explicit order is made of. */
  titles?: string[];
  options?: {
    scope?: { from?: number; to?: number };
    level?: number;
    linkers?: (string | null)[];
    levels?: number[];
    shift?: number;
    interweave?: "reserve" | "append";
    channel?: string;
    lang?: "he" | "en";
  };
}

/** What `linked` answers; which keys are present depends on the `op` (#64, #68). */
export interface LinkedAnswer {
  references?: LinkedReference[];
  notes?: LinkedNote[];
  headings?: LinkedHeading[];
  text?: string;
  moved?: number;
  units?: LinkedUnit[];
  unlinked?: LinkedUnit[];
  order?: LinkedOrder;
  interweave?: "reserve" | "append";
  channel?: string;
  base?: LinkedPlannedNote[];
  commentary?: LinkedPlannedNote[];
  declarations?: string[];
  inserted?: LinkedPlacedHeading[];
  skipped?: number;
  /** Whether `write-declaration` wrote or rewrote the declaration line. */
  declared?: boolean;
  error?: string | null;
}

export interface Backend {
  /** For the engine badge only; behaviour asks the capability flags below. */
  readonly kind: "server" | "wasm" | "desktop";
  /** This build has the Girsa half, so `sourcesOf` answers with a client. */
  readonly hasSources: boolean;
  /** This build queues a job marked `background` behind foreground work. */
  readonly background: boolean;
  /** This build reaches the machine: git, TeX, local files, the loopback. */
  readonly hasMachine: boolean;
  /** This build is the installed desktop shell rather than a served page. */
  readonly isDesktop: boolean;
  compile(body: string, cfg: DocConfig, assets?: RequestAssets, opts?: CompileOpts): Promise<CompileResult>;
  /**
   * The document as Typst source — prelude, page setup, chapters expanded —
   * without compiling it.
   *
   * "Export .typ" used to call `compile` with `want_pdf` **and** `want_source`
   * and throw everything away but the string: a full layout and a base64 PDF,
   * seconds of it on a sefer, to obtain a `format!` the engine does before it
   * lays anything out. Same bytes: the engine's two services read the request
   * through one reader and assemble through one function, and
   * `engine/tests/assemble.rs` asserts the two agree byte for byte.
   */
  assemble(
    body: string,
    cfg: DocConfig,
    assets?: RequestAssets,
    opts?: AssembleOpts,
  ): Promise<AssembledSource>;
  /**
   * Inverse search: what did the writer type, that printed here?
   *
   * `null` for a click that landed on something the writer did not type — a
   * margin, a running head, a note-band rule — and for a document that does not
   * currently compile. The caller leaves the cursor alone in every one of those
   * cases, which is why they need not be told apart.
   */
  /**
   * The document printed by **its own engine** — `cfg.engine` — rather than the
   * Typst preview. Native builds only: a browser tab has no TeX to run, and the
   * wasm build answers with a sentence saying so.
   */
  build(body: string, cfg: DocConfig, assets?: RequestAssets, format?: "pdf" | "source"): Promise<BuildResult>;
  /**
   * The compatibility report: which engines print this document as written,
   * and what each of the others refuses or approximates (`BACKENDS.md` §2).
   * It runs no engine and lays nothing out, so every target answers it.
   */
  report(body: string, cfg: DocConfig, assets?: RequestAssets): Promise<CompatAnswer>;
  /**
   * The document as a real Word package (`.docx`), written from the model.
   * `warnings` names what Word has no equivalent for; its text is kept.
   */
  docx(body: string, cfg: DocConfig, assets?: RequestAssets): Promise<DocxAnswer>;
  /** The document as an OpenDocument text (`.odt`), written from the model. */
  odt(body: string, cfg: DocConfig, assets?: RequestAssets): Promise<OdtAnswer>;
  /** The document as an EPUB book (`.epub`), written from the model. */
  epub(body: string, cfg: DocConfig, assets?: RequestAssets): Promise<EpubAnswer>;
  jump(body: string, cfg: DocConfig, at: PagePoint, assets?: RequestAssets): Promise<Located | null>;
  /**
   * Forward search: where on the page did this land?
   *
   * Several places, in page order: a note whose body is set in both a band and
   * an endnote list prints twice, and text in a running head prints on every
   * page. Empty when it printed nowhere.
   */
  reveal(body: string, cfg: DocConfig, at: BodySpot, assets?: RequestAssets): Promise<PagePoint[]>;
  /**
   * Every place a line of a part landed, in reading order (#82).
   *
   * The other direction again, and the question `reveal` cannot answer: a part
   * included twice prints twice, and a writer who wants to know *where* it
   * appears has one number from the engine and no way to ask for the others.
   *
   * **`first` is carried rather than left to the client to compute.** It is
   * `places[0]` by construction in the engine — the two share one predicate — and
   * a client that picked "the first of the list" would be reimplementing
   * *"first is reading order"* across a JSON boundary, which is where that rule
   * would drift. `first: null` means *"this line is in no part"*, which is a
   * different answer from a line that is the main body.
   */
  places(body: string, cfg: DocConfig, at: BodySpot, assets?: RequestAssets): Promise<Places>;
  /** Structural facts from the Rust scanner, for consumers that can await. */
  scan(text: string, opts?: { signal?: AbortSignal }): Promise<ScanResult>;
  /**
   * The stateful scan: open a document once, then send one edit at a time and
   * receive the changed window's facts to splice (#238).
   */
  scanDoc(req: ScanDocRequest): Promise<ScanDocAnswer>;
  /** The words a range prints, with the markup taken out (#373). */
  words(text: string, from?: number, to?: number, opts?: { signal?: AbortSignal }): Promise<string>;
  /**
   * The words of many ranges of one text, from one scan.
   *
   * The notes pane needs the words of every note in the sefer — a few thousand
   * of them. Asking once per note was a few thousand round trips per redraw;
   * this is one request with an answer per range.
   */
  wordsMany(
    text: string,
    ranges: readonly (readonly [number, number])[],
    opts?: { signal?: AbortSignal },
  ): Promise<string[]>;
  /** Which way the prose runs (#442). */
  direction(text: string): Promise<"rtl" | "ltr">;
  /** Where the headings are, in order (#442). */
  outline(text: string): Promise<OutlineRow[]>;
  /** Which ranges are the document's collected marks (#442). */
  marks(text: string): Promise<MarkSpan[]>;
  /** How the numbered series count (#442). */
  numbering(text: string): Promise<NumberedSpan[]>;
  /** The snippet with its series member continued from what precedes the caret (#442). */
  numberingContinue(text: string, pos: number, snippet: string): Promise<string>;
  /** Every series member renumbered to its place, and the caret moved by what changed (#442). */
  numberingResequence(
    text: string,
    caret?: number,
  ): Promise<{ text: string; caret?: number | null; changed: number }>;
  /** Where a deferred note's other half is (#442). */
  deferred(
    text: string,
    op: "scan" | "jump" | "anchor" | "body",
    pos?: number,
    name?: string,
  ): Promise<DeferredAnswer>;
  /** Which tag the caret is on or inside (#442). */
  tags(text: string, pos: number, op?: "at-opener" | "containing"): Promise<TagAnswer>;
  /** Whether a page setup is acceptable, and what was refused (#442). */
  validity(setup: Record<string, unknown>): Promise<ValidityAnswer>;
  /** What brackets enclose a caret, where move-out lands, what is unbalanced (#444). */
  brackets(
    text: string,
    op?: "enclosing" | "move-out" | "analyze",
    pos?: number,
    mode?: "innermost" | "outermost",
    structure?: boolean,
    echoHealed?: boolean,
  ): Promise<BracketsAnswer>;
  /**
   * Every heading rule: what promoting, demoting, moving, deleting, making or
   * unmarking a heading does, how deep the contents goes, and the level under
   * the caret (#444). `pos` is null for the two that read no caret.
   */
  headingEdit(
    text: string,
    pos: number | null,
    op?: HeadingEditOp,
    args?: Record<string, unknown>,
  ): Promise<HeadingEditAnswer>;
  /** Which note the caret is inside, or the span a notes scope takes (#442). */
  narrowing(text: string, op?: "notes" | "note", args?: Record<string, unknown>): Promise<NarrowingAnswer>;
  /** What the document's custom styles are, and which one a caret is in (#442). */
  styles(text: string, op?: "customs" | "at" | "name-error", args?: Record<string, unknown>): Promise<StylesAnswer>;
  /**
   * The document in another format, in or out (#442).
   *
   * For `from: "docx"`, `text` is the `.docx` file's bytes in base64: the one
   * service whose input is not text.
   */
  format(
    text: string,
    from: string,
    to: string,
    opts?: { markup?: boolean; parts?: { name: string; body: string }[] },
  ): Promise<FormatAnswer>;
  /** What Enter, Tab and Backspace mean in a list (#444). */
  listEdit(text: string, op: string, args?: Record<string, unknown>): Promise<ListEditAnswer>;
  /** What a table cell edit means, and what a row is (#444). */
  tableEdit(text: string, op: string, args?: Record<string, unknown>): Promise<TableEditAnswer>;
  /**
   * Which structure the caret is in (#444).
   *
   * `doc` is the editor document's key in the engine (#238): with it the answer
   * is read from the document's held scan and note index, without it the engine
   * builds both from the text.
   */
  structure(text: string, pos: number, op?: "at" | "near", doc?: string): Promise<StructureAnswer>;
  /** Which document commands a key may run over a range (#444). */
  commandEdit(text: string, op: string, args?: Record<string, unknown>): Promise<CommandEditAnswer>;
  /** Where a note goes when it is hung, moved or split (#444). */
  noteFlow(text: string, op: string, args?: Record<string, unknown>): Promise<NoteFlowAnswer>;
  /** What a command or snippet becomes at the caret (#444). */
  insertEdit(
    text: string,
    op: "plan-many",
    args?: Record<string, unknown>,
    opts?: { signal?: AbortSignal },
  ): Promise<InsertEditManyAnswer>;
  insertEdit(
    text: string,
    op: string,
    args?: Record<string, unknown>,
    opts?: { signal?: AbortSignal },
  ): Promise<InsertEditAnswer>;
  /**
   * Linked commentary (#64, #68): the reference order of a base text, a
   * commentary sorted into it, the note flow when the two are laid side by side,
   * and the base text's headings mirrored into the sorted units.
   */
  linked(req: LinkedRequest): Promise<LinkedAnswer>;
  /** The engine's note index for an open document, kept edit by edit (#238). */
  notes(req: NotesRequest): Promise<NotesAnswer>;
  /** Check text against both lexicons plus the writer's own words. */
  /**
   * `hebrew` chooses the halves of the bundled dictionary to check against —
   * `{modern, rabbinic}`, both on when it is omitted. It is part of the request
   * rather than a setting the engine reads, because there is one engine and four
   * combinations of a writer's preference, and the answer must be reproducible
   * from the request alone.
   */
  spell(
    text: string,
    userWords: string,
    suggest?: boolean,
    hebrew?: { modern: boolean; rabbinic: boolean },
  ): Promise<SpellResult>;
  /** Suggestions for one word — asked for only when a menu is opened. */
  suggest(
    word: string,
    userWords: string,
    hebrew?: { modern: boolean; rabbinic: boolean },
  ): Promise<string[]>;
  commands(): Promise<CommandDef[]>;
  /** The sefer catalogue, for citation autocomplete. The same list the source
   *  index sorts by, so what the editor offers and where the index files it
   *  can never be two different opinions. */
  sefarim(): Promise<SeferDef[]>;
  templates(): Promise<TemplateDef[]>;
  /**
   * Version control for the document at `path`.
   *
   * On `Backend` rather than beside `Sources`, and the difference is where the
   * capability actually lives. A build has a Girsa half or it does not, and
   * `sourcesOf` answers that once. Git is not a property of the build: the
   * question is whether *this document* has a place on disk, which a browser
   * tab never does and a desktop document only does once it has been saved.
   * `git.ts`'s `standing()` is that decision, it is made per document, and it
   * has three different answers to give a reader.
   */
  git(op: GitOp, path: string, extra?: Record<string, unknown>): Promise<GitAnswer>;
  /**
   * The TeX this machine has, and Ksav's own install of it: `status` asks,
   * `install` starts the download (it runs on in the engine; ask `status` to
   * follow it), `cancel` stops it, `remove` deletes Ksav's own copy. A browser
   * tab has no machine to install on, and the wasm build refuses.
   */
  tex(action: TexAction): Promise<TexStatus>;
  /** Read or rewrite the `.ksav` container without every client parsing it. */
  docfile(req: DocfileRequest): Promise<DocfileAnswer>;
}

/** The `.ksav` container service's request. */
export type DocfileRequest =
  | { op: "read"; text: string }
  | { op: "write"; original: string; body: string };

/** What reading a `.ksav` says: its body, whether it was wrapped, and the
 *  wrapper fields a compile request carries. */
export interface DocfileAnswer {
  wrapped: boolean;
  body: string;
  raw?: string;
  customCommands?: string;
  config?: Record<string, unknown>;
  assets?: unknown[];
  preambleNames?: string[];
  preambleLines?: number;
  text?: string;
}

/** One shared scan for lints, preview and export warnings —
 * `scanmemo.ts`. */


/**
 * Talking to Girsa — the sibling application, not the engine.
 *
 * These four were on `Backend` for as long as there was one implementation of
 * it. They do not compile anything: they are IPC with another program that may
 * simply not be running, or not exist on this platform. A browser tab has no
 * listener for Girsa to hand a source to, and cannot reach its loopback token,
 * which lives in a file only the two installed applications can read.
 *
 * `WasmBackend` therefore does not implement this at all, and that is the whole
 * point of the split. It used to implement it with four stubs — one of which
 * returned a sentence for a *reader* ("this works when Girsa is open beside
 * Ksav") from inside a transport, in Hebrew, to a caller that then ran it
 * through the error rephraser and showed a generic "failed" instead. Nothing
 * had failed. The build simply does not have the capability, and now it says so
 * by not claiming it: callers ask `sourcesOf(backend)` and get `null`.
 */
export interface Sources {
  /** Sources handed over by Girsa since the last ask. Drained, so asking twice
   *  does not insert the same quote twice. */
  /** @param took ids from the previous answer that are now in the document. */
  inbox(took?: string[]): Promise<Arrival[]>;
  /** Where is this phrase from? Asked of Girsa, which has the corpus. */
  mekoros(phrase: string, except?: string): Promise<Mekoros>;
  /** Nothing fitted: put the phrase in Girsa's search and bring it up. */
  searchInGirsa(phrase: string): Promise<void>;
  /** Turn the citations in a piece of prose into live refs — the certain ones
   *  only (spec.md §10.5). Comes back rewritten, or unchanged. */
  linkify(text: string): Promise<string>;
  /**
   * The Source Packet on the clipboard, if Girsa put one there.
   *
   * spec.md §10.2's Ctrl+C, from this end. Girsa writes the packet under a real
   * native clipboard format — taking eighty-six careful lines to do it, because
   * a webview can only write Chromium's *web custom format*, which no native
   * application can read — and nothing here read it, so that copy landed in an
   * editor that only ever took `text/plain`.
   *
   * It has to be asked of the engine rather than read off the `paste` event: a
   * paste exposes `text/plain`, `text/html` and files, and a custom native
   * format is not among them on any platform.
   *
   * `null` is the ordinary answer — the reader copied from a text editor — and
   * is not a failure. The caller pastes as text.
   *
   * What comes back is **markup**, not the packet: it is rendered in Rust by
   * `ksav_engine::source`, the same renderer the loopback arrivals go through,
   * so a quote that arrives on the clipboard and one that arrives over the
   * loopback are the same document. A second renderer here is what spec.md
   * §10.3 rules out.
   */
  clipboardSource(): Promise<string | null>;
  /**
   * Every citation in this document, as the library has it **now**
   * (spec.md §10.2).
   *
   * *Regenerate every quote against a corrected edition* is a promise about a
   * document rather than about a place, and this is the errand that performs
   * it: one call, one row per citation, in the order they appear.
   *
   * What comes back is **rows and not a rewritten file**, and that is the whole
   * design. A correction somebody else made silently changing the words in the
   * sefer you are writing is the one surprise this arrangement exists to avoid
   * — a correction is a claim somebody made, not a fact about the sefer. So the
   * writer sees what moved and says yes.
   *
   * A citation Girsa cannot look up comes back as a row with a reason in it;
   * the other thirty-nine still refresh, and that decision is made once, in the
   * library, rather than forty times here.
   */
  refresh(markup: string, style?: string, nikud?: boolean): Promise<Refreshing>;
  /**
   * Tell Girsa this document was saved here (spec.md §10.4).
   *
   * The other half of *standing on a passage, see which of your own documents
   * cite it*. Girsa's registry, its query and its tests were all built and
   * nothing ever sent it a path — so the query walked `personal/ksav/`, the
   * documents written in Girsa's **own toy editor**, and a `.ksav` written in
   * the real Ksav answered *nothing cites this*.
   *
   * There is nowhere for Girsa to walk instead: a reader's documents live
   * wherever they keep documents, and a library application has no business
   * enumerating a disk. So the pen tells it.
   *
   * A path and a name — never the text. Girsa reads the file itself and caches
   * the refs against its modification time; sending the body would be a second
   * copy of one document with no owner between them.
   *
   * `false` means the library is not open, which is **not** an error: a save
   * must never fail because the sibling application is closed.
   */
  savedHere(path: string, name?: string, forget?: boolean): Promise<boolean>;
  /**
   * The shelf's text for a free-form reference — smart navigation (#66).
   *
   * One box, one query: `berachos 2a`, `ברכות ב א`, `rambam hilchos teshuva
   * 3:4`, `mishnayos peah 1:2`, and a list of them. The engine parses it, turns
   * each place into the ref the library knows, and asks Girsa's `/quote` for
   * the words. The answer carries each place for the preview and the three
   * amounts of markup — words and citation, the words alone, the citation
   * alone — so the writer chooses each time how much goes in.
   *
   * Rejects when the engine refuses the request itself; a place the library
   * would not answer for travels in `places[].trouble`, so one bad member of a
   * list does not lose the others.
   */
  quote(query: string, style?: string): Promise<QuoteAnswer>;
}

/** One citation, as the library has it now. */
export interface Refreshed {
  /** The place. */
  ref: string;
  /** The citation as it prints today. */
  display: string;
  /** The words today. */
  text: string;
  /** Why this one could not be refreshed, if it could not. */
  trouble?: string | null;
}

/**
 * The Girsa half of a backend, or `null` if this one has no such half.
 *
 * One test, in one place, so that "can I reach Girsa" is never four separate
 * `typeof b.mekoros === "function"` checks that drift apart.
 *
 * # It consolidated four drifting checks into one wrong one
 *
 * The test was `typeof s.inbox === "function"`, and `inbox` is defined on the
 * shared `ServiceClient` base — so it was **always** true. Every browser build
 * claimed a Girsa half it cannot have, and `t("girsaNeedsApp")` — the sentence
 * that tells a reader why source-finding is not available in a tab — sat
 * unreached.
 *
 * The test that should have caught it asserted the opposite. `services.test.mjs`
 * wrapped the Girsa rows in a `try/catch` under the comment *"`WasmBackend` has
 * no `Sources` half — a tab cannot reach the loopback — so the three Girsa
 * services have no method here. **That is the design.**"* It is not: the methods
 * are on the shared base, nothing throws, the `catch` was dead, and nothing
 * anywhere asserted absence. The comment was stale on the count as well — it
 * said *three* where the registry has six.
 *
 * # Keyed on the registry, which already knew
 *
 * `SERVICE.inbox.nativeOnly` is generated from `services.rs`'s own `Reach`
 * column. A build that cannot reach the loopback is a fact about the *build*,
 * and the one place that knows which services need it is the table that
 * declares them.
 *
 * A method check is still made beside it, because a backend could legitimately
 * be missing the half for a second reason — and a `typeof` that is redundant is
 * cheaper than a `typeof` that is missing.
 */
/**
 * A backend seen by a caller who only holds `Backend`: the half this build may
 * or may not include, plus the one field every backend has.
 *
 * The required field is what makes the annotation work. `Partial<T>` alone is a
 * *weak type* — every member optional — and TypeScript refuses to assign
 * `Backend` to it for having nothing in common, which is why the old code
 * reached for `as (Backend & Partial<T>)` and then had to duck-type the members
 * it had just claimed. A required `kind` makes the assignment legal and the
 * optional half readable.
 */
type Probe<T> = Partial<T> & { readonly kind: Backend["kind"] };

function isSources(b: Backend | undefined): b is Backend & Sources {
  return !!b?.hasSources;
}

export function sourcesOf(b: Backend | undefined): Sources | null {
  return isSources(b) ? b : null;
}

/**
 * The writer's dictionary as a **file**, and how to write it back (B29).
 *
 * The second capability that only one build has, and the second one the editor
 * used to discover by duck-typing — `typeof (backend as { dictionary?: …
 * }).dictionary`, with the answer's shape written out inline a second time.
 * `main.ts` then re-declared what `TauriBackend` already answers, which is how a
 * capability acquires two spellings and no contract (`#221`).
 *
 * It is not a service and cannot be one: it reads a path. A browser tab has no
 * filesystem to put a dictionary in, so the capability is the build's, exactly
 * like `Sources` — a caller asks `dictionaryOf(backend)` and gets `null`.
 */
export interface KeptDictionary {
  /** The file as it stands, or `""` when there is no file yet. */
  text: string;
  /** Write it back. Rejects rather than resolving on a failed write. */
  write: (text: string) => Promise<void>;
  /** Where it lives, for the notice that says the words came across. */
  where: string;
}

export interface Dictionary {
  dictionary(): Promise<KeptDictionary>;
}

/** The dictionary half of a backend, or `null` if this one keeps none. */
export function dictionaryOf(b: Backend | undefined): Dictionary | null {
  const d: Probe<Dictionary> | undefined = b;
  return d && typeof d.dictionary === "function" ? (d as Dictionary) : null;
}

/** The three transports and the shared parse helpers under them —
 * `transports.ts`. */


