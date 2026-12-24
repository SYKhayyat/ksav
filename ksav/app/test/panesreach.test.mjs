// No pane code ships that nothing reaches (#314).
//
// # Why this exists
//
// The pane tree is kept on purpose — the Emacs-like window model is the stated
// want (#138), and FRONTENDS.md says so. Kept, not embalmed: a tree that size
// accumulates code from features that changed shape under it. Two of those
// were still here at #314:
//
//   - `panes.nodeById` — added for zooming a region, while `zoomChain` walks
//     up with `parentOf` and never asked it. Its only callers were itself and
//     its own two assertions.
//   - `panelviews.pickedDestination` — its comment said the shell asked the
//     same question. The shell did not; the only reader was one test.
//
// `modulesurface.test.mjs` cannot see either: both are read by a test, and a
// test seam is a legitimate reader. This asks the narrower question the pane
// system is owed — is it reached by **production** code, or is it one of the
// explicitly documented seams a test needs? A test seam is named here with the
// reason it exists, so a second dead helper cannot hide behind the same alibi.
//
// The walk counts an export as reached when:
//   1. another production module reads it (through its import, not by a word
//      coinciding in some unrelated file), or
//   2. its own module reads it outside its own declaration/body — so a
//      self-recursive function with no caller is not mistaken for a live one,
//   3. or it is a named test seam below.
//
// Types are out of scope, like the sweep in `modulesurface.test.mjs`: an
// interface costs nothing at runtime.

import { check, ok } from "./harness.mjs";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { SRC } from "../tools/paths.mjs";

/** The `pane*.ts` modules the 6.4k-line pane system was measured over in #314. */
const PANE_MODULES = [
  "panes.ts",
  "panestate.ts",
  "paneview.ts",
  "panedrag.ts",
  "panemenu.ts",
  "panehost.ts",
  "panescroll.ts",
  "paneplaces.ts",
  "panelviews.ts",
  "panels.ts",
  "panelrows.ts",
];

/**
 * The exports read by tests alone, on purpose, and what each is for.
 *
 * These are not production code in waiting: each is the handle a test needs to
 * put the module in a state it cannot get to from outside, and each is named
 * here so adding a fourth is a decision rather than a drift.
 */
const TEST_SEAMS = new Map([
  ["panes.ts:_resetIds", "predictable pane ids for assertions"],
  ["paneplaces.ts:panesRemembering", "reads the place table a pane keeps"],
  ["paneplaces.ts:reset", "clears the place table between test cases"],
  ["panels.ts:resetPanels", "clears registered panel hooks between test cases"],
]);

/** Comments out, leaving strings and template literals intact (a template can hold a real call). */
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/\/\/[^\n]*/g, "");

/** Every module's source, comments removed. */
function sources() {
  const files = readdirSync(SRC).filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"));
  return new Map(files.map((f) => [f, stripComments(readFileSync(path.join(SRC, f), "utf8"))]));
}

/** What each module imports from another local module, value imports only. */
function importTable(text) {
  const table = new Map();
  for (const [from, body] of text) {
    for (const m of body.matchAll(/import\s+([^;]+?)\s+from\s+["']\.\/([A-Za-z0-9_-]+)["']/g)) {
      const target = `${m[2]}.ts`;
      if (!text.has(target)) continue;
      const spec = m[1].trim();
      if (spec.startsWith("type ")) continue;
      const list = table.get(target) ?? [];
      const ns = /^\*\s+as\s+(\w+)$/.exec(spec);
      if (ns) {
        list.push({ from, ns: ns[1] });
      } else {
        const brace = /\{([\s\S]*)\}/.exec(spec);
        if (brace) {
          for (const part of brace[1].split(",")) {
            const p = part.trim();
            if (!p || p.startsWith("type ")) continue;
            const mm = /^(\w+)(?:\s+as\s+(\w+))?$/.exec(p);
            if (mm) list.push({ from, orig: mm[1], local: mm[2] ?? mm[1] });
          }
        }
      }
      table.set(target, list);
    }
  }
  return table;
}

/** Another production module that reads `name` from `file`, or null. */
function readByOtherModule(file, name, text, imports) {
  for (const imp of imports.get(file) ?? []) {
    const other = text.get(imp.from);
    if (imp.ns) {
      if (new RegExp(`\\b${imp.ns}\\s*\\.\\s*${name}\\b`).test(other)) return imp.from;
    } else if (imp.orig === name) {
      const body = other.replace(/import[^;]*;/g, "");
      if (new RegExp(`\\b${imp.local}\\b`).test(body)) return imp.from;
    }
  }
  return null;
}

/**
 * The declaration's own lines: from its `export` line to the `}` (or `};`)
 * that closes a top-level body. One-line exports are just their line.
 */
function declarationSpan(src, name) {
  const lines = src.split("\n");
  const at = lines.findIndex((l) =>
    new RegExp(`^export\\s+(?:async\\s+)?(?:function|const|let|var|class)\\s+${name}\\b`).test(l),
  );
  if (at < 0) return null;
  const opens = /^export\s+(?:async\s+)?function\b/.test(lines[at]) || /=>\s*\{/.test(lines[at]) || /=\s*\{/.test(lines[at]);
  if (!opens) return [at, at];
  let end = at;
  while (end < lines.length - 1 && !/^\};?\s*$/.test(lines[end])) end++;
  return [at, end];
}

/** References to `name` in its own module, outside its own declaration/body. */
function readInOwnModule(file, name, text) {
  const src = text.get(file);
  const span = declarationSpan(src, name);
  if (!span) return 0;
  const lines = src.split("\n");
  const outside = [...lines.slice(0, span[0]), ...lines.slice(span[1] + 1)].join("\n");
  return [...outside.matchAll(new RegExp(`\\b${name}\\b`, "g"))].length;
}

export async function run() {
  const text = sources();
  const imports = importTable(text);
  const exported = [];
  for (const file of PANE_MODULES) {
    const src = text.get(file);
    for (const m of src.matchAll(
      /^export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm,
    )) {
      exported.push({ file, name: m[1] });
    }
  }
  ok(
    "the sweep found the pane system's exported values",
    exported.length > 120,
    `${exported.length} exports`,
  );

  const keyOf = (e) => `${e.file}:${e.name}`;
  const dead = exported.filter((e) => {
    if (TEST_SEAMS.has(keyOf(e))) return false;
    if (readByOtherModule(e.file, e.name, text, imports)) return false;
    if (readInOwnModule(e.file, e.name, text) > 0) return false;
    return true;
  });
  check(
    "no pane export is read by nothing production reaches",
    dead.map(keyOf),
    [],
  );

  const staleSeams = [...TEST_SEAMS.keys()].filter((key) => !exported.some((e) => keyOf(e) === key));
  check("every named test seam is still an export", staleSeams, []);
}
