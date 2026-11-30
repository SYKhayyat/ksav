// What is drawn over the screen costs the screen, not the document.
//
// Two things are drawn over the text on every edit and every scroll: the syntax
// colours (`ksav-lang.ts::highlightDecorations`) and the bidi isolates
// (`bidi.ts::isolateDecorations`). Both asked the scan for every call and every
// comment in the document, worked out a range for each, and kept the few that
// touched the screen: fifteen thousand calls walked, sliced and sorted to colour
// forty lines — 1.1 ms for the isolates and 0.6 ms for the colours at 634 KB, on
// every keystroke and on every scroll event.
//
// Calls are in document order and nest, so the ones that touch a stretch are a
// run of the list plus the ancestors of the call just before it
// (`spans.ts::nodesAcross`). Counted, as `changecost.test.mjs` counts: the
// scan's node and comment lists tally what is read out of them, and a screen
// may read a few hundred entries, not the document's. Timed against a scan as
// well, because the slicing and sorting happened to what had already been read.
//
// The other half holds the answers still, against the walk over everything that
// they replace: the calls across a stretch, the isolates across a stretch, and
// both drawings for a screen — whole and in pieces — over a sefer with comments
// and English in it and over bracket soup.

import { check, ok } from "./harness.mjs";
import { atMost, countedIn, quickest, withinScans } from "./costs.mjs";
import { soup, stream } from "./soup.mjs";
import { EditorState } from "@codemirror/state";
import { isolateDecorations, isolateSpansAcross, naturalDirection } from "../.tmp-test/bidi.mjs";
import { highlightDecorations } from "../.tmp-test/ksav-lang.mjs";
import { nodesAcross, rangesAcross, scan, scanFromScratch, scanDoc } from "../.tmp-test/spans.mjs";
import { SEFER_810, withNotesToSelf } from "../tools/seferfixture.mjs";

const touches = (r, from, to) => r.from <= to && r.to >= from;

/** The isolates of a whole document, the long way: every comment and every call. */
function isolatesTheLongWay(s) {
  const text = s.text;
  const spans = [];
  for (const c of s.comments) {
    const from = c.from + 2;
    const to = c.to - (text.startsWith("/*", c.from) && !c.unterminated ? 2 : 0);
    if (to > from) spans.push({ from, to, dir: naturalDirection(text.slice(from, to)) });
  }
  for (const n of s.nodes) {
    const to = n.args ? n.args.to + 1 : n.nameTo;
    spans.push({ from: n.from, to, dir: naturalDirection(text.slice(n.from, to)) });
  }
  spans.sort((a, b) => a.from - b.from || b.to - a.to);
  const kept = [];
  for (const span of spans) {
    if (span.to <= span.from) continue;
    const last = kept[kept.length - 1];
    if (last && span.from < last.to) continue;
    kept.push(span);
  }
  return kept;
}

/** The colours of a screen, the long way: every comment and every call, then the screen. */
function coloursTheLongWay(s, visible) {
  const out = [];
  const add = (from, to, cls) => {
    if (visible.some((v) => from <= v.to && to >= v.from)) out.push([from, to, cls]);
  };
  for (const c of s.comments) add(c.from, c.to, "ksav-comment");
  for (const n of s.nodes) {
    add(n.from, n.nameTo, "ksav-cmd");
    for (const b of n.bodies) {
      add(b.from - 1, b.from, "ksav-bracket");
      add(b.to, b.to + 1, "ksav-bracket");
    }
  }
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** What a decoration set holds, as `[from, to, what]`. */
function drawn(set, what) {
  const out = [];
  for (const cursor = set.iter(); cursor.value; cursor.next()) out.push([cursor.from, cursor.to, what(cursor.value.spec)]);
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}
const colour = (spec) => spec.class;
const direction = (spec) => spec.attributes.dir;

/** The first place two lists differ, for a red result a person can read. */
function firstDifference(got, want) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) return null;
  const at = got.findIndex((x, i) => JSON.stringify(x) !== JSON.stringify(want[i]));
  const i = at < 0 ? Math.min(got.length, want.length) : at;
  return { at: i, got: got.slice(i, i + 3), want: want.slice(i, i + 3), lengths: [got.length, want.length] };
}

export function run() {
  const text = withNotesToSelf(SEFER_810);
  const state = EditorState.create({ doc: text });
  const doc = state.doc;
  const held = scanDoc(doc);
  ok("the fixture has calls and comments by the thousand", held.nodes.length > 15000 && held.comments.length > 800);

  /** A screenful from line `first`, whole or split every fourth line the way prose mode splits it. */
  const screen = (first, pieces = false) => {
    const last = Math.min(doc.lines, first + 49);
    if (!pieces) return [{ from: doc.line(first).from, to: doc.line(last).to }];
    const out = [];
    for (let n = first; n <= last; n += 4) out.push({ from: doc.line(n).from, to: doc.line(Math.min(last, n + 2)).to });
    return out;
  };
  const places = [1, 3, 180, 9000, 9003, doc.lines - 60, doc.lines - 49];

  // ------------------------------------------------ a screen reads a screen
  for (const [name, draw] of [["the syntax colours", highlightDecorations], ["the bidi isolates", isolateDecorations]]) {
    const nodes = countedIn(held, "nodes");
    const comments = countedIn(held, "comments");
    let set;
    try {
      set = draw({ state, visibleRanges: screen(doc.lines - 60) });
    } finally {
      nodes.stop();
      comments.stop();
    }
    ok(`${name} of a screen at the end of a sefer are drawn`, set.size > 20);
    atMost(`${name} read a few hundred calls, not the document's`, nodes.seen.reads, 600, "calls read");
    atMost(`${name} read a few dozen comments, not the document's`, comments.seen.reads, 60, "comments read");
  }

  // ------------------------------------------------ what the counts cannot see
  {
    const oneScan = quickest(() => scanFromScratch(text));
    const screens = places.map((first) => ({ state, visibleRanges: screen(first, true) }));
    const fifty = quickest(() => {
      for (let i = 0; i < 50; i += 1) {
        highlightDecorations(screens[i % screens.length]);
        isolateDecorations(screens[i % screens.length]);
      }
    });
    withinScans("fifty screens, coloured and isolated, cost less than one scan of the sefer", fifty, oneScan, 1);
  }

  // ------------------------------------------------ and the drawings are the drawings
  {
    const everyIsolate = isolatesTheLongWay(held);
    let wrong = null;
    for (const first of places) {
      for (const pieces of [false, true]) {
        const visible = screen(first, pieces);
        const view = { state, visibleRanges: visible };
        const colours = firstDifference(drawn(highlightDecorations(view), colour), coloursTheLongWay(held, visible));
        const isolates = firstDifference(
          drawn(isolateDecorations(view), direction),
          everyIsolate.filter((s) => visible.some((v) => touches(s, v.from, v.to))).map((s) => [s.from, s.to, s.dir ?? "auto"]),
        );
        if (!wrong && (colours || isolates)) wrong = { first, pieces, colours, isolates };
      }
    }
    check("a screen's colours and isolates are the whole document's, cut to the screen", wrong, null);
    check("an editor with nothing on screen draws nothing", [highlightDecorations({ state, visibleRanges: [] }).size, isolateDecorations({ state, visibleRanges: [] }).size], [0, 0]);
  }

  // ------------------------------------------------ over documents nobody wrote
  {
    const next = stream(126);
    let wrong = null;
    let asked = 0;
    const met = { above: 0, nested: 0, dropped: 0 };
    for (let d = 0; d < 300; d += 1) {
      const body = soup(next, 8 + Math.floor(next() * 40));
      const s = scan(body);
      const everyIsolate = isolatesTheLongWay(s);
      if (everyIsolate.length < s.nodes.length + s.comments.length) met.dropped += 1;
      const st = EditorState.create({ doc: body });
      for (let k = 0; k < 30; k += 1) {
        const a = Math.floor(next() * (body.length + 1));
        const b = a + Math.floor(next() * (body.length + 1 - a));
        asked += 1;
        const calls = s.nodes.filter((n) => touches(n, a, b));
        if (calls.some((n) => n.from < a)) met.above += 1;
        if (calls.some((n) => n.from < a && n.parent && n.parent.to >= a)) met.nested += 1;
        const found = {
          calls: firstDifference(nodesAcross(s, a, b).map((n) => n.from), calls.map((n) => n.from)),
          comments: firstDifference(rangesAcross(s.comments, a, b).map((c) => c.from), s.comments.filter((c) => touches(c, a, b)).map((c) => c.from)),
          isolates: firstDifference(isolateSpansAcross(s, a, b), everyIsolate.filter((x) => touches(x, a, b))),
          colours: firstDifference(drawn(highlightDecorations({ state: st, visibleRanges: [{ from: a, to: b }] }), colour), coloursTheLongWay(s, [{ from: a, to: b }])),
        };
        if (!wrong && Object.values(found).some(Boolean)) wrong = { body, a, b, ...found };
      }
    }
    check(
      "the soup held calls begun above the stretch, nested ones, and heads dropped for sitting inside another",
      { above: met.above > 300, nested: met.nested > 100, dropped: met.dropped > 30 },
      { above: true, nested: true, dropped: true },
    );
    ok("thousands of stretches were asked about", asked > 5000);
    check("and each one's calls, comments, isolates and colours are the walk's", wrong, null);
  }
}
