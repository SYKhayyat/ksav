// Dragging the separator between two panes: it ends, and then it stays ended.
//
// # The report
//
//   "separator was laggy and also stuck and my mouse stayed as the seperator
//    icon"
//
// The lag and the stick are one defect seen twice. `pointerup` is delivered to
// whatever is under the pointer when it happens, and during a drag that is a
// *pane* — this bar has moved out from under the pointer it is following. So the
// listener ran only when the release happened to land back on the six pixels it
// started on, and every other release left the drag running: from then on each
// mouse move resized the window, the preview re-laid out every page, and the bar
// chased the cursor so the resize arrow never went away.
//
// # Why this is a browser test
//
// The defect is in the DOM's event delivery — capture, cancellation, and what
// happens to a listener whose release never arrives. No assertion about a pure
// function can see any of it, and the fix (pointer capture, `pointercancel`,
// `blur`, one write per frame) is only correct if a real pointer agrees. So the
// drag is performed with `page.mouse`, which is the same input path a writer's
// hand takes.
//
// The last two assertions are the ones that would have caught it: move the
// pointer **after** the release, and require the panes not to move.

import { check, ok } from "./harness.mjs";
import { openApp } from "./pageserve.mjs";

/** The two flexes either side of the splitter, as the window has them now. */
const FRACS = () => {
  const bar = document.querySelector(".splitter");
  if (!bar) return null;
  const before = bar.previousElementSibling;
  const after = bar.nextElementSibling;
  return [getComputedStyle(before).flexGrow, getComputedStyle(after).flexGrow];
};

/** Was the drag left running? This is the stuck separator, as a fact. */
const DRAGGING = () => document.body.classList.contains("dragging-split");

async function drag(page, bar, dx) {
  const box = await bar.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  // Several moves, because a drag is a stream of them and the frame-coalescing
  // fix is about that stream rather than about one event.
  for (let i = 1; i <= 6; i++) await page.mouse.move(x + (dx * i) / 6, y);
  return { x, y };
}

export async function run() {
  const app = await openApp();
  if (app.skip) {
    console.log(`SKIPPED splitterdrag: ${app.skip}`);
    return;
  }
  const { page, close } = app;
  try {
    const bar = page.locator(".splitter").first();
    if (!(await bar.count())) {
      // One pane is the default for a document with no notes, so a second box is
      // opened the way a writer opens one: the `⊞` in the pane's strip, which
      // asks for a scope and then a mode. That is the only door to a split.
      await page.locator(".pane-btn", { hasText: "⊞" }).first().click();
      const scope = page.locator("[data-open-scope]").first();
      if (!(await scope.count())) {
        console.log("SKIPPED splitterdrag: the pane strip offers no second box");
        return;
      }
      await scope.click();
      await page.locator('[data-open-mode="source"]').first().click();
      await page.waitForSelector(".splitter");
    }

    const before = await page.evaluate(FRACS);
    ok("the window opens with a splitter between two panes", before !== null, JSON.stringify(before));

    const { x, y } = await drag(page, bar, 90);
    ok("the drag is marked while it is happening", await page.evaluate(DRAGGING));

    await page.mouse.up();
    ok("the release ends it, and the mark is gone", !(await page.evaluate(DRAGGING)));

    const dragged = await page.evaluate(FRACS);
    ok(
      "and the panes did move",
      dragged !== null && (dragged[0] !== before[0] || dragged[1] !== before[1]),
      `${JSON.stringify(before)} → ${JSON.stringify(dragged)}`,
    );

    // ------------------------------------------------ the stick
    //
    // Release, then keep moving: a drag that did not end resizes on every one of
    // these, which is the report's `painfully slow` — the whole preview laid out
    // again per mouse move.
    await page.mouse.move(x - 60, y);
    await page.mouse.move(x + 30, y + 20);
    await page.mouse.move(x - 200, y);
    check("moving after the release does not resize anything", await page.evaluate(FRACS), dragged);

    // ------------------------------------------------ a cancelled pointer
    //
    // The other way a drag ends without a release: the browser takes the pointer
    // away (a touch cancelled, a window manager stealing the drag). Same rule —
    // it has to stop, or the next move is a resize the writer never asked for.
    const again = page.locator(".splitter").first();
    const box = await again.boundingBox();
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 40, cy);
    await page.evaluate(() => {
      const bar = document.querySelector(".splitter");
      bar?.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1, bubbles: true }));
    });
    const atCancel = await page.evaluate(FRACS);
    ok("a cancelled pointer ends the drag", !(await page.evaluate(DRAGGING)));
    await page.mouse.move(cx - 120, cy);
    await page.mouse.up();
    check("and the panes stay where the cancel left them", await page.evaluate(FRACS), atCancel);
  } finally {
    await close();
  }
}
