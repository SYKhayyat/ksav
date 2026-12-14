// Every way Org writes one thing comes into ksav as that one thing (TEST-STAGES 1 B).
//
//   node test/rules/spellings.mjs          every spelling
//   node test/rules/spellings.mjs note     the note spellings only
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
// A spelling that disagrees is listed in `expected.mjs` under its issue, or it
// is red.
//
// # mutants:
//
//   `spellings-numbered-labels-only` (test/mutants.mjs) lets the reader take a
//   citation's label as digits only: red on "a named label", verified
//   2026-12-14. Every label in the corpus is a number, so no corpus rule sees it.

import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

async function fromOrg() {
  const out = path.join(APP, ".tmp-test", "spellings-org.mjs");
  await build({ entryPoints: [path.join(APP, "src/org.ts")], outfile: out, bundle: true, format: "esm", platform: "node", logLevel: "error" });
  return (await import(pathToFileURL(out).href)).fromOrg;
}

async function main() {
  const read = await fromOrg();
  const results = [];
  const record = (id, ok, detail) => {
    if (FILTER && !id.includes(FILTER)) return;
    results.push({ id, ok, detail });
    if (ok) console.log(`  ✓ ${id}`);
  };
  console.log(`spellings: ${FAMILIES.length} families, ${FAMILIES.reduce((n, f) => n + Object.keys(f.others).length, 0)} spellings`);
  for (const f of FAMILIES) {
    const want = read(f.plain).body;
    for (const [name, org] of Object.entries(f.others)) {
      const got = read(org).body;
      record(`spellings · ${f.name} · ${name}`, got === want, `${JSON.stringify(got)}, where the plain form gives ${JSON.stringify(want)}`);
    }
  }
  process.exit(judge("spellings", results, { complete: !FILTER }) ? 1 : 0);
}

await main();
