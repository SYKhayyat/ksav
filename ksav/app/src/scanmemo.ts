// ------------------------------------------------------------ the scan memo
//
// One shared scan, asked for by lints, preview and export warnings.
//
// The memo used to live beside the contract it serves (`api.ts`); it is its own
// file because it is its own concern: a bounded async cache keyed on the
// backend, with the interesting half being that the shared request belongs to
// the memo and never to its first consumer — a cancelled preview must not abort
// the lints awaiting the same facts.
//
// This file refuses to answer for: the `Backend` contract (api.ts) or what any
// transport does (transports.ts).

import { argsEnd, assertScanText, scan as scanLocal, type Scan } from "./spans";
import type { Backend } from "./api";

/** Shared bounded async scan memo for lints, preview and export warnings. */
const SERVICE_SCAN_CACHE = new WeakMap<object, { text: string; pending: Promise<Scan>; }[]>();
export function scanForBackend(backend: Backend | undefined, text: string, signal?: AbortSignal): Promise<Scan> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  if (!backend || typeof backend.scan !== "function") return Promise.resolve(scanLocal(text));
  let entries = SERVICE_SCAN_CACHE.get(backend);
  if (!entries) { entries = []; SERVICE_SCAN_CACHE.set(backend, entries); }
  const at = entries.findIndex((e) => e.text === text);
  let entry = at < 0 ? undefined : entries.splice(at, 1)[0];
  if (!entry) {
    // The shared request belongs to the memo, never to its first consumer.
    // A cancelled preview must not abort the lints awaiting the same facts.
    const pending = Promise.resolve().then(() => backend.scan(text))
      .then((result) => assertScanText(text, result.scan))
      .catch(() => scanLocal(text));
    entry = { text, pending };
  }
  entries.push(entry);
  if (entries.length > 4) entries.shift();
  if (!signal) return entry.pending;
  const pending = entry.pending;
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(signal.reason ?? new DOMException("Aborted", "AbortError")); };
    const cleanup = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    pending.then((value) => { cleanup(); resolve(value); }, (error) => { cleanup(); reject(error); });
  });
}

// Which other documents this one needs, to be compiled.
//
// A sefer is chapters, and `#כלול("פרק ג")` names one by its title. The engine
// does the splicing (`engine/src/include.rs`); this side's only job is to work
// out *which* documents to put on the request, and to do it without sending the
// whole library on every keystroke — a writer with forty documents open would
// otherwise pay for all forty on every pause in typing.
//
// Pure, and deliberately: "which parts does this need" is a graph walk with a
// cycle in it waiting to happen, and it is much easier to be sure of that here
// than by opening forty documents and looking.

/** One document as the request carries it. */
export interface Part {
  name: string;
  body: string;
}

/**
 * The names a body includes, directly.
 *
 * Whole lines only, and the regex is the same rule the engine applies — a
 * `#כלול` in the middle of a sentence is prose about the command, not the
 * command. The two implementations have to agree, and the cost of them not
 * agreeing is a chapter that the client never sends and the engine then reports
 * as missing.
 *
 * That sentence used to be the whole of the guarantee, and it was not true:
 * `#כלול("")` was a directive naming `""` in Rust and no directive at all here.
 * The corpus is now `engine/tests/fixtures/include-cases.json`, run against this
 * function by `test/parts.test.mjs` and against `include::directive` by
 * `engine/tests/one_want.rs`. Change the corpus, then both readers.
 */
const INCLUDE_NAMES = /(?:כלול|include_part|מקביל|parallel)/;

export function referenced(body: string): string[] {
  // Every compile asks this of the whole document, and a sefer with no
  // inclusions is the ordinary one. One pass for the four command names costs
  // less than splitting the text into lines and running two regular expressions
  // on each line.
  if (!INCLUDE_NAMES.test(body)) return [];
  const out: string[] = [];
  const add = (name: string | undefined) => {
    const n = name?.trim();
    if (n && !out.includes(n)) out.push(n);
  };
  for (const line of body.split("\n")) {
    const m = /^\s*#(?:כלול|include_part)\(\s*(?:"([^"]*)"|'([^']*)')\s*\)\s*$/u.exec(line);
    add(m?.[1] ?? m?.[2]);
  }
  // A parallel text names its other side the same way, and its body has to
  // travel on the request too (#277). Unlike an inclusion directive, which the
  // engine reads as a line, a parallel declaration is a real Typst call and its
  // argument list may wrap across lines. Reading it line by line found no name
  // and sent no right side, and the engine then paired the document with an
  // empty one in silence.
  for (const name of parallelNames(body)) add(name);
  return out;
}

/**
 * The other-side names of the block-level `#מקביל("…", …)` / `#parallel("…",
 * …)` declarations in a body, in order.
 *
 * The call's argument list is read as syntax rather than as a line: quotes and
 * nested parens are respected so a name with a paren in it survives, and a call
 * whose `(` opens on one line may close on another. Only a call that is the
 * whole of its own line is a declaration, as prose about the command is not the
 * command.
 */
function parallelNames(body: string): string[] {
  const out: string[] = [];
  const start = /^[ \t]*#(?:מקביל|parallel)\(/gmu;
  let m: RegExpExecArray | null;
  while ((m = start.exec(body))) {
    const open = m.index + m[0].length - 1;
    const close = argsEnd(body, open + 1);
    if (close < 0) continue;
    // The call must own its line: only whitespace (or a comment) may follow it.
    const lineEnd = body.indexOf("\n", close);
    const rest = body.slice(close + 1, lineEnd < 0 ? body.length : lineEnd);
    if (!/^[ \t]*(?:(\/\/|\/\*).*)?$/u.test(rest)) continue;
    const first = firstStringArg(body.slice(open + 1, close));
    if (first) out.push(first);
  }
  return out;
}

/** The index of the closing quote of the string opening at `at`, or -1. */
function stringEnd(text: string, at: number): number {
  const quote = text[at];
  for (let i = at + 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === quote) return i;
  }
  return -1;
}

/** The first positional argument, when it is a string literal. */
function firstStringArg(args: string): string | null {
  let i = 0;
  while (i < args.length && /\s/u.test(args[i])) i++;
  if (args[i] !== '"' && args[i] !== "'") return null;
  const end = stringEnd(args, i);
  return end < 0 ? null : args.slice(i + 1, end).replace(/\\(["'])/gu, "$1");
}

/**
 * Every document this one needs, following inclusions through inclusions,
 * resolving each name as it is reached.
 *
 * `lookup` returns a body by title, or null. The `seen` set is what makes a
 * cycle terminate here rather than in the engine: a loop is still *reported* by
 * the engine, which can see the whole picture, but this walk must not hang
 * before the request is even built.
 *
 * **There is no depth cap.** `seen` is what terminates the walk — a name is
 * looked up once, so a loop ends here and a chain of any length is followed to
 * its end (#484). A depth cap of 8 here used to drop a chapter three levels
 * below it without saying anything; the engine nests without a cap too, and
 * the only refusal about the graph is the engine's cycle diagnostic.
 *
 * The `lookup` is async, and that is the point. A synchronous `lookup` meant
 * the caller had to have every candidate body in hand before starting — and
 * `includedParts` obliged by reading **the entire library** out of IndexedDB
 * and holding it, bodies and all, for the life of the tab. A document that
 * includes one chapter cost a forty-document library forty round trips on the
 * first compile after a name was typed, and eight megabytes retained to resolve
 * one `#כלול`.
 *
 * The header of this file states the opposite intent — *"to do it without
 * sending the whole library on every keystroke — a writer with forty documents
 * open would otherwise pay for all forty on every pause in typing"*. The
 * *sending* was fixed; the *reading* was not, and the `lookup` callback was
 * already the right shape for it.
 *
 * There was once a sync twin of this walk, and it was deleted: its only caller
 * was a test, and two copies of the visit/cycle logic could diverge in exactly
 * the way the test was supposed to catch. One walk.
 *
 * Serial rather than parallel, deliberately: the walk is depth-first and a
 * chapter's own inclusions are not known until it has been read, so there is
 * nothing to fan out over except at one level, and a store this is competing
 * with is the one the editor saves into.
 */
export async function collectAsync(
  body: string,
  lookup: (name: string) => Promise<string | null>,
): Promise<Part[]> {
  const parts: Part[] = [];
  const seen = new Set<string>();
  const walk = async (text: string): Promise<void> => {
    for (const name of referenced(text)) {
      if (seen.has(name)) continue;
      seen.add(name);
      const found = await lookup(name);
      // A name nothing answers to is *not* dropped from the walk — `seen` still
      // holds it — but nothing is sent for it. The engine reports it, once, with
      // a marker on the page, which is the right place for that message: it is
      // the thing that knows the name could not be resolved.
      if (found === null) continue;
      parts.push({ name, body: found });
      await walk(found);
    }
  };
  await walk(body);
  return parts;
}
