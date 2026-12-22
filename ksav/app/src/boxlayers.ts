// Commands, keys and the ribbon, resolved through the focused box (FRONTENDS §1,
// Q8; step 8).
//
// `views.ts` owns the layers and how they stack — global < mode < scope < box —
// and knows nothing about panes or editors. This module is the other half: it
// says which box an editor *is*, asks the registry what that box's layers make
// of a command or a key, and tells the chrome. Every way a command runs goes
// through `actionsurface.runAction`, which asks `commandFor` first, so a remap
// or a hide holds for the key, the ribbon, the palette and a macro alike — one
// question, asked in one place.
//
// Kept out of `actionsurface.ts` because the chrome (the palette, the marks on
// the ribbon) needs it too, and `actionsurface` imports half the application.

import type { EditorView, KeyBinding } from "@codemirror/view";
import { isStructureAction } from "./actions";
import * as panes from "./panes";
import * as panestate from "./panestate";
import * as runtime from "./runtime";
import * as views from "./views";

/** The view a box with no pane behind it is taken to be: the whole file, raw. */
const UNBOXED: views.View = { scope: { part: "file" }, mode: "source" };

/** Which box an editor is, and what it shows. */
export function contextOf(v: EditorView | null | undefined): views.LayerContext {
  if (v) {
    for (const [id, pv] of panestate.paneViewEntries()) {
      if (pv !== v) continue;
      const leaf = panes.find(panestate.paneTree, id);
      if (leaf) return { box: id, view: leaf.view };
    }
  }
  return { box: null, view: UNBOXED };
}

// The one-way hook `keyhint` reads (it cannot import this module).
runtime.setLayerContext(contextOf);

/** What runs when `id` is asked for in this editor's box, or null if its layers hide it. */
export function commandFor(id: string, v: EditorView | null | undefined): string | null {
  return views.commandIn(views.resolveLayers(contextOf(v)), id);
}

/**
 * `command → key` as this box's layers resolve it.
 *
 * `preferred` is the writer's configured table: a key it names is used when the
 * resolution still binds that key to the action, and otherwise the first key a
 * layer binds to a live action is its hint.
 */
export function keybindingsIn(v: EditorView | null | undefined, preferred: Record<string, string> = {}): Record<string, string> {
  return views.keysByCommand(views.resolveLayers(contextOf(v)), preferred);
}

/** The ribbon placements this box's layers resolve to. */
export function placesFor(v: EditorView | null | undefined): views.Resolved["places"] {
  return views.resolveLayers(contextOf(v)).places;
}

/**
 * The keys the layers bind, for the shortcut keymap, above the shipped ones.
 *
 * Built once over every key any layer names, and resolved at the press: which
 * box the key lands in is a fact about the moment, not about when the keymap
 * was built. A key the box's layers do not name falls through to the shipped
 * binding; one they unbind is swallowed, which is what unbinding means.
 */
export function layerKeys(run: (id: string, v: EditorView) => boolean): KeyBinding[] {
  const named = new Set(views.layers().flatMap((l) => Object.keys(l.keys ?? {})));
  return [...named].map((key) => ({
    key,
    run: (v: EditorView) => {
      const r = views.resolveLayers(contextOf(v));
      if (!r.keys.has(key)) return false;
      const val = r.keys.get(key);
      if (val === null || val === undefined) return true;
      const ids = typeof val === "string" ? [val] : val;
      for (const id of ids) {
        if (run(id, v)) return true;
      }
      // Structural keys are context fallbacks: when none of them applies,
      // returning false lets the ordinary key through (Enter in prose). Any
      // other binding is the layer's final answer on that chord.
      return ids.some((id) => !isStructureAction(id));
    },
  }));
}

/** The commands the focused box's layers hide, which only a layer naming them can. */
export function hiddenIn(v: EditorView | null | undefined): string[] {
  const r = views.resolveLayers(contextOf(v));
  const named = new Set(views.layers().flatMap((l) => Object.keys(l.commands ?? {})));
  return [...named].filter((id) => views.commandIn(r, id) === null).sort();
}

/**
 * Take the commands the focused box's layers hide off every surface.
 *
 * `data-action` is the one vocabulary every surface already carries — the
 * ribbon, the shell menu, the tab panels — so one rule per hidden command
 * covers them all. A stylesheet rather than a mark on each control, because
 * the ribbon redraws its panel on every tab it opens and a mark would go with
 * the old one; the sheet outlives the redraw and changes with the focus.
 */
export function showFor(v: EditorView | null | undefined, doc: Document = document): void {
  const css = hiddenIn(v)
    .map((id) => `[data-action=${JSON.stringify(id)}]{display:none!important}`)
    .join("\n");
  let sheet = doc.getElementById("layer-hidden");
  if (!sheet) {
    sheet = doc.createElement("style");
    sheet.id = "layer-hidden";
    doc.head.append(sheet);
  }
  if (sheet.textContent !== css) sheet.textContent = css;
}
