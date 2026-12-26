// Settings ▸ Printing engine: the compatibility report under the engine picker.
//
// `render` is the whole decision — what the report says for one answer of the
// engine's `report` service — so it is read here without an engine.

import { check, ok } from "./harness.mjs";
import * as compat from "../.tmp-test/compat.mjs";
import { setLang } from "../.tmp-test/i18n.mjs";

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
const text = (nodes) => nodes.map(textOf).join("\n");

/** One row of the report as `/report` sends it. */
const gap = (over = {}) => ({
  kind: "refused",
  feature: "Typst source",
  detail: "Typst code: let",
  why: "Typst source the model could not read as a Ksav command",
  line: 3,
  from: 10,
  to: 20,
  ...over,
});

const answer = (over = {}) => ({
  portable: ["typst", "latex", "context"],
  engines: { typst: [], latex: [], context: [] },
  ...over,
});

export async function run() {
  setLang("en");
  const restore = fakeDom();
  try {
    let out = compat.render(answer());
    ok("a plain document: the portability line names all three", text(out).includes("Printed as written by Typst, LuaLaTeX, ConTeXt"));
    ok(
      "…and each engine says it prints the document as written",
      ["Typst", "LuaLaTeX", "ConTeXt"].every((n) => text(out).includes(`${n} prints this document as written.`)),
    );
    check(
      "…with one row per engine, in the picker's order",
      out.flatMap(all)
        .filter((n) => n.className === "compat-engine")
        .map((n) => n.attrs["data-engine"]),
      ["typst", "latex", "context"],
    );

    out = compat.render(
      answer({ portable: ["typst"], engines: { typst: [], latex: [gap()], context: [gap({ kind: "approximate", why: "fixed slots" })] } }),
    );
    ok("a document only Typst prints: the line names Typst alone", text(out).includes("Printed as written by Typst"));
    ok("…and does not claim the others", !text(out).includes("Typst, LuaLaTeX"));
    const item = out.flatMap(all).find((n) => String(n.className).startsWith("compat-gap "));
    ok("a refusal names its line, kind, feature and reason", !!item && textOf(item).includes("line 3") && textOf(item).includes("refused") && textOf(item).includes("Typst source") && textOf(item).includes("Ksav command"));
    ok("an approximation says it is approximated, with its reason", text(out).includes("approximated") && text(out).includes("fixed slots"));
    check("the row carries its line", item.attrs["data-line"], "3");
    ok("an engine with no gaps still says so", text(out).includes("Typst prints this document as written."));
    ok("…and an engine with a gap does not say it prints it whole", !text(out).includes("LuaLaTeX prints this document as written."));

    out = compat.render(answer({ portable: [], engines: { typst: [gap()], latex: [gap()], context: [gap()] } }));
    ok("nothing prints it as written: the line says so", text(out).includes("No engine prints this document as written"));
    check("…and every engine lists its gap", out.flatMap(all).filter((n) => String(n.className).startsWith("compat-gap ")).length, 3);

    setLang("he");
    out = compat.render(answer());
    ok("Hebrew: the report is in Hebrew", text(out).includes("נדפס ככתיבתו"));
    ok("Hebrew: the engine names stay their own names", text(out).includes("Typst") && text(out).includes("ConTeXt"));
  } finally {
    restore();
  }
}
