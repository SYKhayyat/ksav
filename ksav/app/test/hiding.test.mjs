// The view's half of the three hiding marks.
//
// The rules that hide a block, hide lines or fold a passage are the engine's
// `commandedit` now (#444), and the tests for those answers live in
// `test/rules/editrules.mjs`. What is left in `hiding.ts` is the spelling the
// view itself draws and folds by, so that is what this file holds: a fold's
// marks are comments (the whole reason the opener is three characters rather
// than a bare `{`, which would be a Typst code block and print).
//
// `test/hiding.test.mjs` was dropped with its old rule tests and the module was
// left with no test importing it; `runner.test.mjs` holds every module to one.

import { check, ok } from "./harness.mjs";
import { LINE, FOLD_OPEN, FOLD_CLOSE } from "../.tmp-test/hiding.mjs";

export async function run() {
  ok("marks: a fold opens with a comment", FOLD_OPEN.startsWith(LINE) && FOLD_OPEN !== LINE);
  ok("marks: and closes with one", FOLD_CLOSE.startsWith(LINE) && FOLD_CLOSE !== LINE);
  check("marks: the line comment is Typst's own", LINE, "//");
  check(
    "marks: the fold's two are the spelling the view draws",
    [FOLD_OPEN, FOLD_CLOSE],
    ["//{", "//}"],
  );
}
