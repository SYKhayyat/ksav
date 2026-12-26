// A stand-in for the engine's editing services in unit tests.
//
// The rules are the engine's now (#444): `listedit`, `tableedit`, `structure`,
// `commandedit`, `noteflow`, `insertedit`, `brackets` and `headingedit`. A unit
// test that reads a rule therefore has to put a backend in front of `runtime`.
// This one is a stub, not a second implementation: it records what was asked
// and answers with the shape the engine documents, so a test can assert that
// the view asked the right service the right question and did what the answer
// said. The rules' own behaviour is tested in Rust (`engine/src/edits.rs`,
// `engine/src/docmodel.rs`).

import * as runtime from "../.tmp-test/runtime.mjs";

/**
 * Install stub editing services, returning the calls made and a restore.
 *
 * `handlers` maps a service name (`noteFlow`, `listEdit`, …) to
 * `(text, op, args) => answer`. A service with no handler answers "nothing":
 * no structure, no edit, not enabled. Every call is kept in `asked`.
 */
export function stubEdits(handlers = {}) {
  const was = runtime.backend;
  const asked = [];
  const NOTHING = {
    listEdit: { list: null, edit: null },
    tableEdit: { table: null, edit: null },
    structure: { structure: null },
    commandEdit: {},
    noteFlow: { note: null, edit: null },
    insertEdit: {},
    brackets: {},
    headingEdit: {},
    narrowing: {},
  };
  const services = {
    listEdit: (text, op, args) => ["listEdit", text, op, args ?? {}],
    tableEdit: (text, op, args) => ["tableEdit", text, op, args ?? {}],
    structure: (text, pos, op) => ["structure", text, op ?? "at", { pos }],
    commandEdit: (text, op, args) => ["commandEdit", text, op, args ?? {}],
    noteFlow: (text, op, args) => ["noteFlow", text, op, args ?? {}],
    insertEdit: (text, op, args) => ["insertEdit", text, op, args ?? {}],
    brackets: (text, op, pos, mode) => ["brackets", text, op ?? "enclosing", { pos, mode }],
    headingEdit: (text, pos, op, args) => ["headingEdit", text, op ?? "promote", { pos, ...(args ?? {}) }],
    narrowing: (text, op, args) => ["narrowing", text, op ?? "notes", args ?? {}],
  };
  const backend = { ...(was ?? {}) };
  for (const [name, unpack] of Object.entries(services)) {
    backend[name] = async (...raw) => {
      const [service, text, op, args] = unpack(...raw);
      asked.push({ service, text, op, args });
      const handler = handlers[name];
      return handler ? handler(text, op, args) : NOTHING[name];
    };
  }
  runtime.setBackend(backend);
  return {
    asked,
    /** The calls made to one service, in order. */
    to: (service) => asked.filter((c) => c.service === service),
    restore: () => runtime.setBackend(was),
  };
}

/** Let the promise chains behind an async reader settle. */
export async function settledEdits() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}
