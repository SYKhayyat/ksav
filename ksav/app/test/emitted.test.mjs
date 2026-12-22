// The `emitted` view: what the document's engine is handed, read-only.
//
// That the mode exists where it is drawn (the body, whole) and nowhere else,
// and that the pane shows the file picked, the capability report above it and
// the build's errors, from one `/build` answer.

import { check, ok, notOk } from "./harness.mjs";
import * as emitted from "../.tmp-test/emitted.mjs";
import * as emittedmap from "../.tmp-test/emittedmap.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import * as modeline from "../.tmp-test/modeline.mjs";

/** The least document `el()` needs, keeping attributes and children. */
function fakeDom() {
  const doc = {
    createElement: (tag) => ({
      tagName: String(tag).toUpperCase(),
      className: "",
      attrs: {},
      children: [],
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      },
      addEventListener() {},
      append(...c) {
        this.children.push(...c);
      },
    }),
  };
  const had = globalThis.document;
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  return () => {
    if (had === undefined) delete globalThis.document;
    else Object.defineProperty(globalThis, "document", { value: had, configurable: true, writable: true });
  };
}

const all = (n) => (n && typeof n === "object" ? [n, ...(n.children ?? []).flatMap(all)] : []);
const textOf = (n) => (typeof n === "string" ? n : (n.children ?? []).map(textOf).join(""));

const BUILD = {
  ok: true,
  engine: "latex",
  unprintable: "stop",
  report: [{ kind: "refused", feature: "command", detail: "#עם_הערות_צד", why: "no LaTeX body for this command yet", line: 6, from: 0, to: 1 }],
  files: [
    { name: "document.tex", text: "\\documentclass{article}\n" },
    { name: "ksav.sty", text: "\\ProvidesPackage{ksav}\n" },
    { name: "FrankRuhlHofshi-Regular.otf", base64: "AAAA" },
  ],
};

export async function run() {
  // ------------------------------------------------------------ the grid
  {
    const view = { scope: { part: "body" }, mode: "emitted" };
    check("the whole body's emitted source is drawn by the emitted renderer", panes.rendererOf(view), "emitted");
    ok("…and the mode line allows it", modeline.boxRefusal(view) === null);
    check("notes have no source of their own", panes.rendererOf({ scope: { part: "notes" }, mode: "emitted" }), null);
    check("nor does the raw file", panes.rendererOf({ scope: { part: "file" }, mode: "emitted" }), null);
    notOk("…and both are refused with a reason", modeline.boxRefusal({ scope: { part: "file" }, mode: "emitted" }) === null);
  }

  // ------------------------------------------------------------ the files
  {
    check("only the text files are shown", emitted.textFiles(BUILD).map((f) => f.name), ["document.tex", "ksav.sty"]);
    check("the first is shown until one is picked", emitted.shownFile(emitted.textFiles(BUILD), null), "document.tex");
    check("a picked file is kept", emitted.shownFile(emitted.textFiles(BUILD), "ksav.sty"), "ksav.sty");
    check("a picked file the build no longer has falls back", emitted.shownFile(emitted.textFiles(BUILD), "gone.tex"), "document.tex");
    check("no files, nothing to show", emitted.shownFile([], null), null);
  }

  // ------------------------------------------------------------ the pane
  {
    const restore = fakeDom();
    try {
      const nodes = emitted.emittedView(BUILD, () => {});
      const els = nodes.flatMap(all);
      const pre = els.find((n) => n.tagName === "PRE");
      check("the source is shown left to right", pre?.attrs.dir, "ltr");
      check("…the document's own file", textOf(pre), "\\documentclass{article}\n");
      ok("several files get a picker", els.some((n) => n.tagName === "SELECT"));
      const gap = els.find((n) => n.tagName === "LI");
      ok("the report is listed with its line", textOf(gap).includes("6") && textOf(gap).includes("#עם_הערות_צד"), textOf(gap));

      const one = emitted.emittedView({ ...BUILD, report: [], files: [BUILD.files[0]] }, () => {}).flatMap(all);
      notOk("one file, no picker", one.some((n) => n.tagName === "SELECT"));
      notOk("no gaps, no report", one.some((n) => n.tagName === "DETAILS"));

      const failed = emitted.emittedView({ ...BUILD, ok: false, files: [], errors: ["! Undefined control sequence."] }, () => {}).flatMap(all);
      ok("a failed build says why", failed.some((n) => textOf(n) === "! Undefined control sequence."));
      notOk("…and shows no stale text", failed.some((n) => n.tagName === "PRE"));
      ok("no answer at all is said, not left blank", emitted.emittedView(null, () => {}).length === 1);

      // #271: the report stands in the gutter beside the line it is about.
      const mapped = {
        ...BUILD,
        report: [{ ...BUILD.report[0], line: 2, from: 12, to: 13 }],
        line_map: [0, 12, 12, 24],
        files: [{ name: "document.tex", text: "a\nb\nc\nd\n" }],
      };
      const mels = emitted.emittedView(mapped, () => {}).flatMap(all);
      notOk("a mapped build puts the report in the gutter, not above", mels.some((n) => n.tagName === "DETAILS"));
      const marks = mels.filter((n) => String(n.className).includes("emitted-gap"));
      check("one marker per report entry", marks.length, 1);
      ok(
        "the marker stands beside the emitted line the gap came from",
        String(marks[0]?.attrs["aria-label"]).includes("2") &&
          String(marks[0]?.attrs["aria-label"]).includes("#עם_הערות_צד") &&
          mels.some((n) => n.tagName === "SPAN" && n.attrs["data-line"] === "2" && String(n.className).includes("emitted-line")),
      );
      check("the emitted lines keep the file's every character", emitted.textLines("a\nb\n").join(""), "a\nb\n");
      check("a source line maps to the emitted line near it", emittedmap.emittedLineForSourceLine([1, 3, 3, 5], 3), 1);
      check("a source offset maps to the first line of its block", emittedmap.emittedLineForOffset([0, 12, 12, 24], 12), 1);
    } finally {
      restore();
    }
  }
}
