// What it costs to ask which words of one paragraph are prose.
//
// The spell check runs on every pause in typing and sends the engine the one
// paragraph that changed. To make that paragraph's text it asked which parts of
// the *document* are prose: a mask one byte per character of the sefer, painted
// over once per call and per bracket group, and read back end to end —
// 6–9 ms at 634 KB on the main thread, each pause, to learn about a paragraph.
// The window that `checkableText` was given bounded the string it built and
// nothing before it.
//
// What is prose at a place is decided by the calls, groups and comments around
// it, and only the ones that reach a stretch can decide anything inside it.
// Counted, as `changecost.test.mjs` counts: the scan's lists tally what is read
// out of them, and a paragraph may read a few dozen entries. Timed against a
// scan as well, because the mask was never in those lists.
//
// The other half holds the answer still: the regions of a stretch are held
// against the regions of the whole document, cut to it — with comments counted
// as prose and without — and so is the text built from them.

import { check, ok } from "./harness.mjs";
import { atMost, countedIn, quickest, withinScans } from "./costs.mjs";
import { soup, stream } from "./soup.mjs";
import { checkableText, proseRegions } from "../.tmp-test/spell.mjs";
import { groupsAcross, scan, scanFromScratch } from "../.tmp-test/spans.mjs";
import { SEFER_810, withNotesToSelf } from "../tools/seferfixture.mjs";

/** The whole document's regions, cut to a stretch. */
function cut(regions, from, to) {
  const out = [];
  for (const r of regions) {
    const a = Math.max(r.from, from);
    const b = Math.min(r.to, to);
    if (b > a) out.push({ from: a, to: b });
  }
  return out;
}

/** The paragraph around a place: from the blank line before it to the one after. */
function paragraphAt(text, at) {
  const before = text.lastIndexOf("\n\n", at);
  const after = text.indexOf("\n\n", at);
  return { from: before < 0 ? 0 : before + 2, to: after < 0 ? text.length : after };
}

export function run() {
  const text = withNotesToSelf(SEFER_810);
  const held = scan(text);
  const paragraphs = [0.02, 0.31, 0.5, 0.77, 0.999].map((f) => paragraphAt(text, text.indexOf("דברי הפוסקים", Math.floor(text.length * f * 0.99))));
  ok("the fixture's paragraphs are paragraphs", paragraphs.every((p) => p.to - p.from > 60 && p.to - p.from < 400));

  // ------------------------------------------------ one paragraph
  {
    const lists = ["nodes", "contentGroups", "comments"].map((name) => countedIn(held, name));
    let said;
    try {
      said = checkableText(text, {}, paragraphs[4]);
    } finally {
      for (const l of lists) l.stop();
    }
    ok("a paragraph at the end of a sefer has words to check", said.includes("דברי הפוסקים") && !said.includes("הדגשה"));
    atMost(
      "and reads a few dozen calls, groups and comments to find them, not the document's",
      lists.reduce((sum, l) => sum + l.seen.reads, 0),
      150,
      "entries read",
    );
  }

  // ------------------------------------------------ what the count cannot see
  {
    const oneScan = quickest(() => scanFromScratch(text));
    const hundred = quickest(() => {
      for (let i = 0; i < 100; i += 1) checkableText(text, {}, paragraphs[i % paragraphs.length]);
    });
    withinScans("a hundred paragraphs' checkable text costs less than one scan of the sefer", hundred, oneScan, 1);
  }

  // ------------------------------------------------ and the words are the words
  {
    let wrong = null;
    for (const opts of [{}, { comments: true }]) {
      const everything = proseRegions(text, opts);
      const whole = checkableText(text, opts);
      // The paragraphs, and stretches that begin and end where nobody chose:
      // inside a heading, a note, a comment, a list.
      const stretches = [...paragraphs];
      for (const needle of ["TODO check", "block comment", "that runs over", "פריט[שנית 400]", "#הערה[עיין שם באריכות, 400.3]", "See the responsa"]) {
        const at = text.indexOf(needle);
        stretches.push({ from: at + 3, to: at + needle.length + 40 }, { from: Math.max(0, at - 30), to: at + 5 });
      }
      for (const w of stretches) {
        const got = proseRegions(text, opts, w);
        const want = cut(everything, w.from, w.to);
        if (!wrong && JSON.stringify(got) !== JSON.stringify(want)) wrong = { opts, w, got: got.slice(0, 4), want: want.slice(0, 4) };
        if (!wrong && checkableText(text, opts, w) !== whole.slice(w.from, w.to)) wrong = { opts, w, why: "the text" };
      }
    }
    check("a stretch of a sefer is prose where the whole sefer says it is", wrong, null);
    check("an empty stretch has no prose in it", proseRegions(text, {}, { from: 500, to: 500 }), []);
    check("nor has one past the end", proseRegions(text, {}, { from: text.length + 5, to: text.length + 50 }), []);
  }

  // ------------------------------------------------ over documents nobody wrote
  {
    const next = stream(77);
    let wrong = null;
    let asked = 0;
    const met = { inside: 0, comment: 0 };
    for (let d = 0; d < 300; d += 1) {
      const body = soup(next, 8 + Math.floor(next() * 40));
      const s = scan(body);
      const plain = proseRegions(body);
      const withComments = proseRegions(body, { comments: true });
      const wholeText = checkableText(body);
      for (let k = 0; k < 30; k += 1) {
        const a = Math.floor(next() * (body.length + 1));
        const b = a + Math.floor(next() * (body.length + 1 - a));
        asked += 1;
        const groups = s.contentGroups.filter((g) => g.from <= b && g.to >= a);
        if (groups.some((g) => g.from < a)) met.inside += 1;
        if (s.comments.some((c) => c.from < a && a < c.to)) met.comment += 1;
        const w = { from: a, to: b };
        const found = {
          groups: JSON.stringify(groupsAcross(s, a, b)) === JSON.stringify(groups) ? null : { got: groupsAcross(s, a, b), want: groups },
          regions: JSON.stringify(proseRegions(body, {}, w)) === JSON.stringify(cut(plain, a, b)) ? null : { got: proseRegions(body, {}, w), want: cut(plain, a, b) },
          commented: JSON.stringify(proseRegions(body, { comments: true }, w)) === JSON.stringify(cut(withComments, a, b)) ? null : "with comments as prose",
          text: checkableText(body, {}, w) === wholeText.slice(a, b) ? null : "the text",
        };
        if (!wrong && Object.values(found).some(Boolean)) wrong = { body, a, b, ...found };
      }
    }
    check(
      "the soup held stretches that begin inside a group and inside a comment",
      { inside: met.inside > 300, comment: met.comment > 100 },
      { inside: true, comment: true },
    );
    ok("thousands of stretches were asked about", asked > 5000);
    check("and each one's groups, regions and text are the whole document's, cut", wrong, null);
  }
}
