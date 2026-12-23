// An imported document opens in the direction of its prose (TEST-STAGES 2 G).
//
//   node test/rules/docdir.mjs            every rule
//   node test/rules/docdir.mjs word       the Word shapes only
//
// # Why
//
// Org and Word imports, and a plain `.ksav` opened without a setup line, all
// choose the document's direction with one rule — the engine's `direction`
// service (#442; it was `mostlyHebrew` in `src/interchange.ts` until the
// conversion moved to the engine and that module was deleted): more Hebrew
// letters than Latin ones means RTL. It counts the letters of the *converted*
// text. The converted text is ksav markup, and
// ksav's command names are Hebrew: `#כותרת1[…]`, `#טבלה(…)`, `תא[…]`,
// `פריט[…]`, `#הערה[…]`. So every heading, cell, list item and note an
// importer writes adds Hebrew letters that the writer never typed. An English
// document made mostly of structure (an outline, a timetable, a checklist)
// was counted as Hebrew and opened right to left, until markup stopped voting
// (#404).
//
// The corpus could not see this. Its one English document, `photography2`, has
// enough prose to win (198,459 Latin letters against 15,200 Hebrew ones, every
// one of the Hebrew letters markup). So this file asks two things:
//
//   1. every corpus document whose direction a person has judged (`dir` in
//      `corpus.mjs`) imports with that direction;
//   2. every shape of document an importer writes markup for, written once in
//      English words and once in Hebrew words, imports LTR and RTL. The
//      population is the shapes, Org and Word, not one example.
//
// The rule belongs to the model (TEST-STAGES 2 G: "direction is a fact the model
// reports, not one the view guesses"). It is the engine's now, and this file is
// the comparison over the corpus and the shapes that proves the move.
//
// A shape that fails is listed in `expected.mjs` under its issue, or it is red.
//
// # mutants: verified 2026-12-21 — 2 killed, 0 survived
//
//   - `docdir-hebrew-unless-latin-is-a-hundred-to-one` turns `hebrew >= latin`
//     into `hebrew >= latin / 100`: English prose that quotes one Hebrew word
//     opens right to left. Only the "quoting the other language" shapes see it:
//     since #404 markup no longer votes, so the other English shapes hold no
//     Hebrew letter at all, and this mutant survived until those were added.
//   - `docdir-markup-votes` is #404 again: ksav's Hebrew command names are
//     counted, and the English shapes made of structure open right to left.
//   Executable: `node test/mutants.mjs docdir`.

import { readFileSync } from "node:fs";
import { corpus } from "./corpus.mjs";
import { engineServer } from "./engine.mjs";
import { formatsFor } from "./formats.mjs";
import { judge } from "./expected.mjs";

const FILTER = process.argv[2] ?? "";

/**
 * The same words in each language, so a shape's two versions differ only in the
 * script. Short words on purpose, the length of a shopping list's or a
 * timetable's: each item the importer wraps costs a fixed number of Hebrew
 * letters (`פריט` is four, `#כותרת1` five), so the guess flips exactly when an
 * English document's items are shorter than their wrapping. With "Monday" and
 * "Tuesday" the first draft passed every shape but one.
 */
const WORDS = {
  en: { a: "Eggs", b: "Milk", c: "Tea", d: "Rice", s: "We met and we learned.", n: "See there.", o: "שלום" },
  he: { a: "ביצים", b: "חלב", c: "תה", d: "אורז", s: "נפגשנו ולמדנו.", n: "עיין שם.", o: "Hello" },
};

/** Org: one document per shape an importer writes markup for. */
const ORG = {
  prose: (w) => `${w.s}\n\n${w.s}\n`,
  "prose quoting the other language": (w) => `${w.s} ${w.o}\n`,
  headings: (w) => `* ${w.a}\n** ${w.b}\n*** ${w.c}\n${w.s}\n`,
  table: (w) => `| ${w.a} | ${w.b} |\n|---+---|\n| ${w.c} | ${w.d} |\n| ${w.d} | ${w.c} |\n`,
  list: (w) => `- ${w.a}\n- ${w.b}\n- ${w.c}\n- ${w.d}\n`,
  "numbered list": (w) => `1. ${w.a}\n2. ${w.b}\n3. ${w.c}\n`,
  emphasis: (w) => `*${w.a}* /${w.b}/ ~${w.c}~ =${w.d}=\n`,
  notes: (w) => `${w.a}[fn:1] ${w.b}[fn:2]\n\n[fn:1] ${w.n}\n[fn:2] ${w.n}\n`,
  "a centred block": (w) => `#+BEGIN_CENTER\n${w.a}\n#+END_CENTER\n`,
  "a quote": (w) => `#+BEGIN_QUOTE\n${w.a}\n#+END_QUOTE\n`,
};

const run = (text, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const style = (s) => `<w:pStyle w:val="${s}"/>`;
const cell = (t) => `<w:tc>${run(t)}</w:tc>`;

/** Word: the same, as WordprocessingML for the engine's Word reader (`format`, docx → ksav). */
const WORD = {
  prose: (w) => run(w.s) + run(w.s),
  "prose quoting the other language": (w) => run(`${w.s} ${w.o}`),
  headings: (w) => run(w.a, style("Heading1")) + run(w.b, style("Heading2")) + run(w.c, style("Heading3")) + run(w.s),
  table: (w) => `<w:tbl><w:tr>${cell(w.a)}${cell(w.b)}</w:tr><w:tr>${cell(w.c)}${cell(w.d)}</w:tr><w:tr>${cell(w.d)}${cell(w.c)}</w:tr></w:tbl>`,
  "centred lines": (w) => [w.a, w.b, w.c, w.d].map((t) => run(t, `<w:jc w:val="center"/>`)).join(""),
};

const wordDocument = (body) =>
  `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;

/** A stored (uncompressed) .docx around one `word/document.xml`, for the engine's reader. */
function docxOf(documentXml) {
  const enc = new TextEncoder();
  const name = enc.encode("word/document.xml");
  const data = enc.encode(documentXml);
  const local = new Uint8Array(30 + name.length + data.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint32(18, data.length, true);
  lv.setUint32(22, data.length, true);
  lv.setUint16(26, name.length, true);
  local.set(name, 30);
  local.set(data, 30 + name.length);
  const dir = new Uint8Array(46 + name.length);
  const dv = new DataView(dir.buffer);
  dv.setUint32(0, 0x02014b50, true);
  dv.setUint32(20, data.length, true);
  dv.setUint32(24, data.length, true);
  dv.setUint16(28, name.length, true);
  dir.set(name, 46);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, dir.length, true);
  ev.setUint32(16, local.length, true);
  const out = new Uint8Array(local.length + dir.length + eocd.length);
  out.set(local, 0);
  out.set(dir, local.length);
  out.set(eocd, local.length + dir.length);
  return out;
}

async function main() {
  const engine = await engineServer();
  if (!engine) {
    console.log("✗ docdir: no ksav release binary (cargo build --release in ksav/engine)");
    process.exit(1);
  }
  // The Org and Word readers and the direction are the engine's now (#442).
  const formats = await formatsFor(engine);
  const results = [];
  const record = (id, ok, detail) => {
    if (FILTER && !id.includes(FILTER)) return;
    results.push({ id, ok, detail });
    if (ok) console.log(`  ✓ ${id}`);
  };

  const docs = corpus().filter((d) => d.dir);
  console.log(`docdir: ${docs.length} judged corpus documents, ${Object.keys(ORG).length} Org shapes, ${Object.keys(WORD).length} Word shapes, each in two languages`);

  // 1. the corpus
  for (const d of docs) {
    const got = (await formats.fromOrg(readFileSync(d.org, "utf8"))).dir;
    record(`docdir · corpus · ${d.name} opens ${d.dir}`, got === d.dir, `opens ${got}`);
  }

  // 2. the shapes
  //
  // What is asked is the direction the view would write onto the imported
  // document: `docs.inferredDir` over the converted body, which asks the
  // engine's `direction` service — the same ask for every import route.
  const shapes = [
    ["org", ORG, async (doc) => (await formats.fromOrg(doc)).body],
    ["word", WORD, async (body) => (await formats.fromDocx(docxOf(wordDocument(body)))).body],
  ];
  for (const [format, table, read] of shapes) {
    for (const [shape, write] of Object.entries(table)) {
      for (const [lang, want] of [["en", "ltr"], ["he", "rtl"]]) {
        const body = await read(write(WORDS[lang]));
        const got = await formats.direction(body);
        record(
          `docdir · ${format} · ${shape} · in ${lang === "en" ? "English" : "Hebrew"} opens ${want}`,
          got === want,
          `opens ${got}: ${JSON.stringify(body)}`,
        );
      }
    }
  }

  process.exit(judge("docdir", results, { complete: !FILTER }) ? 1 : 0);
}

await main();
