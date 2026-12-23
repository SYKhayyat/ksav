// Stage `editors/emacs` as an installable Emacs package.
//
// # The finding
//
// The package worked and could not be installed. Every route into it began
// "clone the monorepo": the README said `(add-to-list 'load-path
// "/path/to/ksav/editors/emacs")`, there was no archive entry, no recipe, no
// tarball, and no `-pkg.el` — so `package-install-file`, the one command an
// Emacs user reaches for, had nothing to be given. A package that is only
// installable by people who already have the source tree is a package for
// people who were never going to need it.
//
// This produces the tarball. `release.yml` attaches it, so
// `M-x package-install-file` on the download is a complete install, and
// `emit-release-assets.mjs` is the other half — the engine binary that install
// then needs.
//
//   node tools/emacs-package.mjs <dir>   # stage <dir>/ksav-<version>/
//
// What is in it, and what is not, is `PACKAGE_FILES` below.
//
// # The version
//
// Read out of `ksav.el`'s own `;; Version:` header rather than declared here.
// package.el reads that header for a `package-vc-install' and reads `-pkg.el'
// for a tarball, and the two disagreeing is a package that reports one version
// installed and another in its own source. One of them has to be derived from
// the other, and the header is the one Emacs already treats as authoritative.

import { readFileSync, readdirSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./generated.mjs";
import { EMACS } from "./paths.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// The location comes from `paths.mjs`, which is where a repository path is
// worked out (#115). Re-exported because this module has always published it
// under this name and its callers ask for it here.
export { EMACS };

/**
 * What ships: every elisp file in the package directory, and the README.
 *
 * Swept, not listed. It was a list of three, written when there were three,
 * and the package then grew from one file to six — the exact shape
 * `HANDOFF.md` calls out as the thing that goes stale, and the exact failure
 * this whole tool exists because of. A file left out of the tarball passes the
 * byte-compile, passes the whole ERT suite and passes every check in
 * `emacs.test.mjs`, because all of those run the package out of the checkout
 * with `-L .`; it fails on the first machine that installs it, with a
 * `void-function` for code that is plainly right there in the repository.
 *
 * Two exclusions, and both are files about the package rather than in it.
 *
 * `ksav-tests.el` is a real suite and it is the *package's* suite, run by CI
 * against a real engine, but it requires `ert` and exists to be run from the
 * checkout; shipping it adds a file nobody loads and a byte-compile of code
 * about the package rather than of the package. MELPA's own convention is the
 * same.
 *
 * `gate-options.el` is the byte-compile settings the gate loads before it
 * compiles the package — warnings as errors, and `.elc' files into a temp
 * directory instead of beside the sources. It is a build recipe, and a recipe
 * shipped to readers is a file that can only ever be wrong.
 *
 * Exported rather than kept here: this list had a second copy in
 * `app/test/emacs.test.mjs`, which swept the directory with its own denylist and
 * so would have read a byte-compile recipe as package source. One list, asked
 * twice — the same reason `GATE_VERBS` is exported.
 *
 * Ordered dependencies-first — the generated tables, then the files that use
 * them, then the front door — which is what `-pkg.el` and a reader both want.
 * Nothing depends on it: every file `require`s what it uses.
 */
export const NOT_SHIPPED = ["ksav-tests.el", "gate-options.el"];
const LOAD_ORDER = ["ksav-services.el", "ksav-release.el", "ksav-engine.el", "ksav-doc.el"];

export const PACKAGE_FILES = [
  ...readdirSync(EMACS)
    .filter((f) => f.endsWith(".el") && !NOT_SHIPPED.includes(f))
    .sort((a, b) => {
      // The front door last, the generated tables first, the rest alphabetical.
      const rank = (f) => (f === "ksav.el" ? 2 : LOAD_ORDER.includes(f) ? 0 : 1);
      return rank(a) - rank(b) || LOAD_ORDER.indexOf(a) - LOAD_ORDER.indexOf(b) || a.localeCompare(b);
    }),
  "README.md",
];

/** One header field of an elisp file, as `lisp-mnt` would read it. */
export function header(file, field) {
  const text = readFileSync(join(EMACS, file), "utf8");
  const hit = new RegExp(`^;;\\s*${field}:\\s*(.+)$`, "mu").exec(text);
  return hit ? hit[1].trim() : null;
}

/** The version this package declares, from `ksav.el`. */
export const packageVersion = () => header("ksav.el", "Version");

/** The Emacs it declares it needs, from `Package-Requires`. */
export function requiredEmacs() {
  const raw = header("ksav.el", "Package-Requires") ?? "";
  const hit = /\(emacs\s+"([^"]+)"\)/u.exec(raw);
  return hit ? hit[1] : null;
}

/**
 * Every `ksav-*` feature the shipped files require of each other.
 *
 * Swept rather than listed, because the list above is the thing that goes
 * stale: a new generated file gets required from `ksav.el` and not added here,
 * and the tarball then installs a package that fails to load on the one machine
 * that matters — somebody else's. `app/test/emacs.test.mjs` compares the two.
 */
export function requiredFeatures() {
  const found = new Set();
  for (const file of PACKAGE_FILES.filter((f) => f.endsWith(".el"))) {
    const text = readFileSync(join(EMACS, file), "utf8");
    for (const m of text.matchAll(/^\(require '(ksav[\w-]*)\)/gmu)) found.add(m[1]);
  }
  return [...found];
}

/** The `-pkg.el` a multi-file tarball needs, which package.el reads for its metadata. */
export function pkgEl() {
  // `lexical-binding' as well as `no-byte-compile', which looks redundant and is
  // not: package.el byte-compiles the installed directory, reaches this file
  // anyway, and warns that it has no directive — a warning on the last line of
  // somebody's first install of Ksav, about a file they did not write and will
  // never open.
  return `;;; ksav-pkg.el --- Generated package metadata  -*- no-byte-compile: t; lexical-binding: t -*-

;; Written by ksav/app/tools/emacs-package.mjs when the tarball is built, from
;; the headers of ksav.el.  Not in the repository: a second declaration of the
;; version is a second thing to remember to change.

(define-package "ksav" "${packageVersion()}"
  "Write a sefer in Emacs, typeset by Ksav"
  '((emacs "${requiredEmacs()}"))
  :url "https://github.com/SYKhayyat/ksav"
  :keywords '("languages" "wp" "hebrew"))
`;
}

/** Stage the package under DIR, and return the directory that was made. */
export function stage(dir) {
  const name = `ksav-${packageVersion()}`;
  const out = join(dir, name);
  mkdirSync(out, { recursive: true });
  for (const file of PACKAGE_FILES) copyFileSync(join(EMACS, file), join(out, file));
  writeFileSync(join(out, "ksav-pkg.el"), pkgEl());
  return out;
}

if (isMain(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: node tools/emacs-package.mjs <dir>");
    process.exit(2);
  }
  const made = stage(dir);
  // The directory name, so the workflow can `tar -cf ksav-<version>.tar` on it
  // without spelling the version out a second time in YAML.
  console.log(made);
}
