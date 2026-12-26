// The two repairs a writer can click, and what they do to a real document.
//
// `bracket-lint.ts` and `apparatus-lint.ts` are the editor halves of the
// engine's `brackets` service and of `apparatus.ts`. Both were unreachable from the test suite —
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
import { unrendered } from "../.tmp-test/apparatus.mjs";
import { stubEdits } from "./fakeedits.mjs";

export async function run() {
  const chrome = installChrome();
  try {
    // ------------------------------------------------ healing brackets
    //
    // The findings and the edits are the engine's `brackets analyze` answer
    // (#444). What is driven here is the *dispatch*: that a heal dispatches what
    // the answer names, says how many problems it closed, and changes nothing
    // when the ask is dropped. Which document is unbalanced, where a closer
    // belongs and that healing moves no line are asked of the running engine in
    // `test/rules/editrules.mjs`.

    {
      const doc = "פתיחה#הערה[הגוף לא נסגר\nעוד שורה\n";
      const v = fakeView(doc, 0);
      const edits = stubEdits({
        brackets: () => ({
          problems: [{ kind: "unclosed", pos: 10, ch: "[", closer: "]", cmd: "הערה", healAt: 23 }],
          edits: [{ from: 23, to: 23, insert: "]" }],
          healed: "פתיחה#הערה[הגוף לא נסגר]\nעוד שורה\n",
        }),
      });
      try {
        check("the heal reports what the engine closed", await healAll(v), 1);
        check("the engine was asked to analyze the writer's text", edits.to("brackets")[0], {
          service: "brackets",
          text: doc,
          op: "analyze",
          args: { pos: undefined, mode: undefined },
        });
        check(
          "and the document is what the answer's edits make of it",
          v.text(),
          "פתיחה#הערה[הגוף לא נסגר]\nעוד שורה\n",
        );
        ok("the writer's own text survived it", v.text().includes("הגוף לא נסגר"));
      } finally {
        edits.restore();
      }
    }

    {
      // Several at once: the edits are a batch and they are dispatched in the
      // answer's order, so two closers at one point land nested the right way.
      const doc = "א#הערה[אחת\nב#הדגשה[שתיים\n";
      const v = fakeView(doc, 0);
      const edits = stubEdits({
        brackets: () => ({
          problems: [
            { kind: "unclosed", pos: 6, ch: "[", closer: "]", healAt: 10 },
            { kind: "unclosed", pos: 18, ch: "[", closer: "]", healAt: 24 },
          ],
          edits: [
            { from: 10, to: 10, insert: "]" },
            { from: 24, to: 24, insert: "]" },
          ],
          healed: "…",
        }),
      });
      try {
        check("all three close at once", await healAll(v), 2);
        check("and both closers landed", v.text(), "א#הערה[אחת]\nב#הדגשה[שתיים]\n");
      } finally {
        edits.restore();
      }
    }

    {
    {
      // The documents §1 established the compiler accepts. That they are legal
      // — `brackets analyze` reports no problem and heals nothing — is the
      // engine's answer, held in `test/rules/editrules.mjs` ("the legal
      // documents have nothing to heal and are left alone"). What is driven
      // here is the dispatch: the heal declines every one of them and leaves it
      // byte-identical.
      const legal = [
        `#רשימה(פריט[דברי רש"י],)\n`,
        `#הערה_זרם("a)b")[גוף]\n`,
        `#הדגשה[סוגר \\] בתוך]\n`,
        "טקסט) מיותר\n",
        "שלום (עולם\n",
        ")טקסט(\n",
        "1) פריט ראשון\n",
        "#הדגשה[מודגש (ולא נסגר]\n",
      ];
      for (const doc of legal) {
        const v = fakeView(doc, 0);
        const edits = stubEdits({ brackets: () => ({ problems: [], edits: [], healed: doc }) });
        try {
          check(`nothing to heal in ${JSON.stringify(doc.slice(0, 18))}`, await healAll(v), 0);
          check("leaving the source byte-identical", v.text(), doc);
        } finally {
          edits.restore();
        }
      }
    }

      // Nothing to repair: no dispatch at all, and the source is byte-identical.
      const doc = "טקסט ללא בעיה\n";
      const v = fakeView(doc, 0);
      const edits = stubEdits({ brackets: () => ({ problems: [], edits: [], healed: doc }) });
      try {
        check("the heal declines", await healAll(v), 0);
        check("leaving the source byte-identical", v.text(), doc);
      } finally {
        edits.restore();
      }
    }

    {
      // A dropped ask repairs nothing. An invented repair would be a change to
      // the writer's text that no rule stands behind, and a rejection escaping
      // into the command table is a crash panel over a bracket.
      const doc = "טקסט] רגיל\n";
      const v = fakeView(doc, 0);
      const edits = stubEdits({
        brackets: () => {
          throw new Error("the engine is not there");
        },
      });
      try {
        check("a dropped ask closes nothing", await healAll(v), 0);
        check("and the writer's text is untouched", v.text(), doc);
      } finally {
        edits.restore();
      }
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
      const edits = stubEdits({
        brackets: () => ({
          problems: [{ kind: "unclosed", pos: 8, ch: "[", closer: "]", healAt: 13 }],
          edits: [{ from: 13, to: 13, insert: "]" }],
          healed: "א#מדור_א[פתוח]\n",
        }),
      });
      try {
        await healAll(v);
        renderAllNotes(v);
        check(
          "after both repairs the brackets balance",
          v.text(),
          "א#מדור_א[פתוח]\n\n#הערות_מדורגות()\n",
        );
        check("and the notes render", unrendered(v.text()), []);
        notOk("and the writer's word is still there", !v.text().includes("פתוח"));
      } finally {
        edits.restore();
      }
    }
  } finally {
    chrome.restore();
  }
}
