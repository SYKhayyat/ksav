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

// Which level "any level" means is the engine's now (#444): `headingedit
// level-under` for the level under the caret, and the `insertedit plan` that
// writes a snippet continues `#כותרת(רמה: …)` / `#hlevel(level: …)` with it.
// Both are asserted over the loopback in `test/rules/editrules.mjs`
// (`headingedit · level-under`, `insertedit · plan`) and in Rust.
}
