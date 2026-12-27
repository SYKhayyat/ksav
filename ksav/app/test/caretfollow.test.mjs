// Where the caret's preview follow looks — and the one place it refuses to guess.
//
// #197's fence. The bug was a DOM guard: `followCaretInPreview` collected
// `.preview-host` elements and returned when there were not exactly one, so the
// two-preview window — two preview hosts, by construction — made
// the linked preview silently stop following, since a preview that does not
// scroll looks exactly like a preview that is already where it should be.
//
// What is asserted here is the *tree* answer, which is the one the code now
// reads: a preview is linked or it is not, `panes` states that per leaf, and
// the follow targets are "the linked preview, when there is one — and with
// several, the ones that scroll with the pane the caret is in" (#163). The DOM
// lookup by `pane-host-` id is the same pairing `panehost.ts` writes when it
// renders the leaf, so nothing here needs a browser: the last section stands in
// two boxes with a height and a `scrollTop` and watches where the follow puts
// them.

import { check, ok } from "./harness.mjs";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as panes from "../.tmp-test/panes.mjs";
import * as panescroll from "../.tmp-test/panescroll.mjs";
import * as panestate from "../.tmp-test/panestate.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import { settings } from "../.tmp-test/settings.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));


/** The one preview the caret is followed in, or null when it is none or several. */
function followedPreview(tree, caretPane = null) {
  const got = panescroll.followedPreviews(tree, caretPane);
  return got.length === 1 ? got[0] : null;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** A preview's scroller, as far as the follow reads one. */
const hostOf = (pane, scrollHeight) => ({ id: `pane-host-${pane.id}`, scrollHeight, clientHeight: 500, scrollTop: 0 });

/** The printed fraction standing at the middle of a preview's viewport. */
const middleOf = (host) => (host.scrollTop + 0.5 * host.clientHeight) / host.scrollHeight;

/**
 * An editor with its caret at the start of a line, as far as the follow reads one.
 *
 * Every line is twenty pixels and prints the same amount, so the caret on line
 * `n` of `count` is `n / count` of the way down the printed text.
 */
function editorAt(lineNo, count = 200) {
  const width = 20;
  const text = Array.from({ length: count }, () => "a line of printed text").join("\n");
  const at = (pos) => Math.floor(pos / (width + 3));
  return {
    documentTop: 0,
    state: {
      doc: { lines: count, length: text.length, toString: () => text, lineAt: (pos) => ({ number: at(pos) + 1 }) },
      selection: { main: { head: lineNo * (width + 3), anchor: lineNo * (width + 3), from: lineNo * (width + 3), to: lineNo * (width + 3), empty: true } },
    },
    lineBlockAt: (pos) => ({ top: at(pos) * 20, height: 20 }),
    coordsAtPos: (pos) => ({ top: at(pos) * 20 }),
  };
}

/** A source, and a preview following it: the two-box window the tests are written around. */
function pair() {
  const s = panes.leaf("source");
  return panes.splitOf("row", panes.leaf("preview", null, { link: { leader: s.id, mode: "scroll" } }), s);
}

export async function run() {
  // ------------------------------------------------- 1. the plain arrangement
  //
  // One source, one preview: the arrangement every follow since the feature
  // began was written for, and the answer is unchanged — the one preview.
  {
    const tree = pair();
    const pane = followedPreview(tree);
    ok("the default tree has a follow target", !!pane);
    check("…which is the preview", pane && panes.drawn(pane), "preview");
    check("…and it is linked", pane && panes.leaderOf(tree, pane.id) !== undefined, true);
  }

  // ------------------------------------------------- 2. two previews
  //
  // The bug, as a window: a source, a preview following it, and a second
  // preview beneath that one, explicitly unlinked. The answer here must not be
  // "nothing to follow" — one preview does follow. This assertion is the one
  // that was red the day the guard counted DOM boxes instead of tree links.
  {
    const s = panes.leaf("source");
    const tree = panes.splitOf(
      "row",
      panes.splitOf("col", panes.leaf("preview", null, { link: { leader: s.id, mode: "scroll" } }), panes.leaf("preview")),
      s,
    );
    const pane = followedPreview(tree);
    ok("two previews still have exactly one follow target", !!pane, String(pane?.id));
    check("…and it is the linked preview, not the unlinked one", pane && panes.leaderOf(tree, pane.id) !== undefined, true);
    // The reverse: the unlinked preview is the second one in the column, and a
    // follow that ever picked it would be the same bug wearing the other hat.
    const unlinked = panes.leaves(tree).filter((l) => panes.drawn(l) === "preview" && panes.leaderOf(tree, l.id) === undefined);
    check("…while the other preview stays unlinked", unlinked.length, 1);
  }

  // ------------------------------------------------- 3. the refusal cases
  //
  // None is an arrangement with no preview at all. Several linked previews and
  // no caret pane to ask about is the other one: the tree alone cannot say which
  // of them shows what is being typed, and picking one would be a guess.
  const box = (dir, a, b) => ({ kind: "split", id: `s-${dir}-${a.id ?? "x"}`, dir, frac: 0.5, a, b });
  const following = (leader) => panes.leaf("preview", null, { link: { leader: leader.id, mode: "scroll" } });
  {
    const only = panes.leaf("source");
    check("a tree without a preview follows nothing", panescroll.followedPreviews(only, only.id), []);
    // Written as the tree's own literal shape: the point of this case is the
    // *data*, not the builder.
    const src = panes.leaf("source");
    const row = box("row", box("col", following(src), following(src)), src);
    check("several linked previews and no caret pane: nothing, not a guess", panescroll.followedPreviews(row, null), []);
    check("…nor for a caret pane that is not in the tree", panescroll.followedPreviews(row, "no-such-pane"), []);
  }

  // ------------------------------------------------- 3b. several linked previews
  //
  // #163. Two previews of one source used to be "more than one, so none": both
  // stood still while the caret went down the page, and the two drifted from
  // the source and from each other until somebody scrolled. The caret is in one
  // source pane, and the previews that scroll with that pane are the ones
  // showing what is being typed — all of them.
  const ids = (list) => list.map((l) => l.id).sort();
  {
    const src = panes.leaf("source");
    const [p1, p2] = [following(src), following(src)];
    const row = box("row", box("col", p1, p2), src);
    check("two previews of one source both follow its caret", ids(panescroll.followedPreviews(row, src.id)), ids([p1, p2]));

    // A chain: the second preview follows the first, which follows the source.
    // It scrolls with the source through the first, so it follows the caret too
    // — otherwise the first would move and the second, hearing only an echo,
    // would be left where it was.
    const chained = following(p1);
    const chain = box("row", box("col", p1, chained), src);
    check("a preview following a preview follows the caret with it", ids(panescroll.followedPreviews(chain, src.id)), ids([p1, chained]));

    // Two sources, each with its own preview: the arrangement the issue is named
    // for. The caret is in one of them, and only that one's preview follows it.
    const [a, b] = [panes.leaf("source"), panes.leaf("source")];
    const [pa, pb] = [following(a), following(b)];
    const four = box("col", box("row", pa, a), box("row", pb, b));
    check("two sources, two previews: the caret in the first moves its own preview", ids(panescroll.followedPreviews(four, a.id)), [pa.id]);
    check("…and in the second, the second's", ids(panescroll.followedPreviews(four, b.id)), [pb.id]);

    // One preview, and two sources: the preview belongs to the source it
    // follows, so the caret in the other source must not drag it away.
    const [x, y] = [panes.leaf("source"), panes.leaf("source")];
    const px = following(x);
    const oneEach = box("row", px, box("col", x, y));
    check("one preview follows the caret only in the source it follows", ids(panescroll.followedPreviews(oneEach, x.id)), [px.id]);
    check("…and not in the other source", ids(panescroll.followedPreviews(oneEach, y.id)), []);

    // An unlinked third preview is nobody's, whoever holds the caret.
    const loose = panes.leaf("preview");
    const withLoose = box("row", box("col", box("col", p1, p2), loose), src);
    check("an unlinked preview beside two linked ones stays put", ids(panescroll.followedPreviews(withLoose, src.id)), ids([p1, p2]));
  }

  // ------------------------------------------------- 4. the pairing with the DOM
  //
  // The follow now looks the host up by the pane id `panehost.ts` writes
  // (`pane-host-${pane.id}`). A global `.preview-host` scan is the reported
  // bug's shape — count the boxes, take the first, forget the tree — so it is
  // refused here the way chrome.test.mjs refuses undeclared selectors.
  {
    // Comments stripped first: the header of the fix *quotes* the guard it
    // replaced, and a guard that reads its own explanation as evidence is the
    // mistake `chrome.test.mjs` already paid for once.
    const src = readFileSync(`${HERE}/../src/panescroll.ts`, "utf8").replace(/\/\*[\s\S]*?\*\//g, " ");
    // #211: a scroll floor says *another writer owns this pane right now*, and the
    // follow used to obey it by dropping itself. What was left on screen was that
    // other writer's position — for a jump, the linked scroll's proportion of the
    // source — so the pane stopped 157px from the heading and only a second click
    // finished the journey. Re-arming costs one timer and lands the exact place
    // once the claim expires; dropping it means the estimate is the answer.
    ok(
      "a scroll floor defers the follow rather than discarding it",
      /if \(scrollFloor && performance\.now\(\) < scrollFloor\.until\) \{\s*caretFollowTimer = window\.setTimeout/u.test(src),
    );
    ok("the follow prefixes its id for the host it means", src.includes("pane-host-"));
    ok(
      "and no scan counts preview boxes",
      !/querySelectorAll\(\s*["'`]\.preview-host/.test(src),
    );
  }

  // ------------------------------------------------- 5. where the follow puts them
  //
  // The tree answer is half of it; this is the other half, run through
  // `followCaretInPreview` itself. Two previews of one source, the second twice
  // as tall as the first — a zoomed copy — and the caret a quarter of the way
  // down the text. Both must move, and to the same place *in the sefer*: the
  // same printed fraction at the middle of each viewport, which is a different
  // `scrollTop` in each. Writing one preview's pixels into the other would pass
  // a "both moved" check and still leave them showing different pages.
  {
    const src = panes.leaf("source");
    const [p1, p2] = [following(src), following(src)];
    const other = panes.leaf("source");
    const elsewhere = following(other);
    const tree = box("col", box("row", box("col", p1, p2), src), box("row", elsewhere, other));
    const hosts = [hostOf(p1, 4000), hostOf(p2, 8000), hostOf(elsewhere, 4000)];

    const was = {
      tree: panestate.paneTree,
      focused: panestate.focusedPane,
      view: runtime.view,
      followCaret: settings.followCaret,
      syncMatch: settings.syncMatch,
      window: globalThis.window,
      document: globalThis.document,
    };
    globalThis.window = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (t) => clearTimeout(t) };
    globalThis.document = { getElementById: (id) => hosts.find((h) => h.id === id) ?? null };
    try {
      settings.followCaret = true;
      settings.syncMatch = "middle";
      panestate.setPaneTree(tree);
      panestate.setFocusedPane(src.id);
      runtime.setView(editorAt(50));
      panescroll.invalidateScrollMap();

      panescroll.followCaretInPreview();
      await sleep(180);
      ok("the first preview of the caret's source moved", hosts[0].scrollTop > 0, String(hosts[0].scrollTop));
      ok("…and so did the second", hosts[1].scrollTop > 0, String(hosts[1].scrollTop));
      check("…to the same place in the printed text", middleOf(hosts[1]).toFixed(6), middleOf(hosts[0]).toFixed(6));
      check("…which is where the caret is: a quarter of the way down", middleOf(hosts[0]).toFixed(3), "0.250");
      ok("…in each preview's own pixels, not one copied into the other", hosts[1].scrollTop !== hosts[0].scrollTop);
      check("the other source's preview is not moved by this caret", hosts[2].scrollTop, 0);

      // The caret goes on, and both go with it: in step is not a first-move
      // property. The wait covers the floor the first follow claimed, which
      // defers this one rather than dropping it.
      runtime.setView(editorAt(150));
      panescroll.followCaretInPreview();
      await sleep(450);
      check("the caret moves on and the first preview goes with it", middleOf(hosts[0]).toFixed(3), "0.750");
      check("…and the second, still level with the first", middleOf(hosts[1]).toFixed(6), middleOf(hosts[0]).toFixed(6));

      // Select All moves the head to the end of the document; it is not a
      // caret travelling to read the last page (#403).
      const beforeAll = hosts[0].scrollTop;
      const all = editorAt(199);
      const docText = all.state.doc.toString();
      all.state.selection.main = {
        head: docText.length,
        anchor: 0,
        from: 0,
        to: docText.length,
        empty: false,
      };
      runtime.setView(all);
      panescroll.followCaretInPreview();
      await sleep(450);
      check("Select All leaves the preview where it was", hosts[0].scrollTop, beforeAll);
    } finally {
      panescroll.cancelCaretFollow();
      panestate.setPaneTree(was.tree);
      panestate.setFocusedPane(was.focused);
      runtime.setView(was.view);
      settings.followCaret = was.followCaret;
      settings.syncMatch = was.syncMatch;
      if (was.window === undefined) delete globalThis.window;
      else globalThis.window = was.window;
      if (was.document === undefined) delete globalThis.document;
      else globalThis.document = was.document;
    }
  }

  // ------------------------------------------------- 6. two previews settle together
  //
  // After the estimate, each preview glides to where the compiler says the line
  // printed. Two previews of one source are told at the same moment, and the
  // glide used to be one frame for the whole window: the second glide cancelled
  // the first, so one preview landed and the other stayed on its estimate. In
  // the application that was a preview opened beside another one coming to rest
  // three pages away from it.
  {
    const frames = new Map();
    let next = 0;
    const was = { request: globalThis.requestAnimationFrame, cancel: globalThis.cancelAnimationFrame };
    globalThis.requestAnimationFrame = (fn) => {
      frames.set(++next, fn);
      return next;
    };
    globalThis.cancelAnimationFrame = (id) => frames.delete(id);
    /** Run every frame as if the glide's whole duration had passed. */
    const finish = () => {
      for (let guard = 0; frames.size && guard < 10; guard++) {
        const due = [...frames.entries()];
        frames.clear();
        for (const [, fn] of due) fn(performance.now() + 1000);
      }
    };
    try {
      const [one, two] = [{ scrollTop: 100 }, { scrollTop: 4000 }];
      panescroll.glideTo("settle-one", one, 900);
      panescroll.glideTo("settle-two", two, 1500);
      check("two previews told to settle are both gliding", frames.size, 2);
      finish();
      check("the first lands where it was sent", one.scrollTop, 900);
      check("…and so does the second", two.scrollTop, 1500);

      // A pane's newer glide still replaces its own older one: that is what the
      // cancelling was for, and it is kept.
      panescroll.glideTo("settle-one", one, 200);
      panescroll.glideTo("settle-one", one, 600);
      check("a pane's newer glide replaces its own", frames.size, 1);
      finish();
      check("…and lands at the newer place", one.scrollTop, 600);
    } finally {
      frames.clear();
      if (was.request === undefined) delete globalThis.requestAnimationFrame;
      else globalThis.requestAnimationFrame = was.request;
      if (was.cancel === undefined) delete globalThis.cancelAnimationFrame;
      else globalThis.cancelAnimationFrame = was.cancel;
    }
  }
}