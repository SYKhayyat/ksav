// Documents nobody wrote: bracket soup, repeatably.
//
// The fences that hold an answer against its definition need documents the
// answer was not written for — unclosed tags, stray closers, strings, comments,
// statements — and they need the same ones on every run, so a red result names
// a document that can be looked at.

/** A repeatable stream of numbers in [0, 1). */
export function stream(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** What bracket soup is made of. Openers outnumber closers, so tags stay open. */
const PIECES = [
  "[", "[", "]", "]", "(", ")", "{", "}",
  "#הערה[", "#הערה[", "#הדגשה[", "#רשימה(", "פריט[",
  "#let ר = ", "#set text(", "#show: ",
  '"', "\\[", "`", "// הערה", "/* ", " */",
  "\n", "\n", "\n", "מילה ", "רש\"י ", " ",
  // Whole constructs, so that some calls do close around others: an argument
  // list holding calls, a content argument holding one, and a comment inside an
  // argument list.
  "#רשימה(פריט[א], פריט[ב])", '#סימן("א", [דיני #הדגשה[תפילה]])', "#טבלה(עמודות: 2, תא[א], // הערה\n תא[ב])",
];

export function soup(next, pieces) {
  let out = "";
  for (let i = 0; i < pieces; i += 1) out += PIECES[Math.floor(next() * PIECES.length)];
  return out;
}
