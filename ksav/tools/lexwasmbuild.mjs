// The one spelling of the in-editor lexer build.
//
//   node tools/lexwasmbuild.mjs
//
// The existing engine build (`tools/wasmbuild.mjs`) drives `wasm-pack`, which
// needs the `wasm-bindgen` CLI and a wasm target. Neither wasm-pack nor
// wasm-bindgen is installed here, and the lexer needs neither: it has a
// three-function C ABI with no imports, so plain `cargo build --target
// wasm32-unknown-unknown` produces the module. The linker is `wasm-ld` from
// the nixpkgs `lld` package (this repository's `flake.nix` says why rustc on
// NixOS has no `rust-lld` of its own); set `KSAV_WASM_LINKER` or put it on
// PATH.
//
// Output: `ksav/lexwasm/pkg/ksav_lex_wasm.wasm` (git-ignored build output), and
// a copy at `ksav/app/src/lexpkg/ksav_lex_wasm.wasm` so the dev server and the
// loader find it.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const KSAV = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MANIFEST = path.join(KSAV, "lexwasm", "Cargo.toml");
const PKG = path.join(KSAV, "lexwasm", "pkg");
const APP_PKG = path.join(KSAV, "app", "src", "lexpkg");
const WASM = "ksav_lex_wasm.wasm";

export const RECIPE = [
  "cargo",
  "build",
  "--release",
  "--target",
  "wasm32-unknown-unknown",
  "--manifest-path",
  MANIFEST,
];

/**
 * Cargo's linker override for the target, when `KSAV_WASM_LINKER` names one.
 *
 * On NixOS `rustc` ships no `rust-lld` of its own (`flake.nix` carries `lld`
 * for exactly this reason), so the build needs `CARGO_TARGET_<TRIPLE>_LINKER`.
 * Naming the variable here keeps the build one command instead of an
 * environment puzzle; a `wasm-ld` already on `PATH` still works with nothing
 * set.
 */
function linkerEnv() {
  const linker = process.env.KSAV_WASM_LINKER;
  if (!linker || process.env.CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_LINKER) return {};
  return { CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_LINKER: linker };
}

/** Where cargo put the artifact, honouring a shared target directory. */
function builtPath() {
  const target = process.env.CARGO_TARGET_DIR
    ? path.resolve(process.env.CARGO_TARGET_DIR)
    : path.join(KSAV, "lexwasm", "target");
  return path.join(target, "wasm32-unknown-unknown", "release", WASM);
}

const main = () => {
  const started = Date.now();
  console.log(`→ ${RECIPE.join(" ")}`);
  const r = spawnSync(RECIPE[0], RECIPE.slice(1), {
    cwd: path.join(KSAV, "lexwasm"),
    stdio: "inherit",
    env: { ...process.env, ...linkerEnv() },
  });
  if (r.error) {
    console.error(`cargo did not run: ${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error(`${RECIPE.join(" ")} failed with ${r.status}`);
    process.exit(r.status ?? 1);
  }
  const from = builtPath();
  mkdirSync(PKG, { recursive: true });
  mkdirSync(APP_PKG, { recursive: true });
  copyFileSync(from, path.join(PKG, WASM));
  copyFileSync(from, path.join(APP_PKG, WASM));
  const size = statSync(path.join(PKG, WASM)).size;
  console.log(
    `✓ ${WASM}: ${(size / 1024).toFixed(1)} KiB in ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
};

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
