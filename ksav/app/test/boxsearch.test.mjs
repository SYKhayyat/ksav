// Find and replace inside a narrowed box reads only the pieces the box shows.
//
// The box's state is the whole document with the rest hidden by decorations,
// so CodeMirror's own search looked at the body too: "next" stepped to matches
// the box could not draw, and "replace all" dispatched one ChangeSet across
// those hidden matches, which the narrowed pane refused whole — so the match
// inside the box was not replaced either.

import { check, ok } from "./harness.mjs";
import { EditorState } from "@codemirror/state";
import { SearchQuery, getSearchQuery, search } from "@codemirror/search";
import {
  applySearchDefaults,
  boxRanges,
  boxReplacePlan,
  matchesInRanges,
  nextBoxMatch,
  withSearchDefaults,
} from "../.tmp-test/boxsearch.mjs";
import { settings } from "../.tmp-test/settings.mjs";

export async function run() {
  const doc = "פתיחה בטקסט עם מילה ייחודית.\nועוד #הערה[מילה ייחודית] סוף.";
  const bodyFrom = doc.indexOf("ייחודית");
  const noteFrom = doc.indexOf("ייחודית", bodyFrom + 1);
  const noteTo = noteFrom + "ייחודית".length;
  const state = EditorState.create({ doc });
  const query = new SearchQuery({ search: "ייחודית", replace: "אחרת" });

  // A notes box narrowed to the note's body, as `notesSpan` makes it.
  const span = {
    from: noteFrom,
    to: noteTo,
    anchor: noteFrom,
    title: "הערה 1",
    pieces: [{ from: noteFrom, to: noteTo, label: "הערה 1", marker: 0, markerTo: 0 }],
  };

  check("a narrowed box shows only its pieces", boxRanges(span), [{ from: noteFrom, to: noteTo }]);
  check("an un-narrowed pane has no ranges (the whole document)", boxRanges(null), null);
  check("a gone box shows nothing", boxRanges({ from: 0, to: 0, anchor: 0, title: "", gone: true }), []);
  // A pending list whose pieces are already on screen (the previous list moved
  // across the edit, while the engine index catches up) is a box the writer
  // can read and type in, so its notes are searchable like any other list's.
  check(
    "a pending box that draws its notes still shows their ranges",
    boxRanges({ ...span, pending: true }),
    [{ from: noteFrom, to: noteTo }],
  );

  const all = matchesInRanges(state, query, null);
  const inside = matchesInRanges(state, query, boxRanges(span));
  check("the word occurs in the body and in the note", all.length, 2);
  check("the box sees only its own match", inside.length, 1);
  check("...and it is the note's offset", inside[0].from, noteFrom);

  // Find next must not step to the body's match.
  check("find next in the box lands in the note", nextBoxMatch(state, query, boxRanges(span), 0, 0, true)?.from, noteFrom);
  check("...and does not leave the box", nextBoxMatch(state, query, boxRanges(span), noteFrom, noteTo, true), null);

  // Replace all in the box replaces its own match and says what it left alone.
  const plan = boxReplacePlan(state, query, boxRanges(span));
  check("replace all in the box replaces exactly the box's match", plan.changes.length, 1);
  check("...at the note's offset", plan.changes[0].from, noteFrom);
  check("...and counts the body's match as outside", plan.outside, 1);
  const next = state.update({ changes: plan.changes }).state.doc.toString();
  check("...the body is untouched", next.slice(0, bodyFrom + 10), doc.slice(0, bodyFrom + 10));
  ok("...and the note's word is replaced", next.includes("#הערה[מילה אחרת]"));
  ok("...while the body still has the original", next.startsWith("פתיחה בטקסט עם מילה ייחודית."));

  // A query that matches only the body leaves zero changes and one outside.
  const onlyBody = boxReplacePlan(state, new SearchQuery({ search: "פתיחה", replace: "סוף" }), boxRanges(span));
  check("a body-only query replaces nothing in the box", onlyBody.changes.length, 0);
  check("...and says one match is outside", onlyBody.outside, 1);

  // The panel is the other door into the same sefer, so Hebrew is read there
  // as it is in the find drawer: without its points and across final and
  // medial letter shapes, with matches still at the writer's own offsets.
  {
    const pointed = "טקסט #הערה[שָׁלוֹם עוֹלָם] סוף.";
    const body = pointed.indexOf("שָׁלוֹם");
    const note = { from: body, to: pointed.indexOf("]"), anchor: body, title: "הערה 1", pieces: [{ from: body, to: pointed.indexOf("]"), label: "הערה 1", marker: 0, markerTo: 0 }] };
    const ps = EditorState.create({ doc: pointed });
    const pq = new SearchQuery({ search: "שלום", replace: "ברכה" });
    const found = matchesInRanges(ps, pq, boxRanges(note));
    check("a word typed without niqqud is found in a pointed box", found.length, 1);
    check("...at the first pointed letter", found[0].from, body);
    check("...and ending after its last pointed letter", found[0].to, body + "שָׁלוֹם".length);
    const replaced = boxReplacePlan(ps, pq, boxRanges(note));
    const after = ps.update({ changes: replaced.changes }).state.doc.toString();
    ok("replace all in a pointed box replaces the pointed word", after.includes("#הערה[ברכה עוֹלָם]"));

    // Final letters fold to the medial shape, as in the corpus normalizer.
    const fs = EditorState.create({ doc: "מלכים רבים" });
    const fq = new SearchQuery({ search: "מלך", replace: "צדיק" });
    const ff = matchesInRanges(fs, fq, null);
    check("a final letter in the query finds the medial letter in the text", ff.length, 1);
    check("...covering the letters the writer typed", [ff[0].from, ff[0].to], [0, 3]);

    // With whole-word on, a pointed word inside a longer pointed word is not a
    // match, and one standing on its own is.
    const ws = EditorState.create({ doc: "הַשָּׁלוֹם שָׁלוֹם." });
    const wq = new SearchQuery({ search: "שלום", wholeWord: true });
    const wf = matchesInRanges(ws, wq, null);
    check("by-word ignores a pointed word with a prefix attached", wf.length, 1);
    check("...and finds the one standing on its own", wf[0].from, ws.doc.toString().indexOf("שָׁלוֹם."));

    // The fold keeps CodeMirror's own comparison of a precomposed letter with
    // the same letter written as a base and its point.
    const ns = EditorState.create({ doc: "caf\u0065\u0301 bar" });
    check("a precomposed accent still matches the decomposed spelling", matchesInRanges(ns, new SearchQuery({ search: "caf\u00e9" }), null).length, 1);

    // The global case setting reaches the editor's search panel too, not only
    // the find drawer: a writer who asked to tell capitals from small letters
    // must not get a case-insensitive Ctrl+F.
    {
      const q = new SearchQuery({ search: "Foo", replace: "bar" });
      const strict = withSearchDefaults(q, true);
      check("the global case setting makes a search case-sensitive", strict.caseSensitive, true);
      check("…keeping the query and its replacement", [strict.search, strict.replace], ["Foo", "bar"]);
      check("a query already asking for case is left alone", withSearchDefaults(strict, true), strict);
      const was = settings.searchCaseSensitive;
      const st = EditorState.create({ doc: "Foo foo", extensions: [search()] });
      const fake = {
        state: st,
        dispatch(spec) {
          this.state = this.state.update(spec).state;
        },
      };
      settings.searchCaseSensitive = true;
      try {
        applySearchDefaults(fake);
        check("opening the panel applies the setting to its query", getSearchQuery(fake.state).caseSensitive, true);
      } finally {
        settings.searchCaseSensitive = was;
      }
    }

    // A regular expression is still the writer's own: nothing is folded.
    const rs = EditorState.create({ doc: "שָׁלוֹם" });
    const rq = new SearchQuery({ search: "^שָׁלוֹם$", regexp: true });
    check("a regexp query is matched exactly", matchesInRanges(rs, rq, null).length, 1);
    check("...and one written unpointed does not match pointed text", matchesInRanges(rs, new SearchQuery({ search: "^שלום$", regexp: true }), null).length, 0);
  }
}
