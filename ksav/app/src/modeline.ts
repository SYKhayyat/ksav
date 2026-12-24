// ------------------------------------------------------------- the mode line
// A box's header names what it shows: `scope · mode · link → leader`.
// Owns: the three clickable parts of a box's head, their menus, and the
// open-box picker (scope, then mode) — the window's `switch-to-buffer`.
// Defers: what may be combined to `views` (every refusal comes from there, with
// its reason); the tree and its links to `panes`; state to `panestate`; the
// floating menu to `panels`.
// Refuses: hiding a combination. `decisions/2026-11-23-frontends-are-views-in-
// boxes.md`: any scope with any mode, and what cannot work is **refused with a
// reason** — so a picker row that cannot be chosen is drawn disabled with the
// sentence that says why, never left out. Leaving it out is how a writer comes
// to believe a feature does not exist when it is one click from being built.

import * as panestate from "./panestate";
import { PANE_ROLE_NAME } from "./panestate";
import * as panes from "./panes";
import * as views from "./views";
import type { Refusal, Scope, View } from "./views";
import { t, tf } from "./i18n";
import { el } from "./dom";
import { engineChip } from "./enginejob";
import { mountPanel, closePanel } from "./panels";
import { setStatus, view as focusedView } from "./runtime";
import { noteAt } from "./notes";
import { docTextOf } from "./spans";
import { freshId, pinChange, pinOf } from "./subrange";

/** What the head needs of the window that draws it. */
export interface ModeLineWiring {
  /** The link changed and nothing else did: redraw the heads, not the boxes. */
  relinked(): void;
}

/**
 * The scopes a picker offers, before the document's own series and saved
 * views join them (steps 5–9).
 *
 * The narrowed note scopes are listed although they are refused today: the
 * picker shows the whole grid, and each one is enabled where its step lands.
 */
export const SCOPES: readonly Scope[] = [
  { part: "file" },
  { part: "body" },
  { part: "notes" },
  { part: "notes", depth: 2 },
  { part: "notes", under: "caret" },
];

/** A refusal as a sentence. */
export const reason = (r: Refusal): string => tf(r.key, ...(r.args ?? []));

/** The pieces of a scope's name, each one re-localising on its own. */
function scopeParts(scope: Scope): HTMLElement[] {
  return views.scopeLabel(scope).map((p) =>
    el("span", {
      class: "ml-piece",
      "data-i18n": p.key,
      ...(p.args?.length ? { "data-i18n-args": JSON.stringify(p.args) } : {}),
    }, [reason(p)]),
  );
}

const modeName = (id: string) => views.modeOf(id)?.name ?? id;
const linkName = (id: string) => views.linkModeOf(id)?.name ?? id;

/**
 * Make a `span role="button"` the same control from the keyboard as from the
 * pointer. A span is not focusable and answers no key on its own, so without
 * these three attributes the scope, mode and link menus are mouse-only.
 */
function activates(open: (at: HTMLElement) => void) {
  return {
    tabindex: "0",
    onClick: (e: MouseEvent) => open(e.currentTarget as HTMLElement),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      open(e.currentTarget as HTMLElement);
    },
  };
}

/**
 * The mode line of one box.
 *
 * Three buttons, and each opens the menu that changes its own part: the scope
 * and the mode re-draw the box (it now shows something else), the link only
 * re-draws the heads — **not `setTree`**, which rebuilds every editor in the
 * window and threw a reader on page 40 back to page 1 for touching a chip that
 * has nothing to do with where they are.
 */
export function modeLine(pane: panes.Leaf, wire: ModeLineWiring): HTMLElement {
  const v = pane.view;
  const lead = panes.leaderOf(panestate.paneTree, pane.id);
  const many = panes.leaves(panestate.paneTree).length > 1;
  const kids: Node[] = [
    el("span", {
      class: "ml-part ml-scope",
      role: "button",
      "aria-haspopup": "menu",
      "data-ml": "scope",
      ...activates((at) => openScopeMenu(pane, at)),
    }, scopeParts(v.scope)),
    el("span", { class: "ml-sep" }, ["·"]),
    el("span", {
      class: "ml-part ml-mode",
      role: "button",
      "aria-haspopup": "menu",
      "data-ml": "mode",
      "data-i18n": modeName(v.mode),
      ...activates((at) => openModeMenu(pane, at)),
    }, [t(modeName(v.mode))]),
  ];
  // The link is only offered when there is another box to follow: a link part
  // that can only ever say "follows none" is a control with no other state.
  if (many) {
    kids.push(
      el("span", { class: "ml-sep" }, ["·"]),
      el("span", {
        class: "ml-part ml-link" + (lead ? " ml-linked" : ""),
        role: "button",
        "aria-haspopup": "menu",
        "data-ml": "link",
        "data-link": pane.link.mode,
        ...activates((at) => openLinkMenu(pane, at, wire)),
      }, [
        el("span", { "data-i18n": lead ? linkName(pane.link.mode) : linkName("unlinked") }, [
          t(lead ? linkName(pane.link.mode) : linkName("unlinked")),
        ]),
        ...(lead ? [el("span", { class: "ml-leader" }, [` → ${panestate.paneNumberOf(lead.id)}`])] : []),
      ]),
    );
  }
  // A box that shows the engine's work names the engine and what its build is doing.
  if (v.mode === "preview" || v.mode === "emitted" || v.mode === "printed") {
    kids.push(el("span", { class: "ml-sep" }, ["·"]), engineChip());
  }
  return el("span", { class: "pane-name mode-line" }, kids);
}

// ---------------------------------------------------------------- the menus

/** One row of a menu: a choice, or a refusal drawn disabled with its reason. */
function row(label: (Node | string)[], refused: Refusal | null, attrs: Record<string, string>, pick: () => void, current = false): HTMLElement {
  return el("button", {
    class: "pal-item" + (current ? " is-current" : ""),
    ...attrs,
    ...(refused ? { disabled: "", "aria-disabled": "true", title: reason(refused) } : {}),
    onClick: () => {
      if (refused) return;
      closePanel("pane-menu");
      pick();
    },
  }, [el("b", {}, label), ...(refused ? [el("span", { class: "menu-desc" }, [reason(refused)])] : [])]);
}

/** A floating menu under `at`, clamped to the window. */
function float(rows: Node[], at: HTMLElement): void {
  const box = el("div", { class: "spell-menu pane-menu" }, rows);
  const anchor = at.getBoundingClientRect();
  box.style.visibility = "hidden";
  mountPanel("pane-menu", box, document.body, at);
  const size = box.getBoundingClientRect();
  const pad = 8;
  box.style.left = `${Math.max(pad, Math.min(anchor.left, window.innerWidth - size.width - pad))}px`;
  box.style.top = `${anchor.bottom + size.height + pad < window.innerHeight ? anchor.bottom + 4 : Math.max(pad, anchor.top - size.height - 4)}px`;
  box.style.visibility = "";
  box.querySelector<HTMLElement>("button:not([disabled])")?.focus();
}

/**
 * Why this box cannot show `view` — the registry's reason, or that nothing
 * draws it yet. Both are refusals: a view the registry allows and no renderer
 * draws is, to the writer, exactly as unavailable.
 */
export function boxRefusal(view: View): Refusal | null {
  return views.viewRefusal(view) ?? (panes.rendererOf(view) ? null : { key: "view.notYet" });
}

/** The box shows another view: its renderer changes, so the window re-draws. */
function show(pane: panes.Leaf, view: View) {
  panestate.setTree(panes.update(panestate.paneTree, pane.id, { view: { ...view, scope: { ...view.scope, doc: pane.view.scope.doc } } }));
  panestate.setActivePane(pane.id);
}

/** The first mode `scope` can be shown in, preferring the one it is in. */
function modeFor(scope: Scope, prefer: string): string | null {
  const order = [prefer, ...views.modes().map((m) => m.id).filter((m) => m !== prefer)];
  return order.find((mode) => !boxRefusal({ scope, mode })) ?? null;
}

function openScopeMenu(pane: panes.Leaf, at: HTMLElement) {
  const rows: Node[] = [el("div", { class: "menu-cat", "data-i18n": "ml.scopeTitle" }, [t("ml.scopeTitle")])];
  for (const scope of SCOPES) {
    const mode = modeFor(scope, pane.view.mode);
    const refused = mode ? null : boxRefusal({ scope, mode: pane.view.mode });
    rows.push(row(scopeParts(scope), refused, { "data-ml-scope": JSON.stringify(scope) }, () => show(pane, { scope, mode: mode! }),
      views.sameScope(scope, { ...pane.view.scope, doc: undefined })));
  }
  float(rows, at);
}

function openModeMenu(pane: panes.Leaf, at: HTMLElement) {
  const rows: Node[] = [el("div", { class: "menu-cat", "data-i18n": "ml.modeTitle" }, [t("ml.modeTitle")])];
  for (const m of views.modes()) {
    const view = { scope: pane.view.scope, mode: m.id };
    rows.push(row([t(m.name)], boxRefusal(view), { "data-ml-mode": m.id }, () => show(pane, view), m.id === pane.view.mode));
  }
  float(rows, at);
}

/** One row of the link menu, before it is drawn. */
export interface LinkChoice {
  key: string;
  args: string[];
  mode: string;
  leader: string | null;
  /** The target's renderer, for the row's secondary word. */
  role: string;
  refused: Refusal | null;
  current: boolean;
}

/**
 * What this box can point at: no box, or one other box — the plain shape of
 * `link` (#460). A notes list is also offered the aligned link, the one mode
 * that changes how it follows rather than where, and the pair the registry
 * refuses is shown disabled with its sentence.
 */
export function linkChoices(tree: panes.PaneNode, pane: panes.Leaf): LinkChoice[] {
  const out: LinkChoice[] = [{
    key: "link.unlinked",
    args: [],
    mode: "unlinked",
    leader: null,
    role: "",
    refused: null,
    current: pane.link.mode === "unlinked",
  }];
  const others = panes.leaves(tree).filter((l) => l.id !== pane.id);
  const notes = pane.view.scope.part === "notes";
  for (const other of others) {
    const n = String(panestate.paneNumberOf(other.id));
    const scroll = panes.follow(tree, pane.id, other.id, "scroll");
    out.push({
      key: "ml.followPane",
      args: [n],
      mode: "scroll",
      leader: other.id,
      role: panes.drawn(other),
      refused: scroll.refused,
      current: pane.link.mode === "scroll" && pane.link.leader === other.id,
    });
  }
  if (notes) {
    for (const other of others) {
      const n = String(panestate.paneNumberOf(other.id));
      const aligned = panes.follow(tree, pane.id, other.id, "aligned");
      out.push({
        key: "ml.alignedPane",
        args: [n],
        mode: "aligned",
        leader: other.id,
        role: panes.drawn(other),
        refused: aligned.refused,
        current: pane.link.mode === "aligned" && pane.link.leader === other.id,
      });
    }
  }
  return out;
}

function openLinkMenu(pane: panes.Leaf, at: HTMLElement, wire: ModeLineWiring) {
  const apply = (leader: string | null, mode: string) => {
    const r = panes.follow(panestate.paneTree, pane.id, leader, mode);
    if (r.refused) {
      setStatus(reason(r.refused), "warn");
      return;
    }
    panestate.setPaneTree(r.tree);
    panestate.rememberPanes();
    wire.relinked();
    panestate.applyPreviewWindows();
  };
  const rows: Node[] = [
    el("div", { class: "menu-cat", "data-i18n": "ml.linkTitle" }, [t("ml.linkTitle")]),
  ];
  for (const c of linkChoices(panestate.paneTree, pane)) {
    const n = c.leader ? String(panestate.paneNumberOf(c.leader)) : "";
    const refused = c.refused;
    const kids: Node[] = [el("b", {}, [tf(c.key, ...c.args)])];
    if (c.role) kids.push(el("span", { class: "menu-desc" }, [t(PANE_ROLE_NAME[c.role])]));
    if (refused) kids.push(el("span", { class: "menu-desc" }, [reason(refused)]));
    rows.push(
      el("button", {
        class: "pal-item" + (c.current ? " is-current" : ""),
        "data-ml-link": c.mode === "unlinked" ? "unlinked" : `${c.mode}:${n}`,
        ...(refused ? { disabled: "", "aria-disabled": "true", title: reason(refused) } : {}),
        onClick: () => {
          if (refused) return;
          closePanel("pane-menu");
          apply(c.leader, c.mode);
        },
      }, kids),
    );
  }
  float(rows, at);
}

// ---------------------------------------------------------------- open a box

/**
 * Open a box: pick a scope, then a mode, and it opens beside `from`,
 * following it — the leader is *"by default the box this one was opened from"*.
 *
 * Two stages rather than one grid because the scopes will grow (the document's
 * series, saved views) and a grid of every scope by every mode is a page, not
 * a menu. The second stage still shows every mode, with the refused ones
 * saying why: *"a preview of one note"* is a question the picker answers
 * rather than one it pretends was never asked.
 */
export function openBoxPicker(from: panes.Leaf, at: HTMLElement): void {
  const rows: Node[] = [el("div", { class: "menu-cat", "data-i18n": "ml.openTitle" }, [t("ml.openTitle")])];
  for (const scope of SCOPES) {
    const any = modeFor(scope, from.view.mode);
    rows.push(
      el("button", {
        class: "pal-item",
        "data-open-scope": JSON.stringify(scope),
        // A scope with no mode at all is still listed, and still opens its
        // second stage: that is where the reasons are.
        onClick: () => openModeStage(from, scope, at),
      }, [el("b", {}, scopeParts(scope)), ...(any ? [] : [el("span", { class: "menu-desc", "data-i18n": "view.notYet" }, [t("view.notYet")])])]),
    );
  }
  // One note, the caret's: resolved now, pinned only when a mode is picked,
  // so a menu dismissed halfway leaves the document as it was.
  rows.push(
    el("button", { class: "pal-item", "data-open-scope": "this-note", onClick: () => openThisNote(from, at) }, [
      el("b", {}, [el("span", { class: "ml-piece", "data-i18n": "scope.thisNote" }, [t("scope.thisNote")])]),
    ]),
  );
  float(rows, at);
}

/** The editor `from` is, or the focused one when `from` draws no editor. */
const editorOf = (from: panes.Leaf) => panestate.paneViewOf(from.id) ?? focusedView;

/**
 * The note at the caret as a one-note scope, and the change that pins it
 * (null when it already carries a pin).
 */
export function thisNoteScope(doc: string, caret: number): { scope: Scope; pin: { from: number; insert: string } | null } | { refused: string } {
  const note = noteAt(doc, caret);
  if (!note || !note.hasBody) return { refused: "noteBoxNoNote" };
  const had = pinOf(doc, note);
  if (had) return { scope: { part: "notes", under: had }, pin: null };
  const id = freshId(doc);
  const pin = pinChange(doc, note, id);
  return pin ? { scope: { part: "notes", under: id }, pin } : { refused: "noteBoxCannotPin" };
}

function openThisNote(from: panes.Leaf, at: HTMLElement) {
  const v = editorOf(from);
  const r = thisNoteScope(docTextOf(v.state.doc), v.state.selection.main.head);
  if ("refused" in r) {
    closePanel("pane-menu");
    setStatus(t(r.refused), "warn");
    return;
  }
  openModeStage(from, r.scope, at, () => {
    // The pin belongs to the note's marker, which lies outside the bodies a
    // notes box is narrowed to: dispatching it through that box was refused as
    // "not the text between them", the pin never reached the document, and the
    // box opened on a note id the document did not hold — "this note is gone"
    // about the note the writer had just pointed at. Written through the
    // primary, one change in the one history.
    if (r.pin) {
      const target = panestate.primaryView() ?? v;
      panestate.setForwarding(true);
      try {
        target.dispatch({ changes: r.pin, userEvent: "input.pin" });
      } finally {
        panestate.setForwarding(false);
      }
    }
  });
}

function openModeStage(from: panes.Leaf, scope: Scope, at: HTMLElement, before: () => void = () => {}) {
  const rows: Node[] = [el("div", { class: "menu-cat" }, scopeParts(scope))];
  for (const m of views.modes()) {
    const view: View = { scope: { ...scope, doc: from.view.scope.doc }, mode: m.id };
    rows.push(row([t(m.name)], boxRefusal(view), { "data-open-mode": m.id }, () => {
      before();
      openBox(from, view);
    }));
  }
  float(rows, at);
}

/** The new box: split beside `from`, following it by scroll where it may. */
function openBox(from: panes.Leaf, view: View, dir: "row" | "col" = "row"): void {
  const box = panes.leaf(view);
  let tree = panes.split(panestate.paneTree, from.id, dir, box);
  const linked = panes.follow(tree, box.id, from.id, "scroll");
  if (!linked.refused) tree = linked.tree;
  panestate.setTree(tree);
  panestate.setActivePane(box.id);
}

/**
 * A second box on this document, beside the one the writer is in.
 *
 * The `⊞` in a pane's strip was the *only* door to a split, and a strip is not
 * where a writer looks for a command — asked, in those words: *"do you know how
 * I open a new pane? it should be simple"*. So the same box a `⊞` makes, from
 * the keyboard and from **View ▸ another pane**: the same scope and the same
 * mode as the box it is beside, which is what a split means here — the writer
 * then says what the new box shows on its own mode line.
 */
export function openBoxBesideActive(): boolean {
  const id = panestate.currentPane();
  const from = id ? panes.find(panestate.paneTree, id) : undefined;
  if (!from) return false;
  openBox(from, { ...from.view, scope: { ...from.view.scope } });
  setStatus(t("splitBeside"), "ok");
  return true;
}
