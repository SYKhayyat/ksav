// What commands *this document* has (B27).
//
// `compile.ts` used the document's own `#let` preamble when it had one — its own doc
// comment says so: *"a shared sefer compiles for its reader"* — and `main.ts`'s
// `userCommandNames` read the app-wide set only. So open a shared sefer and `#`
// completion offered **your** commands while the compiler ran **theirs**, and a
// global `#דגש` meaning something else would be offered by the editor and ignored by
// the compiler.
//
// And `userCommandNames` had exactly one caller: the command palette never called it,
// so a user-defined command was invisible there in every case.
//
// One function answers it now, and the compiler, the completions and the palette all
// read it. These assert the three things that were wrong.

import { check, ok, notOk } from "./harness.mjs";
import { available, definedIn, matches } from "../.tmp-test/commands.mjs";

/** Yours, as the settings drawer would hold them. */
const YOURS = { text: "#let דגש(x) = x\n#let שלי(y) = y", from: "yours" };
/** A shared sefer that carries its own. */
const SHARED = { text: "#let מיוחד(x) = x", from: "document" };
/** One that shadows a registry name. */
const SHADOW = { text: "#let הדגשה(x) = x", from: "document" };
const NONE = { text: "", from: "yours" };

/** A stand-in for the 104-entry registry. */
const REGISTRY = [
  { he: "הדגשה", en: "bold", category: "style", desc_he: "טקסט מודגש", desc_en: "Bold text", insert: "#הדגשה[|]" },
  { he: "כותרת1", en: "h1", category: "heading", desc_he: "כותרת", desc_en: "Heading", insert: "#כותרת1[|]" },
];

export async function run() {
  // ------------------------------------------------------------- the preamble
  check("a `#let` is a definition", definedIn("#let דגש(x) = x"), ["דגש"]);
  check("so is a bare `let`", definedIn("let אחר(x) = x"), ["אחר"]);
  check("several, in order", definedIn("#let א(x)=x\n#let ב(y)=y"), ["א", "ב"]);
  check("Hebrew and Latin both", definedIn("#let mine(x)=x\n#let שלי(y)=y"), ["mine", "שלי"]);
  check("nothing is nothing", definedIn(""), []);
  check("prose is not a definition", definedIn("סתם טקסט"), []);
  check("a word that ends in let is not a definition", definedIn("outlet x = 1"), []);
  check("a line comment does not define anything", definedIn("// let x = 1"), []);
  check("a block comment does not define anything", definedIn("/* let x = 1 */"), []);
  check("text inside a string does not define anything", definedIn('#let א = "let ב = 1"'), ["א"]);
  check("a comment after a real definition is ignored", definedIn("#let א = 1 // let ב = 2"), ["א"]);
  // A command that has been commented out, or that only appears inside a
  // string or a raw block, is not bound by the preamble and must not be
  // offered as one.
  check(
    "a commented-out definition is not offered",
    definedIn("// #let ישן(x) = x\n#let פעיל(x) = x"),
    ["פעיל"],
  );
  check(
    "a definition inside a block comment is not offered",
    definedIn("/* #let חבוי(x) = x */\n#let גלוי(x) = x"),
    ["גלוי"],
  );
  check(
    "a #let inside a string is not offered",
    definedIn('#let הודעה = "#let מזויף(x) = x"'),
    ["הודעה"],
  );
  check(
    "a #let inside a raw code block is not offered",
    definedIn("```\n#let לדוגמה(x) = x\n```\n#let אמיתי(x) = x"),
    ["אמיתי"],
  );
  // A definition inside another command's body or code block is local to that
  // command: not a name the document can call at top level.
  check(
    "a #let inside another command's body is not offered",
    definedIn("#let outer(x) = [#let inner = 1]"),
    ["outer"],
  );
  check(
    "a #let inside another command's code block is not offered",
    definedIn("#let outer(x) = { let inner = 1; x }"),
    ["outer"],
  );
  check(
    "a #let inside a nested call in a body is not offered",
    definedIn("#let א(x) = text[#let ב = 2]\n#let ג = 3"),
    ["א", "ג"],
  );
  check(
    "a bare let after a top-level definition is still offered",
    definedIn("#let א = 1\nlet ב = 2"),
    ["א", "ב"],
  );
  check(
    "a hyphenated name is one command, as Typst reads it",
    definedIn("#let my-cmd(x) = [X #x X]"),
    ["my-cmd"],
  );
  check(
    "a command defined twice is listed once",
    definedIn("#let א(x) = x\n#let א = 1"),
    ["א"],
  );
  check(
    "…with the later definition's call shape",
    available(REGISTRY, { text: "#let א(x) = x\n#let א = 1", from: "yours" }).find(
      (c) => c.name === "א",
    )?.insert,
    "#א",
  );

  // ------------------------------------------------- the document's own win
  let names = available(REGISTRY, YOURS).map((c) => c.name);
  ok("with no document, yours are offered", names.includes("דגש"));
  ok("and the registry's too", names.includes("הדגשה"));

  // A shared sefer that carries its own.
  const shared = available(REGISTRY, SHARED);
  names = shared.map((c) => c.name);
  ok("the document's own command is offered", names.includes("מיוחד"));
  // This is the finding: the editor used to offer yours while the compiler ran the
  // document's.
  notOk("and yours are not, because the compiler will not run them", names.includes("דגש"));
  notOk("nor the other one of yours", names.includes("שלי"));
  check(
    "the document's command says whose it is",
    shared.find((c) => c.name === "מיוחד")?.from,
    "document",
  );

  // ---------------------------------------------------- shadowing is the writer's
  const shadowed = available(REGISTRY, SHADOW);
  const bold = shadowed.filter((c) => c.name === "הדגשה");
  check("a command that shadows a registry name appears once", bold.length, 1);
  check("and it is the document's, because that is what compiles", bold[0].from, "document");
  check("with the document's insertion", bold[0].insert, "#הדגשה[|]");

  // ------------------------------------------------------------------ the palette
  //
  // Both readers filter through one function, so the palette and the completions
  // cannot disagree about what a query matches.
  const list = available(REGISTRY, SHARED);
  ok("a query finds a registry command by its Hebrew", list.filter((c) => matches(c, "הדגש")).length === 1);
  ok("and by its English alias", list.filter((c) => matches(c, "bold")).length === 1);
  ok("and by its description", list.filter((c) => matches(c, "Heading")).length === 1);
  ok("and a user-defined one by its name", list.filter((c) => matches(c, "מיוחד")).length === 1);
  check("an empty query matches everything", list.filter((c) => matches(c, "  ")).length, list.length);

  // And with no preamble at all, the registry stands alone.
  check("no preamble is the registry", available(REGISTRY, NONE).length, REGISTRY.length);

  // ------------------------------------------------- how a user command is called
  // The insertion is the shape the definition can accept: a content argument
  // for a function with a positional parameter, no brackets for a value, and
  // empty parentheses for a command whose parameters are all named.
  const shapes = available(REGISTRY, {
    text: [
      '#let דגש(x) = strong(x)',
      '#let סימן = [בס"ד]',
      '#let כותב(גודל: 2) = text(size: גודל)[x]',
      '#let ריק() = [ריק]',
      '#let כפול(א, ב: 2) = [ #א #ב ]',
    ].join("\n"),
    from: "yours",
  });
  const shape = (name) => shapes.find((c) => c.name === name)?.insert;
  check("a function with a positional parameter takes a body", shape("דגש"), "#דגש[|]");
  check("a value command is not called with brackets", shape("סימן"), "#סימן");
  check("a named-only command takes parentheses", shape("כותב"), "#כותב(|)");
  check("an empty parameter list takes parentheses", shape("ריק"), "#ריק(|)");
  check("a named parameter after a positional does not hide it", shape("כפול"), "#כפול[|]");
}
