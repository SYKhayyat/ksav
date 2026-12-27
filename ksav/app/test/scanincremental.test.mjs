// The stateful scan's client half (#238, #443): an edit's changed window,
// spliced onto the previous scan, is the scan of the edited text from nothing
// — and the mirror that feeds it, and the carry across a prose keystroke, keep
// every synchronous reader on the engine's answer.
//
// The window answers here are the version-1 facts of the window text
// (`tools/scanwire.mjs::serviceOf` over a fresh scan), exactly as the engine's
// `scandoc.rs` produces them over the same stretch; the splice under test is
// `spans.ts::applyScanEdit`/`carryScan`. That the engine's own splice equals a
// fresh scan is `engine/tests/scan_incremental.rs`'s property.

import { check, ok } from "./harness.mjs";
import { EditorState } from "@codemirror/state";
import * as spans from "../.tmp-test/spans.mjs";
import { mirrorScan } from "../.tmp-test/scanmirror.mjs";
import { serviceOf } from "../tools/scanwire.mjs";
import { sefer, table, list } from "../tools/seferfixture.mjs";

/** The engine wire facts of a text, from a fresh scan of it. */
const wireOf = (text) => serviceOf(spans.scanFromScratch(text));

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s >>> 8;
  };
}

const PIECES = [
  "א", "word", " ", "\n", "\n\n", "\t",
  "#הדגשה[", "#הערה[", "#כותרת1[", "#כותרת(רמה: 2)[", "#סימן(\"א\", [דין])",
  "#רשימה(", "פריט[", "#טבלה(עמודות: (2fr, 1fr),", "תא[", "מיזוג(2)[",
  "#let x = 1", "#set text(size: 9pt)", "#let ר = [רבי]\n",
  "[", "]", "(", ")", "{", "}", "\"", "`", "```", "//", "/*", "*/", "\\", "#", ":",
  "#הדגשה[x]", "#הערה[עיין שם]", "רש\"י", "\n#כותרת2[סימן]\n",
];

/** A scan as plain data: every field, the tree as indices. */
function plain(scan) {
  const at = new Map(scan.nodes.map((n, i) => [n, i]));
  const idx = (n) => (n ? at.get(n) ?? `foreign:${n.from}` : null);
  const nodes = scan.nodes.map((n) => {
    const o = {};
    for (const k of Object.keys(n).sort()) {
      if (k === "parent") o.parent = idx(n.parent);
      else if (k === "children") o.children = n.children.map(idx);
      else if (k === "cells") o.cells = n.cells.map(idx);
      else o[k] = n[k];
    }
    return o;
  });
  return {
    text: scan.text,
    nodes,
    roots: scan.roots.map(idx),
    comments: scan.comments,
    recoveryComments: scan.recoveryComments,
    delims: scan.delims,
    raws: scan.raws,
    strings: scan.strings,
    contentGroups: scan.contentGroups,
    byStart: [...scan.byStart].map(([k, n]) => [k, idx(n)]),
    closes: [...scan.closes],
    frames: scan.frames,
  };
}

/** The first field where two plain scans part, or null. */
function firstDifference(a, b) {
  for (const k of Object.keys(a)) {
    const x = JSON.stringify(a[k]);
    const y = JSON.stringify(b[k]);
    if (x === y) continue;
    let i = 0;
    while (i < x.length && x[i] === y[i]) i++;
    return `${k} @${i}: …${x.slice(Math.max(0, i - 60), i + 60)}… vs …${y.slice(Math.max(0, i - 60), i + 60)}…`;
  }
  return null;
}

/**
 * What `scandoc.rs` answers for one edit: the window rescanned when the old
 * facts do not cross its line boundaries and the window's own facts do not run
 * off its edge, and the whole scan when either check fails.
 */
function engineAnswer(oldText, from, to, insert) {
  const oldWire = wireOf(oldText);
  const head = from === 0 ? 0 : oldText.lastIndexOf("\n", from - 1) + 1;
  const nl = oldText.indexOf("\n", to);
  const tail = nl < 0 ? oldText.length : nl + 1;
  const shift = insert.length - (to - from);
  const crosses = (a, b) => a < tail && b > head && !(a >= head && b <= tail);
  const safe =
    !oldWire.frames.some((f) => crosses(f.open, f.close + 1)) &&
    !oldWire.comments.some((r) => crosses(r.from, r.to)) &&
    !oldWire.strictComments.some((r) => crosses(r.from, r.to)) &&
    !oldWire.raws.some((r) => crosses(r.from, r.to)) &&
    !oldWire.strings.some((r) => crosses(r.from, r.to)) &&
    !oldWire.contentGroups.some((r) => crosses(r.from, r.to)) &&
    !oldWire.closes.some(([a, b]) => crosses(a, b + 1)) &&
    !oldWire.heads.some((h) => crosses(h.from, h.nameTo));
  const newText = oldText.slice(0, from) + insert + oldText.slice(to);
  if (!safe) return { whole: wireOf(newText) };
  const winText = oldText.slice(head, from) + insert + oldText.slice(to, tail);
  const win = wireOf(winText);
  const reachesEnd = head + winText.length === newText.length;
  const openEnded =
    win.comments.some((c) => c.unterminated) ||
    win.raws.some((r) => r.unterminated) ||
    win.strings.some((s) => s.to >= win.text_length) ||
    win.frames.some((f) => f.close >= win.text_length);
  if (!reachesEnd && openEnded) return { whole: wireOf(newText) };
  return {
    changed: true,
    version: 1,
    text_length: newText.length,
    head,
    tail,
    shift,
    window: win,
    newText,
  };
}

function edit(text, next) {
  const at = next() % (text.length + 1);
  const kind = next() % 3;
  const cut = kind === 1 ? 0 : Math.min(text.length - at, next() % 8);
  const ins = kind === 2 ? "" : Array.from({ length: 1 + (next() % 3) }, () => PIECES[next() % PIECES.length]).join("");
  return { from: at, to: at + cut, insert: ins };
}

/** Run `steps` chained random edits from `start`; return how many differed. */
function chain(name, start, seed, steps) {
  const next = rng(seed);
  spans.clearScanCache();
  let text = start;
  let held = spans.installScan(text, wireOf(text));
  let bad = 0;
  for (let step = 0; step < steps; step++) {
    const { from, to, insert } = edit(text, next);
    const answer = engineAnswer(text, from, to, insert);
    const newText = text.slice(0, from) + insert + text.slice(to);
    const got = answer.whole
      ? spans.installScan(newText, answer.whole)
      : spans.applyScanEdit(held, answer, newText);
    if (!got) {
      ok(`${name}, seed ${seed}, edit ${step}: the splice was refused`, false, `${from}..${to} ${JSON.stringify(insert)}`);
      bad++;
      break;
    }
    const want = spans.scanFromScratch(newText);
    const diff = firstDifference(plain(got), plain(want));
    if (diff && bad++ < 3) ok(`${name}, seed ${seed}, edit ${step}: the spliced scan is the fresh one`, false, diff);
    held = got;
    text = newText;
  }
  return bad;
}

/** A fake engine whose whole answers come from `wireOf` and whose window
 *  answers come from `engineAnswer`. */
function fakeEngine({ failOn = () => false, wrongLength = () => false } = {}) {
  const docs = new Map();
  const calls = [];
  return {
    docs,
    calls,
    async scanDoc(req) {
      calls.push(req);
      if (failOn(req, calls.length)) throw new Error("the wire broke");
      if (req.close) {
        docs.delete(req.doc);
        return { closed: true };
      }
      let text = req.text ?? docs.get(req.doc);
      if (text === undefined) throw new Error(`no document ${req.doc}`);
      if (req.edit) {
        const { from, to, insert } = req.edit;
        const answer = engineAnswer(text, from, to, insert);
        text = text.slice(0, from) + insert + text.slice(to);
        docs.set(req.doc, text);
        if (answer.whole) return { ...answer.whole, changed: false };
        if (wrongLength(req)) return { ...answer, text_length: answer.text_length + 1 };
        return answer;
      }
      docs.set(req.doc, text);
      const whole = wireOf(text);
      return wrongLength(req) ? { ...whole, text_length: whole.text_length + 1 } : whole;
    },
  };
}

function step(state, ...specs) {
  const transactions = [];
  for (const spec of specs) {
    const tr = state.update(spec);
    transactions.push(tr);
    state = tr.state;
  }
  return {
    state,
    update: {
      docChanged: transactions.some((t) => t.docChanged),
      transactions,
      state,
    },
  };
}

export async function run() {
  const docs = {
    sefer: sefer(30),
    tables: Array.from({ length: 120 }, (_, i) => `#כותרת1[${i}]\n\n${table(6)}\n${list(4)}`).join("\n"),
    configured: Array.from({ length: 300 }, (_, i) => `#let a${i} = [רבי]\n#set par(leading: 1em)\nשורה ${i} עם #הדגשה[x] ו\`קוד #הערה[לא]\` כאן // הערה\n/* חסום\nעוד */\n`).join(""),
  };
  for (const [name, doc] of Object.entries(docs)) {
    ok(`${name} is big enough to be edited`, doc.length >= 16_384, doc.length);
    let bad = 0;
    for (let seed = 1; seed <= 6; seed++) bad += chain(name, doc, seed * 7919, 40);
    check(`${name}: 240 chained edits, every spliced scan the fresh one`, bad, 0);
  }

  // ---- the carry across a prose keystroke ---------------------------------
  {
    spans.clearScanCache();
    const doc = sefer(60);
    // Inside a word of top-level prose, well away from the `#` calls and note
    // bodies that share every line of the fixture.
    const mid = doc.indexOf("דברי הפוסקים", doc.length >> 1) + 3;
    const was = spans.installScan(doc, wireOf(doc));
    const edited = doc.slice(0, mid) + "א" + doc.slice(mid);
    const carried = spans.carryScan(doc, [{ from: mid, to: mid, insert: "א" }], edited);
    ok("a letter typed in top-level prose carries the scan", carried);
    const now = spans.cachedScan(edited);
    ok("and the carried scan is installed for the new text", !!now);
    check("and it is the fresh scan", firstDifference(plain(now), plain(spans.scanFromScratch(edited))), null);
    ok("the prefix nodes are the same objects", now.nodes[0] === was.nodes[0]);
    ok(
      "the tail nodes moved, not shared",
      now.nodes[now.nodes.length - 1] !== was.nodes[was.nodes.length - 1] &&
        now.nodes[now.nodes.length - 1].from === was.nodes[was.nodes.length - 1].from + 1,
    );
    const before = spans.scanMissCount();
    spans.scan(edited);
    check("the carried text does not take a whole-document scan", spans.scanMissCount() - before, 0);

    const markup = doc.slice(0, mid) + "#" + doc.slice(mid);
    check("a markup character is not carried", spans.carryScan(doc, [{ from: mid, to: mid, insert: "#" }], markup), false);
    const bodyDoc = "פתיחה\n#הדגשה[תוכן כאן]\n" + "מילים ".repeat(2000) + "\nסוף";
    spans.installScan(bodyDoc, wireOf(bodyDoc));
    const inside = bodyDoc.indexOf("תוכן") + 1;
    const bodyNext = bodyDoc.slice(0, inside) + "א" + bodyDoc.slice(inside);
    check(
      "nor is an edit inside a note body",
      spans.carryScan(bodyDoc, [{ from: inside, to: inside, insert: "א" }], bodyNext),
      false,
    );
  }

  // ---- the local window rescan ----------------------------------------------
  // Without an engine answer installed, a keystroke in a large document is
  // rescanned from the previous scan's window, not from nothing: no whole-
  // document lex, and one window lex. These are call counts, not wall clock.
  {
    spans.clearScanCache();
    const doc = sefer(120);
    ok("the local fixture is large enough to rescan incrementally", doc.length >= 32_768, doc.length);
    spans.scanFromScratch(doc);
    spans.scan(doc);
    const mid = doc.indexOf("דברי הפוסקים", doc.length >> 1) + 3;
    const edited = doc.slice(0, mid) + "א" + doc.slice(mid);
    spans.resetScanInstrumentation();
    const got = spans.scan(edited);
    check("a prose keystroke takes no whole-document scan", spans.scanMissCount(), 0);
    check("and lexes only the window", spans.lexPassCount(), 1);
    check(
      "the windowed scan is the fresh scan",
      firstDifference(plain(got), plain(spans.scanFromScratch(edited))),
      null,
    );
  }

  // ---- the mirror ---------------------------------------------------------
  {
    const engine = fakeEngine();
    let state = EditorState.create({ doc: "שלום עולם\n#הדגשה[טקסט]" });
    const m = mirrorScan(engine, state.doc, "scan-key");
    await m.settled();
    check("opening sends the whole text", engine.calls[0], { doc: "scan-key", text: "שלום עולם\n#הדגשה[טקסט]" });
    ok("and its answer is the scan of that text", !!spans.cachedScan("שלום עולם\n#הדגשה[טקסט]"));
    check(
      "matching the fresh scan",
      firstDifference(plain(spans.cachedScan("שלום עולם\n#הדגשה[טקסט]")), plain(spans.scanFromScratch("שלום עולם\n#הדגשה[טקסט]"))),
      null,
    );

    const typed = "שלום אב עולם\n#הדגשה[טקסט]";
    ({ state } = (() => {
      const r = step(state, { changes: { from: 4, insert: " אב" } });
      m.update(r.update);
      return r;
    })());
    const carriedNow = spans.cachedScan(typed);
    ok("a prose keystroke is carried while the answer is out", spans.isCarriedScan(carriedNow));
    const lazyDelims = Object.getOwnPropertyDescriptor(carriedNow, "delims")?.get;
    ok("and its delimiter and close lists are left unbuilt until read", !!lazyDelims && !!Object.getOwnPropertyDescriptor(carriedNow, "closes")?.get);
    await m.settled();
    ok("the engine's prose answer adds nothing to the carried scan", spans.cachedScan(typed) === carriedNow);
    ok("and reading them still gives the whole delimiter list", carriedNow.delims.length > 0 && carriedNow.closes.size > 0);
    check("a change reaches the engine as one edit", engine.calls[1], {
      doc: "scan-key",
      edit: { from: 4, to: 4, insert: " אב" },
    });
    const after = spans.cachedScan(typed);
    ok("and the answer becomes the scan of the new text", !!after);
    check("which is the fresh scan", firstDifference(plain(after), plain(spans.scanFromScratch(typed))), null);

    // Two changes in one transaction arrive back to front.
    const t2 = "קודם " + typed;
    ({ state } = (() => {
      const r = step(state, { changes: { from: 0, insert: "קודם " } });
      m.update(r.update);
      return r;
    })());
    await m.settled();
    ok("a second change lands too", !!spans.cachedScan(t2));
    check("and is the fresh scan as well", firstDifference(plain(spans.cachedScan(t2)), plain(spans.scanFromScratch(t2))), null);

    m.close();
    await m.settled();
    ok("closing tells the engine", engine.calls.some((c) => c.doc === "scan-key" && c.close === true));
  }

  // A failed request, or an answer whose length disagrees, makes the mirror
  // open the whole text again on the next change rather than keep splicing a
  // document the engine no longer agrees about.
  {
    const engine = fakeEngine({ failOn: (_req, n) => n === 2 });
    let state = EditorState.create({ doc: "אחד שניים" });
    const m = mirrorScan(engine, state.doc, "lost-key");
    await m.settled();
    ({ state } = (() => {
      const r = step(state, { changes: { from: 0, insert: "א" } });
      m.update(r.update);
      return r;
    })());
    await m.settled();
    ({ state } = (() => {
      const r = step(state, { changes: { from: 0, insert: "ב" } });
      m.update(r.update);
      return r;
    })());
    await m.settled();
    ok("a failed edit makes the next change reopen the whole text", engine.calls.some((c) => c.text === state.doc.toString()));
    check(
      "and the reopened answer is the scan of what is on screen",
      firstDifference(plain(spans.cachedScan(state.doc.toString())), plain(spans.scanFromScratch(state.doc.toString()))),
      null,
    );
    m.close();
    await m.settled();
  }
  {
    // Two mirrors must not share a document name.
    const engine = fakeEngine();
    const state = EditorState.create({ doc: "בדיקת מפתח ייחודי" });
    const m = mirrorScan(engine, state.doc);
    await m.settled();
    ok("the default scan document key is not the old per-page scan:1", engine.calls[0].doc !== "scan:1");
    ok("and it keeps the scan:…:N suffix", /^scan:[^:]+:\d+$/.test(engine.calls[0].doc));
    m.close();
  }
}
