// Every way Org or Word writes one thing comes into ksav as that one thing (TEST-STAGES 1 B).
//
//   node test/rules/spellings.mjs          every spelling
//   node test/rules/spellings.mjs note     the note spellings only
//   node test/rules/spellings.mjs word     the Word spellings only
//
// # Why
//
// The corpus is what real writers wrote, and it holds the spellings they
// happened to use. Org has more: a note is `[fn:1]`, `[fn:name]`, `[fn:: …]` or
// `[fn:name: …]`, and a definition may stand before its first citation. A writer
// whose file uses the one spelling nobody in the corpus used gets the note in the
// body text (#396), and no corpus check can see it, because no corpus document
// says it. So each family is written out here in full: one plain form, and every
// other spelling of the same thing, and each must import to exactly what the
// plain form imports to.
//
// The comparison is against the plain form's import, not a ksav string written
// here. So this file states only that the spellings agree, and the corpus rules
// (`roundtrip.mjs`) stay the place that says what the plain form should be.
//
// Word has spellings of its own. A heading is a paragraph style, but the style id
// is the writer's Word's: a German Word writes `berschrift1` and keeps the name
// `heading 1` in styles.xml, and a house style based on Heading 1 is a heading
// too. A note may be an endnote. Bold may come from a character style, and
// `w:val` is any of OOXML's on/off words (`1`, `true`, `on`, `0`, `false`,
// `off`). Each Word spelling is a small .docx written here (`docxOf`), so the
// family needs no Word and no pandoc.
//
// A spelling that disagrees is listed in `expected.mjs` under its issue, or it
// is red.
//
// # mutants:
//
//   `spellings-numbered-labels-only` (test/mutants.mjs) lets the reader take a
//   citation's label as digits only: red on "a named label", verified
//   2026-12-14. Every label in the corpus is a number, so no corpus rule sees it.
//
//   `spellings-word-one-is-off` lets the Word reader take `w:val="1"` as off:
//   red on `word bold · w:val="1"`, verified 2026-12-15. Pandoc writes a bare
//   `<w:b/>`, so no corpus .docx says it.

import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32 } from "node:zlib";
import { engineServer } from "./engine.mjs";
import { formatsFor } from "./formats.mjs";
import { judge } from "./expected.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "../..");
const FILTER = process.argv[2] ?? "";

/**
 * Each family: its plain spelling first, then every other spelling of the same
 * thing. A spelling's name is the id's last part.
 */
const FAMILIES = [
  {
    name: "note",
    plain: "אמר רבא[fn:1] כך.\n\n[fn:1] עיין שם.\n",
    others: {
      "a named label": "אמר רבא[fn:rava] כך.\n\n[fn:rava] עיין שם.\n",
      "inline, anonymous": "אמר רבא[fn:: עיין שם.] כך.\n",
      "inline, named": "אמר רבא[fn:rava: עיין שם.] כך.\n",
      "the definition before the citation": "[fn:1] עיין שם.\n\nאמר רבא[fn:1] כך.\n",
      "the definition over two lines": "אמר רבא[fn:1] כך.\n\n[fn:1] עיין\nשם.\n",
    },
  },
  {
    name: "code",
    plain: "אמר ~רבא~ כך.\n",
    others: { "verbatim": "אמר =רבא= כך.\n" },
  },
  {
    name: "heading",
    plain: "* פרק א\nטקסט.\n",
    others: {
      "with a TODO keyword": "* TODO פרק א\nטקסט.\n",
      "with a DONE keyword": "* DONE פרק א\nטקסט.\n",
      "with tags": "* פרק א    :tag:\nטקסט.\n",
      "with a priority": "* [#A] פרק א\nטקסט.\n",
      "with a property drawer": "* פרק א\n:PROPERTIES:\n:ID: x\n:END:\nטקסט.\n",
    },
  },
];

/** A paragraph of Word XML: `pPr` and runs as strings. */
const para = (pPr, ...runs) => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${runs.join("")}</w:p>`;
const run = (text, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const STYLES = (extra = "") =>
  `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>` +
  `<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>` + extra;
const HEADING = (style) => para(`<w:pStyle w:val="${style}"/>`, run("פרק א")) + para("", run("טקסט."));
const NOTE = (kind) => para("", run("אמר רבא"), `<w:r><w:${kind}Reference w:id="1"/></w:r>`, run(" כך."));
const NOTES = (kind) => `<w:${kind} w:id="1"><w:p><w:r><w:t>עיין שם.</w:t></w:r></w:p></w:${kind}>`;
const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

/**
 * Each Word family: `body` is document.xml's body, `styles` the extra styles.xml
 * entries, `footnotes` / `endnotes` the note parts.
 */
const WORD_FAMILIES = [
  {
    name: "word heading",
    plain: { body: HEADING("Heading1") },
    others: {
      "a localized style id": {
        body: HEADING("berschrift1"),
        styles: `<w:style w:type="paragraph" w:styleId="berschrift1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>`,
      },
      "a style based on Heading 1": {
        body: HEADING("Chapter"),
        styles: `<w:style w:type="paragraph" w:customStyle="1" w:styleId="Chapter"><w:name w:val="Chapter"/><w:basedOn w:val="Heading1"/></w:style>`,
      },
    },
  },
  {
    name: "word note",
    plain: { body: NOTE("footnote"), footnotes: NOTES("footnote") },
    others: { "an endnote": { body: NOTE("endnote"), endnotes: NOTES("endnote") } },
  },
  {
    name: "word bold",
    plain: { body: para("", run("אמר "), run("רבא", "<w:b/>"), run(" כך.")) },
    others: {
      'w:val="1"': { body: para("", run("אמר "), run("רבא", '<w:b w:val="1"/>'), run(" כך.")) },
      'w:val="on"': { body: para("", run("אמר "), run("רבא", '<w:b w:val="on"/>'), run(" כך.")) },
      "a bold character style": { body: para("", run("אמר "), run("רבא", '<w:rStyle w:val="Strong"/>'), run(" כך.")) },
    },
  },
  {
    name: "word not bold",
    plain: { body: para("", run("אמר רבא כך.")) },
    others: {
      'w:val="0"': { body: para("", run("אמר רבא כך.", '<w:b w:val="0"/>')) },
      'w:val="off"': { body: para("", run("אמר רבא כך.", '<w:b w:val="off"/>')) },
    },
  },
];

/** A stored (uncompressed) zip of `{ name: text }`: enough of a .docx for the reader. */
function zipOf(files) {
  const local = [];
  const central = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, "utf8");
    const nameBytes = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6);
    head.writeUInt32LE(crc, 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBytes.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt32LE(crc, 16); dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(nameBytes.length, 28); dir.writeUInt32LE(at, 42);
    local.push(head, nameBytes, data);
    central.push(dir, nameBytes);
    at += head.length + nameBytes.length + data.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(size, 12); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...local, ...central, end]));
}

/** The .docx a Word family's spelling describes. */
function docxOf({ body, styles = "", footnotes = "", endnotes = "" }) {
  const ns = `xmlns:w="${WORD}"`;
  return zipOf({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document ${ns}><w:body>${body}</w:body></w:document>`,
    "word/styles.xml": `<?xml version="1.0" encoding="UTF-8"?><w:styles ${ns}>${STYLES(styles)}</w:styles>`,
    ...(footnotes ? { "word/footnotes.xml": `<?xml version="1.0" encoding="UTF-8"?><w:footnotes ${ns}>${footnotes}</w:footnotes>` } : {}),
    ...(endnotes ? { "word/endnotes.xml": `<?xml version="1.0" encoding="UTF-8"?><w:endnotes ${ns}>${endnotes}</w:endnotes>` } : {}),
  });
}

async function fromDocx() {
  const out = path.join(APP, ".tmp-test", "spellings-docx.mjs");
  await build({ entryPoints: [path.join(APP, "src/docx.ts")], outfile: out, bundle: true, format: "esm", platform: "node", logLevel: "error" });
  return (await import(pathToFileURL(out).href)).importDocx;
}

async function main() {
  const engine = await engineServer();
  if (!engine) {
    console.log("✗ spellings: no ksav release binary (cargo build --release in ksav/engine)");
    process.exit(1);
  }
  // The Org reader is the engine's `format` service (#442), not `src/org.ts`.
  const formats = await formatsFor(engine);
  const read = (text) => formats.fromOrg(text);
  const results = [];
  const record = (id, ok, detail) => {
    if (FILTER && !id.includes(FILTER)) return;
    results.push({ id, ok, detail });
    if (ok) console.log(`  ✓ ${id}`);
  };
  const all = [...FAMILIES, ...WORD_FAMILIES];
  console.log(`spellings: ${all.length} families, ${all.reduce((n, f) => n + Object.keys(f.others).length, 0)} spellings`);
  for (const f of FAMILIES) {
    const want = (await read(f.plain)).body;
    for (const [name, org] of Object.entries(f.others)) {
      const got = (await read(org)).body;
      record(`spellings · ${f.name} · ${name}`, got === want, `${JSON.stringify(got)}, where the plain form gives ${JSON.stringify(want)}`);
    }
  }
  const readDocx = await fromDocx();
  for (const f of WORD_FAMILIES) {
    const want = (await readDocx(docxOf(f.plain))).body;
    for (const [name, parts] of Object.entries(f.others)) {
      const got = (await readDocx(docxOf(parts))).body;
      record(`spellings · ${f.name} · ${name}`, got === want, `${JSON.stringify(got)}, where the plain form gives ${JSON.stringify(want)}`);
    }
  }
  process.exit(judge("spellings", results, { complete: !FILTER }) ? 1 : 0);
}

await main();
