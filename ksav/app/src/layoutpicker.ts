// The layout picker: the document's own window, the one its text gives, and
// the writer's named layouts beside them (FRONTENDS §3).
// Owns: `openLayouts` and its rows, keeping the window under a name, the swap
// rows and the page view.
// Defers: what a layout *is* — derived, kept or named — to `layouts`; the tree
// and the current box to `panestate`; the swap and the second tab to `panedrag`
// and `tabstrip`; storage to `settings`.

import * as panestate from "./panestate";
import * as panedrag from "./panedrag";
import * as tabstrip from "./tabstrip";
import * as panes from "./panes";
import * as layouts from "./layouts";
import * as opendocs from "./opendocs";
import * as runtime from "./runtime";
import { settings, saveSettings } from "./settings";
import { t, tf } from "./i18n";
import { voidAction } from "./asyncaction";
import { el, glyphBtn } from "./dom";
import { openPanel, closePanel } from "./panels";
import { hintFor } from "./keyhint";
import { rerenderChrome, setStatus } from "./runtime";
import { docTextOf } from "./spans";

/** The text of the document on screen, as typed rather than as last stored. */
function textHere(): string {
  const doc = runtime.currentDoc;
  // The live editor holds the text as typed. The open-set copy is only stashed
  // when the window switches away from a document, so it goes stale while a
  // document stays on screen — and a derived layout read from it was derived
  // from the text before the last note was typed. Fall back to the held state
  // or the stored body only when no editor has the document at all (#385).
  if (runtime.view) return runtime.docText();
  return docTextOf(opendocs.opened(doc.id)?.state?.doc ?? doc.body);
}

/** Show this window instead, out of the page view. */
function show(tree: panes.PaneNode) {
  closePanel("arrangement");
  settings.pageView = false;
  applyPageView();
  panestate.setTree(tree);
  rerenderChrome();
}

/** Keep the window as it stands now, under a name. */
export async function saveLayoutHere() {
  const name = (await panestate.paneWiring().askText(t("layoutName"), ""))?.trim();
  if (!name) return;
  const list = layouts.namedLayouts(settings.namedLayouts);
  // A name used twice replaces, rather than making two rows a writer cannot
  // tell apart. Saving over one is what somebody typing the same name means.
  const kept = layouts.named(name, panestate.paneTree, textHere(), runtime.currentDoc.id);
  const at = list.findIndex((a) => a.name === name);
  if (at >= 0) list[at] = { ...kept, id: list[at].id };
  else list.push(kept);
  settings.namedLayouts = list;
  saveSettings();
  setStatus(tf("layoutSaved", name), "ok");
}

/** The writer's named layouts, as rows in the picker. */
function namedRows(): Node[] {
  const mine = layouts.namedLayouts(settings.namedLayouts);
  if (!mine.length) return [];
  return [
    el("div", { class: "menu-cat" }, [t("myLayouts")]),
    ...mine.map((a) => {
      const on = showing(layouts.applied(a, textHere(), runtime.currentDoc.id));
      return el("div", { class: "pal-row" }, [
        el("button", {
          class: "pal-item" + (on ? " active" : ""),
          "data-named-layout": a.name,
          onClick: () => show(layouts.applied(a, textHere(), runtime.currentDoc.id)),
        }, [el("b", {}, [(on ? "● " : "") + a.name])]),
        glyphBtn(
          "×",
          t("forgetLayout"),
          () => {
            settings.namedLayouts = mine.filter((x) => x.id !== a.id);
            saveSettings();
            openLayouts();
          },
          "pal-x",
        ),
      ]);
    }),
    el("div", { class: "menu-sep" }),
  ];
}

/** Whether that window is the one on screen, so its row can say so (#352). */
function showing(tree: panes.PaneNode): boolean {
  return layouts.shape(tree) === layouts.shape(panestate.paneTree);
}

/**
 * The windows a writer can choose, as a list.
 *
 * A **picker**: every option on screen at once, so choosing costs one press
 * and choosing wrong costs one more. What it no longer has is a row of shapes
 * this application ships — a window is the document's (the one it was saved
 * with, or the one its notes give it) or the writer's own, by name.
 *
 * The page view sits in the same list, because from a writer's side it is the
 * same kind of choice: what the window looks like. Underneath it is a source
 * box dressed as a sheet of paper.
 */
export function openLayouts() {
  const list = document.getElementById("arrangement-list")!;
  // `data-layout` names the row without localising it, so a harness — or a
  // writer reading the DOM in a bug report — can find it.
  const row = (key: string, tree: () => panes.PaneNode) => {
    const on = showing(tree());
    return el("button", { class: "pal-item" + (on ? " active" : ""), "data-layout": key, onClick: () => show(tree()) }, [
      el("b", {}, [(on ? "● " : "") + t("layout." + key)]),
      el("span", { class: "menu-desc" }, [t("layoutDesc." + key)]),
    ]);
  };
  list.replaceChildren(
    el("div", { class: "menu-cat" }, [t("arrangement")]),
    row("document", () => layouts.layoutOf({ ...runtime.currentDoc, body: textHere() })),
    row("derived", () => layouts.layoutFor(textHere())),
    el("div", { class: "menu-sep" }),
    ...namedRows(),
    // Keeping the window as it stands, beside the list it will appear in.
    el(
      "button",
      {
        class: "pal-item",
        "data-save-layout": "",
        onClick: () => {
          closePanel("arrangement");
          voidAction("general", saveLayoutHere);
        },
      },
      [
        el("b", {}, [t("saveLayout")]),
        el("span", { class: "menu-desc" }, [t("saveLayoutDesc")]),
      ],
    ),
    el("div", { class: "menu-sep" }),
    // Swapping, where the layouts are — because "which box is on which side"
    // is the same question as "what does the window look like". The rows are
    // the four commands themselves, each printing its own key. Only with
    // something to swap.
    ...(panes.leaves(panestate.paneTree).length > 1 ? swapRows() : []),
    // **The route to a second tab that is not inside the tab strip**, which
    // hides itself at one tab: the strip must never be the only route in.
    el(
      "button",
      {
        class: "pal-item",
        onClick: () => {
          closePanel("arrangement");
          tabstrip.newTab();
        },
      },
      [el("b", {}, [t("newTab")]), el("span", { class: "menu-desc" }, [t("newTabDesc")])],
    ),
    el("div", { class: "menu-sep" }),
    el(
      "button",
      {
        class: "pal-item" + (settings.pageView ? " active" : ""),
        "data-layout": "page",
        onClick: () => {
          closePanel("arrangement");
          settings.pageView = true;
          applyPageView();
          panestate.setTree(panes.leaf("source"));
          rerenderChrome();
        },
      },
      [
        el("b", {}, [(settings.pageView ? "● " : "") + t("arr.page")]),
        el("span", { class: "menu-desc" }, [t("arrDesc.page")]),
      ],
    ),
  );
  openPanel("arrangement");
}

/**
 * The four swap commands, as rows in the arrangement panel.
 *
 * A row is greyed when there is no pane on that side, and it is greyed rather
 * than dropped: a list whose length changes as the caret moves between panes is
 * a list nobody can learn. Which side is which is read through `paneLayout`, so
 * in Hebrew "left" is the pane on the left of the screen.
 */
function swapRows(): Node[] {
  const here = panestate.currentPane();
  const layout = panestate.paneLayout();
  const SIDES: [panes.Side, string][] = [
    ["left", "side.left"],
    ["right", "side.right"],
    ["up", "side.top"],
    ["down", "side.bottom"],
  ];
  return [
    el("div", { class: "menu-cat" }, [t("swapPanes")]),
    el("div", { class: "menu-desc" }, [t("swapPanesDesc")]),
    ...SIDES.map(([side, label]) => {
      const there = here ? panes.neighbor(panestate.paneTree, here, side, layout) : undefined;
      return el(
        "button",
        {
          class: "pal-item",
          disabled: there ? undefined : "",
          "data-swap": side,
          onClick: () => {
            closePanel("arrangement");
            panedrag.swapPaneToward(side);
          },
        },
        [
          el("b", {}, [t(label)]),
          el("span", { class: "menu-desc" }, [hintFor(`pane.swap${side[0].toUpperCase()}${side.slice(1)}`)]),
        ],
      );
    }),
    el("div", { class: "menu-sep" }),
  ];
}

/** Dress the source pane as a sheet of paper, or stop. */
export function applyPageView() {
  const app = document.getElementById("app")!;
  if (settings.pageView) app.dataset.page = "1";
  else delete app.dataset.page;
  saveSettings();
}
