// A box that shows a list of notes, and what it costs.
//
// The list is the engine's `narrowing` answer now (#442): `notesSpan` reads it
// off the shelf and the box hides everything between the bodies. The TypeScript
// list maker this file used to time (`wholeList`, `listAfter`) is deleted, so
// what is left for the view to answer is that one answer is asked once per
// text, scope and caret, and that every redraw reads the same answer from the
// shelf rather than making the list whole again.

import { check, ok, notOk } from "./harness.mjs";
import { EditorState } from "@codemirror/state";
import {
  hiding,
  leaderCaret,
  narrowedTo,
  notesSpan,
  notesSpanFromNothing,
  narrowing,
  setAlignPads,
  setLeaderCaret,
  setNarrow,
  wholeListCount,
} from "../.tmp-test/narrowing.mjs";
import { notesIn } from "../.tmp-test/notes.mjs";
import { stubNarrowing } from "./fakenarrow.mjs";
import { headingEditHandler, settleHeadings } from "./fakeheadings.mjs";
import { carried, deferred as deferredRow, inline, install } from "./noterows.mjs";
import { sefer } from "../tools/seferfixture.mjs";

const settle = async () => {
  for (let i = 0; i < 16; i += 1) await Promise.resolve();
};

/** A box over `doc`, with the engine's answer for its scope already landed. */
async function box(doc, scope, caret = null) {
  notesSpan(doc, scope, null);
  await settle();
  let state = EditorState.create({ doc, extensions: [narrowing] }).update({
    effects: setNarrow.of({ notes: scope }),
  }).state;
  if (caret !== null) {
    notesSpan(doc, scope, caret);
    await settle();
    state = state.update({ effects: setLeaderCaret.of(caret) }).state;
  }
  return state;
}

/** One edit, with the rows it leaves installed and the scope asked for. */
async function edited(state, scope, caret, change, rowsFor) {
  const before = state.doc.toString();
  const next = before.slice(0, change.from) + change.insert + before.slice(change.to);
  const rows = rowsFor ? rowsFor([...notesIn(before)], next) : [...notesIn(before)];
  install(next, rows);
  notesSpan(next, scope, caret);
  await settle();
  return state.update({ changes: change }).state;
}

const bodiesOf = (state) =>
  narrowedTo(state).pieces.map((p) => state.doc.sliceString(p.from, p.to));

const hiddenCount = (state) => state.field(hiding).deco.size;

export async function run() {
  const stub = stubNarrowing({ headingEdit: headingEditHandler });
  try {
    // ---------------------------------------------------------------- the list
    {
      const doc = "פתיחה #הערה[ראשונה] אמצע.\nשורה בלי הערות.\nועוד #הערה[שנייה] סוף.";
      install(doc, [inline(doc, "#הערה[", "ראשונה"), inline(doc, "#הערה[", "שנייה")]);
      const scope = { part: "notes" };
      const state = await box(doc, scope);
      const span = narrowedTo(state);
      ok("a box of notes is a notes span", span.kind === "notes" && !span.empty && !span.pending);
      check("the bodies are listed in file order", bodiesOf(state), ["ראשונה", "שנייה"]);
      check(
        "each piece remembers its marker and the marker's end",
        span.pieces.map((p) => [p.marker, p.markerTo]),
        [
          [doc.indexOf("#הערה[ר"), doc.indexOf("]", doc.indexOf("ראשונה")) + 1],
          [doc.indexOf("#הערה[ש"), doc.indexOf("]", doc.indexOf("שנייה")) + 1],
        ],
      );
      check("labelled by series and number", span.pieces.map((p) => p.label), ["הערה 1", "הערה 2"]);
      ok("the text between the bodies is hidden", hiddenCount(state) > 0, hiddenCount(state));

      // A second read for the same text, scope and caret is the shelf's answer,
      // not another whole list from the engine.
      const whole = wholeListCount();
      check("the same question is not made whole again", notesSpan(doc, scope), span);
      check("and neither is the counter raised", wholeListCount() - whole, 0);

      // Until the rows for a text are installed the answer is pending, and a
      // pending list does not hide the writer's text.
      const pending = notesSpan("טרם נענה.", scope);
      ok("an unanswered text is pending, not empty", pending.empty === true && pending.pending === true);
      notOk("and it hides nothing", hiddenCount((await box("אין כאן הערות.", scope))) > 0);
    }

    // ------------------------------------------------------- the scope narrows
    {
      const text =
        "#כותרת[Part 3]\n\n" +
        "Words #fnote[outer 3.1 #subnote[inner 3.1]] more.\n" +
        "#כותרת[Part 7]\n\n" +
        "Words #fnote[outer 7.1 #subnote[inner 7.1]] more.\n";
      const rows = [
        inline(text, "#fnote[", "outer 3.1 #subnote[inner 3.1]", { command: "fnote" }),
        inline(text, "#subnote[", "inner 3.1", { command: "subnote", depth: 1 }),
        inline(text, "#fnote[", "outer 7.1 #subnote[inner 7.1]", { command: "fnote" }),
        inline(text, "#subnote[", "inner 7.1", { command: "subnote", depth: 1 }),
      ];
      install(text, rows);
      await settleHeadings(text);

      const part = await box(text, { part: "notes", within: "Part 3" });
      check("a list of one section shows only that section's notes", bodiesOf(part), ["outer 3.1 #subnote[inner 3.1]"]);

      const at = text.indexOf("outer 7.1");
      const under = await box(text, { part: "notes", under: "caret" }, at + 2);
      check("a list under the caret's note shows the notes on it", bodiesOf(under), ["inner 7.1"]);

      const away = await box(text, { part: "notes", under: "caret" }, 2);
      ok("a caret in no note is an empty list that knows why", narrowedTo(away).empty === true && narrowedTo(away).away === true);

      const twos = await box(text, { part: "notes", depth: 2 });
      check("a list of the notes on notes shows them", bodiesOf(twos), ["inner 3.1", "inner 7.1"]);
    }

    // ------------------------------------------------------------ the answer is kept
    {
      const doc = sefer(20);
      const rows = [];
      for (const m of doc.matchAll(/#הערה\[([^\]]*)\]/gu)) {
        const from = m.index;
        const bodyFrom = from + "#הערה[".length;
        const bodyTo = bodyFrom + m[1].length;
        rows.push({ from, to: bodyTo + 1, bodyFrom, bodyTo, hasBody: true, command: "הערה", depth: 0, series: "הערה", deferred: null });
      }
      install(doc, rows);
      const state = await box(doc, { part: "notes" });
      const notes = notesIn(doc);
      ok("the box holds the sefer's notes", narrowedTo(state).pieces.length === notes.length, narrowedTo(state).pieces.length);
      ok("and hides the text behind many ranges", hiddenCount(state) > notes.length, hiddenCount(state));

      // A caret told to a list of every note is not a new question about scope,
      // so the shelf serves the list it already has.
      const whole = wholeListCount();
      const told = state.update({ effects: setLeaderCaret.of(notes[3].from - 2) }).state;
      check("telling a list of every note where the caret is makes no list whole", wholeListCount() - whole, 0);
      check("and the list it shows is the one it had", bodiesOf(told), bodiesOf(state));

      // The pads of an aligned list change the headers' decoration, not the list.
      const pads = narrowedTo(state).pieces.map((_, i) => i % 5);
      const padded = state.update({ effects: setAlignPads.of(pads) }).state;
      check("a list told its pads keeps its bodies", bodiesOf(padded), bodiesOf(state));
      ok("and draws them with a pad", state.field(hiding).deco.size > 0 && padded.field(hiding).deco.size > 0);
    }

    // ------------------------------------------------------------ typing in a body
    {
      const doc = "פתיחה #הערה[ראשונה] אמצע #הערה[שנייה] סוף.";
      install(doc, [inline(doc, "#הערה[", "ראשונה"), inline(doc, "#הערה[", "שנייה")]);
      const scope = { part: "notes" };
      const state = await box(doc, scope);
      const second = narrowedTo(state).pieces[1];
      const at = second.from + 2;
      const next = await edited(state, scope, null, { from: at, to: at, insert: "חדש" }, (rows) =>
        carried(rows, at, "חדש"),
      );
      check("typing inside a body grows that body in the list", bodiesOf(next), ["ראשונה", "שנייה".slice(0, 2) + "חדש" + "שנייה".slice(2)]);
      const freshSpan = notesSpan(next.doc.toString(), scope);
      check("and it is the list the engine answers for the new text", JSON.stringify(narrowedTo(next)), JSON.stringify(freshSpan));
    }

    // ------------------------------------------------------------- deferred pair
    {
      const doc = 'א#הערה_בשם("1") ב.\n\n#גוף_הערה("1")[עיין שם]\n';
      install(doc, [deferredRow(doc, '#הערה_בשם("1")', { name: "1", def: '#גוף_הערה("1")[עיין שם]', body: "עיין שם" })]);
      const scope = { part: "notes" };
      const state = await box(doc, scope);
      const piece = narrowedTo(state).pieces[0];
      check("a deferred note is listed by its body", piece && doc.slice(piece.from, piece.to), "עיין שם");
      check("with the definition's range on its piece", piece?.def, {
        from: doc.indexOf("#גוף_הערה"),
        to: doc.length - 1,
      });
      ok("and its marker range is remembered", piece?.marker < piece?.def.from);
    }

    // ----------------------------------------------------------- empty notes box
    {
      install("אין כאן הערות.", []);
      const none = await box("אין כאן הערות.", { part: "notes" });
      ok("a list with no notes is an empty span", narrowedTo(none).empty === true && narrowedTo(none).pieces.length === 0);
      ok("which hides the document behind its sentence", hiddenCount(none) > 0);
    }
  } finally {
    stub.restore();
  }
}
