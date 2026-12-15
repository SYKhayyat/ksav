// The work counters a browser fence reads, tested where they are made.
//
// `test/rules/incremental.mjs` is the fence that matters: it types into the
// running app and asserts that six characters cost one layout, not six — the
// numbers, not the milliseconds, because a shared machine (CI included) makes a
// millisecond threshold a flake.
//
// That fence reads `window.__ksavCounters()`, and it can only tell "the editor
// did no work" from "the counters never arrived" if the counters themselves are
// known to be honest. This file is that knowledge, and it is deliberately small:
// it is not a test of the app, it is a test of the instrument.
//
// Three properties, each one a way the instrument could lie:
//
//   1. Before anything is registered, the tallies are zero — not `undefined`,
//      which would make `x.lex > 10` false in every fence and every ratchet pass.
//   2. Registering sources makes them the answer, read fresh each time (the fences
//      read the same function before and after an edit and compare).
//   3. `countCompile()` is the one tally this module owns, and it only goes up.

import { countCompile, counters, exposeCounters } from "../.tmp-test/counters.mjs";
import { check, ok } from "./harness.mjs";

export async function run() {
  // ------------------------------------------------ 1. zero, not undefined
  {
    const before = counters();
    ok(
      "the counters answer zero before anything registers them",
      before.lex === 0 && before.scanMiss === 0 && before.markup === 0,
      JSON.stringify(before),
    );
    ok(
      "…and the layout tally is a number too, so `compiles: undefined` cannot happen",
      Number.isInteger(before.compiles),
      String(before.compiles),
    );
  }

  // ------------------------------------------------ 2. the sources are read fresh
  {
    let lex = 3;
    exposeCounters({
      lex: () => lex,
      scanMiss: () => 7,
      markup: () => 2,
    });
    check("a registered source is the answer", counters().lex, 3);
    check("…and the other two come from their own sources", counters().scanMiss, 7);
    lex = 4;
    check("the answer is read on every call, not captured once", counters().lex, 4);
    check("the markup count is the plaintext tally", counters().markup, 2);
  }

  // ------------------------------------------------ 3. the layout tally only rises
  {
    const start = counters().compiles;
    countCompile();
    countCompile();
    check("two layout requests are two", counters().compiles, start + 2);
    ok(
      "…and it cannot go down, because nothing here subtracts",
      counters().compiles >= start,
      `${counters().compiles} ≥ ${start}`,
    );
  }

  // ------------------------------------------------ 4. the window sees the same function
  //
  // A browser fence calls `window.__ksavCounters()`. If the exposed function were
  // a *copy* the counters made at registration, every fence would read the same
  // numbers before and after typing and "typing costs nothing" would pass.
  {
    exposeCounters({ lex: () => 11, scanMiss: () => 0, markup: () => 0 });
    const hook = globalThis.__ksavCounters;
    ok("registering puts a callable on the global the browser fence reads", typeof hook === "function", typeof hook);
    check("…and it answers what the module answers", hook?.().lex, 11);
    check("…which is what `counters()` says", counters().lex, 11);
  }
}
