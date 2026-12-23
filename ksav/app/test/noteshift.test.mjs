import { ok, check } from "./harness.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE } from "../tools/paths.mjs";
import { shiftIndex } from "../.tmp-test/notes.mjs";

// `shiftIndex` (#238) carries the engine's installed index across a prose
// keystroke without reading the text again, until the engine's answer lands.
//
// The oracle it used to be held to — `notes.ts::notesOf`, the TypeScript walk —
// is deleted (#443): the engine is the only note index. What this file can
// still hold without an engine in the node suite is what the shift promises on
// its own: the index it returns belongs to the text after the edit (every row's
// prose is that text's slice at the row's own offsets, in range and in order),
// every row keeps the note it was (command, series, depth, deferred name), and
// each offset moved exactly as the documented boundary rule says — an offset
// right of an edit moves by the length change, one left of it does not, and an
// insertion at a body's edge lands inside the body. The corpus is the engine's
// recorded rows for the repository's own documents (`note-oracle.json`).

const corpus = JSON.parse(
  readFileSync(join(ENGINE, "tests", "fixtures", "note-oracle.json"), "utf8"),
).docs;

/** The engine's recorded rows, as the `NoteSpan`s `notesIn` hands out. */
const indexOf = (doc) =>
  doc.notes.map((n) => ({ ...n, text: doc.text.slice(n.bodyFrom, n.bodyTo) }));

/** The edits tried at `p`: typing, and deleting what is there. */
function editsAt(text, p) {
  const out = [];
  for (const insert of ["א", "x", " ", "\n", "ab", "-", "."]) out.push({ from: p, to: p, insert });
  if (p < text.length) out.push({ from: p, to: p + 1, insert: "" });
  if (p + 1 < text.length) out.push({ from: p, to: p + 2, insert: "" });
  if (p < text.length) out.push({ from: p, to: p + 1, insert: "ש" });
  return out;
}

/**
 * Whether the shifted index belongs to `after`, and keeps the notes it had.
 *
 * Null when it does; a short description of the first disagreement when not.
 */
function shiftedWrongly(before, index, e, after, got) {
  const delta = e.insert.length - (e.to - e.from);
  // The documented boundary rule: an offset at or right of the edit's end moves
  // (`right`); an offset strictly right of its start moves (`left`).
  const right = (p) => (p >= e.to ? p + delta : p);
  const left = (p) => (p > e.from ? p + delta : p);
  if (got.length !== index.length) return "a row went missing";
  for (let i = 0; i < index.length; i++) {
    const [was, now] = [index[i], got[i]];
    for (const k of ["command", "series", "depth", "hasBody"]) {
      if (JSON.stringify(was[k]) !== JSON.stringify(now[k])) return `row ${i}: ${k} changed`;
    }
    if ((was.deferred?.name ?? null) !== (now.deferred?.name ?? null)) return `row ${i}: deferred name changed`;
    const want = {
      from: right(was.from),
      to: left(was.to),
      bodyFrom: left(was.bodyFrom),
      bodyTo: was.hasBody ? right(was.bodyTo) : left(was.bodyTo),
    };
    for (const [k, v] of Object.entries(want)) {
      if (now[k] !== v) return `row ${i}: ${k} is ${now[k]}, the rule says ${v}`;
    }
    if (now.to < now.from || now.bodyTo < now.bodyFrom || now.to > after.length || now.bodyTo > after.length) {
      return `row ${i}: out of range`;
    }
    if (now.text !== (now.hasBody ? after.slice(now.bodyFrom, now.bodyTo) : "")) {
      return `row ${i}: prose is not the after-text's slice`;
    }
    if (was.deferred) {
      const df = was.deferred.defFrom;
      const dt = was.deferred.defTo;
      const wantDf = df < 0 ? -1 : right(df);
      const wantDt = dt < 0 ? -1 : left(dt);
      if (now.deferred.defFrom !== wantDf || now.deferred.defTo !== wantDt) {
        return `row ${i}: deferred range moved against the rule`;
      }
    }
  }
  return null;
}

export async function run() {
  let tried = 0;
  let shifted = 0;
  let bad = 0;
  const samples = [];
  for (const doc of corpus) {
    const text = doc.text;
    if (typeof text !== "string" || !doc.notes?.length) continue;
    const index = indexOf(doc);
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
        const why = shiftedWrongly(text, index, e, after, got);
        if (why) {
          bad++;
          if (samples.length < 4) samples.push({ id: doc.id, e, why });
        }
      }
    }
  }

  // Two edits in one transaction, back to front as `editsOf` gives them.
  let pairs = 0;
  let badPairs = 0;
  for (const doc of corpus.slice(0, 300)) {
    const text = doc.text;
    if (typeof text !== "string" || !doc.notes?.length) continue;
    const index = indexOf(doc);
    for (let p = 0; p + 4 <= text.length; p += 3) {
      const edits = [
        { from: p + 3, to: p + 3, insert: "א" },
        { from: p, to: p + 1, insert: "" },
      ];
      // The text the pair leaves, in the coordinates `editsOf` gives (back to
      // front). `shiftIndex` applies them in the order it is given.
      let after = text;
      for (const e of edits) after = after.slice(0, e.from) + e.insert + after.slice(e.to);
      const got = shiftIndex(text, index, edits, after);
      if (!got) continue;
      pairs++;
      // The result must be one index of one text: offsets in range, prose the
      // after-text's slices, the same notes in the same order.
      const why = got.some(
        (n, i) =>
          n.command !== index[i].command ||
          n.depth !== index[i].depth ||
          n.to > after.length ||
          n.text !== (n.hasBody ? after.slice(n.bodyFrom, n.bodyTo) : ""),
      )
        ? "a row is not the after-text's"
        : null;
      if (why) {
        badPairs++;
        if (samples.length < 4) samples.push({ id: doc.id, edits, why });
      }
    }
  }

  for (const s of samples) console.log(JSON.stringify(s));
  check("every shifted index belongs to the text after the edit and keeps its notes", bad + badPairs, 0);
  // The floor: the corpus is there and the edits reached it.
  ok(`the edits reached the corpus (${tried} tried)`, tried > 100_000, tried);
  // And the shift is worth having: most keystrokes in prose skip the ask.
  console.log(
    `  shifted ${shifted} of ${tried} (${((100 * shifted) / tried).toFixed(1)}%), ${pairs} pairs`,
  );
  ok("a good share of edits is shifted", shifted > tried / 4, shifted);
  ok("pairs of edits are shifted too", pairs > 100, pairs);
}
