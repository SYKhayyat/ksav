// UAT 28 — the installed shortcut, watched where the tree can answer (#481).
//
//   node test/rules/shortcut.mjs
//
// # The complaint
//
// `UAT.org` line 28: "Now, ksav will not open, even when I click the keyboard
// shortcut." #195 found the reproducible shape on Windows: the Start-menu
// shortcut and the `ksav://` registration both pointed into a build tree whose
// `app.exe` had been deleted. `docs/troubleshooting.md` has the ten-second
// manual check — Properties → Target — and the remedy: install the current
// release again, because a shortcut is the one thing Ksav cannot repair.
//
// # What is watched, and what stays manual
//
// Nothing here installs Ksav and clicks a shortcut: a test machine has no
// installed build and no launcher to click. That half is named in the report.
// What the tree can answer is checked here:
//
//   1. the remedy is still written down, and the log line the page quotes for a
//      stale shortcut is the one the shell writes, under the identifier the
//      configuration declares;
//   2. the desktop shell reads its own launcher at startup and reports one
//      whose target is gone — `src-tauri/src/shortcut.rs`, wired in `lib.rs`,
//      with the Rust tests the gate's `shell-tests` check runs: a `.desktop`
//      entry and a `.lnk` whose binary is there are `Works`, and the same
//      launcher pointing at a deleted binary is `Stale`;
//   3. the other half of the same family — a `ksav://` claim that names a
//      deleted executable — is still decided, repaired and unit-tested;
//   4. the installer that rewrites shortcuts is configured and built, and the
//      uninstaller removes the runtime-written `ksav://` key and marker under
//      the configured identifier and scheme;
//   5. launching from a `.desktop` entry still runs the startup guards that do
//      not need a shell wrapper (the file-dialog schemas, the X11 preference)
//      before `app_lib::run()`;
//   6. `uat.mjs` row 28 names this file as its watcher, and the gate runs it.
//
// Each check states which file it read, so a red says where to look.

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
const shortcutRs = read(`${TAURI}/src/shortcut.rs`);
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

// ---- 2. the page and the shell say the same thing about a stale launcher ---

const SCHEME_LOG = "which is gone — taking it back";
const SHORTCUT_LOG = "which is gone — clicking it will not open Ksav";
const logMissing = [];
if (!lib.includes(`was registered to {}, ${SCHEME_LOG}`)) {
  logMissing.push("the shell's stale-scheme log line (src/lib.rs)");
}
if (!trouble.includes("ksav:// was registered to") || !trouble.includes(SCHEME_LOG)) {
  logMissing.push("the quoted stale-scheme log line (docs/troubleshooting.md)");
}
if (!trouble.includes(`%LOCALAPPDATA%\\${identifier}\\logs\\Ksav.log`)) {
  logMissing.push(`the log path for the configured identifier ${identifier} (docs/troubleshooting.md)`);
}
if (!shortcutRs.includes(`points at {}, ${SHORTCUT_LOG}`)) {
  logMissing.push("the shell's stale-shortcut warning (src/shortcut.rs)");
}
if (!trouble.includes("the Ksav shortcut … points at …") || !trouble.includes(SHORTCUT_LOG)) {
  logMissing.push("the quoted stale-shortcut log line (docs/troubleshooting.md)");
}
if (!trouble.includes("Install the current release again to rewrite the shortcut.")) {
  logMissing.push("the shortcut remedy named in the quoted log line (docs/troubleshooting.md)");
}
record(
  "the log lines the page quotes are the ones the shell writes",
  logMissing.length === 0,
  logMissing.length ? logMissing.join("; ") : "shell log lines and troubleshooting page agree",
);

// ---- 3. the shell reads its own launcher and reports a target that is gone ---

const libCode = codeOf(lib);
const shortcutCode = codeOf(shortcutRs);
const shortcutTestAt = shortcutRs.indexOf("#[cfg(test)]");
const shortcutTests = shortcutTestAt >= 0 ? shortcutRs.slice(shortcutTestAt) : "";
const launcherMissing = [];
if (!/^mod shortcut;$/mu.test(lib)) launcherMissing.push("mod shortcut; (src/lib.rs)");
if (!libCode.includes("crate::shortcut::system_stale_shortcuts()")) {
  launcherMissing.push("the startup call crate::shortcut::system_stale_shortcuts() (src/lib.rs)");
}
if (!shortcutCode.includes("pub fn stale_shortcuts_in(")) {
  launcherMissing.push("pub fn stale_shortcuts_in (src/shortcut.rs)");
}
if (!shortcutCode.includes("pub fn desktop_entry_exec(")) {
  launcherMissing.push("pub fn desktop_entry_exec (src/shortcut.rs)");
}
if (!shortcutCode.includes("pub fn lnk_target(")) {
  launcherMissing.push("pub fn lnk_target (src/shortcut.rs)");
}
if (!shortcutCode.includes("pub fn stale_warning(")) {
  launcherMissing.push("pub fn stale_warning (src/shortcut.rs)");
}
if (!shortcutCode.includes("Launch::Stale")) {
  launcherMissing.push("Launch::Stale (src/shortcut.rs)");
}
for (const test of [
  "a_desktop_entry_whose_target_is_gone_is_reported_stale",
  "a_lnk_pointing_at_a_deleted_build_tree_is_reported_stale",
]) {
  if (!shortcutTests.includes(test)) launcherMissing.push(`the test ${test} (src/shortcut.rs)`);
}
record(
  "the shell reads its own launcher at startup and reports a target that is gone",
  launcherMissing.length === 0,
  launcherMissing.length
    ? launcherMissing.join("; ")
    : "shortcut.rs, wired in lib.rs, with .desktop and .lnk tests",
);

const gateShellTests = CHECKS.some(
  (c) => c.cwd === "app/src-tauri" && c.command[0] === "cargo" && c.command[1] === "test",
);
record(
  "the gate runs the shell's Rust tests, which hold the launcher rule",
  gateShellTests,
  gateShellTests
    ? "shell-tests in tools/gate.mjs"
    : "no cargo test check for app/src-tauri in tools/gate.mjs",
);

// ---- 4. a stale ksav:// claim is still decided, repaired and tested ---

const registerCalls = (libCode.match(/\.register_all\(\)/gu) ?? []).length;
const schemeTestAt = schemeRs.indexOf("#[cfg(test)]");
const schemeTests = schemeTestAt >= 0 ? schemeRs.slice(schemeTestAt) : "";
const repairMissing = [];
if (!libCode.includes("crate::scheme::decide(")) repairMissing.push("scheme::decide( in src/lib.rs");
if (registerCalls !== 1) {
  repairMissing.push(`register_all is called ${registerCalls} times in src/lib.rs, wanted 1`);
}
if (!libCode.includes("Claim::Stale")) repairMissing.push("the Claim::Stale arm in src/lib.rs");
if (schemeTestAt < 0 || !schemeTests.includes("Claim::Stale")) {
  repairMissing.push("a unit test for the gone-copy (Stale) answer in src/scheme.rs");
}
record(
  "a stale ksav:// claim is still decided, repaired and unit-tested",
  repairMissing.length === 0,
  repairMissing.length ? repairMissing.join("; ") : "decide, one register_all, a Stale unit test",
);

// ---- 5. the installer and uninstaller that own the shortcuts ---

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
const rowWatched = !!row28 && row28.includes("ksav/app/test/rules/shortcut.mjs");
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

const inputs = [confText, hook, lib, schemeRs, shortcutRs, mainRs, trouble, release];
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
