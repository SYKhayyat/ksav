// The grammar walk: well-formed documents from the command table, compiled by
// every engine and printed as the text they were given (#372, TEST-PLAN L5).
//
//   node test/rules/grammarwalk.mjs                             24 documents per engine (per push)
//   KSAV_GRAMMAR=2000 KSAV_GRAMMAR_SEED=random node …           the nightly walk
//   KSAV_GRAMMAR_SEED=372 node test/rules/grammarwalk.mjs       replay one seed
//
// # Why
//
// `generated.mjs` is the near-miss family: real documents broken in one place,
// asked to survive. This is the other half of L5 — **well-formed** documents
// built from the same table the prelude is generated from (`engine/facts.gen.json`
// carries the engine's `COMMANDS` rows, each with the `insert` snippet its
// palette writes, caret `|` and all). Every command and every argument shape in
// the registry therefore occurs in a document here, and the assertion is not
// survival but the product's promise: a document in the language's own grammar
// compiles and prints its own text, in every engine.
//
// # What is asserted
//
// For each engine, documents are generated from the commands that engine's
// capability table (`command_support` in the same JSON) says it prints (native
// or approximate — `refused` is exercised by the last rule below):
//
//   1. every generated document builds;
//   2. every witness word the document was given is on the page (the text it
//      was given; a silently dropped page of prose is not a pass);
//   3. no source syntax is printed: no `#` followed by a letter appears on the
//      page;
//   4. every command the engine claims to support occurred in a built document
//      (coverage by construction — document `i` carries pool[i], pool[i+COVER],
//      … — not by luck);
//   5. a command the capability table says the engine `refused` is refused by
//      `ksav report --engine E` with a line number, not printed as source.
//
// # The population, and why the TeX engines get a covering prefix
//
// The reference engine (Typst) compiles every generated document: the server's
// `/compile` with `want_text` answers in milliseconds and `pages_text` is the
// printed text in reading order. A TeX build is a second and a process, and the
// exit test's two thousand documents through two TeX engines is an hour of CI.
// So the TeX engines build documents **until every command they support has
// occurred in one** — a cover, not a sample — which is a constant ~12 documents
// per engine at any scale. The 2000-document sweep is the reference engine's,
// and every TeX build is still checked for all three of build, witnesses, and
// no source syntax.
//
// A document is seeded by `KSAV_GRAMMAR_SEED` (printed, replayable), and every
// failure detail carries the seed, the document's index and its command list,
// so a finding rebuilds its own text instead of being a rumour.
//
// # mutants: the check goes red when —
//
// Not yet verified by hand (written in a pass that does not build), and the
// intended demonstrations are:
//
//   - the witness comparison reads the document's own list instead of the
//     printed pages (`const flat = doc.expected`) — rule 2 goes red on every
//     document;
//   - `COMMAND_SUPPORT` is ignored and a refused command is put in the pool —
//     rule 1 goes red on the refusal naming the feature, and the cover never
//     completes;
//   - the source-syntax regex is emptied — rule 3 stops seeing a `#` on the
//     page. It has no known occurrence today, so the first one is a finding.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readPdf } from "./pdf.mjs";
import { judge } from "./expected.mjs";
import { engineBinary, engineServer } from "./engine.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** `ksav/app` */
const APP = path.resolve(HERE, "../..");
/** `ksav/` */
const KSAV = path.resolve(APP, "..");
const REQUIRED = !!process.env.KSAV_REQUIRE_ENGINE;
const REQUIRED_TEX = !!process.env.KSAV_REQUIRE_TEX;

// ---------------------------------------------------------------- the tables

/**
 * The engine's own tables: the command registry (`insert` is the argument shape
 * the palette writes) and `command_support` (what each engine refuses or prints
 * approximately). `facts.gen.json` is generated from the Rust and committed;
 * `cargo test --test main -- facts::` fails when it is stale, so this walk and the
 * compiler cannot disagree about the grammar by a rename.
 */
const FACTS = JSON.parse(readFileSync(path.join(KSAV, "engine/facts.gen.json"), "utf8"));
export const COMMANDS = FACTS.commands;
if (!Array.isArray(COMMANDS) || COMMANDS.length < 100) {
  console.log(`✗ grammarwalk: the command table has ${COMMANDS?.length ?? 0} rows; it was 171`);
  process.exit(1);
}

/** `command -> { [engine]: "refused" | "approximate" }`; native is absent. */
const SUPPORT = new Map();
for (const row of FACTS.command_support ?? []) {
  const by = SUPPORT.get(row.command) ?? {};
  by[row.engine] = row.kind;
  SUPPORT.set(row.command, by);
}
export const supportOf = (he, engine) => SUPPORT.get(he)?.[engine] ?? "native";

/**
 * The values the engine's insertion path puts in a caret that is not prose
 * (the same `SAMPLE` table the checked-in insertion fixtures were emitted from
 * before that generator retired with #444):
 *
 *   - math is math, not a Hebrew word;
 *   - a picture path a one-document walk does not have is the empty placeholder
 *     the prelude prints instead of an error;
 *   - `#כלול` alone on its line is an inclusion: an empty name falls through to
 *     the prelude's complaint, which names `#כלול` in raw on the page (source
 *     syntax), while a name nothing answers to prints the loud missing box and
 *     compiles;
 *   - another engine's raw source (`#לטך`, `#קונטקסט`) is source, not prose, and
 *     only the engine it belongs to prints it.
 */
export const VALUE = {
  נוסחה: "x^2 + 1",
  נוסחה_בשורה: "x^2 + 1",
  תמונה: "",
  כלול: (index) => `part-${index}`,
  // An escape block is printed verbatim by the engine it names, so the sample
  // has to be valid in that engine's own text mode: `x^2` is TeX math, and a
  // document that prints it outside math stops the build.
  לטך: "\\textbf{x}",
  קונטקסט: "{\\bf x}",
};

/** The engines, by the name `ksav --engine` takes. Typst is the reference. */
const ENGINES = [
  { id: "typst", name: "Typst", tex: false },
  { id: "latex", name: "LuaLaTeX", tex: true, bin: "lualatex" },
  { id: "context", name: "ConTeXt", tex: true, bin: "context" },
];

// ---------------------------------------------------------------- the generator

const SEED_ENV = process.env.KSAV_GRAMMAR_SEED || "";
export const SEED = SEED_ENV === "random" ? (Math.random() * 2 ** 31) >>> 0 : Number(SEED_ENV) || 372;
/** Documents per engine. 24 per push; 2000 is the nightly walk. */
export const COUNT = Number(process.env.KSAV_GRAMMAR) || 24;
/** How many documents the pool is split across for the guaranteed cover. */
export const COVER = Math.min(COUNT, 12);

/** A string, as a 32-bit seed (FNV-1a), so each engine's pool is shuffled differently. */
function hashString(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32, the same generator `explore.mjs` uses: seedable and identical everywhere. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A word of Hebrew letters only: no digits, so no bidi reordering inside it. */
const HEB = "אבגדהוזחטיכלמנסעפצקרשת";
export function witnessOf(n) {
  const a = n % HEB.length;
  const b = Math.floor(n / HEB.length) % HEB.length;
  const c = Math.floor(n / (HEB.length * HEB.length)) % HEB.length;
  return `עד${HEB[a]}${HEB[b]}${HEB[c]}`;
}

/** Does a `|` at `at` in `insert` sit inside a string literal (odd quotes before it)? */
export function caretInString(insert, at) {
  return insert.slice(0, at).split('"').length % 2 === 0;
}

/**
 * One shape from the registry, with its caret filled, and whether the witness
 * placed in it is expected to reach the page.
 */
export function shapeOf(cmd, witness, index) {
  const insert = cmd.insert;
  const at = insert.indexOf("|");
  if (at < 0) return { text: insert, prints: false };
  const value = VALUE[cmd.he];
  const filled = typeof value === "function" ? value(index) : (value ?? witness);
  const text = insert.slice(0, at) + filled + insert.slice(at + 1);
  const prints = value === undefined && !caretInString(insert, at);
  return { text, prints };
}

export function shuffle(list, rng) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * `COUNT` well-formed documents for one engine, seeded and replayable.
 *
 * Every document is a plain sentence, its commands each on their own paragraph,
 * and a closing sentence. The witnesses are Hebrew words the document was
 * given; the page must print them. Document `i` carries `order[i],
 * order[i + COVER], …` so the first `COVER` documents cover the whole pool, plus
 * one shape drawn from the seeded generator — the random part of the walk.
 */
export function generate(engineId, count, seed) {
  const pool = COMMANDS.filter((c) => supportOf(c.he, engineId) !== "refused");
  if (pool.length === 0) throw new Error(`grammarwalk: ${engineId} supports no command at all`);
  const rngSeed = (seed ^ hashString(engineId)) >>> 0;
  const order = shuffle(pool, seeded(rngSeed));
  const cover = Math.min(count, COVER);
  const docs = [];
  let witnessIndex = 0;
  for (let i = 0; i < count; i++) {
    const rng = seeded((rngSeed + i * 2246822519) >>> 0);
    const shapes = [];
    for (let k = i; k < order.length; k += cover) shapes.push(order[k]);
    shapes.push(order[Math.floor(rng() * order.length)]);
    const open = witnessOf(witnessIndex++);
    const close = witnessOf(witnessIndex++);
    const expected = [open, close];
    const blocks = [`${open} שורת פתיחה במסמך המדקדק.`];
    for (const cmd of shapes) {
      const witness = witnessOf(witnessIndex++);
      const { text, prints } = shapeOf(cmd, witness, i);
      if (prints) expected.push(witness);
      blocks.push(text);
      // A running head or foot replaces the previous one on the same page; a
      // page break gives each command a page of its own so its witness prints.
      if (cmd.he === "כותרת_עליונה" || cmd.he === "כותרת_תחתונה") blocks.push("#מעבר_עמוד");
    }
    // Collected notes (section bands and endnotes) print where their apparatus
    // is called, not where they are collected. Call it once at the end so the
    // document is complete and their witness words reach the page.
    const names = new Set(shapes.map((c) => c.he));
    if ([...names].some((n) => n === "מדור_בדרגה" || /^מדור_[אבגדהוז]$/u.test(n))) {
      blocks.push("#הערות_מדורגות()");
    }
    if (names.has("הערתסיום")) blocks.push("#הערות_בסוף()");
    blocks.push(`${close} שורת סיום במסמך המדקדק.`);
    docs.push({
      index: i,
      commands: shapes.map((c) => c.he),
      expected,
      body: `${blocks.join("\n\n")}\n`,
    });
  }
  return { pool, docs };
}

// ---------------------------------------------------------------- the printed page

/** The two readings of a list of printed runs: content order and each run reversed. */
function readings(runs) {
  const flat = runs.map((r) => r.text ?? "").join("");
  const rev = runs.map((r) => [...(r.text ?? "")].reverse().join("")).join("");
  return [flat, rev];
}

const reverse = (s) => [...s].reverse().join("");

/** Is `word` on the page in either reading (Typst stores a Hebrew run reversed sometimes)? */
function printed(haystacks, word) {
  const r = reverse(word);
  return haystacks.some((h) => h.includes(word) || h.includes(r));
}

/** The printed page's pages as two readings, from Typst's `pages_text`. */
function typstReadings(pagesText) {
  const lines = (pagesText ?? []).flatMap((page) => (page ?? []).map((l) => l.text ?? ""));
  return [lines.join("\n"), lines.map(reverse).join("\n")];
}

/** The printed page's pages as two readings, from a PDF's runs (`readPdf`). */
function pdfReadings(pages) {
  const flat = [];
  const rev = [];
  for (const page of pages) {
    for (const run of page) {
      flat.push(run.text ?? "");
      rev.push(reverse(run.text ?? ""));
    }
  }
  return [flat.join(""), rev.join("")];
}

/** `#` followed by a letter is a command name on the page: source syntax printed. */
const SOURCE_SYNTAX = /#[\u0590-\u05FFA-Za-z_]/u;

// ---------------------------------------------------------------- the build

function binary() {
  return engineBinary();
}

/** Is `bin` on the PATH? Scanned directly, so no `sh` is needed on Windows. */
function onPath(bin) {
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) if (existsSync(path.join(dir, bin + ext))) return true;
  }
  return false;
}

/** Shared with `engines.mjs`: the TeX engines' format caches are minutes to make. */
const SHARED = path.join(tmpdir(), "ksav-rules-tex");

/** Build one document with one TeX engine through the binary, and read its PDF. */
function buildTex(bin, spec, doc, work) {
  const out = path.join(work, `${spec.id}-${doc.index}`);
  mkdirSync(out, { recursive: true });
  const file = path.join(out, `g${doc.index}.ksav`);
  writeFileSync(
    file,
    JSON.stringify({ format: "ksav-document", title: `g${doc.index}`, body: doc.body, config: { dir: "rtl" } }),
  );
  mkdirSync(SHARED, { recursive: true });
  const done = spawnSync(bin, [file, out, "--engine", spec.id], {
    encoding: "utf8",
    env: { ...process.env, TMPDIR: SHARED, XDG_CACHE_HOME: SHARED },
    timeout: 20 * 60_000,
  });
  const pdf = path.join(out, `g${doc.index}.pdf`);
  if (done.status !== 0 || !existsSync(pdf)) {
    const said = `${done.stderr ?? ""}${done.stdout ?? ""}`.trim().split("\n").slice(-3).join(" / ");
    return { failed: `${spec.name} did not build (exit ${done.status}): ${said.slice(0, 300)}` };
  }
  return { pages: readPdf(pdf) };
}

/** `ksav report --engine E` over one document holding every command E refuses. */
function refusedReport(bin, spec, work) {
  const refused = COMMANDS.filter((c) => supportOf(c.he, spec.id) === "refused");
  if (refused.length === 0) return { ok: true, detail: "no command is refused by this engine's table" };
  const lines = [];
  for (const cmd of refused) {
    const { text } = shapeOf(cmd, "", 0);
    // A palette snippet for a list item or a table cell is written inside its
    // container without a `#`; at the top level of this document it needs one,
    // or it is prose and nothing refuses it.
    const call = text.startsWith("#") ? text : `#${text}`;
    for (const line of call.split("\n")) lines.push(line);
    lines.push("");
  }
  const body = `${lines.join("\n")}\n`;
  const total = body.split("\n").length;
  const file = path.join(work, `refused-${spec.id}.ksav`);
  writeFileSync(file, JSON.stringify({ format: "ksav-document", title: `refused-${spec.id}`, body, config: { dir: "rtl" } }));
  const done = spawnSync(bin, ["report", file, "--engine", spec.id], { encoding: "utf8", timeout: 120_000 });
  const said = `${done.stdout ?? ""}\n${done.stderr ?? ""}`;
  const escaped = file.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const reported = [...said.matchAll(new RegExp(`^\\s*${escaped}:(\\d+): refused:`, "gmu"))].map((m) => Number(m[1]));
  const bad = reported.filter((n) => !(n >= 1 && n <= total));
  const ok = done.status === 1 && reported.length >= refused.length && bad.length === 0;
  return {
    ok,
    detail: `exit ${done.status}, ${reported.length} refused line(s) for ${refused.length} refused command(s)` +
      (bad.length ? `; lines outside the ${total}-line document: ${bad.slice(0, 3).join(",")}` : "") +
      (ok ? "" : `; said: ${said.trim().split("\n").slice(0, 3).join(" / ").slice(0, 240)}`),
  };
}

// ---------------------------------------------------------------- the run

async function main() {
const bin = binary();
if (!bin) {
  console.log("✗ grammarwalk: no ksav release binary (cargo build --release in ksav/engine)");
  process.exit(REQUIRED ? 1 : 0);
}
// A missing TeX engine skips that engine, not the reference one: the Typst
// walk needs nothing but the binary and still has to run on a machine without
// the flake's `tex` shell. `KSAV_REQUIRE_TEX` turns the skip into a failure.
const measured = ENGINES.filter((spec) => {
  if (!spec.tex || onPath(spec.bin)) return true;
  console.log(`- grammarwalk: ${spec.name} not measured here — no ${spec.bin} on the PATH (the flake's \`tex\` shell has both)`);
  return false;
});
if (measured.length < ENGINES.length && REQUIRED_TEX) process.exit(1);
const engine = await engineServer();
if (!engine) {
  console.log("✗ grammarwalk: the engine server did not start");
  process.exit(REQUIRED ? 1 : 0);
}

const work = mkdtempSync(path.join(tmpdir(), "ksav-grammarwalk-"));
const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id, ok, detail });
  if (ok) console.log(`  ✓ ${id}`);
};
const show = (xs) => xs.slice(0, 3).join("; ") + (xs.length > 3 ? ` (+${xs.length - 3} more)` : "");

console.log(
  `grammarwalk: seed ${SEED}, ${COUNT} documents per engine over ${COMMANDS.length} registry commands; ` +
    `replay with KSAV_GRAMMAR_SEED=${SEED} KSAV_GRAMMAR=${COUNT}`,
);

for (const spec of measured) {
  const { pool, docs } = generate(spec.id, COUNT, SEED);
  const builds = [];
  const witnesses = [];
  const syntax = [];
  const seen = new Set();
  const covered = () => pool.every((c) => seen.has(c.he));

  /** Ask one built document's printed pages for the promises, and note what it proved. */
  const verify = (doc, pageReadings) => {
    const where = `doc ${doc.index} [${doc.commands.join(" ")}]`;
    for (const word of doc.expected) {
      if (!printed(pageReadings, word)) witnesses.push(`${where}: ${word} is not on the page`);
    }
    for (const h of pageReadings) {
      const m = h.match(SOURCE_SYNTAX);
      if (m) syntax.push(`${where}: ${JSON.stringify(h.slice(Math.max(0, h.indexOf(m[0]) - 20), h.indexOf(m[0]) + 24))}`);
    }
  };

  if (spec.id === "typst") {
    // The reference engine compiles every generated document, through the one
    // server: `pages_text` is the printed page in reading order (#442's service).
    for (const doc of docs) {
      const where = `doc ${doc.index} [${doc.commands.join(" ")}]`;
      let answer;
      try {
        const r = await fetch(`${engine.url}/compile`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ body: doc.body, dir: "rtl", want_text: true }),
          signal: AbortSignal.timeout(120_000),
        });
        answer = await r.json();
      } catch (e) {
        builds.push(`${where}: ${String(e.message ?? e).slice(0, 120)}`);
        continue;
      }
      if (answer.ok !== true) {
        const diags = (answer.diagnostics ?? []).filter((d) => d.severity === "error");
        const lines = doc.body.split("\n").length;
        const named = diags.length > 0 && diags.every((d) => Number.isInteger(d.line) && d.line >= 1 && d.line <= lines + 1);
        builds.push(
          `${where}: ${named ? "refused with a line" : "refused with no line"}` +
            (diags[0] ? ` ${diags[0].line}:${diags[0].column} ${String(diags[0].message).slice(0, 90)}` : ""),
        );
        continue;
      }
      for (const he of doc.commands) seen.add(he);
      verify(doc, typstReadings(answer.pages_text));
    }
  } else {
    // The TeX engines build the **cover**: documents in order until every command
    // the table says they print has occurred in a built document. Constant cost at
    // any KSAV_GRAMMAR; a failed build leaves its commands uncovered, so the loop
    // keeps going and the coverage rule is what says when it never arrived.
    for (const doc of docs) {
      if (covered()) break;
      const built = buildTex(bin, spec, doc, work);
      if (built.failed) {
        builds.push(`doc ${doc.index} [${doc.commands.join(" ")}]: ${built.failed}`);
        continue;
      }
      for (const he of doc.commands) seen.add(he);
      verify(doc, pdfReadings(built.pages));
    }
  }

  record(`grammarwalk · ${spec.id} · every generated document builds`, builds.length === 0, show(builds));
  record(`grammarwalk · ${spec.id} · the printed text is the text it was given`, witnesses.length === 0, show(witnesses));
  record(`grammarwalk · ${spec.id} · no source syntax is printed`, syntax.length === 0, show(syntax));
  const missing = pool.filter((c) => !seen.has(c.he)).map((c) => c.he);
  record(
    `grammarwalk · ${spec.id} · every command its table says it prints occurred`,
    missing.length === 0,
    `${missing.length} of ${pool.length} never built: ${missing.slice(0, 12).join(" ")}`,
  );
  const refused = refusedReport(bin, spec, work);
  record(`grammarwalk · ${spec.id} · a command it refuses is refused with a line`, refused.ok, refused.detail);
}

engine.stop();
if (process.env.KSAV_RULES_KEEP) console.log(`kept: ${work}`);
else rmSync(work, { recursive: true, force: true });

const EXPECTED_RESULTS = measured.length * 5;
const verdict = judge("grammarwalk", results, { complete: results.length === EXPECTED_RESULTS });
process.exitCode = verdict ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
