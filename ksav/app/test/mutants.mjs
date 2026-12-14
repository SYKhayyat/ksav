// The fences, shown red on demand (#371).
//
//   node test/mutants.mjs          # every mutant, in order
//   node test/mutants.mjs grammar  # the ones whose fence id matches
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

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { dirOf } from "../tools/paths.mjs";

const HERE = dirOf(import.meta.url);
const APP = path.resolve(HERE, "..");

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
const MUTANTS = [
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
        from: '    file: "plaintext",\n    service: null,',
        to: '    file: "markup",\n    service: null,',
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
    // The engine is not on every machine, so this one may be skipped rather than
    // failed when there is no binary — the run says why.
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
    steps: [{ replace: "src/markdown.ts", from: '  linebreak: "\\n",', to: '  linebreak: "\\\\\\n",' }],
  },  {
    id: "exports-plain-drops-note",
    fence: "exports",
    why: "the plain-text export drops what a note says, and a writer's .txt is missing every note with no sign of it",
    run: ["node", "test/rules/exports.mjs"],
    red: /✗ exports/u,
    steps: [{ replace: "src/markdown.ts", from: "note: (text) => ` (${text})`,", to: 'note: () => "",' }],
  },
  {
    id: "exports-markdown-short-a-note",
    fence: "exports",
    why: "the Markdown export writes one definition fewer than it cites, so the last note points at nothing",
    run: ["node", "test/rules/exports.mjs"],
    red: /✗ exports/u,
    steps: [{ replace: "src/markdown.ts", from: "all.map((n, k) => `[^${k + 1}]: ${n}`)", to: "all.slice(0, -1).map((n, k) => `[^${k + 1}]: ${n}`)" }],
  },
  {
    id: "exports-plain-keeps-heading-command",
    fence: "exports",
    why: "the plain-text export writes a heading as ksav spells it, `#כותרת1[…]`, and the writer's .txt shows markup",
    run: ["node", "test/rules/exports.mjs"],
    red: /✗ exports/u,
    steps: [{ replace: "src/markdown.ts", from: "heading: (_level, text) => `\\n\\n${text}\\n\\n`,", to: "heading: (level, text) => `\\n\\n#כותרת${level}[${text}]\\n\\n`," }],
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
    id: "roundtrip-note-grows-each-trip",
    fence: "roundtrip",
    why: "every Org export puts a backslash in front of a note, and the import escapes it: the words survive (rule 5 drops backslashes), and the note grows on every save and reopen, which is #393's shape",
    run: ["node", "test/rules/roundtrip.mjs"],
    red: /✗ roundtrip/u,
    steps: [{ replace: "src/org.ts", from: "`[fn:${k + 1}] ${n}`", to: "`[fn:${k + 1}] \\\\${n}`" }],
  },
  {
    id: "spellings-numbered-labels-only",
    fence: "spellings",
    why: "the reader takes a citation's label as digits only, so `[fn:rava]` is not a note: the corpus spells its labels as numbers and stays green",
    run: ["node", "test/rules/spellings.mjs"],
    red: /✗ spellings/u,
    steps: [{ replace: "src/org.ts", from: ".replace(/\\[fn:([^\\]:]+)\\]/g, (_m, label: string) => {", to: ".replace(/\\[fn:([0-9]+)\\]/g, (_m, label: string) => {" }],
  },
];

/** `git status --porcelain` for one path: empty means clean. */
function dirty(rel) {
  try {
    return execFileSync("git", ["status", "--porcelain", "--", rel], { cwd: APP, encoding: "utf8" }).trim();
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
      const before = readFileSync(abs, "utf8");
      if (!ours) saved.push([abs, before]);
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
    // this runner exists to find.
    if (mutant.rebuild) {
      try {
        execFileSync("npm", ["run", mutant.rebuild], { cwd: APP, encoding: "utf8", stdio: "pipe" });
      } catch (e) {
        return { red: false, output: `${e.stdout ?? ""}${e.stderr ?? ""}`, why: `rebuilding ${mutant.rebuild} failed` };
      }
    }
    try {
      execFileSync(mutant.run[0], mutant.run.slice(1), { cwd: APP, encoding: "utf8", stdio: "pipe" });
    } catch (e) {
      red = true;
      output = `${e.stdout ?? ""}${e.stderr ?? ""}`;
    }
    return { red, output };
  } finally {
    for (const [abs, before] of saved) writeFileSync(abs, before);
    // Restoring the source makes it newer than the bundle the mutant built into
    // it, and every browser fence refuses to measure a stale build — so a run
    // that rebuilt once and stopped would leave eleven files throwing
    // "refusing to measure a stale build" for the next person. Build back.
    if (mutant.rebuild) {
      try {
        execFileSync("npm", ["run", mutant.rebuild], { cwd: APP, encoding: "utf8", stdio: "pipe" });
      } catch {
        console.log(`  (the rebuild after restoring ${mutant.id} failed — rebuild before trusting a browser fence)`);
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
function namesFence(output, mutant) {
  const pattern = mutant.red ?? new RegExp(`✗ ${mutant.fence}\\.test\\.mjs`, "u");
  return pattern.test(output);
}

const only = process.argv[2];
const chosen = only ? MUTANTS.filter((m) => m.id.includes(only) || m.fence.includes(only)) : MUTANTS;

let killed = 0;
const survived = [];
const skipped = [];
for (const m of chosen) {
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
    for (const line of output.split("\n").filter((l) => l.startsWith("✗") || l.startsWith("FAIL")).slice(0, 4)) {
      console.log(`    ${line}`);
    }
    continue;
  }
  killed++;
  console.log(`✓ ${m.id} — ${m.fence}.test.mjs went red`);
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
  `\nmutants · ${killed} killed, ${survived.length} survived, ${skipped.length} skipped of ${chosen.length}`,
);
process.exitCode = survived.length ? 1 : 0;
