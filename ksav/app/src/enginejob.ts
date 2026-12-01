// The document's engine and what its last build is doing.
//
// Owns: one small state — which engine, building or not, how it ended, how many
// gaps it reported — and the boxes' engine chip that shows it. Every `/build`
// goes through `compile.buildForExport`, which reports here; the chip in the
// mode line of a box that shows the engine's work (the preview, the emitted
// source) redraws itself from this alone, so a build does not redraw the
// window's heads.

import type { BuildResult, Engine } from "./api";
import { el } from "./dom";
import { t, tf } from "./i18n";
import { docConfig } from "./settings";

export type JobPhase = "building" | "done" | "failed" | "cancelled";

export interface JobState {
  engine: Engine;
  phase: JobPhase;
  /** Constructs the engine refuses, from the last answer. */
  refused: number;
  /** Constructs it prints differently. */
  approximate: number;
}

let state: JobState | null = null;

/** The last build's state, or null before the first. */
export function jobState(): JobState | null {
  return state;
}

/** A build was asked of `engine`. */
export function jobStarted(engine: Engine): void {
  state = { engine, phase: "building", refused: state?.refused ?? 0, approximate: state?.approximate ?? 0 };
  redraw();
}

/** The build answered (or the request failed: `null`). */
export function jobEnded(engine: Engine, res: BuildResult | null): void {
  state = {
    engine,
    phase: !res ? "failed" : res.cancelled ? "cancelled" : res.ok ? "done" : "failed",
    refused: res?.report.filter((g) => g.kind === "refused").length ?? 0,
    approximate: res?.report.filter((g) => g.kind === "approximate").length ?? 0,
  };
  redraw();
}

/** The engine's name as a writer knows it. */
function engineName(engine: Engine): string {
  return { typst: "Typst", latex: "LuaLaTeX", context: "ConTeXt" }[engine];
}

/** What the chip says, for a state: the engine, then the job when there is one to say. */
export function jobLabel(engine: Engine, s: JobState | null): string {
  const name = engineName(engine);
  if (!s || s.engine !== engine) return name;
  if (s.phase === "building") return `${name} · ${t("jobBuilding")}`;
  if (s.phase === "cancelled") return `${name} · ${t("jobCancelled")}`;
  if (s.phase === "failed") return `${name} · ${t("jobFailed")}`;
  const gaps = s.refused + s.approximate;
  return gaps ? `${name} · ${tf("jobGaps", gaps)}` : name;
}

/** The chip a box's mode line carries: it keeps itself current. */
export function engineChip(): HTMLElement {
  const engine = docConfig().engine ?? "typst";
  return el("span", { class: `ml-engine ml-job-${state?.engine === engine ? state.phase : "none"}` }, [jobLabel(engine, state)]);
}

function redraw(): void {
  if (typeof document === "undefined") return;
  for (const old of document.querySelectorAll<HTMLElement>(".ml-engine")) old.replaceWith(engineChip());
}
