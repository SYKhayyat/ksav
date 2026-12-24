// Refresh "Update" has to actually find and update the citation it offers.
//
// The old `takeRefreshed` found the ref string with `doc.indexOf`, then asked
// `bodyAt` for the body containing that offset. The offset is inside the
// `מקור: "…"` argument list, and `bodyAt` answers null there by definition —
// so every Update reported "the citation is no longer in the document" on a
// document it had just found. And a source is its words as well as its printed
// citation, so both the quote block and the citation are replaced.

import { check, ok, notOk } from "./harness.mjs";
import { refreshEdits } from "../.tmp-test/citation.mjs";

function apply(doc, edits) {
  let out = doc;
  for (const e of [...edits].sort((a, b) => b.from - a.from)) {
    out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  }
  return out;
}

const ROW = {
  ref: "girsa:tur/1:1",
  display: "טור א׳",
  text: "מילים חדשות",
};

export async function run() {
  {
    const doc =
      '#ציטוט[מילים ישנות]#מראה_מקום(מקור: "girsa:tur/1:1")[טור א׳]\n';
    const edits = refreshEdits(doc, { ...ROW, text: "מילים חדשות" });
    ok("the citation is found through its argument, not by offset", edits !== null);
    if (edits) {
      // The display is the same in this row, so only the quote changes — the
      // quote the writer wrote must be the one replaced.
      check("the quote block gets the library's words", apply(doc, edits),
        '#ציטוט[מילים חדשות]#מראה_מקום(מקור: "girsa:tur/1:1")[טור א׳]\n');
    }
  }

  {
    const doc =
      '#ציטוט[ישן]#מראה_מקום(מקור: "girsa:tur/1:1")[טור א׳]\n';
    const edits = refreshEdits(doc, {
      ref: ROW.ref,
      display: 'טור א׳ #מקום [חדש]',
      text: 'אומר "שלום" ] כאן',
    });
    ok("both bodies are in the edit list", edits !== null && edits.length === 2);
    if (edits) {
      const got = apply(doc, edits);
      ok("the changed words are in the quote", got.includes('#ציטוט[אומר "שלום" \\] כאן]'), got);
      ok("the changed citation is in the argument", got.includes('[טור א׳ \\#מקום \\[חדש\\]]'), got);
    }
  }

  {
    // A ref written in the prose before the citation is not the citation.
    const doc =
      'המקור girsa:tur/1:1 נזכר כאן.\n#ציטוט[א]#מראה_מקום(מקור: "girsa:tur/1:1")[טור]\n';
    const edits = refreshEdits(doc, ROW);
    ok("a prose mention does not hide the citation", edits !== null);
    if (edits) {
      ok(
        "and it is the citation that changes",
        apply(doc, edits).endsWith("[" + ROW.display + "]\n"),
      );
    }
  }

  {
    // The second citation of the same place is the second node.
    const doc =
      '#ציטוט[ראשון]#מראה_מקום(מקור: "girsa:tur/1:1")[א]\n' +
      '#ציטוט[שני]#מראה_מקום(מקור: "girsa:tur/1:1")[ב]\n';
    const edits = refreshEdits(doc, ROW, 1);
    ok("the nth citation is found", edits !== null);
    if (edits) {
      const got = apply(doc, edits);
      ok("the first quote is left alone", got.startsWith("#ציטוט[ראשון]"));
      ok("the second quote is replaced", got.includes("#ציטוט[מילים חדשות]"));
    }
  }

  {
    const doc = '#ציטוט[א]#מראה_מקום(מקור: "girsa:tur/1:1")[טור]\n';
    check("a citation that is gone answers null", refreshEdits(doc, { ...ROW, ref: "girsa:other/2" }), null);
    notOk("the one that is present does not", refreshEdits(doc, ROW) === null);
  }
}
