// The UAT complaints, asked again of the code as it is today (#369).
//
//   node test/rules/uatlive.mjs              all of it
//   node test/rules/uatlive.mjs <filter>     the results whose id contains it
//
// # Why
//
// `UAT.org` holds what a writer hit in their first hours. In November nearly
// every line got an issue, and nearly every issue was closed as fixed. The
// fixes were fenced, but each fence spelled the problem the way the fixer
// spelled it, not the way the writer did. UAT 20 is the plain case. #129
// fenced `#מעבר_שורה`, the command, but the writer had broken their lines with
// Typst's own `\`, and that backslash still comes out in the text file.
// `uat.mjs` checks that every complaint has an owner. This file checks that
// the complaint is gone.
//
// # What it does
//
// One row per complaint that can be asked without a browser. Each row writes
// the complaint the way the writer would have met it, and asks the module the
// app calls. A row that fails is listed in `expected.mjs` under its issue, or
// it is red. Rows that need the running app (the caret, scrolling, menus)
// belong to a browser runner, not here.
//
// # mutants: the check goes red when —
//
// Verified 2026-12-14 against `src/` as it is:
//
//   1. the product as it is: three rows red, all under #388, so `judge` is
//      green. Those are the `\` rows for text and Org, and the command in
//      Markdown, which comes out as a bare newline (a soft break). The three
//      that pass are the backslash in Markdown and the command in text and Org.
//   2. the #388 entries dropped from `expected.mjs`: `judge` reports all three
//      as a new break.
//   3. the command spelling changed to leave its marker in plain text (the
//      `PLAIN_BREAKS` linebreak → `"\\\n"`): the command row for text goes red
//      and is unlisted, so `judge` is red.

import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { judge } from "./expected.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "../..");
const FILTER = process.argv[2] ?? "";

async function load(entry, name) {
  const out = path.join(APP, ".tmp-test", `uatlive-${name}.mjs`);
  await build({ entryPoints: [path.join(APP, entry)], outfile: out, bundle: true, format: "esm", platform: "node", logLevel: "error" });
  return import(pathToFileURL(out).href);
}

/** Two short lines joined by a forced break, in each spelling a writer has. */
const BREAKS = {
  "the Typst backslash": "שורה ראשונה \\\nשורה שנייה\n",
  "the command": "שורה ראשונה#מעבר_שורה()\nשורה שנייה\n",
};

/** What a forced break may become in each format, and nothing else. */
const FORMATS = {
  text: { fn: "toPlainText", ok: (s) => /^שורה ראשונה *\nשורה שנייה\s*$/u.test(s) },
  // Markdown has a hard break: two spaces or a backslash at the end of the line.
  markdown: { fn: "toMarkdown", ok: (s) => /^שורה ראשונה(  | ?\\)\nשורה שנייה\s*$/u.test(s) },
  // Org's is two backslashes; one is a stray character.
  org: { fn: "toOrg", ok: (s) => /^שורה ראשונה ?\\\\\nשורה שנייה\s*$/u.test(s) },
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

  // UAT 20: "In the exported txt file, there are extra line breaks for headers
  // and slashes which were used to make line breaks."
  for (const [spelling, src] of Object.entries(BREAKS)) {
    for (const [format, { fn, ok }] of Object.entries(FORMATS)) {
      const out = fns[fn](src);
      record(`uatlive · 20 · ${format} · a forced break written as ${spelling} leaves no mark`, ok(out), JSON.stringify(out));
    }
  }

  process.exit(judge("uatlive", results, { complete: !FILTER }) ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
