import { ok, check } from "./harness.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE } from "../tools/paths.mjs";
import { shiftIndex, notesOf } from "../.tmp-test/notes.mjs";
import { scan } from "../.tmp-test/spans.mjs";

// `shiftIndex` (#238) carries the note index across a keystroke without reading
// the text again. Whenever it answers, the answer must be the one the whole walk
// gives for the text after the edit. Every position of every document in the
// scan oracle's corpus gets each edit below, so the edits next to a `#`, inside
// a head, against a `]`, after a `\` and at the very end are all tried.

const corpus = JSON.parse(
  readFileSync(join(ENGINE, "tests", "fixtures", "scan-oracle.json"), "utf8"),
).docs;

const walk = (text) => notesOf(text, scan(text)).map((s) => ({ ...s }));

/** The edits tried at `p`: typing, and deleting what is there. */
function editsAt(text, p) {
  const out = [];
  for (const insert of ["א", "x", " ", "\n", "ab", "-", "."]) out.push({ from: p, to: p, insert });
  if (p < text.length) out.push({ from: p, to: p + 1, insert: "" });
  if (p + 1 < text.length) out.push({ from: p, to: p + 2, insert: "" });
  if (p < text.length) out.push({ from: p, to: p + 1, insert: "ש" });
  return out;
}

export async function run() {
  let tried = 0;
  let shifted = 0;
  const wrong = [];
  for (const { id, text } of corpus) {
    const index = walk(text);
    for (let p = 0; p <= text.length; p++) {
      // Every edit at every position in a full sweep (SHIFT_ALL=1, minutes);
      // the suite takes every tenth, turning so each kind meets each position.
      for (const [k, e] of editsAt(text, p).entries()) {
        if (!process.env.SHIFT_ALL && (p + k) % 10) continue;
        const after = text.slice(0, e.from) + e.insert + text.slice(e.to);
        tried++;
        const got = shiftIndex(text, index, [e], after);
        if (!got) continue;
        shifted++;
        const want = walk(after);
        if (
          JSON.stringify(got) !== JSON.stringify(want) &&
          wrong.length < (process.env.SHIFT_ALL ? 1e9 : 12)
        )
          wrong.push({ id, e, text, got, want });
      }
    }
  }

  // Two edits in one transaction, back to front as `editsOf` gives them.
  let pairs = 0;
  for (const { text } of corpus.slice(0, 300)) {
    const index = walk(text);
    for (let p = 0; p + 4 <= text.length; p += 3) {
      const edits = [
        { from: p + 3, to: p + 3, insert: "א" },
        { from: p, to: p + 1, insert: "" },
      ];
      let after = text;
      for (const e of edits) after = after.slice(0, e.from) + e.insert + after.slice(e.to);
      const got = shiftIndex(text, index, edits, after);
      if (!got) continue;
      pairs++;
      const want = walk(after);
      if (
        JSON.stringify(got) !== JSON.stringify(want) &&
        wrong.length < (process.env.SHIFT_ALL ? 1e9 : 12)
      )
        wrong.push({ id: "pair", e: edits, text, got, want });
    }
  }

  for (const w of wrong.slice(0, process.env.SHIFT_ALL ? 1e9 : 4)) console.log(JSON.stringify(w));
  check("every shifted index is the walk's", wrong.length, 0);
  // The floor: the corpus is there and the edits reached it.
  ok(`the edits reached the corpus (${tried} tried)`, tried > 100_000, tried);
  // And the shift is worth having: most keystrokes in prose skip the walk.
  console.log(
    `  shifted ${shifted} of ${tried} (${((100 * shifted) / tried).toFixed(1)}%), ${pairs} pairs`,
  );
  ok("a good share of edits is shifted", shifted > tried / 4, shifted);
  ok("pairs of edits are shifted too", pairs > 100, pairs);
}
