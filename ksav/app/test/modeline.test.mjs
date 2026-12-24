// The mode line and the open-box picker: what they offer, and what they refuse.
//
// `decisions/2026-11-23-frontends-are-views-in-boxes.md`: each box's head reads
// `scope · mode · link → leader`, each part clickable, and every combination
// that cannot work is **refused with a reason** rather than left out. So the
// questions here are the grid — which scope × mode pairs a box can hold today,
// and that each one it cannot hold says why — and the head itself: three parts,
// the link part only when there is something to link to, naming its leader.

import { check, ok, notOk } from "./harness.mjs";
import * as modeline from "../.tmp-test/modeline.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import * as panestate from "../.tmp-test/panestate.mjs";
import * as views from "../.tmp-test/views.mjs";
import { inline, install } from "./noterows.mjs";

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
      listeners: {},
      addEventListener(type, fn) {
        this.listeners[type] = [...(this.listeners[type] ?? []), fn];
      },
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

/** Every element under `n`, depth first. */
const all = (n) => (n && typeof n === "object" ? [n, ...(n.children ?? []).flatMap(all)] : []);
const textOf = (n) => (typeof n === "string" ? n : (n.children ?? []).map(textOf).join(""));

export async function run() {
  // ------------------------------------------------------------ the grid

  {
    const can = (scope, mode) => modeline.boxRefusal({ scope, mode }) === null;
    ok("the raw file in source is a box", can({ part: "file" }, "source"));
    ok("the body as pages is a box", can({ part: "body" }, "preview"));
    ok("the body's outline is a box", can({ part: "body" }, "outline"));
    ok("the notes list is a box", can({ part: "notes" }, "outline"));
    notOk("a preview of notes is not, and says so", can({ part: "notes" }, "preview"));
    check(
      "…with the design's own sentence",
      modeline.boxRefusal({ scope: { part: "notes" }, mode: "preview" })?.key,
      "view.notesHaveNoPages",
    );
    // Every scope the picker offers has a row for every mode, and every row it
    // cannot take has a reason a writer can read — never a blank.
    for (const scope of [...modeline.SCOPES, { part: "notes", under: "n1" }, { part: "notes", under: "n1", depth: 2 }]) {
      for (const m of views.modes()) {
        const r = modeline.boxRefusal({ scope, mode: m.id });
        if (r) ok(`${JSON.stringify(scope)} × ${m.id} is refused in words`, modeline.reason(r).length > 3, modeline.reason(r));
      }
    }
    // What is allowed is exactly what something draws: a pair the registry
    // passes and no box can show would be a picker row that opens a blank.
    for (const scope of [...modeline.SCOPES, { part: "notes", under: "n1" }, { part: "notes", under: "n1", depth: 2 }]) {
      for (const m of views.modes()) {
        const view = { scope, mode: m.id };
        check(`${JSON.stringify(scope)} × ${m.id}: allowed iff drawn`, modeline.boxRefusal(view) === null, panes.rendererOf(view) !== null);
      }
    }
    ok("the grid shows what is coming: some scope × mode is refused as not yet", modeline.SCOPES.some((s) => views.modes().some((m) => modeline.boxRefusal({ scope: s, mode: m.id })?.key === "view.notYet")));
  }

  // ------------------------------------------------------------ "this note"
  {
    const doc = "א #הערה[ראשונה] ב #הערה(מזהה: \"n7\")[שנייה] ג.";
    // The note index is the engine's (#443); the node suite has no engine, so
    // the two rows it would answer are installed for this document.
    install(doc, [
      inline(doc, "#הערה[", "ראשונה"),
      inline(doc, '#הערה(מזהה: "n7")[', "שנייה"),
    ]);
    const at = (w) => doc.indexOf(w) + 1;
    const fresh = modeline.thisNoteScope(doc, at("ראשונה"));
    ok("the caret's note opens as one pinned note", fresh.scope?.part === "notes" && /^n[0-9a-f]{5}$/.test(fresh.scope.under), fresh);
    ok("…with the change that pins it", fresh.pin?.insert.includes(`מזהה: "${fresh.scope?.under}"`), fresh.pin);
    check("a note already pinned keeps its id and writes nothing", modeline.thisNoteScope(doc, at("שנייה")), { scope: { part: "notes", under: "n7" }, pin: null });
    check("a caret in prose is refused with a reason", modeline.thisNoteScope(doc, 0), { refused: "noteBoxNoNote" });
    for (const m of ["source", "writer"]) check(`a pinned note opens in ${m}`, modeline.boxRefusal({ scope: { part: "notes", under: "n7" }, mode: m }), null);
    check("…and has no pages of its own", modeline.boxRefusal({ scope: { part: "notes", under: "n7" }, mode: "preview" })?.key, "view.noteHasNoPages");
  }

  // ------------------------------------------------------------ the head

  const restore = fakeDom();
  try {
    panes._resetIds();
    const src = panes.leaf("source");
    let tree = panes.split(src, src.id, "row", panes.leaf("preview"));
    const prev = panes.leaves(tree)[1];
    tree = panes.follow(tree, prev.id, src.id, "scroll").tree;
    panestate.setPaneTree(tree);

    const head = modeline.modeLine(panes.find(tree, prev.id), { relinked() {} });
    const parts = all(head).filter((n) => n.attrs?.["data-ml"]).map((n) => n.attrs["data-ml"]);
    check("a box's head has its three parts, in the order they are read", parts, ["scope", "mode", "link"]);
    const link = all(head).find((n) => n.attrs?.["data-ml"] === "link");
    ok("the link part names the box it follows", textOf(link).includes(`→ ${panestate.paneNumberOf(src.id)}`), textOf(link));
    for (const part of ["scope", "mode", "link"]) {
      const node = all(head).find((n) => n.attrs?.["data-ml"] === part);
      check(`the ${part} part is reachable by Tab`, node?.attrs?.tabindex, "0");
      ok(
        `the ${part} part answers Enter and Space`,
        (node?.listeners?.keydown ?? []).length > 0,
        `no keydown listener on ${part}`,
      );
    }
    check("…and the kind of link", link.attrs["data-link"], "scroll");
    const mode = all(head).find((n) => n.attrs?.["data-ml"] === "mode");
    check("the mode part re-localises by its key", mode.attrs["data-i18n"], "viewMode.preview");

    const lead = modeline.modeLine(panes.find(tree, src.id), { relinked() {} });
    const leadLink = all(lead).find((n) => n.attrs?.["data-ml"] === "link");
    check("a leader follows nothing itself", leadLink.attrs["data-link"], "unlinked");
    notOk("…so it names no leader", textOf(leadLink).includes("→"));

    // #460: the link menu points at one box or none — not a matrix of every
    // mode against every box. A preview is offered "follows none" and one row
    // for each other box; only a notes box is also offered the aligned link.
    const notesLeaf = panes.leaf({ scope: { part: "notes" }, mode: "source" });
    const three = panes.split(tree, prev.id, "col", notesLeaf);
    const choices = modeline.linkChoices(three, panes.find(three, prev.id));
    check("the first row is always follows none", [choices[0].key, choices[0].mode, choices[0].leader], ["link.unlinked", "unlinked", null]);
    check("a preview has one row per other box and nothing else", choices.map((c) => `${c.mode}:${c.leader ? panestate.paneNumberOf(c.leader) : ""}`), [
      "unlinked:",
      `scroll:${panestate.paneNumberOf(src.id)}`,
      `scroll:${panestate.paneNumberOf(notesLeaf.id)}`,
    ]);
    check("the box it already follows is the current row", choices.filter((c) => c.current).map((c) => c.mode), ["scroll"]);
    const notesChoices = modeline.linkChoices(three, panes.find(three, notesLeaf.id));
    ok("a notes box is also offered aligned with each box", notesChoices.some((c) => c.key === "ml.alignedPane" && c.mode === "aligned"));
    ok("…aligned with a source box is allowed", notesChoices.some((c) => c.mode === "aligned" && c.leader === src.id && c.refused === null));
    ok("…and aligned with a preview is refused in words, not left out", notesChoices.some((c) => c.mode === "aligned" && c.leader === prev.id && c.refused?.key));

    panestate.setPaneTree(src);
    const alone = modeline.modeLine(src, { relinked() {} });
    notOk("a lone box offers no link: there is nothing to link to", all(alone).some((n) => n.attrs?.["data-ml"] === "link"));
  } finally {
    restore();
  }
}
