import { check, notOk, ok } from "./harness.mjs";
import { pairedDelimiters } from "../.tmp-test/compartments.mjs";
import { DEFAULTS } from "../.tmp-test/settings.mjs";
import { readFileSync } from "node:fs";

// What is left of the bracket module in the view (#444).
//
// The healing rules — which opener never closes, where its closer belongs, what
// repairs a stray delimiter or an unterminated comment, and where moving out of
// a group lands — are the engine's `brackets` service now. Their behaviour is
// asked of the running engine over the loopback in
// `test/rules/editrules.mjs` (`brackets · …`), and the rules' own unit tests are
// Rust (`engine/src/docmodel.rs`).
//
// What is asserted here is the half that is the *view's*: the two pairing
// switches, and that the editor installs them. `brackets.ts` is deleted and the
// switch helper lives in `compartments.ts`, beside the extension that uses it.
export async function run() {
  // 0. what closes itself as you type — two switches, not one.
  {
    const both = pairedDelimiters(true, true);
    const bracketsOnly = pairedDelimiters(true, false);
    const quotesOnly = pairedDelimiters(false, true);
    ok("brackets bring the maths delimiter with them", bracketsOnly.includes("$"));
    notOk("…and not the gershayim", bracketsOnly.includes('"'));
    ok("quotes are the gershayim and the geresh", quotesOnly.includes('"') && quotesOnly.includes("'"));
    notOk("…and bring no bracket with them", quotesOnly.includes("("));
    check("neither is everything off", pairedDelimiters(false, false), []);
    check("both is the union", both.length, bracketsOnly.length + quotesOnly.length);
    // The default, said here rather than only in the settings file: brackets
    // pair, quotes do not. In Hebrew `"` and `'` stand inside words several times
    // a line, so pairing them by default would be the product fighting the writer.
    ok("brackets ship on", DEFAULTS.autoPairBrackets === true);
    ok("quotes ship off", DEFAULTS.autoPairQuotes === false);
  }

  // UAT 12: the pairing is **installed**, not merely defined.
  //
  // `pairedDelimiters` above is the list; this is the two places that wire it
  // into the live editor. A regression that deletes the wiring —
  // `closeBrackets()` from the extensions, or the `closeBracketsKeymap` from
  // the base keymap — passes every pure test in this file, because the
  // delimiters are still "paired" in a function nothing calls. Both halves are
  // asserted so the pair cannot exist in name only.
  {
    const editor = readFileSync(new URL("../src/editorstate.ts", import.meta.url), "utf8");
    ok("the closer handler is in the editor's extensions", /closeBrackets\(\)/u.test(editor));
    // The base keymaps moved to `compartments.ts` with #430, where they are
    // filtered of the chords ksav claims; the pairing keymap is still in them.
    const base = readFileSync(new URL("../src/compartments.ts", import.meta.url), "utf8");
    ok("and its keymap rides with the base keys", /closeBracketsKeymap/u.test(base));
    const compartments = readFileSync(new URL("../src/compartments.ts", import.meta.url), "utf8");
    ok(
      "the pair list is fed from the two switches",
      /pairedDelimiters\(\s*settings\.autoPairBrackets !== false,\s*!!settings\.autoPairQuotes,\s*\)/u.test(compartments),
    );
    // The default is the one the report was about: brackets close, quotes do not.
    ok("brackets close by default", DEFAULTS.autoPairBrackets === true);
    ok("quotes do not (geresh is a letter)", DEFAULTS.autoPairQuotes === false);
  }

  // The one rule the view still asks about by hand is *whether* the heal left a
  // line count alone — it is an assertion about the engine's answer, so it
  // belongs with the engine rather than here. This only keeps the claim honest:
  // the view no longer holds a bracket scanner of its own (#444).
  {
    const editorstate = readFileSync(new URL("../src/editorstate.ts", import.meta.url), "utf8");
    ok("the editor lints brackets through the engine's answer", /bracketLint/u.test(editorstate));
    ok(
      "and no module of the view computes an analysis",
      !/from "\.\/brackets"/u.test(readFileSync(new URL("../src/compile.ts", import.meta.url), "utf8")),
    );
  }
}
