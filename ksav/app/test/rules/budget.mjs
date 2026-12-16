// How much of a population one push measures, and which part of it
// (TEST-STAGES 2 C; TEST-PLAN L2, "the ceiling on what rules find is the set of
// shapes they are read over").
//
// # The problem this replaces
//
// Rules used to say `SKIP = biurim-tos` and mean "too slow to run". That is the
// wrong shape in every direction: the biggest real sefer in the corpus — 587 KB,
// 44% of it by bytes — became the document almost nothing measured, and the
// exclusion was a comment rather than a schedule. The rule was true ("its preview
// takes minutes") and the consequence was a blind spot that grew with the
// document.
//
// # What this is instead
//
// Every document is always measured by the *cheap* half of a rule: one import, one
// compile, the scan and note facts — seconds even for `biurim-tos`. The
// *expensive* half (a preview settled and hashed, a PDF page comparison) runs over
// a deterministic slice of the heavy documents, chosen from the commit id, so the
// whole population is covered within `PARTS` pushes and no single push pays the
// worst case.
//
// Two rules make that honest rather than a quiet sampling:
//
//   1. **a deferral is reported, not silent** — a rule records the documents it
//      did not measure this push and on which rotation they come round, so the log
//      says "biurim-tos: rotation 3 of 4" instead of saying nothing;
//   2. **`KSAV_POPULATION=all` measures everything** — the deep gate runs with it
//      (`node tools/gate.mjs deep`), which is where a slow, whole-population run
//      belongs.
//
// # Rotation, and why by commit
//
// The slice has to be a function of the push and not of the machine, or two
// developers run different halves and a document can hide for weeks on the branch
// nobody is pushing. `git rev-parse --short HEAD` is deterministic, changes on
// every commit, and needs no state: `KSAV_ROTATION=n` overrides it to replay a
// particular slice.
//
// # What this file deliberately does not do
//
// It does not decide a *budget in seconds*, and nothing here measures time. A cost
// class is a size, and sizes are stable; the moment a fence starts asserting
// durations it becomes a flake, which is what `incremental.mjs` exists to argue
// against.

import { execFileSync } from "node:child_process";
import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** Above this, a document's *expensive* checks rotate rather than always run. */
export const HEAVY_BYTES = 64 * 1024;

/** How many pushes the heavy documents are spread over. */
export const PARTS = 4;

/** `cheap` or `heavy`, by the size of the file the row points at. */
export function tierOf(doc) {
  try {
    return statSync(doc.org).size > HEAVY_BYTES ? "heavy" : "cheap";
  } catch {
    return "cheap"; // a row whose file is gone is the corpus fence's finding, not this one's
  }
}

/** The rotation this run is on: from `KSAV_ROTATION`, else the commit. */
export function rotationNow() {
  const forced = Number(process.env.KSAV_ROTATION);
  if (Number.isInteger(forced) && forced >= 0) return forced % PARTS;
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: new URL("../../..", import.meta.url), encoding: "utf8" }).trim();
    return parseInt(sha.replace(/\D/gu, "").slice(0, 8) || "0", 10) % PARTS;
  } catch {
    return 0; // no git, no rotation: measure the first slice and say so
  }
}

/**
 * The documents to run the expensive half over now, and the ones deferred.
 *
 * Cheap documents always run. Heavy ones run when the rotation reaches them, or
 * when `KSAV_POPULATION=all` asks for everything (the deep gate).
 */
export function expensiveNow(docs) {
  const all = process.env.KSAV_POPULATION === "all";
  const rotation = rotationNow();
  const cheap = [];
  const heavy = [];
  for (const doc of docs) (tierOf(doc) === "heavy" ? heavy : cheap).push(doc);
  if (all) return { now: [...cheap, ...heavy], deferred: [], rotation, all };
  const now = [...cheap];
  const deferred = [];
  heavy.forEach((doc, i) => {
    const mine = i % PARTS === rotation;
    (mine ? now : deferred).push(mine ? doc : { ...doc, rotation: (i % PARTS) + 1 });
  });
  return { now, deferred, rotation, all };
}

/** One row a rule records about its own population, so a deferral is visible. */
export function populationNote(who, { now, deferred, rotation, all }) {
  const said = all
    ? `${now.length} documents, the whole population (KSAV_POPULATION=all)`
    : `${now.length} documents measured, ${deferred.length} heavy ones deferred to their rotation`;
  const listed = deferred.length
    ? `; deferred: ${deferred.map((d) => `${d.name} (rotation ${d.rotation} of ${PARTS})`).join(", ")}`
    : "";
  return `${who} · the population measured this push — ${said} (rotation ${rotation + 1} of ${PARTS})${listed}`;
}

// ---------------------------------------------------------------- the heavy lock
//
// One heavy check at a time, across processes.
//
// Every flake this repository has produced came from the same thing: two jobs on
// one machine at once. On 2026-12-15 five corpus documents went red inside a
// browser run because an engine rebuild was linking beside it, and every one of
// them was green when run alone. A rule cannot make itself immune to that, but it
// can stop being the cause: the doors that make a run heavy — opening a browser,
// starting the engine binary, rebuilding either — take this lock first.
//
// It is advisory and it is on disk, because these are processes the gate does not
// own (`node test/rules/x.mjs` beside `node test/mutants.mjs y --apart`). A lock
// whose holder is gone, or is older than `staleMs`, is taken over rather than
// waited on: a killed run must not wedge the next one.

const LOCK = path.join(tmpdir(), "ksav-heavy.lock");

/**
 * How many times this process holds the lock.
 *
 * A rule may need two doors at once — `previewpages` opens a browser (`openApp`)
 * and starts the engine binary (`engineServer`) — and a lock that is not
 * re-entrant deadlocks exactly there: the second door waits for a lock the same
 * process took and will not release until the first door closes. So the lock is
 * taken once per process and counted; the last release removes the file.
 */
let HELD = 0;

/** Give up one hold; the file goes when the count reaches zero. */
function releaseOnce() {
  HELD = Math.max(0, HELD - 1);
  if (HELD === 0) {
    try {
      unlinkSync(LOCK);
    } catch {
      /* taken over: their lock now */
    }
  }
}

/** Whether a process id is still running. */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Sleep without yielding, for a caller that cannot await. */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * The same lock for a synchronous caller: a mutant's rebuild runs
 * `execFileSync`, so it cannot await and must not skip the lock.
 */
export function takeHeavySync({ what = "a rebuild", waitMs = 25 * 60_000, staleMs = 40 * 60_000 } = {}) {
  const started = Date.now();
  for (;;) {
    try {
      const fd = openSync(LOCK, "wx");
      writeSync(fd, `${process.pid} ${what}`);
      closeSync(fd);
      HELD++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        releaseOnce();
      };
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
      // Same process, second door: do not wait on ourselves.
      if (HELD > 0) {
        HELD++;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          releaseOnce();
        };
      }
      let holder = "";
      let age = 0;
      try {
        holder = readFileSync(LOCK, "utf8").trim();
        age = Date.now() - statSync(LOCK).mtimeMs;
      } catch {
        continue;
      }
      const pid = Number(holder.split(" ")[0]);
      if (!alive(pid) || age > staleMs) {
        try {
          unlinkSync(LOCK);
        } catch {
          /* racing another taker: try again */
        }
        continue;
      }
      if (Date.now() - started > waitMs) {
        throw new Error(`${what} waited ${Math.round(waitMs / 60_000)} minutes for the heavy lock, held by "${holder}"`);
      }
      sleepSync(2000);
    }
  }
}

/**
 * Take the heavy lock, and return the function that releases it.
 *
 * Waiting is bounded: past `waitMs` this throws rather than hanging a CI job
 * behind a lock nobody will release — a timeout names the lock it waited on,
 * which is a finding, and silence is not.
 */
export async function takeHeavy({ what = "a heavy check", waitMs = Number(process.env.KSAV_HEAVY_WAIT_MS ?? 2 * 60_000), staleMs = 40 * 60_000 } = {}) {
  // Two minutes, not twenty-five: a person who starts a fence beside a running gate
  // gets a sentence naming the holder and a turn back, instead of a quarter of an hour
  // spent not knowing (measured 2026-12-15 — a rule waited 25 minutes and then threw).
  // The gate itself passes a longer wait, because it *means* to queue.
  const started = Date.now();
  for (;;) {
    try {
      const fd = openSync(LOCK, "wx");
      writeSync(fd, `${process.pid} ${what}`);
      closeSync(fd);
      HELD++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        releaseOnce();
      };
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
      // Already holding it: a second door in this process must not wait on itself.
      if (HELD > 0) {
        HELD++;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          releaseOnce();
        };
      }
      let holder = "";
      let age = 0;
      try {
        holder = readFileSync(LOCK, "utf8").trim();
        age = Date.now() - statSync(LOCK).mtimeMs;
      } catch {
        continue; // released between the read and the stat: try again
      }
      const pid = Number(holder.split(" ")[0]);
      if (!alive(pid) || age > staleMs) {
        try {
          unlinkSync(LOCK);
        } catch {
          /* racing another taker: loop and try again */
        }
        continue;
      }
      if (Date.now() - started > waitMs) {
        throw new Error(`${what} waited ${Math.round(waitMs / 60_000)} minutes for the heavy lock, held by "${holder}"`);
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
