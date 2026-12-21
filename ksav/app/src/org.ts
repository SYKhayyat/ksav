// Org mode, in and out.
//
// # Why this one, and why both directions
//
// Asked for explicitly, and separately from the export list it first appeared
// in. Of every interchange format on that list it is the one whose structure is
// closest to this application's own: headings with levels, folded subtrees,
// footnotes with named labels, `#+` keyword lines, and inline markup with paired
// delimiters. A sefer is a tree of headings with notes hanging off it, and so is
// an Org file.
//
// The risk was never the parsing. Org is a plain-text tree and the grammar fits
// on a page. The risk is the two decisions this file exists to make, once each:
//
//   **going out**, what happens to the things Org has no word for — a note
//   apparatus with eleven surfaces, columns, page regions, tiered notes;
//   **coming in**, what happens to the things Ksav has no word for — property
//   drawers, TODO keywords, tags, scheduling, `#+` keywords nobody reads.
//
// Both answers are the same shape and it is the one `docx.ts` already argued
// for: a bad conversion is worse than an honest gap. Something that cannot come
// across is dropped and *named* in `dropped`, which `main.ts` puts in front of
// the writer in one sentence. An import that quietly loses the drawers is the
// kind of thing somebody discovers a month later.
//
// # What is shared, and what is not
//
// Going out is a `Dialect` over `interchange.ts`'s walk, so what a construct
// *means* is stated once for Markdown, plain text and Org alike, and only the
// spelling is here. Coming in has no such sibling — `docx.ts` reads a zip of XML
// and this reads lines — so the two importers share their result shape and their
// direction heuristic and nothing else, which is all they actually have in
// common.

import type { AtomKind, Dialect, EmphasisKind, ImportResult } from "./interchange";
import { mostlyHebrew, render } from "./interchange";
import { typstContent } from "./typst-escape";

// ---------------------------------------------------------------- going out

/**
 * Org's paired delimiters, and the one place it has nothing.
 *
 * `mark` is highlighting, which Org does not have in any form its exporters
 * agree on. Underline is the nearest thing that survives to HTML, PDF and a
 * terminal alike, and losing the colour is the smaller loss — the alternative
 * is dropping the emphasis and with it the fact that the writer marked the words
 * at all.
 */
const WRAP: Record<EmphasisKind, string> = {
  bold: "*",
  italic: "/",
  strike: "+",
  code: "~",
  mark: "_",
};

const BREAKS: Record<AtomKind, string> = {
  // Five dashes on a line of their own, which is Org's rule.
  rule: "\n\n-----\n\n",
  // Org has no pages, so a page break has nothing to be. It becomes the rule for
  // the same reason Markdown's does: a sefer whose chapters were divided by page
  // breaks arrives as one undivided wall of text otherwise, and the reader has
  // lost something they could see.
  pagebreak: "\n\n-----\n\n",
  // `\\` at the end of a line is Org's forced break, and it is the whole reason
  // this is not just "\n" — a bare newline in Org continues the paragraph.
  linebreak: "\\\\\n",
  colbreak: "\n\n",
  // A gap is vertical space, and Org has no syntax for it — `______` was a rule
  // spelled with underscores, which is not the same statement (#129).
  gap: "\n\n",
  vspace: "\n\n",
  hspace: " ",
};

export const ORG: Dialect = {
  atom: (kind) => BREAKS[kind],
  // No ceiling, unlike Markdown's six. Org counts stars, so `#כותרת(רמה: 9)`
  // survives as nine of them and the outline comes across whole — which is the
  // single strongest reason this format was worth having.
  heading: (level, text) => `\n\n${"*".repeat(Math.max(level, 1))} ${text}\n\n`,
  emphasis: (kind, text) => WRAP[kind] + text + WRAP[kind],
  listItem: (i, kind, text) => (kind === "number" ? `${i}. ` : "- ") + text + "\n",
  notes: (all) => "\n\n" + all.map((n, k) => `[fn:${k + 1}] ${n}`).join("\n") + "\n",
  /**
   * An Org table, with a rule under the head only if there was a head.
   *
   * The opposite of Markdown, which has to invent one because a headerless
   * Markdown table does not render at all. Org renders either, so a rule under a
   * row that is not a header would be this converter asserting something the
   * document never said.
   */
  table: (rows, cols, header) => {
    const line = (r: string[]) => "| " + r.concat(Array(cols).fill("")).slice(0, cols).join(" | ") + " |";
    const out = rows.map(line);
    if (header && out.length > 1) out.splice(1, 0, "|" + "---+".repeat(cols - 1) + "---|");
    return out.join("\n");
  },
  quote: (text) => `\n\n#+begin_quote\n${text}\n#+end_quote\n\n`,
  // Org is the one format here that *has* both shapes, so nothing degrades.
  // A description list item is `- term :: definition`, and it is the reason a
  // definition list was worth separating from prose in the first place (#200).
  pair: (kind, first, second) =>
    kind === "definition"
      ? `- ${first} :: ${second}\n`
      : `\n\n#+begin_quote\n${second}\n#+end_quote\n\n${first}\n`,
  // `\[…\]` and `$…$` are Org's LaTeX fragments, which is what its exporters and
  // its own preview both read.
  //
  // A display formula keeps its paragraph to itself only when it already stood
  // in one. Writing `\n\n\[…\]\n\n` unconditionally split the sentence it was
  // written in and pulled it out of the note it was written in (#394): the
  // importer reads `\[…\]` in running text as an inline formula, so the export
  // has nothing to gain by moving it.
  formula: (math, display) => (display ? `\\[${math}\\]` : `$${math}$`),
  // A document's title has a spelling of its own in Org, and writing it as a
  // level-1 heading lost it: `#+TITLE:` came back `#כותרת1` (#376).
  title: (level, text) => (level <= 1 ? `\n\n#+TITLE: ${text}\n\n` : `\n\n#+SUBTITLE: ${text}\n\n`),
  /**
   * `[fn:1]` is a definition in Org when it starts a line, and nothing in the
   * syntax tells the two apart — a paragraph that opens with a note exported
   * its marker at column 0 and re-imported as a second definition (#391).
   * The inline form says the same thing anywhere.
   */
  note: (text, collect, atLineStart) => (atLineStart ? `[fn::${text}]` : `[fn:${collect(text)}]`),
  image: (name) => `[[file:${name}]]`,
  xref: () => "(§)",
};

/**
 * Convert a Ksav document to Org.
 *
 * The one thing done after the walk: `\\` is a forced line break in Org only
 * when it ends a line that another line follows. `#מעבר_שורה` at the end of a
 * source line produces the marker and then meets the source's own newline, and
 * the pair reads as a paragraph break with a stray `\\` above it — which is a
 * blank line where the writer asked for none. Markdown has no equivalent
 * problem because its marker is two spaces, which a blank line simply absorbs.
 */
export function toOrg(source: string): string {
  return render(source, ORG).replace(/\\\\\n\n+/g, "\\\\\n");
}

// ---------------------------------------------------------------- coming in

/**
 * One inline markup pattern.
 *
 * Two rules, both Org's own: the delimiters hug their content (no space just
 * inside them), and they stand on a border — start of line or whitespace or an
 * opening bracket before, end of line or whitespace or punctuation after. The
 * hug was here from the first version and the border was not, so `1/8000s`,
 * `On/Off` and `M/S` each opened an italic that closed somewhere later in the
 * paragraph (#406). A slash inside a word is a slash, not a marker.
 */
function inlinePattern(delim: string, hebrewBorder = false): RegExp {
  const d = delim.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Start of line, whitespace, or an opening bracket before; end of line,
  // whitespace, or punctuation after. Escaped the short way: the `u` flag
  // rejects an identity escape like `\'`.
  //
  // `/` also takes a Hebrew letter as a border, and only `/`. Org's own sets do
  // not hold a letter, but in a sefer a prefix letter (`ו`, `ה`, `ב`) glued to
  // an italic word is ordinary: `ו/נטוי/` is how this application exports
  // `ו#נטוי[נטוי]`, and reading it back as prose broke the round trip. The same
  // leniency for `*` made `/*א*/` and `/*ב*/` pair across a comma — a star
  // after a letter is too common to open an emphasis on.
  const hebrew = hebrewBorder ? "\\u05d0-\\u05ea" : "";
  const before = `(^|[\\s\\-({'"${hebrew}])`;
  const after = `(?=$|[\\s\\-.,;:!?'")\\]}\\]${hebrew}])`;
  return new RegExp(`${before}${d}([^\\s${d}](?:[^${d}]*[^\\s${d}])?)${d}${after}`, "gu");
}

/** Inline markup, resolved after the block structure is known. */
const INLINE: [RegExp, string][] = [
  // Order matters only in that `=verbatim=` and `~code~` must be taken before
  // anything can be found inside them.
  [inlinePattern("="), "קוד"],
  [inlinePattern("~"), "קוד"],
  [inlinePattern("*"), "הדגשה"],
  [inlinePattern("/", true), "נטוי"],
  [inlinePattern("+"), "קו_חוצה"],
  [inlinePattern("_"), "קו_תחתון"],
];

/**
 * The one marker that separates generated markup from the writer's words.
 *
 * Everything below inserts `\0…\0` around markup it produces, always in balanced
 * pairs, and the final pass escapes only the parts that fall outside them. That
 * is not a flourish: `docx.ts` records the bug this prevents, where a generated
 * `#מעבר_שורה` was escaped along with the prose and set as the literal words in
 * the middle of a sentence — and the test that was supposed to catch it asserted
 * `.includes("#מעבר_שורה")`, which `\#מעבר_שורה` satisfies.
 *
 * Balanced pairs are what makes it work: every insertion adds an even number of
 * markers, so the parity of everything after it is unchanged and one `split` at
 * the end can tell the two kinds apart no matter how deeply they nest.
 */
const M = "\u0000";
const markup = (s: string) => M + s + M;

/** What a run of Org text needs to know about the document it is part of. */
interface FootnoteContext {
  /** Every definition by label, as the lines it was written in. */
  footnotes: Map<string, string[]>;
  dropped: Set<string>;
  /** The labels a citation actually reached. */
  cited: Set<string>;
  /** The definitions being expanded right now, so a cycle can be named. */
  resolving: Set<string>;
}

/**
 * The finished text of a raw conversion: the marked parts go in as they stand
 * and everything between them is escaped for Typst markup.
 *
 * This runs **once**, at whatever level is going to print. A nested note is
 * converted raw and spliced into its parent, whose own escape pass then treats
 * the whole note — markers and all — as one balanced thing. Escaping the inner
 * note on its own escaped its command name a second time (#353).
 */
function escape(raw: string): string {
  const parts = raw.split(M);
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    let piece = i % 2 === 1 ? parts[i] : typstContent(parts[i]);
    // `#הערה[…](…)`: a `(` written straight after a note marker with no space
    // is Typst's second argument list of the same call, so its commas become
    // "missing comma between arguments" (#378). Escape that parenthesis
    // alone; ordinary prose parentheses stay as they are.
    if (i % 2 === 0 && i > 1 && piece.startsWith("(")) piece = "\\" + piece;
    out += piece;
  }
  return out;
}

/** A paragraph's lines, raw: forced breaks, markup markers, no escaping yet. */
function paragraphToKsav(lines: string[], ctx: FootnoteContext): string {
  let out = "";
  let afterBreak = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    // `\\` at the end of a line is Org's forced break (#392). Reading it as
    // prose escaped both backslashes, printed them, and ended the paragraph.
    const forced = line.endsWith("\\\\");
    const text = forced ? line.slice(0, -2) : line;
    const piece = rawKsav(text, ctx) + (forced ? markup("#מעבר_שורה") : "");
    if (out === "") out = piece;
    // A soft newline in Org prints as a space. After a forced break it is the
    // break's own end — the command needs a separator before the next letter,
    // and a space there would print one.
    else out += (afterBreak ? "\n" : " ") + piece;
    afterBreak = forced;
  }
  return out;
}

/**
 * A footnote definition's lines as the body of a `#הערה[…]` (#364, #353).
 *
 * A definition is not one line: it runs to the next definition, the next
 * heading, or two blank lines, and what is inside it is read with the same
 * rules as the document's own body — paragraphs, `+` lists, emphasis, and a
 * citation of another note, which becomes a note inside this one.
 */
function definitionBody(lines: string[], ctx: FootnoteContext): string {
  const blocks: string[] = [];
  let para: string[] = [];
  let items: string[] = [];
  let ordered = false;
  const flushPara = () => {
    if (!para.length) return;
    blocks.push(paragraphToKsav(para, ctx));
    para = [];
  };
  const flushList = () => {
    if (!items.length) return;
    const command = ordered ? "ממוספרת" : "רשימה";
    // The call's own punctuation is markup; only the items are the writer's
    // words, and they carry their own markers already.
    blocks.push(
      markup(`#${command}(\n`) +
        items.map((i) => "  " + markup("פריט[") + i + markup("],")).join("\n") +
        "\n" +
        markup(")"),
    );
    items = [];
    ordered = false;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    const item = /^(\s*)(?:([-+*])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item && (item[3] || item[2] !== "*" || item[1].length > 0)) {
      flushPara();
      ordered = !!item[3];
      items.push(rawKsav(item[4], ctx));
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  return blocks.join("\n\n");
}

/** One note as Ksav markup: `#הערה[…]` around its converted body. */
const noteOf = (body: string) => `${markup("#הערה[")}${body}${markup("]")}`;

/** The note an inline `[fn::…]` or `[fn:name: …]` carries, where it stands. */
function inlineNote(text: string, ctx: FootnoteContext): string {
  return noteOf(rawKsav(text.trim(), ctx));
}

/** The note a `[fn:label]` points at, or the reason there is none. */
function referencedNote(label: string, ctx: FootnoteContext): string {
  // A cycle (`fn:1` cites `fn:2` cites `fn:1`) has nowhere to stop, so it is
  // cut and named rather than followed until the stack runs out.
  if (ctx.resolving.has(label)) {
    ctx.dropped.add("footnote references that cite each other");
    return "";
  }
  const lines = ctx.footnotes.get(label);
  if (lines == null) {
    // A reference with no definition: Org allows it and prints the label.
    // Dropping it silently would take away a sentence's only sign that
    // something was meant to be said here.
    ctx.dropped.add("footnote references with no definition");
    return "";
  }
  // Remember that this definition was *used*, so the ones that were not can
  // be answered for at the end of the document (see `fromOrg`).
  ctx.cited.add(label);
  ctx.resolving.add(label);
  const body = definitionBody(lines, ctx);
  ctx.resolving.delete(label);
  return noteOf(body);
}

/**
 * The three shapes of `[fn:…]`, matched at the bracket. A note's text may hold
 * brackets of its own (`[fn:: ראה [שם]]`), which the first version's `[^\]]+`
 * cut in half; one level of nesting is what that costs instead of a second
 * bracket-depth walker, which `spans.ts` owns.
 */
const ANON_INLINE = /\[fn::((?:[^[\]]|\[[^[\]]*\])*)\]/uy;
const NAMED_INLINE = /\[fn:([^\]:\s][^\]:]*):\s*((?:[^[\]]|\[[^[\]]*\])*)\]/uy;
const LABEL_REF = /\[fn:([^\]:]+)\]/uy;

/**
 * Every `[fn:…]` in a line, resolved: an inline note stays where it stands, a
 * labelled citation becomes the note it names.
 */
function resolveFootnotes(line: string, ctx: FootnoteContext): string {
  let out = "";
  let i = 0;
  for (let at = line.indexOf("[fn:", i); at >= 0; at = line.indexOf("[fn:", i)) {
    out += line.slice(i, at);
    let m: RegExpExecArray | null;
    ANON_INLINE.lastIndex = at;
    if ((m = ANON_INLINE.exec(line))) {
      out += inlineNote(m[1], ctx);
      i = at + m[0].length;
      continue;
    }
    NAMED_INLINE.lastIndex = at;
    if ((m = NAMED_INLINE.exec(line))) {
      out += inlineNote(m[2], ctx);
      i = at + m[0].length;
      continue;
    }
    LABEL_REF.lastIndex = at;
    if ((m = LABEL_REF.exec(line))) {
      out += referencedNote(m[1].trim(), ctx);
      i = at + m[0].length;
      continue;
    }
    // An unclosed `[fn:` is not markup; it is prose, and is escaped as such.
    out += line.slice(at, at + 4);
    i = at + 4;
  }
  out += line.slice(i);
  return out;
}

/**
 * One run of Org text as Ksav markup, footnotes and all.
 *
 * Ordered, and the order is the argument: footnotes are resolved first, before
 * the inline passes run, so a note containing `*bold*` gets its bold — and a
 * citation inside a definition is resolved when the definition is expanded.
 */
function rawKsav(line: string, ctx: FootnoteContext): string {
  let out = resolveFootnotes(line, ctx);

  // Links next: their `[[…][…]]` brackets would otherwise be escaped.
  out = out.replace(/\[\[([^\]]+)\](?:\[([^\]]*)\])?\]/g, (_m, target: string, label?: string) => {
    if (/^file:/i.test(target) && /\.(png|jpe?g|gif|svg|webp)$/i.test(target)) {
      return markup(`#תמונה("${target.replace(/^file:/i, "")}")`);
    }
    // Ksav has no hyperlink command, so a link becomes what it said. Losing the
    // address is real and is reported; losing the sentence would not be.
    ctx.dropped.add("links");
    return label ?? target;
  });

  // Maths, before the emphasis patterns can find a `/` inside `\frac`.
  out = out
    .replace(/\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$/g, (_m, a: string, b: string) =>
      markup(`#נוסחה("${(a ?? b).trim().replace(/["\\]/g, "\\$&")}")`))
    .replace(/\$([^$\n]+)\$/g, (_m, m1: string) =>
      markup(`#נוסחה_בשורה("${m1.trim().replace(/["\\]/g, "\\$&")}")`));

  for (const [re, command] of INLINE) {
    out = out.replace(re, (_m, pre: string, inner: string) =>
      `${pre}${markup(`#${command}[`)}${inner}${markup("]")}`);
  }

  return out;
}

/** One line of Org prose as finished Ksav. */
const textToKsav = (line: string, ctx: FootnoteContext): string => escape(rawKsav(line, ctx));

/** A `#+begin_x` … `#+end_x` block, once its lines are in hand. */
function blockToKsav(
  kind: string,
  lines: string[],
  convert: (line: string) => string,
  dropped: Set<string>,
): string {
  const body = lines.map(convert);
  if (kind === "quote") return `#ציטוט[\n${body.join("\n")}\n]`;
  if (kind === "center") return `#מרכז[${body.join("#מעבר_שורה\n")}]`;
  if (kind === "verse") return body.join("#מעבר_שורה\n");
  if (kind === "src" || kind === "example") {
    // The lines are code and their breaks are load-bearing, so they are kept
    // rather than reflowed into a paragraph — and they are escaped as prose
    // without any inline pass, because a `/` in a path is not italics.
    return `#קוד[${lines.map((l) => typstContent(l)).join("#מעבר_שורה\n")}]`;
  }
  dropped.add(`#+begin_${kind} blocks`);
  return body.join("\n");
}

/** Does the block that starts after `at` (skipping blank lines) cite `label`? */
function nonBlankBlockCites(lines: string[], at: number, label: string): boolean {
  const cite = new RegExp(`\\[fn:${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\]:]`);
  let k = at;
  while (k < lines.length && !lines[k].trim()) k++;
  for (; k < lines.length; k++) {
    const l = lines[k];
    if (!l.trim()) return false;
    if (cite.test(l)) return true;
  }
  return false;
}

/**
 * Read an Org file into Ksav markup.
 *
 * Line-based, because Org is. The one piece of state that outlives a line is the
 * list being accumulated: Org writes a list as consecutive lines and Ksav writes
 * it as one call with the items inside, so the items are gathered and flushed
 * when something that is not an item arrives.
 */
export function fromOrg(text: string): ImportResult {
  const dropped = new Set<string>();
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];

  // Footnote definitions, by label, gathered in a first pass.
  //
  // Before anything else, because Org lets a note be *referenced* pages above
  // where it is defined — the reference is a label, not a position — and a
  // one-pass reader would resolve the early ones to nothing.
  //
  // A definition keeps **every** line it runs through, which is the rule the
  // round-trip check reads off the Org file (see `readOrg` in
  // `test/rules/roundtrip.mjs`): it runs until the next definition, the next
  // heading, or two consecutive blank lines — Org's own boundary, measured
  // against Emacs. Reading only the first line put the rest in the body (#364).
  const footnotes = new Map<string, string[]>();
  /** Where each definition starts and where its lines stop, for the main loop. */
  const definitionEnd = new Map<number, number>();
  const ctx: FootnoteContext = { footnotes, dropped, cited: new Set(), resolving: new Set() };
  const DEF_LINE = /^\[fn:([^\]:]+)\]\s*(.*)$/;
  const HEADING_LINE = /^(\*+)\s+(.*)$/;
  for (let i = 0; i < lines.length; i++) {
    const m = DEF_LINE.exec(lines[i]);
    if (!m) continue;
    const body = [m[2]];
    let blanks = 0;
    let j = i + 1;
    for (; j < lines.length; j++) {
      const l = lines[j];
      if (DEF_LINE.test(l) || HEADING_LINE.test(l)) break;
      if (!l.trim()) {
        // The block after a single blank line is body text when it cites this
        // very note: a definition cannot contain its own citation, so the
        // paragraph is where the note is used and the definition stops here
        // (`[fn:1] text` / blank / `x[fn:1]` — the spelling test's
        // "definition before the citation").
        if (nonBlankBlockCites(lines, j, m[1])) break;
        if (++blanks === 2) break;
        body.push("");
        continue;
      }
      blanks = 0;
      body.push(l);
    }
    footnotes.set(m[1], body);
    definitionEnd.set(i, j);
    i = j - 1;
  }
  const say = (line: string) => textToKsav(line, ctx);
  /** The labels a citation actually reached. */
  const cited = ctx.cited;

  let list: { items: string[]; ordered: boolean; indent: number } =
    { items: [], ordered: false, indent: 0 };
  const flushList = () => {
    if (!list.items.length) return;
    const command = list.ordered ? "ממוספרת" : "רשימה";
    out.push(`#${command}(\n${list.items.map((i) => `  פריט[${i}],`).join("\n")}\n)`);
    list = { items: [], ordered: false, indent: 0 };
  };

  /** A table's rows, gathered the same way and for the same reason. */
  let table: { rows: string[][]; header: boolean } = { rows: [], header: false };
  const flushTable = () => {
    if (!table.rows.length) return;
    const cols = Math.max(...table.rows.map((r) => r.length));
    const cells: string[] = [];
    for (const row of table.rows) {
      for (let i = 0; i < cols; i++) cells.push(`תא[${row[i] ?? ""}]`);
    }
    const grid: string[] = [];
    for (let i = 0; i < cells.length; i += cols) grid.push("  " + cells.slice(i, i + cols).join(", ") + ",");
    out.push(`#טבלה(עמודות: ${cols},\n${grid.join("\n")}\n)`);
    table = { rows: [], header: false };
  };

  // Consecutive prose lines are one paragraph: Org wraps a paragraph over as
  // many lines as it likes, and pushing each line to `out` made every one of
  // them a paragraph of its own.
  let para: string[] = [];
  const flushPara = () => {
    if (!para.length) return;
    out.push(escape(paragraphToKsav(para, ctx)));
    para = [];
  };

  const flush = () => {
    flushPara();
    flushList();
    flushTable();
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trimEnd();

    // `#+begin_x` … `#+end_x`, taken whole.
    const begin = /^\s*#\+begin_(\w+)/i.exec(line);
    if (begin) {
      flush();
      const kind = begin[1].toLowerCase();
      const body: string[] = [];
      // `kind` is constant for the whole block, so the terminator pattern is
      // built once here rather than recompiled on every line of the block.
      const end = new RegExp(`^\\s*#\\+end_${kind}`, "i");
      let j = i + 1;
      for (; j < lines.length && !end.test(lines[j]); j++) {
        body.push(lines[j]);
      }
      out.push(blockToKsav(kind, body, say, dropped));
      i = j;
      continue;
    }

    // `:PROPERTIES:` … `:END:`. Emacs bookkeeping, and there is nothing in Ksav
    // it could become.
    if (/^\s*:PROPERTIES:\s*$/i.test(line)) {
      flush();
      dropped.add("property drawers");
      while (i < lines.length && !/^\s*:END:\s*$/i.test(lines[i])) i++;
      continue;
    }

    // A footnote *definition*, taken whole: its own line and every
    // continuation line the gather pass gave it. Already collected; none of it
    // may also arrive as a paragraph (#364).
    const defStop = definitionEnd.get(i);
    if (defStop != null) {
      flush();
      i = defStop - 1;
      continue;
    }

    // `#+TITLE:` and its dozen relatives.
    const keyword = /^\s*#\+(\w[\w-]*):\s*(.*)$/.exec(line);
    if (keyword) {
      flush();
      const key = keyword[1].toUpperCase();
      if (key === "TITLE" && keyword[2].trim()) {
        out.push(`#שער[${say(keyword[2].trim())}]`);
      } else if (key === "SUBTITLE" && keyword[2].trim()) {
        out.push(`#תת_שער[${say(keyword[2].trim())}]`);
      } else {
        dropped.add("#+keyword lines");
      }
      continue;
    }

    // An Org comment.
    if (/^\s*#(\s|$)/.test(line)) {
      flush();
      continue;
    }

    // A rule: five dashes or more, alone.
    if (/^\s*-{5,}\s*$/.test(line)) {
      flush();
      out.push("#קו_מפריד");
      continue;
    }

    // A heading. The stars are the level, and Org counts as high as you like.
    const head = /^(\*+)\s+(.*)$/.exec(line);
    if (head) {
      flush();
      let text = head[2];
      // TODO keywords and `:tags:`, which are Emacs's way of running a life and
      // not a sefer's. Taken off the heading so they do not print, and named.
      const todo = /^(TODO|DONE|NEXT|WAITING|CANCELLED)\s+/.exec(text);
      if (todo) {
        dropped.add("TODO keywords");
        text = text.slice(todo[0].length);
      }
      // A priority cookie (`[#A]`) is Emacs bookkeeping like the TODO keyword,
      // and it stayed in the heading's text and printed (#396).
      const priority = /^\[#([A-Za-z0-9])\]\s+/.exec(text);
      if (priority) {
        dropped.add("heading priorities");
        text = text.slice(priority[0].length);
      }
      const tags = /\s+(:[\w@#%:]+:)\s*$/.exec(text);
      if (tags) {
        dropped.add("heading tags");
        text = text.slice(0, tags.index);
      }
      const level = head[1].length;
      const body = say(text.trim());
      // Six named commands, then the generic one, which is the only spelling
      // that carries a level past six — and Org routinely goes past six.
      out.push(level <= 6 ? `#כותרת${level}[${body}]` : `#כותרת(רמה: ${level})[${body}]`);
      continue;
    }

    // A table row, or the rule under its head.
    const row = /^\s*\|(.*)\|\s*$/.exec(line);
    if (row) {
      flushPara();
      flushList();
      if (/^[\s|+-]*$/.test(row[1])) {
        // The rule. It says the rows above it were the head — which is exactly
        // what Ksav's `תא` cannot say, so the fact is kept for the `dropped`
        // report rather than pretended away.
        table.header = true;
        dropped.add("table header rules");
        continue;
      }
      table.rows.push(
        row[1].split("|").map((c) => say(c.trim())),
      );
      continue;
    }

    // A list item. Org's three bullets and its two numbered forms.
    const item = /^(\s*)(?:([-+*])|(\d+)[.)])\s+(.*)$/.exec(line);
    // `*` is the one that needs care, because it is both a bullet and a heading:
    // at column 0 it is a headline and the branch above has already taken it, and
    // indented it is an ordinary bullet. Refusing indented `*` outright — which
    // the first version did — silently deleted every starred sub-list.
    if (item && (item[3] || item[2] !== "*" || item[1].length > 0)) {
      flushPara();
      flushTable();
      const ordered = !!item[3];
      // A numbered list following a bulleted one is a different list.
      if (list.items.length && list.ordered !== ordered) flushList();
      // Nesting. Ksav's `#רשימה` is one level, so a sub-list flattens into its
      // parent — the items all survive and their depth does not, which is worth
      // a line in the report rather than a shrug.
      if (list.items.length && item[1].length > list.indent) dropped.add("nested list levels");
      if (!list.items.length) list.indent = item[1].length;
      list.ordered = ordered;
      // A description list carries its definition after ` :: `. Ksav's lists
      // have no descriptions, so the words survive inside a plain item — named
      // here, because ` :: ` arriving as literal prose is punctuation that
      // means nothing in this document class.
      if (item[4].includes(" :: ")) dropped.add("definition lists");
      list.items.push(say(item[4]));
      continue;
    }

    // A `#+` line that is neither a block nor a keyword — a stray `#+end_x`, or
    // one of the dozens Org has that carry no content. It is not prose, and
    // letting it fall through would set it as prose.
    if (/^\s*#\+/.test(line)) {
      flush();
      dropped.add("#+keyword lines");
      continue;
    }

    if (!line.trim()) {
      flush();
      if (out.length && out[out.length - 1] !== "") out.push("");
      continue;
    }

    // Prose: gathered into the paragraph it belongs to, not pushed as one.
    flushList();
    flushTable();
    para.push(line);
  }
  flush();

  // # A definition nobody cites is still the writer's prose
  //
  // Org keeps a footnote body whether or not anything points at it: deleting the
  // citation does not delete the paragraph, and writing a note ahead of its
  // reference is an ordinary way to work. This reader gathered definitions in a
  // first pass and emitted them only where a `[fn:label]` was found, so an
  // uncited note **disappeared** — silently, because it was never listed in
  // `dropped` either. Found by round-tripping the engine's own templates through
  // `toOrg` and back: every apparatus note in `sefer.ksav` went missing, about
  // forty words of a real sefer, with nothing said.
  //
  // They are appended at the end as notes rather than reported as dropped,
  // because nothing was dropped — the words are here, and a document whose last
  // page carries an uncited note is honest about what the file held.
  for (const label of footnotes.keys()) {
    if (cited.has(label)) continue;
    ctx.resolving.add(label);
    out.push(escape(noteOf(definitionBody(footnotes.get(label) ?? [], ctx))));
    ctx.resolving.delete(label);
  }

  flush();

  const body = out.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
  return { body: body + "\n", dir: mostlyHebrew(body) ? "rtl" : "ltr", dropped: [...dropped] };
}
