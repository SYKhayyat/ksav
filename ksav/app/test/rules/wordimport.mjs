// The Word reader, held against the .docx it read (1 C, #366).
//
//   node test/rules/wordimport.mjs           the corpus
//   node test/rules/wordimport.mjs gittin    one document's results
//
// The reader is the engine's `format` service now (`engine/src/docx.rs`, #442):
// this file used to bundle `src/docx.ts`, and the reader it measured was the
// view's own copy. It asks `/format` with the .docx bytes in base64 — the same
// answer and the same code the writer's import gets.
//
// # Why
//
// The corpus has no .docx in it, so nothing ever fed the Word reader a real
// document from inside the repository. Pandoc writes one (ksav's own export is
// the model written out, not a corpus fixture):
// each corpus Org file becomes a .docx made by a program that is not ksav, with
// Word's own styles, numbering and footnotes part.
//
// The facts are read off that .docx's XML with plain patterns, not off the Org
// file and not with the product's `parseXml`. The Org reader is not the oracle:
// it has its own bugs (#364, #406), and the readers disagreeing would say
// nothing about which one is wrong.
//
// # The rules
//
//   1. every cited footnote is a note;
//   2. each note says its footnote's words, in order;
//   3. outside the notes, the body says the document's words, in order;
//   4. the Heading 1–6 paragraphs come back as the same heading tree;
//   5. a Title paragraph comes back as the title (`#שער`), as `#+TITLE` does
//      from Org, and not as one more level-1 heading;
//   6. a nested list is one list: an item one level in does not close the list
//      it is in and open another;
//   7. a level it flattens is said: ksav has no nested list, and the reader
//      reports "nested list levels" in the import line (engine/src/docx.rs).
//
// Words are compared as letters, marks and digits only, after ksav's own markup
// (`#command`, `פריט[`, `תא[`) is taken off, so a bracket or a comma the
// markup adds is not a lost word.
//
// A rule that fails is listed in `expected.mjs` under its issue, or it is red.
// Pandoc is the one thing this needs (`needs: { bin: "pandoc" }` in the gate),
// and the release engine binary the other: the reader is the engine's now.
//
// # mutants:
//
//   `wordimport-footnote-loses-its-tail` (test/mutants.mjs) keeps only the first
//   paragraph of each footnote: red on "each note says its footnote's words".

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";
import { engineServer } from "./engine.mjs";
import { formatsFor } from "./formats.mjs";
import { noteSpans } from "./roundtrip.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "../..");
const FILTER = process.argv[2] ?? "";
const OUT = path.join(APP, ".tmp-test", "word");

// ---------------------------------------------------------------- the .docx

/** Org → .docx by pandoc: every heading level a heading (Org's default is 3), no smart dashes. */
function toDocx(org, name) {
  const file = path.join(OUT, `${name}.docx`);
  execFileSync("pandoc", ["-f", "org-smart", "-t", "docx", "-o", file], {
    input: `#+OPTIONS: H:9\n${readFileSync(org, "utf8")}`,
  });
  return file;
}

/** One entry of the .docx, by `unzip -p`, so the zip reader is not the product's either. */
const entry = (file, name) => {
  try {
    return execFileSync("unzip", ["-p", file, name], { encoding: "utf8", maxBuffer: 1 << 28 });
  } catch {
    return "";
  }
};

const decode = (s) =>
  s
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
    .replace(/&#(\d+);/gu, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/gu, "&");

/** The text of a stretch of WordprocessingML: its `w:t`s, and a space for a tab or a break. */
const textOf = (xml) =>
  decode(
    [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(tab|br)\b[^>]*\/>/gu)]
      .map((m) => (m[2] ? " " : m[1]))
      .join(""),
  );

/** The top-level paragraphs of `w:body`, tables included as one block of their cells' text. */
function blocks(documentXml) {
  const body = documentXml.slice(documentXml.indexOf("<w:body>"));
  const out = [];
  for (const m of body.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*\/>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/gu)) {
    const xml = m[0];
    if (xml.startsWith("<w:tbl>")) {
      out.push({ table: true, text: textOf(xml), refs: [...xml.matchAll(/<w:footnoteReference w:id="(\d+)"/gu)].map((r) => r[1]) });
      continue;
    }
    const style = /<w:pStyle w:val="([^"]*)"/u.exec(xml)?.[1] ?? "";
    const num = /<w:numPr>[\s\S]*?<\/w:numPr>/u.exec(xml)?.[0];
    out.push({
      style,
      list: num ? { level: Number(/<w:ilvl w:val="(\d+)"/u.exec(num)?.[1] ?? 0), id: /<w:numId w:val="(\d+)"/u.exec(num)?.[1] ?? "" } : null,
      text: textOf(xml),
      refs: [...xml.matchAll(/<w:footnoteReference w:id="(\d+)"/gu)].map((r) => r[1]),
    });
  }
  return out;
}

/** `id → words` of every real footnote (not Word's separator entries). */
function footnotes(xml) {
  const out = new Map();
  for (const m of xml.matchAll(/<w:footnote\b([^>]*)>([\s\S]*?)<\/w:footnote>/gu)) {
    if (/w:type="(separator|continuationSeparator|continuationNotice)"/u.test(m[1])) continue;
    const id = /w:id="(-?\d+)"/u.exec(m[1])?.[1];
    if (id) out.set(id, textOf(m[2]));
  }
  return out;
}

/** What the .docx says, as the rules ask it. */
export function readDocx(file) {
  const all = blocks(entry(file, "word/document.xml"));
  const notes = footnotes(entry(file, "word/footnotes.xml"));
  const refs = all.flatMap((b) => b.refs);
  const headings = all
    .map((b) => ({ level: Number(/^Heading([1-6])$/u.exec(b.style)?.[1] ?? 0), text: b.text }))
    .filter((h) => h.level);
  const title = all.find((b) => b.style === "Title")?.text ?? null;
  // A list is a run of list paragraphs; within one, a level-0 item with a
  // numId the run's level-0 items did not have starts another list. A deeper
  // item never does: it is in the list above it.
  let lists = 0;
  let nested = 0;
  let open = null;
  for (const b of all) {
    if (!b.list) {
      if (b.text.trim()) open = null;
      continue;
    }
    if (b.list.level > 0) nested++;
    if (open === null || (b.list.level === 0 && b.list.id !== open)) {
      lists++;
      open = b.list.id;
    }
  }
  return {
    text: all.map((b) => b.text).join(" "),
    refs,
    notes: refs.map((id) => notes.get(id) ?? ""),
    headings,
    title,
    lists,
    nested,
  };
}

// ---------------------------------------------------------------- the words

/** Letters, marks and digits, after ksav's markup is off: the comparison the rules make. */
export const letters = (s) =>
  s
    .replace(/#[\p{L}\p{N}_]+/gu, " ")
    .replace(/(?:כותרת_תא|פריט|תא)\[/gu, " ")
    .replace(/עמודות:\s*\d+/gu, " ")
    .replace(/(?:רמה|level):\s*\d+/gu, " ")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "");

/** The notes of a ksav body, raw, and everything outside them, raw: `letters` takes the markup off. */
function split(body) {
  const notes = [];
  let outside = "";
  let at = 0;
  for (const sp of noteSpans(body)) {
    outside += body.slice(at, sp.start) + " ";
    notes.push(body.slice(sp.start + "#הערה[".length, sp.end - 1));
    at = sp.end;
  }
  return { notes, outside: outside + body.slice(at) };
}

/** The first place two strings part, with a little either side. */
function part(a, b) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `${JSON.stringify(a.slice(Math.max(0, i - 20), i + 30))} → ${JSON.stringify(b.slice(Math.max(0, i - 20), i + 30))}`;
}

/** The headings of a ksav body: `#כותרתN[text]`, one per line, without the notes anchored in them. */
const headingsOf = (body) =>
  [...body.matchAll(/^#כותרת([1-6])\[(.*)\]\s*$/gmu)].map((m) => ({ level: Number(m[1]), text: split(m[2]).outside }));

/** The lists of a ksav body. */
const listsOf = (body) => [...body.matchAll(/^#(?:רשימה|ממוספרת)\(/gmu)].length;

// ---------------------------------------------------------------- the rules

/** Each `(docx, body, result) => { ok, detail }`: `result` is the whole import. */
export const RULES = [
  {
    name: "every cited footnote is a note",
    test: (d, body) => {
      const got = split(body).notes.length;
      return { ok: got === d.refs.length, detail: `${d.refs.length} cited, ${got} notes` };
    },
  },
  {
    name: "each note says its footnote's words",
    test: (d, body) => {
      const want = d.notes.map(letters).join("|");
      const got = split(body).notes.map(letters).join("|");
      return { ok: want === got, detail: want === got ? "" : part(want, got) };
    },
  },
  {
    name: "outside the notes the body says the document's words",
    test: (d, body) => {
      const want = letters(d.text);
      const got = letters(split(body).outside);
      return { ok: want === got, detail: want === got ? "" : part(want, got) };
    },
  },
  {
    name: "the heading tree comes back",
    test: (d, body) => {
      const say = (hs) => hs.map((h) => `${h.level}:${letters(h.text)}`).join(" ");
      const title = d.title === null ? null : letters(d.title);
      // The title is rule 5's: a Title paragraph read as a level-1 heading is
      // counted there, not here as well.
      const got = headingsOf(body).filter((h, i) => !(i === 0 && h.level === 1 && letters(h.text) === title));
      const want = say(d.headings);
      return { ok: want === say(got), detail: want === say(got) ? "" : `${want.slice(0, 80)} → ${say(got).slice(0, 80)}` };
    },
  },
  {
    name: "the Title paragraph is the title",
    test: (d, body) => {
      if (d.title === null) return { ok: true, detail: "no Title paragraph" };
      const m = /^\s*#שער\[([^\]]*)\]/u.exec(body);
      const ok = !!m && letters(m[1]) === letters(d.title);
      return { ok, detail: ok ? "" : `Title ${JSON.stringify(d.title)} → ${JSON.stringify(body.split("\n")[0])}` };
    },
  },
  {
    name: "a flattened list level is reported",
    test: (d, _body, result) => {
      const said = result.dropped.some((x) => /nest|level/u.test(x));
      return { ok: d.nested === 0 || said, detail: `${d.nested} nested items, dropped: ${JSON.stringify(result.dropped)}` };
    },
  },
  {
    name: "a nested list is one list",
    test: (d, body) => {
      const got = listsOf(body);
      return { ok: got === d.lists, detail: `${d.lists} lists (${d.nested} nested items) → ${got}` };
    },
  },
];

// ---------------------------------------------------------------- the run

async function main() {
  mkdirSync(OUT, { recursive: true });
  const engine = await engineServer();
  if (!engine) {
    console.log("✗ wordimport: no ksav release binary (cargo build --release in ksav/engine)");
    process.exit(1);
  }
  const formats = await formatsFor(engine);
  const importDocx = (bytes) => formats.fromDocx(bytes);
  const results = [];
  const record = (id, { ok, detail }) => {
    if (FILTER && !id.includes(FILTER)) return;
    results.push({ id, ok, detail });
    if (ok) console.log(`  ✓ ${id}`);
  };
  const docs = corpus();
  console.log(`wordimport: ${docs.length} documents × ${RULES.length} rules, .docx by pandoc`);
  for (const doc of docs) {
    const file = toDocx(doc.org, doc.name);
    const facts = readDocx(file);
    const result = await importDocx(new Uint8Array(readFileSync(file)));
    for (const rule of RULES) record(`wordimport · ${doc.name} · ${rule.name}`, rule.test(facts, result.body, result));
  }
  process.exit(judge("wordimport", results, { complete: !FILTER }) ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
