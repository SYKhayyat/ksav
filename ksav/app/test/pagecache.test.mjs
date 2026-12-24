// The two halves of not redrawing a document that did not change.
//
// Measured in a browser on a 48-page sefer, before any of this existed: every
// pause in typing sent 9.7 MB, of which 40 KB was new, and spent 1227 ms writing
// all of it into the DOM — longer than the compile that produced it. Forty-seven
// of the forty-eight pages were byte-identical to what was already on screen.
//
// Two mechanisms close that, and both can be wrong in the same expensive way: by
// showing the reader a page that is no longer what their document says. So the
// assertions here are mostly about *staleness*, not about speed. A cache that is
// merely slow is a disappointment; a cache that is wrong is a bug the writer
// discovers when they print.

import { check, ok, notOk } from "./harness.mjs";
import {
  drawPages,
  drawCurrentInto,
  carryPages,
  pagePlace,
  putPagePlace,
  pageAspect,
  previewStyle,
  previewGeometry,
  takeKeptPlace,
  KEEP_PAGES,
} from "../.tmp-test/preview.mjs";
import { readFileSync } from "node:fs";
import * as panes from "../.tmp-test/panes.mjs";
import * as panestate from "../.tmp-test/panestate.mjs";
import { wirePaneScroll } from "../.tmp-test/panescroll.mjs";
import { CompileCache } from "../.tmp-test/compilecache.mjs";

/** A `#preview`-shaped host from the harness's minimal DOM. */
function host() {
  const h = new globalThis.FakeElement("div");
  h.id = "preview";
  return h;
}

/** What each page node currently shows, in order. Empty string = an empty box. */
const shown = (h) => h.children.map((c) => c.innerHTML);

/** The observer created for the most recent host. */
const watcher = () => globalThis.IntersectionObserver.live[globalThis.IntersectionObserver.live.length - 1];

/** Report every page as on screen — the small-document case. */
const allVisible = (h) => watcher().report(() => true);

/** Report only pages `from..to` as on screen. */
const onlyVisible = (h, from, to) =>
  watcher().report((n) => {
    const i = Number(n.dataset.page);
    return i >= from && i <= to;
  });

export async function run() {
  // ------------------------------------------------------------ drawing pages

  {
    const h = host();
    drawPages(h, ["A", "B", "C"], ["a", "b", "c"]);
    check("a page box exists for every page", h.children.length, 3);
    check("they are pages", h.children.map((c) => c.className), ["page", "page", "page"]);
    // Nothing is drawn until something says it is on screen. This is the whole
    // saving: 48 pages of SVG in one scroller cost 1.3-2.7 s of layout and paint
    // per compile, and the reader can see two of them.
    check("nothing is drawn before the reader can see it", shown(h), ["", "", ""]);
    allVisible(h);
    check("what is on screen is drawn", shown(h), ["A", "B", "C"]);
  }

  {
    // The whole point: the same document again must cost nothing.
    const h = host();
    drawPages(h, ["A", "B", "C"], ["a", "b", "c"]);
    allVisible(h);
    const before = h.children.map((c) => c.writes);
    drawPages(h, ["A", "B", "C"], ["a", "b", "c"]);
    check("an unchanged document rewrites no page", h.children.map((c) => c.writes), before);
    check("and still shows the document", shown(h), ["A", "B", "C"]);
  }

  {
    // One page changed — the case that happens on every keystroke.
    const h = host();
    drawPages(h, ["A", "B", "C"], ["a", "b", "c"]);
    allVisible(h);
    const before = h.children.map((c) => c.writes);
    drawPages(h, ["A", "B!", "C"], ["a", "b2", "c"]);
    check("the changed page is redrawn", shown(h), ["A", "B!", "C"]);
    check("only the changed page is redrawn", h.children[1].writes, before[1] + 1);
    check("the page before it is untouched", h.children[0].writes, before[0]);
    check("the page after it is untouched", h.children[2].writes, before[2]);
  }

  {
    // Scrolling away used to empty a page, and scrolling back filled it again.
    // It does not any more, and that is the fix for the worst defect this
    // application had: writing one page into the DOM is 335 ms of layout, so
    // emptying eagerly meant paying it again in each direction every time the
    // reader crossed a page boundary. Keeping a page is now free — `.page` is
    // `content-visibility: auto`, so the browser skips a held page that is off
    // screen — and pages are given up only when there are too many of them.
    //
    // What must still be true is the thing the cache is *for*: a page nobody is
    // near is not redrawn because a compile happened, and a reader who comes
    // back gets what the document says now rather than what it said when they
    // left.
    const h = host();
    drawPages(h, ["A", "B", "C"], ["a", "b", "c"]);
    allVisible(h);
    onlyVisible(h, 0, 0);
    check("a page the reader left keeps its drawing", shown(h), ["A", "B", "C"]);
    // The document changes while pages 2 and 3 are out of sight.
    const before = h.children.map((c) => c.writes);
    drawPages(h, ["A", "B!", "C"], ["a", "b2", "c"]);
    check("an off-screen page is not redrawn just because it changed", h.children[1].writes, before[1]);
    check("so it is still holding what it held", shown(h)[1], "B");
    onlyVisible(h, 0, 2);
    check("and it comes back current, not stale", shown(h), ["A", "B!", "C"]);
    ok("coming back cost exactly one write", h.children[1].writes === before[1] + 1);
  }

  {
    // The cap. Pages are kept because keeping is free, but "free" is not
    // "unbounded": a 300-page sefer scrolled end to end would otherwise hold
    // every page it ever drew. Past `KEEP_PAGES` the furthest from the reader
    // are let go, which is the only reason a page is ever emptied now.
    const n = KEEP_PAGES + 6;
    const pages = Array.from({ length: n }, (_, i) => `p${i}`);
    const hashes = Array.from({ length: n }, (_, i) => `h${i}`);
    const h = host();
    drawPages(h, pages, hashes);
    allVisible(h);
    const held = shown(h).filter((s) => s !== "").length;
    check("a pane never holds more pages than the cap", held, KEEP_PAGES);
    // And what it let go of is the far end, not the near one. With no layout to
    // measure — these nodes have never been on a screen — distance is page
    // order, so the pages it keeps are the first ones.
    check("the pages it kept are the ones nearest the reader", shown(h)[0], "p0");
    check("and the ones it let go are the furthest", shown(h)[n - 1], "");
  }

  {
    // Every box is sized from its own page, so filling one in moves nothing.
    const h = host();
    const a4 = '<svg class="typst-doc" viewBox="0 0 595.28 841.89" width="595.28pt">x</svg>';
    const wide = '<svg class="typst-doc" viewBox="0 0 841.89 595.28" width="841.89pt">y</svg>';
    drawPages(h, [a4, wide], ["a", "b"]);
    ok("a portrait page reserves a portrait box", Number(h.children[0].style.aspectRatio) < 1);
    ok("a landscape page reserves a landscape box", Number(h.children[1].style.aspectRatio) > 1);
    check("A4 is read from the page itself", +pageAspect(a4).toFixed(3), +(595.28 / 841.89).toFixed(3));
    check("an unreadable page falls back to A4", +pageAspect("<svg>?</svg>").toFixed(3), +(210 / 297).toFixed(3));
  }

  {
    // A document that grew. The new page must appear and the old ones must not
    // be rewritten on its account.
    const h = host();
    drawPages(h, ["A", "B"], ["a", "b"]);
    allVisible(h);
    const before = h.children.map((c) => c.writes);
    drawPages(h, ["A", "B", "C"], ["a", "b", "c"]);
    allVisible(h);
    check("a new page is appended", shown(h), ["A", "B", "C"]);
    check("the pages that were there are untouched", h.children.slice(0, 2).map((c) => c.writes), before);
  }

  {
    // A document that shrank. The extra node has to go, or the reader is left
    // looking at a page their document no longer has.
    const h = host();
    drawPages(h, ["A", "B", "C"], ["a", "b", "c"]);
    allVisible(h);
    drawPages(h, ["A", "B"], ["a", "b"]);
    check("a page the document lost is removed", shown(h), ["A", "B"]);
    check("and nothing is left behind it", h.children.length, 2);
    check("and it is no longer watched", watcher().watching.size, 2);
  }

  {
    // Pages that moved: same names, different order. Matching by *position* is
    // not enough: the page identity follows its name, so its box can move with
    // it without repainting or losing the reader's place.
    const h = host();
    drawPages(h, ["A", "B"], ["a", "b"]);
    allVisible(h);
    h.scrollTop = 180;
    const before = [...h.children];
    drawPages(h, ["B", "A"], ["b", "a"]);
    check("reordered pages are redrawn in their new order", shown(h), ["B", "A"]);
    ok("the page that moved keeps its node", h.children[0] === before[1] && h.children[1] === before[0]);
    check("moving pages keeps the reader's scroll", h.scrollTop, 180);
  }

  {
    // Hash matches are reserved before positional fallback. Otherwise the new
    // middle page consumes B's old slot and the unchanged B/C pages to its
    // right are needlessly replaced.
    const h = host();
    drawPages(h, ["A", "B", "C"], ["a", "b", "c"]);
    allVisible(h);
    const before = [...h.children];
    drawPages(h, ["A", "X", "B", "C"], ["a", "x", "b", "c"]);
    allVisible(h);
    check("a middle insertion appears in order", shown(h), ["A", "X", "B", "C"]);
    ok("the page after an insertion keeps its node", h.children[2] === before[1]);
    ok("the last page after an insertion keeps its node", h.children[3] === before[2]);
    const afterInsert = [...h.children];
    drawPages(h, ["A", "B", "C"], ["a", "b", "c"]);
    allVisible(h);
    check("a middle removal restores order", shown(h), ["A", "B", "C"]);
    ok("removal keeps the first unchanged page node", h.children[0] === afterInsert[0]);
    ok("removal keeps the following unchanged page nodes", h.children[1] === afterInsert[2] && h.children[2] === afterInsert[3]);
  }

  // ------------------------------------- two previews, and an edit above both
  //
  // Two previews of one document are two readers. Here one is on the fourth
  // page in a narrow pane and the other on the sixth in a wide one, so a page is
  // 400 pixels in the first and 1000 in the second — and then the document is
  // edited above both of them.
  //
  // What each must keep is its own: the page it was on, and how far into it.
  // What they must agree on is the document: one compile, so the same pages in
  // the same order under the same numbers. The naive spellings each get one of
  // those by giving up the other — leave every offset alone and both readers
  // slide back a page when one is added above; copy one pane's correction into
  // the other and the second lands 600 pixels from where it was reading.
  {
    const preview = (pageHeight) => Object.assign(host(), { pageHeight, clientHeight: 600 });
    const seeAll = (h) => globalThis.IntersectionObserver.live.findLast((o) => o.options.root === h).report(() => true);
    /** Draw one compile into both, the way `drawPagesEverywhere` does. */
    const compile = (names) => {
      drawPages(a, names.map((n) => n.toUpperCase()), names);
      drawCurrentInto(b);
      seeAll(a);
      seeAll(b);
    };
    /** The page a preview is on, and how far into it: its place. */
    const placeIn = (h) => {
      const i = Math.floor(h.scrollTop / h.pageHeight);
      return { node: h.children[i], says: h.children[i].innerHTML, number: h.children[i].dataset.page, into: h.scrollTop - i * h.pageHeight };
    };
    const a = preview(400);
    const b = preview(1000);
    const before8 = ["p0", "p1", "p2", "p3", "p4", "p5", "p6", "p7"];
    compile(before8);
    a.scrollTop = 3 * 400 + 50;
    b.scrollTop = 5 * 1000 + 120;
    const [wasA, wasB] = [placeIn(a), placeIn(b)];
    check("the first preview starts on the fourth page", [wasA.says, wasA.into], ["P3", 50]);
    check("…and the second on the sixth", [wasB.says, wasB.into], ["P5", 120]);

    // 1. A word typed on the second page. What that page says changes; where the
    // pages stand does not. Nobody moves — and nobody is measured, because this
    // is the draw that follows every pause in typing.
    const measured = globalThis.FakeElement.measured;
    compile(["p0", "p1-edited", "p2", "p3", "p4", "p5", "p6", "p7"]);
    check("an edit that moves no page leaves the first preview's offset alone", a.scrollTop, 1250);
    check("…and the second's", b.scrollTop, 5120);
    check("…and costs no layout read in either", globalThis.FakeElement.measured - measured, 0);
    check("…while both show the edited page", [a.children[1].innerHTML, b.children[1].innerHTML], ["P1-EDITED", "P1-EDITED"]);

    // 2. The edit runs onto a new page: one more page, above both readers.
    compile(["p0", "p1-edited", "p1-more", "p2", "p3", "p4", "p5", "p6", "p7"]);
    const [nowA, nowB] = [placeIn(a), placeIn(b)];
    ok("a page added above: the first preview is still on the page it was on", nowA.node === wasA.node, `${nowA.says} at ${a.scrollTop}`);
    check("…the same distance into it", nowA.into, 50);
    ok("…and so is the second, on its own page", nowB.node === wasB.node, `${nowB.says} at ${b.scrollTop}`);
    check("…its own distance into it", nowB.into, 120);
    // Each moved by one page *of its own*. This is the pair of numbers a shared
    // correction cannot produce.
    check("each moved by a page of its own height, not the other's", [a.scrollTop - 1250, b.scrollTop - 5120], [400, 1000]);
    // Where they must agree: the same document, numbered the same way. The page
    // each reader is on has the same new number in both panes' terms.
    check("both hold the same pages in the same order", a.children.map((c) => c.innerHTML), b.children.map((c) => c.innerHTML));
    check("…numbered alike", a.children.map((c) => c.dataset.page), b.children.map((c) => c.dataset.page));
    check("…so the pages they are on are now the fifth and the seventh", [nowA.number, nowB.number], ["4", "6"]);
    check("…and the added page is where the document has it, in both", [a.children[2].innerHTML, b.children[2].innerHTML], ["P1-MORE", "P1-MORE"]);

    // The move is the pane's own, and it says so once — which is how the scroll
    // listener tells it from a hand. `panescroll` reads this; see below.
    check("the first preview reports the offset it was moved to", takeKeptPlace(a), 1650);
    check("…once", takeKeptPlace(a), undefined);
    check("…and the second reports its own", takeKeptPlace(b), 6120);

    // 3. The page is taken away again, and both come back to where they began.
    compile(["p0", "p1-edited", "p2", "p3", "p4", "p5", "p6", "p7"]);
    check("a page removed above brings each back by a page of its own", [a.scrollTop, b.scrollTop], [1250, 5120]);
    ok("…still on their own pages", placeIn(a).node === wasA.node && placeIn(b).node === wasB.node);
    takeKeptPlace(a);
    takeKeptPlace(b);

    // 4. Everything reflows: no page is byte-for-byte what it was, and one more
    // has been added at the end. Nothing identifies a page across that, so the
    // honest place is the page *number* — each reader stays on the page they
    // were counting, at the offset they had.
    compile(["q0", "q1", "q2", "q3", "q4", "q5", "q6", "q7", "q8"]);
    check("a reflow of every page keeps each preview at its own offset", [a.scrollTop, b.scrollTop], [1250, 5120]);
    check("…on the same page number as before", [placeIn(a).number, placeIn(b).number], ["3", "5"]);
    check("…and the two still agree on what that document is", a.children.map((c) => c.innerHTML), b.children.map((c) => c.innerHTML));

    // 5. The start of the document is a place too. A reader at the very top who
    // is given a new first page is shown it, not held on the old one.
    a.scrollTop = 0;
    compile(["q-new", "q0", "q1", "q2", "q3", "q4", "q5", "q6", "q7", "q8"]);
    check("a preview at the very top stays at the top", a.scrollTop, 0);
    check("…while the other, further down, keeps its page", [b.scrollTop, placeIn(b).says], [6120, "Q5"]);
    takeKeptPlace(b);
  }

  // The same move, as the scroll listener hears it. A preview linked to a source
  // is moved by a page to keep its reader's place; the browser reports that as a
  // scroll event, and a scroll event nobody explains is a person — the preview
  // would take the lead and the source would be scrolled to match, by an edit
  // made somewhere else entirely.
  {
    const source = panes.leaf("source");
    const pane = panes.leaf("preview", null, { link: { leader: source.id, mode: "scroll" } });
    const tree = panes.splitOf("row", pane, source);
    const h = Object.assign(host(), { pageHeight: 400, clientHeight: 600 });
    let heard = null;
    h.addEventListener = (_name, fn) => {
      heard = fn;
    };
    const was = { tree: panestate.paneTree, frame: globalThis.requestAnimationFrame };
    // Counted and kept, so the frame can be run at the end: `panescroll` books
    // one frame at a time, and a frame that never ran would hold every later
    // booking in this process behind it.
    const frames = [];
    globalThis.requestAnimationFrame = (fn) => frames.push(fn);
    try {
      panestate.setPaneTree(tree);
      wirePaneScroll(pane, h);
      drawPages(h, ["A", "B", "C", "D"], ["a", "b", "c", "d"]);
      h.scrollTop = 2 * 400 + 30;
      pane.scrollTop = h.scrollTop;
      drawPages(h, ["A", "X", "B", "C", "D"], ["a", "x", "b", "c", "d"]);
      check("the linked preview kept its place", h.scrollTop, 1230);
      heard();
      check("its own move books no follow in the source", frames.length, 0);
      check("…and the pane records where it now is", pane.scrollTop, 1230);
      // The control: the listener is live, and a hand on the follower records
      // where the preview is — but it does not drag the source it points at,
      // because following is one-way (#460).
      h.scrollTop = 1500;
      heard();
      check("a hand on the preview is heard", pane.scrollTop, 1500);
      check("…and does not book a follow back into the box it follows", frames.length, 0);
    } finally {
      for (const frame of frames) frame();
      panestate.setPaneTree(was.tree);
      if (was.frame === undefined) delete globalThis.requestAnimationFrame;
      else globalThis.requestAnimationFrame = was.frame;
    }
  }

  // ------------------------------------- a preview opened after the edit
  //
  // The other order. One preview is open, parked on a page; the document is
  // edited; *then* a second preview is opened beside it. Opening a pane rebuilds
  // the window, so every pane — the one that was already there included — gets
  // a new host.
  //
  // The late one must land in step: the document as it is now, not as it was
  // when the first was opened, under the same page numbers. And it must cost
  // what one new pane costs. The first preview had its pages drawn already, and
  // a rebuild that hands it an empty host draws every one of them again for a
  // document that has not changed — in the application, nine pages parsed and
  // laid out to open a pane beside them.
  {
    const preview = (pageHeight) => Object.assign(host(), { pageHeight, clientHeight: 600, scrollTop: 0 });
    const watching = (h) => globalThis.IntersectionObserver.live.findLast((o) => o.options.root === h);
    const see = (h, upTo) => watching(h).report((n) => Number(n.dataset.page) < upTo);
    const upper = (names) => names.map((n) => n.toUpperCase());

    const first = preview(400);
    drawPages(first, upper(["p0", "p1", "p2", "p3", "p4", "p5"]), ["p0", "p1", "p2", "p3", "p4", "p5"]);
    see(first, 6);
    first.scrollTop = 3 * 400 + 100;
    // The edit, before the second preview exists: the second page changes and
    // runs onto a new one.
    const edited = ["p0", "p1-edited", "p1-more", "p2", "p3", "p4", "p5"];
    drawPages(first, upper(edited), edited);
    see(first, 7);
    takeKeptPlace(first);
    const boxes = [...first.children];
    const writes = boxes.map((c) => c.writes);
    const on = pagePlace(first);
    check("the first preview is a quarter of the way down the fifth page", on, { page: 4, into: 0.25 });

    // The rebuild. Half the width for each, so a page is 250 pixels and not 400.
    const kept = preview(250);
    const late = preview(250);
    check("the first preview's pages are handed to its new host", carryPages(first, kept), true);
    drawCurrentInto(kept);
    drawCurrentInto(late);

    // Without a full redraw.
    ok("the first preview holds the very boxes it had", kept.children.length === boxes.length && kept.children.every((c, i) => c === boxes[i]));
    check("…and not one of them was written again", kept.children.map((c) => c.writes), writes);
    check("…still showing the edited document", kept.children.map((c) => c.innerHTML), upper(edited));
    check("the old host has nothing left to hand over", carryPages(first, preview(250)), false);

    // Its place, in the pane it now has. The offset it was at — 1700 — is past
    // the end of the pages at this width; the page and the share of it are not.
    check("its place goes back as a page, not as an offset", putPagePlace(kept, on), true);
    check("…the same page, the same share of the way down", pagePlace(kept), { page: 4, into: 0.25 });
    check("…which is a different offset in a pane half as wide", kept.scrollTop, 4 * 250 + 62.5);

    // In step.
    check("the late preview has a box for every page of the edited document", late.children.length, 7);
    check("…numbered as the first preview numbers them", late.children.map((c) => c.dataset.page), kept.children.map((c) => c.dataset.page));
    check("…and has drawn nothing nobody is looking at", shown(late), ["", "", "", "", "", "", ""]);
    see(late, 2);
    check("what it draws is the document after the edit", shown(late).slice(0, 3), ["P0", "P1-EDITED", ""]);
    check("…and only the pages its own reader is near", late.children.map((c) => c.writes), [1, 1, 0, 0, 0, 0, 0]);
    check("…which cost the first preview nothing", kept.children.map((c) => c.writes), writes);

    // The handed-over pages are watched from the new host. A page the first
    // preview's reader had not reached is still drawn when they get there —
    // an observer left rooted at the old host would never say so.
    drawPages(kept, upper([...edited, "p6"]), [...edited, "p6"]);
    drawCurrentInto(late);
    check("a page added later is not drawn before anyone is near it", shown(kept)[7], "");
    see(kept, 8);
    check("…and is, when the first preview's reader gets there", shown(kept)[7], "P6");
    check("…with a box for it in the late preview too", late.children.length, 8);

    // The arrangement change schedules a compile of its own. Same document, so
    // it is free — in both.
    const after = [kept, late].map((h) => h.children.map((c) => c.writes));
    drawPages(kept, upper([...edited, "p6"]), [...edited, "p6"]);
    drawCurrentInto(late);
    check("the compile that follows the opening rewrites nothing in either", [kept, late].map((h) => h.children.map((c) => c.writes)), after);

    // And the next edit lands in both, the late one as much as the first.
    const again = ["p0", "p1-edited-again", "p1-more", "p2", "p3", "p4", "p5", "p6"];
    drawPages(kept, upper(again), again);
    drawCurrentInto(late);
    check("the next edit reaches the late preview as it reaches the first", [shown(kept)[1], shown(late)[1]], ["P1-EDITED-AGAIN", "P1-EDITED-AGAIN"]);
  }

  // Pages still waiting to be drawn go with the boxes. The drain that was
  // booked names the old host, finds nothing there and stops — so without a
  // booking under the new one, a page the reader is looking at stays blank
  // until something else happens to ask for it.
  {
    const idle = [];
    const wasIdle = globalThis.requestIdleCallback;
    globalThis.requestIdleCallback = (fn) => idle.push(fn);
    try {
      const h = host();
      drawPages(h, ["A", "B"], ["a", "b"]);
      globalThis.IntersectionObserver.live.findLast((o) => o.options.root === h).report(() => true);
      check("two pages are wanted and not yet drawn", shown(h), ["", ""]);
      const next = host();
      carryPages(h, next);
      while (idle.length) idle.shift()({ didTimeout: false, timeRemaining: () => 50 });
      check("pages waiting at the handover are drawn under the new host", shown(next), ["A", "B"]);
    } finally {
      globalThis.requestIdleCallback = wasIdle;
    }
  }

  // What cannot be handed over is not: a preview drawn without names has no
  // windowing, and the caller draws the new host from nothing, as it always did.
  {
    const h = host();
    drawPages(h, ["A", "B"]);
    const next = host();
    check("a preview drawn without names hands nothing over", carryPages(h, next), false);
    check("…and the new host is left for an ordinary draw", next.children.length, 0);
    check("a pane with no layout has no page place to give", pagePlace(host()), null);
    check("…and a page that is not there is not gone to", putPagePlace(Object.assign(host(), { pageHeight: 400 }), { page: 3, into: 0 }), false);
  }

  // The window's half, read rather than run: `renderPanes` needs a browser. It
  // must hand over on the rebuild and put a preview back by page.
  {
    const panehost = readFileSync(new URL("../src/panehost.ts", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
    ok(
      "a rebuilt preview takes its pages from the host it replaces",
      /const was = document\.getElementById\(host\.id\);\s*if \(was && was !== host\) carryPages\(was, host\);/.test(panehost),
    );
    const previewBranch = panehost.slice(
      panehost.indexOf('} else if (panes.drawn(pane) === "preview")'),
      panehost.indexOf('} else if (panes.drawn(pane) === "printed")'),
    );
    ok(
      "…and it does so in the preview branch, not only in the ones below it",
      /carryPages\(was, host\)/.test(previewBranch),
    );
    ok("…and is put back at its page, falling back to the offset", /if \(!on \|\| !putPagePlace\(host, on\)\) host\.scrollTop = at;/.test(panehost));
  }

  {
    // Somebody else emptied the pane. The names have not changed, so every page
    // would be skipped as "already drawn" — and the reader would be looking at a
    // row of empty boxes with the status line saying it rendered.
    const h = host();
    drawPages(h, ["A", "B"], ["a", "b"]);
    allVisible(h);
    h.innerHTML = "";
    check("emptying the pane really empties it", h.children.length, 0);
    drawPages(h, ["A", "B"], ["a", "b"]);
    allVisible(h);
    check("an emptied pane is drawn again in full", shown(h), ["A", "B"]);
  }

  {
    // The full-screen preview draws the same pages rather than copying the other
    // pane's nodes — which would copy its windowing too, and show the reader a
    // row of empty boxes for everything they had not scrolled past.
    const pane = host();
    drawPages(pane, ["A", "B"], ["a", "b"]);
    onlyVisible(pane, 0, 0); // the reader has only seen the first page
    check("the pane is windowed", shown(pane), ["A", ""]);
    const modal = new globalThis.FakeElement("div");
    drawCurrentInto(modal);
    allVisible(modal);
    check("the full-screen view draws every page it is shown", shown(modal), ["A", "B"]);
  }

  {
    // A preview host holds more than pages: the manual-mode stale banner is its
    // first child (`.preview-stale`). Page bookkeeping that reads every child as
    // a page counts the banner as page 0, fails the identity check on the first
    // draw, and wipes the banner — taking every page box with it — before the
    // writer can ever see either.
    const h = host();
    const banner = new globalThis.FakeElement("button");
    banner.className = "preview-stale";
    h.replaceChildren(banner);
    drawPages(h, ["A", "B"], ["a", "b"]);
    ok("nothing in the page list removes the stale-preview banner", h.children[0] === banner);
    check("the pages still follow it", h.children.slice(1).map((c) => c.className), ["page", "page"]);
    allVisible(h);
    const pageOne = h.children[1];
    drawPages(h, ["A!", "B"], ["a2", "b"]);
    ok("a redraw keeps the banner too", h.children[0] === banner);
    ok("and an unchanged page above the edit keeps its box", h.children[2] === pageOne || h.children[1] === pageOne);

    const next = host();
    const nextBanner = new globalThis.FakeElement("button");
    nextBanner.className = "preview-stale";
    next.replaceChildren(nextBanner);
    check("pages are handed to a rebuilt host", carryPages(h, next), true);
    ok("…without removing the new host's own banner", next.children[0] === nextBanner);
    check("…and without losing a page", next.children.filter((c) => c.className === "page").length, 2);
  }

  {
    // No names to compare: fall back to what this always did.
    const h = host();
    drawPages(h, ["A", "B"], ["a", "b"]);
    drawPages(h, ["X", "Y"], undefined);
    check("with no page names, everything is drawn at once", shown(h), ["X", "Y"]);
    // …and the next named draw must not trust names from before the fallback.
    drawPages(h, ["P", "Q"], ["a", "b"]);
    allVisible(h);
    check("a named draw after a blind one still draws", shown(h), ["P", "Q"]);
  }

  // -------------------------------------------- what the pane is actually given
  //
  // `applyPreview` read `pane.clientWidth` to build a full geometry and then used
  // only the two parts that do not depend on it. Reading a layout property right
  // after writing the pages forces the browser to lay the whole preview out
  // before it will answer: **7690 ms** on a 48-page document, measured, on every
  // pause in typing. The property that keeps that fixed is this one — what the
  // pane is given must not change with how wide the pane happens to be.

  for (const dir of ["rtl", "ltr"]) {
    for (const fitWidth of [true, false]) {
      for (const zoom of [0.5, 1, 2.5]) {
        const style = previewStyle({ dir, fitWidth, zoom });
        // The same answer at a phone's width and at a wall display's.
        for (const paneWidth of [320, 680, 957, 3840]) {
          const g = previewGeometry({ paneWidth, dir, fitWidth, zoom });
          check(
            `${dir}/${fitWidth ? "fit" : "zoom"}/${zoom} at ${paneWidth}px: same width css`,
            g.pageWidthCss,
            style.pageWidthCss,
          );
          check(
            `${dir}/${fitWidth ? "fit" : "zoom"}/${zoom} at ${paneWidth}px: same direction`,
            g.direction,
            style.direction,
          );
        }
      }
    }
  }

  // ------------------------------------------------------- the request cache

  const NO_ASSETS = { assets: [], fonts: [] };
  /** A fake engine that answers with `pages`, omitting any the caller claims. */
  const engine = (pages, hashes) => {
    const sent = [];
    const send = async (payload) => {
      sent.push(payload);
      const have = new Set(payload.have_pages ?? []);
      return {
        ok: true,
        pages_svg: pages.map((p, i) => (have.has(hashes[i]) ? null : p)),
        pages_hash: hashes,
        pdf_base64: null,
        diagnostics: [],
        typst_source: "",
      };
    };
    return { send, sent };
  };

  {
    const cache = new CompileCache();
    const first = engine(["A", "B"], ["a", "b"]);
    const one = await cache.compile(first.send, NO_ASSETS);
    check("the first compile claims nothing", first.sent[0].have_pages, []);
    check("and gets the whole document", one.pages_svg, ["A", "B"]);

    // Second time round the client says what it has, and puts back what the
    // engine leaves out.
    const second = engine(["A", "B"], ["a", "b"]);
    const two = await cache.compile(second.send, NO_ASSETS);
    check("the next compile claims both pages", second.sent[0].have_pages.sort(), ["a", "b"]);
    check("and the result is still the whole document", two.pages_svg, ["A", "B"]);
    check("with one round trip", second.sent.length, 1);
  }

  {
    // #311: a jump, a reveal and the places of a line carried every picture, in
    // full, on every click.
    const cache = new CompileCache();
    const picture = { assets: [{ name: "a.png", hash: "h1", data: "AAAA" }], fonts: [] };
    await cache.compile(async () => ({ ok: true, asset_cache: "sha256", pages_svg: [], pages_hash: [] }), picture);
    const sent = [];
    const answers = [{ places: [1] }, { missing_assets: ["h1"] }, { places: [2] }];
    const send = async (wire) => (sent.push(wire.assets[0]), answers.shift());
    await cache.ask(send, picture);
    check("a question carries no bytes the engine holds", sent[0], { name: "a.png", hash: "h1" });
    check("and one it has dropped is sent again, whole", (await cache.ask(send, picture)).places, [2]);
    check("with its bytes", sent[2].data, "AAAA");
  }

  {
    // The failure this must survive: the client claims a page it cannot produce.
    // It has to notice and ask again for everything, never hand back a gap.
    const cache = new CompileCache();
    await cache.compile(engine(["A"], ["a"]).send, NO_ASSETS);
    // An engine that omits a page the client never had — a stale claim, a
    // restarted client, a bug on either side. Either way: not the reader's
    // problem.
    const liar = {
      sent: [],
      send: async (payload) => {
        liar.sent.push(payload);
        const blind = (payload.have_pages ?? []).length === 0;
        return {
          ok: true,
          pages_svg: blind ? ["Z"] : [null],
          pages_hash: ["zzz"],
          pdf_base64: null,
          diagnostics: [],
          typst_source: "",
        };
      },
    };
    const out = await cache.compile(liar.send, NO_ASSETS);
    check("a page it cannot produce costs a second round trip", liar.sent.length, 2);
    check("and the retry claims nothing at all", liar.sent[1].have_pages, []);
    check("the reader gets a real page, not a hole", out.pages_svg, ["Z"]);
    notOk("and never a null", out.pages_svg.some((p) => p == null));
  }

  {
    // Assets still work the way they did, and the two caches do not interfere:
    // a dropped asset must not also throw away the pages.
    const cache = new CompileCache();
    const withImage = {
      assets: [{ name: "logo.png", hash: "h1", data: "AAA" }],
      fonts: [],
    };
    let round = 0;
    const sent = [];
    const send = async (payload) => {
      sent.push(payload);
      round++;
      return {
        ok: true,
        pages_svg: ["A"],
        pages_hash: ["a"],
        pdf_base64: null,
        diagnostics: [],
        typst_source: "",
        // The engine forgot the bytes the first time it was told about them.
        missing_assets: round === 1 ? ["h1"] : [],
      };
    };
    const out = await cache.compile(send, withImage);
    check("a forgotten asset is re-sent", sent.length, 2);
    ok("with its bytes", sent[1].assets[0].data === "AAA");
    check("and the pages survive the retry", out.pages_svg, ["A"]);
  }

  {
    // A pre-SHA engine ignores the new digest and omits the capability. The
    // client must fall back to byte-full requests once, rather than trust a
    // hash-only request that misses and silently pay a retry on every compile.
    const cache = new CompileCache();
    const asset = { assets: [{ name: "logo.png", hash: "sha", data: "AAA" }], fonts: [] };
    const sent = [];
    const oldEngine = async (payload) => {
      sent.push(payload);
      return { ok: true, pages_svg: ["A"], pages_hash: ["a"], pdf_base64: null, diagnostics: [], typst_source: "" };
    };
    await cache.compile(oldEngine, asset);
    await cache.compile(oldEngine, asset);
    check("an old engine gets no hidden asset retry", sent.length, 2);
    ok("the fallback keeps bytes on every legacy request", sent.every((p) => p.assets[0].data === "AAA"));
  }

  {
    // Conversely, the capability is what authorizes stripping bytes. It is not
    // inferred from a successful first compile, because an old engine also
    // succeeds while failing to retain the SHA key.
    const cache = new CompileCache();
    const asset = { assets: [{ name: "logo.png", hash: "sha", data: "AAA" }], fonts: [] };
    const sent = [];
    const modernEngine = async (payload) => {
      sent.push(payload);
      return {
        ok: true,
        pages_svg: ["A"],
        pages_hash: ["a"],
        pdf_base64: null,
        diagnostics: [],
        typst_source: "",
        asset_cache: "sha256",
      };
    };
    await cache.compile(modernEngine, asset);
    await cache.compile(modernEngine, asset);
    ok("a capable engine receives a hash-only second request", !sent[1].assets[0].data);
  }

  {
    // An html export carries no pages at all. Nothing here may choke on that.
    const cache = new CompileCache();
    const send = async () => ({
      ok: true,
      pages_svg: [],
      pdf_base64: null,
      diagnostics: [],
      typst_source: "",
      html: "<h1>שלום</h1>",
    });
    const out = await cache.compile(send, NO_ASSETS);
    check("an html result passes straight through", out.html, "<h1>שלום</h1>");
    check("with no pages", out.pages_svg, []);
  }
}
