// The document's language, and what gets written in it.
//
// The finding, in the writer's own words, on an English document: *"Wait! now,
// everything is coming in in Hebrew. I don't know why. this is puzzling."*
// Three separate causes, and the third is the one that made it feel arbitrary:
//
//   1. `plan` answers a note **before** `insertionAt`, so a note marker was the
//      one insertion that never passed through the translation every other
//      command got. Notes are the largest command family in this application.
//   2. `פריט`, `תא` and `כותרת_תא` are written without a `#`, because they live
//      inside an argument list. `scan` reads a bare name in a bare snippet as
//      prose — correctly — so the list item, the table cell and the header cell
//      went in in Hebrew whatever the document was.
//   3. `docLang`'s prose rule was `/\p{Script=Hebrew}/.test(doc)`: *any* Hebrew
//      letter made the whole document Hebrew. An English sefer quotes Hebrew,
//      so one posuk flipped every later insertion, which put more Hebrew in,
//      which made the next test even less likely to come out the other way.
//      A one-way test on a bilingual document is a ratchet.
//
// This file is the fence. It walks the registry and the note chooser rather
// than a handful of examples, because the defect was never in one command.

import { check, ok } from "./harness.mjs";
import { stubEdits, settledEdits } from "./fakeedits.mjs";
import { facts } from "../tools/facts.mjs";
import { hasKey, setLang, t } from "../.tmp-test/i18n.mjs";
import { dirOf } from "../tools/paths.mjs";
import { readFile } from "node:fs/promises";
import path from "node:path";

const SRC = path.resolve(dirOf(import.meta.url), "..", "src");
import { translated } from "../.tmp-test/mode.mjs";
import { applyPick, destinationLines, hasLine, noteFor } from "../.tmp-test/notes.mjs";
import { DESTINATIONS, PRESETS, pickLine, presetLines } from "../.tmp-test/channels.mjs";

const HEBREW = /\p{Script=Hebrew}/u;

/**
 * The Hebrew a template is **allowed** to keep when it is written in English.
 *
 * Every entry is a value the engine compares against a Hebrew literal and
 * nothing else, so an English spelling would be a document that does not
 * compile. They are listed one by one rather than waved past by a pattern,
 * because the list is the count of what the engine still owes the other
 * language — and a list that has to be edited is a list somebody reads.
 */
const ALLOWED = [
  // Numbering schemes. `מספור: "א"` says *number these with Hebrew letters*,
  // which an English work on Hebrew sources does as often as not.
  '"א"',
  '"ב"',
  // The sample ordinal on a siman and a seif, for the same reason.
  "[א׳]",
  "[א]",
];

// What is **not** on that list, and was: `פריסה: "צד"` and `תצוגה: "סופי"`.
// Those are enum values, compared by the prelude against a fixed set of names
// rather than used as data, and until `_en_values` existed there was no English
// spelling to give them — an English command taking an English parameter and a
// Hebrew value. Two of them, invisible precisely because they are two lines in
// a file of two thousand. `english_commands.rs` holds the engine's half.

/** What Hebrew survives translation into English, minus what is allowed. */
function leftover(snippet) {
  let rest = translated(snippet, "en");
  for (const allowed of ALLOWED) rest = rest.split(allowed).join("");
  return HEBREW.test(rest) ? rest : null;
}

export async function run() {

// ------------------------------------------------- 1. which language a document is
//
// Which language a document is written in — the call the caret sits inside,
// then the majority of its commands, then the majority of its letters, with the
// page direction as the tiebreak — is the engine's `insertedit doc-lang` now
// (#444). Its answers (`insertedit · doc-lang`) and the separators a snippet
// needs at a caret (`insertedit · plan`) are asked over the loopback in
// `test/rules/editrules.mjs`. What is left here is `translated`, the view's
// half: a template's command, parameter and content words in the document's
// language, which the next section walks over the whole registry.

// --------------------------------------- 2. every registry template, in English

{
  const commands = facts().commands;
  ok("the registry is not empty", commands.length > 0);
  const guilty = commands
    .map((c) => [c.en, leftover(c.insert)])
    .filter(([, rest]) => rest !== null)
    .map(([en, rest]) => `${en}: ${rest}`);
  check("no registry template writes Hebrew into an English document", guilty, []);
}

// --------------------------------------- 2b. no template ships a placeholder
//
// A slot the writer fills in arrives empty. The four that did not — `#גמרא` came
// as `[ברכות][ב.]`, `#פסוק` as `[מקור][]`, `#רשימת_הגדרות` as `הגדרה[מונח][]`
// and `#עם_פירוש` as `([], [הפירוש])` — put words into the document that looked
// exactly like text the writer had typed. Stated as a rule over all 115 rather
// than as four fixes, because four was how many there happened to be.
//
// A *named* argument is exempt: `כותרת: [הערות]` is a title the block needs and
// a value the writer may keep, which is a default and not a stand-in.
{
  /**
   * The content runs a writer has to fill in.
   *
   * Everything inside a **named** argument is dropped first, at any depth:
   * `סמן: ([◆], [–])` is two list markers and `כותרת: [הערות]` is a title, and
   * both are values the command was given rather than slots left for the
   * writer. What is left is positional content — `#גמרא[…][…]` — which is where
   * a placeholder can hide.
   */
  const positional = (insert) => {
    let depth = 0;
    let named = -1; // the depth at which a named argument's value is being read
    let out = "";
    for (let i = 0; i < insert.length; i++) {
      const ch = insert[i];
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") {
        depth--;
        if (named > depth) named = -1;
      } else if (ch === ":" && named < 0) named = depth;
      else if (ch === "," && named === depth) named = -1;
      if (named < 0) out += ch;
    }
    return [...out.matchAll(/\[([^[\]]*)\]/gu)].map((m) => m[1]);
  };
  // The two sample ordinals that are a series' first term rather than a
  // stand-in — `#סימן` and `#סעיף` are continued by the numbering commands,
  // which read what is there.
  const SERIES_START = ["א׳", "א"];
  const guilty = facts()
    .commands.flatMap((c) =>
      positional(c.insert)
        .filter((v) => v !== "" && v !== "|" && !SERIES_START.includes(v))
        .map((v) => `${c.en}: [${v}]`),
    );
  check("no command template ships placeholder content", guilty, []);
}

// The three that have no `#`, called out by name — they are the buttons a
// writer presses most and they were the ones nothing translated.
check("a bare list item", translated("פריט[|]", "en"), "item[|]");
check("a bare table cell", translated("תא[|]", "en"), "cell[|]");
check("a bare header cell", translated("כותרת_תא[|]", "en"), "headcell[|]");
check("and back again", translated("item[|]", "he"), "פריט[|]");

// Content, as opposed to vocabulary: the words inside the brackets.
check(
  "an apparatus title is translated with the command",
  translated("#הערות_בסוף(כותרת: [הערות])", "en"),
  "#endnotes(title: [Notes])",
);
check(
  "and a stream's name, in both places it is written",
  translated('#הגדרות_זרמים(זרמים: ("ביאור", "מקורות"))', "en"),
  '#streams_config(streams: ("Explanation", "Sources"))',
);
// Inside a `[…]` body a `"` is a gershayim and not a string literal, so the
// content table — which rewrites *values* — leaves prose alone. The value scan
// and the string scan are the lexer's, not a regex over quotes (#304).
check(
  "prose in a body is not a string value",
  translated('#הדגשה[דבר "צד" כאן]', "en"),
  '#bold[דבר "צד" כאן]',
);

// The writer's own text never passes through the translation table when the
// selection is wrapped: `insertedit plan` splices the selection in after
// translating the snippet. That rule is the engine's now (#444) and is checked
// in `test/rules/editrules.mjs` over the loopback.

// --------------------------------------- 3. every destination, in English

{
  // Asked as *no Hebrew at all*, not through `leftover`. `leftover` translates
  // the snippet first and then looks for what is left, which is the right
  // question about a table entry that is going to be translated on its way in —
  // and the wrong one here, because a destination is built in the target
  // language rather than translated into it. Asked the loose way, a mutation
  // that wrote every channel name in Hebrew was caught for exactly one of the
  // six: the other five have a pairing in the content table, so `translated`
  // quietly cleaned them up and the fence reported them as English.
  const guilty = [];
  for (const d of DESTINATIONS) {
    const pick = { dest: d.id, region: d.id === "region" ? "shaar" : null };
    const lines = destinationLines(pick, "en", "סוף");
    for (const s of [pickLine(pick, "en"), ...lines.head, ...lines.tail]) {
      if (HEBREW.test(s)) guilty.push(`${d.id}: ${s}`);
    }
  }
  check("no destination writes Hebrew into an English document", guilty, []);
  // …and the presets, which write a region declaration as well.
  const madeGuilty = [];
  for (const p of PRESETS) {
    const lines = presetLines(p, "en");
    for (const s of [...lines.head, ...lines.tail]) {
      // A region's *name* is the writer's own word and is deliberately not
      // translated — `#region("Sources")` would name a region that does not
      // exist. So the names are cut out before the line is read for Hebrew.
      const bare = s.replace(/"[^"]*"/g, '""');
      if (HEBREW.test(bare)) madeGuilty.push(`${p.id}: ${s}`);
    }
  }
  check("no preset writes a Hebrew command or parameter into an English document", madeGuilty, []);
}

// The path itself, not just the strings: `plan` short-circuits to `note` before
// `insertionAt`, so this is the assertion that the short-circuit translates too.
//
// Which language a document is, and what a snippet becomes at a caret, are the
// engine's `insertedit` answers now (#444). The node suite has no engine, so a
// stub answers both from the text, and the pick is repeated until the shelf has
// the answers the writer's redraw would see.
const edits = stubEdits({
  insertEdit: (text, op, args) => {
    if (op === "doc-lang") {
      const he = (text.match(/\p{Script=Hebrew}/gu) ?? []).length;
      const en = (text.match(/[A-Za-z]/g) ?? []).length;
      return { lang: he > en ? "he" : en > he ? "en" : (args.whenSilent ?? "he") };
    }
    if (op === "plan") return { result: { kind: "edit", text: args.snippet, cursor: 0 } };
    return {};
  },
});
const settledPick = async (...args) => {
  let r;
  for (let i = 0; i < 4; i++) {
    r = applyPick(...args);
    await settledEdits();
  }
  return r;
};
try {
{
  const doc = "An English page, and a footnote goes here.\n";
  const at = doc.indexOf("here");
  const found = noteFor("#הערה[|]");
  ok("the footnote is still a note", !!found);
  const r = await settledPick(doc, at, found.pick, false, { marker: found.marker });
  ok("a footnote in an English document is #fnote", r.text.includes("#fnote["));
  ok("and not #הערה", !r.text.includes("#הערה["));
}

// The scaffolding as well as the marker — the placement line and the dump call
// are both source the writer has to read and edit.
{
  const doc = "An English page, and an endnote goes here.\n";
  const r = await settledPick(doc, 10, { dest: "end", region: null }, false);
  check("the scaffolding it adds is English", leftover(r.text), null);
  ok("…and it is the destination's own line", r.text.includes('#channel("end", placement: "document")'));
  ok("…with the call that prints the block", r.text.includes('#show_region("end")'));
}

// A Hebrew document keeps every one of them Hebrew, which is the other half of
// "follows the document" and the half a one-way fix would have broken.
{
  const doc = "עמוד בעברית, וכאן באה הערה.\n";
  const found = noteFor("#הערה[|]");
  const r = await settledPick(doc, 12, found.pick, false, { marker: found.marker });
  ok("a footnote in a Hebrew document is #הערה", r.text.includes("#הערה["));
}
} finally {
  edits.restore();
}

// ------------------------------------------------- 4. scaffolding, asked in both

ok("a dump call is recognised in Hebrew", hasLine("#הערות_בסוף()\n", "#הערות_בסוף()"));
ok(
  "and the same one recognised through its English spelling",
  hasLine("#endnotes()\n", "#הערות_בסוף()"),
);
ok(
  "and the reverse, so neither language gets a second footer",
  hasLine("#הערות_בסוף()\n", "#endnotes()"),
);

// ------------------------------------------------- 5. the whole path, end to end

{
  // The template in the document's language; where it lands and what separators
  // it needs is the engine's `insertedit plan` (`test/rules/editrules.mjs`).
  const out = translated("#טבלה(עמודות: (1fr, 1fr),\n  כותרת_תא[|], כותרת_תא[],\n)", "en");
  check("a table is written in English", leftover(out), null);
  ok("with English parameters", out.includes("columns:"));
}

// ------------------------------------------- 6. the words that are not ours
//
// The find/replace panel belongs to CodeMirror and shipped as CodeMirror wrote
// it — `Find`, `Replace`, `next`, `previous`, `all`, `match case`, `regexp`,
// `by word`, `replace all` — nine English labels in a right-to-left Hebrew
// product, in the one panel a writer opens to look for a word in their sefer.
// Every other surface here is translated; nobody had asked this one.
//
// `EditorState.phrases` is keyed on the library's own literals, so the entries
// live under a `find.` prefix and the English side is deliberately the identity.
// Both dictionaries, because a key in one is a label that silently reverts to
// English the moment somebody switches language — which is the whole bug.

{
  const shown = [
    "Find", "Replace", "next", "previous", "all", "match case",
    "regexp", "by word", "replace", "replace all", "close", "Go to line", "go",
    // The rest of what CodeMirror asks `state.phrase` for: the fold gutter's
    // tooltips, the completion list's name, the lint panel, the announcements
    // and the phrase that names a control character. Unlisted, all of them
    // stayed English in a Hebrew window.
    "Completions", "Selection deleted", "Folded lines", "Unfolded lines", "to",
    "folded code", "unfold", "Fold line", "Unfold line", "Diagnostics",
    "No diagnostics", "replaced match on line $", "replaced $ matches",
    "current match", "on line", "Control character",
  ];
  setLang("he");
  const missing = shown.filter((w) => !hasKey("find." + w));
  check("every label the search panel draws is translated", missing, []);
  const untranslated = shown.filter((w) => t("find." + w) === w);
  check("and none of them is still the English word in Hebrew", untranslated, []);
  const starterSource = () => readFile(path.join(SRC, "starter.ts"), "utf8");
  ok("the starter lists exactly these", (await starterSource()).includes('"replace all",'));
  const listed = /const SEARCH_WORDS = \[([\s\S]*?)\] as const;/u.exec(await starterSource())?.[1] ?? "";
  const declared = [...listed.matchAll(/"([^"]+)"/gu)].map((m) => m[1]);
  check("the list in starter.ts and the dictionary here agree", declared, shown);
}

}
