// Search and replace inside a narrow box.
//
// # What was wrong
//
// CodeMirror's search panel looks at the whole editor state, and a narrowed
// pane's state is the whole document with the text outside its span hidden by
// decorations. So in a notes box:
//
//   - "next" stepped through matches in the body, which the box cannot show;
//   - "replace all" built one ChangeSet for every match in the document, the
//     narrowed pane refused the whole change (it reached outside), and nothing
//     was replaced — not even the matches inside the box.
//
// # What this does
//
// The panel is CodeMirror's own controls with its commands replaced by ones
// that read the box's visible pieces (`narrowedTo`), so "next", "previous",
// "replace" and "replace all" see only what the box shows. Replace all from a
// narrowed box says in the status line how many matches it left outside. The
// same commands serve an un-narrowed pane, where the one visible piece is the
// whole document: that is what lets a literal query read Hebrew in its normal
// form (points away, finals folded) instead of matching bytes.

import { EditorView, type Panel, type ViewUpdate } from "@codemirror/view";
import { CharCategory, EditorSelection, findClusterBreak, type EditorState, type Text } from "@codemirror/state";
import {
  SearchQuery,
  closeSearchPanel,
  getSearchQuery,
  setSearchQuery,
} from "@codemirror/search";
import { el } from "./dom";
import { foldText, occurrences } from "./find";
import { tf } from "./i18n";
import { narrowedTo, type Span } from "./narrowing";
import { holdStatus } from "./runtime";
import { settings } from "./settings";

/** One visible stretch of a narrowed pane. */
export interface BoxRange {
  from: number;
  to: number;
}

/**
 * The ranges a box can show, or `null` when the pane is not narrowed.
 *
 * `null` is the whole document, which is the other question — keeping it apart
 * from `[]` (a narrowed box showing nothing) matters because an empty list of
 * ranges is "no match in this box", not "search everything".
 */
export function boxRanges(span: Span | null): BoxRange[] | null {
  if (!span) return null;
  if (span.gone || span.empty) return [];
  // A pending list that already has pieces is the list the previous answer
  // gave for this text moved across the edit: the box draws those notes and
  // lets the writer type in them, so a search that treated the box as empty
  // would answer "no matches" about words on screen. Only a pending box with
  // no pieces shows nothing of its own.
  if (span.pieces?.length) return span.pieces.map((p) => ({ from: p.from, to: p.to }));
  if (span.pending) return [];
  return [{ from: span.from, to: span.to }];
}

type Match = { from: number; to: number; [key: string]: unknown };

/** The query text CodeMirror itself would search for (it unquotes `\n` etc. late). */
function unquotedSearch(query: SearchQuery): string {
  return query.literal
    ? query.search
    : query.search.replace(/\\([nrt\\])/g, (_, ch: string) =>
        ch === "n" ? "\n" : ch === "r" ? "\r" : ch === "t" ? "\t" : "\\",
      );
}

/** Whether a match sits on whole words, by the same rule CodeMirror's own cursor uses. */
function wholeWordOk(state: EditorState, from: number, to: number): boolean {
  const doc: Text = state.doc;
  const cat = state.charCategorizer(state.selection.main.head);
  const before = doc.sliceString(Math.max(0, from - 2), from);
  const start = doc.sliceString(from, Math.min(doc.length, from + 2));
  const tail = doc.sliceString(Math.max(0, to - 2), to);
  const after = doc.sliceString(to, Math.min(doc.length, to + 2));
  const charBefore = before.slice(findClusterBreak(before, before.length, false));
  const charAtStart = start.slice(0, findClusterBreak(start, 0));
  const charBeforeEnd = tail.slice(findClusterBreak(tail, tail.length, false));
  const charAfter = after.slice(0, findClusterBreak(after, 0));
  return (
    (cat(charBefore) !== CharCategory.Word || cat(charAtStart) !== CharCategory.Word) &&
    (cat(charAfter) !== CharCategory.Word || cat(charBeforeEnd) !== CharCategory.Word)
  );
}

/**
 * A cursor over a literal query that matches Hebrew without its points and
 * across final and medial letter shapes, with each match mapped back to the
 * writer's own offsets.
 *
 * The find drawer reads Hebrew this way (`find.ts`); the panel is the other
 * door into the same text, and a writer who types `שלום` at the keyboard must
 * find `שָׁלוֹם` and replace it here as well as there.
 */
function foldedCursor(state: EditorState, query: SearchQuery, from: number, to: number) {
  const foldedQuery = foldText(unquotedSearch(query), query.caseSensitive).text;
  const text = state.doc.sliceString(from, to);
  const folded = foldText(text, query.caseSensitive);
  const matches: Match[] = [];
  if (foldedQuery) {
    for (const at of occurrences(folded.text, foldedQuery)) {
      const start = from + folded.starts[at];
      const end = from + folded.ends[at + foldedQuery.length - 1];
      if (query.wholeWord && !wholeWordOk(state, start, end)) continue;
      matches.push({ from: start, to: end, precise: true });
    }
  }
  let index = 0;
  const value: Match = { from: 0, to: 0, precise: true };
  return {
    done: false,
    value,
    next() {
      if (index >= matches.length) {
        this.done = true;
        return this;
      }
      const match = matches[index++];
      this.value = match;
      this.done = false;
      return this;
    },
  };
}

/** Every match of `query` inside the given ranges, in document order. */
export function matchesInRanges(
  state: EditorView["state"],
  query: SearchQuery,
  ranges: readonly BoxRange[] | null,
): Match[] {
  const out: Match[] = [];
  const scan = (from: number, to: number) => {
    const cursor = query.regexp ? query.getCursor(state, from, to) : foldedCursor(state, query, from, to);
    for (let next = cursor.next(); !next.done; next = cursor.next()) {
      out.push(next.value);
    }
  };
  if (ranges === null) scan(0, state.doc.length);
  else for (const r of ranges) scan(r.from, r.to);
  return out;
}

function selectMatch(view: EditorView, m: Match): void {
  const selection = EditorSelection.single(m.from, m.to);
  view.dispatch({
    selection,
    effects: EditorView.scrollIntoView(selection.main, { y: "center" }),
    userEvent: "select.search",
  });
}

function nextFrom(matches: readonly Match[], from: number, to: number, forward: boolean): Match | null {
  if (forward) {
    const after = matches.find((m) => m.from >= to && !(m.from === from && m.to === to));
    if (after) return after;
    const first = matches.find((m) => !(m.from === from && m.to === to));
    return first ?? null;
  }
  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i];
    if (m.to <= from && !(m.from === from && m.to === to)) return m;
  }
  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i];
    if (!(m.from === from && m.to === to)) return m;
  }
  return null;
}

/** The next match inside the given ranges, or null. */
export function nextBoxMatch(
  state: EditorView["state"],
  query: SearchQuery,
  ranges: readonly BoxRange[] | null,
  from: number,
  to: number,
  forward: boolean,
): Match | null {
  return nextFrom(matchesInRanges(state, query, ranges), from, to, forward);
}

/** Find the next match inside the box's visible pieces. */
export function boxFindNext(view: EditorView): boolean {
  const ranges = boxRanges(narrowedTo(view.state));
  const query = getSearchQuery(view.state);
  if (!query.valid) return false;
  const sel = view.state.selection.main;
  const match = nextBoxMatch(view.state, query, ranges, sel.from, sel.to, true);
  if (!match) return false;
  selectMatch(view, match);
  return true;
}

/** Find the previous match inside the box's visible pieces. */
export function boxFindPrevious(view: EditorView): boolean {
  const ranges = boxRanges(narrowedTo(view.state));
  const query = getSearchQuery(view.state);
  if (!query.valid) return false;
  const sel = view.state.selection.main;
  const match = nextBoxMatch(view.state, query, ranges, sel.from, sel.to, false);
  if (!match) return false;
  selectMatch(view, match);
  return true;
}

/** Replace the match at the selection and step to the next one in the box. */
function boxReplaceNext(view: EditorView): boolean {
  const ranges = boxRanges(narrowedTo(view.state));
  if (view.state.readOnly) return false;
  const query = getSearchQuery(view.state);
  if (!query.valid) return false;
  const state = view.state;
  const sel = state.selection.main;
  const matches = matchesInRanges(state, query, ranges);
  const at = matches.findIndex((m) => m.from === sel.from && m.to === sel.to);
  if (at < 0) {
    const match = nextFrom(matches, sel.from, sel.to, true);
    if (!match) return false;
    selectMatch(view, match);
    return true;
  }
  const m = matches[at];
  const text = replacementFor(query, m);
  const insert = state.toText(text);
  const after = nextFrom(matches, m.from, m.to, true);
  const delta = insert.length - (m.to - m.from);
  const shift = after && after.from >= m.to ? delta : 0;
  view.dispatch({
    changes: { from: m.from, to: m.to, insert },
    selection: after ? EditorSelection.single(after.from + shift, after.to + shift) : undefined,
    userEvent: "input.replace",
  });
  return true;
}

/**
 * Replace every match inside the box's visible pieces.
 *
 * When the box is narrowed and the document has matches outside it, the status
 * line says how many were left alone: a replace that silently skipped the body
 * would read as "there were none".
 */
function boxReplaceAll(view: EditorView): boolean {
  const span = narrowedTo(view.state);
  const ranges = boxRanges(span);
  if (view.state.readOnly) return false;
  const state = view.state;
  const query = getSearchQuery(state);
  if (!query.valid) return false;
  const plan = boxReplacePlan(state, query, ranges);
  if (plan.changes.length) {
    view.dispatch({ changes: plan.changes, userEvent: "input.replace.all" });
  }
  // The outside count is about a narrowed box; on the whole document there is
  // no "outside" and saying there was would be a number nobody counted.
  if (span) {
    holdStatus(
      tf("replaceInBox", String(plan.changes.length), String(plan.outside)),
      plan.outside > 0 ? "warn" : "ok",
    );
  }
  return plan.changes.length > 0;
}

/** The changes replace-all makes inside a box, and how many it leaves outside. */
export function boxReplacePlan(
  state: EditorView["state"],
  query: SearchQuery,
  ranges: readonly BoxRange[] | null,
): { changes: { from: number; to: number; insert: string }[]; inside: number; outside: number } {
  const inside = matchesInRanges(state, query, ranges);
  const total = matchesInRanges(state, query, null).length;
  const changes = inside.map((m) => ({
    from: m.from,
    to: m.to,
    insert: replacementFor(query, m),
  }));
  return { changes, inside: inside.length, outside: Math.max(0, total - inside.length) };
}

/**
 * The writer's global case setting, applied to a search opened from the editor.
 *
 * The find drawer read `searchCaseSensitive` and the editor's search panel did
 * not, so a writer who turned the setting on still searched `foo` and found
 * `Foo` from Ctrl+F. A setting that only one of the two doors observes is a
 * choice silently lost at the other door.
 */
export function withSearchDefaults(query: SearchQuery, caseSensitive: boolean): SearchQuery {
  if (!caseSensitive || query.caseSensitive) return query;
  return new SearchQuery({
    search: query.search,
    caseSensitive: true,
    replace: query.replace,
    regexp: query.regexp,
    literal: query.literal,
    wholeWord: query.wholeWord,
  });
}

/** Apply the global search preferences to the editor's current query. */
export function applySearchDefaults(view: EditorView): void {
  const now = getSearchQuery(view.state);
  const wanted = withSearchDefaults(now, !!settings.searchCaseSensitive);
  if (!wanted.eq(now)) view.dispatch({ effects: setSearchQuery.of(wanted) });
}

/** What a match is replaced with, for a plain or a regular-expression query. */
function replacementFor(query: SearchQuery, m: Match): string {
  const unquote = (text: string) =>
    query.literal
      ? text
      : text.replace(/\\([nrt\\])/g, (_, ch: string) =>
          ch === "n" ? "\n" : ch === "r" ? "\r" : ch === "t" ? "\t" : "\\",
        );
  if (!query.regexp) return unquote(query.replace);
  const match = (m as { match?: RegExpMatchArray }).match;
  return unquote(query.replace).replace(/\$([$&]|\d+)/g, (whole, key: string) => {
    if (key === "&") return match?.[0] ?? "";
    if (key === "$") return "$";
    for (let l = key.length; l > 0; l--) {
      const n = Number(key.slice(0, l));
      if (n > 0 && match && n < match.length) return (match[n] ?? "") + key.slice(l);
    }
    return whole;
  });
}

/** CodeMirror's search panel with the four commands scoped to the box. */
class BoxSearchPanel implements Panel {
  readonly dom: HTMLElement;
  private readonly view: EditorView;
  private query: SearchQuery;
  private readonly searchField: HTMLInputElement;
  private readonly replaceField: HTMLInputElement;
  private readonly caseField: HTMLInputElement;
  private readonly reField: HTMLInputElement;
  private readonly wordField: HTMLInputElement;

  constructor(view: EditorView) {
    this.view = view;
    const initial = getSearchQuery(view.state);
    this.query = initial;
    const phrase = (word: string) => view.state.phrase(word);
    this.searchField = el<"input">("input", {
      value: initial.search,
      placeholder: phrase("Find"),
      "aria-label": phrase("Find"),
      class: "cm-textfield",
      name: "search",
      form: "",
      "main-field": "true",
      onchange: () => this.commit(),
      onkeyup: () => this.commit(),
    });
    this.replaceField = el<"input">("input", {
      value: initial.replace,
      placeholder: phrase("Replace"),
      "aria-label": phrase("Replace"),
      class: "cm-textfield",
      name: "replace",
      form: "",
      onchange: () => this.commit(),
      onkeyup: () => this.commit(),
    });
    this.caseField = el<"input">("input", {
      type: "checkbox",
      name: "case",
      form: "",
      ...(initial.caseSensitive ? { checked: "checked" } : {}),
      onchange: () => this.commit(),
    });
    this.reField = el<"input">("input", {
      type: "checkbox",
      name: "re",
      form: "",
      ...(initial.regexp ? { checked: "checked" } : {}),
      onchange: () => this.commit(),
    });
    this.wordField = el<"input">("input", {
      type: "checkbox",
      name: "word",
      form: "",
      ...(initial.wholeWord ? { checked: "checked" } : {}),
      onchange: () => this.commit(),
    });
    const button = (name: string, onclick: () => void, content: string) =>
      el("button", { class: "cm-button", name, onclick, type: "button" }, [content]);
    this.dom = el("div", { class: "cm-search", onkeydown: (e: Event) => this.keydown(e as KeyboardEvent) }, [
      this.searchField,
      button("next", () => boxFindNext(view), phrase("next")),
      button("prev", () => boxFindPrevious(view), phrase("previous")),
      button("select", () => this.selectMatches(), phrase("all")),
      el("label", {}, [this.caseField, phrase("match case")]),
      el("label", {}, [this.reField, phrase("regexp")]),
      el("label", {}, [this.wordField, phrase("by word")]),
      ...(view.state.readOnly
        ? []
        : [
            el("br", {}, []),
            this.replaceField,
            button("replace", () => boxReplaceNext(view), phrase("replace")),
            button("replaceAll", () => boxReplaceAll(view), phrase("replace all")),
          ]),
      el(
        "button",
        {
          name: "close",
          onclick: () => closeSearchPanel(view),
          "aria-label": phrase("close"),
          type: "button",
        },
        ["×"],
      ),
    ]);
  }

  private selectMatches(): void {
    const query = getSearchQuery(this.view.state);
    if (!query.valid) return;
    const matches = matchesInRanges(this.view.state, query, boxRanges(narrowedTo(this.view.state)));
    if (!matches.length) return;
    this.view.dispatch({
      selection: EditorSelection.create(matches.map((m) => EditorSelection.range(m.from, m.to))),
      userEvent: "select.search.matches",
    });
  }

  private commit(): void {
    const query = new SearchQuery({
      search: this.searchField.value,
      caseSensitive: this.caseField.checked,
      regexp: this.reField.checked,
      wholeWord: this.wordField.checked,
      replace: this.replaceField.value,
    });
    if (!query.eq(this.query)) {
      this.query = query;
      this.view.dispatch({ effects: setSearchQuery.of(query) });
    }
  }

  private keydown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      closeSearchPanel(this.view);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.target === this.searchField) {
        if (e.shiftKey) boxFindPrevious(this.view);
        else boxFindNext(this.view);
      } else if (e.target === this.replaceField) {
        boxReplaceNext(this.view);
      }
    } else if (e.key === "F3") {
      e.preventDefault();
      if (e.shiftKey) boxFindPrevious(this.view);
      else boxFindNext(this.view);
    }
  }

  update(update: ViewUpdate): void {
    for (const tr of update.transactions) {
      for (const effect of tr.effects) {
        if (effect.is(setSearchQuery) && !effect.value.eq(this.query)) {
          const query = effect.value;
          this.query = query;
          this.searchField.value = query.search;
          this.replaceField.value = query.replace;
          this.caseField.checked = query.caseSensitive;
          this.reField.checked = query.regexp;
          this.wordField.checked = query.wholeWord;
        }
      }
    }
  }

  mount(): void {
    this.searchField.select();
  }

  get top(): boolean {
    return true;
  }
}

/** The panel factory handed to CodeMirror's `search({ createPanel })`. */
export function boxSearchPanel(view: EditorView): Panel {
  return new BoxSearchPanel(view);
}
