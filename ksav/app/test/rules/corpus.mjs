// The corpus: which documents every rule check measures over, and what each one
// is here for (#365).
//
//   node test/rules/corpus.mjs      the corpus check
//
// # Why this file exists
//
// `engines.mjs` held the corpus as a two-row table inside itself, so the only
// thing that could grow the population was editing that file, and the only
// document anybody had added since #358 was the one that found the first five
// bugs. `TEST-PLAN.md` L2 makes the corpus a population in its own right: the
// ceiling on what these rules can find is the set of shapes they are read over.
//
// So the table lives here, `engines.mjs` imports it, and this file also holds
// three things about it that used to be nobody's job:
//
//   1. every document in `corpus/` has a row in `SOURCES.md` saying which shape
//      it carries, and every row names a document that exists;
//   2. the folder stays under its size budget, so the repository keeps cloning
//      in seconds and the whole bale stays reachable through `KSAV_CORPUS_DIR`;
//   3. `SOURCES.md` says whose words each document is — the corpus is the
//      owner's seforim, and committing them was his decision, so the page that
//      records it is checked and not remembered.
//
// # mutants: the check goes red when —
//
// Executable: `node test/mutants.mjs corpus` applies each one and expects red
// (`test/mutants.mjs`, #371).
//
//   1. a row is dropped from `SOURCES.md` — verified 2026-12-13 by deleting
//      `synth-tiny.org`'s row: two checks red, naming it;
//   2. a document is moved out of the folder — verified the same way, by
//      moving `synth-tiny.org` to /tmp: two checks red, naming it;
//   3. the folder grows past the budget — the third check, which no corpus
//      document can demonstrate today because there is 800 KB of headroom;
//   4. the folder holds fewer than twelve documents, or more than fifteen
//      (#365's programme: twelve to fifteen, chosen for shapes, with the bale
//      reached through `KSAV_CORPUS_DIR`) — like the budget, a check the
//      committed folder cannot demonstrate without moving a file by hand.
//
// `TEST-PLAN.md` L6 makes that block a requirement for every fence; #371 is the
// runner that reads it. Two of the four are done here rather than promised.

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** `ksav/app` */
const APP = path.resolve(HERE, "../..");
/** the repository root, where `UAT.org` lives */
const REPO = path.resolve(APP, "../..");

/** `null` when the check is not run from the tree it belongs to. */
export const CORPUS_FOLDER = path.join(HERE, "corpus");

/** Under 2 MB: 1.2 MB today, with 587 KB of it the one sefer-sized document. */
export const BUDGET = 2 * 1024 * 1024;

/**
 * The corpus. One row per shape, `why` being what put the document here.
 *
 * `dir` is the direction a reader would set the document in, judged by a person
 * from its prose: `docdir.mjs` holds the importers' guess to it. `synth-tiny`
 * has none: an English title over a Hebrew line has no answer a rule could hold.
 *
 * With `KSAV_CORPUS_DIR` set the population is every Org file in that
 * directory instead — the whole bale, without committing it.
 */
export function corpus() {
  const dir = process.env.KSAV_CORPUS_DIR;
  if (dir) {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".org"))
      .sort()
      .map((f) => ({ name: f.replace(/\.org$/u, ""), org: path.join(dir, f), why: `KSAV_CORPUS_DIR` }));
  }
  const own = (f) => path.join(CORPUS_FOLDER, f);
  return [
    // The owner's own documents, unedited.
    { name: "siach-shai-shabbos-perek-1", dir: "rtl", org: own("siach-shai-shabbos-perek-1.org"), why: "95 notes on a perek, a note cited inside a note, an RLM at the start of every note" },
    { name: "chabura-aw", dir: "rtl", org: own("chabura-aw.org"), why: "the smallest real document: 1 KB, 8 notes" },
    { name: "avodah-zarah-mishnayos", dir: "rtl", org: own("avodah-zarah-mishnayos.org"), why: "mishnayos density: 482 notes with almost no prose between them" },
    { name: "gittin-perek-1", dir: "rtl", org: own("gittin-perek-1.org"), why: "95 list items and 72 notes in one stretch of text" },
    { name: "sikkum-basar-chalav", dir: "rtl", org: own("sikkum-basar-chalav.org"), why: "eight heading levels, 253 notes" },
    { name: "biurim-tos", dir: "rtl", org: own("biurim-tos.org"), why: "sefer size: 587 KB, 716 notes — a note that must break across a page (#356)" },
    { name: "shas-2-tables", dir: "rtl", org: own("shas-2-tables.org"), why: "nearly all table: 40 tables in 5 KB" },
    { name: "photography2", dir: "ltr", org: own("photography2.org"), why: "276 KB of tables and lists at three levels, in English" },
    { name: "uat", dir: "ltr", org: path.join(REPO, "UAT.org"), why: "the acceptance notes: English, left to right, prose only" },
    // Ours, for a shape the bale does not carry. `SOURCES.md` says so.
    { name: "synth-multiline-note", dir: "rtl", org: own("synth-multiline-note.org"), why: "a note with two paragraphs and a `+` list in it (#364)" },
    { name: "synth-note-in-note", dir: "rtl", org: own("synth-note-in-note.org"), why: "a note cited inside another note, twice (#353)" },
    { name: "synth-nested-lists", dir: "rtl", org: own("synth-nested-lists.org"), why: "four levels of three list kinds, and a list in a note" },
    { name: "synth-deep-headings", dir: "rtl", org: own("synth-deep-headings.org"), why: "six heading levels with a note anchored in a heading (#343)" },
    { name: "synth-mixed-rtl-ltr", dir: "rtl", org: own("synth-mixed-rtl-ltr.org"), why: "Hebrew with embedded English, quotes, parentheses, a number and a date" },
    { name: "synth-tiny", org: own("synth-tiny.org"), why: "a title and one line: everything that divides by length" },
    { name: "synth-long-note", dir: "rtl", org: own("synth-long-note.org"), why: "two notes each longer than a page: a note must break" },
  ];
}

// ---------------------------------------------------------------- the check

/** The rows of `SOURCES.md`'s table: `{ file, shape, source }`. */
export function sources() {
  const page = readFileSync(path.join(CORPUS_FOLDER, "SOURCES.md"), "utf8");
  return page
    .split("\n")
    // The first cell is the file in backticks; anything after it in that cell is
    // prose (`UAT.org` lives at the root and says so), so it is not dropped by a
    // pattern that wanted the backticks to be the whole cell.
    .filter((l) => /^\| `[^`]+`/u.test(l))
    .map((l) => {
      const [file, shape, source] = l.split("|").slice(1, 4).map((c) => c.trim());
      return { file: file.match(/`([^`]+)`/u)[1], shape, source };
    });
}

export function bytesOf(files) {
  return files.reduce((s, f) => s + statSync(f).size, 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const results = [];
  const record = (id, ok, detail) => {
    results.push({ id, ok, detail });
    if (!ok) console.log(`  ✗ ${id}${detail ? `\n      ${detail}` : ""}`);
  };

  const table = corpus();
  const rows = sources();
  const onDisk = readdirSync(CORPUS_FOLDER).filter((f) => f.endsWith(".org")).sort();
  const named = rows.map((r) => path.basename(r.file)).sort();
  // With `KSAV_CORPUS_DIR` set the population is that directory, and the page and
  // the folder are not what it is measured against: the bale has no rows and no
  // budget, and asking it for either would fail a run that is doing what it says.
  const bale = process.env.KSAV_CORPUS_DIR;
  const listed = bale ? readdirSync(bale).filter((f) => f.endsWith(".org")).sort() : onDisk;
  if (bale) console.log(`  - corpus: measuring ${listed.length} documents from KSAV_CORPUS_DIR=${bale}; the page and the budget apply to the committed folder only`);

  // 1. the table, the page and the folder are the same set, in both directions
  record(
    "corpus · every document in the folder has a row saying which shape it carries",
    onDisk.every((f) => named.includes(f)),
    onDisk.filter((f) => !named.includes(f)).join(", "),
  );
  record(
    "corpus · every row names a document that exists",
    rows.every((r) => r.file === "UAT.org" || onDisk.includes(r.file)),
    rows.filter((r) => r.file !== "UAT.org" && !onDisk.includes(r.file)).map((r) => r.file).join(", "),
  );
  const inTable = new Set(table.map((d) => path.basename(d.org)));
  record(
    `corpus · every document in ${bale ? "the directory" : "the folder"} is measured by the rules`,
    listed.every((f) => inTable.has(f)),
    listed.filter((f) => !inTable.has(f)).join(", "),
  );
  record(
    "corpus · every document the rules measure is on disk",
    table.every((d) => statSync(d.org, { throwIfNoEntry: false })?.isFile()),
    table.filter((d) => !statSync(d.org, { throwIfNoEntry: false })?.isFile()).map((d) => d.name).join(", "),
  );
  record(
    "corpus · every document the rules measure has a row saying which shape it carries",
    table.every((d) => named.includes(path.basename(d.org))),
    table.filter((d) => !named.includes(path.basename(d.org))).map((d) => d.name).join(", "),
  );

  // 1b. twelve to fifteen documents, #365's own population. The whole bale runs
  // through `KSAV_CORPUS_DIR` and is not this folder, so the bound is the
  // committed folder's only.
  record(
    "corpus · the folder holds twelve to fifteen documents (#365)",
    !!bale || (onDisk.length >= 12 && onDisk.length <= 15),
    `${onDisk.length} document(s) in the folder`,
  );

  // 2. the size budget, which is what keeps the clone quick and the bale out
  const bytes = bytesOf(onDisk.map((f) => path.join(CORPUS_FOLDER, f)));
  record(
    "corpus · the folder is under its size budget",
    bytes <= BUDGET,
    `${(bytes / 1024).toFixed(0)} KB of ${(BUDGET / 1024).toFixed(0)} KB`,
  );

  // 3. every synthetic row says it is ours, and every real one says whose it is
  record(
    "corpus · every row says whose words the document is",
    rows.every((r) => /ours|Siach Shai|Thomas Taylor|acceptance notes/iu.test(r.source)),
    rows.filter((r) => !/ours|Siach Shai|Thomas Taylor|acceptance notes/iu.test(r.source)).map((r) => r.file).join(", "),
  );

  // 4. a row with no shape is a document nobody can say why they are reading
  record("corpus · every row says which shape the document carries", rows.every((r) => r.shape.length > 10), rows.filter((r) => r.shape.length <= 10).map((r) => r.file).join(", "));

  const failed = results.filter((r) => !r.ok).length;
  console.log(`corpus · ${onDisk.length} documents, ${(bytes / 1024).toFixed(0)} KB — ${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
