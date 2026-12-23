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
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { judge } from "./expected.mjs";
import { CLASSIFIED, QUESTIONS as MODEL } from "./ownership.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE = path.join(HERE, "../../../engine/src");

// Built here, not read from `.tmp-test/`: that directory holds only what an
// earlier `test/run.mjs` left, and the gate runs this file on a fresh checkout.
const built = path.join(HERE, "../../.tmp-test/owners-services.mjs");
await build({ entryPoints: [path.join(HERE, "../../src/services.gen.ts")], outfile: built, bundle: true, format: "esm", platform: "node", logLevel: "error" });
const { SERVICES } = await import(pathToFileURL(built).href);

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

// ---- the two hand-written tables check each other ----
//
// `readers.mjs` classifies every module that reads the document; this file lists
// every decision the client still makes. Both tables are judgements written by
// hand (`ownership.mjs`), so neither can be trusted alone: a module can hold part
// of the model and be named by no question, and a question can name a module
// nobody classifies. Both are red here, which is what keeps the two populations
// from drifting apart — the failure mode a hand-written list always has.
const NAMED = (str) => /\b([a-z0-9-]+)\.ts\b/u.exec(str)?.[1] ?? null;
const inQuestions = new Set(MODEL.flatMap((q) => q.view.map(NAMED)).filter(Boolean));
const modelModules = Object.entries(CLASSIFIED)
  .filter(([, c]) => c.kind === "model")
  .map(([m]) => m);

const unasked = modelModules.filter((m) => !inQuestions.has(m));
record(
  "every module that holds part of the model names a decision that moves it",
  unasked.length === 0,
  unasked.length ? `${unasked.join(", ")} — classified model in readers.mjs, named by no question here` : modelModules.join(", "),
);

// The second and third checks are about **existence and kind**, not classification.
// A question may name a module `readers.mjs` does not classify — `ksav-lang.ts` is
// the grammar and answers no document question, `narrowing.ts` and `preview.ts` draw
// through CodeMirror's decorations rather than the DOM, `settings.ts` is a page — and
// that is the correct classification for them. What would be wrong is a question
// naming a module that is not there (a stale claim) or a `plumbing` module (offset
// arithmetic cannot answer a decision about what a document means).
const SRC = path.join(HERE, "../../src");
const present = new Set(
  readdirSync(SRC, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? readdirSync(path.join(SRC, e.name)) : [e.name])),
);
const missing = [...inQuestions].filter((m) => !present.has(`${m}.ts`));
record(
  "every module a question names exists",
  missing.length === 0,
  missing.length ? `no ${missing.map((m) => `${m}.ts`).join(", ")} in app/src` : `${inQuestions.size} modules named`,
);

const arithmetic = [...inQuestions].filter((m) => CLASSIFIED[m]?.kind === "plumbing");
record(
  "no question is answered by offset arithmetic",
  arithmetic.length === 0,
  arithmetic.length ? `${arithmetic.join(", ")} — classified plumbing in readers.mjs` : `${inQuestions.size} modules, none plumbing`,
);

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
//
// Count **modules** as well as questions (#446): a decision with no module
// behind it is a decision nobody has implemented. Adding the seven model
// modules that no question named raised the honest question count from 18 to
// 24; the cap moved with the table, not with the debt.
/** The distance today. It may only fall: lower it in the commit that closes one. */
const UNOWNED = 22;
const UNOWNED_MODULES = 16;
const clientModules = new Set(modelModules.filter((m) => inQuestions.has(m)));

record(
  `at most ${UNOWNED} decisions are still made outside the core`,
  unowned.length <= UNOWNED,
  `${unowned.length} of ${MODEL.length} today. This is the distance to the target, which is 0: it falls as services are built and client modules deleted.`,
);
record(
  `at most ${UNOWNED_MODULES} model modules still answer a question the core should`,
  clientModules.size <= UNOWNED_MODULES,
  `${clientModules.size} modules across ${unowned.length} decisions`,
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
    `${unowned.length} of ${MODEL.length} decisions and ${clientModules.size} of ${modelModules.length} model modules still outside the core`,
);
process.exit(red ? 1 : 0);
