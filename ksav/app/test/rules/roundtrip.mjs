// The importer, held against the document it read: nothing lost, nothing moved,
// and the same document after a round trip (#366).
//
//   node test/rules/roundtrip.mjs                    the corpus
//   node test/rules/roundtrip.mjs gittin             one document's results
//   KSAV_CORPUS_DIR=… node test/rules/roundtrip.mjs  the whole bale
//
// # Why
//
// #364 and #353 are both ways the Org reader loses a note and puts its words
// somewhere else, and both were found by a person reading the imported document.
// The rule underneath them can be written down and held over every document:
// **what a reader does with a document's notes is keep them whole and keep them
// in the notes.** #342 is the same shape one step out — the escapes the reader
// adds to keep a bracket from being markup — and the round trip is what turns
// those escapes into a bug the writer sees.
//
// The facts are read off the Org file itself, not off the ksav the reader
// produced, because that is the only version of the truth the reader cannot
// influence.
//
// # The rules
//
//   1. no Org syntax is left in the body — a `[fn:N]` that survives the import
//      is a citation the reader did not resolve (#353);
//   2. no line of a footnote definition stands outside a note — a definition
//      runs from `[fn:label]` to the next definition, the next heading, or two
//      blank lines, and every line of it belongs to that note (#364; this is the
//      rule that measured 101 of 141 lines in the body on the opening perek);
//   3. no definition is dropped — the words of every definition are in a note;
//   4. the title is a title when it comes back, not a level-1 heading;
//   5. a round trip keeps the text: `fromOrg(toOrg(fromOrg(org).body))` says the
//      same words as the first import, inside the notes and outside them;
//   6. the heading tree survives it: the same levels with the same text;
//   7. it settles: a second round trip gives back exactly what the first did.
//      Rules 5 and 6 compare words, so an escape that doubles on every pass
//      (`\#` → `\\\#`) or a formula that leaves its sentence and comes back
//      as its own paragraph passes them both, and the writer who saves to Org
//      twice finds the page different each time.
//
// A rule that fails is listed in `expected.mjs` under its issue, or it is red.
// Nothing here needs an engine or a browser, which is why it runs in seconds.
//
// # mutants:
//
//   `roundtrip-note-grows-each-trip` (test/mutants.mjs) puts a backslash in front
//   of every note in the Org export: red on rule 7 alone, six documents, and on
//   no other rule, which is the reason rule 7 exists (#393, #394).

import { build } from "esbuild";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** `ksav/app` */
const APP = path.resolve(HERE, "../..");
const FILTER = process.argv[2] ?? "";

// ---------------------------------------------------------------- the analysis

const DEF = /^\[fn:([^\]]+)\]\s*(.*)$/u;
const HEADING = /^(\*+)\s+(.*)$/u;


/**
 * What the Org file itself says: its definitions with every continuation line,
 * its headings, and every note it cites.
 *
 * The definition boundary is Org's own: the next definition, the next heading,
 * or two consecutive blank lines. That is the rule #364 proposes, written once
 * here so the reader and the check cannot disagree about where a note ends.
 */
export function readOrg(text) {
  const lines = text.split("\n");
  const definitions = [];
  const headings = [];
  for (let i = 0; i < lines.length; i++) {
    const h = HEADING.exec(lines[i]);
    if (h) headings.push({ level: h[1].length, text: h[2].trim() });
    const d = DEF.exec(lines[i]);
    if (!d) continue;
    const body = [d[2]];
    let blanks = 0;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (DEF.test(l) || HEADING.test(l)) break;
      if (!l.trim()) {
        if (++blanks === 2) break;
        body.push("");
        continue;
      }
      blanks = 0;
      body.push(l);
    }
    definitions.push({ label: d[1], body: body.join("\n").trim() });
  }
  return { definitions, headings };
}

/**
 * The words of a stretch, for comparing two versions of it: no escapes, no
 * markup, no command names, one space between words.
 *
 * The command name has to go, or every comparison of two versions of a document
 * reports `#שער[x]` against `#כותרת1[x]` as a lost word when the word `x` is
 * there in both — one finding (the title comes back as a heading) written once
 * per document instead of once.
 */
export const words = (s) =>
  s
    .replace(/\\/gu, "")
    .replace(/#[\u05d0-\u05ea_0-9A-Za-z]+/gu, " ")
    .replace(/[#`*_=|[\]\\]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();

/**
 * The title a document carries, or `null`. Org's `#+TITLE:` imports as `#שער`,
 * and a round trip through `toOrg` puts it back as a level-1 heading — so both
 * are read the same way here, and the difference is reported by the rule that
 * asks about the title rather than by every comparison of the text.
 */
export function titleOf(body) {
  // `#שער` alone, and only at the top. It used to take `#כותרת1` too, because
  // a title came back as a level-1 heading (#376) — so any document whose
  // first heading happened to be level 1 (photography2, sikkum-basar-chalav,
  // biurim-tos) was read as having a title, and the heading rule dropped that
  // heading from the "after" side to avoid counting #376 twice. With the title
  // settling as `#שער`, a level-1 heading is a heading.
  const m = /^\s*#שער\[(.*)\]\s*$/mu.exec(body);
  return m ? { command: "שער", words: words(m[1]) } : null;
}

/**
 * The spans of the notes in a body: `{ start, end }`, `end` being the `]` that
 * closes the note.
 *
 * An index walk and not a `#הערה\[(.*?)\]` pattern, because a note's body holds
 * brackets of its own — emphasis, a nested note, a formula — and a pattern that
 * stops at the first `]` reports a note as truncated when it is whole. The
 * first version of this file did exactly that, and turned two hundred notes into
 * two hundred false findings. The same bug the product's `named_arg` had (#57),
 * in the check written to catch it.
 *
 * A `[` counts unless it is escaped — and a quote is a string only inside a call's
 * argument list, where `#נוסחה("[x]")` lives. A `"` in a note's own prose does
 * not open a string: `רי"ד` is an abbreviation, not a delimiter, and treating it
 * as one made the note's own closing `]` invisible. That is the same distinction
 * #57 draws for the engine's `named_arg`, and this file needed it too. "A call's
 * argument list" means a paren opened right after `#name`: a prose paren like
 * `(כן כ' רש"י)` is not one, and reading its `"` as a string swallowed the rest
 * of a note and made #353, #364 and #377 look like lost definitions.
 */
export function noteSpans(body) {
  const spans = [];
  const open = "#הערה[";
  for (let i = body.indexOf(open); i >= 0; i = body.indexOf(open, i + open.length)) {
    let depth = 0;
    // One entry per open paren: is it a call's (`#name(`), and at what bracket
    // depth was it opened? A `"` is a string only *directly* inside a call's
    // argument list — `#נוסחה("[x]")`. Inside a content body the same quote is
    // prose: `ת"ק` inside a list item is an abbreviation, and reading it as a
    // string swallowed the rest of the note (measured on #353's fn:77).
    const parens = [];
    let quoted = false;
    for (let j = i + open.length - 1; j < body.length; j++) {
      const c = body[j];
      if (c === "\\") {
        j++;
        continue;
      }
      const inArgs = parens.some((p) => p.call && p.at === depth);
      if (c === "(" && !quoted) parens.push({ call: /#[\p{L}\p{N}_]+$/u.test(body.slice(Math.max(0, j - 40), j)), at: depth });
      else if (c === ")" && !quoted) parens.pop();
      else if (c === '"' && inArgs) quoted = !quoted;
      else if (!quoted && c === "[") depth++;
      else if (!quoted && c === "]" && --depth === 0) {
        spans.push({ start: i, end: j + 1 });
        break;
      }
    }
  }
  return spans;
}

/** The notes of a ksav body, in order, unescaped. */
export function notesOf(body) {
  return noteSpans(body).map((s) => body.slice(s.start + "#הערה[".length, s.end - 1).trim());
}

/** Everything a document says that is not inside a note. */
export function outsideNotes(body) {
  let out = "";
  let at = 0;
  for (const s of noteSpans(body)) {
    // A note inside a note is already inside a span this loop has removed:
    // `noteSpans` reports it too (it scans from every `#הערה[`), and letting it
    // set `at` back to its own closer put the outer note's tail back into the
    // "outside" text.
    if (s.start < at) continue;
    out += body.slice(at, s.start) + " ";
    at = s.end;
  }
  return words(out + body.slice(at));
}

/** The first place two texts part, with a little either side. */
function whereTheyPart(a, b) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `${JSON.stringify(a.slice(Math.max(0, i - 25), i + 35))} → ${JSON.stringify(b.slice(Math.max(0, i - 25), i + 35))}`;
}

// ---------------------------------------------------------------- the rules

/**
 * The rules, each `(org, first, second) => { ok, detail }`.
 *
 * `org` is what the file says, `first` the import of it, `second` the import of
 * the round trip through `toOrg`.
 */
const RULES = [
  {
    name: "no Org syntax is left",
    test: (_org, first) => {
      const left = [...first.body.replace(/\\/gu, "").matchAll(/\[fn:[^\]]*\]/gu)].map((m) => m[0]);
      return { ok: left.length === 0, detail: left.slice(0, 5).join(" ") };
    },
  },
  {
    name: "no line of a footnote definition stands outside a note",
    test: (org, first) => {
      const outside = outsideNotes(first.body);
      // A line that is in *some* note is where it belongs, even when the same
      // words also stand elsewhere in the document: `יש לדון למה:` is a phrase
      // a sefer uses on every page, and a probe that only looked at the outside
      // text reported def 217 of biurim-tos for words printed inside its own
      // note. A leaked line is still absent from every note.
      const inside = words(notesOf(first.body).join("\n"));
      const lost = [];
      for (const d of org.definitions) {
        for (const line of d.body.split("\n")) {
          // A citation in a definition is a note now, not the writer's words.
          const w = words(line.replace(/\[fn:[^\]]*\]/gu, " ")).replace(/^[+\-]\s*/u, "");
          if (w.length < 12) continue;
          const probe = w.slice(0, 30);
          if (outside.includes(probe) && !inside.includes(probe)) lost.push(`${d.label}: ${w.slice(0, 40)}`);
        }
      }
      return { ok: lost.length === 0, detail: lost.length ? `${lost.length} line(s), e.g. ${lost.slice(0, 3).join(" · ")}` : "" };
    },
  },
  {
    name: "no definition is dropped",
    // The first line of a definition and no more: an uncited note that vanished
    // entirely is this rule's finding, and a note whose *continuation* lines
    // went to the body is the rule above's. Asking for the whole definition
    // here would report one bug twice, which is how a fence reports nothing.
    test: (org, first) => {
      const inside = words(notesOf(first.body).join("\n"));
      const lost = org.definitions.filter((d) => {
        // Every run of the first line's own words, between its citations: a
        // `[fn:N]` inside the definition becomes a nested note, so its label is
        // not part of the words a note holds, and its text splits the line.
        const runs = d.body
          .split("\n")[0]
          .split(/\[fn:[^\]]*\]/u)
          .map((s) => words(s))
          .filter((w) => w.length > 4);
        return runs.length > 0 && !runs.some((w) => inside.includes(w.slice(0, 30)));
      });
      return { ok: lost.length === 0, detail: `${lost.length} of ${org.definitions.length} definition(s) lost, e.g. ${lost.slice(0, 2).map((d) => d.label).join(", ")}` };
    },
  },
  {
    name: "the title comes back as a title",
    test: (_org, first, second) => {
      const a = titleOf(first.body);
      const b = titleOf(second.body);
      if (!a) return { ok: true };
      const said = b ? `as #${b.command}` : "no title at all";
      return { ok: !!b && b.command === a.command && b.words === a.words, detail: b && b.command === a.command && b.words === a.words ? "" : `#${a.command} came back ${said}` };
    },
  },
  {
    name: "a round trip keeps the text",
    test: (_org, first, second) => {
      const said = [];
      const a = outsideNotes(first.body);
      const b = outsideNotes(second.body);
      if (a !== b) said.push(whereTheyPart(a, b));
      const an = notesOf(first.body).map(words);
      const bn = notesOf(second.body).map(words);
      if (an.length !== bn.length) said.push(`notes ${an.length} → ${bn.length}`);
      const changed = an.filter((n, i) => bn[i] !== n);
      if (an.length === bn.length && changed.length) said.push(`${changed.length} note(s) changed, e.g. ${JSON.stringify(changed[0].slice(0, 40))} → ${JSON.stringify((bn[an.indexOf(changed[0])] ?? "").slice(0, 40))}`);
      return { ok: said.length === 0, detail: said.join("; ") };
    },
  },
  {
    name: "a round trip keeps the markup",
    // The words can survive while the writing does not: an emphasis that comes
    // back as plain text, or a list item that comes back as a `פריט` command in
    // the middle of a sentence, is the same words and a different page. So the
    // commands are compared, in order, in the body and in every note.
    test: (_org, first, second) => {
      // The title's own command is the title rule's finding (`#שער` comes back
      // `#כותרת1`), so it is taken off the front of both sequences here.
      const commands = (s) =>
        [...s.matchAll(/#([\u05d0-\u05ea_0-9A-Za-z]+)[\[(]/gu)]
          .map((m) => m[1])
          .filter((c, i) => !(i === 0 && (c === "שער" || c === "כותרת1")))
          .join(" ");
      const said = [];
      const a = commands(first.body);
      const b = commands(second.body);
      if (a !== b) said.push(whereTheyPart(a, b));
      return { ok: said.length === 0, detail: said.join("; ") };
    },
  },
  {
    name: "the heading tree survives the round trip",
    test: (org, first, second) => {
      // Two things are not this rule's findings, and both would drown it:
      // a citation in a heading's text becomes a note, so the marker goes from
      // both sides; and a title that came back as a level-1 heading is the
      // title rule's, so that heading is dropped here rather than counted
      // twice.
      // A citation in a heading is a note (its marker leaves both sides), and
      // the Emacs-only decorations the importer drops by design — a TODO
      // keyword, a `[#A]` cookie, `:tags:` — are not words of the heading.
      const heading = (h) =>
        words(
          h.text
            .replace(/\[fn:[^\]]*\]/gu, " ")
            .replace(/^(TODO|DONE|NEXT|WAITING|CANCELLED)\s+/u, "")
            .replace(/^\[#[A-Za-z0-9]\]\s+/u, "")
            .replace(/\s+(:[\w@#%:]+:)\s*$/u, ""),
        );
      const title = titleOf(first.body)?.words;
      const after = readOrg(toOrgFn(second.body)).headings.filter((h) => !(title && h.level === 1 && heading(h) === title));
      const want = org.headings.map((h) => `${h.level}:${heading(h)}`).join(" | ");
      const got = after.map((h) => `${h.level}:${heading(h)}`).join(" | ");
      return { ok: want === got, detail: want === got ? "" : `${want.slice(0, 90)} → ${got.slice(0, 90)}` };
    },
  },
  {
    name: "a second round trip changes nothing",
    test: (_org, _first, second) => {
      const third = fromOrgFn(toOrgFn(second.body)).body;
      if (third === second.body) return { ok: true, detail: "" };
      return { ok: false, detail: whereTheyPart(second.body, third) };
    },
  },
];

/** The heading rule reads headings off Org text; the round trip ends in ksav. */
let toOrgFn = null;
/** The settling rule needs a third trip. */
let fromOrgFn = null;

// ---------------------------------------------------------------- the run

async function org() {
  const out = path.join(APP, ".tmp-test", "rules-org.mjs");
  await build({
    entryPoints: [path.join(APP, "src/org.ts")],
    outfile: out,
    bundle: true,
    format: "esm",
    platform: "node",
    logLevel: "error",
  });
  const mod = await import(pathToFileURL(out).href);
  return { fromOrg: mod.fromOrg, toOrg: mod.toOrg };
}

/** Everything above is a library: this file is also the oracle for other checks. */
async function main() {
  const { fromOrg, toOrg } = await org();
  toOrgFn = toOrg;
  fromOrgFn = fromOrg;

  const results = [];
  const record = (id, { ok, detail }) => {
    if (FILTER && !id.includes(FILTER)) return;
    results.push({ id, ok, detail });
    if (ok) console.log(`  ✓ ${id}`);
  };

  const docs = corpus();
  console.log(`roundtrip: ${docs.length} documents × ${RULES.length} rules, importer only`);
  for (const doc of docs) {
    const text = readFileSync(doc.org, "utf8");
    const org = readOrg(text);
    const first = fromOrg(text);
    const second = fromOrg(toOrg(first.body));
    for (const rule of RULES) {
      record(`roundtrip · ${doc.name} · ${rule.name}`, rule.test(org, first, second));
    }
  }

  process.exit(judge("roundtrip", results, { complete: !FILTER }) ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
