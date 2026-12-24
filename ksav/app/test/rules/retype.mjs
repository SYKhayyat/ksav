// Rewrite the corpus by hand in the writer view, and measure the friction.
//
//   node test/rules/retype.mjs [--doc name.org] [--lines a:b] [--section heading] [--mode calm|fast|both]
//
// The point is not that the engine can compile a document handed to it. A
// writer types prose with real key presses, makes headings, lists, tables,
// notes, notes on notes and formatting with the app's own keys, menus and
// controls, and then edits what they wrote. This harness does exactly that in
// the running application (the built binary's `serve` or any origin named by
// KSAV_DEV_URL), checks the result after every step, and reports the friction
// honestly: a step that could not be performed is a failure, never a skip.
//
// No screenshots, no vision, no raw markup typed into the document.

import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.join(HERE, "corpus");
const ORIGIN = (process.env.KSAV_DEV_URL ?? "http://127.0.0.1:7906").replace(/\/$/, "");
const CHROME = process.env.KSAV_CHROMIUM ?? "/etc/profiles/per-user/shaul/bin/google-chrome";

const DEFAULTS = [
  { doc: "synth-tiny.org" },
  { doc: "synth-mixed-rtl-ltr.org", lines: [1, 11] },
  { doc: "chabura-aw.org" },
  { doc: "synth-multiline-note.org" },
  { doc: "synth-note-in-note.org" },
  { doc: "synth-nested-lists.org" },
  { doc: "synth-deep-headings.org" },
  { doc: "shas-2-tables.org", lines: [1, 3] },
];

const args = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);
const onlyDoc = opt("doc");
const onlyLines = opt("lines");
const onlySection = opt("section");
const onlyMode = opt("mode", "both");

let PLANS = DEFAULTS.map((p) => ({ ...p })).filter(
  (p) => !onlyDoc || p.doc === onlyDoc || path.basename(p.doc) === onlyDoc,
);
if (onlyDoc && !PLANS.length) PLANS = [{ doc: path.basename(onlyDoc) }];
PLANS = PLANS.map((p) => {
    if (onlyLines) {
      const [a, b] = onlyLines.split(":").map(Number);
      return { ...p, lines: [a, b] };
    }
    if (onlySection) return { ...p, section: onlySection };
    return p;
  });

// --------------------------------------------------------------------------
// The document model
// --------------------------------------------------------------------------

/** Normalize plain prose for comparison: collapse whitespace, strip bidi marks. */
function normText(s) {
  return String(s ?? "")
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Split a plain string into inline tokens: bold, italic, note. */
function parseInlinesOrg(text, defs, stack = []) {
  const out = [];
  let i = 0;
  const pushText = (t) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && last.type === "text") last.text += t;
    else out.push({ type: "text", text: t });
  };
  while (i < text.length) {
    const rest = text.slice(i);
    const note = /^\[fn:([A-Za-z0-9_-]+)\]/u.exec(rest);
    if (note) {
      const id = note[1];
      const def = defs.get(id);
      if (!def || stack.includes(id)) {
        out.push({ type: "note", blocks: [{ kind: "paragraph", inlines: [{ type: "text", text: `[fn:${id}]` }] }], id });
      } else {
        out.push({
          type: "note",
          id,
          blocks: parseOrgBlocks(def, defs, [...stack, id]),
        });
      }
      i += note[0].length;
      continue;
    }
    // bold *…* or italic /…/ on one line, with a word boundary on both sides.
    const mark = /^([*/])([^\n]+?)\1(?=[\s,.;:!?()[\]{}"'”’׳״]|$)/u.exec(rest);
    if (mark && (i === 0 || /[\s([{\-–—"'“„]/u.test(text[i - 1]))) {
      out.push({
        type: mark[1] === "*" ? "bold" : "italic",
        inlines: parseInlinesOrg(mark[2], defs, stack),
      });
      i += mark[0].length;
      continue;
    }
    // Consume until the next possible markup opener.
    const next = rest.slice(1).search(/[\[*/]/u);
    if (next < 0) {
      pushText(rest);
      break;
    }
    pushText(rest.slice(0, next + 1));
    i += next + 1;
  }
  return out;
}

/**
 * Split an Org list body into items, with Org indentation kept as a level.
 *
 * The level is the depth of the indent among the indents seen so far, not the
 * indent divided by two: a list indented three spaces per level is three spaces
 * per level, and dividing by two made its third item level 3 with no level 2
 * anywhere above it.
 */
function parseOrgList(lines, defs) {
  const items = [];
  const indents = [];
  for (const line of lines) {
    const m = /^(\s*)([-+*]|\d+\.)\s+(.*)$/u.exec(line);
    if (!m) continue;
    const indent = m[1].replace(/\t/g, "  ").length;
    while (indents.length && indent <= indents[indents.length - 1]) indents.pop();
    if (!indents.length || indent > indents[indents.length - 1]) indents.push(indent);
    items.push({
      level: indents.length - 1,
      ordered: /^\d+\.$/u.test(m[2]),
      inlines: parseInlinesOrg(m[3], defs),
    });
  }
  return items;
}

function parseOrgBlocks(lines, defs, stack = []) {
  const blocks = [];
  let i = 0;
  const isBlockStart = (l) =>
    /^\*+\s+/u.test(l) || /^\s*\|/u.test(l) || /^(\s*)([-+*]|\d+\.)\s+/u.test(l) || /^#\+begin_/u.test(l);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^#\+TITLE:\s*/iu.test(line)) {
      blocks.push({
        kind: "title",
        inlines: parseInlinesOrg(line.replace(/^#\+TITLE:\s*/iu, ""), defs, stack),
      });
      i++;
      continue;
    }
    if (/^#\+(?:begin_|end_)/iu.test(line)) {
      // A quote or other org block: the app has no writer-view route for this
      // from our key set. Keep it as an unsupported block; the driver records
      // it as cannot-ui rather than silently dropping it.
      const begin = /^#\+begin_(\S+)/iu.exec(line);
      const linesOut = [line];
      i++;
      while (i < lines.length && !/^#\+end_/iu.test(lines[i])) linesOut.push(lines[i++]);
      if (i < lines.length) linesOut.push(lines[i++]);
      blocks.push({ kind: "unsupported", label: begin?.[1] ?? "block", text: linesOut.join("\n") });
      continue;
    }
    const h = /^(\*+)\s+(.*)$/u.exec(line);
    if (h) {
      blocks.push({ kind: "heading", level: h[1].length, inlines: parseInlinesOrg(h[2], defs, stack) });
      i++;
      continue;
    }
    if (/^\s*\|/u.test(line)) {
      const rows = [];
      while (i < lines.length && /^\s*\|/u.test(lines[i])) {
        const row = lines[i].trim();
        if (!/^\|[\s+:|-]+\|$/u.test(row)) {
          const cells = row.replace(/^\||\|$/gu, "").split("|").map((c) => c.trim());
          rows.push(cells.map((c) => parseInlinesOrg(c, defs, stack)));
        }
        i++;
      }
      blocks.push({ kind: "table", rows });
      continue;
    }
    if (/^(\s*)([-+*]|\d+\.)\s+/u.test(line)) {
      const linesList = [];
      while (i < lines.length && /^\s*(?:[-+*]|\d+\.)\s+/u.test(lines[i])) linesList.push(lines[i++]);
      const items = parseOrgList(linesList, defs);
      blocks.push({ kind: "list", items });
      continue;
    }
    // Paragraph until blank or another block.
    const para = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) para.push(lines[i++].trim());
    const joined = para.join(" ");
    const inlines = parseInlinesOrg(joined, defs, stack);
    if (inlines.some((t) => t.type === "text" && normText(t.text))) {
      blocks.push({ kind: "paragraph", inlines });
    } else {
      blocks.push({ kind: "paragraph", inlines });
    }
  }
  return blocks;
}

/** Extract footnote definitions from the source, including continuations. */
function extractDefs(lines) {
  const defs = new Map();
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\[fn:([A-Za-z0-9_-]+)\]\s*(.*)$/u.exec(lines[i]);
    if (!m) {
      out.push(lines[i]);
      continue;
    }
    const id = m[1];
    const body = [m[2]];
    i++;
    while (i < lines.length && !/^\[fn:[A-Za-z0-9_-]+\]\s*/u.test(lines[i])) {
      // A heading or a top-level non-indented line ends the definition unless
      // it follows a blank line inside a multi-block note (the "+ list" shape).
      const l = lines[i];
      if (/^\*+\s+/u.test(l)) break;
      body.push(l);
      i++;
    }
    i--;
    // Trim trailing blank lines.
    while (body.length && !body[body.length - 1].trim()) body.pop();
    defs.set(id, body);
  }
  return { defs, body: out };
}

function parseOrg(src, plan) {
  let lines = src.replace(/\r\n?/gu, "\n").split("\n");
  if (plan.lines) {
    const [a, b] = plan.lines;
    lines = lines.slice(Math.max(0, a - 1), b);
  }
  if (plan.section) {
    const want = normText(plan.section);
    const start = lines.findIndex((l) => {
      const m = /^\*+\s+(.*)$/u.exec(l);
      return m && normText(m[1]) === want;
    });
    if (start < 0) throw new Error(`section not found: ${plan.section}`);
    const level = /^(\*+)/u.exec(lines[start])[1].length;
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      const m = /^(\*+)\s+/u.exec(lines[i]);
      if (m && m[1].length <= level) {
        end = i;
        break;
      }
    }
    lines = lines.slice(start, end);
  }
  const { defs, body } = extractDefs(lines);
  return { defs, blocks: parseOrgBlocks(body, defs) };
}

/** Flatten inline tokens to plain text (notes included in brackets). */
function inlineText(inlines) {
  let s = "";
  for (const t of inlines ?? []) {
    if (t.type === "text") s += t.text;
    else if (t.type === "bold" || t.type === "italic") s += inlineText(t.inlines);
    else if (t.type === "note") s += ` [note: ${blocksText(t.blocks)}] `;
  }
  return s;
}

function blocksText(blocks) {
  return (blocks ?? [])
    .map((b) => {
      if (b.kind === "heading") return `H${b.level} ${inlineText(b.inlines)}`;
      if (b.kind === "paragraph") return inlineText(b.inlines);
      if (b.kind === "title") return `TITLE ${inlineText(b.inlines)}`;
      if (b.kind === "list") return b.items.map((it) => `item ${inlineText(it.inlines)}`).join(" ");
      if (b.kind === "table") return b.rows.flat().map((c) => inlineText(c)).join(" ");
      return "";
    })
    .join(" ");
}

/** Plain words of a block list, the way the notes box draws them. */
function plainInlines(inlines) {
  let s = "";
  for (const t of inlines ?? []) {
    if (t.type === "text") s += t.text;
    else if (t.type === "bold" || t.type === "italic") s += plainInlines(t.inlines);
    else if (t.type === "note") s += " " + plainBlocks(t.blocks) + " ";
  }
  return s;
}
/** Plain words of a block list without what a nested note's own box shows. */
function plainBlocksOwn(blocks) {
  return (blocks ?? [])
    .map((b) => {
      if (b.kind === "paragraph" || b.kind === "heading" || b.kind === "title") return plainInlinesOwn(b.inlines);
      if (b.kind === "list") return (b.items ?? []).map((it) => plainInlinesOwn(it.inlines)).join(" ");
      if (b.kind === "table") return (b.rows ?? []).flat().map((c) => plainInlinesOwn(c)).join(" ");
      return "";
    })
    .filter(Boolean)
    .join(" ");
}
function plainInlinesOwn(inlines) {
  let s = "";
  for (const t of inlines ?? []) {
    if (t.type === "text") s += t.text;
    else if (t.type === "bold" || t.type === "italic") s += plainInlinesOwn(t.inlines);
  }
  return s;
}
function plainBlocks(blocks) {
  return (blocks ?? [])
    .map((b) => {
      if (b.kind === "paragraph" || b.kind === "heading" || b.kind === "title") return plainInlines(b.inlines);
      if (b.kind === "list") return (b.items ?? []).map((it) => plainInlines(it.inlines)).join(" ");
      if (b.kind === "table") return (b.rows ?? []).flat().map((c) => plainInlines(c)).join(" ");
      return "";
    })
    .filter(Boolean)
    .join(" ");
}

// --------------------------------------------------------------------------
// Parsing the document the app wrote (Ksav source) back into the model
// --------------------------------------------------------------------------

/**
 * A small scanner for Ksav's command calls: `#name(args)[body]`,
 * `#name[body]`, `#name(args)`. It only needs to be right about brackets,
 * quotes and escapes, which is all the document carries.
 */
function scanCall(src, at, bare = false) {
  if (!bare && src[at] !== "#") return null;
  let i = at + (bare ? 0 : 1);
  const nm = /^[A-Za-zא-ת_][\wא-ת]*/u.exec(src.slice(i));
  if (!nm) return null;
  const name = nm[0];
  i += name.length;
  // A string literal is written only inside the argument list `(…)`. In the
  // body `[…]` the words are prose, where a lone ציטוט `"` is an ordinary
  // character — `רש"י גמ’` and `שט"מ` are exactly that. Quoting there swallowed
  // the closing bracket and left a perfectly good heading unparsed.
  const readBalanced = (open, close) => {
    if (src[i] !== open) return null;
    const start = i + 1;
    const quoted = open === "(";
    let depth = 0;
    let quote = null;
    for (let j = i; j < src.length; j++) {
      const ch = src[j];
      if (quote) {
        if (ch === "\\") {
          j++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (quoted && ch === '"') {
        quote = ch;
        continue;
      }
      if (ch === "\\") {
        j++;
        continue;
      }
      if (ch === open) depth++;
      else if (ch === close) {
        depth--;
        if (depth === 0) {
          i = j + 1;
          return src.slice(start, j);
        }
      }
    }
    return null;
  };
  const args = readBalanced("(", ")");
  const body = readBalanced("[", "]");
  if (args === null && body === null) return null;
  return { name, args, body, from: at, to: i };
}

const HE_HEAD = /^(?:כותרת|h)([1-9])$/u;
const KNOWN_HEAD_ALIASES = new Set(["hlevel"]);
const LIST_BULLETS = new Set(["רשימה", "bullets"]);
const LIST_NUMBERED = new Set(["ממוספרת", "numbered"]);

function headingLevelOf(call) {
  const m = HE_HEAD.exec(call.name);
  if (m) return Number(m[1]);
  if (call.name === "כותרת" || call.name === "hlevel") {
    const m2 = /(?:רמה|level)\s*:\s*([1-9])/u.exec(call.args ?? "");
    if (m2) return Number(m2[1]);
  }
  return null;
}

/** Parse inline commands in a body of prose. */
function parseInlinesKsav(src) {
  const out = [];
  let i = 0;
  let text = "";
  const flush = () => {
    if (text) {
      out.push({ type: "text", text });
      text = "";
    }
  };
  while (i < src.length) {
    if (src[i] === "#") {
      const c = scanCall(src, i);
      if (c) {
        const lvl = headingLevelOf(c);
        if (c.name === "הדגשה" || c.name === "bold") {
          flush();
          out.push({ type: "bold", inlines: parseInlinesKsav(c.body ?? "") });
          i = c.to;
          continue;
        }
        if (c.name === "נטוי" || c.name === "italic") {
          flush();
          out.push({ type: "italic", inlines: parseInlinesKsav(c.body ?? "") });
          i = c.to;
          continue;
        }
        if (c.name === "הערה" || c.name === "הערה_ב" || c.name === "fnote" || /^הערה_[א-ז]$/u.test(c.name)) {
          flush();
          out.push({
            type: "note",
            blocks: parseKsavBlocks(c.body ?? ""),
          });
          i = c.to;
          continue;
        }
      }
    }
    text += src[i++];
  }
  flush();
  return out;
}

/**
 * Split a run of prose into paragraphs at blank lines that are really bare.
 *
 * A blank line inside an inline command's body — a note with two paragraphs, a
 * list between them — is part of that command's prose, not a break in the
 * document around it. Walking the calls (rather than splitting the text) keeps
 * the command in one piece so the inline parser can read it whole.
 */
function splitTopLevelParas(src) {
  const out = [];
  let start = 0;
  let i = 0;
  const flush = (end) => {
    const piece = src.slice(start, end).trim();
    if (piece) out.push(piece);
  };
  while (i < src.length) {
    if (src[i] === "#") {
      const c = scanCall(src, i);
      if (c) {
        i = c.to;
        continue;
      }
    }
    if (src[i] === "\n") {
      let j = i + 1;
      while (j < src.length && (src[j] === " " || src[j] === "\t")) j++;
      if (src[j] === "\n") {
        flush(i);
        let k = j;
        while (k < src.length && /\s/u.test(src[k])) k++;
        start = k;
        i = k;
        continue;
      }
    }
    i++;
  }
  flush(src.length);
  return out;
}

/**
 * The items of a list, including the items of a list written inside an item's
 * body: those sit one level deeper and come right after their parent.
 */
function parseListEntries(body, ordered, level, out = []) {
  let j = 0;
  while (j < body.length) {
    // A list item inside its list is written bare (`פריט[…]`), with no `#` —
    // it is a call in an argument list, not a document command.
    const ic = body[j] === "#" ? scanCall(body, j) : scanCall(body, j, true);
    if (ic && (ic.name === "פריט" || ic.name === "item") && ic.body !== null) {
      const inner = parseKsavBlocks(ic.body ?? "");
      const inlines = [];
      const nested = [];
      for (const b of inner) {
        if (b.kind === "paragraph") inlines.push(...b.inlines);
        else if (b.kind === "list") nested.push(b);
      }
      out.push({ level, ordered, inlines });
      for (const nl of nested) {
        for (const it of nl.items ?? []) {
          out.push({ level: level + 1 + it.level, ordered: it.ordered, inlines: it.inlines });
        }
      }
      j = ic.to;
      continue;
    }
    j++;
  }
  return out;
}

/** Split source on top-level commands that are block constructs. */
function parseKsavBlocks(src) {
  const blocks = [];
  // Paragraph text between block commands.
  let textBuf = "";
  const pushText = () => {
    const paras = splitTopLevelParas(textBuf);
    for (const p of paras) {
      const inlines = parseInlinesKsav(p.replace(/\n/u, " "));
      if (inlines.length) blocks.push({ kind: "paragraph", inlines });
    }
    textBuf = "";
  };
  let i = 0;
  while (i < src.length) {
    if (src[i] === "#") {
      const c = scanCall(src, i);
      if (c) {
        const title = c.name === "שער" || c.name === "title";
        const lvl = headingLevelOf(c);
        if (title) {
          pushText();
          blocks.push({ kind: "title", inlines: parseInlinesKsav(c.body ?? "") });
          i = c.to;
          continue;
        }
        if (lvl !== null) {
          pushText();
          blocks.push({ kind: "heading", level: lvl, inlines: parseInlinesKsav(c.body ?? "") });
          i = c.to;
          continue;
        }
        if (LIST_BULLETS.has(c.name) || LIST_NUMBERED.has(c.name)) {
          pushText();
          const ordered = LIST_NUMBERED.has(c.name);
          // A list's items live in its argument list `#רשימה(פריט[…]…)`.
          const body = c.args ?? c.body ?? "";
          blocks.push({ kind: "list", ordered, items: parseListEntries(body, ordered, 0) });
          i = c.to;
          continue;
        }
        if (c.name === "טבלה" || c.name === "mktable") {
          pushText();
          const body = c.args ?? c.body ?? "";
          const cells = [];
          let j = 0;
          while (j < body.length) {
            // Cells too are written bare inside the table call.
            const tc = body[j] === "#" ? scanCall(body, j) : scanCall(body, j, true);
            if (tc && (tc.name === "תא" || tc.name === "כותרת_תא" || tc.name === "cell") && tc.body !== null) {
              cells.push({ header: tc.name === "כותרת_תא" || tc.name === "cell", inlines: parseInlinesKsav(tc.body ?? "") });
              j = tc.to;
              continue;
            }
            j++;
          }
          // The column count is written either as a number or as a track
          // list — `עמודות: (1fr, 1fr, …)`, which is what the table command
          // writes — and the track list is one entry per column.
          const tracks = /(?:עמודות|columns)\s*:\s*\(([^)]*)\)/u.exec(body)?.[1];
          const cols = tracks
            ? tracks.split(",").filter((t) => t.trim()).length
            : Number(/עמודות\s*:\s*(\d+)/u.exec(body)?.[1] ?? /columns\s*:\s*(\d+)/u.exec(body)?.[1] ?? 0);
          blocks.push({ kind: "table", cells, cols });
          i = c.to;
          continue;
        }
        // Other block commands: a rule or a page break, not prose.
        if (["קו_מפריד", "hrule", "מעבר_עמוד", "מעבר_פסקה"].includes(c.name)) {
          pushText();
          blocks.push({ kind: "other", name: c.name });
          i = c.to;
          continue;
        }
        // Anything else is inline prose, and what is written inside it — a
        // list in a note body — belongs to that command, not to the document
        // around it. Copy the whole call into the text so the block scanner
        // does not walk into it and take its commands for top-level blocks.
        textBuf += src.slice(i, c.to);
        i = c.to;
        continue;
      }
    }
    textBuf += src[i++];
  }
  pushText();
  return blocks;
}

/** A comparable signature for one document model. */
function signature(blocks) {
  const sig = [];
  const inlineSig = (inlines) => {
    let s = "";
    for (const t of inlines ?? []) {
      if (t.type === "text") s += t.text;
      else if (t.type === "bold") s += `*${inlineSig(t.inlines)}*`;
      else if (t.type === "italic") s += `/${inlineSig(t.inlines)}/`;
      else if (t.type === "note") s += `{NOTE:${signature(t.blocks).join("|")}}`;
    }
    return normText(s);
  };
  for (const b of blocks ?? []) {
    if (b.kind === "title") sig.push(`TITLE:${inlineSig(b.inlines)}`);
    else if (b.kind === "heading") sig.push(`H${b.level}:${inlineSig(b.inlines)}`);
    else if (b.kind === "paragraph") {
      const t = inlineSig(b.inlines);
      if (t) sig.push(`P:${t}`);
    } else if (b.kind === "list") {
      for (const it of b.items ?? []) sig.push(`L${it.ordered ? "1" : "0"}:${it.level}:${inlineSig(it.inlines)}`);
    } else if (b.kind === "table") {
      if (b.rows) {
        for (const r of b.rows) sig.push(`R:${r.map((c) => inlineSig(c)).join("\t")}`);
      } else {
        sig.push(`T:${b.cols}:${(b.cells ?? []).map((c) => inlineSig(c.inlines)).join("\t")}`);
      }
    } else if (b.kind === "unsupported") sig.push(`UNSUPPORTED:${b.label}`);
  }
  return sig;
}

// --------------------------------------------------------------------------
// The browser, the page, and the measuring instruments
// --------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PANES = () =>
  [...document.querySelectorAll("[data-pane]")].map((p, idx) => {
    const cm = p.querySelector(".cm-content");
    const v = cm?.cmView?.rootView?.view;
    const scroller = p.querySelector(".cm-scroller");
    const r = p.getBoundingClientRect();
    return {
      idx,
      pane: p.dataset.pane ?? "",
      scope: p.querySelector('[data-ml="scope"]')?.innerText ?? "",
      notes: !!p.querySelector(".notes-box-head"),
      doc: v ? v.state.doc.toString() : "",
      text: cm ? (cm.innerText ?? cm.textContent ?? "") : "",
      sel: v ? { from: v.state.selection.main.from, to: v.state.selection.main.to, head: v.state.selection.main.head } : null,
      rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
      active: p.contains(document.activeElement),
      overflowX: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
      lines: [...p.querySelectorAll(".cm-line")].map((l) => {
        const lr = l.getBoundingClientRect();
        return {
          text: l.textContent.slice(0, 40),
          top: Math.round(lr.top),
          bottom: Math.round(lr.bottom),
          left: Math.round(lr.left),
          right: Math.round(lr.right),
        };
      }),
    };
  });

async function snapshot(page) {
  return page.evaluate(PANES);
}

function bodyOf(panes) {
  return panes.find((p) => p.scope === "גוף") ?? panes.find((p) => !p.scope.startsWith("הערות")) ?? panes[0];
}

/** How many matches a regex has in a document — for "a new one landed". */
function countMatches(text, re) {
  return (text.match(new RegExp(re.source, "gu")) ?? []).length;
}
function notesOf(panes) {
  return panes.filter((p) => p.scope.startsWith("הערות"));
}

/** Wait until the panes stop changing for `quiet` ms. Returns elapsed ms. */
async function settle(page, { quiet = 160, max = 8000 } = {}) {
  const t0 = Date.now();
  let last = "";
  let quietSince = Date.now();
  while (Date.now() - t0 < max) {
    const panes = await snapshot(page);
    const sig = JSON.stringify(
      panes.map((p) => [p.doc.length, p.text.slice(0, 4000), p.sel?.head ?? -1, p.lines.length, p.overflowX]),
    );
    if (sig !== last) {
      last = sig;
      quietSince = Date.now();
    } else if (Date.now() - quietSince >= quiet) {
      return Date.now() - t0;
    }
    await sleep(50);
  }
  return Date.now() - t0;
}

async function waitUntil(page, pred, timeout = 5000, every = 50) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const panes = await snapshot(page);
    if (pred(panes)) return { ok: true, ms: Date.now() - t0, panes };
    await sleep(every);
  }
  return { ok: false, ms: Date.now() - t0, panes: await snapshot(page) };
}

function panelsFor(hasNotes, hasNested) {
  const body = {
    kind: "leaf",
    id: "body",
    view: { scope: { part: "body" }, mode: "writer" },
    link: { leader: null, mode: "unlinked" },
    scrollTop: 0,
  };
  if (!hasNotes) return body;
  const notes1 = {
    kind: "leaf",
    id: "notes1",
    view: { scope: { part: "notes", series: ["הערה"], depth: 1 }, mode: "writer" },
    link: { leader: "body", mode: "scroll" },
    scrollTop: 0,
  };
  if (!hasNested) {
    return { kind: "split", id: "root", dir: "row", frac: 0.7, a: body, b: notes1 };
  }
  const notes2 = {
    kind: "leaf",
    id: "notes2",
    view: { scope: { part: "notes", depth: 2 }, mode: "writer" },
    link: { leader: "notes1", mode: "scroll" },
    scrollTop: 0,
  };
  return {
    kind: "split",
    id: "root",
    dir: "row",
    frac: 0.7,
    a: body,
    b: { kind: "split", id: "right", dir: "col", frac: 0.5, a: notes1, b: notes2 },
  };
}

const RECORDER = () => {
  window.__rt = { keys: [], inputs: [], samples: [], recording: false };
  document.addEventListener(
    "keydown",
    (e) => {
      if (!window.__rt.recording) return;
      window.__rt.keys.push({
        t: performance.now(),
        key: e.key,
        ctrl: e.ctrlKey,
        shift: e.shiftKey,
        alt: e.altKey,
        meta: e.metaKey,
      });
    },
    true,
  );
  // What actually entered the document, and when. Playwright types a Hebrew
  // letter through the browser's text insertion rather than a key press on a
  // US layout, so the keydown table has the spaces and not the letters; the
  // beforeinput event is the one both arrive through.
  document.addEventListener(
    "beforeinput",
    (e) => {
      if (!window.__rt.recording || typeof e.data !== "string" || !e.data) return;
      window.__rt.inputs.push({ t: performance.now(), data: e.data });
    },
    true,
  );
  const visible = () => {
    const p = document.querySelector("[data-pane] .cm-content");
    return p ? (p.innerText ?? p.textContent ?? "") : "";
  };
  const notesText = () =>
    [...document.querySelectorAll('[data-pane]')]
      .filter((p) => p.querySelector(".notes-box-head"))
      .map((p) => p.querySelector(".cm-content")?.innerText ?? "")
      .join("\n");
  const sample = () => {
    if (!window.__rt.recording) return;
    const p = document.querySelector("[data-pane] .cm-content");
    const v = p?.cmView?.rootView?.view;
    window.__rt.samples.push({
      t: performance.now(),
      body: visible(),
      notes: notesText(),
      doc: v ? v.state.doc.toString() : "",
      head: v ? v.state.selection.main.head : null,
      scroll: p?.closest("[data-pane]")?.querySelector(".cm-scroller")?.scrollTop ?? 0,
    });
    requestAnimationFrame(sample);
  };
  window.__rt.start = () => {
    window.__rt.keys = [];
    window.__rt.inputs = [];
    window.__rt.samples = [];
    window.__rt.recording = true;
    requestAnimationFrame(sample);
  };
  window.__rt.stop = () => {
    window.__rt.recording = false;
    const p = document.querySelector("[data-pane] .cm-content");
    const v = p?.cmView?.rootView?.view;
    return {
      keys: window.__rt.keys,
      inputs: window.__rt.inputs,
      samples: window.__rt.samples,
      finalDoc: v ? v.state.doc.toString() : "",
      head: v ? v.state.selection.main.head : null,
    };
  };
  const mo = new MutationObserver(() => {
    if (!window.__rt.recording) return;
    const p = document.querySelector("[data-pane] .cm-content");
    const v = p?.cmView?.rootView?.view;
    window.__rt.samples.push({
      t: performance.now(),
      body: visible(),
      notes: notesText(),
      doc: v ? v.state.doc.toString() : "",
      head: v ? v.state.selection.main.head : null,
      scroll: p?.closest("[data-pane]")?.querySelector(".cm-scroller")?.scrollTop ?? 0,
    });
  });
  mo.observe(document.body, { childList: true, subtree: true, characterData: true });
};

async function newPage(browser, panesTree) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    serviceWorkers: "block",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  await context.addInitScript(() => localStorage.setItem("ksav.onboarded", "1"));
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("pageerror", (e) => consoleErrors.push(String(e.message ?? e).split("\n")[0]));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text().slice(0, 300));
  });
  page.on("dialog", (d) => void d.accept().catch(() => {}));
  await page.goto(ORIGIN, { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  await page.locator("[data-pane] .cm-content").first().click().catch(() => {});
  let blank = false;
  for (let attempt = 0; attempt < 4 && !blank; attempt++) {
    await page.keyboard.press("Control+Alt+n");
    for (let i = 0; i < 80; i++) {
      const d = await page.evaluate(
        () => document.querySelector("[data-pane] .cm-content")?.cmView?.rootView?.view?.state.doc.toString() ?? null,
      );
      if (d === "") {
        blank = true;
        break;
      }
      await page.waitForTimeout(100);
    }
    if (!blank) await page.waitForTimeout(400);
  }
  if (!blank) consoleErrors.push("could not create a blank document from the Docs menu / Ctrl+Alt+N");
  await page.evaluate((tree) => {
    const s = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
    delete s.tabs;
    if (tree) s.panes = tree;
    else delete s.panes;
    localStorage.setItem("ksav.settings", JSON.stringify(s));
  }, panesTree);
  await page.reload({ waitUntil: "load" });
  await page.waitForTimeout(1800);
  await page.evaluate(RECORDER);
  const bodyIdx = await page.evaluate(() => {
    const ps = [...document.querySelectorAll("[data-pane]")];
    return ps.findIndex((p) => (p.querySelector('[data-ml="scope"]')?.innerText ?? "") === "גוף");
  });
  if (bodyIdx >= 0) await page.locator("[data-pane]").nth(bodyIdx).locator(".cm-content").click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(150);
  return { context, page, consoleErrors };
}

// --------------------------------------------------------------------------
// Driving the writer view
// --------------------------------------------------------------------------

const isRtl = (text) => {
  const he = (text.match(/[\u0590-\u05FF]/gu) ?? []).length;
  const en = (text.match(/[A-Za-z]/gu) ?? []).length;
  return he >= en;
};

/**
 * The key press that typed each character of the visible insertion.
 *
 * Typing over a selection replaces words that were already there: the visible
 * diff holds only the suffix that is new, so its first character was typed by
 * the key at `keys.length - insertedChars.length`, not by the first key.
 * Reading them off from the start counted every restored word as lag on the
 * new one.
 */
export function keysForInserted(keys, insertedChars) {
  const n = Math.min(keys.length, insertedChars.length);
  const offset = Math.max(0, keys.length - insertedChars.length);
  const out = [];
  for (let k = 1; k <= n; k++) out.push(keys[offset + k - 1] ?? keys[k - 1]);
  return out;
}

/**
 * A line that moved on screen although the document did not change.
 *
 * Lines are compared by index: two blank lines in the same document have the
 * same text and the same left edge, so matching by text found the first blank
 * line for both and reported a jump whenever a second one changed height.
 */
export function layoutShift(before, after) {
  if (before.length !== after.length) return null;
  let worst = null;
  for (let i = 0; i < before.length; i++) {
    const l = before[i];
    const a = after[i];
    if (l.text !== a.text || l.left !== a.left) continue;
    const d = Math.abs(a.top - l.top);
    if (d > 6 && (!worst || d > worst.d)) worst = { index: i, d };
  }
  return worst;
}

class Writer {
  constructor(page, { rtl, mode, docName }) {
    this.page = page;
    this.rtl = rtl;
    this.mode = mode;
    this.docName = docName;
    this.fwd = rtl ? "ArrowLeft" : "ArrowRight";
    this.events = [];
    this.metrics = { worstKey: 0, worstSettle: 0, worstGeometry: 0, keyLatencies: [], settles: [] };
    this.expectedNotes = [];
    this.noteDepth = 0;
    this.consoleErrors = [];
    this.stepName = "start";
    this.after = [];
  }

  event(kind, detail = "") {
    this.events.push({ kind, step: this.stepName, detail: String(detail).slice(0, 300) });
  }

  async step(name, fn) {
    this.stepName = name;
    const before = await snapshot(this.page);
    const t0 = Date.now();
    const result = await fn(before);
    const elapsed = Date.now() - t0;
    const settleMs = await settle(this.page);
    const after = await snapshot(this.page);
    this.metrics.worstSettle = Math.max(this.metrics.worstSettle, settleMs);
    this.metrics.settles.push({ step: name, ms: settleMs, action: elapsed });
    this.audit(name, before, after);
    this.after = after;
    return { before, after, settleMs, result };
  }

  audit(name, before, after) {
    const b = bodyOf(after);
    const allNotes = notesOf(after);
    const markup = /#(?:הערה|כותרת\d*|רשימה|ממוספרת|טבלה|הדגשה|נטוי|שער|הערה_ב|מעבר_פעולה|קו_מפריד)\s*[\[(]/u;
    for (const p of after) {
      if (markup.test(p.text)) this.event("raw-markup", `${name}: ${markup.exec(p.text)?.[0]} in ${p.scope} visible text`);
    }
    for (const p of after) {
      if (p.overflowX > 2) this.event("clip", `${name}: ${p.scope} overflows by ${p.overflowX}px`);
    }
    const bBefore = bodyOf(before);
    if (bBefore && b && bBefore.doc === b.doc) {
      const jump = layoutShift(bBefore.lines, b.lines);
      if (jump) {
        this.metrics.worstGeometry = Math.max(this.metrics.worstGeometry, jump.d);
        this.event("layout-jump", `${name}: line ${jump.index} moved ${jump.d}px with no edit`);
      }
    }
  }

  async focusBody() {
    const page = this.page;
    const idx = await page.evaluate(() => {
      const ps = [...document.querySelectorAll("[data-pane]")];
      return ps.findIndex((p) => (p.querySelector('[data-ml="scope"]')?.innerText ?? "") === "גוף");
    });
    if (idx < 0) return false;
    await page.locator("[data-pane]").nth(idx).locator(".cm-content").click({ timeout: 5000 }).catch(() => {});
    await sleep(60);
    return true;
  }

  async toEnd() {
    await this.page.keyboard.press("Control+End");
    await sleep(20);
  }

  async stopRecording() {
    return this.page.evaluate(() => window.__rt.stop());
  }

  async typeText(text, { what = "text" } = {}) {
    if (!text) return;
    const snap0 = await snapshot(this.page);
    const beforeCombined = `${bodyOf(snap0)?.text ?? ""}\u0000${notesOf(snap0).map((p) => p.text).join("\n")}`;
    await this.page.evaluate(() => window.__rt.start());
    const delay = this.mode === "calm" ? 25 : 0;
    await this.page.keyboard.type(text, { delay });
    const rec = await this.stopRecording();
    const keys = rec.keys.filter((k) => k.key.length === 1 && !k.ctrl && !k.meta && !k.alt);
    // A letter typed through text insertion has no keydown on a US layout, but
    // it has a beforeinput: that is the time the character reached the editor.
    const inputs = (rec.inputs ?? []).flatMap((e) => [...e.data].map(() => ({ t: e.t })));
    const typed = inputs.length >= (rec.inputs?.length ?? 0) && inputs.length > 0 ? inputs : keys;
    const samples = [...rec.samples].sort((a, b) => a.t - b.t);
    const last = samples[samples.length - 1] ?? { body: beforeCombined.split("\u0000")[0], notes: "" };
    const afterCombined = `${last.body}\u0000${last.notes}`;
    let lcp = 0;
    while (lcp < beforeCombined.length && lcp < afterCombined.length && beforeCombined[lcp] === afterCombined[lcp]) lcp++;
    let lcs = 0;
    while (
      lcs < beforeCombined.length - lcp &&
      lcs < afterCombined.length - lcp &&
      beforeCombined[beforeCombined.length - 1 - lcs] === afterCombined[afterCombined.length - 1 - lcs]
    )
      lcs++;
    const inserted = afterCombined.slice(lcp, afterCombined.length - lcs);
    const normInserted = normText(inserted.replace(/\u0000/gu, " "));
    // The source document is the authority on whether the words went in: a
    // narrowed notes box can lag a drawing frame behind the text it mirrors,
    // and the visible-text diff then says nothing appeared while the source
    // already holds every letter. The visible-text samples are still used for
    // the latency below when they have the character.
    const finalDocNorm = normText(rec.finalDoc ?? "");
    const landedInDoc = finalDocNorm.includes(normText(text));
    if (normInserted.length === 0 && !landedInDoc) {
      this.event("lost-edit", `${what}: typed ${text.length} chars, nothing appeared`);
      return;
    }
    let worst = 0;
    const insertedChars = [...inserted];
    const typedChars = [...text];
    const active = snap0.find((p) => p.active) ?? bodyOf(snap0);
    if (typed.length === typedChars.length && active?.sel && active?.doc !== undefined) {
      // The document state after each character is known: the selection before
      // typing, with the characters typed so far put in its place. The first
      // sample holding that state is when the writer could see the character.
      const before = active.doc;
      const from = active.sel.from;
      const to = active.sel.to;
      for (let j = 0; j < typedChars.length; j++) {
        const expected = before.slice(0, from) + typedChars.slice(0, j + 1).join("") + before.slice(to);
        const hit = samples.find((s) => s.t >= typed[j].t && s.doc === expected);
        if (hit) {
          const dt = hit.t - typed[j].t;
          if (dt > worst) worst = dt;
        }
      }
    } else {
      const keyAt = keysForInserted(typed, insertedChars);
      for (let k = 1; k <= keyAt.length; k++) {
        const prefix = insertedChars.slice(0, k).join("");
        if (!prefix) continue;
        const hit = samples.find(
          (s) => s.t >= keyAt[k - 1].t && `${s.body}\u0000${s.notes}\u0000${s.doc ?? ""}`.includes(prefix),
        );
        if (hit) {
          const dt = hit.t - keyAt[k - 1].t;
          if (dt > worst) worst = dt;
        }
      }
    }
    if (worst > 0) {
      this.metrics.worstKey = Math.max(this.metrics.worstKey, worst);
      this.metrics.keyLatencies.push({ step: this.stepName, what, ms: Math.round(worst) });
    }
    const finalShown = `${rec.finalDoc ?? ""}\n${last.notes ?? ""}`;
    if (!normText(finalShown).includes(normText(text))) {
      this.event("text-mismatch", `${what}: typed ${JSON.stringify(normText(text))} not in ${JSON.stringify(normText(finalShown).slice(-80))}`);
    }
    if (worst > 400) this.event("slow-key", `${what}: key→char ${Math.round(worst)}ms`);
  }

  /** Wait until a marker of this kind is *more* than before the key: the
   *  document may already have one of the same command (a second heading of the
   *  same level, a second note), and testing for "some match anywhere" returned
   *  at once, so the next words were typed into a document the engine's plan
   *  had not answered for. */
  async commandAdvance(key, re, what) {
    const doc0 = (await snapshot(this.page)).find((p) => p.scope === "גוף")?.doc ?? "";
    const before = countMatches(doc0, re);
    return this.command(key, (panes) => countMatches(bodyOf(panes).doc, re) > before, { what });
  }

  async command(key, pred, { what, wait = true, timeout = 4000 } = {}) {
    const page = this.page;
    const t0 = Date.now();
    await page.keyboard.press(key);
    if (this.mode === "fast" || !wait) return { ok: null, ms: 0, early: true };
    const r = await waitUntil(page, pred, timeout);
    const ms = Date.now() - t0;
    this.metrics.worstSettle = Math.max(this.metrics.worstSettle, ms);
    this.metrics.settles.push({ step: this.stepName, ms, action: 0, command: what });
    if (ms > 600) this.event("slow-command", `${what}: ${ms}ms to land`);
    if (!r.ok) this.event("cannot-ui", `${what}: ${key} did not land within ${timeout}ms`);
    if (r.ok) await settle(page, { quiet: 120, max: 2000 });
    return { ...r, ms };
  }

  async noteFinished(noteText) {
    const t = normText(noteText);
    if (!t) return;
    this.expectedNotes.push(t);
    // Spaces are not compared here: a note inside a note is drawn inline with
    // its body right against the word before it, and that is still the note
    // shown whole. Every letter and word must be there.
    const squash = (s) => normText(s.replace(/•/gu, "")).replace(/\s+/gu, "");
    const want = squash(t).slice(0, 60);
    const r = await waitUntil(
      this.page,
      (panes) => {
        // A note's list is drawn with its bullet: that is the rendered note,
        // not a different word in it, so the bullet is not part of the text a
        // writer reads there.
        const shown = notesOf(panes)
          .map((p) => squash(p.text))
          .join("\n");
        return shown.includes(want);
      },
      3500,
    );
    if (!r.ok) this.event("note-not-whole", `note not in notes box after 3.5s: ${t.slice(0, 50)}`);
  }

  async exitOpening() {
    await this.page.keyboard.press(this.fwd);
    await sleep(10);
  }

  /**
   * Leave a note box the way the writer's Esc does: back to the marker in the
   * box the note was written from. ArrowRight inside a notes box does not leave
   * it, and the next paragraph's words would land in the note. When focus did
   * not move (a document with no notes box), ArrowRight past the closing
   * bracket is the old way out.
   */
  async exitNote() {
    const inNotes = await this.page.evaluate(() => {
      const pane = document.activeElement?.closest?.("[data-pane]");
      const scope = pane?.querySelector('[data-ml="scope"]')?.innerText ?? "";
      return scope.startsWith("הערות");
    });
    if (inNotes) {
      await this.page.keyboard.press("Escape");
      await sleep(60);
    } else {
      await this.exitOpening();
    }
  }

  async writeInlines(inlines, what = "") {
    for (const tok of inlines ?? []) {
      if (tok.type === "text") {
        await this.typeText(tok.text, { what: what || "text" });
      } else if (tok.type === "bold" || tok.type === "italic") {
        const key = tok.type === "bold" ? "Control+b" : "Control+i";
        const re = tok.type === "bold" ? "#(?:הדגשה|bold)\\s*\\[" : "#(?:נטוי|italic)\\s*\\[";
        await this.commandAdvance(key, new RegExp(re, "u"), tok.type);
        await this.writeInlines(tok.inlines, what);
        await this.exitOpening();
      } else if (tok.type === "note") {
        await this.writeInlineNote(tok);
      }
    }
  }

  async writeInlineNote(tok) {
    const before = await snapshot(this.page);
    const hadNote = notesOf(before).some((p) => p.notes);
    // Inside a note the plain note key goes back to the marker; a note on a
    // note has its own key (`tieredNote`), which writes the tier the caret's
    // depth calls for.
    const nested = this.noteDepth > 0;
    if (nested) {
      await this.commandAdvance(
        "Control+Shift+n",
        /#(?:הערה_[בגדהוז]|tier[2-7]|הערה_בדרגה|tier)\s*[\[(]/u,
        "footnote",
      );
    } else {
      await this.commandAdvance("Control+Shift+f", /#(?:הערה|fnote)\s*\[/u, "footnote");
    }
    this.noteDepth += 1;
    const noteBlocks = tok.blocks ?? [];
    for (let bi = 0; bi < noteBlocks.length; bi++) {
      const block = noteBlocks[bi];
      if (block.kind === "paragraph") {
        await this.writeInlines(block.inlines, "note");
      } else if (block.kind === "list") {
        await this.commandAdvance("Control+Shift+8", /#(?:רשימה|bullets)\s*\(/u, "list-in-note");
        for (let ii = 0; ii < block.items.length; ii++) {
          if (ii > 0) await this.page.keyboard.press("Enter");
          await this.writeInlines(block.items[ii].inlines, "note-item");
        }
      } else if (block.kind === "unsupported") {
        this.event("cannot-ui", `unsupported block inside note: ${block.label}`);
      }
      if (block.kind === "list") {
        // A list is left by Enter on an empty item, as everywhere else: the
        // second Enter ends the list into a paragraph in the note. Done even
        // for the last block so a one-item list does not keep its spare
        // empty item.
        await this.page.keyboard.press("Enter");
        await sleep(30);
        await this.page.keyboard.press("Enter");
        await sleep(30);
      } else if (bi < noteBlocks.length - 1) {
        await this.page.keyboard.press("Control+Enter");
        await sleep(30);
      }
    }
    const noteText = plainBlocks(noteBlocks);
    await this.noteFinished(noteText);
    await this.exitNote();
    const after = await snapshot(this.page);
    this.noteDepth -= 1;
    if (!hadNote && !notesOf(after).some((p) => p.notes)) {
      this.event("note-box-missing", "no notes box appeared after the first footnote");
    }
  }

  async writeParagraph(inlines) {
    await this.writeInlines(inlines, "paragraph");
  }

  async writeHeading(block) {
    if (block.level <= 3) {
      const key = `Control+${block.level}`;
      const re = new RegExp(`#(?:כותרת${block.level}|h${block.level})\\s*\\[`, "u");
      await this.commandAdvance(key, re, `heading${block.level}`);
      await this.writeInlines(block.inlines, "heading");
      await this.exitOpening();
    } else {
      await this.writeInlines(block.inlines, "heading");
      const before = (await snapshot(this.page)).find((p) => p.scope === "גוף")?.doc ?? "";
      await this.page.selectOption("#heading-level", String(block.level)).catch(() => {});
      await this.page.waitForTimeout(400);
      const after = (await snapshot(this.page)).find((p) => p.scope === "גוף")?.doc ?? "";
      const re = new RegExp(`#(?:כותרת${block.level}|hlevel[^\\n]*${block.level})\\s*[\\[(]`, "u");
      if (after === before || !re.test(after)) {
        await this.page.fill("#heading-level-number", String(block.level)).catch(() => {});
        await this.page.locator("#heading-level-number").press("Enter").catch(() => {});
        await this.page.waitForTimeout(500);
        const again = (await snapshot(this.page)).find((p) => p.scope === "גוף")?.doc ?? "";
        if (!re.test(again)) this.event("cannot-ui", `heading level ${block.level} could not be made from the paragraph style control`);
      }
    }
  }

  async writeList(block) {
    let ordered = !!block.items?.[0]?.ordered;
    const commandFor = async (kind) => {
      const key = kind ? "Control+Shift+7" : "Control+Shift+8";
      const re = kind ? /#(?:ממוספרת|numbered)\s*\(/u : /#(?:רשימה|bullets)\s*\(/u;
      await this.commandAdvance(key, re, "list");
    };
    const leaveList = async () => {
      // Enter on an empty item ends the list and removes that item: the same
      // keys a writer uses, and what keeps a spare empty bullet from being
      // written into the document.
      await this.page.keyboard.press("Enter");
      await sleep(this.mode === "calm" ? 30 : 0);
      await this.page.keyboard.press("Enter");
      await sleep(this.mode === "calm" ? 30 : 0);
    };
    await commandFor(ordered);
    let currentLevel = 0;
    for (let i = 0; i < block.items.length; i++) {
      const it = block.items[i];
      if (i > 0) {
        await this.page.keyboard.press("Enter");
        await sleep(this.mode === "calm" ? 30 : 0);
      }
      const want = Math.max(0, it.level);
      while (currentLevel < want) {
        await this.page.keyboard.press("Tab");
        currentLevel++;
        await sleep(10);
      }
      while (currentLevel > want) {
        await this.page.keyboard.press("Shift+Tab");
        currentLevel--;
        await sleep(10);
      }
      if (i > 0 && !!it.ordered !== ordered && want === 0) {
        // A numbered run inside a bulleted one is a list of its own: the
        // command names its kind, so a writer ends one and starts the other.
        // The new item is empty: Enter on it ends the list where it stands.
        await this.page.keyboard.press("Enter");
        await sleep(this.mode === "calm" ? 30 : 0);
        ordered = !!it.ordered;
        await commandFor(ordered);
        currentLevel = 0;
      }
      await this.writeInlines(it.inlines, "list-item");
    }
    // A one-item list still has the template's spare empty item below it;
    // ending the list removes it. A longer list has used the spare already,
    // and ending from its last (possibly nested) item would leave a stray
    // paragraph inside that item.
    if (block.items.length === 1) await leaveList();
  }

  async writeTable(block) {
    await this.commandAdvance("Control+Shift+t", /#(?:טבלה|mktable)\s*\(/u, "table");
    const rows = block.rows ?? [];
    const cells = rows.flat();
    const maxCols = Math.max(0, ...rows.map((r) => r.length));
    // The table command makes two columns; the rest are added from the table
    // ribbon, which is the writer's own control for it. A dispatch keeps the
    // caret in the editor where the writer is typing.
    const ribbon = async (id) => {
      const before = bodyOf(await snapshot(this.page)).doc;
      let clicked = false;
      for (let tries = 0; tries < 50 && !clicked; tries++) {
        clicked = await this.page.evaluate((act) => {
          const all = [...document.querySelectorAll(`[data-action="${act}"]`)];
          const b = all.find((e) => e.getAttribute("aria-disabled") !== "true");
          if (!b) return false;
          b.click();
          return true;
        }, id);
        if (!clicked) await sleep(50);
      }
      if (!clicked) {
        this.event("cannot-ui", `${id}: no table control for it was ever offered live`);
        return false;
      }
      const changed = await waitUntil(this.page, (panes) => bodyOf(panes).doc !== before, 1500, 30);
      if (!changed.ok) {
        this.event("cannot-ui", `${id}: the table control did not change the table`);
        return false;
      }
      await settle(this.page, { quiet: 80, max: 1000 });
      return true;
    };
    for (let c = 2; c < maxCols; c++) {
      if (!(await ribbon("table.colAfter"))) break;
    }
    for (let i = 0; i < cells.length; i++) {
      if (i > 0) {
        await this.page.keyboard.press("Tab");
        await sleep(10);
      }
      await this.writeInlines(cells[i], "table-cell");
    }
    // The template carries three rows (a heading and two data rows); an extra
    // empty row at the end is removed from the cell it stands in.
    const extra = 3 - rows.length;
    for (let r = 0; r < extra; r++) {
      await this.page.keyboard.press("Tab");
      await sleep(20);
      if (!(await ribbon("table.rowDelete"))) break;
    }
  }

  async writeTitle(block) {
    await this.page.keyboard.press("Control+k");
    await sleep(180);
    await this.page.keyboard.type("שער", { delay: 10 });
    await sleep(250);
    const clicked = await this.page
      .locator(".pal-item")
      .filter({ hasText: "#שער" })
      .first()
      .click({ timeout: 3000 })
      .then(() => true, () => false);
    if (!clicked) this.event("cannot-ui", "title (#שער) not reachable from the command palette");
    const r = await waitUntil(this.page, (panes) => /#(?:שער|title)\s*\[/u.test(bodyOf(panes).doc), 2500);
    if (!r.ok) this.event("cannot-ui", "title (#שער): palette choice did not insert");
    await this.writeInlines(block.inlines, "title");
    await this.exitOpening();
  }

  async endBlock(isLast) {
    if (isLast) return;
    await this.toEnd();
    if (this.mode === "calm") await sleep(20);
    await this.page.keyboard.press("Enter");
    await this.page.keyboard.press("Enter");
    await sleep(this.mode === "calm" ? 20 : 0);
  }
}

// --------------------------------------------------------------------------
// Editing passes and final checks
// --------------------------------------------------------------------------

async function writeDocument(page, model, { rtl, mode, docName }) {
  const w = new Writer(page, { rtl, mode, docName });
  const blocks = model.blocks ?? [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const name = `${b.kind}${b.level ? `-${b.level}` : ""}#${i}`;
    await w.step(name, async () => {
      if (b.kind === "title") await w.writeTitle(b);
      else if (b.kind === "heading") await w.writeHeading(b);
      else if (b.kind === "paragraph") await w.writeParagraph(b.inlines);
      else if (b.kind === "list") await w.writeList(b);
      else if (b.kind === "table") await w.writeTable(b);
      else if (b.kind === "unsupported") w.event("cannot-ui", `unsupported block ${b.label}`);
    });
    await w.endBlock(i === blocks.length - 1);
  }
  return w;
}

async function clickLine(page, needle, paneScope = "גוף") {
  const find = () =>
    page.evaluate(
      ([needle, scope]) => {
        const p = [...document.querySelectorAll("[data-pane]")].find(
          (x) => (x.querySelector('[data-ml="scope"]')?.innerText ?? "") === scope,
        );
        if (!p) return null;
        const lines = [...p.querySelectorAll(".cm-line")];
        const i = lines.findIndex((l) => (l.textContent ?? "").includes(needle));
        if (i < 0) return null;
        const l = lines[i];
        const r = l.getBoundingClientRect();
        return { i, x: Math.min(r.right - 4, window.innerWidth - 8), y: r.top + r.height / 2, text: l.textContent };
      },
      [needle, paneScope],
    );
  const hit = await find();
  if (!hit) return null;
  await page.mouse.click(hit.x, hit.y);
  await sleep(100);
  return hit;
}

async function selectLine(page) {
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await sleep(30);
}

/** The prose a line shows before its first note marker: what the writer can
 *  search the visible line for. A `[note: …]` placeholder is not on screen; the
 *  body shows the note's number instead. */
function plainLead(inlines) {
  let s = "";
  for (const t of inlines ?? []) {
    if (t.type === "text") s += t.text;
    else if (t.type === "bold" || t.type === "italic") s += plainLead(t.inlines);
    else if (t.type === "note") break;
  }
  return normText(s);
}

async function editingPasses(w, model) {
  const page = w.page;
  const paras = (model.blocks ?? []).filter((b) => b.kind === "paragraph" && inlineText(b.inlines).trim());
  const middle = paras.length > 1 ? paras[Math.floor(paras.length / 2)] : paras[0];
  if (middle) {
    const oldText = plainLead(middle.inlines) || normText(inlineText(middle.inlines));
    const needle = oldText.slice(0, Math.min(18, oldText.length));
    await w.step("rewrite-paragraph", async () => {
      const hit = await clickLine(page, needle, "גוף");
      if (!hit) {
        w.event("cannot-ui", `rewrite-paragraph: could not find body line containing ${needle}`);
        return;
      }
      await selectLine(page);
      const replacement = oldText + " נוסף";
      await w.typeText(replacement, { what: "rewrite-paragraph" });
      const now = (await snapshot(page)).find((p) => p.scope === "גוף")?.doc ?? "";
      if (!normText(now).includes("נוסף")) w.event("lost-edit", "rewrite-paragraph: replacement did not appear");
    });
  }

  const firstNote = w.expectedNotes[0];
  if (firstNote) {
    const needle = firstNote.slice(0, Math.min(14, firstNote.length));
    await w.step("rewrite-note", async () => {
      const hit = await clickLine(page, needle, "הערות");
      if (!hit) {
        w.event("cannot-ui", `rewrite-note: could not find note line containing ${needle}`);
        return;
      }
      await selectLine(page);
      const repl = firstNote + " תוספת";
      await w.typeText(repl, { what: "rewrite-note" });
      const after = await snapshot(page);
      const notesShown = notesOf(after).map((p) => normText(p.text)).join("\n");
      if (!notesShown.includes("תוספת")) w.event("lost-edit", "rewrite-note: text did not change in the notes box");
    });
  }

  const targetPara = paras.find((b) => (plainLead(b.inlines) || normText(inlineText(b.inlines))).length > 5);
  if (targetPara) {
    const t = plainLead(targetPara.inlines) || normText(inlineText(targetPara.inlines));
    const needle = t.slice(0, Math.min(16, t.length));
    await w.step("insert-heading-above", async () => {
      const hit = await clickLine(page, needle, "גוף");
      if (!hit) {
        w.event("cannot-ui", `insert-heading-above: no line for ${needle}`);
        return;
      }
      await page.keyboard.press("Home");
      await page.keyboard.press("Enter");
      await page.keyboard.press("ArrowUp");
      await w.commandAdvance("Control+1", /#(?:כותרת1|h1)\s*\[/u, "heading-above");
      await w.typeText("כותרת חדשה", { what: "heading-above" });
      await w.exitOpening();
      const now = bodyOf(await snapshot(page)).doc;
      if (!normText(now).includes(normText("כותרת חדשה"))) w.event("lost-edit", "insert-heading-above: heading text missing");
    });
  }

  const movePara = paras.find((b) => (plainLead(b.inlines) || normText(inlineText(b.inlines))).length > 18) ?? paras[0];
  if (movePara) {
    const t = plainLead(movePara.inlines) || normText(inlineText(movePara.inlines));
    const needle = t.slice(0, Math.min(20, t.length));
    await w.step("cut-paste", async () => {
      const hit = await clickLine(page, needle, "גוף");
      if (!hit) {
        w.event("cannot-ui", `cut-paste: no source line for ${needle}`);
        return;
      }
      await selectLine(page);
      await page.keyboard.press("Control+x");
      await sleep(150);
      const cutDoc = bodyOf(await snapshot(page)).doc;
      if (normText(cutDoc).includes(needle)) w.event("lost-edit", "cut-paste: cut left the passage in place");
      await page.keyboard.press("Control+End");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Control+v");
      await sleep(300);
      const afterDoc = bodyOf(await snapshot(page)).doc;
      if (!normText(afterDoc).includes(needle)) w.event("lost-edit", "cut-paste: pasted passage not visible");
    });
  }

  await w.step("undo-all-redo", async () => {
    const docOnly = () =>
      page.evaluate(() => {
        const p = [...document.querySelectorAll("[data-pane]")].find(
          (x) => (x.querySelector('[data-ml="scope"]')?.innerText ?? "") === "גוף",
        );
        return p?.querySelector(".cm-content")?.cmView?.rootView?.view?.state.doc.toString() ?? "";
      });
    const saved = await docOnly();
    let steps = 0;
    let current = saved;
    let stalls = 0;
    for (let i = 0; i < 160; i++) {
      await page.keyboard.press("Control+z");
      steps++;
      await sleep(8);
      const now = await docOnly();
      if (now === current) {
        stalls++;
        if (stalls > 10) break;
      } else {
        stalls = 0;
        current = now;
      }
      if (normText(now) === "") break;
    }
    await settle(page, { quiet: 160, max: 2500 });
    const undone = await docOnly();
    if (normText(undone) !== "") w.event("undo-incomplete", `undo-all: ${steps} presses left ${JSON.stringify(undone.slice(0, 80))}`);
    for (let i = 0; i < steps; i++) {
      await page.keyboard.press("Control+y");
      await sleep(5);
    }
    await settle(page, { quiet: 160, max: 2500 });
    const redone = await docOnly();
    if (redone !== saved) w.event("redo-mismatch", `redo did not restore the document (${redone.length} vs ${saved.length} chars)`);
  });
}

function finishCheck(model, actualDoc) {
  const expectedSig = signature(model.blocks);
  const actualSig = signature(parseKsavBlocks(actualDoc));
  const mismatch = [];
  const max = Math.max(expectedSig.length, actualSig.length);
  for (let i = 0; i < max; i++) {
    if (expectedSig[i] !== actualSig[i]) {
      mismatch.push({ at: i, expected: expectedSig[i], actual: actualSig[i] });
      if (mismatch.length >= 8) break;
    }
  }
  return { faithful: mismatch.length === 0, expectedSig, actualSig, mismatch };
}

async function runOne(browser, plan, mode) {
  const src = readFileSync(path.join(CORPUS, plan.doc), "utf8");
  const model = parseOrg(src, plan);
  const textForDir = blocksText(model.blocks);
  const rtl = isRtl(textForDir);
  const hasNotes = JSON.stringify(model.blocks).includes('"note"');
  const hasNested = hasNotes && hasNestedNotes(model.blocks);
  const tree = panelsFor(hasNotes, hasNested);
  const { context, page, consoleErrors } = await newPage(browser, tree);
  let result;
  try {
    const w = await writeDocument(page, model, { rtl, mode, docName: plan.doc });
    w.consoleErrors = consoleErrors;
    const writtenDoc = bodyOf(await snapshot(page)).doc;
    const check = finishCheck(model, writtenDoc);
    if (!check.faithful) {
      for (const m of check.mismatch.slice(0, 4)) {
        w.event("structure", `${m.at}: expected ${JSON.stringify(m.expected?.slice(0, 90))} got ${JSON.stringify(m.actual?.slice(0, 90))}`);
      }
    }
    await editingPasses(w, model);
    const finalDoc = bodyOf(await snapshot(page)).doc;
    const kinds = {};
    for (const e of w.events) kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
    result = {
      doc: plan.doc,
      mode,
      faithful: check.faithful,
      events: w.events,
      kinds,
      worstKey: Math.round(w.metrics.worstKey),
      worstSettle: Math.round(w.metrics.worstSettle),
      worstGeometry: Math.round(w.metrics.worstGeometry),
      consoleErrors: [...consoleErrors],
      mismatch: check.mismatch,
      finalDoc,
    };
  } catch (e) {
    result = {
      doc: plan.doc,
      mode,
      faithful: false,
      events: [{ kind: "harness-error", step: "run", detail: String(e?.stack ?? e).slice(0, 500) }],
      kinds: { "harness-error": 1 },
      worstKey: 0,
      worstSettle: 0,
      worstGeometry: 0,
      consoleErrors: [...consoleErrors],
      mismatch: [],
      finalDoc: "",
    };
  } finally {
    await context.close().catch(() => {});
  }
  return result;
}

function hasNestedNotes(blocks) {
  let found = false;
  const walk = (inlines, insideNote = false) => {
    for (const t of inlines ?? []) {
      if (!t) continue;
      if (t.type === "note") {
        if (insideNote) found = true;
        for (const b of t.blocks ?? []) {
          if (b.kind === "paragraph" || b.kind === "heading" || b.kind === "title") walk(b.inlines, true);
          if (b.kind === "list") for (const it of b.items ?? []) walk(it.inlines, true);
        }
      } else if (t.inlines) walk(t.inlines, insideNote);
    }
  };
  for (const b of blocks ?? []) {
    if (b.inlines) walk(b.inlines);
    if (b.kind === "list") for (const it of b.items ?? []) walk(it.inlines);
  }
  return found;
}

async function main() {
  if (!PLANS.length) {
    console.error("no document matched the --doc option");
    process.exit(2);
  }
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
  } catch (e) {
    console.error(`✗ retype: no browser would start: ${e.message}`);
    process.exit(1);
  }
  const results = [];
  const modes = onlyMode === "both" ? ["calm", "fast"] : [onlyMode];
  try {
    for (const plan of PLANS) {
      for (const mode of modes) {
        console.log(`\n── ${plan.doc} · ${mode} ──`);
        const r = await runOne(browser, plan, mode);
        results.push(r);
        const kinds = Object.entries(r.kinds)
          .map(([k, n]) => `${k}×${n}`)
          .join(", ") || "none";
        console.log(
          `   ${r.faithful ? "FAITHFUL" : "NOT FAITHFUL"} · friction: ${kinds} · worst key→char ${r.worstKey}ms · settle ${r.worstSettle}ms · geometry ${r.worstGeometry}px · console errors ${r.consoleErrors.length}`,
        );
        for (const e of r.events.slice(0, 24)) console.log(`     - [${e.kind}] ${e.step}: ${e.detail}`);
        if (r.mismatch.length && flag("verbose")) {
          for (const m of r.mismatch) console.log(`     ! ${m.at}: expected ${JSON.stringify(m.expected)} / got ${JSON.stringify(m.actual)}`);
        }
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }
  console.log("\n=== RETYPE TABLE ===");
  const head = ["document", "mode", "faithful", "friction (by kind)", "worst key→char", "worst settle", "console err"];
  const rows = results.map((r) => [
    r.doc,
    r.mode,
    r.faithful ? "yes" : "no",
    Object.entries(r.kinds)
      .map(([k, n]) => `${k}:${n}`)
      .join(" ") || "none",
    `${r.worstKey}ms`,
    `${r.worstSettle}ms`,
    String(r.consoleErrors.length),
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cols) => cols.map((c, i) => c.padEnd(widths[i])).join(" | ");
  console.log(line(head));
  console.log(widths.map((w) => "-".repeat(w)).join("-|-"));
  for (const row of rows) console.log(line(row));
  if (flag("json")) console.log(JSON.stringify(results, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}

export { parseOrg, parseKsavBlocks, signature, normText, finishCheck };
