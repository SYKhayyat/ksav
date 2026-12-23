// UAT 28 — the installed shortcut, watched as far as the tree can be read (#481).
//
//   node test/rules/shortcut.mjs
//
// # The complaint
//
// `UAT.org` line 28: "Now, ksav will not open, even when I click the keyboard
// shortcut." The measured shape (#195) is a launcher that outlived its target:
// a Start-menu `.lnk` or a `.desktop` entry naming a build tree that was
// deleted or moved. Windows then opens nothing and says nothing, because the
// program that would have reported the problem is the one that is gone.
//
// `docs/troubleshooting.md` has the ten-second manual check (Properties →
// Target) and the remedy (install the current release again), and says plainly
// that a shortcut is the one case Ksav cannot repair: the shortcut is what was
// supposed to start it.
//
// # What this watches, and what it cannot
//
// Nothing here installs Ksav, clicks a shortcut or deletes a target — that is
// the manual half, and it is named in the report attached to this task. What
// the tree can answer is checked here:
//
//   1. the manual remedy still exists in `docs/troubleshooting.md` and names
//      the steps, the reinstall, and the one thing Ksav cannot repair;
//   2. the log line the page quotes is the one the shell writes, and the log
//      path in the page names the identifier the configuration declares, so the
//      page and the shell cannot drift apart;
//   3. the installer that owns the shortcuts is configured and built by
//      `release.yml`;
//   4. the uninstaller wired to `tauri.conf.json` removes the runtime-written
//      `ksav://` registration and the ownership marker, under the scheme and
//      identifier the configuration actually declares;
//   5. a stale `ksav://` claim — the other half of the same family — is still
//      decided by `scheme::decide`, still repaired by the one `register_all`
//      call, and still covered by a unit test in `scheme.rs` that the gate's
//      `shell-tests` check runs;
//   6. launching from a `.desktop` entry still runs the startup guards that do
//      not depend on a shell wrapper: the file-dialog schemas are found, and
//      X11 is chosen on NixOS Wayland, before `app_lib::run()`;
//   7. `uat.mjs` row 28 names this file as its watcher, and the gate runs it.
//
// Each check states which file it read in its detail, so a red says where to
// look. The manual half that stays manual — installing the package, clicking
// the shortcut, deleting the target and re-installing — is written in the
// task report because no test on this machine can do it.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { judge } from "./expected.mjs";
import { CHECKS } from "../../../tools/gate.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..", ".."); // `test/rules/` → the repository root
const TAURI = "ksav/app/src-tauri";

const read = (rel) => readFileSync(path.join(REPO, rel), "utf8");

const confText = read(`${TAURI}/tauri.conf.json`);
const conf = JSON.parse(confText);
const identifier = conf.identifier;
const scheme = conf?.plugins?.["deep-link"]?.desktop?.schemes?.[0];
const hooksRel = conf?.bundle?.windows?.nsis?.installerHooks ?? "";
const hookPath = path.join(REPO, TAURI, hooksRel.replaceAll("/", path.sep));
const hook = hooksRel && existsSync(hookPath) ? readFileSync(hookPath, "utf8") : "";
const lib = read(`${TAURI}/src/lib.rs`);
const schemeRs = read(`${TAURI}/src/scheme.rs`);
const mainRs = read(`${TAURI}/src/main.rs`);
const trouble = read("docs/troubleshooting.md");
const release = read(".github/workflows/release.yml");
const uatRule = read("ksav/app/test/rules/uat.mjs");

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `shortcut · ${id}`, ok: !!ok, detail });
  if (ok) console.log(`  ✓ shortcut · ${id}`);
};

/** Source with its full-line comments dropped — prose names calls it does not make. */
const codeOf = (text) =>
  text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");

// ---- 1. the manual remedy, still written down ---------------------------

const DOC_PIECES = [
  "### I press the shortcut and nothing happens at all",
  "Right-click the shortcut → **Properties**.",
  "**Target**",
  "**The fix is to install the current release again**",
  "Start-menu and desktop shortcuts",
  "A shortcut is the one case Ksav cannot repair",
  "#195",
];
const docMissing = DOC_PIECES.filter((piece) => !trouble.includes(piece));
record(
  "the manual shortcut check and remedy are still written down",
  docMissing.length === 0,
  docMissing.length
    ? `docs/troubleshooting.md no longer names: ${docMissing.join(" | ")}`
    : `${DOC_PIECES.length} pieces present in docs/troubleshooting.md`,
);

// ---- 2. the page and the shell say the same thing about a stale scheme ---

const LOG_PHRASE = "which is gone — taking it back";
const logMissing = [];
if (!lib.includes(`was registered to {}, ${LOG_PHRASE}`)) {
  logMissing.push("the shell's stale-scheme log line (src/lib.rs)");
}
if (!trouble.includes("ksav:// was registered to") || !trouble.includes(LOG_PHRASE)) {
  logMissing.push("the quoted stale-scheme log line (docs/troubleshooting.md)");
}
if (!trouble.includes(`%LOCALAPPDATA%\\${identifier}\\logs\\Ksav.log`)) {
  logMissing.push(`the log path for the configured identifier ${identifier} (docs/troubleshooting.md)`);
}
record(
  "the log line the page quotes is the one the shell writes",
  logMissing.length === 0,
  logMissing.length ? logMissing.join("; ") : "shell log line and troubleshooting page agree",
);

// ---- 3. the installer that rewrites the shortcuts is configured and built ---

const bundle = conf.bundle ?? {};
const installerMissing = [];
if (bundle.active !== true) installerMissing.push("bundle.active is not true (tauri.conf.json)");
if (!(bundle.targets === "all" || (Array.isArray(bundle.targets) && bundle.targets.length > 0))) {
  installerMissing.push("bundle.targets names no installer (tauri.conf.json)");
}
if (!hooksRel) installerMissing.push("bundle.windows.nsis.installerHooks is not set (tauri.conf.json)");
else if (!existsSync(hookPath)) installerMissing.push(`${hooksRel} does not exist`);
if (!release.includes("tauri-apps/tauri-action")) installerMissing.push("tauri-action (.github/workflows/release.yml)");
if (!release.includes("platform: windows-latest")) installerMissing.push("the Windows installer leg (release.yml)");
if (!release.includes("platform: ubuntu-22.04")) installerMissing.push("the Linux installer leg (release.yml)");
record(
  "the installer that rewrites the shortcuts is configured and built",
  installerMissing.length === 0,
  installerMissing.length ? installerMissing.join("; ") : "tauri.conf.json and release.yml",
);

// ---- 4. the uninstaller follows the configuration it is wired to ---

const uninstallMissing = [];
if (!hook.includes("NSIS_HOOK_PREUNINSTALL")) uninstallMissing.push("the NSIS_HOOK_PREUNINSTALL macro");
if (!scheme) uninstallMissing.push("plugins.deep-link.desktop.schemes (tauri.conf.json)");
else if (!hook.includes(`DeleteRegKey HKCU "Software\\Classes\\${scheme}"`)) {
  uninstallMissing.push(`DeleteRegKey HKCU "Software\\Classes\\${scheme}"`);
}
if (!identifier || !hook.includes(`Delete "$APPDATA\\${identifier}\\scheme-owner.txt"`)) {
  uninstallMissing.push(`Delete "$APPDATA\\${identifier}\\scheme-owner.txt"`);
}
record(
  "the uninstaller removes the runtime registration and its marker under the configured identifier",
  uninstallMissing.length === 0,
  uninstallMissing.length
    ? `installer/uninstall.nsh is missing ${uninstallMissing.join(", ")}`
    : `scheme ${scheme}, identifier ${identifier}`,
);

// ---- 5. the stale scheme claim is decided, repaired and unit-tested ---

const libCode = codeOf(lib);
const registerCalls = (libCode.match(/\.register_all\(\)/gu) ?? []).length;
const testAt = schemeRs.indexOf("#[cfg(test)]");
const schemeTests = testAt >= 0 ? schemeRs.slice(testAt) : "";
const repairMissing = [];
if (!libCode.includes("crate::scheme::decide(")) repairMissing.push("scheme::decide( in src/lib.rs");
if (registerCalls !== 1) repairMissing.push(`register_all is called ${registerCalls} times in src/lib.rs, wanted 1`);
if (!libCode.includes("Claim::Stale")) repairMissing.push("the Claim::Stale arm in src/lib.rs");
if (testAt < 0 || !schemeTests.includes("Claim::Stale")) {
  repairMissing.push("a unit test for the gone-copy (Stale) answer in src/scheme.rs");
}
record(
  "a stale ksav:// claim is still decided, repaired and unit-tested",
  repairMissing.length === 0,
  repairMissing.length ? repairMissing.join("; ") : "decide, one register_all, a Stale unit test",
);

const gateShellTests = CHECKS.some(
  (c) => c.cwd === "app/src-tauri" && c.command[0] === "cargo" && c.command[1] === "test",
);
record(
  "the gate runs the Rust tests that hold the scheme rule",
  gateShellTests,
  gateShellTests ? "shell-tests in tools/gate.mjs" : "no cargo test check for app/src-tauri in tools/gate.mjs",
);

// ---- 6. launching from a .desktop entry runs the startup guards first ---

const mainLines = mainRs.split("\n");
const mainAt = mainLines.findIndex((line) => /^\s*fn main\(\)/u.test(line));
const mainCode = mainAt >= 0 ? mainLines.slice(mainAt).filter((line) => !line.trimStart().startsWith("//")) : [];
const at = (needle) => mainCode.findIndex((line) => line.includes(needle));
const guards = {
  x11: at("prefer_x11_on_wayland();"),
  schemas: at("ensure_file_dialog_schemas();"),
  run: at("app_lib::run();"),
};
const guardMissing = [];
if (mainAt < 0) guardMissing.push("fn main() (src/main.rs)");
if (guards.x11 < 0 || guards.schemas < 0 || guards.run < 0) {
  guardMissing.push("one of prefer_x11_on_wayland/ensure_file_dialog_schemas/app_lib::run in main (src/main.rs)");
} else if (!(guards.x11 < guards.run && guards.schemas < guards.run)) {
  guardMissing.push("both startup guards before app_lib::run() (src/main.rs)");
}
if (!/fn ensure_file_dialog_schemas\(\)[\s\S]*?schemas::ensure\(\)/u.test(mainRs)) {
  guardMissing.push("schemas::ensure() inside ensure_file_dialog_schemas (src/main.rs)");
}
record(
  "launching from a .desktop entry runs the startup guards before the app",
  guardMissing.length === 0,
  guardMissing.length ? guardMissing.join("; ") : "schemas and X11 preference run before app_lib::run()",
);

// ---- 7. the row names this watcher, and the gate runs it ---

const row28 = uatRule.split("\n").find((line) => line.includes('starts: "Now, ksav will not open"'));
const rowWatched = !!row28 && row28.includes('"ksav/app/test/rules/shortcut.mjs"');
record(
  "UAT.org line 28 names this file as its watcher",
  rowWatched,
  rowWatched
    ? "uat.mjs row 28 names shortcut.mjs"
    : row28
      ? `row 28 does not name shortcut.mjs: ${row28.trim().slice(0, 140)}`
      : "the row for UAT.org line 28 is gone from uat.mjs",
);

const inGate = CHECKS.some((c) => c.cwd === "app" && c.command.includes("test/rules/shortcut.mjs"));
record(
  "this rule is a gate check, not a file nobody runs",
  inGate,
  inGate ? "editor gate group" : "no gate check runs test/rules/shortcut.mjs",
);

// ---- the population was really read ---

const inputs = [confText, hook, lib, schemeRs, mainRs, trouble, release];
record(
  "the shortcut's files were really read",
  inputs.every((text) => text.length > 100),
  inputs.map((text) => text.length).join(", ") + " bytes",
);

const red = judge("shortcut", results, { complete: true });
console.log(
  `\nshortcut: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red — UAT 28's tree half`,
);
process.exit(red ? 1 : 0);
