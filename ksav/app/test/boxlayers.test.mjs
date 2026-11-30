// Commands, keys and the chrome, resolved through the focused box (step 8).
//
// `views.test.mjs` proves how layers stack on a bare context. This file proves
// the other half: that an editor is known as the box it is, so a layer for a
// notes scope reaches the command run there, the key pressed there and the
// controls shown while it has the focus — and nowhere else.

import { check, ok } from "./harness.mjs";
import * as boxlayers from "../.tmp-test/boxlayers.mjs";
import * as builtin from "../.tmp-test/views-builtin.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import * as panestate from "../.tmp-test/panestate.mjs";
import * as views from "../.tmp-test/views.mjs";

/** A stand-in document: a head to hang the sheet on, and lookup by id. */
function fakeDoc() {
  const byId = new Map();
  const doc = {
    head: { append: (n) => byId.set(n.id, n) },
    getElementById: (id) => byId.get(id) ?? null,
    createElement: () => ({ id: "", textContent: "" }),
  };
  return doc;
}

export function run() {
  views._resetRegistry();
  builtin.registerBuiltins();
  panes._resetIds();

  // A body box, and a box of notes beside it.
  const body = panes.leaf("source");
  let tree = panes.split(body, body.id, "row", { ...panes.leaf("source"), view: { scope: { part: "notes" }, mode: "source" } });
  const notes = panes.leaves(tree)[1];
  panestate.setPaneTree(tree);
  const vBody = { name: "body" };
  const vNotes = { name: "notes" };
  panestate.registerPaneView(body.id, vBody);
  panestate.registerPaneView(notes.id, vNotes);

  try {
    check("an editor is known as its box", boxlayers.contextOf(vNotes), { box: notes.id, view: notes.view });
    check("an editor in no box is the whole file", boxlayers.contextOf({}).box, null);

    // The built-in notes layer.
    check("in the body, narrowing is narrowing", boxlayers.commandFor("narrow", vBody), "narrow");
    check("in a box of notes it is hidden: the box is narrowed already", boxlayers.commandFor("narrow", vNotes), null);
    check("…and so is widening it", boxlayers.commandFor("widen", vNotes), null);
    check("a command no layer names is itself in either", boxlayers.commandFor("bold", vNotes), "bold");
    check("the commands hidden in the notes box", boxlayers.hiddenIn(vNotes), ["narrow", "toc", "widen"]);
    check("…and none in the body", boxlayers.hiddenIn(vBody), []);

    // A contribution's layer: a remap and a key, for this box alone.
    const undo = views.registerLayer({
      id: "t.box",
      level: "box",
      when: (c) => c.box === notes.id,
      commands: { footnote: "tieredNote" },
      keys: { "Mod-j": "bold", "Mod-b": null },
    });
    try {
      check("a box layer remaps a command there", boxlayers.commandFor("footnote", vNotes), "tieredNote");
      check("…and not beside it", boxlayers.commandFor("footnote", vBody), "footnote");

      const ran = [];
      const keys = boxlayers.layerKeys((id, v) => (ran.push([id, v.name]), true));
      const press = (key, v) => keys.find((k) => k.key === key)?.run(v);
      check("every key a layer names is in the keymap", keys.map((k) => k.key).sort(), ["Mod-b", "Mod-j"]);
      check("a layer's key runs its command in that box", press("Mod-j", vNotes), true);
      check("…through the runner, with the box's editor", ran, [["bold", "notes"]]);
      check("in another box it falls through to the table", press("Mod-j", vBody), false);
      check("a key the box unbinds is swallowed there", press("Mod-b", vNotes), true);
      check("…and runs nothing", ran.length, 1);
      check("…and is the table's again beside it", press("Mod-b", vBody), false);
    } finally {
      undo();
    }

    // The sheet that takes hidden controls off the chrome.
    const doc = fakeDoc();
    boxlayers.showFor(vNotes, doc);
    const sheet = doc.getElementById("layer-hidden");
    ok("focusing the notes box hides its hidden commands on every surface", sheet?.textContent.includes('[data-action="narrow"]'), sheet?.textContent);
    boxlayers.showFor(vBody, doc);
    check("focusing the body shows them again", doc.getElementById("layer-hidden").textContent, "");
  } finally {
    panestate.forgetPaneViews();
    panestate.setPaneTree(panes.leaf("source"));
  }
}
