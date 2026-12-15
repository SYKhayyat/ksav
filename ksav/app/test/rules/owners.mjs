// One owner for every decision about a document, and it is the core
// (TEST-STAGES 2 C, #368).
//
// # The rule
//
// The client is a *rendering of answers*. Every decision about what a document
// means or should become belongs to the engine, in Rust; every decision about
// what the screen looks like belongs to the client; nothing may be both. The
// product's own argument for that is in `TEST-PLAN.md`, and the reason it is
// Rust rather than "wherever it is written today" is that a second GUI must not
// have to write a second model — nor a second set of rules for what Enter does.
//
// So the bias here is deliberately *model-heavy*: when a decision can plausibly
// live in the core, this file asks for it to live in the core. What is left in
// the client is only what a core has no business knowing: how a construct is
// drawn, where a popup sits, which key runs a command, when to ask, what to
// call a file.
//
// # Why this test is TypeScript, and where its Rust half goes
//
// Ownership is the one question that must be asked from *outside both sides*: it
// has to see the engine's registry and the client's modules at once, so it lives
// where the client lives. The model's own rules are a different matter — the
// moment a decision is the core's, its test is the core's, in `engine/tests`
// (`assemble.rs`, `height_spellings.rs` and `note_oracle.rs` are the shape:
// Rust, over populations, with the engine's own types). Today the model's tests
// are in TypeScript because the model is in TypeScript; the tests follow the code.
//
// # What it asserts
//
//   1. every question on the model list is answered by a service the engine has;
//   2. the client does not answer it too;
//   3. somebody answers it (a question with no owner is a bug, not a gap);
//   4. a client implementation names the issue that retires it;
//   5. the core carries no presentation: no CSS, no DOM vocabulary, no class
//      names, no glyph choice — a core that decides looks is a core a second GUI
//      cannot reuse.
//
// The reds are listed in `expected.mjs` under #442 (build the service), #443 (the
// client's second answer to a question the core already answers) and #444 (the
// editing rules). The listed count is the distance; the target is zero.
//
// # mutants: verified 2026-12-15 — 2 killed, 0 survived
//
//   - `owners-service-the-engine-lacks` points a question at a service name no
//     `services.rs` row declares (`spell` → `lexicon`): that question's row goes
//     red;
//   - `owners-core-decides-looks` puts `<div class="pane">` into an engine source
//     file: the presentation row goes red.
//   Executable: `node test/mutants.mjs owners-service-the-engine-lacks`.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { judge } from "./expected.mjs";
import { SERVICES } from "../../.tmp-test/services.gen.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE = path.join(HERE, "../../../engine/src");

/**
 * Every decision the app makes, who answers it in the core, and who answers it in
 * the view today.
 *
 * `engine` is a service name from `services.rs`, checked against the generated
 * registry, so "the core answers this" is a fact this file can be caught on.
 * `exposed: false` is the harder case: the core decides it while typesetting and
 * throws the answer away with the pages. `view` is the client code that answers
 * it today — empty is the target.
 */
const MODEL = [
  // ---- what the document is ----
  {
    id: "markup",
    question: "what the document's markup is",
    engine: "scan",
    view: ["spans.ts (a second lexer, 2,533 lines)"],
    issue: 443,
  },
  {
    id: "notes",
    question: "which notes it has, and where each one stands",
    engine: "notes",
    view: ["notes.ts (the note index, rebuilt per keystroke)"],
    issue: 443,
  },
  {
    id: "words",
    question: "the words a range holds",
    engine: null,
    view: ["plaintext.ts:170 countsOf (#373)"],
    issue: 442,
  },
  {
    id: "headings",
    question: "where the headings are, in order",
    engine: null,
    view: ["ksav-lang.ts:1267 outline"],
    issue: 442,
  },
  {
    id: "marks",
    question: "which ranges are notes, headings, emphasis — and of which kind",
    engine: null,
    view: ["marks.ts:266 marksIn"],
    issue: 442,
  },
  {
    id: "narrowing",
    question: "which note the caret is inside",
    engine: null,
    view: ["narrowing.ts:146 notesSpan"],
    issue: 442,
  },
  {
    id: "direction",
    question: "which way the prose runs",
    engine: null,
    view: ["interchange.ts:227 mostlyHebrew (#404)"],
    issue: 442,
  },
  {
    id: "numbering",
    question: "how a numbered list counts",
    engine: "compile",
    exposed: false,
    view: ["numbering.ts:297 sequence"],
    issue: 442,
  },
  {
    id: "deferred",
    question: "which page a deferred note prints on",
    engine: "compile",
    exposed: false,
    view: ["deferred.ts:465 jump"],
    issue: 442,
  },
  {
    id: "pages",
    question: "the pages it prints, and the text on them",
    engine: "compile",
    view: [],
    issue: null,
  },
  {
    id: "places",
    question: "where in the pages a source position lands",
    engine: "places",
    view: ["preview.ts (the caret's page, computed beside the layout)"],
    issue: 443,
  },
  {
    id: "formats",
    question: "what the document is in another format, in and out",
    engine: null,
    view: ["interchange.ts, org.ts, docx.ts, markdown.ts (882 code lines)"],
    issue: 442,
  },

  // ---- what an edit means ----
  //
  // These are already pure functions — `(text, pos) → Edit` — which is a service
  // signature written in TypeScript. A second GUI would have to write every one
  // of them again tomorrow, and then the two would disagree about what Enter does
  // in a note.
  {
    id: "edit-list",
    question: "what Enter, Tab and Backspace do in a list",
    engine: null,
    view: ["lists.ts:234 addItem · :286 splitItem · indent · outdent · move · setKind · deleteItem"],
    issue: 444,
  },
  {
    id: "edit-insert",
    question: "what a command or snippet becomes at the caret",
    engine: null,
    view: ["insert.ts:93 plan · :226 tieredNoteHere · :59 commandOf"],
    issue: 444,
  },
  {
    id: "edit-brackets",
    question: "which bracket closes which, and when a closer is refused",
    engine: null,
    view: ["brackets.ts:124 enclosingGroups · :186 moveOutTarget · bracket-lint.ts"],
    issue: 444,
  },
  {
    id: "edit-headings",
    question: "what promoting or demoting a heading does to its subtree",
    engine: null,
    view: ["headings.ts:208 promote · :213 demote · :622 levelUnder"],
    issue: 444,
  },
  {
    id: "structure",
    question: "which operation is available at this caret",
    engine: null,
    view: ["structure.ts:1056 structureAt"],
    issue: 444,
  },

  // ---- what is valid ----
  {
    id: "validity",
    question: "whether a parameter, a height or a page-setup value is acceptable",
    engine: "compile",
    exposed: false,
    view: ["settings.ts, pagefields, styles.ts (refusals computed beside the compile)"],
    issue: 442,
  },
  {
    id: "diagnostics",
    question: "what is wrong, where, and in which words",
    engine: "compile",
    view: ["bracket-lint.ts (a linter over the client's own parse)"],
    issue: 443,
  },

  // ---- the vocabulary and the lexicons ----
  {
    id: "vocabulary",
    question: "what a command is called, in both languages",
    engine: "commands",
    view: [],
    issue: null,
  },
  {
    id: "spelling",
    question: "whether a word is one the lexicon knows",
    engine: "spell",
    view: [],
    issue: null,
  },
  {
    id: "templates",
    question: "what a template's document says",
    engine: "templates",
    view: [],
    issue: null,
  },
];

/**
 * What the client must keep, and what the core must therefore never carry.
 *
 * A word list, not a rule about words: these are the things a second GUI is free
 * to decide differently, and a core that answers one of them has a GUI in it.
 */
const PRESENTATION = [
  { what: "a CSS class name", pattern: /class\s*=\s*["']/u },
  // `style=` is the HTML attribute; `style:` is Typst's own, which the engine
  // writes into documents on purpose (`#text(style: "italic")`).
  { what: "a CSS style attribute", pattern: /style\s*=\s*["']/u },
  { what: "a stacking order", pattern: /z-index/u },
  { what: "a pointer or hit-test rule", pattern: /pointer-events/u },
  { what: "a pixel measurement for a control", pattern: /\b\d+px\b/u },
];

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `owners · ${id}`, ok: !!ok, detail });
  if (ok) console.log(`  ✓ owners · ${id}`);
  else console.log(`  ✗ owners · ${id}${detail ? `  — ${detail}` : ""}`);
};

const names = new Set(SERVICES.map((s) => s.name));
const unowned = MODEL.filter((q) => !q.engine || q.exposed === false || q.view.length > 0);

for (const q of MODEL) {
  record(
    `${q.question} · the core answers it`,
    q.engine !== null && names.has(q.engine) && q.exposed !== false,
    q.engine === null
      ? `no service answers this; the view does (${q.view.join(", ")})`
      : q.exposed === false
        ? `${q.engine} decides it and does not hand it over`
        : `${q.engine} is not a service the engine has`,
  );
  record(`${q.question} · the view does not answer it too`, q.view.length === 0, q.view.join(", "));
  record(
    `${q.question} · the client's answer names the issue that retires it`,
    q.view.length === 0 || Number.isInteger(q.issue),
    "a client implementation with no issue is debt nobody has agreed to",
  );
}

// ---- the other direction: the core decides data, never looks ----
//
// `pagesvg.rs` builds the page a writer prints, which *is* the product's output;
// the rule is about the interface, so the sweep skips it and reads the rest.
const engineSources = readdirSync(ENGINE)
  .filter((f) => f.endsWith(".rs") && f !== "pagesvg.rs")
  .map((f) => [f, readFileSync(path.join(ENGINE, f), "utf8")]);
for (const { what, pattern } of PRESENTATION) {
  const found = engineSources.filter(([, body]) => pattern.test(body)).map(([f]) => f);
  record(`the core carries no ${what}`, found.length === 0, found.join(", "));
}
record("the engine source was really read", engineSources.length > 20, `${engineSources.length} files`);

// ---- the number on the wall ----
/** The distance today. It may only fall: lower it in the commit that closes one. */
const UNOWNED = 18;

record(
  `at most ${UNOWNED} decisions are still made outside the core`,
  unowned.length <= UNOWNED,
  `${unowned.length} of ${MODEL.length} today. This is the distance to the target, which is 0: it falls as services are built and client modules deleted.`,
);
record("the model list was really read", MODEL.length >= 18, `${MODEL.length} decisions`);

if (process.argv[2] === "--expected") {
  const issueOf = new Map(MODEL.map((q) => [q.question, q.issue]));
  const failing = results.filter((r) => !r.ok);
  for (const r of failing) {
    const question = r.id.replace(/^owners · /u, "").replace(/ · [a-z ]+$/u, "");
    const issue = issueOf.get(question);
    if (!issue) continue;
    console.log(`  { id: ${JSON.stringify(r.id)}, issue: ${issue}, why: ${JSON.stringify(r.detail.slice(0, 150))} },`);
  }
  process.exit(0);
}

const red = judge("owners", results, { complete: true });
console.log(
  `\nowners: ${results.length} checks, ${results.filter((r) => r.ok).length} pass, ${red} red — ` +
    `${unowned.length} of ${MODEL.length} decisions still outside the core`,
);
process.exit(red ? 1 : 0);
