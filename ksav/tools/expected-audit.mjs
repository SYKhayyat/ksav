// Which of the issues the suite defers to have been closed behind its back?
//
// # The finding this answers
//
// `app/test/rules/expected.mjs` is a list of checks that fail on purpose, each under
// the issue that owns the bug. The suite turns a passing row into a red ("passes, but
// #425 says it fails"), which catches a fix that landed while the entry stayed. What
// nothing catches is the other direction: **an issue closed while its row still
// fails**. Then the entry says "known" about something somebody believes is fixed, and
// the comment it points at is a dead end for whoever reads it next.
//
// CI cannot ask this: the gate has no issue tracker and no token. A person can, and
// this tool is that question asked in one command —
//
//   node tools/expected-audit.mjs
//   node tools/expected-audit.mjs --json
//
// # What it reads
//
// Only the entry list, not the issues: `issue: 425`, `id: "…"`, `why: "…"` in
// `expected.mjs`, plus the `KNOWN` lists in the Rust tests that defer the same way.
// Each distinct number is looked up once; the answer is one of
//
//   open      — the entry is doing its job
//   closed    — the fix landed and the row is still failing: either the row is stale
//               or the fix did not do what it claimed, and both need a person
//   missing   — the number names no issue in this repository (renumbered, deleted,
//               or typed wrong)
//
// Exit code is 1 when anything is not `open`, so it can be chained.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KSAV = path.resolve(HERE, "..");
const REPO = "SYKHayyat/ksav";

const asJson = process.argv.includes("--json");

/** Every `issue: N` in the app's expected list, with the rows that name it. */
function fromExpected() {
  const file = path.join(KSAV, "app/test/rules/expected.mjs");
  const text = readFileSync(file, "utf8");
  const out = new Map();
  // Entries are objects of the shape `{ id, issue, why }`; the id may be a template
  // literal with `${doc}` in it, so it is kept verbatim — it is a name, not a key.
  for (const block of text.split(/\n  \{\n/u).slice(1)) {
    const id = /id:\s*(?:"([^"]+)"|`([^`]+)`)/u.exec(block);
    const issue = /issue:\s*(\d+)/u.exec(block);
    if (!id || !issue) continue;
    const n = Number(issue[1]);
    if (!out.has(n)) out.set(n, []);
    out.get(n).push(id[1] ?? id[2]);
  }
  return out;
}

/** The same deferral in the engine: `KNOWN` lists in the Rust tests. */
function fromRust() {
  const out = new Map();
  const files = execFileSync("git", ["ls-files", "engine/tests/*.rs", "engine/src/*.rs"], { cwd: KSAV, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  for (const rel of files) {
    const text = readFileSync(path.join(KSAV, rel), "utf8");
    for (const m of text.matchAll(/\/\/\s*#(\d{2,4})\b/gu)) {
      const n = Number(m[1]);
      if (!out.has(n)) out.set(n, []);
      out.get(n).push(`${rel} (a comment)`);
    }
  }
  return out;
}

const entries = fromExpected();
const rust = fromRust();

/** `gh issue view` for one number, once. */
function look(n) {
  try {
    const said = execFileSync("gh", ["issue", "view", String(n), "--repo", REPO, "--json", "state,title"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const { state, title } = JSON.parse(said);
    return { n, state: state === "OPEN" ? "open" : "closed", title };
  } catch (e) {
    const said = String(e?.stderr ?? e?.message ?? "");
    // "no issues found" is the answer; anything else (no network, no auth) is not, and
    // must not be reported as a missing issue.
    if (/could not resolve|no issues found|not found/iu.test(said)) return { n, state: "missing", title: "" };
    return { n, state: "unknown", title: said.split("\n")[0].slice(0, 120) };
  }
}

const answers = [];
for (const n of [...entries.keys()].sort((a, b) => a - b)) answers.push(look(n));

const rows = answers.map((a) => ({ ...a, entries: entries.get(a.n) ?? [] }));
const bad = rows.filter((r) => r.state !== "open");

if (asJson) {
  console.log(JSON.stringify({ repo: REPO, checked: rows.length, rows }, null, 2));
} else {
  for (const r of rows) {
    const mark = r.state === "open" ? "✓" : r.state === "closed" ? "✗" : r.state === "missing" ? "?" : "…";
    const count = r.entries.length === 1 ? "1 row" : `${r.entries.length} rows`;
    console.log(`${mark} #${r.n} ${r.state.padEnd(7)} ${count}  ${r.title || r.entries[0]}`);
  }
  console.log(
    `\n${rows.length} issues the suite defers to · ${rows.filter((r) => r.state === "open").length} open · ` +
      `${rows.filter((r) => r.state === "closed").length} closed · ${rows.filter((r) => r.state === "missing").length} missing` +
      `${rust.size ? ` · ${rust.size} issue numbers appear in engine comments (not checked)` : ""}`,
  );
  if (bad.length) {
    console.log("\nWhat to do with each:");
    for (const r of bad.filter((x) => x.state === "closed")) {
      console.log(`  #${r.n} is closed. Either the fix landed and these rows are stale — run the fence, delete the entry — or the fix did not do what it said.`);
    }
    for (const r of bad.filter((x) => x.state === "missing")) {
      console.log(`  #${r.n} names no issue here: renumbered, deleted, or mistyped in expected.mjs.`);
    }
  }
}

process.exit(bad.length ? 1 : 0);
