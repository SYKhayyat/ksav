// Settings ▸ Printing engine: the TeX this machine has, and Ksav's own TeX Live.
//
// `render` is the whole decision — what is said and which buttons are offered
// for one answer of the engine's `tex` service — so it is read here without
// an engine.

import { check, ok, notOk } from "./harness.mjs";
import * as panel from "../.tmp-test/texpanel.mjs";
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
const actions = (nodes) => nodes.flatMap(all).map((n) => n.attrs?.["data-action"]).filter(Boolean);
const text = (nodes) => nodes.map(textOf).join("\n");

const status = (over = {}) => ({
  found: null,
  source: null,
  missing: [],
  fix: null,
  home: "/home/u/.local/share/ksav/tex",
  own: false,
  size_mb: 250,
  source_url: "https://mirror.ctan.org/systems/texlive/tlnet",
  install: { state: "idle" },
  ...over,
});

export async function run() {
  setLang("en");
  const restore = fakeDom();
  try {
    let out = panel.render(status());
    ok("no TeX: it says so", text(out).includes("No LuaLaTeX was found"));
    check("no TeX: Ksav's own is offered", actions(out), ["install"]);
    ok("…with its size and where it goes", text(out).includes("250 MB") && text(out).includes("ksav/tex"));

    out = panel.render(
      status({
        found: "/usr/bin/lualatex",
        source: "texlive",
        missing: ["reledmac", "bigfoot"],
        fix: "/usr/bin/tlmgr install reledmac bigfoot",
      }),
    );
    ok("a system TeX is named with where it came from", text(out).includes("/usr/bin/lualatex (TeX Live)"));
    ok("…what it lacks", text(out).includes("reledmac, bigfoot"));
    ok("…and the command that adds it, to copy", all(out[2]).some((n) => n.tagName === "CODE" && textOf(n) === "/usr/bin/tlmgr install reledmac bigfoot"));
    check("…and Ksav's own is still offered", actions(out), ["install"]);

    out = panel.render(status({ found: "/k/bin/x86_64-linux/lualatex", source: "ksav", own: true }));
    check("Ksav's own, complete: only remove", actions(out), ["remove"]);
    out = panel.render(status({ found: "/k/bin/x86_64-linux/lualatex", source: "ksav", own: true, missing: ["wrapfig"] }));
    check("Ksav's own, lacking: repair, then remove", actions(out), ["install", "remove"]);

    out = panel.render(status({ install: { state: "running", step: "downloading", log: ["a", "b"] } }));
    check("an install under way offers only cancel", actions(out), ["cancel"]);
    ok("…and says which step", text(out).includes("Installing TeX Live: downloading"));
    ok("…with its log", text(out).includes("a\nb"));

    out = panel.render(status({ install: { state: "failed", error: "checksum mismatch", log: [] } }));
    ok("a failed install says why", text(out).includes("checksum mismatch"));
    check("…and offers to try again", actions(out), ["install"]);

    out = panel.render(status({ install: { state: "cancelled" } }));
    ok("a cancelled install says so", text(out).includes("cancelled"));
    notOk("…and is not a failure", text(out).includes("failed"));
  } finally {
    restore();
  }
}
