// Every mutant still has somewhere to land (#473).
//
// # The finding
//
// The `mutations (1 of 4)` job went red on `wordimport-footnote-loses-its-tail`
// with OUT OF DATE: the footnote reader in `engine/src/docx.rs` had been
// rewritten — a note's blocks are walked in order now, not its direct `w:p`
// children — and the string the mutant replaces was gone. The runner said so
// correctly, days later, in one shard of one job; nothing local said it at all,
// and the same is true of every mutant whose target file is edited.
//
// # What this asks
//
// `outOfDate` from `test/mutants.mjs`, asked of every mutant on every run of
// the suite. It reads a handful of files and does no build: a few milliseconds,
// which is what makes it affordable on the inner loop rather than only in the
// mutation job. A stale mutant is a fence that has quietly been measuring
// nothing, so it is a failure here and not a note.
//
// Files under `ksav/app` are what an editor run can see, and `../engine` is
// beside the app in every checkout, so the engine mutants are asked the same
// question rather than excused from it.

import { check, ok } from "./harness.mjs";
import { MUTANTS, outOfDate } from "./mutants.mjs";

export async function run() {
  ok("there are mutants to aim", MUTANTS.length > 0, `got ${MUTANTS.length}`);

  const stale = MUTANTS.map((m) => [m.id, outOfDate(m)]).filter(([, why]) => why);
  check(
    "every mutant's anchor text is still in the file it edits" +
      (stale.length
        ? `\n    ${stale.map(([id, why]) => `${id}: ${why}`).join("\n    ")}\n` +
          "    Re-aim the mutant at what the code says now, in test/mutants.mjs."
        : ""),
    stale.map(([id]) => id),
    [],
  );
}
