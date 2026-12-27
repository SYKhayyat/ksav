// The writer's own saved templates.
//
// They live in localStorage beside the other preferences, so what is read back
// is whatever an older build, a failed write or a hand-edited profile left
// there. Reading must never throw and must never hand a caller a shape it
// cannot draw: `buildHeader` maps the list and `startFromTemplate` reads
// `body` off each entry.

import { check, ok, installChrome, fakeView } from "./harness.mjs";
import * as templates from "../.tmp-test/templates.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";

function withStorage(value, fn) {
  const before = globalThis.localStorage;
  const store = new Map();
  if (value !== undefined) store.set("ksav.userTemplates", value);
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  try {
    return fn();
  } finally {
    if (before === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = before;
  }
}

export async function run() {
  {
    const one = { id: "u1", name: "שאלה", body: "#שאלה[מה הדין]" };
    check(
      "a valid saved template is read back",
      withStorage(JSON.stringify([one]), () => templates.userTemplates()),
      [one],
    );
    check("nothing saved reads as an empty list", withStorage(undefined, () => templates.userTemplates()), []);
    check("broken JSON reads as an empty list", withStorage("{", () => templates.userTemplates()), []);
  }

  {
    // Valid JSON of the wrong shape used to come straight out of the try block:
    // `null` crashed `buildHeader` on `.map`, `{}` on the same, and an entry
    // with no body opened an empty document named `undefined`.
    check("`null` in storage is no templates", withStorage("null", () => templates.userTemplates()), []);
    check("an object is no templates", withStorage('{"id":"u1"}', () => templates.userTemplates()), []);
    check("a number is no templates", withStorage("3", () => templates.userTemplates()), []);

    const mixed = JSON.stringify([
      { id: "u1", name: "טוב", body: "גוף" },
      "junk",
      null,
      { id: 4, name: "bad", body: "x" },
      { id: "u2", name: "no body" },
      { id: "u3", body: "x" },
    ]);
    check(
      "only entries that carry a name and a body survive",
      withStorage(mixed, () => templates.userTemplates().map((u) => u.id)),
      ["u1"],
    );
  }

  {
    // Deleting from a list that was not one must not throw either.
    ok(
      "deleting with corrupt storage does not throw",
      withStorage("null", () => {
        try {
          templates.deleteUserTemplate("u1");
          return true;
        } catch {
          return false;
        }
      }),
    );
  }

  {
    // #508 — a template saved only its body, so an English document's template
    // opened in the previous document's direction and lost its own `#let`s.
    withStorage(undefined, () => {
      runtime.setCurrentDoc({
        id: "tpl-src",
        title: "t",
        body: "",
        assets: [],
        updated: 1,
        config: { dir: "ltr" },
        customCommands: "#let דגש(x) = strong(x)",
      });
      runtime.setView(fakeView("שלום"));
      ok("saving a template succeeds", templates.rememberTemplate("אנגלית"));
      const back = templates.userTemplates();
      check("the template keeps the document's direction", back.at(-1)?.dir, "ltr");
      check(
        "and carries the document's own commands",
        back.at(-1)?.customCommands,
        "#let דגש(x) = strong(x)",
      );
    });

    // A hand-edited maze: an unknown direction is no direction, not a crash.
    check(
      "an impossible direction is not read back",
      withStorage(JSON.stringify([{ id: "u1", name: "n", body: "b", dir: "sideways" }]), () =>
        templates.userTemplates()[0].dir,
      ),
      undefined,
    );
  }

  {
    // Loading a user template puts the document in the direction the template
    // was written in, through the same wired write as a built-in one.
    const chrome = installChrome();
    try {
      let written = null;
      templates.wireTemplates({ setSetting: (k, v) => { written = [k, v]; } });
      runtime.setCurrentDoc({ id: "tpl-dst", title: "t", body: "", assets: [], updated: 1, config: { dir: "rtl" } });
      runtime.setView(fakeView(""));
      await templates.loadUserTemplate({ id: "u1", name: "אנגלית", body: "hello", dir: "ltr" }, { inPlace: true });
      check("loading a template applies its direction", written, ["dir", "ltr"]);
    } finally {
      chrome.restore();
    }
  }

  {
    // A template that could not be opened because leaving the current document
    // was refused must not leave its direction on the document it could not
    // leave. The write is the same one above; only the document stays put.
    const chrome = installChrome();
    const save = await import("../.tmp-test/save.mjs");
    try {
      let written = null;
      templates.wireTemplates({ setSetting: (k, v) => { written = [k, v]; } });
      const staying = {
        id: "tpl-refused",
        title: "t",
        body: "טקסט",
        assets: [],
        updated: 1,
        fileBacked: true,
        config: { dir: "rtl" },
      };
      runtime.setCurrentDoc(staying);
      runtime.setView(fakeView("טקסט"));
      save.markFileDirty(staying.id);
      await templates.loadUserTemplate({ id: "u2", name: "אנגלית", body: "hello", dir: "ltr" });
      check("a refused template open writes no direction", written, null);
      check("…and the current document keeps its own direction", runtime.currentDoc.id, "tpl-refused");
      check("…and its page setup", runtime.currentDoc.config.dir, "rtl");
      save.markFileSaved(staying.id);
    } finally {
      chrome.restore();
    }
  }
}
