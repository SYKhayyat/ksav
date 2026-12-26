import { readFileSync } from "node:fs";
import path from "node:path";
import { dirOf } from "../tools/paths.mjs";
import { check, ok } from "./harness.mjs";
import { proseMode } from "../.tmp-test/ksav-lang.mjs";
import { EditorState } from "@codemirror/state";

const SRC = path.resolve(dirOf(import.meta.url), "..", "src");

// Prose mode, driven by the real CodeMirror.
//
// This is the one view whose whole promise is "it looks like the page", it is
// the most decoration-dense code in the app, and it had no test.
//
// It used to run a second, private esbuild here, on the stated grounds that
// "every other test file externalises `@codemirror/*` and prose mode is a
// StateField that cannot run without it." That reason was wrong twice over.
// Externalising is what makes this work: the module and this file then resolve
// `@codemirror/state` to the *same* copy in `node_modules`, so the `StateField`
// the mode defines is the one `state.field()` is asked for — a private bundle
// is the arrangement that risks two of them. And the real reason the private
// build existed was that `ksav-lang.ts` was not on `run.mjs`'s hand-written
// module list, so there was nothing in `.tmp-test/` to import. The list is read
// off `src/` now and the workaround is gone with the hole that caused it.
//
// What it catches is the failure mode that module actually has: two `replace`
// decorations over overlapping ranges, which CodeMirror rejects at the moment
// the set is built ("Ran out of text content"). It shows up as a blank editor,
// not as a wrong pixel, and a state at one caret position can still differ from
// another, so the corpus is built at every offset. Hence: every offset.

/** Documents that have historically been where decoration bugs live. */
const DOCS = {
  // deferred note bodies — markers, definitions, and the region
  "deferred: plain pair": `ראש#הערה_בשם("1") סוף.\n\n#גוף_הערה("1")[הביאור]\n`,
  "deferred: layouts": `ראש#הערה_בשם("1", סוג: הערתסיום) אמצע#הערה_בשם("2", סוג: מדף_א) סוף.\n#גוף_הערה("1")[א]\n#גוף_הערה("2")[ב]\n`,
  "deferred: bracket form": `ראש#הערה_בשם[א] סוף.\n#גוף_הערה[א][הביאור]\n`,
  "deferred: region": `טקסט#הערה_בשם("1").\n#גופי_הערות[\n#גוף_הערה("1")[הביאור]\n]\n`,
  "deferred: definition first": `#גוף_הערה("1")[הביאור]\nראש#הערה_בשם("1") סוף.\n`,
  "deferred: dangling": `ראש#הערה_בשם("חסר") סוף.\n`,
  "deferred: orphan": `ראש סוף.\n#גוף_הערה("1")[יתום]\n`,
  "deferred: mixed with inline": `א#הערה[ראשונה] ב#הערה_בשם("1") ג#מדור_א[שלישית].\n#גוף_הערה("1")[שנייה]\n`,
  "deferred: rich body": `א#הערה_בשם("1").\n#גוף_הערה("1")[#הדגשה[מודגש] ו#רשימה(פריט[א], פריט[ב])]\n`,
  "deferred: nested": `א#הערה_בשם("1").\n#גוף_הערה("1")[חיצונית#הערה_בשם("2")]\n#גוף_הערה("2")[פנימית]\n`,
  "deferred: multi-line body": `א#הערה_בשם("1").\n#גוף_הערה("1")[\n  שורה ראשונה\n  שורה שנייה\n]\n`,
  "deferred: commented out": `// #הערה_בשם("1")\nא#הערה_בשם("2") ב.\n#גוף_הערה("2")[הביאור]\n`,
  "deferred: table in a body": `א#הערה_בשם("1").\n#גוף_הערה("1")[#טבלה(עמודות: 2, תא[א], תא[ב])]\n`,
  "deferred: marker inside an inline note": `א#הערה[חיצונית #הערה_בשם("1")] ב.\n#גוף_הערה("1")[פנימית]\n`,
  "deferred: gershayim": `א#הערה_בשם("1").\n#גוף_הערה("1")[עיין רש"י שם ובשו"ע]\n`,
  "deferred: half typed": `א#הערה_בשם("1"\n#גוף_הערה("2")[חצי\n`,
  // the rest of the mode, which was never covered either
  "inline notes, nested": `א#הערה[חיצונית #הערה[פנימית]] ב.\n`,
  "list with a note in an item": `#רשימה(\n  פריט[אלף#הערה[הערה]],\n  פריט[בית],\n)\n`,
  table: `#טבלה(עמודות: 2,\n  כותרת_תא[א], כותרת_תא[ב],\n  תא[1], תא[2],\n)\n`,
  "headings and emphasis": `#כותרת1[פרק]\nטקסט עם #הדגשה[מודגש] ו#נטוי[נטוי].\n`,
  "hidden break": `שורה // מעבר\nהמשך\n`,
  "block comment": `לפני /* פנים\nעוד */ אחרי\n`,
  // Two bodies on one command — four of the commands a sefer is written with.
  "two bodies": `#גמרא[ברכות][ב.] ו#פסוק[בראשית א, א][בראשית ברא] ו#סעיף[א][גוף] סוף.\n`,
  "two bodies, one empty": `#גמרא[][] סוף.\n`,
  "two bodies with an argument": `#גמרא[ברכות][ב.] ו#ציון(פטור: true)[רמב״ם] סוף.\n`,
  "commentary and columns": `#עם_פירוש[עיקר][פירוש]\n#עם_הערות_צד[גוף]\n#עם_הערות_דו_צד[גוף]\n#טורים_בלוק(2)[עמוד א]\n`,
  empty: ``,
};

export async function run() {
  let clean = 0;
  for (const [name, doc] of Object.entries(DOCS)) {
    let failure = null;
    for (let pos = 0; pos <= doc.length && !failure; pos++) {
      try {
        const state = EditorState.create({
          doc,
          selection: { anchor: pos },
          extensions: [proseMode],
        });
        const it = state.field(proseMode).deco.iter();
        while (it.value) {
          if (it.from > it.to) throw new Error(`inverted range ${it.from}>${it.to}`);
          it.next();
        }
      } catch (e) {
        failure = `@${pos}: ${e.message}`;
      }
    }
    check(`prose: ${name}`, failure, null);
    if (!failure) clean++;
  }
  ok("prose: every document decorated", clean === Object.keys(DOCS).length);

  // The claim the deferred work makes about this view: a marker collapses to a
  // chip, and the definition is one chip over its whole call — a body box shows
  // the marker only, never the note's prose at the foot of the file.
  const doc = `ראש#הערה_בשם("1") סוף.\n\n#גוף_הערה("1")[הביאור]\n`;
  // Caret at 0, so nothing is "touched" and every decoration is emitted.
  const state = EditorState.create({ doc, selection: { anchor: 0 }, extensions: [proseMode] });
  const spans = [];
  const it = state.field(proseMode).deco.iter();
  while (it.value) {
    spans.push(doc.slice(it.from, it.to));
    it.next();
  }
  ok(
    "prose: the marker is covered",
    spans.some((s) => s === `#הערה_בשם("1")`),
  );
  ok(
    "prose: the definition is one chip over the whole call",
    spans.some((s) => s === `#גוף_הערה("1")[הביאור]`),
  );
  // What the body box draws for the definition is the marker's chip, not the
  // note's prose: the whole call is one replace widget whose *drawn* label is
  // the note's number, and the prose is only the widget's hover title (`source`).
  // The assertion that stood here — that no span holds `הביאור` except the
  // whole-call span — could not fail once the whole call was one span, so it
  // said nothing about whether the body's text was drawn separately (#515).
  {
    const defFrom = doc.indexOf("#גוף_הערה");
    const defTo = defFrom + `#גוף_הערה("1")[הביאור]`.length;
    let body = null;
    const it = state.field(proseMode).deco.iter();
    while (it.value) {
      if (it.from === defFrom && it.to === defTo) body = it.value.spec?.widget ?? null;
      it.next();
    }
    ok("prose: the definition is drawn as the marker's chip, not as its prose", body?.label === "1");
    check("prose: …and the body's text is only the chip's hover title", body?.source, "הביאור");
  }

  // A command with two bodies. This hid the opening through the end of the first
  // body and the bracket after it, so `#גמרא[ברכות][ב.]` read as *ברכות[ב.]* — the
  // second body's brackets sitting in the prose, in the view whose one promise is
  // that there is no markup in it.
  {
    const two = `#גמרא[ברכות][ב.] סוף.\n`;
    const st = EditorState.create({
      doc: two,
      selection: { anchor: two.length - 1 },
      extensions: [proseMode],
    });
    const covered = [];
    const it2 = st.field(proseMode).deco.iter();
    while (it2.value) {
      covered.push(two.slice(it2.from, it2.to));
      it2.next();
    }
    ok("prose: the opening of a two-bodied command is covered", covered.includes("#גמרא["));
    ok("prose: so is the bracket pair between its bodies", covered.includes("]["));
    ok("prose: and the last body's closing bracket", covered.filter((c) => c === "]").length === 1);
    // Both halves of the reference are styled, not only the first.
    ok("prose: the masechta is marked", covered.includes("ברכות"));
    ok("prose: and so is the daf", covered.includes("ב."));
  }

  // ---- a table's bare cells are cells to Typst too ----
  // `#טבלה(עמודות: 2, [א], [ב])` lays out a grid with the two words in it, but
  // prose mode read only cell nodes, so the view that promises to look like the
  // page drew an empty table for it.
  {
    const bare = `#טבלה(עמודות: 2, [א], [ב],)\n`;
    const st = EditorState.create({ doc: bare, selection: { anchor: 0 }, extensions: [proseMode] });
    let html = null;
    let cellStarts = [];
    const it4 = st.field(proseMode).deco.iter();
    while (it4.value) {
      const w = it4.value.spec.widget;
      if (w?.constructor?.name === "TableWidget") {
        html = w.html;
        cellStarts = w.cells.map((c) => c.from);
      }
      it4.next();
    }
    ok("prose: a table of bare cells still draws a table", html !== null);
    ok("prose: and its first bare cell is in the grid", html?.includes("<td>א</td>"), `${html}`);
    ok("prose: and its second bare cell is in the grid", html?.includes("<td>ב</td>"), `${html}`);
    check("prose: clicking a bare cell lands inside its words", cellStarts, [bare.indexOf("א"), bare.lastIndexOf("ב")]);
  }
  {
    const bracketed = `#טבלה(עמודות: 2)[#כותרת_תא[א] #תא[ב]]
`;
    const st = EditorState.create({ doc: bracketed, selection: { anchor: 0 }, extensions: [proseMode] });
    let html = null;
    const it5 = st.field(proseMode).deco.iter();
    while (it5.value) {
      const w = it5.value.spec.widget;
      if (w?.constructor?.name === "TableWidget") html = w.html;
      it5.next();
    }
    ok("prose: a bracket-form table draws its body cells", html?.includes("<th>א</th>"), `${html}`);
    ok("prose: …and the ordinary cell beside it", html?.includes("<td>ב</td>"), `${html}`);
  }
  {
    const withImage = `#טבלה(עמודות: 2, תא[#תמונה("x.png")], תא[#קו_מפריד],)
`;
    const st = EditorState.create({ doc: withImage, selection: { anchor: 0 }, extensions: [proseMode] });
    let html = null;
    const it6 = st.field(proseMode).deco.iter();
    while (it6.value) {
      const w = it6.value.spec.widget;
      if (w?.constructor?.name === "TableWidget") html = w.html;
      it6.next();
    }
    ok("prose: an image in a cell draws as an image, not its markup", html?.includes('class="pm-image"'), `${html}`);
    ok("prose: …with its command name gone", !html?.includes("#תמונה"), `${html}`);
    ok("prose: a rule in a cell draws as a rule too", html?.includes('class="pm-hr"'), `${html}`);
  }
  {
    const twoBodies = `#טבלה(עמודות: 1, תא[#גמרא[ברכות][ב.]],)
`;
    const st = EditorState.create({ doc: twoBodies, selection: { anchor: 0 }, extensions: [proseMode] });
    let html = null;
    const it7 = st.field(proseMode).deco.iter();
    while (it7.value) {
      const w = it7.value.spec.widget;
      if (w?.constructor?.name === "TableWidget") html = w.html;
      it7.next();
    }
    ok("prose: a two-bodied command in a cell keeps both bodies", html?.includes("ברכות") && html?.includes("ב."), `${html}`);
  }
  {
    const formula = `#טבלה(עמודות: 1, תא[#נוסחה("x^2")],)
`;
    const st = EditorState.create({ doc: formula, selection: { anchor: 0 }, extensions: [proseMode] });
    let html = null;
    const it8 = st.field(proseMode).deco.iter();
    while (it8.value) {
      const w = it8.value.spec.widget;
      if (w?.constructor?.name === "TableWidget") html = w.html;
      it8.next();
    }
    ok("prose: a formula in a cell draws its source, not its command", html?.includes("x^2") && !html?.includes("#נוסחה"), `${html}`);
  }
  // ---- a commentary wrapper is a layout, not markup ---------------------- --
  //
  // `#עם_פירוש[main][commentary]`, `#עם_הערות_צד`, `#עם_הערות_דו_צד` and
  // `#טורים_בלוק` were in no prose table, so the writer view printed the whole
  // call — brackets and all — in the middle of the text it exists to make look
  // like the page.
  {
    const wrapped = `#עם_פירוש[עיקר][פירוש] #עם_הערות_צד[גוף] #עם_הערות_דו_צד[גוף] #טורים_בלוק(2)[עמוד א]`;
    const st = EditorState.create({
      doc: wrapped,
      selection: { anchor: wrapped.length },
      extensions: [proseMode],
    });
    const covered = [];
    const it = st.field(proseMode).deco.iter();
    while (it.value) {
      if (it.value.point && it.from < it.to) covered.push(wrapped.slice(it.from, it.to));
      it.next();
    }
    ok("prose: the commentary wrapper's opening is hidden", covered.some((c) => c.startsWith("#עם_פירוש[")));
    ok("prose: so is the bracket between its two bodies", covered.includes("]["));
    ok("prose: the side-note wrapper's opening is hidden", covered.some((c) => c.startsWith("#עם_הערות_צד[")));
    ok("prose: the two-sided wrapper's opening is hidden", covered.some((c) => c.startsWith("#עם_הערות_דו_צד[")));
    ok("prose: the columns block's opening is hidden", covered.some((c) => c.startsWith("#טורים_בלוק(")));
  }

  // ---- escapes draw the character, not the backslash (#342) ----------------
  //
  // An imported `[א]` is stored `\[א\]`. The page shows the bracketed letter;
  // the writer drew the backslash on every line of a perek. The backslash is
  // replaced (so the caret steps over it as one unit); the character, the hash
  // and the other backslash stay as text.
  {
    const escapes = "לפני \\[א\\] ו\\# ו\\\\ אחרי";
    const st = EditorState.create({
      doc: escapes,
      selection: { anchor: escapes.length },
      extensions: [proseMode],
    });
    const hidden = [];
    const it3 = st.field(proseMode).deco.iter();
    while (it3.value) {
      if (it3.value.point && it3.from < it3.to) hidden.push(escapes.slice(it3.from, it3.to));
      it3.next();
    }
    check("prose: every escape backslash is hidden", hidden.filter((h) => h === "\\").length, 4);
    ok("prose: and the escaped character stays", hidden.every((h) => h === "\\"));
  }

  // ---- moving the caret reveals nothing (#253) -----------------------------
  //
  // Everything above builds a state at a position. A writer *moves* to one, and
  // a move takes a different path through the field: prose mode is the writer,
  // so nothing is ever revealed under the caret, and a moved state must draw
  // exactly what a fresh state at that position draws — no more hidden, no less.
  //
  // What may not be deferred is the caret arriving inside markup that is
  // currently replaced. A replaced range has no DOM of its own, so a selection
  // there has nowhere to be — CodeMirror's tile walker runs off the end of the
  // tree looking for it, which Firefox reports as `parents.pop() is undefined`,
  // once per keypress, from inside the library. Nothing threw, nothing turned
  // red, and the caret was inside text nobody could see.
  const hidingAt = (state, at) => {
    const found = [];
    const it = state.field(proseMode).deco.iter();
    while (it.value) {
      // `point` with a non-empty range is `Decoration.replace` — the only kind
      // that takes text off the screen. Marks style what is there; line and
      // widget decorations are empty ranges.
      if (it.value.point && it.from < at && it.to > at) found.push(`${it.from}-${it.to}`);
      it.next();
    }
    return found;
  };
  // The caret is *walked* rather than placed, one position at a time, from a
  // single state — which is the arrangement the deferral creates and the only
  // one in which this can go wrong.
  let buried = null;
  let moves = 0;
  for (const [name, doc] of Object.entries(DOCS)) {
    let st = EditorState.create({ doc, selection: { anchor: 0 }, extensions: [proseMode] });
    for (let pos = 1; pos <= doc.length && !buried; pos++) {
      st = st.update({ selection: { anchor: pos } }).state;
      const fresh = EditorState.create({ doc, selection: { anchor: pos }, extensions: [proseMode] });
      const should = new Set(hidingAt(fresh, pos));
      const extra = hidingAt(st, pos).filter((r) => !should.has(r));
      if (extra.length) buried = `${name} @${pos}: still hidden ${extra.join(",")}`;
      moves++;
    }
  }
  check("prose: a caret walked into markup is never left buried inside it", buried, null);
  ok("prose: and it was walked over the whole corpus", moves > 400);
  {
    const doc = `ראש#הערה[ראה #הדגשה[שם] היטב] סוף.`;
    const inside = doc.indexOf("#הדגשה") + 3;
    let walked = EditorState.create({ doc, selection: { anchor: 0 }, extensions: [proseMode] });
    walked = walked.update({ selection: { anchor: inside } }).state;
    const fresh = EditorState.create({ doc, selection: { anchor: inside }, extensions: [proseMode] });
    check("prose: nothing is revealed under the caret", hidingAt(walked, inside), hidingAt(fresh, inside));
  }

  {
    // ---- a fill of your own means an ink of your own ----
    //
    // `.pm-callout` was `background: #eff6ff` with no `color`, so the text on it
    // fell through to `--ink` — #111827 in the light theme, and #e2e8f0 in the
    // dark one. Pale text on a near-white band: it compiled, it rendered, and it
    // could not be read. The writer's words were *"in a callout it is whited,
    // and the text is unreadable"*.
    //
    // Three siblings had the same shape (`.pm-warn`, `.pm-ok`, `.pm-mark`) and
    // two did not (`.pm-code`, `.pm-tbl th`) — the two that filled with a token
    // rather than a literal, which is the whole distinction. So the rule is
    // stated once over every prose-mode decoration rather than fixed four times:
    // **a rule that paints a background declares the ink on it.**
    const css = readFileSync(path.join(SRC, "styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, " ");
    const rules = [...css.matchAll(/(\.pm-[^{}]*?)\{([^}]*)\}/gu)];
    ok("prose: the stylesheet still has prose-mode rules", rules.length > 15, `${rules.length}`);
    // A **literal** fill, specifically. `.pm-code` fills with `var(--accent-soft)`
    // and `.pm-anchor` with `var(--bg)`, and both are right to say nothing about
    // ink: a token fill turns dark when the theme does, and the inherited `--ink`
    // turns light in the same breath, so the pair stays legible without either
    // rule mentioning the other. A hex literal cannot do that. It is the same
    // colour in both themes while the text on it is not, which is the whole
    // defect — so the rule is about literals, and this fence flagged the five
    // token-filled rules on its first run before being told the difference.
    const inkless = rules
      .filter(([, , body]) => /background\s*:[^;]*#[0-9a-fA-F]{3,8}/u.test(body) && !/(^|[;\s])color\s*:/u.test(body))
      .map(([, sel]) => sel.trim());
    check("prose: every decoration with a literal fill declares its ink", inkless.join(", "), "");

    // And both themes answer for every token those rules name. A token defined
    // in `:root` and forgotten in the dark block is the same bug with an extra
    // step: the fill turns dark and the ink stays dark with it.
    //
    // A token the stylesheet never declares is not a theme token: the colour
    // a coloured run carries in its own `style` (set by
    // `ksav-lang.ts`) is only ever read, never defined in a theme.
    const used = [...new Set([...css.matchAll(/var\((--pm-[\w-]+)/gu)].map((m) => m[1]))];
    ok("prose: the bands are drawn through tokens", used.length >= 8, `${used.length}`);
    const light = css.slice(css.indexOf(":root {"), css.indexOf('[data-theme="dark"]'));
    const dark = css.slice(css.indexOf(':root[data-theme="dark"] {'));
    const themed = used.filter((v) => light.includes(v + ":") || dark.includes(v + ":"));
    const missing = themed.filter((v) => !light.includes(v + ":") || !dark.includes(v + ":"));
    check("prose: and both themes define every one of them", missing.join(", "), "");
  }
}
