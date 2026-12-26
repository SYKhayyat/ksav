// A rule for `void`, and a fence that keeps the rule true.
//
// # The finding
//
// This app started 93 `void someAsyncCall()` operations from 59 distinct callees.
// Measured 2026-09-27: **30 of those 59 callees had no `try`, no `catch` and no
// `.catch` anywhere in their bodies.** A `void p()` on a rejecting promise is an
// unhandled rejection — the browser logs it and the writer sees nothing, so
// whatever the handler was halfway through changing stays changed.
//
// None of that made the call sites wrong. `src/watch.ts` is the model of the
// right thing: `try`, a `catch` carrying a comment explaining why a stat that
// throws is not a conflict, and the flag restored in a `finally`. The problem was
// that there was no *rule*, so whether a call site was safe depended on who wrote
// it that day. This file is the rule.
//
// # What is enforced
//
// **1 · No bare fire-and-forget outside the inventory below.** Every `void f(` in
// `src/` is either the approved wrapper, or listed here with the reason it is
// allowed. A new one fails the build until somebody writes down which of the three
// kinds it is — awaited, deliberately not awaited, or cancellable — and that is the
// whole point. The list is meant to stay short, and a new entry has to argue for
// itself.
//
// **2 · Cancellation is not a failure.** Exercised against the real source, loaded
// by Node's own type stripper, because the distinction is the wrapper's entire
// value: a superseded compile reported as a failure teaches writers to ignore the
// status line.

import { check, ok, installChrome } from "./harness.mjs";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { action, isCancellation, cancelled } from "../.tmp-test/asyncaction.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = join(ROOT, "src");

function sources(dir = SRC, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sources(path, out);
    else if (entry.name.endsWith(".ts")) out.push(path);
  }
  return out;
}

/** Every bare `void f(` in the app, as `{file, line, name}`, ignoring comments. */
function bareVoids() {
  const found = [];
  for (const file of sources()) {
    const text = readFileSync(file, "utf8");
    // Line comments and block comments can mention `void f(` in prose — several
    // do, in this file's own neighbourhood — and a fence that fires on its own
    // documentation is a fence people learn to disable.
    const code = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
    for (const line of code.split("\n")) {
      const at = line.indexOf("//");
      const body = at < 0 ? line : line.slice(0, at);
      const m = /\bvoid\s+([a-zA-Z_$][\w$]*)\s*\(/.exec(body);
      // Windows separators, because this key is compared against INVENTORY
      // entries written by hand. `file.slice(ROOT.length)` on a Windows
      // checkout is `\\src\\save.ts`, so every entry missed and this file
      // reported all 36 of them as both unknown and stale — one fault, two
      // failures, on a machine nobody had run it on (#171).
      if (m) found.push({ file: file.slice(ROOT.length).split(path.sep).join("/"), name: m[1] });
    }
  }
  return found;
}

/**
 * The inventory: every callee allowed to be started without being waited for,
 * and why.
 *
 * Three kinds, and the reason is which one — because they fail differently. A
 * caller whose callee is listed here as "reports itself" is relying on that
 * function's own `catch`; one listed as "cancellable" is relying on a
 * cancellation it will never report; one listed as "voidAction" is inside the
 * wrapper and needs no entry at all.
 */
const INVENTORY = {
  // --- the wrapper, and the one bare `void` that is allowed to be bare ------
  "src/asyncaction.ts:action": "the wrapper itself; it is what makes the promise non-rejecting",
  // The same wrapper reached by name in `main.ts`, where the whole promise is a
  // `then` that redraws the chrome. Since the wrapper cannot reject, the `then`
  // is safe and needs nothing else.
  "src/main.ts:action": "the wrapper; `then` on it redraws the chrome and cannot see a rejection",

  // --- handle their own failures, deliberately --------------------------------
  "src/compile.ts:runCompile": "guarded; a superseded compile cancels rather than rejects",
  "src/compile.ts:compileUnfocused": "guarded; the same walk, reached the same way",
  "src/actionsurface.ts:refreshSources": "guarded; reports through troubleSaid and setStatus",
  "src/texpanel.ts:refresh": "guarded; a failed answer is drawn into the panel, and render only builds elements",
  "src/compat.ts:refreshCompat": "guarded; a failed report leaves the panel as it was, and render only builds elements",
  "src/boot.ts:refreshBaseline": "guarded; a stale baseline is a Girsa answer, not a crash",
  "src/noteschooser.ts:runErrand": "guarded; a background errand reports its own failure",
  "src/docswitch.ts:saveNow": "guarded; reports a failed save as a notice, which is the point",
  "src/boot.ts:saveFile": "guarded; same notice path as saveNow",
  "src/panescroll.ts:settleNow": "guarded; settling after a save cannot fail the save",
  "src/actionsurface.ts:takeSnapshot": "guarded; a snapshot that fails leaves the previous one",
  "src/actionsurface.ts:askForMekor": "guarded; asks the OS, and a refusal is an answer",
  "src/girsa.ts:askForMekor": "guarded; asks the OS, and a refusal is an answer",
  "src/noteschooser.ts:fillNotePreview": "guarded; a note that will not preview is left alone",
  // The words of a range (#373) come from the engine's `words` service; a
  // refused ask answers empty rather than rejecting, so these three call sites
  // have nothing to report.
  "src/ksav-lang.ts:wordsOf": "guarded; wordsOf never rejects — a refused ask answers empty",
  // The note-deletion hint's words are the engine's `noteflow` answer now (#444),
  // so `notedelete.ts` is gone and its `void wordsOf` with it. The three sites
  // that replaced it in the noteflow commit:
  "src/edits.ts:ask": "guarded; the shelf asks once and answers with the engine's reply or nothing",
  // The structure commands claim their key and ask the engine (#444).
  "src/editorstate.ts:commandEdit": "guarded; a failed fold-closer ask leaves the brace the writer typed alone",
  "src/editoracts.ts:pumpStructure": "guarded; a failed structural answer is caught and reported through console.warn",
  // The insertion path is the engine's `insertedit` now (#444): `insertSnippet`
  // answers whether anything went in (false on a refusal, which is a status
  // line), and it catches its own failed ask, so every call site that starts it
  // without waiting is safe.
  "src/actionsurface.ts:insertSnippet": "guarded; insertSnippet never rejects — a refusal answers false",
  "src/assets.ts:insertSnippet": "guarded; insertSnippet never rejects — a refusal answers false",
  "src/compartments.ts:insertSnippet": "guarded; a completed note is handed to the one insertion path, which cannot reject",
  "src/destinations.ts:insertSnippet": "guarded; insertSnippet never rejects — a refusal answers false",
  "src/formulas.ts:insertSnippet": "guarded; insertSnippet never rejects — a refusal answers false",
  "src/girsa.ts:insertSnippet": "guarded; insertSnippet never rejects — a refusal answers false",
  "src/macros.ts:insertSnippet": "guarded; insertSnippet never rejects — a refusal answers false",
  "src/reviewpanel.ts:insertSnippet": "guarded; insertSnippet never rejects — a refusal answers false",
  "src/ribbon.ts:insertSnippet": "guarded; insertSnippet never rejects — a refusal answers false",
  "src/rowlists.ts:insertSnippet": "guarded; insertSnippet never rejects — a refusal answers false",
  // The find that lands in a notes box opens the note beside the body box:
  // `revealNoteAt` catches its own failed `noteflow at` ask and leaves the
  // caret where the find put it.
  "src/paneview.ts:revealNoteAt": "guarded; a refused note answer leaves the caret where the find put it",
  "src/rowlists.ts:revealNoteAt": "guarded; a refused note answer leaves the caret where the find put it",
  "src/sectionsetup.ts:insertSnippet": "guarded; insertSnippet never rejects — a refusal answers false",
  "src/shellmenu.ts:insertSnippet": "guarded; insertSnippet never rejects — a refusal answers false",
  // The menu's one batch ask has both handlers: the answer fills the rows and
  // the refusal clears the pending slots. `askOne` goes through `remembered`,
  // which drops the slot on a failed ask and never rejects.
  "src/shellmenu.ts:insertEdit": "guarded; both the answer and the refusal are handled in the menu's one batch ask",
  "src/shellmenu.ts:askOne": "guarded; remembered swallows a failed ask and drops the pending slot",
  "src/smartnav.ts:insertSnippet": "guarded; insertSnippet never rejects — a refusal answers false",
  "src/stylespanel.ts:insertSnippet": "guarded; insertSnippet never rejects — a refusal answers false",
  "src/editorstate.ts:followMarker": "guarded; a refused note lookup falls back to the click's own reveal",
  "src/noteschooser.ts:followIntoNote": "guarded; a refused placement leaves the caret where the insertion put it",
  "src/deferred-editor.ts:noteFlow": "guarded; a failed noteflow answer leaves the lint's offer to write a body alone",
  // The pane redraws went async when the words came from the engine's `words`
  // service (#373): every await inside them is `wordsOf`, which answers empty
  // rather than rejecting, and the rest is DOM they build themselves.
  "src/layout.ts:renderFindPane": "guarded; the words ask answers empty rather than rejecting",
  "src/main.ts:renderFindPane": "guarded; the words ask answers empty rather than rejecting",
  "src/main.ts:renderMarksPane": "guarded; the words ask answers empty rather than rejecting",
  "src/main.ts:renderNotesPane": "guarded; the words ask answers empty rather than rejecting",
  "src/main.ts:renderReviewPanel": "guarded; the words ask answers empty rather than rejecting",
  // The outline ask is wrapped in its own try/catch (`rowlists.ts`): a dropped
  // or failed answer leaves the panel as it was, so the three call sites that
  // start it without waiting are safe.
  "src/main.ts:renderOutline": "guarded; a dropped outline ask leaves the panel unchanged",
  "src/reviewpanel.ts:renderReviewPanel": "guarded; the words ask answers empty rather than rejecting",
  "src/actionsurface.ts:openSpellMenu": "guarded; the menu's own failure path",
  // The extension list moved here in the `main.ts` split; the same call, the
  // same guard, at its new address.
  "src/editorstate.ts:openSpellMenu": "guarded; the menu's own failure path",
  "src/actionsurface.ts:linkifySelection": "guarded; a newer linkify run supersedes this one",
  "src/main.ts:loadRegistries": "guarded; a registry that will not load is reported once",
  "src/save.ts:saveNow": "guarded; the save module's own try/catch and notice",
  // Reached through the same guarded functions as the entries above, at a second
  // address: `boot` starts the first compile rather than going through
  // `scheduleCompile`, and `runCompile` reports through the same path (#224).
  "src/boot.ts:runCompile": "guarded; the compile path cancels a superseded run and reports a real one",
  "src/spellcheck.ts:runSpellCheck": "guarded; a dropped check marks the coverage note rather than a clean page",
  // The dictionary file is written through a callback the caller supplied
  // already wrapped in `.catch(...)` and `setStatus` (`main.ts`'s
  // `adoptDictionary`), so there is nothing left for this call site to report.
  "src/spell.ts:write": "guarded; the supplied callback reports its own failure through setStatus",
  // The box's debounce timer starts `lookup`, whose whole body is a try/catch
  // that shows a failed query through `troubleSaid` in the box itself.
  "src/smartnav.ts:lookup": "guarded; a failed query is shown in the box through troubleSaid",
  // `askTag` answers null on any failed ask, so the two fire-and-forget call
  // sites (`tagselect.ts` itself) only ever see a tag or nothing.
  "src/tagselect.ts:askTag": "guarded; a dropped tag ask answers null rather than rejecting",

  // --- no promise at all ------------------------------------------------------
  // These return a number, a boolean, or nothing. `void f()` on a value that is
  // not a promise discards nothing that can reject, and wrapping one would be
  // noise pretending to be safety. `startFind` and `renumberAll` were on this
  // list and were briefly wrapped; the typechecker said `number` and `boolean`
  // are not `Promise<unknown>`, which is the honest answer.
  // The repairs are the engine's `brackets analyze` answer now (#444), so
  // `healAll` answers a promise and the two callers that fire it without waiting
  // — the lint's own "fix all" action and `healBrackets` — rely on its guard:
  // `analysis()` catches a dropped ask and answers "nothing to repair", so the
  // promise cannot reject. `healOne` is the same guard on the one-click repair.
  "src/bracket-lint.ts:healAll": "guarded; a dropped ask repairs nothing and the promise cannot reject",
  "src/bracket-lint.ts:healOne": "guarded; the same ask as healAll, and a dropped ask dispatches nothing",
  "src/actionsurface.ts:healAll": "guarded; healAll cannot reject, and the `then` only writes the status line",
  "src/bracket-lint.ts:applyBracketList": "guarded; a dropped ask changes nothing — the lists are in the engine's `brackets analyze` answer",
  "src/apparatus-lint.ts:renderAllNotes": "returns the number of dumps added; no promise",
  "src/appheader.ts:undoHere": "a synchronous command that returns a boolean; no promise",
  // moved with the layout scan (wave 5 of #188)
  "src/layout.ts:takeSnapshot": "returns a promise the snapshot module already handles",
  // moved with the boot sequence (wave 4 of #188)
  "src/boot.ts:takeSnapshot": "returns a promise the snapshot module already handles",
  "src/boot.ts:wiring": "guarded; the command dispatcher's own catch handles it",
  "src/appheader.ts:redoHere": "a synchronous command that returns a boolean; no promise",
  "src/girsa.ts:runPoll": "a timer tick, not a promise",
  "src/watch.ts:tick": "try/catch/finally with the reason in a comment — the model for this file",
};


function inventoryIsComplete() {
  const found = bareVoids();
  ok("the sweep found something to sweep", found.length > 0);
  ok("and there are enough of them to be worth a rule", found.length > 20);
  const unknown = found.filter((v) => !Object.hasOwn(INVENTORY, `${v.file}:${v.name}`));
  // The message is the whole point of the failure: whoever adds the next bare
  // `void` is the one who has to answer for it.
  ok(
    `every bare \`void f(\` is accounted for — add ${
      unknown.map((u) => `${u.file}:${u.name}`).join(", ") || "none"
    } to INVENTORY above with its reason, or call voidAction(doing, …)`,
    unknown.length === 0,
  );
}

/**
 * Every menu run table in `main.ts`, as `{table, id, expr}`.
 *
 * `FILE_RUN`, `EXPORT_RUN`, `CHIP_RUN` — the three places where a literal table
 * hands a click a function. They are read from the source rather than exercised
 * because `main.ts` cannot be imported by a test, and the failure this watches
 * for is a *shape*: a handler that returns a promise and is installed as if it
 * returned nothing.
 */
function runTables() {
  // The run tables are spread across the files that own the surfaces they
  // drive: `main.ts` keeps most, and the header's `CHIP_RUN` moved to
  // `appheader.ts` in wave 2 of #188. Scanning one file would have quietly
  // stopped vouching for the chips — which is the failure mode this whole file
  // is about.
  const sourcesWithTables = ["main.ts", "appheader.ts"].map((f) =>
    readFileSync(join(SRC, f), "utf8"),
  );
  const out = [];
  for (const main of sourcesWithTables)
  for (const table of main.matchAll(/const ([A-Z][A-Z_]*_RUN)[^{]*\{([\s\S]*?)\n\s*\};/gu)) {
    for (const line of table[2].split("\n")) {
      // `open: openFile,` … or the shorthand `newDoc,` — one is a reference and
      // one is a call target, and both can be a handler that returns a promise.
      const m = /^\s+(\w+): (.+?),?$/u.exec(line) ?? /^\s+(\w+),$/u.exec(line);
      if (!m) continue;
      out.push({ table: table[1], id: m[1], expr: (m[2] ?? m[1]).replace(/,$/u, "").trim() });
    }
  }
  return out;
}

/** Whether a function of this name is declared `async` somewhere in `src/`. */
function isAsync(name) {
  for (const file of sources()) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/^(?:export )?(?:async )?function (\w+)/gmu)) {
      if (m[1] !== name) continue;
      if (/^(?:export )?async function/u.test(m[0])) return true;
    }
    // `const saveAs = async (…) =>` and `const saveAs = (…) => Promise<…>`
    for (const m of text.matchAll(/^(?:export )?const (\w+) = (async\b|(?:\([^)]*\)|\w+) *:?[^=]*=>[\s\S]{0,40}?Promise)/gmu)) {
      if (m[1] === name) return true;
    }
  }
  return false;
}

/**
 * #125: an asynchronous menu handler is installed through `voidAction`.
 *
 * File ▸ Open and Save As were wired as **bare function references** —
 * `open: openFile`, `saveAs: saveFileAs` — and `menuItem` installs the value as a
 * click handler. `openFile` awaits a native picker, a read, an IndexedDB write and
 * a binding comparison; any of those rejecting is an unhandled promise rejection,
 * and this application's crash handler treats one as a crash. So the two most
 * ordinary items in the File menu could take the writer to the crash panel, while
 * the two imports beside them — which had just been given internal catches —
 * could not.
 *
 * The rule is the one `asyncaction.ts` already states, applied to the tables: a
 * handler that can reject goes through `voidAction`, which reports instead of
 * crashing. This fence reads the tables and asks each entry whether the function
 * it names is `async`, so a **new** async menu item cannot be added unwrapped —
 * which is the sibling-path half of the issue: *"use one approved wrapper rather
 * than relying on each action author to remember a catch."*
 */
function menuHandlersAreWrapped() {
  const rows = runTables();
  ok("the three run tables are in the source", rows.length > 30, `${rows.length} handlers`);
  const checked = [];
  for (const row of rows) {
    // Every identifier in the expression; the ones that name an async function
    // are what the wrapper has to be around, whichever shape the expression has.
    const named = [...row.expr.matchAll(/([a-zA-Z_$][\w$]*)/gu)].map((m) => m[1]);
    const callee = named.reverse().find((n) => isAsync(n));
    if (!callee) continue;
    checked.push(`${row.table}.${row.id} → ${callee}`);
    ok(
      `${row.table}.${row.id} runs async ${callee}() through voidAction`,
      /(?:voidAction|\baction)\(/u.test(row.expr),
      row.expr,
    );
  }
  // The fence has to have something to bite on: if the scan stopped recognising
  // async declarations it would pass on every table and prove nothing.
  ok("and the scan found the async handlers it must vouch for", checked.length > 8, checked.length);
}

function inventoryHasNotRotted() {
  // An entry for a callee that no longer exists is a lie in a file whose job is
  // to say what is accounted for: it tells the next reader a call site is
  // handled when the call site is gone, and it hides that the rule was never
  // updated.
  const live = new Set(bareVoids().map((v) => `${v.file}:${v.name}`));
  const stale = Object.keys(INVENTORY).filter((k) => !live.has(k));
  ok(
    `no INVENTORY entry names a \`void\` that is gone (${
      stale.join(", ") || "none"
    }) — delete them, or the next reader is misled`,
    stale.length === 0,
  );
}

function everyReasonIsAReason() {
  const shrug = Object.entries(INVENTORY).filter(
    ([, why]) =>
      why.length < 20 ||
      !/\btry\b|guarded|wrapper|cancellable|synchronous|already handles|not a promise|no promise/.test(why),
  );
  ok(
    `every INVENTORY entry gives a reason, not a shrug (${
      shrug.map(([k]) => k).join(", ") || "none"
    })`,
    shrug.length === 0,
  );
}

// ---- the wrapper itself, through the real module and the real status bar ----

const statusText = () => globalThis.document.getElementById("status").textContent;
const statusClass = () => globalThis.document.getElementById("status").className;
const statusTitle = () => globalThis.document.getElementById("status").title;

export async function run() {
  menuHandlersAreWrapped();
  inventoryIsComplete();
  inventoryHasNotRotted();
  everyReasonIsAReason();

  // A rejected action is reported, through the diagnostic this app already has
  // and into the status bar a writer actually reads.
  {
    installChrome();
    await action("save_file", () => Promise.reject(new Error("EACCES")));
    ok("a rejected action says something", statusText().length > 0);
    ok("and marks it an error in the status line", statusClass() === "err");
    ok("and offers the machine's string on hover", statusTitle().includes("EACCES"));
  }

  // A cancellation says nothing at all: a superseded compile is the app working,
  // and reporting it would teach writers to stop reading the status line.
  {
    installChrome();
    for (const e of [{ name: "AbortError" }, { name: "TimeoutError" }, cancelled()]) {
      await action("compile", () => Promise.reject(e));
    }
    check("a cancelled action is silent", statusText(), "");
    check("and leaves the status line unmarked", statusClass(), "");
  }

  // The shape that crosses a worker boundary and so is not `instanceof
  // DOMException` at all — the one that would silently start reporting every
  // supersession as a failure.
  {
    ok(
      "a DOMException from a worker is still a cancellation",
      isCancellation({ name: "AbortError", message: "This operation was aborted" }),
    );
  }

  // And the false positives, which is where the first version of this file was
  // wrong: a message that merely *contains* "cancelled" is a real failure.
  {
    for (const e of [
      new Error("boom"),
      { name: "Error", message: "cancelled the subscription" },
      { message: "cancelled" },
      null,
      undefined,
      42,
      "AbortError",
    ]) {
      ok(
        `${JSON.stringify(e) ?? String(e)} is a failure, not a cancellation`,
        !isCancellation(e),
      );
    }
  }

  // The wrapper must not invent a second answer to "what failed in the writer's
  // words" — `diagnostics.ts` opens by refusing exactly that shape.
  {
    const src = readFileSync(join(SRC, "asyncaction.ts"), "utf8");
    ok("the wrapper reports through troubleSaid", /troubleSaid/.test(src));
    ok("and distinguishes cancellation", /isCancellation/.test(src));
    ok(
      "and writes no failure sentence of its own",
      !/String\(e\)\}?\s*[-·]|failed ·/.test(src),
    );
  }
}
