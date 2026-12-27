// Build the modules under test, then run every test file.
//
// The old script built exactly one module by name and ran exactly one test
// file. Adding a second test meant editing package.json, which is a small
// friction that reliably compounds into "one test file for fifteen modules".
// This builds whatever `MODULES` lists and runs whatever `test/*.test.mjs`
// exists, so adding a test is adding a file.

import { build } from "esbuild";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, rm, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { buildableModules } from "./modules.mjs";
import { APP, TEST as HERE, SRC, TMP_TEST as OUT } from "../tools/paths.mjs";
import { staleOutputs } from "../tools/generated.mjs";
import { publicRoot } from "../tools/publicroot.mjs";
import { engineInBundle, skips } from "./pageserve.mjs";
import { engineBinary } from "./rules/engine.mjs";

// The stylesheets reference fonts and icons root-absolute (`/fonts/…`), which
// Vite resolves against `public/`. esbuild resolves it against the filesystem
// root, so the bundle step dies before a test runs. Resolve the same way Vite
// does, and let the binaries load as nothing: a unit test is not exercising
// glyph data. (#116) The rule itself lives in `tools/publicroot.mjs`, where
// `test/publicroot.test.mjs` bundles through it — a resolver whose only test is
// "the suite still starts" is a resolver nothing watches.
const sharedResolver = publicRoot(APP);

/**
 * Which test files to run — `npm test -- panels` runs `panels.test.mjs`.
 *
 * There was no way to do this at all. The inner loop was the whole suite,
 * always, which is a real tax on the one activity a suite exists to support:
 * changing one module and asking whether it still works. Substring match rather
 * than exact, because `panels`, `panels.test` and `panels.test.mjs` are all what
 * somebody means.
 *
 * A filter narrows the *run*, so the two things that describe the whole suite —
 * the assertion tally and the documentation fence over it — are skipped and say
 * so. A partial run reporting a total would be a worse number than none.
 */
const FILTER = process.argv.slice(2).filter((a) => !a.startsWith("-"));

/**
 * The generated files, checked in this process.
 *
 * `package.json` used to chain five `node tools/emit-*.mjs --check` calls in
 * front of the suite with `&&`. Six process spawns, and on Windows they cost
 * **~7.8 s of the 14.2 s warm inner loop — 55% of it** — to do work that is a
 * string comparison. They are imports now; each generator exports its `OUTPUTS`
 * and keeps a footer so `node tools/emit-engine.mjs` still rewrites by hand.
 */
const GENERATORS = [
  ["services", "emit-services.mjs"],
  ["engine facts", "emit-engine.mjs"],
  ["note fixtures", "emit-note-fixtures.mjs"],
  // The structure, insertion and note-insertion fixtures were emitted from the
  // TypeScript editing rules until #444. Those rules are the engine's now and
  // the modules are deleted, so nothing in the view can regenerate them: the
  // checked-in JSON under engine/tests/fixtures is a fixed corpus the engine's
  // own tests compile.
  ["scan oracle", "emit-scan-oracle.mjs"],
  // The frozen answers the retired TypeScript note walk was recorded giving,
  // and the app's note rules the engine reads by (#238, #443). After the scan
  // oracle, whose documents they are.
  ["note oracle", "emit-note-oracle.mjs"],
  // What a `.ksav` file *is*, for the engine's second reader of it to be held
  // to. Both sides of that format now have an implementation, and the CLI
  // compiled the JSON wrapper as prose for as long as only one of them did.
  ["docfile oracle", "emit-docfile-oracle.mjs"],
  // What the engine's SVG actually contains, measured by
  // `engine/examples/emit-svg-vocabulary.rs` and filtered through by
  // `svgsafe.ts`. A stale copy here is a preview that has silently started
  // dropping a name the exporter emits — every link in every document, in the
  // case of `<a>`.
  ["svg vocabulary", "emit-svg-vocabulary.mjs"],
  // The fifth target for one registry: `editors/emacs/ksav-services.el`. The
  // elisp cannot import `services.gen.ts`, so it gets its own generated copy
  // rather than a hand-written fifth list — see the header of
  // `tools/emit-emacs.mjs` for what the previous four cost.
  ["emacs services", "emit-emacs.mjs"],
  // The asset names a release attaches, which `release.yml` reads as its build
  // matrix and `ksav-release.el` is generated from — a workflow that uploads
  // files and elisp that downloads them, agreeing by construction rather than
  // by somebody noticing a 404.
  ["release assets", "emit-release-assets.mjs"],
  // The Tabler icons the shell draws, copied out of the package so the bundle
  // carries 120 drawings rather than an icon font (`docs/ui-architecture.md` §10).
  ["tabler icons", "icons.mjs"],
];

/**
 * The modules a test may import. Bundled, so their own imports come along.
 *
 * Read off `src/` rather than written out, because a hand-written list is a
 * second statement of what the application consists of and it drifted: it named
 * 43 of 62 modules, and the nineteen it left out had no test between them.
 * `test/modules.mjs` holds the two exemptions and `runner.test.mjs` checks both
 * of them against reality.
 */
const MODULES = buildableModules(SRC);

// The in-editor lexer's bytes are build output (`ksav/tools/lexwasmbuild.mjs`),
// git-ignored, so a clean checkout does not have them. esbuild then died on
// `src/lexwasm.ts`'s import of `./lexpkg/ksav_lex_wasm_bytes` with a resolver
// error before a single test ran — and in a sibling worktree that reads as
// "the gate cannot start". Build them here when they are missing; if the build
// cannot run, say which command to run instead of an esbuild stack trace.
{
  const bytes = path.join(APP, "src", "lexpkg", "ksav_lex_wasm_bytes.ts");
  if (!existsSync(bytes)) {
    const script = path.join(APP, "..", "tools", "lexwasmbuild.mjs");
    console.log("→ the in-editor lexer bytes are missing; building them (node ../tools/lexwasmbuild.mjs)");
    const r = spawnSync(process.execPath, [script], { cwd: APP, stdio: "inherit" });
    if (r.status !== 0 || !existsSync(bytes)) {
      console.error(
        "✗ the in-editor lexer bytes could not be built.\n" +
          "  Run `npm run build:lex` in ksav/app (needs Rust with the wasm32-unknown-unknown target), then rerun this command.",
      );
      process.exit(1);
    }
  }
}

// (Above the generator imports: they load app modules, which import lexwasm.)

// Before anything else, because a stale generated file makes every downstream
// failure a mystery: the suite is testing a copy of the engine's facts that the
// engine has stopped agreeing with.
{
  const stale = [];
  for (const [what, file] of GENERATORS) {
    const { OUTPUTS } = await import(pathToFileURL(path.join(APP, "tools", file)).href);
    for (const label of staleOutputs(OUTPUTS)) stale.push([label, file, what]);
  }
  if (stale.length) {
    console.log("✗ generated files are stale:");
    for (const [label, file] of stale) console.log(`  ${label} — run: node tools/${file}`);
    process.exit(1);
  }
}

await rm(OUT, { recursive: true, force: true });

await build({
  entryPoints: MODULES.map((m) => path.join(APP, "src", `${m}.ts`)),
  outdir: OUT,
  outExtension: { ".js": ".mjs" },
  format: "esm",
  bundle: true,
  // One copy of each module across the whole build, not one per entry point.
  //
  // Without this esbuild inlines a private copy of every dependency into every
  // entry, so `.tmp-test/exports.mjs` and `.tmp-test/runtime.mjs` held two
  // different `runtime` singletons and a test could not put a document in front
  // of the module it was testing. Every cross-module fact in the application —
  // the editor, the backend, the last compile, the open document, all of which
  // live in exactly one place at runtime — was therefore untestable, silently:
  // the calls succeed, they just land on a different copy. Code splitting makes
  // the test build agree with the shipped one, where there is one of each.
  splitting: true,
  plugins: [sharedResolver],
  platform: "neutral",
  // Nothing under test imports these, and pulling them in would make a unit
  // test of a data module depend on the whole editor.
  external: ["@codemirror/*", "@lezer/*", "@tauri-apps/*"],
  logLevel: "warning",
}).catch((err) => {
  console.error(
    "✗ the test build failed. If a generated module is missing, run `npm run build:lex` in ksav/app for the lexer bytes.\n" +
      (err?.message ?? String(err)),
  );
  process.exit(1);
});

// Imported after the build: `fakeedits.mjs` imports `.tmp-test/runtime.mjs`,
// which this build writes. A static import here ran before the build and
// crashed the whole suite with ERR_MODULE_NOT_FOUND on a clean tree.
const { restoreStubs } = await import("./fakeedits.mjs");

const all = (await readdir(HERE)).filter((f) => f.endsWith(".test.mjs")).sort();
const files = FILTER.length ? all.filter((f) => FILTER.some((q) => f.includes(q))) : all;
if (FILTER.length && !files.length) {
  console.log(`no test file matches ${FILTER.join(" ")} — of ${all.length}`);
  process.exit(1);
}

// The harness keeps one running tally across every file, so a test that forgets
// to report cannot hide a failure.
const { counts, resetStorage, summary } = await import(
  pathToFileURL(path.join(HERE, "harness.mjs")).href
);

/** Files whose `run()` threw rather than reporting. */
const thrown = [];

/**
 * Files whose `run()` returned having asserted nothing at all.
 *
 * The quietest failure a suite has. A file that reports no assertions cannot go
 * red — it is a green tick beside a name, in a list of green ticks, and it looks
 * exactly like a file that passed. Every way of getting there is a defect: a
 * `run()` that returns early, a loop over a fixture that arrived empty, a
 * condition that is false on this machine.
 *
 * This is the editor's half of the rule the engine's tests hold with a counted
 * floor (`assert!(checked > 0)`): a check that cannot run must fail, not pass.
 */
// The suite is a batch job and means to queue: a browser file here can sit behind a
// gate that is already running on this machine, and giving up after two minutes turns
// somebody else's build into this suite's failure (measured 2026-12-15, three files:
// `backstage`, `importui`, `notebox`, all "waited 2 minutes for the heavy lock").
// `takeHeavy` reads this; the gate sets it for its own children too.
process.env.KSAV_HEAVY_WAIT_MS ??= String(25 * 60_000);

const silent = [];

// The engine, when one is built and none was named (#535).
//
// `node test/run.mjs` without `KSAV_ENGINE_URL` reported success while the
// engine-backed files skipped: a regression that failed eight of the edit
// suite's checks passed the local gate and was only seen in CI. A built release
// binary is enough to start one, so the run starts it here and points the
// suites at it. No binary is not a reason to pass quietly — the skip count is
// reported below and fails the run unless `KSAV_ALLOW_SKIPS=1` says this run
// legitimately cannot open those windows (the wire-bundle CI job does).
let engine = null;
// The wasm bundle carries its own engine, so nothing has to be started for it.
if (!process.env.KSAV_ENGINE_URL && !engineInBundle()) {
  const bin = engineBinary();
  if (bin) {
    const port = 8000 + (process.pid % 900);
    const url = `http://127.0.0.1:${port}`;
    const child = spawn(bin, ["serve", `127.0.0.1:${port}`], { stdio: "ignore" });
    for (let i = 0; i < 240; i += 1) {
      try {
        const r = await fetch(`${url}/commands`, { signal: AbortSignal.timeout(1000) });
        if (r.ok) {
          engine = { child, url };
          break;
        }
      } catch {
        /* the server has not bound its port yet */
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (engine) {
      process.env.KSAV_ENGINE_URL = url;
      process.env.KSAV_SCAN_URL ??= url;
      console.log(`engine: started ${bin} at ${url}`);
    } else {
      child.kill();
      console.log(`engine: ${bin} did not answer on ${url} — engine-backed suites will be reported as skipped`);
    }
  } else {
    console.log("engine: no release binary built (engine/target/release/ksav) — engine-backed suites will be reported as skipped");
  }
}

/** Suites that returned without opening their window: file -> reason. */
const skipped = new Map();

// #495: a runner that dies must say which file it was in. On Windows the
// process occasionally vanished with exit 127 and no summary, leaving the last
// printed result as the only clue — which named the *previous* file. Each file
// is announced before it starts and a non-zero exit while one is running is
// reported with its name, so a silent death still names the file that was
// under test.
let running = null;
let finished = false;
process.on("exit", (code) => {
  if (!finished && running) {
    console.log(`\n✗ the test runner stopped while in ${running} (exit ${code})`);
  }
});
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    if (running) console.log(`\n✗ the test runner was interrupted while in ${running} (${sig})`);
    process.exit(1);
  });
}

for (const f of files) {
  running = f;
  console.log(`▶ ${f}`);
  const mod = await import(pathToFileURL(path.join(HERE, f)).href);
  if (typeof mod.run !== "function") {
    console.log(`FAIL ${f} exports no run()`);
    process.exit(1);
  }
  const before = counts();
  const skippedBefore = skips.length;
  await resetStorage();
  // Contained.
  //
  // This was a bare `await mod.run()`, and a *thrown* test — not a failed
  // assertion, a `TypeError` — unwound into an unhandled rejection, killed all
  // sixty files, and skipped the documentation fence below because that sits
  // inside `if (!fail)`. It is not hypothetical: `coverage.test.mjs:102-108`
  // does `ok(…, !!filter)` and then immediately `filter[1].replace(…)`, so
  // renaming a local in `main.ts` takes the whole suite down with a stack trace
  // instead of one named failure. It happened twice while this report was being
  // answered, both times from a test written to check that a fix worked.
  //
  // A throw is now one file's problem, counted as a failure, with the other
  // fifty-nine still reported.
  let threw = null;
  try {
    await mod.run();
  } catch (e) {
    threw = e;
    thrown.push(f);
  } finally {
    // A file that threw while a stub was installed must not hand its stand-in
    // to the next file (#547).
    restoreStubs();
  }
  const after = counts();
  const failed = after.fail - before.fail + (threw ? 1 : 0);
  const said = after.pass - before.pass + (after.fail - before.fail);
  if (!threw && said === 0) silent.push(f);
  if (skips.length > skippedBefore) skipped.set(f, skips[skips.length - 1]);
  console.log(
    `${failed || (!threw && said === 0) ? "✗" : "✓"} ${f.padEnd(24)} ${after.pass - before.pass} passed` +
      (failed ? `, ${failed} FAILED` : "") +
      (!threw && said === 0 ? " — ASSERTED NOTHING" : ""),
  );
  if (threw) console.log(`  threw: ${threw?.stack ?? threw}`);
}
running = null;
finished = true;

const { pass, fail } = counts();
const broke = thrown.length;
// Through the harness, which is where that sentence lives. This file wrote it
// out by hand while `harness.mjs` exported an uncalled `summary()` saying the
// same thing with a different separator — the 9 August report's `delete` list,
// answered with the caller rather than the removal.
console.log("");
summary(`${files.length} files`, broke ? `${broke} threw` : "");
if (broke) console.log(`  threw: ${thrown.join(", ")}`);
if (silent.length) {
  console.log(`\n✗ ${silent.length} file(s) asserted nothing: ${silent.join(", ")}`);
  console.log(
    "  A file that reports no assertions cannot go red. Whatever it was going to",
  );
  console.log(
    "  check, it did not — an empty fixture, an early return, or a condition that",
  );
  console.log("  is false on this machine. Say what was absent, and fail on it.");
}

// The tally is printed above by the runner itself; the documentation no longer
// quotes a test count (#315), so there is no longer a number here to check
// against prose.

if (FILTER.length) {
  console.log(`(filtered to ${FILTER.join(" ")} — the documentation fence needs a full run)`);
}

// Skips are counted and named, never a silent green (#535). A run that opened
// no window for three suites has not measured them, and saying so is the
// difference between a local pass and a local pass that means something.
const allowSkips = process.env.KSAV_ALLOW_SKIPS === "1";
// The suite that skipped because its engine was not there is the one #535 is
// about: a wire bundle with nothing serving it. A missing dist/ or a missing
// browser is a machine fact and stays loud without turning a filtered run red.
const engineSkips = [...skipped].filter(([, why]) => /engine|wire|serving/iu.test(why));
if (skipped.size) {
  console.log(`\n${engineSkips.length && !allowSkips ? "✗" : "–"} ${skipped.size} suite(s) skipped and measured nothing:`);
  for (const [file, why] of skipped) console.log(`  ${file}: ${why}`);
  if (engineSkips.length && !allowSkips) {
    console.log(
      "  A skip is not a pass. Build the engine (engine/target/release/ksav) or point\n" +
        "  KSAV_ENGINE_URL at a running `ksav serve`; a job that legitimately cannot open\n" +
        "  these windows sets KSAV_ALLOW_SKIPS=1.",
    );
  }
}

engine?.child.kill();
process.exit(fail || broke || silent.length || (engineSkips.length && !allowSkips) ? 1 : 0);
