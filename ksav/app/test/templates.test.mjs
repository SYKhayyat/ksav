// The writer's own saved templates.
//
// They live in localStorage beside the other preferences, so what is read back
// is whatever an older build, a failed write or a hand-edited profile left
// there. Reading must never throw and must never hand a caller a shape it
// cannot draw: `buildHeader` maps the list and `startFromTemplate` reads
// `body` off each entry.

import { check, ok } from "./harness.mjs";
import * as templates from "../.tmp-test/templates.mjs";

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
}
