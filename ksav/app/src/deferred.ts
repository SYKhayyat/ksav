// Deferred note bodies: the marker inline, the prose gathered at the end.
//
// The engine half is thirty lines (#הערה_בשם / #גוף_הערה in ksav.typ). This is
// the half that makes it worth having. org-mode's footnotes are pleasant not
// because `[fn:1]` is a nice syntax — it isn't — but because Emacs will jump
// between the marker and the prose, create the one from the other, and never
// make you name anything. Without that, deferring a body just means scrolling.
//
// So this module is the editing model:
//
//   - **jump**, bidirectional. On a marker, go to its prose. On the prose, go
//     back to the marker. One key, and it knows which way it is going.
//   - **create**, from either end. A marker with no body, or a body with no
//     marker, becomes the pair — with a name generated for you.
//   - **exile and recall**. Take an inline `#הערה[…]` you already wrote and
//     send its prose to the end, leaving a marker; or pull it back. This is the
//     migration path for every document that already exists, and probably the
//     thing anyone reaches for daily.
//   - **lint**. Deferring introduces exactly two new ways to be wrong — a
//     marker with no body, a body no marker points at — and both are silent on
//     the page. They are not silent here.
//
// Pure and dependency-free (text in, findings and edits out), for the same
// reason: it can be tested without a browser. The CodeMirror
// wiring is in `deferred-editor.ts`.

import { headings, sectionAt, sectionEnd, type HeadingInfo } from "./headings";
import {
  assertScanText,
  commandAt,
  nameEnd,
  nodesNamed,
  langOf,
  scan as scanSpans,
  splitArgsRaw,
  type Scan as SpanScan,
} from "./spans";
import {
  DEFAULT_NOTE_KIND,
  DEFER_BODY_COMMANDS,
  DEFER_REF_COMMANDS,
  DEFER_REGION_COMMANDS,
  NOTE_BODY_COMMANDS,
} from "./note-commands";
import * as runtime from "./runtime";

// ---------------------------------------------------------------- the commands
//
// The three name lists live in `note-commands.ts` with every other answer to
// "which commands are what", because prose mode kept a second copy of these
// two and the notes pane kept none at all.

/** `#הערה_בשם(…)` — a marker whose body is defined elsewhere. */
const REF_NAMES = DEFER_REF_COMMANDS;
/** `#גוף_הערה(שם)[…]` — the body of a deferred note. */
const DEF_NAMES = DEFER_BODY_COMMANDS;
/** `#גופי_הערות[…]` — the optional region the bodies are filed in. */
const REGION_NAMES = DEFER_REGION_COMMANDS;

/**
 * The note commands an inline body can be exiled *from*.
 *
 * Every one of these takes its body as the last positional argument, which is
 * what lets `#הערה_בשם` stand in for any of them. A command not on this list is
 * not one this module will rewrite — it would be guessing about the shape of
 * something it does not understand.
 *
 * That shape claim *is* the membership rule of `NOTE_BODY_COMMANDS`, so this is
 * an alias rather than a second list. It was the second list until the copy in
 * `notes.ts` drifted out of the English wave and took the notes pane with it;
 * see the head of `note-commands.ts`.
 */
export const NOTE_COMMANDS: readonly string[] = NOTE_BODY_COMMANDS;

/** The command a bare `#הערה_בשם("א")` stands for — its `סוג` default. */
const DEFAULT_KIND = DEFAULT_NOTE_KIND;

/**
 * A deferred pair is written in the language of the note it stands for.
 *
 * Every rewrite here used to emit `#הערה_בשם` and `#גוף_הערה` whatever it was
 * handed, so exiling a `#fnote` out of an English document wrote two Hebrew
 * commands into it and recalling it brought back `#הערה`. The page is
 * identical — the prelude aliases both — and that is exactly what makes it the
 * quiet kind of wrong: the document the writer reads stops being the language
 * they chose. Same rule as `tierCommand` and `setStyleArgs`, for the same
 * reason.
 */
type Lang = "he" | "en";

/**
 * The two spellings of one command, from the list rather than typed again.
 *
 * Written out here first, and `deferrednotes.test.mjs` turned red on the spot —
 * which is the whole argument for a prohibition that sweeps source rather than
 * a comment asking nicely.
 */
function byLang(names: readonly string[]): Record<Lang, string> {
  return {
    he: names.find((n) => langOf(n) === "he") ?? names[0],
    en: names.find((n) => langOf(n) === "en") ?? names[0],
  };
}

const REF_WORD = byLang(DEFER_REF_COMMANDS);
const DEF_WORD = byLang(DEFER_BODY_COMMANDS);
/** `סוג:` / `kind:` — the app's half of the prelude's `_en_params` table. */
const KIND_ARG: Record<Lang, string> = { he: "סוג", en: "kind" };

// ---------------------------------------------------------------- scanning

/** A `#הערה_בשם(…)` marker. */
export interface Ref {
  name: string;
  /** The whole call, `#` included. */
  from: number;
  to: number;
  /** The name argument's text, for a precise squiggle. */
  nameFrom: number;
  nameTo: number;
  /** The `סוג:` argument, or null when the note takes the default layout. */
  kind: string | null;
  /** Everything in the argument list except the name and `סוג:`, verbatim. */
  rest: string;
  /** Which spelling the marker was written in, so a rewrite keeps it. */
  lang: Lang;
  /**
   * Written with a leading `#`.
   *
   * False inside an argument list, where Typst is already in code and a `#` is a
   * syntax error. A rewrite has to put the marker back the way it found it.
   */
  hash: boolean;
}

/** A `#גוף_הערה(שם)[…]` definition. */
export interface Def {
  name: string;
  from: number;
  to: number;
  nameFrom: number;
  nameTo: number;
  /** The body group's contents (excluding its brackets). */
  bodyFrom: number;
  bodyTo: number;
  /** Which spelling the definition was written in. */
  lang: Lang;
  /** Written with a leading `#` — see `Ref.hash`. */
  hash: boolean;
}

export interface Scan {
  readonly refs: readonly Readonly<Ref>[];
  readonly defs: readonly Readonly<Def>[];
  /** The `#גופי_הערות[…]` region, when the document has one. */
  region: { from: number; to: number; innerFrom: number; innerTo: number } | null;
}

// The closer map comes from `spans.ts`, which is context-aware: a gershayim
// inside a `[…]` body is an ordinary character (רש"י, שו"ע) and a `"` inside
// `(…)` opens a real string. The private matcher it replaces had to pick one
// rule for both and picked the first, so `#הערה_בשם("א)ב")` could not be read.

/** Skip spaces and tabs (not newlines: a call's groups sit on its own line). */
function skipSpace(text: string, i: number): number {
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
  return i;
}

/** `"א"` → `א`; `[א]` → `א`; anything else → itself, trimmed. */
function unquote(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') return s.slice(1, -1);
  if (s.length >= 2 && s[0] === "[" && s[s.length - 1] === "]") return s.slice(1, -1).trim();
  return s;
}

/** Is `arg` a named argument, and if so which name? */
function argName(arg: string): string | null {
  let i = 0;
  while (i < arg.length && /\s/.test(arg[i])) i++;
  const e = nameEnd(arg, i);
  if (e === i) return null;
  let j = e;
  while (j < arg.length && /\s/.test(arg[j])) j++;
  return arg[j] === ":" ? arg.slice(i, e) : null;
}

/** The fields a deferred marker's argument list carries, in its own coordinates. */
interface RefArgs {
  name: string | null;
  /** Offset of the name inside the argument list. */
  at: number;
  /** The name as written, trimmed. */
  bare: string;
  kind: string | null;
  rest: string[];
}

/** The paren form of a marker: the first positional argument is the name. */
function parseRefArgs(inner: string): RefArgs {
  let nameArg: { text: string; at: number } | null = null;
  let kind: string | null = null;
  const rest: string[] = [];
  for (const g of splitArgsRaw(inner, 0, inner.length)) {
    const a = inner.slice(g.from, g.to);
    if (a.trim() === "") continue;
    const named = argName(a);
    if (named === "סוג" || named === "kind") {
      kind = a.slice(a.indexOf(":") + 1).trim();
    } else if (named === "שם" || named === "name") {
      nameArg = { text: a.slice(a.indexOf(":") + 1), at: g.from + a.indexOf(":") + 1 };
    } else if (!named && !nameArg) {
      nameArg = { text: a, at: g.from };
    } else {
      rest.push(a.trim());
    }
  }
  if (!nameArg) return { name: null, at: 0, bare: "", kind, rest };
  const lead = nameArg.text.length - nameArg.text.trimStart().length;
  const bare = nameArg.text.trim();
  return { name: unquote(bare), at: nameArg.at + lead, bare, kind, rest };
}

/**
 * The name and layout a deferred marker's argument list carries.
 *
 * `scan` reads the same fields through the same `parseRefArgs`. This is how a
 * caller holding a marker's arguments but not the whole document (prose mode)
 * asks, rather than parsing the list a second time with its own regexes (#304).
 */
export function markerFields(inner: string): { name: string; kind: string | null } {
  const f = parseRefArgs(inner);
  return { name: f.name ?? inner.split(",")[0].trim(), kind: f.kind };
}

/** Find `#name` occurrences that are real calls, outside comments. */
/**
 * Where each of these commands is called, and whether it was written with a `#`.
 *
 * **Through `spans.ts`, because a call in code mode has no `#`.** This used to
 * walk the text for `#` and take the name after it, which is right for prose and
 * blind everywhere else: inside `#רשימה(…)` or `#טבלה(…)` the caret is already
 * in code, where a leading `#` is a syntax error — so `insertionAt` correctly
 * writes `הערה_בשם("1")` bare, and every deferred surface then could not see it.
 *
 * What that cost, and it is not cosmetic: a note written between two list items
 * with bodies at the end of the file had **no marker** as far as this module was
 * concerned, so the notes pane and the jump list were empty on it, `deferAll`
 * skipped it — and `problems()` reported its prose as an **orphan**, which is
 * the finding the lint offers to fix by deleting the writer's words. The page
 * was right the whole time; only the surfaces were blind.
 *
 * The inline half of the same question was already right: `notes.notesIn` reads
 * `spans.ts` and does not ask about the hash, so the same note written inline
 * *was* found. Two scanners over one markup, disagreeing — which is the defect
 * family this repository is named for, and the reason there is one scanner here
 * now.
 *
 * `hash` comes back because a rewrite has to put the marker back the way it
 * found it: writing `#` into an argument list is the 288-document failure this
 * suite's sibling exists for, performed by the repair rather than the writer.
 */
function callsOf(
  spans: SpanScan,
  names: readonly string[],
): { from: number; nameTo: number; hash: boolean }[] {
  // Comments are `spans.ts`'s business too — a `#גוף_הערה` inside `// …` is
  // prose about a command, and it has never been a call.
  return nodesNamed(spans, names).map((n) => ({ from: n.from, nameTo: n.nameTo, hash: n.hash }));
}

/**
 * What `scan` said of a document, kept with the scan of its text.
 *
 * Asked several times a pause — by this module's own lint, twice by the lint
 * for notes that are never printed, by the note index and by the panes — and
 * each time read off the same calls. Nothing that takes it writes to it, which
 * the type now says.
 */
const SCANNED = new WeakMap<SpanScan, Scan>();

/** Every deferred-note marker, body and region in a document. */
export function scan(text: string, spans: SpanScan = scanSpans(text)): Scan {
  assertScanText(text, spans);
  const kept = SCANNED.get(spans);
  if (kept) return kept;
  const refs: Ref[] = [];
  const defs: Def[] = [];
  let region: Scan["region"] = null;

  for (const { from: start, nameTo: j, hash } of callsOf(spans, REF_NAMES)) {
    const lang = langOf(text.slice(start, j).replace(/^#/, ""));
    const open = skipSpace(text, j);
    const ch = text[open];
    if (ch !== "(" && ch !== "[") continue;
    const close = spans.closes.get(open);
    if (close == null) continue;
    const inner = text.slice(open + 1, close);

    if (ch === "[") {
      // The bracket form: `#הערה_בשם[א]` — the whole group is the name.
      //
      // Through `unquote`, because the group is a *content* group and a name
      // written in one may still carry the quotes a string would:
      // `#note_named["scope of this article"]` is in a shipped template. This
      // branch used to keep them, and the definition branch below strips them,
      // so the two halves of one note had different names — the marker matched
      // no body. The lint called both halves broken ("dangling" here, "orphan"
      // there, on a perfectly well-formed note) and the export deleted the note
      // outright, because `resolveDeferred` replaces a marker whose body it
      // cannot find with nothing. Silent loss of the writer's prose on export,
      // from one missing function call, in three formats.
      refs.push({
        name: unquote(inner),
        from: start,
        to: close + 1,
        nameFrom: open + 1,
        nameTo: close,
        kind: null,
        rest: "",
        lang,
        hash,
      });
      continue;
    }

    // The paren form: the first *positional* argument is the name; `סוג:` (or
    // `kind:`) is the layout; everything else passes through untouched.
    const f = parseRefArgs(inner);
    if (f.name === null) continue;
    refs.push({
      name: f.name,
      from: start,
      to: close + 1,
      nameFrom: open + 1 + f.at,
      nameTo: open + 1 + f.at + f.bare.length,
      kind: f.kind,
      rest: f.rest.join(", "),
      lang,
      hash,
    });
  }

  for (const { from: start, nameTo: j, hash } of callsOf(spans, DEF_NAMES)) {
    const lang = langOf(text.slice(start, j).replace(/^#/, ""));
    const open = skipSpace(text, j);
    if (text[open] !== "(" && text[open] !== "[") continue;
    const close = spans.closes.get(open);
    if (close == null) continue;
    // The body follows the name group; a definition without one is half-typed.
    const bodyOpen = skipSpace(text, close + 1);
    if (text[bodyOpen] !== "[") continue;
    const bodyClose = spans.closes.get(bodyOpen);
    if (bodyClose == null) continue;
    const raw = text.slice(open + 1, close);
    const lead = raw.length - raw.trimStart().length;
    const bare = raw.trim();
    defs.push({
      name: unquote(bare),
      from: start,
      to: bodyClose + 1,
      nameFrom: open + 1 + lead,
      nameTo: open + 1 + lead + bare.length,
      bodyFrom: bodyOpen + 1,
      bodyTo: bodyClose,
      lang,
      hash,
    });
  }

  const regionStarts = callsOf(spans, REGION_NAMES);
  if (regionStarts.length) {
    const { from: start, nameTo: j } = regionStarts[regionStarts.length - 1];
    const open = skipSpace(text, j);
    const close = text[open] === "[" ? spans.closes.get(open) ?? null : null;
    if (close != null) {
      region = { from: start, to: close + 1, innerFrom: open + 1, innerTo: close };
    }
  }

  const made = { refs, defs, region };
  SCANNED.set(spans, made);
  return made;
}

// ---------------------------------------------------------------- the lint

export type Problem =
  /** A marker whose body was never written — a note nobody will ever read. */
  | { kind: "dangling"; name: string; from: number; to: number }
  /** A body no marker points at — a note nobody will ever see. */
  | { kind: "orphan"; name: string; from: number; to: number }
  /** A second body for a name already defined; the engine takes the first. */
  | { kind: "duplicate"; name: string; from: number; to: number };

/**
 * What the documents beside this one already answer for.
 *
 * A note whose prose is filed in a companion file is one pair written across two
 * documents. Linted alone, each half is a fault: the marker has no body here and
 * the body has no marker there. Both readings are wrong and the writer sees two
 * red squiggles for a note that is perfectly well formed.
 *
 * So the lint is told what the neighbours hold. Absent, it behaves exactly as it
 * did — a single document is still linted as a single document.
 */
export interface Elsewhere {
  /** Names with a body somewhere else in the sefer. */
  defined?: Iterable<string>;
  /** Names a marker somewhere else in the sefer points at. */
  referenced?: Iterable<string>;
}

export function problems(text: string, elsewhere: Elsewhere = {}, spans?: SpanScan): Problem[] {
  const { refs, defs } = scan(text, spans);
  const defined = new Set([...defs.map((d) => d.name), ...(elsewhere.defined ?? [])]);
  const referenced = new Set([...refs.map((r) => r.name), ...(elsewhere.referenced ?? [])]);
  const out: Problem[] = [];

  for (const r of refs) {
    if (!defined.has(r.name)) {
      out.push({ kind: "dangling", name: r.name, from: r.nameFrom, to: r.nameTo });
    }
  }
  const seen = new Set<string>();
  for (const d of defs) {
    if (seen.has(d.name)) {
      out.push({ kind: "duplicate", name: d.name, from: d.nameFrom, to: d.nameTo });
    } else {
      seen.add(d.name);
      if (!referenced.has(d.name)) {
        out.push({ kind: "orphan", name: d.name, from: d.nameFrom, to: d.nameTo });
      }
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

// ---------------------------------------------------------------- naming

/**
 * The next free name.
 *
 * Numbers, because the writer should never have to invent one — and because a
 * name is an implementation detail of the pairing, not something the reader
 * ever sees. org-mode's `[fn:1]` counters are a wart; the difference here is
 * that nobody types these.
 */
export function nextName(text: string): string {
  const taken = new Set<string>();
  const s = scan(text);
  for (const r of s.refs) taken.add(r.name);
  for (const d of s.defs) taken.add(d.name);
  for (let n = 1; ; n++) {
    if (!taken.has(String(n))) return String(n);
  }
}

// ---------------------------------------------------------------- jumping

export type Jump =
  | { kind: "toBody"; pos: number; name: string }
  | { kind: "toMarker"; pos: number; name: string }
  /** On a marker with no body — the caller offers to write one. */
  | { kind: "bodyMissing"; name: string; ref: Ref }
  /** On a body with no marker — the caller offers to place one. */
  | { kind: "markerMissing"; name: string; def: Def };

function within(pos: number, from: number, to: number): boolean {
  return pos >= from && pos <= to;
}

/**
 * Is the caret inside a deferred note's marker or body at all?
 *
 * The cheap synchronous question the key handler needs to decide whether it
 * handles the event; the answer of *where* it goes is the engine's `jump`
 * operand (#442), which is asynchronous. It reads the scan the editing half of
 * this module already keeps and decides only presence, not the jump.
 */
export function deferredNear(text: string, pos: number): boolean {
  const { refs, defs } = scan(text);
  return refs.some((r) => within(pos, r.from, r.to)) || defs.some((d) => within(pos, d.from, d.to));
}

/**
 * Where this position's other half is — the engine's `deferred` answer (#442).
 *
 * One key does all of it, like `C-c C-c`: the direction follows from where the
 * caret already is, so there is nothing to remember and nothing to choose.
 * Innermost wins, so a marker written *inside* a body jumps to its own body
 * rather than back out to the enclosing one.
 */
export async function jump(text: string, pos: number): Promise<Jump | null> {
  const backend = runtime.backend;
  if (!backend) return null;
  const answer = await backend.deferred(text, "jump", pos);
  return (answer.jump as Jump | null) ?? null;
}

// ---------------------------------------------------------------- editing

export interface Change {
  text: string;
  /** Where the caret belongs afterwards. */
  caret: number;
}

/** First marker per name and the apparatuses in reading order, built once per scan. */
interface RefIndex {
  first: Map<string, Ref>;
  order: string[];
}
const REF_INDEX = new WeakMap<Scan, RefIndex>();

function refIndex(s: Scan): RefIndex {
  const hit = REF_INDEX.get(s);
  if (hit) return hit;
  const first = new Map<string, Ref>();
  const order: string[] = [];
  const kinds = new Set<string>();
  for (const r of s.refs) {
    if (!first.has(r.name)) first.set(r.name, r);
    const k = kindOf(r);
    if (!kinds.has(k)) {
      kinds.add(k);
      order.push(k);
    }
  }
  const made = { first, order };
  REF_INDEX.set(s, made);
  return made;
}

/**
 * Where this note's marker sits, for the two bodies it has to be filed between.
 *
 * `Infinity` for a body whose marker does not exist: an orphan has no place in
 * reading order, so it sorts to the end rather than to an arbitrary middle.
 */
function markerOf(s: Scan, name: string): number {
  return refIndex(s).first.get(name)?.from ?? Infinity;
}

/**
 * The bodies this one belongs between, by the order their markers appear.
 *
 * Filed by *appending*, the list at the foot of the file came out in the order
 * the writer happened to write the notes, which is not the order a reader meets
 * them: add a note to the first paragraph of a finished chapter and its prose
 * lands last, under the note from the final page. org-mode has the same defect
 * and the same answer — a footnote's definition belongs where its reference
 * does.
 *
 * With no name to go on (or a marker not yet in the text) this answers "after
 * the last one", which is what it always did.
 *
 * **`grouped` is not a refinement, it is the setting being true tomorrow.** A
 * document tidied into one block per apparatus and then written in stays tidy
 * only if the *filing* knows about the blocks; otherwise the option is true
 * until the writer adds a note, which is a setting that lies about itself. So
 * the comparison takes the block as its first key and reading order as its
 * second — the same two keys, in the same order, as `permuteBodies`.
 */
function neighbours(
  s: Scan,
  name?: string,
  grouped = false,
): { after: Def | null; before: Def | null } {
  const last = s.defs.length ? s.defs[s.defs.length - 1] : null;
  if (name == null) return { after: last, before: null };
  const ix = refIndex(s);
  const mine = ix.first.get(name)?.from;
  if (mine == null) return { after: last, before: null };
  // The apparatuses in reading order are few; the ranks are indexed once so
  // filing a document full of notes does not re-walk every marker for every
  // body it puts down.
  const ranks = new Map<string, number>();
  if (grouped) {
    for (const k of ix.order) ranks.set(k, ranks.size);
  }
  const rank = (n: string) => {
    if (!grouped) return 0;
    const ref = ix.first.get(n);
    if (!ref) return Infinity;
    return ranks.get(kindOf(ref)) ?? Infinity;
  };
  // Where this note sits, on both keys.
  const myRank = rank(name);
  let after: Def | null = null;
  let before: Def | null = null;
  if (!grouped) {
    for (const d of s.defs) {
      if (d.name === name) continue;
      const ref = ix.first.get(d.name);
      const pos = ref ? ref.from : Infinity;
      if (pos < mine) after = d;
      else if (!before) before = d;
    }
    return { after, before };
  }
  for (const d of s.defs) {
    if (d.name === name) continue;
    const r = rank(d.name);
    const earlier = r < myRank || (r === myRank && markerOf(s, d.name) < mine);
    if (earlier) after = d;
    else if (!before) before = d;
  }
  return { after, before };
}

// ------------------------------------------------- where the prose sits
//
// **Thing one of the note model, and it is not a note feature.** Where a note's
// prose sits in the *file* is orthogonal to where the note prints: the page is
// byte-identical either way, proven by the engine's own
// `every_note_layout_lays_out_identically_with_deferred_bodies`, which renders
// each layout twice and asserts every run landed on the same page at the same
// coordinates at the same size.
//
// So it is a preference about **reading the source**, and it belongs where a
// writer looks for a document-level preference — not in the chooser that asks
// where a note prints. Three homes, and the difference between them is only how
// far the prose travels from its marker:
//
//   `inline`    — in the sentence, where it belongs.
//   `file`      — one list at the foot of the file. The org-mode arrangement.
//   `section`   — at the end of the section the marker is in, so a chapter's
//                 prose stays with the chapter and a hundred-page sefer does not
//                 end in a thousand-line block.
//   `companion` — a document of its own, which this one includes.
//
// # The fourth one, and why it took a change to the model
//
// It was left out for a while with a reason that was true: every function on
// this path takes one string and returns one string, so a body written into
// *another* document has nowhere to go, and `problems()` would report every
// marker in the sefer as an orphan by construction. An option that quietly files
// somewhere else is a control that lies, so it was better absent than stubbed.
//
// Both halves are answered here rather than worked around. `fileNewBody` returns
// the entry for the companion **beside** the text rather than inside it — one
// string in, one string and one errand out, which the caller runs — and it adds
// the `#כלול` line to this document if it is not already there, because a body
// in a file nothing includes is a body nothing prints. And `problems()` takes
// what the neighbouring documents define and refer to, so a pair split across two
// files is a pair and not two faults.
//
// The engine has always been able to read it: `#כלול` expands textually before
// Typst sees anything and the pairing is a document-wide query, so a sefer of
// many files is one document and a marker here finds a body there.

/**
 * The document a companion body is filed in, when nobody named another.
 *
 * A default and not a constant: `fileNewBody` takes the name, so a sefer that
 * keeps its commentary in 'ביאורים' says so and this word is only what the
 * writer gets for saying nothing.
 */
export const COMPANION = "הערות";

/** A write into another document, for the caller to run. */
export interface Errand {
  /** The document the body belongs in, by title. */
  file: string;
  /** The definition to append to it. */
  entry: string;
}

/** `#כלול("name")`, on a line of its own — the form the engine reads. */
export function includeLine(name: string, lang: "he" | "en" = "he"): string {
  return `#${lang === "en" ? "include_part" : "כלול"}("${name}")`;
}

/** Does this document already include that one? */
export function includes(text: string, name: string): boolean {
  const s = scanSpans(text);
  for (const n of nodesNamed(s, ["כלול", "include_part"])) {
    if (!n.args) continue;
    // On a line of its own — the form the engine reads.
    const lineStart = text.lastIndexOf("\n", n.from - 1) + 1;
    const nl = text.indexOf("\n", n.to);
    const lineEnd = nl < 0 ? text.length : nl;
    if (text.slice(lineStart, n.from).trim() || text.slice(n.to, lineEnd).trim()) continue;
    // Its one argument is a string literal, found by the scan rather than by a
    // regex over quotes (#304).
    const str = s.strings.find((g) => g.from > n.args!.from && g.to < n.args!.to);
    if (!str || text[str.from - 1] !== '"' || text[str.to] !== '"') continue;
    if (text.slice(n.args.from, str.from - 1).trim() || text.slice(str.to + 1, n.args.to).trim()) continue;
    if (text.slice(str.from, str.to).trim() === name) return true;
  }
  return false;
}

/** The places a deferred body can be filed. */
export const BODY_HOMES = ["inline", "file", "section", "companion"] as const;
export type BodyHome = (typeof BODY_HOMES)[number];

/** Is this a home that defers the prose at all? */
export function defersBody(home: BodyHome): boolean {
  return home !== "inline";
}

/**
 * A body filed at the end of the section its marker is in, or null when the
 * document has no headings to have sections of.
 *
 * Reading order still decides the place *within* the section — the same rule,
 * scoped — because a note added to the first paragraph of a finished chapter
 * belongs above the note from the chapter's last page, not under it.
 */
function fileInSection(
  text: string,
  entry: string,
  name: string | undefined,
  grouped: boolean,
  near: number,
  source: FilingSource,
): { text: string; at: number; insertAt: number; definitionFrom: number } | null {
  const h = sectionAt(text, near, source.headings);
  if (!h) return null;
  const to = sectionEnd(text, h, source.headings);
  const s = source.notes;
  const mine = { ...s, defs: s.defs.filter((d) => d.from >= h.from && d.to <= to) };
  const { after, before } = neighbours(mine, name, grouped);
  if (after) {
    const at = after.to;
    return {
      text: text.slice(0, at) + "\n" + entry + text.slice(at),
      at: at + 1,
      insertAt: at,
      definitionFrom: at + 1,
    };
  }
  if (before) {
    const at = text.lastIndexOf("\n", before.from - 1) + 1;
    return {
      text: text.slice(0, at) + entry + "\n" + text.slice(at),
      at,
      insertAt: at,
      definitionFrom: at,
    };
  }
  // The first body of this section: after its last words, before whatever
  // heading comes next.
  const end = h.from + text.slice(h.from, to).replace(/\s*$/, "").length;
  const insert = "\n\n" + entry;
  return {
    text: text.slice(0, end) + insert + text.slice(end),
    at: end + 2,
    insertAt: end,
    definitionFrom: end + 2,
  };
}

/**
 * Where a new body belongs, and what has to be typed around it.
 *
 * In reading order among the bodies already filed (see `neighbours`), and
 * failing that in the order a document is likely to be in: a `#גופי_הערות[…]`
 * region if the writer made one, otherwise straight after the last body, and
 * otherwise a fresh block at the end of the document.
 *
 * `near` is where the marker went, which is the only thing a section-scoped home
 * has to go on — a body cannot ask which section it belongs to after the fact.
 */
export function fileNewBody(
  text: string,
  entry: string,
  name?: string,
  grouped = false,
  home: BodyHome = "file",
  near = -1,
  companion = COMPANION,
  heads: HeadingInfo[] | null = null,
): { text: string; at: number; errand?: Errand; insertAt?: number; definitionFrom?: number } {
  return fileBody(text, entry, name, grouped, home, near, companion, undefined, heads);
}

interface FilingSource {
  text: string;
  notes: Scan;
  headings: HeadingInfo[];
}

function filingSource(
  text: string,
  includeHeadings = false,
  heads: HeadingInfo[] | null = null,
): FilingSource {
  if (!includeHeadings) return { text, notes: scan(text), headings: [] };
  const spans = scanSpans(text);
  return { text, notes: scan(text, spans), headings: heads ?? headings(text) };
}

/**
 * A filing source whose rows the bulk pass may move in place.
 *
 * `scan` memoises its answer by the scan's text, so its rows belong to the
 * document version and not to the caller. Filing thousands of bodies one after
 * another is the one caller that advances the model repeatedly; copying the rows
 * once keeps that from rewriting what any other reader sees.
 */
function ownedFilingSource(source: FilingSource): FilingSource {
  return {
    text: source.text,
    notes: {
      refs: source.notes.refs.map((r) => ({ ...r })),
      defs: source.notes.defs.map((d) => ({ ...d })),
      region: source.notes.region ? { ...source.notes.region } : null,
    },
    headings: source.headings.map((h) => ({ ...h })),
  };
}

function fileBody(
  text: string,
  entry: string,
  name: string | undefined,
  grouped: boolean,
  home: BodyHome,
  near: number,
  companion: string,
  known?: FilingSource,
  heads: HeadingInfo[] | null = null,
): { text: string; at: number; errand?: Errand; insertAt?: number; definitionFrom?: number } {
  // A document of its own. The body does not go into this file at all: it goes
  // beside the returned text as an errand for the caller to run, and this file
  // gains the `#כלול` line if it did not have one — because a body in a document
  // nothing includes is a body nothing prints, and adding the line is the
  // difference between a home and a hiding place.
  if (home === "companion") {
    // The include is written in the language of the document, read off the
    // definition the caller is filing (which is spelled in that language).
    const lang = langOf(commandAt(entry)?.name ?? "");
    const withInclude = includes(text, companion)
      ? text
      : text.replace(/\s*$/u, "") + "\n\n" + includeLine(companion, lang) + "\n";
    return {
      text: withInclude,
      // The caret stays where the marker was written. There is nothing in this
      // file to move it to, and moving it into the companion is the caller's
      // errand and not this function's.
      at: near >= 0 ? near : withInclude.length,
      errand: { file: companion, entry },
    };
  }
  const source = known ?? filingSource(text, home === "section", heads);
  if (home === "section" && near >= 0) {
    const filed = fileInSection(text, entry, name, grouped, near, source);
    // A document with no headings has no sections, and filing at the foot of the
    // file is the same place — not a silent second-best.
    if (filed) return filed;
  }
  const s = source.notes;
  const { after, before } = neighbours(s, name, grouped);
  if (after) {
    const at = after.to;
    return {
      text: text.slice(0, at) + "\n" + entry + text.slice(at),
      at: at + 1,
      insertAt: at,
      definitionFrom: at + 1,
    };
  }
  // Every body already filed belongs after this one — so this is the first, and
  // it goes above them rather than under the whole list.
  if (before) {
    // The **start of `before`'s own line**, so the new body lands on a line of
    // its own directly above it. `lineStartIfAlone` hands back the *preceding
    // newline* instead, which appends the entry to whatever is on the line
    // above — harmless while that line was always blank, and not harmless at
    // all once a block separator can be there: the body ends up inside a
    // comment, where the scanner rightly cannot see it, and the note simply has
    // no prose. Found by the grouping tests, and it was latent before them.
    const at = text.lastIndexOf("\n", before.from - 1) + 1;
    return { text: text.slice(0, at) + entry + "\n" + text.slice(at), at, insertAt: at, definitionFrom: at };
  }
  if (s.region) {
    const inner = text.slice(s.region.innerFrom, s.region.innerTo);
    const pad = inner.trim() === "" ? "\n" : "";
    const at = s.region.innerTo;
    const insert = `${pad}${entry}\n`;
    return {
      text: text.slice(0, at) + insert + text.slice(at),
      at: at + pad.length,
      insertAt: at,
      definitionFrom: at + pad.length,
    };
  }
  if (s.defs.length) {
    const last = s.defs[s.defs.length - 1];
    const at = last.to;
    return {
      text: text.slice(0, at) + "\n" + entry + text.slice(at),
      at: at + 1,
      insertAt: at,
      definitionFrom: at + 1,
    };
  }
  const trimmed = text.replace(/\s*$/, "");
  const insert = `\n\n${entry}\n`;
  return {
    text: trimmed + insert,
    at: trimmed.length + 2,
    insertAt: trimmed.length,
    definitionFrom: trimmed.length + 2,
  };
}

/** `#גוף_הערה("name")[body]` / `#note_body("name")[body]` */
function definitionText(name: string, body: string, lang: Lang, hash = true): string {
  return `${hash ? "#" : ""}${DEF_WORD[lang]}("${name}")[${body}]`;
}

/** `#הערה_בשם("name", סוג: kind, rest)` / `#note_named("name", kind: …)` */
function referenceText(
  name: string,
  kind: string | null,
  rest: string,
  lang: Lang,
  /**
   * Write the `#`.
   *
   * False for a marker that sits inside an argument list, where Typst is
   * already in code: putting a `#` back there is the *"the character `#` is not
   * valid in code"* failure — 288 of 1,248 swept documents — performed by the
   * repair rather than by the writer.
   */
  hash = true,
): string {
  const args = [`"${name}"`];
  if (kind && kind !== DEFAULT_KIND[lang]) args.push(`${KIND_ARG[lang]}: ${kind}`);
  if (rest) args.push(rest);
  return `${hash ? "#" : ""}${REF_WORD[lang]}(${args.join(", ")})`;
}

/**
 * Write the missing body for a marker, and put the caret in it.
 *
 * This is the create half of the jump: pressing the key on a marker that has no
 * prose yet does not report an error, it writes the line and takes you there.
 * The body is spelled the way its marker is — the pair is one note.
 */
export function createBody(
  text: string,
  name: string,
  grouped = false,
  home: BodyHome = "file",
): Change {
  const ref = scan(text).refs.find((r) => r.name === name);
  // The body is filed at top level, which is never code mode, so it keeps its `#`.
  const entry = definitionText(name, "", ref?.lang ?? "he");
  const { text: out, at } = fileNewBody(text, entry, name, grouped, home, ref?.from ?? -1);
  // Inside the body brackets: `#גוף_הערה("name")[` is the prefix.
  return { text: out, caret: at + entry.length - 1 };
}

/**
 * Insert a fresh deferred note at `pos`: a marker here, its body at the end.
 *
 * `lang` is the document's, not the interface's: there is no note here to take
 * a spelling from, so this is the one case that has to be told.
 */
export function insertDeferred(
  text: string,
  pos: number,
  kind: string | null = null,
  lang: Lang = "he",
  grouped = false,
  home: BodyHome = "file",
): Change {
  const name = nextName(text);
  const marker = referenceText(name, kind, "", lang);
  const withMarker = text.slice(0, pos) + marker + text.slice(pos);
  const entry = definitionText(name, "", lang);
  const { text: out, at } = fileNewBody(withMarker, entry, name, grouped, home, pos);
  return { text: out, caret: at + entry.length - 1 };
}

/**
 * Turn a chooser snippet into its deferred pair.
 *
 * The notes chooser knows the layout the writer picked and emits it as a
 * snippet (`#מדף_א[|]`, `#הערתסיום[|]`). Deferring is orthogonal to that
 * choice — it is where the prose lives in the file, not where the note prints —
 * so rather than doubling the eleven layouts into twenty-two, the snippet is
 * rewritten. `|` marks the caret and moves to the body, which is where the
 * writer is about to type.
 *
 * Returns null for a snippet that is not a note command, so a caller cannot
 * quietly turn something else into a note.
 */
export function deferSnippet(insert: string, name: string): { marker: string; body: string } | null {
  const s = insert.trim();
  const head = commandAt(s);
  if (!head || !NOTE_COMMANDS.includes(head.name)) return null;
  const cmd = head.name;
  const lang = langOf(cmd);
  let i = head.to;
  let args = "";
  const spanScan = scanSpans(s);
  if (s[i] === "(") {
    const close = spanScan.closes.get(i);
    if (close == null) return null;
    args = s.slice(i + 1, close).trim();
    i = close + 1;
  }
  if (s[i] !== "[") return null;
  const close = spanScan.closes.get(i);
  if (close == null) return null;
  const inner = s.slice(i + 1, close).replace("|", "");
  const kind = isDefaultKind(cmd) ? null : cmd;
  return {
    marker: referenceText(name, kind, args, lang),
    body: definitionText(name, `${inner}|`, lang),
  };
}

/** Either spelling of the layout a marker gets for free. */
function isDefaultKind(cmd: string): boolean {
  return cmd === DEFAULT_KIND.he || cmd === DEFAULT_KIND.en;
}

/**
 * The innermost note command whose body contains `pos`.
 *
 * `#הערה[א #הערה[ב]]` with the caret in ב must exile ב, not the note that
 * contains it — the writer is pointing at the one they are looking at.
 */
export function inlineNoteAt(
  text: string,
  pos: number,
  spanScan: SpanScan = scanSpans(text),
): {
  cmd: string;
  from: number;
  to: number;
  args: string;
  bodyFrom: number;
  bodyTo: number;
  /** Written with a leading `#` — see `Ref.hash`. */
  hash: boolean;
} | null {
  assertScanText(text, spanScan);
  let best: ReturnType<typeof inlineNoteAt> = null;
  for (const { from: start, nameTo: j, hash } of callsOf(spanScan, NOTE_COMMANDS)) {
    const cmd = text.slice(start, j).replace(/^#/, "");
    let args = "";
    let k = skipSpace(text, j);
    if (text[k] === "(") {
      const close = spanScan.closes.get(k);
      if (close == null) continue;
      args = text.slice(k + 1, close).trim();
      k = skipSpace(text, close + 1);
    }
    if (text[k] !== "[") continue;
    const bodyClose = spanScan.closes.get(k);
    if (bodyClose == null) continue;
    if (!within(pos, start, bodyClose + 1)) continue;
    const found = {
      cmd,
      from: start,
      to: bodyClose + 1,
      args,
      hash,
      bodyFrom: k + 1,
      bodyTo: bodyClose,
    };
    if (!best || found.from > best.from) best = found;
  }
  return best;
}

/**
 * Send the prose of the inline note at `pos` to the end, leaving a marker.
 *
 * The layout is preserved exactly — `#מדף_בדרגה(2)[…]` becomes
 * `#הערה_בשם("n", סוג: מדף_בדרגה, 2)` — because this rewrites *where the words
 * live in the file* and nothing else. Any other extra arguments ride along
 * verbatim rather than being interpreted.
 */
export function deferInlineNote(
  text: string,
  pos: number,
  grouped = false,
  home: BodyHome = "file",
): Change | null {
  const note = inlineNoteAt(text, pos);
  if (!note) return null;
  const name = nextName(text);
  const body = text.slice(note.bodyFrom, note.bodyTo);
  const lang = langOf(note.cmd);
  const kind = isDefaultKind(note.cmd) ? null : note.cmd;
  const marker = referenceText(name, kind, note.args, lang, note.hash);
  const withMarker = text.slice(0, note.from) + marker + text.slice(note.to);
  const { text: out } = fileNewBody(
    withMarker,
    definitionText(name, body, lang),
    name,
    grouped,
    home,
    note.from,
  );
  // The caret stays where the note was — the writer is still writing the
  // sentence, not the note.
  return { text: out, caret: note.from + marker.length };
}

/**
 * The inverse: bring a deferred body back inline, and delete its definition.
 *
 * Returns null when the marker has no body to bring back, or when the name has
 * more than one marker — inlining then would have to duplicate the prose, and
 * silently doubling a note is worse than declining.
 */
export function inlineDeferredNote(text: string, pos: number): Change | null {
  const { refs, defs } = scan(text);
  const ref = refs
    .filter((r) => within(pos, r.from, r.to))
    .sort((a, b) => b.from - a.from)[0];
  if (!ref) return null;
  if (refs.filter((r) => r.name === ref.name).length > 1) return null;
  const def = defs.find((d) => d.name === ref.name);
  if (!def) return null;

  const body = text.slice(def.bodyFrom, def.bodyTo);
  const cmd = ref.kind ?? DEFAULT_KIND[ref.lang];
  // The marker's own form, put back the way it was found. A marker inside an
  // argument list has no `#` — Typst is already in code there — and writing one
  // back is *"the character `#` is not valid in code"*, produced by the button
  // that recalls the note rather than by the writer.
  const call = `${ref.hash ? "#" : ""}${cmd}${ref.rest ? `(${ref.rest})` : ""}[${body}]`;

  // Two edits at known offsets; apply the later one first so the earlier keeps
  // its position. The definition's own line goes with it, so removing a body
  // does not leave a blank line behind in the region.
  const defFrom = lineStartIfAlone(text, def.from, def.to);
  const defTo = lineEndIfAlone(text, def.from, def.to);
  const edits = [
    { from: ref.from, to: ref.to, insert: call },
    { from: defFrom, to: defTo, insert: "" },
  ].sort((a, b) => b.from - a.from);

  let out = text;
  for (const e of edits) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  // Recalling the last body leaves the blank line that separated the region from
  // the text. Tidy it, so defer-then-recall gives the document back rather than
  // slowly growing a tail of empty lines.
  if (!scan(out).defs.length) out = out.replace(/\s*$/, "\n");
  const caret = ref.from < defFrom ? ref.from + call.length : ref.from + call.length - (defTo - defFrom);
  return { text: out, caret: Math.min(caret, out.length) };
}

/** The start of the line, if nothing but whitespace precedes the span on it. */
function lineStartIfAlone(text: string, from: number, to: number): number {
  const ls = text.lastIndexOf("\n", from - 1) + 1;
  if (text.slice(ls, from).trim() !== "") return from;
  const le = text.indexOf("\n", to);
  if (text.slice(to, le < 0 ? text.length : le).trim() !== "") return from;
  return ls === 0 ? 0 : ls - 1; // take the preceding newline too
}
/** The end of the line, under the same condition. */
function lineEndIfAlone(text: string, from: number, to: number): number {
  const ls = text.lastIndexOf("\n", from - 1) + 1;
  if (text.slice(ls, from).trim() !== "") return to;
  const le = text.indexOf("\n", to);
  const end = le < 0 ? text.length : le;
  if (text.slice(to, end).trim() !== "") return to;
  return end;
}

/**
 * Advance the small deferred model after a body was inserted.
 *
 * Bulk filing already knows the inserted entry and position. Rebuilding a
 * source scan just to rediscover the entries it is appending would restore the
 * per-note lex that this module's shared scan seam is meant to remove.
 */
function afterBodyInsertion(
  source: FilingSource,
  delta: number,
  entry: string,
  insertAt: number,
  definitionFrom: number,
  atEnd = false,
  text: string | null = null,
): FilingSource {
  const from = (pos: number) => (pos >= insertAt ? pos + delta : pos);
  const to = (pos: number) => (pos > insertAt ? pos + delta : pos);
  const refs = source.notes.refs as Ref[];
  const defs = source.notes.defs as Def[];
  let region = source.notes.region;
  if (!atEnd) {
    for (const r of refs) {
      r.from = from(r.from);
      r.to = to(r.to);
      r.nameFrom = from(r.nameFrom);
      r.nameTo = to(r.nameTo);
    }
    for (const d of defs) {
      d.from = from(d.from);
      d.to = to(d.to);
      d.nameFrom = from(d.nameFrom);
      d.nameTo = to(d.nameTo);
      d.bodyFrom = from(d.bodyFrom);
      d.bodyTo = to(d.bodyTo);
    }
    for (const h of source.headings) {
      h.from = from(h.from);
      h.to = to(h.to);
      h.bodyFrom = from(h.bodyFrom);
      h.bodyTo = to(h.bodyTo);
      h.nameTo = to(h.nameTo);
      if (h.argsFrom != null) h.argsFrom = from(h.argsFrom);
      if (h.argsTo != null) h.argsTo = to(h.argsTo);
    }
    region = source.notes.region
      ? {
          from: from(source.notes.region.from),
          to: from(source.notes.region.to),
          innerFrom: from(source.notes.region.innerFrom),
          innerTo: from(source.notes.region.innerTo),
        }
      : null;
  }
  const nameOpen = entry.indexOf('"');
  const nameClose = entry.indexOf('"', nameOpen + 1);
  // `entry` is generated as `#גוף_הערה("name")[body]`. The first bracket
  // after the name is the definition's body opener; the body itself may carry
  // arbitrary nested commands with more brackets.
  const bodyOpen = entry.indexOf("[", nameClose + 1);
  const definition: Def = {
    name: entry.slice(nameOpen + 1, nameClose),
    from: definitionFrom,
    to: definitionFrom + entry.length,
    nameFrom: definitionFrom + nameOpen,
    nameTo: definitionFrom + nameClose + 1,
    bodyFrom: definitionFrom + bodyOpen + 1,
    bodyTo: definitionFrom + entry.length - 1,
    lang: langOf(entry.slice(1, entry.indexOf("("))),
    hash: entry.startsWith("#"),
  };
  // The rows are in `from` order and only positions after the insertion moved,
  // so the new row goes where binary search puts it.
  if (atEnd) defs.push(definition);
  else {
    let lo = 0;
    let hi = defs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (defs[mid].from <= definition.from) lo = mid + 1;
      else hi = mid;
    }
    defs.splice(lo, 0, definition);
  }
  // The piecewise bulk pass grows a piece list rather than a string, so it has
  // the insertion's length and no joined text to hand over until it is done.
  if (text !== null) source.text = text;
  // Keep the same notes object so the index built for it stays valid.
  (source.notes as { region: FilingSource["notes"]["region"] }).region = region;
  return source;
}

/**
 * Point a marker at a different layout, leaving the prose where it is.
 *
 * The deferred spelling of "convert this note to an endnote". `סוג` is the
 * whole of where a deferred note prints, so that argument is the entire edit —
 * the name and any extra positional arguments ride along, which is what keeps a
 * tier or a stream through the change.
 *
 * `rest` defaults to what the marker already carried, because keeping it is the
 * point. It is an argument rather than a fixed rule so that a caller that *is*
 * changing one of those arguments — sending the note to another destination —
 * can do it in the same edit, without this module having to learn a vocabulary
 * that belongs to `channels.ts`.
 */
export function retargetRef(text: string, ref: Ref, command: string, rest = ref.rest): Change {
  const marker = referenceText(ref.name, command, rest, ref.lang, ref.hash);
  return {
    text: text.slice(0, ref.from) + marker + text.slice(ref.to),
    caret: ref.from + marker.length,
  };
}

/**
 * Delete a marker and the prose it points at, in one edit.
 *
 * Deleting the marker alone would leave a body nothing points at — the orphan
 * the lint exists to report — so "delete this note" has to mean both halves, or
 * it means "trade a note for a warning".
 */
export function removePair(text: string, ref: Ref, def: Def | null): Change {
  const cut = def
    ? { from: lineStartIfAlone(text, def.from, def.to), to: lineEndIfAlone(text, def.from, def.to) }
    : null;
  const edits = [{ from: ref.from, to: ref.to }];
  if (cut) edits.push(cut);
  // Later edit first, so the earlier one keeps its offsets.
  edits.sort((a, b) => b.from - a.from);
  let out = text;
  for (const e of edits) out = out.slice(0, e.from) + out.slice(e.to);
  // The last body taken away leaves the blank line that separated the region
  // from the text; tidy it, as recalling one does.
  if (cut && !scan(out).defs.length) out = out.replace(/\s*$/, "\n");
  const caret = cut && cut.from < ref.from ? ref.from - (cut.to - cut.from) : ref.from;
  return { text: out, caret: Math.min(Math.max(caret, 0), out.length) };
}

/**
 * Every deferred note put back inline, with the definitions removed.
 *
 * For anything downstream that has to *see* a note's body where the note is —
 * the Markdown and Word exports both walk the source and turn a note command's
 * body into a footnote, so without this a converted document loses every
 * deferred marker and gains a block of loose paragraphs at the end.
 *
 * Unlike `inlineDeferredNote` this is not an edit a writer would make: a body
 * referenced twice is duplicated (which is what the page does), and a marker
 * with no body simply disappears (there is nothing to say in a Word file).
 *
 * A body may reference another body, so substitution recurses into what it
 * pastes rather than running the whole document again: a second document pass
 * would already have deleted the definitions the first pass's output still
 * needs. **Nesting is unlimited** (#484): a note inside a note inside a note
 * expands as deep as it goes. A **cycle** — a body that leads back to itself —
 * is refused and named in `problems`, rather than silently cut at a depth
 * nobody can see. A marker with no body still has nothing to print.
 */
export function resolveDeferred(text: string, problems: string[] = []): string {
  const { refs, defs } = scan(text);
  if (!refs.length && !defs.length) return text;

  const bodies = new Map<string, string>();
  for (const d of defs) {
    if (!bodies.has(d.name)) bodies.set(d.name, text.slice(d.bodyFrom, d.bodyTo));
  }

  /** A marker as the note it stands for, with its own body already expanded. */
  const render = (r: Ref, stack: readonly string[]): string => {
    const body = bodies.get(r.name);
    if (body == null) return "";
    if (stack.includes(r.name)) {
      const msg =
        `הערת סיום מעגלית: "${r.name}" כולל את עצמו · ` +
        `Circular deferred note: "${r.name}" includes itself`;
      if (!problems.includes(msg)) problems.push(msg);
      return "";
    }
    const cmd = r.kind ?? DEFAULT_KIND[r.lang];
    return `#${cmd}${r.rest ? `(${r.rest})` : ""}[${expand(body, [...stack, r.name])}]`;
  };

  /** Every marker in a fragment replaced. Markers cannot nest, so this is flat. */
  const expand = (s: string, stack: readonly string[]): string => {
    const rs = scan(s).refs;
    if (!rs.length) return s;
    let out = "";
    let cursor = 0;
    for (const r of rs) {
      out += s.slice(cursor, r.from) + render(r, stack);
      cursor = r.to;
    }
    return out + s.slice(cursor);
  };

  // Only the outermost definitions are removed, and a marker *inside* one is
  // left to `expand`: both would be an edit nested inside another edit.
  const top = defs.filter((d) => !defs.some((o) => o !== d && o.from <= d.from && o.to >= d.to));
  const buried = (r: Ref) => top.some((d) => r.from >= d.from && r.to <= d.to);

  const edits: { from: number; to: number; insert: string }[] = [];
  for (const r of refs) {
    if (!buried(r)) edits.push({ from: r.from, to: r.to, insert: render(r, []) });
  }
  // The definitions go with their own line, so the export does not end in a run
  // of blank lines where the region used to be.
  for (const d of top) {
    edits.push({
      from: lineStartIfAlone(text, d.from, d.to),
      to: lineEndIfAlone(text, d.from, d.to),
      insert: "",
    });
  }
  edits.sort((a, b) => b.from - a.from);

  let out = text;
  for (const e of edits) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  if (top.length) out = out.replace(/\s*$/, "\n");
  return out;
}

/**
 * Send *every* inline note in the document to the end, in one pass.
 *
 * The bulk form of `deferInlineNote`, for the document that already exists.
 * Notes nested inside other notes are left where they are: their prose is
 * already travelling with the body that contains them, and hoisting both would
 * put a marker inside a body that is itself about to move.
 */
export function deferAllInlineNotes(
  text: string,
  grouped = false,
  home: BodyHome = "file",
): { text: string; moved: number } {
  const spanScan = scanSpans(text);
  const spans: {
    from: number;
    to: number;
    cmd: string;
    args: string;
    body: string;
    hash: boolean;
  }[] = [];
  for (const { from: start, nameTo: j, hash } of callsOf(spanScan, NOTE_COMMANDS)) {
    const cmd = text.slice(start, j).replace(/^#/, "");
    let args = "";
    let k = skipSpace(text, j);
    if (text[k] === "(") {
      const close = spanScan.closes.get(k);
      if (close == null) continue;
      args = text.slice(k + 1, close).trim();
      k = skipSpace(text, close + 1);
    }
    if (text[k] !== "[") continue;
    const bodyClose = spanScan.closes.get(k);
    if (bodyClose == null) continue;
    spans.push({ from: start, to: bodyClose + 1, cmd, args, hash, body: text.slice(k + 1, bodyClose) });
  }
  // Outermost only: a span contained in another is a note inside a note.
  // The spans nest or stand apart and arrive in source order, so one pass with
  // the last outermost span's end keeps the outer ones: a few thousand notes
  // in a sefer used to be compared with every other note here.
  spans.sort((a, b) => a.from - b.from || b.to - a.to);
  const top: typeof spans = [];
  let outerTo = -1;
  for (const s of spans) {
    if (s.from < outerTo) continue;
    top.push(s);
    outerTo = s.to;
  }
  if (!top.length) return { text, moved: 0 };

  // Names must not collide with each other or with anything already deferred,
  // so they are drawn once, up front, against the original document.
  const taken = new Set<string>();
  const existing = scan(text, spanScan);
  for (const r of existing.refs) taken.add(r.name);
  for (const d of existing.defs) taken.add(d.name);
  let next = 1;
  const nameFor = () => {
    while (taken.has(String(next))) next++;
    taken.add(String(next));
    return String(next);
  };

  // Named, not just spelled: these are filed one at a time, and a document that
  // already had deferred bodies has to interleave the new ones among them rather
  // than pile them all on the end. Without the name `fileNewBody` can only
  // append, which is exactly the disorder this pass is supposed not to create.
  const bodies: { name: string; entry: string; near: number }[] = [];
  let out = "";
  let cursor = 0;
  for (const s of top) {
    const name = nameFor();
    const lang = langOf(s.cmd);
    const kind = isDefaultKind(s.cmd) ? null : s.cmd;
    out += text.slice(cursor, s.from);
    const near = out.length;
    out += referenceText(name, kind, s.args, lang, s.hash);
    cursor = s.to;
    bodies.push({ name, entry: definitionText(name, s.body, lang), near });
  }
  out += text.slice(cursor);

  // This one scan describes the assembled marker text. The model is advanced
  // structurally after each insertion below, so ordinary file/region filing
  // does not lex the evolving document once per note. The model is copied once
  // so the bulk pass owns it and can shift its offsets in place instead of
  // allocating new rows for every note.
  let working = ownedFilingSource(filingSource(out, home === "section"));
  // The no-definitions shape of `fileBody` writes into the text with its
  // trailing whitespace trimmed. Doing that once up front is the same text and
  // keeps the batch path below to pure insertions.
  if (home === "file" && !working.notes.defs.length && !working.notes.region) {
    const trimmed = out.replace(/\s+$/, "");
    if (trimmed !== out) {
      out = trimmed;
      working = ownedFilingSource(filingSource(out, false));
    }
  }
  const original = out;
  let length = out.length;
  // The file home is the common one and every body is a plain insertion into
  // one growing string. Building that string again per note copied the whole
  // document thousands of times (a 4,860-note sefer ran for minutes); the text
  // is kept as pieces and inserted into in place, then joined once at the end.
  const pieces: string[] = [original];
  const insertPiece = (at: number, text: string) => {
    // The ordinary case of this sweep: every body is appended, so there is no
    // piece list to walk and splice into.
    if (at === length) {
      pieces.push(text);
      return;
    }
    let pos = at;
    for (let k = 0; k < pieces.length; k++) {
      const len = pieces[k].length;
      if (pos > len) {
        pos -= len;
        continue;
      }
      if (pos === len) pieces.splice(k + 1, 0, text);
      else if (pos === 0) pieces.splice(k, 0, text);
      else pieces.splice(k, 1, pieces[k].slice(0, pos), text, pieces[k].slice(pos));
      return;
    }
    pieces.push(text);
  };
  // No body existed before the sweep: every body it inserts has a marker in
  // increasing source order, so each one belongs after the last one it put
  // down. Looked up per body the general way (`neighbours`) walked every body
  // in the growing list for every new one — quadratic in the note count.
  const quiet = !working.notes.defs.length && !grouped;
  const regionBlank = working.notes.region
    ? out.slice(working.notes.region.innerFrom, working.notes.region.innerTo).trim() === ""
    : false;
  let regionFilled = false;
  const lineStarts = new Map<Def, number>();
  const lineStartAt = (text: string, from: number) => text.lastIndexOf("\n", from - 1) + 1;
  for (const d of working.notes.defs) lineStarts.set(d, lineStartAt(out, d.from));
  let modelEnd = 0;
  for (const r of working.notes.refs) modelEnd = Math.max(modelEnd, r.to);
  for (const d of working.notes.defs) modelEnd = Math.max(modelEnd, d.to);
  for (const h of working.headings) modelEnd = Math.max(modelEnd, h.to);
  if (working.notes.region) modelEnd = Math.max(modelEnd, working.notes.region.innerTo);
  let i = 0;
  if (home === "file") {
    for (; i < bodies.length; i++) {
      const b = bodies[i];
      const s = working.notes;
      const { after, before } = quiet
        ? { after: s.defs.length ? s.defs[s.defs.length - 1] : null, before: null }
        : neighbours(s, b.name, grouped);
      let insertAt: number;
      let insert: string;
      let definitionFrom: number;
      let lineStart: number;
      if (after) {
        insertAt = after.to;
        insert = "\n" + b.entry;
        definitionFrom = insertAt + 1;
        lineStart = definitionFrom;
      } else if (before) {
        insertAt = lineStarts.get(before) ?? out.length;
        insert = b.entry + "\n";
        definitionFrom = insertAt;
        lineStart = insertAt;
      } else if (s.region) {
        const r = s.region;
        const pad = regionFilled || !regionBlank ? "" : "\n";
        insertAt = r.innerTo;
        insert = `${pad}${b.entry}\n`;
        definitionFrom = insertAt + pad.length;
        lineStart = lineStartAt(out, Math.min(insertAt, out.length));
        regionFilled = true;
      } else if (s.defs.length) {
        insertAt = s.defs[s.defs.length - 1].to;
        insert = "\n" + b.entry;
        definitionFrom = insertAt + 1;
        lineStart = definitionFrom;
      } else {
        insertAt = length;
        insert = `\n\n${b.entry}\n`;
        definitionFrom = insertAt + 2;
        lineStart = definitionFrom;
      }
      // A later insertion at or before an earlier one moves it. A body appended
      // after every fact of the model moves nothing, which is the ordinary case
      // here and skips the walks over the model entirely.
      const delta = insert.length;
      const atEnd = insertAt >= modelEnd;
      if (!atEnd) {
        for (const [d, ls] of lineStarts) if (ls >= insertAt) lineStarts.set(d, ls + delta);
        modelEnd += delta;
      } else {
        modelEnd = Math.max(modelEnd, definitionFrom + b.entry.length);
      }
      insertPiece(insertAt, insert);
      length += delta;
      working = afterBodyInsertion(working, delta, b.entry, insertAt, definitionFrom, atEnd);
      const made = atEnd
        ? working.notes.defs[working.notes.defs.length - 1]
        : working.notes.defs.find((d) => d.from === definitionFrom && d.name === b.name);
      if (made) lineStarts.set(made, lineStart);
    }
    out = pieces.join("");
  }
  for (; i < bodies.length; i++) {
    const b = bodies[i];
    const before = out;
    const filed = fileBody(
      out,
      b.entry,
      b.name,
      grouped,
      home,
      b.near,
      COMPANION,
      working,
    );
    out = filed.text;
    // `fileNewBody` reports where it inserted the entry. Keep the marker
    // positions for later bodies in the same evolving text without rescanning
    // that text for each name.
    if (filed.insertAt != null) {
      const delta = out.length - before.length;
      for (let j = i + 1; j < bodies.length; j++) {
        if (bodies[j].near >= filed.insertAt) bodies[j].near += delta;
      }
    }
    if (filed.insertAt != null && filed.definitionFrom != null) {
      working = afterBodyInsertion(
        working,
        out.length - before.length,
        b.entry,
        filed.insertAt,
        filed.definitionFrom,
        false,
        out,
      );
    }
  }
  return { text: out, moved: top.length };
}

/**
 * The inverse in bulk: bring *every* deferred note back into its sentence.
 *
 * The bulk form of `inlineDeferredNote`, and the half that was missing. The
 * decision record asks that where note bodies live be *"changeable after notes
 * already exist"*, and it was changeable in one direction only: a document could
 * be swept to the org-mode arrangement with one press and could not be swept
 * back. A switch that goes one way is not a switch, and a writer who tried it on
 * a finished sefer and disliked it had three hundred notes to move by hand.
 *
 * Conservative in the two places it can be:
 *
 * - **A name with more than one marker is left alone.** Inlining would have to
 *   put the same prose in two places, and silently doubling a note is worse than
 *   declining to move it — the same rule `inlineDeferredNote` applies one note
 *   at a time.
 * - **A marker with no body is left alone**, and the lint keeps reporting it.
 *   That is a note the writer has not finished writing, not a note to delete.
 *
 * Both leave a document that is *partly* deferred, which is a legal document —
 * the per-note override is exactly that — so the count says how many moved and
 * the ones that did not stay where they are.
 */
export function inlineAllDeferredNotes(text: string): { text: string; moved: number } {
  const { refs, defs } = scan(text);
  if (!refs.length) return { text, moved: 0 };

  const seen = new Map<string, number>();
  for (const r of refs) seen.set(r.name, (seen.get(r.name) ?? 0) + 1);
  const bodyOfName = new Map<string, Def>();
  for (const d of defs) if (!bodyOfName.has(d.name)) bodyOfName.set(d.name, d);

  /** Every edit this makes, as (from, to, insert) over the *original* offsets. */
  const edits: { from: number; to: number; insert: string }[] = [];
  let moved = 0;
  for (const r of refs) {
    if ((seen.get(r.name) ?? 0) > 1) continue;
    const def = bodyOfName.get(r.name);
    if (!def) continue;
    const body = text.slice(def.bodyFrom, def.bodyTo);
    const cmd = r.kind ?? DEFAULT_KIND[r.lang];
    edits.push({
      from: r.from,
      to: r.to,
      // The marker's own form — see `inlineDeferredNote`. A `#` written back
      // into an argument list is a document that stops compiling.
      insert: `${r.hash ? "#" : ""}${cmd}${r.rest ? `(${r.rest})` : ""}[${body}]`,
    });
    edits.push({
      from: lineStartIfAlone(text, def.from, def.to),
      to: lineEndIfAlone(text, def.from, def.to),
      insert: "",
    });
    moved++;
  }
  if (!moved) return { text, moved: 0 };

  // Applied back to front, so an earlier edit keeps the offsets a later one was
  // measured against. A body nested inside another body cannot be reached from
  // here — its definition is inside a span this loop may also be replacing — so
  // overlapping edits are dropped rather than allowed to interleave and produce
  // a document neither half of the pair meant.
  // Ascending, into pieces: each edit was applied by rebuilding the whole
  // document from both ends, so returning a few thousand notes copied the sefer
  // a few thousand times. Overlapping edits are dropped, as before.
  edits.sort((a, b) => a.from - b.from || a.to - b.to);
  const chunks: string[] = [];
  let cursor = 0;
  for (const e of edits) {
    if (e.from < cursor) continue;
    chunks.push(text.slice(cursor, e.from), e.insert);
    cursor = e.to;
  }
  chunks.push(text.slice(cursor));
  let out = chunks.join("");
  // The last body taken away leaves the blank line that separated the region
  // from the text, as recalling one note does.
  if (!scan(out).defs.length) out = out.replace(/\s*$/, "\n");
  return { text: out, moved };
}

// ---------------------------------------------------------------- normalising

/**
 * Put the filed bodies back into reading order, and renumber them.
 *
 * The repair half of `fileNewBody`'s ordering: a document written before that
 * knew about order — or edited by hand, or assembled from two files — has its
 * bodies in whatever sequence they were typed, and a list of thirty notes that
 * does not follow the text is a list nobody can proofread against it. org-mode
 * calls this normalising and it is the only reason its footnotes are usable.
 *
 * Two things happen, and both are conservative:
 *
 * - **The bodies are permuted between the slots they already occupy.** Each
 *   definition's own text moves; the whitespace, the blank lines and anything
 *   the writer put between them stay exactly where they are. A body whose marker
 *   was deleted has no place in reading order and keeps the end of the list.
 * - **Only machine-made names are renumbered.** `nextName` hands out `1`, `2`,
 *   `3`, and after a few deletions they read `4, 1, 7`. A name the *writer*
 *   chose — `#הערה_בשם("רש״י")` — is theirs and is left alone, which also means
 *   this can be run on a document that mixes the two.
 */
export function sortBodies(text: string, grouped = false): { text: string; moved: number } {
  // Old separators go first, always — including when the grouping is being
  // turned *off*, which is the case that would otherwise leave the headings
  // standing over a list they no longer describe.
  const bare = withoutSeparators(text);
  const ordered = permuteBodies(bare, grouped);
  const renamed = renumberNotes(ordered.text);
  const final = grouped ? withSeparators(renamed) : renamed;
  // Counted against what the writer had, not against the stripped copy: a
  // document whose separators were removed and put back unchanged has moved
  // nothing, and saying otherwise would report work that did not happen.
  return { text: final, moved: final === text ? 0 : Math.max(ordered.moved, 1) };
}

/** Each block's separator, written above the first body of that apparatus. */
function withSeparators(text: string): string {
  const s = scan(text);
  if (!s.defs.length) return text;
  const edits: { at: number; insert: string }[] = [];
  let last: string | null | undefined;
  for (const d of s.defs) {
    const mine = apparatusOf(s, d.name);
    // Orphans get no heading of their own. They are not an apparatus, they are
    // bodies nothing points at, and the lint already says so on the line.
    if (mine === null) break;
    if (mine !== last) {
      // The **start of the line**, not `lineStartIfAlone`, which hands back the
      // preceding newline so that a caller can insert `"\n" + entry` after it.
      // Used here that puts the separator at the end of the line above, where
      // it is no longer a comment on a line of its own — so `withoutSeparators`
      // cannot find it again, the tidy stops being idempotent, and turning the
      // option off leaves the headings behind. All three, from one offset.
      const at = text.lastIndexOf("\n", d.from - 1) + 1;
      edits.push({ at, insert: separatorFor(mine) + "\n" });
      last = mine;
    }
  }
  let out = text;
  for (const e of [...edits].sort((a, b) => b.at - a.at)) {
    out = out.slice(0, e.at) + e.insert + out.slice(e.at);
  }
  return out;
}

// ------------------------------------------------- one block per apparatus
//
// # The report
//
// > *"At the end of the source, deferred bodies for footnotes and endnotes are
// > interleaved in one run, which is confusing to read and to edit. Add an
// > option to keep each apparatus's bodies in its own block, with a heading or
// > separator."*
//
// And the constraint the item states in the same breath, which is what makes it
// a design rather than a sort: the bodies are filed in **reading order**, and
// that rule does not get abandoned. So the answer is grouping by apparatus
// first and reading order *within* each group — two keys on one sort, not a
// second scheme replacing the first.
//
// The groups themselves are in reading order too: the apparatus whose first
// marker appears first comes first. Any other order would be a decision this
// module is not entitled to make — there is no natural precedence between a
// footnote and an endnote, and putting them in a fixed order would shuffle
// somebody's file for a reason nobody can see on the page.
//
// # Why the separator is a comment
//
// It has to name the block, print nothing, and survive being written again.
// A `#גופי_הערות` region is an engine construct with meaning, and a heading
// would print. A comment is the only thing in this language that is addressed
// to the person reading the source and to nobody else — which is exactly what
// this is.
//
// Recognised by its own shape and stripped before a re-sort, so running the
// tidy twice leaves one separator and not two.

/** The apparatus a marker names, defaulted to the ordinary footnote. */
export function kindOf(ref: Ref): string {
  return ref.kind ?? DEFAULT_NOTE_KIND[ref.lang];
}

/** The apparatus a body belongs to, via its marker. `null` for an orphan. */
export function apparatusOf(s: Scan, name: string): string | null {
  const ref = refIndex(s).first.get(name);
  return ref ? kindOf(ref) : null;
}

/**
 * The apparatuses of this document, in the order a reader first meets them.
 *
 * Orphans — bodies whose marker is gone — are not in here and sort last, which
 * is where `permuteBodies` already puts them and for the same reason: a body
 * nothing points at has no place in the reading order, and inventing one for it
 * would move somebody's text on the strength of a guess.
 */
function apparatusOrder(s: Scan): string[] {
  return refIndex(s).order;
}

/** The separator line written above each block, and the shape that finds it. */
const SEPARATOR = /^[ \t]*\/\/[ \t]*—— .+ ——[ \t]*\n?/gmu;
function separatorFor(apparatus: string): string {
  return `// —— ${apparatus} ——`;
}

/**
 * The document with every generated separator taken out again.
 *
 * Its own line goes with it, newline included, or turning the grouping off
 * would leave a run of blank lines where the headings had been — a tidy-up
 * that leaves litter is one nobody trusts twice.
 */
function withoutSeparators(text: string): string {
  return text.replace(SEPARATOR, "");
}

/**
 * The bodies, permuted into the order their markers appear.
 *
 * `grouped` adds a *first* key — which apparatus the body belongs to — and
 * leaves the reading order as the second. That is the whole of the item's
 * constraint: the rule that bodies are filed in reading order is not abandoned,
 * it is applied within each block.
 */
function permuteBodies(text: string, grouped = false): { text: string; moved: number } {
  const s = scan(text);
  if (s.defs.length < 2) return { text, moved: 0 };
  const order = apparatusOrder(s);
  // An orphan sorts last in both keys, which is where the reading-order sort
  // already put it: a body nothing points at has no place in the reading order,
  // and inventing a block for it would move somebody's text on a guess.
  const block = (name: string) => {
    const mine = apparatusOf(s, name);
    return mine === null ? Infinity : order.indexOf(mine);
  };
  // A stable sort, so orphans — all keyed `Infinity` — keep the order they were
  // written in rather than being shuffled among themselves for no reason.
  const want = [...s.defs].sort(
    (a, b) =>
      (grouped ? block(a.name) - block(b.name) : 0) ||
      markerOf(s, a.name) - markerOf(s, b.name),
  );
  let moved = 0;
  let out = "";
  let cursor = 0;
  s.defs.forEach((slot, i) => {
    if (slot.name !== want[i].name) moved++;
    out += text.slice(cursor, slot.from) + text.slice(want[i].from, want[i].to);
    cursor = slot.to;
  });
  return { text: out + text.slice(cursor), moved };
}

/** Renumber the machine-named notes 1, 2, 3 down the document. */
function renumberNotes(text: string): string {
  const s = scan(text);
  const numeric = (n: string) => /^[0-9]+$/.test(n);
  // Names that are spoken for: everything the writer named, and every body whose
  // marker is gone (which is not renumbered and must not be renumbered *onto*).
  const reserved = new Set<string>();
  for (const d of s.defs) if (markerOf(s, d.name) === Infinity) reserved.add(d.name);
  for (const r of s.refs) if (!numeric(r.name)) reserved.add(r.name);

  const map = new Map<string, string>();
  let next = 1;
  for (const r of s.refs) {
    if (!numeric(r.name) || map.has(r.name)) continue;
    while (reserved.has(String(next))) next++;
    map.set(r.name, String(next));
    next++;
  }
  // Every occurrence is rewritten from positions taken before any of it moved,
  // applied last-first, so a name that swaps with another cannot collide with
  // the half-rewritten document.
  // `nameFrom..nameTo` spans the *literal*, quotes included, so the replacement
  // has to put them back: written bare, `#הערה_בשם("3")` became
  // `#הערה_בשם(1)` — an integer argument where the prelude expects a string, and
  // the writer's own source silently reshaped by a tidy-up.
  const quoted = (x: { nameFrom: number; nameTo: number }, n: string) =>
    text[x.nameFrom] === '"' ? `"${n}"` : n;
  const edits = [...s.refs, ...s.defs]
    .filter((x) => map.get(x.name) !== undefined && map.get(x.name) !== x.name)
    .map((x) => ({
      from: x.nameFrom,
      to: x.nameTo,
      insert: quoted(x, map.get(x.name) as string),
    }))
    .sort((a, b) => b.from - a.from);
  let out = text;
  for (const e of edits) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  return out;
}
