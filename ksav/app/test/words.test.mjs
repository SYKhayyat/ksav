// The view's one door to the engine's `words` service (#373).
//
// `plaintext.ts` is deleted, so the cache in `words.ts` is the only path from a
// reader to the words of a range. What matters is that it asks the engine, keeps
// the answer, shares one ask between callers and never invents an answer when
// the engine has not given one — the synchronous readers rely on the last of
// those.

import { check } from "./harness.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import { wordsCached, wordsOf } from "../.tmp-test/words.mjs";
import { tallyOf } from "../.tmp-test/wordcount.mjs";

export async function run() {
  const was = runtime.backend;
  try {
    const asked = [];
    runtime.setBackend({
      words: async (text, from, to) => {
        asked.push([text, from, to]);
        return `w:${text.slice(from ?? 0, to ?? text.length)}`;
      },
    });

    check("wordsOf asks the engine", await wordsOf("שלום", 0, 4), "w:שלום");
    check("…with the range it was given", asked, [["שלום", 0, 4]]);
    check("wordsCached reads the kept answer without asking", wordsCached("שלום", 0, 4), "w:שלום");
    check("a second ask is the cache too", await wordsOf("שלום", 0, 4), "w:שלום");
    check("so there was one round trip", asked.length, 1);

    check("a different range asks its own", await wordsOf("שלום", 1, 3), "w:לו");
    check("two callers of one range share one ask", await Promise.all([wordsOf("תורה"), wordsOf("תורה")]), ["w:תורה", "w:תורה"]);
    check("…and the engine saw it once", asked.filter((c) => c[0] === "תורה").length, 1);
    check("an uncached range is null and does not ask", wordsCached("אחר"), null);
    check("…and nothing was sent for it", asked.some((c) => c[0] === "אחר"), false);

    // A refused ask is not cached as an answer: the reader shows no words, and
    // the next ask may succeed.
    runtime.setBackend({
      words: async () => {
        throw new Error("gone");
      },
    });
    check("a refused ask reads as no words", await wordsOf("x"), "");
    check("and leaves no cached answer", wordsCached("x"), null);

    runtime.setBackend(undefined);
    check("no backend answers no words", await wordsOf("x"), "");

    const fresh = [];
    runtime.setBackend({
      words: async (text) => {
        fresh.push(text);
        return "שנית";
      },
    });
    check("a fresh backend is a fresh cache", await wordsOf("שלום", 0, 4), "שנית");
    check("…and asks its own engine", fresh, ["שלום"]);

    // The count is made from the engine's plain words, not from a list of every
    // word in the sefer.
    check("an empty text has neither words nor characters", tallyOf(""), { words: 0, chars: 0 });
    check("words are spaces plus one and characters the length", tallyOf("א ב ג"), { words: 3, chars: 5 });
  } finally {
    runtime.setBackend(was);
  }
}
