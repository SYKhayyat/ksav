// The fences, shown red on demand (#371).
//
//   node test/mutants.mjs          # every mutant, in order
//   node test/mutants.mjs grammar  # the ones whose fence id matches
//   node test/mutants.mjs grammar --apart  # the same, in a copy of the repo
//   node test/mutants.mjs --list   # the ids this run would apply, and nothing else
//   KSAV_MUTANTS_SHARD=2/4 node test/mutants.mjs  # every fourth one, for a CI matrix
//
// # One rebuild per mutant, not two
//
// A mutant that changes the built application (`rebuild: "build:wasm"` or
// `"build:engine"`) used to rebuild after itself as well: the restore put the
// source back, the bundle built into `dist/` no longer matched it, and every
// browser fence refuses a stale build. So each such mutant paid for the same
// build twice, and the engine ones paid it on a cold Typst target — the mutation
// run was 32 of the editor job's 37 minutes, almost all of it relinking.
//
// The build that is already there is what gets put back instead: it is moved
// aside before the mutant's own build and moved back after the source is
// restored. Same bytes, same timestamps — a rename, not a copy, so a 3 MB bundle
// costs nothing to keep.
//
// `--apart` copies the repository (rsync, without .git, node_modules or the
// engine's target) to $TMPDIR/ksav-mutants and runs there, so a check can run in
// the real tree at the same time: a mutant edits `src/` and rebuilds `dist/`,
// and a check running beside it in place would measure the mutation. Two
// `--apart` runs still share the one copy and must not overlap.
//
// # Why a runner and not a promise
//
// Every fence in this repository carries a `# mutants:` header saying what would
// make it red, and those claims were **written by hand and verified once**. Three
// of them were verified on 2026-12-13 by somebody creating `src/probe-esc.ts`,
// running the check, seeing red and deleting the file — and nothing keeps the
// claim true afterwards. A fence that quietly stops being able to go red is the
// one failure mode this whole plan is built to avoid: a green tick that means
// nothing, and no signal when it starts meaning nothing.
//
// So the claims are executable now. A mutant is a small edit — a file added, a
// line replaced, a document moved — applied to the working tree, followed by the
// fence's own command, and expected to **fail**. A mutant that survives is a
// fence that cannot go red, and it fails this run.
//
// # Safety
//
// The runner edits the working tree, which is the only way to mutate a fence
// without pretending a copy of the repository. So:
//
//   - every touched path is checked with `git status` first, and the mutant is
//     **skipped loudly** rather than applied on top of somebody's work;
//   - a mutant whose target line is gone from the code is **red** (#473): it
//     tests nothing until somebody aims it again;
//   - the original bytes are held in memory and written back in a `finally`, so
//     an interrupted run does not leave a repository with `src/probe-esc.ts` in
//     it; a file that was added is deleted;
//   - a mutant that leaves a file behind fails the run, which is how the restore
//     is checked and not assumed.
//
// # What it costs
//
// Fifteen mutants, each one fence's own run — a few seconds each. That is
// cheap enough to run on every push rather than nightly, which is the deviation
// from `TEST-PLAN.md` step 10: a nightly fence is a fence nobody looks at on the
// day it breaks.

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, renameSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dirOf } from "../tools/paths.mjs";
import { isMain } from "../tools/generated.mjs";
import { takeHeavySync } from "./rules/budget.mjs";

const HERE = dirOf(import.meta.url);
const APP = path.resolve(HERE, "..");

if (process.argv.includes("--apart") && !process.env.KSAV_MUTANT_APART) {
  const root = path.resolve(APP, "../..");
  const copy = path.join(process.env.TMPDIR || tmpdir(), "ksav-mutants");
  // --delete leaves the excluded paths alone, so the copy keeps its own
  // node_modules link and its own engine target between runs.
  execFileSync("rsync", ["-a", "--delete", "--exclude=/.git", "--exclude=/ksav/app/node_modules",
    "--exclude=/ksav/engine/target", `${root}/`, `${copy}/`], { stdio: "inherit" });
  const app = path.join(copy, "ksav/app");
  if (!existsSync(path.join(app, "node_modules"))) symlinkSync(path.join(APP, "node_modules"), path.join(app, "node_modules"));
  // The release engine, as a copy: a `build:engine` mutant overwrites the
  // copy's binary, never the real one.
  const engine = path.join(root, "ksav/engine/target/release/ksav");
  if (existsSync(engine)) {
    const into = path.join(copy, "ksav/engine/target/release");
    mkdirSync(into, { recursive: true });
    copyFileSync(engine, path.join(into, "ksav"));
    const t = statSync(engine);
    utimesSync(path.join(into, "ksav"), t.atime, t.mtime);
  }
  const args = process.argv.slice(2).filter((a) => a !== "--apart");
  const r = spawnSync(process.execPath, [path.join(app, "test/mutants.mjs"), ...args], {
    cwd: app, stdio: "inherit", env: { ...process.env, KSAV_MUTANT_APART: copy },
  });
  process.exit(r.status ?? 1);
}

/**
 * A README claim, doubled — read off the page so the mutant does not carry its
 * own copy of a number the page derives.
 *
 * This was `more than 100 binaries`, a literal that had to be edited whenever
 * the README floor moved: a prose-count fence one level down from the ones the
 * documentation test sweeps. The claim is found where it is written.
 */
const ROOT_README = readFileSync(path.join(APP, "..", "..", "README.md"), "utf8");
function doubledClaim(text, fact, unit) {
  const re = new RegExp(`(\\d{1,3}(?:,\\d{3})+|\\d+)(\\*{0,2}<!--=${fact}-->)( ${unit})?`, "u");
  const m = re.exec(text);
  if (!m) return { from: `no ${fact} marker in the README`, to: "" };
  const n = Number(m[1].replace(/,/g, ""));
  const shown = m[1].includes(",") ? (n * 2).toLocaleString("en-US") : String(n * 2);
  return { from: m[0], to: m[0].replace(m[1], shown) };
}
const DOC_MARKED = doubledClaim(ROOT_README, "bindings", "bindings");

/**
 * The mutants.
 *
 * `fence` is the file whose ability to go red is being tested — the id in this
 * list is what `--` filters on. `run` is the fence's own command, and `steps` are
 * applied in order: `add` a file, `replace` text in one, `move` one aside.
 *
 * Each `why` says what a writer would see if the fence could not see it, because
 * that is the sentence that decides whether the mutant is worth keeping.
 */
export const MUTANTS = [
  {
    id: "documentation-marked-count-disagrees",
    fence: "documentation",
    why: "a marked count in the README is not what its fact measures, and the generated-count fence does not go red",
    run: ["node", "test/run.mjs", "documentation"],
    steps: [{ replace: "../../README.md", from: DOC_MARKED.from, to: DOC_MARKED.to }],
  },
  {
    id: "writer-note-typed-collapses",
    fence: "writer",
    why: "a note typed by hand in the writer collapses as its brackets close, and the words meant for it land outside it",
    run: ["node", "test/run.mjs", "writer.test"],
    steps: [{ replace: "src/ksav-lang.ts", from: " && !around.typing(s.from, nb.closed ? nb.to : text.length + 1)) {", to: ") {" }],
  },
  {
    id: "writer-note-forwarded-counts",
    fence: "writer",
    why: "a note typed in another box shows its markup in the body",
    run: ["node", "test/run.mjs", "writer.test"],
    steps: [{ replace: "src/ksav-lang.ts", from: "!tr.annotation(forwardedEdit) && ", to: "" }],
  },
  {
    id: "grammar-escape-set",
    fence: "grammar",
    why: "a module writes its own copy of the markup escape set instead of asking the engine, and the escape set then drifts from the one the engine uses",
    run: ["node", "test/run.mjs", "grammar"],
    steps: [
      {
        add: "src/probe-esc.ts",
        content:
          '// a hand-written copy of what `engine.gen` publishes\nexport const ESCAPES = "#[]$*_<>@";\n',
      },
    ],
  },
  {
    id: "grammar-offering-list",
    fence: "grammar",
    why: "a fourth command list is declared in a file that is not one of the six tables the engine offers, so the vocabulary has a second home",
    run: ["node", "test/run.mjs", "grammar"],
    steps: [
      {
        add: "src/probe-list.ts",
        content:
          '// four command names nobody declared\nexport const OTHERS = ["הגדרות_טקסט_הערות", "הגדרות_סימונים", "הגדרות_ציון", "הגדרות_גמרא"];\n',
      },
    ],
  },
  {
    id: "boundary-reader",
    fence: "boundary",
    why: "one more module starts reading the document's grammar in the view, which is the debt the ratchet exists to stop growing",
    run: ["node", "test/run.mjs", "boundary"],
    steps: [
      {
        add: "src/probe-reader.ts",
        content: 'import { scan } from "./spans";\nexport const n = () => scan("").nodes.length;\n',
      },
    ],
  },
  {
    id: "boundary-debt-without-service",
    fence: "boundary",
    why: "the debt list names a module and no service answers it, so a view module is allowed to answer for the grammar with nothing behind it",
    run: ["node", "test/run.mjs", "boundary"],
    steps: [
      {
        replace: "test/boundary.test.mjs",
        from: '    file: "spans",\n    service: "scan",',
        to: '    file: "spans",\n    service: null,',
      },
    ],
  },
  {
    id: "incremental-compile-per-keystroke",
    fence: "incremental",
    why: "the compile debounce is zero, so a burst of typing lays the document out once per keystroke — the writer pays a full layout for every character",
    run: ["node", "test/rules/incremental.mjs"],
    // The default pattern is `<fence>.test.mjs`, and this fence is a rule: its red
    // is `✗ incremental · …`. Without this line the mutant "survives" a red it
    // caused, which is the same false green the runner exists to prevent.
    red: /✗ incremental · a burst of typing asks for at most 1 layout/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [
      {
        replace: "src/compile.ts",
        from: 'const delay = settings.previewDelay === "relaxed" ? 1200 : 250;',
        to: 'const delay = 0;',
      },
    ],
  },
  {
    id: "undoable-the-document-has-no-history",
    fence: "undoable",
    why: "every document's state is built without a history: every operation lands, every Ctrl+Z is a silent no-op — #447's dead undo as a property of the editor rather than of one box",
    run: ["node", "test/rules/undoable.mjs"],
    // A rule fence's red is `✗ undoable · …`, not `undoable.test.mjs`.
    red: /✗ undoable · .* · one undo puts the text back exactly/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [
      {
        // Two narrower mutants survived, and both are worth writing down: removing
        // CodeMirror's `historyKeymap` (editorstate.ts:197) and stubbing the app's
        // undo action (`actionsurface.ts:146`) each left the writer able to undo,
        // so neither is *the* path a Ctrl+Z takes (#448 lists the duplication).
        // This mutant removes the thing they both call.
        replace: "src/runtime.ts",
        from: "export function historyExtension(): Extension {\n  return history();",
        to: "export function historyExtension(): Extension {\n  return (void history, []);",
      },
    ],
  },
  {
    id: "interference-a-layout-is-never-asked-for",
    fence: "interference",
    why: "the debounced layout is skipped entirely, so the page keeps showing the text the writer has already undone — the " +
      "state `interference` measures as 'a layout is produced for the text left on screen'",
    run: ["node", "test/rules/interference.mjs"],
    red: /✗ interference · undo during a compile · a layout is produced for the text left on screen/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [
      {
        replace: "src/compile.ts",
        from: "export function scheduleCompile() {\n  clearTimeout(timer);",
        to: "export function scheduleCompile() {\n  if (timer) return; // mutant: the layout is never asked for again\n  clearTimeout(timer);",
      },
    ],
  },
  {
    id: "owners-a-question-names-a-module-that-is-not-there",
    fence: "owners",
    why: "a question names a module nobody can find, so the table has already drifted from the tree it describes — a stale claim in the list that decides what the client owns",
    run: ["node", "test/rules/owners.mjs"],
    red: /✗ owners · every module a question names exists/u,
    // The first cross-check (every model module names a question) is listed under
    // #446, so a mutation that makes *it* fail is reported as expected and would
    // "survive". A mutant has to break a check that is green today: this one puts a
    // module that does not exist into a question's answer.
    steps: [
      {
        replace: "test/rules/ownership.mjs",
        from: "export const QUESTIONS = [",
        to: 'export const QUESTIONS = [\n  { question: "probe: is this module there", engine: null, exposed: true, view: ["nosuchmodule.ts decides it"], issue: 1 },',
      },
    ],
  },
  {
    id: "readers-a-new-reader-arrives",
    fence: "readers",
    why: "a new module reads the document and draws nothing, and nobody classified it — which is the door the model used to arrive through unannounced",
    run: ["node", "test/rules/readers.mjs"],
    red: /✗ readers · every module that reads the document is classified here/u,
    steps: [
      {
        add: "src/probe-reader.ts",
        content: 'import { scan } from "./spans";\nexport const notes = (text: string) => scan(text).nodes.filter((n) => n.name === "הערה").length;\n',
      },
    ],
  },
  {
    id: "owners-service-the-engine-lacks",
    fence: "owners",
    why: "a question is answered by a service name no services.rs row declares, so the claim 'the core answers this' is a sentence and not a fact",
    run: ["node", "test/rules/owners.mjs"],
    red: /✗ owners · whether a word is one the lexicon knows · the core answers it/u,
    steps: [
      {
        // The questions moved into `test/rules/ownership.mjs` (one table, two fences),
        // and this mutant kept pointing at the file it used to live in: it reported
        // "does not exist" and was counted as skipped — a guard that had stopped
        // guarding, found by the whole gate on 2026-12-15.
        replace: "test/rules/ownership.mjs",
        from: '    question: "whether a word is one the lexicon knows",\n    engine: "spell",',
        to: '    question: "whether a word is one the lexicon knows",\n    engine: "lexicon",',
      },
    ],
  },
  {
    id: "owners-core-decides-looks",
    fence: "owners",
    why: "the engine starts carrying CSS, so a second GUI inherits this one's look and the core is no longer reusable",
    run: ["node", "test/rules/owners.mjs"],
    red: /✗ owners · the core carries no a CSS class name/u,
    steps: [{ replace: "../engine/src/knobs.rs", from: "//! ", to: "//! <div class=\"pane\">\n//! " }],
  },
  {
    id: "minigui-imports-the-app",
    fence: "minigui",
    why: "the 'second GUI' starts importing the app's own source, which is the thing that made it a proof",
    run: ["node", "test/rules/minigui.mjs"],
    red: /✗ minigui · the page imports nothing from the app/u,
    needs: ["KSAV_CHROMIUM"],
    steps: [{ replace: "../tools/minigui/index.html", from: "<script>", to: '<script>import "../../app/src/api.ts";' }],
  },
  {
    id: "services-service-nobody-asks",
    fence: "services",
    why: "a service the engine declares reaches no client call, which is the registry's own failure mode: a capability built and never wired",
    run: ["node", "test/run.mjs", "services"],
    steps: [
      {
        replace: "test/services.test.mjs",
        from: "  [\n    \"tex\",\n    (b) => b.tex(\"status\"),",
        to: "  [\n    \"tex-status\",\n    (b) => b.tex(\"status\"),",
      },
    ],
  },
  {
    id: "typfile-compact-carries-the-prelude",
    fence: "typfile",
    why: "the compact branch of /assemble is taken for nobody, so the 'small' export inlines the 528 KB prelude like the whole one — UAT 22's complaint, back",
    run: ["node", "test/rules/typfile.mjs", "synth-tiny"],
    red: /✗ typfile · synth-tiny · the compact file is the document plus a header/u,
    rebuild: "build:engine",
    steps: [
      {
        replace: "../engine/src/wire.rs",
        from: "    let (source, prelude) = if compact {",
        to: "    let (source, prelude) = if compact && false {",
      },
    ],
  },
  {
    id: "popups-pane-menu-off-the-window",
    fence: "popups",
    why: "the pane menu is anchored at its button and never clamped, so on the right-hand box it opens past the right edge — a menu that pane never has",
    run: ["node", "test/rules/popups.mjs", "pane-menu"],
    red: /✗ popups · pane-menu at 1440×900/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [
      {
        replace: "src/panemenu.ts",
        from: "  const left = Math.max(pad, Math.min(anchor.left, window.innerWidth - size.width - pad));",
        to: "  const left = anchor.left;",
      },
    ],
  },
  // `boundary-converter-grows` stood here until #442: it wrote a fourth dialect
  // into `src/docx.ts`, the one converter left in the view. `docx.ts` is deleted
  // with Word import in the engine (`engine/src/docx.rs`) and `boundary`'s
  // CONVERTERS list is empty, so there is no file left for a converter to grow
  // in. `boundary-direction-guessed-twice` below still holds the other half of
  // the fence.
  {
    id: "boundary-direction-guessed-twice",
    fence: "boundary",
    why: "a second answer to the direction of the prose appears beside the engine's `direction` service, so there are two guesses at one question and only one of them is #404's",
    run: ["node", "test/run.mjs", "boundary"],
    steps: [
      {
        replace: "src/docs.ts",
        from: "export async function inferredDir(body: string): Promise<\"rtl\" | \"ltr\"> {",
        to: [
          "/** Which way the prose runs: a second answer beside the engine's. */",
          "export function mostlyHebrew(text: string): boolean {",
          "  const hebrew = (text.match(/[\\u0590-\\u05FF]/gu) ?? []).length;",
          "  return hebrew > text.length / 20;",
          "}",
          "",
          "export async function inferredDir(body: string): Promise<\"rtl\" | \"ltr\"> {",
        ].join("\n"),
      },
    ],
  },
  {
    id: "previewboot-no-view-state",
    fence: "previewboot",
    why: "a window whose only box is a preview has no editor to ask, and asking it threw inside boot — which came back as an empty toolbar, a Hebrew interface over an English setting, and a status line saying the operation failed (#385)",
    run: ["node", "test/run.mjs", "previewboot"],
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [
      {
        replace: "src/layout.ts",
        from: "state: runtime.view ? runtime.view.state : null,",
        to: "state: runtime.view!.state,",
      },
    ],
  },
  {
    id: "generated-wrong-length",
    fence: "generated",
    why: "the length rule compares the engine's own answer with itself instead of with the text that was sent, so a truncated document reads as correct",
    run: ["node", "test/rules/generated.mjs"],
    red: /\d+ red/u,
    steps: [
      {
        replace: "test/rules/generated.mjs",
        from: "const limit = doc.text.length; // UTF-16 units, which is what the wire speaks",
        to: "const limit = doc.text.length + 1; // UTF-16 units, which is what the wire speaks",
      },
    ],
    // The engine is not on every machine (the editor job has none), so this one
    // is skipped, out loud, where there is no binary.
    needs: ["../engine/target/release/ksav"],
  },
  {
    id: "corpus-missing-row",
    fence: "corpus",
    why: "a document is in the corpus folder and nothing records where it came from, so nobody can tell a real sefer from a fixture",
    run: ["node", "test/rules/corpus.mjs"],
    red: /✗|FAIL/u,
    steps: [{ dropLine: "test/rules/corpus/SOURCES.md", matching: "`synth-tiny.org`" }],
  },
  {
    id: "corpus-moved-document",
    fence: "corpus",
    why: "a corpus document is deleted and every check goes on passing, so the population shrinks silently",
    run: ["node", "test/rules/corpus.mjs"],
    red: /✗|FAIL/u,
    steps: [{ move: "test/rules/corpus/synth-tiny.org", to: "test/rules/corpus/synth-tiny.org.moved" }],
  },
  {
    id: "uatlive-plain-break-marker",
    fence: "uatlive",
    why: "the plain-text export leaves a backslash for a forced break, so UAT 20 comes back for the spelling #129 fixed",
    run: ["node", "test/rules/uatlive.mjs"],
    red: /✗ uatlive/u,
    rebuild: "build:engine",
    steps: [{ replace: "../engine/src/docformat.rs", from: String.raw`(Dialect::Plain, "linebreak") => "\n",`, to: String.raw`(Dialect::Plain, "linebreak") => "\\\n",` }],
  },
  {
    id: "exports-plain-drops-note",
    fence: "exports",
    why: "the plain-text export drops what a note says, and a writer's .txt is missing every note with no sign of it",
    run: ["node", "test/rules/exports.mjs"],
    red: /✗ exports/u,
    rebuild: "build:engine",
    steps: [{ replace: "../engine/src/docformat.rs", from: String.raw`Dialect::Plain => format!(" ({text})"),`, to: String.raw`Dialect::Plain => format!(""),` }],
  },
  {
    id: "exports-markdown-short-a-note",
    fence: "exports",
    why: "the Markdown export writes one definition fewer than it cites, so the last note points at nothing",
    run: ["node", "test/rules/exports.mjs"],
    red: /✗ exports/u,
    rebuild: "build:engine",
    steps: [
      {
        replace: "../engine/src/docformat.rs",
        from: [
          "            .enumerate()",
          "            .map(|(k, n)| {",
        ].join("\n"),
        to: [
          "            .enumerate()",
          "            .take(collected.len().saturating_sub(1))",
          "            .map(|(k, n)| {",
        ].join("\n"),
      },
    ],
  },
  {
    id: "exports-plain-keeps-heading-command",
    fence: "exports",
    why: "the plain-text export writes a heading as ksav spells it, `#כותרת1[…]`, and the writer's .txt shows markup",
    run: ["node", "test/rules/exports.mjs"],
    red: /✗ exports/u,
    rebuild: "build:engine",
    steps: [
      {
        replace: "../engine/src/docformat.rs",
        from: [
          "            Dialect::Org => format!(\"\\n\\n{} {}\\n\\n\", \"*\".repeat(level.max(1) as usize), text),",
          "            Dialect::Plain => format!(\"\\n\\n{text}\\n\\n\"),",
        ].join("\n"),
        to: [
          "            Dialect::Org => format!(\"\\n\\n{} {}\\n\\n\", \"*\".repeat(level.max(1) as usize), text),",
          "            Dialect::Plain => format!(\"\\n\\n#כותרת{level}[{text}]\\n\\n\"),",
        ].join("\n"),
      },
    ],
  },
  {
    id: "fileactions-download-never-clicked",
    fence: "fileactions",
    why: "in a browser without the save picker (Firefox, Safari) every export builds its file and never downloads it, so the writer presses Export and gets nothing",
    run: ["node", "test/rules/fileactions.mjs"],
    red: /✗ fileactions/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/files.ts", from: "  a.download = file.name;\n  a.click();\n  setTimeout", to: "  a.download = file.name;\n  setTimeout" }],
  },
  {
    id: "reload-settings-never-written",
    fence: "reload",
    why: "the settings are kept in memory and never written, so every setting a writer changes looks set and is gone on the next start",
    run: ["node", "test/rules/reload.mjs"],
    red: /✗ reload/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/settings.ts", from: "  try {\n    localStorage.setItem(KEY, JSON.stringify(settings));", to: "  try {\n    if (Math.random() < 2) return; localStorage.setItem(KEY, JSON.stringify(settings));" }],
  },
  {
    id: "toggles-chip-on-looks-off",
    fence: "toggles",
    why: "a header toggle drawn the same on and off: the writer cannot tell the nikud bar is on, and presses it again. A chip is a `tb-btn` too, so both on-looks go: `.chip.active` alone changes nothing on screen (tried: it survived, rightly)",
    run: ["node", "test/rules/toggles.mjs"],
    red: /✗ toggles/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [
      { replace: "src/styles.css", from: ".chip.active { background: var(--accent); color: #fff; border-color: var(--accent); }", to: ".chip.active { }" },
      { replace: "src/styles.css", from: '.tb-btn[aria-pressed="true"] { background: var(--accent); color: #fff; border-color: var(--accent); }', to: '.tb-btn[aria-pressed="true"] { }' },
    ],
  },
  {
    id: "dialogs-palette-leaves-focus-behind",
    fence: "dialogs",
    why: "the palette opens with the caret still in the document: what the writer types to find a command goes into the text behind the box (#401's shape, on the one modal that is right today)",
    run: ["node", "test/rules/dialogs.mjs"],
    red: /✗ dialogs:/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/main.ts", from: "      // with the caret still in the document is a command palette nobody uses.\n      input.focus();", to: "      // with the caret still in the document is a command palette nobody uses." }],
  },
  {
    id: "direction-everything-is-hebrew",
    fence: "direction",
    why: "an imported document's direction is not read off its text: everything is declared Hebrew, and an English document opens right to left (UAT 30)",
    run: ["node", "test/rules/direction.mjs"],
    red: /✗ direction:/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/docs.ts", from: "    return await backend.direction(body);", to: '    return "rtl";' }],
  },
  {
    id: "keeping-edits-never-stored",
    fence: "keeping",
    why: "the library keeps a document as it was first written and drops every later write: the import survives a reload, and everything typed after it is gone",
    run: ["node", "test/rules/keeping.mjs", "synth-tiny"],
    red: /✗ keeping/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/docs.ts", from: "      return [[saved.id, { ...saved, assets: thin, rev: nextRev, writer: WRITER }]];", to: "      if (cur && Math.random() < 2) return [];\n      return [[saved.id, { ...saved, assets: thin, rev: nextRev, writer: WRITER }]];" }],
  },
  {
    id: "keeping-unsaved-never-drawn",
    fence: "keeping",
    why: "an edit marks the file dirty and does not redraw the title bar: the file is behind and the line under the title still reads as saved",
    run: ["node", "test/rules/keeping.mjs", "synth-tiny"],
    red: /✗ keeping · the file line · after a keystroke/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/save.ts", from: "  if (!was) updateTitleBar();", to: "  if (!was && Math.random() > 2) updateTitleBar();" }],
  },
  {
    id: "doors-menu-row-runs-its-neighbour",
    fence: "doors",
    why: "a menu row runs the command beside it: Insert ▸ Footnote inserts an endnote, while its key still inserts a footnote",
    run: ["node", "test/rules/doors.mjs", "footnote"],
    red: /✗ doors · footnote · its menu row does what its key does/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/shellmenu.ts", from: "\n  runAction(a.id);\n}", to: "\n  runAction(a.id === \"footnote\" ? \"endnote\" : a.id);\n}" }],
  },
  {
    id: "keeping-direction-not-remembered",
    fence: "keeping",
    why: "a page setup change is drawn and never stored: Settings ▸ Direction turns the pane over, and a reload turns it back",
    run: ["node", "test/rules/keeping.mjs", "avodah"],
    red: /✗ keeping · avodah-zarah-mishnayos · a reload keeps the direction set by hand/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/main.ts", from: "      runtime.setCurrentDoc({ ...doc, config });\n      void docs.rememberConfig(doc.id, config).catch(reportSaveFailure);", to: "      runtime.setCurrentDoc({ ...doc, config });" }],
  },
  {
    id: "wordimport-footnote-loses-its-tail",
    fence: "wordimport",
    why: "A Word footnote of several paragraphs keeps only its first: the note is there and its marker too, so nothing but a word-by-word reading sees the rest is gone",
    run: ["node", "test/rules/wordimport.mjs"],
    red: /✗ wordimport · .* · each note says its footnote's words/u,
    rebuild: "build:engine",
    // The note's blocks are walked in order now, so its first paragraph alone is
    // kept by taking only the first block that has words in it.
    steps: [
      {
        replace: "../engine/src/docx.rs",
        from: [
          "            if !text.trim().is_empty() {",
          "                parts.push(text);",
          "            }",
        ].join("\n"),
        to: [
          "            if !text.trim().is_empty() && parts.is_empty() {",
          "                parts.push(text);",
          "            }",
        ].join("\n"),
      },
    ],
  },
  {
    id: "roundtrip-note-grows-each-trip",
    fence: "roundtrip",
    why: "every Org export puts a backslash in front of a note, and the import escapes it: the words survive (rule 5 drops backslashes), and the note grows on every save and reopen, which is #393's shape",
    run: ["node", "test/rules/roundtrip.mjs"],
    red: /✗ roundtrip/u,
    rebuild: "build:engine",
    steps: [
      {
        replace: "../engine/src/docformat.rs",
        from: String.raw`                    _ => format!("[fn:{}] {body}", k + 1),`,
        to: String.raw`                    _ => format!("[fn:{}] \\{body}", k + 1),`,
      },
    ],
  },
  {
    id: "understood-org-notes-inline",
    fence: "understood",
    why: "toOrg writes each note's words inline in the sentence: the words survive, and the engine reads no note where there was one",
    run: ["node", "test/rules/understood.mjs", "synth-multiline-note"],
    red: /✗ understood · synth-multiline-note · the same notes after a round trip/u,
    rebuild: "build:engine",
    steps: [{ replace: "../engine/src/docformat.rs", from: String.raw`format!("[fn:{number}]")`, to: String.raw`format!(" {text}")` }],
  },
  {
    id: "spellings-numbered-labels-only",
    fence: "spellings",
    why: "the reader takes a citation's label as digits only, so `[fn:rava]` is not a note: the corpus spells its labels as numbers and stays green",
    run: ["node", "test/rules/spellings.mjs"],
    red: /✗ spellings/u,
    rebuild: "build:engine",
    steps: [{ replace: "../engine/src/docformat.rs", from: "if !label.contains(':') {", to: "if !label.contains(':') && label.chars().all(|c| c.is_ascii_digit()) {" }],
  },
  {
    id: "spellings-word-one-is-off",
    fence: "spellings",
    why: "the Word reader takes w:val=\"1\" as off, so a run Word marked bold that way comes in plain: pandoc writes a bare <w:b/>, so no corpus document says it",
    run: ["node", "test/rules/spellings.mjs", "word bold"],
    red: /✗ spellings · word bold · w:val="1"/u,
    rebuild: "build:engine",
    steps: [
      {
        replace: "../engine/src/docx.rs",
        from: '    !matches!(v, Some("0" | "false" | "off" | "none"))',
        to: '    !matches!(v, Some("0" | "1" | "false" | "off" | "none"))',
      },
    ],
  },
  {
    id: "docdir-hebrew-unless-latin-is-a-hundred-to-one",
    fence: "docdir",
    why: "the guess leans so far to Hebrew that only a document with a hundred Latin letters for each Hebrew one opens LTR: an English document that quotes one Hebrew word opens RTL",
    run: ["node", "test/rules/docdir.mjs"],
    red: /✗ docdir/u,
    rebuild: "build:engine",
    steps: [{ replace: "../engine/src/docmodel.rs", from: "    hebrew >= latin", to: "    hebrew >= latin / 100" }],
  },
  {
    id: "docdir-markup-votes",
    fence: "docdir",
    why: "#404 again: the guess counts the letters of ksav's own Hebrew command names, so an English list, table or outline opens right to left",
    run: ["node", "test/rules/docdir.mjs"],
    red: /✗ docdir · (?:org|word) · .* · in English opens ltr/u,
    rebuild: "build:engine",
    steps: [{ replace: "../engine/src/docmodel.rs", from: "    for c in chars {", to: "    for c in text.chars() {" }],
  },
  {
    id: "messagekeys-refusal-misspelt",
    fence: "messagekeys",
    why: "a list command refused outside a list names its reason with a key no dictionary has, and the writer reads `why.notIn.lst` in the status line: `t(why)` has no literal for i18nkeys to check",
    run: ["node", "test/run.mjs", "messagekeys"],
    steps: [{ replace: "src/structure.ts", from: 'why: "why.notIn.list"', to: 'why: "why.notIn.lst"' }],
  },
  // `messagekeys-style-error-misspelt` mutated `styles.ts`'s `return
  // "styleNameTaken"`, which is deleted (#442): the styles name-error answer is
  // the engine's `/styles` service now (`engine/src/docmodel.rs`), and this
  // harness only rewrites files under `app/src`. The fence still sweeps the
  // app's runtime keys; the git status key below is one of them.
  {
    id: "messagekeys-git-status-misspelt",
    fence: "messagekeys",
    why: "a conflicted file's status key `git.st.conflictd` is in neither dictionary, so the writer reads the raw key instead of a word",
    run: ["node", "test/run.mjs", "messagekeys"],
    steps: [{ replace: "src/git.ts", from: 'return "git.st.conflicted"', to: 'return "git.st.conflictd"' }],
  },
  // `typing-enter-splits-inside-a-note` mutated `lists.ts::canSplitItem`, which
  // is deleted (#444): whether Enter may split inside a note in a bullet is the
  // engine's `listedit can` for `splitItem` now (`engine/src/edits.rs`), and
  // this harness only rewrites files under `app/src`. The check it killed —
  // `test/rules/typing.mjs` — still runs; what it can no longer be shown to
  // catch from here is a rule that no longer lives on this side of the wire.
  {
    id: "typing-ctrl-enter-unbound-in-a-note",
    fence: "typing",
    why: "Ctrl+Enter inside a note no longer reaches note.paraInNote, so a footnote cannot hold a second paragraph (UAT 9), while notes.test.mjs's module checks of paraInNote stay green",
    run: ["node", "test/rules/typing.mjs"],
    red: /✗ typing:/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/bindings.ts", from: '"note.paraInNote": "Mod-Enter",', to: '"note.paraInNote": "Mod-Alt-Shift-F11",' }],
  },
  {
    id: "typing-paste-button-pastes-twice",
    fence: "typing",
    why: "The paste button inserts the clipboard itself even when the editor already took the paste event, so a writer gets the text twice; nothing below the window presses the button",
    run: ["node", "test/rules/typing.mjs"],
    red: /✗ typing · the paste button/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/actionsurface.ts", from: "if (view.contentDOM.dispatchEvent(ev)) {", to: "if (view.contentDOM.dispatchEvent(ev) || true) {" }],
  },
  {
    id: "typing-paste-takes-the-html",
    fence: "typing",
    why: "The paste handler reads the clipboard's text/html flavour and runs for every backend, so a paste from Word or a web page puts the page's tags and entities into the document",
    run: ["node", "test/rules/typing.mjs"],
    red: /✗ typing · a paste from Word or a web page/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [
      { replace: "src/editorstate.ts", from: 'const plain = (e.clipboardData?.getData("text/plain") ?? "").replace(/\\r\\n?/g, "\\n");', to: 'const plain = (e.clipboardData?.getData("text/html") || (e.clipboardData?.getData("text/plain") ?? "")).replace(/\\r\\n?/g, "\\n");' },
      { replace: "src/editorstate.ts", from: "if (!sources || !plain) return false;", to: "if (!plain) return false;" },
      { replace: "src/editorstate.ts", from: "          .clipboardSource()", to: "          ?.clipboardSource()" },
    ],
  },
  {
    id: "explore-export-writes-nothing",
    fence: "explore",
    why: "An export says ✓ exported and never hands the file to the save dialog, so the writer is told of a file that is not on the disk",
    run: ["node", "test/rules/explore.mjs"],
    red: /✗ explore · an export hands over a file or says why not/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [
      { replace: "src/exports.ts", from: "    outcome = await saveExportAs({", to: '    outcome = "saved"; void ({' },
    ],
  },
  {
    id: "arrangement-drag-forgotten-on-reload",
    fence: "arrangement",
    why: "A stored split comes back at half and half whatever the writer dragged it to: the boxes and what they show survive, only the splitter does not, which is the one part previewboot.test.mjs never moves",
    run: ["node", "test/rules/arrangement.mjs"],
    red: /✗ arrangement:/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/panes.ts", from: "      ? { ...n, a: relink(n.a), b: relink(n.b) }", to: "      ? { ...n, frac: 0.5, a: relink(n.a), b: relink(n.b) }" }],
  },
  {
    id: "arrangement-reload-activates-last-tab",
    fence: "arrangement",
    why: "A reload comes back on the last tab rather than the one the writer was in: every tab survives, only which one is in front does not",
    run: ["node", "test/rules/arrangement.mjs"],
    red: /✗ arrangement · …the same one is active/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/tabs.ts", from: "  active = typeof d.active === \"number\" && d.active >= 0 && d.active < tabs.length ? d.active : 0;", to: "  active = tabs.length - 1;" }],
  },
  {
    id: "panewalk-moved-pane-stays-behind",
    fence: "panewalk",
    why: "A pane moved to another tab is not taken out of the one it left: it is stored in both, the shape of UAT 35's \"brought it with another copy\"",
    run: ["node", "test/rules/panewalk.mjs"],
    red: /✗ panewalk · seed \d+ · \d+ steps keep every pane once/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/tabstrip.ts", from: "  panestate.setPaneTree(without);", to: "  panestate.setPaneTree(panestate.paneTree);" }],
  },
  {
    id: "covered-drawer-under-the-panes",
    fence: "covered",
    why: "The drawers lose their layer and open under the editor and the pages: on the window, and no use to a writer (UAT 11's shape, for every drawer at once)",
    run: ["node", "test/rules/covered.mjs"],
    red: /✗ covered:/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/styles.css", from: "height: 100vh; width: 300px; z-index: var(--z-drawer);", to: "height: 100vh; width: 300px; z-index: -1;" }],
  },
  {
    id: "previewpages-pdf-page-dropped",
    fence: "previewpages",
    why: "The PDF has one page fewer than the preview a writer proofed: every document longer than a page goes red on its count",
    run: ["node", "test/rules/previewpages.mjs", "synth-long-note"],
    red: /✗ previewpages ·.*page count/u,
    needs: ["KSAV_CHROMIUM"],
    steps: [{ replace: "test/rules/pdf.mjs", from: "  walk(dictOf(root).Pages, null);\n  return pages;", to: "  walk(dictOf(root).Pages, null);\n  return pages.slice(0, -1);" }],
  },
  {
    id: "previewreload-boot-drops-the-window",
    fence: "previewreload",
    why: "The boot ignores the stored tabs and opens the document's own layout: the preview box the writer opened is gone after a reload",
    run: ["node", "test/rules/previewreload.mjs", "synth-long-note"],
    red: /✗ previewreload · synth-long-note · the window still has its preview box/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/layout.ts", from: "  if (!tabs.restore(settings.tabs)) {", to: "  if (true || !tabs.restore(settings.tabs)) {" }],
  },
  {
    id: "notepages-pdf-pages-shifted",
    fence: "notepages",
    why: "The PDF sets everything a page off from the preview, as a note that moves a page in print would: the notes the preview shows on its last page are on no page of the PDF that agrees",
    run: ["node", "test/rules/notepages.mjs", "synth-long-note"],
    red: /✗ notepages · synth-long-note · every note is on its preview page in the PDF/u,
    needs: ["KSAV_CHROMIUM"],
    steps: [{ replace: "test/rules/pdf.mjs", from: "  walk(dictOf(root).Pages, null);\n  return pages;", to: "  walk(dictOf(root).Pages, null);\n  return pages.slice(1);" }],
  },
  {
    id: "marksprint-italic-upright",
    fence: "marksprint",
    why: "#נטוי prints its words upright: the ribbon lights I on words the page does not slant",
    run: ["node", "test/rules/marksprint.mjs", "sikkum"],
    red: /✗ marksprint · sikkum-basar-chalav · every italic word prints italic/u,
    rebuild: "build:engine",
    steps: [{ replace: "../engine/typst/ksav.typ", from: "#let נטוי(body) = _ks_skew(body)", to: "#let נטוי(body) = body" }],
  },
  {
    id: "linegaps-body-leading-negative",
    fence: "linegaps",
    why: "The line spacing the prelude writes from the settings goes below zero, so each body line is set into the one above it",
    run: ["node", "test/rules/linegaps.mjs", "template letter-en"],
    red: /✗ linegaps · template letter-en · no line collides with the one above/u,
    rebuild: "build:engine",
    steps: [{ replace: "../engine/src/lang/prelude.rs", from: "        leading = cfg.line_spacing_em,", to: "        leading = cfg.line_spacing_em - 1.2," }],
  },
  {
    id: "pdfdir-ltr-typeset-rtl",
    fence: "pdfdir",
    why: "The Typst prelude ignores the document's direction, so an English document is printed right to left: its short lines end at the right edge",
    run: ["node", "test/rules/pdfdir.mjs", "in English"],
    red: /✗ pdfdir · .* in English runs ltr/u,
    rebuild: "build:engine",
    steps: [{ replace: "../engine/src/lang/prelude.rs", from: 'let dir = if cfg.dir == "ltr" { "ltr" } else { "rtl" };', to: 'let dir = if cfg.dir == "ltr" { "rtl" } else { "rtl" };' }],
  },
  {
    id: "printspellings-english-bold-unknown",
    fence: "printspellings",
    why: "The prelude's English `bold` no longer makes bold: `#bold[…]` prints its words plain, so the English line is narrower than the Hebrew one and its runs sit elsewhere",
    run: ["node", "test/rules/printspellings.mjs", "#הדגשה"],
    red: /✗ printspellings · #הדגשה \/ #bold · prints the same/u,
    rebuild: "build:engine",
    steps: [{ replace: "../engine/typst/ksav.typ", from: "#let bold = הדגשה\n", to: "#let bold(body) = body\n" }],
  },
  {
    id: "keptspellings-json-body-ignored",
    fence: "keptspellings",
    why: "The engine's reader looks for the wrapper's body under another key: a JSON file is still known as ours, but it prints an empty document",
    run: ["node", "test/rules/keptspellings.mjs", "synth-tiny · json"],
    red: /✗ keptspellings · synth-tiny · json · prints what plain prints/u,
    rebuild: "build:engine",
    steps: [{ replace: "../engine/src/docfile.rs", from: '        .get("body")\n', to: '        .get("bodyx")\n' }],
  },
  {
    id: "keptspellings-app-json-body-ignored",
    fence: "keptspellings",
    why: "The app's parseDoc knows the wrapper but drops its body: a JSON file opens empty",
    run: ["node", "test/rules/keptspellings.mjs", "synth-tiny · json · the app reads"],
    red: /✗ keptspellings · synth-tiny · json · the app reads the plain body/u,
    steps: [{ replace: "src/docs.ts", from: 'body: typeof v.body === "string" ? v.body : "",', to: 'body: "",' }],
  },
  {
    id: "heights-list-cut-at-first-paren",
    fence: "height_spellings",
    why: "The heights list cut at its first `)`, which is #423: a list that starts with a height in lines loses the height after it",
    run: ["cargo", "test", "--release", "--manifest-path", "../engine/Cargo.toml", "--test", "main", "height_spellings::every_spelling_in_a_heights_list_means_the_same_room"],
    red: /its place does not matter, a new break/u,
    steps: [{ replace: "../engine/src/geometry.rs", from: "fn closing_paren(s: &str) -> Option<usize> {", to: "fn closing_paren(s: &str) -> Option<usize> { return s.find(')');" }],
  },
  {
    id: "generated-html-fails-silently",
    fence: "generated",
    why: "A broken document's HTML build fails with no diagnostic: Export Word says nothing and the writer cannot tell what to fix",
    run: ["node", "test/rules/generated.mjs"],
    red: /✗ generated · the engine builds or explains every broken document/u,
    needs: ["../engine/target/release/ksav"],
    rebuild: "build:engine",
    steps: [{ replace: "../engine/src/wire.rs", from: '"html": serde_json::Value::Null,\n                "diagnostics": diags,', to: '"html": serde_json::Value::Null,\n                "diagnostics": diags.iter().take(0).collect::<Vec<_>>(),' }],
  },
  {
    id: "htmlexport-opens-rtl",
    fence: "htmlexport",
    why: "The HTML export stamps every page right to left, so an English document opens backwards in a browser and in Word",
    run: ["node", "test/rules/htmlexport.mjs", "photography2"],
    red: /✗ htmlexport · photography2 · it opens ltr/u,
    rebuild: "build:engine",
    steps: [{ replace: "../engine/src/wire.rs", from: 'pub fn with_document_direction(html: &str, cfg: &DocConfig) -> String {\n    let dir = if cfg.dir == "ltr" { "ltr" } else { "rtl" };', to: 'pub fn with_document_direction(html: &str, cfg: &DocConfig) -> String {\n    let dir = if cfg.dir == "ltr" { "rtl" } else { "rtl" };' }],
  },
  {
    id: "firstlook-first-caption-own-size",
    fence: "firstlook",
    why: "One note caption drawn at its own size, #343's shape: the box reads as two kinds of note",
    // Not #348: it is red on every document with notes today, so a mutant
    // there cannot be told from the product.
    run: ["node", "test/rules/firstlook.mjs", "chabura-aw"],
    red: /✗ firstlook · chabura-aw · every note caption is one size/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/styles.css", from: ".notes-box-head:first-child { border-top: none; margin-top: 0; }", to: ".notes-box-head:first-child { border-top: none; margin-top: 0; font-size: 1.2em; }" }],
  },
  {
    id: "survives-startup-joins-paragraphs",
    fence: "survives",
    why: "The document read back at startup is not the one stored, the family of #347: a reload shows the writer a different text",
    run: ["node", "test/rules/survives.mjs", "synth-tiny"],
    red: /✗ survives · synth-tiny · a reload draws the same lines/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/docs.ts", from: "      if (!index.some((e) => e.id === doc.id)) await rebuildIndex();\n      return doc;", to: "      if (!index.some((e) => e.id === doc.id)) await rebuildIndex();\n      return { ...doc, body: doc.body.replace(/\\n\\n/u, \"\\n\") };" }],
  },
  {
    id: "pagesetup-new-doc-takes-last-page",
    fence: "pagesetup",
    why: "A new document starts with the page setup of the document it was made from: one sefer's margins and headers leak into the next",
    run: ["node", "test/rules/pagesetup.mjs"],
    red: /✗ pagesetup · margin_cm · a new document starts from the new-document page/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/docswitch.ts", from: '  return docs.createDoc(t("untitled"), "");\n}', to: '  return docs.createDoc(t("untitled"), "", [], undefined, runtime.currentDoc?.config);\n}' }],
  },
  {
    id: "diagnostics-line-off-by-one",
    fence: "diagnostics",
    why: "The preamble offset one line short: every error names, marks and goes to the line above the mistake",
    run: ["node", "test/rules/diagnostics.mjs", "synth-tiny"],
    red: /✗ diagnostics · synth-tiny · Hebrew at line \d+ · its row says the line/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/diagview.ts", from: "  const line = engineLine - offset;", to: "  const line = engineLine - offset - 1;" }],
  },
  {
    id: "legible-dark-ink-dim",
    fence: "legible",
    why: "The dark theme's ink set close to its ground: the writer at night cannot read the text",
    run: ["node", "test/rules/legible.mjs", "synth-tiny"],
    red: /✗ legible · synth-tiny · dark · every drawn word has its contrast/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/styles.css", from: "  --ink: #e2e8f0;", to: "  --ink: #334155;" }],
  },
  {
    id: "showing-narrow-throws-in-heading",
    fence: "showing",
    why: "A display command that throws with the caret in a heading: the writer presses the key and nothing happens",
    run: ["node", "test/rules/showing.mjs", "chabura-aw"],
    red: /✗ showing · chabura-aw · narrow throws nothing/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/actionsurface.ts", from: '  { id: "narrow", run: (v) => (voidAction("general", () => narrowHere(v)), true) },', to: '  { id: "narrow", run: (v) => (voidAction("general", () => { if (v.state.doc.lineAt(v.state.selection.main.head).text.startsWith("#כותרת")) throw new Error("narrow"); return narrowHere(v); }), true) },' }],
  },
  {
    id: "drawn-command-name-shown",
    fence: "drawn",
    why: "Prose mode hides a command's brackets but leaves its `#name` drawn, the family of #342: the writer reads markup on every line",
    // synth-mixed-rtl-ltr: its `#נטוי` and `#ציטוט` sit in drawn prose. A
    // chabura import shows notes as chips and no heading line, so nothing in it
    // reaches this path.
    run: ["node", "test/rules/drawn.mjs", "synth-mixed-rtl-ltr"],
    red: /✗ drawn · synth-mixed-rtl-ltr · draws no command name/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/ksav-lang.ts", from: "    ranges.push({ from: s.from, to: body.from, deco: hide, side: -1 });", to: "    ranges.push({ from: s.nameTo, to: body.from, deco: hide, side: -1 });" }],
  },
  {
    id: "drawn-note-drawn-raw",
    fence: "drawn",
    why: "A note is drawn as its markup and body, not as a chip: the writer reads `#הערה[…]` in the sentence",
    run: ["node", "test/rules/drawn.mjs", "synth-note-in-note"],
    red: /✗ drawn · synth-note-in-note · every note is one chip/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/ksav-lang.ts", from: "      } else if (!own && !around.typing(s.from, nb.closed ? nb.to : text.length + 1)) {", to: "      } else if (false) {" }],
  },
  {
    id: "writer-no-line-below-a-final-table",
    fence: "writer",
    why: "The caret after a table that ends the document is given no line, and what the writer types next goes above the table",
    run: ["node", "test/run.mjs", "writer"],
    red: /the caret after a final table is given a line below it/u,
    steps: [{ replace: "src/ksav-lang.ts", from: "    if (from < to && to === end && deco.spec.block) block = true;", to: "    if (from < to && to === end && deco.spec.block) block = false;" }],
  },
  {
    id: "writer-backspace-below-a-final-table-dead",
    fence: "writer",
    why: "Backspace on the line below a final table deletes the line, which is at once given back: the key does nothing",
    run: ["node", "test/run.mjs", "writer"],
    red: /Backspace on the line below a final table is taken/u,
    steps: [{ replace: "src/ksav-lang.ts", from: "    if (from < to && to === end - 1 && deco.spec.block) found", to: "    if (from < to && to === end && deco.spec.block) found" }],
  },
  {
    id: "drawn-italic-drawn-bold",
    fence: "drawn",
    why: "Prose mode gives italics the bold class: the writer sees one style where the page prints another",
    run: ["node", "test/rules/drawn.mjs", "synth-mixed-rtl-ltr"],
    red: /✗ drawn · synth-mixed-rtl-ltr · styled text drawn in its class/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/ksav-lang.ts", from: '  נטוי: "pm-italic",', to: '  נטוי: "pm-bold",' }],
  },
  {
    id: "covered-english-frame-laid-out-rtl",
    fence: "covered",
    why: "The interface's direction ignores the interface's language, so an English writer gets a frame laid out right to left (TEST-STAGES 4 G): the English half must go red",
    run: ["node", "test/rules/covered.mjs"],
    red: /✗ covered · in English · the frame is laid out ltr/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/direction.ts", from: '  return rtlUi ? "rtl" : "ltr";', to: '  return rtlUi ? "rtl" : "rtl";' }],
  },
  {
    id: "covered-drawer-wider-than-the-window",
    fence: "covered",
    why: "A drawer as wide as a desktop runs off the edge of a smaller window (#360's shape): every size but the widest must go red",
    run: ["node", "test/rules/covered.mjs"],
    red: /✗ covered:/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/styles.css", from: "height: 100vh; width: 300px; z-index", to: "height: 100vh; width: 1700px; z-index" }],
  },
  {
    id: "scroll-bottom-not-clamped",
    fence: "scroll",
    why: "The source at its last line no longer counts as the bottom, so the preview is mapped there by proportion and stops short of its last page (UAT 32). Breaking only the follow's clamp in syncLinkedScroll survives, and rightly: the settle clamps the same end again, and both ask endOfScroller",
    run: ["node", "test/rules/scroll.mjs"],
    red: /✗ scroll:/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/scrollmap.ts", from: "  if (top >= max - slack) return \"bottom\";", to: "  if (top >= max + slack) return \"bottom\";" }],
  },
  {
    id: "scroll-caret-follow-never-runs",
    fence: "scroll",
    why: "The preview no longer follows the caret at all: caretfollow.test.mjs computes the target with no app around it and stays green",
    run: ["node", "test/rules/scroll.mjs"],
    red: /✗ scroll:/u,
    needs: ["KSAV_CHROMIUM"],
    rebuild: "build:wasm",
    steps: [{ replace: "src/panescroll.ts", from: "  if (settings.followCaret === false) return;\n  clearTimeout(caretFollowTimer);", to: "  if (settings.followCaret === false || performance.now() >= 0) return;\n  clearTimeout(caretFollowTimer);" }],
  },
];

/**
 * What a `rebuild:` recipe builds, and where the copy of the standing build is
 * kept while a mutant has replaced it.
 *
 * `dist/` for the bundle (`vite build` empties and rewrites it), and the release
 * binary for the engine — under `CARGO_TARGET_DIR` when the machine sets one,
 * which is how a shared target directory is spelled.
 */
function builtBy(recipe) {
  if (recipe === "build:wasm") {
    return { artifact: path.join(APP, "dist"), keep: path.join(APP, ".mutant-dist-keep") };
  }
  if (recipe === "build:engine") {
    const target = (process.env.CARGO_TARGET_DIR ?? "").trim() || path.join(APP, "..", "engine", "target");
    const binary = path.join(target, "release", process.platform === "win32" ? "ksav.exe" : "ksav");
    return { artifact: binary, keep: `${binary}.mutant-keep` };
  }
  return null;
}

/** Move the standing build aside so a mutant's own build does not destroy it. */
function keepBuilt(mutant) {
  const where = builtBy(mutant.rebuild);
  if (!where) return null;
  rmSync(where.keep, { recursive: true, force: true });
  if (existsSync(where.artifact)) renameSync(where.artifact, where.keep);
  return where;
}

/** Put the build that was standing back, in place of whatever the mutant built. */
function putBuiltBack(where) {
  if (!where) return;
  rmSync(where.artifact, { recursive: true, force: true });
  if (existsSync(where.keep)) renameSync(where.keep, where.artifact);
}

/** `git status --porcelain` for one path: empty means clean. */
/**
 * Why this mutant can no longer be applied to the code as it is, or `""`.
 *
 * Asked before `needs`, so a machine without a browser still hears about a
 * browser mutant whose line is gone. A mutant like that used to be a skip, and
 * a skip does not fail the gate: four had been testing nothing since the lines
 * they edit were rewritten.
 *
 * Exported for `test/mutantanchor.test.mjs`, which asks every mutant the same
 * question on every run of the suite: a rewritten reader in the engine used to
 * be found by the mutation job alone, days later, and only because that job
 * happened to land in the shard the stale mutant was in.
 */
/**
 * A file's text with Windows' line endings folded to `\n`.
 *
 * A mutant writes its anchor with `\n` between the lines. A checkout with
 * `core.autocrlf` — every Windows one — has `\r\n` in the working tree, so a
 * multi-line anchor was found nowhere there and the mutant read as out of date
 * on a machine where the code was fine. Folded on the way in, the same anchor
 * is the same anchor on both systems.
 */
function lf(text) {
  return text.replace(/\r\n/gu, "\n");
}

export function outOfDate(mutant) {
  const text = new Map();
  for (const step of mutant.steps) {
    const file = step.replace ?? step.dropLine ?? step.move;
    if (!file) continue;
    const abs = path.join(APP, file);
    if (!text.has(abs)) {
      if (!existsSync(abs)) return `${file} does not exist`;
      text.set(abs, lf(readFileSync(abs, "utf8")));
    }
    const before = text.get(abs);
    if (step.move) continue;
    if (step.replace) {
      if (!before.includes(step.from)) return `${file} does not contain ${JSON.stringify(step.from)}`;
      text.set(abs, before.replace(step.from, step.to));
    } else if (!before.split("\n").some((l) => l.includes(step.matching))) {
      return `${file} has no line holding ${step.matching}`;
    }
  }
  return "";
}

/** `npm run <script>`: on Windows npm is a .cmd, which CreateProcess only starts through a shell. */
function npmRun(script) {
  if (process.platform === "win32") {
    // One command line, not an argv with shell: Node warns (DEP0190) about the pair.
    execFileSync(`npm.cmd run ${script}`, { cwd: APP, encoding: "utf8", stdio: "pipe", shell: true });
    return;
  }
  execFileSync("npm", ["run", script], { cwd: APP, encoding: "utf8", stdio: "pipe" });
}

function dirty(rel) {
  try {
    return execFileSync("git", ["status", "--porcelain", "--", rel], { cwd: APP, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

/**
 * Apply one mutant and put everything back.
 *
 * Returns `{ red, output, why }`: `red` is whether the fence failed, which is
 * what a mutant is *supposed* to cause. `why` is non-empty when the mutant was
 * not applied at all.
 */
function apply(mutant) {
  const saved = [];
  const added = [];
  /** The standing build a `rebuild:` mutant moved aside, and must put back. */
  let kept = null;
  try {
    for (const step of mutant.steps) {
      const file = step.add ?? step.replace ?? step.move ?? step.dropLine;
      if (!file) return { red: false, why: `a step with no file: ${JSON.stringify(step)}` };
      const abs = path.join(APP, file);
      // A second step on a file this mutant already changed finds it "dirty"
      // by its own hand: that is not someone's work to protect. And only the
      // first, clean copy is saved, or the restore would put back step one.
      const ours = saved.some(([a]) => a === abs);
      if (!ours && dirty(file)) return { red: false, why: `${file} has uncommitted changes` };
      if (step.add) {
        if (existsSync(abs)) return { red: false, why: `${file} already exists` };
        writeFileSync(abs, step.content);
        added.push(abs);
        continue;
      }
      if (!existsSync(abs)) return { red: false, why: `${file} does not exist` };
      const before = lf(readFileSync(abs, "utf8"));
      if (!ours) saved.push([abs, before, statSync(abs)]);
      if (step.replace) {
        if (!before.includes(step.from)) return { red: false, why: `${file} does not contain ${JSON.stringify(step.from)}` };
        writeFileSync(abs, before.replace(step.from, step.to));
      } else if (step.dropLine) {
        const lines = before.split("\n");
        const kept = lines.filter((l) => !l.includes(step.matching));
        if (kept.length === lines.length) return { red: false, why: `${file} has no line holding ${step.matching}` };
        writeFileSync(abs, kept.join("\n"));
      } else if (step.move) {
        renameSync(abs, path.join(APP, step.to));
        added.push({ moved: [abs, path.join(APP, step.to)] });
      }
    }
    let output = "";
    let red = false;
    // A fence that measures the **built** application needs the mutation built
    // into it. Without this the browser files skip on a stale `dist/` and the
    // mutant reads as a survivor — a green tick over nothing, which is the fault
    // this runner exists to find. What stood before is moved aside first, and
    // put back in the `finally` below instead of being built a second time.
    if (mutant.rebuild) {
      // The heavy lock (`rules/budget.mjs`): a rebuild beside a browser run is what
      // turned five corpus documents red on 2026-12-15, every one green alone.
      const unlockBuild = takeHeavySync({ what: `rebuilding for ${mutant.id}` });
      try {
        kept = keepBuilt(mutant);
        npmRun(mutant.rebuild);
      } catch (e) {
        return { red: false, output: `${e.stdout ?? ""}${e.stderr ?? ""}`, why: `rebuilding ${mutant.rebuild} failed` };
      } finally {
        unlockBuild();
      }
    }
    try {
      execFileSync(mutant.run[0], mutant.run.slice(1), {
        cwd: APP,
        encoding: "utf8",
        stdio: "pipe",
        env: { ...process.env, ...(rotates(mutant) ? { KSAV_POPULATION: "all" } : {}) },
      });
    } catch (e) {
      red = true;
      output = `${e.stdout ?? ""}${e.stderr ?? ""}`;
    }
    return { red, output };
  } finally {
    // The bytes and the **times**. A mutant whose fence is a node test does not
    // rebuild, and a source file written back with today's time is newer than
    // the bundle: the next browser fence refuses "a stale build" over a file
    // whose content never changed. Found when the full suite after the
    // `messagekeys` mutants threw eleven times over `styles.ts`.
    for (const [abs, before, stat] of saved) {
      writeFileSync(abs, before);
      utimesSync(abs, stat.atime, stat.mtime);
    }
    // Restoring the source leaves the bundle the mutant built into `dist/`
    // disagreeing with it, and every browser fence refuses to measure a stale
    // build — so the build that was standing before the mutant goes back rather
    // than being rebuilt: the same bytes and the same timestamps a rebuild would
    // have reproduced, for the price of a rename.
    if (mutant.rebuild) {
      const unlockBuild = takeHeavySync({ what: `putting back the build ${mutant.id} replaced` });
      try {
        putBuiltBack(kept);
      } finally {
        unlockBuild();
      }
    }
    for (const a of added) {
      if (typeof a === "string") rmSync(a, { force: true });
      else {
        const [from, to] = a.moved;
        if (existsSync(to)) renameSync(to, from);
      }
    }
  }
}

/**
 * Did the *named* fence fail, rather than some other file in the same run?
 *
 * The suite runner marks a file `✗ <name>.test.mjs`, and a rules runner marks its
 * own findings `✗ red` — so the pattern is the mutant's to state when the fence is
 * not a `*.test.mjs` file.
 */
/**
 * Does this mutant's fence measure a **rotation** of its documents?
 *
 * If it does, the mutant has to see the whole population: a row for a document that is
 * deferred to another rotation cannot be reached, and a mutant that cannot reach its
 * row is reported as a survivor. `marksprint` "survived" the whole gate on 2026-12-15
 * for exactly that reason — the italic row it aims at was photography2's, and
 * photography2 was away.
 *
 * Asked of the fence's own source rather than written next to each mutant, so the
 * answer stays right when a fence starts or stops using `rules/budget.mjs`.
 */
function rotates(mutant) {
  for (const rel of [`test/rules/${mutant.fence}.mjs`, `${mutant.fence}.test.mjs`, `test/rules/${mutant.fence}.test.mjs`]) {
    const abs = path.join(APP, rel);
    if (existsSync(abs) && readFileSync(abs, "utf8").includes("budget.mjs")) return true;
  }
  return false;
}

function namesFence(output, mutant) {
  const pattern = mutant.red ?? new RegExp(`✗ ${mutant.fence}\\.test\\.mjs`, "u");
  return pattern.test(output);
}

/** The runner: apply each chosen mutant and expect its fence to go red. */
function main() {
const only = process.argv.slice(2).find((a) => a !== "--apart" && !a.startsWith("-"));
const picked = only ? MUTANTS.filter((m) => m.id.includes(only) || m.fence.includes(only)) : MUTANTS;

/**
 * The slice of the population this process applies: `KSAV_MUTANTS_SHARD=i/n`.
 *
 * CI runs the mutation check as a matrix, because one process applying all of
 * them is half an hour of a job that has other checks to run. Every `n`th one
 * goes to each leg — round-robin rather than contiguous, because the engine
 * mutants (each a rebuild) sit together in the list and would otherwise land in
 * one shard. Every mutant belongs to exactly one shard, so the union over the
 * legs is the whole population, which is the property a `--shard` cannot drop.
 */
function shardOf(all) {
  const said = (process.env.KSAV_MUTANTS_SHARD ?? "").trim();
  if (!said) return { mine: all, label: "" };
  const m = /^(\d+)\/(\d+)$/u.exec(said);
  const i = m ? Number(m[1]) : NaN;
  const n = m ? Number(m[2]) : NaN;
  if (!m || n < 1 || i < 1 || i > n) {
    console.error(`KSAV_MUTANTS_SHARD reads i/n with 1 <= i <= n (it is ${JSON.stringify(said)})`);
    process.exit(2);
  }
  return { mine: all.filter((_, k) => k % n === i - 1), label: `shard ${i} of ${n} of ${all.length}` };
}
const { mine: chosen, label: shardLabel } = shardOf(picked);

if (process.argv.includes("--list")) {
  console.log(shardLabel ? `${shardLabel}:` : "all of them:");
  for (const m of chosen) console.log(`  ${m.id}`);
  process.exit(0);
}
if (shardLabel) console.log(`mutants: ${shardLabel} — ${chosen.length} in this leg`);

let killed = 0;
const survived = [];
const skipped = [];
for (const m of chosen) {
  const stale = outOfDate(m);
  if (stale) {
    survived.push(m.id);
    console.log(`✗ ${m.id} — OUT OF DATE, so it tests nothing: ${stale}`);
    continue;
  }
  // A fence that needs something this machine does not have cannot be mutated
  // here. Said out loud rather than measured as a survivor — a mutant applied to
  // a check that skips for want of a browser is a green tick over nothing, which
  // is the same fault this runner exists to find.
  const missing = (m.needs ?? []).filter((name) => !process.env[name] && !existsSync(name));
  if (missing.length) {
    skipped.push(`${m.id}: needs ${missing.join(", ")}`);
    console.log(`~ ${m.id} — skipped: needs ${missing.join(", ")}`);
    continue;
  }
  const { red, output, why } = apply(m);
  if (why) {
    skipped.push(`${m.id}: ${why}`);
    console.log(`~ ${m.id} — skipped: ${why}`);
    continue;
  }
  if (!red) {
    survived.push(m.id);
    console.log(`✗ ${m.id} — SURVIVED: ${m.fence} stayed green with the mutation in place`);
    console.log(`    ${m.why}`);
    continue;
  }
  // A red that is a *different* file's red would let a broken fence hide behind
  // a neighbour's failure, so the named file has to be in the output.
  if (!namesFence(output, m)) {
    survived.push(m.id);
    console.log(`✗ ${m.id} — red, but not from ${m.fence}.test.mjs:`);
    for (const line of output.split("\n").filter((l) => /^\s*(✗|FAIL)/u.test(l)).slice(0, 8)) {
      console.log(`    ${line}`);
    }
    continue;
  }
  killed++;
  // Say which red was matched: `m.red` is a rule fence's own id, and calling it
  // `<fence>.test.mjs` claims a file that had nothing to do with the kill.
  console.log(`✓ ${m.id} — ${m.red ? `the fence's own red (${m.red.source})` : `${m.fence}.test.mjs went red`}`);
}

// The restore is checked, not assumed: a file this run added must be gone.
const leftovers = ["src/probe-esc.ts", "src/probe-list.ts", "src/probe-reader.ts", "test/rules/corpus/synth-tiny.org.moved"]
  .map((p) => path.join(APP, p))
  .filter((p) => existsSync(p));
for (const p of leftovers) {
  survived.push(`left behind: ${path.relative(APP, p)}`);
  console.log(`✗ left behind: ${path.relative(APP, p)} — the restore did not happen`);
}

console.log(
  `\nmutants${shardLabel ? ` (${shardLabel})` : ""} · ${killed} killed, ${survived.length} survived, ${skipped.length} skipped of ${chosen.length}`,
);
process.exitCode = survived.length ? 1 : 0;
}

if (isMain(import.meta.url)) main();
