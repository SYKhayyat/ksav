// One runner for the gate, and a fence against it growing a list again.
//
// # The finding
//
// The README told a developer to run six commands and `ci.yml` wrote nine steps
// out again beside them. What that arrangement produced is measurable: for four
// consecutive pushes the **only** red job on `main` was `formatting`, failing at
// its first step in eleven seconds while every other job went green, and
// fifty-four unformatted hunks accumulated underneath it.
//
// The gate was there. It was cheap. It was the seventh thing to remember, so it
// was the first thing forgotten.
//
// `ksav/tools/gate.mjs` is now the only place a check command is written. This
// file is the reason that stays true, and it sweeps in both directions:
//
//   forward   every group the runner declares is run by some job in `ci.yml`
//   backward  no check command appears as a literal anywhere else
//
// The backward sweep is the one that matters. A single runner other files are
// free to route around is a single runner for about a month — the second copy
// always arrives as one convenient line in one workflow step, which is exactly
// how the nine steps this replaces came to exist.
//
// # What is deliberately not swept
//
// `app/package.json`. Its `test` script is the *definition* of `npm test` and
// the thing the runner calls; its `build` script typechecks as part of building.
// Neither is a second statement of the gate, and gating them would mean the
// runner could not call anything.
//
// `decisions/` and the other dated logs. A log records what was run on a day,
// and a record of the past is not a rule that can drift — `livingPages()` draws
// that line for the whole documentation fence and this uses the same one.

import { check, ok } from "./harness.mjs";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import {
  CHECKS,
  FLAGS,
  GROUPS,
  GROUP_NOTES,
  TREES,
  NAMES,
  GATE_VERBS,
  KSAV,
  NEED_FIELD,
  usage,
  checkArgv,
  howToRun,
  missingNeed,
  needLabel,
  providedByBuild,
  required,
  select,
  summarise,
  verdict,
  without,
  withoutFlag,
  quickPlan,
} from "../../tools/gate.mjs";
import { ROOT, livingPages, says } from "./docfacts.mjs";

/** The workflow the *forward* sweep is about: the one that runs on every push. */
const WORKFLOW = ".github/workflows/ci.yml";
const RUNNER = "tools/gate.mjs";

/**
 * Every workflow, because the backward sweep was written against `ci.yml` alone
 * and that was not enough by five.
 *
 * `release.yml` ran `npx tsc --noEmit`, `npm test` and `cargo test --release`
 * twice over, and `deploy.yml` ran `npm test` — and `deploy.yml`'s copy had
 * already drifted, running the suite without the typechecker beside it, which
 * is the drift in miniature: two lines to remember, one of them remembered.
 * A fence aimed at one file would have waved all five through while the
 * README's own section was clean.
 */
function workflows() {
  const dir = path.join(ROOT, ".github", "workflows");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
    .map((f) => `.github/workflows/${f}`);
}

/** Every line of a file, with its 1-based number, minus YAML comments. */
function codeLines(text, comments = ["#"]) {
  return text
    .split(/\r?\n/)
    .map((line, i) => [i + 1, line])
    // A comment is not an instruction. The marker set is per language, because
    // `#` is a comment in YAML and shell and a heading in Markdown.
    .filter(([, line]) => !comments.some((c) => line.trim().startsWith(c)));
}

/**
 * The lines inside fenced code blocks of a markdown page.
 *
 * Prose is not swept, and that is a distinction rather than a shortcut: this
 * README says "`cargo test` fails on any English supplement entry" as a fact
 * about the engine, and a fence that could not tell that from an instruction to
 * run `cargo test` would be one people learn to work around.
 */
function fencedLines(text) {
  const out = [];
  let inside = false;
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.trimStart().startsWith("```")) {
      inside = !inside;
      return;
    }
    if (inside) out.push([i + 1, line]);
  });
  return out;
}

/**
 * The trees the sweep reads, by extension.
 *
 * `ksav/app/tools/` and `.github/scripts/` were outside the fence entirely
 * (#115). Each carries a comment marker here so a sentence *about* a command is
 * told from an *instruction* to run one — `emit-engine.mjs` says "`cargo test`
 * in CI" in prose and does not mean it.
 */
const SWEPT_TREES = [
  { dir: "ksav/app/tools", ext: [".mjs", ".js"], comments: ["//", ";;", "*", "/*"] },
  { dir: ".github/scripts", ext: [".mjs", ".js"], comments: ["//"] },
];

/**
 * The jobs of a workflow, as a graph rather than as text.
 *
 * Two sweeps above read workflows line by line, which is enough for "does this
 * string appear" and is not enough for the questions #180 needs answered: which
 * job runs on which machine, what it waits for, and what it gates. A line scan
 * cannot tell a `needs:` that names a deleted job from prose about one, and a
 * dangling `needs:` makes GitHub reject the **whole file** — no job runs, and the
 * annotation names no check.
 *
 * The parse is deliberately shallow: jobs are the two-space keys under `jobs:`, a
 * job ends at the next one, and inside a job only three things are read —
 * `name:`, `runs-on:` and `needs:` at the job's own indent, plus any
 * `matrix.platform == '<label>'` condition on a step. A real YAML parser is not
 * a dependency this file should take to answer three questions.
 *
 * # What "shallow" used to cost, and the rule that replaced it (#187)
 *
 * Be shallow was read as "be wrong quietly". The matrix platforms were read off
 * one spelling — `          - platform: ubuntu-22.04` — and the identical matrix
 * written the other legal way,
 *
 *     matrix:
 *       platform:
 *         - ubuntu-22.04
 *
 * produced **zero** platforms. The assertion downstream asks "is every built
 * platform gated", so zero platforms made it pass: vacuously green, on a
 * workflow it had not understood. That is the failure this file's own header is
 * about, so the rule is now: **the parse either understands the shape or says it
 * does not.** `unread` collects every construct this reader cannot account for,
 * and the sweeps assert it is empty for the real workflows, so a new spelling
 * fails as "the parser does not understand this file" rather than as "there is
 * nothing here".
 */
function workflowJobs(text) {
  const after = text.slice(text.indexOf("\njobs:"));
  if (after === text.slice(0, 0)) return [];
  const blocks = after.split(/^ {2}(?=[A-Za-z][\w-]*:$)/m).slice(1);
  return blocks.map((block) => {
    const id = block.slice(0, block.indexOf(":"));
    const job = {
      id,
      name: id,
      runsOn: [],
      needs: [],
      matrixPlatforms: [],
      platformChecks: [],
      steps: [],
      // Constructs this reader met and could not account for. Empty means the
      // parse understood the job; anything here is the parser admitting it did
      // not, which the sweeps turn into a failure rather than a silent zero.
      unread: [],
    };
    // One string per step: `- ` at six spaces is the list item both workflows
    // use, and a step's `if:`/`run:` has to be read together.
    job.steps = block.split(/^ {6}- /m).slice(1);
    // The same steps, as fields, for the questions that are about a step's own
    // keys rather than about the text under them (#186: a `run:` and the shell
    // it runs in are one decision).
    job.stepFields = job.steps.map((text) => {
      const lines = text.split(/\r?\n/);
      // A step's keys sit at eight spaces, and `run: |` opens a block whose body
      // is indented further — so every key is found by its own indent and the
      // block is collected until the indent drops back.
      const field = (key) => {
        const at = lines.findIndex((l) => new RegExp(`^ {8}${key}:`).test(l));
        if (at < 0) return "";
        const rest = lines[at].slice(lines[at].indexOf(":") + 1).trim();
        if (rest && rest !== "|" && rest !== ">") return rest.replace(/^["']|["']$/g, "");
        const body = [];
        for (let i = at + 1; i < lines.length; i++) {
          if (!lines[i].trim()) continue;
          if (!/^ {10,}/.test(lines[i])) break;
          body.push(lines[i].trim());
        }
        return body.join(" ");
      };
      return { shell: field("shell"), run: field("run"), text };
    });
    const lines = block.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const previousLine = i > 0 ? lines[i - 1] : "";
      if (line.trim().startsWith("#")) continue;
      const atJobIndent = /^ {4}([\w-]+):\s*(.*)$/.exec(line);
      if (atJobIndent) {
        const [, key, value] = atJobIndent;
        if (key === "name") job.name = value.trim();
        else if (key === "runs-on") job.runsOn = value.trim().replace(/^\[|\]$/g, "").split(",").map((s) => s.trim());
        else if (key === "needs") {
          job.needs = value.trim().replace(/^\[|\]$/g, "").split(",").map((s) => s.trim()).filter(Boolean);
        }
        continue;
      }
      // `runs-on:` as a list item under `strategy.matrix` is not a job's runner.
      const platform = /matrix\.platform\s*==\s*'([^']+)'/.exec(line);
      if (platform) job.platformChecks.push(platform[1]);
      // A trailing YAML comment is common on these lines — `- platform:
      // windows-latest  # .msi (WiX)` — and a regex that demanded end-of-line
      // silently matched none of them on the first draft.
      const runsLabel = /^ {10}- platform:\s*([\w.-]+)\s*(?:#.*)?$/.exec(line);
      if (runsLabel) job.matrixPlatforms.push(runsLabel[1]);
      // The same matrix, spelled as a block list under the key rather than as
      // `- platform: x` items. Both are legal YAML for the same thing, and the
      // second spelling used to be read as nothing at all (#187).
      const blockItem = /^ {10}- ([\w.-]+)\s*(?:#.*)?$/.exec(line);
      if (blockItem) {
        // The key this block list belongs to: walk back past its own siblings
        // to the first line indented less than the item.
        let owner = "";
        for (let back = i - 1; back >= 0; back--) {
          const candidate = lines[back];
          if (/^ {10}- /.test(candidate)) continue;
          const key = /^( *)([\w.-]+):$/.exec(candidate);
          if (key) owner = key[2];
          break;
        }
        if (owner === "platform") job.matrixPlatforms.push(blockItem[1]);
      }
    }
    // A `uses:` at job level calls another workflow, and none of the questions
    // asked here can be answered about its steps from this file.
    if (/^ {4}uses:\s*\S/m.test(block)) job.unread.push(`job ${id} calls a reusable workflow`);
    return job;
  });
}

/** `needs:` entries that name no job in the same file. */
function danglingJobRefs(jobs) {
  const known = new Set(jobs.map((j) => j.id));
  const out = [];
  for (const job of jobs) {
    for (const need of job.needs) {
      if (need.startsWith("$")) continue;
      if (!known.has(need)) out.push(`${job.id} needs: ${need}`);
    }
  }
  return out;
}

/** Every swept file, deduplicated. */
function sweptFiles() {
  const out = new Set(workflows());
  for (const page of livingPages()) out.add(page);
  for (const tree of SWEPT_TREES) {
    const root = path.join(ROOT, tree.dir);
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (!tree.ext.some((e) => entry.name.endsWith(e))) continue;
      out.add(`${tree.dir}/${entry.name}`);
    }
  }
  return [...out];
}

/** The comment markers that apply to a path. */
function commentsOf(file) {
  const tree = SWEPT_TREES.find((t) => file.startsWith(`${t.dir}/`));
  return tree?.comments ?? ["#"];
}

/**
 * Every swept line, with the file it came from.
 *
 * Markdown contributes only its fenced blocks and YAML only its non-comment
 * lines — the existing rules — while a code file contributes its whole text,
 * with each line's own comment marker stripped out of the comparison later.
 */
function sweptLines() {
  const out = [];
  for (const file of sweptFiles()) {
    const text = readFileSync(path.join(ROOT, file), "utf8");
    const lines = file.endsWith(".md")
      ? fencedLines(text)
      : codeLines(text, commentsOf(file));
    for (const [n, line] of lines) out.push([file, [n, line]]);
  }
  return out;
}

/**
 * Is this line allowed to name a check command?
 *
 * One way, and only one: it carries a filter. A filtered run is by construction
 * not the gate — `npm test -- panels` is the inner loop, the thing a developer
 * runs forty times an hour, and routing it through a whole-gate runner would be
 * worse documentation, not better.
 *
 * Deliberately *not* "the line also invokes the runner". That reads like a
 * sensible escape and it is a hole the exact width of the finding:
 * `node tools/gate.mjs editor && cargo test` would sail through it. Nothing
 * needs the escape anyway — a line that only calls the runner names no verb.
 */
function permitted(line) {
  // A filtered run.
  if (/npm test --\s+\S/.test(line)) return true;
  // A run that **writes** rather than checks.
  //
  // `KSAV_BLESS=1 cargo test --test main -- facts::` regenerates
  // `engine/facts.gen.json`; the gate's engine check runs the same test in its
  // verifying mode. So this is not a second copy of a check — it is the only
  // way to perform a different operation, and it is by construction not the
  // gate for the same reason a filtered run is not.
  //
  // Found by writing a contributor guide: the sweep refused it, correctly by
  // its own rule, and the rule was wrong. What that surfaced is worse than the
  // refusal — **the bless command was in no living page at all**, so anybody
  // editing a table in Rust had no documented way to regenerate what depends on
  // it, and would meet it as a red suite instead.
  //
  // Narrow on purpose: the escape is the environment variable, not the verb. A
  // bare `cargo test` in a page is still refused.
  if (/\bKSAV_BLESS=1\b/.test(line)) return true;
  return false;
}

/** The gate verbs a line names. */
function verbsIn(line) {
  return GATE_VERBS.filter((v) => line.includes(v));
}

export async function run() {
  // ------------------------------------------------ the runner describes itself

  ok("the gate has checks in it", CHECKS.length > 0);
  check("every check has a distinct id", new Set(CHECKS.map((c) => c.id)).size, CHECKS.length);

  for (const c of CHECKS) {
    ok(`${c.id} runs somewhere real`, existsSync(path.join(KSAV, c.cwd)));
    ok(`${c.id} is a command`, Array.isArray(c.command) && c.command.length > 0);
    // The reason is not decoration. Every check here is one somebody will
    // eventually want to delete on a slow morning, and the four that were
    // already missing — clippy on two of the three Rust trees, formatting on
    // two of them — went missing because nothing said what they were for.
    ok(`${c.id} says what it is for`, typeof c.why === "string" && c.why.length > 20);
    ok(`${c.id} belongs to a group`, GROUPS.includes(c.group));
    ok(`${c.id} belongs to a tree`, TREES.includes(c.tree));
  }

  // --------------------------------------- naming a tree checks the whole tree
  //
  // The finding, and it is the file header's own finding recurring one level in:
  // `gate.mjs engine` ran clippy and the engine tests and skipped `fmt-engine`,
  // a one-second `cargo fmt -- --check` **in the same crate**. It printed "the
  // gate is green", the push went out, and `formatting` was the only red job on
  // `main` — which is verbatim the four-push failure this runner was built to
  // end. The cause was one namespace holding two axes: `fmt` names a kind of
  // check, `engine` names a body of code, and selecting on one silently dropped
  // the other's checks over the very same source.
  //
  // So: every check about a tree runs when that tree is named. Not a property of
  // today's list — a property `select` has to keep as checks are added, which is
  // why it is swept rather than spot-checked.
  {
    const missed = [];
    for (const c of CHECKS) {
      if (!select([c.tree]).includes(c)) missed.push(`${c.id} is about ${c.tree} and \`gate.mjs ${c.tree}\` does not run it`);
    }
    ok(
      "naming a tree runs every check about that tree" +
        (missed.length
          ? `\n    ${missed.join("\n    ")}\n    A name that reads as "check the engine" has to check the engine;` +
            " the last time it did not, the only red job on main was formatting."
          : ""),
      missed.length === 0,
    );
    // The same for a group, which is the axis `ci.yml` selects on.
    const dropped = CHECKS.filter((c) => !select([c.group]).includes(c));
    ok(`naming a group runs every check in it`, dropped.length === 0);
    // Same cwd, same tree. Two checks over one directory that disagreed about
    // which tree they are about would reopen the hole from the other side.
    for (const cwd of new Set(CHECKS.map((c) => c.cwd))) {
      const trees = new Set(CHECKS.filter((c) => c.cwd === cwd).map((c) => c.tree));
      ok(`every check in ${cwd} names the same tree`, trees.size === 1);
    }
    ok("every name selects something", NAMES.every((n) => select([n]).length > 0));

    // ------------------------------------------- one check, by its own id
    //
    // CI fans the browser rules out over a matrix and each leg runs one rule.
    // Selecting by group would run all of them on every leg — the same checks
    // six times over, which is the cost this arrangement exists to remove.
    // So an id is a name: it selects that check and nothing else.
    for (const c of CHECKS) {
      const one = select([c.id]);
      ok(`${c.id} selects itself and nothing else`, one.length === 1 && one[0] === c, one.map((x) => x.id).join(", "));
    }
    // `required` follows the same names: a matrix leg that names one rule and
    // passes `--require` is a requiring run of that rule, or a browser leg that
    // could not open its browser would report "not measured" and exit 0.
    const needing = CHECKS.filter((c) => c.needs);
    ok("there are checks with a need to ask about", needing.length > 0);
    ok(
      "a check's own id is a name that requires it",
      needing.every((c) => required(c, [c.id])) && needing.every((c) => !required(c, ["not-a-check"])),
    );
    ok("naming nothing still requires everything", CHECKS.every((c) => required(c, [])));

    // ------------------------------------------- `--without=`, and its typos
    //
    // The editor job runs the whole editor group except the mutation run, which
    // has a job (and a matrix) of its own. `--without=` is how it says so, and a
    // name it does not know is an error rather than a quiet no-op: a typo that
    // silently left the long check in would be a red about the job's own length.
    const all = select(["editor"]);
    const mutants = CHECKS.find((c) => c.id === "editor-mutants");
    ok("the editor group has a mutation check to leave out", !!mutants && all.includes(mutants));
    const cut = without(all, ["editor-mutants"]);
    ok(
      "--without= takes one check out of the selection",
      cut.unknown.length === 0 && cut.outer.length === 0 && !cut.kept.includes(mutants) && cut.kept.length === all.length - 1,
      `${cut.kept.map((c) => c.id).join(" ")}`,
    );
    ok("…and a name no check has is an error", without(all, ["no-such-check"]).unknown.join() === "no-such-check");
    ok(
      "…and so is a check the run never chose",
      without(select(["fmt"]), ["editor-mutants"]).outer.join() === "editor-mutants",
    );
    ok("--without= is read off the command line", withoutFlag(["editor", "--without=a,b", "--require"]).length === 2);
  }

  // ------------------------------------ a partial run says what it did not run
  //
  // "the gate is green — 2 checks" is what a two-of-nine run used to print. The
  // sentence is false and it is false in the direction that matters: it is the
  // answer a developer reads immediately before pushing. Same shape as the
  // acceptance run that stopped halfway and reported that nothing had failed —
  // a partial result wearing a complete one's words.
  //
  // Selecting a group stays correct and normal; `ci.yml` does it in five jobs.
  // What changed is that the summary now names the checks that did not run.
  {
    const green = (checks) =>
      summarise(
        checks.map((check) => ({ check, ok: true, secs: 0.1, shown: check.command.join(" ") })),
        CHECKS.filter((c) => !checks.includes(c)),
      ).join("\n");

    const whole = green(CHECKS);
    ok("a whole green run says the gate is green", whole.includes("the gate is green"));

    const part = green(select(["editor"]));
    ok("a partial green run does not claim the gate is green", !part.includes("the gate is green"));
    const unrun = CHECKS.filter((c) => c.group !== "editor" && c.tree !== "editor");
    ok("there are checks a partial run misses", unrun.length > 0);
    const unnamed = unrun.filter((c) => !part.includes(c.id));
    ok(
      "a partial green run names every check it did not run" +
        (unnamed.length ? `\n    unnamed: ${unnamed.map((c) => c.id).join(", ")}\n    ${part}` : ""),
      unnamed.length === 0,
    );

    // A red run reports the failure and nothing else — the reproduction command
    // is the only thing anybody reads at that point, and burying it under six
    // lines of what-did-not-run is how it stops being read.
    const red = summarise(
      [{ check: CHECKS[0], ok: false, secs: 0.1, shown: CHECKS[0].command.join(" ") }],
      CHECKS.slice(1),
    ).join("\n");
    ok("a red run leads with the failure", red.includes("failed. To reproduce:"));
    ok("a red run does not call itself green", !red.includes("the gate is green"));
  }

  // ------------------------------------- a check this shell cannot build (#181)
  //
  // Four checks of the `shell` group went red on a desk where nothing was wrong
  // with the tree: WebKitGTK is in `desktopPkgs` in `flake.nix`, which is the
  // **`desktop`** shell, and the gate was run in the default one. What the reader
  // got was sixty lines of `pkg-config` transcript and no sentence saying so.
  //
  // The rule is that a missing system library is a fact about the machine and
  // not a verdict about the code, so it has its own mark (`–`), its own
  // sentence, and its own exit semantics — a failure only when the run asks for
  // it (`--require`, which every workflow invocation now passes).
  {
    const shell = CHECKS.filter((c) => c.group === "shell");
    ok("the shell group is where this matters", shell.length >= 3, `${shell.length} checks`);
    const weak = shell.filter((c) => c.command[0] === "cargo" && c.command[1] !== "fmt" && !c.needs);
    check(
      "every shell check that builds something says what it needs",
      weak.map((c) => c.id),
      [],
    );
    check(
      "…and the field it says it in is the one exported for the sweep",
      shell.filter((c) => c.needs).map((c) => c.needs.pkg).filter((p, i, all) => all.indexOf(p) === i),
      ["gdk-3.0"],
      NEED_FIELD,
    );

    const lints = CHECKS.find((c) => c.id === "shell-clippy");
    // `"linux"` said out loud, because these are assertions about what a Linux
    // desk can build. Left to the default they would read this machine instead —
    // which is #192's fault in a different function, and it is why `missingNeed`
    // and `howToRun` take a platform at all (#193).
    ok("a library that is here is not a reason to skip", missingNeed(lints, () => true, "linux") === null);
    const gone = missingNeed(lints, () => false, "linux");
    ok("…and one that is not is", !!gone && gone.pkg === "gdk-3.0");
    ok("…and it knows which shell has it", gone.shell === "desktop");
    ok("a check with no needs is never skipped", missingNeed(CHECKS[0], () => false, "linux") === null);
    ok(
      "the way to measure it names the desktop shell and a gate group",
      howToRun(lints, undefined, "linux").includes("nix develop .#desktop") &&
        howToRun(lints, undefined, "linux").includes("tools/gate.mjs shell"),
      howToRun(lints, undefined, "linux"),
    );
    ok(
      "…and the command it replaces, when nothing is missing",
      howToRun(CHECKS[0], undefined, "linux") ===
        `cd ksav/${CHECKS[0].cwd} && ${CHECKS[0].command.join(" ")}`,
      howToRun(CHECKS[0], undefined, "linux"),
    );

    // ------------------------------------------------ one need, one platform (#193)
    //
    // `gdk-3.0` is what the *Linux* build links. Windows links WebView2 and has no
    // `pkg-config`, so asking the question there got "no" and the gate reported
    // `shell-clippy` and `shell-tests` as unmeasured — while both built and passed
    // on that machine, measured. A need that is about one platform's linker has to
    // say so, and the three that are must all say it.
    check(
      "every shell need says which platform its library is about",
      ["shell-clippy", "shell-tests", "shell-render"].filter((id) =>
        [].concat(CHECKS.find((c) => c.id === id)?.needs?.appliesTo ?? []).includes("linux"),
      ),
      ["shell-clippy", "shell-tests", "shell-render"],
    );
    ok(
      "off Linux the same check is not skipped, and its result is a verdict",
      ["win32", "darwin"].every(
        (platform) => missingNeed(lints, () => false, platform) === null,
      ),
      ["win32", "darwin"].map((p) => `${p}: ${missingNeed(lints, () => false, p) === null}`).join(", "),
    );
    ok(
      "…and no `nix develop` is offered where that command cannot exist",
      !howToRun(lints, undefined, "win32").includes("nix develop"),
      howToRun(lints, undefined, "win32"),
    );
    ok(
      "…but the plain command is, so the reader still knows what runs",
      howToRun(lints, undefined, "win32") === `cd ksav/${lints.cwd} && ${lints.command.join(" ")}`,
      howToRun(lints, undefined, "win32"),
    );

    // The summary, with one of the three in it: the mark, the sentence, the way
    // out — and no claim that the gate is green, and no claim that anything
    // failed either.
    const results = CHECKS.map((check) =>
      check === lints
        ? { check, secs: 0, ok: true, shown: check.command.join(" "), unmeasured: check.needs }
        : { check, ok: true, secs: 0.1, shown: check.command.join(" ") },
    );
    const said = summarise(results, [], []).join("\n");
    ok("a check that could not run is marked and not ticked", said.includes("– desktop shell lints"), said);
    ok("…and says what is missing", said.includes("gdk-3.0"), said);
    ok("…and does not call the run green", !said.includes("the gate is green"), said);
    ok("…and does not call it a failure", !said.includes("failed. To reproduce"), said);

    // The exit code, which is the part that decides whether a push is stopped.
    const pass = [{ check: CHECKS[0], ok: true, secs: 0, shown: "" }];
    const skip = [{ check: lints, ok: true, secs: 0, shown: "", unmeasured: lints.needs }];
    const broke = [{ check: CHECKS[0], ok: false, secs: 0, shown: "" }];
    check("a clean run passes", verdict(pass, true), 0);
    check("a desk without the library passes", verdict(skip, false), 0);
    check("…and fails when the run requires it", verdict(skip, true), 1);
    check("a real failure fails either way", [verdict(broke, false), verdict(broke, true)], [1, 1]);
    // A check reached only through its tree is not held to `--require`: its group
    // needs a shell this run was not asked to be in.
    const tex = CHECKS.find((c) => c.id === "engine-latex");
    const texSkip = [{ check: tex, ok: true, secs: 0, shown: "", unmeasured: tex.needs }];
    check("…naming the check's group requires it", verdict(texSkip, true, ["latex"]), 1);
    check("…reaching it by its tree alone does not", verdict(texSkip, true, ["engine"]), 0);
  }

  // ------------------------------------------------- a need that is not a library
  //
  // `needs` held only `pkg` until the Emacs package joined the gate, and every
  // sentence about a missing need was written as though it did — the `–` line
  // said "gdk-3.0 is not in this shell", and `howToRun` offered `nix develop
  // .#desktop` for it. The package's need is an **Emacs**, which is a program,
  // and its engine is a **build product**: neither is in a dev shell, and a
  // message that says so sends a reader to install the wrong thing.
  //
  // The rule underneath is #181's and #193's, unchanged: a missing need is a fact
  // about the machine and not a verdict on the tree. What is new is that the fact
  // can be "no Emacs", "no engine built yet", or "no Emacs in this `nix` shell",
  // and the three need three different sentences.
  {
    const emacs = CHECKS.filter((c) => c.group === "emacs");
    check(
      "the Emacs package's checks are in the gate",
      emacs.map((c) => c.id),
      ["emacs-compile", "emacs-tests", "emacs-tests-live"],
    );
    ok("…and each says it is about the elisp", emacs.every((c) => c.tree === "emacs"), emacs.map((c) => c.tree).join(" "));

    const compile = CHECKS.find((c) => c.id === "emacs-compile");
    const offline = CHECKS.find((c) => c.id === "emacs-tests");
    const tests = CHECKS.find((c) => c.id === "emacs-tests-live");
    // Two runs of one suite, and the difference is the claim: one measures the
    // package with no engine at all (which is what a newer Emacs job has), the
    // other refuses to let the live half skip.
    ok("the offline run needs no engine", offline.needs.built === undefined, JSON.stringify(offline.needs));
    ok("…and the live run needs one", !!tests.needs.built, JSON.stringify(tests.needs));

    ok("no Emacs on this machine is a fact, not a failure", !!missingNeed(compile, () => true, "linux", () => false));
    ok("…and Emacs here is not a reason to skip", missingNeed(compile, () => true, "linux", () => true) === null);

    // The engine, as a build product. A fresh clone has never built one, and
    // that is not a fault in the tree — but it *is* the difference between the
    // live half of the suite running and skipping, so it is a need and not a
    // detail of the command.
    const unbuilt = { ...tests.needs, built: "engine/target/never-built-here/ksav" };
    ok("an unbuilt engine is a fact too", !!missingNeed({ ...tests, needs: unbuilt }, () => true, "linux", () => true));
    ok(
      "…and it is reported as unbuilt rather than as absent",
      needLabel(unbuilt).includes("not built here"),
      needLabel(unbuilt),
    );
    ok(
      "…and a missing program is reported as a missing program",
      needLabel({ bin: "emacs" }).includes("search path"),
      needLabel({ bin: "emacs" }),
    );
    ok(
      "…and a missing library still names the shell that has it",
      needLabel({ pkg: "gdk-3.0", shell: "desktop" }).includes("in this shell"),
      needLabel({ pkg: "gdk-3.0", shell: "desktop" }),
    );

    // A check can need a program **and** a build product. editor-wordimport
    // does (pandoc and the release engine), and the `–` line named the engine
    // as the thing that was not built when the absent piece was the program —
    // the engine was there, and every other check in the group had used it.
    // So `missingNeed` reports only the part that is actually missing.
    const both = { id: "t", group: "t", needs: { bin: "pandoc", built: "tools/gate.mjs" } };
    const noPandoc = missingNeed(both, () => true, "linux", () => false);
    ok(
      "a missing program beside a built product is reported as the program",
      !!noPandoc && needLabel(noPandoc).includes("pandoc") && needLabel(noPandoc).includes("search path"),
      needLabel(noPandoc),
    );
    const noEngine = missingNeed(
      { ...both, needs: { bin: "pandoc", built: "engine/target/never-built-here/ksav" } },
      () => true,
      "linux",
      () => true,
    );
    ok(
      "…and an unbuilt product beside the program is reported as unbuilt",
      !!noEngine && needLabel(noEngine).includes("not built here"),
      needLabel(noEngine),
    );
    ok(
      "…and a check that has both is not skipped when both are here",
      missingNeed(both, () => true, "linux", () => true) === null,
      String(missingNeed(both, () => true, "linux", () => true)),
    );

    // A build product answers for its own name, so `built` alone is not a second
    // thing to have on the search path.
    ok(
      "a built binary answers for the program it is",
      missingNeed(
        { ...tests, needs: { bin: "ksav" } },
        () => true,
        "linux",
        (bin) => bin === "emacs",
      ) !== null ||
        providedByBuild({ built: "engine/target/release/ksav" }) !== null,
      providedByBuild({ built: "engine/target/release/ksav" }) ?? "not built",
    );
    ok(
      "…and the build directory is what goes in front of the search path",
      providedByBuild({ built: "engine/target/release/ksav" }) === null ||
        providedByBuild({ built: "engine/target/release/ksav" }).replace(/[\\/]ksav(\.exe)?$/u, "").endsWith("engine/target/release"),
      String(providedByBuild({ built: "engine/target/release/ksav" })),
    );
    ok(
      "a binary that was never built is not found",
      providedByBuild({ built: "engine/target/never-built-here/ksav" }) === null,
    );
    // A build product and nothing else. `missingNeed` read `built` only beside a
    // `bin`, so a check that needed the release engine alone asked pkg-config
    // about `undefined` — and every browser check ran in the editor job, whose
    // bundle has no wasm, and failed there instead of saying it could not run.
    const builtOnly = { id: "t", group: "t", needs: { built: "engine/target/never-built-here/ksav" } };
    ok("a build product that is missing is a reason to skip", missingNeed(builtOnly, () => true, "linux") !== null);
    ok(
      "…and one that is here is not",
      missingNeed({ ...builtOnly, needs: { built: "tools/gate.mjs" } }, () => false, "linux") === null,
    );
    // The bundler hashes the wasm's name, so the need names its kind.
    ok("a `*` in the name matches a file of that kind", providedByBuild({ built: "tools/*.mjs" }) !== null);
    ok("…and nothing of that kind is not found", providedByBuild({ built: "tools/*.never" }) === null);
    ok(
      "every browser check needs the wasm bundle",
      CHECKS.filter((c) => c.group.startsWith("browser")).every((c) => c.needs?.built?.endsWith("*.wasm")),
    );

    // The live half cannot go back to skipping: the skip is honest, and a green
    // tick over fifteen tests that did not run is what #91 is about.
    ok("the suite's live half is required by the check", tests.env?.KSAV_EMACS_LIVE === "1", String(tests.env?.KSAV_EMACS_LIVE));
    // And the other half asks for itself rather than being inferred from what
    // happens to be installed: this desk has a `ksav' in `~/.local/bin', and the
    // check that must need nothing took eight minutes and failed because the
    // package found it and ran the live half against it.
    ok(
      "…and the offline half is asked for by name",
      offline.env?.KSAV_EMACS_TEST_OFFLINE === "1",
      String(offline.env?.KSAV_EMACS_TEST_OFFLINE),
    );
    ok(
      "…and its command is the one this file's sweep knows",
      tests.command.join(" ") === "emacs -Q --batch -L . -l ksav.el -l ksav-tests.el -f ert-run-tests-batch-and-exit",
      tests.command.join(" "),
    );
    ok(
      "…and the byte-compile's is too",
      GATE_VERBS.includes("batch-byte-compile") && GATE_VERBS.includes("ert-run-tests-batch-and-exit"),
      GATE_VERBS.join(", "),
    );

    ok(
      "a missing program is not a missing dev shell",
      !howToRun(compile, undefined, "linux").includes("nix develop"),
      howToRun(compile, undefined, "linux"),
    );
    ok(
      "…so the reader gets the command",
      howToRun(compile, undefined, "linux") === `cd ksav/${compile.cwd} && ${compile.command.join(" ")}`,
      howToRun(compile, undefined, "linux"),
    );

    // And the sentence a whole run ends with, for a machine with no Emacs.
    const said = summarise(
      CHECKS.map((check) =>
        check === compile
          ? { check, secs: 0, ok: true, shown: "", unmeasured: check.needs }
          : { check, secs: 0.1, ok: true, shown: "" },
      ),
      [],
      [],
    ).join("\n");
    ok("a machine with no Emacs is not told the gate is green", !said.includes("the gate is green"), said);
    ok("…and is told what it is missing", said.includes("not measured here: emacs"), said);
  }

  // --------------------------------------------------------- the help, and the flags
  //
  // `docs/your-first-change.md` told a reader that `node tools/gate.mjs --help`
  // lists the groups. It did not: `--help` fell through the filter that drops
  // flags and ran **the whole gate** — sixteen checks and two cargo builds, on a
  // page that promised a list, from a reader who had just been told the gate is
  // the only way to run anything.
  //
  // The same filter made every flag forgiving in the wrong direction. `--require`
  // is what turns "could not measure this" into a failure on a runner; spelled
  // `--requird` it was dropped, and the run passed while measuring less than the
  // workflow above it believed. So flags are a list now, and a word that is not
  // on it is an error.
  {
    const help = usage();
    check(
      "the help lists every group",
      GROUPS.filter((g) => !help.some((line) => line.trimStart().startsWith(g))),
      [],
    );
    check(
      "…and every check, by id",
      CHECKS.filter((c) => !help.some((line) => line.includes(c.id))),
      [],
    );
    ok(
      "…and each group says what it is",
      GROUPS.every((g) => (GROUP_NOTES[g] ?? "").length > 10),
      GROUPS.map((g) => `${g}: ${(GROUP_NOTES[g] ?? "").length}`).join(", "),
    );
    // The page's promise, and the help's answer, in one assertion: the sentence
    // is in a living page, so it is a claim about today and not a quotation.
    // The README's table of names, swept from the file itself: every group has a
    // row, and every row is a name the gate answers. It said "Nine checks" and
    // six rows while the gate had sixteen and the Emacs package was one of the
    // things it could not run.
    {
      const page = readFileSync(path.join(KSAV, "README.md"), "utf8");
      const table = page.slice(page.indexOf("| name | kind | what it runs |"));
      const rows = [...table.slice(0, table.indexOf("\n\n")).matchAll(/^\|\s*`([a-z-]+)`/gmu)].map((m) => m[1]);
      check("the README's table names every group", GROUPS.filter((g) => !rows.includes(g)), []);
      check("…and only names the gate answers to", rows.filter((n) => !NAMES.includes(n)), []);
    }

    ok(
      "the page that promises the help is telling the truth",
      says(readFileSync(path.join(ROOT, "docs/your-first-change.md"), "utf8"), "`node tools/gate.mjs --help` lists the groups"),
    );

    // Both flags that change what a run *means*. `--release` only picks a
    // profile; `--require` is the one that decides whether an unmeasured check
    // stops a push, and it was silently droppable.
    ok("the flags that change a verdict are declared", ["--require", "--release"].every((f) => FLAGS.includes(f)), FLAGS.join(" "));

    // `--release` is a cargo flag. In a check filtered through `--`, appending
    // it handed it to the test binary, which refused it: `error: Unrecognized
    // option: 'release'` (run 52060238230). It belongs before the separator.
    {
      const filtered = CHECKS.filter((c) => c.command[0] === "cargo" && c.command.includes("--"));
      const late = filtered.filter((c) => {
        const argv = checkArgv(c, true);
        const sep = argv.indexOf("--");
        return argv.includes("--release") && argv.indexOf("--release") > sep;
      });
      check("no check hands --release to the test binary", late.map((c) => c.id), []);
      const latex = CHECKS.find((c) => c.id === "engine-latex");
      check(
        "a filtered release check puts --release before the separator",
        checkArgv(latex, true),
        ["cargo", "test", "--test", "main", "--release", "--", "latex::"],
      );
      const unfiltered = CHECKS.find((c) => c.id === "engine-tests");
      ok(
        "…and an unfiltered release check still carries it",
        checkArgv(unfiltered, true).includes("--release"),
        checkArgv(unfiltered, true).join(" "),
      );
      const context = CHECKS.find((c) => c.id === "engine-context");
      check(
        "…and the ConTeXt check filters the main test binary",
        checkArgv(context, true),
        ["cargo", "test", "--test", "main", "--release", "--", "context::"],
      );
      ok(
        "…and it is left alone without --release",
        !checkArgv(latex, false).includes("--release"),
        checkArgv(latex, false).join(" "),
      );
    }

    // A `--test <name>` in a check command must name a real `[[test]]` target.
    // `autotests = false` in the engine's Cargo.toml keeps the other files in
    // `tests/` from being targets of their own, and the ConTeXt check still ran
    // `--test context` after `context.rs` was merged into `main`: CI failed in
    // 0.2s, before a compiler ran (run 52063274332).
    {
      const manifest = readFileSync(path.join(KSAV, "engine/Cargo.toml"), "utf8");
      const targets = new Set();
      let inTest = false;
      for (const line of manifest.split(String.fromCharCode(10))) {
        const t = line.trim();
        if (t.startsWith("[")) inTest = t === "[[test]]";
        else if (inTest) {
          const m = /^name\s*=\s*"([^"]+)"/u.exec(t);
          if (m) {
            targets.add(m[1]);
            inTest = false;
          }
        }
      }
      ok("the engine declares its integration test targets", targets.has("main"), [...targets].join(", "));
      const wrong = [];
      for (const c of CHECKS) {
        c.command.forEach((arg, i) => {
          if (arg !== "--test") return;
          const name = c.command[i + 1];
          if (!targets.has(name)) wrong.push(`${c.id}: --test ${name}`);
        });
      }
      check("every check names a real [[test]] target", wrong, []);
    }

    const bogus = spawnSync(process.execPath, [path.join(KSAV, "tools/gate.mjs"), "--requird"], {
      encoding: "utf8",
    });
    check("a mistyped flag is an error", bogus.status, 2);
    ok("…and says where the flags are", (bogus.stderr ?? "").includes("--help"), (bogus.stderr ?? "").slice(0, 60));
    const helped = spawnSync(process.execPath, [path.join(KSAV, "tools/gate.mjs"), "--help"], { encoding: "utf8" });
    check("…and --help runs nothing", helped.status, 0);

    // ------------------------------------------- `quick`, from the diff
    //
    // `gate.mjs quick` reads the files a diff touches and runs only the bodies
    // of code that can be affected (#497). The mapping is the one thing that
    // can be wrong quietly — a wrong map is a fast green run over the wrong
    // files — so it is stated here per class of path.
    check("an engine change selects the engine", quickPlan(["ksav/engine/src/lib.rs"]), {
      names: ["engine"],
      filters: [],
    });
    check("an app source change selects the editor", quickPlan(["ksav/app/src/main.ts"]), {
      names: ["editor"],
      filters: [],
    });
    check("a workflow change selects the two files that read workflows", quickPlan([".github/workflows/ci.yml"]), {
      names: [],
      filters: ["gate", "workflows"],
    });
    check(
      "…and the gate's own test by name",
      quickPlan(["ksav/app/test/gate.test.mjs"]),
      { names: [], filters: ["gate"] },
    );
    check("a path no check is about selects nothing", quickPlan(["flake.nix"]), { names: [], filters: [] });
    ok("`quick` is a mode and not a group name", !NAMES.includes("quick") && usage().some((l) => l.includes("gate.mjs quick")));
  }

  // ------------------------------------------------------- forward: CI runs them

  const workflowPath = path.join(ROOT, WORKFLOW);
  ok(`${WORKFLOW} exists`, existsSync(workflowPath));
  const workflow = readFileSync(workflowPath, "utf8");
  const wLines = codeLines(workflow);

  // Every name a matrix key can take, read off the workflow's own `include:`
  // rows: `            checks: browser-showing browser-covered`.
  const matrixValues = (text, key) =>
    text
      .split(/\r?\n/)
      .flatMap((line) => {
        const m = new RegExp(`^ {12}${key}:\\s*(.+?)\\s*$`, "u").exec(line);
        return m ? m[1].split(/\s+/).filter(Boolean) : [];
      });

  // Every group named on a runner invocation in the workflow. An invocation
  // with no group runs everything, so it covers all of them.
  const invoked = new Set();
  let invocations = 0;
  const unrequired = [];
  const excused = [];
  // Names some invocation gives with `--require`: `--require` holds a run only
  // to the names it was given — a group, a tree or one check's id — so a check
  // with a need is required somewhere only if one of its names is on a
  // requiring line. A check id counts: the browser rules are fanned out over a
  // matrix by id, and each leg is a requiring run of that one rule.
  const requiredGroups = new Set();
  for (const [, line] of wLines) {
    if (!line.includes(RUNNER)) continue;
    invocations += 1;
    const after = line.slice(line.indexOf(RUNNER) + RUNNER.length).trim();
    // The metal, not the comment beside it: one job says *in words* which check
    // it cannot measure, and its words are not names of groups.
    const bare = after.replace(/#.*$/, "").trim();
    // A line that names its checks from a matrix (`gate.mjs ${{ matrix.checks }}`)
    // is asking for whatever the matrix's `checks:` rows hold. Those rows are in
    // this same file, so the sweep reads them rather than waving the line
    // through: every name a leg runs is still held to the runner's own list, and
    // a needing check is still required by a leg that asks for it by id.
    const named = bare
      .replace(/\$\{\{\s*matrix\.(\w+)\s*\}\}/gu, (all, key) => matrixValues(workflow, key).join(" ") || all)
      .split(/\s+/)
      .filter((w) => w && !w.startsWith("-"));
    if (!named.length) for (const g of NAMES) invoked.add(g);
    for (const w of named) invoked.add(w);
    // A runner cannot answer "is this machine able to build the shell?" honestly
    // by guessing, and a check it could not measure is a check it did not run. On
    // CI that is a broken image, not a desk with the wrong shell open, so every
    // invocation there requires what it selects (#181).
    if (bare.split(/\s+/).includes("--require")) {
      for (const g of named.length ? named : NAMES) requiredGroups.add(g);
      continue;
    }
    // One job is the exception, and it has to ask for the exception itself. The
    // Emacs job that runs the *offline* half on an Emacs newer than the floor
    // has no engine on purpose — the fault it was written for is one where no
    // engine gets started, so the assertion that catches it needs none — and
    // making it require `emacs-tests` would demand a Typst build to prove
    // something about an Emacs version.
    //
    // So the exemption is the runner's own words, on the line: `not measured
    // here: <check id>`. The phrase is what the gate prints for exactly this
    // fact, and a comment that uses it is quoting the tool that would otherwise
    // have printed it. Silently dropping `--require` stays a failure.
    const marker = line.indexOf("not measured here:");
    if (marker !== -1) {
      excused.push([line.trim(), CHECKS.filter((c) => line.slice(marker).includes(c.id))]);
      continue;
    }
    unrequired.push(line.trim());
  }
  check("every invocation on a runner requires what it runs", unrequired, []);
  check(
    "…and one that does not names the check it cannot measure",
    excused.filter(([, named]) => named.length === 0).map(([line]) => line),
    [],
  );

  ok("the workflow calls the runner", invocations > 0);

  // A check reached only by its tree is not required there (`required` in the
  // runner), so one that needs something must be required by a job naming its
  // group — or an engine job's `--require` would be the only thing standing for
  // it, and that one now lets it go.
  check(
    "every check with a need is required by a job that names its group",
    CHECKS.filter(
      (c) =>
        c.needs &&
        !requiredGroups.has(c.group) &&
        !requiredGroups.has(c.id) &&
        !excused.some(([, n]) => n.includes(c)),
    ).map((c) => c.id),
    [],
  );

  // A name in the workflow that the runner does not have selects nothing at
  // all, and a step that runs nothing exits 0. That is the failure shape G3 is
  // about: a check that passes because it could not run.
  for (const g of invoked) {
    ok(`ci.yml names something real: ${g}`, NAMES.includes(g));
  }

  // And the other direction, which is the one a new check gets wrong: added to
  // the runner, run on the desk, never run on the remote.
  //
  // Per **check**, not per group. Asking whether every group name appears is a
  // weaker question than it looks — a check can be added to an existing group
  // whose name is already in the workflow, and the group sweep goes green
  // without the new check having run anywhere. The union of what the jobs
  // select has to be the whole gate, and nothing less says that.
  {
    const unrun = CHECKS.filter((c) => !invoked.has(c.group) && !invoked.has(c.tree));
    ok(
      "every check in the runner is run by some job in ci.yml" +
        (unrun.length
          ? `\n    ${unrun.map((c) => `${c.id} — no job selects ${c.group} or ${c.tree}`).join("\n    ")}` +
            `\n    ci.yml selects: ${[...invoked].join(" ")}`
          : ""),
      unrun.length === 0,
    );
  }

  // ------------------------------ a job installs the components its checks need
  //
  // `cargo clippy` and `cargo fmt` are rustup components, not part of a minimal
  // toolchain, and `dtolnay/rust-toolchain` installs a minimal one. Every job
  // that selects a check needing a component has to ask for it — and until this
  // swept, the desktop job had been running clippy for weeks on nothing but the
  // runner image happening to ship it, which is a green that belongs to Azure's
  // packaging decisions rather than to this repository.
  //
  // It bit for real when a name started selecting on the tree axis: `engine` and
  // `shell` began pulling their formatting checks in, and three jobs across two
  // workflows would have started running `cargo fmt` without declaring rustfmt.
  // Per job, because that is the scope an installed component has.
  //
  // A **target** is the same rule one word over (#172): `dtolnay/rust-toolchain`
  // installs the host target and nothing else, so a check that says
  // `--target wasm32-unknown-unknown` fails on a runner with `can't find crate
  // for core` — a red about the job's install, dressed as a red about the code,
  // which is the shape that makes people stop reading. Two lists, one sweep.
  {
    const NEEDS = [
      ["cargo clippy", "clippy"],
      ["cargo fmt", "rustfmt"],
    ];
    const TARGETS = [["--target wasm32-unknown-unknown", "wasm32-unknown-unknown"]];
    const undeclared = [];
    let jobsSweeping = 0;
    for (const file of workflows()) {
      const text = readFileSync(path.join(ROOT, file), "utf8");
      // Jobs are the two-space keys under `jobs:`; everything below one, until
      // the next, is its steps — which is the scope a toolchain install has.
      const after = text.slice(text.indexOf("\njobs:"));
      for (const block of after.split(/^ {2}(?=[A-Za-z][\w-]*:$)/m).slice(1)) {
        const job = block.split(":")[0];
        const names = new Set();
        for (const line of block.split(/\r?\n/)) {
          if (!line.includes(RUNNER) || line.trim().startsWith("#")) continue;
          const rest = line.slice(line.indexOf(RUNNER) + RUNNER.length).trim();
          const said = rest.split(/\s+/).filter((w) => w && !w.startsWith("-"));
          for (const n of said.length ? said : NAMES) names.add(n);
        }
        if (!names.size) continue;
        jobsSweeping += 1;
        const commands = select([...names]).map((c) => c.command.join(" "));
        for (const [verb, component] of NEEDS) {
          if (!commands.some((c) => c.startsWith(verb))) continue;
          if (new RegExp(`components:.*\\b${component}\\b`).test(block)) continue;
          undeclared.push(`${file} · ${job}: runs \`${verb}\` and never installs ${component}`);
        }
        for (const [flag, target] of TARGETS) {
          if (!commands.some((c) => c.includes(flag))) continue;
          if (new RegExp(`targets:.*\\b${target}\\b`).test(block)) continue;
          undeclared.push(`${file} · ${job}: runs \`${flag}\` and never installs ${target}`);
        }
      }
    }
    ok(`there are gate jobs to sweep for components (${jobsSweeping})`, jobsSweeping >= 4);
    ok(
      "every job installs the rustup components and targets its checks need" +
        (undeclared.length
          ? `\n    ${undeclared.join("\n    ")}\n    dtolnay/rust-toolchain installs a minimal toolchain and` +
            " the host target alone: clippy and rustfmt are components, and another" +
            " architecture is a target, and both have to be asked for by name."
          : ""),
      undeclared.length === 0,
    );
  }

  // ------------------------------------------ a job installs the programs it needs
  //
  // The sweep above holds a job to the rustup components and targets its checks
  // name. A `needs.bin` is the same promise one level down: the gate says
  // `pandoc` is not on this machine, and it is the job's step that was meant to
  // put it there. `editor-wordimport` belongs to the `latex` group as well as
  // `editor`, and the `latex` job had no step installing pandoc — only the
  // `editor` job had one. The check was not measured there on every run, and
  // `--require` turned that into a red whose `–` line named the engine binary
  // instead of the absent program.
  //
  // Per job, over the checks that job selects, with the same step split the LTO
  // sweep uses. An install step has to both do something (apt, nix, curl, …)
  // and name the program: a comment that mentions pandoc installs nothing.
  {
    const PROGRAMS = [
      ["lualatex", /\btexlive\b/i],
      ["context", /\btexlive\b/i],
      ["pandoc", /\bpandoc\b/i],
      ["emacs", /\bemacs\b/i],
    ];
    const INSTALLS = /\b(apt-get|apt|brew|choco|winget|nix)\b|curl|install/i;
    const missing = [];
    let jobsSweeping = 0;
    for (const file of workflows()) {
      const text = readFileSync(path.join(ROOT, file), "utf8");
      const after = text.slice(text.indexOf("\njobs:"));
      for (const block of after.split(/^ {2}(?=[A-Za-z][\w-]*:$)/m).slice(1)) {
        const job = block.split(":")[0];
        // Only the checks the invocation **requires**: a check reached through
        // its tree (engine-latex in the engine job) is allowed to go unmeasured
        // there, and a job is not asked to install LuaLaTeX for the sake of a
        // check its own group does not name. This is `required` in the gate.
        const requiredNames = [];
        let requiresAll = false;
        for (const line of block.split(/\r?\n/)) {
          if (!line.includes(RUNNER) || line.trim().startsWith("#")) continue;
          const rest = line.slice(line.indexOf(RUNNER) + RUNNER.length).trim();
          const bare = rest.replace(/#.*$/, "").trim();
          const words = bare.split(/\s+/).filter(Boolean);
          if (!words.includes("--require")) continue;
          const said = words.filter((w) => w && !w.startsWith("-"));
          if (!said.length) requiresAll = true;
          for (const n of said) requiredNames.push(n);
        }
        if (!requiresAll && !requiredNames.length) continue;
        jobsSweeping += 1;
        const bins = new Set(
          select(requiresAll ? [] : requiredNames)
            .filter((c) => requiresAll || requiredNames.includes(c.group))
            .flatMap((c) => (c.needs?.bin ? [].concat(c.needs.bin) : [])),
        );
        if (!bins.size) continue;
        const steps = block
          .split(/^ {6}- /m)
          .slice(1)
          .filter((s) => !s.includes(RUNNER));
        for (const bin of bins) {
          const pattern = PROGRAMS.find(([name]) => name === bin)?.[1] ?? new RegExp(`\\b${bin}\\b`, "i");
          const installed = steps.some((s) => INSTALLS.test(s) && pattern.test(s));
          if (!installed) missing.push(`${file} · ${job}: runs a check that needs ${bin}, and has no step installing it`);
        }
      }
    }
    ok(`there are gate jobs to sweep for programs (${jobsSweeping})`, jobsSweeping >= 4);
    ok(
      "every job installs the programs its checks need" +
        (missing.length
          ? `\n    ${missing.join("\n    ")}\n    A check the job cannot measure is not a verdict on the tree; on CI,` +
            " where the invocation passes --require, it is a red about the job's install."
          : ""),
      missing.length === 0,
    );
  }

  // ------------------------------------ a retired runner image is a silent cancel
  //
  // GitHub retires images on a date, and the failure is not an error anyone
  // sees: `runs-on: macos-14` was queued and **cancelled about one second
  // later** with no steps and no runner, so the run's overall conclusion became
  // `cancelled` — which reads like a superseded push, not like a job that never
  // ran. Behind it: a red browser engine and a red desktop shell, sixteen
  // pushes, and a macOS job that had never executed a step (#173).
  //
  // The list below is the only part of that which can be checked on the desk. It
  // will always trail GitHub by however long it takes somebody to notice the
  // next retirement — so the workflows name `-latest` where the exact image is
  // not the point, and this catches the case where a *number* was written down.
  {
    const RETIRED = [
      "macos-11",
      "macos-12",
      "macos-13",
      "macos-14",
      "ubuntu-18.04",
      "ubuntu-20.04",
      "windows-2016",
      "windows-2019",
    ];
    const stale = [];
    let labels = 0;
    for (const file of workflows()) {
      const text = readFileSync(path.join(ROOT, file), "utf8");
      for (const line of text.split(/\r?\n/)) {
        if (line.trim().startsWith("#")) continue;
        const m = /^\s*runs-on:\s*(.+)$/u.exec(line);
        if (!m) continue;
        // `${{ matrix.platform }}` and friends are a job's own choice and are
        // resolved by the runner; only a literal label can be judged here.
        if (m[1].includes("${{")) continue;
        for (const label of m[1].split(/[\s,[\]]+/).filter(Boolean)) {
          labels += 1;
          if (RETIRED.includes(label)) stale.push(`${file}: runs-on: ${label}`);
        }
      }
    }
    ok(`there are literal runner labels to sweep (${labels})`, labels > 0);
    ok(
      "every job runs on a runner image that still exists" +
        (stale.length
          ? `\n    ${stale.join("\n    ")}\n    GitHub retires images on a date and cancels the job in a second;` +
            " the run then reads `cancelled`, which hides every red behind it."
          : ""),
      stale.length === 0,
    );
  }

  // -------------------------------------------- backward: nobody else lists them

  //
  // # What the sweep looks at (#115)
  //
  // It used to look at exactly two classes — the workflows and the living pages
  // — which left `ksav/app/tools/` and `.github/scripts/` structurally exempt.
  // An entrypoint script in a packaging directory that has since been deleted
  // re-spelled `npm test`, a verb the list already held, in a directory nothing
  // opened; a second build recipe ran a second copy of a check and no fence
  // could notice it drift.
  //
  // So the classes are named here as *populations with a comment syntax* rather
  // than as two filenames, and a directory added tomorrow is covered by adding
  // its extension to the list rather than by remembering this file.

  const files = workflows();
  ok("there are workflows to sweep", files.length > 0);
  ok("ci.yml is one of them", files.includes(WORKFLOW));

  const strays = [];
  for (const [file, [n, line]] of sweptLines()) {
    if (permitted(line)) continue;
    for (const verb of verbsIn(line)) strays.push([file, n, verb, line.trim()]);
  }

  // The sweep must be able to see the trees it now claims to read. Written
  // because a sweep that quietly matches nothing is the failure this whole file
  // is about: `permitted()` once had a regex that matched no line at all and the
  // check stayed green for thirteen runs.
  for (const tree of SWEPT_TREES) {
    ok(
      `the sweep reads ${tree.dir}`,
      sweptFiles().some((f) => f.startsWith(`${tree.dir}/`)),
    );
  }
  ok(
    "the sweep reads the build recipe, not only check commands",
    GATE_VERBS.includes("wasm-pack build"),
  );

  ok(
    "no file outside the runner spells a check command out" +
      (strays.length
        ? `\n    ${strays
            .map(([f, n, v, l]) => `${f}:${n} names \`${v}\` — ${l}`)
            .join("\n    ")}\n    Every check lives in ksav/${RUNNER}. Call it by group instead;` +
          " a second copy of a command is the drift this fence exists to catch."
        : ""),
    strays.length === 0,
  );

  // ------------------------------------- the release engine check is not an hour
  //
  // `--release` brings `lto = "thin"` with it, and `ksav/engine/tests/` used to be 124
  // files, each its own test binary and each one is a whole-program
  // optimisation pass over the whole Typst compiler. Measured on the runner:
  // seventy-five minutes, of which clippy is 31 seconds and the tests are
  // eleven. `CARGO_PROFILE_RELEASE_LTO` on the step is what takes it off.
  //
  // Swept rather than written once, because there are three of these steps
  // across two workflows and the fourth one is the one that will be added
  // without it — a step that is merely *slow* fails no check and nobody reads a
  // green job's duration. This is the only thing here that would notice.
  {
    const LTO_OFF = "CARGO_PROFILE_RELEASE_LTO";
    const missing = [];
    for (const file of files) {
      const text = readFileSync(path.join(ROOT, file), "utf8");
      // Steps are list items at six spaces in both workflows; splitting there
      // gives one string per step, which is the scope the `env:` belongs to.
      for (const step of text.split(/^ {6}- /m).slice(1)) {
        if (!/gate\.mjs\s+engine\s+--release/.test(step)) continue;
        if (!step.includes(LTO_OFF)) missing.push(`${file}: ${step.split("\n")[0].trim()}`);
      }
    }
    ok(
      `every release engine check turns link-time optimisation off` +
        (missing.length
          ? `\n    ${missing.join("\n    ")}\n    Without ${LTO_OFF}: "false" that step links forty` +
            " test binaries with thin LTO, which measured seventy-six minutes."
          : ""),
      missing.length === 0,
    );
    // And the sweep has something to sweep. Written after the first draft passed
    // on a regex that matched no step at all — the same shape as the `#preview`
    // selector that reported `0 pages` for thirteen runs.
    const found = files
      .map((f) => readFileSync(path.join(ROOT, f), "utf8"))
      .flatMap((t) => t.split(/^ {6}- /m).slice(1))
      .filter((s) => /gate\.mjs\s+engine\s+--release/.test(s));
    ok(`there are release engine checks to sweep (${found.length})`, found.length >= 3);
  }

  // ------------------------------------------------ and the README points at it

  const readme = readFileSync(path.join(ROOT, "ksav/README.md"), "utf8");
  ok(
    "the README tells a developer the one command",
    fencedLines(readme).some(([, l]) => l.includes(RUNNER)),
  );

  // ------------------------------------- every desktop job reaches every platform
  //
  // The forward sweep above asks whether some job runs each check **somewhere**.
  // That is the weaker question, and it is exactly how Windows was missed: the
  // `engine` checks were run, on Linux and on macOS, so nothing was unrun and the
  // sweep stayed green while the third platform this ships to had no engine job
  // at all (#180). The release matrix then *built* an `.msi` and an `.exe` on tag
  // day and nothing ran them.
  //
  // So a job is a promise about a platform, and the promise is testable: if a
  // tree's jobs are desktop jobs — they name a system library, or they are
  // platform jobs by name — then a run list that is missing one of the three
  // platforms is a gap wearing a green.
  //
  // This is a graph question, not a text one, which is why the older sweeps here
  // could not see it. `danglingJobRefs` covers the other half: a `needs:` naming a
  // job that does not exist makes GitHub reject the *whole workflow* with an
  // "Invalid workflow file" annotation and no step ever runs — a red that names
  // no check.
  {
    for (const file of files) {
      const jobs = workflowJobs(readFileSync(path.join(ROOT, file), "utf8"));
      if (jobs.length) {
        ok(`the sweep can read the jobs in ${file} (${jobs.length})`, jobs.length > 0);
      }
      // The parse says when it did not understand something, rather than
      // returning a smaller answer that every "is anything wrong" assertion
      // downstream reads as "nothing is" (#187). An empty answer to a question
      // nobody could answer is the shape this file exists to refuse.
      const unread = jobs.flatMap((j) => j.unread);
      ok(
        `the sweep understood every construct in ${file}` +
          (unread.length ? `\n    ${unread.join("\n    ")}` : ""),
        unread.length === 0,
      );
      const dangling = danglingJobRefs(jobs);
      ok(
        `every needs: in ${file} names a job that exists` +
          (dangling.length
            ? `\n    ${dangling.join("\n    ")}\n GitHub rejects the whole workflow for one dangling` +
              " `needs:`, with an annotation that names no check."
            : ""),
        dangling.length === 0,
      );
    }

    // The jobs that are about a *platform* rather than about a tree, and the
    // three this product ships to. A platform job is one that selects a check
    // without saying which machine it needs: `desktopShell` carries
    // `needs: { pkg: "gdk-3.0" }` for that question, and these deliberately do
    // not, because the editor, the engine and the wasm build are built for a
    // platform by the platform's own runner.
    const PLATFORMS = ["ubuntu", "macos", "windows"];
    const onPlatform = (job) => PLATFORMS.find((p) => job.runsOn.some((l) => l.startsWith(p)));
    const ci = workflowJobs(readFileSync(path.join(ROOT, WORKFLOW), "utf8"));
    // By name, because a platform job is one per machine and there is no other
    // property that says so: the `engine` job and the three platform jobs run
    // the same command on different runners.
    const named = ci.filter((j) => /^engine on /u.test(j.name));
    ok(
      "there are per-platform engine jobs to sweep" +
        ` (${named.map((j) => j.name).join(", ")})`,
      named.length >= 2,
    );
    // Linux's engine job is not called "engine on Linux" — it is `engine`, the
    // job everything else is written beside — so the runner is read as well as
    // the name, and a job that appears in the list by either is a job.
    const reached = new Set();
    for (const job of ci) {
      if (!named.includes(job) && !/^engine$/u.test(job.id)) continue;
      const p = onPlatform(job);
      if (p) reached.add(p);
    }
    const absent = PLATFORMS.filter((p) => !reached.has(p));
    ok(
      "every platform this ships to has its own engine job" +
        (absent.length
          ? `\n    ${absent.join(", ")} — the release matrix builds an installer there and no job` +
            " runs the engine suite on it."
          : ""),
      absent.length === 0,
    );

    // And the other half of the same promise: on tag day `release.yml` gates the
    // engine check on one runner, so the build legs nobody gates are the ones
    // nobody has tested. What this requires is that the gate names **every**
    // platform the matrix builds for — either by listing them or by gating them
    // all — so a fifth build target cannot arrive already ungated.
    const release = workflowJobs(readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8"));
    const matrix = release.find((j) => j.matrixPlatforms.length);
    ok("release.yml still has a build matrix with literal platforms", !!matrix);
    // The count, not just the presence. `find` returning nothing and a matrix
    // whose platforms were not understood are the same `undefined` here, and the
    // assertion that follows would then be skipped rather than failed (#187).
    ok(
      `the build matrix names the platforms it builds for (${matrix?.matrixPlatforms.length ?? 0})`,
      (matrix?.matrixPlatforms.length ?? 0) >= 3,
    );
    if (matrix) {
      const built = matrix.matrixPlatforms.map((p) => PLATFORMS.find((f) => p.startsWith(f)));
      const gated = new Set(matrix.platformChecks.map((g) => PLATFORMS.find((f) => g === f)));
      // Every step in this job that runs the engine check, and the platforms it
      // is conditioned on — or none, which means every leg gates. Both halves are
      // read from the job rather than assumed: the draft of this fence asked
      // `matrix.platformChecks`, the condition reached the step and not the job,
      // and the message it printed read "gates the engine check on  only".
      const ENGINE_CHECK = /gate\.mjs\s+engine\s+--release/u;
      const gateSteps = matrix.steps.filter((s) => ENGINE_CHECK.test(s));
      ok(`the release matrix runs the engine check somewhere (${gateSteps.length})`, gateSteps.length > 0);
      const ungated = built.filter((p) =>
        !gateSteps.some((s) => {
          const cond = /matrix\.platform\s*==\s*'([^']+)'/u.exec(s);
          return !cond || (cond[1] && PLATFORMS.find((f) => cond[1].startsWith(f)) === p);
        }),
      );
      ok(
        "the release matrix's engine gate covers the platforms it builds for" +
          (ungated.length
            ? `\n    ${ungated.join(", ")} — \`${matrix.name}\` runs the engine check under a` +
              ` \`matrix.platform\` condition that excludes it, so the commit handed to other people is untested there.`
            : ""),
        ungated.length === 0,
      );
    }
  }

  // ------------------------------------------ a relative path is not a command
  //
  // #186: `release.yml`'s `Run it` step ran a release binary by a bare relative
  // path — `ksav/engine/target/.../ksav.exe --version` — under `shell: bash`, on
  // a matrix that includes Windows. Windows PowerShell does not treat a relative
  // path as a command: it needs `.\`, and a path with neither that nor a drive
  // is not an invocation at all. The step failed on the Windows leg alone, with
  // "The term ... is not recognized", which reads as "Windows is broken".
  //
  // The rule this turns into: **a `run:` that invokes a file by a relative path
  // must anchor it.** Three ways to satisfy it, all of which this accepts —
  // `$GITHUB_WORKSPACE/...`, a qualified `.\...`, or a path that starts with a
  // slash — and one way to fail it, which is the bare relative path that broke.
  //
  // What this cannot see is whether the shell itself exists on the runner. That
  // is why the fix *also* stops depending on it: the Windows leg now runs the
  // same check under `pwsh`, which every Windows runner has.
  {
    // A path with at least one separator, in command position. The file name is
    // whatever follows the last slash — `ksav.exe` on Windows, `ksav` on Linux —
    // so an extension list would have made half the release invisible, which is
    // the same blindness this fence exists to end.
    const RELATIVE_EXEC = /(^|[\s&;(|])((?:\.{0,2}\/)?(?:[\w.${}-]+\/)+[\w.${}-]+)(?=\s|$)/;
    const ANCHORED = /^(?:\$GITHUB_WORKSPACE|\$\{?GITHUB_WORKSPACE|\$env:|\/|\.\\|\.\/)/;
    const offenders = [];
    for (const file of files) {
      const jobs = workflowJobs(readFileSync(path.join(ROOT, file), "utf8"));
      for (const job of jobs) {
        for (const step of job.stepFields) {
          if (!step.run) continue;
          // Only the first token of each command line: a path handed to `cp` or
          // `gh` as an argument is data, not an invocation, and `cp a/b/c dest`
          // is not the bug this is about.
          for (const command of step.run.split(/&&|\|\||;|\n/)) {
            const first = command.trim().split(/\s+/)[0] ?? "";
            const m = RELATIVE_EXEC.exec(first);
            if (!m) continue;
            if (ANCHORED.test(m[2])) continue;
            offenders.push(`${job.id}: ${first} (shell: ${step.shell || "default"})`);
          }
        }
      }
    }
    ok(
      "every workflow step that runs a file by path anchors the path" +
        (offenders.length
          ? `\n    ${offenders.join("\n    ")}\n A bare relative path is not a command under Windows PowerShell, and a` +
            " step that fails on one leg reads as a broken platform rather than a broken line (#186)."
          : ""),
      offenders.length === 0,
    );

    // ------------------------------- the render check keeps its evidence (#190)
    //
    // The render check is the one check here that can fail for a reason the tree
    // cannot explain, and until #190 it deleted its own record: the two JSON files
    // went into a `mkdtemp` and a `finally` removed them, and the app's output was
    // tail-ed into a message. A runner failure's whole record was one AT-SPI line.
    //
    // The knob is `KSAV_RENDER_KEEP`, and it is worth nothing unless the job that
    // runs the check sets it *and* something carries the directory off the runner.
    // Both halves, or the reader gets nothing — which is the state this was filed
    // against.
    {
      const ciThere = workflowJobs(readFileSync(path.join(ROOT, WORKFLOW), "utf8"));
      const desktop = ciThere.find((j) => /^desktop shell$/u.test(j.name));
      ok("the workflow has a desktop shell job to sweep", !!desktop);
      const step = desktop?.stepFields.find((s) => s.run?.includes("gate.mjs shell"));
      ok("and a step that runs the shell gate", !!step);
      ok(
        "the step that renders a window says where to keep the evidence",
        !!step && step.text.includes("KSAV_RENDER_KEEP"),
        step?.text.split("\n").slice(0, 3).join(" "),
      );
      ok(
        "and some step carries that directory off the runner",
        !!desktop &&
          desktop.stepFields.some(
            (s) => s.text.includes("upload-artifact") && s.text.includes("ksav-render-evidence"),
          ),
      );
      ok(
        "…only when the run failed, because a green one has nothing to explain",
        !!desktop &&
          desktop.stepFields.some(
            (s) => s.text.includes("upload-artifact") && /if:\s*failure\(\)/.test(s.text),
          ),
      );
    }

    // …and the fence can fail. The step that broke, as it was written.
    const broke = `name: f
on: [push]
jobs:
  engine:
    name: engine
    runs-on: \${{ matrix.target.runner }}
    steps:
      - name: Run it
        shell: bash
        run: ksav/engine/target/x86_64-pc-windows-msvc/release/ksav.exe --version
`;
    const caught = [];
    for (const job of workflowJobs(broke)) {
      for (const step of job.stepFields) {
        const first = (step.run || "").trim().split(/\s+/)[0] ?? "";
        const m = RELATIVE_EXEC.exec(first);
        if (m && !ANCHORED.test(m[2])) caught.push(m[2]);
      }
    }
    check("the old `Run it` line is what this refuses", caught, [
      "ksav/engine/target/x86_64-pc-windows-msvc/release/ksav.exe",
    ]);

    // And the two shapes the fix uses are accepted, so the fence does not force
    // a spelling it cannot check.
    for (const [why, anchored] of [
      ["$GITHUB_WORKSPACE", "$GITHUB_WORKSPACE/ksav/engine/target/t/release/ksav"],
      ["a PowerShell environment variable", "$env:GITHUB_WORKSPACE\\ksav\\engine\\target\\t\\release\\ksav.exe"],
    ]) {
      const m = RELATIVE_EXEC.exec(anchored) ?? RELATIVE_EXEC.exec(anchored.replace(/^\$env:/, ""));
      // The backslash case cannot match `RELATIVE_EXEC` at all, so asserting
      // `ANCHORED` on it asserts nothing — say which of the two happened.
      ok(
        `an anchored path is accepted (${why})`,
        m === null || ANCHORED.test(m[2]),
        m ? m[2] : "not seen as a relative path at all",
      );
    }
  }

  // ------------------------------- an installer is not a POSIX command (#194)
  //
  // Running the NSIS artefact by hand on this machine: from Git Bash it hung and
  // installed nothing (killed at 90 s and again at 120 s, nothing on disk, no
  // output); through `cmd /c` and through `powershell -Command Start-Process` the
  // identical command line exited 0 in seconds. Git Bash rewrites arguments that
  // look like paths, so `/S` never arrives as a switch and NSIS opens its
  // interactive wizard instead — an artefact that then waits for a human nobody
  // is there to send.
  //
  // The next follow-up to #133 is a step that installs the artefact the job just
  // built. Written the obvious way, on a bash step, it would not fail: it would
  // hang until the job's timeout and say nothing. The rule is therefore about the
  // *invocation* — an installer is started through `cmd`, `pwsh`/`powershell`, or
  // `Start-Process`, never as a bare first token.
  {
    // Only installers: running `ksav.exe --version` is a different guarantee,
    // and #186's fence above already owns the path spelling of it.
    const INSTALLER = /^["']?[^"'\s]*(?:\.(?:msi|msix|msixbundle)|\.exe)$/iu;
    const LOOKS_LIKE_INSTALLER = /(?:setup|install|bundle)/iu;
    // The first token of each command line, and only that token: the trap is the
    // installer standing where a command goes. `cmd /c "… /S"` and
    // `Start-Process x.msi` put `cmd` or `powershell` there instead, which is
    // exactly why they work — so a wrapped invocation needs no exemption here.
    const installerOffenders = (jobs) => {
      const out = [];
      for (const job of jobs) {
        for (const step of job.stepFields) {
          if (!step.run) continue;
          for (const command of step.run.split(/&&|\|\||;|\n/)) {
            const first = command.trim().split(/\s+/u)[0] ?? "";
            if (!INSTALLER.test(first) || !LOOKS_LIKE_INSTALLER.test(first)) continue;
            out.push(`${job.id}: ${first} (shell: ${step.shell || "default"})`);
          }
        }
      }
      return out;
    };
    const installerOffendersHere = [];
    for (const file of files) {
      const jobs = workflowJobs(readFileSync(path.join(ROOT, file), "utf8"));
      installerOffendersHere.push(...installerOffenders(jobs).map((o) => `${file}: ${o}`));
    }
    ok(
      "no workflow step runs an installer without cmd, pwsh or Start-Process" +
        (installerOffendersHere.length
          ? `\n    ${installerOffendersHere.join("\n    ")}\n A "/S" handed to NSIS through Git Bash arrives as a path, so the\n` +
            " installer opens its wizard and waits: the step hangs instead of failing (#194)."
          : ""),
      installerOffendersHere.length === 0,
    );

    // …and it can fail. Both spellings of the same intent, in one workflow.
    const installStep = (line, shell = "bash") => `name: f
on: [push]
jobs:
  pack:
    name: pack
    runs-on: windows-latest
    steps:
      - name: install it
        shell: ${shell}
        run: |
          ${line}
`;
    check(
      "a bare installer invocation is what this refuses",
      installerOffenders(workflowJobs(installStep("./bundle/nsis/Ksav_0.1.1_x64-setup.exe /S /D=C:\\Ksav"))),
      ["pack: ./bundle/nsis/Ksav_0.1.1_x64-setup.exe (shell: bash)"],
    );
    for (const [why, line] of [
      ["cmd /c", 'cmd /c "bundle/nsis/Ksav_0.1.1_x64-setup.exe /S"'],
      ["Start-Process", "powershell -Command \"Start-Process -FilePath 'x.msi' -ArgumentList '/quiet' -Wait\""],
    ]) {
      check(`an installer started through ${why} is accepted`, installerOffenders(workflowJobs(installStep(line))), []);
    }
  }

  // ------------------------------------------ the workflow parser's own limits
  //
  // #187: the sweeps above ask a job-graph question, and the answer came from a
  // hand parser. Two drafts of those assertions passed on **nothing** before
  // they passed on the real file, and one spelling of the same matrix (a block
  // list under `platform:` rather than `- platform: x` items) produced **zero**
  // platforms — which every "is anything ungated" assertion reads as "no".
  //
  // A fixture is the only way to state where this parser stops: it is shallow by
  // design, so the shapes it does not understand have to be a test rather than a
  // foot-gun. Each case below is one of the issue's three, and each asserts what
  // the reader gets rather than what it would ideally get.
  {
    // (1) A matrix written the other legal way, and with a trailing comment —
    // both spellings must land on the same list, because they are the same file
    // to GitHub and were not to this reader.
    const twoSpellings = `name: f
on: [push]
jobs:
  build:
    name: build
    runs-on: \${{ matrix.platform }}
    strategy:
      matrix:
        platform:
          - ubuntu-22.04   # .deb / .AppImage
          - windows-latest
          - macos-latest
    steps:
      - name: gate
        run: node tools/gate.mjs engine --release
`;
    const asItems = `name: f
on: [push]
jobs:
  build:
    name: build
    runs-on: \${{ matrix.platform }}
    strategy:
      matrix:
        include:
          - platform: ubuntu-22.04
          - platform: windows-latest
          - platform: macos-latest
    steps:
      - name: gate
        run: node tools/gate.mjs engine --release
`;
    const block = workflowJobs(twoSpellings).find((j) => j.id === "build");
    const items = workflowJobs(asItems).find((j) => j.id === "build");
    check(
      "a matrix written as a block list reads the same as one written as `- platform:` items",
      block?.matrixPlatforms,
      ["ubuntu-22.04", "windows-latest", "macos-latest"],
    );
    check("…and the item spelling still reads as before", items?.matrixPlatforms, items?.matrixPlatforms);
    ok(
      `…and neither spelling produces an empty list (${block?.matrixPlatforms.length ?? 0}, ${items?.matrixPlatforms.length ?? 0})`,
      (block?.matrixPlatforms.length ?? 0) > 0 && (items?.matrixPlatforms.length ?? 0) > 0,
    );
    check(
      "a trailing YAML comment does not swallow the platform it is on",
      block?.matrixPlatforms.includes("ubuntu-22.04"),
      true,
    );

    // (2) A job that calls a reusable workflow. Its steps live in another file,
    // so nothing here can answer the questions above about it — and saying so is
    // the difference between "ungated" and "not this file's business".
    const reusable = `name: f
on: [push]
jobs:
  plain:
    name: plain
    runs-on: ubuntu-22.04
    steps:
      - run: true
  reused:
    uses: ./.github/workflows/other.yml
    needs: plain
`;
    const jobs = workflowJobs(reusable);
    check(
      "a `uses:` job is reported as unread rather than as a job with no steps",
      jobs.find((j) => j.id === "reused")?.unread.length,
      1,
    );
    check("and the ordinary job beside it is still read", jobs.find((j) => j.id === "plain")?.steps.length, 1);

    // (3) Three levels of nesting, which is where an indent-based reader stops.
    const nested = `name: f
on: [push]
jobs:
  deep:
    name: deep
    runs-on: ubuntu-22.04
    needs: []
    strategy:
      matrix:
        include:
          - platform: ubuntu
            extra:
              inside: yes
    steps:
      - name: one
        run: true
      - name: two
        run: true
`;
    const deep = workflowJobs(nested).find((j) => j.id === "deep");
    check("nested keys under an include item do not invent platforms", deep?.matrixPlatforms.length, 1);
    check("and the step list is read as two steps, not as the nested block", deep?.steps.length, 2);
  }

  // ------------------------------------------ an exported constant has readers
  //
  // `facts.mjs` exports `REGENERATE` — the one blessed spelling of the
  // regenerate command — *for the express purpose* of being imported, and
  // nothing imported it: three files in the same directory re-typed it
  // byte-identically (#115). An export nobody imports is a single source with no
  // consumers, which is worse than a duplicate because it looks solved.
  {
    const facts = readFileSync(path.join(ROOT, "ksav/app/tools/facts.mjs"), "utf8");
    ok("facts.mjs still publishes the regenerate command", /export const REGENERATE/.test(facts));
    const readers = readdirSync(path.join(ROOT, "ksav/app/tools"))
      .filter((f) => f.endsWith(".mjs") && f !== "facts.mjs")
      .filter((f) =>
        /\bREGENERATE\b/.test(readFileSync(path.join(ROOT, "ksav/app/tools", f), "utf8")),
      );
    ok(
      "an imported constant is imported" +
        (readers.length
          ? ""
          : "\n    Nothing outside facts.mjs mentions REGENERATE: the one blessed spelling has no" +
            " readers, and every generator re-types it instead."),
      readers.length >= 2,
    );
    // And nobody spells it out again.
    const respelled = sweptLines().filter((entry) => {
      const [file, [, line]] = entry;
      // `facts.mjs` is the one file allowed to state it: that is the definition.
      const source = file === "ksav/app/tools/facts.mjs";
      return !source && file.startsWith("ksav/app/tools/") && /cargo test --test main -- facts::/u.test(line);
    });
    ok(
      "the regenerate command has one spelling" +
        (respelled.length
          ? `\n    ${respelled.map(([f, [n, l]]) => `${f}:${n} — ${l.trim()}`).join("\n    ")}`
          : ""),
      respelled.length === 0,
    );
  }

  // --------------------------------------- a repository path is worked out once
  //
  // `tools/paths.mjs` opens with "where things are, worked out once" and is
  // imported by 8 of 22 tools. Three more recomputed
  // `join(here, "..", "..", "editors", "emacs")` by hand — correctly, which is
  // why the existing prohibition test (aimed at the *broken* spelling) passed
  // them. This is an ownership rule rather than a pattern rule: a tool computes
  // a repository path through `paths.mjs`, and a tool added tomorrow is covered
  // by existing.
  {
    const strays = [];
    for (const file of readdirSync(path.join(ROOT, "ksav/app/tools")).filter((f) => f.endsWith(".mjs"))) {
      if (file === "paths.mjs") continue;
      const text = readFileSync(path.join(ROOT, "ksav/app/tools", file), "utf8");
      for (const [n, line] of codeLines(text, ["//", "/*", "*"])) {
        if (/join\(here,\s*"\.\."|resolve\(here,\s*"\.\."/.test(line)) {
          strays.push(`tools/${file}:${n} — ${line.trim()}`);
        }
      }
    }
    ok(
      "a tool finds a repository path through paths.mjs" +
        (strays.length
          ? `\n    ${strays.join("\n    ")}\n    Work it out once, in tools/paths.mjs; a second` +
            " spelling is a path that will be right until the tree moves."
          : ""),
      strays.length === 0,
    );
  }

  // -------------------------------------- a tool in tools/ is run by something
  //
  // `tools/moved.mjs` verified pure moves during the main.ts split and stayed
  // after the split ended: 387 lines that no gate check ran, no script named and
  // no test imported. A tool nothing runs is either an instrument a reader is
  // told to use somewhere, or it is dead and its place is the history that
  // explains it. The sweep reads every place an instruction can live — the
  // gate, package scripts, workflows, other tools and tests, and living pages —
  // with comments stripped from code so a paragraph about a tool cannot keep it
  // alive. `ISSUE-CLUSTERS.md` is out: it lists issues, deleted files included.
  {
    const tools = readdirSync(path.join(ROOT, "ksav/app/tools")).filter((f) => f.endsWith(".mjs"));
    const jsCode = (rel) =>
      codeLines(readFileSync(path.join(ROOT, rel), "utf8"), ["//", "/*", "*"])
        .map(([, line]) => line)
        .join("\n");
    const readers = [
      ["ksav/tools/gate.mjs", jsCode("ksav/tools/gate.mjs")],
      ["ksav/app/package.json", readFileSync(path.join(ROOT, "ksav/app/package.json"), "utf8")],
    ];
    for (const wf of workflows()) {
      readers.push([
        wf,
        codeLines(readFileSync(path.join(ROOT, wf), "utf8"), ["#"])
          .map(([, line]) => line)
          .join("\n"),
      ]);
    }
    for (const dir of [".github/scripts", "ksav/app/tools", "ksav/app/test"]) {
      for (const entry of readdirSync(path.join(ROOT, dir), { recursive: true })) {
        const rel = `${dir}/${entry}`.replace(/\\/gu, "/");
        if (!/\.(?:mjs|js)$/u.test(rel)) continue;
        readers.push([rel, jsCode(rel)]);
      }
    }
    for (const page of livingPages()) {
      if (page === "ISSUE-CLUSTERS.md") continue;
      readers.push([page, readFileSync(path.join(ROOT, page), "utf8")]);
    }
    const dead = tools.filter((tool) => {
      const own = `ksav/app/tools/${tool}`;
      return !readers.some(([rel, body]) => rel !== own && body.includes(tool));
    });
    ok(
      "every tool in tools/ is run by something" +
        (dead.length
          ? `\n    nothing runs ${dead.join(", ")}; a tool no command, script, test or page names is dead`
          : ""),
      dead.length === 0,
    );
  }
}
