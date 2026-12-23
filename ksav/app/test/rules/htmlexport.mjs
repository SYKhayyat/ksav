// The HTML export, over the corpus (TEST-STAGES 6 F and 6 G).
//
//   node test/rules/htmlexport.mjs              all of it
//   node test/rules/htmlexport.mjs <filter>     the results whose id contains it
//
// # Why
//
// `exports.mjs` asks of the text, Markdown and Org exports that they carry
// what the writer wrote and nothing of how ksav spells it. The HTML export,
// and the Word export built from it, come from the engine (`compile_html`,
// `engine/src/wire.rs`), which the node side could not reach (#395). The
// release binary's `POST /compile` with `format: "html"` is that same call,
// so this file asks it there.
//
// # What it does
//
// Each corpus document is imported the way the app imports it and sent with
// the direction the import chose. One result per document and rule:
//
//   - **it builds:** the engine answers with HTML;
//   - **no command is left:** no `#name` the source spells as a command is in
//     the page's text;
//   - **no bracket is left:** the page's text has as many `[` and `]` as the
//     writer wrote as words (`\[`, `\]` in the imported source), no more;
//   - **no word is lost:** every word of running text in the source is in the
//     page's text (the same reading of "word" as `exports.mjs`);
//   - **every note arrives:** one endnote per `#הערה[` in the source;
//   - **it opens in its direction:** `<html dir>` is the document's direction
//     (6 G);
//   - **it says its language:** `<html lang>` is Hebrew for a right-to-left
//     document and English for a left-to-right one.
//
// The Word export is this HTML handed to Word, so its words are these words.
// A failure is listed in `expected.mjs` under its issue, or it is red. With
// no release binary the run says so and is red: the gate builds one.
//
// # mutants: verified 2026-12-14 — 76 checks, 69 pass, 7 expected
//
//   - `wire.rs`: `with_document_direction` stamps every page rtl
//     (`htmlexport-opens-rtl`): photography2's "it opens ltr" goes red.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { corpus } from "./corpus.mjs";
import { engineServer } from "./engine.mjs";
import { judge } from "./expected.mjs";
import { commandNames, hasWord, words, writersWords } from "./exports.mjs";
import { formatsFor } from "./formats.mjs";

const FILTER = process.argv[2] ?? "";

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** The page's text: no style, no script, no tag, entities read. */
export function pageText(html) {
  return html
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/giu, " ")
    .replace(/<[^>]*>/gu, " ")
    .replace(/&#x([0-9a-f]+);/giu, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/gu, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&(\w+);/gu, (m, n) => ENTITIES[n] ?? m);
}

/** The endnotes: items of the `doc-endnotes` section. */
export function endnotes(html) {
  const at = html.indexOf('role="doc-endnotes"');
  if (at < 0) return 0;
  const end = html.indexOf("</section>", at);
  const section = html.slice(at, end < 0 ? undefined : end);
  // The items of the endnote list itself. A note whose prose holds a list has
  // `<li>`s of its own nested inside one — counting every `<li>` read note 2 of
  // synth-multiline-note as three notes once a note could hold a list (#364).
  const start = section.indexOf("<ol");
  if (start < 0) return 0;
  let depth = 0;
  let count = 0;
  for (const m of section.slice(start).matchAll(/<(\/?)(ol|ul|li)\b[^>]*>/gu)) {
    const closing = m[1] === "/";
    if (m[2] === "li") {
      if (!closing && depth === 1) count++;
    } else if (closing) depth--;
    else depth++;
  }
  return count;
}

async function main() {
  const results = [];
  const record = (id, ok, detail) => {
    if (FILTER && !id.includes(FILTER)) return;
    results.push({ id, ok, detail });
    console.log(`  ${ok ? "✓" : "✗"} ${id}${ok || !detail ? "" : `  — ${detail}`}`);
  };

  const engine = await engineServer();
  if (!engine) {
    console.log("✗ htmlexport: no ksav release binary (cargo build --release in ksav/engine)");
    process.exit(1);
  }
  const formats = await formatsFor(engine);
  try {
    for (const doc of corpus()) {
      const id = `htmlexport · ${doc.name}`;
      if (FILTER && !id.includes(FILTER)) continue;
      const { body: src, dir } = await formats.fromOrg(readFileSync(doc.org, "utf8"));
      let html = null;
      let why = "";
      try {
        const r = await fetch(`${engine.url}/compile`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ body: src, dir, format: "html" }),
          signal: AbortSignal.timeout(120_000),
        });
        const j = await r.json();
        if (j.ok && j.html) html = j.html;
        else why = j.diagnostics?.[0]?.message ?? `HTTP ${r.status}`;
      } catch (e) {
        why = String(e?.message ?? e).slice(0, 200);
      }
      record(`${id} · it builds`, html !== null, why);
      if (html === null) continue;

      const text = pageText(html);
      const names = commandNames(src);
      const left = [...text.matchAll(/#([\p{L}_][\p{L}\p{N}_]*)/gu)].map((m) => m[1]).filter((n) => names.has(n));
      record(`${id} · no command is left`, left.length === 0, `${left.length} command(s): ${[...new Set(left)].slice(0, 5).join(", ")}`);

      // A bracket the writer meant is escaped in the source; any other bracket
      // is ksav's own markup.
      const brackets = (t, re) => (t.match(re) ?? []).length;
      const meant = [brackets(src, /\\\[/gu), brackets(src, /\\\]/gu)];
      const shown = [brackets(text, /\[/gu), brackets(text, /\]/gu)];
      record(
        `${id} · no bracket is left`,
        shown[0] === meant[0] && shown[1] === meant[1],
        `the page has ${shown[0]} [ and ${shown[1]} ], the writer wrote ${meant[0]} and ${meant[1]}`,
      );

      const wanted = writersWords(src);
      const got = words(text);
      const have = new Set(got);
      const run = got.join("");
      const lost = [...new Set(wanted.filter((w) => !hasWord(have, run)(w)))];
      record(`${id} · no word is lost`, lost.length === 0, `${lost.length} of ${new Set(wanted).size} words lost: ${lost.slice(0, 8).join(" ")}`);

      const notes = (src.match(/#הערה\[/gu) ?? []).length;
      const arrived = endnotes(html);
      record(`${id} · every note arrives`, arrived === notes, `${arrived} endnotes for ${notes} notes`);

      const opens = html.match(/<html\b[^>]*\bdir="(\w+)"/u)?.[1] ?? "none";
      record(`${id} · it opens ${dir}`, opens === dir, `<html dir="${opens}">`);
      const says = html.match(/<html\b[^>]*\blang="([\w-]+)"/u)?.[1] ?? "none";
      record(`${id} · it says its language`, says === (dir === "rtl" ? "he" : "en"), `<html lang="${says}">`);
    }
  } finally {
    engine.stop();
  }
  process.exit(judge("htmlexport", results, { complete: !FILTER }) ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
