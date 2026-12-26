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
  showsAny,
  showsWithin,
  setLeaderCaret,
  setNarrow,
  wholeListCount,
} from "../.tmp-test/narrowing.mjs";
import { notesIn } from "../.tmp-test/notes.mjs";
import { stubNarrowing } from "./fakenarrow.mjs";
import { headingEditHandler, settleHeadings } from "./fakeheadings.mjs";
import { carried, deferred as deferredRow, inline, install } from "./noterows.mjs";
import { stream } from "./soup.mjs";
import { sefer } from "../tools/seferfixture.mjs";

/** The definition, the long way: every body the box shows, asked in turn. */
function shownTheLongWay(span, from, to) {
  const shown = span?.kind ? (span.pieces ?? [span]) : [];
  return shown.some((p) => p.from >= from && p.to <= to);
}

/** The other question, the long way: does any body of a list reach `[from, to]`? Any other box shows all of it. */
function reachedTheLongWay(span, from, to) {
  return !span?.pieces || span.pieces.some((p) => p.from <= to && p.to >= from);
}

/** The first stretch of `text` the two ways disagree about, or null. */
function disagreement(span, text, everyStretch, short = showsWithin, long = shownTheLongWay) {
  const differs = (from, to) => (short(span, from, to) !== long(span, from, to) ? { from, to } : null);
  for (const n of notesIn(text)) {
    const d = differs(n.from, n.to);
    if (d) return d;
  }
  if (!everyStretch) return null;
  for (let from = 0; from <= text.length; from += 1) {
    for (let to = from; to <= text.length; to += 1) {
      const d = differs(from, to);
      if (d) return d;
    }
  }
  return null;
}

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

    // ------------------------------------------------ the answer, held still
    {
      const scopes = [
        { part: "notes" },
        { part: "notes", depth: 1 },
        { part: "notes", depth: 2 },
        { part: "notes", series: ["הערה"] },
        { part: "notes", under: "caret" },
      ];
      // Whole documents, one per shape, with the engine's rows installed for
      // each (#443): alone, one inside another, three deep, and one carrying an
      // id. The generated sweep below builds the same shapes at random into 300
      // more documents, as the random bracket-soup walk this replaced did.
      const DOCS = [
        {
          text: "א#הערה[ראשונה] ב#הערה[שנייה] ג.",
          rows: (t) => [inline(t, "#הערה[", "ראשונה"), inline(t, "#הערה[", "שנייה")],
        },
        {
          text: " #הערה[חיצונית #הערה[פנימית] עוד] ",
          rows: (t) => [
            inline(t, "#הערה[", "חיצונית #הערה[פנימית] עוד"),
            inline(t, "#הערה[", "פנימית", { depth: 1 }),
          ],
        },
        {
          text: "#הערה[א #הערה[ב #הערה[ג]]]\n",
          rows: (t) => [
            inline(t, "#הערה[", "א #הערה[ב #הערה[ג]]"),
            inline(t, "#הערה[", "ב #הערה[ג]", { depth: 1 }),
            inline(t, "#הערה[", "ג", { depth: 2 }),
          ],
        },
        { text: '#הערה(מזהה: "n")[גוף]', rows: (t) => [inline(t, "#הערה(", "גוף")] },
        {
          text: "א#הערה[אחת] ב#הערה[שתיים] ג#הערה[שלוש] ד.",
          rows: (t) => [
            inline(t, "#הערה[", "אחת"),
            inline(t, "#הערה[", "שתיים", { after: t.indexOf("#הערה[שתיים") }),
            inline(t, "#הערה[", "שלוש"),
          ],
        },
      ];
      // The generated half: 300 documents nobody wrote, each a random run of
      // whole notes, nested notes and non-note filler, with every note's row
      // recorded as it is emitted. The old random bracket-soup walk read its
      // rows from `notesIn` — the TypeScript walk, deleted in #443 — which is
      // why it was dropped for the five fixtures above; this brings the
      // combination sweep back with rows the generator knows by construction.
      const next = stream(238);
      const noteRow = (at, marker, body, { depth = 0, command = "הערה" } = {}) => {
        const bodyFrom = at + marker.length;
        const bodyTo = bodyFrom + body.length;
        return { from: at, to: bodyTo + 1, bodyFrom, bodyTo, hasBody: true, command, depth, series: "הערה", deferred: null };
      };
      const NESTED2 = `#הערה[חיצונית #הערה[פנימית] עוד]`;
      const NESTED3 = `#הערה[א #הערה[ב #הערה[ג]]]`;
      const WITH_ARG = `#הערה(מזהה: "n")[גוף]`;
      const WHOLE = [
        { text: `#הערה[ראשונה]`, rows: (at) => [noteRow(at, "#הערה[", "ראשונה")] },
        {
          text: NESTED2,
          rows: (at) => {
            const outer = NESTED2.slice("#הערה[".length, -1);
            const inner = "#הערה[".length + outer.indexOf("#הערה[");
            return [
              noteRow(at, "#הערה[", outer),
              noteRow(at + inner, "#הערה[", "פנימית", { depth: 1 }),
            ];
          },
        },
        {
          text: NESTED3,
          rows: (at) => {
            const outer = NESTED3.slice("#הערה[".length, -1);
            const midFrom = "#הערה[".length + outer.indexOf("#הערה[");
            const midBody = outer.slice(outer.indexOf("#הערה[") + "#הערה[".length, -1);
            const inner = midFrom + "#הערה[".length + midBody.indexOf("#הערה[");
            return [
              noteRow(at, "#הערה[", outer),
              noteRow(at + midFrom, "#הערה[", midBody, { depth: 1 }),
              noteRow(at + inner, "#הערה[", "ג", { depth: 2 }),
            ];
          },
        },
        { text: WITH_ARG, rows: (at) => [noteRow(at, `#הערה(מזהה: "n")[`, "גוף")] },
      ];
      const FILLER = [
        "מילה ",
        `רש"י `,
        " ",
        "\n",
        "[",
        "]",
        "(",
        ")",
        " /* הערה */ ",
        "#הדגשה[א]",
        "#רשימה(פריט[ב],)",
      ];
      const GENERATED = [];
      for (let d = 0; d < 300; d += 1) {
        let text = "";
        const rows = [];
        for (let i = 3 + Math.floor(next() * 6); i > 0; i -= 1) {
          if (next() < 0.5) {
            const w = WHOLE[Math.floor(next() * WHOLE.length)];
            rows.push(...w.rows(text.length));
            text += w.text;
          } else {
            text += FILLER[Math.floor(next() * FILLER.length)];
          }
        }
        GENERATED.push({ text, rows: () => rows });
      }
      let lists = 0;
      let several = 0;
      let bodies = 0;
      let outOfOrder = null;
      let wrong = null;
      let wrongReach = null;
      for (const { text, rows } of [...DOCS, ...GENERATED]) {
        install(text, rows(text));
        for (const scope of scopes) {
          for (const caret of [0, Math.floor(text.length / 2), text.length]) {
            notesSpan(text, scope, caret);
            await settle();
            const span = notesSpan(text, scope, caret);
            lists += 1;
            bodies += span.pieces.length;
            if (span.pieces.length > 1) several += 1;
            for (let i = 1; i < span.pieces.length && !outOfOrder; i += 1) {
              if (span.pieces[i].from < span.pieces[i - 1].to) outOfOrder = { text, scope, at: i };
            }
            // Every stretch of the short documents, every note of them all.
            const d2 = wrong ? null : disagreement(span, text, text.length <= 120);
            if (d2) wrong = { text, scope, ...d2 };
            const d3 = wrongReach ? null : disagreement(span, text, text.length <= 120, showsAny, reachedTheLongWay);
            if (d3) wrongReach = { text, scope, ...d3 };
          }
        }
      }
      ok("the documents have lists of several notes in them", several > 300 && bodies > 1500, `${bodies} bodies in ${lists} lists, ${several} of them of several`);
      check("the bodies of a list stand in file order and apart", outOfOrder, null);
      check("a body inside a stretch is found the short way wherever the walk finds one", wrong, null);
      check("and a body that reaches a stretch is, too", wrongReach, null);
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
