// Settings ▸ Printing engine: the compatibility report — what each engine
// prints of the open document as written (BACKENDS.md §2).
//
// Owns: the panel under the engine picker that asks the engine's `report`
// service for the open document and lists, engine by engine, what it refuses
// or approximates; and the one line saying which engines print the document
// whole.
//
// Defers: the table itself to the engine's `model::capability` (the report is
// evaluated there, never here); the request to `runtime.backend.report`.
//
// It runs nothing: no engine is started and nothing is laid out, so a browser
// tab answers it as the app does. A document that has not been read yet simply
// has nothing to show until the first answer arrives.

import type { BuildGap, CompatAnswer, Engine } from "./api";
import { el } from "./dom";
import { t, tf } from "./i18n";
import * as runtime from "./runtime";
import { docConfig } from "./settings";

/** The engines in the order the picker offers them. */
const ENGINES: Engine[] = ["typst", "latex", "context"];

/** The engine's name as a writer knows it — the same names the picker uses. */
const ENGINE_NAMES: Record<Engine, string> = {
  typst: "Typst",
  latex: "LuaLaTeX",
  context: "ConTeXt",
};

/** The panel's one element, so the drawer can put it under the note. */
let panel: HTMLElement | null = null;

/** The panel, filled when the engine's answer arrives. */
export function compatPanel(): HTMLElement {
  panel = el("div", { class: "compat-panel", id: "compat-panel" });
  void refreshCompat();
  return panel;
}

/** Ask the engine for the report of the open document and draw it. */
async function refreshCompat(): Promise<void> {
  const into = panel;
  if (!into) return;
  const backend = runtime.backend;
  if (!backend) return;
  let answer: CompatAnswer;
  try {
    answer = await backend.report(runtime.docText(), docConfig());
  } catch {
    // silent: a report is a reading aid, and a failed reading leaves the
    // picker as it was rather than putting an error where the table goes.
    return;
  }
  if (!into.isConnected) return;
  into.replaceChildren(...render(answer));
}

/**
 * The report's lines for one answer. Exported for the tests.
 *
 * The portability line first — which engines refuse nothing — then one row per
 * engine: the engine's name and either "prints this document as written" or
 * its gaps, each with its line, whether it is refused or approximated, what it
 * is, and the reason in a sentence.
 */
export function render(a: CompatAnswer): HTMLElement[] {
  const out: HTMLElement[] = [];
  const names = a.portable.map((e) => ENGINE_NAMES[e]);
  out.push(
    el("div", { class: "compat-portable" }, [
      names.length ? tf("compatPortable", names.join(", ")) : t("compatPortableNone"),
    ]),
  );
  for (const engine of ENGINES) {
    const gaps = a.engines[engine] ?? [];
    const name = ENGINE_NAMES[engine];
    out.push(
      el("div", { class: "compat-engine", "data-engine": engine }, [
        el("div", { class: "compat-engine-name" }, [name]),
        gaps.length ? gapList(gaps) : el("div", { class: "set-note compat-clean" }, [tf("compatClean", name)]),
      ]),
    );
  }
  return out;
}

function gapList(gaps: BuildGap[]): HTMLElement {
  return el(
    "ul",
    { class: "compat-gaps" },
    gaps.map((g) =>
      el(
        "li",
        { class: `compat-gap compat-gap-${g.kind}`, "data-line": String(g.line) },
        [
          tf(
            "compatGap",
            String(g.line),
            t(g.kind === "refused" ? "compatRefused" : "compatApproximate"),
            g.feature,
            g.why,
          ),
        ],
      ),
    ),
  );
}
