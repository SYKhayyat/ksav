// Ksav editor language features for CodeMirror 6:
//   1. ksavHighlighter — colors `#command` tokens and brackets (raw/code mode).
//   2. proseMode       — hides the command syntax and renders the content with
//                        the real style (bold shows bold, headings look like
//                        headings). Drawn for the writer mode only, whose
//                        scaffolding is atomic, so nothing is ever revealed.

import { EditorView, ViewPlugin, Decoration, ViewUpdate, WidgetType, keymap } from "@codemirror/view";
import type { DecorationSet } from "@codemirror/view";
import { Annotation, ChangeDesc, Prec, RangeSetBuilder, StateEffect, StateField, type RangeSet } from "@codemirror/state";
import type { EditorState, EditorSelection, Transaction, TransactionSpec } from "@codemirror/state";
import type { Command } from "@codemirror/view";
import { foldService, codeFolding } from "@codemirror/language";
import { FOLD_OPEN, FOLD_CLOSE } from "./hiding";
import { bracketAnalysis } from "./edits";
import { t } from "./i18n";
import { narrowAnswered, narrowedTo, setLeaderCaret, setNarrow, showsAny, showsWithin, type Span } from "./narrowing";
import { MARKUP_ESCAPES, bothSpellings, withAliases } from "./engine.gen";
import {
  DEFER_BODY_COMMANDS,
  DEFER_REF_COMMANDS,
  TIERS,
  TIER_FAMILY,
} from "./note-commands";
import { wordsCached, wordsOf } from "./words";
import { markerFields } from "./deferred";
import { indexGeneration, unclosedBody } from "./notes";
import {
  scan,
  splitArgs,
  topLevelColon,
  type Group,
  type ListKind,
  type Node,
  type Scan,
  docTextOf,
  editBetween,
  nodesAcross,
  ownCopy,
  rangesAcross,
  scanDoc,
} from "./spans";

// ---- shared scanning -------------------------------------------------------
//
// There is one scanner and it is `spans.ts`. This file used to hold three of the
// ten private delimiter matchers — `matchGroup`, `matchInText`, `matchDelim` —
// plus eight command-name alternations that disagreed with the ones in
// `headings.ts`, `lists.ts` and `table.ts` about which commands exist. Four of
// the six reproduced one-click contradictions were that disagreement: pressing
// `list.hebrew` ejected a list from prose mode because `LIST_OPEN_RE` had never
// heard of `ממוספרת_עברית`; pressing `heading.demote` on `#h6` erased the
// section from the outline because `HEAD_RE` had never heard of `hlevel`.

// ---- raw-mode syntax highlighting -----------------------------------------

const cmdMark = Decoration.mark({ class: "ksav-cmd" });
const bracketMark = Decoration.mark({ class: "ksav-bracket" });
const commentMark = Decoration.mark({ class: "ksav-comment" });

export function highlightDecorations(view: Pick<EditorView, "state" | "visibleRanges">): DecorationSet {
  // Scan the **whole document**, then filter to what is on screen.
  //
  // This used to scan `doc.sliceString(from, to)` — the viewport — and
  // `spans.ts` is emphatic that a scanner cannot work that way: *"a `"` two
  // lines up decides whether the bracket in hand is structure or prose."* So the
  // same character was coloured differently depending on where the writer had
  // scrolled to, and a `#הערה_זרם("a)b")` whose string opened above the fold
  // took the rest of the screen with it.
  //
  // It also *reduces* work rather than adding it: `proseMode` has already
  // scanned this exact document in this frame, so this is a memo hit keyed on
  // the doc object, and the slice allocation per visible range is gone.
  const ranges: { from: number; to: number; deco: Decoration }[] = [];
  const s = scanDoc(view.state.doc);
  const visible = view.visibleRanges;
  if (!visible.length) return Decoration.none;
  const onScreen = (from: number, to: number) =>
    visible.some((v) => from <= v.to && to >= v.from);
  const add = (from: number, to: number, deco: Decoration) => {
    if (onScreen(from, to)) ranges.push({ from, to, deco });
  };
  // Only what touches the screen is looked at, and it is found rather than
  // walked to: this runs on every edit and every scroll, and a sefer has
  // fifteen thousand calls of which a screen shows a few dozen.
  const top = visible[0].from;
  const bottom = visible[visible.length - 1].to;
  for (const c of rangesAcross(s.comments, top, bottom)) add(c.from, c.to, commentMark);
  // Commands inside comments are not nodes at all, so there is nothing to skip.
  for (const n of nodesAcross(s, top, bottom)) {
    add(n.from, n.nameTo, cmdMark);
    for (const b of n.bodies) {
      add(b.from - 1, b.from, bracketMark);
      add(b.to, b.to + 1, bracketMark);
    }
  }
  ranges.sort((a, b) => a.from - b.from || a.to - b.to);
  return Decoration.set(
    ranges.map((r) => r.deco.range(r.from, r.to)),
    true,
  );
}

export const ksavHighlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = highlightDecorations(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged)
        this.decorations = highlightDecorations(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

// ---- prose mode ------------------------------------------------------------

// command name -> CSS class applied to its content when syntax is hidden
const PROSE_STYLE: Record<string, string> = withAliases({
  הדגשה: "pm-bold",
  נטוי: "pm-italic",
  קו_תחתון: "pm-underline",
  קו_חוצה: "pm-strike",
  סימון: "pm-mark",
  גדול: "pm-big",
  קטן: "pm-small",
  שער: "pm-title",
  תת_שער: "pm-subtitle",
  מרכז: "pm-center",
  ימין: "pm-right",
  שמאל: "pm-left",
  // A heading inside a note looks like a small heading and is not one — so in
  // prose mode it gets the small-heading look, and nothing in the outline.
  כותרת_בהערה: "pm-h3",
  ציטוט: "pm-quote",
  מקור: "pm-source",
  // Parallel texts are a layout, not a mark, and they were in no table here —
  // so the whole `#מקביל(פריסה: "טורים"…)[…][…]` call printed as its own
  // markup in the view whose one promise is that it looks like the page.
  מקביל: "pm-parallel",
  // A commentary wrapped around a main text, the two side-note wrappers and a
  // columns block are layouts too; without an entry here the whole call printed
  // its own brackets in the writer view.
  עם_פירוש: "pm-parallel",
  עם_הערות_צד: "pm-parallel",
  עם_הערות_דו_צד: "pm-parallel",
  טורים_בלוק: "pm-parallel",
  קוד: "pm-code",
  // A formula is written as its source inside a string argument, not as a
  // body: prose mode shows the formula, not `#נוסחה_בשורה("…")` (#406).
  נוסחה: "pm-formula",
  נוסחה_בשורה: "pm-formula",
  הערת_צד: "pm-callout",
  אזהרה: "pm-warn",
  הצלחה: "pm-ok",
  תיבה: "pm-box",
  דיבור_המתחיל: "pm-bold",
  // These all take a `(...)` argument, which prose mode could not even see until
  // scanCommands learned to skip an argument group — so they used to appear as
  // literal `#צבע(rgb("#b91c1c"))[…]` in the middle of the "looks like Word" view.
  צבע: "pm-color",
  רקע: "pm-mark",
  גודל_גופן: "pm-big",
  מרווח_אותיות: "pm-tracked",
  גופן_שונה: "pm-otherfont",
  רברבתי: "pm-scaps",
  עילי: "pm-sup",
  תחתי: "pm-sub",
  הזחה: "pm-indent",
  מימין_לשמאל: "pm-rtl",
  משמאל_לימין: "pm-ltr",
  // Torah layer.
  סימן: "pm-h1",
  סעיף: "pm-seif",
  אות: "pm-bold",
  פסוק: "pm-verse",
  ציון: "pm-source",
  גמרא: "pm-gemara",
  // Review marks look, in prose mode, like what they mean: an insertion
  // underlined, a deletion struck through — the same shapes the page shows.
  הוספה: "pm-ins",
  מחיקה: "pm-del",
});

/** Levels 1–3 look like themselves; deeper ones all look like a small heading. */
const HEADING_CLASS = ["pm-h1", "pm-h2", "pm-h3"];

/**
 * The prose-mode class for a call.
 *
 * A heading answers from its **level**, not from an entry in `PROSE_STYLE`.
 * That table listed `כותרת4/5/6` and stopped: it had no `h4`, no `h5`, no `h6`,
 * no bare `#כותרת` and no `#hlevel` — so the entire English half of the heading
 * commands, and the only spelling that reaches past level six, printed their own
 * markup in the middle of the view whose one promise is that it looks like the
 * page. Deriving the class from the role means a heading the scanner knows about
 * cannot fail to be styled, in either language, at any level.
 */
function proseClass(n: Node): string | null {
  if (n.role === "heading") {
    return HEADING_CLASS[Math.min(n.level ?? 1, HEADING_CLASS.length) - 1];
  }
  return PROSE_STYLE[n.name] ?? null;
}

/** The colour a `#צבע` / `#רקע` / `#סימון` argument names, safely. */
function colorValue(n: Node, text: string): string | null {
  if (!n.args) return null;
  const raw = text.slice(n.args.from, n.args.to);
  const hex = /#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})(?![0-9a-fA-F])/u.exec(raw);
  if (hex) {
    const v = hex[1];
    return v.length === 3 ? `#${v[0]}${v[0]}${v[1]}${v[1]}${v[2]}${v[2]}` : `#${v}`;
  }
  const rgb = /rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/u.exec(raw);
  if (!rgb) return null;
  const c = [rgb[1], rgb[2], rgb[3]].map((x) => Math.max(0, Math.min(255, Number(x))));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

/** Readable ink on a filled colour: dark on a light fill, light on a dark one. */
function inkOn(color: string): string {
  const m = /^rgb\((\d+), (\d+), (\d+)\)$/u.exec(color);
  const [r, g, b] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/iu.exec(color)?.slice(1).map((h) => parseInt(h, 16)) ?? [255, 255, 255];
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return lum > 0.45 ? "#111827" : "#f8fafc";
}

/** Inline style a prose mark needs when its construct has an argument of its own. */
function proseAttributes(cls: string, n: Node, text: string): Record<string, string> | null {
  const color = colorValue(n, text);
  if (!color) return null;
  if (cls === "pm-color") return { style: `--pm-c: ${color}` };
  if (cls === "pm-mark") return { style: `background: ${color}; color: ${inkOn(color)}` };
  return null;
}

/** A mark decoration carrying the class and any argument style it needs. */
function proseMark(cls: string, n: Node, text: string): Decoration {
  const attrs = proseAttributes(cls, n, text);
  return attrs ? Decoration.mark({ class: cls, attributes: attrs }) : Decoration.mark({ class: cls });
}

/** The opening/closing tags for an inline mark inside a table cell. */
function inlineTagOf(n: Node, text: string): [string, string] | null {
  const tag = INLINE_TAG[n.name];
  if (!tag) return null;
  const m = /class="([^"]+)"/u.exec(tag[0]);
  const attrs = m ? proseAttributes(m[1], n, text) : null;
  if (!attrs) return tag;
  return [tag[0].replace(/>$/u, ` style="${attrs.style}">`), tag[1]];
}

const hide = Decoration.replace({});

/**
 * Commands that take no body and so have nothing to "style" — in prose mode they
 * should look like the thing they produce, not like their own name.
 */
const SELF_CLOSING: Record<string, { cls: string; text: string }> = {
  ...withAliases<{ cls: string; text: string }>({
    קו_מפריד: { cls: "pm-hr", text: "" },
    חסר: { cls: "pm-blank", text: "\u00a0\u00a0\u00a0\u00a0\u00a0" },
    מעבר_עמוד: { cls: "pm-pagebreak", text: "— — —" },
    // The other two breaks, which were missing from this table while the page
    // and column breaks were in it. In prose mode a `#מעבר_שורה` showed its own
    // markup in the middle of a sentence — the one place prose mode exists to
    // not do that — and the paragraph break, being new, would have joined it.
    // The glyphs are the ones a word processor shows for the same two things.
    מעבר_שורה: { cls: "pm-break", text: "↵" },
    מעבר_פסקה: { cls: "pm-break", text: "¶" },
    מעבר_טור: { cls: "pm-pagebreak", text: "⋮" },
    תמונה: { cls: "pm-image", text: "🖼" },
    תוכן: { cls: "pm-toc", text: "⧉" },
    סמן: { cls: "pm-anchor", text: "⚑" },
    הפניה: { cls: "pm-xref", text: "↗" },
  }),
  // The three apparatus chips carry a *word*, so here — and only here — the
  // two spellings deliberately differ: somebody who typed `#endnotes` is
  // writing in English and should not get a Hebrew label handed back.
  // Everything above is a glyph, which reads the same in both languages, so
  // it is paired from the prelude rather than typed twice.
  הערות_בסוף: { cls: "pm-apparatus", text: "▤ הערות" },
  endnotes: { cls: "pm-apparatus", text: "▤ notes" },
  הערות_מדורגות: { cls: "pm-apparatus", text: "▤ מדורים" },
  banded_notes: { cls: "pm-apparatus", text: "▤ bands" },
  הערות_בסוף_צד: { cls: "pm-apparatus", text: "▤ הערות" },
  endnotes_side: { cls: "pm-apparatus", text: "▤ notes" },
};

/** A small inline stand-in for a body-less command. */
class MarkWidget extends WidgetType {
  constructor(readonly cls: string, readonly text: string) {
    super();
  }
  eq(o: MarkWidget) {
    return o.cls === this.cls && o.text === this.text;
  }
  toDOM() {
    const n = document.createElement("span");
    n.className = this.cls;
    n.textContent = this.text;
    return n;
  }
  ignoreEvent() {
    return false;
  }
}

/** Replaced spans of a prose drawing, which the caret steps over whole. */
const ATOMIC = new WeakMap<DecorationSet, RangeSet<Decoration>>();
export function atomicOf(deco: DecorationSet): RangeSet<Decoration> {
  let got = ATOMIC.get(deco);
  if (got) return got;
  const b = new RangeSetBuilder<Decoration>();
  for (const it = deco.iter(); it.value; it.next()) if (it.value.point && it.to > it.from) b.add(it.from, it.to, it.value);
  got = b.finish();
  ATOMIC.set(deco, got);
  return got;
}

/**
 * The writer: Word, not Typst. Scaffolding — `#name(…)[` and `]`, comments,
 * marker bodies — is replaced and atomic, so the caret can never stand inside
 * markup; the bodies of formatting commands are text and stay editable. This
 * is what made #126's semantic motion unnecessary.
 */
export const writerAtomic = EditorView.atomicRanges.of((v) => {
  const f = v.state.field(proseMode, false);
  return f ? atomicOf(f.deco) : Decoration.none;
});

/**
 * The line a writer's caret needs below a table that ends the document, or null.
 *
 * A drawn table is one atomic block, so when it is the last thing in the text
 * the place after it is no line at all: the browser put the caret back above
 * the table, and what was typed after Ctrl+End went there. The ribbon's own
 * table button leaves a document in exactly that state.
 */
export function lineBelowLastBlock(state: EditorState): TransactionSpec | null {
  const end = state.doc.length;
  const { main } = state.selection;
  if (!main.empty || main.head !== end || !state.field(proseMode, false) || narrowedTo(state)) return null;
  let block = false;
  state.field(proseMode, false)?.deco.between(end, end, (from, to, deco) => {
    if (from < to && to === end && deco.spec.block) block = true;
  });
  if (!block) return null;
  return { changes: { from: end, insert: "\n" }, selection: { anchor: end + 1 }, scrollIntoView: true, userEvent: "input" };
}

/**
 * Backspace on the empty line below a table that ends the document: select the
 * table, as the first press at a note's marker does; the next one deletes it.
 *
 * Deleting the line instead would be undone at once by the listener below, and
 * the key would seem dead.
 */
export const selectBlockAbove: Command = (view) => {
  const { state } = view;
  const end = state.doc.length;
  const { main } = state.selection;
  if (!main.empty || main.head !== end || !end || state.doc.lineAt(end).from !== end) return false;
  if (!state.field(proseMode, false) || narrowedTo(state)) return false;
  let found: { anchor: number; head: number } | null = null;
  state.field(proseMode, false)?.deco.between(end - 1, end - 1, (from, to, deco) => {
    if (from < to && to === end - 1 && deco.spec.block) found = { anchor: from, head: to };
  });
  if (!found) return false;
  view.dispatch({ selection: found, scrollIntoView: true, userEvent: "select" });
  return true;
};

/**
 * A selected table looks selected. The browser paints no selection over a block
 * that is not editable, so without this the first Backspace above seems dead.
 */
const selectedBlocks = ViewPlugin.fromClass(
  class {
    constructor(view: EditorView) {
      this.mark(view);
    }
    update(u: ViewUpdate) {
      if (u.selectionSet || u.docChanged || u.viewportChanged || u.geometryChanged) this.mark(u.view);
    }
    mark(view: EditorView) {
      view.requestMeasure({
        key: this,
        read: () =>
          [...view.contentDOM.querySelectorAll(".pm-table-wrap")].map((el) => {
            const { from, to } = view.lineBlockAt(view.posAtDOM(el));
            const covered = view.state.selection.ranges.some((r) => !r.empty && r.from <= from && r.to >= to);
            return [el, covered] as const;
          }),
        write: (found) => found.forEach(([el, covered]) => el.classList.toggle("pm-selected", covered)),
      });
    }
  },
);

/** Opens that line when the writer's own hands bring the caret there; an undo or a mirrored edit does not. */
const keepLineBelow = EditorView.updateListener.of((u) => {
  if (!u.transactions.some((tr) => tr.isUserEvent("select") || tr.isUserEvent("delete"))) return;
  const spec = lineBelowLastBlock(u.state);
  if (spec) u.view.dispatch(spec);
});
export const writerLastLine = [
  keepLineBelow,
  selectedBlocks,
  Prec.high(
    keymap.of([
      { key: "Backspace", run: selectBlockAbove },
      { key: "Mod-Backspace", run: selectBlockAbove },
    ]),
  ),
];

// A small inline widget rendering a bullet or number in prose mode.
class LabelWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(o: LabelWidget) {
    return o.text === this.text;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "pm-bullet";
    s.textContent = this.text;
    return s;
  }
}

/**
 * A literal string standing in for hidden markup.
 *
 * One use so far and it earns a class rather than a `Decoration.replace({})`:
 * the `][` between two bodies of one command has to become a **space**, because
 * the page puts one there. `#גמרא[ברכות][ב.]` prints *ברכות ב.* — a masechta and
 * its daf are two words — and closing the gap up would read as one.
 */
class TextWidget extends WidgetType {
  constructor(readonly text: string, readonly cls: string) {
    super();
  }
  eq(o: TextWidget) {
    return o.text === this.text && o.cls === this.cls;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = this.cls;
    s.textContent = this.text;
    return s;
  }
}

/**
 * A numbered footnote marker chip (the body is hidden in prose mode).
 *
 * `source` is what the hover text is made *from* — the note's own markup — and
 * the words are the engine's `words` service now (#373). A sefer has thousands
 * of notes and a screen shows a few dozen chips, and every edit makes every chip
 * again; working out the words up front was a pass over every note in the
 * document per keystroke for hover texts nobody was looking at. Two chips are
 * the same chip when their labels and their sources agree: the words are a
 * function of the source, so nothing is lost by comparing the cheaper thing.
 *
 * Of the source and nothing else — not of the scan the chip was made from, nor
 * of where the note stood in it. A chip outlives both (`redrawn`), and one
 * that held its scan would hold that version of the document with it. The
 * words arrive from the shared cache when the engine has answered once for that
 * source; a chip drawn before then asks in the background and takes no round
 * trip per keystroke — the long document's unchanged notes are cache hits, and
 * the note being typed in is drawn open, not as a chip.
 */
export class FootnoteWidget extends WidgetType {
  readonly source: string;
  constructor(readonly label: string, source: string) {
    super();
    this.source = ownCopy(source);
  }
  eq(o: FootnoteWidget) {
    return o.label === this.label && o.source === this.source;
  }
  toDOM() {
    const s = document.createElement("sup");
    s.className = "pm-fn";
    s.textContent = this.label;
    // The note's own text, so a writer can read it without revealing markup.
    s.title = wordsCached(this.source) ?? (this.source === "?" ? "?" : "");
    if (!s.title && this.source !== "?") {
      void wordsOf(this.source).then((words) => {
        s.title = words;
      });
    }
    return s;
  }
  // A click on the marker goes to its note (`followMarker`), so the editor has
  // to hear the release; a widget keeps every event to itself otherwise. The
  // right-click is the other door to the same note: `openNoteMenu` is reached
  // from the editor's `contextmenu` handler, and a widget that swallowed that
  // event left a writer right-clicking the marker with nothing happening.
  ignoreEvent(e: Event) {
    return e.type !== "mouseup" && e.type !== "contextmenu";
  }
}
/**
 * Every note command, mapped to the apparatus it belongs to and how that
 * apparatus numbers.
 *
 * The chip number used to be a single running counter over *all* note kinds, so
 * the preview's superscripts simply did not match the printed page: real output
 * numbers each stream independently and letters the upper bands (א,ב). Grouping
 * by family and using each family's own default scheme gets the preview to agree
 * with the PDF for any document that has not overridden the numbering itself.
 */
type NoteScheme = "1" | "א" | "a";
interface NoteKind {
  family: string;
  scheme: NoteScheme;
}
const NOTE_KINDS: Record<string, NoteKind> = {};
/**
 * File a family of notes under a scheme, by their **Hebrew** names.
 *
 * The English spelling of each comes from the prelude's own `#let`, so this
 * table cannot be the thing that forgets one. It used to carry both by hand,
 * which is how `notesIn` came to find no notes at all in an English document —
 * see the head of `note-commands.ts` for that bug written out in full.
 * `TIER_FAMILY` already arrives paired, so its names pass through unchanged.
 */
const addNotes = (family: string, scheme: NoteScheme, names: readonly string[]) => {
  for (const n of names) for (const s of bothSpellings(n)) NOTE_KINDS[s] = { family, scheme };
};

// The one native page-foot series: plain footnotes, sub-notes, mekoros notes and
// every tier of the layered notes all land in it, in one running sequence.
addNotes("native", "1", ["הערה", "הערה_על_הערה", "מראה_מקום", ...TIER_FAMILY]);
// Section bands and per-page bands: one independent sequence per tier, and the
// engine letters tiers 2 and 3 by default.
// The tier letters come from `note-commands.ts` — this table says how each tier
// *numbers*, and must not also be a second opinion about how many there are.
const BAND_SCHEMES: NoteScheme[] = ["1", "א", "a", "1", "א", "a", "1"];
TIERS.forEach((letter, i) => {
  const scheme = BAND_SCHEMES[i];
  addNotes(`band${i + 1}`, scheme, [`מדור_${letter}`]);
  addNotes(`pageband${i + 1}`, scheme, [`מדף_${letter}`]);
});
addNotes("band1", "1", ["מדור_בדרגה"]);
addNotes("pageband1", "1", ["מדף_בדרגה"]);
// Independent per-page streams — the sources stream is lettered by convention.
addNotes("stream-content", "1", ["הערת_תוכן"]);
addNotes("stream-source", "א", ["הערת_מקור"]);
addNotes("stream-other", "1", ["הערה_זרם"]);
// Endnotes, and the margin apparatuses.
addNotes("endnote", "1", ["הערתסיום"]);
addNotes("sidenote", "1", ["הערת_גיליון"]);
addNotes("side-right", "1", ["הערת_ימין"]);
addNotes("side-left", "1", ["הערת_שמאל"]);
// An editorial comment is a margin note in its own right, numbered by the same
// sidenote engine — so it collapses to a chip like one, with its text on hover.
addNotes("review", "1", ["הערת_עורך"]);

const FOOTNOTE_NAMES = new Set(Object.keys(NOTE_KINDS));

// ---- deferred note bodies ----
// `#הערה_בשם("א")` is a marker whose prose lives at the end of the file, in
// `#גוף_הערה("א")[…]`. Prose mode must not be able to tell: the marker collapses
// to the same numbered chip as an inline note (with the *deferred* body on hover),
// and the definitions region reads as a numbered list rather than as markup. Left
// untreated, the one view whose whole promise is "it looks like the page" would
// show a wall of `#גוף_הערה("1")[` at the bottom of every document that uses this.
// The names come from `note-commands.ts`, which is where every other "which
// command is this" answer lives. They were written out here as well, which is
// the third copy of a two-element list and the reason its head is worth reading.
const DEFER_REF_NAMES = new Set(DEFER_REF_COMMANDS);
const DEFER_BODY_NAMES = new Set(DEFER_BODY_COMMANDS);

/** The name a deferred marker or body carries, whichever form it was written in. */
function deferNameOf(text: string, n: Node): string {
  if (n.args) return markerFields(text.slice(n.args.from, n.args.to)).name;
  // The bracket form: `#הערה_בשם[א]`, `#גוף_הערה[א][…]`.
  return n.bodies[0] ? text.slice(n.bodies[0].from, n.bodies[0].to).trim() : "";
}

const HEB_LETTERS = "אבגדהוזחטיכלמנסעפצקרשת".split("");

/**
 * An ordered list's marker for item `n`, in the scheme the engine will print.
 *
 * `#ממוספרת_עברית` is `enum(numbering: "א.")`, so a Hebrew-lettered list must
 * show letters here. Prose mode could not have got this wrong before, because it
 * did not render that list at all.
 */
function listLabel(kind: ListKind, n: number): string {
  return kind === "hebrew" ? HEB_LETTERS[(n - 1) % HEB_LETTERS.length] : String(n);
}

/** Render `n` (1-based) in an apparatus's own numbering scheme. */
function noteLabel(scheme: NoteScheme, n: number): string {
  if (scheme === "א") return HEB_LETTERS[(n - 1) % HEB_LETTERS.length];
  if (scheme === "a") return String.fromCharCode(97 + ((n - 1) % 26));
  return String(n);
}

// ---- tables: rendered as a real grid in prose mode ----
//
// The list, item, table and cell alternations that used to live here are gone.
// `LIST_OPEN_RE` knew four list commands where `lists.ts` knew six, so a
// document written with `#ממוספרת_עברית` — or one that got there by pressing the
// ribbon's own `list.hebrew` button — stopped rendering as a list in the mode
// whose entire promise is that it looks like the page. There is one table now
// and it is `spans.ts`'s.

// A table cell rendered only bold/italic/underline/strike/code, so a cell using
// anything else — a colour, a highlight, small caps — showed its raw markup
// inside an otherwise WYSIWYG table. These are the same styles the body honours.
const INLINE_TAG: Record<string, [string, string]> = withAliases<[string, string]>({
  הדגשה: ['<span class="pm-bold">', "</span>"],
  נטוי: ['<span class="pm-italic">', "</span>"],
  קו_תחתון: ['<span class="pm-underline">', "</span>"],
  קו_חוצה: ['<span class="pm-strike">', "</span>"],
  קוד: ['<code class="pm-code">', "</code>"],
  סימון: ['<span class="pm-mark">', "</span>"],
  רקע: ['<span class="pm-mark">', "</span>"],
  צבע: ['<span class="pm-color">', "</span>"],
  רברבתי: ['<span class="pm-scaps">', "</span>"],
  עילי: ['<span class="pm-sup">', "</span>"],
  תחתי: ['<span class="pm-sub">', "</span>"],
  גדול: ['<span class="pm-big">', "</span>"],
  גודל_גופן: ['<span class="pm-big">', "</span>"],
  קטן: ['<span class="pm-small">', "</span>"],
  דיבור_המתחיל: ['<span class="pm-bold">', "</span>"],
  ציון: ['<span class="pm-source">', "</span>"],
  ציטוט: ['<span class="pm-quote">', "</span>"],
  מקור: ['<span class="pm-source">', "</span>"],
  נוסחה: ['<span class="pm-formula">', "</span>"],
  נוסחה_בשורה: ['<span class="pm-formula">', "</span>"],
  גופן_שונה: ['<span class="pm-otherfont">', "</span>"],
  מרווח_אותיות: ['<span class="pm-tracked">', "</span>"],
  הזחה: ['<span class="pm-indent">', "</span>"],
  הערת_צד: ['<span class="pm-callout">', "</span>"],
  אזהרה: ['<span class="pm-warn">', "</span>"],
  הצלחה: ['<span class="pm-ok">', "</span>"],
  תיבה: ['<span class="pm-box">', "</span>"],
  מרכז: ['<span class="pm-center">', "</span>"],
  ימין: ['<span class="pm-right">', "</span>"],
  שמאל: ['<span class="pm-left">', "</span>"],
  משמאל_לימין: ['<span class="pm-ltr">', "</span>"],
  מימין_לשמאל: ['<span class="pm-rtl">', "</span>"],
  כותרת_בהערה: ['<span class="pm-h3">', "</span>"],
  הוספה: ['<span class="pm-ins">', "</span>"],
  מחיקה: ['<span class="pm-del">', "</span>"],
});

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Render a range of Ksav markup to safe HTML: known inline commands become
 * tags, unknown wrappers keep only their content, everything is HTML-escaped.
 *
 * Walks the scan rather than re-matching, so a cell holding `רש"י` renders as
 * `רש"י` instead of opening a string that swallows the rest of the table — and
 * `#צבע(rgb("#b91c1c"))[…]` renders its content instead of printing its own
 * arguments, which the old `(?:\([^()]*\))?` could only manage while the
 * argument list held no nested parentheses of its own.
 */
/** Is this call a note, a deferred marker or a deferred body? */
function isNoteCall(n: Node): boolean {
  return FOOTNOTE_NAMES.has(n.name) || DEFER_REF_NAMES.has(n.name) || DEFER_BODY_NAMES.has(n.name);
}

/**
 * Where the next body of `n` would begin if it were written directly against
 * the call's head (or against the body before it).
 */
function bodyAt(n: Node): number {
  const last = n.bodies[n.bodies.length - 1];
  if (last) return last.to + 1;
  return n.args ? n.args.to + 1 : n.nameTo;
}

/**
 * Whether a call's arguments and bodies stand directly against its name, as
 * Typst reads a call (`typst-syntax`'s `directly_at`).
 *
 * The scan is lenient and lets a space or tab between the name and a `(`, and
 * between one and a `[`; the engine's note index reads Typst's tree, which
 * does not. So `#הערה [טקסט]` is a bare reference followed by a content block
 * and not a note, and the writer's drawing has to read it the same way to
 * agree with the note index about what a note is: drawn the other way the body
 * box chipped a call the notes box never listed, and an *unclosed* one
 * swallowed the rest of the document behind one marker.
 */
function attached(n: Node): boolean {
  if (n.args && n.args.from - 1 !== n.nameTo) return false;
  let at = n.args ? n.args.to + 1 : n.nameTo;
  for (const b of n.bodies) {
    if (b.from - 1 !== at) return false;
    at = b.to + 1;
  }
  return true;
}

/** Is this call drawn as a note at all — a note command written as Typst reads one? */
function attachedNote(n: Node): boolean {
  return isNoteCall(n) && attached(n);
}

/**
 * One past the last character of a note call, closed or still being typed.
 *
 * A table cell is rendered to HTML as a string, so every word inside it is
 * text on the page: a note written in a cell used to come out as its own
 * prose, without a marker (the body box's "still part of the note at the
 * bottom" in a grid). The note is represented by its marker here, as a chip
 * is in the prose around the table, and its prose goes nowhere near the cell.
 */
function noteCallEnd(s: Scan, n: Node, limit: number): number {
  const last = n.bodies[n.bodies.length - 1];
  if (last) return Math.min(limit, last.to + 1);
  if (isNoteCall(n) && !n.args && n.bodies.length === 0 && s.text[bodyAt(n)] === "[") {
    const u = unclosedBody(s, n);
    if (u) return Math.min(limit, u.to);
  }
  return Math.min(limit, n.to);
}

function renderInline(
  s: Scan,
  from: number,
  to: number,
  /**
   * Whether a note call is drawn open here — a note inside an open note's table
   * cell in the notes box, whose words the box exists to show. Without this a
   * note inside a table inside a note was a bare `*` and its prose was nowhere
   * on screen.
   */
  open: ((n: Node) => boolean) | null = null,
  /**
   * The marker a note in a cell draws, by the number the document gave it. The
   * cell is HTML, not an editor line, so the chip is built here rather than by
   * the main loop; the number comes from the same sequence as every other chip
   * and as the notes box's own head.
   */
  labelOf: ((n: Node) => string | undefined) | null = null,
): string {
  const text = s.text;
  let out = "";
  let i = from;
  while (i < to) {
    const n = s.byStart.get(i);
    if (n && attachedNote(n)) {
      const body = open?.(n) ? noteOpenBody(s, n) : null;
      if (body) {
        out += renderInline(s, body.from, body.to, open, labelOf);
      } else {
        const label = labelOf?.(n) ?? "*";
        out += `<sup class="pm-fn">${escapeHtml(label)}</sup>`;
      }
      const end = noteCallEnd(s, n, to);
      i = end > i ? end : i + 1;
      continue;
    }
    if (!n || n.to > to) {
      out += escapeHtml(text[i]);
      i++;
      continue;
    }
    if (n.bodies.length === 0) {
      // A body-less command is still a thing on the page: an image is an
      // image and a rule is a rule. Left to the raw-text branch it printed
      // `#תמונה("x.png")` inside an otherwise WYSIWYG table cell.
      const mark = SELF_CLOSING[n.name];
      if (mark) {
        out += `<span class="${mark.cls}">${escapeHtml(mark.text)}</span>`;
        i = Math.max(i + 1, n.to);
        continue;
      }
      // A formula carries its source in a quoted argument and has no body;
      // like the body view, show the formula rather than its command.
      const tag = n.args ? inlineTagOf(n, text) : null;
      if (tag) {
        let a = n.args!.from;
        let b = n.args!.to;
        if (text[a] === '"' && text[b - 1] === '"') {
          a++;
          b--;
        }
        out += tag[0] + escapeHtml(text.slice(a, b)) + tag[1];
        i = Math.max(i + 1, n.to);
        continue;
      }
      out += escapeHtml(text[i]);
      i++;
      continue;
    }
    // Every body is part of the command's text: a gemara reference's second
    // body (`#גמרא[ברכות][ב.]`) was dropped inside a table cell while the body
    // view printed both.
    const inner = n.bodies
      .map((body) => renderInline(s, body.from, body.to, open, labelOf))
      .join(" ");
    const tag = inlineTagOf(n, text);
    out += tag ? tag[0] + inner + tag[1] : inner;
    i = n.to;
  }
  return out;
}

/**
 * The prose inside a note call, closed or still being typed, as a range.
 *
 * The last body is the prose — `#גוף_הערה[א][גוף]` puts its name in the first
 * group and its words in the second — and an unclosed body runs to the end of
 * the document, as both the index and the drawing read it.
 */
function noteOpenBody(s: Scan, n: Node): Group | null {
  const last = n.bodies[n.bodies.length - 1];
  if (last) return last;
  if (s.text[bodyAt(n)] === "[") return unclosedBody(s, n);
  return null;
}

interface TableModel {
  cols: number;
  cells: { html: string; header: boolean; span: number; from: number; to: number }[];
}

/**
 * A `#טבלה(…)` node as a grid model.
 *
 * The column count comes from the node, which understands both spellings Typst
 * accepts. This function used to match `\d+` only, so a table declaring
 * `עמודות: (2fr, 1fr, 1fr)` fell back to two columns and prose mode drew a
 * three-column table as a two-column grid — while `table.ts`, the module that
 * *writes* that track list, read it correctly. One document, two readers, one of
 * them wrong, and the ribbon button that produced the disagreement was
 * `table.widerColumn`.
 */
function parseTable(
  s: Scan,
  node: Node,
  open: ((n: Node) => boolean) | null = null,
  labelOf: ((n: Node) => string | undefined) | null = null,
): TableModel {
  const cells: TableModel["cells"] = [];
  // Read the table's arguments in order. A cell is either a cell call or a
  // bare content argument, which Typst treats as a cell too
  // (`#טבלה(עמודות: 2, [א], [ב])`). Walking the node's children alone left
  // every bare table empty in the view that promises to look like the page.
  const args = node.args ? splitArgs(s.text, node.args.from, node.args.to) : [];
  const seen = new Set<Node>();
  for (const g of args) {
    if (topLevelColon(s.text, g.from, g.to) >= 0) continue;
    const slice = s.text.slice(g.from, g.to);
    const lead = slice.length - slice.trimStart().length;
    const first = g.from + lead;
    const child = node.children.find((c) => c.role === "cell" && c.from === first);
    if (child) {
      seen.add(child);
      if (!child.bodies[0]) continue;
      cells.push({
        html: renderInline(s, child.bodies[0].from, child.bodies[0].to, open, labelOf),
        header: child.header === true,
        span: child.span ?? 1,
        from: child.bodies[0].from,
        to: child.bodies[0].to,
      });
      continue;
    }
    const trimmed = slice.trim();
    const end = g.to - (slice.length - slice.trimEnd().length);
    const from = trimmed.startsWith("[") ? first + 1 : first;
    const to = trimmed.endsWith("]") ? end - 1 : end;
    if (to < from) continue;
    cells.push({
      html: renderInline(s, from, to, open, labelOf),
      header: false,
      span: 1,
      from,
      to,
    });
  }
  // The bracket form carries its cells in the table's body rather than its
  // argument list: `#טבלה(עמודות: 2)[#כותרת_תא[א] #תא[ב]]`. Those cells are
  // still child nodes of the table and must be drawn too.
  for (const child of node.children) {
    if (child.role !== "cell" || seen.has(child)) continue;
    if (!node.bodies.some((b) => child.from >= b.from && child.to <= b.to)) continue;
    if (!child.bodies[0]) continue;
    cells.push({
      html: renderInline(s, child.bodies[0].from, child.bodies[0].to, open, labelOf),
      header: child.header === true,
      span: child.span ?? 1,
      from: child.bodies[0].from,
      to: child.bodies[0].to,
    });
  }
  cells.sort((a, b) => a.from - b.from);
  return { cols: node.cols ?? 2, cells };
}

function tableHtml(model: TableModel): string {
  let html = '<table class="pm-tbl"><tbody>';
  let col = 0;
  let open = false;
  for (const c of model.cells) {
    if (col === 0) {
      html += "<tr>";
      open = true;
    }
    const tag = c.header ? "th" : "td";
    const span = c.span > 1 ? ` colspan="${c.span}"` : "";
    html += `<${tag}${span}>${c.html || "&nbsp;"}</${tag}>`;
    col += c.span;
    if (col >= model.cols) {
      html += "</tr>";
      open = false;
      col = 0;
    }
  }
  if (open) html += "</tr>";
  return html + "</tbody></table>";
}

// A widget that renders a Ksav table as an HTML grid in prose mode. A table
// that owns whole lines is a block (`block: true`); one written mid-line, or
// inside the body of a note the notes box is reading, is replaced inline and
// keeps its place in the sentence — left raw it printed `#טבלה(… תא[א] …)`.
class TableWidget extends WidgetType {
  constructor(
    readonly html: string,
    readonly block = true,
    readonly cells: readonly { from: number; to: number }[] = [],
  ) {
    super();
  }
  eq(o: TableWidget) {
    return (
      o.html === this.html &&
      o.block === this.block &&
      o.cells.length === this.cells.length &&
      o.cells.every((c, i) => c.from === this.cells[i].from && c.to === this.cells[i].to)
    );
  }
  toDOM(view: EditorView) {
    const d = document.createElement(this.block ? "div" : "span");
    d.className = this.block ? "pm-table-wrap" : "pm-table-wrap pm-table-inline";
    d.title = "לחצו כדי לערוך · click to edit";
    d.innerHTML = this.html;
    // "Click to edit" has to mean it: clicking a drawn cell puts the caret at
    // the start of that cell's source, which opens the table for editing in
    // prose mode instead of leaving the caret on top of the widget.
    d.querySelectorAll("th, td").forEach((cell, i) => {
      const at = this.cells[i]?.from ?? null;
      if (at === null) return;
      cell.addEventListener("mousedown", (e) => {
        e.preventDefault();
        view.focus();
        view.dispatch({ selection: { anchor: at }, scrollIntoView: true, userEvent: "select" });
      });
    });
    return d;
  }
  // Let clicks through to the editor so the cursor lands on the table.
  ignoreEvent() {
    return false;
  }
}

/** What prose mode holds in its StateField: the decorations, plus the spans
 *  whose visibility depends on the cursor — the note being typed in (#479) —
 *  which lets a pure selection move skip the whole recompute when nothing
 *  actually flips. */
interface ProseValue {
  deco: DecorationSet;
  touch: { from: number; to: number }[];
  /**
   * The selection these decorations were computed for.
   *
   * Not the previous transaction's — the last *recompute's*. Once a selection
   * move is allowed to defer its recompute (see `proseReveal`), several moves
   * can pass between one recompute and the next, and each of them can be a
   * no-flip step relative to the one before it while the journey as a whole
   * flips a span. Comparing against the transaction's start state would then
   * miss the flip entirely.
   */
  at: EditorSelection;
  /**
   * Whether a span's visibility has flipped since `at` and has not been drawn
   * yet. Set by the field, cleared by the recompute, and acted on by
   * `proseReveal`.
   */
  stale: boolean;
  /** What the drawing was made from, for the next edit to draw only its own stretch (`redrawn`). */
  basis: Basis;
}

/** What a whole drawing stands on. */
interface Basis {
  scan: Scan;
  /** The bodies the box showed open. */
  shown: readonly Extent[];
  /** Where each numbered note begins, by series, in document order. */
  counted: Record<string, number[]>;
  /**
   * Which engine note index the drawing was made from (#443).
   *
   * The index arrives a round trip after the text does, and it is not an edit:
   * a notes box drawn from the pending empty list has drawn every note as raw
   * markup (or nothing at all), and nothing else in the transaction says so.
   */
  index: number;
}

/**
 * A coverage mask over document positions.
 *
 * The prose predicates — is this position inside a comment, a footnote, a list,
 * a table — used to be linear scans over their span lists, called once per
 * command. Commands scale with the document and so do those spans, so the pass
 * was O(n²): 108 ms per keystroke on a hundred-page sefer. Painting each span
 * set into a byte mask once (native `fill`, O(document)) turns every predicate
 * into a single array read, and the whole pass back into O(n).
 */
function paint(mask: Uint8Array, from: number, to: number) {
  if (from < 0) from = 0;
  if (to > mask.length) to = mask.length;
  if (to > from) mask.fill(1, from, to);
}

function overlapsSel(sel: EditorSelection, from: number, to: number): boolean {
  return sel.ranges.some((r) => r.from <= to && r.to >= from);
}

/** One decoration of the drawing, before the set is made. */
interface Drawing {
  from: number;
  to: number;
  deco: Decoration;
  side: number;
}

/**
 * A stretch of the document to draw: its extent, and the calls and comments
 * that begin in it. The whole document is one; so is what an edit reached
 * (`spans.ts::ScanEdit`), and nothing crosses the ends of either.
 */
interface Stretch {
  from: number;
  to: number;
  nodes: readonly Node[];
  comments: readonly Group[];
}

/** What a stretch draws: its decorations, and where each numbered note in it begins, by series. */
interface Drawn {
  ranges: Drawing[];
  counted: Record<string, number[]>;
}

/** What is asked about the text around a stretch while it is drawn. */
interface Surroundings {
  /** The whole document: deferred notes are drawn, and only then. */
  whole: boolean;
  /** How many notes of each series stand before the stretch. */
  before: Record<string, number>;
  /** Whether the box shows a note's body, and so draws it open. */
  opened: (from: number, to: number) => boolean;
  /** Whether this note is being typed in, and so is left as written. */
  typing: (from: number, to: number) => boolean;
  /** Whether `at` is in the body of a note the box shows open. */
  inOpenNote: (at: number) => boolean;
  /** Spans whose visibility flips when the selection enters or leaves them. */
  touch?: { from: number; to: number }[];
}

/** The first index whose key is at least `at`, in a list in ascending order. */
function firstAtLeast<T>(list: readonly T[], at: number, key: (item: T) => number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(list[mid]) < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
const fromOf = (r: { from: number }) => r.from;
const itself = (n: number) => n;

const isDeferred = (n: Node) => DEFER_REF_NAMES.has(n.name) || DEFER_BODY_NAMES.has(n.name);

/**
 * Draw one stretch of a document.
 *
 * Null when the stretch is not the whole document and holds a deferred note:
 * a marker's chip and its body's number are each worked out from the other,
 * wherever in the file the other is.
 */
function drawStretch(state: EditorState, doc: Scan, w: Stretch, around: Surroundings): Drawn | null {
  const { opened } = around;
  const text = doc.text;
  const ranges: Drawing[] = [];
  const allCmds = w.nodes;
  if (!around.whole && allCmds.some(isDeferred)) return null;
  // The masks cover the stretch and nothing else: a position is looked up
  // `base` back from where it stands in the document.
  const base = w.from;
  const size = w.to - w.from + 1;

  // ---- comments & fold-region markers: hidden in prose (Word-like) mode ----
  // These never render in the compiled output (Typst strips `//` and `/* */`),
  // so in prose mode we hide them too — the region's body then reads as plain
  // text with no visible collapse markers, matching the printed page. A marker
  // is revealed when the cursor touches it or Alt is held, so it stays editable.
  const comments = w.comments;
  // Nothing needs an `inComment` predicate any more: a command inside a comment
  // is not a node, so the four "skip this if it is commented out" guards that
  // used to sit in this function have no case left to catch.

  // ---- deferred note bodies ----
  // Collected up front, before any decoration is made: a definition whose body
  // is not shown open (a body box) becomes one marker chip covering the whole
  // call, and everything written inside it must be skipped with it, or two
  // replacing decorations would overlap and CodeMirror would refuse the set.
  const deferBodies = new Map<string, string>();
  const deferDefs: { s: Node; name: string; body: Group; closed: boolean; to: number }[] = [];
  for (const s of allCmds) {
    if (!DEFER_BODY_NAMES.has(s.name)) continue;
    // `#גוף_הערה("א")[…]` puts its prose in the only body; the bracket form
    // `#גוף_הערה[א][…]` puts the name in the first and the prose in the second.
    // An unclosed body runs to the end of the document, as the engine's note
    // index reads it (`noteindex.rs`) and `notes.unclosedBody` agrees.
    if (!attached(s)) continue;
    let body: Group | null = s.args ? (s.bodies[0] ?? null) : (s.bodies[1] ?? null);
    let closed = body !== null;
    if (!body) {
      if (text[bodyAt(s)] !== "[") continue;
      const u = unclosedBody(doc, s);
      if (!u) continue;
      body = u;
      closed = false;
    }
    if (!body) continue;
    const name = deferNameOf(text, s);
    if (!deferBodies.has(name)) deferBodies.set(name, text.slice(body.from, body.to));
    deferDefs.push({ s, name, body, closed, to: closed ? s.to : body.to });
  }

  /**
   * The prose range of a note command, closed or still being typed.
   *
   * The engine's note index reads an unclosed note as running to the end of
   * the document.
   * The drawing must agree with that reading: an unclosed note is still a note
   * whose marker stands in the body, not raw prose that happens to say `#הערה[`.
   */
  const noteBody = (n: Node): { body: Group; closed: boolean; to: number } | null => {
    if (!attached(n)) return null;
    const last = n.bodies[n.bodies.length - 1];
    if (last) return { body: last, closed: true, to: n.to };
    // `unclosedBody` reads a bracket only when one stands where a body of this
    // call would begin; `#הערה [טקסט` is not a call with a body.
    if (text[bodyAt(n)] !== "[") return null;
    const u = unclosedBody(doc, n);
    return u ? { body: u, closed: false, to: u.to } : null;
  };

  // ---- footnote coverage ----
  // A footnote collapses to ONE numbered chip: a full-span `replace` over the
  // whole `#הערה[…]`. Anything nested inside it (bold, a list, another footnote,
  // even a comment) must NOT emit its own decoration, or two `replace` ranges
  // overlap and CodeMirror throws ("Ran out of text content"). We compute the
  // outermost footnote spans up front and skip anything that falls inside one.
  const noteOwn = (from: number, to: number) => opened(from, to);
  // A note written inside a body the box shows (a note on a note) is read as
  // prose too: its words are on screen, so it is not a chip there.
  const noteNested = (from: number, bodyFrom: number, own: boolean) =>
    !own && (around.inOpenNote(from) || around.inOpenNote(bodyFrom));
  const topFn: { from: number; to: number }[] = [];
  let fnCover = -1;
  for (const n of allCmds) {
    if (!FOOTNOTE_NAMES.has(n.name)) continue;
    const nb = noteBody(n);
    if (!nb) continue;
    const own = noteOwn(n.from, nb.to);
    // A note this view is narrowed into (a notes box) is not a chip here: it is
    // the text being read, so its bold, emphasis and nested notes draw as prose.
    if (own || noteNested(n.from, nb.body.from, own)) continue;
    if (n.from < fnCover) continue; // nested
    topFn.push({ from: n.from, to: nb.to });
    fnCover = nb.to;
  }
  const fnMask = new Uint8Array(size);
  for (const s of topFn) paint(fnMask, s.from + 1 - base, s.to - base); // (from, to)
  // Deferred definitions in a body box are chips over the whole call. A box that
  // shows the body open draws its prose instead, and hides the call's own head
  // and bracket only when they stand inside another note's body.
  const defPlans: { d: (typeof deferDefs)[number]; mode: "chip" | "own" | "nested" }[] = [];
  for (const d of deferDefs) {
    if (fnMask[d.s.from - base] === 1) continue; // inside a note's chip
    const own = opened(d.s.from, d.to);
    const nested = noteNested(d.s.from, d.body.from, own);
    defPlans.push({ d, mode: own ? "own" : nested ? "nested" : "chip" });
  }
  const defMask = new Uint8Array(size);
  for (const p of defPlans) if (p.mode === "chip") paint(defMask, p.d.s.from - base, p.d.to - base);
  const insideFootnote = (pos: number) => fnMask[pos - base] === 1 || defMask[pos - base] === 1;

  // A mark written outside a note's body (an anchor's bold, colour, size or
  // quote) does not reach its words: a note is set in its own type, and only
  // the markup written inside it styles it. Every note, shown or hidden, so the
  // notes box and the body draw the same marks.
  const noteBodies: Extent[] = [];
  for (const n of allCmds) {
    const nb = NOTE_KINDS[n.name] ? noteBody(n) : null;
    if (nb) noteBodies.push({ from: nb.body.from, to: nb.body.to });
  }
  noteBodies.sort((a, b) => a.from - b.from);
  const markRanges = (from: number, to: number, owner: Node): Extent[] => {
    // Only the notes inside the command that draws the mark can be under it.
    let lo = 0;
    let hi = noteBodies.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (noteBodies[mid].from <= owner.from) lo = mid + 1;
      else hi = mid;
    }
    const parts: Extent[] = [];
    let at = from;
    for (let i = lo; i < noteBodies.length && noteBodies[i].from < to; i++) {
      const nb = noteBodies[i];
      if (nb.to <= at) continue;
      if (nb.from > at) parts.push({ from: at, to: nb.from });
      at = nb.to;
    }
    if (at < to) parts.push({ from: at, to });
    return parts;
  };

  // ---- one numbering sequence for the whole document ----
  // Every note in document order, including the ones inside another note's
  // body and the ones inside a table cell, which the loops below skip as chips
  // of their own. The engine's index numbers all of them, so a body chip and a
  // notes box head must count the same list; before this the skipped ones left
  // every later chip one or two behind the notes box's own numbers.
  const noteLabels = new Map<number, string>();
  const noteFamily = new Map<number, string>();
  {
    const seq: Record<string, number> = {};
    for (const s of doc.nodes) {
      let kind: NoteKind | null = NOTE_KINDS[s.name] ?? null;
      if (!kind && DEFER_REF_NAMES.has(s.name) && attached(s) && (s.args || s.bodies.length)) {
        const layout = s.args ? markerFields(text.slice(s.args.from, s.args.to)).kind : null;
        kind = (layout != null ? NOTE_KINDS[layout] : null) ?? NOTE_KINDS["הערה"];
      }
      if (!kind) continue;
      if (!DEFER_REF_NAMES.has(s.name) && !noteBody(s)) continue;
      const n = (seq[kind.family] = (seq[kind.family] ?? 0) + 1);
      noteLabels.set(s.from, noteLabel(kind.scheme, n));
      noteFamily.set(s.from, kind.family);
    }
  }

  // ---- list coverage (outermost lists), used to keep a nested table raw ----
  const listSpans: { from: number; to: number }[] = [];
  for (const n of allCmds) {
    if (n.role !== "list" || !n.args) continue;
    if (insideFootnote(n.from)) continue;
    if (n.from < (listSpans[listSpans.length - 1]?.to ?? -1)) continue; // nested
    listSpans.push({ from: n.from, to: n.args.to });
  }
  const listMask = new Uint8Array(size);
  for (const s of listSpans) paint(listMask, s.from + 1 - base, s.to + 1 - base); // (from, to]
  const insideList = (pos: number) => listMask[pos - base] === 1;

  // ---- tables: render `#טבלה(…)` as a real grid ----
  // Block widgets and line-break-spanning replaces are only legal from a
  // StateField (not a plugin) — which is why prose mode is a StateField. A
  // table on its own line(s) is a block, and one written mid-line or inside a
  // note the box is reading is replaced inline: left raw, a table in a note
  // printed `#טבלה(… תא[א] …)` in the box whose whole promise is the page.
  const tableSpans: { from: number; to: number }[] = [];
  const noteOpenHere = (n: Node) => around.inOpenNote(n.from) || around.inOpenNote(n.to);
  const tableEditing = (from: number, to: number) =>
    state.selection.ranges.some((r) =>
      r.empty ? r.head > from && r.head < to : r.from < to && r.to > from,
    );
  for (const n of allCmds) {
    if (n.role !== "table" || !n.args) continue;
    const cmdStart = n.from;
    const inShownNote = around.inOpenNote(cmdStart);
    if (insideFootnote(cmdStart) || (insideList(cmdStart) && !inShownNote)) continue;
    // A notes box that shows a note written inside a table draws the note's
    // prose, not a grid: a widget over the table would cover the one body the
    // box exists to let the writer read and type into.
    const closeParen = n.args.to;
    if (opened(n.from, n.to)) continue;
    const startLine = state.doc.lineAt(cmdStart);
    const endLine = state.doc.lineAt(closeParen);
    // Block-eligible only if the markup owns whole lines (nothing else on them).
    const clean =
      text.slice(startLine.from, cmdStart).trim() === "" &&
      text.slice(closeParen + 1, endLine.to).trim() === "";
    const block = clean;
    const from = block ? startLine.from : cmdStart;
    const to = block ? endLine.to : n.to;
    const model = parseTable(doc, n, noteOpenHere, (note) => noteLabels.get(note.from));
    const html = tableHtml(model);
    const cells = model.cells;
    // A table with the caret in it is being edited, not read: show its source
    // for the cell to be typed into, the way a note being typed is shown whole.
    if (!tableEditing(from, to)) {
      ranges.push({
        from,
        to,
        deco: Decoration.replace({ widget: new TableWidget(html, block, cells), block }),
        side: 0,
      });
    }
    tableSpans.push({ from, to });
    if (to > from + 1) around.touch?.push({ from: from + 1, to: to - 1 });
  }
  const tableMask = new Uint8Array(size);
  for (const s of tableSpans) paint(tableMask, s.from - base, s.to + 1 - base); // [from, to]
  const insideTable = (pos: number) => tableMask[pos - base] === 1;

  for (const c of comments) {
    if (insideFootnote(c.from) || insideTable(c.from)) continue; // covered by another widget
    // Every comment is hidden, multi-line ones included.
    //
    // This used to skip any comment that crossed a line break, because a
    // *plugin* may not replace one — CodeMirror checks `disallowBlockEffectsFor`,
    // which is set for a decoration source that is a function (a ViewPlugin, or
    // `decorations.compute`) and not for one that is a value. That guard is
    // 504a3ec (9 Jul), when the comment hider *was* a plugin; prose mode became a
    // StateField in ca61c21 (24 Jul) so that it could emit rendered tables, which
    // are block widgets under the very same rule — and nobody came back for this
    // line. It was hiding exactly the wrong case: a hidden line break is a
    // multi-line comment *by construction*, so the one comment a writer wants
    // invisible was the one left showing, greyed, in the mode whose whole promise
    // is that it looks like the page.
    if (c.from < c.to) ranges.push({ from: c.from, to: c.to, deco: hide, side: -1 });
  }

  // ---- lists: hide scaffolding, show bullets/numbers (WYSIWYG) ----
  // Every list kind, in both languages, because the names come from the same
  // table `lists.ts` writes with. `#ממוספרת_עברית` used to render as raw markup
  // here while the ribbon happily produced it.
  for (const n of allCmds) {
    if (n.role !== "list" || !n.args) continue;
    const cmdStart = n.from;
    if (insideFootnote(cmdStart) || insideTable(cmdStart)) continue; // covered by another widget
    const openParen = n.args.from - 1;
    const closeParen = n.args.to;
    const ordered = n.listKind === "numbered" || n.listKind === "hebrew";
    ranges.push({ from: cmdStart, to: openParen + 1, deco: hide, side: -1 });
    ranges.push({ from: closeParen, to: closeParen + 1, deco: hide, side: 1 });
    // A list may now carry its own styling — `#רשימה(סמן: [◆], פריט[א])` — and a
    // named argument is scaffolding, not an item. Left showing, it printed
    // "סמן: [◆]," as the first line of a list in the mode whose whole promise is
    // that it looks like the page. Hidden by argument rather than by "everything
    // before the first item", because a writer may put one after the items too.
    for (const g of splitArgs(text, n.args.from, n.args.to)) {
      if (topLevelColon(text, g.from, g.to) < 0) continue;
      // The comma and the space after it go too, or the list opens on a stray
      // indent where the argument used to be.
      let to = g.to + (text[g.to] === "," ? 1 : 0);
      while (text[to] === " " || text[to] === "\t") to++;
      ranges.push({ from: g.from, to, deco: hide, side: -1 });
    }
    let idx = 0;
    for (const item of n.children) {
      // Items directly inside *this* list; a nested list's items are decorated
      // by their own list, which is what the containment tree gives for free.
      if (item.role !== "item" || !item.bodies[0]) continue;
      const itemOpen = item.bodies[0].from - 1;
      const itemClose = item.bodies[0].to;
      idx++;
      // A Hebrew-lettered list is lettered on the page, so it is lettered here.
      const bullet = ordered ? `${listLabel(n.listKind!, idx)}. ` : "• ";
      ranges.push({
        from: item.from,
        to: itemOpen + 1,
        deco: Decoration.replace({ widget: new LabelWidget(bullet) }),
        side: -1,
      });
      ranges.push({ from: itemClose, to: itemClose + 1, deco: hide, side: 1 });
      if (text[itemClose + 1] === ",")
        ranges.push({ from: itemClose + 1, to: itemClose + 2, deco: hide, side: 1 });
    }
  }

  /** The chip a name's marker got, filled in as the main loop meets the markers. */
  const deferLabels = new Map<string, string>();

  // Where each numbered note in this stretch begins, by series. The number on
  // a chip comes from `noteLabels` above; this list is what an edit inside the
  // stretch is compared against, so a note added or removed anywhere is seen
  // as a renumbering.
  const counted: Record<string, number[]> = {};
  for (const s of allCmds) {
    const family = noteFamily.get(s.from);
    if (family) (counted[family] ??= []).push(s.from);
  }
  for (const s of allCmds) {
    if (insideFootnote(s.from) || insideTable(s.from)) continue; // covered by another widget
    if (!s.hash) continue; // a bare call is decorated by its container (a list, a table)

    // ---- commands with no body: shown as the thing they produce ----
    const block = SELF_CLOSING[s.name];
    if (block && s.bodies.length === 0) {
      ranges.push({
        from: s.from,
        to: s.to,
        deco: Decoration.replace({ widget: new MarkWidget(block.cls, block.text) }),
        side: 0,
      });
      continue;
    }

    // a deferred marker -> the same chip an inline note gets, numbered in the
    // same sequence, with the prose from the end of the file on hover
    if (DEFER_REF_NAMES.has(s.name)) {
      // A marker written apart from its name is not a call ([`attached`]).
      if (!attached(s)) continue;
      if (s.args || s.bodies.length) {
        const name = deferNameOf(text, s);
        const layout = s.args ? markerFields(text.slice(s.args.from, s.args.to)).kind : null;
        // `סוג` defaults to a plain footnote, so an unrecognised layout counts in
        // the native series rather than starting a sequence of its own.
        const k = (layout != null ? NOTE_KINDS[layout] : null) ?? NOTE_KINDS["הערה"];
        const label = noteLabels.get(s.from) ?? noteLabel(k.scheme, 1);
        deferLabels.set(name, label);
        const body = deferBodies.get(name);
        ranges.push({
          from: s.from,
          to: s.to,
          deco: Decoration.replace({
            widget: body == null ? new FootnoteWidget(label, "?") : new FootnoteWidget(label, body),
          }),
          side: 0,
        });
      }
      continue;
    }
    if (DEFER_BODY_NAMES.has(s.name)) continue; // decorated below, once numbering is known

    // footnotes -> a numbered superscript chip (body hidden)
    const kind = NOTE_KINDS[s.name];
    const nb = kind ? noteBody(s) : null;
    if (kind && nb) {
      const label = noteLabels.get(s.from) ?? "*";
      const own = noteOwn(s.from, nb.to);
      const nested = noteNested(s.from, nb.body.from, own);
      if (nested) {
        // A note written inside a body the box shows: draw its words, hide its
        // own command scaffolding. Its closing bracket is markup too; an
        // unclosed note has none and runs to the end of the text.
        ranges.push({ from: s.from, to: nb.body.from, deco: hide, side: -1 });
        if (nb.closed) ranges.push({ from: nb.body.to, to: nb.body.to + 1, deco: hide, side: 1 });
      } else if (!own && !around.typing(s.from, nb.closed ? nb.to : text.length + 1)) {
        ranges.push({
          from: s.from,
          to: nb.to,
          deco: Decoration.replace({
            widget: new FootnoteWidget(label, text.slice(nb.body.from, nb.body.to)),
          }),
          side: 0,
        });
      }
      continue;
    }
    const body = s.bodies[0];
    let cls = proseClass(s);
    if (cls == null) continue;
    // A heading written inside a note is rendered as a heading in the notes box
    // too; the box's rule that keeps a body heading mark off a note's text holds
    // only for a heading the note merely sits inside (`styles.css`).
    if (cls.startsWith("pm-h") && around.inOpenNote(s.from)) cls += " pm-in-note";

    // A formula carries its source in a string argument and has no body. In
    // prose mode it is the formula, not its command name and quotes (#406).
    if (!body) {
      if (!s.args) continue;
      const a = s.args;
      const quoted = text[a.from] === '"' && text[a.to - 1] === '"';
      const openTo = quoted ? a.from + 1 : a.from;
      const closeFrom = quoted ? a.to - 1 : a.to;
      ranges.push({ from: s.from, to: openTo, deco: hide, side: -1 });
      ranges.push({ from: closeFrom, to: s.to, deco: hide, side: 1 });
      if (closeFrom > openTo) {
        for (const part of markRanges(openTo, closeFrom, s)) {
          ranges.push({ from: part.from, to: part.to, deco: proseMark(cls, s, text), side: 0 });
        }
      }
      continue;
    }

    // hide "#name(args)[" and the matching "]" — the argument group included, or
    // a coloured run would still read as `#צבע(rgb("#b91c1c"))` on the page.
    //
    // **Every** body, not the first. `#גמרא[ברכות][ב.]`, `#פסוק[מקור][גוף]`,
    // `#סעיף[א][גוף]` and `#סימן[א׳][כותרת]` all carry two, and this hid the
    // opening through the end of the first one and the bracket after it — so the
    // view whose one promise is that it looks like the page read *ברכות[ב.]*, with
    // the second body's brackets sitting in the prose. Four commands, all four of
    // them the ones a sefer is actually written with.
    const last = s.bodies[s.bodies.length - 1];
    ranges.push({ from: s.from, to: body.from, deco: hide, side: -1 });
    ranges.push({ from: last.to, to: last.to + 1, deco: hide, side: 1 });
    for (let b = 0; b < s.bodies.length; b++) {
      const g = s.bodies[b];
      // The `][` between two bodies. A space is what the page puts there — a
      // masechta and its daf are two words — so it is hidden down to one rather
      // than closed up.
      if (b > 0) {
        ranges.push({
          from: s.bodies[b - 1].to,
          to: g.from,
          deco: Decoration.replace({ widget: new TextWidget(" ", "pm-gap") }),
          side: 0,
        });
      }
      if (g.to > g.from) {
        for (const part of markRanges(g.from, g.to, s)) {
          ranges.push({ from: part.from, to: part.to, deco: proseMark(cls, s, text), side: 0 });
        }
      }
    }
  }

  // ---- deferred definitions: the marker only, never the note's prose ----
  // `#גוף_הערה("1")[…]` in a body box collapses to the same numbered chip its
  // marker got — the note's text belongs in the notes box, not at the foot of
  // the body box. A notes box that shows the body open draws it as prose (its
  // narrowing already hides the head and the closing bracket); one nested in an
  // open note hides just the call's own scaffolding. A body nothing points at
  // keeps a `?` — invisible would make it look filed when it is lost.
  for (const p of defPlans) {
    const d = p.d;
    if (p.mode === "chip") {
      if (insideTable(d.s.from)) continue;
      ranges.push({
        from: d.s.from,
        to: d.to,
        deco: Decoration.replace({
          widget: new FootnoteWidget(deferLabels.get(d.name) ?? "?", text.slice(d.body.from, d.body.to)),
        }),
        side: -1,
      });
    } else if (p.mode === "nested") {
      ranges.push({ from: d.s.from, to: d.body.from, deco: hide, side: -1 });
      if (d.closed) ranges.push({ from: d.body.to, to: d.body.to + 1, deco: hide, side: 1 });
    }
  }

  // ---- escapes: the backslash is markup, the character is the writer's ----
  // An imported `[א]` is stored as `\[א\]` (#342), and the writer drew the
  // backslashes on every line of a perek; the page shows the bracketed letter.
  // Hide the backslash, keep the character — in whatever styling wraps it. Only
  // where no replace already covers the spot: inside a comment, a hidden
  // argument list or a block widget the character is not on the page to begin
  // with, and a second replace over the same character would be two decorations
  // for one glyph.
  {
    const replaced = new Uint8Array(size);
    for (const r of ranges) {
      if (r.from >= r.to || r.deco.spec?.class !== undefined) continue;
      const a = Math.max(0, r.from - base);
      const b = Math.min(size, r.to - base);
      for (let k = a; k < b; k++) replaced[k] = 1;
    }
    const last = Math.min(text.length - 1, w.to);
    for (let i = Math.max(0, base); i < last; i++) {
      if (text[i] !== "\\" || !MARKUP_ESCAPES.includes(text[i + 1])) continue;
      if (replaced[i - base]) continue;
      ranges.push({ from: i, to: i + 1, deco: hide, side: -1 });
    }
  }

  ranges.sort((a, b) => a.from - b.from || a.side - b.side);
  return { ranges, counted };
}

/** A stretch of text. */
interface Extent {
  from: number;
  to: number;
}

/**
 * Whether two lists of bodies are the same list outside the stretch
 * `[head, tail)` of the older text, the later ones moved by `delta`.
 */
function sameOutside(was: readonly Extent[], now: readonly Extent[], head: number, tail: number, delta: number): boolean {
  if (!was.length && !now.length) return true;
  const lo = firstAtLeast(was, head, fromOf);
  if (firstAtLeast(now, head, fromOf) !== lo) return false;
  for (let i = 0; i < lo; i++) {
    if (was[i].from !== now[i].from) return false;
    // A body the stretch begins inside of holds the stretch: it keeps its
    // start and grows or shrinks with the text it holds, so its end is not
    // compared. Every other body before the stretch is where it was. This was
    // one comparison for all of them, so a letter typed in a note a notes box
    // showed made every keystroke a whole redraw of the sefer.
    if (was[i].to <= head && was[i].to !== now[i].to) return false;
    if (was[i].to > head && now[i].to < head) return false;
  }
  const hi = firstAtLeast(was, tail, fromOf);
  let j = firstAtLeast(now, tail + delta, fromOf);
  if (was.length - hi !== now.length - j) return false;
  for (let i = hi; i < was.length; i++, j++) {
    if (was[i].from + delta !== now[j].from || was[i].to + delta !== now[j].to) return false;
  }
  return true;
}

/** The bodies a box shows open, as the drawing asks about them. */
function shownIn(narrowed: Span | null): readonly Extent[] {
  return narrowed?.kind ? (narrowed.pieces ?? [narrowed]) : NOTHING_SHOWN;
}
const NOTHING_SHOWN: readonly Extent[] = [];

/** Whether a position is in a note body that a box narrowed to `narrowed` shows. */
function inOpenNoteOf(narrowed: Span | null): (at: number) => boolean {
  if (narrowed?.kind !== "note" && narrowed?.kind !== "notes") return () => false;
  const shown = shownIn(narrowed);
  return (at) => {
    const i = firstAtLeast(shown, at + 1, (e) => e.from) - 1;
    return i >= 0 && at < shown[i].to;
  };
}

/**
 * What a box holds of a drawing: all of it, unless the box is a list of notes.
 *
 * A list shows the bodies of its notes and hides the rest of the document
 * behind the headers between them. The decorations of the hidden text were
 * held all the same — twenty thousand hidden brackets, bullets and grids at
 * 634 KB, under blocks nothing is drawn beneath — and CodeMirror walks every
 * replaced range of a box on every update of it. A list holds what is in or
 * against a body it shows, and no more.
 */
function inSight(ranges: readonly Drawing[], narrowed: Span | null): readonly Drawing[] {
  return narrowed?.pieces ? ranges.filter((r) => showsAny(narrowed, r.from, r.to)) : ranges;
}

let WHOLE_DRAWS = 0;

/**
 * How many times a document has been drawn whole. A counter and not a timing,
 * as `spans.ts::scanMissCount` is: what the drawing's fence asks is that a
 * keystroke adds nothing to it, and a box of notes may hold too few
 * decorations for their number to say which way they were made.
 */
export function wholeDrawCount(): number {
  return WHOLE_DRAWS;
}

function proseDecorations(state: EditorState): ProseValue {
  WHOLE_DRAWS += 1;
  // The drawing never shows markup under the caret: prose mode is the writer,
  // whose scaffolding is atomic (`writerAtomic`). The only spans a cursor move
  // can change are those of a note being typed in (#479).
  const sel = state.selection;
  const touch: { from: number; to: number }[] = [];
  // A box that shows notes shows their *bodies*: collapsing one to its chip
  // there would leave a header over a "2" and nothing to read or type into.
  const narrowed = narrowedTo(state);
  const opened = (from: number, to: number) => showsWithin(narrowed, from, to);
  const doc = scan(docTextOf(state.doc));
  const whole = { from: 0, to: doc.text.length, nodes: doc.nodes, comments: doc.comments };
  const inOpenNote = inOpenNoteOf(narrowed);
  const drawn = drawStretch(state, doc, whole, { whole: true, before: {}, opened, inOpenNote, typing: noteBeingTyped(state, touch), touch })!;
  const deco = Decoration.set(
    inSight(drawn.ranges, narrowed).map((r) => r.deco.range(r.from, r.to)),
    true,
  );
  return { deco, touch, at: sel, stale: false, basis: { scan: doc, shown: shownIn(narrowed), counted: drawn.counted, index: indexGeneration() } };
}

/**
 * The drawing after an edit, made from the drawing before it: the stretch the
 * edit reached is drawn again and the rest is kept, moved.
 *
 * A keystroke changes one paragraph, and drawing the document again for it —
 * every call, three masks the length of the text, every decoration — costs a
 * sefer more than its scan does, once in every box that shows it. What the
 * incremental scan knows makes that unnecessary: outside the stretch it
 * scanned again, the calls are the same calls (`spans.ts::editBetween`), so
 * their decorations are the same decorations.
 *
 * Null whenever the old drawing cannot be trusted to say what the new one is
 * outside that stretch, and the caller draws the document:
 *
 *  - the scan was not made from the scan this drawing was made from;
 *  - a deferred note is in the stretch, before or after;
 *  - the notes in the stretch are not as many as they were, series by series,
 *    so every chip after them has another number;
 *  - the box shows other bodies open than it did, outside the stretch.
 */
function redrawn(prev: ProseValue, state: EditorState): ProseValue | null {
  const was = prev.basis;
  const doc = scan(docTextOf(state.doc));
  const edit = editBetween(was.scan, doc);
  if (!edit) return null;
  const { head, delta } = edit;
  const oldTail = edit.tail;
  const tail = oldTail + delta;
  const gone = was.scan.nodes;
  for (let i = firstAtLeast(gone, head, fromOf); i < gone.length && gone[i].from < oldTail; i++) if (isDeferred(gone[i])) return null;

  const narrowed = narrowedTo(state);
  const shown = shownIn(narrowed);
  if (!sameOutside(was.shown, shown, head, oldTail, delta)) return null;
  // A touch span outside the stretch keeps its old decorations: only a
  // selection that crossed one of them flips its visibility. A span inside the
  // stretch is drawn again with the new selection.
  if (
    prev.touch.some(
      (s) =>
        (s.from < head || s.to > oldTail) &&
        overlapsSel(prev.at, s.from, s.to) !== overlapsSel(state.selection, s.from, s.to),
    )
  )
    return null;
  const touch: { from: number; to: number }[] = [];

  const before: Record<string, number> = {};
  for (const family in was.counted) before[family] = firstAtLeast(was.counted[family], head, itself);
  const stretch = {
    from: head,
    to: tail,
    nodes: doc.nodes.slice(firstAtLeast(doc.nodes, head, fromOf), firstAtLeast(doc.nodes, tail, fromOf)),
    comments: doc.comments.slice(firstAtLeast(doc.comments, head, fromOf), firstAtLeast(doc.comments, tail, fromOf)),
  };
  const drawn = drawStretch(state, doc, stretch, {
    whole: false,
    before,
    opened: (from, to) => showsWithin(narrowed, from, to),
    inOpenNote: inOpenNoteOf(narrowed),
    typing: noteBeingTyped(state, touch),
    touch,
  });
  if (!drawn) return null;

  const counted: Record<string, number[]> = {};
  for (const family of new Set([...Object.keys(was.counted), ...Object.keys(drawn.counted)])) {
    const old = was.counted[family] ?? [];
    const here = drawn.counted[family] ?? [];
    const lo = firstAtLeast(old, head, itself);
    const hi = firstAtLeast(old, oldTail, itself);
    if (hi - lo !== here.length) return null;
    if (delta === 0 && here.every((at, i) => at === old[lo + i])) {
      counted[family] = old;
      continue;
    }
    const now = old.slice(0, lo);
    for (const at of here) now.push(at);
    for (let i = hi; i < old.length; i++) now.push(old[i] + delta);
    counted[family] = now;
  }

  const oldLength = was.scan.text.length;
  // The old drawing, moved as if the whole stretch had been typed over.
  const sections: number[] = [];
  if (head > 0) sections.push(head, -1);
  sections.push(oldTail - head, tail - head);
  if (oldLength > oldTail) sections.push(oldLength - oldTail, -1);
  const moved = prev.deco.map(ChangeDesc.fromJSON(sections));
  // What is left of the stretch's own decorations goes, up to its last line
  // break and no further: the next line's first decoration begins right
  // after it.
  const deco = moved.update({
    filterFrom: head,
    filterTo: Math.max(head, tail - 1),
    filter: () => false,
    add: inSight(drawn.ranges, narrowed).map((r) => r.deco.range(r.from, r.to)),
    sort: true,
  });
  return { deco, touch, at: state.selection, stale: false, basis: { scan: doc, shown, counted, index: indexGeneration() } };
}

// ---- folding (org-mode style: headings + lists + any multi-line command) ----

/** A row of the outline pane. */
export interface OutlineRow {
  level: number;
  title: string;
  from: number;
  /**
   * Is this a *section* — something that numbers, folds and enters `#תוכן`?
   *
   * `#שער` is not. It is `align(center, text(size: 2em, weight: "bold", …))`
   * with no `heading()` in it, so the compiled table of contents has never had
   * an entry for it — and the outline pane listed it at level 1, so the two
   * surfaces that show a document's structure disagreed about what its structure
   * was. Every shipped template opens with one, which is why it stays in the
   * pane as a level-0 title row: it is worth navigating to, it is not a section,
   * and folding it would collapse a region the document does not have.
   */
  section: boolean;
}

/** The title a heading node shows in the outline. */
function titleOf(text: string, n: Node): string {
  const groups = n.titleGroups ?? n.bodies;
  const joined = groups.map((g) => text.slice(g.from, g.to)).join(" ").trim();
  return joined || text.slice(n.from, n.to).trim();
}

// The document outline is the engine's `outline` service (#442). It used to be
// `outline()`/`outlineOf()` here, walking the scan the pane refresh had in hand;
// the rows now arrive from the engine (`rowlists.ts::renderOutline`) and this
// file keeps only the row type the panel builder reads.

/**
 * The section heading that starts the line at `lineFrom`, and its level.
 *
 * `#hlevel` used to be missing here while `headings.ts` wrote it: pressing
 * "demote" on an `#h6` produced `#hlevel(level: 7)`, and the section vanished
 * from the outline and stopped folding. One table now, so one answer.
 */
/**
 * Every heading that *opens* a line, in document order, with the offset of the
 * line it opens.
 *
 * Computed once per scan, and that is the whole of the fold service's cost
 * problem. `sectionLevelAt` used to walk `s.nodes` from index 0 on every call,
 * breaking only once it passed the line it was asked about — so a query near the
 * end of a document walked every node in it. The section fold then called it
 * *once per line to the end of the document* looking for where the section
 * stops. On 420 KB / 10,400 lines / 8,800 nodes that is O(lines × nodes):
 * **4.26 ms for a fold query on the last heading against 0.04 ms on the first**,
 * which is exactly backwards, because the end of the document is where somebody
 * writing a sefer actually is.
 *
 * A section ends at the next heading of the same level or shallower. That is a
 * question about *headings*, and there are a few hundred of those against tens
 * of thousands of lines — so the loop walks this list instead and the whole
 * query is O(headings).
 *
 * "Opens a line" is the same rule the old code enforced with
 * `s.text.slice(lineFrom, n.from).trim() !== ""`: a heading with prose in front
 * of it on the same line is not a section. The line start is found in `s.text`
 * rather than through CodeMirror's rope, so this stays a pure function of the
 * scan and can be shared by anything holding one.
 */
interface LineHead {
  /** Offset of the heading command. */
  from: number;
  /** Offset of the start of the line it opens. */
  lineFrom: number;
  level: number;
}

const LINE_HEADS = new WeakMap<object, LineHead[]>();

function lineHeads(s: Scan): LineHead[] {
  const hit = LINE_HEADS.get(s);
  if (hit) return hit;
  const out: LineHead[] = [];
  for (const n of s.nodes) {
    if (n.role !== "heading") continue;
    const lineFrom = s.text.lastIndexOf("\n", n.from - 1) + 1;
    if (s.text.slice(lineFrom, n.from).trim() !== "") continue;
    // One section per line: a second heading on the same line is not a section
    // opener, which is what the old scan-from-zero also concluded by returning
    // the first match.
    if (out.length && out[out.length - 1].lineFrom === lineFrom) continue;
    out.push({ from: n.from, lineFrom, level: n.level ?? 1 });
  }
  LINE_HEADS.set(s, out);
  return out;
}

/** Index of the heading opening the line `[lineFrom, lineTo]`, or -1. */
function headOpening(s: Scan, lineFrom: number, lineTo: number): number {
  const all = lineHeads(s);
  // Binary search on `lineFrom`, which is sorted: the list is built in document
  // order and every entry names the start of its own line.
  let lo = 0;
  let hi = all.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (all[mid].lineFrom < lineFrom) lo = mid + 1;
    else if (all[mid].lineFrom > lineFrom) hi = mid - 1;
    else return all[mid].from <= lineTo ? mid : -1;
  }
  return -1;
}

/**
 * Fold service:
 *   - a heading folds its whole section (down to the next same-or-higher
 *     heading) — Word / org-mode outline folding;
 *   - a line that opens a multi-line `#command[...]` or `#command(...)`
 *     (a list, table, footnote, or a nested sub-list) folds that block.
 */
export const ksavFold = foldService.of((state, lineStart) => {
  const doc = state.doc;
  const line = doc.lineAt(lineStart);
  const text = line.text;

  // 0) a fold: `//{ … //}`. The marks are line comments, so the compiler never
  //    sees them and the page prints in full — which is the whole difference
  //    between this and the two constructs that hide. See `hiding.ts`, which
  //    owns the marks and the doors.
  const trimmed = text.trimStart();
  if (trimmed.startsWith(FOLD_OPEN)) {
    let depth = 1;
    for (let n = line.number + 1; n <= doc.lines; n++) {
      const lt = doc.line(n).text.trimStart();
      if (lt.startsWith(FOLD_OPEN)) depth++;
      else if (lt.startsWith(FOLD_CLOSE)) {
        depth--;
        if (depth === 0) return { from: line.to, to: doc.line(n).to };
      }
    }
    return null;
  }
  // 0b) block comment /* ... */ spanning lines
  const starIdx = text.indexOf("/*");
  if (starIdx >= 0 && text.indexOf("*/", starIdx) < 0) {
    // Searched in the document's shared text, from the opener: the gutter asks
    // this of every line on screen on every edit, and a copy of the document
    // from here to its end, to search, is a copy per keystroke for as long as
    // the opener is in view.
    const close = docTextOf(doc).indexOf("*/", line.from + starIdx);
    if (close >= 0) {
      const closePos = close + 2;
      if (closePos > line.to) return { from: line.from + starIdx + 2, to: closePos - 2 };
    }
  }

  const s = scanDoc(doc);

  // 1) heading section fold
  //
  // Walks the headings rather than the lines. The old loop asked every line from
  // here to the end of the document what level it was, and each answer restarted
  // a walk over every node — see `lineHeads`.
  const at = headOpening(s, line.from, line.to);
  if (at >= 0) {
    const all = lineHeads(s);
    const lvl = all[at].level;
    let end = doc.length;
    for (let k = at + 1; k < all.length; k++) {
      if (all[k].level <= lvl) {
        end = all[k].lineFrom - 1;
        break;
      }
    }
    return end > line.to ? { from: line.to, to: end } : null;
  }

  // 2) multi-line bracketed command fold (first such command on the line)
  //
  // Nodes are in document order, so the first one on this line is found by
  // halving. Walking to it from the top of the list cost every node above the
  // line, for every line on screen, on every edit — and for every list in the
  // document when they are folded by depth.
  const nodes = s.nodes;
  let lo = 0;
  let hi = nodes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (nodes[mid].from < line.from) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.from > line.to) break;
    // The argument list first, then the body: `#רשימה(` folds its items and
    // `#הערה[` folds its prose, and a call with both folds whichever opens first.
    const opens = [n.args, ...n.bodies].filter(Boolean) as Group[];
    for (const g of opens) {
      if (g.from - 1 <= line.to && g.to > line.to) return { from: g.from, to: g.to };
    }
  }
  return null;
});

// A collapsed fold shows a meaningful label instead of a bare "…": the fold's
// name, the heading title, or the command being folded. This is what makes a
// collapsed block still readable — you see what you named it.
function foldLabelText(state: EditorState, range: { from: number; to: number }): FoldLabel {
  const line = state.doc.lineAt(range.from);
  const text = line.text;
  const label = (() => {
    const named = text.match(/\/\/\{\s*(.*)$/); // //{ label
    if (named) return named[1].trim() || "…";
    const s = scanDoc(state.doc);
    const head = s.nodes.find(
      (n) => n.role === "heading" && n.from >= line.from && n.from <= line.to,
    );
    // A section fold starts at the end of the heading line, so the title is
    // still on screen right beside the chip; repeating it there says the same
    // words twice on one line.
    if (head) return range.from >= line.to ? "" : titleOf(s.text, head) || "…";
    const star = text.match(/\/\*\s*(.*)$/); // /* comment
    if (star) return (star[1].replace(/\*\/.*$/, "").trim() || "הערה") + " …";
    // The first call on the line, from the scan rather than a regex over `#`:
    // a `#` in a comment or a string is not a command (#304).
    const cmd = s.nodes.find((n) => n.from >= line.from && n.from <= line.to);
    if (cmd) return cmd.name + " …";
    return "…";
  })();
  return { label, ...foldLength(docTextOf(state.doc), range) };
}

/** A folded chip's label, and how much it is hiding. */
export interface FoldLabel {
  label: string;
  /**
   * Characters inside the fold, or `null` when there is no honest number to give.
   *
   * `null` is **not** `0` and not "unknown, use zero". `foldLength` returns it for
   * the case that matters: an opener the lint already calls unclosed.
   */
  length: number | null;
}

/**
 * How many characters a fold is hiding — and `null` when it is not a number worth
 * printing.
 *
 * # The case that makes this a function and not a subtraction
 *
 * `Frame.close` is already `text.length` when nothing closes it (`spans.ts:250`), so
 * "is this opener unclosed?" cannot be answered by asking whether the range reaches
 * the end of the document: a tag closed by the **last `]` in the file** answers that
 * question the same way. Subtract and you would print *"8,400 characters"* on the one
 * fold where the number means nothing.
 *
 * So the question is asked of the thing that already answers it. `brackets.analyze`
 * reports `{kind: "unclosed", pos}` for the openers that never close, and the fold asks
 * **that** rather than writing a second opinion next to the first. One judgement of
 * "unclosed" in the repository; when the lint gets better about where a `[` is an
 * opener, the fold chip gets it for free and cannot disagree.
 *
 * On a tag that is **broken**, the length is the rest of the document. That is a true
 * number and a useless one, so it is not printed — a writer whose note is unclosed
 * should be told that by the red lint, not handed a length that looks like a
 * measurement.
 *
 * What is counted is the folded range: the whole construct, brackets and `#הערה`
 * included, because that is what disappears when the chip appears. Not the body alone,
 * which would need a second scan and would report a number no reader could check.
 */
export function foldLength(
  doc: string,
  range: { from: number; to: number },
): { length: number | null } {
  // The opener is the first `[` at or inside the fold. A fold on a `//{ … //}`
  // region has none, and measures as itself, which is right.
  const opener = doc.indexOf("[", range.from);
  // The engine's `brackets analyze` is the one judgement of "unclosed" (#444),
  // read off the shelf: a chip drawn before the answer lands says nothing about
  // a length rather than printing one it cannot stand behind.
  const answer = bracketAnalysis(doc);
  if (!answer) return { length: null };
  const unclosed = (answer.problems ?? []).some((p) => p.kind === "unclosed" && p.pos === opener);
  return { length: unclosed ? null : range.to - range.from };
}

/** codeFolding wired to show the region/heading/list label on the collapsed chip. */
export const ksavFolding = codeFolding({
  preparePlaceholder: (state, range) => foldLabelText(state, range),
  placeholderDOM: (_view, onclick, prepared) => {
    const s = document.createElement("span");
    s.className = "cm-foldPlaceholder ksav-fold-label";
    const { label, length } =
      typeof prepared === "object" && prepared !== null
        ? (prepared as FoldLabel)
        : { label: typeof prepared === "string" ? prepared : "", length: null };
    const parts = ["⋯"];
    if (label) parts.push(label);
    if (length != null) parts.push(`${length} ${t("foldChars")}`);
    parts.push("⋯");
    s.textContent = parts.join(" ");
    s.title = "לחצו כדי לפרוש · click to unfold";
    s.setAttribute("aria-label", "folded");
    s.onclick = onclick;
    return s;
  },
});

/**
 * *Draw the deferred recompute now* — the half of a cursor move that may wait.
 *
 * Dispatched by `proseReveal`, never by anything else. A `StateField` may not
 * hold a timer, so the field records that a drawing is owed (`stale`) and this
 * effect is how the answer comes back.
 */
const drawProseReveal = StateEffect.define<null>();

/**
 * How long the caret must stop for before the deferred drawing is made.
 *
 * A recompute is a pass over the whole document — it builds a coverage mask per
 * predicate and walks every command — so it costs in proportion to the sefer:
 * **5.5 ms** on a 52 KB document and **17.3 ms** on a 520 KB one, measured. One
 * of those per arrow key is a frame per keystroke, and holding the key down at
 * the usual repeat rate spends more than half the main thread redrawing
 * something nobody is looking at yet, because the caret is still moving.
 *
 * So the first move after a pause draws immediately — the note being typed in
 * must close behind the caret with no lag anybody can feel — and moves that
 * arrive while the caret is still travelling only push this timer along. A held
 * key now costs one recompute when it is released instead of thirty a second.
 */
const REVEAL_QUIET_MS = 90;

/**
 * Draw what the field has decided is owed, once the caret settles.
 *
 * The timing lives here rather than in the field because a field is a pure
 * function of transactions and cannot own a clock. What it *can* do is say that
 * the drawing on screen no longer matches where the cursor is, which is `stale`.
 *
 * Both edges are deliberate. Without the leading edge, the deferred drawing
 * would lag by `REVEAL_QUIET_MS` and feel broken on a single keypress; without
 * the trailing edge, a held arrow key would recompute on every repeat, which is
 * the cost this exists to avoid. Between them, the only case that pays
 * repeatedly is a caret that moves continuously for a long time — and that one
 * pays once, at the end, when the writer stops to read.
 */
export const proseReveal = ViewPlugin.fromClass(
  class {
    private timer: number | undefined;
    private frame = 0;
    constructor(private view: EditorView) {}
    update(u: ViewUpdate) {
      if (!u.state.field(proseMode, false)?.stale) return;
      // Quiet until now: draw on the next frame, so a single keypress settles
      // immediately. Mid-flight: only push the trailing timer along.
      if (this.timer === undefined && !this.frame) {
        this.frame = requestAnimationFrame(() => {
          this.frame = 0;
          this.draw();
        });
      }
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.draw();
      }, REVEAL_QUIET_MS);
    }
    private draw() {
      // Asked again rather than assumed: an edit may have landed since this was
      // booked, and an edit recomputes on its own. Dispatching anyway would pay
      // for the pass twice.
      if (!this.view.state.field(proseMode, false)?.stale) return;
      this.view.dispatch({ effects: drawProseReveal.of(null) });
    }
    destroy() {
      clearTimeout(this.timer);
      if (this.frame) cancelAnimationFrame(this.frame);
    }
  },
);

/** Set on an edit one box hands on to another: the typing was not in the box receiving it. */
export const forwardedEdit = Annotation.define<boolean>();

/**
 * Run `f` with no box taking the edits it makes for the writer's typing.
 *
 * For a command another box asked for: an undo in a notes box runs on the
 * primary, because one document has one undo history (`paneview.ts::inHistory`).
 * Unannotated, the primary takes it for the writer typing in *it* (`typingHere`
 * below) and leaves the note the undo landed in open as raw markup, in a box
 * nobody was typing in.
 */
let QUIET_TYPING = false;
export function withoutTyping<R>(f: () => R): R {
  const was = QUIET_TYPING;
  QUIET_TYPING = true;
  try {
    return f();
  } finally {
    QUIET_TYPING = was;
  }
}

/**
 * Whether this editor's caret got where it is by the writer typing here (#479).
 *
 * In the writer a note is one chip the caret cannot stand in, so a note typed by
 * hand collapsed as soon as its brackets closed and pushed the caret out. It is
 * left as written while it is being typed in. A note put in by a command is not
 * typing: its chip is drawn, and the box that shows notes takes the caret.
 */
/**
 * Whether this transaction is the writer typing in this box.
 *
 * One predicate for both fields that ask, because two copies of it let a
 * mutation of one go unnoticed: `typingHere` says *typed here* and `typedHead`
 * says *where*, and `noteBeingTyped` needs both. When the rule lived twice, a
 * note forwarded from another box (`forwardedEdit`) still became a chip through
 * the second copy, so the writer fence never noticed the first one going.
 */
function typedInThisBox(tr: Transaction): boolean {
  return !QUIET_TYPING && !tr.annotation(forwardedEdit) && ["input", "delete", "undo", "redo"].some((e) => tr.isUserEvent(e));
}

const typingHere = StateField.define<boolean>({
  create: () => false,
  update(on, tr) {
    if (typedInThisBox(tr)) return true;
    return tr.docChanged ? false : on;
  },
});

/**
 * Where the caret was left by the last edit the writer made here.
 *
 * `typingHere` alone says *this box was typed in recently*, and after a jump
 * into another note (a search result, a programmatic selection) it revealed
 * that note as raw markup in the body box until the next edit — body text in
 * the one box whose promise is that it shows only markers. The typed note is
 * the one the input left the caret in, so the caret is kept too and the note
 * revealed must hold both.
 */
const typedHead = StateField.define<number | null>({
  create: () => null,
  update(at, tr) {
    if (typedInThisBox(tr)) {
      return tr.state.selection.main.head;
    }
    if (tr.docChanged) return null;
    return at === null ? null : tr.changes.mapPos(at, 1);
  },
});

/**
 * The note being typed in, and the spans that say when the caret has left it:
 * one short at each end, so touching it is standing strictly inside.
 */
function noteBeingTyped(state: EditorState, touch: { from: number; to: number }[]) {
  const head = state.selection.main.head;
  const at = state.field(typedHead, false) ?? -1;
  const on = state.field(typingHere, false) === true && at >= 0;
  return (from: number, to: number) => {
    if (!on || head <= from || head >= to) return false;
    if (!(at > from && at < to)) return false;
    touch.push({ from: from + 1, to: to - 1 });
    return true;
  };
}

// Prose mode is a StateField (not a ViewPlugin) because it emits block widgets
// (rendered tables) and line-break-spanning replaces, which CodeMirror only
// permits from a field. It recomputes on edits, on narrowing, and — once the
// caret settles — when the caret leaves a note being typed in; it doesn't depend
// on the viewport. See `proseReveal` for why that change waits.
export const proseMode = StateField.define<ProseValue>({
  create: (state) => proseDecorations(state),
  update(prev, tr) {
    // The engine's note index landing replaces the pending empty rows for the
    // same text (#443): a notes box drawn before it landed was drawn from no
    // notes at all, so its notes were chips over the whole call or raw markup
    // with every decoration filtered out. The text did not change; the drawing
    // still has to be made again.
    if (prev.basis.index !== indexGeneration()) return proseDecorations(tr.state);
    if (tr.docChanged) return redrawn(prev, tr.state) ?? proseDecorations(tr.state);
    // A box narrowed to other notes shows other bodies open.
    if (tr.effects.some((e) => e.is(drawProseReveal) || e.is(setNarrow) || e.is(narrowAnswered))) return proseDecorations(tr.state);
    // So does a list of the notes on the note the body's caret is in, when
    // that caret goes to another note: the drawing holds only what is in the
    // bodies shown, and these are other bodies.
    if (tr.effects.some((e) => e.is(setLeaderCaret))) {
      const shown = shownIn(narrowedTo(tr.state));
      if (shown !== prev.basis.shown && !sameOutside(prev.basis.shown, shown, 0, 0, 0)) return proseDecorations(tr.state);
    }
    if (tr.selection) {
      // A cursor move only changes the view if it enters or leaves a span whose
      // visibility depends on the cursor — the note being typed in (#479). If no
      // such span's overlap with the selection actually flipped, the current
      // decorations still hold, so arrow-keying through a long document pays
      // nothing for a recompute on every event.
      //
      // Compared against `prev.at` — the selection the decorations were computed
      // for — and **not** `tr.startState.selection`: `proseReveal` defers the
      // recompute, so several moves can pass between one recompute and the next,
      // and a sequence of steps that each fail to flip against their immediate
      // predecessor can still have flipped against the last drawing.
      const after = tr.state.selection;
      // The two directions are not the same, and only one of them may wait.
      //
      // **Entering** a span is the caret moving *into* a span that is currently
      // replaced — hidden text with no DOM of its own. A selection there has
      // nowhere to be, and CodeMirror's tile walker runs off the end of the tree
      // trying to place it. Firefox logs a `parents.pop() is undefined` per
      // keypress; the caret is inside content that is not on screen either way.
      // So entering redraws in this transaction, before the selection is
      // applied to a DOM that has no room for it.
      //
      // **Leaving** is that span closing up behind the caret. Nothing depends on
      // it having happened yet — the caret is somewhere that exists — so that is
      // the half that waits for the writer to stop moving.
      const entered: { from: number; to: number }[] = [];
      let leaves = false;
      for (const s of prev.touch) {
        const was = overlapsSel(prev.at, s.from, s.to);
        const now = overlapsSel(after, s.from, s.to);
        if (was === now) continue;
        if (now) entered.push(s);
        else leaves = true;
      }
      // Entering is answered here, and answered *narrowly*: every decoration
      // touching the entered span is dropped, and costs a range-set update over
      // that span rather than a pass over the sefer. The exact drawing arrives a
      // frame later with the deferred recompute.
      //
      // `at` deliberately does not move. These are not the decorations a full
      // pass would produce, so the next flip must still be measured against the
      // last real one.
      if (entered.length) {
        let lo = Infinity;
        let hi = -Infinity;
        for (const s of entered) {
          if (s.from < lo) lo = s.from;
          if (s.to > hi) hi = s.to;
        }
        return {
          ...prev,
          deco: prev.deco.update({
            filterFrom: lo,
            filterTo: hi,
            filter: (from, to) => !entered.some((s) => from <= s.to && to >= s.from),
          }),
          stale: true,
        };
      }
      // Marked, not drawn. See `proseReveal` for who draws it and when.
      return leaves ? { ...prev, stale: true } : prev;
    }
    return { ...prev, deco: prev.deco.map(tr.changes) };
  },
  provide: (f) => [typingHere, typedHead, EditorView.decorations.from(f, (v) => v.deco)],
});
