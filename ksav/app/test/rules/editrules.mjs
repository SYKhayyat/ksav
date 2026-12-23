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
    const para = await ask("/noteflow", { text: doc, op: "para-in-note", pos: body });
    same("noteflow · para-in-note · a blank line inside a note body", [para.enabled, para.edit?.text?.includes("עיין\n\nשם")], [true, true]);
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
    const tiered = await ask("/insertedit", { text: "#הערה[א]", op: "tiered-note", pos: 5, lang: "he" });
    same("insertedit · tiered-note · a note inside a note is the next tier", tiered.snippet, "#הערה_ב[|]");
    const command = await ask("/insertedit", { text: "טקסט", op: "command-of", snippet: " #הדגשה[x]" });
    same("insertedit · command-of · names the command a snippet begins with", command.command, "הדגשה");
    const lang = await ask("/insertedit", { text: "An English page here.\n", op: "doc-lang", pos: 3, whenSilent: "he" });
    same("insertedit · doc-lang · the document's own language, not the page's", lang.lang, "en");
    const align = await ask("/insertedit", { text: "B\"H", op: "plan", pos: 0, snippet: "#center_[|]", whenSilent: "en" });
    same("insertedit · plan · alignment is a rewrite of the paragraph", [align.result?.kind, align.result?.text], ["rewrite", "#center_[B\"H]"]);
  }

  process.exit(judge("editrules", results, { complete: !FILTER }) ? 1 : 0);
}

await main();
