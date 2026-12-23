// A stand-in for the engine's `words` service in unit tests.
//
// The answer is the engine's now (#373), so a unit test that reads a row's
// words has to put a backend in front of `runtime`. This one is a stub, not a
// second implementation: it strips the simple `#name[…]` calls the fixtures use
// and collapses whitespace, which is enough to assert that the view shows the
// answer it was handed and never invents its own.

import * as runtime from "../.tmp-test/runtime.mjs";

function plainOf(text) {
  let out = text;
  for (let i = 0; i < 8; i += 1) {
    const next = out.replace(/#[^\s\[(]*\[([^\]]*)\]/gu, "$1");
    if (next === out) break;
    out = next;
  }
  return out.replace(/\s+/gu, " ").trim();
}

/**
 * Install a stub `words` method, returning the calls and a restore.
 *
 * `replace` can turn the stub's plain answer into the test's sentinel; the
 * default is the plain one.
 */
export function stubWords(replace) {
  const was = runtime.backend;
  const asked = [];
  runtime.setBackend({
    ...(was ?? {}),
    words: async (text, from, to) => {
      asked.push({ text, from, to });
      const cut = from === undefined && to === undefined ? text : text.slice(from, to);
      const plain = plainOf(cut);
      return replace ? replace(plain, { text, from, to }) : plain;
    },
  });
  return {
    asked,
    restore: () => runtime.setBackend(was),
  };
}

/** Let the promise chains behind an async reader settle. */
export async function settled() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}
