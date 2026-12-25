// The weekly upstream watch for the vendored typst-layout.
//
// `.github/workflows/upstream-watch.yml` runs `.github/scripts/upstream-watch.mjs`
// once a week to answer two questions no push-triggered check can: has
// crates.io released a typst-layout newer than the one we vendored, and has
// typst/typst#5314 — the issue the two patch fixes belong to — been closed?
//
// GitHub Actions is not available on a developer's desk, so what is tested here
// is everything the job's answer is made of: reading the base version out of the
// vendored manifest, deciding what counts as "newer", deciding whether there is
// anything to say, and the whole run against a fake fetch — including that a
// second run does **not** open a second issue while one is still open.
//
// What is not tested, and cannot be from here: the token, the `issues: write`
// permission, the cron trigger and the real crates.io / GitHub responses. Those
// are the parts that have never run.

import { check, ok } from "./harness.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BASE_MANIFEST,
  CRATE,
  MARKER,
  UPSTREAM,
  baseVersion,
  newerVersions,
  parseVersion,
  repoRoot,
  run as watchRun,
  verdict,
} from "../../../.github/scripts/upstream-watch.mjs";

// The script's own idea of the repository root — the directory it is run from in
// the workflow, so the test reads the files the job would read.
const ROOT = repoRoot();

export async function run() {

// ------------------------------------------------ the base version it reads

{
  // The version is not written down twice. The vendored crate's own manifest is
  // what the job reads, so a bump that reaches the crate reaches the watch.
  const vendored = readFileSync(path.join(ROOT, BASE_MANIFEST), "utf8");
  const base = baseVersion(vendored);
  ok(`the vendored ${CRATE} manifest names a version (${base})`, !!base && !!parseVersion(base));

  const lock = readFileSync(path.join(ROOT, "ksav/engine/Cargo.lock"), "utf8");
  const block = lock.split("[[package]]").find((b) => b.includes(`name = "${CRATE}"`)) ?? "";
  ok(
    "the base version is the one the engine's lock file resolves",
    block.includes(`version = "${base}"`),
  );

  check("a manifest for another crate is refused", baseVersion('[package]\nname = "other"\nversion = "1.0.0"\n'), null);
  check("a manifest with no [package] table is refused", baseVersion("version = \"1.0.0\"\n"), null);
}

// ------------------------------------------------ what counts as newer

{
  check("a version is three numbers", parseVersion("0.16.0"), [0, 16, 0]);
  check("a pre-release is not a version this compares", parseVersion("0.16.0-rc1"), null);
  check("an empty string is not a version", parseVersion(""), null);

  const crates = {
    versions: [
      { num: "0.14.0", yanked: false },
      { num: "0.15.0", yanked: false },
      { num: "0.15.1", yanked: true },
      { num: "0.16.0-rc1", yanked: false },
      { num: "0.16.0", yanked: false },
      { num: "0.16.2", yanked: false },
      { num: "0.16.1", yanked: false },
    ],
  };
  check(
    "only released, un-yanked versions above the base are newer",
    newerVersions(crates, "0.15.0"),
    ["0.16.0", "0.16.1", "0.16.2"],
  );
  check("nothing newer than the newest", newerVersions(crates, "0.16.2"), []);
  check("a yanked version is not a version to bump to", newerVersions(crates, "0.15.0").includes("0.15.1"), false);
  check("an empty response has nothing newer", newerVersions({ versions: [] }, "0.15.0"), []);
  check("a missing response has nothing newer", newerVersions(null, "0.15.0"), []);
}

// ------------------------------------------------ what there is to say

{
  const quiet = verdict({ base: "0.15.0", releases: [], upstreamClosed: false });
  check("nothing newer and the issue open says nothing", quiet.needed, false);

  const released = verdict({ base: "0.15.0", releases: ["0.16.0"], upstreamClosed: false });
  check("a newer release is something to say", released.needed, true);
  ok("the title names the new version", released.title.includes("0.16.0"));
  ok("the body carries the marker a second run searches for", released.body.includes(MARKER));
  ok("the body names the issue it came from", released.body.includes(`#${UPSTREAM.issue}`));

  const closed = verdict({ base: "0.15.0", releases: [], upstreamClosed: true });
  check("a closed upstream issue is something to say", closed.needed, true);
  ok("the title names the closed issue", closed.title.includes(`#${UPSTREAM.issue}`));

  const both = verdict({ base: "0.15.0", releases: ["0.16.0", "0.16.1"], upstreamClosed: true });
  ok("both reasons are named", both.reasons.length === 2 && both.title.includes("0.16.1"));
}

// ------------------------------------------------ the run, against a fake API

{
  /**
   * A fetch that answers the three URLs the job asks for and records every
   * request, so the test can see what it would have sent.
   */
  function fake({ crates = { versions: [] }, issue = { state: "open" }, open = [], created } = {}) {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
      calls.push({ url, method: init.method ?? "GET", body: init.body, headers: init.headers ?? {} });
      const json = (value, status = 200) => ({
        ok: status < 400,
        status,
        statusText: "",
        json: async () => value,
      });
      if (url.startsWith("https://crates.io/api/v1/crates/")) return json(crates);
      if (url.includes(`/repos/${UPSTREAM.repo}/issues/${UPSTREAM.issue}`)) return json(issue);
      if (url.includes("/issues?state=open")) return json(open);
      if (url.endsWith("/issues") && init.method === "POST") {
        return json(created ?? { html_url: "https://github.com/x/y/issues/9", number: 9 }, 201);
      }
      return json({ message: "unexpected url" }, 404);
    };
    return { fetchImpl, calls };
  }

  // Not a credential: a marker string, to see it arrive where it should.
  const TOKEN = ["not", "a", "real", "token"].join("-");
  const env = { GITHUB_REPOSITORY: "SYKhayyat/ksav", GITHUB_TOKEN: TOKEN };

  // Nothing to say: no issue, no POST.
  {
    const { fetchImpl, calls } = fake();
    const result = await watchRun({ root: ROOT, env, fetchImpl });
    check("a quiet week opens nothing", result.opened, false);
    ok("and posts nothing", calls.every((c) => c.method === "GET"));
  }

  // A newer version: exactly one issue, with the marker.
  {
    const { fetchImpl, calls } = fake({
      crates: { versions: [{ num: "0.15.0", yanked: false }, { num: "0.16.0", yanked: false }] },
    });
    const result = await watchRun({ root: ROOT, env, fetchImpl });
    check("a newer release opens an issue", result.opened, true);
    const posted = calls.filter((c) => c.method === "POST");
    check("exactly one issue is opened", posted.length, 1);
    const body = JSON.parse(posted[0].body);
    ok("the issue it opens carries the marker", body.body.includes(MARKER));
    ok("and is titled with the new version", body.title.includes("0.16.0"));
    ok(
      "the token is sent as a bearer to the GitHub API, not to crates.io",
      calls
        .filter((c) => c.url.includes("api.github.com"))
        .every((c) => c.headers.Authorization === `Bearer ${TOKEN}`) &&
        calls.filter((c) => c.url.includes("crates.io")).every((c) => !c.headers.Authorization),
    );
  }

  // An issue already open: the same week run twice opens one issue, not two.
  {
    const { fetchImpl, calls } = fake({
      crates: { versions: [{ num: "0.16.0", yanked: false }] },
      open: [{ number: 41, body: `text\n<!-- ${MARKER} -->\nmore`, html_url: "https://github.com/SYKhayyat/ksav/issues/41" }],
    });
    const result = await watchRun({ root: ROOT, env, fetchImpl });
    check("an open issue is not opened again", result.opened, false);
    check("the open one is named", result.existing, 41);
    check("nothing is posted", calls.filter((c) => c.method === "POST").length, 0);
  }

  // A pull request that mentions the marker is not this job's issue.
  {
    const { fetchImpl } = fake({
      crates: { versions: [{ num: "0.16.0", yanked: false }] },
      open: [{ number: 42, pull_request: {}, body: MARKER }],
    });
    const result = await watchRun({ root: ROOT, env, fetchImpl });
    check("a pull request is not the job's open issue", result.opened, true);
  }

  // The upstream issue closed.
  {
    const { fetchImpl } = fake({ issue: { state: "closed" } });
    const result = await watchRun({ root: ROOT, env, fetchImpl });
    check("a closed upstream issue opens an issue", result.opened, true);
    ok("naming the issue", result.title.includes("#5314"));
  }

  // A dry run asks the questions and opens nothing.
  {
    const { fetchImpl, calls } = fake({
      crates: { versions: [{ num: "0.16.0", yanked: false }] },
    });
    const result = await watchRun({ root: ROOT, env, fetchImpl, dryRun: true });
    check("a dry run opens nothing", result.opened, false);
    check("and never posts", calls.filter((c) => c.method === "POST").length, 0);
  }

  // A crates.io answer that is an error must not read as "nothing newer".
  {
    const fetchImpl = async (url) =>
      url.startsWith("https://crates.io/")
        ? { ok: false, status: 503, statusText: "Service Unavailable", json: async () => ({}) }
        : { ok: true, status: 200, json: async () => ({ state: "open" }) };
    let threw = "";
    try {
      await watchRun({ root: ROOT, env, fetchImpl });
    } catch (e) {
      threw = e.message;
    }
    ok("a failing crates.io request fails the job rather than passing quietly", threw.includes("503"));
  }
}

// ------------------------------------------------ the workflow that runs it

{
  const wf = readFileSync(path.join(ROOT, ".github/workflows/upstream-watch.yml"), "utf8");
  const live = wf
    .split(/\r?\n/u)
    .filter((l) => !l.trim().startsWith("#"))
    .join("\n");
  ok("the workflow is on a weekly schedule", /schedule:\s*\n\s*- cron:\s*"\d+ \d+ \* \* [0-7]"/.test(live));
  ok("and can be dispatched by hand", /^\s*workflow_dispatch:/m.test(live));
  ok("it asks for permission to open issues", /permissions:[\s\S]*?issues:\s*write/.test(live));
  ok("it runs the script", live.includes(".github/scripts/upstream-watch.mjs"));
  ok("it hands the job a token", live.includes("secrets.GITHUB_TOKEN"));
}

// The file the overview points a reader at, and whether it still says the
// things the job is built on: the README is the one place the vendoring is
// explained, and a watch job whose README does not exist is a notification with
// no instructions behind it.
{
  const readme = readFileSync(path.join(ROOT, "ksav/engine/vendor/README.md"), "utf8");
  ok("the vendor README names the upstream issue", readme.includes(`typst/typst#${UPSTREAM.issue}`));
  ok("the vendor README says how to re-apply the patch", /Re-applying the patch on a new version/.test(readme));
  ok("the vendor README names the watch", readme.includes("upstream-watch"));
}
}
