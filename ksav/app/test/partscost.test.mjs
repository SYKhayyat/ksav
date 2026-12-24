// What a compile pays to discover that a sefer includes nothing.
//
// `parts.referenced` runs on the whole document on every compile, before the
// request is built. It split the document into lines and ran two regular
// expressions over every line even when the document had no inclusion
// directive at all: 11 ms on the 634 KB sefer fixture, 44 ms at 2.5 MB. The
// names are checked first now, so an ordinary sefer costs one substring search
// and no line array. Doc with directives still resolves them.

import { check, ok } from "./harness.mjs";
import { quickest } from "./costs.mjs";
import { referenced } from "../.tmp-test/parts.mjs";
import { SEFER_810, sefer } from "../tools/seferfixture.mjs";

export function run() {
  {
    const text = SEFER_810;
    check("an ordinary sefer includes nothing", referenced(text), []);
    const split = quickest(() => text.split("\n").length, 5);
    const cost = quickest(() => referenced(text), 5);
    ok(
      "and it does not split the document into lines to find that out",
      cost < split,
      `referenced ${cost.toFixed(2)} ms, one split ${split.toFixed(2)} ms`,
    );
    const withPart = text + '\n#כלול("פרק ג")\n';
    check("a directive at the end is still found", referenced(withPart), ["פרק ג"]);
  }
  {
    const big = sefer(810 * 3);
    const split = quickest(() => big.split("\n").length, 3);
    const cost = quickest(() => referenced(big), 3);
    ok(
      "and a 1.9 MB sefer is still answered without a line pass",
      cost < split,
      `referenced ${cost.toFixed(2)} ms, one split ${split.toFixed(2)} ms`,
    );
  }
}
