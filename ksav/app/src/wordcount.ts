// The word and letter count in the status bar.
//
// Its own module because switching documents and drawing the window both ask for
// it, and neither may import the other.

import { t } from "./i18n";
import * as runtime from "./runtime";
import { docTextOf } from "./spans";
import { wordsOf } from "./words";

/**
 * How many words and characters plain text holds.
 *
 * `words` ends by collapsing every run of whitespace to one space and trimming,
 * so the words are the spaces plus one and the characters are the length —
 * which is what the status bar's count always meant, said without a list of
 * every word in the sefer (a hundred thousand strings, made to be counted and
 * dropped) and a second collapse of whitespace that had none left to collapse.
 */
export function tallyOf(plain: string): { words: number; chars: number } {
  if (!plain) return { words: 0, chars: 0 };
  let words = 1;
  for (let i = 0; i < plain.length; i++) if (plain.charCodeAt(i) === 0x20) words++;
  return { words, chars: plain.length };
}

async function countNow() {
  const el = document.getElementById("wordcount");
  if (!el || !runtime.view) return;
  const text = docTextOf(runtime.view.state.doc);
  // The words are the engine's answer (#373): `plaintext.ts` used to strip the
  // markup here, a second answer to the same question.
  const plain = await wordsOf(text);
  // A slower answer for a document nobody is still looking at must not land on
  // top of the one on screen.
  if (!runtime.view || docTextOf(runtime.view.state.doc) !== text) return;
  const { words, chars } = tallyOf(plain);
  el.textContent = `${words} ${t("words")} · ${chars} ${t("chars")}`;
}

let countTimer: number | undefined;
const COUNT_DEBOUNCE_MS = 200;
/**
 * The count, on a short beat rather than on every keystroke.
 *
 * This was called synchronously from the update listener: 1.9 ms per keystroke on
 * a 64 KB document, 6.4 ms on a 192 KB one, inside a frame budget of 16 ms that
 * prose mode and CodeMirror are also spending from. Nobody reads a word count at
 * sixty frames a second; a fifth of a second late it is still the same number,
 * and the keystroke it is late for is the one being typed. The beat is also what
 * keeps the engine ask to one per pause rather than one per keystroke.
 */
export function updateCounts() {
  clearTimeout(countTimer);
  countTimer = window.setTimeout(countNow, COUNT_DEBOUNCE_MS);
}
