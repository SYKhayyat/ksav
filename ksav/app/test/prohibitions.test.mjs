// The classes this repository has already named, as executable prohibitions.
//
// # Why this file exists
//
// The 9 August three-repository report's finding is not a list of bugs. It is a
// habit, and it counted eighteen instances of it:
//
//   > the diagnosis is written down correctly and the sweep never runs
//
// A class named in prose, one member fixed, the siblings left standing. And the
// prose is not vague — in nine of the twelve cases in its §1 it states the
// *class*, in general terms, correctly. `note-commands.ts:20-23` says *"a
// hand-maintained array that only one language ever walked."* `facts.rs:20-28`
// says *"a value crossed a language boundary as source text."* Those are class
// statements. A repository that can name the class and does not sweep it is not
// out of time; it is missing the step where a named class becomes an executable
// prohibition.
//
// **This repository invented that step and then scoped it to two directories.**
// `runner.test.mjs`'s `nothingIsCopiedBackIn` is exactly the right instrument
// and it sweeps `test/` and `tools/` — 60-odd `.mjs` files out of a product
// that is mostly Rust, TypeScript and Typst.
//
// So: repo-wide, every language, seeded with the class statements. The rule for
// the future is the second half of it — **when a finding names a class, the
// commit adds the sweep.** Girsa and sefer-crates carry the same file.
//
// # How a prohibition is written here
//
// Each one is a *class*, not an instance, and each carries the finding that
// produced it. Comments are stripped before matching, because every paragraph
// below that explains what the old arrangement was would otherwise trip the
// test that forbids it — and an exemption is always a **claim with a test
// attached**, never a name on a skip list: if an exempt file stops containing
// the thing it is exempt for, that is a red suite too.

import { check, ok } from "./harness.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../tools/paths.mjs";

/** Directories that hold other people's code, or output. */
const SKIP = new Set([
  "target",
  "node_modules",
  ".git",
  "dist",
  ".tmp-test",
  ".corpus-cache",
  // The record. `decisions/` and `lamdan/` describe the defects at length and
  // quote the code that had them; a prohibition that forbade *naming* a bug
  // would forbid recording it.
  "decisions",
  "lamdan",
]);

/** Every source file in the repository, with comments stripped. */
function sources() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(ts|mjs|js|rs|typ|py)$/u.test(name)) continue;
      // This file states each forbidden pattern as a literal in order to look
      // for it, which is the one exemption every prohibition sweep needs and the
      // only one any of them has.
      if (name === "prohibitions.test.mjs") continue;
      out.push([path.relative(ROOT, full).replace(/\\/gu, "/"), strip(readFileSync(full, "utf8"))]);
    }
  };
  walk(ROOT);
  return out;
}

/**
 * Comments out, in all five languages this repository is written in.
 *
 * `//` and `/* … *​/` cover TypeScript, Rust and Typst; `#` covers Python and
 * TOML-ish lines. A string containing `//` (a URL) survives, which is fine: no
 * prohibition below is spelled like a URL.
 */
function strip(s) {
  return (
    s
      // A block comment must **begin its own line**, and that is not
      // fussiness: `i18n.ts` contains a `/*` inside a Hebrew string, and a
      // greedy-from-anywhere strip swallowed everything from there to the next
      // `*/` — three hundred lines, including the one instance of `כסב` this
      // suite exists to forbid. A sweep that silently deletes the region it is
      // sweeping is the failure mode with the worst shape: it reports green.
      .replace(/^[ \t]*\/\*[\s\S]*?\*\//gmu, "")
      .replace(/^\s*(\/\/|#).*$/gmu, "")
      .replace(/\s(\/\/|#)\s.*$/gmu, "")
  );
}

/**
 * The prohibitions.
 *
 * `where` narrows the sweep to the files a rule can sensibly apply to; `allow`
 * lists the owners, each of which is then asserted to *actually contain* the
 * thing it owns.
 *
 * A rule states either `contains` — literal fragments, written with
 * `String.raw` so a backslash in the forbidden text is a backslash here — or
 * `match`, a regular expression, for the two classes that are genuinely a
 * shape rather than a string.
 */
const RULES = [
  {
    // **A dynamic `import()` of a filesystem path is a Windows bug waiting.**
    //
    // `wasm-smoke.mjs` did `await import(path.resolve(...))`. On GitHub the runner
    // is ubuntu and a POSIX path is a legal specifier, so it worked for every run
    // that ever happened — and on Windows the loader rejects it outright:
    // *"Only URLs with a scheme in: file, data, and node are supported … Received
    // protocol 'c:'"*. The browser engine's smoke check had therefore never been
    // run on the one platform most of this product's writers use, and it could not
    // have been.
    //
    // The rule is about the *shape*, because the shape is what is wrong: a path
    // that came from `path.resolve`/`join` is a filesystem path, and the ESM loader
    // wants a URL. `pathToFileURL(...).href` is the one spelling that works in both
    // places. A string literal specifier (`import("./x.mjs")`) is untouched — it is
    // resolved relative to the importing file, which is already a URL.
    what: "a dynamic import is given a URL, not a filesystem path",
    where: /\.(mjs|ts|js)$/u,
    contains: [String.raw`import(path.resolve(`, String.raw`import(path.join(`],
  },
  {
    // G6, relayed from Girsa — the class: **a test that asserts the size of a
    // registry instead of the property the registry must have.**
    //
    // `services.rs` had `assert_eq!(SERVICES.len(), 15)` with the message *"add
    // the new service to this list too"*, which is a test admitting it will go
    // red for a good change and asking to be edited rather than telling anyone
    // anything. `header.test.mjs` had `check("there are eight of them",
    // EXPORTS.length, 8)`, and adding an Org export turned it red while saying
    // nothing whatever about whether Org export works.
    //
    // Both are the same mistake: a count is a fact about today, and a registry
    // that is *supposed* to grow makes it a tripwire on the wrong wire. What
    // survives a sixteenth service — names are distinct, paths are distinct,
    // every name is spellable in all four targets — is what those tests assert
    // now, and a floor (`>= 15`) is how a suite says "this is populated"
    // without saying "this is finished".
    //
    // Only ALL-CAPS registries are swept, and the scoping is the rule rather
    // than a convenience. `problems.length, 0` is a fact about one input and is
    // exactly right. `SERVICES.len(), 15` is a fact about the product's size.
    // In this codebase a registry is a screaming-case constant, so the case is
    // the difference between the two.
    //
    // That also leaves `manifests.rs` outside, where it belongs: its count is
    // over a *local* — `girsa-…` dependency lines found by a scan that provably
    // cannot see the `[dependencies.girsa-…]` table form — so the number is a
    // tripwire for the scan's blind spot rather than a claim about how many
    // dependencies there ought to be, and the exact names are asserted
    // immediately below it. It carries no exemption here because it never
    // matches; an exemption that is never exercised is a name on a skip list,
    // which this file's header refuses.
    what: "no test pins the exact size of a registry",
    where: /\.(rs|mjs|ts)$/u,
    match: /\b[A-Z][A-Z0-9_]{2,}\s*(?:\.len\(\)|\.length|\.size)\s*,\s*\d+\s*[,)]/u,
  },
  {
    // §1 #2 and dup §1.1 — the class: **the Hebrew mark block, written out by
    // hand.** `U+0591–U+05C7` is not "the marks": four characters in it are
    // punctuation that separates words (maqaf ־, paseq ׀, sof pasuq ׃, nun
    // hafukha ׆), and every hand-written copy of the range in this product got
    // that wrong or half-wrong. `spell/hebrew.rs` had the whole block with
    // nothing excluded; `sefarim.ts` had it split around exactly one hole,
    // because maqaf was the one that had been found; `build_lexicon.py` had the
    // whole block in Python.
    //
    // `girsa-hebrew` is the authority. The Typst prelude and the generated
    // TypeScript are the two places that cannot call it, and both get the answer
    // as a value.
    what: "nothing writes the Hebrew mark block out by hand",
    where: /\.(ts|mjs|rs|py|typ)$/u,
    contains: [
      // The four spellings the block was written in across this product: two
      // Rust/Typst escapes, one Python character class, one bare literal range.
      String.raw`0591`,
      String.raw`\u0591-\u05c7`,
      String.raw`\u0591-\u05c7`,
      "\u0591-\u05c7",
    ],
    allow: [
      // The prelude cannot call Rust. `one_want.rs` executes it against the
      // same corpus the other implementations are executed against.
      "ksav/engine/typst/ksav.typ",
      // The oracle itself, which has to name the range in order to sweep it.
      "ksav/engine/tests/one_want.rs",
      // The engine's serialiser: it *measures* the block by asking the crate,
      // which is the one place the two endpoints have to be written down.
      "ksav/engine/src/facts.rs",
    ],
  },
  {
    // §1 #12 — the class, stated at `lib.rs:692`: **nothing else is allowed to
    // build a string literal by hand.** The rule was right and it was enforced
    // at the site that prompted it and nowhere else — `sefarim.rs:381` was a
    // byte-identical copy in the same crate, forty lines from a `use super::*`,
    // and there were two more in TypeScript.
    what: "nothing builds a Typst string literal by hand",
    where: /\.(ts|mjs|rs)$/u,
    contains: [
      String.raw`replace('\\', "\\\\")`,
      String.raw`.replace(/\\/g, "\\\\")`,
    ],
    allow: ["ksav/engine/src/escape.rs", "ksav/app/src/typst-escape.ts"],
  },
  {
    // dup §1.2 — the class: **two escapers for one markup language.**
    // `girsa-ksav`'s escaped ten characters and `typstContent` escaped five,
    // and both write `#מראה_מקום(מקור: …)[…]` out of the same Girsa `display`
    // string. A hand-written character class here is a second opinion about
    // what Typst reads as markup.
    what: "nothing carries its own list of Typst markup characters",
    where: /\.(ts|mjs)$/u,
    contains: [String.raw`([[\]#$])`, String.raw`([\[\]#$])`],
    // No owner. The list is `engine/src/escape.rs`'s and arrives here as
    // `MARKUP_ESCAPES`; a character class spelled out on this side is, by
    // construction, a second opinion.
    allow: [],
  },
  {
    // **The class: decompression with no ceiling.** Two routes in this
    // application used to inflate bytes that came from somebody else — a `.docx`
    // the writer imported, and the `#ksav=…` fragment of a link a stranger sent —
    // and both took `DecompressionStream` straight into `new Response(stream)`,
    // which reads to the end and buffers whatever came out. Deflate's ratio is
    // bounded only by its window, so the *input* decided how much memory the
    // application allocated: a tab that dies with no message, or a desktop
    // process that disappears, and nothing in either trace to connect it to "I
    // opened the file my colleague sent".
    //
    // `decompress.ts` is the one door in the view now, and it counts bytes as
    // they arrive. The `.docx` route moved into the engine (#442) where the zip
    // reader counts the same way (`engine/src/docx.rs`). A new call site is not
    // forbidden — a second unbounded one is, which is what `contains` says: the
    // shapes that mean "read all of it" and "ask the platform for a decompressor
    // yourself".
    what: "nothing decompresses without a ceiling",
    where: /\.(ts|mjs)$/u,
    contains: [
      String.raw`new Response(stream).text()`,
      String.raw`new DecompressionStream(`,
    ],
    allow: ["ksav/app/src/decompress.ts"],
  },
  {
    // §1 #9 — a prohibition this repository already wrote, scoped to two
    // directories. `.pathname` on a `file://` URL is still percent-encoded, so
    // a checkout under `C:\Users\Some One\` resolves to `Some%20One` and the
    // suite dies at import time with a path nobody can read.
    what: "nothing hand-rolls a path from import.meta.url",
    where: /\.(ts|mjs|js)$/u,
    contains: ["import.meta.url).pathname"],
    allow: [
      // `tools/paths.mjs` is deliberately **not** here: it is the fix, not an
      // owner. It calls `fileURLToPath`, so it does not contain the forbidden
      // expression at all, and listing it would be an exemption with nothing
      // behind it — which the owner check below turns into a red suite.
      //
      // States the pattern in order to look for it — the same exemption this
      // file takes for itself. `runner.test.mjs` sweeps `test/` and `tools/`;
      // this one sweeps the repository, and both are worth having: a helper
      // directory has copies a whole-tree sweep would drown in.
      "ksav/app/test/runner.test.mjs",
    ],
  },
  {
    // §1 #8 — the class, stated at `facts.rs:20-28`: **a value crossed a
    // language boundary as source text.** Four tables were read by parsing Rust;
    // they are serialised now. The prohibition is the class, not the four:
    // nothing on this side opens a `.rs` file to read a value out of it.
    //
    // Two exemptions, both of which read Rust for something that is not a
    // One exemption: `facts.mjs` counts declarations — `cmd!(`, `svc(`,
    // `Notice {` — which can only ever refuse loudly, never produce a wrong
    // value, and survives every reflow rustfmt can perform.
    what: "no generator reads a value out of Rust source",
    where: /^ksav\/app\/(tools|src)\/.*\.(ts|mjs)$/u,
    match: /\.rs["'`]/u,
    allow: ["ksav/app/tools/facts.mjs"],
  },
  {
    // §1 #15 — the class: **keying on another crate's English `Display`.**
    // `girsa_post::PostError` is the one error type that crosses the seam, and
    // both frontends matched its prose with four character-identical regexes.
    // It has `code()` now. The words after the colon are not API and nothing
    // may treat them as such.
    what: "nothing matches girsa-post's English prose",
    where: /^ksav\/app\/src\/.*\.ts$|^ksav\/app\/test\/.*\.mjs$/u,
    contains: ["refused it", "is not running", "could not reach"],
    allow: [
      // The test corpus: real strings, as the crate produces them.
      "ksav/app/test/diagnostics.test.mjs",
    ],
  },
  {
    // §1 #14 — `כסב` is kaf-samekh-bet, a transliteration of the Latin "Ksav"
    // back into Hebrew, i.e. wrong; the application is `כְּתָב`. Girsa has a test
    // literally named *"nowhere in src spells the sibling כסב"* and it cannot
    // read this tree, so the misspelling sat in `i18n.ts` — in the application
    // whose own name it is, in the string that tells the reader it needs Girsa.
    //
    // And the sibling's name is spelled two ways here: `גִּרְסָא` pointed in
    // `diagnostics.ts`, unpointed `גרסא` eight times in `i18n.ts`. Both are
    // readable; one product should pick one.
    what: "nothing spells this application כסב",
    where: /\.(ts|mjs|rs|typ)$/u,
    contains: ["\u05DB\u05E1\u05D1"],
    allow: [],
  },
  {
    // The other half of the same finding: the *sibling's* name was spelled two
    // ways here \u2014 pointed `\u05D2\u05B4\u05BC\u05E8\u05B0\u05E1\u05B8\u05D0` in `diagnostics.ts`, unpointed seven
    // times in `i18n.ts`.
    //
    // A blanket ban would be wrong, and that is the interesting part:
    // `\u05D2\u05E8\u05E1\u05D4` / `\u05D2\u05E8\u05E1\u05D0\u05D5\u05EA` is the ordinary Hebrew word for *version*, and
    // `i18n.ts` legitimately says it about the document history. So the rule is
    // on the shapes that can only be the **application** \u2014 the bare name, with
    // or without a glued preposition, and not the plural or the `\u05D4` form. That
    // is narrower and true, where the obvious rule would have been neither.
    //
    // `names.ts` holds the pointed spelling; `${GIRSA}` composes with the
    // preposition at the call site.
    what: "nothing spells the sibling application unpointed",
    where: /^ksav\/app\/src\/.*\.ts$/u,
    match: /[\u05DE\u05D1\u05DB]?\u05E9?\u05D2\u05E8\u05E1\u05D0(?![\u05D5\u05D4])/u,
    allow: [],
  },
  {
    // The class: **a key combination decided somewhere other than
    // `DEFAULT_KEYS`.** There were two, and they were the two errands that go
    // to Girsa.
    //
    // `wireKeys` answered `Ctrl+Shift+L` and `Ctrl+Shift+M` by comparing
    // `e.key` to a letter on the window. Four things follow from that and every
    // one of them is invisible from the code that does it: neither chord could
    // be rebound; neither reached `tools/card.mjs`, the key list or `F1`, all
    // three of which read the table; both went on firing while Vim or Emacs
    // held the keyboard, since `buildShortcutKeymap` returning nothing only
    // stands down *this* table; and `Ctrl+Shift+L` is `left`, so the editor
    // aligned the paragraph and the window linkified the selection — two
    // actions on one combination, which is the single rule the table has.
    //
    // A *bare* key is not this class and is not forbidden: the hydra reads
    // `q` and `Escape` with no modifier at all, having deliberately taken the
    // keyboard, and it lets every modified key through untouched. What is
    // forbidden is a modifier flag and a letter, together, outside the table.
    what: "no combination is decided outside the bindings table",
    where: /^ksav\/app\/src\/.*\.ts$/u,
    match: /(ctrlKey|metaKey|altKey)[\s\S]{0,200}?\.key(\.toLowerCase\(\))?\s*===\s*["'][A-Za-z0-9]["']/u,
    allow: [],
  },
  {
    // The class: **a surface prints a chord without asking whether a mode has
    // taken the keyboard.** There were twenty.
    //
    // `buildShortcutKeymap` returns nothing at all while Vim or Emacs is really
    // installed — that is *how* a mode wins, rather than by out-ranking
    // anything — but `keybindings()` goes on returning the whole table, and
    // every menu's `<code>`, every toolbar tooltip, the snapshot note, the
    // spelling tooltip, the switcher heading, the fold levels, the help panel
    // and the palette rows printed it. Under a mode, all twenty named a key
    // that did nothing. The shortcut list was the single surface that knew,
    // because it was the single surface that had been told, and even it went on
    // reading the chord to answer its own search box.
    //
    // So `readable` is now reachable in `src/` from one module: whoever wants to
    // print a key calls `keyHint`, which is given the mode and cannot answer
    // without it. `tools/card.mjs` is outside this sweep and stays outside — the
    // card is a printed page, there is no mode to ask about, and chords are the
    // whole content.
    what: "no surface spells a chord without going through keyHint",
    where: /^ksav\/app\/src\/.*\.ts$/u,
    contains: ["readable("],
    allow: ["ksav/app/src/bindings.ts"],
  },
  {
    // dup §1.3 — the class: **a hand-written table of which commands are
    // headings.** There were five. `spans.ts` derives it from the document and
    // is the authority; `markdown.ts` keeps the two rows that are deliberately
    // *not* headings-by-role. A third list of `כותרת1`/`כותרת2`/`כותרת3` is a
    // fourth opinion, and every one of them so far has been missing the English
    // half, the levels past three, or both.
    what: "nothing keeps a private list of heading commands",
    where: /^ksav\/app\/src\/.*\.ts$/u,
    // A *level*, not merely the name. `actions.ts` maps `h1: "\u05DB\u05D5\u05EA\u05E8\u05EA1"` \u2014 an
    // action id to a command, which is a pairing and not a claim about
    // hierarchy, and its own header explains at length why it lives apart from
    // `main.ts` precisely so a pairing sweep can read it honestly. The class
    // here is a table that says how deep a heading is.
    match: /\u05DB\u05D5\u05EA\u05E8\u05EA1["']?\s*:\s*1\b/u,
    // `spans.ts` alone. `markdown.ts`'s surviving pair is `שער`/`תת_שער`, which
    // are the two the export deliberately maps to `<h1>`/`<h2>` *without* being
    // headings by role — so it names no `כותרת` at all and needs no exemption,
    // which is the shape a correct second table has.
    allow: ["ksav/app/src/spans.ts"],
  },
  {
    // The class: **a raw control character inside a source file.** Twice in the
    // same file, and both times a string literal that was meant to hold
    // something printable: a NUL used as a separator, written as the byte
    // instead of as the escape, and a sentinel value that was meant to be a
    // space.
    //
    // The bug is not the character. It is that ripgrep treats a file containing
    // a NUL as **binary and stops searching it** — silently, at the first one —
    // so `main.ts`, the largest module in the application, answered every search
    // with partial results and said so in a warning nobody reads. A tool that
    // quietly stops working is the exact shape this suite is for, and it cost an
    // hour of "why does this grep find nothing".
    //
    // Tab and the two line endings are the whole of the legitimate set.
    // Anything that genuinely needs one of the others has an escape in every
    // language here, and an escape is greppable, diffable and visible in a
    // review, which the byte is not.
    //
    // Stated as a `probe` rather than a `match` on purpose: a regular expression
    // for this has to *contain* the characters it forbids, either as literals —
    // which is the bug — or as escapes, which is one editor away from being
    // turned back into literals. That is how the second instance got in. A loop
    // over character codes cannot be corrupted into passing.
    what: "no source file carries a raw control character",
    where: /\.(ts|mjs|js|rs|typ|py)$/u,
    probe: hasControlChar,
    allow: [],
  },
  {
    // The class: **another program's internal alphabet, shown to a reader.**
    //
    // `git status` reports state as two letters out of `M A D R C U ?` — an
    // alphabet that is neither English nor Hebrew, and that a writer of a sefer
    // has no reason to have learned. There are six states and there are six
    // words for them in both languages, so a drawer printing the letter has
    // handed the reader a lookup table instead of an answer.
    //
    // Written as a property access rather than as the letters themselves,
    // because forbidding `"M"` would forbid the alphabet in the module whose
    // job is to translate it. Reading `.staged` or `.worktree` *is* the act of
    // handling a raw status code, `git.ts` is the one place that may, and
    // `stateKey` is what everybody else asks. Mutation-tested by moving the
    // `f.worktree` test out of `git.ts` and into `main.ts`, which goes red
    // naming `main.ts`.
    //
    // TypeScript only, and that is the scope rather than an oversight: the
    // engine's own `git.rs` builds these fields and cannot be forbidden from
    // touching them. What the rule is about is the client, where the letters
    // would reach a screen.
    // The trailing `(?!["'])` is not decoration. Written without it, this rule
    // matched the i18n key `"git.staged"` in both dictionaries and named
    // `i18n.ts` and `main.ts` as violators — a false positive on a *string*,
    // for a rule about a *property access*. That is how a sweep teaches people
    // to silence it. An interface key is always inside quotes and always
    // closed by one immediately after, and a property access never is.
    // (The key was renamed to `git.readyToCommit` as well, because it reads
    // better; the guard stays, because the next key is not renamed yet.)
    what: "only git.ts reads git's status letters",
    where: /^ksav\/app\/(src|tools)\/.*\.(ts|mjs)$/u,
    match: /\.(?:staged|worktree)\b(?!["'])/u,
    allow: ["ksav/app/src/git.ts"],
  },
  {
    // The class: **a second place that starts a program the product already
    // drives from one.**
    //
    // Version control runs `git` as a subprocess, and every invocation has to
    // carry seven pieces of environment or it can stop and wait for a human
    // that is not there: terminal prompts off, askpass empty, ssh in batch
    // mode, the credential manager silenced. `git.rs` sets them in the one
    // function that spawns, and a test inside it holds that there is exactly
    // one such function. This is the same claim one level out — a second
    // module starting git anywhere in the product would be a second place to
    // forget them, and the symptom is a drawer that hangs rather than an error
    // anybody can read.
    //
    // Scoped to the product's own source. `docfacts.mjs` and
    // `documentation.test.mjs` run `git ls-files` to enumerate what is tracked,
    // which is a build-time question about this repository and not version
    // control for a writer's sefer; they are outside the sweep by path rather
    // than by exemption, because they are not the thing the rule is about.
    what: "one place in the product starts git",
    where: /^ksav\/(app\/src|app\/src-tauri\/src|engine\/src|wasm)\/.*\.(ts|rs)$/u,
    contains: [
      String.raw`Command::new("git")`,
      String.raw`spawn("git"`,
      String.raw`execFile("git"`,
      String.raw`execFileSync("git"`,
    ],
    allow: ["ksav/engine/src/git.rs"],
  },
  {
    // The class: **the last compile is not the pages on screen, and reaching
    // for the wrong one of them is invisible until a compile fails.**
    //
    // `runtime.lastResult` is stored unconditionally, failed compiles included,
    // and a failed compile carries `pages_svg: []`. The redraw is deliberately
    // skipped in that case — a writer mid-keystroke keeps looking at the last
    // good page rather than at a blank rectangle — so from that moment the two
    // records disagree, and everything that wanted *the pages* and reached for
    // the compile got the empty one.
    //
    // Two instances, found nine days apart and identical in shape. Print read
    // `lastResult.pages_svg` and produced a **blank sheet**, silently, on the
    // one output that is paper; `preview.ts` grew `currentPages()` for it. Then
    // the narrowed preview asked `lastResult.pages_lines` whether it needed to
    // ask the engine anything, got a stale non-empty answer, never asked, and
    // hid every page of a document using the section boundaries of one the
    // writer had already left. Neither is a bug in the reader; both are the
    // same reader reading the wrong record.
    //
    // So `pages_*` off `lastResult` is the shape, and there is no owner: the
    // record of what is drawn is written by drawing, in `preview.ts`, and
    // `currentPages()` and `hasPageLines()` are what everything asks — including
    // `preview.ts` itself, which never looks at the compile at all. `lastResult`
    // keeps its other consumers, which want the *compile* and not the pages:
    // the diagnostics, the healed count, and whether it succeeded at all.
    what: "the pages on screen are asked of the preview, not of the last compile",
    where: /^ksav\/app\/src\/.*\.ts$/u,
    match: /lastResult[?.\s]*\.\s*pages_/u,
  },
  {
    // The class: **a file is handed to the writer and nothing says so.**
    //
    // Found by exporting a PDF from the assembled application on 16 August and
    // watching the status bar read *rendering…* for eleven seconds while the
    // file sat in the downloads folder. `exportPdf` announced its *start* and
    // then said something only if something was wrong; Markdown, Org and plain
    // text said nothing at all, so they left standing whatever the last
    // operation had put there.
    //
    // `handOver` in `exports.ts` is the answer for the seven export routes, and
    // `exports.test.mjs` holds them to it. It could not see the eighth:
    // `exportDictionary` in `main.ts` wrote `ksav-dictionary.txt` and returned
    // in silence, one module outside that file's reach — which is this
    // repository's own habit, named in this file's header, of scoping the sweep
    // to where the instance was found.
    //
    // So the rule is about the *gesture*: a `download(` and the sentence that
    // names the file live within a few lines of each other. Not the enclosing
    // function, which would mean parsing one out of a ten-thousand-line file; a
    // window is enough, because the announcement belongs next to the handover
    // anyway.
    //
    // What it looks for is `exported` — the one message that says a file's name
    // back — rather than a particular surface, because the surface is not
    // always the status bar. The crash panel's rescue button relabels *itself*,
    // and it is right to: the writer is looking at a dialog covering an
    // application that has just crashed, and a line on the status bar behind it
    // is not an answer to *did my words reach the disk*.
    //
    // `dom.ts` and `files.ts` are out of scope rather than exempt, and the
    // difference matters: they *define* the mechanism, and `files.ts`'s own call
    // is the fallback inside `saveAs`, whose announcement is `save.ts`'s — a
    // save that reports itself twice is worse than one that reports itself once.
    what: "a file handed to the writer is announced beside the handover",
    // All of src/, `dom.ts` and `files.ts` out of scope rather than exempt:
    // they *define* the mechanism. The split moved callers out of `main.ts` —
    // the sweep used to read two files and went blind without being touched
    // (the audit's finding) — so `where` now names the whole tree and the two
    // mechanism files are the only exclusions.
    where: /^ksav\/app\/src\/(?!dom\.ts$|files\.ts$).*\.ts$/u,
    probe: (body) => {
      const lines = body.split("\n");
      // Enclosing top-level function per line, the same attribution
      // `opening.test.mjs` and `channels.test.mjs` use.
      const owners = [];
      let owner = null;
      for (const line of lines) {
        const fn = /^(?:export )?(?:async )?function (\w+)\b/u.exec(line);
        if (fn) owner = fn[1];
        owners.push(owner);
      }
      return lines.some((line, i) => {
        if (!/(?<![\w.])(?:files\.)?download\(/u.test(line)) return false;
        // `exportBackup` is the failure banner's own rescue button: the button
        // that summons it is labelled `t("downloadBackup")`, and that label is
        // the announcement — adding a "✓ exported" beside it would be the
        // double report this rule exists to prevent.
        if (owners[i] === "exportBackup") return false;
        const near = lines.slice(Math.max(0, i - 3), i + 8).join("\n");
        // `handOverPair` is the compact export's two-file handover (#130), and it
        // is an announcer for the same reason `handOver` is: it says both names
        // in the status line before returning.
        return !/"exported"|handOver\(|handOverPair\(/u.test(near);
      });
    },
  },
  {
    what: "footnote markers must be superscript small, not inline full-size (issue 18)",
    where: /\.typ$/u,
    contains: ["footnote(context"],
    allow: [],
  },
  {
    what: "footnote numbering must be superscript small, not plain _hb_num (issue 18)",
    where: /\.typ$/u,
    match: /numbering:\s*_\s*=>\s*if numbered\s*\{\s*_hb_num/u,
    allow: [],
  },
  {
    // #50, and the class behind it: **a value out of a document interpolated
    // into Typst source without passing through an escaper.**
    //
    // `include.rs`'s marker was `format!("#חסר_הכללה[{what}]")` for a
    // `what` that is a chapter name out of the sefer, and a content block is
    // not a string: a `]` in it closes the enclosing call and the rest is live
    // Typst. A sefer containing a part called `a]#evil[` compiled a call to
    // `evil`. It is the same class `escape.rs` exists for — that module's own
    // header records the two other implementations of "what does Typst read as
    // markup" and both were wrong — except the failing half was a caller that
    // simply did not call it.
    //
    // The rule is shaped as "a `format!` that builds Typst markup with a
    // `{…}` in a **content block**", because that is the interpolation the
    // escaper for content bodies answers, and it is the one that is dangerous.
    // A `{…}` inside a *string literal* argument is a different escaper's job
    // (`escape::string_literal`), and the two are not interchangeable — which is
    // why the rule names the bracket rather than the brace.
    //
    // Scoped to the Rust that builds Typst source, because `show_rule`'s twenty-
    // nine `{…}` interpolations are all inside `typst_str(…)` string literals
    // and are the *correct* shape; forbidding braces there would forbid the
    // assembly. What is forbidden is a brace reaching a `[…]` body.
    what: "a value out of a document never reaches a Typst content block unescaped (issue 50)",
    where: /^ksav\/engine\/src\/.*\.rs$/u,
    // The test module is cut off before scanning, as the TeX rule above cuts
    // it: a document built inside `mod tests {` from constant strings and loop
    // counters (`format!("#הערה[{body}]")` over `0..7`) is not a document value
    // reaching Typst, and a sweep that counted it would forbid every test that
    // writes a note. The marker itself is a `{` after a `[` on a real call, so
    // only shipped code can trip it.
    probe: (body) => {
      const code = body.split(/^mod tests\s*\{/mu)[0];
      return /#\s*[\p{L}][\p{L}\p{N}_]*\s*\[(?:[^\]"\\\n]|\\.)*\{/u.test(code);
    },
    // `include.rs` owns the one legitimate site: the marker, which escapes the
    // name itself before interpolating. The exemption is a claim with a test
    // attached — `engine/tests/includes.rs` proves the marker escapes every
    // character in `escape::MARKUP` — so if the marker ever stops escaping, the
    // Rust suite goes red and this exemption goes with it.
    allow: [
      "ksav/engine/src/include.rs",
      // `query_markup` wraps the output of `girsa_ksav::quote_block` and
      // `to_ksav` in one `#תיבה[…]`; those renderers escape the document's own
      // text (`girsa-ksav`'s `escape`, which escapes every markup character),
      // and `smart_navigation.rs`'s combined-sheet test compiles a quote that
      // carries `]`, `[`, `#` and `\` to prove the box closes around it.
      "ksav/engine/src/post.rs",
      // The Org importer (`format`, org → ksav) wraps converted lines in the
      // note, quote, title and table bodies, and every value it interpolates
      // has already been through `escape_marked`/`escape::content` — the two
      // ` ` sentinels in those format strings are where built markup sits,
      // and prose never is. The claim has a test: `docformat.rs`'s
      // `org_import_escapes_the_markup_a_document_contains`.
      "ksav/engine/src/docformat.rs",
      // The Word importer (`format`, docx → ksav) wraps runs in the emphasis,
      // script, table and heading calls the same way, and every value it
      // interpolates has already been through `escape::content` — its
      // `markup_characters_in_word_text_are_escaped` test proves it.
      "ksav/engine/src/docx.rs",
    ],
  },
  {
    // #329, the TeX half of the rule above: **a value out of a document
    // interpolated into TeX source without passing through an escaper.**
    //
    // Both TeX writers built their output with `write!`/`format!`, each site
    // trusted to have escaped the field it interpolated — so `font` and `lang`
    // joined `\ksavsetup` unescaped (#322), a channel's name in a `%` comment
    // was one line break from live TeX, and a paper name was written as it
    // came. `engine/src/model/tex.rs` makes the answer a type now: `Out`, the
    // writers' buffer, has no `fmt::Write` and takes a `Tex` (made only by a
    // named escaper, `Tex::file`, `Tex::key`, `Tex::label`, `Tex::length`, …)
    // or the writer's own `'static` string. `write!(out, …)` does not compile.
    //
    // What the compiler cannot see is a writer module building a string with
    // `format!`, `write!`, `writeln!` or `push_str` and then handing it through
    // `Out::own_tex`, the one named door (a document's own `#לטך`/`#קונטקסט`
    // block), or returning it as emitted source. This rule is that sweep over
    // the five writer modules; `model/tex.rs` itself is the escaped writer and
    // is not in the sweep.
    //
    // The raw builders left are not TeX, and the `own_tex` calls are the two
    // doors. Each is named on its own line below — not by file — so a new one
    // fails until the author names it here and says what it builds:
    //
    //   - `font-<hash>.<ext>`: a font's file name, for `Tex::file`.
    //   - `img-<hash>.<ext>`: an image's file name, for `Tex::file`.
    //   - `#<rrggbb>`: a colour's hex value, for `Colour.hex`.
    //   - `p.own_tex(…)`: the preamble loop over `own.latex_sources` /
    //     `own.context_sources`, the document's own bodies.
    //   - `self.out.own_tex(&f.source)`: a `Foreign` inline's own source.
    //
    // What the sweep does not see: a `String` built with `push(char)` or `+`,
    // and a writer that calls `Tex::latex` where it means `Tex::context`. The
    // first is pinned by the `own_tex` lines (their arguments cannot change
    // without changing the line); the second is a behaviour bug, and
    // `engine/tests/tex_escaping.rs` holds the behaviour of every field.
    // The test module is cut off before scanning: a test's assertion message
    // is not emitted TeX. It is cut at `mod tests {` because `strip` has
    // already taken `#[cfg(test)]` for a `#` comment.
    what: "the TeX writers build output only through the escaped Tex writer (issue 329)",
    where: /^ksav\/engine\/src\/model\/(?:latex|context|heading|paint|channels)\.rs$/u,
    probe: (body) => {
      const code = body.split(/^mod tests\s*\{/mu)[0];
      const allowed = new Set([
        'format!("font-{hash:016x}.{ext}")',
        'format!("img-{hash:016x}.{ext}")',
        'format!("#{r:02x}{g:02x}{b:02x}")',
        "p.own_tex(source.trim_matches('\\n'));",
        "Inline::Foreign(f) if f.engine == Engine::Latex => self.out.own_tex(&f.source),",
        "Inline::Foreign(f) if f.engine == Engine::Context => self.out.own_tex(&f.source),",
      ]);
      const offenders = [];
      for (const line of code.split("\n")) {
        const t = line.trim();
        if (!/(?:\b(?:format|write|writeln)!|\.push_str\(|\.own_tex\()/u.test(t)) continue;
        if (allowed.has(t)) continue;
        offenders.push(t);
      }
      return offenders.join("\n");
    },
    allow: [],
  },
  {
    // #53, and the class: **the engine's SVG reaches the DOM through the
    // allow-list, never as a string.**
    //
    // Three sites did `host.innerHTML = svg`, and the old glyph flattening made
    // it sharper by rewriting `<use>` into `<path>` with string surgery that kept
    // every attribute the `<use>` carried. A string assigned to `innerHTML` is
    // parsed as markup in the serve origin, so each attribute on it was a
    // decision the application had to get right and had not.
    //
    // Two routes into that string are closed by upstream behaviour rather than by
    // anything here — Typst base64-encodes an SVG image rather than inlining it,
    // and escapes text — and both are measured in `engine/tests/svg_output.rs`,
    // whose `alarming` list is **empty** over the whole corpus. So this rule is
    // hardening rather than the close of a live hole, which is exactly why it
    // wants a fence: a path that is safe today because of somebody else's encoder
    // is one Typst version from not being.
    //
    // The rule is the *assignment*, not the word. `innerHTML = ""` is how a pane
    // is emptied and is not what this is about, so the probe allows an empty
    // right-hand side and refuses everything else.
    what: "engine SVG never reaches innerHTML; it goes through the allow-list (issue 53)",
    where: /^ksav\/app\/src\/.*\.ts$/u,
    probe: (body) => {
      const out = [];
      const lines = body.split("\n");
      for (let i = 0; i < lines.length; i += 1) {
        const m = /\.innerHTML\s*=\s*(.+)$/u.exec(lines[i].trim());
        if (!m) continue;
        if (/^["'`]\s*["'`];?$/u.test(m[1].trim())) continue; // `= ""` clears
        out.push(`${lines.slice(Math.max(0, i - 2), i + 1).join("\n")}`);
      }
      return out.join("\n---\n");
    },
    // Two exemptions, each a claim this harness checks is still true of the file:
    //
    //   - `svgsafe.ts` **is** the allow-list. Its one assignment is the only place
    //     engine SVG may touch `innerHTML`, and `svgsafe.test.mjs` is what says
    //     the right-hand side has been through the filter.
    //   - `preview.ts` composes `<div class="page">…</div>` **around** a page. The
    //     wrapper is the application's own; the string inside it has been through
    //     `sanitizeSvg`, which is the same filter `svgsafe.ts` applies. It
    //     composes rather than building with `createElement` because
    //     `test/harness.mjs` installs no global `document` on purpose — a
    //     `document` is enough to convince `@codomirror/view` it is in a browser
    //     — and the fake host's `innerHTML` setter parses exactly this shape.
    //   - `ksav-lang.ts` is a CodeMirror widget rendering **the application's
    //     own** table markup, from the application's own renderer. It is not
    //     engine output and never was. It is listed because it is the *other*
    //     `innerHTML` in `src/`, and a rule that names only the one it noticed
    //     reads like it was written for the one it noticed.
    allow: ["ksav/app/src/svgsafe.ts", "ksav/app/src/preview.ts", "ksav/app/src/ksav-lang.ts"],
  },
  {
    // #177, and the class: **a confirmation is the application's, never the
    // browser's.**
    //
    // The history panel's *Clear* button was the last `confirm()` in `src/`, and
    // every other destructive question in this product already went through the
    // small modal (`wiring.confirm(message, { danger })`) — `restoreSnapshot`,
    // twenty lines above it in the same file, did. Three things are wrong with
    // the native one and none of them are taste:
    //
    //   - it does not follow the interface language's direction or the theme,
    //     so a Hebrew writer met an English-shaped dialog;
    //   - it blocks the event loop, so the preview and the compile freeze behind
    //     it;
    //   - in a Tauri WKWebView `window.confirm` is **not implemented** without
    //     the dialog plugin — it returns `false` and the button does nothing,
    //     silently, on the shipped macOS build.
    //
    // The same is true of `alert()` and `prompt()`: a review panel interpolated
    // a `prompt()` result straight into a Typst call (`typst-escape.ts`'s own
    // header), and neither of those exists in a WKWebView either.
    //
    // The rule matches a bare call — not `.confirm(` on the wiring object. A
    // *declaration* is not a call either: `SnapshotsWiring` and
    // `SettingsWiring` both say `confirm(message: string, …): Promise<boolean>`,
    // and a rule that forbade naming the thing it wants called would forbid
    // every wiring interface in the product. So the probe reads the return type
    // that follows the closing paren, which a call never has.
    what: "a confirmation is the application's modal, never a native dialog (issue 177)",
    where: /^ksav\/app\/src\/.*\.ts$/u,
    probe: (body) => {
      const out = [];
      for (const line of body.split("\n")) {
        if (!/(?:^|[^.\w$])(?:window\.)?(?:confirm|alert|prompt)\s*\(/u.test(line)) continue;
        if (/\)\s*:\s*(?:Promise<\s*boolean\s*>|boolean|string|null|void)\s*;/u.test(line)) continue;
        out.push(line.trim());
      }
      return out.join("\n");
    },
    allow: [],
  },
  {
    // #170, and the class: **a setting is not a property of the pane you are
    // standing in.**
    //
    // UAT 6 closed with *"it looks like typewriter mode is on even when
    // unchecked"*, and there was no bug in the code anybody read: the extension
    // was rebuilt on the toggle and the CSS is scoped to `[data-typewriter]`, so
    // the look could not outlive the flag **in the pane it was toggled in**. It
    // could outlive it in the pane beside it. Seven settings — theme, prose,
    // direction, focus, typewriter, autocomplete, bracket pairing, whitespace —
    // were reconfigured on `runtime.view`, the view that had focus, so a split
    // window kept the old answer in the half nobody was standing in. Reproduced
    // by driving it: on in pane 1, click pane 2, uncheck, and pane 1 goes on
    // holding its line at half-height with 50vh of padding above and below it
    // while the checkbox says off.
    //
    // The editing mode had already been fixed this way — a pane without vim
    // *types* the commands into the sefer — and it has an acceptance step to
    // itself. This is the same rule for every compartment a setting reaches:
    // through `toEveryPane`, never `runtime.view.dispatch`.
    what: "a setting reaches every source pane, not the one that had focus (issue 170)",
    where: /^ksav\/app\/src\/.*\.ts$/u,
    probe: (body) => {
      const out = [];
      const call = /runtime\.view\.dispatch\s*\(/gu;
      let m;
      while ((m = call.exec(body)) !== null) {
        // The effects argument, near enough: a compartment reconfigure names its
        // compartment within the first couple of lines of the call.
        const near = body.slice(m.index, m.index + 400);
        if (/Compartment\.reconfigure/u.test(near)) {
          out.push(`line ${body.slice(0, m.index).split("\n").length}: runtime.view.dispatch with a compartment reconfigure`);
        }
      }
      return out.join("\n");
    },
    allow: [],
  },
  {
    // #178, and the class: **a placeholder is not a name.**
    //
    // The issue named six controls with no accessible name; measured in the
    // assembled application there were nine, and every one of them had a
    // placeholder. That is not a coincidence — a placeholder is the thing a
    // control shows *instead of* being named, and it is the wrong substitute for
    // four reasons that all cost the same writer something:
    //
    //   - it disappears the moment they type, so the box loses its identity at
    //     exactly the point they are lost in it;
    //   - several screen readers never announce it at all, so the control is
    //     "edit text" and nothing else;
    //   - it is what the translation pass moves, which is why an interface in the
    //     other language kept one Hebrew hint in an English drawer;
    //   - and it cannot say *what the value means* — "ריק = לפי …" is a rule the
    //     row's caption should carry, not a ghost in an empty box.
    //
    // So: a control literal that shows a placeholder carries a name as well —
    // `aria-label` or `aria-labelledby`, in the same object so the two cannot
    // drift. Its `data-i18n-label` travels with it, because `panels.ts` rewrites
    // `aria-label` from the dictionary on a language switch and a control named
    // only at construction would go on announcing yesterday's language.
    //
    // **What this cannot see, and what covers it.** A control built by one of the
    // generic constructors (`textField`, `selectControl`, `unitControl`, …) takes
    // its name from the `<label>` the caller wraps it in, which is correct HTML
    // and invisible to a source scan. Those are measured instead, in the
    // assembled application: `.github/scripts/acceptance.mjs` step 8 asks every
    // surface it opens whether any visible control on it is nameless. Two sweeps
    // for two shapes of the same mistake.
    what: "a control that shows a placeholder is named too (issue 178)",
    where: /^ksav\/app\/src\/.*\.ts$/u,
    probe: unnamedPlaceholder,
    allow: [],
  },
  {
    // #169, and the class: **a hot path asks the cache once and takes the answer
    // it already has.**
    //
    // The TypeScript scanner this rule was written against is gone (#443); the
    // scan is one wasm call now. What the rule still forbids is a scan that
    // walks the document a second time for its delimiter list: the facts come
    // from the module's answer, and `delims` is rebuilt from them on demand.
    what: "a scan takes its facts from one lexer answer, never a second delimiters() walk (issue 169)",
    where: /^ksav\/app\/src\/spans\.ts$/u,
    probe: (body) => {
      const inner = functionBody(body, "scanFromImage");
      if (inner == null) return "scanFromImage is gone";
      return /\bdelimiters\s*\(/u.test(inner)
        ? "scanFromImage calls delimiters() for facts it already has"
        : "";
    },
    allow: [],
  },
  {
    // #169 again, from the other end: **a decision that depends only on a name is
    // made once per name, not once per node.**
    //
    // `classify` used to run the whole ladder against every node — up to eight
    // hash lookups to decide that `#תא` is a cell — on a document where `הערה`
    // and `פריט` and `תא` are each written thousands of times. The tables are
    // module constants with no writer, so the answer cannot change inside a
    // document; the memo in `kindOf` remembers it, and `decide` is the only
    // place that reads them.
    //
    // The sweep is the second half, and it is the half that matters: a table
    // read that creeps back into `classify` is a second dispatch path that will
    // disagree with the memo the day one of them is edited.
    what: "a command name is classified in one place, not per node (issue 169)",
    where: /^ksav\/app\/src\/spans\.ts$/u,
    probe: (body) => {
      const inner = functionBody(body, "classify");
      if (inner == null) return "classify is gone";
      const tables = /\b(NOT_HEADINGS|FIXED_HEADINGS|NAMED_HEADINGS|GENERIC_HEADINGS|LIST_KINDS|ITEM_NAMES|TABLE_NAMES|CELL_KINDS)\b/u.exec(inner);
      return tables
        ? `classify reads ${tables[1]} itself instead of asking kindOf`
        : "";
    },
    allow: [],
  },
  {
    // #182, and the class: **a structure built per keystroke for a reader that
    // runs later.**
    //
    // `lexCore` allocated one `Delimiter` per bracket — 30,780 of them on a
    // 993-page sefer, 6.2% of the scan plus its garbage — into `Scan.delims`,
    // which on the keystroke path nobody reads. The wasm lexer records bracket
    // positions as numbers (frames plus packed closers) and `delimits.ts`
    // rebuilds the objects on first read.
    //
    // The rule is the shape rather than the instance: the scan assembly may not
    // build `Delimiter` objects itself for a large document.
    what: "the lexer records bracket positions as numbers, not as objects (issue 182)",
    where: /^ksav\/app\/src\/spans\.ts$/u,
    probe: (body) => {
      const inner = functionBody(body, "scanFromImage");
      if (inner == null) return "scanFromImage is gone";
      return /\bch\s*:\s*["'`[({]/u.test(inner)
        ? "scanFromImage allocates a Delimiter object per bracket on the keystroke path"
        : "";
    },
    allow: [],
  },
  {
    // The class: **a reader takes its own copy of the editor's document.**
    //
    // `docTextOf` flattens one version of the document once and hands every
    // reader the same string, which is also what lets `scan`'s memo answer with
    // a pointer comparison instead of a comparison of the text. A reader that
    // calls `doc.toString()` for itself pays the copy again, and then pays for
    // being compared with every scan held — and nothing says so, because the
    // answer is the same.
    //
    // Nine call sites did, in a sefer of 649,491 characters: `tagdim.ts` on every
    // keystroke and every caret move, with the dimming on by default;
    // `tagselect.ts` on every click in the text; `sourcemotion.ts` on every
    // word-motion key; `indent.ts` on every keystroke while the indent view is
    // on; `ksav-lang.ts` once per folded range, so folding every heading copied
    // the sefer once per heading; `compile.ts` once per background document
    // compiled; and `reveal.ts` and `main.ts` once per command. Found by
    // counting what a keystroke copies out of the document in the built
    // application: two documents, where the scan owes one.
    //
    // `sliceString(0)` is the same copy under its other name, and
    // `sliceString(from, doc.length)` is most of it: the fold service took
    // one of those for every block-comment opener on screen, on every edit, to
    // look for the closer.
    what: "the editor's document is flattened in one place, by docTextOf",
    where: /^ksav\/app\/src\/.*\.ts$/u,
    match: /[dD]oc\s*\.\s*(?:toString\(\s*\)|sliceString\(\s*0\s*\))|sliceString\([^()]*\.length\s*\)/u,
    allow: ["ksav/app/src/spans.ts"],
  },
  {
    // The class: **something other than CodeMirror writes into CodeMirror's
    // content element.**
    //
    // CodeMirror watches that element for mutations it did not make, because
    // that is what typing looks like to it: the browser edits the DOM, the
    // observer fires, and the editor reads the text back out of the DOM to find
    // what changed. Anything else that adds or removes a child there is taken
    // for typing and answered the same way — and for a child of the content
    // element itself the place to read from runs to the end of the document.
    //
    // `indent.ts` measured the pane's width by appending a probe span there and
    // removing it, after every update that moved the geometry, whether the
    // indent view was on or not. Counted in the built application at 634 KB:
    // one observer flush with records after every keystroke, 1.9–3.7 ms each,
    // spent copying the document from the caret's screen to its end and
    // comparing it with itself.
    //
    // The element is CodeMirror's. A measurement goes beside it.
    what: "nothing but CodeMirror writes into CodeMirror's content element",
    where: /^ksav\/app\/src\/.*\.ts$/u,
    match: /querySelector(?:All)?(?:<[^>]*>)?\(\s*["'`][^"'`]*\.cm-(?:content|line)\b|contentDOM\s*\.\s*(?:append|appendChild|prepend|insertBefore|replaceChildren|insertAdjacent\w+|innerHTML|textContent\s*=)/u,
    allow: [],
  },
];

/**
 * The source of one top-level function, from its own declaration to the next
 * top-level declaration, or null if it is not there.
 *
 * **Not** brace-matched, and the first version of this was: it took the first
 * `{` after the name, which for `lexCore` is its *return type* — so the probe
 * looked at a type annotation, found no allocation in it, and passed while the
 * allocation it was written to forbid sat six hundred lines further down. The
 * lesson is the one this file is about, arriving through its own test.
 *
 * A function in this repository is a top-level statement, so the next statement
 * that starts at column zero ends it — which is also how a reader finds it.
 */
function functionBody(body, name) {
  const at = body.search(new RegExp(`^(?:export\\s+)?function\\s+${name}\\s*\\(`, "mu"));
  if (at < 0) return null;
  const rest = body.slice(at);
  const end = rest.search(/\n(?:export\s+)?(?:function|interface|type|const|class)\b/u);
  return end < 0 ? rest : rest.slice(0, end);
}

/**
 * The object literal of every `el("input" | "select" | "textarea", {…})` in a
 * file that shows a placeholder and gives no name.
 *
 * The literal is read by brace depth rather than by a regular expression,
 * because a regular expression for "inside an object literal" is the kind of
 * pattern that passes on the file it was written for and quietly stops matching
 * one brace later. Strings are not tracked: an unbalanced brace inside a string
 * in one of these options objects would be the first of that file's problems.
 */
function unnamedPlaceholder(body) {
  const out = [];
  const open = /el\(\s*"(input|select|textarea)"/gu;
  let m;
  while ((m = open.exec(body)) !== null) {
    const start = body.indexOf("{", m.index + m[0].length);
    if (start < 0) continue;
    let depth = 0;
    let end = start;
    for (; end < body.length; end += 1) {
      const c = body[end];
      if (c === "{") depth += 1;
      else if (c === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    const literal = body.slice(start, end);
    const shows = /placeholder\s*:/u.test(literal) || /"data-i18n-placeholder"\s*:/u.test(literal);
    const named = /["']?aria-label(?:ledby)?["']?\s*:/u.test(literal);
    if (shows && !named) {
      const line = body.slice(0, m.index).split("\n").length;
      out.push(`line ${line}: <${m[1]}> with a placeholder and no aria-label`);
    }
  }
  return out.join("\n");
}

/** Any character below space that is not tab, newline or carriage return. */
function hasControlChar(body) {
  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i);
    if (c < 32 && c !== 9 && c !== 10 && c !== 13) return true;
  }
  return false;
}

/** Does this file break the rule? */
function breaks(rule, body) {
  if (rule.probe) return rule.probe(body);
  if (rule.match) {
    // A `/g` regex's `test` starts at `lastIndex`, so a match in one owner left
    // the position behind for the next file's check.
    rule.match.lastIndex = 0;
    return rule.match.test(body);
  }
  return rule.contains.some((fragment) => body.includes(fragment));
}

export async function run() {
  // The class: **local scratch and one machine's editor permissions, tracked as
  // if they were source.** `.preview-tmp/`, `.freebuff/` and
  // `.claude/settings.local.json` came in with a commit and stayed: the last is
  // a local permission file whose 123 Bash allow rules would pre-approve those
  // commands for anybody who opens the repo with Claude Code, and the first two
  // are somebody's scratch output. They belong to the machine, never the tree.
  {
    const tracked = execFileSync("git", ["ls-files", "--cached"], { cwd: ROOT, encoding: "utf8" })
      .split(/\r?\n/u)
      .filter(Boolean);
    const junk = tracked.filter((f) =>
      /^(?:\.preview-tmp\/|\.freebuff\/|\.claude\/settings\.local\.json$)/u.test(f),
    );
    check("no local scratch output or editor permission file is tracked", junk, []);
    const ignored = spawnSync("git", ["check-ignore", "-q", ".claude/settings.local.json"], { cwd: ROOT });
    check(
      "`.claude/settings.local.json` is git-ignored, so it stays on the machine that wrote it",
      ignored.status,
      0,
    );
  }

  const files = sources();
  ok("the sweep found the repository", files.length > 150, `${files.length} files`);
  // Every language, or a rule that only ever looks at TypeScript would pass by
  // never meeting the Rust it is about.
  for (const ext of ["ts", "mjs", "rs", "typ", "py"]) {
    ok(
      `…including its ${ext} files`,
      files.some(([f]) => f.endsWith(`.${ext}`)),
    );
  }

  for (const rule of RULES) {
    const looked = files.filter(([f]) => rule.where.test(f));
    ok(`${rule.what}: the sweep reached some files`, looked.length > 0, `${looked.length}`);

    // A rule with no exemptions says so by having none. `rule.allow` was
    // required, so the first prohibition that genuinely applied everywhere had
    // to write `allow: []` to say "nothing" — and an empty list reads like an
    // exemption somebody removed rather than one that never existed.
    const allow = rule.allow ?? [];
    const guilty = looked
      .filter(([f]) => !allow.includes(f))
      .filter(([, s]) => breaks(rule, s))
      .map(([f]) => f);
    check(rule.what, guilty, []);

    // An exemption is a claim with a test attached. A file listed as the owner
    // of a rule and no longer containing what it owns is either a moved
    // authority nobody updated here, or a rule that has quietly stopped
    // matching anything at all — and the second is how a green sweep comes to
    // guard nothing.
    for (const owner of allow) {
      const found = looked.find(([f]) => f === owner);
      ok(`…and ${owner} is in the sweep`, !!found);
      if (found) {
        ok(`…and still owns "${rule.what}"`, breaks(rule, found[1]), owner);
      }
    }
  }
}
