// Generated documents: mutations of the corpus, and the engine asked to survive
// them (#372).
//
//   node test/rules/generated.mjs                    24 documents (per push)
//   KSAV_FUZZ=400 node test/rules/generated.mjs      400 (nightly)
//   KSAV_FUZZ=400 KSAV_CORPUS_DIR=… node …           the whole bale
//
// # Why
//
// Every check in `test/rules/` measures the *documents people wrote*. That is the
// right population and it is also the blind spot: a real sefer is long, careful
// and mostly well-formed, so it never reaches the shapes a writer produces in the
// first four seconds — a note with no closing bracket, a heading inside a note,
// a list ended mid-item, `[` with no `]` forty lines later. The engine's parser
// walks those too, on every keystroke, and nothing ever asked it what it does
// there.
//
// So: take a document that is real, break it in one place, and ask the engine. The
// mutations are the ones a keystroke actually produces — delete a line, duplicate
// a line, truncate mid-document, remove a closing bracket, add one, nest a note
// inside a note, swap two characters — and the near-miss list `TEST-PLAN.md` L5
// names: a dropped bracket, the wrong closing one, a note two deep, a note inside
// a list item, a call inside an argument list, an empty argument, an unbalanced
// quote, a `#` with no name, a name from the wrong language, a knob with the
// wrong value type, a 400-character argument, a tab, a lone RLM, a CRLF.
//
// # What is asserted
//
// The rules are about *survival*, not about the answer, because there is no
// oracle for a document nobody wrote:
//
//   1. the engine answers — one reply per document, none of them a refusal
//   2. every offset it reports lies inside the text it was given
//   3. every range is the right way round (`from <= to`)
//   4. `text_length` is the length of the text that was sent
//   5. the TypeScript scanner survives the same documents, and answers the same
//      `text_length` — the view is on the keystroke path too, and a throw there
//      is a dead editor
//   6. the text, Markdown and Org exports survive the same breaks made in the
//      ksav the writer edits (TEST-STAGES 6 A)
//   7. the engine's PDF and HTML builds of those answer: a page, or a failure
//      with a diagnostic that says why — never silence, a dead server or a hang
//   8. a refusal names a line of the text it was given (`line` in the document,
//      and the column on that line) — never a diagnostic that blames the prelude
//   9. the engine prints no source syntax: no `#` followed by a letter on the
//      page a broken document built (`pages_text`, asked with `want_text`)
//
// A panic in the engine is rule 1 with a detail that says `panic`, and it takes
// the server down with it, which the next document reports as a refusal.
//
// # mutants: verified 2026-12-14, both killed
//
//   - the length rule compares the engine with itself (`generated-wrong-length`);
//   - `wire.rs`: a failed HTML build answers with no diagnostic
//     (`generated-html-fails-silently`): rule 7 goes red.
//
// Rules 8 and 9 are new with the near-miss list and have not been shown red by
// hand yet: rule 8 fires on a diagnostic whose `line` is null or past the text,
// and rule 9 on a `#name` in `pages_text` (a command printed instead of run).
//
// # Reproducing a failure
//
// The generator is seeded and the seed is the document's index — so the detail
// carries everything needed: `siach-shai#3 duplicate-line at 118`. Re-run with
// `KSAV_FUZZ` large enough to include that index, or paste the mutation into a
// probe.

import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { judge } from "./expected.mjs";
import { corpus } from "./corpus.mjs";
import { APP, engineServer } from "./engine.mjs";
import { formatsFor } from "./formats.mjs";

const REQUIRED = !!process.env.KSAV_REQUIRE_ENGINE;
/** How many generated documents this run makes. 24 is ~2 s; the nightly is 400. */
const BUDGET = Number(process.env.KSAV_FUZZ ?? 24);

/** The TypeScript side, built here: this check runs where the suite may not have. */
async function buildSide(entry, name) {
  const { build } = await import("esbuild");
  const out = path.join(APP, ".tmp-test", name);
  await build({
    entryPoints: [path.join(APP, "src", `${entry}.ts`)],
    outfile: out,
    bundle: true,
    format: "esm",
    platform: "node",
    logLevel: "error",
  });
  return import(pathToFileURL(out).href);
}
const { scan: localScan } = await buildSide("spans", "rules-spans.mjs");

// ---------------------------------------------------------------- the generator

/** A small deterministic PRNG, so a finding is reproducible from its seed. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The mutations, in the order a writer meets them. Each returns `[what, text]`. */
const MUTATIONS = {
  "delete-line": (lines, pick) => {
    const at = Math.floor(pick() * lines.length);
    return [`line ${at + 1}`, [...lines.slice(0, at), ...lines.slice(at + 1)].join("\n")];
  },
  "duplicate-line": (lines, pick) => {
    const at = Math.floor(pick() * lines.length);
    return [`line ${at + 1}`, [...lines.slice(0, at + 1), lines[at], ...lines.slice(at + 1)].join("\n")];
  },
  truncate: (lines, pick) => {
    const at = Math.floor(pick() * lines.length);
    return [`at line ${at + 1}`, lines.slice(0, at + 1).join("\n")];
  },
  "drop-a-closing-bracket": (lines, pick) => {
    const text = lines.join("\n");
    const at = [...text].lastIndexOf("]");
    if (at < 0) return null;
    return [`at ${at}`, text.slice(0, at) + text.slice(at + 1)];
  },
  "add-a-closing-bracket": (lines, pick) => {
    const text = lines.join("\n");
    const at = Math.floor(pick() * text.length);
    return [`at ${at}`, `${text.slice(0, at)}]${text.slice(at)}`];
  },
  "nest-a-note": (lines, pick) => {
    const text = lines.join("\n");
    const at = text.indexOf("#");
    if (at < 0) return null;
    // The note phrase comes from the text itself, so the mutation does not need
    // to know the vocabulary — a wrong name here would test the refusal path
    // instead of the nesting one.
    const head = text.slice(at, text.indexOf("\n", at) > 0 ? text.indexOf("\n", at) : at + 40);
    const at2 = Math.floor(pick() * head.length) + at;
    return [`inside ${JSON.stringify(head.slice(0, 12))}`, `${text.slice(0, at2)}[#הערה[]]${text.slice(at2)}`];
  },
  "swap-two-chars": (lines, pick) => {
    const text = lines.join("\n");
    const at = Math.floor(pick() * Math.max(1, text.length - 1));
    const chars = [...text];
    if (chars.length < 4) return null;
    [chars[at], chars[at + 1]] = [chars[at + 1], chars[at]];
    return [`at ${at}`, chars.join("")];
  },
  // ---- the near-miss list TEST-PLAN L5 names, one shape each ----
  "drop-a-bracket": (lines, pick) => {
    const chars = [...lines.join("\n")];
    const spots = chars.map((c, i) => (c === "[" || c === "]" ? i : -1)).filter((i) => i >= 0);
    if (!spots.length) return null;
    const at = spots[Math.floor(pick() * spots.length)];
    chars.splice(at, 1);
    return [`bracket at ${at}`, chars.join("")];
  },
  "close-the-wrong-bracket": (lines, pick) => {
    const chars = [...lines.join("\n")];
    const spots = chars.map((c, i) => (c === "]" ? i : -1)).filter((i) => i >= 0);
    if (!spots.length) return null;
    const at = spots[Math.floor(pick() * spots.length)];
    chars[at] = ")";
    return [`a ] at ${at} closed with )`, chars.join("")];
  },
  "nest-a-note-two-deep": (lines, pick) => {
    const at = Math.floor(pick() * lines.length);
    const out = [...lines.slice(0, at + 1), "", "#הערה[הערה ראשונה #הערה[הערה שנייה]]", ...lines.slice(at + 1)];
    return [`after line ${at + 1}`, out.join("\n")];
  },
  "note-in-a-list-item": (lines, pick) => {
    const items = lines.map((l, i) => (/^\s*(?:[-+*]|\d+\.)\s/u.test(l) ? i : -1)).filter((i) => i >= 0);
    if (!items.length) return ["appended a list item", [...lines, "", "- פריט #הערה[הערה בתוך פריט]"].join("\n")];
    const at = items[Math.floor(pick() * items.length)];
    const out = lines.slice();
    out[at] = `${out[at]} #הערה[הערה בתוך פריט]`;
    return [`line ${at + 1}`, out.join("\n")];
  },
  "call-in-an-argument-list": (lines, pick) => {
    const text = lines.join("\n");
    const chars = [...text];
    const spots = chars.map((c, i) => (c === "(" ? i : -1)).filter((i) => i >= 0);
    if (!spots.length) return ["appended a call", `${text}\n\n#רשימה(#הדגשה[בתוך ארגומנט], פריט[שני])`];
    const at = spots[Math.floor(pick() * spots.length)];
    chars.splice(at + 1, 0, ..."#הדגשה[בתוך ארגומנט]");
    return [`inside the ( at ${at}`, chars.join("")];
  },
  "empty-argument": (lines, pick) => {
    const text = lines.join("\n");
    const chars = [...text];
    const spots = chars.map((c, i) => (c === "(" ? i : -1)).filter((i) => i >= 0);
    if (!spots.length) return ["appended an empty call", `${text}\n\n#הדגשה()`];
    const at = spots[Math.floor(pick() * spots.length)];
    chars.splice(at + 1, 0, ",");
    return [`after the ( at ${at}`, chars.join("")];
  },
  "unbalanced-quote": (lines, pick) => {
    const at = Math.floor(pick() * lines.length);
    const out = lines.slice();
    out[at] = `${out[at]}"`;
    return [`line ${at + 1}`, out.join("\n")];
  },
  "hash-with-no-name": (lines, pick) => {
    const at = Math.floor(pick() * lines.length);
    const out = lines.slice();
    out[at] = `${out[at]} #`;
    return [`line ${at + 1}`, out.join("\n")];
  },
  "name-from-the-wrong-language": (lines, pick) => {
    // Typst's own `#heading` where Ksav's `#כותרת1` belongs: a name from the
    // compiler's language, not this product's registry.
    const at = Math.floor(pick() * lines.length);
    const out = [...lines.slice(0, at + 1), "", "#heading[כותרת]", ...lines.slice(at + 1)];
    return [`Typst's #heading after line ${at + 1}`, out.join("\n")];
  },
  "knob-with-the-wrong-value-type": (lines, pick) => {
    const at = Math.floor(pick() * lines.length);
    const out = [...lines.slice(0, at + 1), "", "#כותרת(רמה: \"ארבע\")[כותרת]", ...lines.slice(at + 1)];
    return [`a heading level given as words after line ${at + 1}`, out.join("\n")];
  },
  "a-400-character-argument": (lines, pick) => {
    const at = Math.floor(pick() * lines.length);
    const out = [...lines.slice(0, at + 1), "", `#הדגשה[${'א'.repeat(400)}]`, ...lines.slice(at + 1)];
    return [`a 400-character argument after line ${at + 1}`, out.join("\n")];
  },
  tab: (lines, pick) => {
    const at = Math.floor(pick() * lines.length);
    const chars = [...lines[at]];
    chars.splice(Math.floor(pick() * (chars.length + 1)), 0, "\t");
    const out = lines.slice();
    out[at] = chars.join("");
    return [`a tab on line ${at + 1}`, out.join("\n")];
  },
  "lone-RLM": (lines, pick) => {
    const at = Math.floor(pick() * lines.length);
    const out = lines.slice();
    out[at] = `\u200F${out[at]}`;
    return [`a lone RLM on line ${at + 1}`, out.join("\n")];
  },
  CRLF: (lines, pick) => {
    const at = Math.floor(pick() * lines.length);
    const out = lines.slice();
    out[at] = `${out[at]}\r`;
    return [`the newline after line ${at + 1}`, out.join("\n")];
  },
};

/**
 * `BUDGET` documents, spread over the corpus rather than over the first file.
 *
 * Round robin, so a short corpus and a long one are both walked, and the seed is
 * the index in this list rather than the document's — which is what makes the
 * reproduction line (`name#i`) enough to rebuild the same broken text.
 */
function generate(docs, budget, source = (doc) => readFileSync(doc.org, "utf8")) {
  const out = [];
  const names = Object.keys(MUTATIONS);
  for (let i = 0; out.length < budget && i < budget * 4; i++) {
    const doc = docs[i % docs.length];
    const lines = source(doc).split("\n");
    const op = names[i % names.length];
    const made = MUTATIONS[op](lines, seeded(1000 + i));
    if (!made) continue;
    out.push({ seed: i, name: doc.name, dir: doc.dir, op, where: made[0], text: made[1] });
  }
  return out;
}

// ---------------------------------------------------------------- the run

const engine = await engineServer();
if (!engine) {
  console.log("✗ generated: no ksav release binary (cargo build --release in ksav/engine)");
  process.exit(REQUIRED ? 1 : 0);
}
// The Org reader and the three text exports are the engine's `format` service
// (#442): `src/org.ts` and `src/markdown.ts` are deleted.
const formats = await formatsFor(engine);

const results = [];
const record = (id, ok, detail) => {
  results.push({ id, ok, detail });
  if (ok) console.log(`  ✓ ${id}`);
};

const docs = corpus();
const made = generate(docs, BUDGET);
console.log(`generated: ${made.length} mutations of ${docs.length} documents, ran against /scan`);

/** One rule's failures across every generated document, in one result. */
const collect = (rule, findings) => record(`generated · ${rule}`, findings.length === 0, findings.slice(0, 4).join("; "));

const refused = [];
const outside = [];
const backwards = [];
const wrongLength = [];
const viewThrew = [];

for (const doc of made) {
  const id = `${doc.name}#${doc.seed} ${doc.op} ${doc.where}`;
  let answer;
  try {
    const r = await fetch(`${engine.url}/scan`, {
      method: "POST",
      body: JSON.stringify({ text: doc.text }),
      signal: AbortSignal.timeout(60_000),
    });
    answer = await r.json();
  } catch (e) {
    refused.push(`${id}: ${String(e.message ?? e).slice(0, 120)}`);
    continue;
  }
  if (!answer.ok) {
    refused.push(`${id}: ${String(answer.error ?? JSON.stringify(answer)).slice(0, 120)}`);
    continue;
  }
  const limit = doc.text.length; // UTF-16 units, which is what the wire speaks
  if (answer.text_length !== limit) wrongLength.push(`${id}: ${answer.text_length} against ${limit}`);
  const offsets = [
    ...(answer.frames ?? []).flatMap((f) => [f.open, f.close]),
    ...(answer.contentGroups ?? []).flatMap((g) => [g.from, g.to]),
    ...(answer.comments ?? []).flatMap((c) => [c.from, c.to]),
    ...(answer.raws ?? []).flatMap((r) => [r.from, r.to]),
    ...(answer.strings ?? []).flatMap((s) => [s.from, s.to]),
    ...(answer.delims ?? []).map((d) => d.pos),
    ...(answer.closes ?? []).flat(),
  ].filter((n) => typeof n === "number");
  const bad = offsets.filter((n) => !Number.isFinite(n) || n < 0 || n > limit);
  if (bad.length) outside.push(`${id}: ${bad.slice(0, 3).join(",")} of ${limit}`);
  const reversed = [
    ...(answer.frames ?? []).filter((f) => f.open > f.close).map((f) => `frame ${f.open}..${f.close}`),
    ...(answer.contentGroups ?? []).filter((g) => g.from > g.to).map((g) => `group ${g.from}..${g.to}`),
    ...(answer.raws ?? []).filter((r) => r.from > r.to).map((r) => `raw ${r.from}..${r.to}`),
  ];
  if (reversed.length) backwards.push(`${id}: ${reversed.slice(0, 2).join(", ")}`);
  try {
    const mine = localScan(doc.text);
    if (mine.text.length !== limit) wrongLength.push(`${id}: TS text ${mine.text.length} against ${limit}`);
  } catch (e) {
    viewThrew.push(`${id}: ${String(e.message ?? e).slice(0, 120)}`);
  }
}

// ---------------------------------------------------------------- the files (6 A)

// The same breaks, made in the ksav the writer edits rather than in the Org it
// came from, and every file asked of it: the three exports the app writes
// itself, and the engine's PDF and HTML. A broken document may fail to build;
// it may not throw, kill the server or go unanswered.
const imported = new Map(
  await Promise.all(
    docs.map(async (d) => {
      const { body, dir } = await formats.fromOrg(readFileSync(d.org, "utf8"));
      return [d.name, { body, dir }];
    }),
  ),
);
// A compile is seconds where a scan is milliseconds: the nightly's 400 would be
// twenty minutes, so the files see at most 48.
const broken = generate(docs, Math.min(BUDGET, 48), (d) => imported.get(d.name).body).map((g) => ({ ...g, dir: imported.get(g.name).dir }));
const exportThrew = [];
const compileUnanswered = [];
const lineless = [];
const printedSyntax = [];
for (const doc of broken) {
  const id = `${doc.name}#${doc.seed} ${doc.op} ${doc.where} (ksav)`;
  for (const [name, to] of [["text", "plaintext"], ["markdown", "markdown"], ["org", "org"]]) {
    try {
      if (to === "plaintext") await formats.toPlainText(doc.text);
      else if (to === "markdown") await formats.toMarkdown(doc.text);
      else await formats.toOrg(doc.text);
    } catch (e) {
      exportThrew.push(`${id} ${name}: ${String(e.message ?? e).slice(0, 120)}`);
    }
  }
  for (const format of ["pdf", "html"]) {
    try {
      const r = await fetch(`${engine.url}/compile`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // `want_text` on the PDF build: the printed page, so rule 9 can ask
        // whether the engine printed the source syntax or ran it.
        body: JSON.stringify({ body: doc.text, dir: doc.dir, ...(format === "html" ? { format } : { want_text: true }) }),
        signal: AbortSignal.timeout(120_000),
      });
      const j = await r.json();
      const answered = j.ok ? (format === "html" ? !!j.html : true) : (j.diagnostics?.length ?? 0) > 0;
      if (!answered) compileUnanswered.push(`${id} ${format}: ${JSON.stringify(j).slice(0, 120)}`);
      if (j.ok && format === "pdf") {
        const page = (j.pages_text ?? []).flatMap((p) => (p ?? []).map((l) => l.text ?? ""));
        const flat = page.join("\n");
        const m = flat.match(/#[\u0590-\u05FFA-Za-z_]/u);
        if (m) {
          const at = flat.indexOf(m[0]);
          printedSyntax.push(`${id} pdf: ${JSON.stringify(flat.slice(Math.max(0, at - 20), at + 24))}`);
        }
      }
      if (!j.ok) {
        // Every refusal names a line of the text it was given (#297's family):
        // a line past the end, or none at all, is a diagnostic nobody can act on.
        const diags = (j.diagnostics ?? []).filter((d) => d.severity === "error");
        const lines = doc.text.split("\n").length;
        const bad = diags.filter((d) => !Number.isInteger(d.line) || d.line < 1 || d.line > lines + 1);
        if (diags.length > 0 && bad.length > 0) {
          lineless.push(`${id} ${format}: ${bad[0].line ?? "no line"} of ${lines} — ${String(bad[0].message).slice(0, 80)}`);
        }
      }
    } catch (e) {
      compileUnanswered.push(`${id} ${format}: ${String(e.message ?? e).slice(0, 120)}`);
    }
  }
}

collect("the engine answers every generated document", refused);
collect("every offset lies inside the text it was given", outside);
collect("every range runs from its start to its end", backwards);
collect("text_length is the length of the text sent", wrongLength);
collect("the TypeScript scanner survives the same documents", viewThrew);
collect("every export survives a broken document", exportThrew);
collect("the engine builds or explains every broken document, in PDF and HTML", compileUnanswered);
collect("every refusal names a line of the text it was given", lineless);
collect("the engine prints no source syntax", printedSyntax);

engine.stop();
const verdict = judge("generated", results, { complete: results.length === 9 });
process.exitCode = verdict ? 1 : 0;
