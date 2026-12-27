// Everything that has to pass before a push, as one command.
//
//   node tools/gate.mjs                 every check
//   node tools/gate.mjs engine          every check about the engine crate
//   node tools/gate.mjs fmt             every formatting check, all three trees
//   node tools/gate.mjs engine --release  as `ci.yml` runs it
//   node tools/gate.mjs --require       a check this shell cannot build is a failure
//
// A check that needs a system library this shell does not have is reported as
// **not measured here**, with the shell that has it, rather than as a failure
// (#181). `--require` turns those into failures, and CI passes it.
//
// A name is a group (`fmt`, `editor`, `engine`, `shell`) or a tree (`engine`,
// `wasm`, `shell`, `editor`), and a partial run always ends by naming the
// checks it did not run.
//
// # The finding
//
// The README's Test section listed six commands and `ci.yml` spelled nine steps
// out again beside them. Nobody runs six commands. What actually happened is
// what the arrangement makes likely: `cargo fmt -- --check` was the **only** red
// job in CI for four consecutive pushes — eleven seconds, first step, while
// every other job went green — and fifty-four unformatted hunks accumulated
// under it, all of them introduced by the four commits that pushed past it.
//
// The gate existed. It was cheap. It was never run, because running it was the
// seventh thing to remember. Nine things to remember is zero things enforced.
//
// So the list of commands lives here, once, and everything else calls this:
// `ci.yml` selects a group by name, the README documents one invocation, and
// `app/test/gate.test.mjs` fails if a check command reappears as a literal
// anywhere else. That last part is the load-bearing one — a single runner that
// other files are free to route around is a single runner for about a month.
//
// # What this is not
//
// The gate is what a developer can run from a plain checkout. CI does more than
// this — it builds the wasm engine and runs it, it builds the app into the
// server and drives a real browser through it — and those need a toolchain, a
// browser and several minutes that no inner loop should pay. Those jobs are
// deliberately not checks here, and `gate.test.mjs` only requires the reverse
// direction: every group named here must be run by some job in `ci.yml`, so a
// check cannot be added to the gate and quietly go unrun on the remote.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** `ksav/` — every `cwd` below is relative to it. */
export const KSAV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The whole gate, in the order it should be met.
 *
 * Cheapest first, and that ordering is a judgement about people rather than
 * about machines: formatting and the typechecker answer in seconds, so a run
 * that is going to fail mostly fails early, and the developer who has thirty
 * seconds spends them on the checks most likely to catch them.
 *
 * `releasable` marks the cargo checks that accept `--release`. Only the engine
 * tests are run that way on the remote — compiling documents through a debug
 * Typst is slow enough to matter there — and a developer's warm debug target is
 * the faster answer locally. One command, one flag, rather than two lists.
 *
 * # Two axes, and why a check carries both
 *
 * `group` is the *kind* of check and answers "what does this cost" — it is what
 * `ci.yml` splits jobs on, because formatting needs no build and the engine
 * tests need the whole Typst compiler. `tree` is the *code* the check is about.
 *
 * They were one field, and the collision cost a red build. `fmt-engine` and
 * `engine-tests` run in the same crate and answer about the same source, but
 * one was in the `fmt` group and the other in `engine`, so `gate.mjs engine`
 * ran clippy and the tests and skipped the one-second formatting check **on the
 * crate it had just been asked about**. It went green, the push went out, and
 * `formatting` was the only red job on `main` — which is, to the letter, the
 * finding this whole file was written to end. A name that reads as "check the
 * engine" has to check the engine.
 *
 * So a name selects on either axis and the union runs. `gate.mjs engine` is
 * every check about the engine crate; `gate.mjs fmt` is still every formatting
 * check across the three Rust trees, which is what `ci.yml`'s cheap job wants.
 */
// The bundle the browser checks drive: the wasm build. The editor job builds the
// wire bundle instead, where they cannot open the app at all, so there they are
// unmeasured rather than failed; the browser job builds this and requires them.
const WASM_BUNDLE = { built: "app/dist/assets/*.wasm" };
// The release engine, built by the cargo checks earlier in the same run. Checks
// that need it come after them in this list, which is the order they run in.
const RELEASE_ENGINE = { built: "engine/target/release/ksav" };

export const CHECKS = [
  {
    id: "fmt-engine",
    group: "fmt",
    tree: "engine",
    name: "engine formatting",
    cwd: "engine",
    command: ["cargo", "fmt", "--", "--check"],
    why: "The engine job has installed rustfmt since it was written and never invoked it.",
  },
  {
    id: "fmt-wasm",
    group: "fmt",
    tree: "wasm",
    name: "browser engine formatting",
    cwd: "wasm",
    command: ["cargo", "fmt", "--", "--check"],
    why: "A separate crate with its own manifest; formatting it is not implied by the engine.",
  },
  {
    id: "fmt-shell",
    group: "fmt",
    tree: "shell",
    name: "desktop shell formatting",
    cwd: "app/src-tauri",
    command: ["cargo", "fmt", "--", "--check"],
    why: "The third Rust tree, and the one that used to hold most of the drift.",
  },
  {
    id: "editor-imports",
    group: "editor",
    tree: "editor",
    name: "editor import graph",
    cwd: "app",
    command: ["node", "tools/imports.mjs"],
    why: "The main.ts split adds modules by the wave; the rule is one-waypoint " +
      "imports and an acyclic graph, and no typecheck will say so. Type-only " +
      "imports are erased at emit and are not edges; junk names (misc, utils, " +
      "helpers, common) are refused by the same walk.",
  },
  {
    id: "editor-lex",
    group: "editor",
    tree: "editor",
    name: "editor lexer module",
    cwd: "app",
    command: ["npm", "run", "build:lex"],
    why:
      "The editor's scanner is the engine's lexer compiled to wasm and embedded by build:lex; " +
      "the typechecker imports its generated bytes module and the suite's first scan compiles it.",
  },
  {
    id: "editor-types",
    group: "editor",
    tree: "editor",
    name: "editor typecheck",
    cwd: "app",
    command: ["npx", "tsc", "--noEmit"],
    why: "The suite runs bundled modules, so a type error can pass every assertion.",
  },
  {
    id: "editor-lint",
    group: "editor",
    tree: "editor",
    name: "editor lints",
    cwd: "app",
    // `--cache`, because this is the one check here that reads every module
    // through a typed program and the inner loop should not pay for it twice.
    // The cache lives under `node_modules/`, so a fresh checkout in CI gets a
    // cold run and no stale answers from a machine that is not this one.
    command: ["npx", "eslint", "--cache", "--cache-location", "node_modules/.cache/eslint/", "src"],
    why: "tsc is a type checker, not a linter: it cannot see a promise nobody awaits, " +
      "a promise handed where a `void` was wanted, or a cast that re-declares a shape. " +
      "The engine has clippy -D warnings; this is the app's half (#224).",
  },
  {
    id: "editor-suite",
    group: "editor",
    tree: "editor",
    name: "editor suite",
    cwd: "app",
    // Not `npm test`: one process fewer, and the filtered form (`npm test --
    // panels`) stays what it is — the inner loop, deliberately not the gate.
    command: ["node", "test/run.mjs"],
    why: "Every module in src/ built, every test/*.test.mjs run, and the documentation fence over both.",
  },
  {
    id: "browser-suite",
    group: "browser",
    tree: "editor",
    name: "browser suite",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/run.mjs"],
    why:
      "The whole suite against the `dist/` this machine has, which is the only way to run " +
      "the browser halves at all. `editor suite` is the same command in a job that builds the " +
      "wire bundle, where six files skip out loud because the ribbon and the Org parser are " +
      "the engine's (#248) — so that tally is short and `run.mjs` will not check the " +
      "documentation's counts against it. A group of its own rather than a workflow step, " +
      "because the second copy of a command is the drift the sweep in `gate.test.mjs` exists " +
      "to catch.",
  },
  // The rules over the whole app, in the bundle the browser job builds: every
  // control runs a command and every command has a key (#360), and random
  // walks through the commands keep a reload, a document's arrangement and the
  // caret where they belong (#359). `KSAV_RULES_SEED=random` is the nightly run.
  {
    id: "browser-surfaces",
    group: "browser",
    tree: "editor",
    name: "every control is a command with a key",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/surfaces.mjs"],
    why: "Four pane actions were mouse-only and nothing said so (#350).",
  },
  // The owner's first minute, replayed: the perek imported through the File
  // menu at 1440×900, and each bug found by looking at it (#340–#351) asked of
  // the window as a measurement — a gap in pixels, an opacity, a word count.
  {
    id: "browser-firstminute",
    group: "browser",
    tree: "editor",
    name: "what a writer sees in the first minute with a real document",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/firstminute.mjs"],
    why: "A dozen bugs found in a minute of looking, through a green gate, and none of their proposed tests written.",
  },
  // Every File-menu action (the list is `placement.ts`'s), from a fresh, a
  // typed, an emptied and an imported document, with the File System Access
  // pickers and without them: none may fail, and each must answer with
  // something a writer can see (TEST-STAGES.md 1 A).
  // The same first-minute measurements, over every corpus document rather than
  // the one perek: the window each document is derived into, looked at.
  {
    id: "browser-firstlook",
    group: "browser",
    tree: "editor",
    name: "what a writer sees first, in every document",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/firstlook.mjs"],
    why: "firstminute found a dozen bugs in one document; nothing asked whether the others show them too.",
  },
  // 3 A: no way of showing a document throws.
  {
    id: "browser-showing",
    group: "browser-slow",
    tree: "editor",
    name: "no way of showing a document throws",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/showing.mjs"],
    why: "A display command that throws does nothing for the writer, and CodeMirror only logs it: nothing else would tell.",
  },
  // 3 D: what a document draws after its import is what it draws after a reload.
  {
    id: "browser-survives",
    group: "browser",
    tree: "editor",
    name: "a reload draws what the import drew",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/survives.mjs"],
    why: "#347: a count left over from the document before was read as this one's until a reload.",
  },
  {
    id: "browser-fileactions",
    group: "browser",
    tree: "editor",
    name: "every File-menu action, from every state a writer reaches it in, fails nothing and answers",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/fileactions.mjs"],
    why: "An import that crashed from the menu, an Open that half-read a .org and exports that said nothing were each an action reached from a state no test had put it in.",
  },
  // Every control in the settings drawer, changed and reloaded: it takes the
  // change, and the reload brings it back (TEST-STAGES.md 4 D, the rule
  // behind #385).
  {
    id: "browser-reload",
    group: "browser",
    tree: "editor",
    name: "every setting a writer changes is still changed after a reload",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/reload.mjs"],
    why: "A reload came back with no toolbar and the wrong language (#385), and only that one path had a fence: no check asked whether the other settings come back.",
  },
  // 4 C, the page half: the drawer's page setup is the open document's.
  {
    id: "browser-pagesetup",
    group: "browser",
    tree: "editor",
    name: "the drawer's page setup is the open document's, however it was reached",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/pagesetup.mjs"],
    why: "Page setup lives in the document (B26), so a switch, a new document or a reload that showed another document's page would lay out one sefer with another's margins.",
  },
  // The window a writer arranged — boxes, what each shows, where the splitter
  // was dragged — is the window they get back (TEST-STAGES 7 D, 7 E).
  {
    id: "browser-arrangement",
    group: "browser",
    tree: "editor",
    name: "a split, dragged window comes back the same after a reload",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/arrangement.mjs"],
    why: "browser-reload holds the drawer's settings and browser-keeping the text; nothing asked whether the window's boxes and splitters come back, and previewboot.test.mjs holds only a tree it was given.",
  },
  // A seeded walk of split, swap, move and close through the pane menu keeps
  // every pane in one tab and every tab its own document (TEST-STAGES 4 A, 7 C).
  {
    id: "browser-panewalk",
    group: "browser",
    tree: "editor",
    name: "a random walk of pane moves keeps every pane once and every tab its document",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/panewalk.mjs"],
    why: "UAT 35: a pane moved to a tab arrived twice, or knocked out what the tab showed. browser-arrangement makes one split and one second tab; nothing walked the pane menu.",
  },
  // The preview follows the caret and the scroll the agreed way, in the running
  // app with a compiled preview (TEST-STAGES 5 E; UAT 1, 32, 33).
  {
    id: "browser-scroll",
    group: "browser",
    tree: "editor",
    name: "the preview follows the caret and the scroll without jumping",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/scroll.mjs"],
    why: "UAT 1, 32 and 33 were all scroll bugs the arithmetic tests (caretfollow, scrollmap) could not see: they stand in two boxes with no compiled preview and no real line heights.",
  },
  // The preview a writer proofs has the pages the PDF will have, for every
  // corpus document but biurim-tos (#378) (TEST-STAGES 5 A, C, F).
  {
    id: "browser-previewpages",
    group: "browser",
    tree: "editor",
    name: "every corpus document's preview has the PDF's page count",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/previewpages.mjs"],
    why: "The preview is Typst in WebAssembly and the PDF is the binary's Typst; nothing compared the two, so a writer could proof eleven pages and print twelve with every check green.",
  },
  // The preview comes back after a reload: its box, its pages drawn the same,
  // and its place (#433). Every corpus document but biurim-tos (#378) (TEST-STAGES 5 D).
  {
    id: "browser-previewreload",
    group: "browser",
    tree: "editor",
    name: "every corpus document's preview is the same after a reload",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/previewreload.mjs"],
    why: "browser-survives compares the source boxes and browser-arrangement the boxes; nothing compared the pages a writer was proofing before and after a reload.",
  },
  // Every popup a writer opens is on the window and on top: the chrome
  // registry's seven popups, each by its own door (TEST-STAGES 4 E).
  {
    id: "browser-popups",
    group: "browser",
    tree: "editor",
    name: "every popup a writer opens is on the window and on top",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/popups.mjs"],
    why: "browser-covered left out the popups that need a place in the text, and a menu anchored at a pointer near an edge is where an off-window box happens.",
  },
  // Each note line the preview prints is on the same page of the PDF: every
  // corpus document with notes but biurim-tos (#378) (TEST-STAGES 5 C).
  {
    id: "browser-notepages",
    group: "browser",
    tree: "editor",
    name: "every note the preview prints is on the same page of the PDF",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/notepages.mjs"],
    why: "Equal page counts still let a note sit on page 4 of the preview and page 5 of the PDF; a writer who proofed it under its line would print it a page late.",
  },
  {
    id: "browser-diagnostics",
    group: "browser-slow",
    tree: "editor",
    name: "each compile error shows, says its line, marks it, and goes there",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/diagnostics.mjs"],
    why: "The engine names a mistake's line, but nothing checked that the writer sees the row, that the line it names and marks is the mistake's own, or that a click lands there.",
  },
  // Every drawn word can be read, light and dark, over the corpus (TEST-STAGES 3 E).
  {
    id: "browser-legible",
    group: "browser-slow",
    tree: "editor",
    name: "every drawn word has its contrast and no line is cut off, in both themes",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/legible.mjs"],
    why: "Each theme's colours were chosen by eye on one document; nothing measured a note, a heading or a quote against what is behind it, so a dark-theme class could go unreadable with every check green.",
  },
  // The writer draws none of the markup the model consumed, over the corpus
  // (TEST-STAGES 3 C).
  {
    id: "browser-drawn",
    group: "browser",
    tree: "editor",
    name: "a writer box draws no command name and no escape backslash, in every corpus document",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/drawn.mjs"],
    why: "firstminute looked for drawn escapes in one perek; the hiding rules live in TypeScript beside the scanner, and nothing held them to it over the corpus (#342).",
  },
  // Nothing a writer needs is off the window or under something else, at five
  // window sizes, with every panel opened in turn (TEST-STAGES 4 E; UAT 11).
  {
    id: "browser-covered",
    group: "browser-slow",
    tree: "editor",
    name: "every control and every panel is on the window and on top, at five sizes",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/covered.mjs"],
    why: "UAT 11 (#124) was a control under another and #360 a bar off the edge of a narrow window; each was fixed where it was found, and no check asked the question at every size and for every panel.",
  },
  // Every toggle a writer can press, on and off: the two looks differ
  // (TEST-STAGES.md 4 E, UAT 3 and 6).
  {
    id: "browser-toggles",
    group: "browser",
    tree: "editor",
    name: "every toggle looks different on and off",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/toggles.mjs"],
    why: "A chip that was on and drawn as off was pressed again and turned off (UAT 3, 6); aria-pressed told a screen reader, and nothing asked what a sighted writer sees.",
  },
  // A box that shuts the page says so, and holds the keyboard (TEST-STAGES 4 E,
  // #399, #401).
  {
    id: "browser-dialogs",
    group: "browser",
    tree: "editor",
    name: "every modal is a named dialog and takes the keyboard",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/dialogs.mjs"],
    why: "Every overlay was a bare div: no dialog announced, and in three of them the keyboard stayed in the document, so typing went under the box (#399, #401). Nothing opened them to ask.",
  },
  // Every way in to a command does what its key does: the menu row, the
  // palette and the button, each from the same start (TEST-STAGES 4 B).
  {
    id: "browser-doors",
    group: "browser-slow",
    tree: "editor",
    name: "a command's menu row, palette row and button do what its key does",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/doors.mjs"],
    why: "browser-explore presses each command one way. Nothing asked whether View ▸ Zoom in does what Ctrl+= does, and it did not (#429).",
  },
  // The document is still there afterwards: a reload, a killed tab, Save As
  // and Open, over the corpus (TEST-STAGES 7 A, 7 D).
  {
    id: "browser-keeping",
    group: "browser-slow",
    tree: "editor",
    name: "a reload, a crash and Save As keep the text",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/keeping.mjs"],
    why: "Every other browser check asks what the window does with a document; none asked whether it was still there afterwards, which is the writer's first fear.",
  },
  // An English document reads left to right, a Hebrew one right to left, in
  // the source and the preview, and the caret and the alignment row follow
  // (TEST-STAGES 3 G; UAT 8, 30, 31).
  {
    id: "browser-direction",
    group: "browser",
    tree: "editor",
    name: "an English document opens left to right",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/direction.mjs"],
    why: "Every other browser check opens Hebrew; the first English document a writer opened came up right to left (UAT 30) and nothing asked.",
  },
  {
    id: "browser-typing",
    group: "browser",
    tree: "editor",
    name: "Enter and brackets do what they show, pressed in the app",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/typing.mjs"],
    why: "UAT 10's fix was right in lists.ts and the app still wrote פריט on Enter inside a note: the unit tests call the module, and only a pressed key shows whether the key reaches it.",
  },
  {
    id: "browser-noteswriter",
    group: "browser",
    tree: "editor",
    name: "a note is a marker in the body box and its whole prose in the notes box",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/noteswriter.mjs"],
    why: "The body box left note text at its foot and the notes box was not WYSIWYG: the writer could not write a footnote in the writing view.",
  },
  {
    id: "browser-uatedit",
    group: "browser",
    tree: "editor",
    name: "ordinary writing does what it shows before the registry has answered",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/uat-uatedit.mjs"],
    why: "The owner found a footnote bug within a second of using the app: unit tests only try cases somebody thought of, and a writer types into a list or a table before the engine's answer arrives.",
  },
  // The corpus the rule checks read over: the table in `corpus.mjs`, the page
  // that says what each document is for, and the folder, held to each other in
  // both directions, plus the size budget that keeps the clone quick (#365).
  // No browser and no TeX: it is a source sweep with a stat.
  {
    id: "editor-corpus",
    group: "editor",
    tree: "editor",
    name: "the corpus is whole and says what each document is for",
    cwd: "app",
    command: ["node", "test/rules/corpus.mjs"],
    why:
      "A document with no row is a shape nobody wrote down; a row with no document is a " +
      "claim that stopped being true. The ceiling on every rule check is this folder.",
  },
  // The fences, shown red on demand (#371). Every `# mutants:` header in this
  // repository is a claim that the check beside it can fail; this applies each
  // claim and expects it to, and fails on a mutation that survives.
  {
    id: "editor-mutants",
    group: "editor",
    tree: "editor",
    name: "every declared mutation still turns its fence red",
    cwd: "app",
    command: ["node", "test/mutants.mjs"],
    why: "Three of these were verified by hand once. A fence that stops being able to go red is the failure this whole plan is about.",
  },
  // `UAT.org`, made executable: every complaint the owner wrote after using the
  // product has a row naming what carries it — an issue, a wish, or nothing at
  // all (#369). A new line with no row is red, which is what keeps the list a
  // work list instead of a document.
  {
    id: "editor-uat",
    group: "editor",
    tree: "editor",
    name: "every complaint in UAT.org is carried by something or says it is not",
    cwd: "app",
    command: ["node", "test/rules/uat.mjs"],
    why: "34 complaints from real use, none of them executable until now.",
  },
  // UAT 28 (#481): the installed shortcut is the one launch path this tree
  // cannot click. What the tree can answer — the manual remedy in the
  // troubleshooting page, the shell reading its own `.desktop`/`.lnk` at
  // startup and reporting a deleted target, the stale `ksav://` repair, the
  // installer and uninstaller wiring, and the startup guards a `.desktop`
  // launch relies on — is watched here; the install-and-click half stays
  // manual and is named in the report.
  {
    id: "editor-shortcut",
    group: "editor",
    tree: "editor",
    name: "the installed shortcut's tree half is watched: remedy, stale launcher, stale scheme, installer",
    cwd: "app",
    command: ["node", "test/rules/shortcut.mjs"],
    why:
      "UAT 28 (clicking the shortcut opened nothing) had no watcher, so the half that can " +
      "be read from the tree — remedy, the shell's launcher check, stale ksav:// repair, " +
      "installer and startup guards — was watched by nothing.",
  },
  {
    id: "browser-explore",
    group: "browser-slow",
    tree: "editor",
    name: "random command walks keep the rules",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/explore.mjs"],
    why:
      "Each browser test is one path somebody thought of; a reload that forgot the language " +
      "(#336) and a document that lost its arrangement (#352) were on paths nobody had.",
  },
  {
    id: "engine-clippy",
    group: "engine",
    tree: "engine",
    name: "engine lints",
    cwd: "engine",
    command: ["cargo", "clippy", "--all-targets", "--", "-D", "warnings"],
    why: "The engine's standard is zero warnings; this enforces it rather than trusting it.",
  },
  {
    id: "engine-tests",
    group: "engine",
    tree: "engine",
    name: "engine tests",
    cwd: "engine",
    // `cargo nextest run` compiles and runs every unit and integration test
    // binary, but deliberately not doc tests, and schedules the tests within
    // one binary across processes rather than threads. The engine suite has
    // forty integration binaries and a handful of long tests; nextest runs the
    // long ones beside the short ones and gives each its own process. It is the
    // pinned 0.9.154 in `ci.yml` and the sequence is in the lockfile.
    command: ["cargo", "nextest", "run"],
    releasable: true,
    why: "The compiler, the registries and every fence written against them.",
  },
  // nextest does not run doc tests, so they are not silently lost: this is the
  // half of `cargo test` that nextest leaves out, and it is named as its own
  // check so the engine job still runs everything `cargo test` ran.
  {
    id: "engine-doctests",
    group: "engine",
    tree: "engine",
    name: "engine doc tests",
    cwd: "engine",
    command: ["cargo", "test", "--doc"],
    releasable: true,
    why: "nextest does not run doc tests; this is the part of cargo test it leaves out.",
  },
  // The LaTeX engine's builds (`BACKENDS.md` §9 step 3). `engine-tests` runs
  // the same file, and there its builds skip on a machine with no TeX; here
  // `KSAV_REQUIRE_TEX` makes a skip a failure, so this check passing means
  // LuaLaTeX built the documents. The flake's `tex` shell has the TeX.
  {
    id: "engine-latex",
    group: "latex",
    tree: "engine",
    name: "engine builds with LuaLaTeX",
    cwd: "engine",
    needs: { bin: "lualatex" },
    env: { KSAV_REQUIRE_TEX: "1" },
    command: ["cargo", "test", "--test", "main", "--", "latex::"],
    releasable: true,
    why: "A writer whose output no TeX ever ran is a writer of plausible-looking text.",
  },
  // The checks below ask the engine's `format` and `direction` services (#442):
  // the view's own Org and Word readers and Markdown/plain-text writers are
  // deleted, so a corpus document is converted by the release binary, the same
  // answer the writer's import gets. They live beside the other latex checks
  // because the engine binary is built by the cargo tests above.
  //
  // The importer held over the whole corpus: no note text outside a note, no
  // note dropped, a title that stays a title, and a round trip through Org that
  // says the same words and the same markup (#366). No browser.
  {
    id: "editor-roundtrip",
    group: "latex",
    tree: "editor",
    needs: RELEASE_ENGINE,
    name: "the importer keeps every note, and a round trip keeps the document",
    cwd: "app",
    command: ["node", "test/rules/roundtrip.mjs"],
    why:
      "#364 and #353 were found by a person reading an imported document, and the round " +
      "trip found four more that nobody had looked at.",
  },
  // The same complaints, asked again of the code: a closed issue is a claim,
  // and UAT 20's (#129) held only for the spelling its fence used (#388).
  {
    id: "editor-uatlive",
    group: "latex",
    tree: "editor",
    needs: RELEASE_ENGINE,
    name: "the UAT complaints a module can answer are gone, in the writer's spelling",
    cwd: "app",
    command: ["node", "test/rules/uatlive.mjs"],
    why: "A fix fenced in one spelling left the writer's spelling broken.",
  },
  // The writer's words, asked of every export over the whole corpus: UAT 20
  // was two lines; the rule is every document, in text, Markdown and Org.
  {
    id: "editor-exports",
    group: "latex",
    tree: "editor",
    needs: RELEASE_ENGINE,
    name: "every export carries the writer's words and notes, and none of ksav's markup",
    cwd: "app",
    command: ["node", "test/rules/exports.mjs"],
    why: "An export was checked on two lines; a real document lost notes to Org (#391) and printed backslashes (#392).",
  },
  // The editing rules' own half that a Rust unit test cannot see: the eight
  // services the view calls (#444), asked over the loopback with the arguments
  // the view sends. The TypeScript copies are deleted; this is their replacement
  // check.
  {
    id: "editor-editrules",
    group: "latex",
    tree: "editor",
    needs: RELEASE_ENGINE,
    name: "the eight editing services answer the rules the view asks them",
    cwd: "app",
    command: ["node", "test/rules/editrules.mjs"],
    why:
      "#444 deleted the TypeScript editing rules; a renamed request field or a drifted " +
      "answer shape would only show in a writer's hands.",
  },
  {
    id: "editor-spellings",
    group: "latex",
    tree: "editor",
    needs: RELEASE_ENGINE,
    name: "every Org spelling of a note, an emphasis and a heading imports as its plain form does",
    cwd: "app",
    command: ["node", "test/rules/spellings.mjs"],
    why:
      "The corpus holds the spellings its writers happened to use; a file that uses another " +
      "one put its note in the body text (#396), and no corpus check could see it.",
  },
  {
    id: "editor-docdir",
    group: "latex",
    tree: "editor",
    needs: RELEASE_ENGINE,
    name: "an imported document opens in the direction of its prose, in every shape and both languages",
    cwd: "app",
    command: ["node", "test/rules/docdir.mjs"],
    why:
      "The direction guess counted ksav's own Hebrew markup, so an English list or table opened " +
      "right to left (#404); the corpus's one English document had prose enough to hide it.",
  },
  {
    id: "editor-wordimport",
    group: "latex",
    tree: "editor",
    needs: { bin: "pandoc", built: "engine/target/release/ksav" },
    name: "a Word document imports with its notes, words, headings, title and lists",
    cwd: "app",
    command: ["node", "test/rules/wordimport.mjs"],
    why:
      "The Word reader had no check against a real .docx: every corpus document is made " +
      "into Word by pandoc, and its XML says what the import must give back (#418, #419). " +
      "The reader is the engine's `format` service now (#442), so this needs the release binary too.",
  },
  // The same for ConTeXt (BACKENDS.md step 8): its tests live in the main test
  // binary (`context::`), and its own first run makes the format (about two
  // minutes in a fresh cache). The `tex` shell's TeX Live carries the `context` package.
  {
    id: "engine-context",
    group: "latex",
    tree: "engine",
    name: "engine builds with ConTeXt",
    cwd: "engine",
    needs: { bin: ["lualatex", "context"] },
    env: { KSAV_REQUIRE_TEX: "1" },
    command: ["cargo", "test", "--test", "main", "--", "context::"],
    releasable: true,
    why: "The second TeX writer, held to the same rule: a TeX ran what it wrote.",
  },
  // One real document through all three engines, compared from the PDFs
  // (#358): page count, headings, numbering, notes and missing glyphs, with
  // Typst as the reference, and each TeX engine run with no TeX to find. Known
  // breaks are listed by issue in `app/test/rules/expected.mjs`.
  {
    id: "engine-corpus",
    group: "latex",
    tree: "engine",
    name: "a real document agrees across engines",
    // In `engine`, because the engine is its subject; the runner finds the app's
    // Org reader and the corpus from its own path.
    cwd: "engine",
    needs: { bin: ["lualatex", "context"], built: "engine/target/release/ksav" },
    env: { KSAV_REQUIRE_TEX: "1" },
    command: ["node", "../app/test/rules/engines.mjs"],
    why:
      "Every engine test compared one engine with a hand-made fixture, and a minute with a " +
      "real perek found five bugs they had all passed (#353-#357).",
  },
  // The printed page's direction, read off the PDF: the short lines of an ltr
  // document end at the left edge, of an rtl one at the right. Needs the
  // release binary, which this job's cargo tests have built.
  {
    id: "latex-pdfdir",
    group: "latex",
    tree: "editor",
    name: "the PDF is printed in the document's direction",
    cwd: "app",
    needs: RELEASE_ENGINE,
    command: ["node", "test/rules/pdfdir.mjs"],
    why:
      "Every direction check read the HTML or the editor; nothing looked at the printed page, " +
      "where the Typst prelude sets the direction on its own.",
  },
  // Both spellings of a command print the same PDF. Needs the release binary.
  {
    id: "latex-printspellings",
    group: "latex",
    tree: "editor",
    name: "both spellings of a command print the same",
    cwd: "app",
    needs: RELEASE_ENGINE,
    command: ["node", "test/rules/printspellings.mjs"],
    why:
      "drawn.mjs compares the spellings in the writer; the printed page comes from the prelude's own " +
      "English names, and nothing built a PDF from them.",
  },
  // One document kept in each way the engine reads a file — plain, CRLF, a
  // BOM, the JSON wrapper — prints the same pages. Needs the release binary.
  {
    id: "latex-keptspellings",
    group: "latex",
    tree: "editor",
    name: "each way of keeping a file prints the same",
    cwd: "app",
    needs: RELEASE_ENGINE,
    command: ["node", "test/rules/keptspellings.mjs"],
    why:
      "The app saves the JSON wrapper and other tools save plain text; docfile.rs reads both, " +
      "and nothing printed one document from each to compare. A BOM is #437.",
  },
  // No two printed lines collide, read off the PDFs of the templates and the
  // corpus. Needs the release binary.
  {
    id: "latex-linegaps",
    group: "latex",
    tree: "editor",
    name: "no printed line collides with the one above",
    cwd: "app",
    needs: RELEASE_ENGINE,
    command: ["node", "test/rules/linegaps.mjs"],
    why:
      "A line set on top of another is still text, so every text check passed while the " +
      "Article's closing source sat 6.7pt under its last line (#424).",
  },
  {
    id: "latex-marksprint",
    group: "latex",
    tree: "editor",
    name: "bold and italic print as the ribbon says they are",
    cwd: "app",
    needs: RELEASE_ENGINE,
    command: ["node", "test/rules/marksprint.mjs"],
    why:
      "The ribbon lights B and I from the markup, the page sets them in the engine; " +
      "nothing compared the two answers.",
  },
  // The HTML and Word exports, over the corpus: the release binary's
  // `/compile` is `compile_html`, which the node side could not reach (#395).
  {
    id: "latex-htmlexport",
    group: "latex",
    tree: "editor",
    name: "the HTML export carries every word and note, in the document's direction",
    cwd: "app",
    needs: RELEASE_ENGINE,
    command: ["node", "test/rules/htmlexport.mjs"],
    why:
      "The text, Markdown and Org exports were read over the corpus; the HTML and Word exports " +
      "were not, and they dropped every title and centred line (#410).",
  },
  // Every decision about a document is made by the core, and the client only
  // decides how it looks (TEST-STAGES 2 C, #368, #442/#443/#444).
  {
    id: "editor-owners",
    group: "editor",
    tree: "editor",
    name: "one owner for every decision about a document, and it is the engine",
    cwd: "app",
    command: ["node", "test/rules/owners.mjs"],
    why:
      "The boundary ratchet said 'no worse than today'. The target is that the client decides nothing " +
      "about the document — not the words, not the direction, not what Enter does.",
  },
  // Typing and previewing stay cheap, asserted as work rather than as time
  // (TEST-STAGES 2 C; the counts are the same on an idle machine and a loaded one).
  {
    id: "editor-registries",
    group: "editor",
    tree: "editor",
    name: "no setting and no string outlives the code that used it",
    cwd: "app",
    command: ["node", "test/rules/registries.mjs"],
    why:
      "A dead setting is invisible to every other check: it is typed, defaulted, stored, " +
      "drawn and reloaded, and the one line that would have read it is what is missing " +
      "(#434 took an hour to find by hand; it is now one row). The same question in the " +
      "dictionaries finds copy nobody can reach — and strings a call site asks for that " +
      "do not exist, which print a raw key at the writer.",
  },
  {
    id: "rules-lint",
    // The **editor** group, not `fmt`: this needs the app's `node_modules`, and the
    // formatting job does not install them. In `fmt` it ran `npx eslint`, downloaded
    // eslint 10, and died on `Cannot find package '@eslint/js'` — a check whose red was
    // about the job it was in, not about any fence (found by CI on 2026-12-15).
    // `--no-install`, so a checkout without the packages says that in one line instead
    // of fetching a different major.
    group: "editor",
    tree: "editor",
    name: "no fence names a variable nobody declared",
    cwd: "app",
    command: ["npx", "--no-install", "eslint", "test/rules", "tools"],
    why:
      "`node --check` parses a fence and does not resolve a name, so a rule that used a " +
      "variable its own file had renamed parsed clean and threw `ReferenceError: " +
      "POPULATION is not defined` inside a CI job — two fences at once, minutes into a " +
      "run (2026-12-15). `no-undef` is the one rule that answers exactly that; the rest " +
      "of the recommended set is off for these files, on purpose.",
  },
  {
    id: "browser-interference",
    group: "browser",
    tree: "editor",
    name: "two things at once do not lose the writer's work",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/interference.mjs"],
    why:
      "Every other browser fence waits before it looks, which is exactly what hides a reload " +
      "during a compile, an undo while the preview is being laid out, and a second window on the " +
      "same sefer. The undo fence measures one thread of actions; this measures two.",
  },
  {
    id: "browser-undoable",
    group: "browser",
    tree: "editor",
    name: "one Ctrl+Z takes back one thing the writer did",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/undoable.mjs"],
    why:
      "The undo stack is the difference between a document and one a writer can afford to type " +
      "into. `undo.test.mjs` proves the hard rule over states; nothing drove the app's own " +
      "commands and pressed Ctrl+Z where the caret actually is — which is where #447 lives.",
  },
  {
    id: "browser-incremental",
    group: "browser",
    tree: "editor",
    name: "a keystroke costs what changed, not the whole document",
    cwd: "app",
    needs: WASM_BUNDLE,
    command: ["node", "test/rules/incremental.mjs"],
    why:
      "Nothing measured the typing path's work, so a preview could re-walk a 500 KB sefer per " +
      "keystroke with every check green — and does: six characters cost six whole-document scans (#445).",
  },
  // Nothing new reads the document without someone classifying it: the population
  // is computed from the tree, the classification is written by hand with a
  // category, and the count may only fall (TEST-STAGES 2 C, #368).
  {
    id: "editor-readers",
    group: "editor",
    tree: "editor",
    name: "every module that reads the document is classified, and the model count only falls",
    cwd: "app",
    command: ["node", "test/rules/readers.mjs"],
    why:
      "`boundary` counts grammar importers and `owners` names the decisions, and both have hand-written " +
      "populations: a new module answering a document question would be on neither list.",
  },
  // A second GUI, written against the wire and nothing else: one HTML file with
  // no import from `app/src`, served from its own origin (TEST-STAGES 2 C).
  {
    id: "engine-minigui",
    group: "latex",
    tree: "editor",
    name: "a client with no code from this app can open, read and save a document",
    cwd: "app",
    needs: RELEASE_ENGINE,
    command: ["node", "test/rules/minigui.mjs"],
    why:
      "'Trivial to bolt on a different GUI' is a claim about the core, and the only way to test it is to " +
      "write a client that knows nothing else. Its panel is the list of what the core cannot answer.",
  },
  // The .typ a writer keeps is their document plus one header, and the 528 KB
  // prelude is the same bytes for every document (TEST-STAGES 6 B, UAT 22).
  {
    id: "engine-typfile",
    group: "latex",
    tree: "editor",
    name: "the exported .typ is the document plus a header, not a second prelude",
    cwd: "app",
    needs: RELEASE_ENGINE,
    command: ["node", "test/rules/typfile.mjs"],
    why:
      "UAT 22 said the exported typst file is outrageously large; nothing asked what the document's " +
      "own part of it weighs, so a prelude inlined per export would be invisible.",
  },
  // Generated documents (#372): one-place mutations of the corpus, asking the
  // engine and the TypeScript scanner to survive shapes no real sefer contains —
  // the half-written note, the bracket with no partner, the heading inside a note.
  // `KSAV_FUZZ=400` at nightly scale; 24 per push.
  {
    id: "editor-generated",
    group: "latex",
    tree: "editor",
    name: "the engine and the scanner survive generated documents",
    cwd: "app",
    needs: RELEASE_ENGINE,
    command: ["node", "test/rules/generated.mjs"],
    why: "Every other rule check measures documents people wrote; a keystroke produces shapes none of them contain.",
  },
  // The grammar walk (#372): well-formed documents generated from the same table
  // the prelude is generated from (`engine/facts.gen.json`), compiled by every
  // engine and required to print the text they were given. 24 documents per
  // engine and a covering set of TeX builds per push; `KSAV_GRAMMAR=2000
  // KSAV_GRAMMAR_SEED=random` is the nightly walk.
  {
    id: "editor-grammarwalk",
    group: "latex",
    tree: "editor",
    name: "well-formed documents from the command table compile and print, in every engine",
    cwd: "app",
    needs: RELEASE_ENGINE,
    command: ["node", "test/rules/grammarwalk.mjs"],
    why:
      "The other half of generated documents: the registry's own table is the grammar, and nothing " +
      "generated a well-formed document from it in all three engines and asked for its own text back.",
  },
  // Two scanners, one document: the TypeScript scan and the engine's, held equal
  // over the corpus (#367). It needs the engine binary, so it runs in the job
  // that builds one; anywhere else it says so and exits 0, and `--require` is
  // what turns that into a failure in the run that claims to measure it.
  {
    id: "corpus-scanners",
    group: "latex",
    tree: "editor",
    name: "the two scanners say the same thing about every document",
    cwd: "app",
    needs: RELEASE_ENGINE,
    command: ["node", "test/rules/scanners.mjs"],
    why:
      "The engine's scan mirrors `spans.ts` by hand, and nothing had ever compared them. " +
      "This is also the oracle that lets the TypeScript scanner be retired (#368).",
  },
  {
    id: "corpus-understood",
    group: "latex",
    tree: "editor",
    name: "the engine reads the same notes and commands after an Org round trip",
    cwd: "app",
    needs: RELEASE_ENGINE,
    command: ["node", "test/rules/understood.mjs"],
    why:
      "roundtrip.mjs keeps the words, read by the TypeScript; stage 2 is the engine's, and a note can keep " +
      "its words and still stop being a note (#436).",
  },
  {
    id: "engine-wasm",
    group: "engine",
    tree: "engine",
    name: "engine builds for the browser",
    cwd: "engine",
    // `check`, not `build`: this is not about the artefact, it is about whether
    // the crate has a second target at all. It is the cheapest question that
    // can be asked of it — the compiler and nothing else.
    command: ["cargo", "check", "--lib", "--target", "wasm32-unknown-unknown"],
    // The check that was missing for sixteen pushes (#172): `facts.rs` named
    // `crate::server`, `server` is `#[cfg(not(target_arch = "wasm32"))]`, and
    // nothing on this desk ever asked the engine to compile for a target that
    // does not have it. `ci.yml`'s wasm job builds the browser engine, so the
    // red existed — for a quarter of an hour, in a job that a cancelled macOS
    // run (#173) hid from the run list. A failed build is not a fence until it
    // is one command away from the person who broke it.
    why: "The browser engine is a shipping target and the only way to know the engine still has one.",
  },
  {
    id: "shell-clippy",
    group: "shell",
    tree: "shell",
    name: "desktop shell lints",
    cwd: "app/src-tauri",
    // Asked before it runs rather than discovered in a pkg-config transcript
    // (#181). The shell links WebKitGTK, which only the `desktop` dev shell
    // carries — see NEED_FIELD below.
    needs: { pkg: "gdk-3.0", shell: "desktop", appliesTo: "linux" },
    // `dpr-probe` so the render check's command is linted somewhere. A check
    // that is compiled only by the check that runs it is a check whose code can
    // rot unobserved, and the next person to run it gets a clippy error on code
    // they have never read.
    command: ["cargo", "clippy", "--all-targets", "--features", "dpr-probe", "--", "-D", "warnings"],
    // Added with this runner. Clippy was gated on one of the three Rust trees,
    // which is the same shape as the formatting gap: a rule stated once and
    // applied where somebody happened to write the step.
    why: "The shell is Rust too, and nothing was linting it.",
  },
  {
    id: "shell-tests",
    group: "shell",
    tree: "shell",
    name: "desktop shell tests",
    cwd: "app/src-tauri",
    needs: { pkg: "gdk-3.0", shell: "desktop", appliesTo: "linux" },
    command: ["cargo", "test", "--features", "dpr-probe"],
    why: "The path allowlist, the deep link and the Girsa desk.",
  },
  {
    id: "shell-render",
    group: "shell",
    tree: "shell",
    name: "desktop render scale",
    needs: { pkg: "gdk-3.0", shell: "desktop", appliesTo: "linux" },
    // `app/src-tauri`, not `app`: a check belongs in the cwd of the tree it is
    // about, and the editor checks already own `app`. The script sits in
    // `app/tools` with the app's other tooling and resolves its own paths, so it
    // does not care which directory it is called from.
    cwd: "app/src-tauri",
    command: ["node", "../tools/render-check.mjs"],
    // The first check here that opens a window, and the only one that can fail
    // for a reason no amount of `cargo test` can see: WebKitGTK handing the page
    // a device scale of -1/96 under native Wayland, which collapses the chrome
    // and makes the editor unusable while every unit test stays green (#101).
    why: "The shipped UI had no coverage at all — a cargo test never opens a window.",
  },
  // ---------------------------------------------------------------- the elisp
  //
  // The Emacs package had no checks in this runner at all, which cost twice.
  //
  // First, nobody could run them from a plain checkout: `node tools/gate.mjs` was
  // the one command the README documents, and the package's 66 tests lived only in
  // `ci.yml`, so a worker editing `.el` code had no inner loop that ran them and a
  // green gate said nothing about the package.
  //
  // Second, and this is the one that shipped: the client has its own reader for
  // every service, and #234 moved two services to the envelope and left two
  // readers behind — `M-x ksav-insert-command` offered `ok · commands` to anybody
  // who installed it. `ksav-write.el` and `ksav-engine.el` were edited by a
  // commit whose gate never opened them.
  {
    id: "emacs-compile",
    group: "emacs",
    tree: "emacs",
    name: "Emacs package byte-compile",
    cwd: "editors/emacs",
    // A program, not a library. `needs` carried only `pkg` until this check
    // existed, and a need that cannot say "the machine has no Emacs" would have
    // reported a desk without Emacs as a red package — #181's fault in a
    // different costume.
    needs: { bin: "emacs" },
    // Every `.el` in the directory, not a list: the list was written when there
    // were three and a fourth arrived generated.
    command: ["emacs", "-Q", "--batch", "-L", ".", "-l", "gate-options.el", "-f", "batch-byte-compile", "./*.el"],
    // A byte-compile warning in an elisp package is what a `tsc` error is in the
    // editor: it compiles either way, and the warning is the only thing that will
    // ever mention a free variable or a function that is not there.
    why: "A warning about a free variable is the only thing that mentions a function that is gone.",
  },
  {
    id: "emacs-tests",
    group: "emacs",
    tree: "emacs",
    name: "Emacs package tests",
    cwd: "editors/emacs",
    needs: { bin: "emacs" },
    // The offline half **asked for by name**. It used to be decided by looking
    // for a `ksav' binary, which made it a live run on any machine that had one
    // installed — the check that is supposed to need nothing took eight minutes
    // and failed on exactly that. See `ksav-tests--engine-wanted-p'.
    env: { KSAV_EMACS_TEST_OFFLINE: "1" },
    command: ["emacs", "-Q", "--batch", "-L", ".", "-l", "ksav.el", "-l", "ksav-tests.el", "-f", "ert-run-tests-batch-and-exit"],
    why: "The client has its own reader for every service, and nothing here called one.",
  },
  // The suite twice, and the two runs are two different claims about two
  // different machines.
  //
  // This one is the package's *live* half: half of `ksav-tests.el` drives a real
  // engine — a real Typst compile, a real PDF, the real Hebrew speller — and
  // without one those tests skip. The skip is honest and declared, and a green
  // tick over fifteen tests that did not run is the lie #91 is about, so this
  // check sets `KSAV_EMACS_LIVE` and the absence of a binary becomes an error.
  //
  // The engine is a **build product**, not an installed program: `engine/target`
  // is ignored, so a fresh clone has no binary and has done nothing wrong. The
  // need says so in those words and `runCheck` puts its directory in front of the
  // search path, which is what `ksav-start` finds it through.
  {
    id: "emacs-tests-live",
    group: "emacs",
    tree: "emacs",
    name: "Emacs package tests, live",
    cwd: "editors/emacs",
    needs: { bin: "emacs", built: "engine/target/release/ksav" },
    env: { KSAV_EMACS_LIVE: "1" },
    command: ["emacs", "-Q", "--batch", "-L", ".", "-l", "ksav.el", "-l", "ksav-tests.el", "-f", "ert-run-tests-batch-and-exit"],
    why: "Seventeen tests skip without an engine, and the one that catches a dead front end is among them.",
  },
];

/**
 * What a check needs from the machine, and how to get it.
 *
 * #181: four checks of the `shell` group went red on a desk where nothing was
 * wrong with the tree — WebKitGTK is in `desktopPkgs` in
 * `flake.nix`, which is the **`desktop`** shell, and the gate was being run in
 * the default one. What the reader got was sixty lines of `pkg-config`
 * transcript and no sentence saying which shell has these packages. Two things
 * were wrong with that:
 *
 *   - a missing system library is not a verdict about the tree. The same commit
 *     is green on CI and green here under the right shell, and reporting it in
 *     the same red as a real failure teaches people that the gate is red for
 *     reasons that mean nothing;
 *   - the way from the red to `nix develop .#desktop` did not exist in the
 *     output at all.
 *
 * So a check may declare `needs: { pkg, shell }`. Before it runs, `pkg-config
 * --exists` is asked; if the answer is no, the check is **not measured here**
 * and says so, with the command that would measure it. It fails the run only
 * when the run is asked to require it (`--require`, which is what CI passes), so
 * a local reader gets an honest "not measured" instead of a red about their
 * machine.
 *
 * #193: `pkg` is a question only Linux can be asked. `gdk-3.0` is what the
 * *Linux* build of the shell links; Windows links WebView2 and macOS links
 * WebKit, and neither has `pkg-config` at all. So the three `shell` checks were
 * reported unmeasured on Windows — with the remedy `nix develop .#desktop`, a
 * command that cannot exist there — while `cargo test --features dpr-probe` and
 * `cargo clippy … -D warnings` both build and pass on that machine, measured.
 * A need therefore carries the platforms it is about: `appliesTo: "linux"`.
 * Everywhere else the check runs and its result is a verdict about the tree,
 * which is what it was always meant to be.
 */
export const NEED_FIELD = "needs";

/** The groups, in the order they appear above. */
export const GROUPS = [...new Set(CHECKS.map((c) => c.group))];

/**
 * What each group is, in one line, for `--help`.
 *
 * A table rather than a field on every check: the group is the unit a person
 * asks for and the unit `ci.yml` splits jobs on, so the sentence belongs to the
 * group and not to the fourth check that happens to be filed under it.
 */
export const GROUP_NOTES = {
  fmt: "formatting, in all three Rust trees",
  editor: "the application: import graph, typecheck, lints, the whole suite",
  browser: "the whole suite again, in the one job whose bundle carries the engine",
  "browser-slow": "the longest browser rules, in a CI job of their own so neither job outgrows its time limit",
  engine: "the engine crate: lints, tests, and the wasm target still compiles",
  shell: "the desktop shell — needs WebKitGTK, which is the `desktop` dev shell",
  emacs: "the Emacs package: byte-compile, then the suite offline and live",
  wasm: "the wasm build of the engine, in the browser and on a wire",
  latex: "the TeX engines' builds, LuaLaTeX and ConTeXt — the `tex` dev shell",
};

/** The flags, so that a typo is an error rather than a quietly weaker run. */
// `--without=<id>` is a flag with a value, matched by prefix rather than by
// equality, so it is not in this list; a bare `--without` is not a flag here.
export const FLAGS = ["--release", "--require", "--deep", "--help", "-h"];

/** The ids a `--without=` flag names, one flag or several (`--without=a,b`). */
export function withoutFlag(args) {
  return args
    .filter((a) => a.startsWith("--without="))
    .flatMap((a) => a.slice("--without=".length).split(","))
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * What `node tools/gate.mjs --help` prints.
 *
 * `docs/your-first-change.md` tells a reader that `--help` lists the groups, and
 * it did not: `--help` fell through `args.filter((a) => !a.startsWith("-"))` and
 * ran **the whole gate**, sixteen checks and two cargo builds, on a page that
 * promised a list. Worse in the other direction, because the same filter made
 * `--require` a word that may be misspelled: a workflow that said `--requird`
 * would run every check, skip the ones it cannot build, and pass. Silently.
 *
 * So unknown flags are an error now, and the help is a function rather than a
 * paragraph — `gate.test.mjs` holds it to the groups and the checks it claims to
 * list.
 */
export function usage() {
  const lines = [
    "everything that has to pass before a push, as one command",
    "",
    "  node tools/gate.mjs                  every check",
    "  node tools/gate.mjs <name> …         part of it",
    "  node tools/gate.mjs [name …] --require   a check this shell cannot build is a failure",
    "  node tools/gate.mjs [name …] --release   the cargo checks that take it, with it",
    "  node tools/gate.mjs [name …] --deep      the whole population, not this push's rotation",
    "  node tools/gate.mjs [name …] --without=<id>[,<id>…]   all of it but those checks",
    "  node tools/gate.mjs quick           only what the git diff against main can affect",
    "",
    "A name is a group (a kind of check), a tree (a body of code), or one check by",
    "its id. Naming a tree runs every check about that tree, formatting included.",
    "`--without=` takes checks out of the selection by id, so CI can run the long",
    "ones in a job (or a matrix leg) of their own.",
    "",
    "groups:",
    ...GROUPS.map((g) => `  ${g.padEnd(8)} ${GROUP_NOTES[g] ?? ""}`.trimEnd()),
    "",
    "trees:",
    `  ${TREES.join(" ")}`,
    "",
    `checks (${CHECKS.length}):`,
    ...CHECKS.map((c) => `  ${c.id.padEnd(18)} ${c.group}/${c.tree}  ${c.cwd}: ${c.command.join(" ")}`),
  ];
  return lines;
}

/** The trees, in the order they appear above. */
export const TREES = [...new Set(CHECKS.map((c) => c.tree))];

/** Every name the command line accepts: a group, a tree, or one check's id. */
export const NAMES = [...new Set([...GROUPS, ...TREES, ...CHECKS.map((c) => c.id)])];

/**
 * The checks a list of names asks for. No names means the whole gate.
 *
 * A name matches on either axis, so `engine` is the engine group *and* the
 * engine tree. The union, never the intersection — the failure this replaces
 * was a selection that quietly returned less than the name promised.
 *
 * A check's own id is a name too. CI splits the browser rules across a matrix,
 * and the unit it fans out on is one rule — asking for it by group would run
 * the whole group on every leg and pay for the same checks six times.
 */
export function select(names) {
  if (!names.length) return CHECKS;
  return CHECKS.filter((c) => names.includes(c.group) || names.includes(c.tree) || names.includes(c.id));
}

/**
 * The selection a run is left with: what its names chose, less `--without=`.
 *
 * An id in `without` that the names never chose is an error rather than a
 * no-op — `--without=browser-doors` beside a name that does not reach it would
 * read as "the long one is left out" while the long one still runs.
 */
export function without(chosen, ids) {
  const unknown = ids.filter((id) => !CHECKS.some((c) => c.id === id));
  const outer = ids.filter((id) => !unknown.includes(id) && !chosen.some((c) => c.id === id));
  return { kept: chosen.filter((c) => !ids.includes(c.id)), unknown, outer };
}

/**
 * Can this machine build what this check is about?
 *
 * `has` is injected so a test can ask both answers without a machine that lacks
 * WebKitGTK. In a real run it is `pkg-config --exists`, which is the same
 * question the cargo build will ask four minutes later — asked in a millisecond,
 * before the reader has started waiting.
 *
 * `platform` is injected for the same reason and a better one: a need is often
 * about one platform's linker, and the default `process.platform` made this
 * answer about the reader's machine rather than about the check (#193).
 */
export function missingNeed(
  check,
  has = pkgConfigHas,
  platform = process.platform,
  hasBin = (bin) => onPath(bin, process.env.PATH ?? "", platform),
) {
  if (!check.needs) return null;
  const scope = check.needs.appliesTo;
  const scoped = !scope || [].concat(scope).includes(platform);
  if (!scoped) return null;
  // A *program*, which is what `emacs` is — the first need here that is not a
  // library `pkg-config` can answer about. Same rule as #181 and #193: "this
  // machine has no Emacs" is a fact about the machine and not a verdict on the
  // package, so it gets a `-` rather than a failure.
  if (check.needs.bin) {
    const built = providedByBuild(check.needs, platform);
    const answeredByBuild = built ? path.basename(built).replace(/\.exe$/i, "") : null;
    const gone = [].concat(check.needs.bin).find((b) => b !== answeredByBuild && !hasBin(b));
    // Only the part that is missing, not the whole need: a check can need a
    // program **and** a build product (`pandoc` and the release engine), and
    // returning both made the `–` line blame the engine — which was built and
    // working — for the absent program.
    if (gone) return { bin: gone };
    // `built` names a binary this tree produces rather than one installed
    // anywhere. Absent, that is also a fact about the checkout — `engine/target`
    // is ignored, so a fresh clone has no binary and has done nothing wrong — and
    // it is the difference between the live half of the package's suite running
    // and skipping, so it is a need rather than a footnote in the command.
    if (check.needs.built && !built) return { built: check.needs.built };
    return null;
  }
  // A build product alone: the release engine, or the wasm bundle the browser
  // checks drive. Not a library, so `pkg-config` is never asked about it.
  if (check.needs.built && !providedByBuild(check.needs, platform)) return check.needs;
  if (!check.needs.pkg) return null;
  if (has(check.needs.pkg)) return null;
  return check.needs;
}

function pkgConfigHas(name) {
  const done = spawnSync("pkg-config", ["--exists", name], { stdio: "ignore" });
  return done.status === 0;
}

/**
 * Is `bin` a program this shell can run?
 *
 * The directories are walked rather than the program spawned: a check that ran
 * `emacs --version` to answer "is there an emacs" would pay a second of start-up
 * on every gate run, and the question is about the directory, not the version.
 */
export function onPath(bin, pathVar = process.env.PATH ?? "", platform = process.platform) {
  const exts = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  return pathVar
    .split(path.delimiter)
    .filter(Boolean)
    .some((dir) => exts.some((ext) => existsSync(path.join(dir, bin + ext))));
}

/**
 * The binary a `built` need names, if this checkout has built one.
 *
 * Separate from `missingNeed` because `runCheck` needs the same answer to put
 * the directory in front of the search path — and two implementations of "where
 * is the engine binary" would disagree about `.exe` on the first Windows run.
 */
export function providedByBuild(needs, platform = process.platform) {
  if (!needs?.built) return null;
  const base = path.join(KSAV, needs.built);
  // `dir/*.wasm`: a file the bundler names with a hash, so only its kind is known.
  if (path.basename(base).startsWith("*")) {
    const dir = path.dirname(base);
    const tail = path.basename(base).slice(1);
    const hit = existsSync(dir) && readdirSync(dir).find((f) => f.endsWith(tail));
    return hit ? path.join(dir, hit) : null;
  }
  const file = platform === "win32" && !base.endsWith(".exe") ? `${base}.exe` : base;
  return existsSync(file) ? file : null;
}

/**
 * One sentence about what a check is missing, for the `-` line.
 *
 * It used to be `need.pkg is not in this shell`, written out at both call sites,
 * which was true while every need was a `pkg-config` library. A missing *program*
 * is not in a shell, it is not on the machine, and a `built` binary is not built
 * yet — three different sentences for three different things to do about it.
 */
export function needLabel(need) {
  if (!need) return "";
  if (need.pkg) return `${need.pkg} is not in this shell`;
  if (need.built) return `${need.built} is not built here`;
  return `${[].concat(need.bin).join(" and ")} is not on this machine's search path`;
}

/**
 * The command that would measure a check this shell cannot.
 *
 * Printed instead of the check's own command, because the check's own command is
 * what the reader already has and what just failed to make sense.
 *
 * The `nix develop` half is advice about a Linux desk. Printed on Windows it is
 * a command the reader cannot run, pointing at a shell that does not exist there
 * (#193), so the plain command is what they get.
 */
export function howToRun(check, names, platform = process.platform) {
  const inner = `cd ksav/${check.cwd} && ${check.command.join(" ")}`;
  if (!check.needs) return inner;
  // `nix develop` is advice about a *system library* and the dev shell that
  // carries it. A missing program or an unbuilt binary is fixed by installing the
  // program or running the build, neither of which a dev shell knows about.
  if (check.needs.bin || !check.needs.shell) return inner;
  if (platform !== "linux") return inner;
  const group = names?.length ? names.join(" ") : check.group;
  return (
    `nix develop .#${check.needs.shell} --command bash -c ` +
    `"cd ksav && node tools/gate.mjs ${group}"`
  );
}

/**
 * The exit code, as a question about three facts rather than nine branches.
 *
 * A failure is a failure. A check that could not be measured here is **not** one
 * — unless the run was asked to require it, which is what CI does, because a
 * runner without WebKitGTK is a broken runner (#181).
 */
export function verdict(results, require, names = []) {
  if (results.some((r) => !r.ok)) return 1;
  if (require && results.some((r) => r.unmeasured && required(r.check, names))) return 1;
  return 0;
}

/**
 * Whether `--require` holds this run to a check: when the run named the
 * check's group, or named nothing and is the whole gate.
 *
 * A check reached only through its tree is about that tree, and it runs when the
 * machine can build it, but its group may need a shell the run was never in.
 * `engine-latex` is about the engine and needs LuaLaTeX: the three engine jobs
 * select it by tree and have no TeX, and requiring it there turned three
 * platforms red over a fact about their runners. The `latex` job names the
 * group, runs in the `tex` shell and requires it, and `gate.test` holds every
 * check with a need to some job that names its group with `--require`.
 */
export function required(check, names) {
  return !names.length || names.includes(check.group) || names.includes(check.id);
}

/**
 * What to say when the run is over.
 *
 * Split out of `main` so it can be tested, and it needs testing because the
 * sentence it used to print was false. A run of two checks out of nine ended
 * with **"the gate is green"**, which is the same shape as the acceptance run
 * that stopped halfway and reported that nothing had failed: a partial answer
 * wearing a complete one's words. Selecting a group is a normal, correct thing
 * to do — `ci.yml` does it in five jobs — so the fix is not to forbid it but to
 * say which checks did not run, every time, by name.
 */
export function summarise(results, skipped, names = []) {
  const failed = results.filter((r) => !r.ok);
  const unmeasured = results.filter((r) => r.unmeasured);
  // `–` for a check this machine cannot build, `✓` for one that passed, `✗` for
  // one that failed. Three marks, because they are three different facts and
  // the whole of #181 is that the first was being reported as the third.
  const lines = results.map((r) =>
    r.unmeasured
      ? `– ${r.check.name.padEnd(32)} not measured here: ${needLabel(r.unmeasured)}`
      : `${r.ok ? "✓" : "✗"} ${r.check.name.padEnd(32)} ${r.secs.toFixed(1)}s`,
  );

  if (unmeasured.length) {
    lines.push(`\n${unmeasured.length} not measured here, and not a verdict on the tree:`);
    for (const r of unmeasured) lines.push(`  ${r.check.id}: ${howToRun(r.check, names)}`);
  }
  if (failed.length) {
    lines.push(`\n${failed.length} of ${results.length} failed. To reproduce:`);
    for (const r of failed) lines.push(`  ${howToRun(r.check, names)}`);
    return lines;
  }
  // The floor from the other side: a run where everything was skipped is not a
  // green run, it is a run that measured nothing.
  if (unmeasured.length === results.length) {
    lines.push(`\nnothing was measured — every chosen check needs a library this shell does not have.`);
    return lines;
  }
  const passed = results.filter((r) => r.ok && !r.unmeasured).length;
  const unmeasuredNote = unmeasured.length
    ? `, ${unmeasured.length} not measured here`
    : "";

  if (!skipped.length) {
    lines.push(
      unmeasured.length
        ? `\n${passed} of ${results.length} checks passed${unmeasuredNote}.` +
            ` Not the whole gate: the checks above were not run.`
        : `\nthe gate is green — ${results.length} checks`,
    );
    return lines;
  }
  lines.push(
    `\n${passed} of ${CHECKS.length} checks passed${unmeasuredNote}. This was not the whole gate —` +
      ` ${skipped.length} did not run:`,
  );
  for (const c of skipped) lines.push(`  ${c.id.padEnd(16)} ${c.cwd}: ${c.command.join(" ")}`);
  const elsewhere = skipped.filter((c) => c.needs?.shell);
  if (elsewhere.length) {
    lines.push(
      `\n${elsewhere.length} of those need the desktop shell, which is where their system libraries are:`,
    );
    lines.push(`  ${howToRun(elsewhere[0])}`);
  }
  lines.push(`\nnode tools/gate.mjs   — all of them`);
  return lines;
}

/**
 * The command shapes that belong to this file and nowhere else.
 *
 * `app/test/gate.test.mjs` sweeps the workflow and every living page for these,
 * so the list is exported rather than written twice. A mention in prose is not a
 * command — the sweep looks inside shell fences and `run:` values only.
 */
export const GATE_VERBS = [
  "cargo fmt",
  "cargo clippy",
  "cargo test",
  "npx tsc",
  "npm test",
  "node test/run.mjs",
  "tools/render-check.mjs",
  // A **build** recipe, and the first one here (#115). The list held only check
  // commands, so `wasm-pack build --target web --release --out-dir pkg` was free
  // to be re-spelled in four files — two of them in directories the sweep never
  // opened. It lives in `ksav/tools/wasmbuild.mjs` now.
  "wasm-pack build",
  // The Emacs package's two commands, added when they moved here. The verdict
  // sweep is what makes "everything calls the runner" true rather than intended,
  // and it was only ever as complete as this list: a `.el` suite spelled out in a
  // workflow was invisible to it, which is how the package's tests stayed outside
  // the gate for as long as they did.
  "batch-byte-compile",
  "ert-run-tests-batch-and-exit",
];

/**
 * What `node tools/gate.mjs quick` runs, from the files a diff touches.
 *
 * The whole gate is the promise; this is the inner loop for a change that is
 * already committed (or about to be). One file maps to the one body of code it
 * can break, and nothing else runs: a change under `engine/` selects the engine
 * checks, a change under `app/src/` selects the editor checks, a change to the
 * workflow or this runner selects the two files that read them. Markdown is the
 * documentation fence, which `editor suite` carries.
 *
 * A workflow or gate change is read by `gate.test.mjs` and `workflows.test.mjs`
 * and by no module of the application, so the suite is filtered to those two
 * files rather than rebuilt and run whole.
 *
 * An unknown path selects nothing on purpose: a file this table does not know
 * is a file no check in it is about, and the summary says so rather than
 * running the whole gate and calling it quick. `quick` never selects itself
 * into NAMES: a name is a group, a tree or a check id, and it is none of them.
 */
export function quickPlan(changed) {
  const names = new Set();
  const filters = new Set();
  let wholeEditor = false;
  for (const raw of changed) {
    const f = raw.replace(/\\/gu, "/");
    if (f.startsWith("ksav/engine/")) names.add("engine");
    else if (f.startsWith("ksav/wasm/")) names.add("wasm");
    else if (f.startsWith("ksav/app/src-tauri/")) names.add("shell");
    else if (f.startsWith("ksav/editors/")) names.add("emacs");
    else if (f.startsWith(".github/workflows/") || f.startsWith("ksav/tools/")) {
      filters.add("gate");
      filters.add("workflows");
    } else if (/^ksav\/app\/test\/(?:gate|workflows|runner)\.test\.mjs$/u.test(f)) {
      filters.add(f.slice("ksav/app/test/".length, f.length - ".test.mjs".length));
    } else if (f.startsWith("ksav/app/") || /\.md$/u.test(f)) {
      wholeEditor = true;
    }
  }
  if (wholeEditor) {
    names.add("editor");
    filters.clear();
  }
  return { names: [...names], filters: [...filters] };
}

/** The files the working tree differs in from main (committed or not), plus untracked ones. */
export function changedFiles() {
  const git = (args) => spawnSync("git", args, { cwd: KSAV, encoding: "utf8" });
  const out = new Set();
  // The base is the nearest integration branch, not simply `main`.
  //
  // This branch is stacked on `work/kint`, which is hundreds of commits ahead of
  // `main`; `git merge-base HEAD origin/main` is therefore the branch point of
  // the whole stack and the diff against it is 663 files, which selects the
  // whole gate — the opposite of quick. The merge-base with the candidate that
  // is newest is the commit this branch actually left.
  let base = null;
  let newest = -1;
  for (const ref of ["origin/main", "main", "origin/work/kint", "work/kint"]) {
    const r = git(["merge-base", "HEAD", ref]);
    if (r.status !== 0 || !r.stdout.trim()) continue;
    const sha = r.stdout.trim();
    const at = Number((git(["show", "-s", "--format=%ct", sha]).stdout ?? "0").trim()) || 0;
    if (at > newest) {
      newest = at;
      base = sha;
    }
  }
  if (base) {
    const d = git(["diff", "--name-only", base]);
    for (const line of (d.stdout ?? "").split(/\r?\n/u)) if (line.trim()) out.add(line.trim());
  } else {
    const d = git(["diff", "--name-only", "HEAD"]);
    for (const line of (d.stdout ?? "").split(/\r?\n/u)) if (line.trim()) out.add(line.trim());
  }
  const untracked = git(["ls-files", "--others", "--exclude-standard"]);
  for (const line of (untracked.stdout ?? "").split(/\r?\n/u)) if (line.trim()) out.add(line.trim());
  return [...out];
}

/** `node tools/gate.mjs quick`: run only what the diff against main can affect. */
function quickMain() {
  const files = changedFiles();
  if (!files.length) {
    console.log("quick: nothing differs from main — nothing to run");
    return 0;
  }
  console.log(`quick: ${files.length} changed file(s) against main`);
  const plan = quickPlan(files);
  // `select([])` is the whole gate — no names means everything — so an empty
  // plan must not be handed to it: a diff that only touches the workflow is two
  // files, not all ninety checks.
  const chosen = plan.names.length ? select(plan.names) : [];
  const filterCheck = plan.filters.length
    ? {
        id: "quick-tests",
        group: "editor",
        tree: "editor",
        name: `editor suite (${plan.filters.join(" ")})`,
        cwd: "app",
        command: ["node", "test/run.mjs", ...plan.filters],
      }
    : null;
  const steps = filterCheck ? [...chosen, filterCheck] : chosen;
  if (!steps.length) {
    console.log("quick: no check in the gate is about these files — nothing to run");
    return 0;
  }
  const results = [];
  for (const check of steps) {
    const need = missingNeed(check);
    if (need) {
      console.log(`\n– ${check.name}  (${check.cwd}) — not run: ${needLabel(need)}`);
      results.push({ check, secs: 0, ok: true, shown: check.command.join(" "), unmeasured: need });
      continue;
    }
    results.push(runCheck(check, false, false));
  }
  console.log("\n" + "-".repeat(60));
  const skipped = CHECKS.filter((c) => !chosen.includes(c));
  for (const line of summarise(results, skipped, plan.names)) console.log(line);
  return verdict(results, false, plan.names);
}

/**
 * The argv a check runs with, `--release` included where the check takes it.
 *
 * `--release` is a cargo flag and has to come before the `--` that hands the
 * rest to the test binary. Appending it to the end put it in the filter's
 * place — `cargo test --test main -- latex:: --release` — and the test binary
 * answered `error: Unrecognized option: 'release'` (#52060238230).
 */
export function checkArgv(check, release = false) {
  const argv = [...check.command];
  if (!release || !check.releasable) return argv;
  const sep = argv.indexOf("--");
  if (sep === -1) argv.push("--release");
  else argv.splice(sep, 0, "--release");
  return argv;
}

/** One check, run where it belongs. Returns the seconds it took, or null if it failed. */
function runCheck(check, release, deep = false) {
  const cwd = path.join(KSAV, check.cwd);
  const argv = checkArgv(check, release);
  const shown = argv.join(" ");

  // `env` and `built` are how a check states the two things the Emacs package
  // needs and nothing else here did: a variable that makes its skips errors, and
  // a binary that is a **build product** rather than a program installed
  // somewhere. The package finds the engine through `executable-find`, so the
  // directory the build put it in has to be in front of `PATH` — spelled once,
  // here, instead of in every job and every reader's shell history.
  const env = { ...process.env, ...(check.env ?? {}) };
  // `--deep` measures the whole population: the heavy documents a normal push
  // rotates through one quarter at a time (`test/rules/budget.mjs`), and the
  // absolute timings a normal run only reports. This is the run that belongs on a
  // schedule or before a release, not on every push.
  if (deep) env.KSAV_POPULATION = "all";
  // The gate means to queue: two heavy checks in a row are the same machine, and a
  // fence inside it should wait for its turn rather than give up after a couple of
  // minutes (see `takeHeavy` in `rules/budget.mjs`).
  env.KSAV_HEAVY_WAIT_MS = String(25 * 60_000);
  const built = providedByBuild(check.needs);
  if (built) env.PATH = `${path.dirname(built)}${path.delimiter}${env.PATH ?? ""}`;

  console.log(`\n→ ${check.name}  (${check.cwd}: ${shown})`);
  const began = process.hrtime.bigint();
  // Through a shell, because `npx` and `cargo` are `.cmd` shims on Windows and
  // spawn will not find them otherwise. One string rather than a command and an
  // argument array: node deprecates the second form under `shell: true`
  // (DEP0190) precisely because the arguments are concatenated anyway. Every
  // word here is a literal in this file, so there is nothing to inject.
  const done = spawnSync(shown, { cwd, env, stdio: "inherit", shell: true });
  const secs = Number(process.hrtime.bigint() - began) / 1e9;

  if (done.error) {
    console.log(`✗ ${check.name} could not start: ${done.error.message}`);
    return { check, secs, ok: false, shown };
  }
  return { check, secs, ok: done.status === 0, shown };
}

function main() {
  const args = process.argv.slice(2);
  const release = args.includes("--release");
  const deep = args.includes("--deep");
  // `--require` makes a check this shell cannot build a failure. CI passes it,
  // because a runner with no WebKitGTK is a broken runner and should say so;
  // a desk where the same commit is green under `nix develop .#desktop` is not,
  // and saying so in the same red as a real failure is what teaches people to
  // stop reading the gate (#181).
  const require = args.includes("--require");
  if (args.includes("--help") || args.includes("-h") || args.includes("help")) {
    console.log(usage().join("\n"));
    return;
  }
  // A flag this file does not have is a typo, and every one of them was silently
  // a *weaker* run: `--requird` skipped what it could not build instead of
  // failing, and `--releasee` quietly ran debug. Neither says anything.
  const unknownFlag = args.filter((a) => a.startsWith("-") && !FLAGS.includes(a) && !a.startsWith("--without="));
  if (unknownFlag.length) {
    console.error(`no such flag: ${unknownFlag.join(", ")}\n\nnode tools/gate.mjs --help`);
    process.exit(2);
  }
  const wanted = args.filter((a) => !a.startsWith("-"));

  if (wanted.includes("quick")) {
    // `quick` is a mode, not a group or a check: it picks its own checks from
    // the diff. Extra names beside it would be a contradiction, so refuse them.
    const rest = wanted.filter((w) => w !== "quick");
    if (rest.length || withoutFlag(args).length) {
      console.error("quick takes no group names and no --without= — it picks the checks from the diff");
      process.exit(2);
    }
    process.exit(quickMain());
  }

  const unknown = wanted.filter((g) => !NAMES.includes(g));
  if (unknown.length) {
    console.error(`no such group or tree: ${unknown.join(", ")}\nnames: ${NAMES.join(" ")}`);
    process.exit(2);
  }

  const less = without(select(wanted), withoutFlag(args));
  if (less.unknown.length) {
    console.error(`--without= names no check: ${less.unknown.join(", ")}\n\nnode tools/gate.mjs --help`);
    process.exit(2);
  }
  if (less.outer.length) {
    console.error(
      `--without= names a check this run never chose: ${less.outer.join(", ")}` +
        `\n  the names chosen here select: ${select(wanted).map((c) => c.id).join(" ")}`,
    );
    process.exit(2);
  }
  const chosen = less.kept;
  console.log(
    `${chosen.length} check${chosen.length === 1 ? "" : "s"}` +
      (wanted.length ? ` in ${wanted.join(", ")}` : "") +
      (release ? ", release" : ""),
  );

  // Every check runs, even after one fails. The failure this file exists to
  // stop is a red that hid behind another red — or rather, a red that everybody
  // stopped reading. Stopping at the first one would report a single name and
  // leave the rest of the answer unmeasured.
  // Asked before anything runs: a missing system library is a fact about this
  // shell, and learning it in a millisecond rather than after a build's worth of
  // pkg-config transcript is the difference between a message and a mystery.
  const results = [];
  for (const check of chosen) {
    const need = missingNeed(check);
    if (need) {
      console.log(
        `\n– ${check.name}  (${check.cwd}) — not run: ${needLabel(need)}`,
      );
      results.push({ check, secs: 0, ok: true, shown: check.command.join(" "), unmeasured: need });
      continue;
    }
    results.push(runCheck(check, release, deep));
  }

  console.log("\n" + "-".repeat(60));
  const skipped = CHECKS.filter((c) => !chosen.includes(c));
  for (const line of summarise(results, skipped, wanted)) console.log(line);

  const unmeasured = results.filter((r) => r.unmeasured && required(r.check, wanted));
  const code = verdict(results, require, wanted);
  if (code && unmeasured.length && !results.some((r) => !r.ok)) {
    console.log(
      `\n--require: ${unmeasured.length} check(s) could not be measured in this shell,` +
        ` and this run was asked to require them.`,
    );
  }
  if (code) process.exit(code);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const check of CHECKS) {
    if (!existsSync(path.join(KSAV, check.cwd))) {
      console.error(`${check.id}: ${check.cwd} does not exist under ${KSAV}`);
      process.exit(2);
    }
  }
  main();
}
