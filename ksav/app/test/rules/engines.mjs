// One real corpus through every engine, compared from the PDFs (#358).
//
//   node test/rules/engines.mjs              all of it
//   node test/rules/engines.mjs <filter>     the results whose id contains it
//
// # Why
//
// On 2026-12-08 a minute in the app found five engine bugs that CI had passed:
// numbered headings in both TeX writers (#354), a tofu box on every imported
// note (#355), ConTeXt's 16 pages against Typst's 11 (#356), a nested Org
// footnote left as literal text (#353), and a ConTeXt build that blames a
// missing LuaLaTeX (#357). The tests had all been written against clean,
// hand-made fixtures, and none compared one engine with another. Real
// documents carry what hand-made ones do not, such as an RLM at the start of
// every note or a footnote cited inside another footnote's text.
//
// # What it does
//
// Every document in CORPUS is imported the way the app imports it (the Org
// reader, `src/org.ts`). It is then built by every engine in ENGINES with the
// real `ksav` binary, and every RULE is asked of every PDF. Typst is the
// reference, because it is the engine the app previews with. Documents,
// engines and rules are all tables (#32): a new document or a new rule adds a
// row, not a test.
//
// Then the binary is run once per TeX engine with no TeX anywhere it looks,
// and the message has to name the engine that was asked for (#357).
//
// A rule that fails is either listed in `expected.mjs` under its issue, or
// it is red. See that file for the three-way verdict.
//
// Needs: the release binary (`cargo build --release` in `engine/`) and a TeX
// Live with LuaLaTeX and ConTeXt on the PATH, which is the flake's `tex` shell,
// or `nix build .#texlive`. Without TeX it says so and stops, and it fails when
// `KSAV_REQUIRE_TEX` is set, which is what CI sets.

import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readPdf } from "./pdf.mjs";
import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "../..");
const KSAV = path.resolve(APP, "..");
const REPO = path.resolve(KSAV, "..");
const FILTER = process.argv[2] ?? "";

// ---- the tables ---------------------------------------------------------

/**
 * The corpus: real documents, one per shape that breaks something (#365).
 *
 * The table lives in `corpus.mjs`, because the folder, the page saying what each
 * document is for (`corpus/SOURCES.md`) and the size budget are one thing, and
 * three files cannot be allowed to disagree about it. `KSAV_CORPUS_DIR` swaps
 * the population for a whole bale without touching this file.
 *
 * Two documents were enough to find five engine bugs that no hand-made fixture
 * had (#353, #355, #356, #357, #361). The ceiling on what these rules can find
 * is this table, not the rules.
 */
const CORPUS = corpus();

/** The engines, by the name `--engine` takes. The first is the reference. */
const ENGINES = [
  { id: "typst", name: "Typst", tex: false },
  { id: "latex", name: "LuaLaTeX", tex: true },
  { id: "context", name: "ConTeXt", tex: true },
];

/**
 * What every engine's PDF has to show. Each rule gets the measured PDF, the
 * reference's (Typst's), and the source's own facts, and answers
 * `{ ok, detail }`.
 */
const RULES = [
  {
    name: "every glyph is in its font",
    // A `.notdef` drawn is the box a reader sees. ConTeXt drops a character
    // its font lacks rather than drawing the box, so its log is read as well,
    // leaving out format controls (an RLM has nothing to draw).
    test: (m) => {
      const lost = m.notdef + m.logMissing.length;
      return {
        ok: lost === 0,
        detail: `${m.notdef} .notdef glyph(s) drawn` + (m.logMissing.length ? `; the log lacks ${m.logMissing.join(" ")}` : ""),
      };
    },
  },
  {
    name: "page count is within reach of Typst's",
    // Engines differ in line breaking, so equal is too much to ask. A fifth
    // either way (and at least two pages) is what a reader would call the same
    // book; ConTeXt's 16 against 11 is not.
    test: (m, ref) => {
      const reach = Math.max(2, Math.round(ref.pages * 0.2));
      return { ok: Math.abs(m.pages - ref.pages) <= reach, detail: `${m.pages} pages; Typst ${ref.pages} (±${reach})` };
    },
  },
  {
    name: "every heading is printed",
    test: (m, ref, src) => {
      const lost = src.headings.filter((h) => !m.findHeading(h));
      return { ok: lost.length === 0, detail: `${src.headings.length - lost.length}/${src.headings.length}; missing: ${lost.map((h) => h.text).join(", ")}` };
    },
  },
  {
    name: "headings are not numbered",
    // The document names its own headings (משנה א), and Typst prints them as
    // written; a "1.1" in front of one is a number nobody asked for. So a
    // heading counts as numbered when a number stands against it here and not
    // in Typst's PDF, which keeps a note's marker beside a heading, or a
    // heading that is itself a number, from being taken for one.
    test: (m, ref, src) => {
      const numbered = src.headings.filter((h) => m.findHeading(h)?.number && !ref.findHeading(h)?.number);
      return { ok: numbered.length === 0, detail: `numbered: ${numbered.map((h) => `${m.findHeading(h).number} ${h.text}`).join(", ")}` };
    },
  },
  {
    name: "each heading level has its own size, above the body's",
    test: (m, ref, src) => {
      const sizes = new Map();
      for (const h of src.headings) {
        const f = m.findHeading(h);
        if (f) sizes.set(h.level, Math.max(sizes.get(h.level) ?? 0, f.size));
      }
      const levels = [...sizes.keys()].sort();
      const flat = levels.filter((l) => sizes.get(l) <= m.body + 0.1);
      const merged = levels.slice(1).filter((l, i) => sizes.get(l) >= sizes.get(levels[i]) - 0.1);
      return {
        ok: !flat.length && !merged.length,
        detail: `body ${m.body}pt; ` + levels.map((l) => `level ${l} ${sizes.get(l)}pt`).join(", "),
      };
    },
  },
  {
    name: "every note is printed",
    test: (m, ref, src) => {
      const lost = src.notes.filter((n) => !m.has(n));
      return { ok: lost.length === 0, detail: `${src.notes.length - lost.length}/${src.notes.length}; first missing: ${lost[0] ?? ""}` };
    },
  },
  {
    name: "no source syntax is printed",
    test: (m) => {
      // Typst's text comes out in visual order, so a right-to-left line holds
      // `[fn:36]` as `]36:nf[`, and Typst sets the brackets as runs of their
      // own, so the label is looked for without them.
      const leaks = m.raw.match(/fn:[^\s\]]+|[^\s\[]+:nf|#[\u05d0-\u05ea_]+\[|\[[\u05d0-\u05ea_]+#/g) ?? [];
      return { ok: leaks.length === 0, detail: leaks.slice(0, 5).join(" ") };
    },
  },
];

// ---- the source ---------------------------------------------------------

/** Hebrew and Latin letters only: what survives any engine's text order. */
const letters = (s) => s.normalize("NFD").replace(/[^א-תA-Za-z]/g, "");
const reverse = (s) => [...s].reverse().join("");

/** Every `#name[...]` call in a .ksav, with its bracketed text. */
function calls(ksav, name) {
  const out = [];
  const open = `#${name}[`;
  for (let i = ksav.indexOf(open); i >= 0; i = ksav.indexOf(open, i + 1)) {
    let depth = 0,
      j = i + open.length - 1;
    for (; j < ksav.length; j++) {
      if (ksav[j] === "[") depth++;
      else if (ksav[j] === "]" && --depth === 0) break;
    }
    out.push(ksav.slice(i + open.length, j));
  }
  return out;
}

/** The facts a document's source states, which each PDF is held to. */
function factsOf(ksav) {
  const headings = [];
  for (const level of [1, 2, 3, 4, 5, 6])
    for (const text of calls(ksav, `כותרת${level}`)) {
      const plain = text.replace(/#[^\[\s]+\[[\s\S]*\]/g, "");
      if (letters(plain).length >= 2) headings.push({ level, text: plain.trim(), key: letters(plain) });
    }
  // A note is found by the first letters of its own text, before any note
  // nested in it. Twelve letters is unique in this corpus and short enough to
  // stay on one line in every engine.
  const notes = calls(ksav, "הערה")
    .map((t) => letters(t.replace(/#[^\[\s]+\[[\s\S]*\]/g, "")).slice(0, 12))
    .filter((k) => k.length >= 6);
  return { headings, notes };
}

// ---- the build ----------------------------------------------------------

function binary() {
  const release = path.join(KSAV, "engine/target/release/ksav");
  if (existsSync(release)) return release;
  const found = spawnSync("sh", ["-c", "command -v ksav"], { encoding: "utf8" }).stdout.trim();
  return found || null;
}

function onPath(bin) {
  return spawnSync("sh", ["-c", `command -v ${bin}`], { encoding: "utf8" }).status === 0;
}

/**
 * The TeX engines keep their work under `$TMPDIR/ksav-tex/<engine>-<hash>`,
 * beside format caches that take minutes to make. One `TMPDIR` kept between
 * runs keeps the caches warm, and the build that has just run is the one whose
 * log is newest. (The folders are left to the engine to make: it makes
 * ConTeXt's file database only when it makes the folder.)
 */
const SHARED = path.join(tmpdir(), "ksav-rules-tex");
function newestLog(engine) {
  const root = path.join(SHARED, "ksav-tex");
  if (!existsSync(root)) return "";
  const logs = readdirSync(root)
    .filter((d) => d.startsWith(`${engine}-`))
    .map((d) => path.join(root, d, "document.log"))
    .filter((f) => existsSync(f))
    .sort((x, y) => statSync(y).mtimeMs - statSync(x).mtimeMs);
  return logs.length ? readFileSync(logs[0], "utf8") : "";
}

/** Characters a ConTeXt log says its fonts lack, format controls left out. */
function logMissing(log) {
  const chars = new Set();
  for (const m of log.matchAll(/char (\S+) \(U\+0*([0-9A-F]+)\) in font .*: missing/g)) {
    const ch = String.fromCodePoint(parseInt(m[2], 16));
    if (!/\p{Cf}/u.test(ch)) chars.add(`U+${m[2]}`);
  }
  return [...chars];
}

/** Build one document with one engine and measure the PDF. */
function measure(bin, ksavFile, engine, work) {
  const out = path.join(work, engine.id);
  mkdirSync(out, { recursive: true });
  const tmp = engine.tex ? SHARED : work;
  mkdirSync(tmp, { recursive: true });
  const done = spawnSync(bin, [ksavFile, out, "--engine", engine.id], {
    encoding: "utf8",
    env: { ...process.env, TMPDIR: tmp },
    timeout: 20 * 60_000,
  });
  const pdf = path.join(out, path.basename(ksavFile, ".ksav") + ".pdf");
  if (done.status !== 0 || !existsSync(pdf)) return { failed: `${engine.name} did not build: ${(done.stderr || done.stdout || "").trim().split("\n").slice(-3).join(" / ")}` };
  return summarise(readPdf(pdf), engine.id === "context" ? logMissing(newestLog(engine.id)) : []);
}

/** What the rules ask about, from the PDF's pages. */
function summarise(pages, missing) {
  const glyphsAt = new Map();
  let notdef = 0;
  const chars = []; // [char, size], letters/digits/dots only, in content order
  let raw = "";
  for (const page of pages) {
    for (const r of page) {
      notdef += r.notdef;
      glyphsAt.set(r.size, (glyphsAt.get(r.size) ?? 0) + r.glyphs);
      raw += r.text;
      for (const ch of r.text.normalize("NFD")) if (/[א-תA-Za-z0-9.]/.test(ch)) chars.push([ch, r.size]);
    }
    raw += "\n";
  }
  const body = [...glyphsAt].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  const text = chars.map((c) => c[0]).join("");
  const plain = letters(text);
  const plainRev = reverse(plain);
  // Where each letter of `plain` sits in `chars`, to read sizes and neighbours.
  const at = [];
  chars.forEach((c, i) => /[א-תA-Za-z]/.test(c[0]) && at.push(i));
  const cache = new Map();
  /** A heading's printed size, and the number standing against it if any. */
  const findHeading = (h) => {
    if (cache.has(h.key)) return cache.get(h.key);
    let found = null;
    for (const [hay, flip] of [
      [plain, false],
      [plainRev, true],
    ]) {
      for (let k = hay.indexOf(h.key); k >= 0; k = hay.indexOf(h.key, k + 1)) {
        const span = flip ? [plain.length - k - h.key.length, plain.length - k] : [k, k + h.key.length];
        const first = at[span[0]],
          last = at[span[1] - 1];
        const size = Math.max(...chars.slice(first, last + 1).map((c) => c[1]));
        // The number set at the heading's own size, right against it.
        const sameSize = (c) => c && /[0-9.]/.test(c[0]) && Math.abs(c[1] - size) < 0.1;
        let a = first,
          b = last;
        while (sameSize(chars[a - 1])) a--;
        while (sameSize(chars[b + 1])) b++;
        const digits = (x) => x.map((c) => c[0]).join("").replace(/^\.+|\.+$/g, "");
        const number = /\d/.test(digits(chars.slice(a, first))) ? digits(chars.slice(a, first)) : /\d/.test(digits(chars.slice(last + 1, b + 1))) ? digits(chars.slice(last + 1, b + 1)) : null;
        // The first copy set above the body is the heading; failing that, the
        // first copy at all (a heading set at body size is still a heading).
        if (!found || (found.size <= body + 0.1 && size > body + 0.1)) found = { size, number };
        if (size > body + 0.1) break;
      }
      if (found) break;
    }
    cache.set(h.key, found);
    return found;
  };
  return {
    pages: pages.length,
    notdef,
    logMissing: missing,
    body,
    raw,
    findHeading,
    has: (key) => plain.includes(key) || plainRev.includes(key),
  };
}

// ---- run ----------------------------------------------------------------

async function importer() {
  const out = path.join(APP, ".tmp-test", "rules-org.mjs");
  await build({ entryPoints: [path.join(APP, "src/org.ts")], outfile: out, bundle: true, format: "esm", platform: "node", logLevel: "error" });
  return (await import(pathToFileURL(out).href)).fromOrg;
}

const results = [];
const record = (id, { ok, detail }) => {
  if (FILTER && !id.includes(FILTER)) return;
  results.push({ id, ok, detail });
  if (ok) console.log(`  ✓ ${id}`);
};

const bin = binary();
const require = !!process.env.KSAV_REQUIRE_TEX;
const missing = ["lualatex", "context"].filter((b) => !onPath(b));
if (!bin) {
  console.log("✗ no ksav binary: build it with `cargo build --release` in ksav/engine");
  process.exit(1);
}
if (missing.length) {
  console.log(`- not measured here: no ${missing.join(" or ")} on the PATH (the flake's \`tex\` shell has both)`);
  process.exit(require ? 1 : 0);
}

const fromOrg = await importer();
const work = mkdtempSync(path.join(tmpdir(), "ksav-engines-"));
console.log(`engines: ${CORPUS.length} documents × ${ENGINES.length} engines × ${RULES.length} rules, with ${bin}`);

for (const doc of CORPUS) {
  const { body: text, dir: direction } = fromOrg(readFileSync(doc.org, "utf8"));
  record(`engines · ${doc.name} · import · no Org syntax is left`, {
    ok: !/\[fn:[^\]]*\]/.test(text),
    detail: (text.match(/\[fn:[^\]]*\]/g) ?? []).join(" "),
  });
  const dir = path.join(work, doc.name);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${doc.name}.ksav`);
  // Saved the way the app saves an import: the direction it read off the text
  // goes on the document's page setup, not into the body.
  writeFileSync(file, JSON.stringify({ format: "ksav-document", title: doc.name, body: text, config: { dir: direction } }));
  const src = factsOf(text);
  const measured = new Map(ENGINES.map((e) => [e.id, measure(bin, file, e, dir)]));
  const ref = measured.get(ENGINES[0].id);
  for (const e of ENGINES) {
    const m = measured.get(e.id);
    // A build that fails is one failure, not one per rule: the rules have
    // nothing to measure, and they come back on their own once it builds.
    record(`engines · ${doc.name} · ${e.id} · builds`, { ok: !m.failed, detail: m.failed ?? "" });
    if (m.failed) continue;
    for (const rule of RULES) {
      const id = `engines · ${doc.name} · ${e.id} · ${rule.name}`;
      if (ref.failed) record(id, { ok: false, detail: `no Typst PDF to compare with: ${ref.failed}` });
      else record(id, rule.test(m, ref, src));
    }
  }
}

// The engines absent: every message about a missing engine names the engine
// that was asked for (#357, and #360's rule for engine messages). The binary
// looks on the PATH and in its own TeX folder under the home directory, so
// both are emptied.
{
  const empty = mkdtempSync(path.join(tmpdir(), "ksav-noengine-"));
  const doc = path.join(empty, "doc.ksav");
  writeFileSync(doc, "#כותרת1[שלום]\nעולם\n");
  for (const e of ENGINES.filter((x) => x.tex)) {
    const others = ENGINES.filter((x) => x.tex && x !== e).map((x) => x.name);
    const done = spawnSync(bin, [doc, path.join(empty, e.id), "--engine", e.id], {
      encoding: "utf8",
      env: { PATH: path.join(empty, "bin"), HOME: empty, XDG_DATA_HOME: path.join(empty, "data"), TMPDIR: empty, LANG: "C.UTF-8" },
    });
    const said = `${done.stderr}${done.stdout}`.trim();
    record(`engines · no TeX · ${e.id} · the build fails and says so`, { ok: done.status !== 0 && said.length > 0, detail: `exit ${done.status}: ${said}` });
    record(`engines · no TeX · ${e.id} · the message names the engine that was asked for`, {
      ok: said.includes(e.name) && !others.some((o) => said.includes(o)),
      detail: `asked for ${e.name}; said: ${said}`,
    });
  }
  rmSync(empty, { recursive: true, force: true });
}

if (process.env.KSAV_RULES_KEEP) console.log(`kept: ${work}`);
else rmSync(work, { recursive: true, force: true });
process.exit(judge("engines", results, { complete: !FILTER }) ? 1 : 0);
