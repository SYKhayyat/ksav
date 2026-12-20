// The rule ledger's verdict (#412): an expected failure may narrow itself to a
// detail, so a new break of the same rule cannot pass as the known one.

import { ok, check } from "./harness.mjs";
import { judge, EXPECTED } from "./rules/expected.mjs";

export async function run() {
  const runner = "expected412";
  const entry = (id, extra = {}) => ({ id: `${runner} · ${id}`, issue: 999, why: "test", ...extra });
  const added = [
    entry("matched", { match: "boom \\d+" }),
    entry("unmatched", { match: "boom \\d+" }),
    entry("plain"),
  ];
  EXPECTED.push(...added);
  const quiet = (fn) => {
    const logs = [];
    const old = console.log;
    console.log = (...args) => logs.push(args.join(" "));
    try {
      return { red: fn(), logs };
    } finally {
      console.log = old;
    }
  };
  try {
    // A listed failure whose detail matches is expected, not red.
    {
      const r = quiet(() =>
        judge(runner, [{ id: entry("matched").id, ok: false, detail: "boom 7" }], { complete: false }),
      );
      check("a listed detail that matches is expected (#412)", r.red, 0);
      ok("…and prints the issue with its detail", r.logs.some((l) => l.includes("#999") && l.includes("boom 7")));
    }
    // A different failure under the same id is a new break, not muted.
    {
      const r = quiet(() =>
        judge(runner, [{ id: entry("unmatched").id, ok: false, detail: "something else" }], { complete: false }),
      );
      check("a different detail under a listed id is red (#412)", r.red, 1);
      ok("…and says it is a new break of a listed rule", r.logs.some((l) => l.includes("new break of a listed rule")));
    }
    // An entry without a match keeps the old meaning.
    {
      const r = quiet(() =>
        judge(runner, [{ id: entry("plain").id, ok: false, detail: "anything" }], { complete: false }),
      );
      check("an entry without match still expects the whole id", r.red, 0);
    }
    // A known id that passes is still red (stale entry).
    {
      const r = quiet(() =>
        judge(runner, [{ id: entry("plain").id, ok: true }], { complete: false }),
      );
      check("a passing listed check is still stale-red", r.red, 1);
    }
  } finally {
    for (const e of added) {
      const i = EXPECTED.indexOf(e);
      if (i >= 0) EXPECTED.splice(i, 1);
    }
  }
}
