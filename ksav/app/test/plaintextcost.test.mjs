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
// The other half holds the answer still. The words of a range are checked
// against the definition written out the long way — collect every markup range,
// clip it to the range asked about, merge — over ranges that cut through markup
// as well as around it.

import { check, ok } from "./harness.mjs";
import { scan } from "../.tmp-test/spans.mjs";
import { plainTextIn, plainText } from "../.tmp-test/plaintext.mjs";
import { sefer } from "../tools/seferfixture.mjs";

/** A scan whose comments, calls and groups count every element taken from them. */
function counted(s) {
  const seen = { reads: 0 };
  const watch = (list) =>
    new Proxy(list, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) seen.reads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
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
