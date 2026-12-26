// What opening the notes pane on a sefer asks the engine.
//
// The pane lists every note in the document, and a row's words are the engine's
// (`words` service). The row builder awaited `words` once per note for the
// body and twice more for the sentence around the marker — so a sefer of a few
// thousand notes made a few thousand round trips per redraw. The pane is
// redrawn 200 ms after typing, and the word cache holds a screenful, so the
// whole list was asked again every time.
//
// The engine's `words` service answers an array of ranges from one scan now
// (`wordsMany`), so the pane asks once for the lot. The real engine holds the
// answer to a range as the answer to that range alone
// (`engine/src/words.rs`).

import { check } from "./harness.mjs";
import { noteList } from "../.tmp-test/panelrows.mjs";
import { notesIn } from "../.tmp-test/notes.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import { inline, install } from "./noterows.mjs";

/** The fixture's markup flattened by the same rough rule the other stubs use. */
function plain(text) {
  let out = text;
  for (let i = 0; i < 8; i += 1) {
    const next = out.replace(/#[^\s\[(]*\[([^\]]*)\]/gu, "$1");
    if (next === out) break;
    out = next;
  }
  return out.replace(/\s+/gu, " ").trim();
}

function manyNotes(n) {
  const lines = [];
  const rows = [];
  for (let i = 0; i < n; i++) {
    const body = `הערה ${i} כאן`;
    const line = `טקסט ${i} #הערה[${body}] ועוד מלל`;
    lines.push(line);
  }
  const doc = lines.join("\n") + "\n";
  let after = 0;
  for (let i = 0; i < n; i++) {
    const body = `הערה ${i} כאן`;
    const row = inline(doc, "#הערה[", body, { after });
    rows.push(row);
    after = row.to;
  }
  return { doc, rows };
}

export async function run() {
  const { doc, rows } = manyNotes(900);
  install(doc, rows);
  const was = runtime.backend;
  let many = 0;
  let single = 0;
  runtime.setBackend({
    ...(was ?? {}),
    words: async (text, from, to) => {
      single += 1;
      const cut = from === undefined && to === undefined ? text : text.slice(from, to);
      return plain(cut);
    },
    wordsMany: async (text, ranges) => {
      many += 1;
      return ranges.map(([from, to]) => plain(text.slice(from, to)));
    },
  });
  try {
    const list = await noteList(notesIn(doc), doc);
    check("one row for every note", list.rows.length, 900);
    check("the pane asks for the words in one request", many, 1);
    check("…and not once per note", single, 0);
    check("a row still reads as its note's words", list.rows[0].label, "הערה 0 כאן");
    check("…and still carries the sentence it sits on", list.rows[0].context, "טקסט 0 † ועוד מלל");
  } finally {
    runtime.setBackend(was);
  }
}
