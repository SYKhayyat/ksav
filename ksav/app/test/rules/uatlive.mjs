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
// the complaint the way the writer would have met it, and asks the service the
// app asks — the engine's `format` (#442): the Markdown, plain-text and Org
// writers used to be `src/markdown.ts` and `src/org.ts` in the view, and they
// are the engine's now. A row that fails is listed in `expected.mjs` under its
// issue, or it is red. Rows that need the running app (the caret, scrolling,
// menus) belong to a browser runner, not here.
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

import { pathToFileURL } from "node:url";
import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";
import { readFileSync } from "node:fs";
import { engineServer } from "./engine.mjs";
import { formatsFor } from "./formats.mjs";

const FILTER = process.argv[2] ?? "";

/** Two short lines joined by a forced break, in each spelling a writer has. */
const BREAKS = {
  "the Typst backslash": "שורה ראשונה \\\nשורה שנייה\n",
  "the command": "שורה ראשונה#מעבר_שורה()\nשורה שנייה\n",
};

/** What a forced break may become in each format, and nothing else. */
const FORMATS = {
  // Plain text has no markup, so it has no escapes either: a backslash in a .txt
  // is a character the writer did not write, which is UAT 20's whole complaint.
  text: { to: "plaintext", escapes: false, ok: (s) => /^שורה ראשונה *\nשורה שנייה\s*$/u.test(s) },
  // Markdown has a hard break: two spaces or a backslash at the end of the line.
  markdown: { to: "markdown", escapes: true, ok: (s) => /^שורה ראשונה(  | ?\\)\nשורה שנייה\s*$/u.test(s) },
  // Org's is two backslashes; one is a stray character.
  org: { to: "org", escapes: true, ok: (s) => /^שורה ראשונה ?\\\\\nשורה שנייה\s*$/u.test(s) },
};

/**
 * The writer's constructs, one word inside each, written the way a writer writes
 * them. What is asked is not each dialect's spelling — that is `exports.mjs`'s
 * question — but that *no* spelling of a command reaches a file the writer
 * keeps. A writer who exports a heading and finds `#כותרת1` in their text file
 * has lost the difference between the document and the markup it is written in.
 */
const SHAPES = [
  { what: "a title", src: "#שער[אלף]\n", words: ["אלף"] },
  { what: "a heading", src: "#כותרת1[אלף]\n", words: ["אלף"] },
  { what: "bold", src: "מילה #הדגשה[אלף] מילה\n", words: ["אלף", "מילה"] },
  { what: "italic", src: "מילה #נטוי[אלף] מילה\n", words: ["אלף"] },
  { what: "an underline", src: "מילה #קו_תחתון[אלף] מילה\n", words: ["אלף"] },
  { what: "a note", src: "מילה#הערה[אלף] מילה\n", words: ["אלף"] },
  { what: "a list", src: "#רשימה(\nפריט[אלף],\nפריט[בית],\n)\n", words: ["אלף", "בית"] },
  { what: "a quote", src: "#ציטוט[אלף]\n", words: ["אלף"] },
  { what: "centred text", src: "#מרכז[אלף]\n", words: ["אלף"] },
  { what: "an escaped #", src: "מילה \\# אלף\n", words: ["אלף"] },
];

/**
 * A command name, as it would appear if a dialect forgot to write the construct:
 * `#` followed by a letter of either alphabet. `# ` is a Markdown heading, and
 * not confusing the two is the whole reason this is a character class.
 */
const COMMAND_NAME = /#[\u0590-\u05FFa-zA-Z]/u;

async function main() {
  const engine = await engineServer();
  if (!engine) {
    console.log("✗ uatlive: no ksav release binary (cargo build --release in ksav/engine)");
    process.exit(1);
  }
  const formats = await formatsFor(engine);
  const convert = (to, text) =>
    to === "plaintext" ? formats.toPlainText(text) : to === "markdown" ? formats.toMarkdown(text) : formats.toOrg(text);

  const results = [];
  const record = (id, ok, detail) => {
    if (FILTER && !id.includes(FILTER)) return;
    results.push({ id, ok, detail });
    if (ok) console.log(`  ✓ ${id}`);
  };

  // UAT 20: "In the exported txt file, there are extra line breaks for headers
  // and slashes which were used to make line breaks."
  for (const [spelling, src] of Object.entries(BREAKS)) {
    for (const [format, { to, ok }] of Object.entries(FORMATS)) {
      const out = await convert(to, src);
      record(`uatlive · 20 · ${format} · a forced break written as ${spelling} leaves no mark`, ok(out), JSON.stringify(out));
    }
  }

  // UAT 20 over a population: every construct the writer has, in every text
  // format the product offers.
  for (const shape of SHAPES) {
    for (const [format, { to, escapes }] of Object.entries(FORMATS)) {
      const out = await convert(to, shape.src);
      const missing = shape.words.filter((w) => !out.includes(w));
      const leaked = COMMAND_NAME.exec(out)?.[0] ?? "";
      // A backslash is Markdown's and Org's own escape (`\#` renders as `#`); in
      // a text file there is nothing to escape and it is the writer's character
      // doubled (#439).
      const slash = !escapes && out.includes("\\") ? "a backslash" : "";
      record(
        `uatlive · 20 · ${format} · ${shape.what} keeps its words and no command name`,
        missing.length === 0 && !leaked && !slash,
        [missing.length ? `lost ${missing.join(", ")}` : "", leaked ? `prints ${leaked}` : "", slash]
          .filter(Boolean)
          .join("; ") + ` in ${JSON.stringify(out)}`,
      );
    }
  }

  // And over the corpus, which is where a construct nobody thought of lives.
  for (const doc of corpus()) {
    const src = (await formats.fromOrg(readFileSync(doc.org, "utf8"))).body;
    for (const [format, { to }] of Object.entries(FORMATS)) {
      const out = await convert(to, src);
      const leaked = COMMAND_NAME.exec(out)?.[0] ?? "";
      record(
        `uatlive · 20 · ${format} · ${doc.name} is written without a command name`,
        out.trim().length > 0 && !leaked,
        leaked ? `prints ${leaked}` : `the file is empty (${out.length} chars)`,
      );
    }
  }

  process.exit(judge("uatlive", results, { complete: !FILTER }) ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
