// The two repairs a writer can click, and what they do to a real document.
//
// `bracket-lint.ts` and `apparatus-lint.ts` are the editor halves of
// `brackets.ts` and `apparatus.ts`. Both were unreachable from the test suite —
// neither was on `run.mjs`'s module list — and both are one-click *edits*, which
// is the most expensive kind of untested code in a writing tool: the model can
// be right and the dispatch still delete the wrong span.
//
// That is not hypothetical here. §1 of the audit found `brackets.ts` condemning
// documents the compiler accepts and its one-click heal then *deleting the real
// closing paren*. The model was fixed; nothing ever asserted the button.
//
// So both are driven end to end: a document, the repair, and then the check that
// the repaired text is what the model now says it should be — `analyze` reports
// no problems, `unrendered` reports no unrendered streams. A repair that leaves
// its own diagnosis standing is the failure both of these can have.

import { check, ok, notOk, fakeView, installChrome } from "./harness.mjs";
import { healAll } from "../.tmp-test/bracket-lint.mjs";
import { renderAllNotes } from "../.tmp-test/apparatus-lint.mjs";
import { analyze } from "../.tmp-test/brackets.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import { unrendered } from "../.tmp-test/apparatus.mjs";

export async function run() {
  const chrome = installChrome();
  const was = runtime.backend;
  // The view no longer parses for its diagnostics: the engine's `brackets`
  // service answers, and this stub answers with the reference still in
  // `brackets.ts` (#444) so the dispatch half is what these cases exercise.
  runtime.setBackend({
    ...(was ?? {}),
    brackets: async (text, op) => (op === "analyze" ? { ...analyze(text), orphans: [], lists: [] } : {}),
  });
  try {
    // ------------------------------------------------ healing brackets

    {
      const doc = "פתיחה#הערה[הגוף לא נסגר\nעוד שורה\n";
      const v = fakeView(doc, 0);
      check("the document is diagnosed as unbalanced", analyze(doc).problems.length, 1);
      check("the heal reports what it closed", await healAll(v), 1);
      check("and the document is balanced afterwards", analyze(v.text()).problems, []);
      ok("the writer's own text survived it", v.text().includes("הגוף לא נסגר"));
    }

    {
      // Several at once. Healing one at a time and re-scanning is what the
      // module does internally; what matters here is that the answer is stable.
      const doc = "א#הערה[אחת\nב#הדגשה[שתיים\nג#נטוי[שלוש\n";
      const v = fakeView(doc, 0);
      check("three problems", analyze(doc).problems.length, 3);
      check("all three close", await healAll(v), 3);
      check("and nothing is left", analyze(v.text()).problems, []);
    }

    {
      // The documents §1 established the compiler *accepts*. A heal that fires
      // on these is the bug that was live: it deleted a real closing paren, a
      // real closing bracket, and appended a bogus `]` — and the preview then
      // rendered the corrupted text, because the preview compiles the healed
      // copy. Asserted as "changes nothing", from both ends.
      const legal = [
        `#רשימה(פריט[דברי רש"י],)\n`,
        `#הערה_זרם("a)b")[גוף]\n`,
        `#הדגשה[סוגר \\] בתוך]\n`,
      ];
      for (const doc of legal) {
        const v = fakeView(doc, 0);
        check(`nothing to heal in ${JSON.stringify(doc.slice(0, 18))}`, analyze(doc).problems, []);
        check("and the heal declines", await healAll(v), 0);
        check("leaving the source byte-identical", v.text(), doc);
      }
    }

    {
      // Punctuation. Reported against the Word import — "reports missing
      // brackets and then renders correctly" — and it renders correctly because
      // there is nothing wrong with it. Hebrew typed in visual order stores a
      // parenthetical as `)טקסט(`, which read as a stray closer *and* an
      // unclosed opener, twice per parenthetical, with a repair button beside
      // each that would have written brackets into the writer's sentences.
      //
      // Every document here compiles: `engine/tests/delimiters.rs` is the
      // oracle, and it asks the compiler rather than assuming.
      const prose = [
        "טקסט) מיותר\n",
        "שלום (עולם\n",
        ")טקסט(\n",
        "1) פריט ראשון\n",
        "#הדגשה[מודגש (ולא נסגר]\n",
      ];
      for (const doc of prose) {
        const v = fakeView(doc, 0);
        check(`a paren in prose is not a delimiter: ${JSON.stringify(doc.trim())}`, analyze(doc).problems, []);
        check("and the heal declines", await healAll(v), 0);
        check("leaving the sentence alone", v.text(), doc);
      }
    }

    {
      // In code it is structure again, and the chiluk is the `#`.
      const doc = "#כותרת(רמה: 1)[פרק]\n#כותרת(רמה: 1\n";
      const problems = analyze(doc).problems;
      check("an unclosed argument list is still a problem", problems.length, 1);
      check("and it is the opener that never closed", problems[0].ch, "(");
    }

    {
      // A stray closer is deleted, not "closed". The two repairs are different
      // edits and the module picks between them by kind.
      //
      // A `]`, and it used to be a `)`. A parenthesis in a sentence is not a
      // delimiter — `engine/tests/delimiters.rs` asks the compiler, and it
      // compiles — so this had been testing the repair through the one document
      // shape where the finding itself was wrong.
      const doc = "טקסט רגיל] המשך\n";
      const v = fakeView(doc, 0);
      ok("a stray closer is a problem", analyze(doc).problems.length > 0);
      ok("it is repaired", (await healAll(v)) > 0);
      check("and the result is clean", analyze(v.text()).problems, []);
      ok("by removing it rather than adding more", v.text().length < doc.length);
    }

    {
      // An unterminated block comment is closed, and closed *without* adding a
      // line. This is not cosmetic: `compile.ts` compiles the healed copy on
      // every keystroke and maps the engine's line numbers straight back onto
      // the writer's text, which is only sound while the repair leaves the line
      // count alone. It used to append a newline before the closer, and this
      // was the one document shape where that invariant was false.
      const doc = "/* פתוח ולא נסגר\nהמשך\n";
      const v = fakeView(doc, 0);
      ok("it is diagnosed", analyze(doc).problems.length > 0);
      ok("and repaired", (await healAll(v)) > 0);
      check("the comment is closed", analyze(v.text()).problems, []);
      check(
        "and the line count is exactly what the writer left",
        v.text().split(String.fromCharCode(10)).length,
        doc.split(String.fromCharCode(10)).length,
      );
    }

    // ------------------------------------------------ rendering collected notes

    {
      // The lint `registry.rs` wrote a comment asking for, and the bug it
      // describes: `#מדור_א` collects its text and prints nothing at all until
      // a `#הערות_מדורגות()` exists somewhere. Pick it from the Insert menu and
      // your sentence is silently off the page.
      const doc = "פתיחה#מדור_א[הביאור] סוף.\n";
      ok("the stream is diagnosed as never rendered", unrendered(doc).length > 0);
      const v = fakeView(doc, 0);
      check("one dump call is written", renderAllNotes(v), 1);
      check("and nothing is left unrendered", unrendered(v.text()), []);
      ok("the dump call is in the document", v.text().includes("#הערות_מדורגות"));
      ok("and the note itself is untouched", v.text().includes("#מדור_א[הביאור]"));
    }

    {
      // Several markers of the same stream need *one* dump, not one each. The
      // module says so — "adding one dump can satisfy several markers at once,
      // and writing one call per marker would pile up duplicates" — and that is
      // exactly the kind of claim that rots without a test.
      const doc = "א#מדור_א[ראשונה] ב#מדור_א[שנייה] ג#מדור_א[שלישית].\n";
      const v = fakeView(doc, 0);
      check("one call covers all three", renderAllNotes(v), 1);
      check(
        "and there is exactly one of it",
        (v.text().match(/#הערות_מדורגות/g) ?? []).length,
        1,
      );
      check("nothing left unrendered", unrendered(v.text()), []);
    }

    {
      // Two different apparatuses need two different dumps.
      const doc = "א#מדור_א[בנד] ב#הערתסיום[בסוף].\n";
      const v = fakeView(doc, 0);
      check("two calls", renderAllNotes(v), 2);
      ok("the banded one", v.text().includes("#הערות_מדורגות"));
      ok("and the endnote one", v.text().includes("#הערות_בסוף"));
      check("nothing left unrendered", unrendered(v.text()), []);
    }

    {
      // A document that already renders its notes gets nothing added. The
      // opposite failure — a lint that keeps "fixing" a correct document — is
      // the one that makes people turn lints off.
      const doc = "פתיחה#מדור_א[הביאור] סוף.\n\n#הערות_מדורגות()\n";
      check("nothing is wrong with it", unrendered(doc), []);
      const v = fakeView(doc, 0);
      check("so nothing is added", renderAllNotes(v), 0);
      check("and the source is byte-identical", v.text(), doc);
    }

    {
      // An ordinary note needs no dump at all: `#הערה` prints where it stands.
      const doc = "פתיחה#הערה[עיין שם] סוף.\n";
      const v = fakeView(doc, 0);
      check("a plain footnote is not a collected stream", unrendered(doc), []);
      check("and nothing is written for it", renderAllNotes(v), 0);
      check("source unchanged", v.text(), doc);
    }

    // ------------------------------------------------------ and the channels
    //
    // The same failure under the new spelling, swept rather than left for the
    // next report to find: a channel placed at the end of a section or of the
    // document collects its notes and prints nothing until `#הצג_אזור` is
    // called. Naming a class of bug and fixing one instance of it is the mistake
    // this repository keeps repeating.

    {
      const doc = '#ערוץ("ביאור", מיקום: "סוף")\nפתיחה#הערה(ערוץ: "ביאור")[הגוף] סוף.\n';
      const found = unrendered(doc);
      check("a collected channel with no region call is diagnosed", found.length, 1);
      check("…and the fix names its region", found[0]?.fix, '#הצג_אזור("ביאור")');
      const v = fakeView(doc, 0);
      check("the repair writes one call", renderAllNotes(v), 1);
      ok("…which is the region's", v.text().includes('#הצג_אזור("ביאור")'));
      check("and nothing is left unrendered", unrendered(v.text()), []);
      ok("the writer's note is untouched", v.text().includes("[הגוף]"));
    }

    {
      // A channel at the *foot of the page* prints itself, like every other
      // page-foot apparatus. Warning about it would be four false positives in
      // a row, which is what the comment at the head of `apparatus.ts` says
      // guessing produced last time.
      const doc = '#ערוץ("ביאור", מיקום: "רגל", גובה: 3cm)\nא#הערה(ערוץ: "ביאור")[גוף]\n';
      check("a page-foot channel needs no call", unrendered(doc), []);
    }

    {
      // Two channels in one region: one call renders both, so the second is not
      // a second warning.
      const doc =
        '#אזור("פירושים", מיקום: "סוף")\n' +
        '#ערוץ("ביאור", אזור: "פירושים")\n#ערוץ("מקורות", אזור: "פירושים")\n' +
        'א#הערה(ערוץ: "ביאור")[אחד]#הערה(ערוץ: "מקורות")[שניים]\n\n#הצג_אזור("פירושים")\n';
      check("one call covers every channel in its region", unrendered(doc), []);
    }

    {
      // The call has to come *after* the note, exactly as the dump calls do: a
      // region shown at the top of the file renders what was written before it,
      // which is nothing.
      const doc =
        '#ערוץ("ביאור", מיקום: "סוף")\n#הצג_אזור("ביאור")\n\nא#הערה(ערוץ: "ביאור")[גוף]\n';
      check("a call before the note does not cover it", unrendered(doc).length, 1);
    }

    {
      // Both repairs on one document, in the order a writer would hit them.
      // They must not fight: healing brackets must not disturb the streams, and
      // writing a dump must not unbalance the document.
      const doc = "א#מדור_א[פתוח\n";
      const v = fakeView(doc, 0);
      ok("it is both unbalanced and unrendered", analyze(doc).problems.length > 0);
      await healAll(v);
      renderAllNotes(v);
      check("after both repairs the brackets balance", analyze(v.text()).problems, []);
      check("and the notes render", unrendered(v.text()), []);
      notOk("and the writer's word is still there", !v.text().includes("פתוח"));
    }
  } finally {
    runtime.setBackend(was);
    chrome.restore();
  }
}
