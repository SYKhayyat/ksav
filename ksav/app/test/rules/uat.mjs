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
// So this file gives every line a row with four facts:
//
//   check       the check that watches the complaint (a path, so it can be
//               found, run and shown to fail), or an empty list
//   issue N     an open issue that tracks it today
//   wish        a preference, not a bug: the row says why
//   unfiled     a missing issue, written in pi/uat-issues.md for filing
//   nothing     no open issue: the complaint is fixed and watched, and the row
//               names the check. A `nothing` row with no check is red.
//
// `closed` records the issues that were closed as fixed — one number or a list.
// A closed issue is a claim, not a watcher: #129 closed UAT 20 and the writer's
// `\` still leaked (#388). The row's `watch` is the answer to "who asks again".
//
// The check's job is small and strict: **a line with no row is red**, a row
// whose named check does not exist is red, and a row with no open issue and no
// check is red. That is what keeps the list alive after this file is written,
// which is the whole difference between a document and a work list.
//
// The two documents are read as well as counted. `UAT.ksav` once ended with the
// tail of a pasted shell heredoc — a bare `EOF` and the absolute command line
// that compiled it — after the document's closing `]`, and the compiler printed
// those two lines as prose on page 4 of the acceptance PDF (#483). A shell
// leftover in `UAT.ksav` or `UAT.org` is red here, and `UAT.ksav` must end at
// its closing bracket.
//
// Audited against the tree on 22 December 2026: the tests named here were read
// and, where the machine allowed, run; the report is pi/uat-report.md.

import { check, ok, summary } from "../harness.mjs";
import { existsSync, readFileSync } from "node:fs";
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
 * `UAT.ksav` ended with a bare `EOF` and the command line that compiled it, and
 * both lines sat after the document's closing `]`, where the compiler treated
 * them as prose and printed them on page 4 of the acceptance PDF. Neither UAT
 * document is a shell session, so a heredoc marker, a prompt, a command
 * invocation or a pipeline is a leftover and not prose. Each match carries the
 * rule that matched it, so a red says which shape it saw.
 *
 * `$ … $` is Typst display math, so a `$` line is a prompt only when it does
 * not close with the same delimiter.
 */
export function shellLeftovers(text) {
  const found = [];
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (!line) continue;
    const why = /^(?:'EOF'|"EOF"|EOF|__END__|END_OF_FILE)$/u.test(line)
      ? "a heredoc terminator on a line of its own"
      : /<<-?\s*['"]?[A-Za-z_][A-Za-z_0-9]*['"]?/u.test(line)
        ? "a heredoc opener"
        : /^(?:\/|~\/|\.\/)\S*/u.test(line)
          ? "a command invoked by an absolute or relative path"
          : /^\$\s+\S/u.test(line) && !line.endsWith("$")
            ? "a shell prompt line"
            : /^(?:cargo|node|npm|npx|git|sh|bash|zsh|make|python3?|rustup|typst|ksav|xdg-mime|ls|cat|head|tail|grep|sed|awk|curl|cd|cp|mv|rm|mkdir|chmod|echo)\s+\S/u.test(
                  line,
                )
              ? "a command line"
              : /^(?:[A-Z_][A-Z0-9_]*=\S+\s+)+\S+/u.test(line)
                ? "an environment assignment before a command"
                : /2>&1/u.test(line) || /\|\s*(?:head|tail|grep|cat|tee|sort|wc|less|more)\b/u.test(line)
                  ? "a shell pipeline or redirection"
                  : null;
    if (why) found.push({ line: i + 1, text: line, why });
  }
  return found;
}

/** Every closed issue a row records, as a list even when it is one number. */
const closedOf = (r) => (r.closed === undefined ? [] : Array.isArray(r.closed) ? r.closed : [r.closed]);

/**
 * The rows. `line` is the line in `UAT.org`; `starts` is the first few words, so
 * an edit to the complaint is noticed rather than silently re-pointed.
 *
 * `watch` paths are repository-relative, so the check can say a named watcher
 * vanished when a file is renamed. They say a check exists and names this
 * complaint; whether it goes red is its own `# mutants:` header's claim.
 */
const ROWS = [
  { line: 1, starts: "When scrolling up in the source", closed: [119, 402], carrier: "nothing", watch: ["ksav/app/test/rules/scroll.mjs", "ksav/app/test/caretfollow.test.mjs", "ksav/app/test/scrollmap.test.mjs"], note: "fixed (#119, #402); browser-scroll and the follow arithmetic ask it again" },
  { line: 2, starts: "Every time I click a heading", closed: [134, 345, 211], carrier: "nothing", watch: ["ksav/app/test/rules/firstlook.mjs", ".github/scripts/acceptance.mjs"], note: "fixed (#345 context bar, #211 second click); firstlook and acceptance step 20 measure it" },
  { line: 3, starts: "The prose mode button", closed: [134], carrier: "nothing", watch: ["ksav/app/test/rules/toggles.mjs", "ksav/app/test/chrome.test.mjs", ".github/scripts/acceptance.mjs"], note: "prose mode deleted (#253); writer mode is named in the mode line and marked in the mode menu" },
  { line: 4, starts: "I tried import from org", closed: [134], carrier: "nothing", watch: ["ksav/app/test/rules/fileactions.mjs", "ksav/app/test/importui.test.mjs"], note: "fixed (#134); File ▸ Import from Org driven from every state and with malformed bytes, no crash panel" },
  { line: 5, starts: "shortcut keys seem not to work", closed: [134], carrier: 164, watch: ["ksav/app/test/keylayout.test.mjs", "ksav/app/test/bindings.test.mjs", ".github/scripts/acceptance.mjs"], note: "letters and digits agree on every layout; punctuation and Alt chords are #164's open half" },
  { line: 6, starts: "The scroll speed through settings", closed: [170, 120], carrier: "nothing", watch: ["ksav/app/test/scrollpolicy.test.mjs", "ksav/app/test/prohibitions.test.mjs", "ksav/app/test/rules/toggles.mjs", ".github/scripts/acceptance.mjs"], note: "fixed (#120 scroll policy, #170 every pane); watched live by toggles and acceptance step 18" },
  { line: 7, starts: "There should be a shortcut", closed: [121], carrier: "wish", watch: ["ksav/app/test/brackets.test.mjs"], note: "moveOutOfBracket, moveOutOfBracketToNextLine and moveOutOfAllBrackets exist (#121); no bug either way" },
  { line: 8, starts: "Even when typing hebrew", closed: [122], carrier: "nothing", watch: ["ksav/app/test/rules/direction.mjs", "ksav/app/test/bidi.test.mjs"], note: "fixed (#122); the caret side after typed Hebrew is measured in browser-direction" },
  { line: 9, starts: "I can't figure out how to make a new paragraph", closed: [123], carrier: 480, watch: ["ksav/app/test/rules/typing.mjs", "ksav/app/test/structure.test.mjs"], note: "fixed and driven (#123: Ctrl+Enter starts a paragraph in a note); #480 also names this line" },
  { line: 10, starts: "Pressing enter in the middle of a footnote", closed: [134, 123], carrier: 480, watch: ["ksav/app/test/rules/typing.mjs", "ksav/app/test/rules/noteswriter.mjs"], note: "fixed and driven (#134/#123: Enter in a note inside a list is not a list split); #480 also names this line" },
  { line: 11, starts: "Error messages, when clicking on the red", closed: [124], carrier: "nothing", watch: ["ksav/app/test/rules/diagnostics.mjs", "ksav/app/test/rules/covered.mjs", ".github/scripts/acceptance.mjs"], note: "fixed (#124); the row is on screen, uncovered, and clicking it goes to its line" },
  { line: 12, starts: "There is no way to type", closed: [134], carrier: "nothing", watch: ["ksav/app/test/rules/typing.mjs", "ksav/app/test/brackets.test.mjs", ".github/scripts/acceptance.mjs"], note: "fixed (#134); a closer skips the auto-inserted closer and a lone ] closes an open [" },
  { line: 13, starts: "When I click file - open", closed: [125, 398], carrier: "nothing", watch: ["ksav/app/test/rules/fileactions.mjs"], note: "fixed (#125, #398); Open from every state leaves no error status and no page error" },
  { line: 14, starts: "Enhancement - I think unless a mode is enabled", carrier: 126, watch: [], note: "enhancement tracked by #126 (open): source navigation can skip Typst markup" },
  { line: 15, starts: "Save as crashes ksav", closed: [125, 398], carrier: "nothing", watch: ["ksav/app/test/rules/fileactions.mjs"], note: "fixed (#125, #398); Save As writes and closes its file from every state" },
  { line: 16, starts: "Import from word crashes ksav", closed: [134], carrier: "nothing", watch: ["ksav/app/test/rules/fileactions.mjs", "ksav/app/test/importui.test.mjs", "ksav/app/test/rules/wordimport.mjs", "ksav/app/test/rules/spellings.mjs"], note: "fixed (#134); File-menu Word import and the corpus round trip are driven" },
  { line: 17, starts: "The copy a link error message", closed: [134], carrier: "nothing", watch: ["ksav/app/test/girsaabsence.test.mjs", "ksav/app/test/share.test.mjs", "ksav/app/test/messagekeys.test.mjs"], note: "fixed (#134); every no-Girsa route says girsaNeedsApp in a sentence, and share refuses with shareNoHost" },
  { line: 18, starts: "In export as pdf", closed: [127], carrier: "nothing", watch: ["ksav/app/test/exports.test.mjs", "ksav/app/test/chrome.test.mjs"], note: "fixed (#127); the PDF route asks the desktop save dialog, and every export reaches saveExportAs" },
  { line: 19, starts: "There are a bunch of ways to make a new document", closed: [128], carrier: "nothing", watch: ["ksav/app/test/header.test.mjs", "ksav/app/test/opening.test.mjs"], note: "fixed (#128); the title and file lines are labelled, one home per action, and the Emacs open default is checked" },
  { line: 20, starts: "In the exported txt file", closed: [129, 388, 439], carrier: "nothing", watch: ["ksav/app/test/rules/uatlive.mjs", "ksav/app/test/exports.test.mjs", "ksav/app/test/rules/exports.mjs"], note: "fixed (#129, #388, #439); uatlive re-asks the writer's spellings over the corpus" },
  { line: 21, starts: "The exported typst file", closed: [130], carrier: "nothing", watch: ["ksav/app/test/rules/typfile.mjs"], note: "fixed for the size complaint (#130 compact export and the stated size); #306 (open) tracks the package migration" },
  { line: 22, starts: "It saves a .doc", closed: [131, 482], carrier: "nothing", watch: ["ksav/app/test/exports.test.mjs", "ksav/engine/src/model/docx.rs"], note: "fixed (#482): Word export writes a real .docx package from the model; the app test asserts the .docx name and Word MIME type, and the engine test opens the package back through the .docx reader" },
  { line: 23, starts: "The html exported is LTR", closed: [132, 410], carrier: "nothing", watch: ["ksav/app/test/rules/htmlexport.mjs"], note: "fixed (#132, #410); <html dir> matches the document over the corpus" },
  { line: 24, starts: "At least in the provided article template", closed: [424], carrier: "nothing", watch: ["ksav/app/test/rules/linegaps.mjs"], note: "fixed (#424, missing from this row before); linegaps holds the gap above 0.8 over templates and corpus" },
  { line: 25, starts: "The notion of document name and file name", closed: [128], carrier: "nothing", watch: ["ksav/app/test/header.test.mjs"], note: "fixed (#128); the file line is labelled and its saved, unsaved, copy and no-file states are asserted" },
  { line: 26, starts: "Many things (like new doc, save as)", closed: [128, 125], carrier: "nothing", watch: ["ksav/app/test/header.test.mjs", "ksav/app/test/rules/fileactions.mjs"], note: "fixed (#128 one home per action, #125 both Save As paths go through the error boundary)" },
  { line: 27, starts: "It is not easy to tell what the different icons do", closed: [128], carrier: "nothing", watch: ["ksav/app/test/shellmenu.test.mjs", "ksav/app/test/dom.test.mjs"], note: "fixed (#128); the legend names ⧉ ⌄ × in both languages and every glyph button has a name" },
  { line: 28, starts: "Now, ksav will not open", closed: [195], carrier: "nothing", watch: ["ksav/app/test/rules/shortcut.mjs"], note: "the installed shortcut outlived the binary it named (#195 closed with docs/troubleshooting.md: Properties → Target, then reinstall); the shell now reports a stale .desktop/.lnk at startup (src-tauri/src/shortcut.rs) and shortcut.mjs watches the tree half; installing and clicking the shortcut stays manual" },
  { line: 30, starts: "An english ksav doc open RTL", closed: [135, 404], carrier: "nothing", watch: ["ksav/app/test/rules/direction.mjs", "ksav/app/test/rules/docdir.mjs"], note: "fixed (#135, #404); an English document opens LTR in the browser rule and the importer rule" },
  { line: 31, starts: "The right align button is the one on the left", closed: [136], carrier: "nothing", watch: ["ksav/app/test/rules/direction.mjs", "ksav/app/test/alignorder.test.mjs"], note: "fixed (#136); align left < centre < right on screen and Settings ▸ Direction turns the pane" },
  { line: 32, starts: "Scrolling in the source makes jerky scrolling", closed: [137], carrier: "nothing", watch: ["ksav/app/test/rules/scroll.mjs", "ksav/app/test/scrollmap.test.mjs", ".github/scripts/acceptance.mjs"], note: "fixed (#137); the linked scroll is a glide and reaches both ends" },
  { line: 33, starts: "When I select all", closed: [403], carrier: "nothing", watch: ["ksav/app/test/rules/scroll.mjs", "ksav/app/test/caretfollow.test.mjs"], note: "fixed (#403, missing from this row before); Select All leaves the preview where it was" },
  { line: 34, starts: "It is easy to swap or split", closed: [138, 352], carrier: "nothing", watch: ["ksav/app/test/opening.test.mjs", "ksav/app/test/rules/arrangement.mjs", "ksav/app/test/rules/panewalk.mjs"], note: "fixed (#138 Emacs default, #352 arrangement belongs to the document)" },
  { line: 35, starts: "Move to a new tab often does not work", closed: [139], carrier: "nothing", watch: ["ksav/app/test/rules/panewalk.mjs"], note: "fixed (#139); the seeded pane walk keeps every pane in one tab and each tab its document" },
];

export async function run() {
  const text = readFileSync(UAT, "utf8");
  const lines = text.split("\n");
  const ksavText = readFileSync(UATKSAV, "utf8");

  // 0. the two UAT documents are text, not a shell session (#483)
  const leftovers = [
    ...shellLeftovers(ksavText).map((l) => `UAT.ksav:${l.line}: ${l.text} — ${l.why}`),
    ...shellLeftovers(text).map((l) => `UAT.org:${l.line}: ${l.text} — ${l.why}`),
  ];
  check("uat · neither UAT document carries a shell leftover", leftovers, []);

  const ksavLines = ksavText.split("\n");
  let ksavEnd = ksavLines.length - 1;
  while (ksavEnd >= 0 && ksavLines[ksavEnd].trim() === "") ksavEnd--;
  check("uat · UAT.ksav ends at the closing bracket of its document", ksavLines[ksavEnd]?.trim(), "]");

  // The workbook ends where its `#document(…)[…]` call ends, and its level-1
  // headings are the fifteen numbered sections in order and then the
  // conclusion — nothing else at that level.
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

  // The detector has to be able to fail: the two lines 6beb9bbb removed
  // (`git show 6beb9bbb~1:UAT.ksav`, lines 132–133) are its first case, and a
  // Typst display formula is the line it must not mistake for a prompt.
  check(
    "uat · the shell-leftover detector flags the footer #483 removed",
    shellLeftovers(
      "EOF\n/home/shaul/ksav/ksav/engine/target/release/ksav /home/shaul/ksav/UAT.ksav /tmp/uatout 2>&1 | head -40",
    ).map((l) => [l.line, l.why]),
    [
      [1, "a heredoc terminator on a line of its own"],
      [2, "a command invoked by an absolute or relative path"],
    ],
  );
  check(
    "uat · the shell-leftover detector leaves Typst display math alone",
    shellLeftovers('$ integral_0^1 x^2 "dx" = 1/3 $'),
    [],
  );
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

  // 3. a row's carrier is one of the four, and each is a claim
  const bad = ROWS.filter((r) => !(Number.isInteger(r.carrier) || ["wish", "nothing", "unfiled"].includes(r.carrier)));
  check("uat · every row names an issue, a wish, an unfiled issue or nothing", bad.map((r) => `line ${r.line}`), []);

  const silent = ROWS.filter((r) => typeof r.carrier === "string" && !r.note?.trim());
  check("uat · a row with no open issue says why in one line", silent.map((r) => `line ${r.line}`), []);

  // 4. a closed issue is a claim, and a claim is recorded, not trusted (#388)
  const badClosed = ROWS.filter((r) => "closed" in r && !closedOf(r).every(Number.isInteger));
  check("uat · a row's closed issues are issue numbers", badClosed.map((r) => `line ${r.line}`), []);

  // 5. a row that is fixed but has no open issue must name the check that watches it
  const lonely = ROWS.filter((r) => r.carrier === "nothing" && !(r.watch?.length > 0));
  check("uat · every fixed row with no open issue names the check that watches it", lonely.map((r) => `line ${r.line}`), []);

  // 6. every named check exists — a watcher renamed away is a complaint nobody watches
  const absent = ROWS.flatMap((r) => (r.watch ?? []).filter((w) => !existsSync(path.join(REPO, w))).map((w) => `line ${r.line}: ${w}`));
  check("uat · every check named in a row exists in the tree", absent, []);

  // Which closed rows are re-asked by uatlive.mjs in the writer's own words?
  // Row 20 is why this is counted apart: #129 closed it for the command spelling
  // and the writer's `\` was still broken (#388).
  const live = readFileSync(path.join(HERE, "uatlive.mjs"), "utf8");
  const closedRows = ROWS.filter((r) => closedOf(r).length > 0);
  const reasked = closedRows.filter((r) => live.includes(`uatlive · ${r.line} ·`));
  ok("uat · the measurement sees the one row uatlive re-asks", reasked.some((r) => r.line === 20), reasked.map((r) => r.line).join(","));
  const unrechecked = closedRows.filter((r) => !(r.watch?.length > 0) && !reasked.includes(r) && r.carrier !== "unfiled" && !Number.isInteger(r.carrier));
  check("uat · every closed row has a named check, a re-ask or an unfiled issue", unrechecked.map((r) => `line ${r.line}`), []);

  const carried = ROWS.filter((r) => Number.isInteger(r.carrier)).length;
  const wishes = ROWS.filter((r) => r.carrier === "wish").length;
  const unfiled = ROWS.filter((r) => r.carrier === "unfiled").length;
  const fixedWatched = ROWS.filter((r) => r.carrier === "nothing" && r.watch?.length > 0).length;
  const unwatched = ROWS.filter((r) => !(r.watch?.length > 0));
  console.log(
    `  ${ROWS.length} complaints — open issue: ${carried}, wishes: ${wishes}, unfiled: ${unfiled}, ` +
      `fixed and watched: ${fixedWatched}\n` +
      `  no watcher: ${unwatched.length} (${unwatched.map((r) => `${r.line}${Number.isInteger(r.carrier) ? `/#${r.carrier}` : ""}`).join(", ")})\n` +
      `  ${closedRows.length} rows carry a closed issue — re-asked by uatlive: ${reasked.length}, ` +
      `with a named check: ${closedRows.filter((r) => r.watch?.length > 0).length}`,
  );
  process.exitCode = summary("uat") ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
