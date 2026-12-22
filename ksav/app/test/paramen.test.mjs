// The param_en tables cross as values, and the reader's rules are the app's.
//
// #27 moved `PARAM_EN`/`PARAM_EN_BY_COMMAND` off a paren-counting read of
// `ksav.typ` and onto `facts().param_en` — serialised by Rust from Typst's own
// parse of `_en_params` and every `_en(…, extra: (…))` wrapper. It left the old
// read behind as a cross-check; #308 removed it, because a second implementation
// of the same read cannot vouch for the first. The fence is a Rust test now
// (`engine/tests/facts.rs`: the committed artefact against the parse, and the
// parse's traps on synthetic preludes).
//
// What is left here is the app's half: the wire shape, and the two rules the
// reader of those tables applies — the first English spelling wins, and a
// wrapper's overrides are kept apart from the global table until `paramsOf`
// merges them.

import { check, ok } from "./harness.mjs";
import { facts } from "../tools/facts.mjs";
import { paramsFromFacts } from "../tools/emit-engine.mjs";

export function run() {
  const pe = facts().param_en;
  ok("facts carry a param_en table", Array.isArray(pe.global) && pe.global.length > 0);
  ok(
    "facts carry by-command wrappers",
    Array.isArray(pe.by_command) && pe.by_command.length > 0,
  );

  const fromFacts = paramsFromFacts(pe);

  // ---------------------------------------------------------------- the rules
  {
    // The British spelling is declared first in the prelude, and going back the
    // other way needs one answer — the same first-wins rule as `אות`.
    check("the first English spelling of צבע wins", fromFacts.global.get("צבע"), "colour");
    check("a table column is not the global columns", fromFacts.global.get("עמודות"), "columns");
  }

  {
    // `טורים` (text columns) and `עמודות` (table columns) share one English
    // word, which is what `extra:` exists for: the override is kept as its own
    // table and applies only under its command.
    const over = fromFacts.byCommand.get("מסמך");
    ok("מסמך carries an extra table", over != null && over.size > 0);
    check("מסמך.extra.columns → טורים", over?.get("טורים"), "columns");
    ok("the override is not flattened into the global table", fromFacts.global.get("טורים") !== "columns");
  }

  {
    // A wrapper with no overrides contributes nothing — the walk enforces the
    // empty case before serialisation, and the reader would drop it anyway.
    ok(
      "every wrapper row carries at least one override",
      [...fromFacts.byCommand.values()].every((over) => over.size > 0),
    );
  }

  // ------------------------------------------------------------- the floors
  {
    check("the global table is the size the generator's floor expects", fromFacts.global.size >= 40, true);
    check("the wrapper table is the size the generator's floor expects", fromFacts.byCommand.size >= 10, true);
  }
}
