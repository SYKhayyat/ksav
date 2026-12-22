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
import * as runtime from "./runtime";
import { docConfig } from "./settings";
import { isPanelOpen, openPanel } from "./panels";
import { showTexPanel } from "./texpanel";

export type JobPhase = "building" | "done" | "failed" | "cancelled";

export interface JobState {
  engine: Engine;
  phase: JobPhase;
  /** Constructs the engine refuses, from the last answer. */
  refused: number;
  /** Constructs it prints differently. */
  approximate: number;
  /** The engine was not found, or its installation lacks packages: the chip
   *  says so and opens Settings ▸ Printing engine, where the fix is. */
  needsTex: boolean;
}

/** Each document's latest build: another document's is never this chip's. */
const jobs = new Map<string | null, { run: number; state: JobState }>();
let runs = 0;

function thisDoc(): string | null {
  return runtime.currentDoc?.id ?? null;
}

/** The open document's last build, or null before its first. */
export function jobState(): JobState | null {
  return jobs.get(thisDoc())?.state ?? null;
}

/**
 * A build of the open document was asked of `engine`. The returned function
 * takes its answer (`null`: the request failed). A later build cancels an
 * earlier one, whose answer then arrives late and is dropped.
 */
export function jobStarted(engine: Engine): (res: BuildResult | null) => void {
  const doc = thisDoc();
  const run = ++runs;
  const before = jobs.get(doc)?.state;
  jobs.set(doc, {
    run,
    state: {
      engine,
      phase: "building",
      refused: before?.refused ?? 0,
      approximate: before?.approximate ?? 0,
      needsTex: false,
    },
  });
  redraw();
  return (res) => {
    if (jobs.get(doc)?.run !== run) return;
    jobs.set(doc, {
      run,
      state: {
        engine,
        phase: !res ? "failed" : res.cancelled ? "cancelled" : res.ok ? "done" : "failed",
        refused: res?.report.filter((g) => g.kind === "refused").length ?? 0,
        approximate: res?.report.filter((g) => g.kind === "approximate").length ?? 0,
        needsTex: !!res && (!!res.install || !!res.missing?.length),
      },
    });
    redraw();
  };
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
  if (s.needsTex) return `${name} · ${t("jobNeedsTex")}`;
  if (s.phase === "failed") return `${name} · ${t("jobFailed")}`;
  const gaps = s.refused + s.approximate;
  return gaps ? `${name} · ${tf("jobGaps", gaps)}` : name;
}

/** The chip a box's mode line carries: it keeps itself current. */
export function engineChip(): HTMLElement {
  const engine = docConfig().engine ?? "typst";
  const state = jobState();
  const mine = state?.engine === engine ? state : null;
  const chip = el("span", { class: `ml-engine ml-job-${mine?.phase ?? "none"}` }, [jobLabel(engine, state)]);
  if (mine?.needsTex) {
    chip.classList.add("ml-job-needs-tex");
    chip.setAttribute("role", "button");
    chip.title = t("jobNeedsTexHint");
    chip.addEventListener("click", openTexSettings);
  }
  return chip;
}

/** Settings ▸ Printing engine, where the TeX panel says what to do. */
function openTexSettings(): void {
  if (!isPanelOpen("settings-drawer")) openPanel("settings-drawer");
  requestAnimationFrame(showTexPanel);
}

function redraw(): void {
  if (typeof document === "undefined") return;
  for (const old of document.querySelectorAll<HTMLElement>(".ml-engine")) old.replaceWith(engineChip());
}
