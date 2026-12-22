// The word and letter count in the status bar.
//
// Its own module because switching documents and drawing the window both ask for
// it, and neither may import the other.

import { t } from "./i18n";
import { countsOf } from "./plaintext";
import * as runtime from "./runtime";
import { docTextOf } from "./spans";

function countNow() {
  const el = document.getElementById("wordcount");
  if (!el || !runtime.view) return;
  const { words, chars } = countsOf(docTextOf(runtime.view.state.doc));
  el.textContent = `${words} ${t("words")} · ${chars} ${t("chars")}`;
}

let countTimer: number | undefined;
const COUNT_DEBOUNCE_MS = 200;
/**
 * The count, on a short beat rather than on every keystroke.
 *
 * `plainText` runs the whole document through five regular expressions, and
 * this was called synchronously from the update listener: 1.9 ms per keystroke on
 * a 64 KB document, 6.4 ms on a 192 KB one, inside a frame budget of 16 ms that
 * prose mode and CodeMirror are also spending from. Nobody reads a word count at
 * sixty frames a second; a fifth of a second late it is still the same number,
 * and the keystroke it is late for is the one being typed.
 */
export function updateCounts() {
  clearTimeout(countTimer);
  countTimer = window.setTimeout(countNow, COUNT_DEBOUNCE_MS);
}
