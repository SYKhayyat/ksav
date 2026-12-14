// The writer draws what the model says, and none of the markup it consumed.
//
//   node test/rules/drawn.mjs            every corpus document
//   node test/rules/drawn.mjs chabura    the documents whose name holds this
//
// TEST-STAGES 3 C (the view against the model) and 3 F (the corpus).
//
// Every corpus document is imported through File ▸ Import from Org in a window
// of its own. The layout an import opens is all writer boxes (`layouts.ts`),
// and a writer box hides markup. Each box is scrolled through its whole text and
// every line it draws is read, except the caret's line, which shows its markup
// on purpose (`proseReveal`).
//
// The model is `scan()` (`src/spans.ts`), run over the same Org text through
// `src/org.ts`. Per document:
//
//   - the import lands;
//   - no command the scan reports is drawn with its `#name`;
//   - no escape is drawn with its backslash (`\[`, `\]`, `\#`, `\\`: #342);
//   - every note is one chip: the box with the most chips holds as many as the
//     scan has notes outside other notes and tables;
//   - styled text is drawn in its class: a body's first word is inside a
//     `pm-bold` for `#הדגשה`, a `pm-h2` for a level-2 heading, and so on, by a
//     table written here, not read from the app;
//   - nothing threw.
//
// Then the spellings pass (TEST-STAGES 3 B): one block per spelling of each
// command in `SPELLED` (styles, notes, breaks, headings, lists, a table),
// Hebrew then English (`COMMAND_EN`, `paramsOf`), put in a writer box. Each
// pair must draw alike, line by line: the same text with digits dropped (a
// chip's number differs), the same `pm-` classes, the same chips, and no `#`.
// A table is a block widget, and counts as a drawn line.
//
// The model scans the text the editor holds after the import, so the two
// agree on every offset.
//
// # mutants: verified 2026-12-14 — 3 killed (`--apart`)
//
// All in `src/ksav-lang.ts`. Run: `node test/mutants.mjs drawn` (needs
// `KSAV_CHROMIUM`).
//
// - `drawn-command-name-shown`: prose mode hides from the name's end, not the
//   `#`, so every `#name` stays drawn → the command check goes red. Run on
//   synth-mixed-rtl-ltr: chabura's only `#` commands are notes and headings,
//   and neither reaches that line.
// - `drawn-note-drawn-raw`: a note is never replaced by its chip → the chip
//   check goes red.
// - `drawn-italic-drawn-bold`: `#נטוי` gets `pm-bold` → the class check goes
//   red.

import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { corpus } from "./corpus.mjs";
import { APP } from "./engine.mjs";
import { judge } from "./expected.mjs";
import { openApp } from "../pageserve.mjs";
import { importFile, openWindow } from "./window.mjs";

const FILTER = process.argv[2] ?? "";
const DOCS = corpus().filter((d) => d.name.includes(FILTER));

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `drawn · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} drawn · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

// ---- the model -------------------------------------------------------------

const out = path.join(APP, ".tmp-test", "drawn-model.mjs");
await build({
  stdin: {
    contents:
      'export { fromOrg } from "./src/org.ts"; export { scan } from "./src/spans.ts"; export { NOTE_BODY_COMMANDS, DEFER_REF_COMMANDS } from "./src/note-commands.ts"; export { COMMAND_EN, paramsOf } from "./src/engine.gen.ts";', resolveDir: APP, loader: "ts" },
  outfile: out,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "error",
});
const { fromOrg, scan, NOTE_BODY_COMMANDS, DEFER_REF_COMMANDS, COMMAND_EN, paramsOf } = await import(pathToFileURL(out).href);

/**
 * What the writer should draw for one text: how many chips, and the styled
 * bodies with the class each should sit in. Notes inside notes are in their
 * chip, and a table is its own widget, so neither is counted.
 */
const NOTES = new Set([...NOTE_BODY_COMMANDS, ...DEFER_REF_COMMANDS, "הערת_עורך"]);
const STYLE = {
  הדגשה: "pm-bold",
  נטוי: "pm-italic",
  קו_תחתון: "pm-underline",
  קו_חוצה: "pm-strike",
  קוד: "pm-code",
  ציטוט: "pm-quote",
  מרכז: "pm-center",
};
function expectedDrawing(text) {
  const nodes = [...scan(text).nodes].sort((a, b) => a.from - b.from);
  const hidden = []; // [from, to) of notes and tables already counted
  const inside = (n) => hidden.some(([f, t]) => n.from > f && n.from < t);
  let chips = 0;
  const styled = [];
  for (const n of nodes) {
    if (inside(n)) continue;
    const body = n.bodies?.[0];
    if (NOTES.has(n.name) && (body || n.args)) {
      chips += 1;
      hidden.push([n.from, n.to]);
      continue;
    }
    if (n.role === "table") {
      hidden.push([n.from, n.to]);
      continue;
    }
    const cls = n.role === "heading" ? `pm-h${Math.min(n.level ?? 1, 3)}` : STYLE[n.name];
    if (!cls || !body) continue;
    const word = text.slice(body.from, body.to).split("#")[0].match(/[\p{L}\p{M}\p{N}]{2,}/u)?.[0];
    if (word) styled.push({ name: n.name, cls, word, at: n.from });
  }
  return { chips, styled };
}

/** The command names the scan reports with a `#`, in one Org file. */
function commandNames(doc) {
  const { body } = fromOrg(readFileSync(doc.org, "utf8"));
  return [...new Set(scan(body).nodes.filter((n) => n.hash).map((n) => n.name))];
}

// ---- the view --------------------------------------------------------------

/**
 * Every line each box draws: `{ text, lines: [{ pane, line, text, caret }],
 * chips: { pane: n }, classes: { "pm-x": "the text drawn in it" } }`.
 * Run in the page. CodeMirror draws only what is near the screen, so each box
 * is scrolled a screen at a time and read at every stop.
 */
const DRAWN = async () => {
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const lines = [];
  const chips = {};
  const classes = {};
  let text = "";
  for (const content of document.querySelectorAll("[data-pane] .cm-content")) {
    const view = content.cmView?.rootView?.view;
    if (!view) continue;
    const pane = content.closest("[data-pane]").dataset.pane;
    text ||= view.state.doc.toString();
    const caret = view.state.doc.lineAt(view.state.selection.main.head).number;
    const seen = new Map();
    const scroller = view.scrollDOM;
    for (let top = 0; ; top += Math.max(200, scroller.clientHeight - 40)) {
      scroller.scrollTop = top;
      await frame();
      // A table is a block widget, not a line: it is drawn all the same.
      for (const el of content.querySelectorAll(".cm-line, .pm-table-wrap")) {
        let at;
        try {
          at = view.state.doc.lineAt(view.posAtDOM(el)).number;
        } catch {
          continue;
        }
        if (seen.has(at)) continue;
        const styled = [el, ...el.querySelectorAll('[class*="pm-"]')];
        const cls = [];
        for (const s of styled) for (const c of s.classList) if (c.startsWith("pm-")) cls.push([c, s.textContent]);
        seen.set(at, { text: el.innerText, chips: el.querySelectorAll(".pm-fn").length, cls });
      }
      if (top + scroller.clientHeight >= scroller.scrollHeight) break;
    }
    chips[pane] = 0;
    for (const [line, got] of seen) {
      const cls = [...new Set(got.cls.map(([c]) => c))].sort().join(" ");
      lines.push({ pane, line, text: got.text, caret: line === caret, cls, chips: got.chips });
      chips[pane] += got.chips;
      for (const [c, t] of got.cls) classes[c] = (classes[c] ?? "") + "\n" + t;
    }
  }
  return { text, lines, chips, classes };
};

const app = await openApp({ wait: 1500 });
if (app.skip) {
  console.log(`✗ drawn: no app to open: ${app.skip}`);
  process.exit(1);
}


// ---- spellings (3 B) -------------------------------------------------------

/** Commands whose two spellings must draw alike, each with what goes after it. */
// Each entry writes one block in either spelling: `t(name)` is the command's
// name in that spelling, `p(command, param)` a parameter's.
const inline = (n, tail) => [n, (t) => `לפני #${t(n)}${tail} אחרי`];
const list = (n) => [n, (t) => `#${t(n)}(\n  ${t("פריט")}[אחד]\n  ${t("פריט")}[שתיים]\n)`];
const SPELLED = [
  ...["הדגשה", "נטוי", "קו_תחתון", "קו_חוצה", "קוד", "ציטוט", "מרכז", "סימון", "גדול", "קטן", "עילי", "תחתי", "שער"].map((n) => inline(n, "[מילה אחת]")),
  ...["הערה", "הערה_על_הערה", "מראה_מקום", "הערתסיום", "הערת_גיליון", "הערת_עורך"].map((n) => inline(n, "[גוף ההערה]")),
  ...["מעבר_שורה", "קו_מפריד", "חסר"].map((n) => inline(n, "")),
  ...[1, 2, 3, 4, 5, 6].map((k) => [`כותרת${k}`, (t) => `#${t(`כותרת${k}`)}[כותרת קצרה]`]),
  ["כותרת", (t, p) => `#${t("כותרת")}(${p("כותרת", "רמה")}: 2)[כותרת קצרה]`],
  list("רשימה"),
  list("ממוספרת"),
  ["טבלה", (t, p) => `#${t("טבלה")}(${p("טבלה", "עמודות")}: 2, ${t("כותרת_תא")}[א], ${t("כותרת_תא")}[ב], ${t("תא")}[ג], ${t("תא")}[ד])`],
];

async function spellings() {
  // Every name a block uses must have an English spelling, or the English block
  // would quietly be the Hebrew one and the pair would pass over nothing.
  const blocks = SPELLED.map(([he, write]) => {
    const missing = [];
    const t = (n) => COMMAND_EN[n] ?? (missing.push(n), n);
    const p = (c, n) => paramsOf(c)[n] ?? (missing.push(`${c}(${n})`), n);
    return { he, en: COMMAND_EN[he] ?? he, heText: write((n) => n, (_, n) => n), enText: write(t, p), missing };
  });
  for (const b of blocks.filter((x) => x.missing.length)) record(`spellings · #${b.he} has an English spelling`, false, b.missing.join(", "));
  const pairs = blocks.filter((b) => !b.missing.length);
  // Line 1 is plain; each spelling is its own paragraph, and its lines are
  // counted so a list or a table is compared line by line.
  const rows = ["פתיחה"];
  let line = 3;
  for (const b of pairs) {
    b.heAt = line;
    b.heLines = b.heText.split("\n").length;
    line += b.heLines + 1;
    b.enAt = line;
    b.enLines = b.enText.split("\n").length;
    line += b.enLines + 1;
    rows.push(b.heText, b.enText);
  }
  rows.push("סוף");
  const text = rows.join("\n\n");
  const tiny = corpus().find((d) => d.name === "synth-tiny");
  const { page, errors, close } = await openWindow(app);
  try {
    const failed = await importFile(page, tiny.org, "importOrg").catch((e) => String(e?.message ?? e).split("\n")[0]);
    record("spellings · the writer box opens", failed === null, failed ?? "");
    if (failed !== null) return;
    await page.evaluate((t) => {
      const view = document.querySelector("[data-pane] .cm-content").cmView.rootView.view;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: t }, selection: { anchor: t.length } });
    }, text);
    await page.waitForTimeout(800);
    const { lines } = await page.evaluate(DRAWN);
    const pane = lines.find((l) => l.line === 1)?.pane;
    const at = (n) => lines.find((l) => l.pane === pane && l.line === n);
    const looks = (l) => l && { text: l.text.replace(/\p{N}/gu, "").trim(), cls: l.cls, chips: l.chips };
    const block = (from, count) => Array.from({ length: count }, (_, k) => looks(at(from + k)) ?? null);
    for (const b of pairs) {
      const he = block(b.heAt, b.heLines);
      const en = block(b.enAt, b.enLines);
      const drawn = he.some(Boolean) && en.some(Boolean);
      const same = JSON.stringify(he) === JSON.stringify(en);
      const raw = [...he, ...en].some((x) => x?.text.includes("#"));
      record(
        `spellings · #${b.he} and #${b.en} draw alike`,
        drawn && same && !raw,
        !drawn ? "a block was not drawn" : `${JSON.stringify(he)} against ${JSON.stringify(en)}`,
      );
    }
    record("spellings · nothing threw", errors.length === 0, errors.join(" | "));
  } finally {
    await close();
  }
}

// ---- run -------------------------------------------------------------------

const ESCAPE = /\\[[\]#\\]/u;
const show = (hits) => hits.slice(0, 3).map((h) => `${h.pane}:${h.line} «${h.text.slice(0, 50)}»`).join(" · ");

console.log(`drawn: ${DOCS.length} documents`);
try {
  for (const doc of DOCS) {
    const names = commandNames(doc);
    const { page, errors, close } = await openWindow(app);
    try {
      const failed = await importFile(page, doc.org, "importOrg").catch((e) => String(e?.message ?? e).split("\n")[0]);
      record(`${doc.name} · imports`, failed === null, failed ?? "");
      if (failed !== null) continue;
      await page.waitForTimeout(1000);
      const drawn = await page.evaluate(DRAWN);
      const lines = drawn.lines.filter((l) => !l.caret);
      const want = expectedDrawing(drawn.text);
      const most = Math.max(0, ...Object.values(drawn.chips));
      const unstyled = want.styled.filter((s) => !(drawn.classes[s.cls] ?? "").includes(s.word));
      const named = new RegExp(`#(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|") || "(?!)"})(?![\\p{L}\\p{N}_])`, "u");
      const commands = lines.filter((l) => named.test(l.text));
      const escapes = lines.filter((l) => ESCAPE.test(l.text));
      console.log(`    ${doc.name}: ${lines.length} lines drawn, ${names.length} command names`);
      record(`${doc.name} · draws no command name`, commands.length === 0, `${commands.length} lines: ${show(commands)}`);
      record(`${doc.name} · draws no escape backslash`, escapes.length === 0, `${escapes.length} lines: ${show(escapes)}`);
      record(`${doc.name} · every note is one chip`, most === want.chips, `${most} chips drawn, the scan has ${want.chips} notes`);
      record(
        `${doc.name} · styled text drawn in its class`,
        unstyled.length === 0,
        `${unstyled.length} of ${want.styled.length}: ${unstyled.slice(0, 3).map((u) => `#${u.name}@${u.at} «${u.word}» not in .${u.cls}`).join(" · ")}`,
      );
      record(`${doc.name} · nothing threw`, errors.length === 0, errors.join(" | "));
    } finally {
      await close();
    }
  }
  if (!FILTER || "spellings".includes(FILTER)) await spellings();
} finally {
  await app.close();
}

const red = judge("drawn", results, { complete: !FILTER });
console.log(`\ndrawn: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red`);
process.exit(red ? 1 : 0);
