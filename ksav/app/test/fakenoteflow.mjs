// A stand-in for the engine's `noteflow` deferred-note operations in unit tests
// (#444).
//
// The rules are the engine's now: `defer`, `inline`, `defer-all` and
// `create-body` over the engine's note scan. The node suite has no engine, so
// the tests that used to exercise the TypeScript implementations directly ask
// them through the new request boundary: they call `noteFlow` in `edits.ts`,
// and this file answers with the shape the engine documents. The bodies are a
// port of the deleted TypeScript, kept as the test oracle — `engine/src/edits.rs`
// holds the rules and their Rust tests.

import { noteFlow } from "../.tmp-test/edits.mjs";
import {
  NOTE_COMMANDS,
  fileNewBody,
  nextName,
  scan,
} from "../.tmp-test/deferred.mjs";
import {
  DEFER_BODY_COMMANDS,
  DEFER_REF_COMMANDS,
  DEFAULT_NOTE_KIND,
} from "../.tmp-test/note-commands.mjs";
import { langOf, nodesNamed, scan as scanSpans } from "../.tmp-test/spans.mjs";
import { stubEdits } from "./fakeedits.mjs";

/** A deferred marker's name/kind/rest as written, for one command spelling. */
function byLang(names) {
  return {
    he: names.find((n) => langOf(n) === "he") ?? names[0],
    en: names.find((n) => langOf(n) === "en") ?? names[0],
  };
}
const REF_WORD = byLang(DEFER_REF_COMMANDS);
const DEF_WORD = byLang(DEFER_BODY_COMMANDS);
const KIND_ARG = { he: "סוג", en: "kind" };
const DEFAULT_KIND = DEFAULT_NOTE_KIND;

const skipSpace = (text, i) => {
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
  return i;
};
const within = (pos, from, to) => pos >= from && pos <= to;
const isDefaultKind = (cmd) => {
  const lang = langOf(cmd);
  return cmd === DEFAULT_KIND[lang];
};

function definitionText(name, body, lang) {
  return `#${DEF_WORD[lang]}("${name}")[${body}]`;
}

function referenceText(name, kind, rest, lang, hash = true) {
  const args = [`"${name}"`];
  if (kind && kind !== DEFAULT_KIND[lang]) args.push(`${KIND_ARG[lang]}: ${kind}`);
  if (rest) args.push(rest);
  return `${hash ? "#" : ""}${REF_WORD[lang]}(${args.join(", ")})`;
}

function inlineNoteAt(text, pos) {
  const spanScan = scanSpans(text);
  let best = null;
  for (const n of nodesNamed(spanScan, NOTE_COMMANDS)) {
    const cmd = text.slice(n.from, n.nameTo).replace(/^#/, "");
    let args = "";
    let k = skipSpace(text, n.nameTo);
    if (text[k] === "(") {
      const close = spanScan.closes.get(k);
      if (close == null) continue;
      args = text.slice(k + 1, close).trim();
      k = skipSpace(text, close + 1);
    }
    if (text[k] !== "[") continue;
    const bodyClose = spanScan.closes.get(k);
    if (bodyClose == null) continue;
    if (!within(pos, n.from, bodyClose + 1)) continue;
    const found = {
      cmd,
      from: n.from,
      to: bodyClose + 1,
      args,
      hash: n.hash,
      bodyFrom: k + 1,
      bodyTo: bodyClose,
    };
    if (!best || found.from > best.from) best = found;
  }
  return best;
}

function deferInlineNote(text, pos, grouped = false) {
  const note = inlineNoteAt(text, pos);
  if (!note) return null;
  const name = nextName(text);
  const body = text.slice(note.bodyFrom, note.bodyTo);
  const lang = langOf(note.cmd);
  const kind = isDefaultKind(note.cmd) ? null : note.cmd;
  const marker = referenceText(name, kind, note.args, lang, note.hash);
  const withMarker = text.slice(0, note.from) + marker + text.slice(note.to);
  const { text: out } = fileNewBody(
    withMarker,
    definitionText(name, body, lang),
    name,
    grouped,
    "file",
    note.from,
  );
  return { text: out, caret: note.from + marker.length };
}

function insertDeferred(text, pos, kind = null, lang = "he", grouped = false) {
  const name = nextName(text);
  const marker = referenceText(name, kind, "", lang);
  const withMarker = text.slice(0, pos) + marker + text.slice(pos);
  const entry = definitionText(name, "", lang);
  const { text: out, at } = fileNewBody(withMarker, entry, name, grouped, "file", pos);
  return { text: out, caret: at + entry.length - 1 };
}

function createBody(text, name, grouped = false) {
  const ref = scan(text).refs.find((r) => r.name === name);
  const entry = definitionText(name, "", ref?.lang ?? "he");
  const { text: out, at } = fileNewBody(text, entry, name, grouped, "file", ref?.from ?? -1);
  return { text: out, caret: at + entry.length - 1 };
}

function lineStartIfAlone(text, from, to) {
  const ls = text.lastIndexOf("\n", from - 1) + 1;
  if (text.slice(ls, from).trim() !== "") return from;
  const le = text.indexOf("\n", to);
  if (text.slice(to, le < 0 ? text.length : le).trim() !== "") return from;
  return ls === 0 ? 0 : ls - 1;
}
function lineEndIfAlone(text, from, to) {
  const ls = text.lastIndexOf("\n", from - 1) + 1;
  if (text.slice(ls, from).trim() !== "") return to;
  const le = text.indexOf("\n", to);
  const end = le < 0 ? text.length : le;
  if (text.slice(to, end).trim() !== "") return to;
  return end;
}

function inlineDeferredNote(text, pos) {
  const { refs, defs } = scan(text);
  const ref = refs
    .filter((r) => within(pos, r.from, r.to))
    .sort((a, b) => b.from - a.from)[0];
  if (!ref) return null;
  if (refs.filter((r) => r.name === ref.name).length > 1) return null;
  const def = defs.find((d) => d.name === ref.name);
  if (!def) return null;
  const body = text.slice(def.bodyFrom, def.bodyTo);
  const cmd = ref.kind ?? DEFAULT_KIND[ref.lang];
  const call = `${ref.hash ? "#" : ""}${cmd}${ref.rest ? `(${ref.rest})` : ""}[${body}]`;
  const defFrom = lineStartIfAlone(text, def.from, def.to);
  const defTo = lineEndIfAlone(text, def.from, def.to);
  const edits = [
    { from: ref.from, to: ref.to, insert: call },
    { from: defFrom, to: defTo, insert: "" },
  ].sort((a, b) => b.from - a.from);
  let out = text;
  for (const e of edits) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  if (!scan(out).defs.length) out = out.replace(/\s*$/, "\n");
  const caret = ref.from < defFrom ? ref.from + call.length : ref.from + call.length - (defTo - defFrom);
  return { text: out, caret: Math.min(caret, out.length) };
}

function deferAllInlineNotes(text, grouped = false) {
  const spanScan = scanSpans(text);
  const spans = [];
  for (const n of nodesNamed(spanScan, NOTE_COMMANDS)) {
    const cmd = text.slice(n.from, n.nameTo).replace(/^#/, "");
    let args = "";
    let k = skipSpace(text, n.nameTo);
    if (text[k] === "(") {
      const close = spanScan.closes.get(k);
      if (close == null) continue;
      args = text.slice(k + 1, close).trim();
      k = skipSpace(text, close + 1);
    }
    if (text[k] !== "[") continue;
    const bodyClose = spanScan.closes.get(k);
    if (bodyClose == null) continue;
    spans.push({
      from: n.from,
      to: bodyClose + 1,
      cmd,
      args,
      hash: n.hash,
      body: text.slice(k + 1, bodyClose),
    });
  }
  const top = spans.filter((s) => !spans.some((o) => o !== s && o.from <= s.from && o.to >= s.to));
  if (!top.length) return { text, moved: 0 };
  const existing = scan(text);
  const taken = new Set();
  for (const r of existing.refs) taken.add(r.name);
  for (const d of existing.defs) taken.add(d.name);
  let next = 1;
  const nameFor = () => {
    while (taken.has(String(next))) next++;
    taken.add(String(next));
    return String(next);
  };
  let out = "";
  let cursor = 0;
  const bodies = [];
  for (const s of top.sort((a, b) => a.from - b.from)) {
    const name = nameFor();
    const lang = langOf(s.cmd);
    const kind = isDefaultKind(s.cmd) ? null : s.cmd;
    out += text.slice(cursor, s.from);
    out += referenceText(name, kind, s.args, lang, s.hash);
    cursor = s.to;
    bodies.push({ name, entry: definitionText(name, s.body, lang) });
  }
  out += text.slice(cursor);
  for (const b of bodies) {
    out = fileNewBody(out, b.entry, b.name, grouped, "file", -1).text;
  }
  return { text: out, moved: top.length };
}

function inlineAllDeferredNotes(text) {
  const { refs, defs } = scan(text);
  if (!refs.length) return { text, moved: 0 };
  const seen = new Map();
  for (const r of refs) seen.set(r.name, (seen.get(r.name) ?? 0) + 1);
  const bodyOfName = new Map();
  for (const d of defs) if (!bodyOfName.has(d.name)) bodyOfName.set(d.name, d);
  const edits = [];
  let moved = 0;
  for (const r of refs) {
    if ((seen.get(r.name) ?? 0) > 1) continue;
    const def = bodyOfName.get(r.name);
    if (!def) continue;
    const body = text.slice(def.bodyFrom, def.bodyTo);
    const cmd = r.kind ?? DEFAULT_KIND[r.lang];
    edits.push({
      from: r.from,
      to: r.to,
      insert: `${r.hash ? "#" : ""}${cmd}${r.rest ? `(${r.rest})` : ""}[${body}]`,
    });
    edits.push({
      from: lineStartIfAlone(text, def.from, def.to),
      to: lineEndIfAlone(text, def.from, def.to),
      insert: "",
    });
    moved++;
  }
  if (!moved) return { text, moved: 0 };
  edits.sort((a, b) => b.from - a.from);
  let out = text;
  let last = Infinity;
  for (const e of edits) {
    if (e.to > last) continue;
    out = out.slice(0, e.from) + e.insert + out.slice(e.to);
    last = e.from;
  }
  if (!scan(out).defs.length) out = out.replace(/\s*$/, "\n");
  return { text: out, moved };
}

/** The engine's `noteflow` handler for the deferred operations. */
export function noteflowHandler(text, op, args = {}) {
  const pos = typeof args.pos === "number" ? args.pos : 0;
  const grouped = args.grouped === true;
  if (op === "defer") {
    const moved = !!inlineNoteAt(text, pos);
    const made = moved
      ? deferInlineNote(text, pos, grouped)
      : insertDeferred(text, pos, args.kind ?? null, args.lang ?? "he", grouped);
    return made
      ? { edit: { text: made.text, caret: made.caret, moved } }
      : { edit: null };
  }
  if (op === "inline") {
    if (args.all === true) {
      const r = inlineAllDeferredNotes(text);
      return { edit: { text: r.text, moved: r.moved } };
    }
    const made = inlineDeferredNote(text, pos);
    return { edit: made ? { text: made.text, caret: made.caret } : null };
  }
  if (op === "defer-all") {
    const r = deferAllInlineNotes(text, grouped);
    return { edit: r.moved === 0 ? null : { text: r.text, moved: r.moved } };
  }
  if (op === "create-body") {
    const made = createBody(text, String(args.name ?? ""), grouped);
    return { edit: { text: made.text, caret: made.caret } };
  }
  return { note: null, edit: null };
}

export function stubNoteFlow() {
  return stubEdits({ noteFlow: noteflowHandler });
}

// ------------------------------------------------ the test-facing operations
//
// Each asks the product's `noteFlow` (so the request boundary is the one under
// test), and returns the edit in the old function's shape.

export async function createBodyNow(text, name, grouped = false) {
  const a = await noteFlow(text, "create-body", { name, grouped });
  return a.edit && { text: a.edit.text, caret: a.edit.caret };
}
export async function insertDeferredNow(text, pos, kind = null, lang = "he", grouped = false) {
  const a = await noteFlow(text, "defer", { pos, kind, lang, grouped });
  return a.edit && { text: a.edit.text, caret: a.edit.caret };
}
export function inlineNoteAtNow(text, pos) {
  return inlineNoteAt(text, pos);
}
export async function deferInlineNoteNow(text, pos, grouped = false) {
  const a = await noteFlow(text, "defer", { pos, lang: "he", grouped });
  return a.edit ? { text: a.edit.text, caret: a.edit.caret, moved: a.edit.moved } : null;
}
export async function inlineDeferredNoteNow(text, pos) {
  const a = await noteFlow(text, "inline", { pos });
  return a.edit ? { text: a.edit.text, caret: a.edit.caret } : null;
}
export async function deferAllNow(text, grouped = false) {
  const a = await noteFlow(text, "defer-all", { grouped });
  return a.edit ? { text: a.edit.text, moved: a.edit.moved } : { text, moved: 0 };
}
export async function inlineAllNow(text) {
  const a = await noteFlow(text, "inline", { all: true });
  return a.edit ? { text: a.edit.text, moved: a.edit.moved } : { text, moved: 0 };
}
