// Linked commentary: ordering a peirush by its base text's references (#64),
// and mirroring that base text's headings into it (#68).
//
// # The model
//
// A **base text** (A) is the sefer a peirush comments on. A **commentary** (B)
// is a document written in units, each keyed to a place in A through a
// **linker**. Sorting B means permuting its units into the rank their linkers
// have in A — never into an order guessed from the page.
//
//   · **The key is a title that is set, not a header that happens to be there.**
//     A unit's key may be set on the unit itself (`linkers`), or by an invisible
//     `#עוגן("…")` anchor. Only when neither is present does a heading supply it
//     automatically. A commentary keyed to "where Rashi and the Tosafot differ"
//     has no header to derive from; a model that read headers alone could not
//     order it at all, so an explicit key always wins.
//   · **Auto/explicit base order.** A's reference order is read from its anchors
//     and headings (`baseOrder`), or supplied outright (`explicitOrder`).
//   · **Scoped and stable.** Only whole units inside `scope` are sorted, ties
//     keep the order they were written in, and a unit with no resolvable key is
//     never moved or guessed at: it stands as a barrier and the sort continues
//     in the runs between barriers.
//   · **The sort generalises `sortBodies`.** Like the deferred-body tidy it
//     permutes whole blocks between the slots they already occupy, leaving the
//     whitespace between them exactly where the writer put it.
//
// # Notes, when B is laid beside A
//
// A unit of B can carry its own notes, and can be anchored inside a footnote of
// A. There are two documents, not two formatting choices:
//
//   · **`reserve`** — the commentary's notes live in a channel of their own at
//     the page foot, hanging off the base's foot sequence. The base text's own
//     notes keep the numbers the writer already saw.
//   · **`append`** — the commentary's notes are collected at the end of the
//     document in their own channel.
//
// **Never by reserving numbers inside the base text's own series.** That is the
// alternative which renumbers notes the writer has already seen numbered; a
// separate channel is how a sequence is reserved without moving one of them.
//
// # Headings, mirrored (#68)
//
// `transferHeadings` copies A's headings into the sorted commentary, at the
// boundaries where its units enter A's sections. Levels, source range and a
// level shift are configurable; the copy is a draft the writer regenerates, not
// a live link. A copied heading carries `// ksav:from-source` on the line above
// it: the next sort skips it as a linker, so a heading this module injected is
// never promoted to the unit's title. The marker is also what regenerate strips.
//
// Pure, like `deferred.ts`: text in, text and findings out. No DOM, no settings,
// no compile.

import { bothSpellings } from "./engine.gen";
import { DEFAULT_CHANNEL, channelLine, seriesOf } from "./channels";
import { DEFER_BODY_COMMANDS, opensNoteBody } from "./note-commands";
import { plainTextIn } from "./plaintext";
import {
  MAX_LEVEL,
  MAX_NAMED_LEVEL,
  SPELLING,
  scan as scanSpans,
  splitArgs,
  topLevelColon,
  type Node,
  type Scan as SpanScan,
} from "./spans";

type Lang = "he" | "en";

/** `#עוגן` / `#chunk_anchor` — the invisible anchor a unit's key can be set on. */
const ANCHOR_NAMES: ReadonlySet<string> = new Set(bothSpellings("עוגן"));

/** `#גוף_הערה` / `#note_body` — a deferred note's prose, which is a note body too. */
const DEFERRED_BODY_NAMES: ReadonlySet<string> = new Set(DEFER_BODY_COMMANDS);

/** The line a generated heading is marked with, on the line above it. */
const TRANSFER_MARKER = "// ksav:from-source";

/** Normalise a title for matching: markup has already been removed; spacing is a fact about typing, not meaning. */
function normKey(raw: string): string {
  return raw.replace(/\s+/gu, " ").trim();
}

/** `"א"` → `א`; `[א]` → `א`; anything else → itself. */
function unquote(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') return s.slice(1, -1);
  if (s.length >= 2 && s[0] === "[" && s[s.length - 1] === "]") return s.slice(1, -1).trim();
  return s;
}

/**
 * The title an `#עוגן("…")` sets, or null when this is not one (or its argument
 * is not a literal string).
 */
function anchorKeyOf(text: string, n: Node): string | null {
  if (!ANCHOR_NAMES.has(n.name) || !n.args) return null;
  const args = splitArgs(text, n.args.from, n.args.to);
  if (!args.length) return null;
  const first = args[0];
  if (topLevelColon(text, first.from, first.to) >= 0) return null;
  const key = normKey(unquote(text.slice(first.from, first.to)));
  return key || null;
}

/** The words of a heading, as a key. */
function headingTitle(scan: SpanScan, n: Node): string {
  const g = n.titleGroups?.[0] ?? n.bodies[0];
  if (!g) return "";
  return normKey(plainTextIn(scan, g.from, g.to));
}

/** One heading as a reference may record it. */
export interface HeadingRef {
  level: number;
  /** The printed title, normalised. */
  title: string;
  /** The matching key, which is the same title. */
  key: string;
  /** The heading call in the base text. */
  from: number;
  to: number;
  /** The title markup inside the call, which is copied verbatim. */
  titleFrom: number;
  titleTo: number;
  /** A level the prelude pins (`#סימן`), which no shift can move. */
  levelFixed: boolean;
}

function headingRefOf(scan: SpanScan, n: Node): HeadingRef | null {
  if (n.role !== "heading") return null;
  const key = headingTitle(scan, n);
  if (!key) return null;
  const g = n.titleGroups?.[0] ?? n.bodies[0];
  if (!g) return null;
  return {
    level: n.level ?? 1,
    title: key,
    key,
    from: n.from,
    to: n.to,
    titleFrom: g.from,
    titleTo: g.to,
    levelFixed: n.levelFixed === true,
  };
}

/** One place in the base text a commentary unit can be ordered by. */
export interface BaseReference {
  /** The normalised title a linker matches. */
  key: string;
  /** The title as shown. */
  title: string;
  /** 0-based rank in the base text's reference order. */
  rank: number;
  /** Source range in the base text; -1 for an explicit order with no source. */
  from: number;
  to: number;
  kind: "anchor" | "heading" | "explicit";
  /** Heading level, when the reference is a heading. */
  level: number | null;
  /** Index of the base note this reference stands inside, or null. */
  inNote: number | null;
  /** The headings active at this reference point, outermost first. */
  path: HeadingRef[];
}

/** A note of the base text, in source order. */
export interface BaseNote {
  index: number;
  from: number;
  to: number;
  command: string;
  channel: string;
  depth: number;
  parent: number | null;
}

/** The base text's reference order and its notes. */
export interface BaseOrder {
  /** Unique references, in rank order. */
  references: BaseReference[];
  byKey: Map<string, BaseReference>;
  notes: BaseNote[];
  headings: HeadingRef[];
}

function isNoteBody(n: Node): boolean {
  return opensNoteBody(n.name) || DEFERRED_BODY_NAMES.has(n.name);
}

/** Every note body in a scan, in source order, with the one enclosing it. */
function notesOf(scan: SpanScan): BaseNote[] {
  const out: BaseNote[] = [];
  const seen = new Map<Node, number>();
  for (const n of scan.nodes) {
    if (!isNoteBody(n)) continue;
    let parentNode: Node | null = n.parent;
    let parent: number | null = null;
    while (parentNode) {
      const held = seen.get(parentNode);
      if (held !== undefined) {
        parent = held;
        break;
      }
      parentNode = parentNode.parent;
    }
    const args = n.args ? scan.text.slice(n.args.from, n.args.to) : "";
    const index = out.length;
    seen.set(n, index);
    out.push({
      index,
      from: n.from,
      to: n.to,
      command: n.name,
      channel: seriesOf(n.name, args),
      depth: parent === null ? 0 : out[parent].depth + 1,
      parent,
    });
  }
  return out;
}

/** The innermost note whose body contains the whole range, if any. */
function enclosingNote(notes: readonly BaseNote[], from: number, to: number): number | null {
  let best: BaseNote | null = null;
  for (const n of notes) {
    if (n.from <= from && to <= n.to && (!best || n.to - n.from < best.to - best.from)) best = n;
  }
  return best ? best.index : null;
}

/**
 * The base text's reference order, read from its anchors and headings.
 *
 * Both count, in source position: an `#עוגן("…")` names a place outright, and a
 * heading's title is a place a commentary may name without one. A key repeated in
 * the base is ranked at its first occurrence; duplicates add no second rank.
 */
export function baseOrder(base: string, spans?: SpanScan): BaseOrder {
  const scan = spans ?? scanSpans(base);
  const notes = notesOf(scan);
  interface Event {
    from: number;
    to: number;
    kind: "anchor" | "heading";
    key: string;
    heading: HeadingRef | null;
  }
  const events: Event[] = [];
  for (const n of scan.nodes) {
    if (ANCHOR_NAMES.has(n.name)) {
      const key = anchorKeyOf(scan.text, n);
      if (key) events.push({ from: n.from, to: n.to, kind: "anchor", key, heading: null });
    } else if (n.role === "heading") {
      const h = headingRefOf(scan, n);
      if (h) events.push({ from: n.from, to: n.to, kind: "heading", key: h.key, heading: h });
    }
  }
  events.sort((a, b) => a.from - b.from || b.to - a.to);

  const stack: HeadingRef[] = [];
  const references: BaseReference[] = [];
  const byKey = new Map<string, BaseReference>();
  const headings: HeadingRef[] = [];
  for (const ev of events) {
    if (ev.heading) {
      const h = ev.heading;
      headings.push(h);
      while (stack.length && stack[stack.length - 1].level >= h.level) stack.pop();
      stack.push(h);
    }
    if (byKey.has(ev.key)) continue;
    const ref: BaseReference = {
      key: ev.key,
      title: ev.key,
      rank: references.length,
      from: ev.from,
      to: ev.to,
      kind: ev.kind,
      level: ev.heading ? ev.heading.level : null,
      inNote: enclosingNote(notes, ev.from, ev.to),
      path: stack.map((h) => ({ ...h })),
    };
    byKey.set(ev.key, ref);
    references.push(ref);
  }
  return { references, byKey, notes, headings };
}

/**
 * An explicit reference order, for a base text that is not in hand or for the
 * writer who wants an order the page does not spell out.
 */
export function explicitOrder(titles: readonly string[]): BaseOrder {
  const references: BaseReference[] = [];
  const byKey = new Map<string, BaseReference>();
  for (const raw of titles) {
    const key = normKey(raw);
    if (!key || byKey.has(key)) continue;
    const ref: BaseReference = {
      key,
      title: raw.trim(),
      rank: references.length,
      from: -1,
      to: -1,
      kind: "explicit",
      level: null,
      inNote: null,
      path: [],
    };
    byKey.set(key, ref);
    references.push(ref);
  }
  return { references, byKey, notes: [], headings: [] };
}

/** One boundary heading in the base text, and the marker line above it. */
function lineStartOf(text: string, at: number): number {
  return text.lastIndexOf("\n", at - 1) + 1;
}

function markerAbove(text: string, n: Node): number | null {
  if (n.role !== "heading") return null;
  const start = lineStartOf(text, n.from);
  if (text.slice(start, n.from).trim() !== "") return null;
  if (start === 0) return null;
  const prevEnd = start - 1;
  const prevStart = text.lastIndexOf("\n", prevEnd - 1) + 1;
  const line = text.slice(prevStart, prevEnd).replace(/\r$/u, "").trim();
  return line === TRANSFER_MARKER ? prevStart : null;
}

// ---------------------------------------------------------------- units

/**
 * One unit of a commentary, before an explicit title is put on it.
 *
 * A unit opens at an invisible anchor or at a heading no deeper than the unit
 * level, and runs to just before the next boundary; the whitespace between two
 * units is not part of either and stays in its slot when they move.
 */
interface RawUnit {
  index: number;
  from: number;
  to: number;
  /** Boundary nodes that open the unit, including a generated heading's node. */
  cluster: Node[];
  /** The first heading that belongs to the writer, not a transferred copy. */
  ownHeading: Node | null;
  /** True when the unit opens with a `// ksav:from-source` heading. */
  generatedHeading: boolean;
  /** The title an anchor in the unit sets, if any. */
  anchorKey: string | null;
  /** The title the unit's own heading prints, if any. */
  headingKey: string | null;
}

interface ParsedUnits {
  units: RawUnit[];
  level: number;
}

interface Candidate {
  start: number;
  end: number;
  node: Node;
  /** True for a generated heading, whose boundary begins at its marker line. */
  generated: boolean;
}

interface Cluster {
  start: number;
  end: number;
  nodes: { node: Node; generated: boolean }[];
}

/** Split a text with no structural boundaries into its blank-line paragraphs. */
function paragraphSpans(text: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let pos = 0;
  let start = -1;
  let end = -1;
  for (const line of text.split("\n")) {
    const lineStart = pos;
    const lineEnd = pos + line.length;
    if (line.trim() === "") {
      if (start >= 0) out.push({ from: start, to: end });
      start = -1;
    } else {
      if (start < 0) start = lineStart;
      let e = lineEnd;
      while (e > lineStart && /\s/u.test(text[e - 1])) e--;
      end = e;
    }
    pos = lineEnd + 1;
  }
  if (start >= 0) out.push({ from: start, to: end });
  return out;
}

/**
 * The commentary's units, in document order.
 *
 * The unit level defaults to the shallowest heading in the text — a document of
 * `#כותרת1` chapters sorts by chapter. A document with no anchor and no heading
 * at that level has no structural unit boundary at all, so its blank-line
 * paragraphs are the units; that is the shape a commentary keyed wholly by
 * titles the writer set (and never displayed) arrives in.
 */
function parseUnits(text: string, scan: SpanScan, level?: number): ParsedUnits {
  const headings = scan.nodes.filter((n) => n.role === "heading");
  const unitLevel =
    level ?? (headings.length ? Math.min(...headings.map((n) => n.level ?? 1)) : 1);

  const real: Candidate[] = [];
  const generated: Candidate[] = [];
  for (const n of headings) {
    if ((n.level ?? 1) > unitLevel) continue;
    const mark = markerAbove(text, n);
    const c: Candidate = { start: mark ?? n.from, end: n.to, node: n, generated: mark !== null };
    (c.generated ? generated : real).push(c);
  }
  const anchorNodes = scan.nodes.filter((n) => ANCHOR_NAMES.has(n.name) && n.depth === 0);
  for (const n of anchorNodes) {
    real.push({ start: n.from, end: n.to, node: n, generated: false });
  }

  // A document whose only boundaries would be headings this module transferred
  // has no structural boundaries of its own: its paragraphs are the units, and
  // a transferred heading rides along inside the paragraph it was placed in.
  // That is also the shape the clarification asks about — a title the writer set
  // and did not display must not turn into a title the sorter reads back.
  if (!real.length) {
    const units: RawUnit[] = paragraphSpans(text).map((p, index) => ({
      index,
      from: p.from,
      to: p.to,
      cluster: [],
      ownHeading: null,
      generatedHeading: false,
      anchorKey: null,
      headingKey: null,
    }));
    return { units, level: unitLevel };
  }

  const candidates = [...real, ...generated].sort(
    (a, b) => a.start - b.start || b.end - a.end,
  );

  const clusters: Cluster[] = [];
  for (const c of candidates) {
    const last = clusters[clusters.length - 1];
    if (last && (c.start <= last.end || text.slice(last.end, c.start).trim() === "")) {
      last.end = Math.max(last.end, c.end);
      last.nodes.push({ node: c.node, generated: c.generated });
    } else {
      clusters.push({ start: c.start, end: c.end, nodes: [{ node: c.node, generated: c.generated }] });
    }
  }

  const units: RawUnit[] = [];
  for (let i = 0; i < clusters.length; i++) {
    const cl = clusters[i];
    const nextStart = i + 1 < clusters.length ? clusters[i + 1].start : text.length;
    let to = nextStart;
    while (to > cl.start && /\s/u.test(text[to - 1])) to--;
    if (to <= cl.start) continue;
    const headingNodes = cl.nodes.filter((x) => x.node.role === "heading");
    const generatedHeading = headingNodes[0]?.generated ?? false;
    const ownHeading = headingNodes.find((x) => !x.generated)?.node ?? null;
    const anchor = anchorNodes.find((n) => n.from >= cl.start && n.from < to) ?? null;
    units.push({
      index: units.length,
      from: cl.start,
      to,
      cluster: cl.nodes.map((x) => x.node),
      ownHeading,
      generatedHeading,
      anchorKey: anchor ? anchorKeyOf(text, anchor) : null,
      headingKey: ownHeading ? headingTitle(scan, ownHeading) || null : null,
    });
  }
  return { units, level: unitLevel };
}

/** Where a unit's key came from. */
export type KeySource = "set" | "anchor" | "heading" | "none";

interface KeyedUnit extends RawUnit {
  key: string | null;
  source: KeySource;
}

/**
 * Put a key on every unit. The precedence is the decision the clarification
 * asks for: a title the writer set, then an invisible anchor's title, then the
 * unit's own heading — and never a heading this module transferred.
 */
function keyUnits(units: readonly RawUnit[], linkers?: readonly (string | null | undefined)[]): KeyedUnit[] {
  return units.map((u, i): KeyedUnit => {
    const raw = linkers?.[i];
    const set = raw ? normKey(raw) : "";
    if (set) return { ...u, key: set, source: "set" };
    if (u.anchorKey) return { ...u, key: u.anchorKey, source: "anchor" };
    if (u.headingKey) return { ...u, key: u.headingKey, source: "heading" };
    return { ...u, key: null, source: "none" };
  });
}

/** One unit as a sort reports it. */
export interface UnitResult {
  index: number;
  from: number;
  to: number;
  key: string | null;
  source: KeySource;
  rank: number | null;
  inScope: boolean;
  /** The slot this unit ended in, in the original numbering of units. */
  placed: number;
  moved: boolean;
}

export interface SortOptions {
  /** Sort only whole units inside this source range of the commentary. */
  scope?: { from?: number; to?: number };
  /** The heading level whose headings open a unit; default the shallowest heading. */
  level?: number;
  /** Titles the writer set on units, in document order; null falls through to the unit itself. */
  linkers?: readonly (string | null | undefined)[];
}

export interface SortResult {
  text: string;
  /** How many slots received a different unit than the one that occupied them. */
  moved: number;
  units: UnitResult[];
  /** Units whose key matched no reference in the base text. */
  unlinked: UnitResult[];
  base: BaseOrder;
}

/**
 * Sort the commentary's units into the base text's reference order.
 *
 * A run of consecutive sortable units is stably sorted by rank; an unresolved
 * unit, a unit outside the scope and the front matter before the first unit are
 * barriers, never guessed at. The whitespace between units stays in its slot, so
 * a sort that moves nothing returns the text unchanged, byte for byte.
 */
export function sortCommentary(
  commentary: string,
  base: string | BaseOrder,
  options: SortOptions = {},
): SortResult {
  const order = typeof base === "string" ? baseOrder(base) : base;
  const scan = scanSpans(commentary);
  const { units } = parseUnits(commentary, scan, options.level);
  const keyed = keyUnits(units, options.linkers);
  const lo = options.scope?.from ?? 0;
  const hi = options.scope?.to ?? commentary.length;
  const inScope = (u: RawUnit) => u.from >= lo && u.to <= hi;
  const ranks: (number | null)[] = keyed.map((u) => {
    if (!u.key) return null;
    const ref = order.byKey.get(u.key);
    return ref ? ref.rank : null;
  });

  const slots = units.map((_, i) => i);
  let i = 0;
  while (i < units.length) {
    if (!inScope(units[i]) || ranks[i] === null) {
      i++;
      continue;
    }
    let j = i;
    while (j < units.length && inScope(units[j]) && ranks[j] !== null) j++;
    const run = slots.slice(i, j);
    run.sort((a, b) => {
      const ra = ranks[a] ?? 0;
      const rb = ranks[b] ?? 0;
      return ra - rb || a - b;
    });
    for (let k = i; k < j; k++) slots[k] = run[k - i];
    i = j;
  }

  let out = "";
  let cursor = 0;
  let moved = 0;
  const placedOf = new Map<number, number>();
  for (let slot = 0; slot < units.length; slot++) {
    const target = slots[slot];
    if (target !== slot) moved++;
    placedOf.set(target, slot);
    out += commentary.slice(cursor, units[slot].from);
    out += commentary.slice(units[target].from, units[target].to);
    cursor = units[slot].to;
  }
  out += commentary.slice(cursor);

  const results: UnitResult[] = keyed.map((u, idx) => {
    const placed = placedOf.get(idx) ?? idx;
    return {
      index: idx,
      from: u.from,
      to: u.to,
      key: u.key,
      source: u.source,
      rank: ranks[idx],
      inScope: inScope(u),
      placed,
      moved: placed !== idx,
    };
  });
  return {
    text: out,
    moved,
    units: results,
    unlinked: results.filter((u) => u.rank === null),
    base: order,
  };
}

// ---------------------------------------------------------------- notes

/** How the commentary's own notes meet the base text's footnote flow. */
export type Interweave = "reserve" | "append";

export interface NotePlanOptions {
  /** `reserve` (default): own channel at the foot; `append`: own channel at the end. */
  interweave?: Interweave;
  /** The channel name the commentary's notes are given. */
  channel?: string;
  lang?: Lang;
  /** Keys for the sorted commentary's units, when they are not on anchors or headings. */
  linkers?: readonly (string | null | undefined)[];
  level?: number;
}

/** One note as the combined document places and numbers it. */
export interface PlannedNote {
  side: "base" | "commentary";
  /** The commentary unit the note is written in, or null for a base note. */
  unit: number | null;
  from: number;
  to: number;
  command: string;
  /** The series that numbers the note. */
  series: string;
  /** 1-based number within its series. */
  number: number;
  /** The note this one is nested under: a base note for a commentary note, or its parent note. */
  under: number | null;
  placement: "foot" | "end" | "unchanged";
}

/** The note flow of a base text and its sorted commentary, as one plan. */
export interface NotePlan {
  interweave: Interweave;
  channel: string;
  base: PlannedNote[];
  commentary: PlannedNote[];
  /** The `#ערוץ(…)` lines the combined document needs, in its language. */
  declarations: string[];
}

function detectLang(scan: SpanScan): Lang {
  let he = 0;
  let en = 0;
  for (const n of scan.nodes) {
    if (n.lang === "en") en++;
    else he++;
  }
  return en > he ? "en" : "he";
}

function numbered(notes: readonly BaseNote[], seriesOfNote: (n: BaseNote) => string): Map<number, number> {
  const count = new Map<string, number>();
  const out = new Map<number, number>();
  for (const n of notes) {
    const series = seriesOfNote(n);
    const next = (count.get(series) ?? 0) + 1;
    count.set(series, next);
    out.set(n.index, next);
  }
  return out;
}

/**
 * Plan the note flow when the commentary is laid beside its base text.
 *
 * The two answers differ in the document, not in typography: `reserve` gives the
 * commentary's notes a reserved sequence of their own at the page foot, hanging
 * off the base's foot notes; `append` collects that same sequence at the end.
 * In both, the base text's notes keep the numbers they have in the base text
 * alone — no base note is ever renumbered to make room.
 */
export function notePlan(
  base: string | BaseOrder,
  commentary: string,
  options: NotePlanOptions = {},
): NotePlan {
  const order = typeof base === "string" ? baseOrder(base) : base;
  const interweave = options.interweave ?? "reserve";
  const channel = options.channel ?? "פירוש";
  const baseNotes = order.notes;
  const baseNumbers = numbered(baseNotes, (n) => n.channel);
  const base: PlannedNote[] = baseNotes.map((n) => ({
    side: "base",
    unit: null,
    from: n.from,
    to: n.to,
    command: n.command,
    series: n.channel,
    number: baseNumbers.get(n.index) ?? 1,
    under: n.parent,
    placement: "unchanged",
  }));

  const scan = scanSpans(commentary);
  const { units } = parseUnits(commentary, scan, options.level);
  const keyed = keyUnits(units, options.linkers);
  const lang = options.lang ?? detectLang(scan);
  const notes = notesOf(scan);
  const placement: "foot" | "end" = interweave === "reserve" ? "foot" : "end";

  let next = 0;
  const commentaryNotes: PlannedNote[] = notes.map((n) => {
    const unitIndex = units.findIndex((u) => n.from >= u.from && n.from < u.to);
    const unit = unitIndex >= 0 ? keyed[unitIndex] : null;
    const ref = unit?.key ? order.byKey.get(unit.key) : undefined;
    next++;
    return {
      side: "commentary",
      unit: unitIndex >= 0 ? unitIndex : null,
      from: n.from,
      to: n.to,
      command: n.command,
      series: channel,
      number: next,
      under: ref ? ref.inNote : null,
      placement,
    };
  });

  const declaration =
    interweave === "reserve"
      ? channelLine(channel, { source: DEFAULT_CHANNEL, placement: "רגל" }, lang)
      : channelLine(channel, { placement: "סוף" }, lang);

  return {
    interweave,
    channel,
    base,
    commentary: commentaryNotes,
    declarations: [declaration],
  };
}

// ---------------------------------------------------------------- headings (#68)

export interface TransferOptions {
  /** Which base heading levels are copied; omitted means every level. */
  levels?: readonly number[];
  /** Only reference points inside this base source range mirror headings. */
  scope?: { from?: number; to?: number };
  /** Added to each copied heading's level, clamped to 1..MAX_LEVEL. */
  shift?: number;
  /** The level whose headings open a commentary unit; default the shallowest. */
  level?: number;
  /** The titles `sortCommentary` was given for units, in the sorted text's order. */
  linkers?: readonly (string | null | undefined)[];
  /** Language of the copied heading calls; default the commentary's own. */
  lang?: Lang;
}

/** One heading `transferHeadings` placed, with where it landed. */
export interface PlacedHeading {
  /** Range of the generated block (marker, heading and its newline) in the result. */
  from: number;
  to: number;
  /** The level the heading is written at. */
  level: number;
  /** The base heading's normalised title. */
  title: string;
  /** The base heading's source range. */
  baseFrom: number;
  baseTo: number;
  /** The commentary unit the heading stands before. */
  unit: number;
}

export interface TransferResult {
  text: string;
  inserted: PlacedHeading[];
  /** Units whose reference had no heading to copy, or stood outside the scope. */
  skipped: number;
}

/** The heading call for a level, in the language the commentary is written in. */
function headingCall(level: number, titleMarkup: string, lang: Lang): string {
  const lvl = Math.min(Math.max(1, level), MAX_LEVEL);
  if (lvl <= MAX_NAMED_LEVEL) {
    return `#${SPELLING.headingNamed[lang]}${lvl}[${titleMarkup}]`;
  }
  return `#${SPELLING.headingGeneric[lang]}(${SPELLING.headingLevel[lang]}: ${lvl})[${titleMarkup}]`;
}

/**
 * The commentary without the headings a previous transfer placed, marker lines
 * and the newline after each removed too — the exact block `transferHeadings`
 * writes, so a regenerate puts back the same text it removed.
 */
function stripTransferred(text: string): string {
  const scan = scanSpans(text);
  const blocks: { from: number; to: number }[] = [];
  for (const n of scan.nodes) {
    if (n.role !== "heading") continue;
    const mark = markerAbove(text, n);
    if (mark === null) continue;
    const to = text[n.to] === "\n" ? n.to + 1 : n.to;
    blocks.push({ from: mark, to });
  }
  if (!blocks.length) return text;
  blocks.sort((a, b) => b.from - a.from);
  let out = text;
  for (const b of blocks) out = out.slice(0, b.from) + out.slice(b.to);
  return out;
}

/**
 * Mirror the base text's headings into the sorted commentary (#68).
 *
 * At each sort boundary the base heading path active at that unit's reference
 * is copied in — filtered by `levels` and `scope`, shifted by `shift` — and only
 * the part that changed since the previous unit is written. An existing heading
 * of the writer's that already says the same thing is left alone rather than
 * duplicated.
 *
 * The copy is version 1 of a draft, not a live link: running this again strips
 * the previous copies first and writes the headings the current sorted text
 * needs. A copied heading carries [`TRANSFER_MARKER`] above it, and the sort
 * reads that marker: a transferred heading is never promoted to a unit's
 * ordering key, so a second sort cannot re-order against its own furniture.
 */
export function transferHeadings(
  commentary: string,
  base: string,
  options: TransferOptions = {},
): TransferResult {
  const order = baseOrder(base);
  const stripped = stripTransferred(commentary);
  const scan = scanSpans(stripped);
  const { units } = parseUnits(stripped, scan, options.level);
  const keyed = keyUnits(units, options.linkers);
  const lang = options.lang ?? detectLang(scan);
  const shift = options.shift ?? 0;
  const levels = options.levels ? new Set(options.levels) : null;
  const lo = options.scope?.from ?? 0;
  const hi = options.scope?.to ?? base.length;

  let skipped = 0;
  let lastPath: number[] = [];
  const inserts: {
    at: number;
    block: string;
    heading: HeadingRef;
    level: number;
    unit: number;
  }[] = [];

  for (const u of keyed) {
    const ref = u.key ? order.byKey.get(u.key) : undefined;
    if (!ref || ref.from < lo || ref.from > hi) {
      skipped++;
      continue;
    }
    const desired = ref.path.filter(
      (h) => h.from >= lo && h.from <= hi && (!levels || levels.has(h.level)),
    );
    if (!desired.length) {
      skipped++;
      lastPath = [];
      continue;
    }
    let common = 0;
    while (
      common < lastPath.length &&
      common < desired.length &&
      lastPath[common] === desired[common].from
    ) {
      common++;
    }
    const own = u.ownHeading ? headingTitle(scan, u.ownHeading) : "";
    for (let i = common; i < desired.length; i++) {
      const h = desired[i];
      const level = h.levelFixed
        ? h.level
        : Math.min(Math.max(1, h.level + shift), MAX_LEVEL);
      // The writer already has this heading at the boundary; do not print it
      // twice. It is skipped only when it says the same words at the same level.
      if (i === common && u.ownHeading && own === h.title && (u.ownHeading.level ?? 1) === level) {
        continue;
      }
      const markup =
        level === h.level
          ? base.slice(h.from, h.to)
          : headingCall(level, base.slice(h.titleFrom, h.titleTo), lang);
      const block = `${TRANSFER_MARKER}\n${markup}\n`;
      inserts.push({ at: u.from, block, heading: h, level, unit: u.index });
    }
    lastPath = desired.map((h) => h.from);
  }

  let out = "";
  let cursor = 0;
  const inserted: PlacedHeading[] = [];
  for (const ins of inserts) {
    out += stripped.slice(cursor, ins.at);
    const from = out.length;
    out += ins.block;
    inserted.push({
      from,
      to: out.length,
      level: ins.level,
      title: ins.heading.title,
      baseFrom: ins.heading.from,
      baseTo: ins.heading.to,
      unit: ins.unit,
    });
    cursor = ins.at;
  }
  out += stripped.slice(cursor);
  return { text: out, inserted, skipped };
}
