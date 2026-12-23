// Linked commentary: ordering a peirush by its base text's references (#64).
//
// The assertions here are the plan's and the owner's clarifications, one each:
//
//   - the ordering key is a title that is set, not a header that happens to be
//     there — a unit with no header and a set title sorts, and a set title wins
//     over a heading that says something else;
//   - auto/explicit base order, scoped and stable, with unresolved units left as
//     barriers instead of guessed at;
//   - the sort generalises `sortBodies`: whitespace between units stays in its
//     slot, a no-op sort returns the text byte for byte, and sorting twice moves
//     nothing;
//   - the footnote-interweave toggle produces two documents: a reserved foot
//     sequence versus a collection at the end — and neither renumbers the base
//     text's own notes.
//
// #68 is the heading transfer: levels, scope and shift are configurable, a
// regenerate strips its own draft first, and a transferred heading is never
// promoted to a title by a later sort.

import { check, ok, notOk } from "./harness.mjs";
import {
  baseOrder,
  explicitOrder,
  notePlan,
  sortCommentary,
  transferHeadings,
} from "../.tmp-test/linked.mjs";

/** Join lines with real newlines; no escape has to survive a quote. */
const doc = (...lines) => lines.join("\n") + "\n";

// A base text with two chapters, one anchor inside a footnote and one at the end.
const BASE = doc(
  "#כותרת1[בראשית]",
  "#הערה[טקסט#עוגן(\"פנים\")]",
  "#כותרת1[נח]",
  "#עוגן(\"אחרית\")",
  "סוף.",
);

// Three commentary units, written in an order that is not the base's:
// אחרית (rank 3), בראשית (rank 0), פנים (rank 1 inside a footnote).
const COMMENTARY = doc(
  "#עוגן(\"אחרית\")",
  "יחיד אחרית.",
  "",
  "#עוגן(\"בראשית\")",
  "יחיד בראשית.",
  "",
  "#עוגן(\"פנים\")",
  "יחיד פנים#הערה[הערת הפירוש].",
);

const expectedSorted = doc(
  "#עוגן(\"בראשית\")",
  "יחיד בראשית.",
  "",
  "#עוגן(\"פנים\")",
  "יחיד פנים#הערה[הערת הפירוש].",
  "",
  "#עוגן(\"אחרית\")",
  "יחיד אחרית.",
);

export async function run() {
  // ------------------------------------------------- the reference order of A

  {
    const order = baseOrder(BASE);
    check(
      "the base's references are its headings and anchors, in source order",
      order.references.map((r) => r.key),
      ["בראשית", "פנים", "נח", "אחרית"],
    );
    check("every reference has a distinct rank",
      order.references.map((r) => r.rank),
      [0, 1, 2, 3],
    );
    const panim = order.byKey.get("פנים");
    ok("an anchor inside a footnote is a reference of its own", panim);
    check("...and knows the note it stands inside", panim.inNote, 0);
    check("...while a heading is not inside a note", order.byKey.get("בראשית").inNote, null);
    check("the base text's note is indexed", order.notes.map((n) => n.channel), ["הערה"]);
  }

  {
    // The reference order can be stated outright instead of read off a page.
    const order = explicitOrder(["נח", "בראשית", "נח"]);
    check("an explicit order keeps one rank per distinct title",
      order.references.map((r) => r.key),
      ["נח", "בראשית"],
    );
    check("...ranked in the order given", order.references.map((r) => r.rank), [0, 1]);
  }

  // ------------------------------------------------------------- the sort

  {
    const result = sortCommentary(COMMENTARY, BASE);
    check("the units are sorted into the base text's reference order", result.text, expectedSorted);
    check("...with every unit moved", result.moved, 3);
    check("...and no unit left unlinked", result.unlinked.length, 0);
    check("each unit reports the key and rank it was sorted by",
      result.units.map((u) => [u.key, u.rank, u.placed]),
      [
        ["אחרית", 3, 2],
        ["בראשית", 0, 0],
        ["פנים", 1, 1],
      ],
    );
    ok("...and the keys came from the anchors", result.units.every((u) => u.source === "anchor"));
  }

  {
    // Sorting twice is one sort: a tidy that moves nothing is idempotent, and a
    // no-op returns the very text it was handed (the gaps did not drift).
    const once = sortCommentary(COMMENTARY, BASE);
    const twice = sortCommentary(once.text, BASE);
    check("the sort is idempotent", twice.text, once.text);
    check("...and the second run moves nothing", twice.moved, 0);

    const sorted = sortCommentary(expectedSorted, BASE);
    check("a document already in order comes back unchanged", sorted.text, expectedSorted);
    check("...and says it moved nothing", sorted.moved, 0);
  }

  {
    // Ties are stable: two units on one reference keep the order they were
    // written in rather than being shuffled among themselves for no reason.
    const base = doc("#עוגן(\"ראשון\")", "#עוגן(\"שני\")");
    const b = doc(
      "#עוגן(\"שני\")",
      "אחר כך.",
      "",
      "#עוגן(\"ראשון\")",
      "ראשון א.",
      "",
      "#עוגן(\"ראשון\")",
      "ראשון ב.",
    );
    const out = sortCommentary(b, base).text;
    check("units with the same rank keep their written order", out, doc(
      "#עוגן(\"ראשון\")",
      "ראשון א.",
      "",
      "#עוגן(\"ראשון\")",
      "ראשון ב.",
      "",
      "#עוגן(\"שני\")",
      "אחר כך.",
    ));
  }

  // -------------------------- the key is a title that is set, not a header

  {
    // The case that settles it: a unit whose title is the one the writer set,
    // while the heading in the document says something else (or is not there).
    const base = doc(
      "#עוגן(\"where Rashi and the Tosafot differ\")",
      "#עוגן(\"לשון\")",
    );
    const b = doc(
      "#כותרת1[ויכוח]",
      "הפירוש הראשון.",
      "",
      "#כותרת1[לשון]",
      "הפירוש השני.",
    );
    const set = ["where Rashi and the Tosafot differ", "לשון"];
    const result = sortCommentary(b, base, { linkers: set });
    check("a set title orders a unit that has no matching header", result.text, doc(
      "#כותרת1[ויכוח]",
      "הפירוש הראשון.",
      "",
      "#כותרת1[לשון]",
      "הפירוש השני.",
    ));
    // Written the other way round, they swap even though the heading texts do
    // not match the base at all — the set title, not the header, is the key.
    const swapped = sortCommentary(b, base, { linkers: ["לשון", "where Rashi and the Tosafot differ"] });
    check("...and a set title beats the heading that happens to be there", swapped.text, doc(
      "#כותרת1[לשון]",
      "הפירוש השני.",
      "",
      "#כותרת1[ויכוח]",
      "הפירוש הראשון.",
    ));
    ok("...and the reported source is the set title", swapped.units.every((u) => u.source === "set"));
    check("...and its ranks are the base's anchor order",
      swapped.units.map((u) => u.rank),
      [1, 0],
    );
  }

  {
    // A title that is not displayed on the page at all: the anchor is invisible
    // and the unit's visible heading says something else. The anchor wins.
    const base = doc("#עוגן(\"א\")", "#עוגן(\"ב\")");
    const b = doc(
      "#כותרת1[ב]",
      "שני.",
      "",
      "#עוגן(\"א\")",
      "#כותרת1[א]",
      "ראשון.",
    );
    const result = sortCommentary(b, base);
    check("an invisible anchor's title orders the unit, not its heading", result.text, doc(
      "#עוגן(\"א\")",
      "#כותרת1[א]",
      "ראשון.",
      "",
      "#כותרת1[ב]",
      "שני.",
    ));
    check("the anchor beats the heading of the same unit",
      result.units.map((u) => u.source),
      ["heading", "anchor"],
    );
  }

  {
    // Auto linkers: with neither a set title nor an anchor, a heading's title is
    // the key — that is the automatic half. Here both base and commentary use
    // headings, and the heading's markup is compared as its words.
    const base = doc("#כותרת1[#הדגשה[שבת]]", "#כותרת1[עירובין]");
    const b = doc("#כותרת1[עירובין]", "תוכן ב.", "", "#כותרת1[שבת]", "תוכן א.");
    const result = sortCommentary(b, base);
    check("headings are the automatic linkers", result.text, doc(
      "#כותרת1[שבת]",
      "תוכן א.",
      "",
      "#כותרת1[עירובין]",
      "תוכן ב.",
    ));
    ok("...and report themselves as headings", result.units.every((u) => u.source === "heading"));
  }

  // ------------------------------------------------------ stable, scoped

  {
    // An unresolved unit is not moved and not guessed at: it is a barrier, and
    // each run of resolved units on either side of it sorts within itself.
    const base = doc("#עוגן(\"א\")", "#עוגן(\"ב\")", "#עוגן(\"ג\")", "#עוגן(\"ד\")");
    const b = doc(
      "#עוגן(\"ד\")",
      "ד.",
      "",
      "#עוגן(\"א\")",
      "א.",
      "",
      "#עוגן(\"לא קיים\")",
      "יתום.",
      "",
      "#עוגן(\"ג\")",
      "ג.",
      "",
      "#עוגן(\"ב\")",
      "ב.",
    );
    const result = sortCommentary(b, base);
    check("an unlinked unit stays exactly where it stood", result.text, doc(
      "#עוגן(\"א\")",
      "א.",
      "",
      "#עוגן(\"ד\")",
      "ד.",
      "",
      "#עוגן(\"לא קיים\")",
      "יתום.",
      "",
      "#עוגן(\"ב\")",
      "ב.",
      "",
      "#עוגן(\"ג\")",
      "ג.",
    ));
    check("...and is reported unlinked, never ranked", result.unlinked.map((u) => u.key), ["לא קיים"]);
    check("...and is the middle unit", result.units[2].placed, 2);
    ok("...untouched by the sort", !result.units[2].moved);
  }

  {
    // Scoped: only whole units inside the scope move; a unit crossing the edge
    // stays put as a barrier.
    const whole = sortCommentary(COMMENTARY, BASE);
    const from = whole.units[1].from;
    const to = whole.units[1].to;
    const scoped = sortCommentary(COMMENTARY, BASE, { scope: { from, to } });
    check("a scope of one unit moves nothing", scoped.moved, 0);
    check("...and returns the text byte for byte", scoped.text, COMMENTARY);
    check("...and marks what was in scope",
      scoped.units.map((u) => u.inScope),
      [false, true, false],
    );

    const pair = sortCommentary(COMMENTARY, BASE, {
      scope: { from: whole.units[0].from, to: whole.units[1].to },
    });
    check("a scope over the first two units reorders only those two", pair.text, doc(
      "#עוגן(\"בראשית\")",
      "יחיד בראשית.",
      "",
      "#עוגן(\"אחרית\")",
      "יחיד אחרית.",
      "",
      "#עוגן(\"פנים\")",
      "יחיד פנים#הערה[הערת הפירוש].",
    ));
  }

  // ------------------------------------------- the footnote-interweave toggle

  {
    const base = doc(
      "#כותרת1[בראשית]",
      "טקסט#הערה[בסיס #עוגן(\"פנים\")] ועוד#הערה[שנייה].",
    );
    const commentary = doc(
      "#עוגן(\"פנים\")",
      "פירוש#הערה[הערת הפירוש].",
    );
    const sorted = sortCommentary(commentary, base);
    check("the commentary unit lands on its base reference", sorted.units[0].rank, 1);

    const reserve = notePlan(base, sorted.text, { interweave: "reserve" });
    const append = notePlan(base, sorted.text, { interweave: "append" });

    check("the base text's own notes keep their numbers under reserve",
      reserve.base.map((n) => [n.number, n.series, n.placement]),
      [
        [1, "הערה", "unchanged"],
        [2, "הערה", "unchanged"],
      ],
    );
    check("...and under append", append.base.map((n) => n.number), [1, 2]);
    check("the two modes leave the base's notes identical",
      reserve.base,
      append.base,
    );

    check("the commentary's note is its own reserved series", reserve.commentary.map((n) => [
      n.series,
      n.number,
      n.placement,
      n.under,
    ]), [["פירוש", 1, "foot", 0]]);
    check("appended, the same note is collected at the end", append.commentary.map((n) => [
      n.series,
      n.number,
      n.placement,
      n.under,
    ]), [["פירוש", 1, "end", 0]]);

    // The toggle is two documents: the declaration each mode writes differs.
    ok("reserve declares a foot channel hanging off the base's foot sequence",
      reserve.declarations[0].includes("#ערוץ(\"פירוש\"") &&
        reserve.declarations[0].includes("מיקום: \"רגל\"") &&
        reserve.declarations[0].includes("מקור: \"הערה\""),
      reserve.declarations[0],
    );
    ok("append declares the channel at the end",
      append.declarations[0].includes("מיקום: \"סוף\""),
      append.declarations[0],
    );
    notOk("...and not as a note on the base's foot sequence",
      append.declarations[0].includes("מקור:"),
      append.declarations[0],
    );

    const named = notePlan(base, sorted.text, { interweave: "append", channel: "ביאורים" });
    check("the channel can be named by the writer", named.commentary[0].series, "ביאורים");
    ok("...and its declaration uses that name", named.declarations[0].includes("\"ביאורים\""));
  }

  // --------------------------------------- headings mirrored into the sorted text (#68)

  {
    const baseTree = doc(
      "#כותרת1[ספר א]",
      "טקסט.",
      "#כותרת2[פרק א]",
      "טקסט.",
      "#כותרת2[פרק ב]",
      "טקסט.",
      "#כותרת1[ספר ב]",
      "טקסט.",
    );
    const commentaryTree = doc(
      "#עוגן(\"פרק ב\")",
      "תוכן פרק ב.",
      "",
      "#עוגן(\"ספר א\")",
      "תוכן ספר א.",
      "",
      "#עוגן(\"פרק א\")",
      "תוכן פרק א.",
    );
    const sorted = sortCommentary(commentaryTree, baseTree);
    check("the commentary sorts into the base's reference order", sorted.text, doc(
      "#עוגן(\"ספר א\")",
      "תוכן ספר א.",
      "",
      "#עוגן(\"פרק א\")",
      "תוכן פרק א.",
      "",
      "#עוגן(\"פרק ב\")",
      "תוכן פרק ב.",
    ));

    const transferred = transferHeadings(sorted.text, baseTree);
    check("the base headings are copied at the sort boundaries", transferred.text, doc(
      "// ksav:from-source",
      "#כותרת1[ספר א]",
      "#עוגן(\"ספר א\")",
      "תוכן ספר א.",
      "",
      "// ksav:from-source",
      "#כותרת2[פרק א]",
      "#עוגן(\"פרק א\")",
      "תוכן פרק א.",
      "",
      "// ksav:from-source",
      "#כותרת2[פרק ב]",
      "#עוגן(\"פרק ב\")",
      "תוכן פרק ב.",
    ));
    check("...one heading per boundary, at its base level",
      transferred.inserted.map((h) => [h.level, h.title]),
      [[1, "ספר א"], [2, "פרק א"], [2, "פרק ב"]],
    );
    check("...and nothing was skipped", transferred.skipped, 0);

    // Regenerate is the same copy: the previous draft is stripped first, so
    // running it again is idempotent rather than accumulating headings.
    const twice = transferHeadings(transferred.text, baseTree);
    check("regenerate strips the old draft and writes the same one", twice.text, transferred.text);
    check("...with the same count of headings", twice.inserted.length, 3);

    // Levels: only the level-1 headings are copied; a level-2 boundary under the
    // same chapter adds nothing.
    const top = transferHeadings(sorted.text, baseTree, { levels: [1] });
    check("a levels filter copies only those base levels", top.inserted.map((h) => h.title), ["ספר א"]);
    notOk("a filtered-out level leaves no heading behind", top.text.includes("#כותרת2"), top.text);

    // Shift: every copied heading is moved down a level.
    const shifted = transferHeadings(sorted.text, baseTree, { shift: 1 });
    check("a level shift moves every copied heading",
      shifted.inserted.map((h) => h.level),
      [2, 3, 3],
    );
    ok("...and the written call carries the shifted level",
      shifted.text.includes("#כותרת2[ספר א]") && shifted.text.includes("#כותרת3[פרק א]"),
      shifted.text,
    );

    // Scope: only references inside the base range copy headings — here only the
    // chapter inside the range, without the outer book it sits in.
    const lo = baseTree.indexOf("#כותרת2[פרק א]");
    const hi = baseTree.indexOf("#כותרת2[פרק ב]") - 1;
    const scoped = transferHeadings(sorted.text, baseTree, { scope: { from: lo, to: hi } });
    check("a scope narrows which references mirror headings", scoped.inserted.map((h) => h.title), ["פרק א"]);
    check("...and reports the units it left alone", scoped.skipped, 2);
    notOk("...and does not copy an ancestor outside the scope", scoped.text.includes("#כותרת1"), scoped.text);
  }

  {
    // A transferred heading must not be promoted to a title. The unit's own key
    // is the invisible anchor it was keyed to; after the copy, a second sort still
    // reads that anchor and not the heading (#68 clarification).
    const base = doc(
      "#כותרת1[כללי]",
      "טקסט.",
      "#עוגן(\"אחר\")",
      "#עוגן(\"מיוחד\")",
    );
    const commentary = doc(
      "#עוגן(\"מיוחד\")",
      "תוכן מיוחד.",
      "",
      "#עוגן(\"אחר\")",
      "תוכן אחר.",
    );
    const sorted = sortCommentary(commentary, base);
    const transferred = transferHeadings(sorted.text, base);
    ok("the base heading is copied above the sorted units", transferred.text.includes("#כותרת1[כללי]"));
    const again = sortCommentary(transferred.text, base);
    check("a second sort moves nothing", again.moved, 0);
    check("...and leaves the text as it was", again.text, transferred.text);
    check("the unit is still keyed by its anchor, not the transferred heading",
      [again.units[0].key, again.units[0].source],
      ["אחר", "anchor"],
    );
  }

  {
    // The title the writer set is not displayed at all: the paragraphs are the
    // units, and the heading that gets copied in is furniture, never a linker a
    // later sort reads back.
    const base = doc("#כותרת1[ספר]", "טקסט.");
    const commentary = doc("פסקה ראשונה.", "", "פסקה שנייה.");
    const transferred = transferHeadings(commentary, base, { linkers: ["ספר", "ספר"] });
    ok("a heading is copied above the first paragraph",
      transferred.text.startsWith("// ksav:from-source\n#כותרת1[ספר]\nפסקה ראשונה."),
      transferred.text,
    );
    const again = sortCommentary(transferred.text, base);
    check("a later sort does not promote that heading to a title",
      again.units.map((u) => u.key),
      [null, null],
    );
    check("...and leaves the paragraphs as they are", again.text, transferred.text);
  }
}
