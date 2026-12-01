// The sefer this repository measures itself against.
//
// `bench-structure.mjs` and the suite's own fence (#219) have to measure the
// **same** document or the numbers in the README describe something nobody
// checks. It lives here rather than in either of them for that reason: a
// generator edited inside the benchmark would move the number the fence holds
// without the fence noticing.

/**
 * A sefer, in the shape Ksav documents are actually written in.
 *
 * Not a wall of one construct: headings, prose, notes, citations and the
 * occasional list and table, because the cost of a scan is in the *nodes* and a
 * document of nothing but table cells has a node profile no writer produces.
 */
export function sefer(sections) {
  const out = [];
  for (let i = 0; i < sections; i++) {
    out.push(`#כותרת1[פרק ${i}]`, "");
    out.push(`#כותרת2[סימן ${i}]`, "");
    for (let p = 0; p < 6; p++) {
      out.push(
        `דברי הפוסקים בענין זה, ועיין ב#הדגשה[שולחן ערוך] סימן ${p}, ` +
          `ובמה שכתב שם (רש"י) בד"ה כך.#הערה[עיין שם באריכות, ${i}.${p}]`,
        "",
      );
    }
    out.push("#רשימה(", `  פריט[ראשית ${i}],`, `  פריט[שנית ${i}],`, ")", "");
    if (i % 5 === 0) out.push(table(3), "");
  }
  return out.join("\n");
}

export function table(rows) {
  const body = Array.from(
    { length: rows },
    (_, r) => `  תא[א${r}], תא[ב${r}], תא[ג${r}],`,
  ).join("\n");
  return `#טבלה(עמודות: 3, פסים: true,\n${body}\n)\n`;
}

/**
 * The size the audit measured at, and the three below it.
 *
 * 810 sections is ~993 pages — the document a posek writes in, and the size the
 * overhead of an entry-level benchmark had been hiding (`#157`, then `#219`).
 */
export const SEFER_810 = sefer(810);

/**
 * A sefer whose writer left notes to themselves.
 *
 * An English comment before every chapter, one block comment that runs over
 * three lines near the top, and — so that not every line reads the same way —
 * an English sentence under every seventh siman. The plain fixture has no
 * comment in it at all, which is how a cost that only a comment switches on
 * went unmeasured.
 */
export function withNotesToSelf(text) {
  return text
    .replace(/^#כותרת1/gm, "// TODO check this chapter against the manuscript\n#כותרת1")
    .replace("#כותרת2[סימן 3]", "/* a block comment\nthat runs over\nthree lines */\n#כותרת2[סימן 3]")
    .replace(/^(#כותרת2\[סימן \d*7\])$/gm, "$1\n\nSee the responsa cited above.\n");
}

/**
 * A sefer with two series of notes.
 *
 * Every second note that closes a paragraph goes to a series of its own, so
 * the window the document opens in has a list for each
 * (`src/layouts.ts::layoutFor`) and a keystroke is mirrored into three boxes.
 * The note is found by where it stands, a call that ends a line it did not
 * begin. The notes are as many as they were; the text is 21 characters longer
 * for each one moved, 700 KB where `sefer(810)` is 634.
 */
export function withTwoSeries(text) {
  let seen = 0;
  return text.replace(/(?<=\S)#[^\s#[(]+\[([^\][]*)\]$/gm, (whole, body) =>
    seen++ % 2 ? `#fnote(channel: "sources")[${body}]` : whole,
  );
}

/**
 * A sefer some of whose notes are written the deferred way, each with a note
 * on it.
 *
 * Every sixtieth note that closes a paragraph is left as a marker, and its
 * prose goes to the end of the file with a note written in it: 81 of them in
 * `sefer(810)`. A note in a far body is filed under the marker and not where
 * its characters are, so the index of notes is not in the order of the file
 * (`src/notes.ts::arrange`).
 */
export function withNotesInFarBodies(text) {
  let seen = 0;
  const bodies = [];
  const marked = text.replace(/(?<=\S)#[^\s#[(]+\[([^\][]*)\]$/gm, (whole, body) => {
    if (seen++ % 60 !== 7) return whole;
    const name = `far ${bodies.length}`;
    bodies.push(`#note_body("${name}")[${body} #fnote[and a note on it]]`);
    return `#note_named("${name}")`;
  });
  return `${marked}\n\n${bodies.join("\n\n")}\n`;
}

/** A list, for the "asking versus doing" table: one node per item. */
export function list(items) {
  const body = Array.from({ length: items }, (_, i) => `  פריט[סעיף ${i}],`).join("\n");
  return `#רשימה(\n${body}\n)\n`;
}
