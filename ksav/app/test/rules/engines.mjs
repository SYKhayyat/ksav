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

// # mutants: the check goes red when —
//
// Verified 2026-12-14 on a three-document corpus (avodah-zarah, gittin,
// sikkum through `KSAV_CORPUS_DIR`), each against the unmutated run of the
// same corpus. Not in `test/mutants.mjs`: one run is a TeX build of every
// document in three engines.
//
//   1. the page a note is anchored on is read one page off: red, and judge
//      reports "passes, but" for #386 and #387 — their checks were measuring
//      the anchor, so moving it moved them;
//   2. a note is counted as printed twice: new breaks in every engine;
//   3. heading numbering is ignored: "passes, but #354";
//   4. `pagesOf` finds nothing: new breaks in every engine.
//
// The break rule ("notes break across pages where Typst's do"), verified the
// same day on `synth-long-note` alone:
//
//   5. the engine under test is read as breaking no note (`mine = 0`): red,
//      "0 note(s) run onto the next page; Typst 2". Before that document it
//      survived. Typst splits no note in any real document it builds (sikkum's
//      101 long notes and the perek's 41 each sit whole on one page, and
//      biurim-tos does not build, #378), so the rule had nothing to judge.
//
// The empty-page rule ("no page is empty but for its number"), the same day on
// `synth-long-note`:
//
//   6. no page is ever counted as empty (`empty = []`): red, "passes, but
//      #397 says it fails", where ConTeXt's last two pages hold only their
//      numbers.
//
// The marker rule ("every note's marker reaches the page at its entry", #370)
// and the two knob blocks (#370) — the same `# mutants:` declaration:
//
//   7. a marker line is read from the note body's commonest size but the marker
//      threshold is taken from the document's (`body * 0.9`): red with extra
//      "marked" lines in note-heavy avodah-zarah, whose commonest size is the
//      note's (10.2pt), not the body's;
//   8. `Headings::unknown` answers nothing, so a TeX writer stores what it
//      knows and ignores `טיפא_שגיאה`: red, both TeX engines build the unknown
//      knob document instead of refusing it;
//   9. the height-in-lines block compares `שורות(2)` with itself instead of
//      `lines(2)`: red if the alias and the Hebrew name ever stop being one
//      height.

import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { engineBinary } from "./engine.mjs";
import { readPdf } from "./pdf.mjs";
import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";
import { engineServer } from "./engine.mjs";
import { formatsFor } from "./formats.mjs";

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
    name: "no page is empty but for its number",
    // Six pages of text and then two with nothing but their numbers (#397):
    // every word was printed, so no other rule saw it, and the page count only
    // did because the book was short. A document may ask for a blank page, so
    // Typst's empty pages are allowed; any more are the engine's own.
    test: (m, ref) => ({
      ok: m.empty.length <= ref.empty.length,
      detail: `empty: ${m.empty.length ? `page ${m.empty.join(", ")}` : "none"}; Typst ${ref.empty.length ? `page ${ref.empty.join(", ")}` : "none"}`,
    }),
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
    // Its own size, not one above the body's: the sizes are the writer's to set
    // per level, and the shipped level 5 is the body's size, told apart by its
    // weight (#468). The next rule holds the TeX writers to Typst's sizes.
    name: "each heading level has its own size",
    test: (m, ref, src) => {
      const sizes = levelSizes(m, src);
      const levels = [...sizes.keys()].sort();
      const merged = levels.slice(1).filter((l, i) => sizes.get(l) >= sizes.get(levels[i]) - 0.1);
      return {
        ok: !merged.length,
        detail: `body ${m.body}pt; ` + levels.map((l) => `level ${l} ${sizes.get(l)}pt`).join(", "),
      };
    },
  },
  {
    name: "each heading level is the size Typst sets it",
    // The preview is Typst's, so the size a level was approved at is Typst's
    // (#361): both TeX writers once took their classes' own sizes, and every
    // level printed smaller than the page the writer had looked at.
    test: (m, ref, src) => {
      const mine = levelSizes(m, src),
        typst = levelSizes(ref, src);
      const off = [...typst].filter(([level, size]) => Math.abs((mine.get(level) ?? 0) - size) > 0.2);
      return { ok: off.length === 0, detail: off.map(([level, size]) => `level ${level} ${mine.get(level)}pt; Typst ${size}pt`).join(", ") };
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
    name: "every note starts on its anchor's page or the next",
    // A note's text belongs at the foot of the page its marker is on; a long
    // one may start there and run on, and an engine that cannot fit it may
    // start it overleaf. Never earlier, and never two pages on (#370; #386
    // is Typst leaving a run of headings' notes behind on the page before).
    //
    // Judged over the notes `placedNotes` can place: the anchor and the key
    // both found, once each. That population has to be most of the plain
    // notes, or a reader that finds nothing would pass every document.
    test: (m, ref, src) => {
      const wrong = [];
      let found = 0;
      for (const n of src.placed) {
        const a = m.pagesOf(n.anchor),
          s = m.pagesOf(n.key);
        if (a.length !== 1 || s.length !== 1) continue;
        found++;
        if (s[0] < a[0] || s[0] > a[0] + 1) wrong.push(`${n.key} on p${s[0]}, its anchor on p${a[0]}`);
      }
      const enough = found * 2 >= src.placed.length;
      return {
        ok: enough && wrong.length === 0,
        detail: `${found} of ${src.placed.length} placed notes found` + (enough ? "" : " (fewer than half: the reading, not the engine, is what failed)") + (wrong.length ? `; ${wrong.length} misplaced: ${wrong.slice(0, 3).join("; ")}` : ""),
      };
    },
  },
  {
    name: "no note is printed twice",
    // A note's opening letters are unique in the source, so finding them on two
    // pages, or twice on one, is the engine printing it twice (#370).
    test: (m, ref, src) => {
      const twice = src.placed.filter((n) => m.counts(n.key).reduce((x, y) => x + y, 0) > 1);
      return { ok: twice.length === 0, detail: `${src.placed.length} notes counted; twice: ${twice.slice(0, 3).map((n) => `${n.key} on p${m.pagesOf(n.key)}`).join(", ")}` };
    },
  },
  {
    name: "every note's marker reaches the page at its entry",
    // Each note entry opens with its marker, set smaller than the note's own
    // text (the property `apparatus_marks.rs` holds for Typst alone, #370). The
    // population is the notes whose opening twelve letters occur once in the
    // source, so the line carrying them is that note's entry and no other's. A
    // note whose entry has no marker is a note a reader cannot find from the
    // text; a marker at the text's own size is not a marker.
    test: (m, ref, src) => {
      const want = src.entryKeys.length;
      if (want === 0) return { ok: true, detail: "no uniquely-worded notes" };
      const { lines, marked, bad } = m.entryMarks;
      const enough = lines * 2 >= want;
      return {
        ok: enough && marked === lines && bad.length === 0,
        detail: `${marked} of ${lines} entry line(s) marked, ${want} unique note(s)` + (enough ? "" : " — fewer than half the notes found, the reading failed") + (bad.length ? `; first: ${bad.slice(0, 2).join("; ")}` : ""),
      };
    },
  },
  {
    name: "notes break across pages where Typst's do",
    // A note too long for what is left of its page starts there and runs on
    // overleaf. An engine that never breaks a note pushes each one whole to a
    // later page and grows the book (#356: ConTeXt's 16 pages against Typst's
    // 11). Breaks fall in different places in different engines, so the count
    // is compared, not the notes: none at all, where Typst breaks some, fails.
    // Judged over `whole`: notes whose first and last words each occur once,
    // anchored or not. A note found only by its anchor cannot say where it ends.
    test: (m, ref, src) => {
      const broken = (x) =>
        src.whole.filter((n) => {
          const s = x.pagesOf(n.key),
            t = x.pagesOf(n.tail);
          return n.length >= 24 && s.length === 1 && t.length === 1 && t[0] > s[0];
        }).length;
      const mine = broken(m),
        typst = broken(ref);
      return { ok: !(typst >= 2 && mine === 0), detail: `${mine} note(s) run onto the next page; Typst ${typst}` };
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

/**
 * The size each heading level prints at: the size most of its headings print
 * at, since one key borrowed from a wrapped line or another level must not make
 * a level look like it has two sizes (#461).
 */
function levelSizes(m, src) {
  const tally = new Map();
  for (const h of src.headings) {
    const f = m.findHeading(h);
    if (!f) continue;
    if (!tally.has(h.level)) tally.set(h.level, new Map());
    const bySize = tally.get(h.level);
    bySize.set(f.size, (bySize.get(f.size) ?? 0) + 1);
  }
  const sizes = new Map();
  for (const [level, bySize] of tally) {
    let best = null,
      count = -1;
    for (const [size, n] of bySize) if (n > count || (n === count && size > best)) [best, count] = [size, n];
    sizes.set(level, best);
  }
  return sizes;
}

// ---- the source ---------------------------------------------------------

/** Hebrew and Latin letters only: what survives any engine's text order. */
const letters = (s) => s.normalize("NFD").replace(/[^א-תA-Za-z]/g, "");
const reverse = (s) => [...s].reverse().join("");

/**
 * The letters a note prints, with its nested notes and command syntax gone.
 * The bracket body stays (`#הדגשה[א]` prints א), a command's parenthesis
 * arguments stay (`#רשימה(פריט[…]…)` prints the items), and structural
 * command words (`פריט`, `תא`, `כותרת_תא`) are not words on the page.
 */
function noteLetters(t) {
  let inner = t;
  for (const nested of calls(inner, "הערה")) inner = inner.replace(`#הערה[${nested}]`, "");
  inner = inner
    .replace(/#[^\s\[\(\]]+\(/gu, "")
    .replace(/#[^\s\[\(\]]+/gu, "")
    .replace(/(?:פריט|תא|כותרת_תא)(?=\[)/gu, "");
  return letters(inner);
}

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
  const seen = new Map();
  // In document order, so the ordinal of a repeated heading text is the order
  // it is printed in: level-by-level collection put a level-5 heading before
  // an earlier level-3 one with the same words.
  for (let i = ksav.indexOf("#כותרת"); i >= 0; i = ksav.indexOf("#כותרת", i + 1)) {
    const m = /^#כותרת([1-6])\[/.exec(ksav.slice(i));
    if (!m) continue;
    const open = i + m[0].length - 1;
    let depth = 0,
      j = open;
    for (; j < ksav.length; j++) {
      if (ksav[j] === "[") depth++;
      else if (ksav[j] === "]" && --depth === 0) break;
    }
    const level = Number(m[1]);
    const text = ksav.slice(open + 1, j);
    // The heading's printed words: its notes go (they print at the foot),
    // and any other command keeps its text — see `placedNotes`.
    let inner = text;
    for (const note of calls(text, "הערה")) inner = inner.replace(`#הערה[${note}]`, "");
    const plain = inner.replace(/#[^\s\[\(\]]+\([^)]*\)/g, "").replace(/#[^\s\[\(\]]+/g, "").replace(/[\[\]]/g, "").replace(/\s+/g, " ");
    if (letters(plain).length >= 2) {
      const key = letters(plain);
      const ordinal = seen.get(key) ?? 0;
      seen.set(key, ordinal + 1);
      headings.push({ level, text: plain.trim(), key, ordinal, hasNote: /#הערה\s*[\[(]/.test(text) });
    }
  }
  const totals = new Map();
  for (const h of headings) totals.set(h.key, (totals.get(h.key) ?? 0) + 1);
  for (const h of headings) h.count = totals.get(h.key);
  // A note is found by the first letters of its own text, before any note
  // nested in it. Twelve letters is unique in this corpus and short enough to
  // stay on one line in every engine.
  const allNotes = calls(ksav, "הערה");
  const notes = allNotes
    .map((t) => noteLetters(t).slice(0, 12))
    .filter((k) => k.length >= 6);
  const allLetters = letters(ksav);
  // A note whose opening letters occur once in the whole source: its entry is
  // the one line that carries them, which is what lets a marker be judged on
  // that line and no other (#370).
  const entryKeys = [...new Set(notes)].filter((k) => allLetters.indexOf(k) === allLetters.lastIndexOf(k));
  const { placed, whole } = placedNotes(ksav);
  return { headings, notes, entryKeys, placed, whole };
}

/**
 * The top-level notes whose place on the page can be judged (#370): each with
 * its anchor (the letters just before its marker), its key (the first twelve
 * letters of its own text) and its tail (the last twelve).
 *
 * Only a note with a **plain** anchor is judged: at least six letters of
 * running text between its marker and the nearest `#`, bracket, parenthesis or
 * line end. A wider anchor would take in command names and code (`פריט` inside
 * `#ממוספרת(…)`) or the end of the note before it, and those are not on the
 * page in that order. Anchor, key and tail must each occur once in the whole
 * source, so finding one on a page cannot mean some other copy. A note whose
 * anchor sits inside another note is left out: its page is its parent's.
 */
function placedNotes(ksav) {
  const OPEN = "#הערה[";
  const out = [];
  let notes = 0; // how many notes the scan is inside
  const stack = []; // per open bracket: whether it opened a note
  for (let i = 0; i < ksav.length; i++) {
    const c = ksav[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (ksav.startsWith(OPEN, i)) {
      if (notes === 0) {
        const before = ksav.slice(0, i);
        const cut = Math.max(...["#", "[", "]", "(", ")", "\n"].map((s) => before.lastIndexOf(s)));
        const anchor = letters(before.slice(cut + 1)).slice(-8);
        const own = calls(ksav.slice(i), "הערה")[0] ?? "";
        // What the note prints: a note inside it prints elsewhere and goes, a
        // command's arguments in parentheses go, and every other command keeps
        // its text and loses only its name. (A greedy `#x[…]` here once ate
        // every note that opens with `#הדגשה[`, which is nearly all of a real
        // perek's, and left the break rule judging nothing.)
        const plain = noteLetters(own);
        out.push({ anchor, key: plain.slice(0, 12), tail: plain.slice(-12), length: plain.length });
      }
      notes++;
      stack.push(true);
      i += OPEN.length - 1;
    } else if (c === "[") stack.push(false);
    else if (c === "]" && stack.pop()) notes--;
  }
  const all = letters(ksav);
  const once = (s) => s.length >= 6 && all.indexOf(s) >= 0 && all.indexOf(s) === all.lastIndexOf(s);
  const marked = out.map((n) => ({ ...n, keyOnce: once(n.key), tailOnce: once(n.tail) }));
  return { placed: marked.filter((n) => once(n.anchor) && n.keyOnce), whole: marked.filter((n) => n.keyOnce && n.tailOnce) };
}

// ---- the build ----------------------------------------------------------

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

/**
 * The TeX engines keep their work under `$XDG_CACHE_HOME/ksav/tex/<engine>-<hash>`
 * (`tex::cache_dir`), beside format caches that take minutes to make. One cache
 * folder kept between runs keeps the caches warm, and the build that has just
 * run is the one whose log is newest. (The folders are left to the engine to make: it makes
 * ConTeXt's file database only when it makes the folder.)
 */
const SHARED = path.join(tmpdir(), "ksav-rules-tex");
function newestLog(engine) {
  const root = path.join(SHARED, "ksav", "tex");
  const logs = readdirSync(root)
    .filter((d) => d.startsWith(`${engine}-`))
    .map((d) => path.join(root, d, "document.log"))
    .filter((f) => existsSync(f))
    .sort((x, y) => statSync(y).mtimeMs - statSync(x).mtimeMs);
  // No log is not a clean log: when the cache moved (#292) this answered "" and
  // the glyph rule passed every ConTeXt build unread (#470).
  if (!logs.length) throw new Error(`no ${engine} log under ${root}: tex::cache_dir and this rule disagree about where TeX works`);
  return readFileSync(logs[0], "utf8");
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

/**
 * How long one build may run before this check stops it and calls it a failure.
 *
 * The live preview has a 20-second layout deadline, but the command-line binary
 * has none, and a layout that does not settle grows its memory without bound:
 * on 2026-12-26 the Typst build of the first corpus document (`siach-shai`,
 * 95 notes) never finished, its process grew past 2 GB in forty seconds, and
 * the latex job's runner was shut down for memory (exit 143) about ninety
 * seconds in — twice in a row, before the check could report anything. A
 * Typst build here normally takes a second or two; thirty seconds is far past
 * any honest build in this corpus and short enough to keep the machine alive,
 * so the failure is reported instead of the runner disappearing.
 *
 * TeX builds keep the longer bound: this check's own ConTeXt cache starts cold
 * and its first format build takes about two minutes on its own.
 */
const TYPST_BUILD_TIMEOUT_MS = 30_000;
const TEX_BUILD_TIMEOUT_MS = 20 * 60_000;

/** Build one document with one engine and measure the PDF. */
function measure(bin, ksavFile, engine, work, src) {
  const out = path.join(work, engine.id);
  mkdirSync(out, { recursive: true });
  const tmp = engine.tex ? SHARED : work;
  mkdirSync(tmp, { recursive: true });
  const timeout = engine.tex ? TEX_BUILD_TIMEOUT_MS : TYPST_BUILD_TIMEOUT_MS;
  const done = spawnSync(bin, [ksavFile, out, "--engine", engine.id], {
    encoding: "utf8",
    env: { ...process.env, TMPDIR: tmp, ...(engine.tex ? { XDG_CACHE_HOME: SHARED } : {}) },
    timeout,
  });
  const pdf = path.join(out, path.basename(ksavFile, ".ksav") + ".pdf");
  if (done.error?.code === "ETIMEDOUT") {
    return { failed: `${engine.name} did not finish within ${timeout / 1000}s, so the build was stopped (a layout that never settles)` };
  }
  if (done.status !== 0 || !existsSync(pdf)) return { failed: `${engine.name} did not build: ${(done.stderr || done.stdout || "").trim().split("\n").slice(-3).join(" / ")}` };
  return summarise(readPdf(pdf), engine.id === "context" ? logMissing(newestLog(engine.id)) : [], src);
}

/** What the rules ask about, from the PDF's pages. */
function summarise(pages, missing, src) {
  const glyphsAt = new Map();
  let notdef = 0;
  const lineAt = new Map();
  pages.forEach((page, p) => pageLines(page).forEach((line, li) => line.runs.forEach((r) => lineAt.set(r, [p, li]))));
  const chars = []; // [char, size, page, line], letters/digits/dots only, in content order
  let raw = "";
  for (const page of pages) {
    for (const r of page) {
      notdef += r.notdef;
      glyphsAt.set(r.size, (glyphsAt.get(r.size) ?? 0) + r.glyphs);
      raw += r.text;
      const at = lineAt.get(r) ?? [0, 0];
      for (const ch of r.text.normalize("NFD")) if (/[א-תA-Za-z0-9.]/.test(ch)) chars.push([ch, r.size, at[0], at[1]]);
    }
    raw += "\n";
  }
  const body = [...glyphsAt].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  const text = chars.map((c) => c[0]).join("");
  const plain = letters(text);
  const plainRev = reverse(plain);
  // A heading is looked for in four readings of the letters, each with the
  // size of every character: the content stream forwards and backwards, and
  // line by line in the TeX engines' logical order and in Typst's visual one,
  // which stores each right-to-left run reversed but writes the runs in
  // reading order, so neither stream reading spells a heading of two runs
  // (#382 was that: "מהו בשר:" printed, and not found).
  const keep = (r, out, page, line) => {
    for (const ch of r.text.normalize("NFD")) if (/[א-תA-Za-z0-9.]/.test(ch)) out.push([ch, r.size, page, line, r.font ?? ""]);
  };
  // A heading long enough to wrap leaves its last words on a line of their
  // own, at the heading's size and face. That line is not a heading of its own:
  // in photography2 the level-2 title "Day 23: … A Focal Length Assignment"
  // wraps onto a line reading "Assignment", which then looks like the level-3
  // heading of that word. A line is such a continuation only when it follows a
  // line in the same size and face and together they are a prefix or suffix of
  // one source heading's letters — two headings about "שומן" and "רבינו יונה"
  // that happen to sit next to each other are still two headings.
  const pageLinesCache = pages.map(pageLines);
  const faceOf = (l) => l.runs.find((x) => Math.abs(x.size - l.size) < 0.1)?.font ?? "";
  const headingKeys = (src?.headings ?? []).map((h) => h.key);
  const lineLettersOf = (cs, page, line) =>
    cs
      .filter((c) => c[2] === page && c[3] === line && /[א-תA-Za-z]/.test(c[0]))
      .map((c) => c[0])
      .join("");
  const isContinuation = (cs, page, line) => {
    const ls = pageLinesCache[page];
    const cur = ls?.[line];
    const prev = ls?.[line - 1];
    if (!cur || !prev) return false;
    if (Math.abs(prev.size - cur.size) > 0.1 || faceOf(prev) !== faceOf(cur)) return false;
    const above = lineLettersOf(cs, page, line - 1);
    const here = lineLettersOf(cs, page, line);
    const rev = (s) => [...s].reverse().join("");
    // The four readings can reverse either line's letters independently; a
    // continuation is found when the two lines in any of those directions are
    // the whole heading, or its prefix or suffix.
    const forms = [above + here, rev(above) + here, above + rev(here), rev(above) + rev(here)];
    const bag = [...(above + here)].sort().join("");
    return headingKeys.some(
      (k) =>
        (k.length === bag.length && [...k].sort().join("") === bag) ||
        forms.some((c) => k === c || k.startsWith(c) || k.endsWith(c)),
    );
  };
  const byLines = (order, flip) =>
    pages.flatMap((page, pi) =>
      pageLines(page).flatMap((l, li) => {
        const out = [];
        for (const r of l.runs.slice().sort(order)) keep(r, out, pi, li);
        return flip ? out.reverse() : out;
      }),
    );
  // Four line-by-line readings: right-to-left as the TeX engines store it and
  // as Typst does, and left-to-right both ways, for Latin headings. The raw
  // content stream is not used: its run order is not line order, so a
  // substring of one heading could match with its neighbours on another line
  // and escape the whole-line check below (#461).
  const readings = [
    byLines((a, b) => b.x - a.x, false),
    byLines((a, b) => a.x - b.x, true),
    byLines((a, b) => a.x - b.x, false),
    byLines((a, b) => b.x - a.x, true),
  ].map((cs) => {
    const at = []; // where each letter of the reading's letters sits in `cs`
    cs.forEach((c, i) => /[א-תA-Za-z]/.test(c[0]) && at.push(i));
    return { cs, at, hay: at.map((i) => cs[i][0]).join("") };
  });
  // One cache per source heading object, and candidates grouped by key so a
  // repeated heading is the occurrence the source says it is (#461): the
  // readings that spell a heading also see body mentions of the same letters,
  // so the largest occurrences are kept (headings stand above the body) and
  // ordered by page and line.  A note mark set at heading size is not a
  // heading number.
  const byKey = new Map();
  const occurrencesOf = (h) => {
    if (byKey.has(h.key)) return byKey.get(h.key);
    const found = [];
    const seenAt = new Set();
    for (const { cs, at, hay } of readings) {
      for (let k = hay.indexOf(h.key); k >= 0; k = hay.indexOf(h.key, k + 1)) {
        const first = at[k],
          last = at[k + h.key.length - 1];
        const pos = cs[first];
        const page = pos[2] ?? 0;
        const line = pos[3] ?? 0;
        const where = `${page}:${line}`;
        if (seenAt.has(where) || isContinuation(cs, page, line)) continue;
        // A heading is set at one size; a match whose letters run across a
        // heading and body line (the readings join lines with nothing between
        // them) mixes sizes and is not the heading. Digits and dots between
        // the letters (a note's marker) are not heading letters and are left
        // out of the size check.
        const matched = cs.slice(first, last + 1).filter((c) => /[א-תA-Za-z]/.test(c[0]));
        const sizes = matched.map((c) => c[1]);
        const lines = new Set(matched.map((c) => `${c[2]}:${c[3]}`)).size;
        const low = Math.min(...sizes);
        const high = Math.max(...sizes);
        if (high - low > 0.2) continue;
        const size = high;
        const inLine = (c, at) => c && Math.abs(c[1] - size) < 0.1 && c[2] === at[2] && c[3] === at[3] && c[4] === at[4];
        const isLetter = (c) => c && /[א-תA-Za-z]/.test(c[0]);
        // A heading is the whole line, not a word inside a larger heading:
        // another same-size letter in the same face touching it on the same
        // line makes this a substring match (a short heading whose letters sit
        // inside a level-1 heading used to measure the wrong one). The face
        // matters because a level can be the body's size, and there only the
        // face tells a heading from the text.
        const startPos = cs[first];
        const endPos = cs[last];
        if (isLetter(cs[first - 1]) && inLine(cs[first - 1], startPos)) continue;
        if (isLetter(cs[last + 1]) && inLine(cs[last + 1], endPos)) continue;
        const sameSize = (c, at) => c && /[0-9.]/.test(c[0]) && inLine(c, at);
        let a = first,
          b = last;
        const start = cs[first];
        const end = cs[last];
        while (sameSize(cs[a - 1], start)) a--;
        while (sameSize(cs[b + 1], end)) b++;
        const digits = (x) => x.map((c) => c[0]).join("").replace(/^\.+|\.+$/g, "");
        const before = digits(cs.slice(a, first));
        const after = digits(cs.slice(last + 1, b + 1));
        const number = /\d/.test(before) ? before : /\d/.test(after) ? after : null;
        seenAt.add(where);
        found.push({ page: pos[2] ?? 0, line: pos[3] ?? 0, size, number, lines });
      }
    }
    // A heading on one line is the normal case, and a single-line match is
    // always preferred: the flat readings join page lines with nothing between
    // them, so a short key ("בח" from ב"ח) can otherwise match across the end
    // of one heading and the start of another and take the wrong size (#461).
    const oneLine = found.filter((o) => o.lines === 1);
    const pool = oneLine.length ? oneLine : found;
    pool.sort((a, b) => a.page - b.page || a.line - b.line);
    byKey.set(h.key, pool);
    return pool;
  };
  const cache = new Map();
  const findHeading = (h) => {
    if (cache.has(h)) return cache.get(h);
    const pool = occurrencesOf(h);
    // `ordinal` is this heading's place among the source headings sharing its
    // words, in document order; `pool` holds every printed heading with those
    // words in the same order, at each one's own size. Picking by `ordinal`
    // across levels is the whole point: `קושיה ראשונה` is a level-3 heading
    // eight times and a level-5 heading once, so all its occurrences at level
    // 3's size must not decide what level 5 prints at (#461).
    const hit = pool[h.ordinal] ?? pool[0] ?? null;
    // A heading with a note prints the note's marker beside its words at the
    // heading's size in the TeX writers; the marker is not a heading number.
    const out = hit ? { size: hit.size, number: h.hasNote ? null : hit.number } : null;
    cache.set(h, out);
    return out;
  };
  const read = pages.map(pageLetters);
  /** How many times each page prints `key` (either reading of its lines). */
  const counts = (key) => read.map(({ logical, visual }) => Math.max(occurrences(logical, key), occurrences(visual, key)));
  // Each note entry's first line carries one of the note keys; its marker is
  // the short alphanumeric run at the line's reading edge, set smaller than the
  // note body's own size (#370). The threshold is the commonest size of those
  // lines, not the document's commonest — in a note-heavy sefer the notes are
  // most of the page.
  const entryLines = [];
  pages.forEach((runs, p) => {
    for (const l of pageLines(runs)) {
      if (!src.entryKeys) continue;
      const logical = l.runs
        .slice()
        .sort((a, b) => b.x - a.x)
        .map((r) => letters(r.text))
        .join("");
      const visual = l.runs
        .slice()
        .sort((a, b) => a.x - b.x)
        .map((r) => letters(r.text))
        .join("");
      const forms = [logical, reverse(logical), visual, reverse(visual)];
      if (src.entryKeys.some((k) => forms.some((f) => f.includes(k)))) entryLines.push({ ...l, p: p + 1 });
    }
  });
  const sizeFreq = new Map();
  for (const l of entryLines) sizeFreq.set(l.size, (sizeFreq.get(l.size) ?? 0) + 1);
  const noteBody = [...sizeFreq].sort((a, b) => b[1] - a[1])[0]?.[0] ?? body * 0.85;
  const isMark = (r) => {
    const t = r?.text.trim() ?? "";
    return !!r && r.size > 0 && r.size < noteBody * 0.9 && /^[0-9א-ת]{1,8}$/u.test(t);
  };
  const bad = [];
  let marked = 0;
  for (const l of entryLines) {
    const byX = l.runs.slice().sort((a, b) => b.x - a.x);
    if (isMark(byX[0]) || isMark(byX[byX.length - 1])) marked++;
    else bad.push(`p${l.p}: ${byX.slice(0, 2).map((r) => `${JSON.stringify(r.text)}@${r.size}`).join(" ")}`);
  }
  const entryMarks = { lines: entryLines.length, marked, bad };
  // Where the note's body sits on the page, for the height-in-lines knob.
  const noteY =
    pages
      .flatMap((runs) => runs)
      .find((r) => r.text.includes("NOTE"))?.y ?? null;
  return {
    pictures: pages.flatMap((p) => p.pictures),
    noteY,
    pages: pages.length,
    notdef,
    logMissing: missing,
    body,
    entryMarks,
    pitch: pitchOf(pageLinesCache, body),
    raw,
    findHeading,
    // Each page's line-local readings too (#353): Typst lays a nested note's
    // marker as its own run in the middle of an RTL line, so the raw stream
    // spells `ועיינו` then its marker then `שם` — neither the whole-page forward
    // nor its reverse puts the note's words together, while the line read
    // visually does.
    has: (key) =>
      plain.includes(key) ||
      plainRev.includes(key) ||
      read.some(({ logical, visual }) => logical.includes(key) || visual.includes(key)),
    counts,
    /** The 1-based pages that print `key`. */
    pagesOf: (key) => counts(key).flatMap((n, i) => (n ? [i + 1] : [])),
    /** The page that numbers itself: one run, alone, that is its own page number. */
    pageNumbered: pages.map((runs, i) => runs.some((r) => r.text.trim() === String(i + 1))),
    /** The 1-based pages with no letter on them: blank, or a page number alone. */
    empty: pages.flatMap((runs, i) => (runs.some((r) => /[א-תA-Za-z]/.test(r.text)) ? [] : [i + 1])),
  };
}

/** The commonest distance from one line at the body's size to the next, in pt. */
function pitchOf(pages, body) {
  const gaps = new Map();
  for (const lines of pages)
    lines.slice(1).forEach((l, i) => {
      if (Math.abs(l.size - body) > 0.1 || Math.abs(lines[i].size - body) > 0.1) return;
      const gap = Math.round((lines[i].y - l.y) * 5) / 5;
      gaps.set(gap, (gaps.get(gap) ?? 0) + 1);
    });
  return [...gaps].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
}

const occurrences = (hay, key) => {
  let n = 0;
  for (let k = hay.indexOf(key); k >= 0; k = hay.indexOf(key, k + 1)) n++;
  return n;
};

/** A page's runs grouped into lines by their baseline, top line first. */
function pageLines(runs) {
  const sorted = runs.filter((r) => r.text).sort((a, b) => b.y - a.y);
  const lines = [];
  for (const r of sorted) {
    const line = lines[lines.length - 1];
    // A note's superscript marker is a smaller run set ~4 pt ABOVE its entry's
    // body. When the note block starts just under the last body line, the body
    // line is closer than the entry's own baseline; without this test the
    // marker was taken for part of the body line and the entry looked unmarked
    // (#370). A smaller run below a line's top belongs to the line under it.
    const superscript = r.size < line?.size * 0.9 && r.y < line?.y - 1;
    if (line && !superscript && line.y - r.y < Math.max(r.size, line.size) * 0.5) {
      line.runs.push(r);
      line.size = Math.max(line.size, r.size);
    } else lines.push({ y: r.y, size: r.size, runs: [r] });
  }
  return lines;
}

/**
 * One page's letters, line by line, in both readings (#370). The runs are
 * grouped into lines by their baseline, and each line is read right to left
 * by position (the TeX engines' logical order) and left to right reversed
 * (Typst's visual order, in which each run of right-to-left text is already
 * reversed). A string that crosses a line ending is found as long as both
 * lines read the same way, which a page of one direction does.
 */
function pageLetters(runs) {
  const lines = pageLines(runs);
  const join = (rs) => rs.map((r) => letters(r.text)).join("");
  return {
    logical: lines.map((l) => join(l.runs.slice().sort((a, b) => b.x - a.x))).join(""),
    visual: lines.map((l) => reverse(join(l.runs.slice().sort((a, b) => a.x - b.x)))).join(""),
  };
}

// ---- run ----------------------------------------------------------------

async function importer() {
  const engine = await engineServer();
  if (!engine) {
    console.log("✗ engines: no ksav release binary (cargo build --release in ksav/engine)");
    process.exit(1);
  }
  // The Org reader is the engine's `format` service (#442), not `src/org.ts`.
  return await formatsFor(engine);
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

const formats = await importer();
const fromOrg = (text) => formats.fromOrg(text);
const work = mkdtempSync(path.join(tmpdir(), "ksav-engines-"));
console.log(`engines: ${CORPUS.length} documents × ${ENGINES.length} engines × ${RULES.length} rules, with ${bin}`);

for (const doc of CORPUS) {
  const { body: text, dir: direction } = await fromOrg(readFileSync(doc.org, "utf8"));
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
  const measured = new Map(ENGINES.map((e) => [e.id, measure(bin, file, e, dir, src)]));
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

// The page-number knob (#370, #354): `numbering` is "show page numbers" and
// nothing else. One document with no digits in it is built with it on and off
// by every engine: on, every page prints its own number; off, none does; and
// the headings carry the same numbers (none, as written) either way. Under the
// TeX engines the knob once numbered the headings as well.
{
  const knob = path.join(work, "knob-numbering");
  mkdirSync(knob, { recursive: true });
  const para = "הגמרא מקשה מן הברייתא על דברי ריש לקיש ומתרצת שאין הכי נמי אלא שצריך לחלק בין שני הדינים כפי שביארו הראשונים בכמה מקומות. ".repeat(6);
  let body = "";
  for (const chapter of ["ראשון", "שני", "שלישי"]) {
    body += `#כותרת1[פרק ${chapter}]\n\n`;
    for (const part of ["אלף", "בית"]) body += `#כותרת2[משנה ${part} של פרק ${chapter}]\n\n${para}\n\n${para}\n\n`;
  }
  const src = factsOf(body);
  let typst = null;
  for (const e of ENGINES) {
    const built = {};
    for (const on of [true, false]) {
      const dir = path.join(knob, `${e.id}-${on}`);
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "knob.ksav");
      writeFileSync(file, JSON.stringify({ format: "ksav-document", title: "knob", body, config: { dir: "rtl", numbering: on } }));
      built[on] = measure(bin, file, e, dir, src);
    }
    const id = `engines · knob numbering · ${e.id}`;
    const failed = built[true].failed ?? built[false].failed;
    if (failed) {
      record(`${id} · builds`, { ok: false, detail: failed });
      continue;
    }
    const on = built[true],
      off = built[false];
    typst ??= on;
    // Asked here and not of the corpus: these pages are paragraphs of many
    // lines, while the commonest gap in a real document can be a list's or a
    // note's. Both TeX writers read Typst's leading, a gap between lines, as an
    // addition to the type size, and set every line 4pt too far from the last:
    // a fifth more pages, with every word right (#383, #356).
    record(`${id} · the body's lines are as far apart as Typst's`, {
      ok: on.pitch > 0 && Math.abs(on.pitch - typst.pitch) <= 0.3,
      detail: `${on.pitch}pt; Typst ${typst.pitch}pt`,
    });
    const count = (m) => m.pageNumbered.filter(Boolean).length;
    record(`${id} · on, every page prints its number`, { ok: on.pages >= 2 && count(on) === on.pages, detail: `${count(on)} of ${on.pages} pages` });
    record(`${id} · off, no page prints a number`, { ok: count(off) === 0, detail: `${count(off)} of ${off.pages} pages` });
    const moved = src.headings.filter((h) => (on.findHeading(h)?.number ?? null) !== (off.findHeading(h)?.number ?? null));
    record(`${id} · the headings are the same either way`, {
      ok: moved.length === 0,
      detail: moved.map((h) => `${h.text}: "${on.findHeading(h)?.number ?? ""}" on, "${off.findHeading(h)?.number ?? ""}" off`).join("; "),
    });
  }
}

// An unknown knob (#370, #5): a misspelt setting is a diagnostic in every
// engine, not a page silently set as though it were not written. The heading
// settings are the one settings command family both TeX writers read
// (`Headings`), so the same document is asked of all three.
{
  const dir = path.join(work, "knob-unknown");
  mkdirSync(dir, { recursive: true });
  const body = "#הגדרות_כותרות(טיפא_שגיאה: true)\n\n#כותרת1[פרק א]\n\nטקסט.\n";
  const src = factsOf(body);
  for (const e of ENGINES) {
    const out = path.join(dir, e.id);
    mkdirSync(out, { recursive: true });
    const file = path.join(out, "knob.ksav");
    writeFileSync(file, JSON.stringify({ format: "ksav-document", title: "knob", body, config: { dir: "rtl" } }));
    const m = measure(bin, file, e, out, src);
    const id = `engines · knob unknown · ${e.id}`;
    record(`${id} · a name the command does not have is refused`, { ok: !!m.failed, detail: m.failed ? "" : `built with the knob ignored (${m.pages} page(s))` });
    record(`${id} · and the refusal names the knob`, { ok: !!m.failed && m.failed.replace(/\\_|\\letterunderscore\{\}|_\{\}/g, "_").includes("טיפא_שגיאה"), detail: m.failed ?? "built" });
  }
}

// A height written in lines (#370, #338): `שורות(2)` and its English spelling
// `lines(2)` are one height, and four lines reserve more room than two. An
// engine that does not print this apparatus says so — silently ignoring the
// height is the failure this asks about. The page-band settings are Typst's;
// both TeX writers refuse the command outright and name it.
{
  const dir = path.join(work, "knob-lines");
  mkdirSync(dir, { recursive: true });
  const note = (height) => `#הגדרות_מדפים(גבהים: (${height},))\n\nטקסט#מדף_א[NOTE] סוף.\n`;
  let typstY = null;
  for (const e of ENGINES) {
    const cases = { shores2: note("שורות(2)"), lines2: note("lines(2)"), shores4: note("שורות(4)") };
    const built = {};
    for (const [name, body] of Object.entries(cases)) {
      const out = path.join(dir, `${e.id}-${name}`);
      mkdirSync(out, { recursive: true });
      const file = path.join(out, "knob.ksav");
      writeFileSync(file, JSON.stringify({ format: "ksav-document", title: "knob", body, config: { dir: "rtl" } }));
      built[name] = measure(bin, file, e, out, factsOf(body));
    }
    const id = `engines · knob lines · ${e.id}`;
    const failed = Object.values(built).find((m) => m.failed);
    if (failed) {
      record(`${id} · a height in lines is refused in so many words`, {
        ok: /שורות|lines|הגדרות/.test(failed.failed),
        detail: failed.failed,
      });
      continue;
    }
    const [a, b, c] = [built.shores2.noteY, built.lines2.noteY, built.shores4.noteY];
    if (e.id === ENGINES[0].id) typstY = a;
    record(`${id} · שורות and lines are one height`, { ok: a != null && b != null && Math.abs(a - b) <= 0.5, detail: `שורות(2) at ${a}, lines(2) at ${b}` });
    record(`${id} · four lines reserve more room than two`, { ok: a != null && c != null && c > a + 1, detail: `שורות(2) at ${a}, שורות(4) at ${c}` });
    if (a != null && typstY != null)
      record(`${id} · the same height as Typst prints it`, { ok: Math.abs(a - typstY) <= 2, detail: `note at ${a}; Typst ${typstY}` });
  }
}

// A picture's settings (#268). Each picture below is built by every engine, and
// has to be the size Typst prints it at, in the same place across the line. Both
// TeX writers once stretched every picture to the full line and dropped every
// setting on it without a word.
{
  const dir = path.join(work, "knob-pictures");
  mkdirSync(dir, { recursive: true });
  // 144 × 72 dots, naming no resolution.
  const data = "iVBORw0KGgoAAAANSUhEUgAAAJAAAABIAQAAAAAxUEFXAAAAGUlEQVR42mMIxQAMo0KjQqNCo0KjQuQLAQAGeq5g0w9Y+gAAAABJRU5ErkJggg==";
  const cases = {
    plain: "",
    "a share of the line": "רוחב: 40%",
    "a length": "רוחב: 5cm",
    aligned: "רוחב: 40%, יישור: left",
    captioned: "רוחב: 40%, כיתוב: [שלום עולם]",
    "captioned and aligned": "רוחב: 40%, יישור: left, כיתוב: [שלום עולם]",
    filled: 'גוון: rgb("#ddeeff"), מרווח: 10pt',
    "filled, a share of the line": 'רוחב: 40%, גוון: rgb("#ddeeff"), מרווח: 10pt',
    "filled and captioned": 'רוחב: 40%, גוון: rgb("#ddeeff"), מרווח: 10pt, כיתוב: [שלום עולם]',
  };
  const names = Object.keys(cases);
  const body = names.map((n) => `#תמונה("p.png"${cases[n] && ", " + cases[n]})\n\n`).join("");
  const file = path.join(dir, "pictures.ksav");
  const assets = [{ name: "p.png", data, kind: "image" }];
  writeFileSync(file, JSON.stringify({ format: "ksav-document", title: "pictures", body, assets, config: { dir: "rtl" } }));
  const src = factsOf(body);
  let typst = null;
  for (const e of ENGINES) {
    const id = `engines · knob pictures · ${e.id}`;
    const m = measure(bin, file, e, dir, src);
    record(`${id} · every picture is printed`, { ok: m.pictures?.length === names.length, detail: m.failed ?? `${m.pictures.length} of ${names.length}` });
    if (m.pictures?.length !== names.length) continue;
    typst ??= m;
    if (typst === m) continue;
    names.forEach((name, i) => {
      const [mine, theirs] = [m.pictures[i], typst.pictures[i]];
      const say = (p) => `${p.width} × ${p.height}pt at ${p.x}pt`;
      record(`${id} · ${name} · the size and place Typst gives it`, {
        ok: ["x", "width", "height"].every((k) => Math.abs(mine[k] - theirs[k]) <= 1.5),
        detail: `${say(mine)}; Typst ${say(theirs)}`,
      });
    });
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
