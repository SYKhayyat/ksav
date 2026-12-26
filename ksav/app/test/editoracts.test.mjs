// The structure commands: what the menu, the keymap and the ribbon actually do.
//
// These thirteen functions were `main.ts`'s (wave 6 of #188) and they are the
// leaf layer of `installHooks`'s dependency graph — nothing here needed another
// main-local, which is why it could move with no seam at all. Their rules are
// the engine's `commandedit` and `listedit` now (#444): `editorcommands.ts` is
// deleted and `editoracts.ts` is the command half — it claims the key, asks the
// service, and dispatches what the answer carries.
//
// The assertions are about the two things that are easy to get wrong and
// invisible afterwards: where the caret lands after a command edits the
// document, and whether a command that did nothing says so.

import { check, ok, notOk, fakeView } from "./harness.mjs";
import { stubEdits, settledEdits } from "./fakeedits.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import { readFileSync } from "node:fs";
import { dirOf } from "../tools/paths.mjs";
import path from "node:path";

const SRC = path.resolve(dirOf(import.meta.url), "..", "src");
const EC = readFileSync(path.join(SRC, "editoracts.ts"), "utf8");
const stripComments = (s) =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.replace(/\/\/.*$/, ""))
    .join("\n");
const CODE = stripComments(EC);

export async function run() {
  const mod = await import("../.tmp-test/editoracts.mjs");
  const wasView = runtime.view;

  for (const name of [
    "applyHiding",
    "insertFold",
    "hideBlockHere",
    "hideLineHere",
    "hiddenBreak",
    "makeListHere",
    "addContentsHere",
    "replaceAll",
    "foldToLevel",
    "foldListsToDepth",
    "runStructureAction",
    "entityAct",
  ]) {
    check(`editoracts exports ${name}`, typeof mod[name], "function");
  }

  // ---- every rule is the engine's ------------------------------------------
  //
  // Each command asks its service with the arguments the engine documents, and
  // applies the answer. The rules themselves are `engine/src/edits.rs`.
  for (const [what, service, op] of [
    ["insertFold", "commandEdit", "fold"],
    ["hideBlockHere", "commandEdit", "hide-block"],
    ["hideLineHere", "commandEdit", "hide-lines"],
    ["makeListHere", "listEdit", "make"],
    ["addContentsHere", "commandEdit", "add-contents"],
    ["foldToLevel", "commandEdit", "fold-sections"],
    ["foldListsToDepth", "commandEdit", "fold-lists"],
  ]) {
    ok(
      `${what} asks the engine's ${service} \`${op}\``,
      new RegExp(`function ${what}\\([\\s\\S]{0,900}?${service}\\(doc, "${op}"`).test(CODE),
    );
  }
  ok(
    "entityAct asks the engine which entity is at the caret",
    /entityAct[\s\S]{0,700}?commandEdit\(doc, "entity-at"/.test(CODE),
  );

  // ---- where the caret lands ----------------------------------------------
  //
  // `applyHiding` replaces a range and puts the selection where the engine
  // computed it. That is the whole point of the answer carrying `select`: a
  // hiding command that left the caret at the edit's start would drop the writer
  // at the top of the hidden region every time.
  ok(
    "applyHiding uses the selection the module computed, not the edit's start",
    /selection:\s*\{\s*anchor:\s*edit\.select\[0\],\s*head:\s*edit\.select\[1\]\s*\}/.test(CODE),
  );

  // A hidden break places the caret *after* its own closer, on the new line, so
  // what is typed next joins the text that follows rather than the marker.
  ok(
    "a hidden break leaves the caret after the closer",
    /anchor:\s*sel\.from\s*\+\s*text\.length/.test(CODE),
  );

  // Every command that changes the document recompiles it; a silent edit would
  // leave the preview showing the previous text.
  //
  // The recompile is looked for in the function's own body, not in a character
  // window after its name: `hiddenBreak`'s call sits half a thousand characters
  // past its `function` line, and a window wide enough to span that could just
  // as well match the next function's call (#516).
  const bodyOf = (name) => {
    const start = CODE.indexOf(`function ${name}(`);
    const open = start < 0 ? -1 : CODE.indexOf("{", start);
    if (open < 0) return null;
    let depth = 0;
    for (let i = open; i < CODE.length; i++) {
      if (CODE[i] === "{") depth++;
      else if (CODE[i] === "}" && --depth === 0) return CODE.slice(open, i + 1);
    }
    return null;
  };
  for (const cmd of ["applyHiding", "replaceAll", "hiddenBreak"]) {
    const body = bodyOf(cmd);
    ok(`${cmd} asks for a recompile`, body !== null && body.includes("scheduleCompile()"));
  }

  // ---- and it says so when there is nothing to do --------------------------
  //
  // Both "already a list" and "nothing to make a list from" are different
  // sentences, and both are `warn` — a command that quietly did nothing is the
  // failure the writer reports as "the button is broken".
  ok("makeListHere distinguishes the two reasons", /why\.alreadyAList/.test(CODE) && /why\.nothingToList/.test(CODE));
  ok("addContentsHere says when the contents already exist", /why\.contentsAlready/.test(CODE));
  ok("...and warns rather than silently returning", /setStatus\(t\("why\.contentsAlready"\),\s*"warn"\)/.test(CODE));
  ok(
    "folding to a depth reports when there is nothing to fold",
    /setStatus\(\s*effects\.length\s*\?/.test(CODE) && /t\("noHeadings"\)/.test(CODE),
  );

  // ---- the move did not smuggle the shell in ------------------------------
  //
  // If this file needed a `wire…` seam, it was not the leaf layer it looked like
  // and `installHooks` cannot be moved next.
  notOk("editoracts takes no wiring seam", /\bwire[A-Z]\w*\(/.test(CODE));
  notOk("editoracts does not import main", /from\s+"\.\/main"/.test(CODE));

  // ---- an answer about a text the writer has typed past is dropped ---------
  {
    const v = fakeView("שלום\nעולם", 0);
    runtime.setView(v);
    let resolve;
    const answer = new Promise((r) => (resolve = r));
    const edits = stubEdits({ commandEdit: () => answer });
    try {
      ok("the command claims its key", mod.hideLineHere());
      v.dispatch({ changes: { from: 0, to: 0, insert: "X" } });
      resolve({ text: "// שלום", from: 0, to: 5, select: [0, 5] });
      await settledEdits();
      check("the stale hiding edit is not dispatched", v.text(), "Xשלום\nעולם");
    } finally {
      edits.restore();
    }
  }
  runtime.setView(wasView);
}
