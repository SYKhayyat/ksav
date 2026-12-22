// The workflows run other people's code with this repository's token (#301): an
// action outside `actions/` is named by the commit, not by a tag its owner can
// move, and CI's token can only read.
//
// Run with: node test/run.mjs workflows

import { readdirSync, readFileSync } from "node:fs";
import { check } from "./harness.mjs";

const dir = new URL("../../../.github/workflows/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".yml"));
const uses = files.flatMap((f) =>
  [...readFileSync(new URL(f, dir), "utf8").matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)].map((m) => `${f}: ${m[1]}`),
);

export function run() {
check("the workflows use actions at all", uses.length > 0, true);
check(
  "every action outside actions/ is pinned to a commit",
  uses.filter((u) => !/: (actions\/|\.\/)/.test(u) && !/@[0-9a-f]{40}$/.test(u)),
  [],
);
check("CI's token can only read", /^permissions:\n  contents: read$/m.test(readFileSync(new URL("ci.yml", dir), "utf8")), true);
}
