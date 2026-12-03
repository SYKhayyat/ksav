// The `emitted` view: what the document's engine is handed.
//
// The same files a source export writes (`/build` with `format: "source"`):
// `document.tex`, `ksav.sty` and the font map for LaTeX, the Typst source for
// Typst. Read-only, of the whole body, and above it what the engine cannot
// print as written (the capability report), each with the line it came from.
//
// The emitted text has no map back to the document's lines yet (#271), so the report
// is a list over the text rather than a gutter beside it.

import type { BuildGap, BuildResult } from "./api";
import { buildForExport } from "./compile";
import { el } from "./dom";
import { t, tf } from "./i18n";

/** The file the reader last picked, kept across redraws and rebuilt panes. */
let chosen: string | null = null;
/** Bumped by every fill, so an answer a newer fill overtook is dropped. */
let generation = 0;

function hosts(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(".emitted-host")];
}

/**
 * Ask the engine for its source and draw it into every emitted pane.
 *
 * Nothing is asked when no such pane is open, so the build costs nothing to a
 * writer who never opens one.
 */
export async function fillEmittedPanes(): Promise<void> {
  if (hosts().length === 0) return;
  const mine = ++generation;
  const res = await buildForExport("source");
  if (mine !== generation) return;
  draw(res);
}

function draw(res: BuildResult | null): void {
  const pick = (name: string) => {
    chosen = name;
    draw(res);
  };
  for (const host of hosts()) host.replaceChildren(...emittedView(res, pick));
}

/** The text files of a build, in the order the engine wrote them. */
export function textFiles(res: BuildResult | null): { name: string; text: string }[] {
  return (res?.files ?? []).flatMap((f) => (f.text === undefined ? [] : [{ name: f.name, text: f.text }]));
}

/** The file to show: the one picked, while the build still has it, else the first. */
export function shownFile(files: { name: string }[], picked: string | null): string | null {
  if (picked !== null && files.some((f) => f.name === picked)) return picked;
  return files[0]?.name ?? null;
}

function gapRow(g: BuildGap): HTMLElement {
  return el("li", { class: `emitted-gap emitted-gap-${g.kind}` }, [
    el("span", { class: "emitted-gap-line" }, [tf("emittedLine", g.line)]),
    " ",
    el("b", {}, [g.detail ? `${g.feature}: ${g.detail}` : g.feature]),
    " — ",
    g.why,
  ]);
}

/** The pane's contents for one build answer. Exported for the tests. */
export function emittedView(res: BuildResult | null, pick: (name: string) => void): Node[] {
  if (!res) return [el("p", { class: "emitted-empty" }, [t("emittedUnavailable")])];
  const files = textFiles(res);
  const name = shownFile(files, chosen);
  const out: Node[] = [];
  if (files.length > 1) {
    out.push(
      el(
        "select",
        {
          class: "emitted-file",
          "aria-label": t("emittedFile"),
          onChange: (e: Event) => pick((e.target as HTMLSelectElement).value),
        },
        files.map((f) => el("option", { value: f.name, selected: f.name === name ? "" : null }, [f.name])),
      ),
    );
  }
  if (res.report.length > 0) {
    out.push(
      el("details", { class: "emitted-report", open: "" }, [
        el("summary", {}, [tf("emittedGaps", res.report.length)]),
        el("ul", {}, res.report.map(gapRow)),
      ]),
    );
  }
  for (const e of res.errors ?? []) out.push(el("p", { class: "emitted-error" }, [e]));
  const text = files.find((f) => f.name === name)?.text;
  out.push(
    text === undefined
      ? el("p", { class: "emitted-empty" }, [t("emittedNone")])
      : el("pre", { class: "emitted-text", dir: "ltr" }, [text]),
  );
  return out;
}
