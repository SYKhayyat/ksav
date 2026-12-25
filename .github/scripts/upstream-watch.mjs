// Weekly watch on the vendored typst-layout: has upstream moved, and has the
// issue been closed?
//
// Ksav carries a patched `typst-layout` (Ksav #386 and #387, upstream
// typst/typst#5314 — see `ksav/engine/vendor/README.md`). A patch carried
// quietly is a patch carried forever: nobody re-reads a vendor directory, and
// the day upstream ships a release with the fix in it, or the day the tracker
// issue closes, is exactly the day the reason for the copy has to be looked at
// again. Nothing in a push-triggered workflow can notice either event, because
// neither happens in this repository.
//
// So this runs on a schedule, asks two questions, and opens **one** issue here
// when either answer is "yes" — not a second one while one is still open.
//
//   node .github/scripts/upstream-watch.mjs            ask and open
//   node .github/scripts/upstream-watch.mjs --dry-run  ask and print only
//
// Reads nothing but the vendored crate's `Cargo.toml` (the base version) and
// two public HTTP APIs. The decisions are pure functions so that
// `ksav/app/test/upstream-watch.test.mjs` can test them without a network.
//
// # What is unverified here
//
// This has never run on GitHub Actions: the token, the `issues: write`
// permission and the schedule are written from the documentation and only the
// pure logic and the fake-fetch path are covered by the test.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The crate the repository vendors. */
export const CRATE = "typst-layout";

/** The upstream tracker issue the two vendored fixes belong to. */
export const UPSTREAM = { repo: "typst/typst", issue: 5314 };

/** The vendored copy's manifest: one source of truth for the base version. */
export const BASE_MANIFEST = "ksav/engine/vendor/typst-layout/Cargo.toml";

/**
 * The string that marks an issue as this job's. Searched in the open issues so
 * that a second run finds the first one and stays quiet.
 */
export const MARKER = "upstream-watch: typst-layout";

const UA = "ksav-upstream-watch (https://github.com/SYKhayyat/ksav)";

/** The repository root, from this file two directories down. */
export function repoRoot(from = import.meta.url) {
  return path.resolve(path.dirname(fileURLToPath(from)), "..", "..");
}

/**
 * The base version the vendored copy carries — upstream's own, read off the
 * crate's `[package]` table so it cannot drift from what cargo resolves.
 */
export function baseVersion(manifestText) {
  const head = manifestText
    .split("[package]")
    .at(1)
    ?.split("\n[")
    .at(0);
  if (!head) return null;
  const name = /^name = "([^"]+)"$/m.exec(head)?.[1];
  const version = /^version = "([^"]+)"$/m.exec(head)?.[1];
  if (name !== CRATE || !version) return null;
  return version;
}

/** `"1.2.3"` → `[1, 2, 3]`; anything that is not three numbers is `null`. */
export function parseVersion(text) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(text).trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

/**
 * Every released version of the crate that is newer than `base`, oldest first.
 *
 * Yanked releases are not "newer": a yanked crate is not one to bump to, and
 * naming it would send the reader to a version cargo refuses to resolve.
 * Pre-releases (`0.16.0-rc1`) are skipped for the same reason — they are not a
 * release, and their names do not compare in three numbers.
 */
export function newerVersions(cratesJson, base) {
  const want = parseVersion(base);
  if (!want) return [];
  const out = [];
  for (const v of cratesJson?.versions ?? []) {
    if (v?.yanked) continue;
    const got = parseVersion(v?.num);
    if (!got) continue;
    if (compare(got, want) > 0) out.push(v.num);
  }
  return out.sort((a, b) => compare(parseVersion(a), parseVersion(b)));
}

/**
 * Is there anything to say, and what?
 *
 * Two independent reasons, either one enough. The issue title is stable for
 * each reason so a reader can tell which one fired.
 */
export function verdict({ base, releases, upstreamClosed }) {
  const reasons = [];
  if (releases?.length) {
    reasons.push(
      `crates.io has ${CRATE} ${releases.join(", ")}, newer than the vendored base ${base}`,
    );
  }
  if (upstreamClosed) {
    reasons.push(`${UPSTREAM.repo}#${UPSTREAM.issue} (the upstream issue for the patch) is closed`);
  }
  if (!reasons.length) return { needed: false, reasons, title: "", body: "" };

  const title = releases?.length
    ? `typst-layout ${releases.at(-1)} is out; the vendored copy is still ${base}`
    : `typst/typst#${UPSTREAM.issue} is closed; the vendored typst-layout patch may be upstream now`;

  const body = [
    `<!-- ${MARKER} -->`,
    "",
    "The weekly upstream watch found something a person should look at:",
    "",
    ...reasons.map((r) => `- ${r}`),
    "",
    "What this means for the vendored `typst-layout`",
    "------------------------------------------------",
    "",
    `Ksav compiles a patched copy of ${CRATE} ${base} under \`ksav/engine/vendor/typst-layout\` —`,
    "the fixes for #386 and #387, carried as `ksav/engine/vendor/typst-layout.patch` while",
    `upstream (${UPSTREAM.repo}#${UPSTREAM.issue}) has neither in a release.`,
    "",
    "What to do, in `ksav/engine/vendor/README.md` (\"Re-applying the patch on a new version\"):",
    "",
    "1. Fetch the pristine new crate and replace the vendored copy with it.",
    "2. Re-apply `typst-layout.patch` in it and regenerate the patch file.",
    "3. Move the version in all three lock files (`ksav/engine`, `ksav/wasm`,",
    "   `ksav/app/src-tauri`) and in the engine's `typst-layout` requirement.",
    "4. Run the three engine test targets `vendored_layout`, `heading_notes` and",
    "   `footnote_relayout` in `ksav/engine`; the first of them fails until all of the",
    "   above agree.",
    "",
    "If upstream has the fix in the new release, remove the patch instead: drop the",
    "`[patch.crates-io]` blocks, delete the vendor directory, the patch file, the",
    "guard test and this watch. The two regression tests stay.",
    "",
    "_Opened by `.github/workflows/upstream-watch.yml`; close it when the decision is made._",
  ].join("\n");

  return { needed: true, reasons, title, body };
}

/** A `fetch` that answers JSON and throws on anything that is not 2xx. */
async function getJson(fetchImpl, url, headers) {
  const res = await fetchImpl(url, { headers });
  if (!res.ok) {
    throw new Error(`${url} answered ${res.status} ${res.statusText ?? ""}`.trim());
  }
  return res.json();
}

/**
 * Run the check. Returns what happened so the caller (and the test) can assert
 * on it; `openIssue` is the only side effect on GitHub.
 */
export async function run({
  root = repoRoot(),
  env = process.env,
  fetchImpl = globalThis.fetch,
  log = () => {},
  dryRun = false,
} = {}) {
  const manifest = readFileSync(path.join(root, BASE_MANIFEST), "utf8");
  const base = baseVersion(manifest);
  if (!base) {
    throw new Error(`${BASE_MANIFEST} does not name a ${CRATE} version`);
  }

  const gh = { Accept: "application/vnd.github+json", "User-Agent": UA };
  if (env.GITHUB_TOKEN) gh.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
  const api = env.GITHUB_API_URL ?? "https://api.github.com";

  const crates = await getJson(
    fetchImpl,
    `https://crates.io/api/v1/crates/${CRATE}/versions`,
    { "User-Agent": UA, Accept: "application/json" },
  );
  const issue = await getJson(fetchImpl, `${api}/repos/${UPSTREAM.repo}/issues/${UPSTREAM.issue}`, gh);

  const releases = newerVersions(crates, base);
  const upstreamClosed = issue?.state === "closed";
  const said = verdict({ base, releases, upstreamClosed });
  log(
    `${CRATE} base ${base}; newer on crates.io: ${releases.join(", ") || "none"}; ` +
      `${UPSTREAM.repo}#${UPSTREAM.issue}: ${issue?.state ?? "unknown"}`,
  );
  if (!said.needed) return { base, releases, upstreamClosed, opened: false, reasons: [] };

  const repo = env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("GITHUB_REPOSITORY is not set; nowhere to open an issue");
  if (dryRun) {
    log(`would open: ${said.title}`);
    return { base, releases, upstreamClosed, opened: false, dryRun: true, ...said };
  }

  // One issue, not a queue of them: an open issue carrying the marker is this
  // job's own previous run and it is still waiting for a person.
  const open = await getJson(fetchImpl, `${api}/repos/${repo}/issues?state=open&per_page=100`, gh);
  const existing = (Array.isArray(open) ? open : []).find(
    (i) => !i.pull_request && (i.body ?? "").includes(MARKER),
  );
  if (existing) {
    log(`already open: ${existing.html_url ?? existing.number}`);
    return { base, releases, upstreamClosed, opened: false, existing: existing.number, ...said };
  }

  const res = await fetchImpl(`${api}/repos/${repo}/issues`, {
    method: "POST",
    headers: { ...gh, "Content-Type": "application/json" },
    body: JSON.stringify({ title: said.title, body: said.body }),
  });
  if (!res.ok) {
    throw new Error(`opening the issue answered ${res.status} ${res.statusText ?? ""}`.trim());
  }
  const created = await res.json();
  log(`opened ${created.html_url ?? created.number}`);
  return { base, releases, upstreamClosed, opened: true, url: created.html_url, ...said };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dryRun = process.argv.includes("--dry-run");
  run({ dryRun }).catch((err) => {
    console.error(`upstream-watch: ${err.message}`);
    process.exitCode = 1;
  });
}
