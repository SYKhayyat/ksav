import { readFileSync } from "node:fs";
import * as reveal from "../.tmp-test/reveal.mjs";
import path from "node:path";
import { dirOf } from "../tools/paths.mjs";
import { check, ok, notOk } from "./harness.mjs";

const SRC = path.resolve(dirOf(import.meta.url), "..", "src");
import {
  scan,
  problems,
  nextName,
  jump,
  bodyOf,
  createBody,
  insertDeferred,
  inlineNoteAt,
  deferInlineNote,
  inlineDeferredNote,
  deferAllInlineNotes,
  inlineAllDeferredNotes,
  deferSnippet,
  resolveDeferred,
  sortBodies,
  printingAnchor,
} from "../.tmp-test/deferred.mjs";
import { applyPick, noteAt, notesIn, retargetNote } from "../.tmp-test/notes.mjs";
import { deferred as deferredRow, install } from "./noterows.mjs";
import { BODY_HOMES, defersBody, COMPANION, includes, includeLine } from "../.tmp-test/deferred.mjs";
import { DESTINATIONS, destinationArg } from "../.tmp-test/channels.mjs";

// Deferred note bodies: the editing model behind #הערה_בשם / #גוף_הערה.
//
// The engine tests prove the page is identical whichever way the source is
// arranged. These prove the *source* transformations: that the pair can be
// found, jumped between, created from either end, and moved in and out without
// the writer losing a word.

export async function run() {

// ---------------------------------------------------------------- scanning

// 1. the plain pair
{
  const t = `ראש#הערה_בשם("א") סוף.\n#גוף_הערה("א")[הביאור]\n`;
  const s = scan(t);
  check("scan: one marker", s.refs.length, 1);
  check("scan: marker name", s.refs[0].name, "א");
  check("scan: no kind by default", s.refs[0].kind, null);
  check("scan: one body", s.defs.length, 1);
  check("scan: body name", s.defs[0].name, "א");
  check("scan: body text", t.slice(s.defs[0].bodyFrom, s.defs[0].bodyTo), "הביאור");
  check("scan: the name span is the name", t.slice(s.refs[0].nameFrom, s.refs[0].nameTo), `"א"`);
}

// 2. the layout argument, and everything else riding along
{
  const s = scan(`#הערה_בשם("א", סוג: מדף_בדרגה, 2)`);
  check("scan: kind", s.refs[0].kind, "מדף_בדרגה");
  check("scan: rest", s.refs[0].rest, "2");
}
{
  const s = scan(`#הערה_בשם("א", סוג: הערתסיום, זרם: "מקורות")`);
  check("scan: kind with a named extra", s.refs[0].kind, "הערתסיום");
  check("scan: named extra survives", s.refs[0].rest, `זרם: "מקורות"`);
}

// 3. the bracket form, which every other Ksav command accepts
{
  const t = `#הערה_בשם[א]\n#גוף_הערה[א][הביאור]`;
  const s = scan(t);
  check("scan: bracketed marker", s.refs[0].name, "א");
  check("scan: bracketed body name", s.defs[0].name, "א");
  check("scan: bracketed body text", t.slice(s.defs[0].bodyFrom, s.defs[0].bodyTo), "הביאור");
  check("scan: the two forms pair up", problems(t).length, 0);
}

// 3b. the bracket form, quoted — the shape the shipped templates write
{
  // `#note_named["scope of this article"]` is in `engine/templates/article-en.ksav`,
  // and `unquote` ran on the definition side and not on the marker side: the
  // two halves of one note had different names, every exported format deleted
  // the note (a marker whose body is not found is replaced with nothing), and
  // the lint called both halves broken. Same missing call, three surfaces.
  const t = `#note_named["scope of this article"]
#note_bodies[
#note_body["scope of this article"][What is discussed here.]
]`;
  const s = scan(t);
  check("scan: quoted bracket marker unquotes", s.refs[0].name, "scope of this article");
  check("scan: quoted bracket body unquotes", s.defs[0].name, "scope of this article");
  check("scan: the quoted pair is not broken", problems(t).length, 0);
  const resolved = resolveDeferred(t);
  ok("resolve: the quoted marker is replaced, not deleted", resolved.includes("What is discussed here."), resolved);
  // The definition is gone — the prose now lives at the marker. The empty
  // `#note_bodies[…]` wrapper stays where the writer put it, which prints
  // nothing and is not this file's business to tidy.
  ok("resolve: and the definition is gone", !resolved.includes("note_body["), resolved);
}

// 4. English aliases
{
  const s = scan(`Start#note_named("a", kind: endnote) end.\n#note_body("a")[the gloss]`);
  check("scan: english marker", s.refs[0].name, "a");
  check("scan: english kind", s.refs[0].kind, "endnote");
  check("scan: english body", s.defs[0].name, "a");
}

// 5. named `שם:` rather than positional
{
  const s = scan(`#הערה_בשם(שם: "א", סוג: הערתסיום)`);
  check("scan: named שם", s.refs[0].name, "א");
  check("scan: named שם leaves kind alone", s.refs[0].kind, "הערתסיום");
}

// 6. commented-out markup is prose, not structure
{
  const s = scan(`// #הערה_בשם("א")\n#הערה_בשם("ב")\n/* #גוף_הערה("ג")[x] */\n`);
  check("scan: skips line comments", s.refs.length, 1);
  check("scan: the live one", s.refs[0].name, "ב");
  check("scan: skips block comments", s.defs.length, 0);
}

// 7. gershayim are Hebrew abbreviations, not string delimiters
{
  const t = `#גוף_הערה("א")[עיין רש"י שם ובשו"ע]\n#הערה_בשם("א")`;
  const s = scan(t);
  check("scan: gershayim don't swallow the document", s.defs.length, 1);
  check("scan: body intact", t.slice(s.defs[0].bodyFrom, s.defs[0].bodyTo), `עיין רש"י שם ובשו"ע`);
  check("scan: marker after gershayim still found", s.refs.length, 1);
}

// 8. a body with brackets inside it
{
  const t = `#גוף_הערה("א")[ראה #הדגשה[כאן] ובטבלה #טבלה(עמודות: 2, תא[א], תא[ב])]`;
  const s = scan(t);
  check("scan: nested groups", t.slice(s.defs[0].bodyFrom, s.defs[0].bodyTo).includes("תא[ב]"), true);
}

// An include is a call on a line of its own, read off the scan (#304).
{
  ok("includes: its own line", includes(includeLine("ביאורים") + "\n", "ביאורים"));
  check("includes: prose is not an include", includes('ראו #כלול("ביאורים") כאן\n', "ביאורים"), false);
  check("includes: a comment is not an include", includes('// #כלול("ביאורים")\n', "ביאורים"), false);
  check("includes: another name is not this one", includes(includeLine("ביאורים") + "\n", "מקורות"), false);
}

// 9. the bodies region
{
  const s = scan(`טקסט\n#גופי_הערות[\n#גוף_הערה("א")[x]\n]\n`);
  ok("scan: finds the region", s.region);
  check("scan: the body is inside the region", s.defs[0].from > s.region.innerFrom, true);
}

// 10. a half-typed definition is not a definition
{
  check("scan: no body group yet", scan(`#גוף_הערה("א")`).defs.length, 0);
  check("scan: unclosed body", scan(`#גוף_הערה("א")[חצי`).defs.length, 0);
}

// ---------------------------------------------------------------- the lint

// 11. the two silent failures deferring introduces
{
  const p = problems(`#הערה_בשם("חסר") #הערה_בשם("קיים")\n#גוף_הערה("קיים")[x]\n#גוף_הערה("יתום")[y]`);
  check("lint: two problems", p.length, 2);
  check("lint: dangling first", p[0].kind, "dangling");
  check("lint: dangling name", p[0].name, "חסר");
  check("lint: orphan", p[1].kind, "orphan");
  check("lint: orphan name", p[1].name, "יתום");
}

// 12. a duplicate body is reported, and is not also called an orphan
{
  const p = problems(`#הערה_בשם("א")\n#גוף_הערה("א")[first]\n#גוף_הערה("א")[second]`);
  check("lint: one problem", p.length, 1);
  check("lint: duplicate", p[0].kind, "duplicate");
}

// 13. a healthy document is quiet
{
  check("lint: nothing to say", problems(`#הערה_בשם("א")\n#גוף_הערה("א")[x]`).length, 0);
  check("lint: no notes at all", problems(`סתם טקסט`).length, 0);
}

// ---------------------------------------------------------------- naming

// 14. the writer never types a name
{
  check("name: first", nextName(`סתם טקסט`), "1");
  check("name: skips used", nextName(`#הערה_בשם("1") #גוף_הערה("2")[x]`), "3");
  check("name: fills a gap", nextName(`#הערה_בשם("1") #הערה_בשם("3")`), "2");
  check("name: ignores non-numeric names", nextName(`#הערה_בשם("רש״י")`), "1");
}

// ---------------------------------------------------------------- jumping

// 15. one key, both directions
{
  const t = `ראש#הערה_בשם("א") סוף.\n#גוף_הערה("א")[הביאור]\n`;
  const onRef = jump(t, t.indexOf(`#הערה_בשם`) + 3);
  check("jump: marker → body", onRef.kind, "toBody");
  check("jump: lands in the body", t.slice(onRef.pos, onRef.pos + 5), "הביאו");

  const back = jump(t, t.indexOf(`#גוף_הערה`) + 3);
  check("jump: body → marker", back.kind, "toMarker");
  check("jump: lands on the marker", back.pos, t.indexOf(`#הערה_בשם`));

  check("jump: nothing under the caret", jump(t, 0), null);
}

// 16. the create half — the key does not report an error, it writes the line
{
  const t = `ראש#הערה_בשם("א") סוף.`;
  const j = jump(t, t.indexOf("בשם"));
  check("jump: body missing", j.kind, "bodyMissing");
  check("jump: knows the name", j.name, "א");
}
{
  const t = `#גוף_הערה("א")[הביאור]`;
  const j = jump(t, 3);
  check("jump: marker missing", j.kind, "markerMissing");
}

// 17. innermost wins — a marker inside a body jumps to its own body
{
  const t = `#גוף_הערה("א")[הפירוש#הערה_בשם("ב")]\n#גוף_הערה("ב")[על הפירוש]`;
  const j = jump(t, t.indexOf(`#הערה_בשם`) + 3);
  check("jump: innermost", j.kind, "toBody");
  check("jump: to the inner body", t.slice(j.pos, j.pos + 4), "על ה");
}

// 18. reading a body without moving — for the hover preview
{
  const t = `#הערה_בשם("א")\n#גוף_הערה("א")[הביאור]`;
  check("bodyOf", bodyOf(t, "א"), "הביאור");
  check("bodyOf: missing", bodyOf(t, "ב"), null);
}

// ---------------------------------------------------------------- creating

// 19. filing a body when the document has none
{
  const t = `ראש#הערה_בשם("א") סוף.`;
  const c = createBody(t, "א");
  ok("create: the body exists now", c.text.includes(`#גוף_הערה("א")[]`));
  check("create: caret is inside the brackets", c.text[c.caret - 1], "[");
  check("create: caret is before the closer", c.text[c.caret], "]");
  check("create: the document is now consistent", problems(c.text).length, 0);
}

// 20. filing next to the bodies that are already there
{
  const t = `#הערה_בשם("א")#הערה_בשם("ב")\n\n#גוף_הערה("א")[first]\n`;
  const c = createBody(t, "ב");
  const s = scan(c.text);
  check("create: two bodies", s.defs.length, 2);
  check("create: appended after the last", s.defs[1].name, "ב");
  check("create: consistent", problems(c.text).length, 0);
}

// 21. filing into the region, when the writer made one
{
  const t = `#הערה_בשם("א")\n#גופי_הערות[\n]\n`;
  const c = createBody(t, "א");
  const s = scan(c.text);
  check("create: inside the region", s.defs[0].from > s.region.innerFrom, true);
  check("create: still inside", s.defs[0].to < s.region.innerTo, true);
}

// 22. a fresh deferred note from nothing
{
  const t = `ראש סוף.`;
  const c = insertDeferred(t, 3);
  const s = scan(c.text);
  check("insert: a marker", s.refs.length, 1);
  check("insert: and its body", s.defs.length, 1);
  check("insert: matched", s.refs[0].name, s.defs[0].name);
  check("insert: marker at the caret", c.text.slice(0, 3), "ראש");
  check("insert: caret in the body", c.text[c.caret], "]");
  check("insert: consistent", problems(c.text).length, 0);
}
{
  // …in whatever layout the chooser picked
  const c = insertDeferred(`ראש`, 3, "הערתסיום");
  ok("insert: carries the layout", c.text.includes(`סוג: הערתסיום`));
}

// ---------------------------------------------------------------- exile

// 23. finding the note under the caret
{
  const t = `ראש#הערה[הביאור] סוף.`;
  const n = inlineNoteAt(t, t.indexOf("הביאור") + 2);
  check("at: command", n.cmd, "הערה");
  check("at: body", t.slice(n.bodyFrom, n.bodyTo), "הביאור");
  notOk("at: outside any note", inlineNoteAt(t, 1));
}
{
  // innermost: the caret is in the inner note, so that is the one meant
  const t = `#הערה[חיצונית #הערה[פנימית] עוד]`;
  const n = inlineNoteAt(t, t.indexOf("פנימית") + 1);
  check("at: innermost body", t.slice(n.bodyFrom, n.bodyTo), "פנימית");
}

// 24. sending the prose to the end
{
  const t = `ראש#הערה[הביאור] סוף.\n`;
  const c = deferInlineNote(t, t.indexOf("הביאור") + 1);
  ok("defer: marker left behind", c.text.includes(`#הערה_בשם("1")`));
  ok("defer: prose at the end", c.text.includes(`#גוף_הערה("1")[הביאור]`));
  notOk("defer: the inline body is gone from the sentence", /ראש#הערה\[/.test(c.text));
  check("defer: consistent", problems(c.text).length, 0);
  check("defer: caret stays in the sentence", c.text.slice(c.caret, c.caret + 5), " סוף.");
}

// 25. the layout and its arguments are preserved exactly
{
  const t = `ראש#מדף_בדרגה(2)[הביאור] סוף.`;
  const c = deferInlineNote(t, t.indexOf("הביאור"));
  ok("defer: keeps the layout", c.text.includes(`סוג: מדף_בדרגה`));
  ok("defer: keeps its argument", c.text.includes(`, 2)`));
}
{
  const t = `ראש#הערתסיום(זרם: "מקורות")[הביאור] סוף.`;
  const c = deferInlineNote(t, t.indexOf("הביאור"));
  ok("defer: keeps a named argument", c.text.includes(`זרם: "מקורות"`));
  ok("defer: and the layout", c.text.includes(`סוג: הערתסיום`));
}

// 26. a command that is not a note is left alone
{
  notOk("defer: declines non-notes", deferInlineNote(`#הדגשה[טקסט]`, 4));
}

// ---------------------------------------------------------------- recall

// 27. bringing it back
{
  const t = `ראש#הערה_בשם("1") סוף.\n\n#גוף_הערה("1")[הביאור]\n`;
  const c = inlineDeferredNote(t, t.indexOf("בשם"));
  ok("recall: inline again", c.text.includes(`#הערה[הביאור]`));
  notOk("recall: the body is gone", c.text.includes(`#גוף_הערה`));
  check("recall: consistent", problems(c.text).length, 0);
}

// 28. the round trip gives the document back
{
  for (const t of [
    `ראש#הערה[הביאור] סוף.\n`,
    `ראש#מדור_בדרגה(2)[הביאור] סוף.\n`,
    `ראש#הערתסיום(זרם: "מקורות")[הביאור] סוף.\n`,
    `ראש#הערה[עיין רש"י שם] סוף.\n`,
  ]) {
    const out = deferInlineNote(t, t.indexOf("הביאור") >= 0 ? t.indexOf("הביאור") : t.indexOf("רש"));
    const back = inlineDeferredNote(out.text, out.text.indexOf("בשם"));
    check(`round trip: ${t.trim().slice(0, 24)}`, back.text, t);
  }
}

// 29. recall declines rather than silently duplicating
{
  const t = `א#הערה_בשם("1") ב#הערה_בשם("1")\n#גוף_הערה("1")[הביאור]`;
  notOk("recall: two markers, one body — declines", inlineDeferredNote(t, t.indexOf("בשם")));
}
{
  notOk("recall: nothing to bring back", inlineDeferredNote(`#הערה_בשם("1")`, 5));
}

// ---------------------------------------------------------------- the bulk move

// 30. every note at once — the migration path for a document that exists
{
  const t = `א#הערה[ראשונה] ב#הערה[שנייה] ג#מדור_א[שלישית] ד.\n`;
  const { text, moved } = deferAllInlineNotes(t);
  check("all: moved three", moved, 3);
  check("all: consistent", problems(text).length, 0);
  const s = scan(text);
  check("all: three markers", s.refs.length, 3);
  check("all: three bodies", s.defs.length, 3);
  check("all: distinct names", new Set(s.defs.map((d) => d.name)).size, 3);
  check("all: layout preserved", s.refs[2].kind, "מדור_א");
  ok("all: prose intact", text.includes("ראשונה") && text.includes("שנייה") && text.includes("שלישית"));
  notOk("all: no inline note left in the sentence", /[א-ת]#הערה\[/.test(text));
}

// 31. a note inside a note travels with its parent, it is not hoisted separately
{
  const t = `א#הערה[חיצונית #הערה[פנימית]] ב.\n`;
  const { text, moved } = deferAllInlineNotes(t);
  check("all: one top-level note moved", moved, 1);
  ok("all: the nested note rode along", text.includes(`#הערה[פנימית]`));
  check("all: consistent", problems(text).length, 0);
}

// 32. names do not collide with what is already deferred
{
  const t = `א#הערה[חדשה] ב#הערה_בשם("1")\n#גוף_הערה("1")[קיימת]\n`;
  const { text } = deferAllInlineNotes(t);
  const s = scan(text);
  check("all: no name reused", new Set(s.defs.map((d) => d.name)).size, s.defs.length);
  check("all: consistent", problems(text).length, 0);
}

// 33. nothing to do is not an edit
{
  const t = `סתם טקסט בלי הערות.\n`;
  const r = deferAllInlineNotes(t);
  check("all: nothing moved", r.moved, 0);
  check("all: text untouched", r.text, t);
}

// 34. a commented-out note is prose and stays put
{
  const t = `// #הערה[מוסתרת]\nא#הערה[אמיתית] ב.\n`;
  const { text, moved } = deferAllInlineNotes(t);
  check("all: only the live note", moved, 1);
  ok("all: the comment is untouched", text.includes(`// #הערה[מוסתרת]`));
}

// ---------------------------------------------------------------- exporting

// 35. everything downstream that must SEE the body gets it put back
{
  const t = `ראש#הערה_בשם("1") סוף.\n\n#גוף_הערה("1")[הביאור]\n`;
  const r = resolveDeferred(t);
  check("resolve: inline again", r, `ראש#הערה[הביאור] סוף.\n`);
}
{
  const t = `ראש#הערה_בשם("1", סוג: הערתסיום, זרם: "מקורות") סוף.\n#גוף_הערה("1")[הביאור]\n`;
  ok("resolve: the layout comes back", resolveDeferred(t).includes(`#הערתסיום(זרם: "מקורות")[הביאור]`));
}
{
  // A body used twice is duplicated — which is what the page does, and what a
  // Word file has to contain.
  const t = `א#הערה_בשם("1") ב#הערה_בשם("1")\n#גוף_הערה("1")[חוזר]`;
  const r = resolveDeferred(t);
  check("resolve: both markers", (r.match(/חוזר/gu) ?? []).length, 2);
  notOk("resolve: no definitions left", r.includes("#גוף_הערה"));
}
{
  // Deferred inside deferred: expanded until nothing is left to expand.
  const t = `א#הערה_בשם("1") ב.\n#גוף_הערה("1")[חיצונית#הערה_בשם("2")]\n#גוף_הערה("2")[פנימית]\n`;
  const r = resolveDeferred(t);
  ok("resolve: nested expanded", r.includes(`#הערה[חיצונית#הערה[פנימית]]`));
  notOk("resolve: nothing deferred remains", r.includes("בשם") || r.includes("גוף_הערה"));
}
{
  // A marker with no body has nothing to say in a Word file.
  const r = resolveDeferred(`א#הערה_בשם("חסר") ב.`);
  notOk("resolve: dangling marker dropped", r.includes("הערה_בשם"));
  ok("resolve: the sentence survives", r.includes("א") && r.includes("ב."));
}
{
  // A body that refers to itself would expand forever; it stops instead.
  const r = resolveDeferred(`א#הערה_בשם("1")\n#גוף_הערה("1")[עצמי#הערה_בשם("1")]`);
  ok("resolve: a cycle terminates", typeof r === "string" && r.length < 4000);
}
{
  check("resolve: a document with no notes is untouched", resolveDeferred(`סתם טקסט.\n`), `סתם טקסט.\n`);
}

// 36. the Word/Markdown export therefore carries deferred notes as footnotes
//
// The export is the engine's now (#442) and this is its own test:
// `engine/src/docformat.rs`, `a_deferred_note_exports_as_the_note_it_stands_for`.
// The view no longer has a Markdown writer to test here.

// ---------------------------------------------------------------- the chooser

// 35. the snippet rewrite, layout by layout
{
  check("snippet: plain footnote", deferSnippet(`#הערה[|]`, "1").marker, `#הערה_בשם("1")`);
  check("snippet: named layout", deferSnippet(`#מדף_א[|]`, "1").marker, `#הערה_בשם("1", סוג: מדף_א)`);
  check("snippet: with an argument", deferSnippet(`#מדור_בדרגה(2)[|]`, "1").marker, `#הערה_בשם("1", סוג: מדור_בדרגה, 2)`);
  check("snippet: the caret follows the prose", deferSnippet(`#הערה[|]`, "1").body, `#גוף_הערה("1")[|]`);
  notOk("snippet: declines a non-note", deferSnippet(`#הדגשה[|]`, "1"));
}

// 36. every destination survives the deferred path
//
// The engine tests prove the *page* is identical either way. This proves the
// chooser cannot emit a source that is inconsistent — a marker with no body, or
// a destination silently lost on the way through.
{
  for (const d of DESTINATIONS) {
    const pick = { dest: d.id, region: d.id === "region" ? "שער" : null };
    const r = applyPick("ראש סוף.\n", 3, pick, true);
    const s = scan(r.text);
    check(`chooser/${d.id}: one marker`, s.refs.length, 1);
    check(`chooser/${d.id}: one body`, s.defs.length, 1);
    check(`chooser/${d.id}: consistent`, problems(r.text).length, 0);
    // A note is `#הערה` wherever it prints, so the marker's `סוג` stays the
    // default and the destination rides on the same call as an argument. That
    // is the whole difference between this model and the eighteen commands it
    // replaced, and it is what makes moving an apparatus one word.
    check(`chooser/${d.id}: no layout command`, s.refs[0].kind, null);
    const arg = destinationArg(pick, "he");
    check(`chooser/${d.id}: the destination rides on the marker`, s.refs[0].rest, arg);
    // The caret lands in the body, which is what the writer is about to type.
    check(`chooser/${d.id}: caret in the body`, r.text[r.caret], "]");
  }
  // A tiered marker is written verbatim — a sub-note is the same destination as
  // its parent and there is no vocabulary for it in a pick, so `sel.marker` is
  // what carries it. This is the one case where the command is not `#הערה`.
  const tier = applyPick("ראש סוף.\n", 3, { dest: "foot", region: null }, true, {
    marker: "#הערה_ב[|]",
  });
  check("chooser/tier: the tier is kept", scan(tier.text).refs[0].kind, "הערה_ב");
}

// 37. the destination's own scaffolding still gets written, and the body sits after it
{
  const r = applyPick("ראש סוף.\n", 3, { dest: "end", region: null }, true);
  ok("chooser: the destination is placed", r.text.includes('#ערוץ("סוף", מיקום: "סוף")'));
  ok("chooser: and its block is printed", r.text.includes('#הצג_אזור("סוף")'));
  ok(
    "chooser: the body is filed after the dump call",
    r.text.indexOf("#גוף_הערה") > r.text.indexOf("#הצג_אזור"),
  );
}

// 38. inline remains the default, unchanged
{
  const r = applyPick("ראש סוף.\n", 3, { dest: "foot", region: null });
  ok("chooser: still inline by default", r.text.includes("#הערה[]"));
  notOk("chooser: no body filed", r.text.includes("#גוף_הערה"));
}

// ---------------------------------------------------------------- 39. order
//
// The list at the foot of the file must read in the order of the text.
//
// Bodies were filed by appending, so the order was the order the notes were
// *written*: add a note to the first paragraph of a finished chapter and its
// prose lands underneath the note from the last page. org-mode has the same
// defect and the same answer — a definition belongs where its reference does.

/** The names of the filed bodies, top to bottom. */
const filed = (text) => scan(text).defs.map((d) => d.name);

// A note added before every existing one is filed above them, not under them.
{
  const doc = 'סוף המשפט#הערה_בשם("1")\n\n#גוף_הערה("1")[אחרונה]\n';
  const at = doc.indexOf("סוף");
  const r = insertDeferred(doc, at);
  check("a note added earlier in the text is filed first", filed(r.text), ["2", "1"]);
}

// And one added after them still goes last.
{
  const doc = 'ראש#הערה_בשם("1") ואז סוף.\n\n#גוף_הערה("1")[ראשונה]\n';
  const r = insertDeferred(doc, doc.indexOf(" ואז סוף") + 8);
  check("a note added later in the text is filed last", filed(r.text), ["1", "2"]);
}

// Between two: the new body lands between their bodies.
{
  const doc =
    'א#הערה_בשם("1") ב ג#הערה_בשם("2")\n\n#גוף_הערה("1")[ראשונה]\n#גוף_הערה("2")[שלישית]\n';
  const r = insertDeferred(doc, doc.indexOf(" ב ") + 2);
  check("a note added between two is filed between them", filed(r.text), ["1", "3", "2"]);
}

// The repair for the documents that already exist.
{
  const scrambled =
    'א#הערה_בשם("7") ב#הערה_בשם("3") ג#הערה_בשם("5")\n\n' +
    '#גוף_הערה("5")[גימל]\n#גוף_הערה("7")[אלף]\n#גוף_הערה("3")[בית]\n';
  const s = sortBodies(scrambled);
  check("sorting puts the bodies in marker order", filed(s.text), ["1", "2", "3"]);
  ok("and the prose travels with its name", /#גוף_הערה\("1"\)\[אלף\]/.test(s.text));
  ok("the second is the second marker's", /#גוף_הערה\("2"\)\[בית\]/.test(s.text));
  ok("the markers are renumbered to match", /א#הערה_בשם\("1"\) ב#הערה_בשם\("2"\)/.test(s.text));
  check("and it says how many moved", s.moved > 0, true);
  check("running it again changes nothing", sortBodies(s.text).text, s.text);
}

// A name the writer chose is theirs. Renumbering `רש״י` to `2` would be the
// panel destroying the writer's own text to tidy something they never asked to
// be tidy, and it also has to not collide with the numbers around it.
{
  const mixed =
    'א#הערה_בשם("4") ב#הערה_בשם("רש״י") ג#הערה_בשם("2")\n\n' +
    '#גוף_הערה("2")[גימל]\n#גוף_הערה("רש״י")[בית]\n#גוף_הערה("4")[אלף]\n';
  const s = sortBodies(mixed);
  check("a writer's own name survives the sort", filed(s.text), ["1", "רש״י", "2"]);
  ok("and its body is still its own", /#גוף_הערה\("רש״י"\)\[בית\]/.test(s.text));
}

// A body whose marker was deleted has no place in reading order, so it keeps the
// end of the list rather than being dropped or shuffled to an arbitrary middle.
{
  const orphaned =
    'א#הערה_בשם("2")\n\n#גוף_הערה("9")[יתום]\n#גוף_הערה("2")[אלף]\n';
  const s = sortBodies(orphaned);
  check("an orphan body sorts last", filed(s.text), ["1", "9"]);
  ok("and is not renumbered onto a live name", s.text.includes('#גוף_הערה("9")[יתום]'));
}

// Nothing but the definitions moves: the whitespace, the blank lines and any
// prose between them are the writer's and stay put.
{
  const spaced =
    'א#הערה_בשם("2") ב#הערה_בשם("1")\n\n' +
    '// ההערות:\n\n#גוף_הערה("1")[שנייה]\n\n#גוף_הערה("2")[ראשונה]\n';
  const s = sortBodies(spaced);
  ok("the comment between them stays where it was", s.text.includes("// ההערות:\n\n#גוף_הערה"));
  ok("the blank line between the bodies survives", /\]\n\n#גוף_הערה/.test(s.text));
}

// ------------------------------------------------- and back again, in bulk
//
// Where the note bodies live has to be changeable *after the notes already
// exist*, and it was changeable in one direction only: a document could be swept
// to the org-mode arrangement with one press and could not be swept back. A
// switch that goes one way is not a switch, and a writer who tried it on a
// finished sefer had three hundred notes to move by hand.

{
  const inline = "בראשית#הערה[עיין שם] ברא#הערה[ועיין עוד] אלקים.\n";
  const away = deferAllInlineNotes(inline);
  check("every note went to the end", away.moved, 2);
  const back = inlineAllDeferredNotes(away.text);
  check("and every one came back", back.moved, 2);
  check("the document is the one we started with", back.text.trim(), inline.trim());
}

{
  // Round-tripping must not lose what the marker said about *where* the note
  // prints — that is the whole of `סוג`, and dropping it turns an endnote into
  // a footnote on the way home.
  const t = 'א#הערה_בשם("1", סוג: הערתסיום)\n\n#גוף_הערה("1")[בסוף]\n';
  const r = inlineAllDeferredNotes(t);
  check("a marker with a layout comes back as that layout", r.moved, 1);
  ok("…and it is the endnote it was", r.text.includes("#הערתסיום[בסוף]"));
}

{
  // Two markers for one name would have to duplicate the prose, and silently
  // doubling a note is worse than declining to move it.
  const shared = 'א#הערה_בשם("1") ב#הערה_בשם("1")\n\n#גוף_הערה("1")[אחת]\n';
  const r = inlineAllDeferredNotes(shared);
  check("a name with two markers is left alone", r.moved, 0);
  check("and the document is untouched", r.text, shared);
}

{
  // A marker whose prose has not been written is a note the writer has not
  // finished, not a note to delete.
  const half = 'א#הערה_בשם("1") ב#הערה_בשם("2")\n\n#גוף_הערה("2")[שנייה]\n';
  const r = inlineAllDeferredNotes(half);
  check("the finished one moves", r.moved, 1);
  ok("the dangling marker stays a marker", r.text.includes('#הערה_בשם("1")'));
  ok("…and the finished one is inline", r.text.includes("#הערה[שנייה]"));
}

{
  // A partly-deferred document is legal — that is what the per-note override
  // is — so a bulk move in either direction leaves the other half alone.
  const mixed = 'א#הערה[קרובה] ב#הערה_בשם("1")\n\n#גוף_הערה("1")[רחוקה]\n';
  const r = inlineAllDeferredNotes(mixed);
  check("only the deferred half moves", r.moved, 1);
  ok("the inline note is where it was", r.text.includes("#הערה[קרובה]"));
}

{
  check(
    "nothing to recall says so by moving nothing",
    inlineAllDeferredNotes("טקסט בלי הערות כלל.\n").moved,
    0,
  );
}

{
  // An English document comes back in English, which is the rule every rewrite
  // in this module follows.
  const en = 'a#note_named("1")\n\n#note_body("1")[see Rashi]\n';
  const r = inlineAllDeferredNotes(en);
  ok("an English pair inlines to an English command", r.text.includes("#fnote[see Rashi]"));
}


// ---------------------------------------------------------------- printing anchor
//
// The preview half of the marker/body link. `jump` walks the pair inside the
// source; this is what lets the *page* answer, by handing the compiler a
// position that actually prints. Clicking a footnote marker is the most obvious
// thing in a document to click and it used to do nothing, because every
// character of `#הערה_בשם("א")` is syntax and the reveal came back empty.

{
  const t = 'ראש#הערה_בשם("א") סוף.\n#גוף_הערה("א")[הביאור]\n';
  const marker = t.indexOf("#הערה_בשם") + 3;
  const bodyFrom = t.indexOf("הביאור");
  check("a marker answers with its body's prose", printingAnchor(t, marker), bodyFrom);
  check(
    "a body's head answers with its own prose",
    printingAnchor(t, t.indexOf("#גוף_הערה") + 2),
    bodyFrom,
  );
  // Inside the prose the caret needs no help, and the engine's own answer about
  // real text beats anything invented here.
  check("inside the prose it says nothing", printingAnchor(t, bodyFrom + 2), null);
  check("ordinary prose says nothing", printingAnchor(t, 1), null);
}

{
  // A marker with no body yet is the state a note is in for the seconds between
  // writing the marker and writing the prose. Nothing printed, so nothing to
  // show — and the caller says so rather than pointing at a stranger's note.
  const t = 'א#הערה_בשם("א") ב#הערה_בשם("ב")\n#גוף_הערה("ב")[שנייה]\n';
  check("a marker with no body says nothing", printingAnchor(t, t.indexOf('("א")') + 2), null);
  check(
    "and its neighbour still answers",
    printingAnchor(t, t.indexOf('("ב")') + 2),
    t.indexOf("שנייה"),
  );
}

{
  const t = '#הערה_בשם("א")\n#גוף_הערה("א")[]\n';
  check("an empty body prints nothing, so it answers nothing", printingAnchor(t, 3), null);
}

{
  // Innermost wins, the same rule `jump` follows: a marker written inside
  // another note's body belongs to its own note, not to the one it sits in.
  const t = '#גוף_הערה("א")[ביאור#הערה_בשם("ב")]\n#גוף_הערה("ב")[פנימי]\n';
  const inner = t.indexOf('#הערה_בשם("ב")') + 3;
  check("a nested marker answers with its own body", printingAnchor(t, inner), t.indexOf("פנימי"));
}

{
  // Every rewrite in this module keeps the document's language; this reads
  // rather than writes, so the only thing to prove is that it reads both.
  const t = 'a#note_named("1")\n#note_body("1")[see Rashi]\n';
  check("an English pair answers too", printingAnchor(t, 3), t.indexOf("see Rashi"));
}

{
  // The seam, read from source. What broke here was never the arithmetic — the
  // reveal was correct about every position it was given — it was *which
  // position it was given*, so the test that matters is that `revealCursor`
  // still asks.
  const main = readFileSync(path.join(SRC, "reveal.ts"), "utf8");
  const at = main.indexOf("async function revealCursor(");
  ok("revealCursor is a function in reveal.ts", at >= 0 && typeof reveal.revealCursor === "function");
  const body = main.slice(at, main.indexOf("\n}", at));
  ok("revealCursor remaps a deferred caret before asking", body.includes("printingAnchor("));
  ok("…and falls back to the caret itself", /printingAnchor\([\s\S]*?\?\?/.test(body));
}


// ---------------------------------------------------------- 40. where the prose sits
//
// **Thing one of the note model, and it is not a note feature.** Where a note's
// prose sits in the *file* is orthogonal to where the note prints — the engine's
// own `every_note_layout_lays_out_identically_with_deferred_bodies` renders each
// layout twice and asserts every run landed on the same page at the same
// coordinates at the same size — so it is a preference about reading the source,
// and it has three answers.
{
  const doc = "#כותרת1[פרק א]\n\nראש הפרק כאן.\n\n#כותרת1[פרק ב]\n\nהמשך כאן.\n";
  const at = doc.indexOf("ראש") + 2;

  // Inline: no marker, no body, the prose is in the sentence.
  const inline = applyPick(doc, at, { dest: "foot", region: null }, false);
  ok("home/inline: the prose is in the sentence", inline.text.includes("#הערה[]"));
  notOk("home/inline: nothing is filed", inline.text.includes("#גוף_הערה"));

  // The end of the file: one list at the foot, which is the org-mode
  // arrangement and what this has always done.
  const file = applyPick(doc, at, { dest: "foot", region: null }, true, {}, "he", false, null, "file");
  const filedAt = file.text.indexOf("#גוף_הערה");
  ok("home/file: a body is filed", filedAt > 0);
  ok(
    "home/file: at the foot of the file, past the second heading",
    filedAt > file.text.indexOf("פרק ב"),
    file.text,
  );

  // The end of its section: the prose stays with the chapter it belongs to, so a
  // hundred-page sefer does not end in a thousand-line block.
  const section = applyPick(doc, at, { dest: "foot", region: null }, true, {}, "he", false, null, "section");
  const inSection = section.text.indexOf("#גוף_הערה");
  ok("home/section: a body is filed", inSection > 0);
  ok(
    "home/section: before the next heading, not after it",
    inSection < section.text.indexOf("פרק ב"),
    section.text,
  );
  ok(
    "home/section: and after its own section's prose",
    inSection > section.text.indexOf("ראש הפרק"),
    section.text,
  );
  check("home/section: the pair is still consistent", problems(section.text).length, 0);

  // A document with no headings has no sections, and the foot of the file is the
  // same place — not a silent second-best.
  const flat = applyPick("ראש סוף.\n", 3, { dest: "foot", region: null }, true, {}, "he", false, null, "section");
  const asFile = applyPick("ראש סוף.\n", 3, { dest: "foot", region: null }, true, {}, "he", false, null, "file");
  check("home/section: with no headings it is the same as the file", flat.text, asFile.text);

  // The three answers are the three the setting offers, and `defersBody` is the
  // one place that decides which of them writes a marker at all.
  check("home: four answers, named once", [...BODY_HOMES], [
    "inline",
    "file",
    "section",
    "companion",
  ]);
  check("home: only inline keeps the prose in the sentence", BODY_HOMES.filter(defersBody), [
    "file",
    "section",
    "companion",
  ]);

  // 40c. a body filed in a document of its own
  //
  // The fourth home. The marker goes in this file, the prose does not, and the
  // errand is what carries it — one string in, one string and one write out. The
  // `#כלול` line is the half that is easy to forget and fatal to omit: a body in
  // a document nothing includes is a body nothing prints.
  {
    const c = applyPick("ראש סוף.\n", 3, { dest: "foot", region: null }, true, {}, "he", false, null, "companion");
    ok("home/companion: the marker is in this file", /הערה_בשם/u.test(c.text), c.text);
    notOk("home/companion: and the prose is not", /גוף_הערה/u.test(c.text), c.text);
    ok("home/companion: an errand carries the prose", /גוף_הערה/u.test(c.errand?.entry ?? ""), c.errand);
    check("home/companion: …to the companion", c.errand?.file, COMPANION);
    ok("home/companion: and this file now includes it", includes(c.text, COMPANION), c.text);

    // Twice, because adding the line every time is how a sefer ends up with
    // forty identical inclusions and the engine reporting a cycle.
    const again = applyPick(c.text, 3, { dest: "foot", region: null }, true, {}, "he", false, null, "companion");
    check(
      "home/companion: the inclusion is written once",
      again.text.split(includeLine(COMPANION)).length - 1,
      1,
    );

    // And the lint, which is the reason this home was held back. Alone, the
    // marker is dangling; told what the companion holds, it is a note.
    ok("home/companion: alone, the marker has no body", problems(c.text).some((p) => p.kind === "dangling"), problems(c.text));
    const named = /"([^"]+)"/u.exec(c.errand?.entry ?? "")?.[1];
    check(
      "home/companion: told about the companion, it is a note",
      problems(c.text, { defined: [named] }).length,
      0,
    );
    // …and the companion, linted alone, is all orphans; told about the markers
    // here, it is all notes.
    ok(
      "home/companion: the companion alone is an orphan",
      problems(c.errand.entry).some((p) => p.kind === "orphan"),
      problems(c.errand.entry),
    );
    check(
      "home/companion: …and is not, read together",
      problems(c.errand.entry, { referenced: [named] }).length,
      0,
    );
  }
}

// 41. the per-destination override has a row for every destination
//
// One global answer and one override per destination — and an override that
// exists in the model and not in the drawer is a preference a writer cannot
// reach, which is how the global one came to live inside the note-layout
// chooser (the one surface decision 3 forbids it) for as long as it did.
//
// Derived from `DESTINATIONS`, so a seventh destination arrives here needing a
// row rather than silently having none.
{
  const drawer = readFileSync(new URL("../src/settingsdrawer.ts", import.meta.url), "utf8");
  ok(
    "settings: the drawer carries the global answer",
    drawer.includes('"data-setting": "noteBodyHome"'),
  );
  ok(
    "settings: …and builds one override row per destination",
    drawer.includes("`noteBodyPlacement.${d.id}`") && drawer.includes("for (const d of DESTINATIONS)"),
  );
  ok(
    "settings: …and the note-layout chooser does not ask the question at all",
    !readFileSync(new URL("../src/panelviews.ts", import.meta.url), "utf8").includes("data-defer"),
  );
}


// ------------------------------------------------- 42. a note in code mode
//
// **Inside `#רשימה(…)` or `#טבלה(…)` the caret is already in code, where a
// leading `#` is a syntax error** — so `insertionAt` writes the marker bare, and
// for as long as this module scanned the text for `#` and took the name after
// it, every deferred surface was blind to a note written there.
//
// The page was right the whole time, which is why nothing noticed. What was
// wrong was everything that *describes* the page: the notes pane and the jump
// list were empty on it, `deferAll` skipped it, and — the destructive half —
// `problems()` reported its prose as an **orphan**, which is the finding the
// lint offers to fix by deleting the writer's words.
//
// The inline half of the same question was already right: `notes.notesIn` reads
// `spans.ts` and never asks about the hash. Two scanners over one markup,
// disagreeing, is the defect family this repository is named for — so there is
// one scanner now, and `Ref.hash` carries what it found so a rewrite can put the
// marker back the way it was.
{
  const inline = "#רשימה(\n  פריט[ראשון],הערה[הגוף],\n  פריט[שני],\n)\n";
  const deferred =
    '#רשימה(\n  פריט[ראשון],הערה_בשם("1"),\n  פריט[שני],\n)\n\n#גוף_הערה("1")[הגוף]\n';
  // The engine's row for the pair, installed by text (the marker is bare here:
  // inside an argument list a `#` is a syntax error).
  install(deferred, [
    deferredRow(deferred, 'הערה_בשם("1")', { name: "1", def: '#גוף_הערה("1")[הגוף]', body: "הגוף" }),
  ]);

  // Read: the marker is a marker even without its hash.
  const s = scan(deferred);
  check("code mode: the bare marker is found", s.refs.length, 1);
  check("code mode: …and knows it had no hash", s.refs[0]?.hash, false);
  check("code mode: …while its body at top level did", s.defs[0]?.hash, true);
  check("code mode: the pair is consistent", problems(deferred), []);
  check("code mode: and the note is in the index", notesIn(deferred).length, 1);

  // Write: both sweeps put the marker back the way they found it. A `#` written
  // into an argument list is the *"the character `#` is not valid in code"*
  // failure — 288 of 1,248 documents the first time anybody swept for it —
  // produced here by the button that repairs the note rather than by the writer.
  check("code mode: sweeping it out keeps the bare form", deferAllInlineNotes(inline).text, deferred);
  check("code mode: and recalling it gives the document back", inlineAllDeferredNotes(deferred).text, inline);
  // One at a time, which is a different function and had the same defect.
  check(
    "code mode: one note out",
    deferInlineNote(inline, inline.indexOf("הגוף"))?.text,
    deferred,
  );
  check(
    "code mode: …and one note back",
    inlineDeferredNote(deferred, deferred.indexOf("הערה_בשם") + 2)?.text,
    inline,
  );
  // Sending it somewhere else keeps the form too — the third writer.
  const there = noteAt(deferred, deferred.indexOf("הערה_בשם") + 2);
  ok("code mode: the note is under the caret", !!there);
  const moved = there ? retargetNote(deferred, there, { dest: "end", region: null }) : { text: "" };
  notOk("code mode: a retarget writes no hash into the argument list", /,#/.test(moved.text), moved.text);
  ok("code mode: …and does name the destination", moved.text.includes('ערוץ: "סוף"'), moved.text);
}

}
