// Tabs: arrangements, not documents.
//
// # The rule that makes this work
//
// **A tab does not own its documents.** The open set is global (`opendocs.ts`);
// a tab only remembers what was shown where. Break that and the same document is
// open in two tabs with two carets and two dirty flags, which is exactly the
// forked text the open set exists to prevent — and it is the mistake every
// editor that started with document tabs and grew splits later has had to undo.
//
// So a tab holds a **pane tree** (`panes.ts`) and nothing else that matters: the
// arrangement, which document sits in each pane, and which pane the writer was
// in. The text, the undo history and the dirty flag belong to the document,
// wherever it is shown.
//
// # Three consequences, and they are the argument for the design
//
// **Plain document tabs are the degenerate case.** With no splits and one
// document per arrangement, a tab is indistinguishable from an ordinary document
// tab: the label defaults to the title of the document in its focused pane, so
// until somebody deliberately builds a split the strip reads and behaves exactly
// like the tabs anybody expects. Renaming a tab — "gemara", "letter" — is the
// moment it becomes a real arrangement, and it is also the moment a writer would
// want to.
//
// **Closing a tab closes the arrangement, not the documents.** They stay in the
// open set. Which is precisely why the keyboard switcher is not a convenience:
// with arrangement tabs the strip stops being an inventory of what is open, so
// the switcher is the only surface that tells that truth. Tabs for the eye,
// switcher for the hand — two different facts, not two doors into one room.
//
// **The `×` must never read as delete.** The Documents menu's `×` deletes from
// the library. This application now has three things that could all be spelled
// with a cross — close a pane, close a document, delete a document — and one
// glyph for all of them is not survivable. A tab's control is a `×` only because
// closing a tab is the *least* destructive of the three and the one every reader
// already knows; the other two moved off it.
//
// # What is deliberately not here
//
// Shipped default tabs. The record that specified this leaves "which shipped
// arrangements are worth having as default tabs" open, and inventing an answer
// would be worse than the blank the writer starts with: a strip of tabs nobody
// asked for is the chrome budget spent before a word is typed, in a window whose
// first recorded complaint was that sixteen things already compete for the top
// of it. One tab, hidden, until somebody makes a second.

import { docOf, drawn, validTree, type Leaf, type PaneNode } from "./panes";

export interface Tab {
  id: string;
  /**
   * What the writer called it, or null to follow the focused pane's document.
   *
   * Null is the ordinary state and is what makes a tab look like a document tab
   * until it stops being one. A name is not a decoration: it is the writer
   * saying *this arrangement is a thing I return to*, which is the whole
   * difference between a tab strip and a list of documents.
   */
  name: string | null;
  tree: PaneNode;
  /** Which pane was focused in this arrangement. */
  focusedPane: string | null;
}

let tabs: Tab[] = [];
let active = 0;
let nextId = 0;

function tabId(): string {
  return `t${++nextId}`;
}

/** For tests. */
export function reset(): void {
  tabs = [];
  active = 0;
  nextId = 0;
}

export function all(): Tab[] {
  return tabs;
}

export function count(): number {
  return tabs.length;
}

export function activeIndex(): number {
  return active;
}

export function current(): Tab | undefined {
  return tabs[active];
}

/** What the writer has asked the strip to do. */
export type StripMode = "always" | "auto" | "never";

/**
 * Whether the strip should be on screen at all.
 *
 * # The argument that used to be here, and what overturned it
 *
 * This was `tabs.length > 1`, with no setting and a good reason: the first
 * observation in the whole marked-up inventory was that sixteen things compete
 * for the top of the window before a word is typed, and a strip showing a
 * single tab spends a row of chrome to tell a writer something they can
 * already see.
 *
 * The reason was good and the conclusion was wrong, because it optimised the
 * window for a writer who already knows arrangements exist. The report was
 * *"I don't see how to make a new tab"*, from somebody who had gone looking —
 * and the `+` that makes the second arrangement lives **in the strip**, which
 * is hidden until there are two. A feature whose only visible door opens once
 * you have already used it is not discoverable at any price, and the chrome
 * saved is a row.
 *
 * So `always` is the default and `auto` is the old behaviour, kept because the
 * chrome argument is still true for a writer who has learned the feature and
 * wants the row back. `never` is for the writer who works one arrangement and
 * would rather have the keys.
 *
 * Whichever it is, the strip must never be the only route in — that is what the
 * keys and the arrangement panel are for, and `never` is only survivable
 * because of them.
 */
export function stripVisible(mode: StripMode = "auto"): boolean {
  if (mode === "never") return false;
  if (mode === "always") return true;
  return tabs.length > 1;
}

/** Start a tab holding this arrangement, and make it the active one. */
export function add(tree: PaneNode, focusedPane: string | null = null): Tab {
  const tab: Tab = { id: tabId(), name: null, tree, focusedPane };
  tabs.splice(active + 1, 0, tab);
  active = tabs.indexOf(tab);
  return tab;
}

/** Record what the active tab is currently holding, before leaving it. */
export function stash(tree: PaneNode, focusedPane: string | null): void {
  const tab = tabs[active];
  if (!tab) return;
  tab.tree = tree;
  tab.focusedPane = focusedPane;
}

/** Switch to a tab by index. Returns it, or undefined if there is no such tab. */
export function select(index: number): Tab | undefined {
  if (index < 0 || index >= tabs.length) return undefined;
  active = index;
  return tabs[active];
}

/**
 * Close a tab. Returns the tab that should be shown next, or null if none.
 *
 * **Nothing is closed but the arrangement.** Every document it was showing stays
 * in the open set, with its text, its caret and its undo history — which is what
 * makes this the least destructive of the three things in this application that
 * could be spelled with a cross, and the only one that keeps the glyph.
 *
 * The last tab cannot be closed: a window with no arrangement is not a state
 * this application has, and a writer pressing × on their only tab means "clear
 * this", not "give me nothing".
 */
export function close(index: number): Tab | null {
  if (tabs.length <= 1 || index < 0 || index >= tabs.length) return tabs[active] ?? null;
  tabs.splice(index, 1);
  if (active >= tabs.length) active = tabs.length - 1;
  else if (index < active) active--;
  return tabs[active] ?? null;
}

/** Give a tab a name of its own, or take it back to following its document. */
export function rename(index: number, name: string | null): void {
  const tab = tabs[index];
  if (!tab) return;
  const trimmed = name?.trim();
  tab.name = trimmed ? trimmed : null;
}

/**
 * What a tab is called.
 *
 * Its own name if it has one; otherwise the title of the document in its focused
 * pane, which is what makes an unnamed tab indistinguishable from an ordinary
 * document tab. `titleOf` is passed in rather than imported so this module keeps
 * no opinion about where documents live.
 */
export function label(tab: Tab, titleOf: (docId: string) => string | undefined, fallback: string): string {
  if (tab.name) return tab.name;
  const docId = focusedDoc(tab);
  return (docId && titleOf(docId)) || fallback;
}

/** The document in a tab's focused pane, if it names one. */
export function focusedDoc(tab: Tab): string | null {
  const found: Leaf[] = [];
  const walk = (n: PaneNode): void => {
    if (n.kind === "leaf") found.push(n);
    else {
      walk(n.a);
      walk(n.b);
    }
  };
  walk(tab.tree);
  // The focused pane, or the first source pane, or whatever there is. A tab
  // whose focused pane has been closed still has to be able to name itself.
  const pick = found.find((l) => l.id === tab.focusedPane) ?? found.find((l) => drawn(l) === "source") ?? found[0];
  return (pick ? docOf(pick) : null) ?? null;
}

/**
 * Which document a pane stands for: the one it names, or the one it follows.
 *
 * `docId: null` is not "no document" — it is *whichever is focused*, which is
 * the ordinary case (see `panes.Leaf`). A pane that names nothing therefore
 * stands for its arrangement's document.
 */
export function paneDoc(pane: Leaf, tab: Tab): string | null {
  return docOf(pane) ?? focusedDoc(tab);
}

/**
 * May this pane move into that arrangement? — #139.
 *
 * The window renders **one document at a time**: one `EditorState` handed to
 * every source pane (`panestate.showInEveryPane`), one compile, one set of
 * preview pages drawn into every preview host. A pane's `docId` is bookkeeping —
 * what a tab is called, and which tab opening a document should reuse — and not
 * a second text in the pane.
 *
 * So a *source* pane moved into an arrangement showing a different document does
 * not arrive beside that document: it arrives **as** it. `selectTab` focuses the
 * carried pane, `focusedDoc` then answers the carried pane's document, `selectTab`
 * hands the window over to it — and the target tab's own panes, which the writer
 * arranged and was reading, are all showing somebody else's text. The report
 * described it as *"replaces existing content and creates extra copies/previews"*,
 * which is what one document rendered into a mixed tree looks like from outside.
 *
 * The answer is a refusal in words and not a mixed tree, because a mixed tree is
 * not something the renderer can honour: it would need two texts, two compiles
 * and two sets of pages. When that exists — #43, #118 — this function is the one
 * place that has to change, and its call site already asks before it touches
 * anything.
 *
 * A **preview** pane is not refused, and that is not an oversight: previews are
 * drawn from the focused document into every host, so a preview moved into
 * another arrangement arrives showing that arrangement's document, which is the
 * truth about it. Outline and notes panes are the same — they list the document
 * the window is showing.
 */
export function moveAcross(
  pane: Leaf,
  _from: Tab,
  to: Tab,
): { kind: "ok" } | { kind: "mixed"; moves: string; shows: string } {
  if (drawn(pane) !== "source") return { kind: "ok" };
  // `pane.docId` and not `paneDoc(pane, from)`: a pane that follows the focus
  // carries **nothing** — it becomes whatever arrangement it lands in, by
  // definition — so there is no document of its own to displace another with.
  // Only a pane that *names* a document can arrive as it.
  const moves = docOf(pane);
  const shows = focusedDoc(to);
  if (moves && shows && moves !== shows) return { kind: "mixed", moves, shows };
  return { kind: "ok" };
}

/**
 * The index of a tab already showing this document, or -1.
 *
 * What `openIn: "reuse"` is built on: a writer who opens the same sefer twice
 * means *take me back to it*, not *give me a second window onto it*. The active
 * tab's own tree lives in the caller until it is stashed, so a caller asking
 * this must stash first or it is asking about the arrangement before last.
 *
 * # Why the *focused* pane is the whole answer (#138)
 *
 * The question was whether a document sitting in a pane that is not focused
 * should count as "already shown". It should not, and the reason is not a
 * shortcut: **a pane does not hold a document of its own.** The window renders
 * one document at a time — one `EditorState` handed to every source pane
 * (`panestate.showInEveryPane`) — so a tab's panes are views of *its* document
 * and the focused pane is how a tab names it. `pane.docId` is bookkeeping: what
 * a moved pane is allowed to arrive as (`canMoveInto` above), not a second text
 * living in the pane.
 *
 * Counting a stale `docId` would therefore answer *"yes, that arrangement shows
 * it"* about an arrangement that shows somebody else — and reuse would switch
 * the writer to a tab that does not have their sefer in it, which is worse than
 * the new tab it would have made. A window that really does need a pane holding
 * a different document from its neighbour is #139's territory, and this becomes
 * a different question on the day that exists.
 */
export function showing(docId: string): number {
  return tabs.findIndex((tab) => focusedDoc(tab) === docId);
}

/** Everything, for persisting. */
export function serialise(): { tabs: Tab[]; active: number } {
  return { tabs, active };
}

/** Put a persisted strip back. Refuses a shape it does not recognise. */
export function restore(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const d = data as { tabs?: unknown; active?: unknown };
  if (!Array.isArray(d.tabs) || !d.tabs.length) return false;
  // Every tab's tree, checked: a strip stored before boxes held views has
  // trees no renderer can draw, and one such tab is the whole strip refused —
  // the caller then starts from the default rather than a window of blanks.
  const trees = d.tabs.map((t) => (t && typeof t === "object" ? validTree((t as Tab).tree) : null));
  if (trees.some((tr) => tr === null)) return false;
  tabs = (d.tabs as Tab[]).map((t, i) => ({ ...t, tree: trees[i]! }));
  active = typeof d.active === "number" && d.active >= 0 && d.active < tabs.length ? d.active : 0;
  // Ids come back with the strip, so a session that restores two tabs does not
  // hand both of them the same generated id the first time one is added. The
  // counter continues past the highest restored id, not the tab count: a strip
  // that had a tab closed before it was saved has gaps (`t1`, `t3`), and
  // `tabs.length` would generate `t3` again.
  nextId = tabs.length;
  for (const tab of tabs) {
    const m = /^t(\d+)$/.exec(tab.id);
    if (m) nextId = Math.max(nextId, Number(m[1]));
  }
  return true;
}
