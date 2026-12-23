import { ok, check } from "./harness.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { commands } from "../tools/commands.mjs";
import {
  NOTE_BODY_COMMANDS,
  TIERS,
  TIER_FAMILY,
  BAND_FAMILY,
  PAGEBAND_FAMILY,
  opensNoteBody,
  tierCommand,
  tieredNoteSnippet,
} from "../.tmp-test/note-commands.mjs";
import { noteDepthAt, tieredNoteAt, notesIn } from "../.tmp-test/notes.mjs";
import { NOTE_COMMANDS as DEFERRED_COMMANDS } from "../.tmp-test/deferred.mjs";
import { inline, install } from "./noterows.mjs";

// `noteDepthAt` and `tieredNoteAt` read the engine's index (#238, #443): the
// node suite has no engine, so each asks a document whose one note this file
// installs (`noterows.mjs`). What *is* a note is the engine's rule now, held
// by `engine/tests/note_oracle.rs` (every body command, in both languages,
// with its stream).
const withNote = (doc, marker, body, opts) => install(doc, [inline(doc, marker, body, opts)]);
const depthAt = (doc, marker, body, pos, opts) => {
  withNote(doc, marker, body, opts);
  return noteDepthAt(doc, pos);
};
const tierAt = (doc, marker, body, pos, lang, opts) => {
  withNote(doc, marker, body, opts);
  return tieredNoteAt(doc, pos, lang);
};
import { dirOf } from "../tools/paths.mjs";

// Which commands open a note body?
//
// Four modules answered it separately, and one of them — `notes.ts`, the only
// one on the write path — was left behind by the English wave. In an English
// document `notesIn` returned nothing, so the notes pane was empty on a file
// full of `#fnote[…]`, and `noteDepthAt` returned 0 inside a note, so `⁑` wrote
// tier א where tier ב was meant. Every existing test asked the question in
// Hebrew, so all 2,580 of them passed.
//
// They now share one list. The interesting half of this file is not that the
// list is right today — it is the three fences that make the *next* note
// command's arrival noisy:
//
//   1. every name on the list is defined in the prelude (no invented commands);
//   2. every note-shaped command in the registry is on the list, or carries a
//      written exemption (a new note command cannot slip past);
//   3. the highlighter's own table agrees with it (the one list that legitimately
//      holds more, because it also paints things that are not notes).

export function run() {

const HERE = dirOf(import.meta.url);
const PRELUDE = readFileSync(
  path.join(HERE, "..", "..", "engine", "typst", "ksav.typ"),
  "utf8",
);
const LANG_TS = readFileSync(path.join(HERE, "..", "src", "ksav-lang.ts"), "utf8");

/**
 * The registry, read from the engine's own source.
 *
 * The comment this replaces said "(as `coverage.test.mjs` does)" and it was
 * literally true: the two files held the same 200-character regex, byte for
 * byte, with no import between them. It is one module now — `tools/commands.mjs`
 * — which is what makes the two files unable to disagree rather than merely
 * unlikely to.
 */
const registry = commands;

// ---------------------------------------------------------------- the bug itself

// The write path, in both languages. `#fnote[…]` is the English document's
// ordinary footnote; a caret inside one is inside a note, and the tiered button
// standing there must write the *second* tier.
check("a Hebrew note is a note", depthAt("#הערה[x]", "#הערה[", "x", 7), 1);
check("an English note is a note", depthAt("#fnote[x]", "#fnote[", "x", 8, { command: "fnote" }), 1);
check("an English tier is a note", depthAt("#tier1[x]", "#tier1[", "x", 8, { command: "tier1" }), 1);
check("an English endnote is a note", depthAt("#endnote[x]", "#endnote[", "x", 10, { command: "endnote" }), 1);
check("an English sidenote is a note", depthAt("#sidenote[x]", "#sidenote[", "x", 11, { command: "sidenote" }), 1);
check("a band above tier ג is a note", depthAt("#מדור_ד[x]", "#מדור_ד[", "x", 9, { command: "מדור_ד" }), 1);
check("its English alias too", depthAt("#band4[x]", "#band4[", "x", 8, { command: "band4" }), 1);
check("a page-band above tier ג is a note", depthAt("#מדף_ה[x]", "#מדף_ה[", "x", 8, { command: "מדף_ה" }), 1);
check("ordinary prose is not", noteDepthAt("shalom olam", 4), 0);

// …and the command it produces follows the document, not the interface.
//
// Tier 1 is the **ordinary note**, in both languages. `ksav.typ` defines
// `#let הערה(body) = הערה_בדרגה(1, body)`, so `#הערה_א` is a second name for a
// command the writer already has — and writing it taught them that a footnote
// must be converted to "the layered kind" before anything can hang off it, which
// has not been true since the engine adopted the plain note.
check("in Hebrew prose, the ordinary note", tieredNoteAt("שלום עולם", 4, "he"), "#הערה[|]");
check("in English prose, the ordinary note", tieredNoteAt("hello world", 4, "en"), "#fnote[|]");
check("inside a Hebrew note, tier ב", tierAt("#הערה[x]", "#הערה[", "x", 7, "he"), "#הערה_ב[|]");
check("inside an English note, tier 2", tierAt("#fnote[x]", "#fnote[", "x", 8, "en", { command: "fnote" }), "#tier2[|]");
{
  const nested = "#fnote[a #tier1[b]]";
  install(nested, [
    inline(nested, "#fnote[", "a #tier1[b]", { command: "fnote" }),
    inline(nested, "#tier1[", "b", { command: "tier1", depth: 1 }),
  ]);
  check("two English notes deep, tier 3", tieredNoteAt(nested, 17, "en"), "#tier3[|]");
  check("nesting depth in an English document", notesIn(nested).map((n) => n.depth).join(","), "0,1");
}
check("Hebrew is still the default", tierAt("#הערה[x]", "#הערה[", "x", 7), "#הערה_ב[|]");
// Deeper than the named family: no clamp (#484). `#tier8` does not exist, so
// the explicit-tier command carries the number, in both languages, and the
// snippet writes the argument.
check("past the family, the explicit tier command", tierCommand(99, "en"), "tier");
check("in Hebrew too", tierCommand(99, "he"), "הערה_בדרגה");
check("and the snippet carries its number", tieredNoteSnippet(8, "he"), "#הערה_בדרגה(8)[|]");
check("in English as well", tieredNoteSnippet(8, "en"), "#tier(8)[|]");
check("still the named alias at seven", tieredNoteSnippet(7, "he"), "#הערה_ז[|]");
check("and at the first", tierCommand(0, "he"), "הערה");
// The alias is still a note command — documents contain it, and it has to keep
// counting as note depth, completing and painting. It is simply not what any
// surface *writes* any more.
check("but #הערה_א is still recognised as a note", depthAt("#הערה_א[x]", "#הערה_א[", "x", 9, { command: "הערה_א" }), 1);

// The notes pane — the surface that was simply blank in English. It reads the
// engine's rows (`indexmirror.ts` installs them); the rules that made an
// English note a note at all are the engine's now (`note_oracle.rs`).
for (const [label, doc, marker, body, command] of [
  ["a Hebrew note", "#הערה[shalom]", "#הערה[", "shalom", "הערה"],
  ["an English note", "#fnote[hello]", "#fnote[", "hello", "fnote"],
  ["a tier-ד band", "#מדור_ד[x]", "#מדור_ד[", "x", "מדור_ד"],
]) {
  install(doc, [inline(doc, marker, body, { command })]);
  check(`the index reads ${label} the engine installed`, notesIn(doc).length, 1);
}
install("#fnote[hello]", [inline("#fnote[hello]", "#fnote[", "hello", { command: "fnote" })]);
check("and reads an English note's text", notesIn("#fnote[hello]")[0]?.text, "hello");
check("and its command", notesIn("#fnote[hello]")[0]?.command, "fnote");

// ---------------------------------------------------------------- one list

// Not an identity check: each module is bundled separately for the tests, so the
// two arrays are distinct objects even when one is `export const x = y`. Content
// equality is the claim that matters anyway — it is what drifted.
check(
  "deferred.ts and notes.ts agree, name for name",
  [...DEFERRED_COMMANDS].sort().join(","),
  [...NOTE_BODY_COMMANDS].sort().join(","),
);
ok(
  "no duplicates in the list",
  new Set(NOTE_BODY_COMMANDS).size === NOTE_BODY_COMMANDS.length,
  () => "repeated: " + NOTE_BODY_COMMANDS.filter((n, i) => NOTE_BODY_COMMANDS.indexOf(n) !== i),
);

// Fence 1: the prelude defines every one of them.
//
// This is the fence that would have caught an invented alias — a name the UI
// writes and Typst has never heard of, which compiles to a blank page and an
// error in English. `#let` is how every command in `ksav.typ` is declared.
const defined = new Set(
  [...PRELUDE.matchAll(/#let\s+([A-Za-z֐-׿_][\w֐-׿]*)/gu)].map((m) => m[1]),
);
for (const name of NOTE_BODY_COMMANDS) {
  ok(`the prelude defines #${name}`, defined.has(name), () => `#${name} is not #let anywhere in ksav.typ`);
}

// Fence 2: no note-shaped registry command is missing from the list.
//
// Deliberately *not* `category === "footnote"`. The category is what the palette
// groups by: it holds nine commands that open nothing (`#הגדרות_הערות`,
// `#הערות_בסוף`, …) and it files the four margin notes under `"torah"`. The
// shape is the honest test — a note-ish name whose snippet opens a body.
const NOTE_NAME = /^(הערה|הערת|מדור|מדף|מראה_מקום)/;
const NOT_A_NOTE_BODY = {
  // The region the deferred bodies are filed *in*. Its brackets hold notes; it
  // is not one, and counting it would make every deferred body tier ב.
  גופי_הערות: "the note-bodies region, not a note",
  // A blue callout box — `category: "block"`. Hebrew spells "note-of" and this
  // box's name the same way, which is why the shape test catches it and why the
  // exemption is written down rather than silently regex'd around.
  הערת_צד: "a callout box, not an apparatus note",
  // An editorial comment. It *paints* like a margin note (`ksav-lang` lists it
  // for that) but it is review scaffolding, not apparatus: it never prints, and
  // a footnote written inside one is a note on the body text, tier א.
  הערת_עורך: "a review comment, outside the apparatus",
};
for (const cmd of registry()) {
  if (!NOTE_NAME.test(cmd.he) || !cmd.insert.includes("[|]")) continue;
  if (NOT_A_NOTE_BODY[cmd.he]) continue;
  ok(
    `the registry's #${cmd.he} is on the list`,
    opensNoteBody(cmd.he) && opensNoteBody(cmd.en),
    () =>
      `#${cmd.he}/#${cmd.en} (category ${cmd.category}) opens a body and is not in ` +
      `NOTE_BODY_COMMANDS — add it, or give it a reason in NOT_A_NOTE_BODY`,
  );
}
for (const name of Object.keys(NOT_A_NOTE_BODY)) {
  ok(
    `the exemption for #${name} names a real command`,
    registry().some((c) => c.he === name),
    () => `#${name} is exempted from a list it could not have been on`,
  );
}

// Fence 3: the highlighter paints every one of them as a note.
//
// `ksav-lang.ts` keeps its own table because it holds more than membership — the
// apparatus each command belongs to and how that apparatus numbers. It may hold
// *more* names (an editorial comment paints like a note without being one); it
// may not hold fewer, or a note goes unpainted in the preview while compiling
// perfectly, which is the quiet half of this bug family.
const painted = new Set(
  [...LANG_TS.matchAll(/addNotes\([^,]+,\s*"[^"]*",\s*\[([\s\S]*?)\]\)/g)].flatMap((m) =>
    [...m[1].matchAll(/"([^"]+)"/g)].map((s) => s[1]),
  ),
);
// The tiered families reach `addNotes` by spread and by the loop over `TIERS`,
// so they are not string literals to be scraped — they are fenced by coming from
// the shared list at all, which is what these two assertions check. Everything
// else is named outright and has to appear.
ok("ksav-lang spreads the shared tier family", LANG_TS.includes("...TIER_FAMILY"), () =>
  "TIER_FAMILY is not spread into addNotes — the highlighter has its own tier table again");
ok("and loops the shared tier letters", /TIERS\.forEach/.test(LANG_TS), () =>
  "the band loop no longer reads TIERS — a tier can drift between the two files again");

// `addNotes` is called with **Hebrew** names and pairs each one through the
// prelude's own `#let`, so only the Hebrew half is a literal to be scraped. That
// is the point rather than an obstacle: the English half used to be ten more
// literals somebody had to type correctly, and this fence used to check that
// they had — which is checking that a copy is accurate instead of checking that
// there is no copy. So the scrape covers the Hebrew, and one assertion covers
// every English spelling at once by naming the mechanism.
ok("and pairs each name through the prelude", /bothSpellings\(/.test(LANG_TS), () =>
  "addNotes no longer expands its names — the English spellings are back to being " +
    "a hand-written list, and the one that gets forgotten goes unpainted");
const byFamily = new Set([...TIER_FAMILY, ...BAND_FAMILY, ...PAGEBAND_FAMILY]);
for (const name of NOTE_BODY_COMMANDS) {
  if (byFamily.has(name)) continue;
  // Hebrew-named entries only; their English twins are the mechanism's job.
  if (!/^[֐-׿]/u.test(name)) continue;
  ok(`the highlighter paints #${name}`, painted.has(name), () =>
    `#${name} is in no addNotes() call — it would compile and go unpainted`);
}

}
