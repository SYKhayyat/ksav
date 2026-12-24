// A diagnostic's line, in the writer's own document.
//
// The engine reports a line in the body it was *sent*, and what it is sent is
// `customCommands + "\n\n" + document` — sometimes the *healed* copy of the
// document at that. Two arithmetic facts have to hold or every line number the
// status bar prints is a lie:
//
//   1. the preamble's line count is subtracted, and
//   2. healing does not move any line.
//
// The second one is a property of the engine's `brackets analyze` answer now
// (#444), so it is asserted where the engine can be asked: `test/rules/
// editrules.mjs`, `brackets · analyze · healing moves no line`, over the same
// corpus this file used to sweep.

import { check, ok, notOk } from "./harness.mjs";
import { getLang, setLang } from "../.tmp-test/i18n.mjs";
import { preambleLines, lineInDocument, show, shown, markedLines, shorten, MAX_MESSAGE_CHARS } from "../.tmp-test/diagview.mjs";

const err = (over) => ({ severity: "error", message: "m", raw: "r", line: null, column: null, ...over });

export async function run() {
  // ---------------------------------------------------------- preamble offset

  check("no preamble is no offset", preambleLines(undefined), 0);
  check("an empty preamble is no offset", preambleLines("   \n  "), 0);
  // `pre + "\n\n" + body`: one line of preamble, then a blank line, so the
  // document's line 1 arrives as the engine's line 3.
  check("one line of preamble offsets by two", preambleLines("#let a = 1"), 2);
  check("three lines of preamble offset by four", preambleLines("a\nb\nc"), 4);

  check("an engine line becomes a document line", lineInDocument(3, 2), 1);
  check("and deeper down too", lineInDocument(27, 4), 23);
  check("with no preamble it is itself", lineInDocument(7, 0), 7);
  // A line inside the preamble is not a line in the document. Saying nothing
  // beats pointing at the writer's line 1.
  check("a line inside the preamble is withheld", lineInDocument(2, 2), null);
  check("no line stays no line", lineInDocument(null, 2), null);
  check("an absent line stays absent", lineInDocument(undefined, 0), null);

  // ---------------------------------------------------------- what is shown

  const located = show(err({ line: 9, column: 4, message: "משהו" }), 2);
  check("the line leads the sentence", located.said, "שורה 7:4 · משהו");
  check("and is the document's line", located.line, 7);

  const noColumn = show(err({ line: 3, column: null, message: "משהו" }), 0);
  check("no column, no colon", noColumn.said, "שורה 3 · משהו");

  const unlocated = show(err({ line: null, message: "משהו" }), 0);
  check("no line, no prefix", unlocated.said, "משהו");
  check("and no line to go to", unlocated.line, null);

  // The prefix is interface text, so an English window must not say `שורה`.
  {
    const was = getLang();
    setLang("en");
    check("the line prefix follows the interface language", show(err({ line: 7, column: 4, message: "m" }), 0).said, "line 7:4 · m");
    setLang(was);
  }

  // A line that resolves into the preamble is not shown as a location either.
  const inPreamble = show(err({ line: 1, column: 2, message: "משהו" }), 4);
  check("a preamble line is not offered as a place", inPreamble.said, "משהו");

  // ---------------------------------------------------------- marks

  const list = shown(
    [
      err({ line: 5, column: 1 }),
      err({ line: 5, column: 9 }),
      err({ line: 2, column: 1 }),
      err({ line: null }),
      { severity: "warning", message: "w", line: 8, column: 1 },
    ],
    0,
  );
  // Two diagnostics on one line is one mark: two underlines reads as two
  // mistakes.
  check("lines are deduplicated and sorted", markedLines(list), [2, 5]);
  notOk("a warning does not mark a line as an error", markedLines(list).includes(8));

  // ------------------------------------------------- what is shown in full (#124)

  // The strip form is capped; the full form is what the writer reads to fix the
  // document, and it was the cap — 1,215px of message in a 957px strip — that
  // made a compile error unreadable at the moment it mattered.
  const longMessage = `יש שגיאה ארוכה מאוד: ${"פירוט ".repeat(80).trim()}`;
  const full = show(err({ line: 12, column: 3, message: longMessage, raw: "raw" }), 0);
  ok("the strip form is still capped", full.said.length <= MAX_MESSAGE_CHARS + 12, `${full.said.length} chars`);
  ok("…and marked as cut", full.said.endsWith("…"));
  check("the full form is not capped", full.detail.length, "שורה 12:3 · ".length + longMessage.length);
  notOk("…and has nothing to cut", full.detail.endsWith("…"));
  ok("…it is the whole message", full.detail.endsWith(longMessage));
  // One line, because a compiler wraps its own messages at eighty columns and
  // those newlines are not the writer's.
  check("the full form is one line", show(err({ line: 2, message: "a\n  b" }), 0).detail, "שורה 2 · a b");
  // A diagnostic with no line gets no location, in either form.
  check("no location, no prefix, in full either", show(err({ line: null, message: "משהו" }), 0).detail, "משהו");

  // ---------------------------------------------------------- shortening

  check("a short message is untouched", shorten("boom"), "boom");
  check("whitespace is flattened", shorten("a\n  b"), "a b");
  const long = shorten("z".repeat(500));
  check("a long one is capped", long.length, MAX_MESSAGE_CHARS);
  ok("and the truncation is visible", long.endsWith("…"));

  // ---------------------------------------------------------- healing keeps lines
  //
  // The whole location feature rides on this. `runCompile` sends the *healed* copy
  // to the engine, so if healing moved any line the engine's line numbers would be
  // about text the writer never typed. Asserted in `test/rules/editrules.mjs`
  // (`brackets · analyze · healing moves no line`), where the answer is the
  // engine's.
}
