// What happens when a command reaches the document — asked of the engine,
// performed here.
//
// # Why this module exists
//
// Insertion is the path this repository has paid the most for. 384 of 1,026 UI
// insertions once produced uncompilable Typst; the fix was a generated grid that
// compiles every legal one. Then the *decision* — is this legal here, does it
// continue a series, is it a note and therefore a layout rather than a string,
// where does the caret land — was TypeScript in `insert.ts`, and it is the
// engine's `insertedit` service now (#444): `plan` answers refuse / note / edit
// / rewrite, `tiered-note` writes the tiered note call in the document's
// language, `doc-lang` says which language that is and `command-of` names the
// command a snippet begins with.
//
// What is left here is the view's half — **the** insertion path every toolbar
// button, menu entry, palette row, key binding and snippet expansion ends in,
// and the plumbing that is the view's and not the document's:
//
//  - `snippetTab` and the snippet map are the writer's own settings;
//  - `insertCommand` looks a command up in the registry the engine served
//    (`runtime.commandByName`) — a lookup, not a rule;
//  - `dirLang` is the page setup: the tiebreak a document with no letters in it
//    has stated and the text cannot;
//  - `wireInsert` is the shell's (`main.ts`): the macro recorder and the note
//    chooser's own apply.
//
// # The split
//
// `insertSnippet` returns whether anything went in, and it is `async` now
// because the answer is the engine's: the three callers that follow it with
// `scheduleCompile()` await it, because a refusal is a `setStatus(…, "warn")`
// and a compile that had nothing to compile overwrites it with `✓ 3 עמ׳` a few
// milliseconds later.

import type { EditorView } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import type { InsertEditAnswer } from "./api";
import type { NotePick } from "./channels";
import { insertEdit, remembered, rememberedNow } from "./edits";
import { beginEdit } from "./editgate";
import { inSeries, resequenceAt } from "./numbering";
import * as runtime from "./runtime";
import { editDoc, setStatus } from "./runtime";
import { voidAction } from "./asyncaction";
import { docConfig, settings } from "./settings";
import { docTextOf } from "./spans";
import { t, tf } from "./i18n";
import { translated } from "./mode";
import { noteFor } from "./notes";

// # The wiring
//
// What the insertion path cannot answer stays in the shell: whether the macro
// recorder is listening, and the notes chooser's own apply. They arrive as one
// registered object — same contract as the chrome's `ChromeWiring` and the
// palette's `PaletteWiring` — registered by main's boot in `installHooks`.

export interface InsertWiring {
  /** Tell the macro recorder a snippet was inserted with no action behind it. */
  noteSnippet(raw: string): void;
  /** Hand a note pick to the chooser's apply — the one place that runs it. */
  applyNotePick(
    pick: NotePick,
    sel?: { to?: number; text?: string; marker?: string },
  ): void | Promise<void>;
  /** From the note just made, back to its marker; false when there is none. */
  returnFromNote(v: EditorView): boolean;
}

let insertWired: InsertWiring | undefined;

/** Register the insertion wiring. Called once, from main.ts's boot. */
export function wireInsert(w: InsertWiring): void {
  insertWired = w;
}

/** The wiring, registered at boot. */
export const insertWiring = (): InsertWiring => {
  if (!insertWired) throw new Error("wireInsert was never called: the insertion wiring is missing");
  return insertWired;
};

// ---------------------------------------------------------------- the language

/**
 * What the page direction says the document is.
 *
 * Not an answer to "what language is this document" — that is `docLang`, and it
 * asks the text. This is the *tiebreak* the text cannot supply: a document with
 * no letters in it has said nothing, and the direction is then the only thing
 * the writer has stated. Passed into the pure modules, which know about text
 * and deliberately nothing about page setup.
 */
export function dirLang(): "he" | "en" {
  return docConfig().dir === "ltr" ? "en" : "he";
}

function langOf(answer: InsertEditAnswer | null): "he" | "en" | null {
  return answer?.lang === "he" || answer?.lang === "en" ? answer.lang : null;
}

/** The `doc-lang` ask itself. */
function askDocLang(doc: string, pos: number): Promise<InsertEditAnswer> {
  return insertEdit(doc, "doc-lang", { pos, whenSilent: dirLang() });
}

/**
 * The language a generated command is written in: the document's, never the
 * interface's. Three surfaces asked this the same way and a fourth arrived with
 * the deferred markers, so it is a function now.
 *
 * The answer is the engine's `insertedit doc-lang` — the call the caret sits
 * inside, then the majority of its commands, then the majority of its letters.
 * This is a synchronous question on a dozen call sites (a menu label, a ribbon
 * tooltip, a generated command name), so it reads the engine's last answer for
 * this caret (`edits.remembered`) and asks once when it has none; until the
 * answer lands the page direction answers, which is the same tiebreak the
 * engine was given as `whenSilent`.
 */
export function docLang(): "he" | "en" {
  const v = runtime.view;
  if (!v) return dirLang();
  return docLangAt(docTextOf(v.state.doc), v.state.selection.main.from);
}

/**
 * The language a command written at `pos` of `doc` should be spelt in.
 *
 * The same question `docLang` asks, for a caller that holds the text and the
 * offset rather than the editor's caret — the note scaffolding builder writes
 * its lines for a note body that may not be where the caret is. Shelf read for
 * the same reason: the callers are synchronous.
 */
export function docLangAt(doc: string, pos: number): "he" | "en" {
  // `dirLang()` is part of the question: it is the `whenSilent` the engine was
  // given, and a document with no letters in it is answered by that tiebreak.
  const answer = remembered<InsertEditAnswer>(`doc-lang:${pos}:${dirLang()}`, doc, () =>
    askDocLang(doc, pos),
  );
  return langOf(answer) ?? dirLang();
}

/**
 * The shelf key for `insertedit plan` at a range.
 *
 * The key must name the whole question, and the answer depends on the snippet
 * itself (a footnote and an endnote at the same from/to are different asks)
 * and on `dirLang()` (the `whenSilent` tiebreak). A key of just `<from>:<to>`
 * answered a second snippet from the first one's shelf slot.
 */
function snippetKey(from: number, to: number, snippet: string): string {
  return `insertedit:snippet:${JSON.stringify([from, to, snippet, dirLang()])}`;
}

/**
 * The snippet as it should be written at a range, for a caller that cannot wait.
 *
 * Mode, language, translation and the separators a splice needs are the
 * engine's `insertedit plan` (#444); this is the shelf's reading of it, for the
 * note path, which builds its marker from a pure function. A miss answers the
 * snippet untouched, and the answer that lands redraws what reads it.
 */
export function snippetAt(doc: string, from: number, to: number, snippet: string): string {
  const answer = remembered<InsertEditAnswer>(snippetKey(from, to, snippet), doc, () =>
    insertEdit(doc, "plan", { pos: from, to, snippet, whenSilent: dirLang() }),
  );
  const result = answer?.result;
  return result && result.kind === "edit" ? result.text : snippet;
}

/**
 * `snippetAt`, awaited, and kept on the shelf for the reader that cannot wait.
 *
 * The note path writes its marker through a pure function (`notes.applyPick`) —
 * one string in, one string out — so it cannot wait for the engine. A note
 * marker written while the answer is still out is the raw, untranslated,
 * unseparated snippet for one frame (the caret already moved and the document
 * already holds it). The note's own producer can wait, so it asks here first
 * and `snippetAt` then reads the engine's answer instead of its fallback.
 *
 * Same key, same text, same snippet (`snippetKey`): the shelf answer belongs to
 * this very question.
 */
export async function snippetAtNow(doc: string, from: number, to: number, snippet: string): Promise<string> {
  try {
    const answer = await rememberedNow<InsertEditAnswer>(snippetKey(from, to, snippet), doc, () =>
      insertEdit(doc, "plan", { pos: from, to, snippet, whenSilent: dirLang() }),
    );
    const result = answer?.result;
    return result && result.kind === "edit" ? result.text : snippet;
  } catch (e) {
    // A dropped ask writes the marker as the pure function spelt it: no answer
    // is no transformation, which is the same fallback the shelf read uses.
    console.warn("ksav: the insertion plan did not answer", e);
    return snippet;
  }
}

// ---------------------------------------------------------------- the command

/**
 * The command a snippet inserts, for a description — `#הדגשה[|]` reads as
 * `#הדגשה`.
 *
 * The engine's `insertedit command-of` reads it, which allows a bare name by
 * putting the `#` in front of it (#304). A synchronous reader (a macro's
 * description in a list), so it is the shelf's: the answer for this snippet's
 * text when it has landed, and no name until it does — a description that falls
 * back to the snippet's first words is a description, not a guess at a command.
 */
export function commandOf(snippet: string): string | null {
  const answer = remembered<InsertEditAnswer>("command-of", snippet, () =>
    insertEdit(snippet, "command-of", { snippet }),
  );
  return answer?.command ?? null;
}

// ---------------------------------------------------------------- the insertion

/**
 * Commands whose caret-marked snippet is written synchronously at an empty
 * caret. Each is a plain insertion in both spellings; anything that has to be
 * refused, wrapped around a selection or rewritten still goes to the plan.
 */
const SYNC_SNIPPET_ROOTS = new Set([
  "הדגשה",
  "bold",
  "נטוי",
  "italic",
  "רשימה",
  "bullets",
  "ממוספרת",
  "numbered",
  "טבלה",
  "mktable",
  "כותרת1",
  "h1",
  "כותרת2",
  "h2",
  "כותרת3",
  "h3",
  "שער",
  "title",
]);

/** A note pick from the engine's answer, or null when it is not one. */
function pickOf(raw: Record<string, unknown> | undefined): NotePick | null {
  if (!raw) return null;
  const dest = raw.dest;
  if (typeof dest !== "string") return null;
  const region = raw.region;
  return { dest: dest as NotePick["dest"], region: typeof region === "string" ? region : null };
}

/**
 * Write a snippet at the caret. **The** insertion path — every toolbar button,
 * menu entry, palette row, key binding and snippet expansion ends up here.
 *
 * The four answers are the engine's (`insertedit plan`):
 *
 *  - `refuse`  — an i18n key. `#פריט` outside a list is not a typo to be
 *                corrected silently; the writer is told why.
 *  - `note`    — this snippet is a note, and a note is a layout: the chooser's
 *                own producer writes the scaffolding a layout needs and honours
 *                `deferNoteBodies`.
 *  - `rewrite` — the whole document, because what the writer asked for is not a
 *                splice (`make a real list` over paragraphs, alignment).
 *  - `edit`    — the text to splice and where the caret goes; a siman added in
 *                the middle renumbers the run after it (`resequenceAt`), which
 *                is the numbering service's answer.
 *
 * **Returns whether anything went in**, and the callers that follow it with
 * `scheduleCompile()` await it: a refusal must not be wiped by a compile.
 */
export async function insertSnippet(rawSnippet: string): Promise<boolean> {
  // The whole snippet — its plan, a note's scaffolding, its renumbering — is
  // one engine edit, so a key the writer presses while it is out waits for it
  // (`editgate.ts`). A command is one press: the next keystroke belongs after
  // it, never before.
  const end = beginEdit();
  try {
    return await insertSnippetNow(rawSnippet);
  } catch (e) {
    // A dropped request writes nothing, says so in the console, and releases the
    // keys the writer pressed while it was out. It must not reach the unhandled
    // rejection handler, which is a crash panel over a document that is fine.
    console.warn("ksav: the insertion did not answer", e);
    return false;
  } finally {
    end();
  }
}

async function insertSnippetNow(rawSnippet: string): Promise<boolean> {
  // Recorded here rather than at each of the toolbar's, the Insert menu's and
  // the palette's call sites, because "a command reached the document" is one
  // event. The recorder and the replay counter stay main-held (the macros' own
  // region, wave 7), so the gate rides along with the wiring.
  insertWiring().noteSnippet(rawSnippet);
  const v = runtime.view;
  if (!v) return false;
  const first = v.state.selection.main;

  // A note is a layout, and the pure rules already know one when they see it
  // (`notes.noteFor`). Answering that here — before the engine's plan is
  // awaited — is what makes the marker exist by the time the writer's next
  // keystroke arrives: with the round trip in front of it, typing after the
  // footnote key landed in the prose.
  // Pressing the plain note key again, inside the note it just made, goes back
  // to the marker. A note-on-a-note key is a different action and must write
  // the nested note, not step out of the outer one.
  const plainNote = /^#(?:הערה|fnote|הערה_א|tier1)\s*[[(]/u.test(rawSnippet.trim());
  const known = noteFor(rawSnippet);
  if (known) {
    if (plainNote && insertWiring().returnFromNote(v)) return true;
    const text = v.state.sliceDoc(first.from, first.to);
    await insertWiring().applyNotePick(known.pick, { to: first.to, text, marker: known.marker });
    return true;
  }

  // A plain command with its caret marker, pressed with nothing selected, is
  // its own insertion: the snippet's translation is the same pure rule the
  // plan uses. Writing it now rather than after the round trip is what lets
  // the writer type the first item of a list immediately — the words used to
  // arrive before the list did and ended up outside it. Selections (which are
  // wrapped), series and refusals still go through the plan.
  const root = /^#([A-Za-zא-ת_][\wא-ת]*)/u.exec(rawSnippet.trim());
  if (root && SYNC_SNIPPET_ROOTS.has(root[1]) && first.empty) {
    const spelled = translated(rawSnippet, dirLang());
    const pipe = spelled.indexOf("|");
    if (pipe >= 0) {
      const insert = spelled.slice(0, pipe) + spelled.slice(pipe + 1);
      v.dispatch({
        changes: { from: first.from, to: first.from, insert },
        selection: { anchor: first.from + pipe },
        // One press, one step: the command inserted here must not join the
        // typing before it in the undo history (or Undo takes both).
        annotations: isolateHistory.of("full"),
      });
      v.focus();
      // The ribbon follows the caret, and this insertion did not pass through
      // the structure helper that redraws it; ask for the redraw on the frame.
      requestAnimationFrame(() => {
        // A chunk that will not load is a failure worth saying, not a silent
        // unhandled rejection; `voidAction` reports it through the status line.
        voidAction("general", () => import("./contextbar").then((m) => m.updateContextBar()));
      });
      return true;
    }
  }

  const plan = async (
    from: number,
    to: number,
    selText: string,
    doc: string,
    attempt: number,
  ): Promise<boolean> => {
    let answer: InsertEditAnswer;
    try {
      answer = await insertEdit(doc, "plan", {
        pos: from,
        to,
        selText,
        snippet: rawSnippet,
        whenSilent: dirLang(),
      });
    } catch (e) {
      // A dropped ask writes nothing and says so on the console; a refusal is
      // the engine's answer and has its own sentence on the status line.
      console.warn("ksav: the insertion plan did not answer", e);
      return false;
    }
    // The writer kept typing while the answer was on its way. The plan is about
    // the text and selection it was asked over, so it is not spliced onto text
    // it has never seen — instead the plan is asked again for what the writer
    // is actually looking at, with the run they just typed as the selection.
    // Pressing bold and typing the word is one gesture, and it must not come
    // out as an unformatted word.
    const now = docTextOf(v.state.doc);
    if (now !== doc) {
      if (attempt >= 4) return false;
      const changed = changedSelection(doc, now, from, to, v);
      return plan(changed.from, changed.to, changed.text, now, attempt + 1);
    }
    const result = answer.result;
    if (!result) return false;
    if (result.kind === "refuse") {
      setStatus(t(result.reason), "warn");
      return false;
    }
    if (result.kind === "note") {
      // The note key again, in the note it just made: back to the marker.
      if (plainNote && insertWiring().returnFromNote(v)) return true;
      const pick = pickOf(result.pick);
      if (!pick) return false;
      // Awaited: the note's producer asks the engine what the marker becomes at
      // the caret before writing it, so the document never holds the raw marker
      // for a frame (`snippetAtNow`).
      await insertWiring().applyNotePick(pick, { to, text: selText, marker: result.marker });
      return true;
    }
    if (result.kind === "rewrite") {
      editDoc(result.text, result.caret);
      v.focus();
      return true;
    }
    // A siman or a se'if added in the middle leaves every one after it holding
    // the wrong number, because a siman's number is written in the source by
    // hand — that is what a siman *is* — where a list's numbers are Typst's and
    // renumber for free. One transaction, so it is one undo.
    if (inSeries(rawSnippet)) {
      const inserted = doc.slice(0, from) + result.text + doc.slice(to);
      const done = await resequenceAt(inserted, from + result.cursor);
      // Typed into while the answer was on its way: the text it renumbered is gone.
      if (docTextOf(v.state.doc) !== doc) return false;
      if (done.changed) {
        editDoc(done.text, done.caret);
        if (done.changed > 1) setStatus(tf("renumbered", done.changed), "ok");
        v.focus();
        return true;
      }
    }
    // A command pressed over a selection keeps that selection wrapped: the
    // writer pressed bold on a word and types over it, so the next keystroke
    // replaces the word inside the command rather than appending to it.
    let anchor = from + result.cursor;
    let head = anchor;
    if (to > from && selText) {
      const at = result.text.indexOf(selText);
      if (at >= 0 && result.text.indexOf(selText, at + 1) < 0) {
        anchor = from + at;
        head = anchor + selText.length;
      }
    }
    v.dispatch({
      changes: { from, to, insert: result.text },
      selection: { anchor, head },
      // One press, one operation: an inserted command must not be merged with
      // the typing before it, or Undo takes both away in one step.
      annotations: isolateHistory.of("full"),
    });
    v.focus();
    return true;
  };
  return plan(
    first.from,
    first.to,
    v.state.sliceDoc(first.from, first.to),
    docTextOf(v.state.doc),
    0,
  );
}

/**
 * Where the writer's typing landed while a plan was in flight.
 *
 * The changed run, if the edit really happened where the command was asked for;
 * otherwise the selection they are actually standing in. Either way the next
 * plan is asked for the text on screen and a selection that holds what they
 * just typed, so a word typed after pressing Bold comes out bold.
 */
function changedSelection(
  oldDoc: string,
  newDoc: string,
  from: number,
  to: number,
  view: EditorView,
): { from: number; to: number; text: string } {
  let pre = 0;
  const max = Math.min(oldDoc.length, newDoc.length);
  while (pre < max && oldDoc[pre] === newDoc[pre]) pre++;
  let suf = 0;
  while (suf < max - pre && oldDoc[oldDoc.length - 1 - suf] === newDoc[newDoc.length - 1 - suf]) suf++;
  const newFrom = pre;
  const newTo = newDoc.length - suf;
  const near = newFrom <= Math.max(from, to) && newTo >= Math.min(from, to);
  if (near && newTo > newFrom) {
    return { from: newFrom, to: newTo, text: newDoc.slice(newFrom, newTo) };
  }
  if (near) {
    const at = Math.min(newFrom, newDoc.length);
    return { from: at, to: at, text: "" };
  }
  const cur = view.state.selection.main;
  return { from: cur.from, to: cur.to, text: view.state.sliceDoc(cur.from, cur.to) };
}

function snippetMap(): Record<string, string> {
  const map: Record<string, string> = {};
  for (const line of (settings.snippets || "").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) {
      const k = line.slice(0, i).trim();
      if (k) map[k] = line.slice(i + 1).trim();
    }
  }
  return map;
}

/**
 * The snippet key that ends the text before the caret, if any.
 *
 * The old rule took the whole non-whitespace run (`/(\S+)$/`) and looked it up
 * verbatim, so a key typed straight after an opening bracket or a quote —
 * `#הדגשה[בסד` — was read as `#הדגשה[בסד` and matched nothing. A key is now
 * matched at the end of the text when the character before it is not a name
 * character, and the longest such key wins.
 */
function snippetAtEnd(before: string, map: Record<string, string>): { key: string; exp: string } | null {
  let best: string | null = null;
  for (const key of Object.keys(map)) {
    if (!key || !before.endsWith(key)) continue;
    const at = before.length - key.length;
    if (at > 0 && /[\p{L}\p{N}_-]/u.test(before[at - 1])) continue;
    if (best === null || key.length > best.length) best = key;
  }
  return best === null ? null : { key: best, exp: map[best] };
}

/** The writer's own snippet map, expanded on Tab. Settings, not a rule. */
export const snippetTab = {
  key: "Tab",
  run: (v: EditorView) => {
    const sel = v.state.selection.main;
    if (!sel.empty) return false;
    const line = v.state.doc.lineAt(sel.head);
    const before = line.text.slice(0, sel.head - line.from);
    const found = snippetAtEnd(before, snippetMap());
    if (!found) return false;
    const { key, exp } = found;
    const from = sel.head - key.length;
    const raw = exp.replace(/\\n/g, "\n");
    const pipe = raw.indexOf("|");
    const text = pipe >= 0 ? raw.slice(0, pipe) + raw.slice(pipe + 1) : raw;
    const cursor = pipe >= 0 ? from + pipe : from + text.length;
    v.dispatch({
      changes: { from, to: sel.head, insert: text },
      selection: { anchor: cursor },
      annotations: isolateHistory.of("full"),
    });
    return true;
  },
};

/**
 * Insert a registry command by name — never by a snippet typed out here.
 *
 * The registry is the engine's (`runtime.commandByName`, served by
 * `commands`), and `insert.ts`'s hand-written second copy was deleted with it
 * (#444). If the registry has not loaded, the writer is told rather than being
 * given a snippet nobody has checked since it was typed.
 */
export function insertCommand(he: string): boolean {
  const c = runtime.commandByName(he);
  if (!c) {
    setStatus(t("registryMissing"), "warn");
    return true;
  }
  voidAction("general", () => insertSnippet(c.insert));
  return true;
}
