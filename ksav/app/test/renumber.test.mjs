// Renumbering a series, which a list gets for free and a siman does not.
//
// The model — which members a series has, what each ought to carry, and what
// resequencing rewrites — is the engine's `numbering` service now (#442), and
// its assertions live in `engine/src/docmodel.rs`. What is asserted here is the
// client half: the lint's marks are the engine's rows, the repair dispatches
// the engine's answer and reports how many it changed, and the async wrappers
// pass the caret and the document through unchanged.

import { check, ok } from "./harness.mjs";
import {
  outOfSequence,
  resequence,
  resequenceAt,
  continueSeries,
  inSeries,
} from "../.tmp-test/numbering.mjs";
import { numberMarks, renumberAll } from "../.tmp-test/numbering-lint.mjs";
import { levelUnder, continueLevel } from "../.tmp-test/headings.mjs";
import { fakeView, installChrome } from "./harness.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";

const doc = (...lines) => lines.join("\n") + "\n";

const OUT = doc("#סימן[א׳][a]", "#סימן[ג׳][b]");
const OUT_ROWS = [
  { name: "סימן", from: OUT.indexOf("ג׳"), to: OUT.indexOf("ג׳") + "ג׳".length, written: "ג׳", wanted: "ב׳" },
];
const RIGHT = doc("#סימן[א׳][a]", "#סימן[ב׳][b]");

const D = doc("#סימן[א׳][a]", "#סימן[ד׳][b]", "#סימן[ה׳][c]");
const D_AFTER = doc("#סימן[א׳][a]", "#סימן[ב׳][b]", "#סימן[ג׳][c]");

export async function run() {
  // ---------------------------------------------------------------- 1. counting

  {
    const was = runtime.backend;
    const asked = [];
    runtime.setBackend({
      ...(was ?? {}),
      numbering: async (text) => {
        asked.push({ op: "sequence", text });
        return text === OUT ? OUT_ROWS : [];
      },
      numberingResequence: async (text, caret) => {
        asked.push({ op: "resequence", text, caret });
        if (text === D) return { text: D_AFTER, caret: caret ?? null, changed: 2 };
        if (text === OUT) return { text: RIGHT, caret: caret ?? null, changed: 1 };
        return { text, caret: caret ?? null, changed: 0 };
      },
      numberingContinue: async (text, pos, snippet) => {
        asked.push({ op: "continue", text, pos, snippet });
        return snippet === "#סימן[א׳][|]" && text === "#סימן[א׳][x]\n" ? "#סימן[ב׳][|]" : snippet;
      },
    });
    try {
      check("a sequence that is already right has nothing wrong with it", await outOfSequence(RIGHT), []);
      const wrong = await outOfSequence(OUT);
      check("the engine's mismatched row comes back", wrong.length, 1);
      check("with the written and wanted numerals", [wrong[0].written, wrong[0].wanted], ["ג׳", "ב׳"]);
      check("and a sequence asks the numbering service", asked[0]?.op, "sequence");

      check("resequencing a right document changes nothing", await resequence(RIGHT), {
        text: RIGHT,
        changed: 0,
      });
      check("resequencing the wrong one takes the engine's text", await resequence(OUT), {
        text: RIGHT,
        changed: 1,
      });

      const caret = 3;
      const done = await resequenceAt(OUT, caret);
      check("resequenceAt carries the caret through", done.caret, caret);
      check("…and the text the engine rewrote", done.text, RIGHT);
      check("…having asked with the caret", asked.at(-1)?.caret, caret);

      check(
        "continueSeries returns the engine's continued snippet",
        await continueSeries("#סימן[א׳][x]\n", 5, "#סימן[א׳][|]"),
        "#סימן[ב׳][|]",
      );
      check("a non-series snippet is not touched", await continueSeries("", 0, "#הדרה[|]"), "#הדרה[|]");
    } finally {
      runtime.setBackend(was);
    }
  }

  // ---------------------------------------------------------------- 2. the marks

  {
    const was = runtime.backend;
    runtime.setBackend({
      ...(was ?? {}),
      numbering: async (text) => (text === OUT ? OUT_ROWS : []),
      numberingResequence: async (text, caret) =>
        text === D ? { text: D_AFTER, caret: caret ?? null, changed: 2 } : { text, caret: caret ?? null, changed: 0 },
    });
    try {
      const marks = await numberMarks(OUT);
      check("one mark", marks.length, 1);
      check("on the numeral itself, and nothing around it", OUT.slice(marks[0].from, marks[0].to), "ג׳");
      check("saying what it should be", marks[0].wanted, "ב׳");
      check("a document in sequence is unmarked", await numberMarks(RIGHT), []);

      const chrome = installChrome();
      try {
        const v = fakeView(D, 0);
        check("it reports what it renumbered", await renumberAll(v), 2);
        check("and the document is in sequence", v.text(), D_AFTER);
        check("the titles are untouched", v.text().includes("[b]") && v.text().includes("[c]"), true);
        check("a second run has nothing to do", await renumberAll(fakeView(v.text(), 0)), 0);
      } finally {
        chrome.restore();
      }
      check("a series snippet is a member", inSeries("#סימן[א׳][|]"), true);
    } finally {
      runtime.setBackend(was);
    }
  }

  // ---------------------------------------------------------------- 7. any level
  //
  // Heading level is #444's row, left alone here; the insertion path's other
  // literal still has its cases.

  check("with no heading above it, a heading is level 1", levelUnder("Body text.\n", 5), 1);
  check("under a level-1 heading it is level 2", levelUnder("#h1[Chapter]\n\nBody.\n", 20), 2);
  check(
    "and under a level-3 it is level 4 — which is what the literal guessed",
    levelUnder("#h1[A]\n\n#h2[B]\n\n#h3[C]\n\nBody.\n", 32),
    4,
  );

  {
    const under = "#h1[Chapter]\n\nBody.\n";
    check(
      "the snippet is rewritten to fit where it lands",
      continueLevel(under, under.length, "#כותרת(רמה: 4)[|]"),
      "#כותרת(רמה: 2)[|]",
    );
    check(
      "the English spelling too",
      continueLevel(under, under.length, "#hlevel(level: 4)[|]"),
      "#hlevel(level: 2)[|]",
    );
  }

  check("nothing else is touched", continueLevel("#h1[A]\n", 8, "#bold[|]"), "#bold[|]");
  check(
    "and prose that happens to say the word is not a template",
    continueLevel("#h1[A]\n", 8, "some prose about רמה: 4"),
    "some prose about רמה: 4",
  );
}
