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
// # What it does not claim
//
// A row does not say the complaint is still true, and it does not say a fence
// would catch its return. `nothing` records that nobody is watching, which is
// the honest answer for most of them: the UAT was written months ago against a
// product that has changed a great deal, and stamping "fenced" on a complaint
// nobody has looked at since would be the same lie as a check that cannot go
// red.

import { check, ok, summary } from "../harness.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { dirOf } from "../../tools/paths.mjs";

const HERE = dirOf(import.meta.url);
const REPO = path.resolve(HERE, "..", "..", "..", ".."); // `test/rules/` → the repository root, where `UAT.org` lives
const UAT = path.join(REPO, "UAT.org");

/** A complaint: a bullet, `-` or `_` (one line was typed with `_`), numbered. */
export function complaints(text) {
  return text
    .split("\n")
    .map((line, i) => ({ line: i + 1, text: line.replace(/^[-_]\s*/u, "").trim() }))
    .filter((c, i, all) => /^[-_]\s/u.test(all.length ? text.split("\n")[c.line - 1] : ""));
}

/**
 * The rows. `line` is the line in `UAT.org`; `starts` is the first few words, so
 * an edit to the complaint is noticed rather than silently re-pointed.
 *
 * The classification was done by reading each line on 13 December 2026 and
 * asking one question: does an open issue carry this? Where the answer needed a
 * judgement I could not make from the tree, the row says `nothing` rather than
 * guessing.
 */
const ROWS = [
  { line: 1, starts: "When scrolling up in the source", carrier: "nothing", note: "the scroll policy fights the caret; nobody has an issue for it" },
  { line: 2, starts: "Every time I click a heading", carrier: 345, note: "the heading context bar appears and shifts the workspace" },
  { line: 3, starts: "The prose mode button", carrier: "nothing", note: "the A is always lit, so on and off look the same" },
  { line: 4, starts: "I tried import from org", carrier: "nothing", note: "a fatal crash on the menu item; #365's corpus work is the nearest thing to it" },
  { line: 5, starts: "shortcut keys seem not to work", carrier: 164, note: "the e.code / e.key split is decided by record only" },
  { line: 6, starts: "The scroll speed through settings", carrier: "nothing", note: "typewriter mode on or off cannot be told apart" },
  { line: 7, starts: "There should be a shortcut", carrier: "wish", note: "asking for a key to leave a bracket; no bug either way" },
  { line: 8, starts: "Even when typing hebrew", carrier: "nothing", note: "the caret sits on the wrong side of the last letter in the source" },
  { line: 9, starts: "I can't figure out how to make a new paragraph", carrier: "nothing", note: "no way into a paragraph inside a note item" },
  { line: 10, starts: "Pressing enter in the middle of a footnote", carrier: "nothing", note: "Enter in a note inside a list writes the word פריט into it" },
  { line: 11, starts: "Error messages, when clicking on the red", carrier: "nothing", note: "the diagnostics panel is covered by the preview" },
  { line: 12, starts: "There is no way to type", carrier: "nothing", note: "a bracket cannot be closed alone: both are always typed" },
  { line: 13, starts: "When I click file - open", carrier: "nothing", note: "a crash on File → Open" },
  { line: 14, starts: "Enhancement - I think unless a mode is enabled", carrier: 126, note: "source navigation should optionally skip Typst markup" },
  { line: 15, starts: "Save as crashes ksav", carrier: "nothing", note: "a crash on Save As" },
  { line: 16, starts: "Import from word crashes ksav", carrier: "nothing", note: "a crash on Word import; #366 now measures what the importer does, not whether it crashes" },
  { line: 17, starts: "The copy a link error message", carrier: "nothing", note: "the no-Girsa message is cryptic" },
  { line: 18, starts: "In export as pdf", carrier: "nothing", note: "no choice of where a PDF goes" },
  { line: 19, starts: "There are a bunch of ways to make a new document", carrier: 128, note: "document identity and the Documents/File menus are duplicated" },
  { line: 20, starts: "In the exported txt file", carrier: "nothing", note: "header breaks and the slashes that made them survive into text, md and org exports" },
  { line: 21, starts: "The exported typst file", carrier: "nothing", note: "the emitted Typst is enormous; no issue measures its size" },
  { line: 22, starts: "It saves a .doc", carrier: "nothing", note: "Word export writes .doc for a .docx file" },
  { line: 23, starts: "The html exported is LTR", carrier: "nothing", note: "HTML export ignores the document's direction" },
  { line: 24, starts: "At least in the provided article template", carrier: "nothing", note: "the endnote sits against the last line of text" },
  { line: 25, starts: "The notion of document name and file name", carrier: 128, note: "the same duplication seen from the writer's side" },
  { line: 26, starts: "Many things (like new doc, save as)", carrier: 128, note: "duplicated menu items, and both Save As paths crash" },
  { line: 27, starts: "It is not easy to tell what the different icons do", carrier: 128, note: "icon-only rows in the document menu" },
  { line: 28, starts: "Now, ksav will not open", carrier: "nothing", note: "the application would not start at all" },
  { line: 30, starts: "An english ksav doc open RTL", carrier: "nothing", note: "an English document opens right to left" },
  { line: 31, starts: "The right align button is the one on the left", carrier: "nothing", note: "the alignment control is mirrored, and the setting to force LTR did not take" },
  { line: 32, starts: "Scrolling in the source makes jerky scrolling", carrier: "nothing", note: "the preview follows the source badly, and never reaches its top" },
  { line: 33, starts: "When I select all", carrier: "nothing", note: "select-all scrolls the preview to the end" },
  { line: 34, starts: "It is easy to swap or split", carrier: 352, note: "opening another document in a tab; the arrangement half is #352's" },
  { line: 35, starts: "Move to a new tab often does not work", carrier: "nothing", note: "moving a pane between tabs duplicates or destroys; no issue covers it" },
];

export async function run() {
  const text = readFileSync(UAT, "utf8");
  const lines = text.split("\n");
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

  const carried = ROWS.filter((r) => Number.isInteger(r.carrier)).length;
  const wishes = ROWS.filter((r) => r.carrier === "wish").length;
  const unwatched = ROWS.filter((r) => r.carrier === "nothing").length;
  console.log(
    `  ${ROWS.length} complaints — carried by an issue: ${carried}, wishes: ${wishes}, nobody watching: ${unwatched}`,
  );
  process.exitCode = summary("uat") ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
