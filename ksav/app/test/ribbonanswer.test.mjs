// Two surfaces an editing answer used to arrive late for (#444, item 1 and 3).
//
// The rules are the engine's, and the readers that draw a control on every caret
// move cannot wait for an answer: they read the shelf (`edits.remembered`) and
// get the conservative answer — three unlit alignment buttons, a paragraph-style
// box showing body text, an untransformed note marker — for the frame before the
// answer lands. `edits.onEditAnswer` says when it lands; this file holds the two
// places that now listen:
//
//   1. the ribbon's own readouts (`refreshAlignState` and the paragraph-style
//      box) redraw on `onEditAnswer`, so they are not left saying "not here"
//      until the next caret move — the context strip already redrew on the same
//      signal, and the ribbon does not depend on the strip having been drawn;
//   2. the note producer (`noteschooser.applyNotePick`) asks the engine what the
//      marker becomes at the caret (`snippetAtNow`) before `applyPick` — one
//      string in and one string out — writes it, so the document never holds the
//      raw, unseparated snippet for a frame.
//
// Nothing was compiled or run when this file was written: it is part of the
// batch's unverified set, like every TypeScript edit around it.

import { check, ok } from "./harness.mjs";
import { srcOf } from "./source.mjs";
import { edgeAt } from "../.tmp-test/alignment.mjs";
import { headings, headingAt } from "../.tmp-test/headings.mjs";
import { snippetAt, snippetAtNow } from "../.tmp-test/insertion.mjs";
import { onEditAnswer, isolateEditListeners } from "../.tmp-test/edits.mjs";
import { stubEdits, settledEdits } from "./fakeedits.mjs";

const DOC = "#כותרת[שלום]\nטקסט";

const HEADING = {
  from: 0,
  to: 16,
  bodyFrom: 9,
  bodyTo: 13,
  level: 1,
  levelFixed: false,
  name: "כותרת",
  lang: "he",
  nameTo: 6,
  argsFrom: null,
  argsTo: null,
};

export async function run() {
  // ---------------------------------------------- 1. the shelf says when
  let told = 0;
  const restoreListeners = isolateEditListeners();
  onEditAnswer(() => {
    told += 1;
  });

  const stub = stubEdits({
    insertEdit: (_text, op) => (op === "edge-at" ? { edge: "right" } : {}),
    headingEdit: (_text, op) => (op === "headings" ? { headings: [HEADING] } : {}),
  });
  try {
    check("a shelf read before the answer lands is the conservative one", edgeAt(DOC, 3), null);
    check("…and so is the heading list", headings(DOC), []);
    await settledEdits();
    check("the alignment answer that landed is the engine's", edgeAt(DOC, 3), "right");
    check(
      "…and the heading list reads the heading the engine named",
      headingAt(DOC, 11)?.level,
      1,
    );
    ok("the surfaces that drew those readings were told", told > 0);
  } finally {
    stub.restore();
    restoreListeners();
  }

  // ------------------------------------------ 2. the note marker is planned
  const stub2 = stubEdits({
    insertEdit: (_text, op) =>
      op === "plan" ? { result: { kind: "edit", text: "#fnote[|]", cursor: 7 } } : {},
  });
  try {
    const raw = "#הערה[|]";
    const now = await snippetAtNow(DOC, 4, 4, raw);
    check("snippetAtNow answers the engine's plan", now, "#fnote[|]");
    check(
      "…and the shelf read that cannot wait hits the same answer, not the raw snippet",
      snippetAt(DOC, 4, 4, raw),
      "#fnote[|]",
    );
    check(
      "…without asking the engine a second time",
      stub2.to("insertEdit").filter((c) => c.op === "plan").length,
      1,
    );
  } finally {
    stub2.restore();
  }

  // ---------------------------------- 2b. the snippet is part of the shelf key
  //
  // A footnote and an endnote at the same from/to are two different questions:
  // the shelf key carries the snippet (and `dirLang()`), so the second pick is
  // asked rather than answered from the first one's slot.
  const plans = [];
  const stub3 = stubEdits({
    insertEdit: (_text, op, args) => {
      if (op !== "plan") return {};
      plans.push(args.snippet);
      return { result: { kind: "edit", text: `#${args.snippet === "#הערה[|]" ? "footnote" : "endnote"}[|]`, cursor: 2 } };
    },
  });
  try {
    const foot = await snippetAtNow(DOC, 4, 4, "#הערה[|]");
    check("a note marker is planned as its own snippet", foot, "#footnote[|]");
    const end = await snippetAtNow(DOC, 4, 4, "#סיום[|]");
    check(
      "…and a different snippet at the same from/to is asked, not read off the first",
      end,
      "#endnote[|]",
    );
    check(
      "…so the engine was asked twice for the two snippets",
      plans.length,
      2,
    );
    check(
      "…and the synchronous read of the same snippet hits that answer",
      snippetAt(DOC, 4, 4, "#סיום[|]"),
      "#endnote[|]",
    );
    check("…without a third ask", plans.length, 2);
  } finally {
    stub3.restore();
  }

  // --------------------------------------------------------- the wiring
  const ribbon = srcOf("ribbon.ts");
  ok(
    "the ribbon redraws the alignment buttons and the paragraph-style box on an editing answer",
    /onEditAnswer\(\(\) => \{[^}]*refreshAlignState\(\);[^}]*refreshParagraphStyleBox\(\);/s.test(ribbon),
  );
  // The toggle and italic-class sets are asked in either spelling: an English
  // document's `#bold` is the same button as `#הדגשה`, and `#cite_` prints
  // italic by its class just as `#מקור` does. A Hebrew-only set left both
  // unanswered.
  ok(
    "the ribbon resolves toggle names through the prelude's pairing",
    /TOGGLE_NAMES: ReadonlyMap<string, string> = new Map\([\s\S]*bothSpellings\(/.test(ribbon),
  );
  ok(
    "…and builds the italic-by-class set from both spellings too",
    /ITALIC_BY_CLASS: ReadonlySet<string> = new Set\([\s\S]*bothSpellings\(/.test(ribbon),
  );

  // 3. the palette drew its structural rows from the same shelf and nothing
  // told it when the answer landed: opened right after a table was inserted, it
  // kept the conservative set — no `table.rowBelow` — until the query was typed
  // again. It listens on the same signal as the two surfaces above.
  const palette = srcOf("palette.ts");
  ok(
    "the palette redraws an open list on an editing answer",
    /onEditAnswer\(\(\) => \{[\s\S]*?isPanelOpen\("palette"\)[\s\S]*?renderPaletteList\(/.test(palette),
  );

  const chooser = srcOf("noteschooser.ts");
  ok(
    "the note producer builds the marker from the shelf before applyPick writes it",
    chooser.includes("noteMarker(") &&
      chooser.indexOf("noteMarker(") < chooser.indexOf("applyPick("),
  );
}
