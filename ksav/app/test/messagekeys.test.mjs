// Every message key the app *builds at runtime* must be a word in both
// dictionaries (stage 4 E: messages are words, UAT 17).
//
// `i18nkeys.test.mjs` checks the literal at each `t("…")` call. Many messages
// do not have one: the key travels as data and the call is `t(why)`,
// `t(answer.reason)`, `reason(r.refused)` → `tf(r.key)`, `t(bad)`. A wrong key
// there does not throw: `t()` hands the key itself back (i18n.ts), so the
// writer reads `why.notIn.list` or `illegalInHeading` in the status line and
// every gate stays green.
//
// This fence goes to where those keys are written: the `why:` / `reason:` /
// `refused:` values the model's refusals carry, the `{ key: … }` refusals
// panes and views return, and the functions whose whole answer is a key
// (`stateKey`, `styleNameError`, the shell menu's refusals). Each must be in
// *both* dictionaries, since the interface is either language. A value ending
// in `.` is the constant half of `"whyNotPlaced." + dest`: some key in each
// dictionary must start with it.
//
// `ribbonlayout.ts` is left out on purpose: its `reason` is a code the caller
// maps by hand (`rcImportNotJson` / `rcImportNotRibbon`).
//
// # mutants: `structure.ts` `why: "why.notIn.list"` → `"why.notIn.lst"`
// (red here; i18nkeys never sees it); `git.ts` `return "git.st.conflicted"` →
// `return "git.st.conflictd"` (red here).

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { ok } from "./harness.mjs";
import { dirOf } from "../tools/paths.mjs";

const SRC = path.join(dirOf(import.meta.url), "..", "src");

function dictKeys(file) {
  const src = readFileSync(path.join(SRC, file), "utf8");
  const keys = new Set();
  for (const m of src.matchAll(/^ {2}([a-zA-Z0-9_.\-]+):/gm)) keys.add(m[1]);
  for (const m of src.matchAll(/^ {2}"([^"]+)":/gm)) keys.add(m[1]);
  return keys;
}

const SKIP = new Set(["ribbonlayout.ts"]);

/** The places a key is written as data, each with what it is. */
const SOURCES = [
  // A refusal's reason, carried as a property: `{ why: "…" }`, `{ reason: "…" }`.
  { what: "a refusal's reason", re: /\b(?:why|reason|refused)\s*:\s*"([^"]+)"/g },
  // `{ key: "view.…" }`: a pane or view refusal, read with `tf(r.key, …)`.
  { what: "a view refusal", re: /\{\s*key:\s*"((?:view|why)\.[^"]+)"/g },
  // Functions whose whole answer is a key.
  { what: "a returned key", re: /\breturn\s+"((?:why|git\.st|view)\.[^"]+|styleName[A-Za-z]+)"/g },
];

export async function run() {
  const he = dictKeys("i18n-he.ts");
  const en = dictKeys("i18n-en.ts");
  ok("the dictionaries are non-empty", he.size > 500 && en.size > 500);

  const has = (dict, key) => (key.endsWith(".") ? [...dict].some((k) => k.startsWith(key)) : dict.has(key));
  const stripComments = (s) =>
    s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/\/\/.*$/gm, "");

  const found = [];
  for (const f of readdirSync(SRC)) {
    if (!f.endsWith(".ts") || f.startsWith("i18n") || SKIP.has(f)) continue;
    const lines = stripComments(readFileSync(path.join(SRC, f), "utf8")).split("\n");
    lines.forEach((line, i) => {
      for (const { what, re } of SOURCES) {
        for (const m of line.matchAll(re)) found.push({ at: `${f}:${i + 1}`, what, key: m[1] });
      }
    });
  }
  // A floor, so a refactor that moves every key out of reach of these
  // patterns turns this red instead of passing on nothing.
  ok(`the sweep finds the runtime keys (${found.length} found)`, found.length >= 60);

  const misses = [];
  for (const { at, what, key } of found) {
    const gone = [!has(he, key) && "Hebrew", !has(en, key) && "English"].filter(Boolean);
    if (gone.length) misses.push(`${at}: ${what} "${key}" — not in the ${gone.join(" or ")} dictionary`);
  }
  ok(`every key the app builds at runtime is a word in both languages (${misses.length} misses)`, misses.length === 0);
  for (const miss of misses.slice(0, 30)) ok(`  ${miss}`, false);
}
