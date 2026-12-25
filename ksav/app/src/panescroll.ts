// Linked scrolling between panes, and the follow of the caret they serve.
// Owns: the scroll floor (who is driving), the echo recognition, the per-frame
// follow, the exact settle against the compiler's answer, the printed map that
// the follow interpolates over, and the caret-follow timer.
// Defers: which panes exist and what they are to `panestate`; the printed map's
// prefix arithmetic to `scrollmap`; the actual page drawing to `preview`.
// Refuses: reaching into the views map wholesale — every read goes through
// paneLookup functions, so the arrangement can change under a scroll without
// a stale reference surviving it.

import * as panestate from "./panestate";
import type { PagePoint } from "./api";
import * as panes from "./panes";
import * as runtime from "./runtime";
import * as docs from "./docs";
import { settings, docConfig } from "./settings";
import { currentPages, currentPageText, pageBox, takeKeptPlace } from "./preview";
import { pixelInPage } from "./jump";
import { bodyOnScreen, exportBody, preambleOffset } from "./compile";
import { emittedLineForSourceLine, hostMap } from "./emittedmap";
import { lineInDocument } from "./diagview";
import { printedPrefix, fractionAtLine, lineAtFraction, anchorFor, worthFollowing, withinBlock, interpolateAcrossLine, spotOfLine, firstInkLine, glideEase, endOfScroller } from "./scrollmap";
import { docTextOf } from "./spans";
import { alignPads, caretPiece, currentNote, headerAt, leaderCaret, notePieceNear, ownPick, setAlignPads, setLeaderCaret, setLitNote, type Span } from "./narrowing";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { Annotation } from "@codemirror/state";

/**
 * Scroll, remembered per pane and optionally tied to a sibling's.
 *
 * The link is per pane and off by default on a pane a writer opened deliberately
 * to look somewhere else, which is the only default that makes the feature worth
 * having: a second view whose scroll follows the first is the first view again.
 */
// ---------------------------------------------------------------- linked scroll
//
// # The defect this shape exists to close
//
// Linked scrolling used to be guarded by a boolean: set `mirroring`, write the
// other pane's `scrollTop`, clear `mirroring` in a `finally`. **That guard never
// guarded anything**, and the writer reported the result as the worst thing in
// the application: *"the scroll is terrible and it stutters on the preview. This
// makes the source also stutter."*
//
// A scroll event is not dispatched when `scrollTop` is assigned. It is queued
// and delivered later, at frame time — so by the time the other pane's handler
// ran, the `finally` had already put `mirroring` back to `false`. Every write
// therefore came back as an event indistinguishable from a person scrolling,
// and the two panes spent the whole scroll answering each other. Measured on a
// real document, forty wheel notches of 50px each:
//
//   • **67 scroll events for 40 notches**, and the two panes converging on each
//     other in between.
//   • The source travelled **1086px of the 2000px asked for** — the sync ate
//     nearly half of every scroll, because each echo dragged the reader back
//     toward where the *preview* thought they should be.
//   • Worst frame **591 ms**, against 38 ms with the link switched off. The
//     echoes were forcing CodeMirror to re-measure and the preview to re-draw
//     pages several times per frame.
//
// # The shape now: somebody is driving
//
// A boolean cannot express this because the question is not *are we inside a
// mirror* — it is *whose scroll is this*. So:
//
//   • The pane a person is actually scrolling **takes the floor**, and holds it
//     for `SCROLL_FLOOR_MS` past its last event. While it is held, every other
//     pane's scroll events are echoes by definition and are ignored.
//   • A write is also **remembered exactly**, and an event arriving at that
//     value is an echo whoever holds the floor. This is what makes the floor
//     short: the timer is a backstop for rounding, not the mechanism.
//   • The follow itself is **batched into one animation frame**. Scroll events
//     can outpace frames, and syncing per event meant several `lineBlockAtHeight`
//     measurements — each of which can force layout — for one frame of movement.
//
// The two together mean a linked pane follows and never talks back, which is
// what "linked" was always supposed to mean.

/**
 * How long the pane being scrolled keeps the floor after its last event.
 *
 * Long enough to cover the gap between a scroll event and the echo it provokes,
 * which is a frame or two; short enough that moving the mouse to the other pane
 * and scrolling it does not feel refused. Renewed on every event of the pane
 * that holds it, so a continuous scroll holds the floor for as long as it lasts.
 */
const SCROLL_FLOOR_MS = 150;

/**
 * The pane whose scroll everything else is currently following.
 *
 * `wrote` narrows a floor that no pane holds — a caret-follow — to the boxes
 * that follow wrote into. The floor is there so those boxes' echoes are not
 * taken for a person; held against every box, it dropped the first scroll of
 * somebody scrolling a different box within a moment of the caret moving, and
 * an aligned list of notes stayed where it was while its leader went on
 * without it. A list rather than one id, because a caret-follow moves every
 * preview of the caret's source (#163) and a floor naming only the last of
 * them would let another's rounded-off echo lead.
 */
let scrollFloor: { pane: string; until: number; wrote?: readonly string[] } | null = null;

/** Whether the floor, if any, keeps `id` from leading just now. */
function floorAgainst(id: string, now = performance.now()): boolean {
  if (!scrollFloor || scrollFloor.pane === id || now >= scrollFloor.until) return false;
  return scrollFloor.wrote === undefined || scrollFloor.wrote.includes(id);
}

/**
 * What was last written into each pane's scroller, by us and not by a person.
 *
 * Read back after the assignment rather than stored as the value asked for: the
 * browser clamps a scroll to the scrollable range, so asking for 90,000 and
 * remembering 90,000 would leave the echo at 16,000 looking like a person.
 */
const scrollWritten = new Map<string, number>();

/**
 * The follows booked for the next frame, one per box that is following.
 *
 * Keyed by the follower, because a box can be followed by several — a body
 * with its preview and its notes both linked to it — and one booking would
 * move whichever was booked last and leave the others where they were.
 */
const scrollBooked = new Map<string, {
  from: panes.Leaf;
  to: panes.Leaf;
  top: number;
  /** Which way the pane that is leading moved: `+1` down, `-1` up. */
  dir: -1 | 0 | 1;
}>();

let scrollFrame = 0;

export function wirePaneScroll(pane: panes.Leaf, host: HTMLElement) {
  const scroller = () =>
    panes.drawn(pane) === "source" ? (panestate.paneViewOf(pane.id)?.scrollDOM ?? host) : host;
  host.addEventListener(
    "scroll",
    () => {
      const top = scroller().scrollTop;
      const now = performance.now();

      // Our own write coming back. Recorded — this pane really is at that
      // position — but it claims no floor and starts no follow, because the
      // only reason it moved is that some other pane moved first.
      const echo = scrollWritten.get(pane.id);
      if (echo !== undefined && Math.abs(top - echo) <= 1) {
        scrollWritten.delete(pane.id);
        pane.scrollTop = top;
        return;
      }
      // A preview holding its reader's place across a redraw: the pages above
      // them changed and the pane was moved by exactly that much. Nobody
      // scrolled, so nothing follows — a linked source dragged along by it
      // would be moved by an edit made somewhere else.
      const kept = takeKeptPlace(host);
      if (kept !== undefined && Math.abs(top - kept) <= 1) {
        pane.scrollTop = top;
        return;
      }
      // Somebody else is driving and this is not the value we wrote — a
      // rounding-off echo, or a follow that overshot into another follow.
      // Either way it is not a person, and treating it as one is the loop.
      if (floorAgainst(pane.id, now)) return;

      // **The dead zone.** A trackpad emits an event for a two-pixel drift and
      // following one is a preview that shivers while a hand rests on the pad.
      // Read before the floor is claimed, so a shiver does not make this pane
      // the leader either — otherwise the drift would lock the *other* pane out
      // for the length of the floor while doing nothing itself.
      const was = pane.scrollTop ?? top;
      const moved = top - was;
      if (!worthFollowing(moved, settings.syncDeadZone)) return;

      scrollWritten.delete(pane.id);
      scrollFloor = { pane: pane.id, until: now + SCROLL_FLOOR_MS };
      // A settle gliding into this pane has been overtaken: the person's hand is
      // where the pane belongs now, and finishing the glide would drag it out
      // from under them mid-gesture.
      cancelGlide();
      pane.scrollTop = top;
      // Down or up, which is what the anchor is chosen from. Zero only if the
      // pane genuinely has not moved, which the dead zone has already excluded.
      const dir: -1 | 0 | 1 = moved > 0 ? 1 : moved < 0 ? -1 : 0;
      // Both halves, and they are not the same claim. `linked` says these two
      // panes are a pair — an arrangement, remembered with the tab. The setting
      // says pairs follow each other at all, and until now it said nothing:
      // "synced scrolling" was the one checkbox in the application that could
      // not turn synced scrolling off.
      if (settings.syncScroll === false) return;
      // The boxes that point at this one follow it, and only they do: a box
      // that follows another is not dragged back when it is scrolled itself,
      // and a box nobody follows scrolls alone (#460).
      for (const other of panes.followers(panestate.paneTree, pane.id)) bookLinkedScroll(pane, other, top, dir);
    },
    true,
  );
}

/**
 * Follow, once, on the next frame.
 *
 * Overwritten rather than queued: two scroll events in one frame mean the reader
 * is somewhere newer, and following the older position first would be work done
 * to be immediately undone.
 */
export function bookLinkedScroll(from: panes.Leaf, to: panes.Leaf, top: number, dir: -1 | 0 | 1 = 0) {
  scrollBooked.set(to.id, { from, to, top, dir });
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    const jobs = [...scrollBooked.values()];
    scrollBooked.clear();
    if (!jobs.length) return;
    // A booked follow is the newer position, so a glide still arriving from the
    // last settle is no longer the truth about this pane.
    cancelGlide();
    for (const job of jobs) {
      // Re-read the panes: an arrangement can change between the event and the
      // frame, and writing into a pane that has been closed is a null
      // dereference in the middle of a scroll. Re-read the link too — a box
      // unlinked since the event was booked is not following any more.
      const live = panes.find(panestate.paneTree, job.to.id);
      if (!live || !panes.find(panestate.paneTree, job.from.id)) continue;
      if (exactHeld(live.id)) continue;
      if (!panes.followers(panestate.paneTree, job.from.id).some((p) => p.id === live.id)) continue;
      const target = panes.drawn(live) === "source" ? panestate.paneViewOf(live.id)?.scrollDOM : panestate.paneHostOf(live.id);
      if (!target) continue;
      syncLinkedScroll(job.from, live, job.top, target, job.dir ?? 0);
      // Estimate now, exact when the hand stops. See `settleExactly`.
      settleExactly(job.from, live, job.dir ?? 0);
      // What we wrote, as the browser actually clamped it, so the echo is
      // recognised. See `scrollWritten`.
      scrollWritten.set(live.id, target.scrollTop);
      // **Chains.** Notes on notes follow notes, which follow the body: the
      // box just moved passes the movement on to the boxes that follow it, but
      // never back to the one it came from. Links form a tree — `linkRefusal`
      // refuses a loop — so this ends at the leaves.
      for (const next of panes.followers(panestate.paneTree, live.id)) {
        if (next.id !== job.from.id) bookLinkedScroll(live, next, target.scrollTop, job.dir ?? 0);
      }
    }
  });
}

/**
 * Once the hand stops, put the preview where the sefer actually printed.
 *
 * **Estimate while moving, exact when it settles.** The follow above reads
 * `scrollmap.ts`'s printed map, which is a line-height model: it costs nothing,
 * it is continuous, and it is an estimate — a page break, a note band, a figure
 * or a fold all move the real answer away from it, and on a long sefer the
 * error accumulates down the page. The exact answer is the compiler's, and
 * asking it per scroll event would be a layout per frame.
 *
 * So the estimate lands immediately and this settles afterwards, at
 * `syncSettleMs` after the last movement — one layout per gesture rather than
 * one per frame.
 *
 * Only source → preview: the map's error is the *printed* position of a source
 * line, and the other direction has no compiler question to ask. And only while
 * nothing else has taken the floor, so a settle that arrives after the writer
 * has started scrolling something else is dropped rather than yanking the pane
 * out from under them.
 */
/** One timer per follower, for the same reason the bookings are per follower. */
const settleTimers = new Map<string, number>();

function settleExactly(from: panes.Leaf, to: panes.Leaf, dir: -1 | 0 | 1) {
  clearTimeout(settleTimers.get(to.id));
  settleTimers.delete(to.id);
  if (settings.syncExact === false) return;
  if (panes.drawn(from) !== "source" || panes.drawn(to) !== "preview") return;
  const delay = Math.max(0, settings.syncSettleMs ?? 150);
  settleTimers.set(
    to.id,
    window.setTimeout(() => {
      settleTimers.delete(to.id);
      void settleNow(from, to, dir);
    }, delay),
  );
}

async function settleNow(from: panes.Leaf, to: panes.Leaf, dir: -1 | 0 | 1) {
  const view = panestate.paneViewOf(from.id);
  const host = panestate.paneHostOf(to.id);
  // The arrangement can change between the gesture and the settle.
  if (!view || !host || !runtime.backend) return;
  if (exactHeld(to.id)) return;
  if (!panes.find(panestate.paneTree, from.id) || !panes.find(panestate.paneTree, to.id)) return;
  const pages = currentPages();
  if (!pages.length) return;
  const mp = matchFraction(dir);
  // The line at the pane's own match point — the same anchor the estimate used,
  // so the settle is a correction to it rather than a different question.
  const anchorY = view.scrollDOM.scrollTop + mp * view.scrollDOM.clientHeight;
  const block = view.lineBlockAtHeight(anchorY);
  const line = view.state.doc.lineAt(block.from);
  const { body, offset } = await bodyOnScreen();
  // Between two paragraphs the anchor is a blank line, and a blank line prints
  // nothing — so the engine's honest answer for it is "nowhere" and the settle
  // did nothing at all going down, while it corrected going up. Ask about the
  // first line below that can print instead. See `firstInkLine`.
  const doc = view.state.doc;
  const asking = firstInkLine(line.number, doc.lines, (n) => doc.line(n).text);
  // The exact answer is already on this client. Every page the last compile drew
  // came back with its printed lines and their baselines, so the settle is a
  // lookup here rather than a compile there. That is what makes it land at
  // `syncSettleMs` instead of whenever the engine has finished re-laying out the
  // whole sefer — and a correction that arrives a second late is a jump no
  // matter how well it is aimed. See `spotOfLine`.
  const spot = spotOfLine(currentPageText(), asking + offset);
  let at: PagePoint | null = spot ? { page: spot.page, x_pt: 0, y_pt: spot.y } : null;
  // A line the on-screen table cannot place — nothing has compiled yet, or the
  // text changed since the pages were drawn — falls back to asking, as before.
  if (!at) {
    at =
      (await runtime.backend
        .reveal(
          body,
          docConfig(),
          { line: asking + offset, column: 1 },
          docs.requestAssets(runtime.currentDoc?.assets ?? []),
        )
        // A line that prints nothing — a comment, a `#הגדרות_*` line, a fold's
        // marker — is not an error and not worth a word in the status bar. The
        // estimate stands, which is what it is for.
        .catch(() => []))[0] ?? null;
  }
  const box = at ? pageBox(pages[at.page]) : null;
  if (!at || !box) return;
  // Somebody started scrolling while the compiler was thinking. Their gesture
  // wins: a preview that jumps a second after you have moved on is worse than
  // one that is a few pixels out.
  if (floorAgainst(from.id) || exactHeld(to.id)) return;
  const node = host.querySelector<HTMLElement>(`.page[data-page="${at.page}"]`);
  if (!node || node.hidden) return;
  const spotPx = pixelInPage(at, node.getBoundingClientRect(), box);
  const y = pageTopInScroller(host, node) + spotPx.y - mp * host.clientHeight;
  // At either end the settle answers with the endpoint the follow already chose,
  // so the two never disagree there. See `endOfScroller`.
  const end = endOfScroller(view.scrollDOM.scrollTop, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight, view.documentPadding.top);
  const want =
    end === "bottom" ? host.scrollHeight - host.clientHeight : end === "top" ? 0 : clampScroll(y, host);
  // The settle is a glide, not a jump: a correction of a few hundred pixels
  // arriving whole would read as the jerk the report was about. Eased over
  // `GLIDE_MS`, interrupted the moment the writer touches a pane again.
  glideTo(to.id, host, want);
}

/** How long a settle takes to land once it knows where to go. */
const GLIDE_MS = 200;

/** A correction this small is not worth a glide: the eye cannot see it. */
const GLIDE_MIN = 6;

/**
 * The glide each pane is in the middle of, by pane.
 *
 * One frame for the whole window was one glide for the whole window: two
 * previews of one source settle at the same moment, the second glide cancelled
 * the first, and one preview landed where the compiler said while the other
 * stayed on its estimate — pages apart on a long sefer, with nothing moving to
 * say so (#163).
 */
const glides = new Map<string, number>();

/**
 * Stop a settle glide — somebody has taken the pane, or booked a new follow.
 *
 * Every glide when no pane is named: a hand on the window, or a newer follow,
 * outranks all of them. One pane's when it is: a pane's new glide replaces its
 * own old one and nobody else's.
 */
function cancelGlide(paneId?: string) {
  if (paneId === undefined) {
    for (const frame of glides.values()) cancelAnimationFrame(frame);
    glides.clear();
    return;
  }
  const frame = glides.get(paneId);
  if (frame === undefined) return;
  cancelAnimationFrame(frame);
  glides.delete(paneId);
}

/**
 * Put a pane where the compiler says it belongs, as a glide rather than a jump.
 *
 * The estimate is on-screen by the time the hand stops, so the correction is
 * the difference between where the map's line-height model put things and where
 * the compiler did — a page break, a note band or a fold makes that tens to
 * hundreds of pixels on a long sefer. Applied whole it is the visible jerk
 * mid-settle; applied as an ease-in-out over `GLIDE_MS` it reads as the pane
 * settling beside the gesture, which is what it is.
 */
export function glideTo(paneId: string, host: HTMLElement, want: number) {
  if (exactHeld(paneId)) return;
  cancelGlide(paneId);
  const from = host.scrollTop;
  const delta = want - from;
  // Already there, or a hairline: a 200ms glide for four pixels is a preview
  // that drifts for no reason.
  if (Math.abs(delta) < GLIDE_MIN) {
    if (Math.abs(delta) >= 1) {
      host.scrollTop = want;
      scrollWritten.set(paneId, host.scrollTop);
    }
    return;
  }
  const t0 = performance.now();
  const step = (now: number) => {
    const k = Math.min(1, (now - t0) / GLIDE_MS);
    // Ease-in-out: the correction leaves the estimate's position without a
    // visible start and arrives without a visible stop. The curve lives in
    // `scrollmap` so it can be asserted as arithmetic rather than felt for.
    host.scrollTop = from + delta * glideEase(k);
    // Record what we wrote this frame, so the scroll event it provokes is
    // recognised as an echo rather than a person. Same as the single write
    // before it.
    scrollWritten.set(paneId, host.scrollTop);
    if (k < 1) glides.set(paneId, requestAnimationFrame(step));
    else glides.delete(paneId);
  };
  glides.set(paneId, requestAnimationFrame(step));
}

/**
 * Move a linked pane to where its partner is, in the currency each understands.
 *
 * Two source panes, or two previews, are the same kind of thing and follow each
 * other by fraction. A source and a preview are not, and go through the printed
 * map in `scrollmap.ts` for the reason that module exists: a fraction of the
 * source's pixels is not a fraction of the printed pixels in any document with
 * comments or folds in it.
 */
export function syncLinkedScroll(
  from: panes.Leaf,
  to: panes.Leaf,
  top: number,
  target: HTMLElement,
  dir: -1 | 0 | 1 = 0,
) {
  // Aligned: the follower has been padded so each note stands level with its
  // marker (`realignNotes`), and the two scroll as one page — pixel for pixel.
  if (alignedPair(from, to)) {
    target.scrollTop = clampScroll(top, target);
    return;
  }
  // A list of notes is not a proportion of anything: its pixels are the bodies
  // and none of the text between them. Linked to one, the other side is met at
  // the *note* — the leader's point goes to the first note marked at or after
  // it, and a note at the top of the list brings its marker to the leader.
  const listTo = notesListOf(to.id);
  const listFrom = notesListOf(from.id);
  if (listTo && !listFrom) {
    const view = panestate.paneViewOf(to.id)!;
    const pos = leaderPos(from, top, matchFraction(dir), view.state.doc);
    // A deferred note's marker is in the prose while its body is at the end of
    // the file, so the pieces' markers are not in the order the pieces are.
    // Take the first note marked at or after the leader's point by marker
    // position, and the last marker in the file when none is after it.
    const pieces = listTo.pieces!;
    let i = -1;
    for (let k = 0; k < pieces.length; k++) {
      const m = pieces[k].marker;
      if (m >= pos && (i < 0 || m < pieces[i].marker)) i = k;
    }
    if (i < 0) {
      i = 0;
      for (let k = 1; k < pieces.length; k++) if (pieces[k].marker > pieces[i].marker) i = k;
    }
    target.scrollTop = clampScroll(pieceTop(view, listTo, i) - matchFraction(dir) * target.clientHeight, target);
    return;
  }
  if (listFrom && !listTo) {
    const view = panestate.paneViewOf(from.id)!;
    const mp = matchFraction(dir);
    const at = view.lineBlockAtHeight(top + mp * view.scrollDOM.clientHeight).from;
    const piece = caretPiece(listFrom, at) ?? listFrom.pieces!.find((p) => p.to >= at) ?? listFrom.pieces![listFrom.pieces!.length - 1];
    if (panes.drawn(to) === "source") {
      const toView = panestate.paneViewOf(to.id)!;
      target.scrollTop = clampScroll(toView.lineBlockAt(piece.marker).top - mp * target.clientHeight, target);
    } else {
      const frac = fractionAtLine(printedMap(), view.state.doc.lineAt(piece.marker).number - 1);
      target.scrollTop = clampScroll(frac * target.scrollHeight - mp * target.clientHeight, target);
    }
    return;
  }
  const fromEmitted = panes.drawn(from) === "emitted";
  const toEmitted = panes.drawn(to) === "emitted";
  if (toEmitted && !fromEmitted) {
    const emap = hostMap(target);
    if (!emap || !emap.sourceLines.length) return;
    const mp = matchFraction(dir);
    let engineLine: number;
    if (panes.drawn(from) === "source") {
      const view = panestate.paneViewOf(from.id)!;
      const anchorY = top + mp * view.scrollDOM.clientHeight;
      const block = view.lineBlockAtHeight(anchorY);
      engineLine = view.state.doc.lineAt(block.from).number + preambleOffset();
    } else {
      const host = panestate.paneHostOf(from.id)!;
      const frac = (top + mp * host.clientHeight) / Math.max(1, host.scrollHeight);
      engineLine = lineAtFraction(printedMap(), frac) + 1 + preambleOffset();
    }
    const line = emittedLineForSourceLine(emap.sourceLines, engineLine);
    target.scrollTop = clampScroll(line * emittedLineHeight(target) - mp * target.clientHeight, target);
    return;
  }
  if (fromEmitted && !toEmitted) {
    const fromHost = panestate.paneHostOf(from.id)!;
    const emap = hostMap(fromHost);
    if (!emap || !emap.sourceLines.length) return;
    const mp = matchFraction(dir);
    const line = Math.max(
      0,
      Math.min(
        emap.sourceLines.length - 1,
        Math.floor((top + mp * fromHost.clientHeight) / emittedLineHeight(fromHost)),
      ),
    );
    const engineLine = emap.sourceLines[line];
    if (panes.drawn(to) === "source") {
      const view = panestate.paneViewOf(to.id)!;
      const docLine = Math.max(1, Math.min(view.state.doc.lines, engineLine - preambleOffset()));
      const block = view.lineBlockAt(view.state.doc.line(docLine).from);
      target.scrollTop = clampScroll(block.top - mp * target.clientHeight, target);
    } else {
      const frac = (line + 0.5) / Math.max(1, emap.sourceLines.length);
      target.scrollTop = clampScroll(frac * target.scrollHeight - mp * target.clientHeight, target);
    }
    return;
  }
  if (panes.drawn(from) === panes.drawn(to)) {
    const src = panes.drawn(from) === "source" ? panestate.paneViewOf(from.id)!.scrollDOM : panestate.paneHostOf(from.id)!;
    // The scrollable range, not the content height: a pane's bottom is
    // `scrollHeight - clientHeight`, and two panes of one text at different
    // heights only agree on which fraction of the range they are at. Using
    // content height alone left the follower short of its own bottom by the
    // difference in viewport heights.
    const srcMax = Math.max(0, src.scrollHeight - src.clientHeight);
    const targetMax = Math.max(0, target.scrollHeight - target.clientHeight);
    const frac = srcMax > 0 ? Math.min(1, Math.max(0, top / srcMax)) : 0;
    target.scrollTop = frac * targetMax;
    return;
  }
  // Where the two panes line up — the top, middle or bottom of the viewport.
  // The line at this point of one side is put at the same point of the other,
  // so a writer who sets it to the middle watches the line they are on stay put
  // in both panes rather than at the very top edge.
  const mp = matchFraction(dir);
  if (panes.drawn(from) === "source") {
    const view = panestate.paneViewOf(from.id)!;
    // The two ends, where a proportion is not an answer at all: the last
    // screenful of a source is lines and the last screenful of a preview is lines
    // plus a page's foot and the pane's padding. Clamped rather than mapped, so
    // the bottom of the sefer is the bottom of the pages.
    const end = endOfScroller(top, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight, view.documentPadding.top);
    if (end) {
      target.scrollTop = end === "bottom" ? target.scrollHeight - target.clientHeight : 0;
      return;
    }
    // The point `mp` down the source viewport, in document pixels.
    const anchorY = top + mp * view.scrollDOM.clientHeight;
    // The printed fraction of *that pixel* — not of the line it lands in. The
    // map answers per line, so a raw `fractionAtLine` moves the preview only when
    // the anchor crosses a line boundary and holds it still in between, which is
    // the "does not scroll smoothly at all" the report was about: the preview
    // jumps a line's worth at a time. Interpolating between this line's fraction
    // and the next by how far the anchor is *through* the line's height makes the
    // follow continuous.
    const block = view.lineBlockAtHeight(anchorY);
    const lineNo = view.state.doc.lineAt(block.from).number - 1;
    const within = withinBlock(anchorY, block);
    const map = printedMap();
    const frac = interpolateAcrossLine(map, lineNo, within);
    target.scrollTop = clampScroll(frac * target.scrollHeight - mp * target.clientHeight, target);
  } else {
    const host = panestate.paneHostOf(from.id)!;
    const view = panestate.paneViewOf(to.id)!;
    // The ends are clamped here too. A fraction of the preview's content is
    // never 1 at the bottom — the last screenful is still inside scrollHeight —
    // so scrolling the preview to its end used to leave the source short of
    // its own end, and scrolling up left it short of the top by the same
    // amount. Read the range, not the content.
    const end = endOfScroller(top, Math.max(0, host.scrollHeight - host.clientHeight));
    if (end) {
      target.scrollTop = end === "bottom" ? target.scrollHeight - target.clientHeight : 0;
      return;
    }
    const map = printedMap();
    const frac = (top + mp * host.clientHeight) / Math.max(1, host.scrollHeight);
    // The line the fraction reaches, and how far past that line's own printed
    // fraction it is — the same interpolation the other way, so scrolling the
    // preview glides the source rather than snapping it one line at a time.
    const lineNo = lineAtFraction(map, frac);
    const g0 = fractionAtLine(map, lineNo);
    const g1 = fractionAtLine(map, lineNo + 1);
    const within = g1 > g0 ? clamp01((frac - g0) / (g1 - g0)) : 0;
    const doc = view.state.doc;
    const block = view.lineBlockAt(doc.line(Math.max(1, Math.min(lineNo + 1, doc.lines))).from);
    const sourceY = block.top + within * block.height;
    target.scrollTop = clampScroll(sourceY - mp * target.clientHeight, target);
  }
}

/** The list of notes pane `id` shows, or `null` when it shows anything else. */
function notesListOf(id: string): Span | null {
  const span = panestate.paneNarrow(id);
  return span?.kind === "notes" && span.pieces?.length ? span : null;
}

/** Whether one of the two follows the other in the `aligned` mode. */
function alignedPair(a: panes.Leaf, b: panes.Leaf): boolean {
  const on = (f: panes.Leaf, l: panes.Leaf) => f.link.mode === "aligned" && f.link.leader === l.id;
  return on(a, b) || on(b, a);
}

/** The panes whose alignment must be measured again, on the next frame. */
const realignBooked = new Set<string>();
let realignFrame = 0;

/**
 * What an editor's update means for the lists of notes around it.
 *
 * The caret moved: its note lights, and comes into view (`followCaretInNotes`).
 * The text or the geometry changed: every aligned list this pane leads, and
 * this pane itself when it is one, is measured again on the next frame — the
 * pads are pixels, and pixels change with every wrap.
 */
export function followNotes(u: ViewUpdate): void {
  // **After the mirror, when the text changed too.** This listener runs inside
  // the leader's own update, and `mirrorChange` hands the change to the lists
  // only once that update is done — so a caret sent from here is a position in
  // a document the lists do not have yet. Typing at the very end of the body
  // made it one past their end, the mirrored change then failed to map it, the
  // list kept the old text, and the next keystroke crashed the editor with
  // "Applying change set to a document with the wrong length". A microtask
  // runs once the whole dispatch, mirror included, has returned.
  if (u.selectionSet) {
    const sent = u.transactions.some((tr) => tr.annotation(goneToNote));
    if (u.docChanged) queueMicrotask(() => followCaretInNotes(u.view, false));
    else followCaretInNotes(u.view, !sent);
    if (!u.docChanged && u.transactions.some((tr) => tr.isUserEvent("select"))) goToNoteInLeader(u.view);
  }
  if (!u.docChanged && !u.geometryChanged && !u.viewportChanged) return;
  const id = [...panestate.paneViewEntries()].find(([, v]) => v === u.view)?.[0];
  if (!id) return;
  const me = panes.find(panestate.paneTree, id);
  if (me?.link.mode === "aligned") bookRealign(id);
  for (const f of panes.followers(panestate.paneTree, id)) if (f.link.mode === "aligned") bookRealign(f.id);
}

/**
 * A box was drawn, or its link changed: tell a list of notes where its
 * leader's caret is, and pad it level with the leader — or drop the pads, when
 * it is not aligned any more.
 */
export function linkChanged(id: string, view: EditorView): void {
  const box = panes.find(panestate.paneTree, id);
  const lead = panes.leaderOf(panestate.paneTree, id);
  const leadView = lead && panestate.paneViewOf(lead.id);
  const effects = [];
  if (leadView) effects.push(setLeaderCaret.of(leadView.state.selection.main.head));
  const aligned = box?.link.mode === "aligned";
  if (!aligned && (view.state.field(alignPads, false)?.length ?? 0) > 0) effects.push(setAlignPads.of([]));
  if (effects.length) view.dispatch({ effects });
  if (aligned) bookRealign(id);
}

/** Measure an aligned list again on the next frame — after it opens, or anything moved. */
function bookRealign(id: string): void {
  realignBooked.add(id);
  if (realignFrame) return;
  realignFrame = requestAnimationFrame(() => {
    realignFrame = 0;
    const ids = [...realignBooked];
    realignBooked.clear();
    for (const box of ids) realignNotes(box);
  });
}

/**
 * Pad an aligned list of notes so each header stands level with its marker in
 * the box it follows.
 *
 * Greedy, top to bottom: a note can only be pushed down, never pulled up, so a
 * note whose marker is above the end of the note before it starts right after
 * that note — two notes on one line of the body stack, the way they would on
 * a page's margin. `natural` is where a header would stand with no pads at
 * all; the pads already drawn are taken off before measuring, so measuring
 * twice gives the same answer and the second dispatch never happens.
 */
function realignNotes(boxId: string): void {
  const box = panes.find(panestate.paneTree, boxId);
  const view = panestate.paneViewOf(boxId);
  const leadLeaf = box && panes.leaderOf(panestate.paneTree, boxId);
  const lead = leadLeaf && panestate.paneViewOf(leadLeaf.id);
  const list = notesListOf(boxId);
  if (!box || box.link.mode !== "aligned" || !view || !lead || !list) return;
  const now = view.state.field(alignPads, false) ?? [];
  const next: number[] = [];
  let before = 0;
  let extra = 0;
  list.pieces!.forEach((p, i) => {
    const natural = pieceTop(view, list, i) - before;
    before += now[i] ?? 0;
    const pad = Math.max(0, Math.round(lead.lineBlockAt(Math.min(p.marker, lead.state.doc.length)).top - (natural + extra)));
    next.push(pad);
    extra += pad;
  });
  if (next.length === now.length && next.every((v, i) => Math.abs(v - (now[i] ?? 0)) <= 1)) return;
  view.dispatch({ effects: setAlignPads.of(next) });
}

/** The document position at the match point of a leader scrolled to `top`. */
function leaderPos(from: panes.Leaf, top: number, mp: number, doc: { lines: number; line(n: number): { from: number } }): number {
  if (panes.drawn(from) === "source") {
    const view = panestate.paneViewOf(from.id)!;
    return view.lineBlockAtHeight(top + mp * view.scrollDOM.clientHeight).from;
  }
  const host = panestate.paneHostOf(from.id)!;
  const lineNo = lineAtFraction(printedMap(), (top + mp * host.clientHeight) / Math.max(1, host.scrollHeight));
  return doc.line(Math.max(1, Math.min(lineNo + 1, doc.lines))).from;
}

/** Where the header of `list`'s piece `i` begins, in the box's own pixels. */
function pieceTop(view: EditorView, list: Span, i: number): number {
  const pieces = list.pieces!;
  return view.lineBlockAt(headerAt(view.state.doc, i ? pieces[i - 1].to : 0, pieces[i].from)).top;
}

/** Marks a caret move in a leader that a click in one of its lists of notes made. */
const goneToNote = Annotation.define<boolean>();

/**
 * A note was pointed at in a list of notes: take its leader to the note's
 * marker, caret just after the chip and the chip lit, so a click on a note in
 * the box is a way to *go to* it, as it is in every apparatus that pairs notes
 * with text.
 *
 * Deferred to a microtask: this runs inside the list's own update, and the
 * leader's caret moving sends the list its new caret straight back
 * (`followCaretInNotes`), which CodeMirror refuses mid-update.
 */
function goToNoteInLeader(list: EditorView): void {
  const id = [...panestate.paneViewEntries()].find(([, v]) => v === list)?.[0];
  if (!id || panestate.paneNarrow(id)?.kind !== "notes") return;
  const piece = currentNote(list.state);
  const lead = panes.leaderOf(panestate.paneTree, id);
  const leader = lead && panestate.paneViewOf(lead.id);
  if (!piece || !leader) return;
  queueMicrotask(() => {
    const doc = leader.state.doc;
    // One past the marker's call, and the caret just there: beside the chip,
    // never inside it. For an inline note this is one past its body too; a
    // deferred note's body lives at the end of the file, and its marker is the
    // chip in the body, so the caret goes to the marker and not to the body.
    const end = Math.min(doc.length, piece.markerTo);
    const from = Math.min(piece.marker, end);
    leader.dispatch({
      selection: { anchor: end },
      effects: [EditorView.scrollIntoView(end, { y: "center" }), setLitNote.of({ from, to: end })],
      annotations: goneToNote.of(true),
    });
  });
}

/**
 * Tell every list of notes following `leader` where the leader's caret is, so
 * the note it is in is highlighted there — and, when the caret moved without
 * typing, bring that note into view.
 */
function followCaretInNotes(leader: EditorView, scroll: boolean): void {
  const id = [...panestate.paneViewEntries()].find(([, v]) => v === leader)?.[0];
  if (!id) return;
  const head = leader.state.selection.main.head;
  for (const f of panes.followers(panestate.paneTree, id)) {
    const view = panestate.paneViewOf(f.id);
    // Any list, empty ones too: a list anchored on the caret is empty until the
    // caret is in a note, and has to hear that it now is.
    if (!view || panestate.paneNarrow(f.id)?.kind !== "notes") continue;
    // Only when it is news. Typing moves the caret a list holds along with
    // the text (`leaderCaret` is mapped through the mirrored change), so after
    // a keystroke the list has this caret already — and an update that changes
    // nothing still has CodeMirror walk every range the list hides, which is
    // most of the document, a second time for the one keystroke.
    if (view.state.field(leaderCaret, false) !== head || view.state.field(ownPick, false) != null) {
      view.dispatch({ effects: setLeaderCaret.of(head) });
    }
    const list = notesListOf(f.id);
    const piece = scroll ? notePieceNear(list, head, view.state.doc) : null;
    // An aligned list is already level with the leader; scrolling it to the
    // caret would be the one thing that breaks that.
    if (!piece || settings.followCaret === false || f.link.mode === "aligned") continue;
    const y = clampScroll(pieceTop(view, list!, list!.pieces!.indexOf(piece)) - matchFraction() * view.scrollDOM.clientHeight, view.scrollDOM);
    scrollFloor = { pane: "caret", until: performance.now() + SCROLL_FLOOR_MS, wrote: [f.id] };
    scrollWritten.set(f.id, y);
    view.scrollDOM.scrollTop = y;
  }
}

export const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

export const clampScroll = (y: number, el: HTMLElement) =>
  Math.max(0, Math.min(y, el.scrollHeight - el.clientHeight));

/**
 * Where a child stands in its scroller's content coordinates.
 *
 * `offsetTop` is relative to the nearest *positioned* ancestor, which here is
 * the pane (`.pane { position: relative }`), not the scrolling host inside it —
 * so it silently includes the pane's head strip. The rectangles cancel every
 * position above the scroller and leave only the distance the scroller itself
 * has moved.
 */
export function pageTopInScroller(host: HTMLElement, node: HTMLElement): number {
  return host.scrollTop + node.getBoundingClientRect().top - host.getBoundingClientRect().top;
}

/**
 * The scroll position that puts the last page's foot on the pane's foot.
 *
 * `scrollHeight - clientHeight` is the scroller's maximum and leaves its own
 * bottom padding and the last page's bottom margin below the fold, so the last
 * page stops short of the pane's foot by that trailing gap — and at a bottom
 * end the preview should agree with the source pane on the last page, not on
 * the invisible margin under it. Use the pane's full box height, not
 * `clientHeight`: a scrollbar inside the box is part of what the writer sees.
 */
export function previewBottom(host: HTMLElement): number {
  const pages = host.querySelectorAll<HTMLElement>(".page");
  const last = pages[pages.length - 1];
  const hr = host.getBoundingClientRect();
  if (!last || !hr.height) return Math.max(0, host.scrollHeight - host.clientHeight);
  const lr = last.getBoundingClientRect();
  const contentBottom = lr.bottom - hr.top + host.scrollTop;
  return clampScroll(contentBottom - hr.height, host);
}

/**
 * Where an exact reveal should land, with the source pane's own ends respected.
 *
 * The reveal asks the compiler where the line printed and puts that spot at the
 * pane's match point. When the caret's source pane is itself at one of its ends
 * — the first line, or the last — the exact spot would scroll the preview past
 * that same end: at the top, the first heading's own top margin is pushed out
 * of sight; at the bottom, scrolling to the scroller's very end leaves the last
 * page short of the pane's foot. The ends are not mapped, they are the ends of
 * both panes, the same rule `settleNow` applies.
 */
export function revealScroll(host: HTMLElement, want: number, src: EditorView | undefined): number {
  if (src) {
    const scroller = src.scrollDOM;
    const end = endOfScroller(
      scroller.scrollTop,
      scroller.scrollHeight - scroller.clientHeight,
      src.documentPadding.top,
    );
    if (end === "top") return 0;
  }
  // Never scroll past the point where the last page's foot is on the pane's
  // foot: beyond it the writer is looking at the trailing padding under the
  // document, not at anything the caret printed.
  return Math.min(clampScroll(want, host), previewBottom(host));
}

/**
 * Panes an exact reveal has just moved, and the time it stops answering to the
 * estimates around it.
 */
let exactHold: { ids: ReadonlySet<string>; until: number } | null = null;

/**
 * An exact reveal outranks the linked-scroll estimate and its settle.
 *
 * An outline click moves the source caret in the same gesture, and that fires
 * the linked-scroll machinery: its follow writes the preview a frame later and
 * books an exact settle behind it. When the reveal's own answer arrives in
 * between, whichever lands last wins — measured, the last heading stopped at
 * the scroller's very bottom one run and at the heading other another, and the
 * first heading at 109px or 0. An exact answer is not a guess to be corrected:
 * hold those panes briefly so the estimate and the settle stand aside while it
 * lands and its smooth scroll runs.
 */
export function holdExactScroll(paneIds: readonly string[], ms = 1200): void {
  if (!paneIds.length) return;
  for (const id of paneIds) {
    cancelGlide(id);
    const timer = settleTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      settleTimers.delete(id);
    }
  }
  exactHold = { ids: new Set(paneIds), until: performance.now() + ms };
  scrollFloor = { pane: "caret", until: performance.now() + ms, wrote: [...paneIds] };
}

/** Is an exact reveal standing in for the panes' own scroll just now? */
function exactHeld(_id: string, now = performance.now()): boolean {
  return exactHold !== null && now < exactHold.until;
}

/**
 * Move the preview to where the caret is — *"if the cursor is somewhere, that is
 * what should match."*
 *
 * Fired when the caret moves and nothing else, so it never fights a scroll: a
 * held arrow key or a click brings the preview to the caret's line, but dragging
 * the scrollbar does not, because dragging does not move the caret. Cheap on
 * purpose — it reads the printed map, not the compiler, so it costs nothing and
 * is safe to run on every cursor move. The exact, glyph-level answer is the
 * click-to-reveal, which is worth the layout because a click asks for it.
 *
 * Every preview that scrolls with the caret's source is moved, each to the same
 * printed fraction in its own pixels. See `followedPreviews`.
 */
let caretFollowTimer = 0;

/** Every box that follows `id`, directly or through a chain, `id` included. */
function followerGroup(tree: panes.PaneNode, id: string): Set<string> {
  return new Set([id, ...panes.followersDeep(tree, id).map((p) => p.id)]);
}

/**
 * The previews the caret is followed in: none, one, or several.
 *
 * The answer comes from the pane tree, not the DOM. A `.preview-host` count and
 * a `length !== 1` guard read as caution and was a bug: a window with two
 * previews, one following and one not, has two hosts, so the linked preview
 * silently stopped following — and a preview that does not scroll looks exactly
 * like one that is already where it should be (#197).
 *
 * A preview is *linked* or it is not, and `panes` states that per leaf. One
 * linked preview is followed, as it always was. With more than one (#163) the
 * tree alone cannot say which, but the caret can: it stands in one source pane,
 * and the previews that scroll with *that* pane — its followers, and theirs —
 * are previews of what is being typed. All of them follow, so two previews of
 * one source stay in step; a preview linked to some other source keeps to its
 * own. With no caret pane to ask about there is nothing to go on, and the
 * answer is none rather than a guess.
 *
 * The hosts are then looked up by pane id, which is the same pairing
 * `panehost.ts` writes when it renders the leaf (`pane-host-${pane.id}`).
 */
export function followedPreviews(tree: panes.PaneNode, caretPane: string | null): panes.Leaf[] {
  const linked = panes.leaves(tree).filter((l) => panes.drawn(l) === "preview" && panes.leaderOf(tree, l.id) !== undefined);
  // With a caret pane to ask about, only the previews that scroll with it are
  // the ones showing what is being typed — a single preview belonging to the
  // other source is still somebody else's. Without one (or with a stale id),
  // one linked preview keeps the historical behaviour; several cannot say
  // which, so none is the only honest answer.
  if (caretPane && panes.find(tree, caretPane)) {
    const group = followerGroup(tree, caretPane);
    return linked.filter((l) => group.has(l.id));
  }
  return linked.length <= 1 ? linked : [];
}

function followedPreviewHosts(): HTMLElement[] {
  return followedPreviews(panestate.paneTree, panestate.focusedPane)
    .map((pane) => document.getElementById(`pane-host-${pane.id}`))
    .filter((host): host is HTMLElement => !!host);
}

function followedEmittedHosts(): HTMLElement[] {
  const tree = panestate.paneTree;
  const linked = panes
    .leaves(tree)
    .filter((l) => panes.drawn(l) === "emitted" && panes.leaderOf(tree, l.id) !== undefined);
  if (!linked.length) return [];
  let chosen = linked;
  if (linked.length > 1) {
    if (!panestate.focusedPane || !panes.find(tree, panestate.focusedPane)) return [];
    const group = followerGroup(tree, panestate.focusedPane);
    chosen = linked.filter((l) => group.has(l.id));
  }
  return chosen
    .map((pane) => document.getElementById(`pane-host-${pane.id}`))
    .filter((host): host is HTMLElement => !!host);
}

function emittedLineHeight(host: HTMLElement): number {
  const first = host.querySelector<HTMLElement>(".emitted-line");
  return first?.getBoundingClientRect().height || 18;
}

/** The source box a box follows, directly or up its chain, when it follows one. */
export function sourceLeaderOf(id: string): panes.Leaf | undefined {
  return panes.leaders(panestate.paneTree, id).find((l) => panes.drawn(l) === "source");
}

/** Put the writer's caret at the document line an emitted line came from (#271). */
export function jumpToSourceOffset(offset: number, fromPaneId?: string): void {
  const pane = fromPaneId ? panes.find(panestate.paneTree, fromPaneId) : undefined;
  const lead = pane ? sourceLeaderOf(pane.id) : undefined;
  const view = (lead && panestate.paneViewOf(lead.id)) || runtime.view;
  if (!view) return;
  const screen = exportBody();
  const engineLine = screen.body.slice(0, Math.max(0, Math.min(offset, screen.body.length))).split("\n").length;
  const docLine = lineInDocument(engineLine, screen.offset);
  if (docLine == null) return;
  const line = Math.max(1, Math.min(docLine, view.state.doc.lines));
  const pos = view.state.doc.line(line).from;
  claimFloor(fromPaneId ?? "");
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  view.focus();
}

/**
 * Where source line LINE prints in HOST, or null when the engine has not said.
 *
 * `pages_text` carries each printed line's baseline in points and its source
 * line; the page element gives the scale and position on screen. `null` falls
 * back to the printed-character share so a document that has not compiled yet
 * still follows something (#402).
 */
function lineTopInPreview(host: HTMLElement, line: number): number | null {
  const pages = currentPages();
  const text = currentPageText();
  if (!pages.length || !text.length) return null;
  // PrintedLine.line is 1-based and counts the custom-command preamble too;
  // a blank source line prints nothing, so ask the next line that can.
  const doc = runtime.view?.state.doc;
  const asking = doc ? firstInkLine(line + 1, doc.lines, (n) => doc.line(n).text) : line + 1;
  const want = asking + preambleOffset();
  for (let i = 0; i < text.length; i++) {
    const hit = text[i].find((p) => p.file == null && p.line === want);
    if (!hit) continue;
    const box = pageBox(pages[i]);
    const page = host.querySelector<HTMLElement>(`.page[data-page="${i}"]`);
    if (!box || !box.height || !page) return null;
    const pr = page.getBoundingClientRect();
    const hr = host.getBoundingClientRect();
    if (!pr.height) return null;
    const pageTop = host.scrollTop + pr.top - hr.top;
    const y = (hit.y / box.height) * pr.height;
    return clampScroll(pageTop + y - matchFraction() * host.clientHeight, host);
  }
  return null;
}

export function followCaretInPreview() {
  if (settings.followCaret === false) return;
  clearTimeout(caretFollowTimer);
  caretFollowTimer = window.setTimeout(() => {
    // An exact reveal is answering this caret's move: the line-fraction
    // estimate is not just deferred, it is superseded, and running it after
    // the reveal lands would drag the preview off the compiler's spot.
    if (exactHold !== null && performance.now() < exactHold.until) return;
    // Not while a pane is being scrolled by hand: that is the writer reading
    // somewhere the caret is not, and yanking the preview back is the opposite
    // of help.
    // A floor is a claim that somebody *else* is writing this pane right now —
    // a linked scroll, usually. Dropping the follow outright used to leave the
    // preview at whatever that other writer chose, which is a mirror rather than
    // an answer; re-arming costs one more timer and lands the exact position once
    // the claim expires (#211).
    if (scrollFloor && performance.now() < scrollFloor.until) {
      caretFollowTimer = window.setTimeout(() => followCaretInPreview(), 60);
      return;
    }
    const hosts = followedPreviewHosts();
    const emittedHosts = followedEmittedHosts();
    if (!hosts.length && !emittedHosts.length) return;
    const view = runtime.view;
    if (!view) return;
    // Select All puts the head at the end of the document; that is not a caret
    // moving somewhere to read, and following it threw the preview to the last
    // page (#403). A selection that spans the whole text leaves the preview
    // where it was.
    const sel = view.state.selection.main;
    if (!sel.empty && sel.from === 0 && sel.to === view.state.doc.length) return;
    const head = sel.head;
    const lineNo = view.state.doc.lineAt(head).number - 1;
    const caretLine = lineNo + 1;
    const map = printedMap();
    // Interpolate between this line and the next by how far down the line
    // block the caret *visually* sits — the same currency `syncLinkedScroll`
    // interpolates in. The first cut of this used the caret's character offset
    // within the line (`(head - block.from) / block.length`), which is a
    // horizontal quantity: typing along a line walked the preview toward the
    // next printed line, and a caret at the end of the document — the maximum
    // offset — pinned every short document to its bottom. The visual y of the
    // caret is what a fraction of a line has anything to do with, and the
    // helper is one function both callers share so this cannot drift apart
    // again. #119.
    //
    // Also avoids jumping to the bottom when the caret is at the end of a
    // short document: a visual y near the top of the last line keeps the
    // fraction at that line's own prefix, and `clampScroll` bounds the rest.
    const block = view.lineBlockAt(head);
    const coords = view.coordsAtPos(head);
    // `coordsAtPos` answers on the screen and `lineBlockAt` in the document:
    // the caret's y is taken into the document before the two are compared.
    // Compared raw, the editor's own distance from the top of the window was
    // most of a line block, and `within` clamped to 1 for every line near the top.
    const within = coords ? withinBlock(coords.top - view.documentTop, block) : 0;
    const frac = interpolateAcrossLine(map, lineNo, within);
    const mp = matchFraction();
    // Claim the floor and record each write so a preview's own scroll event —
    // which the assignment provokes — is recognised as an echo rather than a
    // person, the same way `bookLinkedScroll` does. `wirePaneScroll` keys on the
    // pane id, which is the host's element id with its prefix removed.
    //
    // One fraction, and each preview's own pixels: two previews of one source
    // differ in height and zoom, so the same `scrollTop` would be two different
    // places in the sefer.
    const wrote = [...hosts, ...emittedHosts].map((host) => host.id.replace("pane-host-", ""));
    scrollFloor = { pane: "caret", until: performance.now() + SCROLL_FLOOR_MS, wrote };
    hosts.forEach((host, i) => {
      const placed = lineTopInPreview(host, lineNo);
      const at = placed ?? clampScroll(frac * host.scrollHeight - mp * host.clientHeight, host);
      scrollWritten.set(wrote[i], at);
      host.scrollTop = at;
    });
    emittedHosts.forEach((host, j) => {
      const emap = hostMap(host);
      if (!emap || !emap.sourceLines.length) return;
      const engineLine = caretLine + preambleOffset();
      const line = emittedLineForSourceLine(emap.sourceLines, engineLine);
      const at = clampScroll(line * emittedLineHeight(host) - mp * host.clientHeight, host);
      const id = wrote[hosts.length + j];
      scrollWritten.set(id, at);
      host.scrollTop = at;
    });
  }, 100);
}

/**
 * Where two linked panes line up, for a movement in this direction.
 *
 * `direction` — the default — is the report: *"scrolling down should match
 * top-to-top, scrolling up should match bottom-to-bottom"*. Going down, the
 * line the reader wants is the one arriving at the top of the pane; coming
 * back, it is the one arriving at the bottom. A fixed anchor is wrong in one of
 * the two directions by half a viewport, every time.
 *
 * `dir` is `+1` down, `-1` up, `0` when nobody is moving — a caret follow or a
 * click, which have no direction and take the middle.
 */
export function matchFraction(dir: -1 | 0 | 1 = 0): number {
  return anchorFor(settings.syncMatch, dir);
}

/**
 * The printed-character prefix sum for the document as it stands.
 *
 * Rebuilt lazily and cached against the document's length and its first
 * changed-marker, because it is a full pass over the text and the thing that
 * asks for it is a scroll event. Invalidated by `invalidateScrollMap`, which
 * the update listener calls on every document change — one comparison per
 * keystroke, one rebuild per scroll after a change.
 */
let scrollPrefix: number[] | null = null;

export function invalidateScrollMap() {
  scrollPrefix = null;
}

function printedMap(): number[] {
  if (!scrollPrefix) scrollPrefix = printedPrefix(docTextOf(runtime.view.state.doc));
  return scrollPrefix;
}
/** Record what we wrote into a pane's scroller, so the event that comes
 * back is recognised as an echo rather than as a person scrolling. */
export function noteScrollWrite(id: string, top: number): void {
  scrollWritten.set(id, top);
}

/** Somebody claims the scroll floor outside a scroll event: a click in the
 * preview has just moved the caret, and the follow it would provoke is the
 * one thing that should not steer. */
export function claimFloor(pane: string): void {
  scrollFloor = { pane, until: performance.now() + SCROLL_FLOOR_MS };
}

/** A click in the source has asked for the exact reveal, so the cheap
 * caret-follow it would otherwise double is cancelled, not rescheduled. */
export function cancelCaretFollow(): void {
  clearTimeout(caretFollowTimer);
}
