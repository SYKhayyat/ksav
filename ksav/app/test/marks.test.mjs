// The mark register, from the editor's side.
//
// A semantic mark says what a piece of text *is*. Until the register existed the
// only thing separating `#דיבור_המתחיל` from typing bold by hand was a name in
// the source — *"if not, it is just bold"* — and the third of the three things
// asked for was *"see just these in some list somewhere"*.
//
// Which marks a document has is the engine's `marks` service (#442): the walk
// this file used to test is deleted, and `engine/src/docmodel.rs` holds the
// cases that a regular expression cannot do (a name inside a string, a comment,
// a named argument mistaken for the mark's own words). What is still the view's
// is the register itself and the rows the marks pane builds over the answer.

import { check, notOk, ok } from "./harness.mjs";
import * as marks from "../.tmp-test/marks.mjs";
import * as panelrows from "../.tmp-test/panelrows.mjs";
import { hasKey } from "../.tmp-test/i18n.mjs";
import { stubWords } from "./fakewords.mjs";

/** A wire mark, for the row builder's own tests. */
const mark = (cls, text, extra = {}) => ({
  cls,
  command: extra.command ?? cls,
  from: extra.from ?? 0,
  to: extra.to ?? 1,
  text,
});

export async function run() {
  const words = stubWords();
  try {
  // ---------------------------------------------------------------- the classes
  {
    // Styled and collected are two registers, and they no longer nest. They did
    // while *having a look* and *being in an index* happened to coincide; the
    // rule that every separate command has its own look separates them, and the
    // claim worth holding is that each list is exactly what the prelude says —
    // which `enginefacts.test.mjs` does against `_mk_defaults` and `_mk_titles`.
    // What is asserted here is that neither list is empty and neither has a
    // duplicate, because a class listed twice is a chooser with two identical
    // rows and nothing else would notice.
    ok("both registers are populated", marks.STYLED_CLASSES.length > 5 && marks.MARK_CLASSES.length > 5);
    for (const [what, list] of [
      ["styled", marks.STYLED_CLASSES],
      ["collected", marks.MARK_CLASSES],
    ]) {
      check(`no class is ${what} twice`, [...list].filter((c, i) => list.indexOf(c) !== i), []);
    }
    // The two directions the split actually has, named. Both used to be
    // impossible: every styled class was collected and two collected classes
    // were unstyleable, which is the arrangement the rule replaced.
    ok(
      "a seif has a look and is in no index",
      marks.STYLED_CLASSES.includes("סעיף") && !marks.MARK_CLASSES.includes("סעיף"),
    );
    ok(
      "a siman has both",
      marks.STYLED_CLASSES.includes("סימן") && marks.MARK_CLASSES.includes("סימן"),
    );
    // Every class needs a name a reader can see, in both languages. A class with
    // no key would show its own Hebrew identifier in an English interface —
    // and *both* registers are shown: the marks pane lists the collected ones,
    // the Styles drawer's chooser offers the styled ones, and a class in one and
    // not the other is exactly what the rule about separate commands produced.
    const shown = [...new Set([...marks.MARK_CLASSES, ...marks.STYLED_CLASSES])];
    const missing = shown.filter((c) => !hasKey("markClass." + c));
    check("every class has a name in both languages", missing, []);
  }

  // ---------------------------------------------------------------- the rows
  {
    const answer = [
      mark("ציון", "א", { from: 0 }),
      mark("ציון", "ב", { from: 8 }),
      mark("דיבור_המתחיל", "ג", { from: 16 }),
    ];
    const list = await panelrows.markList(answer, marks.MARK_CLASSES);
    check(
      "grouped by class, in the register's order",
      list.rows.map((r) => [r.indent, r.label, r.chip ?? ""]),
      [
        [0, "ציון", "2"],
        [1, "א", ""],
        [1, "ב", ""],
        [0, "דיבור_המתחיל", "1"],
        [1, "ג", ""],
      ],
    );
    check("nothing is hidden", list.hidden, 0);
    check("and there is no empty state to show", list.empty, null);
  }

  {
    // The count is on the class row, which is the answer to the question a writer
    // opened the list with. Without it the pane says "here they are" and leaves
    // the counting to the reader.
    const list = await panelrows.markList(
      [mark("ציון", "א"), mark("ציון", "ב"), mark("ציון", "ג")],
      marks.MARK_CLASSES,
    );
    check("the class row carries the count", list.rows[0].chip, "3");
  }

  {
    const empty = await panelrows.markList([], marks.MARK_CLASSES);
    check("an empty document says so rather than showing a blank", empty.empty, "marksPaneEmpty");
    check("…with no rows", empty.rows, []);
    ok("and the empty state is a real key", hasKey("marksPaneEmpty"));
  }

  {
    // A class the caller does not ask for is not printed, which is what makes a
    // filtered list possible without a second row builder.
    const list = await panelrows.markList([mark("ציון", "א"), mark("דיבור_המתחיל", "ב")], ["דיבור_המתחיל"]);
    check("only the asked-for class is listed", list.rows.map((r) => r.label), ["דיבור_המתחיל", "ב"]);
  }

  {
    // A mark with no words falls back to naming its command, the way a note with
    // no body does in the notes pane. Blank rows in a list of clickable things are
    // rows nobody can tell apart.
    const list = await panelrows.markList([mark("גמרא", "", { command: "גמרא" })], marks.MARK_CLASSES);
    check("an empty mark is labelled by its command", list.rows[1].label, "#גמרא");
    notOk("and carries no full text", list.rows[1].full);
  }

  {
    // What the Styles drawer may offer for one class. A door stops the compile
    // on a knob its class has no answer for, so this is not a tidiness question:
    // a panel that offers a fill on a gemara reference writes a document that
    // does not compile. The shared command it replaced could not refuse one — it
    // stored the fill and never read it, which is the same failure quieter.
    ok("a block command answers to the block knobs", marks.knobsOf("תיבה").includes("גוון"));
    notOk("a run of text does not", marks.knobsOf("גמרא").includes("גוון"));
    for (const cls of marks.STYLED_CLASSES) {
      // …except a rule, which prints no glyphs: a size on a line is a control
      // with nothing behind it, and the prelude refuses one by name.
      if (marks.RULE_CLASSES.includes(cls)) continue;
      ok(cls + " answers to a size", marks.knobsOf(cls).includes("גודל"));
    }
    check("a rule answers to four knobs of its own", [...marks.knobsOf("קו_מפריד")], [
      "עובי",
      "צבע",
      "רוחב",
      "יישור",
    ]);
    notOk("…and to no text knob", marks.knobsOf("קו_מפריד").includes("משקל"));
    // The two switches are a mark's own and never a class's: a class that exempts
    // itself from its own styling is a class with no styling.
    for (const cls of marks.STYLED_CLASSES) {
      notOk(cls + " has no exemption of its own", marks.knobsOf(cls).includes("פטור"));
    }
  }

  {
    // Every part the panel offers has a label in both languages, and only the
    // parts that print words the command invents are offered a text of their own.
    for (const [cls, parts] of Object.entries(marks.CLASS_PARTS)) {
      for (const part of parts) {
        ok("the part " + cls + "." + part + " is named", hasKey("markPart." + cls + "." + part));
      }
    }
    check("a siman invents two of its four pieces", [...marks.PART_TEXT["סימן"]], ["קידומת", "מפריד"]);
    for (const cls of Object.keys(marks.PART_TEXT)) {
      for (const part of marks.PART_TEXT[cls]) {
        ok(part + " is a part of " + cls, marks.CLASS_PARTS[cls].includes(part));
      }
    }
  }
  } finally {
    words.restore();
  }
}
