// `UAT.org`, made executable (#369).
//
//   node test/rules/uat.mjs
//
// # Why
//
// `UAT.org` is the owner's first hours in the product, written down as he used
// it: 34 complaints, in his words, in two sittings. It is the cheapest list of
// real bugs in this repository and it is the only one written by the person the
// product is for — and not one line of it was executable, or carried by
// anything, or even numbered. #128 is a UAT line that became an issue and then a
// bug of its own, and it got there by somebody remembering.
//
// So this file gives every line a row and one of three carriers:
//
//   issue N    an open issue carries it today
//   wish       it is a preference, not a bug: the row says why
//   nothing    nothing carries it — no issue, no fence. The line is here so it
//              is not lost, and the count of these is the number to watch
//
// The check's job is small and strict: **a line with no row is red.** That is
// what keeps the list alive after this file is written, which is the whole
// difference between a document and a work list.
//
// The workbook the writer compiles is read here too (#483). `UAT.ksav` once
// carried the tail of a shell heredoc — a bare `EOF` and the absolute command
// line that compiled it — after the document's closing `]`, and the compiler
// printed both lines as prose on the last page of the acceptance PDF. Neither
// UAT document is a shell session: a leftover line is red, and `UAT.ksav` must
// end at its closing bracket with only its numbered sections above it.
//
// # What it does not claim
//
// A row does not say the complaint is still true, and it does not say a fence
// would catch its return. `nothing` records that nobody is watching, which is
// the honest answer for most of them: the UAT was written months ago against a
// product that has changed a great deal, and stamping "fenced" on a complaint
// nobody has looked at since would be the same lie as a check that cannot go
// red.

import { check, ok, summary } from "../harness.mjs";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { dirOf } from "../../tools/paths.mjs";

const HERE = dirOf(import.meta.url);
const REPO = path.resolve(HERE, "..", "..", "..", ".."); // `test/rules/` → the repository root, where `UAT.org` lives
const UAT = path.join(REPO, "UAT.org");
const UATKSAV = path.join(REPO, "UAT.ksav");

/** How many numbered sections the acceptance workbook has. */
const SECTIONS = 15;

/** A complaint: a bullet, `-` or `_` (one line was typed with `_`), numbered. */
export function complaints(text) {
  return text
    .split("\n")
    .map((line, i) => ({ line: i + 1, text: line.replace(/^[-_]\s*/u, "").trim() }))
    .filter((c, i, all) => /^[-_]\s/u.test(all.length ? text.split("\n")[c.line - 1] : ""));
}

/**
 * Shell session fragments pasted into a document (#483).
 *
 * The footer `UAT.ksav` carried was a heredoc terminator on a line of its own
 * and an absolute path invoked with a pipeline and a redirection. Neither UAT
 * document is a shell session, so each of those shapes is a leftover rather
 * than prose. Typst display math (`$ … $`) is not a prompt and is left alone.
 * Each match carries the rule that matched it, so a red says which shape it
 * saw.
 */
export function shellLeftovers(text) {
  const found = [];
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (!line) continue;
    const why = /^(?:EOF|__END__|END_OF_FILE)$/u.test(line)
      ? "a heredoc terminator on a line of its own"
      : /^(?:~\/|\/(?:home|usr|opt|tmp|Users|nix|mnt|var)\/)\S*/u.test(line)
        ? "a command invoked by an absolute path"
        : /2>&1/u.test(line) || /\|\s*(?:head|tail|grep|cat|tee|sort|wc|less|more)\b/u.test(line)
          ? "a shell pipeline or redirection"
          : null;
    if (why) found.push({ line: i + 1, text: line, why });
  }
  return found;
}

/**
 * The rows. `line` is the line in `UAT.org`; `starts` is the first few words, so
 * an edit to the complaint is noticed rather than silently re-pointed.
 *
 * The classification was done by reading each line on 13 December 2026 and
 * asking one question: does an open issue carry this? Where the answer needed a
 * judgement I could not make from the tree, the row says `nothing` rather than
 * guessing.
 *
 * `closed: N` names the November "[UAT N]" issue that was closed as fixed. A
 * closed issue is a claim, not a watcher: row 20's was closed and is broken
 * again (#388). test/rules/uatlive.mjs re-asks the rows a module can answer;
 * the count printed below is how many claims nothing re-asks yet.
 */
const ROWS = [
  { line: 1, starts: "When scrolling up in the source", closed: 119, carrier: "nothing", note: "the scroll policy fights the caret; nobody has an issue for it" },
  { line: 2, starts: "Every time I click a heading", closed: 134, carrier: 345, note: "the heading context bar appears and shifts the workspace" },
  { line: 3, starts: "The prose mode button", closed: 134, carrier: "nothing", note: "the A is always lit, so on and off look the same" },
  { line: 4, starts: "I tried import from org", closed: 134, carrier: "nothing", note: "a fatal crash on the menu item; #365's corpus work is the nearest thing to it" },
  { line: 5, starts: "shortcut keys seem not to work", closed: 134, carrier: 164, note: "the e.code / e.key split is decided by record only" },
  { line: 6, starts: "The scroll speed through settings", closed: 170, carrier: "nothing", note: "typewriter mode on or off cannot be told apart" },
  { line: 7, starts: "There should be a shortcut", closed: 121, carrier: "wish", note: "asking for a key to leave a bracket; no bug either way" },
  { line: 8, starts: "Even when typing hebrew", closed: 122, carrier: "nothing", note: "the caret sits on the wrong side of the last letter in the source" },
  { line: 9, starts: "I can't figure out how to make a new paragraph", closed: 123, carrier: "nothing", note: "no way into a paragraph inside a note item" },
  { line: 10, starts: "Pressing enter in the middle of a footnote", closed: 134, carrier: "nothing", note: "Enter in a note inside a list writes the word פריט into it" },
  { line: 11, starts: "Error messages, when clicking on the red", closed: 124, carrier: "nothing", note: "the diagnostics panel is covered by the preview" },
  { line: 12, starts: "There is no way to type", closed: 134, carrier: "nothing", note: "a bracket cannot be closed alone: both are always typed" },
  { line: 13, starts: "When I click file - open", closed: 125, carrier: "nothing", note: "a crash on File → Open" },
  { line: 14, starts: "Enhancement - I think unless a mode is enabled", carrier: 126, note: "source navigation should optionally skip Typst markup" },
  { line: 15, starts: "Save as crashes ksav", closed: 125, carrier: "nothing", note: "a crash on Save As" },
  { line: 16, starts: "Import from word crashes ksav", closed: 134, carrier: "nothing", note: "a crash on Word import; #366 now measures what the importer does, not whether it crashes" },
  { line: 17, starts: "The copy a link error message", closed: 134, carrier: "nothing", note: "the no-Girsa message is cryptic" },
  { line: 18, starts: "In export as pdf", closed: 127, carrier: "nothing", note: "no choice of where a PDF goes" },
  { line: 19, starts: "There are a bunch of ways to make a new document", carrier: 128, note: "document identity and the Documents/File menus are duplicated" },
  { line: 20, starts: "In the exported txt file", closed: 129, carrier: 388, note: "#129 fixed the command spelling; the writer's `\\` still leaks, asked by uatlive.mjs" },
  { line: 21, starts: "The exported typst file", closed: 130, carrier: "nothing", note: "the emitted Typst is enormous; no issue measures its size" },
  { line: 22, starts: "It saves a .doc", closed: 131, carrier: "nothing", note: "Word export writes .doc for a .docx file" },
  { line: 23, starts: "The html exported is LTR", closed: 132, carrier: "nothing", note: "HTML export ignores the document's direction" },
  { line: 24, starts: "At least in the provided article template", carrier: "nothing", note: "the endnote sits against the last line of text" },
  { line: 25, starts: "The notion of document name and file name", carrier: 128, note: "the same duplication seen from the writer's side" },
  { line: 26, starts: "Many things (like new doc, save as)", carrier: 128, note: "duplicated menu items, and both Save As paths crash" },
  { line: 27, starts: "It is not easy to tell what the different icons do", carrier: 128, note: "icon-only rows in the document menu" },
  { line: 28, starts: "Now, ksav will not open", closed: 195, carrier: "nothing", note: "the installed shortcut outlived the binary it named (#195 closed with docs/troubleshooting.md); the shell now reports a stale .desktop/.lnk at startup (src-tauri/src/shortcut.rs) and ksav/app/test/rules/shortcut.mjs watches the tree half; installing and clicking the shortcut stays manual" },
  { line: 30, starts: "An english ksav doc open RTL", closed: 135, carrier: "nothing", note: "an English document opens right to left" },
  { line: 31, starts: "The right align button is the one on the left", closed: 136, carrier: "nothing", note: "the alignment control is mirrored, and the setting to force LTR did not take" },
  { line: 32, starts: "Scrolling in the source makes jerky scrolling", closed: 137, carrier: "nothing", note: "the preview follows the source badly, and never reaches its top" },
  { line: 33, starts: "When I select all", carrier: "nothing", note: "select-all scrolls the preview to the end" },
  { line: 34, starts: "It is easy to swap or split", closed: 138, carrier: 352, note: "opening another document in a tab; the arrangement half is #352's" },
  { line: 35, starts: "Move to a new tab often does not work", closed: 139, carrier: "nothing", note: "moving a pane between tabs duplicates or destroys; no issue covers it" },
];

/** Every test's text, minus the files that only list issues (this one, expected.mjs). */
function testTexts() {
  const out = [];
  const walk = (dir, ext) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!["corpus", "node_modules", "fixtures"].includes(e.name)) walk(p, ext); }
      else if (ext.test(e.name) && !["uat.mjs", "expected.mjs"].includes(e.name)) out.push(readFileSync(p, "utf8"));
    }
  };
  walk(path.join(HERE, ".."), /\.mjs$/u);
  walk(path.join(HERE, "../../../engine/tests"), /\.rs$/u);
  walk(path.join(HERE, "../../../engine/src"), /\.rs$/u);
  return out;
}

export async function run() {
  const text = readFileSync(UAT, "utf8");
  const lines = text.split("\n");
  const ksavText = readFileSync(UATKSAV, "utf8");
  const ksavLines = ksavText.split("\n");

  // 0. the two UAT documents are text, not a shell session (#483)
  const leftovers = [
    ...shellLeftovers(ksavText).map((l) => `UAT.ksav:${l.line}: ${l.text} — ${l.why}`),
    ...shellLeftovers(text).map((l) => `UAT.org:${l.line}: ${l.text} — ${l.why}`),
  ];
  check("uat · neither UAT document carries a shell leftover", leftovers, []);

  // The detector has to be able to fail: the exact two lines the footer was is
  // its first case, and a Typst display formula is the line it must leave alone.
  check(
    "uat · the shell-leftover detector flags the footer UAT.ksav had",
    shellLeftovers(
      "EOF\n/home/shaul/ksav/ksav/engine/target/release/ksav /home/shaul/ksav/UAT.ksav /tmp/uatout 2>&1 | head -40",
    ).map((l) => l.line),
    [1, 2],
  );
  check(
    "uat · the shell-leftover detector leaves Typst display math alone",
    shellLeftovers('$ integral_0^1 x^2 "dx" = 1/3 $'),
    [],
  );

  // The workbook ends where its `#document(…)[…]` call ends, and its level-1
  // headings are the fifteen numbered sections in order and then the
  // conclusion — nothing else at that level.
  let end = ksavLines.length - 1;
  while (end >= 0 && ksavLines[end].trim() === "") end--;
  check("uat · UAT.ksav ends at the closing bracket of its document", ksavLines[end]?.trim(), "]");

  const LEVEL1 = "#hlevel(level: 1)[";
  const topLevel = ksavLines
    .map((line) => line.trim())
    .filter((line) => line.startsWith(LEVEL1) && line.endsWith("]"))
    .map((line) => line.slice(LEVEL1.length, -1));
  const unnumbered = topLevel
    .slice(0, -1)
    .flatMap((heading, i) => (heading.startsWith(`${i + 1}. `) ? [] : [`${i + 1}: ${heading}`]));
  check("uat · UAT.ksav's top-level headings are its numbered sections 1..15 in order", unnumbered, []);
  check("uat · UAT.ksav has fifteen numbered sections", topLevel.length - 1, SECTIONS);
  check("uat · UAT.ksav ends on its conclusion", topLevel.at(-1), "Conclusion");

  const numbered = lines.map((line, i) => ({ line: i + 1, text: line.trim() })).filter((c) => /^[-_]\s/u.test(c.text));

  ok("uat · the file still has its complaints", numbered.length >= 30, `${numbered.length} bullet lines`);

  // 1. every complaint has exactly one row
  const missing = numbered.filter((c) => !ROWS.some((r) => r.line === c.line)).map((c) => `${c.line}: ${c.text.slice(0, 50)}`);
  check("uat · every complaint in UAT.org has a row", missing, []);

  // 2. a row's line is still that complaint
  const moved = ROWS.filter((r) => {
    const line = (lines[r.line - 1] ?? "").trim();
    return !line.replace(/^[-_]\s*/u, "").startsWith(r.starts);
  }).map((r) => `line ${r.line}: expected it to start ${JSON.stringify(r.starts)}`);
  check("uat · every row still points at the complaint it was written for", moved, []);

  // 3. a row's carrier is one of the three, and each is a claim
  const bad = ROWS.filter((r) => !(Number.isInteger(r.carrier) || ["wish", "nothing"].includes(r.carrier)));
  check("uat · every row names an issue, a wish or nothing", bad.map((r) => `line ${r.line}`), []);

  const silent = ROWS.filter((r) => typeof r.carrier === "string" && !r.note?.trim());
  check("uat · a row with no issue says why in one line", silent.map((r) => `line ${r.line}`), []);

  // 4. a November fix is a claim, and a claim is recorded, not trusted (#388)
  const badClosed = ROWS.filter((r) => "closed" in r && !Number.isInteger(r.closed));
  check("uat · a row's closed issue is an issue number", badClosed.map((r) => `line ${r.line}`), []);

  // Measured, not written down: which tests name the closed issue (the fixer's
  // question), and whether uatlive.mjs re-asks the row in the writer's words.
  // Row 20 is why the two are counted apart: #129 was named in
  // markdown.test.mjs and still broke for the writer's `\\`.
  const tests = testTexts();
  const live = readFileSync(path.join(HERE, "uatlive.mjs"), "utf8");
  const closed = ROWS.filter((r) => Number.isInteger(r.closed));
  const fenced = closed.filter((r) => tests.some((t) => new RegExp(`#${r.closed}\\b`, "u").test(t)));
  const reasked = closed.filter((r) => live.includes(`uatlive · ${r.line} ·`));
  const bare = closed.filter((r) => !fenced.includes(r) && !reasked.includes(r));
  ok("uat · the measurement sees the one row uatlive re-asks", reasked.some((r) => r.line === 20), reasked.map((r) => r.line).join(","));

  const carried = ROWS.filter((r) => Number.isInteger(r.carrier)).length;
  const wishes = ROWS.filter((r) => r.carrier === "wish").length;
  const unwatched = ROWS.filter((r) => r.carrier === "nothing").length;
  console.log(
    `  ${ROWS.length} complaints — carried by an issue: ${carried}, wishes: ${wishes}, nobody watching: ${unwatched}\n` +
      `  ${closed.length} closed as fixed — a test names the issue: ${fenced.length}, ` +
      `re-asked in the writer's words: ${reasked.length}, a claim only: ${bare.length}` +
      (bare.length ? ` (rows ${bare.map((r) => `${r.line}/#${r.closed}`).join(", ")})` : ""),
  );
  process.exitCode = summary("uat") ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
