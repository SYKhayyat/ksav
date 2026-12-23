// Starting a count again — for the notes and for the numbers a siman carries.
//
// The rules themselves are the engine's `numbering` service now (#442):
// `restart_level` and `restarts` in `engine/src/docmodel.rs`, with the
// behaviour asserted there against the document text. What is left in the view
// is the wiring around those answers: the document is watched rather than the
// gesture, the wait is long enough not to fight a writer mid-numeral, two
// refusals protect an edit in progress, and the report can be switched off.

import { check, ok } from "./harness.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { dirOf } from "../tools/paths.mjs";

const SRC = path.join(dirOf(import.meta.url), "..", "src");
const MAIN = readFileSync(path.join(SRC, "main.ts"), "utf8");
const SETTINGS_DRAWER = readFileSync(path.join(SRC, "settingsdrawer.ts"), "utf8");
// Wave 4 of the split moved the series machinery (`scheduleRenumber`,
// `renumberNow`) into `numbering-lint.ts`; these two reads are the split's
// halves — the shell's change path, and the machinery itself.
const NL = readFileSync(path.join(SRC, "numbering-lint.ts"), "utf8");
const PRELUDE = readFileSync(
  path.join(dirOf(import.meta.url), "..", "..", "engine", "typst", "ksav.typ"),
  "utf8",
);

export async function run() {
  // --------------------------------------- one mechanism, said in one place

  {
    // The claim the handoff asked for, and the only way to hold it from here:
    // the two commands the engine reads are the two the prelude reads, spelled
    // the same. A second vocabulary for the same idea is the shape this
    // repository keeps producing and the reason the sweep exists.
    for (const cmd of ["התחל_מספור", "המשך_מספור", "הגדרות_מספור"]) {
      check(`the prelude knows ${cmd}`, PRELUDE.includes(`#let ${cmd}(`), true);
    }
    check("...and the level is spelled the same on both sides", PRELUDE.includes("אפס_לפי:"), true);
  }

  // ------------------------------------------ delete and move, at last

  {
    // > *"Renumber automatically on delete and on move."*
    //
    // Neither is an insertion, so neither has a moment where this application
    // is asked a question: a writer deletes a siman by selecting it and
    // pressing a key, and drags one by cut and paste. The document is watched
    // instead of the gesture — which is also the honest shape for a sefer
    // opened from a file, or edited by somebody else, or merged.
    check("the document is watched, not the gesture", /scheduleRenumber\(\);/.test(MAIN), true);
    check(
      "...on every change",
      /if \(u\.docChanged\)[\s\S]{0,1600}scheduleRenumber\(\)/.test(MAIN),
      true,
    );
    check(
      "...and the wait is long enough not to fight a writer mid-numeral",
      /RENUMBER_DEBOUNCE_MS = 1000/.test(NL),
      true,
    );
  }

  {
    // Two refusals, both about not fighting the writer: a selection over a
    // number being rewritten is an edit in progress, and a caret inside one is
    // somebody typing that numeral — the one case where the document is out of
    // order on purpose.
    check(
      "an edit in progress is left alone",
      /function renumberNow\(\)[\s\S]{0,900}sel\.from <= n\.to && sel\.to >= n\.from/.test(NL),
      true,
    );
    check(
      "...and it can be switched off",
      /function renumberNow\(\)[\s\S]{0,400}settings\.renumberAuto === false/.test(NL),
      true,
    );
    // Software that rewrites the writer's own characters and says nothing is
    // software the writer cannot trust, however right it is.
    check(
      "and it says that it happened",
      /function renumberNow\(\)[\s\S]{0,1200}settings\.renumberReport !== false[\s\S]{0,120}renumbered/.test(
        NL,
      ),
      true,
    );
    check("both are rows in the settings", /checkRow\("renumberAuto", "renumberAuto"\)/.test(SETTINGS_DRAWER), true);
    check(
      "...and reporting is its own question",
      /checkRow\("renumberReport", "renumberReport"\)/.test(SETTINGS_DRAWER),
      true,
    );
    ok(
      "the repair asks the engine's numbering service through the async action wrapper",
      /voidAction\("general", renumberNow\)/.test(NL),
    );
  }
}
