// The command_en table crosses as a value, and the reader's rule is the app's.
//
// #27 moved `COMMAND_EN` off a `/^#let …/` line regex over `ksav.typ` and onto
// `facts().command_en` — serialised by Rust from Typst's own parse of the
// prelude. It left the line scan behind as a cross-check; #308 removed it,
// because a second implementation of the same read cannot vouch for the first.
// The fence is a Rust test now (`engine/tests/facts.rs`: the committed artefact
// against the parse, and the parse's blind spots on synthetic preludes).
//
// What is left here is the app's half: the wire shape, and the one rule the
// reader of that table applies — the first English spelling of a Hebrew command
// wins.

import { check, ok } from "./harness.mjs";
import { facts } from "../tools/facts.mjs";
import { aliasesFromFacts } from "../tools/emit-engine.mjs";

/** One Hebrew command's English name, from the reader. */
const read = (m, he) => m.get(he);

export function run() {
  const ce = facts().command_en;
  ok(
    "facts carry a command_en table",
    Array.isArray(ce) && ce.length > 0 && Array.isArray(ce[0]),
  );

  // The wire shape is `(english, hebrew)` pairs, and both halves are strings. A
  // transposed pair still "typechecks" and still generates; a non-string row is
  // how that would arrive.
  ok(
    "every row is a pair of strings",
    ce.every((r) => Array.isArray(r) && r.length === 2 && r.every((x) => typeof x === "string")),
  );
  ok("every English name is ASCII", ce.every(([en]) => /^[A-Za-z][A-Za-z0-9_]*$/.test(en)));
  ok("every Hebrew name is Hebrew", ce.every(([, he]) => /^[א-ת][א-ת_0-9]*$/.test(he)));

  const fromFacts = aliasesFromFacts(ce);

  // ---------------------------------------------------------------- the rule
  {
    // `אות` is declared twice, and the first declaration wins because going back
    // the other way needs one answer. Both rows are in the wire value; the choice
    // is the reader's, and this is the reader.
    const rows = ce.filter(([, he]) => he === "אות").map(([en]) => en);
    ok(`אות has ${rows.length} English spellings in the facts`, rows.length === 2);
    check("the first English spelling of אות wins", read(fromFacts, "אות"), "os");
  }

  // ------------------------------------------------------------- the floors
  {
    // A truncated artefact still typechecks and generates a `COMMAND_EN` missing
    // half the palette; the floor is the generator's own.
    check("the pairing is the size the generator's floor expects", fromFacts.size >= 120, true);
    check("a bare alias is in the pairing", read(fromFacts, "הדגשה"), "bold");
    check("an _en wrapper is in the pairing", read(fromFacts, "מדור_בדרגה"), "band");
  }
}
