// Rendering the document.
//
// This is one of the two halves of what used to be a single tangled function.
// `runCompile` wrote the document to storage on its way to the renderer, before
// its own try block, so a storage failure stopped the render, was never caught,
// and silently stopped every save after it. Saving lives in `save.ts` now and
// the two never touch. A render is a convenience; a save is the writer's work.

import { bracketAnalysisNow } from "./edits";
import { countCompile, exposeCounters } from "./counters";
import { jobStarted } from "./enginejob";
import { isPanelOpen } from "./panels";
import * as commands from "./commands";
import { troubleSaid } from "./diagnostics";
import { drawDiagnostics, preambleLines, shown } from "./diagview";
import * as docs from "./docs";
import * as parts from "./parts";
import { scan } from "./deferred";
import { noteNamesElsewhere } from "./deferred-editor";
import { t, tf } from "./i18n";
import * as opendocs from "./opendocs";
import { anyPreviewNarrowed, anyPreviewFollowed, applyPreview, drawPagesEverywhere, filePages } from "./preview";
import { docConfig, docConfigFor, settings } from "./settings";
import * as runtime from "./runtime";
import { type AssembledSource, type BuildResult, type CompileResult, type DocConfig, type Engine } from "./api";
import { scanForBackend } from "./scanmemo";
import { docTextOf, lexPassCount, scanMissCount } from "./spans";

// The work counters, registered here because this module already imports both
// sources of the taller counts and `counters.ts` deliberately imports neither
// (see its header: the boundary fence counts the modules that import the
// grammar, and a tally is not a reading of the document). The markup pass was
// `plaintext.ts`'s; it is the engine's `words` service now (#373), so its count
// retired with the module.
exposeCounters({ lex: lexPassCount, scanMiss: scanMissCount });

/** Called after a compile lands, so the shell can refresh what depends on it. */
let afterCompile: () => void = () => {};
export function onAfterCompile(fn: () => void) {
  afterCompile = fn;
}

/** Called when the compile timer fires, so spell-check can ride the same beat. */
let alsoSchedule: () => void = () => {};
export function onSchedule(fn: () => void) {
  alsoSchedule = fn;
}

/**
 * Which compile is the current one.
 *
 * A compile takes 0.4–3 s and the debounce is a quarter of a second, so two are
 * routinely in flight at once. Results used to be applied in arrival order,
 * which means a slow render of older text could land on top of a fast render of
 * newer text and leave the preview showing a page the document no longer says.
 * Every request takes a ticket; only the newest ticket may touch the screen.
 */
let generation = 0;
let timer: number | undefined;
// The compile currently on the wire, so a superseded one can be aborted rather
// than left to hold a server thread and one of the browser's six connections
// until it finishes and its result is thrown away. Only the HTTP backend can act
// on the signal; the wasm worker answers B1 with its queue instead.
let compileAbort: AbortController | null = null;

/**
 * Is the page on screen older than the document?
 *
 * Only ever true under `manual`, and it is the half of that mode that makes it
 * safe to have. A preview that stops updating and does not say so is not a
 * setting, it is a way to read an old page and believe it is current — which is
 * a worse failure than a slow preview, because the writer has no way to notice
 * it. So the flag is part of the mechanism rather than a decoration the shell
 * might have added: `scheduleCompile` sets it at exactly the moment it declines
 * to lay the sefer out.
 */
let stale = false;
let alsoStale: (v: boolean) => void = () => {};

/** Tell the shell when the preview goes stale, and when it stops being. */
export function onStale(fn: (v: boolean) => void) {
  alsoStale = fn;
}

/** Whether the preview is behind the document. */
export function isStale(): boolean {
  return stale;
}

function setStale(v: boolean) {
  if (stale === v) return;
  stale = v;
  alsoStale(v);
}

/**
 * Lay the sefer out now, whatever the setting says.
 *
 * The door `manual` exists for, and it is also the right answer under the other
 * two: *"compile now"* in the middle of a relaxed 1.2-second wait is a thing
 * writers press, and refusing it under `live` because the timer will fire
 * anyway would be a control that behaves differently depending on a setting the
 * writer is not looking at.
 */
export function compileNow() {
  clearTimeout(timer);
  setStale(false);
  void runCompile();
}

/**
 * Is a search that reads the printed page on screen?
 *
 * Both halves matter. A writer whose scope is `source` never pays for the walk,
 * and a writer whose scope includes the preview pays for it only while the find
 * drawer is actually open — a setting is not a subscription.
 */
function searchingThePage(): boolean {
  if ((settings.searchScope ?? "source") === "source") return false;
  return isPanelOpen("find-drawer");
}

/**
 * Discard every layout already scheduled or in flight.
 *
 * Called the instant the preview is handed from one document to another. The
 * document itself changes a few `await`s later — `openDoc` has to reach the
 * store first — so for that window `runCompile`'s own guards both say the
 * outgoing sefer is still the current one, which is true and is exactly the
 * problem: a layout of the document being *left* lands on the pages of the
 * document that has just arrived, and repaints them.
 *
 * Nothing is lost by it. The outgoing document's pages were filed by the
 * hand-over a line earlier, and `openDoc` schedules the incoming document's own
 * layout when it is done.
 */
export function supersedeCompiles() {
  clearTimeout(timer);
  // Past every ticket already taken, so any result still on its way is dropped
  // by the `mine !== generation` guard rather than drawn.
  generation++;
  compileAbort?.abort();
  compileAbort = null;
}

export function scheduleCompile() {
  clearTimeout(timer);
  clearTimeout(quietTimer);
  // `manual` lays nothing out at all: the writer says when. The preview is
  // marked stale in the same breath, because the mode is only honest if the
  // page on screen admits how old it is.
  if (settings.previewDelay === "manual") {
    setStale(true);
    alsoSchedule();
    return;
  }
  // `relaxed` lays a big sefer out once the writer has stopped rather than
  // between every sentence; `live` (the default) keeps a page in step as it is
  // typed. See `previewDelay` in `settings.ts`.
  const delay = settings.previewDelay === "relaxed" ? 1200 : 250;
  timer = window.setTimeout(() => {
    setStale(false);
    void runCompile();
  }, delay);
  alsoSchedule();
}

// ------------------------------------------------------- the unfocused tabs
//
// A document that is not on screen compiles nothing, which is the right answer
// for a laptop with six seforim open and the wrong one for the moment you switch
// back: the pane is a blank rectangle for however long a layout takes.
//
// `preview.ts` holds the pages each document was last seen with, so `keep` — the
// default — needs no compiling at all. `idle` is for the writer who would rather
// spend the CPU and never see a stale page: it lays the other open documents out
// quietly, once the typing has stopped, and files the result where a switch will
// find it. Nothing here touches the status bar, the diagnostics, `lastResult` or
// the compile generation. The writer did not ask for this work and must not be
// shown it.

let quietTimer: number | undefined;
let quietRunning = false;

/** Two seconds after a compile lands — long enough that it is not a pause in
 *  typing, short enough to be done before anybody switches tabs. */
const QUIET_DELAY = 2000;

function scheduleQuiet() {
  clearTimeout(quietTimer);
  if (settings.tabCompile !== "idle") return;
  quietTimer = window.setTimeout(() => void compileUnfocused(), QUIET_DELAY);
}

/**
 * Lay out every open document that is not the focused one. Returns how many
 * produced pages, for the test and for nobody else.
 *
 * The body comes from the **open editor state**, not from storage: a document
 * with unsaved edits is the one case where the two differ, and laying out the
 * saved copy would file pages that do not match what switching back will show.
 * Everything else — page setup, images, fonts — comes from the stored record,
 * because that is where it lives.
 */
export async function compileUnfocused(): Promise<number> {
  const backend = runtime.backend;
  if (!backend || quietRunning || settings.tabCompile !== "idle") return 0;
  const focused = opendocs.focusedId();
  const others = opendocs.openDocs().filter((d) => d.id !== focused);
  if (!others.length) return 0;
  quietRunning = true;
  const startedAt = generation;
  let laid = 0;
  try {
    for (const entry of others) {
      // The writer came back. Everything still queued is work nobody is waiting
      // for, and the foreground compile is waiting behind it.
      if (generation !== startedAt || opendocs.focusedId() !== focused) break;
      // One document whose bound file cannot be read must not stop the other
      // open documents from being laid out behind the writer's back.
      const stored = await docs.getDoc(entry.id).catch(() => null);
      if (!stored) continue;
      // An open record with no state is one no editor has held — the window
      // opened straight into a preview box (#385) — and its newest text is the
      // stored body, which is the same answer `planFor` would get for a document
      // nobody has typed in.
      const text = entry.state ? docTextOf(entry.state.doc) : stored.body;
      const { body } = await planFor(text);
      const res = await backend.compile(
        body,
        docConfigFor(stored.config),
        { ...docs.requestAssets(stored.assets ?? []), parts: await includedParts(body) },
        // Background: this lays out a document nobody is looking at, and on a
        // build with a background lane it must never sit in front of the
        // foreground compile.
        { background: backend.background },
      );
      if (res.pages_svg.length) {
        filePages(entry.id, res.pages_svg, res.pages_hash);
        laid++;
      }
    }
  } catch {
    // silent: a background layout that fails is a background layout that fails. Nobody
    // asked for it, so nobody is told; switching to that document falls back to
    // its kept pages, exactly as `keep` does.
  } finally {
    quietRunning = false;
  }
  return laid;
}

/** The user's document with their own `#let` preamble in front of it.
 *
 *  A document that carries its own custom commands (opened from a file that
 *  embedded them) uses those, so a shared sefer compiles for its reader; an
 *  ordinary local document falls back to the app-wide set.
 *
 *  Returns the line offset as well as the text, because the engine reports
 *  diagnostic lines in the body it was *sent*, and this is the only place that
 *  knows how many lines were put in front of the writer's first one. Working it
 *  out anywhere else would be a second reader of one value. */
function withPreamble(body: string): { body: string; offset: number } {
  // `commands.preambleInForce`, not the expression that used to be inlined here:
  // `main.ts` had a second reader of the same value that consulted only the
  // app-wide set, so a shared sefer compiled with its own commands and
  // autocompleted with yours (B27).
  const { text } = commands.preambleInForce();
  // `preambleLines` measures the trimmed preamble, so the text actually put in
  // front of the body has to be the same trimmed text. Adding the raw preamble
  // left trailing or leading blank lines in the compiled body while the line
  // offset counted only the code, mapping every diagnostic to the wrong line.
  const trimmed = text.trim();
  const pre = trimmed ? trimmed + "\n\n" : "";
  return { body: pre + body, offset: preambleLines(trimmed) };
}

/**
 * How many lines sit in front of the writer's first one in what the engine is
 * sent.
 *
 * A narrowed preview asks: it holds line numbers in the writer's document and
 * the engine answers in the body it was handed, and the two differ by exactly
 * the custom-command preamble. Asked through `withPreamble` rather than computed
 * again, because the preamble in force depends on which document is open — the
 * distinction B27 was about — and a second reader of that is how the two came to
 * disagree the last time.
 */
export function preambleOffset(): number {
  return withPreamble("").offset;
}

/**
 * What the compiler will see, decided once per compile.
 *
 * Three places used to compose this independently — `runCompile`, the
 * unfocused-tab compile and `bodyOnScreen` — each carrying the same two
 * sentences about the speculative heal and the preamble in its own voice. They
 * all ask for a RenderPlan now, and get the same answer for the same text: the
 * healed copy (a document mid-`#הערה[` lays out instead of blanking the preview
 * with an error pointing at end-of-file), the custom-command preamble in front,
 * and the line offset that maps the engine's line numbers back onto the
 * writer's.
 *
 * `healed` is how many repairs the heal made. The status line says so when it
 * is not zero — silently showing a page built from text the writer did not type
 * would be worse than the blank preview this replaces.
 *
 * The law that lets `offset` be a line count at all is one sentence, and it is
 * stated here because this is now the only place that depends on it: **healing
 * never inserts or removes a newline**, so a line the engine reports about the
 * healed copy is the same line in what the writer typed. The test that holds
 * it lives in `diagview.test.mjs` (*healing moves no line*).
 *
 * The export compiles keep composing the writer's own text with
 * `withPreamble` and deliberately do not go through this: an unbalanced
 * document must fail an export with a compile error rather than quietly
 * exporting a repair, and `compile.test.mjs` holds that asymmetry in place.
 */
export type RenderPlan = {
  /** The writer's text, healed if it did not balance, preamble in front. */
  body: string;
  /** Preamble lines in front of the writer's first line. */
  offset: number;
  /** Repairs the speculative heal made — zero when the text balanced. */
  healed: number;
};

/**
 * What the engine says the document will compile as, planned for one text.
 *
 * The bracket analysis is the engine's `brackets analyze` now (#444): which
 * delimiters are unbalanced and where the missing closer belongs is a rule the
 * core owns, so the plan is an **ask** and the compile awaits it. A dropped or
 * refused ask is not an answer about the document: the writer's own text is
 * what goes out, unhealed, and `healed` is zero because no repair was made.
 *
 * `bracketAnalysisNow` also keeps the answer on the shelf, so a synchronous
 * reader of the same text — the print banner, the fold chip — answers with the
 * analysis this compile used rather than asking again.
 */
async function planFor(text: string): Promise<RenderPlan> {
  const answer = await bracketAnalysisNow(text).catch(() => null);
  const problems = answer?.problems ?? [];
  const healed = typeof answer?.healed === "string" ? answer.healed : text;
  return { ...withPreamble(problems.length ? healed : text), healed: problems.length };
}

/**
 * The plan the pages on screen were rendered from.
 *
 * `bodyOnScreen` answers from this once a compile has landed, because both
 * directions of jump ask about a *layout*: a document mid-`#הערה[` is compiled
 * healed and shown healed, and asking where a click landed in anything else —
 * the raw text, or a fresh heal of a document the writer has edited since — is
 * asking about a page that was never drawn. The document id rides along so a
 * switch can never answer a click about the sefer being left; until the
 * arriving document's own compile lands, the fallback below derives, which is
 * all this function ever did.
 */
let lastPlan: { docId: string | null; plan: RenderPlan } | null = null;

/**
 * The text the pages on screen came from, its offset, and its repair count.
 *
 * Async because the fallback is an ask (#444): before this document's own
 * compile has landed, the only honest answer for the current text is the one
 * the engine gives when asked. The landed plan — the answer every click, jump
 * and reveal is about — is still answered from `lastPlan` without a round trip.
 */
export async function bodyOnScreen(): Promise<RenderPlan> {
  if (lastPlan && lastPlan.docId === (runtime.currentDoc?.id ?? null)) return lastPlan.plan;
  return planFor(runtime.docText());
}

/**
 * The body an export is built from: the writer's text with the preamble in
 * front, unhealed.
 *
 * An export deliberately does not go through the speculative heal — an
 * unbalanced document must fail a build rather than quietly write a repair —
 * which is why the emitted view and the jump from an emitted line read this
 * rather than `bodyOnScreen`.
 */
export function exportBody(): { body: string; offset: number } {
  return withPreamble(runtime.docText());
}

export async function runCompile() {
  const backend = runtime.backend;
  if (!backend) return; // still initializing (createBackend not resolved yet)
  // Counted here and not at the debounce: this is the moment the document is
  // actually sent to be laid out, which is what a fence that asks "one compile
  // per burst" means by a compile (`src/counters.ts`).
  countCompile();
  const mine = ++generation;
  // **Which sefer this layout is of.**
  //
  // `generation` says whether a newer compile has started; it cannot say
  // whether the *document* changed under this one, because switching documents
  // does not start a compile — it draws the arriving sefer's kept pages and
  // schedules a fresh layout. So a compile already in flight for the sefer
  // being left would land afterwards and paint its pages over the ones that
  // were just restored, under the new document's name.
  //
  // Measured, on the acceptance run this was found by: a four-page sefer came
  // back correctly and was overwritten a quarter-second later by the one-page
  // layout of the document it had been switched away from.
  const forDoc = runtime.currentDoc?.id ?? null;
  // Abort the compile the last generation left in flight — its result is already
  // destined for the discard pile (`mine !== generation`), so there is no reason
  // to keep paying for it on the wire.
  compileAbort?.abort();
  const abort = new AbortController();
  compileAbort = abort;
  const status = document.getElementById("status")!;
  const diag = document.getElementById("diagnostics")!;
  status.textContent = t("rendering");
  status.className = "";
  const t0 = performance.now();
  const userDoc = runtime.docText();
  // The one derivation of what the compiler will see. `bodyOnScreen` reads this
  // compile's plan once it lands, and nothing downstream re-derives the heal —
  // the three independent recompositions this module used to carry are the
  // RenderPlan's reason for existing.
  let plan: RenderPlan;
  try {
    // The Rust scan is the asynchronous half of the lexer seam. Keep the local
    // scanner as a compatibility fallback for an older server or a temporarily
    // unavailable worker; a missing optimisation must not blank the preview.
    await scanForBackend(backend, userDoc, abort.signal);
    if (mine !== generation || (runtime.currentDoc?.id ?? null) !== forDoc || runtime.docText() !== userDoc) return;
    plan = await planFor(userDoc);
  } catch {
    if (abort.signal.aborted || mine !== generation || (runtime.currentDoc?.id ?? null) !== forDoc || runtime.docText() !== userDoc) return;
    plan = await planFor(userDoc);
  }
  const { body, offset, healed: healedCount } = plan;
  try {
    const res = await backend.compile(body, docConfig(), {
      ...docs.requestAssets(runtime.currentDoc?.assets ?? []),
      parts: await includedParts(body),
      // Only when a preview on screen is following a narrowed source pane. The
      // runs cost a walk over every laid-out frame and a re-parse of the source,
      // and nothing else in the application reads them.
      want_lines: anyPreviewNarrowed(),
      // Only while the notes drawer is on screen. Same bargain, same walk: the
      // markers are read off the layout that has just happened, and a document
      // whose drawer is shut has nothing that would read them.
      want_markers: !!settings.notesPane,
      // The page-text walk feeds the search and the caret follow (#402): a
      // followed preview needs the baseline its line printed at, not a guess
      // from a character share of the whole paper.
      want_text: searchingThePage() || anyPreviewFollowed(),
    }, { signal: abort.signal });
    if (mine !== generation) return; // superseded while we were waiting
    // …and superseded by a *switch*, which is the other way to be stale. A pane
    // stating one document while the editor holds another is the family this
    // application is audited for; the switch has already put the right pages
    // there and scheduled the layout that belongs to them.
    if ((runtime.currentDoc?.id ?? null) !== forDoc) return;
    runtime.setLastResult(res);
    const ms = Math.round(performance.now() - t0);
    // A successful compile is always drawn — even when it produced no pages,
    // which is how an emptied document stops showing the last page it had.
    // A failed one is drawn only if it somehow carried pages, and otherwise the
    // last good page stays on screen as designed.
    const drew = res.ok || res.pages_svg.length > 0;
    if (drew) {
      // Every preview pane, from one compile. See `previewHosts`.
      drawPagesEverywhere(res.pages_svg, res.pages_hash, res.pages_lines, res.pages_text);
      applyPreview();
      // The pages on screen are now this compile's. `bodyOnScreen` answers from
      // the plan until the next one lands, because a click is a question about
      // the page that was drawn, not about the document as it stands this
      // instant. A failed compile leaves the previous pages up and so must
      // leave the previous plan beside them; replacing it here made every click
      // on the stale page ask the engine about the document that failed to
      // lay out.
      lastPlan = { docId: forDoc, plan };
    }
    const errs = res.diagnostics.filter((d) => d.severity === "error");
    if (res.ok && healedCount && !runtime.statusIsHeld()) {
      // Rendered, but not from what is literally on screen. Say which, and how
      // many — silently showing a page built from text the writer did not type
      // would be worse than the blank preview this replaces.
      status.textContent = `⚠ ${tf("previewHealed", healedCount)} · ${ms}ms`;
      status.className = "warn";
    } else if (res.ok) {
      status.textContent = `✓ ${res.pages_svg.length} ${t("pages")} · ${ms}ms`;
      status.className = "ok";
    } else {
      // **An error outranks a hold.** A document that no longer compiles is
      // always the more urgent fact than whatever the slot was holding (#231).
      runtime.releaseStatus();
      status.textContent = `✗ ${t("compileError")}`;
      status.className = "err";
    }
    // …and the news, if there is any, goes back into the slot: an import's report
    // (*"did not come across: pictures"*) is exactly what a routine `✓ 1 page`
    // was erasing, and `rendering…` had the same effect one step earlier. See
    // `holdStatus` in `runtime.ts`.
    runtime.restoreHeldStatus();
    const worst = errs.length ? errs : res.diagnostics;
    // The location goes in front of the message, the raw compiler text goes on
    // the hover, and the whole thing is clickable so it can put the cursor on the
    // line it names. Nothing here rephrases anything: the engine already did,
    // once, for every backend (`engine/src/diagnostics.rs`).
    drawDiagnostics(diag, shown(worst, offset));
    afterCompile();
    scheduleQuiet();
  } catch (e) {
    if (mine !== generation) return;
    const bad = troubleSaid(e, "compile");
    status.textContent = `✗ ${t("networkError")}`;
    status.className = "err";
    diag.textContent = bad.said;
    diag.title = bad.detail; // the machine's own string, one hover away
  }
}

/**
 * A compile that is allowed to be slow, for the things that need real output:
 * the PDF, the assembled Typst source, and exports.
 *
 * The preview asks for SVG only. Regenerating the PDF on every keystroke cost
 * roughly 300 KB of base64 per response that nothing on screen ever read, and
 * the assembled source — the 75 KB prelude plus the document — cost more than
 * the page did. Both are asked for here, where they are actually wanted.
 */
/**
 * A document's body, remembered until the document changes.
 *
 * Included chapters are read on the compile path, which runs on a 250 ms
 * debounce, and reading four chapters out of IndexedDB on every pause in typing
 * is four reads too many. `updated` is the document's own modification stamp, so
 * the memo cannot go stale: a chapter edited in another tab bumps it and the
 * next compile re-reads.
 */
const partMemo = new Map<string, { updated: number; body: string }>();

/**
 * The other documents this one includes, ready for the request.
 *
 * Resolved by *title*, because that is what the writer types — a document's id
 * is a thing nobody has ever seen. Two documents sharing a title is therefore
 * possible, and the newest wins: `library()` is ordered newest first, so the one
 * being worked on is the one that gets included, which is the only answer that
 * is not surprising.
 */
export async function includedParts(body: string): Promise<{ name: string; body: string }[]> {
  // The overwhelmingly common case, and worth not paying for: a document with no
  // inclusions resolves nothing, reads nothing and sends nothing.
  if (!parts.referenced(body).length) return [];
  // Titles to ids, off the in-memory index. This is not a read of anything: the
  // library index is already resident, and it is the *bodies* that live in
  // IndexedDB. Built once per call because a title can be renamed between two,
  // and in one pass — two full scans of the library on a debounced keystroke is
  // exactly the tax this function exists to avoid paying elsewhere.
  const idOf = new Map<string, string>();
  const updatedOf = new Map<string, number>();
  for (const entry of docs.library()) {
    if (!idOf.has(entry.title)) idOf.set(entry.title, entry.id);
    updatedOf.set(entry.id, entry.updated);
  }
  // One read per name the document actually asks for, transitively. The loop
  // this replaced read *every* document in the library — see `collectAsync`.
  const found = await parts.collectAsync(body, async (name) => {
    const id = idOf.get(name);
    if (!id) return null;
    const updated = updatedOf.get(id) ?? 0;
    const had = partMemo.get(id);
    if (had && had.updated === updated) return had.body;
    const doc = await docs.getDoc(id);
    if (!doc) return null;
    rememberPart(id, updated, doc.body);
    return doc.body;
  });
  // …and while every included document is in hand, tell the note lint what they
  // answer for. A note whose prose is filed in a companion document is one pair
  // written across two files, and a lint that reads one file at a time calls the
  // marker dangling and the body an orphan — two red squiggles for a note that is
  // perfectly well formed. This costs nothing: the bodies are already read.
  {
    const defined: string[] = [];
    const referenced: string[] = [];
    for (const part of found) {
      const s = scan(part.body);
      for (const d of s.defs) defined.push(d.name);
      for (const r of s.refs) referenced.push(r.name);
    }
    noteNamesElsewhere({ defined, referenced });
  }
  return found;
}

/**
 * How many chapter bodies to keep.
 *
 * `partMemo` was unbounded and never swept, so it grew to the whole library and
 * stayed there for the life of the tab. Sixteen is more than any real sefer's
 * chapter count reached in one compile and is a cap rather than a policy: the
 * memo exists to make the *next* keystroke cheap, not to be a second copy of the
 * library.
 */
const PART_MEMO_MAX = 16;

function rememberPart(id: string, updated: number, body: string): void {
  // Re-inserting moves it to the back of the insertion order, which is what
  // makes the eviction below least-recently-used rather than arbitrary.
  partMemo.delete(id);
  partMemo.set(id, { updated, body });
  while (partMemo.size > PART_MEMO_MAX) {
    const oldest = partMemo.keys().next();
    if (oldest.done) break;
    partMemo.delete(oldest.value);
  }
}

/**
 * The document as Typst source, for "export .typ" — with no compile behind it.
 *
 * This used to be `compileForExport()` called with `want_pdf` and
 * `want_source`, whose PDF was decoded by nobody and whose layout was the only
 * thing the writer waited for. `assemble_source` runs *before* Typst is
 * invoked; asking for it directly is the difference between a `format!` and a
 * render of a whole sefer. The custom-command preamble and the chapters are
 * resolved exactly as `compileForExport` resolves them, because a `.typ` that
 * opens differently from the document it came out of is not an export.
 */
export async function sourceForExport(compact = false): Promise<AssembledSource | null> {
  const backend = runtime.backend;
  if (!backend) return null;
  const body = withPreamble(runtime.docText()).body;
  try {
    return await backend.assemble(
      body,
      docConfig(),
      {
        ...docs.requestAssets(runtime.currentDoc?.assets ?? []),
        parts: await includedParts(body),
      },
      // #130: `compact` asks for the same document with its prelude beside it
      // rather than inside it. The bytes of the document are otherwise identical
      // — `engine/tests/assemble.rs` lays out both arrangements and compares the
      // text and the pages.
      compact ? { compact: true } : undefined,
    );
  } catch (e) {
    const bad = troubleSaid(e, "compile");
    runtime.setStatus(`${t("networkError")} — ${bad.said}`, "err", bad.detail);
    return null;
  }
}

/**
 * The document printed by its own engine (`engine` in the document settings),
 * through `/build`. The same body, chapters and assets `compileForExport`
 * sends, so the two exports cannot be of different documents.
 */
export async function buildForExport(
  format: "pdf" | "source" = "pdf",
  /** An engine for this export only, over the document's own. */
  engine?: Engine,
  /** Fields that belong to this export, like `strip_nikud`. */
  override?: Partial<DocConfig>,
): Promise<BuildResult | null> {
  const backend = runtime.backend;
  if (!backend) return null;
  const by = engine ?? docConfig().engine ?? "typst";
  const answered = jobStarted(by);
  try {
    const body = withPreamble(runtime.docText()).body;
    const config = { ...docConfig(), ...override, ...(engine ? { engine } : {}) };
    const res = await backend.build(
      body,
      config,
      {
        ...docs.requestAssets(runtime.currentDoc?.assets ?? []),
        parts: await includedParts(body),
      },
      format,
    );
    answered(res);
    return res;
  } catch (e) {
    answered(null);
    const bad = troubleSaid(e, "compile");
    runtime.setStatus(`${t("networkError")} — ${bad.said}`, "err", bad.detail);
    return null;
  }
}

export async function compileForExport(
  /**
   * Fields that belong to *this* export rather than to the document — today
   * only `pdf_pages`, because "just pages 4 to 9" is a thing you decide at the
   * moment of exporting and would be wrong to save into the sefer.
   */
  override?: Partial<DocConfig>,
): Promise<CompileResult | null> {
  const backend = runtime.backend;
  if (!backend) return null;
  try {
    // Assembled once: two document-sized concatenations here where one does,
    // and `includedParts` scans this copy rather than a second one.
    const body = withPreamble(runtime.docText()).body;
    return await backend.compile(body, { ...docConfig(), ...override }, {
      ...docs.requestAssets(runtime.currentDoc?.assets ?? []),
      parts: await includedParts(body),
      want_pdf: true,
      want_source: true,
    });
  } catch (e) {
    const bad = troubleSaid(e, "compile");
    runtime.setStatus(`${t("networkError")} — ${bad.said}`, "err", bad.detail);
    return null;
  }
}

/**
 * Ask the engine for reflowable HTML. Returns null when Typst's HTML backend
 * cannot handle this document — page images are useless for the Word handoff,
 * because a picture is exactly what Word cannot edit.
 *
 * It reports the *reason* and not the outcome, which is the correction. It used
 * to set the status line itself, to "Typst's HTML export failed — exporting page
 * images instead" — a sentence describing what its caller was going to do next.
 * That was true of `exportHtml`, which does fall back, and false of `exportWord`
 * and `copyForWord`, which return without producing anything. So the one route
 * where nothing at all happened was the route that announced a successful export
 * of page images. A layer that knows how a document failed does not know what
 * its caller will do about it; each caller says what it did.
 */
export async function reflowableHtml(
  override?: Partial<DocConfig>,
): Promise<{ html: string | null; why: string }> {
  const backend = runtime.backend;
  if (!backend) return { html: null, why: "" };
  try {
    const body = withPreamble(runtime.docText()).body;
    // No cast: `Backend.compile` already answers `CompileResult`, and writing a
    // smaller one out by hand here made this the one reader of the compile
    // answer that `wire.test.mjs` could not see (`#221`).
    const res: CompileResult = await backend.compile(body, { ...docConfig(), ...override }, {
      ...docs.requestAssets(runtime.currentDoc?.assets ?? []),
      parts: await includedParts(body),
      format: "html",
    });
    // A diagnostic that names a construct the HTML backend *ignored* means the
    // page is missing content the writer wrote — `grid` covers a parallel text
    // (`#מקביל`) and a side-note section (`#עם_הערות_צד`), which come out as an
    // empty body while the response still says ok. Hand back a failure so the
    // caller falls back to page images instead of saving a file with text missing.
    const lost = (res.diagnostics ?? []).find((d) => /\bgrid was ignored during HTML export/.test(d.message ?? ""));
    if (lost) return { html: null, why: lost.message };
    if (res.ok && res.html) return { html: res.html, why: "" };
    return { html: null, why: res.diagnostics?.[0]?.message ?? "" };
  } catch (e) {
    return { html: null, why: troubleSaid(e, "compile").said };
  }
}
