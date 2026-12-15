// The text exports, over the corpus (TEST-STAGES 6 F).
//
//   node test/rules/exports.mjs              all of it
//   node test/rules/exports.mjs <filter>     the results whose id contains it
//
// # Why
//
// `uatlive.mjs` asks UAT 20 of two lines: a forced break leaves no mark in the
// text, Markdown and Org exports. Two lines are the complaint, not the rule.
// The rule is that an export carries what the writer wrote and nothing of how
// ksav spells it, for every document. This file asks that of every corpus
// document, in every text format the app writes.
//
// # What it does
//
// Each corpus document is imported the way the app imports it, and the body
// is exported as text, Markdown and Org. Three rules, each one result per
// document and format:
//
//   - **no command is left:** no `#name[`, `#name(` or `#name` that the source
//     spells as a command, and (text only) no line ending in a backslash;
//   - **no word is lost:** every word of running text in the source (command
//     names and their parenthesized arguments taken out) is a word of the
//     export;
//   - **every note arrives:** Markdown and Org carry one note definition per
//     `#הערה[` in the source.
//
// A result that fails is listed in `expected.mjs` under its issue, or it is
// red.
//
// # mutants: the check goes red when —
//
// Verified 2026-12-14, each on a copy of the exporter (`src/markdown.ts`), the
// whole corpus, against the unmutated run (124 passed, 4 expected):
//
//   1. plain text drops a note's text (`note: () => ""`): "no word is lost"
//      red for text, in every document with a note;
//   2. Markdown writes one definition fewer: "every note arrives" and "no
//      word is lost" red for markdown, in every document with a note;
//   3. plain text keeps a heading's command (`#כותרתN[…]`): "no command is
//      left" red for text, in every document with a heading;
//   4. plain text spells a forced break as a backslash: **survives here**.
//      Org's `\\` imports as text (#392), so no corpus document carries the
//      break command. `uatlive.mjs` row 20 goes red for it (mutant 2 there).
//
// 1–3 are in `test/mutants.mjs` (`node test/mutants.mjs exports`), so the
// claim is run, not remembered.

import { build } from "esbuild";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { corpus } from "./corpus.mjs";
import { judge } from "./expected.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "../..");
const FILTER = process.argv[2] ?? "";

export async function load(entry, name) {
  const out = path.join(APP, ".tmp-test", `exports-${name}.mjs`);
  await build({ entryPoints: [path.join(APP, entry)], outfile: out, bundle: true, format: "esm", platform: "node", logLevel: "error" });
  return import(pathToFileURL(out).href);
}

/** A word: a run of letters (with the geresh and gershayim inside a word). */
export const WORD = /[\p{L}][\p{L}\p{M}'"״׳]*[\p{L}\p{M}]|[\p{L}]/gu;
export const words = (s) => (s.normalize("NFC").match(WORD) ?? []).map((w) => w.replace(/['"״׳]/g, ""));

/** The command names the source uses: `#` and a name, before `[`, `(` or a space. */
export const commandNames = (src) => new Set([...src.matchAll(/#([\p{L}_][\p{L}\p{N}_]*)/gu)].map((m) => m[1]));

/**
 * The words the writer wrote: the source with each command's parenthesized
 * arguments and its name taken out. An argument is a setting (`אזור: "ב"`),
 * not text, so an export may drop it.
 */
export function writersWords(src) {
  let s = src;
  // Arguments, innermost first, so `#x(a: (1, 2))` goes whole.
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(/(#[\p{L}_][\p{L}\p{N}_]*)\([^()]*\)/gu, "$1");
  }
  // A named argument that opens a call too deep to go whole (`#טבלה(עמודות: 4,
  // תא[… (max 3200) …], …)`): its name and plain value go, the cells stay.
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(/(#[\p{L}_][\p{L}\p{N}_]*\(\s*)[\p{L}_][\p{L}\p{N}_-]*:\s*[^,()[\]]*,?/gu, "$1");
  }
  // A name goes with nothing in its place: `ש#הדגשה[אכילתו]` is the one word
  // `שאכילתו`. A call inside a command's brackets has no `#` (`פריט[…]` in a
  // list), so a name directly before `[` that no letter precedes goes too.
  s = s.replace(/#[\p{L}_][\p{L}\p{N}_]*/gu, "").replace(/(?<![\p{L}\p{M}])[\p{L}_][\p{L}\p{N}_]*(?=\[)/gu, "");
  return words(s);
}

/**
 * Whether the export has the word: as a word of its own, or inside the
 * export's letters run together, where a source that glues two words
 * (`ISO]Thumbnail`) or a command's name between them put it.
 */
export const hasWord = (have, run) => (w) => have.has(w) || run.includes(w);

const FORMATS = {
  text: { fn: "toPlainText", notes: null },
  markdown: { fn: "toMarkdown", notes: (s) => (s.match(/^\[\^[^\]]+\]:/gmu) ?? []).length },
  org: { fn: "toOrg", notes: (s) => (s.match(/^\[fn:[^\]]+\]/gmu) ?? []).length },
};

async function main() {
  const md = await load("src/markdown.ts", "markdown");
  const org = await load("src/org.ts", "org");
  const fns = { toPlainText: md.toPlainText, toMarkdown: md.toMarkdown, toOrg: org.toOrg };

  const results = [];
  const record = (id, ok, detail) => {
    if (FILTER && !id.includes(FILTER)) return;
    results.push({ id, ok, detail });
    if (ok) console.log(`  ✓ ${id}`);
  };

  for (const doc of corpus()) {
    const src = org.fromOrg(readFileSync(doc.org, "utf8")).body;
    const names = commandNames(src);
    const wanted = writersWords(src);
    const notes = (src.match(/#הערה\[/gu) ?? []).length;
    for (const [format, { fn, notes: countNotes }] of Object.entries(FORMATS)) {
      const id = `exports · ${doc.name} · ${format}`;
      let out;
      try {
        out = fns[fn](src);
      } catch (e) {
        record(`${id} · exports`, false, String(e).slice(0, 200));
        continue;
      }
      const left = [...out.matchAll(/#([\p{L}_][\p{L}\p{N}_]*)/gu)].map((m) => m[1]).filter((n) => names.has(n));
      const slashes = format === "text" ? (out.match(/\\\s*$/gmu) ?? []).length : 0;
      record(
        `${id} · no command is left`,
        left.length === 0 && slashes === 0,
        `${left.length} command(s): ${[...new Set(left)].slice(0, 5).join(", ")}` + (slashes ? `; ${slashes} line(s) end in a backslash` : ""),
      );
      const have = new Set(words(out));
      const run = words(out).join("");
      const lost = [...new Set(wanted.filter((w) => !hasWord(have, run)(w)))];
      record(`${id} · no word is lost`, lost.length === 0, `${lost.length} of ${new Set(wanted).size} words lost: ${lost.slice(0, 8).join(" ")}`);
      if (countNotes) {
        const got = countNotes(out);
        record(`${id} · every note arrives`, got === notes, `${got} note definitions for ${notes} notes`);
      }
    }
  }

  process.exit(judge("exports", results, { complete: !FILTER }) ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
