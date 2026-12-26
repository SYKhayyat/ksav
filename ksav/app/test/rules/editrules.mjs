// The editing rules, asked of the engine: the eight services the view calls
// (#444).
//
//   node test/rules/editrules.mjs
//
// # Why this check exists
//
// The editing rules were TypeScript in `app/src` until #444: `lists.ts`,
// `table.ts`, `headings.ts`, `insert.ts`, `brackets.ts`, `structure.ts`,
// `editorcommands.ts`, `noteflow.ts`, `notedelete.ts`. Every one of them is
// deleted, and the view asks the engine's `listedit`, `tableedit`,
// `headingedit`, `insertedit`, `brackets`, `structure`, `commandedit` and
// `noteflow` over the wire. The rules' own unit tests went with the modules
// they tested, and the engine's Rust tests (`engine/src/edits.rs`,
// `engine/src/docmodel.rs`) hold the rules.
//
// What is left for this check is the half a Rust unit test cannot see: the
// same operations through the *service*, over the loopback, with the arguments
// the view sends — so a service whose request field was renamed, or an answer
// whose shape drifted from `api.ts`, is caught here rather than in a writer's
// hands.

import { judge } from "./expected.mjs";
import { engineServer } from "./engine.mjs";

const FILTER = process.argv.slice(2).find((a) => !a.startsWith("-"));

async function main() {
  const engine = await engineServer();
  if (!engine) {
    console.log("✗ editrules: no ksav release binary (cargo build --release in ksav/engine)");
    process.exit(1);
  }
  const ask = async (path, body) => {
    const r = await fetch(`${engine.url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    return r.json();
  };

  const results = [];
  const record = (id, ok, detail) => {
    if (FILTER && !id.includes(FILTER)) return;
    results.push({ id, ok, detail });
    if (ok) console.log(`  ✓ ${id}`);
    else console.log(`  ✗ ${id}  — ${detail ?? ""}`);
  };
  const same = (id, got, want) => record(id, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

  // ---- noteflow: where a note goes, and what deleting one takes with it -----

  {
    const doc = "פתיחה #הערה[עיין שם] סוף";
    const from = doc.indexOf("#הערה");
    const to = doc.indexOf("]") + 1;
    const body = doc.indexOf("עיין");
    const at = await ask("/noteflow", { text: doc, op: "at", pos: body });
    same("noteflow · at · the caret inside a note's body is in that note", [at.note?.from, at.note?.to, at.note?.hasBody], [from, to, true]);
    same("noteflow · at · outside every note the answer is none", (await ask("/noteflow", { text: doc, op: "at", pos: 0 })).note, null);
    const del = await ask("/noteflow", { text: doc, op: "delete", pos: from, to });
    same("noteflow · delete · marker and body go together", del.edit?.text, "פתיחה  סוף");
    const two = await ask("/noteflow", { text: doc, op: "delete-into", pos: to, mode: "twoStep" });
    same("noteflow · delete-into · a bare caret selects the marker and names the note", [two.select?.anchor, two.select?.head, typeof two.hint], [from, to, "string"]);
    const once = await ask("/noteflow", { text: doc, op: "delete-into", pos: from, forward: true, mode: "immediate" });
    same("noteflow · delete-into · immediate takes the whole note", once.edit?.text, "פתיחה  סוף");
    const para = await ask("/noteflow", { text: doc, op: "para-in-note", pos: doc.indexOf("שם") });
    same("noteflow · para-in-note · a blank line inside a note body", [para.enabled, para.edit?.text?.includes("עיין \n\nשם")], [true, true]);
    const outside = await ask("/noteflow", { text: doc, op: "para-in-note", pos: 0 });
    same("noteflow · para-in-note · declined outside every note body", [outside.enabled, outside.edit], [false, null]);
    const bold = "פתיחה #הדגשה[חשוב] סוף";
    const unwrap = await ask("/noteflow", { text: bold, op: "unwrap-range", pos: bold.indexOf("]") + 1, forward: false });
    same("noteflow · unwrap-range · a formatting command's edge keeps its words", unwrap.edit?.text, "פתיחה חשוב סוף");
    const held = await ask("/noteflow", { text: doc, op: "unwrap-range", pos: to, forward: false });
    same("noteflow · unwrap-range · a note's edge is held", held.hold, true);
  }

  // ---- commandedit: the document commands a key may run over a range -------

  {
    const doc = "שורה אחת\nשורה שתיים\n";
    const fold = await ask("/commandedit", { text: doc, op: "fold", from: 0, to: doc.indexOf("\n"), label: "אזור" });
    same("commandedit · fold · the marks begin their own line and carry the label", [fold.text, fold.select?.[0]], ["//{ אזור\nשורה אחת\n//}\n", 4]);
    const hidden = await ask("/commandedit", { text: doc, op: "hide-lines", from: 0, to: doc.indexOf("\n") });
    same("commandedit · hide-lines · // on every line, and back", [hidden.text, hidden.from, hidden.to], ["// שורה אחת", 0, doc.indexOf("\n")]);
    const back = await ask("/commandedit", { text: hidden.text + "\n// שורה שתיים\n", op: "hide-lines", from: 0, to: hidden.text.length });
    same("commandedit · hide-lines · a hidden block comes back", back.text, "שורה אחת");
    const block = await ask("/commandedit", { text: doc, op: "hide-block", from: 0, to: 5, label: "" });
    same("commandedit · hide-block · wraps the passage", block.text, "/* שורה */");
    const shown = await ask("/commandedit", { text: block.text, op: "hide-block", from: 3, to: 3, label: "" });
    same("commandedit · hide-block · the caret inside a block reveals it", shown.text, "שורה");
    const closer = await ask("/commandedit", { text: "//{\n", op: "fold-closer", pos: 3, from: 3 });
    same("commandedit · fold-closer · a bare opener gets its closer", [closer.edit?.insert, closer.edit?.caret], [" \n\n//}", 5]);
    const noCloser = await ask("/commandedit", { text: "//{ שם\n", op: "fold-closer", pos: 3, from: 3 });
    same("commandedit · fold-closer · a named opener gets nothing", noCloser.edit, null);
    const toc = await ask("/commandedit", { text: "כותרת\nגוף\n", op: "add-contents", lang: "he" });
    same("commandedit · add-contents · the contents call goes in at the top", toc.edit?.text, "#תוכן()\n\nכותרת\nגוף\n");
    const already = await ask("/commandedit", { text: "#תוכן()\nגוף\n", op: "add-contents", lang: "he" });
    same("commandedit · add-contents · declined when there already is one", already.edit, null);
    const entity = "#הדגשה[חשוב] ועוד";
    const found = await ask("/commandedit", { text: entity, op: "entity-at", from: 3, to: 3 });
    same("commandedit · entity-at · the innermost call at the caret", [found.node?.name, found.node?.from, found.node?.to], ["הדגשה", 0, entity.indexOf("]") + 1]);
    const sel = await ask("/commandedit", { text: entity, op: "select", from: 3, to: 3 });
    same("commandedit · select · selects the whole construct", [sel.edit?.caret, sel.edit?.to], [0, entity.indexOf("]") + 1]);
    const un = await ask("/commandedit", { text: entity, op: "unwrap", from: 3, to: 3 });
    same("commandedit · unwrap · keeps the words and drops the call", un.edit?.text, "חשוב ועוד");
    const rm = await ask("/commandedit", { text: entity, op: "remove", from: 3, to: 3 });
    same("commandedit · remove · takes the construct whole", rm.edit?.text, " ועוד");
    const headingsDoc = "#כותרת[א]\nגוף\n#כותרת2[ב]\n";
    const sections = await ask("/commandedit", { text: headingsDoc, op: "fold-sections", level: 1 });
    same("commandedit · fold-sections · every heading at or under the level", sections.headings?.length, 2);
    const listsDoc = "#רשימה(\n  פריט[א\n    #רשימה(פריט[ב],)],\n)\n";
    const lists = await ask("/commandedit", { text: listsDoc, op: "fold-lists", depth: 2 });
    same("commandedit · fold-lists · the line of every list at that depth", lists.lines?.length, 1);
  }

  // ---- structure: which structure the caret is in, and where it stands ------

  {
    const L = "#רשימה(\n  פריט[ראשון],\n  פריט[שני],\n  פריט[שלישי],\n)\n";
    const at = await ask("/structure", { text: L, pos: L.indexOf("שני"), op: "at" });
    same("structure · at · the innermost structure holding the caret, and where it stands in it", [at.structure, at.where?.row, at.where?.rows], ["list", 2, 3]);
    const T = "#טבלה(עמודות: 2,\n  תא[א], תא[ב],\n  תא[ג], תא[ד],\n)\n";
    const cell = await ask("/structure", { text: T, pos: T.indexOf("ג"), op: "at" });
    same("structure · at · a table cell: its row and its column", [cell.structure, cell.where?.row, cell.where?.col, cell.where?.cols], ["table", 2, 1, 2]);
    const both = "#טבלה(עמודות: 1,\n  תא[#רשימה(פריט[פנימי],)],\n)\n";
    same("structure · at · a list in a cell is a list", (await ask("/structure", { text: both, pos: both.indexOf("פנימי"), op: "at" })).structure, "list");
    same("structure · at · and the cell around it is still a table", (await ask("/structure", { text: both, pos: both.indexOf("תא["), op: "at" })).structure, "table");
    const prose = await ask("/structure", { text: "סתם טקסט", pos: 4, op: "at" });
    same("structure · at · prose is in no structure", [prose.structure, prose.where], [null, null]);
    const heading = "#כותרת1[ראשי]\n\nגוף\n";
    same("structure · at · a heading's body is a heading", (await ask("/structure", { text: heading, pos: heading.indexOf("גוף"), op: "at" })).structure, "heading");
    const blank = "#כותרת2[משנה]\n\nטקסט\n";
    same("structure · at · a blank line after a heading is not a heading (#345)", (await ask("/structure", { text: blank, pos: blank.indexOf("\n\n") + 1, op: "at" })).structure, null);

    // The sticky ribbon's question: the same answer, plus the position just
    // inside the structure when the caret has stepped out of one.
    same(
      "structure · near · a caret inside a structure is its own position",
      (await ask("/structure", { text: L, pos: L.indexOf("שני"), op: "near" })).at,
      L.indexOf("שני"),
    );
    const proseOnly = await ask("/structure", { text: "סתם טקסט", pos: 4, op: "near" });
    same("structure · near · and in prose there is nothing to be near", proseOnly.structure, null);
  }

  // ---- headingedit: what promoting or demoting a heading does --------------

  {
    const doc = "#כותרת2[ראשי]\n\nגוף\n\n#כותרת2[אחרון]\n\nעוד גוף\n";
    const list = await ask("/headingedit", { text: doc, pos: null, op: "headings" });
    same(
      "headingedit · headings · every heading, in source order, with its level and range",
      list.headings?.map((h) => [h.level, h.name, h.from]),
      [
        [2, "כותרת2", 0],
        [2, "כותרת2", doc.indexOf("#כותרת2[אחרון]")],
      ],
    );
    same("headingedit · headings · a heading's title is inside its brackets", doc.slice(list.headings?.[0]?.bodyFrom, list.headings?.[0]?.bodyTo), "ראשי");

    const up = await ask("/headingedit", { text: doc, pos: 3, op: "promote" });
    same("headingedit · promote · the heading one level shallower, its title alone", up.edit?.text, "#כותרת1[ראשי]\n\nגוף\n\n#כותרת2[אחרון]\n\nעוד גוף\n");
    const down = await ask("/headingedit", { text: doc, pos: 3, op: "demote" });
    same("headingedit · demote · and one level deeper", down.edit?.text?.slice(0, 8), "#כותרת3[");
    same("headingedit · level-under · one below the section the caret is in", (await ask("/headingedit", { text: doc, pos: 3, op: "level-under" })).level, 3);
    same("headingedit · level-under · and 1 with no heading above it", (await ask("/headingedit", { text: "גוף\n", pos: 2, op: "level-under" })).level, 1);
    const deepDoc = "#כותרת(רמה: 30)[עמוק]\n\nגוף\n";
    same(
      "headingedit · demote · past nine keeps the depth rather than stopping (depth 30 → 31)",
      (await ask("/headingedit", { text: deepDoc, pos: 0, op: "demote" })).edit?.text,
      "#כותרת(רמה: 31)[עמוק]\n\nגוף\n",
    );
    same(
      "headingedit · level-under · below a depth-30 heading is 31",
      (await ask("/headingedit", { text: deepDoc, pos: 0, op: "level-under" })).level,
      31,
    );
    same(
      "headingedit · headings · a depth-12 heading is reported at 12",
      (await ask("/headingedit", { text: "#כותרת(רמה: 12)[עמוק]\n", pos: null, op: "headings" })).headings?.map((h) => h.level),
      [12],
    );
    const moved = await ask("/headingedit", { text: doc, pos: 3, op: "move", by: 1 });
    same(
      "headingedit · move · the whole section swaps with the one below, gap and all",
      [moved.edit?.text?.indexOf("אחרון") < moved.edit?.text?.indexOf("ראשי"), moved.edit?.text?.includes("עוד גוף")],
      [true, true],
    );
    const del = await ask("/headingedit", { text: doc, pos: 3, op: "delete" });
    same("headingedit · delete · the heading and everything under it go", del.edit?.text?.includes("ראשי"), false);
    const unwrapped = await ask("/headingedit", { text: doc, pos: 3, op: "unwrap" });
    same("headingedit · unwrap · the heading becomes its own words", unwrapped.edit?.text?.startsWith("ראשי\n"), true);
    const made = await ask("/headingedit", { text: "גוף\n", pos: 1, op: "make", level: 3 });
    same("headingedit · make · the line in hand becomes a heading at that level", made.edit?.text, "#כותרת3[גוף]\n");
    const marked = await ask("/headingedit", { text: doc, pos: 3, op: "toggle-in-contents" });
    same("headingedit · toggle-in-contents · the heading is kept out of the contents", marked.edit?.text?.includes("בתוכן: false"), true);
    const back = await ask("/headingedit", { text: marked.edit?.text ?? "", pos: 3, op: "toggle-in-contents" });
    same("headingedit · toggle-in-contents · and put back", back.edit?.text, doc);
    const withCall = "#תוכן()\n\n#כותרת1[א]\n";
    same("headingedit · contents-depth · every level, when the call names no depth", (await ask("/headingedit", { text: withCall, pos: null, op: "contents-depth" })).depth, null);
    const deep = await ask("/headingedit", { text: withCall, pos: null, op: "set-contents-depth", depth: 3 });
    same("headingedit · set-contents-depth · the argument is written on the call", deep.edit?.text?.includes("#תוכן(עומק: 3)"), true);
    same("headingedit · contents-depth · and read back", (await ask("/headingedit", { text: deep.edit?.text ?? "", pos: null, op: "contents-depth" })).depth, 3);
    const cleared = await ask("/headingedit", { text: deep.edit?.text ?? "", pos: null, op: "set-contents-depth", depth: null });
    same("headingedit · set-contents-depth · and cleared back to the call it started as", cleared.edit?.text?.includes("#תוכן()"), true);

    const can = async (text, pos, action, extra = {}) => (await ask("/headingedit", { text, pos, op: "can", action, ...extra })).enabled;
    same("headingedit · can · a level-2 heading can be promoted", await can(doc, 3, "promote"), true);
    same("headingedit · can · the first section cannot move up", await can(doc, 3, "move", { by: -1 }), false);
    same("headingedit · can · a document with a contents is not offered another", await can(withCall, null, "add-contents"), false);
    same("headingedit · can · and one without is", await can(doc, null, "add-contents"), true);
    const siman = "#סימן(\"א\", [דיני תפילה])\n\nגוף\n";
    same(
      "headingedit · can · a siman moves and deletes but cannot be demoted or unwrapped",
      [
        await can(siman, 3, "move", { by: 1 }),
        await can(siman, 3, "delete"),
        await can(siman, 3, "demote"),
        await can(siman, 3, "unwrap"),
      ],
      [false, true, false, false],
    );
  }

  // ---- listedit: what Enter, Tab and Backspace do in a list ------------------

  {
    const L = "#רשימה(\n  פריט[ראשון],\n  פריט[שני],\n  פריט[שלישי],\n)\n";
    const at = await ask("/listedit", { text: L, op: "at", pos: L.indexOf("שני") });
    same(
      "listedit · at · the list and the item the caret is in",
      [at.list?.kind, at.list?.items?.length, at.item?.index],
      ["bullets", 3, 1],
    );
    same("listedit · at · outside every list there is none", (await ask("/listedit", { text: L + "\nאחרי", op: "at", pos: L.length + 3 })).list, null);
    const nestedDoc = "#רשימה(\n  פריט[חיצוני\n    #רשימה(פריט[פנימי],)],\n  פריט[אחרון],\n)\n";
    const inner = await ask("/listedit", { text: nestedDoc, op: "at", pos: nestedDoc.indexOf("פנימי") });
    same("listedit · at · the innermost list, and its depth", [inner.list?.items?.length, inner.list?.depth], [1, 1]);

    const can = async (text, args) => (await ask("/listedit", { text, op: "can", ...args })).enabled;
    same("listedit · can · adding an item is always possible in a list", await can(L, { pos: L.indexOf("שני"), action: "addItem" }), true);
    same("listedit · can · the first item cannot nest", await can(L, { pos: L.indexOf("ראשון"), action: "indentItem" }), false);
    same("listedit · can · the last item cannot move down", await can(L, { pos: L.indexOf("שלישי"), action: "moveDown" }), false);
    same("listedit · can · the last item can move up", await can(L, { pos: L.indexOf("שלישי"), action: "moveUp" }), true);
    same("listedit · can · a list is not offered the kind it already is", await can(L, { pos: L.indexOf("שני"), action: "setKind", kind: "bullets" }), false);
    same("listedit · can · and is offered another", await can(L, { pos: L.indexOf("שני"), action: "setKind", kind: "numbered" }), true);

    const add = await ask("/listedit", { text: L, op: "add", pos: L.indexOf("שני") });
    const afterAdd = await ask("/listedit", { text: add.edit?.text, op: "at", pos: add.edit?.caret });
    same(
      "listedit · add · a fourth item, and the caret is inside it",
      [afterAdd.list?.items?.length, add.edit?.text?.[add.edit.caret]],
      [4, "]"],
    );
    const split = await ask("/listedit", { text: "#רשימה(פריט[שתיים],)", op: "split", pos: "#רשימה(פריט[ש".length });
    same(
      "listedit · split · the item is cut at the caret and the tail moves to a new one",
      [split.edit?.text?.includes("פריט[ש]"), split.edit?.text?.includes("פריט[תיים]")],
      [true, true],
    );
    const brk = await ask("/listedit", { text: L, op: "break", pos: L.indexOf("שני") + 1 });
    same("listedit · break · a line break inside the item", brk.edit?.text?.includes(" \\\n"), true);
    const para = await ask("/listedit", { text: L, op: "para", pos: L.indexOf("שני") + 1 });
    const atPara = para.edit?.caret ?? 0;
    same(
      "listedit · para · a blank line, which is what a paragraph break is",
      [para.edit?.text?.slice(atPara - 2, atPara), para.edit?.text?.includes("\\\n")],
      ["\n\n", false],
    );
    const indented = await ask("/listedit", { text: L, op: "indent", pos: L.indexOf("שני") });
    const inside = await ask("/listedit", { text: indented.edit?.text, op: "at", pos: indented.edit?.caret });
    same("listedit · indent · the item is nested in a list of its own", [inside.list?.depth, inside.list?.items?.length], [1, 1]);
    const deleted = await ask("/listedit", { text: L, op: "delete", pos: L.indexOf("שני") });
    same(
      "listedit · delete · the item goes and its neighbours stay",
      [deleted.edit?.text?.includes("שני"), deleted.edit?.text?.includes("ראשון"), deleted.edit?.text?.includes("שלישי")],
      [false, true, true],
    );
    const moved = await ask("/listedit", { text: L, op: "move", pos: L.indexOf("שני"), by: -1 });
    same("listedit · move · the item swaps with the one above", moved.edit?.text?.indexOf("שני") < moved.edit?.text?.indexOf("ראשון"), true);
    const kind = await ask("/listedit", { text: L, op: "set-kind", pos: L.indexOf("שני"), kind: "numbered" });
    const retyped = await ask("/listedit", { text: kind.edit?.text, op: "at", pos: kind.edit?.caret });
    same("listedit · set-kind · the command changes and every item survives", [retyped.list?.kind, retyped.list?.items?.length], ["numbered", 3]);

    const P = "אחת\nשתים\nשלש";
    const made = await ask("/listedit", { text: P, op: "make", pos: 0, to: P.length, kind: "auto", lang: "he" });
    same("listedit · make · one item per line, bullets when nothing was numbered", made.edit?.text?.startsWith("#רשימה("), true);
    same("listedit · make · the caret lands in the first item", made.edit?.text?.slice(made.edit.caret, made.edit.caret + 3), "אחת");
    const digits = "1. אחת\n2. שתים";
    const numbered = await ask("/listedit", { text: digits, op: "make", pos: 0, to: digits.length, kind: "auto", lang: "he" });
    same("listedit · make · typed digits choose a numbered list, and the digits come off", [numbered.edit?.text?.startsWith("#ממוספרת("), /1\./.test(numbered.edit?.text ?? "")], [true, false]);
    same("listedit · make · refused inside a list", (await ask("/listedit", { text: L, op: "make", pos: L.indexOf("ראשון"), to: L.indexOf("ראשון"), kind: "auto", lang: "he" })).edit, null);
    const labeled = "הערה: דבר ראשון\nהמשך: דבר שני";
    const madeLabeled = await ask("/listedit", { text: labeled, op: "make", pos: 0, to: labeled.length, kind: "auto", lang: "he" });
    same(
      "listedit · make · a leading word and colon is prose, not a typed number to strip",
      [madeLabeled.edit?.text?.includes("פריט[הערה: דבר ראשון]"), madeLabeled.edit?.text?.includes("פריט[המשך: דבר שני]")],
      [true, true],
    );

    const bracket = "#רשימה[#פריט[אלף] #פריט[בית]]";
    const offers = (await ask("/listedit", { text: bracket, op: "bracket-lists" })).lists ?? [];
    same("listedit · bracket-lists · a bracketed list is offered a conversion", [offers.length, offers[0]?.text], [1, "#רשימה(פריט[אלף], פריט[בית])"]);
    same("listedit · bracket-lists · the argument form is left alone", (await ask("/listedit", { text: "#רשימה(פריט[א], פריט[ב])", op: "bracket-lists" })).lists?.length, 0);
    same(
      "listedit · bracket-lists · named arguments are carried across",
      (await ask("/listedit", { text: "#רשימה(סמן: [–])[א][ב]", op: "bracket-lists" })).lists?.[0]?.text,
      "#רשימה(סמן: [–], פריט[א], פריט[ב])",
    );
    same(
      "listedit · bracket-lists · an English list keeps its own spelling",
      (await ask("/listedit", { text: "#bullets[#item[a] #item[b]]", op: "bracket-lists" })).lists?.[0]?.text,
      "#bullets(item[a], item[b])",
    );
    same(
      "listedit · bracket-lists · the conversion is a list the ribbon can act on",
      (await ask("/listedit", { text: offers[0]?.text ?? "", op: "at", pos: (offers[0]?.text ?? "").indexOf("אלף") })).list?.items?.length,
      2,
    );
  }

  // ---- tableedit: what a table cell edit means, and what a row is -----------

  {
    const T = "#טבלה(עמודות: (2fr, 1fr, 1fr),\n  תא[א], תא[ב], תא[ג],\n  תא[ד], תא[ה], תא[ו],\n)\n";
    const H = T.indexOf("תא[ה]") + 3;
    const at = await ask("/tableedit", { text: T, op: "at", pos: H });
    same(
      "tableedit · at · the table, its grid and the cell the caret is in",
      [at.table?.cols, at.table?.rows, at.row, at.col, at.table?.cells?.length],
      [3, 2, 1, 1, 6],
    );
    same("tableedit · at · outside every table there is none", (await ask("/tableedit", { text: "סתם טקסט", op: "at", pos: 3 })).table, null);

    const can = async (text, args) => (await ask("/tableedit", { text, op: "can", ...args })).enabled;
    same("tableedit · can · a row can always be added", await can(T, { pos: T.indexOf("ה"), action: "insertRow" }), true);
    same("tableedit · can · the top row cannot move up", await can(T, { pos: T.indexOf("ב"), action: "moveRow", by: -1 }), false);
    same("tableedit · can · the second row can move up", await can(T, { pos: H, action: "moveRow", by: -1 }), true);
    const one = "#טבלה(עמודות: 1,\n  תא[א],\n)\n";
    same(
      "tableedit · can · the last row and the last column cannot be deleted",
      [
        await can(one, { pos: one.indexOf("א"), action: "deleteRow" }),
        await can(one, { pos: one.indexOf("א"), action: "deleteColumn" }),
      ],
      [false, false],
    );
    same(
      "tableedit · can · a table with nothing equal to make of it is not offered equal columns",
      await can("#טבלה(עמודות: (1fr, 1fr),\n  תא[א], תא[ב],\n)\n", { pos: 30, action: "equalColumns" }),
      false,
    );

    const added = await ask("/tableedit", { text: T, op: "insert-row", pos: T.indexOf("ב"), index: -1 });
    const blank = added.edit?.text?.indexOf("תא[]") ?? -1;
    const afterAdd = await ask("/tableedit", { text: added.edit?.text ?? "", op: "at", pos: blank < 0 ? 0 : blank + 2 });
    same("tableedit · insert-row · a row above the first, and the columns are untouched", [afterAdd.table?.rows, afterAdd.table?.cols], [3, 3]);
    const movedRow = await ask("/tableedit", { text: T, op: "move-row", pos: H, row: 1, by: -1 });
    same(
      "tableedit · move-row · the row swaps with the one above it",
      [movedRow.edit?.text?.indexOf("תא[ה]") < movedRow.edit?.text?.indexOf("תא[ב]"), movedRow.edit?.text?.includes("א")],
      [true, true],
    );
    const delCol = await ask("/tableedit", { text: T, op: "delete-column", pos: T.indexOf("ה"), col: 1 });
    const afterDel = await ask("/tableedit", { text: delCol.edit?.text ?? "", op: "at", pos: 30 });
    same("tableedit · delete-column · one column fewer, the cells around it stay", [afterDel.table?.cols, delCol.edit?.text?.includes("תא[א]")], [2, true]);
    const merged = await ask("/tableedit", { text: T, op: "merge", pos: T.indexOf("א"), row: 0, col: 0 });
    const afterMerge = await ask("/tableedit", { text: merged.edit?.text ?? "", op: "at", pos: (merged.edit?.text ?? "").indexOf("א") + 2 });
    same("tableedit · merge · two cells become one spanning cell", [afterMerge.table?.cells?.length, afterMerge.table?.cells?.[0]?.span], [5, 2]);
    const split = await ask("/tableedit", { text: merged.edit?.text ?? "", op: "split", pos: (merged.edit?.text ?? "").indexOf("א") + 2, row: 0, col: 0 });
    same("tableedit · split · and back again", split.edit?.text?.includes("תא[א ב]"), true);
    const headed = await ask("/tableedit", { text: T, op: "toggle-header", pos: T.indexOf("א"), row: 0 });
    same("tableedit · toggle-header · the first row becomes a header row", headed.edit?.text?.includes("כותרת_תא["), true);
    const wider = await ask("/tableedit", { text: T, op: "set-width", pos: T.indexOf("א"), col: 0, width: "2.5fr" });
    const afterWider = await ask("/tableedit", { text: wider.edit?.text ?? "", op: "at", pos: 30 });
    same("tableedit · set-width · the column widens and the table keeps its columns", [afterWider.table?.cols, afterWider.table?.widths?.[0]], [3, "2.5fr"]);
    const equal = await ask("/tableedit", { text: T, op: "equal-columns", pos: T.indexOf("א") });
    same("tableedit · equal-columns · every track is one fr", equal.edit?.text?.includes("עמודות: (1fr, 1fr, 1fr)"), true);
    const auto = await ask("/tableedit", { text: T, op: "auto-columns", pos: T.indexOf("א") });
    same("tableedit · auto-columns · the track list goes away", auto.edit?.text?.includes("עמודות: 3"), true);
    const gone = await ask("/tableedit", { text: T, op: "delete", pos: T.indexOf("א") });
    same("tableedit · delete · the whole table goes", gone.edit?.text?.trim(), "");

    const next = await ask("/tableedit", { text: T, op: "step-cell", pos: T.indexOf("א") + 1, by: 1 });
    same("tableedit · step-cell · the tab order walks the cells as written", T.slice(next.caret, next.caret + 1), "ב");
    const down = await ask("/tableedit", { text: T, op: "step-grid", pos: T.indexOf("א") + 1, drow: 1, dcol: 0 });
    same("tableedit · step-grid · and the grid walks them by row and column", T.slice(down.caret, down.caret + 1), "ד");
    const put = await ask("/tableedit", { text: added.edit?.text ?? "", op: "caret-in", pos: 0, row: 1, col: 0, fromEnd: 1 });
    same("tableedit · caret-in · the writer's own cell is where the caret lands", (added.edit?.text ?? "").slice(put.caret - 1, put.caret + 1), "א]");
  }

  // ---- brackets: which bracket closes which, and where moving out lands ----

  {
    const inline = "שלום #הדגשה[עולם\nשורה שניה שלא קשורה.\n";
    const a = await ask("/brackets", { text: inline, op: "analyze" });
    same(
      "brackets · analyze · an inline unclosed group closes at the end of its own line",
      [a.problems?.length, a.problems?.[0]?.kind, a.problems?.[0]?.cmd, a.problems?.[0]?.closer, a.healed],
      [1, "unclosed", "הדגשה", "]", "שלום #הדגשה[עולם]\nשורה שניה שלא קשורה.\n"],
    );
    const balanced = await ask("/brackets", { text: "שלום #הדגשה[עולם]\n", op: "analyze" });
    same(
      "brackets · analyze · a balanced document has nothing to report",
      [balanced.problems?.length, balanced.edits?.length, balanced.healed],
      [0, 0, "שלום #הדגשה[עולם]\n"],
    );
    const comment = await ask("/brackets", { text: "/* פתוח ולא נסגר\nהמשך\n", op: "analyze" });
    same(
      "brackets · analyze · an unterminated comment is closed and gains no line",
      [comment.problems?.[0]?.kind, comment.healed],
      ["unterminatedComment", "/* פתוח ולא נסגר\nהמשך\n*/"],
    );
    const stray = await ask("/brackets", { text: "טקסט] רגיל\n", op: "analyze" });
    same("brackets · analyze · a stray closer is deleted", [stray.problems?.[0]?.kind, stray.healed], ["stray", "טקסט רגיל\n"]);
    const prose = await ask("/brackets", { text: "שלום (עולם\n", op: "analyze" });
    same("brackets · analyze · a parenthesis in prose is not a delimiter", prose.problems?.length, 0);
    const gershayim = await ask("/brackets", { text: "#טבלה(עמודות: 2, תא[רש\"י], תא[שו\"ע])\n", op: "analyze" });
    same("brackets · analyze · a gershayim is a letter, not a quote", gershayim.problems?.length, 0);

    // The documents that are legal — §1 of the audit established the compiler
    // accepts every one. A heal that fires on any of them is the bug that was
    // live: it deleted a real closing paren, a real closing bracket, and
    // appended a bogus `]`. Held at the source here, because the analysis is
    // the engine's now (#444); `lints.test.mjs` holds the dispatch on the same
    // list.
    const legal = [
      `#רשימה(פריט[דברי רש"י],)\n`,
      `#הערה_זרם("a)b")[גוף]\n`,
      `#הדגשה[סוגר \\] בתוך]\n`,
      "טקסט) מיותר\n",
      "שלום (עולם\n",
      ")טקסט(\n",
      "1) פריט ראשון\n",
      "#הדגשה[מודגש (ולא נסגר]\n",
    ];
    const unclean = [];
    for (const text of legal) {
      const answer = await ask("/brackets", { text, op: "analyze" });
      if (answer.problems?.length !== 0 || answer.healed !== text) {
        unclean.push({ text, problems: answer.problems?.length ?? null, healed: answer.healed });
      }
    }
    same("brackets · analyze · the legal documents have nothing to heal and are left alone", unclean, []);


    const mixed = "#הדגשה[א #הערה(ב) ג]";
    const inside = mixed.indexOf("ב") + 1;
    const inner = await ask("/brackets", { text: mixed, op: "move-out", pos: inside, mode: "innermost" });
    same("brackets · move-out · the innermost pair is the one the caret is in", inner.target, mixed.indexOf(")") + 1);
    const outer = await ask("/brackets", { text: mixed, op: "move-out", pos: inside, mode: "outermost" });
    same("brackets · move-out · all of them leaves the outer bracket too", outer.target, mixed.length);
    const none = await ask("/brackets", { text: "שלום", op: "move-out", pos: 2 });
    same("brackets · move-out · nothing around the caret means nothing to do", none.target, null);
    const unclosed = await ask("/brackets", { text: "#הערה[אב", op: "move-out", pos: 6 });
    same("brackets · move-out · an unclosed opener has nowhere to move to", unclosed.target, null);
    const deep = "#א[#ב[#ג(ד)]]";
    const at = deep.indexOf("ד") + 1;
    const groups = await ask("/brackets", { text: deep, op: "enclosing", pos: at });
    same("brackets · enclosing · the groups around the caret, outermost first", groups.groups?.map((g) => g.ch).join(""), "[[(");
    same("brackets · enclosing · and ends at the group the caret is in", groups.groups?.at(-1)?.closer, ")");

    // The invariant the whole diagnostic line number rests on: healing never
    // moves a line. `runCompile` sends the healed copy to the engine and
    // `diagview` reads the engine's line as a line in the writer's document, so
    // no character the writer typed may change the line it is on.
    const documents = [
      "#הערה[פתוח\nשורה\nשורה",
      "#רשימה[\n#פריט[א]\n#פריט[ב\n",
      "#כותרת1[א\n\n#הדגשה[ב",
      "טקסט ]מיותר[ ועוד",
      "/* פתוח\nשורה\nשורה",
      "#טבלה(עמודות: 2)[א][ב",
      "שורה אחת ללא בעיה\n",
      "א\nב\n/* פתוח #הערה[\nג",
    ];
    const lineOf = (text, at) => text.slice(0, at).split("\n").length;
    let movedBad = null;
    for (const doc of documents) {
      const { healed, edits } = await ask("/brackets", { text: doc, op: "analyze" });
      let shift = 0;
      let cursor = 0;
      for (const e of [...(edits ?? [])].sort((a, b) => a.from - b.from)) {
        for (let at = cursor; at < e.from; at++) {
          if (lineOf(doc, at) !== lineOf(healed, at + shift)) movedBad = { doc, at };
        }
        cursor = e.to;
        shift += e.insert.length - (e.to - e.from);
      }
      for (let at = cursor; at < doc.length; at++) {
        if (lineOf(doc, at) !== lineOf(healed, at + shift)) movedBad = { doc, at };
      }
    }
    same("brackets · analyze · healing moves no line", movedBad, null);
  }

  // ---- insertedit: what a command or snippet becomes at the caret ----------

  {
    const text = "טקסט";
    const plan = (body) => ask("/insertedit", { text, op: "plan", ...body });
    const edit = await plan({ pos: text.length, snippet: "#הדגשה[|]" });
    same("insertedit · plan · a bracketed snippet with no caret marker puts the caret inside", [edit.result?.kind, edit.result?.text, edit.result?.cursor], ["edit", "#הדגשה[]", 7]);
    const wrap = await ask("/insertedit", { text: "An English page here.\n", op: "plan", pos: 3, to: 6, selText: "מקורות", snippet: "#הדגשה[|]", whenSilent: "en" });
    same("insertedit · plan · a selected Hebrew word is not translated", [wrap.result?.kind, wrap.result?.text], ["edit", "#bold[מקורות]"]);
    const heading = "#כותרת1[א]";
    const refused = await ask("/insertedit", { text: heading, op: "plan", pos: heading.indexOf("א") + 1, snippet: "#תוכן()" });
    same("insertedit · plan · the contents call inside a heading is refused with its key", [refused.result?.kind, refused.result?.reason], ["refuse", "illegalInHeading"]);
    const note = await plan({ pos: 0, snippet: "#הערה[|]" });
    same("insertedit · plan · a note snippet is a note, with its pick", [note.result?.kind, note.result?.pick?.dest], ["note", "foot"]);
    const series = "#סימן[א׳]\n";
    const continued = await ask("/insertedit", { text: series, op: "plan", pos: series.length, snippet: "#סימן[א׳][|]" });
    same("insertedit · plan · a siman continues the series it is added to", continued.result?.text, "#סימן[ב׳][]");
    // A gershayim-marked series keeps the mark inside the number: `י״א` is
    // followed by `י״ב`, not `יב` (the insert plan had its own copy of the
    // continuation rule, and it dropped the mark).
    const gershayim = "#סימן[י״א][יא]\n";
    const gershayimNext = await ask("/insertedit", { text: gershayim, op: "plan", pos: gershayim.length, snippet: "#סימן[א׳][|]" });
    same("insertedit · plan · a gershayim series continues with its mark inside the number", gershayimNext.result?.text, "#סימן[י״ב][]");
    const tiered = await ask("/insertedit", { text: "#הערה[א]", op: "tiered-note", pos: 6, lang: "he" });
    same("insertedit · tiered-note · a note inside a note is the next tier", tiered.snippet, "#הערה_ב[|]");
    const command = await ask("/insertedit", { text: "טקסט", op: "command-of", snippet: " #הדגשה[x]" });
    same("insertedit · command-of · names the command a snippet begins with", command.command, "הדגשה");
    const lang = await ask("/insertedit", { text: "An English page here.\n", op: "doc-lang", pos: 3, whenSilent: "he" });
    same("insertedit · doc-lang · the document's own language, not the page's", lang.lang, "en");
    const align = await ask("/insertedit", { text: "B\"H", op: "plan", pos: 0, snippet: "#center_[|]", whenSilent: "en" });
    same("insertedit · plan · alignment is a rewrite of the paragraph", [align.result?.kind, align.result?.text], ["rewrite", "#center_[B\"H]"]);
  }

  // ---- the sweep: every registered structure action over every caret of a corpus
  //
  // `test/structure.test.mjs` used to sweep every list, table and heading action
  // over this corpus from the view (every caret position, `enabled` against the
  // operation, and the caret it left). The rules those operations call are the
  // engine's now (#444), so the sweep is here, over the loopback: each entry is
  // one action of `src/structure.ts`'s STRUCTURE_ACTIONS, asked at every caret
  // of every corpus document. `can` (is the control live) and the operation
  // itself must agree on what the report called the only question that matters:
  // an action the engine says can run changes the document — or, for the ones
  // marked `moves`, moves the caret and leaves the text alone — and leaves the
  // caret inside the text it produced.
  {
    // What the table and list operations disagree about — nesting, merges,
    // header rows, declared track widths, a pinned heading level, a document
    // that already has its contents.
    const L = `#רשימה(\n  פריט[ראשון],\n  פריט[שני],\n  פריט[שלישי],\n)\n`;
    const T = `#טבלה(עמודות: 2, פסים: true,\n  כותרת_תא[א], כותרת_תא[ב],\n  תא[ג], תא[ד],\n)\n`;
    const CORPUS = [
      ["prose", "סתם טקסט בלי שום מבנה בכלל.\n"],
      ["list", L],
      ["inline list", `#רשימה(פריט[א], פריט[ב],)\n`],
      ["one-item list", `#רשימה(\n  פריט[יחיד],\n)\n`],
      ["nested list", `#רשימה(\n  פריט[חיצוני\n    #רשימה(פריט[פנימי],)],\n  פריט[אחרון],\n)\n`],
      ["numbered list", `#ממוספרת(\n  פריט[אחד],\n  פריט[שתיים],\n)\n`],
      ["gershayim list", `#רשימה(\n  פריט[דברי רש"י],\n  פריט[שני],\n)\n`],
      ["english list", `#bullets(\n  item[one],\n  item[two],\n)\n`],
      ["table", T],
      ["1x1 table", `#טבלה(עמודות: 1,\n  תא[א],\n)\n`],
      ["merged table", `#טבלה(עמודות: 2,\n  מיזוג(2)[רחב],\n  תא[א], תא[ב],\n)\n`],
      ["full-width merge", `#טבלה(עמודות: 2,\n  מיזוג(2)[א],\n  מיזוג(2)[ב],\n)\n`],
      ["sized table", `#טבלה(עמודות: (2fr, 1fr),\n  תא[א], תא[ב],\n)\n`],
      ["equal table", `#טבלה(עמודות: (1fr, 1fr),\n  תא[א], תא[ב],\n)\n`],
      ["narrow table", `#טבלה(עמודות: (0.25fr, 1fr),\n  תא[א], תא[ב],\n)\n`],
      ["ragged table", `#טבלה(עמודות: 3,\n  תא[א], תא[ב],\n)\n`],
      ["english table", `#mktable(columns: 2,\n  headcell[Posek], cell[Ruling],\n)\n`],
      ["headings", `#כותרת1[ראשי]\n\nגוף.\n\n#כותרת2[משנה]\n\nעוד גוף.\n\n#כותרת2[אחרון]\n\nסוף.\n`],
      ["deepest heading", `#כותרת(רמה: 9)[עמוק]\n\nגוף.\n`],
      ["pinned level", `#סימן("א", [דיני תפילה])\n\nגוף הסימן.\n`],
      ["with contents", `#תוכן()\n\n#כותרת1[ראשי]\n\nגוף.\n`],
      ["list in a cell", `#טבלה(עמודות: 1,\n  תא[#רשימה(פריט[פנימי],)],\n)\n`],
      ["table in a section", `#כותרת1[פרק]\n\n#טבלה(עמודות: 2,\n  תא[א], תא[ב],\n)\n`],
      ["inline note", `גוף הפסק.\n#הערה[גוף ההערה כאן,\nשניה] המשך.\n`],
      ["deferred note", `גוף.\n#הערה_בשם("א")\n\nעוד גוף.\n#גוף_הערה("א")[גוף נדחה,\nשניה]\n`],
      ["marker-only note", `גוף.\n#הערה_בשם("א")\nעוד גוף.\n`],
      ["note in a list item", `#רשימה(\n  פריט[חיצוני #הערה[בפנים],],\n  פריט[אחרון],\n)\n`],
    ];

    // Each entry is one registered action: the `can` name, the operation, and
    // the arguments the registry sends with them (see structure.ts's `onList`,
    // `onTable`, `onHeading`). `moves` marks the caret-only actions.
    const LIST_ACTIONS = [
      { id: "list.addItem", action: "addItem", op: "add" },
      { id: "list.splitItem", action: "splitItem", op: "split" },
      { id: "list.breakInItem", action: "breakInItem", op: "break" },
      { id: "list.paraInItem", action: "paraInItem", op: "para" },
      { id: "list.deleteItem", action: "deleteItem", op: "delete" },
      { id: "list.indent", action: "indentItem", op: "indent" },
      { id: "list.outdent", action: "outdentItem", op: "outdent" },
      { id: "list.moveUp", action: "moveUp", op: "move", args: () => ({ by: -1 }) },
      { id: "list.moveDown", action: "moveDown", op: "move", args: () => ({ by: 1 }) },
      { id: "list.bullets", action: "setKind", op: "set-kind", args: () => ({ kind: "bullets" }) },
      { id: "list.numbered", action: "setKind", op: "set-kind", args: () => ({ kind: "numbered" }) },
      { id: "list.hebrew", action: "setKind", op: "set-kind", args: () => ({ kind: "hebrew" }) },
    ];
    const stepWidth = (t, col, by) => {
      const current = t.widths?.[col] ?? "auto";
      const m = /^([\d.]+)fr$/.exec(current);
      const n = m ? parseFloat(m[1]) : 1;
      return `${Math.max(0.25, Math.round((n + by * 0.5) * 100) / 100)}fr`;
    };
    const TABLE_ACTIONS = [
      { id: "table.rowAbove", action: "insertRow", op: "insert-row", args: (c) => ({ index: c.row - 1 }) },
      { id: "table.rowBelow", action: "insertRow", op: "insert-row", args: (c) => ({ index: c.row }) },
      { id: "table.rowUp", action: "moveRow", op: "move-row", args: (c) => ({ row: c.row, by: -1 }) },
      { id: "table.rowDown", action: "moveRow", op: "move-row", args: (c) => ({ row: c.row, by: 1 }) },
      { id: "table.rowDelete", action: "deleteRow", op: "delete-row" },
      { id: "table.colBefore", action: "insertColumn", op: "insert-column", args: (c) => ({ index: c.col - 1 }) },
      { id: "table.colAfter", action: "insertColumn", op: "insert-column", args: (c) => ({ index: c.col }) },
      { id: "table.colStart", action: "moveColumn", op: "move-column", args: (c) => ({ col: c.col, by: -1 }) },
      { id: "table.colEnd", action: "moveColumn", op: "move-column", args: (c) => ({ col: c.col, by: 1 }) },
      { id: "table.colDelete", action: "deleteColumn", op: "delete-column" },
      { id: "table.nextCell", action: "stepCell", op: "step-cell", args: () => ({ by: 1 }), moves: true },
      { id: "table.prevCell", action: "stepCell", op: "step-cell", args: () => ({ by: -1 }), moves: true },
      { id: "table.cellUp", action: "stepGrid", op: "step-grid", args: () => ({ drow: -1, dcol: 0 }), moves: true },
      { id: "table.cellDown", action: "stepGrid", op: "step-grid", args: () => ({ drow: 1, dcol: 0 }), moves: true },
      { id: "table.cellStartward", action: "stepGrid", op: "step-grid", args: () => ({ drow: 0, dcol: -1 }), moves: true },
      { id: "table.cellEndward", action: "stepGrid", op: "step-grid", args: () => ({ drow: 0, dcol: 1 }), moves: true },
      { id: "table.mergeRight", action: "mergeRight", op: "merge" },
      { id: "table.splitCell", action: "splitCell", op: "split" },
      { id: "table.widerColumn", action: "setColumnWidth", op: "set-width", args: (c, t) => ({ col: c.col, width: stepWidth(t, c.col, 1) }) },
      { id: "table.narrowerColumn", action: "setColumnWidth", op: "set-width", args: (c, t) => ({ col: c.col, width: stepWidth(t, c.col, -1) }) },
      { id: "table.equalColumns", action: "equalColumns", op: "equal-columns" },
      { id: "table.autoColumns", action: "autoColumns", op: "auto-columns" },
      { id: "table.headerRow", action: "toggleHeaderRow", op: "toggle-header" },
      { id: "table.delete", action: "deleteTable", op: "delete" },
    ];
    const HEADING_ACTIONS = [
      { id: "heading.promote", action: "promote", op: "promote" },
      { id: "heading.demote", action: "demote", op: "demote" },
      ...Array.from({ length: 9 }, (_, i) => ({
        id: `heading.level${i + 1}`,
        action: "make",
        op: "make",
        args: () => ({ level: i + 1 }),
      })),
      { id: "heading.moveUp", action: "move", op: "move", args: () => ({ by: -1 }) },
      { id: "heading.moveDown", action: "move", op: "move", args: () => ({ by: 1 }) },
      { id: "heading.delete", action: "delete", op: "delete" },
      { id: "heading.inContents", action: "toggle-in-contents", op: "toggle-in-contents" },
    ];

    let asked = 0;
    const silent = []; // said yes, returned no edit
    const idle = []; // said yes, the edit changed nothing
    const stuck = []; // a `moves` action whose caret stayed put
    const astray = []; // an edit whose caret is outside the text it produced
    for (const [name, doc] of CORPUS) {
      for (let pos = 0; pos <= doc.length; pos++) {
        const where = await ask("/structure", { text: doc, pos, op: "at" });
        const structure = where.structure;
        if (structure === "list") {
          for (const a of LIST_ACTIONS) {
            const extra = a.args ? a.args() : {};
            const can = await ask("/listedit", { text: doc, op: "can", pos, action: a.action, ...extra });
            const res = await ask("/listedit", { text: doc, op: a.op, pos, ...extra });
            const edit = res.edit ?? null;
            asked++;
            if (can.enabled === true) {
              if (!edit) silent.push(`${name}@${pos} ${a.id}`);
              else if (edit.text === doc) idle.push(`${name}@${pos} ${a.id}`);
              else if (edit.caret < 0 || edit.caret > edit.text.length) astray.push(`${name}@${pos} ${a.id}`);
            }
          }
        } else if (structure === "table") {
          const atTable = await ask("/tableedit", { text: doc, pos, op: "at" });
          const t = atTable.table;
          const cell = { row: atTable.row ?? 0, col: atTable.col ?? 0 };
          for (const a of TABLE_ACTIONS) {
            const extra = a.args ? a.args(cell, t) : {};
            const packed = { row: cell.row, col: cell.col, ...extra };
            const can = await ask("/tableedit", { text: doc, op: "can", pos, action: a.action, ...packed });
            const res = await ask("/tableedit", { text: doc, op: a.op, pos, ...packed });
            asked++;
            if (a.moves) {
              const caret = res.caret;
              if (can.enabled === true) {
                if (typeof caret !== "number") silent.push(`${name}@${pos} ${a.id}`);
                else if (caret === pos) stuck.push(`${name}@${pos} ${a.id}`);
                else if (caret < 0 || caret > doc.length) astray.push(`${name}@${pos} ${a.id}`);
              }
              continue;
            }
            const text = res.edit?.text;
            if (can.enabled === true) {
              if (typeof text !== "string") silent.push(`${name}@${pos} ${a.id}`);
              else if (text === doc) idle.push(`${name}@${pos} ${a.id}`);
            }
          }
        } else if (structure === "heading") {
          for (const a of HEADING_ACTIONS) {
            const extra = a.args ? a.args() : {};
            const can = await ask("/headingedit", { text: doc, op: "can", pos, action: a.action, ...extra });
            const res = await ask("/headingedit", { text: doc, op: a.op, pos, ...extra });
            const edit = res.edit ?? null;
            asked++;
            if (can.enabled === true) {
              if (!edit) silent.push(`${name}@${pos} ${a.id}`);
              else if (edit.text === doc) idle.push(`${name}@${pos} ${a.id}`);
              else if (edit.caret < 0 || edit.caret > edit.text.length) astray.push(`${name}@${pos} ${a.id}`);
            }
          }
        }
        // The note body is a structure too, and its one operation answers
        // `enabled` and the edit together.
        const nf = await ask("/noteflow", { text: doc, op: "para-in-note", pos });
        asked++;
        if (nf.enabled === true) {
          if (nf.edit == null) silent.push(`${name}@${pos} note.paraInNote`);
          else if (nf.edit.text === doc) idle.push(`${name}@${pos} note.paraInNote`);
          else if (nf.edit.caret < 0 || nf.edit.caret > nf.edit.text.length) astray.push(`${name}@${pos} note.paraInNote`);
        }
      }
    }

    record(
      "sweep · the corpus asks every registered action at every caret",
      asked >= 15000,
      `${asked} questions over ${CORPUS.length} documents`,
    );
    record("sweep · every action the engine says can run returns its edit", silent.length === 0, silent.slice(0, 8).join("; "));
    record("sweep · nothing is offered that cannot change the document", idle.length === 0, idle.slice(0, 8).join("; "));
    record("sweep · an action that only moves never leaves the caret where it was", stuck.length === 0, stuck.slice(0, 8).join("; "));
    record("sweep · every edit leaves the caret inside the text it produced", astray.length === 0, astray.slice(0, 8).join("; "));
  }

  // ---- styles: what a style class means, and which one a caret is in (#442) --

  {
    const doc = '#let שאלה(תוכן) = עיצוב(תוכן, גודל: 1.15em, משקל: "bold")\n#שאלה[מה הדין] אחר';
    const customs = await ask("/styles", { text: doc, op: "customs" });
    const found = customs.styles ?? [];
    same("styles · customs · the definition inside a #let is found", found.map((s) => s.name), ["שאלה"]);
    same("styles · customs · its knobs are read", Object.keys(found[0]?.args ?? {}), ["גודל", "משקל"]);
    same("styles · customs · values keep their source form", found[0]?.args?.משקל, '"bold"');
    same(
      "styles · customs · the range is the definition and nothing after it",
      doc.slice(found[0]?.from, found[0]?.to),
      '#let שאלה(תוכן) = עיצוב(תוכן, גודל: 1.15em, משקל: "bold")',
    );
    const other = '#let דגש(x) = text(fill: red, strong(x))\n#let שאלה(תוכן) = עיצוב(תוכן, גודל: 2em)';
    same("styles · customs · a #let of any other shape is left alone", (await ask("/styles", { text: other })).styles?.map((s) => s.name), ["שאלה"]);
    const inside = doc.indexOf("הדין");
    same("styles · at · the caret inside styled text is in that style", (await ask("/styles", { text: doc, op: "at", pos: inside })).style?.name, "שאלה");
    same("styles · at · outside it none", (await ask("/styles", { text: doc, op: "at", pos: doc.indexOf("אחר") })).style, null);
    same("styles · at · the definition itself is not the style", (await ask("/styles", { text: doc, op: "at", pos: 5 })).style, null);
    same("styles · at · right after the closing bracket is outside it", (await ask("/styles", { text: doc, op: "at", pos: doc.indexOf("]") + 1 })).style, null);
    same("styles · name-error · a name is required", (await ask("/styles", { text: doc, op: "name-error", name: "", taken: [] })).error, "styleNameEmpty");
    same("styles · name-error · an identifier is required", (await ask("/styles", { text: doc, op: "name-error", name: "two words", taken: [] })).error, "styleNameBad");
    same("styles · name-error · a keyword cannot be bound", (await ask("/styles", { text: doc, op: "name-error", name: "let", taken: [] })).error, "styleNameReserved");
    same("styles · name-error · a keyword inside a name is fine", (await ask("/styles", { text: doc, op: "name-error", name: "letter", taken: [] })).error, null);
    same("styles · name-error · a registry name is taken", (await ask("/styles", { text: doc, op: "name-error", name: "הערה", taken: ["הערה"] })).error, "styleNameTaken");
  }

  // ---- narrowing: the note spans the view reads off the shelf (#442) -------

  {
    const doc = "א#הערה[ראשונה] ב#הערה[שנייה] ג.";
    const span = (await ask("/narrowing", { text: doc, op: "notes", scope: { part: "notes" } })).span;
    same("narrowing · notes · every body in order", span?.pieces?.map((p) => doc.slice(p.from, p.to)), ["ראשונה", "שנייה"]);
    same(
      "narrowing · notes · each piece remembers its marker and its marker's end",
      span?.pieces?.map((p) => [p.marker, p.markerTo]),
      [
        [doc.indexOf("#הערה[ר"), doc.indexOf("]") + 1],
        [doc.indexOf("#הערה[ש"), doc.indexOf("]", doc.indexOf("]") + 1) + 1],
      ],
    );
    same("narrowing · notes · labelled by series and number", span?.pieces?.map((p) => p.label), ["הערה 1", "הערה 2"]);

    const nested = "א#הערה[חיצונית #הערה[פנימית]] ב.";
    const under = await ask("/narrowing", {
      text: nested,
      op: "notes",
      scope: { part: "notes", under: "caret" },
      caret: nested.indexOf("חיצונית") + 1,
    });
    same(
      "narrowing · under caret · the notes on the caret's note",
      under.span?.pieces?.map((p) => nested.slice(p.from, p.to)),
      ["פנימית"],
    );
    const away = await ask("/narrowing", {
      text: nested,
      op: "notes",
      scope: { part: "notes", under: "caret" },
      caret: 0,
    });
    same("narrowing · under caret · a caret in no note is away", [away.span?.empty, away.span?.away], [true, true]);

    const pdoc = 'פתיחה #הערה(מזהה: "n1")[גוף ההערה] סוף.';
    const pinned = (await ask("/narrowing", { text: pdoc, op: "note", id: "n1" })).span;
    same(
      "narrowing · note · the pinned note's body, title and kind",
      [pdoc.slice(pinned?.from, pinned?.to), pinned?.title, pinned?.kind],
      ["גוף ההערה", "גוף ההערה", "note"],
    );
    same("narrowing · note · an id nobody carries is gone", (await ask("/narrowing", { text: pdoc, op: "note", id: "nope" })).span?.gone, true);

    const hdoc = "#כותרת[א]\nגוף\n\n#כותרת[ב]\nסוף\n";
    const rows = (await ask("/headingedit", { text: hdoc, pos: null, op: "headings" })).headings ?? [];
    same(
      "headingedit · headings · each row carries its section end",
      rows.map((h) => h.sectionEnd),
      [hdoc.indexOf("#כותרת[ב]"), hdoc.length],
    );

    const boxed = "#תיבה[\n#כותרת1[א]\nגוף\n]\n#כותרת1[ב]\nטקסט\n";
    const boxedRows = (await ask("/headingedit", { text: boxed, pos: null, op: "headings" })).headings ?? [];
    same(
      "headingedit · headings · a section inside a box ends at the box's bracket",
      boxedRows[0]?.sectionEnd,
      boxed.indexOf("\n]") + 1,
    );
    const around = "#כותרת1[א]\n#תיבה[\n#כותרת1[ב]\nגוף\n]\n#כותרת1[ג]\n";
    const aroundRows = (await ask("/headingedit", { text: around, pos: null, op: "headings" })).headings ?? [];
    same(
      "headingedit · headings · a heading inside a box does not end a section outside it",
      [aroundRows[0]?.sectionEnd, aroundRows[1]?.sectionEnd],
      [around.indexOf("#כותרת1[ג]"), around.indexOf("\n]") + 1],
    );
  }

  process.exit(judge("editrules", results, { complete: !FILTER }) ? 1 : 0);
}

await main();
