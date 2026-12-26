// The menu bar, drawn from the placements (#233, step 2).
//
// Every menu used to be a hand-written list in `ribbon.ts`, and the lists were
// the taxonomy: which menu held a thing was whichever builder someone had added
// it to. `placement.ts` is now the statement of where each action lives, and
// this file only draws it — one `lazyMenu` per `MENUS` entry, one heading per
// group, one row per placed action, plus the named rows that are not actions
// (`MENU_EXTRAS`: the document lists, the templates, the page box).
//
// Each row keeps what the old menus taught: it prints the live key, it is greyed
// *with its reason on screen* where the caret cannot take it, and it is rebuilt
// on every open so the reason is about this caret. A row is `data-action=<id>`,
// which is the identity anything outside this file (the acceptance run) uses.
//
// The DOM half of `placement.ts`: this reads the four sources off the running
// application, so the pure module never has to.

import * as runtime from "./runtime";
import * as structure from "./structure";
import * as heads from "./headings";
import * as notes from "./notes";
import * as macros from "./macros";
import * as styles from "./styles";
import * as docs from "./docs";
import * as opendocs from "./opendocs";
import * as tabstrip from "./tabstrip";
import * as files from "./files";
import * as exports from "./exports";
import * as pagerange from "./pagerange";
import { EXPORTS, saveAsLabel } from "./header";
import { getLang, t, hasKey } from "./i18n";
import { el, glyphBtn } from "./dom";
import { icon } from "./icons";
import { closeMenus, foldShellMenubar } from "./panels";
import { keybindings, hintFor } from "./keyhint";
import { actionName } from "./actions";
import { askText } from "./formmodal";
import { dirLang, docLang, insertSnippet } from "./insertion";
import { forget, insertEdit, rememberAnswer, rememberPending, remembered, shelfState } from "./edits";
import type { InsertEditAnswer } from "./api";
import { closeOpenDoc, removeDoc } from "./docswitch";
import { savedMacros, playMacro, deleteMacro, currentRecording, savedNameMap } from "./macros";
import { voidAction } from "./asyncaction";
import { BUILT_IN, runAction } from "./actionsurface";
import * as boxlayers from "./boxlayers";
import { chromeWiring, contentsDepthRow, docTextNow, keyCode, lazyMenu } from "./ribbon";
import { btnKey, menuTree, placed, type MenuExtra, type PlacedAction } from "./placement";

/** Every placed action, read off the running application. */
export function currentPlaced(): PlacedAction[] {
  return placed(
    {
      builtIns: BUILT_IN.map((a) => a.id),
      commands: runtime.commandsReg,
      macros: savedMacros().map((m) => ({ id: macros.actionIdOf(m), name: m.name })),
      styles: runtime.view
        ? styles.findCustomStyles(docTextNow()).map((s) => ({ id: styles.styleActionId(s.name), name: s.name }))
        : [],
    },
    boxlayers.placesFor(runtime.view),
  );
}

/** The extras a menu draws that need something only the header has. */
export interface MenuExtraRenderers {
  pages: () => (Node | string)[];
  templates: () => (Node | string)[];
}

/** What the caret is standing in, read once per menu open. */
export interface Here {
  doc: string;
  pos: number;
  /** The structure the caret is near, for the structural actions' reasons. */
  structPos: number;
  kb: Record<string, string>;
}

export function here(): Here {
  const doc = docTextNow();
  const pos = runtime.view?.state.selection.main.from ?? 0;
  const caret = runtime.view?.state.selection.main.head ?? 0;
  return { doc, pos, structPos: structure.structureNear(doc, caret)?.pos ?? caret, kb: keybindings() };
}

/**
 * Why this row cannot act here, or `null`.
 *
 * One function for every rule the old menus spelled one at a time: the
 * structural actions ask `structure.whyNot`, a command (or the door to one)
 * asks the grid, a note on a note needs a note, the contents exists once, and
 * an export route says when it cannot honour a page range.
 */
function whyNot(a: PlacedAction, h: Here): string | null {
  const act = structure.actionById(a.id);
  if (act) return structure.whyNot(act, h.doc, h.structPos);
  if (a.id === "tieredNote" && !notes.canTierNoteAt(h.doc, h.pos)) return "whyNoteOnNoteNeedsANote";
  if (a.id === "toc" && !heads.canAddContents(h.doc)) return "why.contentsAlready";
  if (a.command) {
    // Whether a command may be written here is the engine's `insertedit plan`
    // (#444) — the same answer a refusal comes back as when the writer tries
    // it. Shelf read: the menus are drawn synchronously.
    const answer = remembered<InsertEditAnswer>(
      planKey(a.command.he, h.pos),
      h.doc,
      () => insertEdit(h.doc, "plan", { pos: h.pos, snippet: "#" + a.command!.he, whenSilent: dirLang() }),
    );
    const refused = answer?.result;
    if (refused && refused.kind === "refuse") return refused.reason;
  }
  if ((EXPORTS as readonly string[]).includes(a.id) && exports.pagesSpec().spans) return pagerange.whyNoRange(a.id);
  return null;
}

/** A shell action's label, with the two that read differently by circumstance. */
export function shellLabel(a: PlacedAction): string {
  if (a.id === "saveAs") return saveAsLabel(files.supportsRealFiles());
  if (a.id === "macroRecord" && currentRecording()) return t("macroStop");
  // A command placement has no `sc.` name: its id is `cmd:<Hebrew name>` and the
  // dictionary keys the short label by the command's own name (`btn.<hebrew>`).
  // Falling through to `actionName` asked for `sc.cmd:…`, which is not a key in
  // either shelf, so `t` handed the key back and the customize drawer listed
  // commands as `sc.cmd:גופן_שונה`. The ribbon's own faces already answer this
  // way (`faceLabel` in `shelltabs.ts`).
  if (a.kind === "command" && a.command) {
    const key = btnKey(a);
    if (hasKey(key)) return t(key);
    return getLang() === "he" ? a.command.he.replace(/_/g, " ") : a.command.en.replace(/_/g, " ");
  }
  return actionName(a.id, savedNameMap());
}

/** The batch a menu is waiting on, and the switch that says the engine cannot answer one. */
let prefetch: AbortController | null = null;
let batchUnsupported = false;

/** Stop the menu's prefetch: a click is a question that must not queue behind one. */
function abortMenuPrefetch(): void {
  if (!prefetch) return;
  prefetch.abort();
  prefetch = null;
}

/** The shelf key one command row reads. */
export function planKey(command: string, pos: number): string {
  return `insertedit:legal:${command}:${pos}:${dirLang()}`;
}

/**
 * Ask the engine about every command row of a menu in one request.
 *
 * Each row asks whether the caret can take that command (`insertedit plan`), to
 * grey the row with the reason when it cannot. Asked from each row that was one
 * request per command — 53 of them for the Insert menu — and the engine answered
 * them one after another, so the command the writer actually clicked queued
 * behind the whole list. One `plan-many` carries them all and is one scan of the
 * document; an engine that does not know the operation is caught by its own
 * refusal and the rows fall back to asking for themselves.
 */
export function prefetchMenuPlans(h: Here, items: readonly PlacedAction[]): void {
  if (batchUnsupported) return;
  const commands = [...new Set(items.filter((a) => a.command).map((a) => a.command!.he))];
  const missing = commands.filter((he) => shelfState(planKey(he, h.pos), h.doc) === "miss");
  if (!missing.length) return;
  abortMenuPrefetch();
  const ctrl = new AbortController();
  prefetch = ctrl;
  for (const he of missing) rememberPending(planKey(he, h.pos), h.doc);
  const askOne = (he: string) =>
    remembered<InsertEditAnswer>(planKey(he, h.pos), h.doc, () =>
      insertEdit(h.doc, "plan", { pos: h.pos, snippet: "#" + he, whenSilent: dirLang() }),
    );
  void insertEdit(
    h.doc,
    "plan-many",
    { pos: h.pos, whenSilent: dirLang(), snippets: missing.map((he) => "#" + he) },
    { signal: ctrl.signal },
  ).then(
    (raw) => {
      if (prefetch === ctrl) prefetch = null;
      const answer = raw;
      if (!Array.isArray(answer?.results)) {
        // An older engine: `insertedit` knows no `plan-many` and answered its
        // refusal. Drop the pending slots and ask the rows one at a time as
        // before, so the menu still greys what the caret cannot take.
        batchUnsupported = true;
        for (const he of missing) {
          forget(planKey(he, h.pos));
          void askOne(he);
        }
        return;
      }
      missing.forEach((he, i) => {
        const one = answer.results?.[i];
        if (one) rememberAnswer(planKey(he, h.pos), h.doc, one);
        else forget(planKey(he, h.pos));
      });
    },
    () => {
      if (prefetch === ctrl) prefetch = null;
      for (const he of missing) forget(planKey(he, h.pos));
    },
  );
}

/** Run a placed action, the one way every surface does: a command inserts, a structure action goes through the chrome, anything else is `runAction`. */
export function runPlaced(a: PlacedAction): void {
  abortMenuPrefetch();
  closeMenus();
  foldShellMenubar();
  if (a.kind === "command") {
    void insertSnippet(a.command!.insert);
    return;
  }
  const act = structure.actionById(a.id);
  if (act) {
    chromeWiring().runStructureAction(act, true);
    return;
  }
  runAction(a.id);
}

/** One row: a placed action. The tabs' `⋯` and `⚙` lists are these rows too. */
export function row(a: PlacedAction, h: Here): HTMLElement {
  const why = whyNot(a, h);
  const attrs: Record<string, string | null> = {
    class: "menu-item" + (a.command ? " menu-cmd" : "") + (why ? " disabled" : ""),
    "data-action": a.id,
    disabled: why ? "true" : null,
    title: why ? t(why) : "",
  };
  // The export rows keep the attribute the acceptance run has always clicked.
  if ((EXPORTS as readonly string[]).includes(a.id)) attrs["data-export"] = a.id;
  const gear = a.gear ? "⚙ " : "";
  let body: (Node | string)[];
  if (a.kind === "command") {
    const c = a.command!;
    body = [
      el("b", {}, [gear + (getLang() === "he" ? c.desc_he : c.desc_en)]),
      // The name the writer will find in their own source, in the document's
      // language rather than the menu's.
      el("code", {}, ["#" + (docLang() === "he" ? c.he : c.en)]),
    ];
  } else {
    body = [...(a.place.icon ? [icon(a.place.icon, 16)] : []), el("b", {}, [gear + shellLabel(a)]), keyCode(a.id, h.kb, "menu-key")];
    if (a.kind === "macro") {
      const m = savedMacros().find((x) => macros.actionIdOf(x) === a.id);
      if (m) body.push(el("span", { class: "menu-desc" }, [macros.describe(m, (id) => actionName(id, savedNameMap()))]));
    } else if (hasKey(a.id + "Lede")) {
      body.push(el("span", { class: "menu-desc" }, [t(a.id + "Lede")]));
    }
  }
  if (why) body.push(el("span", { class: "menu-why" }, [t(why)]));
  const btn = el("button", { ...attrs, onClick: () => runPlaced(a) }, body);
  return a.kind === "macro" ? macroRow(a, btn) : btn;
}

/** A saved macro: play it, play it n times, or delete it. */
function macroRow(a: PlacedAction, btn: HTMLElement): HTMLElement {
  const m = savedMacros().find((x) => macros.actionIdOf(x) === a.id)!;
  btn.classList.add("menu-item-main");
  return el("div", { class: "menu-item-row" }, [
    btn,
    // Repeat, which is the reason a macro exists: the writer did the thing
    // once and has eleven more to go.
    el("button", {
      class: "menu-del",
      title: t("macroRepeat"),
      "aria-label": t("macroRepeat"),
      onClick: async (e: Event) => {
        e.stopPropagation();
        const n = parseInt((await askText(t("macroRepeatPrompt"), "10")) ?? "", 10);
        if (Number.isFinite(n) && n > 0) {
          closeMenus();
          playMacro(m, Math.min(n, 500));
        }
      },
    }, ["×n"]),
    el("button", {
      class: "menu-del",
      title: t("delete"),
      "aria-label": t("delete"),
      onClick: (e: Event) => {
        e.stopPropagation();
        deleteMacro(m.id);
      },
    }, ["×"]),
  ]);
}

/** A document row, open or in the library. */
function docRow(id: string, title: string, desc: string, mark: string, active: boolean, last: HTMLElement): HTMLElement {
  return el("div", { class: "menu-item-row" }, [
    el(
      "button",
      {
        class: "menu-item menu-item-main" + (active ? " active" : ""),
        // Which document this row switches to. The title is not an identity:
        // two documents may share one, and it is translated besides.
        "data-doc": id,
        onClick: () => {
          closeMenus();
          foldShellMenubar();
          voidAction("save_file", () => tabstrip.enterDoc(id));
        },
      },
      [el("b", {}, [mark + title]), el("span", { class: "menu-desc" }, [desc])],
    ),
    // `⧉` opens a second window and destroys nothing, `⌄` puts a document away
    // and destroys nothing, `×` destroys it. Three amounts of destruction, so
    // three glyphs — and a legend drawn with them (#128).
    glyphBtn(
      "⧉",
      t("openInNewTab"),
      (e: Event) => {
        e.stopPropagation();
        closeMenus();
        foldShellMenubar();
        voidAction("save_file", () => tabstrip.openInNewTab(id));
      },
      "menu-newtab",
    ),
    last,
  ]);
}

/** The rows that are not actions. */
export function extraRows(x: MenuExtra, r: MenuExtraRenderers): (Node | string)[] {
  switch (x) {
    case "pages":
      return r.pages();
    case "templates":
      return r.templates();
    case "contentsDepth":
      return [contentsDepthRow()];
    case "macroNone":
      return savedMacros().length ? [] : [el("div", { class: "menu-desc", style: "padding: 6px 9px" }, [t("macroNone")])];
    case "docsLegend":
      return [el("div", { class: "menu-legend", "data-glyph-legend": "docs" }, [t("rowGlyphLegend")])];
    case "openDocs": {
      // The open set, most recently focused first — the switcher's order. Two
      // lists because they are two facts: what this session holds, and what
      // exists.
      const open = opendocs.openDocs();
      if (open.length <= 1) return [];
      const out: (Node | string)[] = [
        el("div", { class: "menu-sep" }),
        el("div", { class: "menu-cat" }, [`${t("openDocs")} · ${hintFor("switcher")}`]),
      ];
      for (const entry of open) {
        const meta = docs.library().find((e) => e.id === entry.id);
        if (!meta) continue;
        const isHere = entry.id === opendocs.focusedId();
        out.push(
          docRow(
            entry.id,
            meta.title,
            meta.fileName ?? "",
            isHere ? "● " : "",
            isHere,
            glyphBtn(
              "⌄",
              t("closeDoc"),
              (e: Event) => {
                e.stopPropagation();
                closeMenus();
                foldShellMenubar();
                voidAction("save_file", () => closeOpenDoc(entry.id));
              },
              "menu-close",
            ),
          ),
        );
      }
      return out;
    }
    case "library": {
      const out: (Node | string)[] = [el("div", { class: "menu-sep" }), el("div", { class: "menu-cat" }, [t("library")])];
      for (const entry of docs.library()) {
        const isHere = entry.id === opendocs.focusedId();
        out.push(
          docRow(
            entry.id,
            entry.title,
            [entry.fileName, new Date(entry.updated).toLocaleString()].filter(Boolean).join(" · "),
            isHere ? "● " : opendocs.isOpen(entry.id) ? "◦ " : "",
            isHere,
            el("button", {
              class: "menu-del",
              title: t("delete"),
              "aria-label": t("delete"),
              onClick: (e: Event) => {
                e.stopPropagation();
                voidAction("save_file", () => removeDoc(entry.id));
              },
            }, ["×"]),
          ),
        );
      }
      return out;
    }
  }
}

/** One menu's rows, built on open. */
function menuItems(menu: string, r: MenuExtraRenderers): (Node | string)[] {
  const h = here();
  const node = menuTree(currentPlaced()).find((m) => m.menu === menu)!;
  prefetchMenuPlans(
    h,
    node.groups.flatMap((g) => g.items),
  );
  const out: (Node | string)[] = [];
  node.groups.forEach((g, i) => {
    if (i) out.push(el("div", { class: "menu-sep" }));
    out.push(el("div", { class: "menu-cat", "data-group": g.group }, [t("grp." + g.group)]));
    for (const x of g.before) out.push(...extraRows(x, r));
    for (const a of g.items) out.push(row(a, h));
    for (const x of g.after) out.push(...extraRows(x, r));
  });
  return out;
}

/** The menu bar: every menu, in `MENUS` order. */
export function buildMenus(r: MenuExtraRenderers): HTMLElement[] {
  return menuTree([]).map(({ menu }) => lazyMenu(menu, t("menu." + menu), () => menuItems(menu, r)));
}
