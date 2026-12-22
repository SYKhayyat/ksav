// The emitted view: what the document's engine is handed.
//
// The same files a source export writes (`/build` with `format: "source"`):
// `document.tex`, `ksav.sty` and the font map for LaTeX, the Typst source for
// Typst. Read-only, of the whole body, and beside each line the engine's
// report of what it cannot print as written — in a gutter lined up through the
// emitter's line map (#271).

import type { BuildGap, BuildResult } from "./api";
import { bodyOnScreen, buildForExport } from "./compile";
import { el } from "./dom";
import { buildMap, emittedLineForOffset, setHostMap } from "./emittedmap";
import { t, tf } from "./i18n";
import { jumpToSourceOffset } from "./panescroll";

/** The file the reader last picked, kept across redraws and rebuilt panes. */
let chosen: string | null = null;
let generation = 0;

function hosts(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(".emitted-host")];
}
/** Bumped by every fill, so an answer a newer fill overtook is dropped. */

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
  for (const host of hosts()) {
    const paneId = host.id.replace(/^pane-host-/, "");
    host.replaceChildren(
      ...emittedView(res, pick, (line) => {
        const offset = res?.line_map?.[line];
        if (offset !== undefined) jumpToSourceOffset(offset, paneId);
      }),
    );
    setHostMap(host, buildMap(res?.line_map ?? [], bodyOnScreen().body));
  }
}

export function textFiles(res: BuildResult | null): { name: string; text: string }[] {
  return (res?.files ?? []).flatMap((f) => (f.text === undefined ? [] : [{ name: f.name, text: f.text }]));
}

export function shownFile(files: { name: string }[], picked: string | null): string | null {
  if (picked !== null && files.some((f) => f.name === picked)) return picked;
  return files[0]?.name ?? null;
}

export function textLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [""];
}

function gapMark(g: BuildGap): HTMLElement {
  const what = g.detail ? g.feature + ": " + g.detail : g.feature;
  const label = tf("emittedLine", g.line) + " — " + what + " — " + g.why;
  return el(
    "span",
    {
      class: "emitted-gap emitted-gap-" + g.kind,
      "data-kind": g.kind,
      role: "note",
      title: label,
      "aria-label": label,
    },
    ["!"],
  );
}

export function gapsByLine(report: BuildGap[], offsets: number[]): Map<number, BuildGap[]> {
  const out = new Map<number, BuildGap[]>();
  for (const g of report) {
    const line = offsets.length ? emittedLineForOffset(offsets, g.from) : 0;
    const at = out.get(line) ?? [];
    at.push(g);
    out.set(line, at);
  }
  return out;
}

function gapRow(g: BuildGap): HTMLElement {
  return el("li", { class: "emitted-gap emitted-gap-" + g.kind }, [
    el("span", { class: "emitted-gap-line" }, [tf("emittedLine", g.line)]),
    " ",
    el("b", {}, [g.detail ? g.feature + ": " + g.detail : g.feature]),
    " — ",
    g.why,
  ]);
}

export function emittedView(
  res: BuildResult | null,
  pick: (name: string) => void,
  goTo: (line: number) => void = () => {},
): Node[] {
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
  const text = files.find((f) => f.name === name)?.text;
  const offsets = res.line_map ?? [];
  const mapped = offsets.length > 0 && name === "document.tex";
  if (res.report.length > 0 && !mapped) {
    out.push(
      el("details", { class: "emitted-report", open: "" }, [
        el("summary", {}, [tf("emittedGaps", res.report.length)]),
        el("ul", {}, res.report.map(gapRow)),
      ]),
    );
  }
  for (const e of res.errors ?? []) out.push(el("p", { class: "emitted-error" }, [e]));
  if (text === undefined) {
    out.push(el("p", { class: "emitted-empty" }, [t("emittedNone")]));
    return out;
  }
  const lines = textLines(text);
  const gaps = mapped ? gapsByLine(res.report, offsets) : new Map<number, BuildGap[]>();
  const gutter: Node[] = [];
  const code: Node[] = [];
  lines.forEach((lineText, i) => {
    gutter.push(
      el("span", { class: "emitted-gutter-line", "data-line": String(i + 1) }, [
        el("span", { class: "emitted-gutter-no" }, [String(i + 1)]),
        ...(gaps.get(i) ?? []).map(gapMark),
      ]),
    );
    code.push(
      el("span", { class: "emitted-line", "data-line": String(i + 1), onClick: () => goTo(i) }, [lineText]),
    );
  });
  out.push(
    el("div", { class: "emitted-code" }, [
      el("div", { class: "emitted-gutter", "aria-hidden": "true" }, gutter),
      el("pre", { class: "emitted-text", dir: "ltr" }, code),
    ]),
  );
  return out;
}
