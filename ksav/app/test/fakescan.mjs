// A stand-in for the engine's stateful `scan` answer in unit tests (#238, #443).
//
// The app's scan is the engine's: an edit answers with the changed window, and
// the view splices it onto the scan it held (`spans.ts::applyScanEdit`). The
// node suite has no engine, so a test that wants a scan to be *an edit of* the
// scan before it — which is what the incremental drawing and the incremental
// note list read (`spans.ts::editBetween`) — asks for one here. The answer is
// the same line-window rule `scanincremental.test.mjs` drives the fake engine
// with: the window is the lines the edit touched, when no fact of the old scan
// crosses them, and the whole document otherwise.

import { applyScanEdit, scan, scanFromScratch } from "../.tmp-test/spans.mjs";
import { serviceOf } from "../tools/scanwire.mjs";

/** The engine wire facts of a text, from a fresh scan of it. */
const wireOf = (text) => serviceOf(scanFromScratch(text));

/**
 * Record the engine's answer for `change` on `before` and install it for
 * `after`, so `scan(after)` is an edit of `scan(before)`. Null when the answer
 * cannot be spliced.
 */
export function installScanEdit(before, change, after) {
  const old = scan(before);
  if (!old || old.text !== before) return null;
  const { from, to, insert } = change;
  const oldWire = wireOf(before);
  const head = from === 0 ? 0 : before.lastIndexOf("\n", from - 1) + 1;
  const nl = before.indexOf("\n", to);
  const tail = nl < 0 ? before.length : nl + 1;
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
  if (!safe) {
    const fresh = scanFromScratch(after);
    return applyScanEdit(
      old,
      {
        changed: true,
        version: 1,
        text_length: after.length,
        head: 0,
        tail: before.length,
        shift: after.length - before.length,
        window: serviceOf(fresh),
        newText: after,
      },
      after,
    );
  }
  const winText = before.slice(head, from) + insert + before.slice(to, tail);
  const win = wireOf(winText);
  return applyScanEdit(
    old,
    { changed: true, version: 1, text_length: after.length, head, tail, shift, window: win, newText: after },
    after,
  );
}
