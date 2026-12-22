// What it costs to ask for the words of one footnote.
//
// Prose mode draws every footnote as a numbered chip whose hover text is the
// note's words, and it redraws them all on every edit. `plainTextIn(scan, from,
// to)` answered each one by walking **every** comment, call and bracket group in
// the document to find the handful inside the note, and for every call with an
// argument list it filtered every group in the document again. One keystroke in
// a sefer therefore read the whole document once per note, and the product grew
// with the cube of the size: 4 ms at 20 KB, 26 ms at 40 KB, 202 ms at 80 KB,
// 1.5 s at 161 KB, measured on the editor's own state.
//
// Counted, as `changecost.test.mjs` counts and for its reason: the scan handed
// in here wraps its three lists so that every element taken out of them is
// tallied, and the claim is that a pass over all the notes reads the document's
// markup a bounded number of times rather than once per note.
//
// **What the count cannot see**, and it was checked by breaking it: the lists are
// read once to build one merged list of markup, and everything a note costs
// after that happens inside that list and inside the text, where no wrapper
// reaches. Finding a note's first range by walking the merged list from the top
// — the same quadratic, one level in — left every count here green. So two
// things are timed as well, each against a scan of the same document in the same
// process, taking the quickest of several rounds, which is the shape
// `paneRefresh.test.mjs` settled on after a bare stopwatch went red under load:
// a pass over the notes, and the keystroke in prose mode that the finding was
// made at. The honest costs are about two scans; the ceilings are ten.
//
// The other half holds the answer still. The words of a range are checked
// against the definition written out the long way — collect every markup range,
// clip it to the range asked about, merge — over ranges that cut through markup
// as well as around it.

import { check, ok, notOk, fakeView } from "./harness.mjs";
import { atMost, counting, quickest, withinScans } from "./costs.mjs";
import { scan, scanFromScratch } from "../.tmp-test/spans.mjs";
import { plainTextIn, plainText, countsOf, tallyOf, markupPassCount } from "../.tmp-test/plaintext.mjs";
import { proseMode, FootnoteWidget } from "../.tmp-test/ksav-lang.mjs";
import { sefer } from "../tools/seferfixture.mjs";

/** A scan whose comments, calls and groups count every element taken from them. */
function counted(s) {
  const seen = { reads: 0 };
  const watch = (list) => counting(list, seen);
  return {
    seen,
    scan: { ...s, comments: watch(s.comments), nodes: watch(s.nodes), contentGroups: watch(s.contentGroups) },
  };
}

/** The footnotes a prose pass asks about: every `#הערה[…]` body. */
const noteBodies = (s) => s.nodes.filter((n) => n.name === "הערה" && n.bodies.length).map((n) => n.bodies[0]);

/**
 * The definition, the long way: every markup range clipped to the range asked
 * about, then merged, then cut out of the text.
 */
function wordsTheLongWay(s, from, to) {
  const out = [];
  const add = (a, b) => {
    const lo = Math.max(a, from);
    const hi = Math.min(b, to);
    if (hi > lo) out.push([lo, hi]);
  };
  for (const c of s.comments) add(c.from, c.to);
  for (const n of s.nodes) {
    add(n.from, n.nameTo);
    if (n.args) {
      const inner = s.contentGroups
        .filter((g) => g.from > n.args.from && g.to <= n.args.to)
        .sort((a, b) => a.from - b.from);
      let at = n.args.from - 1;
      for (const g of inner) {
        if (g.from < at) continue; // already inside a group that is kept
        add(at, g.from);
        at = g.to;
      }
      add(at, n.args.to + 1);
    }
  }
  for (const g of s.contentGroups) {
    add(g.from - 1, g.from);
    add(g.to, g.to + 1);
  }
  out.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  let text = "";
  let at = from;
  for (const [a, b] of merged) {
    text += s.text.slice(at, a) + " ";
    at = Math.max(at, b);
  }
  text += s.text.slice(at, to);
  return text.replace(/^\s*=+\s/gm, " ").replace(/\s+/g, " ").trim();
}

export function run() {
  // #373: a call inside an argument list's content does not eat what follows it.
  check(
    "words after a nested call in an argument's content are kept",
    plainText('#סימן("א", [דיני #הדגשה[תפילה] בבוקר])').trim(),
    "דיני תפילה בבוקר",
  );

  // ------------------------------------------------ the counter counts
  {
    const c = counted(scan("#הדגשה[א] // ב"));
    for (const n of c.scan.nodes) void n;
    for (const g of c.scan.contentGroups) void g;
    for (const m of c.scan.comments) void m;
    check("the counter sees one call, one group and one comment taken out", c.seen.reads, 3);
  }

  // ------------------------------------------------ a pass over every note
  //
  // What a pass may read is stated against the size of the markup itself, so the
  // ceiling moves with the document and not with the number of notes in it.
  const passOver = (sections) => {
    const s = scan(sefer(sections));
    const bodies = noteBodies(s);
    const c = counted(s);
    const words = bodies.map((b) => plainTextIn(c.scan, b.from, b.to));
    const markup = s.comments.length + s.nodes.length + s.contentGroups.length;
    return { s, c, bodies, words, markup, times: c.seen.reads / markup };
  };

  const small = passOver(25);
  const large = passOver(100);
  ok("the fixture has notes to ask about", small.bodies.length >= 150 && large.bodies.length >= 600);
  check("and each one's words come back", small.words[0], "עיין שם באריכות, 0.0");

  const CEILING = 8;
  const within = (name, times) =>
    check(name, times <= CEILING ? `at most ${CEILING} times` : `${times.toFixed(1)} times`, `at most ${CEILING} times`);
  within("150 notes read the document's markup a few times over, not once each", small.times);
  within("and 600 notes in a sefer four times the size read theirs no more often", large.times);

  // The same scan, asked again — the next keystroke's worth of chips when the
  // scan itself is shared — has nothing left to read.
  {
    const before = large.c.seen.reads;
    for (const b of large.bodies) plainTextIn(large.c.scan, b.from, b.to);
    check("asked again of the same scan, they read none of it", large.c.seen.reads - before, 0);
  }

  // ------------------------------------------------ what the count cannot see
  //
  // A fresh scan every round, as an edit makes one, so the merged list is built
  // each time and what is timed is a whole pass — and a different text every
  // round, because a scan is remembered by its text.
  {
    const notes = 40000;
    const text = Array.from({ length: notes }, (_, i) => `#הערה[עיין ${i}]`).join(" ");
    const bodies = noteBodies(scan(text));
    check("forty thousand notes to ask about", bodies.length, notes);
    const oneScan = quickest(() => scanFromScratch(text));
    // A pass that is already a hundred scans in has answered the question, and
    // a broken one would otherwise take minutes to say so.
    const enough = 100 * oneScan;
    const pass = quickest((r) => {
      const began = performance.now();
      const fresh = scan(text + " ".repeat(r + 101));
      for (let i = 0; i < bodies.length; i += 1) {
        plainTextIn(fresh, bodies[i].from, bodies[i].to);
        if (i % 64 === 0 && performance.now() - began > enough) break;
      }
    }, 3);
    withinScans("the words of forty thousand notes cost a few scans of the document, scan included", pass, oneScan, 10);
  }

  {
    // The keystroke itself, in the field that draws the chips, at the size where
    // it took a second and a half.
    const doc = sefer(202);
    const view = fakeView(doc, 0, [proseMode]);
    const at = view.state.doc.line(2000).from + 3;
    let typed = 0;
    const keystroke = quickest(() => {
      view.dispatch({ changes: { from: at + typed, insert: "ב" } });
      typed += 1;
    });
    const oneScan = quickest(() => scanFromScratch(doc));
    ok("the prose field drew the notes as chips", view.state.field(proseMode).deco.size > 1000);
    withinScans("a keystroke in prose mode costs a few scans of the document", keystroke, oneScan, 10);
  }

  // ------------------------------------------------ the chips do not ask
  //
  // The pass over the notes was fast after the fix above, and it was still made
  // on every keystroke: prose mode worked out the hover text of every chip in
  // the document each time it drew them — 2.2 ms a keystroke at 634 KB, and
  // 1.3 ms more for the markup list those words are cut from — when a screen
  // shows a few dozen chips and an edit redraws almost none of them. A chip
  // now carries its note's markup and makes the words when it is drawn, so a
  // keystroke makes no pass over the document's markup at all. Counted, by the
  // counter `plaintext.ts` keeps for it.
  {
    const view = fakeView(sefer(25), 0, [proseMode]);
    const before = markupPassCount();
    const at = view.state.doc.line(40).from + 3;
    for (let i = 0; i < 5; i += 1) view.dispatch({ changes: { from: at + i, insert: "ב" } });
    check("five keystrokes in prose mode make no pass over the document's markup", markupPassCount() - before, 0);

    const chips = [];
    for (const cursor = view.state.field(proseMode).deco.iter(); cursor.value; cursor.next()) {
      const widget = cursor.value.spec.widget;
      if (widget instanceof FootnoteWidget) chips.push(widget);
    }
    const s = scan(view.text());
    const bodies = noteBodies(s);
    check("every note in the document is drawn as a chip", chips.length, bodies.length);
    const markup = (b) => s.text.slice(b.from, b.to);
    check("and each chip carries its note's own markup", chips.findIndex((c, i) => c.source !== markup(bodies[i])), -1);
    check("numbered in order", chips.slice(0, 3).map((c) => c.label), ["1", "2", "3"]);
    check("still without a pass", markupPassCount() - before, 0);

    // Drawn, a chip says its note's words — and that is where the pass is made.
    const had = globalThis.document;
    globalThis.document = { createElement: (tag) => ({ tag }) };
    try {
      const drawn = chips[0].toDOM();
      check("a chip that is drawn carries its label", [drawn.tag, drawn.className, drawn.textContent], ["sup", "pm-fn", "1"]);
      check("and its note's words on hover", drawn.title, "עיין שם באריכות, 0.0");
      check("which is the one pass, made for the chip that was drawn", markupPassCount() - before, 1);
      // Words, not markup: a note with a command in it, drawn.
      const marked = fakeView("מילה#הערה[ראה #הדגשה[שם] היטב] סוף", 0, [proseMode]);
      const titles = [];
      for (const cursor = marked.state.field(proseMode).deco.iter(); cursor.value; cursor.next()) {
        const widget = cursor.value.spec.widget;
        if (widget instanceof FootnoteWidget) titles.push([widget.source, widget.toDOM().title]);
      }
      check("the markup is carried and the words are shown", titles, [["ראה #הדגשה[שם] היטב", "ראה שם היטב"]]);
    } finally {
      if (had === undefined) delete globalThis.document;
      else globalThis.document = had;
    }
    check(
      "and every chip's words are its note's words",
      chips.findIndex((c, i) => c.words(c.source) !== plainTextIn(s, bodies[i].from, bodies[i].to)),
      -1,
    );

    // Whether a drawn chip may stand is decided by what it carries.
    const chip = chips[0];
    ok("a chip is the same chip as one with its label and markup", chip.eq(new FootnoteWidget(chip.label, chip.source)));
    notOk("and not as one with another label", chip.eq(new FootnoteWidget("7", chip.source)));
    notOk("nor as one whose note reads differently", chip.eq(new FootnoteWidget(chip.label, chip.source + " ועוד")));

    // A deferred note's marker is the same chip, with the body filed elsewhere.
    const deferred = fakeView('גוף.#הערה_בשם("א") עוד.\n#גוף_הערה("א")[נדחה #הדגשה[מאוד]]\n', 0, [proseMode]);
    const marks = [];
    for (const cursor = deferred.state.field(proseMode).deco.iter(); cursor.value; cursor.next()) {
      const widget = cursor.value.spec.widget;
      if (widget instanceof FootnoteWidget) marks.push(widget);
    }
    const marker = marks.find((w) => w.source.includes("נדחה"));
    ok("a deferred note's marker carries the filed body's markup", marker && marker.source === "נדחה #הדגשה[מאוד]");
    check("and makes its words from it", marker && marker.words(marker.source), "נדחה מאוד");
  }

  // ------------------------------------------------ the count
  //
  // The status bar's word count is made a fifth of a second after typing stops.
  // It listed every word in the sefer to learn how many there were — a hundred
  // thousand strings, made and dropped — and collapsed the whitespace of a text
  // that `plainText` had just collapsed. The plain text already says both
  // numbers: its spaces plus one, and its length. Held against the long way,
  // and timed with the making of the plain text left out of both sides, since
  // that part is the same.
  {
    const theLongWay = (plain) => ({
      words: (plain.match(/[^\s]+/g) || []).length,
      chars: plain.replace(/\s+/g, " ").trim().length,
    });
    const texts = [
      "",
      "   ",
      "מילה",
      "#הדגשה[א]#הדגשה[ב]",
      "= כותרת\n\nשתי מילים // והערה\n\tועוד\u00a0אחת",
      '#סימן("א", [דיני תפילה]) #צבע(rgb("#b91c1c"))[אדום]',
      sefer(25),
    ];
    check("words and characters are what listing every word would say", texts.map(countsOf), texts.map((x) => theLongWay(plainText(x))));
    check("an empty document has neither", countsOf(""), { words: 0, chars: 0 });
    check("two commands side by side are two words", countsOf("#הדגשה[א]#הדגשה[ב]"), { words: 2, chars: 3 });

    const big = sefer(810);
    const plain = plainText(big);
    const oneScan = quickest(() => scanFromScratch(big));
    const tally = quickest(() => tallyOf(plain), 9);
    check("the sefer's count is the long way's too", tallyOf(plain), theLongWay(plain));
    ok("and it has a hundred thousand words to count", tallyOf(plain).words > 100000);
    // Honest, about a seventh of a scan; listing the words was over half of one.
    atMost("counting them, once the plain text is made, costs a small part of a scan", tally / oneScan, 0.35, "scans");
  }

  // ------------------------------------------------ and the words are the words
  {
    let wrong = null;
    let asked = 0;
    for (let i = 0; i < small.bodies.length && !wrong; i += 1) {
      const b = small.bodies[i];
      const got = small.words[i];
      const want = wordsTheLongWay(small.s, b.from, b.to);
      asked += 1;
      if (got !== want) wrong = { from: b.from, to: b.to, got, want };
    }
    check("every note in the fixture reads as the definition says", wrong, null);
    check("all of them were asked", asked, small.bodies.length);
  }

  {
    // Documents made of the things that are markup — calls with and without
    // argument lists, content inside an argument list, calls inside that, both
    // kinds of comment, a native heading — and ranges that start and stop
    // anywhere, including in the middle of a name or a bracket.
    let seed = 2244;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const int = (n) => Math.floor(rnd() * n);
    const pick = (list) => list[int(list.length)];
    const word = () => pick(["אבא", "בית", "גם", "דבר", "הר"]);
    const piece = (depth) => {
      const kind = depth > 2 ? 0 : int(9);
      if (kind <= 1) return word();
      if (kind === 2) return `#הדגשה[${run_(depth + 1)}]`;
      if (kind === 3) return `#הערה[${run_(depth + 1)}]`;
      if (kind === 4) return `#סימן("א", [${run_(depth + 1)}])`;
      if (kind === 5) return `#סימן("ב", [${run_(depth + 1)}], [${run_(depth + 1)}])`;
      if (kind === 6) return `#צבע(rgb("#b91c1c"))[${run_(depth + 1)}]`;
      if (kind === 7) return pick(["// הערת שוליים\n", "/* בלוק */", "\n= כותרת\n"]);
      return `#כלול("פרק")`;
    };
    const run_ = (depth) => Array.from({ length: 1 + int(3) }, () => piece(depth)).join(" ");

    let ranges = 0;
    let withArgs = 0;
    let wrong = null;
    for (let trial = 0; trial < 150 && !wrong; trial += 1) {
      const text = Array.from({ length: 1 + int(5) }, () => piece(0)).join(" ");
      const s = scan(text);
      if (s.nodes.some((n) => n.args)) withArgs += 1;
      const whole = plainText(text);
      if (whole !== wordsTheLongWay(s, 0, text.length)) {
        wrong = { text, from: 0, to: text.length, got: whole, want: wordsTheLongWay(s, 0, text.length) };
      }
      for (let r = 0; r < 12 && !wrong; r += 1) {
        const from = int(text.length + 1);
        const to = from + int(text.length - from + 1);
        const got = plainTextIn(s, from, to);
        const want = wordsTheLongWay(s, from, to);
        ranges += 1;
        if (got !== want) wrong = { text, from, to, got, want };
      }
    }
    check("any range of any document reads as the definition says", wrong, null);
    check("over every range that was drawn", ranges, 1800);
    ok("in documents that do have argument lists with content in them", withArgs > 50);
  }
}
