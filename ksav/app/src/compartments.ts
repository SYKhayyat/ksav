// ---------------------------------------------------------------- the notebook assembly
//
// The editor's own machinery: the compartments the application reconfigures,
// and the composition the split plan's wave 10 left in main because each piece
// looked like assembly. The pieces were the machinery; the *recipe* — the state
// factory that installs them and the dispatcher the keymaps call — is main's,
// and stays there. The audit's ledger named `syncGlobals`/`setEditingMode` as
// the ones the plan's own move-list wanted elsewhere; this is that move,
// authorised (see the wave-10 record's amendment, 2026-10-26).
//
// This file refuses to answer for: `makeState` (the composition) and `runAction`
// (the dispatcher). The one thing the keymap builder needs of the dispatcher
// arrives through a wiring, registered at boot, for the same reason docswitch's
// does: main cannot be imported for its own assembly, and a wiring says the
// dependency is deliberate and one-directional.

import { EditorView, keymap, type KeyBinding } from "@codemirror/view";
import { defaultKeymap, historyKeymap, indentWithTab, isolateHistory } from "@codemirror/commands";
import { searchKeymap } from "@codemirror/search";
import { boxFindNext, boxFindPrevious } from "./boxsearch";
import { closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { foldKeymap } from "@codemirror/language";
import { CharCategory, Compartment, Prec, EditorState, EditorSelection, findClusterBreak, type Line } from "@codemirror/state";
import { autocompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { COMMAND_SUPPORT, type CommandGap } from "./engine.gen";
import * as runtime from "./runtime";
import { settings, docConfig } from "./settings";
import { voidAction } from "./asyncaction";
import { beginEdit } from "./editgate";
import { sourceViews, paneTree, paneViewOf } from "./panestate";
import * as panes from "./panes";
import * as keymodes from "./keymodes";
import { focusCompartment, focusExtension } from "./focus";
import { keybindings } from "./keyhint";
import { aliasesInForce, chordSpellings } from "./bindings";
import { layerKeys } from "./boxlayers";
import { scheduleCompile } from "./compile";
import { t, tf, getLang } from "./i18n";
import * as whitespace from "./whitespace";
import { nikudKeymap } from "./nikud";
import { proseMode, proseReveal, writerAtomic, writerLastLine } from "./ksav-lang";
import * as sefarim from "./sefarim";
import { dirLang, docLang, insertSnippet, snippetTab } from "./insertion";
import { insertEdit } from "./edits";
import { setStatus } from "./runtime";
import { docTextOf, isNameCh } from "./spans";
import { noteDeleteKeys, escapeBack } from "./notenav";
import * as commands from "./commands";
import * as structure from "./structure";
import { BIDI_MARKS, visibleBidiMarks } from "./bidi";
import { visualOrder } from "./visualorder";
import { makeWiring } from "./wiring";

// the declarations the region below carries are the machinery's exports
export const structureCompartment = new Compartment();


/**
 * Reconfigure the compartments that belong to the *application* rather than to
 * the document, after a state swap.
 *
 * A state carries the compartment values it was built with, which is right for
 * the document's own — its prose mode, its direction — and wrong for everything
 * else: a state created before the writer switched to the dark theme would come
 * back light, and one created before they rebound a key would come back with
 * the old binding. Cheaper and far more reliable than trying to reach into every
 * stored state whenever a setting changes, and it runs once per switch.
 */
export const proseCompartment = new Compartment();
export const dirCompartment = new Compartment();
export const themeCompartment = new Compartment();
export const phraseCompartment = new Compartment();

export const editorTheme = (dark: boolean) =>
  EditorView.theme(
    {
      // The source's own zoom, which is the half of *"zoom in the source and in
      // the preview"* that did not exist: this was a flat `15px`, so the one
      // surface a writing tool is for was the one surface whose size could not
      // be changed. `--source-zoom` is set on the root by `applySourceZoom`, and
      // the fallback keeps this rule correct before the first paint and in any
      // test that mounts an editor without the application around it.
      "&": { height: "100%", fontSize: "calc(15px * var(--source-zoom, 1))" },
      ".cm-content": {
        fontFamily: '"Frank Ruhl Libre","David Libre",serif',
        lineHeight: "1.7",
        caretColor: dark ? "#fff" : "#000",
      },
      ".cm-scroller": { overflow: "auto" },
      "&.cm-focused": { outline: "none" },
    },
    { dark },
  );

// ---------------------------------------------------------------- the application compartments
//
// The state carries the document's own compartments (prose, direction) and the
// shell re-reads the application's own after every swap: theme, focus, the
// shortcut keymap, the auto-complete, the structure keys. This is the notebook
// assembly the plan keeps in main — the recipe, not a feature.

export function syncGlobals() {
  const effects = [
    themeCompartment.reconfigure(editorTheme(settings.theme === "dark")),
    focusCompartment.reconfigure(
      focusExtension(
        !!settings.focusMode,
        !!settings.typewriter,
        settings.typewriterAnchor ?? "center",
      ),
    ),
    shortcutCompartment.reconfigure(Prec.highest(keymap.of(buildShortcutKeymap()))),
    autoCompartment.reconfigure(autoExtension()),
    structureCompartment.reconfigure(Prec.high(keymap.of(compartmentsWiring().structureKeymap()))),
    // The document's own, and it has to be re-read rather than inherited:
    // this is the incoming document's direction, not the outgoing one's.
    dirCompartment.reconfigure(EditorView.contentAttributes.of({ dir: docConfig().dir })),
  ];
  // Every source pane, because every source pane was just handed the incoming
  // document's state and a state carries the compartment values it was built
  // with. Reconfiguring only the focused one left the pane beside it on the
  // outgoing document's direction — a Hebrew sefer's panes rendering an English
  // one right-to-left, in the half of the window nobody was looking at.
  for (const v of sourceViews()) v.dispatch({ effects });
  fitDrawings();
  // The editing mode is loaded asynchronously, so it is applied rather than
  // reconfigured inline — `applyMode` awaits the import and dispatches itself.
  voidAction("save_file", () => setEditingMode(settings.editingMode));
}

/**
 * Switch the editing mode, and rebuild Ksav's own keymap around the answer.
 *
 * The second half is not bookkeeping. `buildShortcutKeymap` returns nothing at
 * all while a mode is really installed — that is how the mode wins, instead of
 * by out-ranking anything — so the keymap has to be rebuilt *after* the import
 * resolves, and after a failed one too. Three call sites used to invoke
 * `applyMode` directly, and a fourth would have been added without this.
 */
export async function setEditingMode(mode: unknown): Promise<void> {
  const want = keymodes.isMode(mode) ? mode : "default";
  // Every source pane, and this one is not a tidiness argument.
  //
  // A mode was installed into `runtime.view` alone, so a writer in vim who
  // split the window got a second pane with no vim in it — and a pane with no
  // vim does not lack a feature, it **writes your commands into the sefer**.
  // `i` was typed as the letter `i`, `dd` as the letters `dd`. Measured, not
  // reasoned about: `iCHET` in the new pane produced `iCHET` on the line while
  // the same keys in the pane beside it produced `CHET`.
  const views = sourceViews();
  // All panes together, not one behind the next: `applyMode` awaits a dynamic
  // import, and a serial loop reaches pane 1 before pane 4 — a window in which
  // half the panes have the mode and half do not, which for vim means half of
  // them are writing the writer's commands into the sefer (see above).
  await Promise.all((views.length ? views : [runtime.view]).map((v) => keymodes.applyMode(v, want)));
  reconfigureShortcuts();
}

/**
 * What the keymap builder needs of the shell's dispatcher.
 *
 * `runAction` stays main: it is the one door every invoker goes through, and it
 * knows main's action table. The keymap must call it — that is the recorder's
 * whole point — so it arrives here through a wiring, the direction the audit's
 * #145 made the house style: registered at boot, one-directional, and the cycle
 * (importing main for its own assembly) avoided rather than hidden.
 */
export interface CompartmentsWiring {
  runAction(id: string, v: EditorView): boolean;
  /** Every action the keymap can bind — main's table, the macros included. */
  actionsForKeys(): { id: string }[];
  /** The structure keys: one keymap main builds from the structure registry. */
  structureKeymap(): KeyBinding[];
}

const W = makeWiring<CompartmentsWiring>("wireCompartments");
export const wireCompartments = W.wire;
const compartmentsWiring = W.get;

/**
 * Home and End for a line that does not wrap.
 *
 * CodeMirror's own Home/End measure the line by screen coordinates whenever
 * `lineWrapping` is on, and that measurement stops at the edge of a bidi run:
 * on an RTL line holding `hello world`, End from the Hebrew side stops at the
 * start of the English run, and pressing End again bounces back. A line that is
 * one visual row has one start and one end, whatever runs it holds; a wrapped
 * line still goes through CodeMirror's own answer, because there the edge of a
 * visual row is the real boundary. Returns false to let that answer run.
 */
function logicalLineBoundary(view: EditorView, forward: boolean, extend: boolean): boolean {
  const range = view.state.selection.main;
  const line = view.state.doc.lineAt(range.head);
  const block = view.lineBlockAt(range.head);
  if (block.from !== line.from || block.to !== line.to) return false;
  let pos: number;
  if (forward) pos = line.to;
  else {
    const lead = /^[ \t]*/.exec(line.text)?.[0].length ?? 0;
    pos = lead > 0 && range.head !== line.from + lead ? line.from + lead : line.from;
  }
  view.dispatch({
    selection: extend ? EditorSelection.range(range.anchor, pos) : EditorSelection.cursor(pos, forward ? -1 : 1),
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
}

/**
 * Left and right across a line that does not wrap, one visible position at a
 * time.
 *
 * CodeMirror's own character motion steps from a bidi span into the span its
 * edge touches, and at the edge of an English word or a number inside a Hebrew
 * line the same visual gap is the end of one span and the start of the other.
 * It therefore skips a position, or steps back into the span it just left: on
 * `שלום hello עולם`, Right from the left end cycles `8,6,7,8,6,7…` and never
 * reaches the beginning of the line. This walks the offsets of the line in
 * their visual order instead (`visualorder.ts`), skipping the hidden ranges a
 * writer mode box draws atomically, so every position is visited once and the
 * arrow key goes where the eye goes. A wrapped line, or a step past either end
 * of the line, returns false and leaves CodeMirror's own answer to run.
 */
/** The offsets of a one-row line that a caret may stand at, in visual order. */
function visualLineOffsets(view: EditorView, line: Line): { offsets: number[]; spans: { from: number; to: number; level: number }[] } | null {
  const block = view.lineBlockAt(line.from);
  if (block.from !== line.from || block.to !== line.to) return null;
  const spans = view.bidiSpans(line).map((s) => ({ from: s.from, to: s.to, level: s.level }));
  const baseRtl = view.textDirectionAt(line.from) !== 0;
  const order = visualOrder(line.length, spans, baseRtl);
  if (!order) return null;
  // Positions strictly inside a replaced range are not places the writer can
  // stand: the syntax a writer mode box hides is stepped over whole. A
  // combining mark is not a place either: a letter and its niqqud move as one
  // grapheme, as they do in CodeMirror's own character motion.
  const atoms: [number, number][] = [];
  for (const facet of view.state.facet(EditorView.atomicRanges)) {
    const set = facet(view);
    set.between(line.from, line.to, (from, to) => {
      if (to > from) atoms.push([from - line.from, to - line.from]);
    });
  }
  const boundary = new Uint8Array(line.length + 1);
  boundary[0] = 1;
  const text = view.state.sliceDoc(line.from, line.to);
  for (let p = 0; p < text.length; ) {
    const next = findClusterBreak(text, p, true);
    if (next <= p) break;
    p = next;
    boundary[p] = 1;
  }
  const offsets = order.filter((o) => boundary[o] && !atoms.some(([a, b]) => a < o && o < b));
  return { offsets, spans };
}

function visualCaretMove(view: EditorView, direction: -1 | 1, extend: boolean): boolean {
  const range = view.state.selection.main;
  const line = view.state.doc.lineAt(range.head);
  const got = visualLineOffsets(view, line);
  if (!got) return false;
  const valid = got.offsets;
  const at = (pos: number) => valid.indexOf(pos - line.from);
  if (!extend && !range.empty) {
    const a = at(range.from);
    const b = at(range.to);
    if (a < 0 || b < 0) return false;
    const target = line.from + valid[direction < 0 ? Math.min(a, b) : Math.max(a, b)];
    if (target === range.head) return false;
    view.dispatch({ selection: EditorSelection.cursor(target), scrollIntoView: true, userEvent: "select" });
    return true;
  }
  const here = at(range.head);
  if (here < 0) return false;
  const next = here + direction;
  let target: number;
  if (next < 0 || next >= valid.length) {
    // The visual edge of the line. Cross to the next line as the eye sees it,
    // or stay put at the edge of the document, rather than hand a position
    // CodeMirror cannot place back to its own motion to step wrongly from.
    const want = line.number + direction;
    if (want < 1 || want > view.state.doc.lines) return true;
    const other = view.state.doc.line(want);
    const there = visualLineOffsets(view, other);
    if (!there) return false;
    const offsets = there.offsets;
    target = other.from + (direction > 0 ? offsets[0] : offsets[offsets.length - 1]);
  } else {
    target = line.from + valid[next];
  }
  if (target === range.head) return false;
  view.dispatch({
    selection: extend
      ? EditorSelection.range(range.anchor, target)
      : EditorSelection.cursor(target, direction < 0 ? -1 : 1),
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
}

/**
 * Word motion, the same way: along the visual offsets, grouping what the eye
 * crosses. A jump between two runs is a word edge (the whitespace a direction
 * change usually sits on), and a grapheme cluster inside a run is one letter.
 */
function visualGroupMove(view: EditorView, direction: -1 | 1, extend: boolean): boolean {
  const range = view.state.selection.main;
  const line = view.state.doc.lineAt(range.head);
  const got = visualLineOffsets(view, line);
  if (!got) return false;
  const valid = got.offsets;
  const text = line.text;
  const spans = got.spans;
  const at = (pos: number) => valid.indexOf(pos - line.from);
  if (!extend && !range.empty) {
    const a = at(range.from);
    const b = at(range.to);
    if (a < 0 || b < 0) return false;
    const target = line.from + valid[direction < 0 ? Math.min(a, b) : Math.max(a, b)];
    if (target === range.head) return false;
    view.dispatch({ selection: EditorSelection.cursor(target), scrollIntoView: true, userEvent: "select" });
    return true;
  }
  let cur = at(range.head);
  if (cur < 0) return false;
  const categorize = view.state.charCategorizer(range.head);
  const sameSpan = (a: number, b: number) => spans.some((s) => s.from <= Math.min(a, b) && Math.max(a, b) <= s.to);
  const crossed = (a: number, b: number): string => {
    if (sameSpan(a, b)) return text.slice(Math.min(a, b), Math.max(a, b));
    return " ";
  };
  let check: ((next: string) => boolean) | null = null;
  let target = range.head;
  let moved = false;
  for (;;) {
    const next = cur + direction;
    if (next < 0 || next >= valid.length) break;
    const seg = crossed(valid[cur], valid[next]);
    if (!check) {
      let cat = categorize(seg);
      check = (following: string) => {
        const nextCat = categorize(following);
        if (cat === CharCategory.Space) cat = nextCat;
        return cat === nextCat;
      };
    } else if (!check(seg)) {
      break;
    }
    cur = next;
    target = line.from + valid[cur];
    moved = true;
  }
  if (!moved) {
    const want = line.number + direction;
    if (want < 1 || want > view.state.doc.lines) return true;
    const other = view.state.doc.line(want);
    const there = visualLineOffsets(view, other);
    if (!there) return false;
    target = other.from + (direction > 0 ? there.offsets[0] : there.offsets[there.offsets.length - 1]);
  }
  if (target === range.head) return false;
  view.dispatch({
    selection: extend
      ? EditorSelection.range(range.anchor, target)
      : EditorSelection.cursor(target, direction < 0 ? -1 : 1),
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
}

function lineBoundaryKeys(): KeyBinding[] {
  return [
    { key: "Home", run: (v) => logicalLineBoundary(v, false, false), preventDefault: true },
    { key: "End", run: (v) => logicalLineBoundary(v, true, false), preventDefault: true },
    { key: "Shift-Home", run: (v) => logicalLineBoundary(v, false, true), preventDefault: true },
    { key: "Shift-End", run: (v) => logicalLineBoundary(v, true, true), preventDefault: true },
    { key: "ArrowLeft", run: (v) => visualCaretMove(v, -1, false), preventDefault: true },
    { key: "ArrowRight", run: (v) => visualCaretMove(v, 1, false), preventDefault: true },
    { key: "Shift-ArrowLeft", run: (v) => visualCaretMove(v, -1, true), preventDefault: true },
    { key: "Shift-ArrowRight", run: (v) => visualCaretMove(v, 1, true), preventDefault: true },
    { key: "Mod-ArrowLeft", run: (v) => visualGroupMove(v, -1, false), preventDefault: true },
    { key: "Mod-ArrowRight", run: (v) => visualGroupMove(v, 1, false), preventDefault: true },
    { key: "Mod-Shift-ArrowLeft", run: (v) => visualGroupMove(v, -1, true), preventDefault: true },
    { key: "Mod-Shift-ArrowRight", run: (v) => visualGroupMove(v, 1, true), preventDefault: true },
  ];
}

export function buildShortcutKeymap(): KeyBinding[] {
  // A mode that is really here takes the whole keyboard.
  //
  // Not a precedence, and that is the fix. The mode's keymap and this one were
  // both `Prec.highest` with the mode placed first, and the promise that the
  // mode wins rested on CodeMirror breaking that tie by array order. It broke
  // the other way in the production build and Emacs mode did nothing at all —
  // `C-k` killed nothing, `Ctrl+K` opened Ksav's palette — while the same page
  // in Vim mode worked, because vim bypasses the keymap facet entirely. Nothing
  // that returns no bindings can lose a tie.
  //
  // `activeMode`, not the setting: a failed fetch leaves the writer with plain
  // editing, and standing these down for a mode that never arrived would be an
  // editor with no keys at all. Every action is still reachable as `:name` and
  // under `M-x` — see `keymodes.registerCommands`.
  if (keymodes.activeMode() !== "default") return [];
  const kb = keybindings();
  // The focused box's layers first: a key a layer binds or unbinds there is
  // decided by the box, and one no layer names falls through to the table.
  const bindings: KeyBinding[] = [
    ...lineBoundaryKeys(),
    ...layerKeys((id, v) => compartmentsWiring().runAction(id, v)),
    ...nikudKeymap(scheduleCompile),
    escapeBack,
  ];
  // Which aliases survive is `bindings.aliasesInForce`, not a `claimed` set built
  // here: it is the same rule the settings panel needs when it warns about a
  // conflict, and two copies of it is how one of them stops matching.
  const aliases = aliasesInForce(kb);
  for (const a of compartmentsWiring().actionsForKeys()) {
    // Structural operations are bound in `structureKeymap` instead. This keymap
    // sets `preventDefault`, which swallows the key whether or not the command
    // ran — fine for Mod-Alt-b, fatal for Enter and Tab, which must reach the
    // editor untouched the moment the caret leaves a list.
    if (structure.actionById(a.id)) continue;
    // Through `runAction`, not `a.run`. This binding is the path the macro
    // recorder is *for* — "I just did this fiddly thing eleven times" is done
    // with the keyboard — and calling `run` directly is what made every one of
    // these operations invisible to it.
    const press = (v: EditorView) => compartmentsWiring().runAction(a.id, v);
    if (kb[a.id]) {
      for (const key of chordSpellings(kb[a.id])) bindings.push({ key, run: press, preventDefault: true });
    }
    for (const alias of aliases[a.id] ?? []) {
      for (const key of chordSpellings(alias)) bindings.push({ key, run: press, preventDefault: true });
    }
  }
  return bindings;
}
export const shortcutCompartment = new Compartment();
export const builtinsCompartment = new Compartment();

/**
 * One CodeMirror key chord as one spelling, so two keymaps can be compared.
 *
 * A key ksav binds belongs to ksav (#430): it used to fall through to whatever
 * CodeMirror had on the same chord the moment the action returned false — so
 * Ctrl+] outside a bracket indented the line (`indentMore`), Ctrl+Shift+K
 * deleted the line (`deleteLine`), and Ctrl+I selected the parent syntax node.
 * `defaultKeymap` and its siblings are merged into one table with ours, and a
 * key's commands run in turn until one returns true.
 *
 * `Mod` is `Ctrl` except on a Mac, and modifier order is not part of a chord's
 * meaning, so both are normalised before comparing.
 */
function chordKey(spec: string): string {
  const isMac =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");
  return spec
    .split(" ")
    .map((chord) => {
      const parts = chord.split("-");
      const key = parts.pop() ?? "";
      const mods = new Set<string>();
      for (const m of parts) {
        if (m === "Mod") mods.add(isMac ? "Meta" : "Ctrl");
        else mods.add(m);
      }
      const order = ["Ctrl", "Alt", "Shift", "Meta"].filter((m) => mods.has(m));
      return [...order, key.length === 1 ? key.toLowerCase() : key].join("-");
    })
    .join(" ");
}

/**
 * The built-in CodeMirror keymaps, minus every chord ksav binds itself.
 *
 * A key the writer rebound in Settings is claimed too — both live bindings and
 * the aliases in force — so rebinding a key cannot make an old action fall
 * through to CodeMirror either.
 */
export function builtinKeymaps(): KeyBinding[] {
  const kb = keybindings();
  const claimed = new Set<string>();
  for (const k of Object.values(kb)) if (k) claimed.add(chordKey(k));
  for (const list of Object.values(aliasesInForce(kb))) for (const k of list) claimed.add(chordKey(k));
  const boxSearch: KeyBinding[] = [
    { key: "F3", run: boxFindNext, shift: boxFindPrevious, scope: "editor search-panel", preventDefault: true },
    { key: "Mod-g", run: boxFindNext, shift: boxFindPrevious, scope: "editor search-panel", preventDefault: true },
  ];
  const maps = [closeBracketsKeymap, defaultKeymap, historyKeymap, boxSearch, searchKeymap, completionKeymap, foldKeymap];
  return [
    ...maps.flat().filter((b) => !b.key || !claimed.has(chordKey(b.key))),
    snippetTab,
    indentWithTab,
  ];
}

export function reconfigureShortcuts() {
  const effects = [
    shortcutCompartment.reconfigure(Prec.highest(keymap.of(buildShortcutKeymap()))),
    // The built-ins follow the same list: a key the writer just claimed has to
    // stop falling through to CodeMirror, and one let go can fall through again.
    builtinsCompartment.reconfigure(keymap.of(builtinKeymaps())),
    // Both, or rebinding Tab in Settings would change the shortcut list and
    // leave the editor still doing the old thing.
    structureCompartment.reconfigure(Prec.high(keymap.of(compartmentsWiring().structureKeymap()))),
  ];
  // Every source pane. A binding is a property of the application, not of the
  // pane that happened to have focus when it was changed — rebinding a key with
  // the window split used to leave the other pane on the old one, which is a
  // shortcut list that is true of half the screen.
  for (const v of sourceViews()) v.dispatch({ effects });
}

export const autoCompartment = new Compartment();
// ---------------------------------------------------------------- pairing
//
// Which delimiters close themselves, as two switches rather than one.
//
// They are two questions and were one hard-coded answer. Brackets pairing is
// liked and stays on. Quotes are the ones that cannot be assumed: in a Hebrew
// document `"` is the gershayim of רש״י and שו״ע and `'` is the geresh of ר'
// — both sit *inside* words, several times a line, and pairing them turns
// ordinary typing into a fight. That is why they ship off. It is not a reason to
// withhold them from a writer setting an English sefer, or from anyone who wants
// them; it is a reason for the default and for the note under the switch.
export const pairCompartment = new Compartment();

/**
 * Which delimiters close themselves as you type, as two switches.
 *
 * Brackets pairing is liked and stays on. Quotes cannot be assumed: in a Hebrew
 * document `"` is the gershayim of רש״י and שו״ע and `'` is the geresh of ר',
 * both standing *inside* words several times a line, and pairing them turns
 * ordinary typing into a fight. So quotes ship off — which is a default, not a
 * refusal. A writer setting an English sefer should have them, and one switch
 * for both would have made having them cost the brackets.
 *
 * This is the settings half of the subject `brackets.ts` used to hold, and it is
 * all that is left of that module (#444): the healing rules are the engine's
 * `brackets` service, and this is what the two switches mean.
 */
export function pairedDelimiters(brackets: boolean, quotes: boolean): string[] {
  const out: string[] = [];
  // `$` is Typst's maths delimiter and pairs exactly the way a bracket does. It
  // is a bracket in every sense that matters here and has always been in this
  // list; typstify's `editor/typst.go` reaches the same conclusion.
  if (brackets) out.push("(", "[", "{", "$");
  if (quotes) out.push('"', "'");
  return out;
}

/**
 * Put a completed command in at the range the writer typed over.
 *
 * `insertedit plan` answers what the snippet is at that range — the hash rule
 * for the mode it lands in, the language, and the separators a splice needs.
 * A `note` pick is handed to the one insertion path, which owns the chooser;
 * a refusal is the status line's.
 */
async function completeWith(v: EditorView, raw: string, from: number, to: number): Promise<void> {
  const end = beginEdit();
  try {
    await completeWithNow(v, raw, from, to);
  } catch (e) {
    console.warn("ksav: the completion could not be inserted", e);
  } finally {
    end();
  }
}

async function completeWithNow(v: EditorView, raw: string, from: number, to: number): Promise<void> {
  const doc = docTextOf(v.state.doc);
  const answer = await insertEdit(doc, "plan", {
    pos: from,
    to,
    snippet: raw,
    whenSilent: dirLang(),
  }).catch(() => null);
  const result = answer?.result;
  if (!result || docTextOf(v.state.doc) !== doc) return;
  if (result.kind === "refuse") {
    setStatus(t(result.reason), "warn");
    return;
  }
  if (result.kind === "note") {
    // The typed `#word` goes, and the note is the insertion path's to make.
    v.dispatch({ changes: { from, to, insert: "" }, selection: { anchor: from }, annotations: isolateHistory.of("full") });
    void insertSnippet(raw);
    return;
  }
  if (result.kind === "rewrite") {
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: result.text },
      selection: { anchor: result.caret },
      annotations: isolateHistory.of("full"),
    });
    return;
  }
  v.dispatch({
    changes: { from, to, insert: result.text },
    selection: { anchor: from + result.cursor },
    annotations: isolateHistory.of("full"),
  });
}

export function pairExtension() {
  // `closeBrackets` takes its list from language data, and Ksav's highlighter is
  // a regex scanner with no grammar behind it, so the data is provided directly
  // rather than by a language.
  const brackets = pairedDelimiters(
    settings.autoPairBrackets !== false,
    !!settings.autoPairQuotes,
  );
  return EditorState.languageData.of(() => [{ closeBrackets: { brackets } }]);
}

/** Draw the whitespace that is not prose, or nothing at all. */
export function whitespaceExtension() {
  return settings.showWhitespace ? whitespace.whitespaceMarks() : [];
}

/**
 * A compartment for the above, and not a flag read inside the plugin.
 *
 * The plugin is a `ViewPlugin`, so a setting read inside it would be read once at
 * construction and then never again — the marks would keep showing, or keep not
 * showing, until the document was swapped. `pairExtension` above has the same
 * requirement and the same answer, which is why this sits beside it rather than
 * inventing a second arrangement.
 *
 * **Its own compartment, and not one shared with the pairing switches** — which is
 * the whole point of `whitespace.ts`. Those two replace ranges and this one does
 * not, so all three are free together. `bidi.ts:452` is why that is worth writing
 * down: two replacements over one range blanks the editor rather than merely
 * looking wrong.
 */
export const whitespaceCompartment = new Compartment();

export function autoExtension() {
  return settings.autocomplete === false
    ? []
    : autocompletion({ override: [ksavCompletions], icons: false, optionClass: gapClass });
}

/**
 * What goes in the prose compartment: the writer's drawing, or the source
 * view's own extras.
 *
 * A box's mode decides it, and nothing else: writer is the source drawn as
 * prose, source is the source as it is written. There used to be a third
 * answer — prose *mode*, a per-document toggle that drew a source box as prose
 * with the markup revealed under the caret — and it was the writer with worse
 * rules, so it went (FRONTENDS step 9).
 *
 * One compartment holds both because they must never both be installed. The
 * prose drawing hides command syntax with replace decorations and the bidi-mark
 * chips replace single characters; a control character inside hidden syntax
 * would be replaced twice, which CodeMirror does not merely draw oddly — it
 * rejects the whole decoration set and the editor goes blank. Putting them in
 * one slot makes that impossible instead of forbidden.
 */
/** Backspace/Delete onto a note's marker, by the `noteDelete` setting (§2). */
const writerKeys = Prec.high(
  keymap.of(noteDeleteKeys(() => settings.noteDelete ?? "twoStep", (words) => runtime.setStatus(tf("noteDelete.again", words)))),
);

export function proseOrRaw(writer: boolean) {
  // `proseReveal` is the deferred half of a cursor move that owes a drawing
  // (#479), so the field and its plugin go in together; atomic scaffolding and
  // the note keys are the writer's.
  return writer ? [proseMode, proseReveal, writerAtomic, writerLastLine, writerKeys] : visibleBidiMarks(bidiMarkName);
}

/**
 * Give every source-drawn box the drawing its own mode asks for.
 *
 * A state carries the compartment values it was built with, and a document
 * switch hands one state to every pane (`showInEveryPane`), so a writer box
 * beside a source box gets the other's drawing until this runs. `syncGlobals`
 * calls it for that reason; anything that changes a box's mode calls it too.
 */
export function fitDrawings(): void {
  for (const l of panes.leaves(paneTree)) {
    if (panes.drawn(l) !== "source") continue;
    paneViewOf(l.id)?.dispatch({ effects: proseCompartment.reconfigure(proseOrRaw(l.view.mode === "writer")) });
  }
}

/** What to call a command that is not the registry's. */
export function whose(from: "registry" | "document" | "yours"): string {
  if (from === "document") return t("fromDocument");
  if (from === "yours") return t("fromYou");
  return "";
}

/**
 * What the document's engine does with a command it does not print as
 * written, or nothing when it prints it. From the capability table, generated,
 * so completion asks no one per keystroke.
 */
export function commandGap(name: string, engine: string): CommandGap | null {
  return COMMAND_SUPPORT[name]?.[engine as "typst" | "latex" | "context"] ?? null;
}

/** The gap each offered option was found with, for its class. */
const gaps = new WeakMap<Completion, CommandGap>();

function gapClass(c: Completion): string {
  const g = gaps.get(c);
  return g ? `ksav-completion-${g.kind}` : "";
}

// Command autocomplete: typing `#` offers Ksav commands from the registry plus
// any user-defined commands. Not a dictionary — only triggers on `#`.
function ksavCompletions(context: CompletionContext): CompletionResult | null {
  // A sefer name where a sefer name goes. Checked first, because inside
  // `#ציון_מקור("…` the `#` match below would still fire on the command itself
  // and offer commands in the middle of an argument.
  const cite = sefarimCompletions(context);
  if (cite) return cite;
  // The `#name` before the caret, its characters read with the scanner's own
  // name rule rather than a regex here (#304).
  const line = docTextOf(context.state.doc);
  let at = context.pos;
  while (at > 0 && isNameCh(line.charCodeAt(at - 1))) at--;
  if (at > 0 && line[at - 1] === "#") at--;
  if (line[at] !== "#") return null;
  const word = { from: at, to: context.pos, text: line.slice(at, context.pos) };
  if (word.from === word.to && !context.explicit) return null;
  const q = word.text.slice(1).toLowerCase();
  const insertApply =
    (raw: string) => (v: EditorView, _c: unknown, from: number, to: number) => {
      // The completion fired because a `#` was typed — but inside an argument
      // list that `#` is itself the error, so the completion replaces it with
      // the bare call rather than completing a mistake into a longer mistake.
      // What the snippet becomes at that range is the engine's `insertedit
      // plan` now (#444); the answer arrives a frame after the completion.
      voidAction("general", () => completeWith(v, raw, from, to));
    };
  // One list, from `commands.ts`. It carries the *document's* own commands when the
  // document has any, so a shared sefer's `#` completion offers what its compiler
  // will actually run.
  // The name in the language this document is written in, because that is the
  // name that will be in the source a moment later — and the *other* spelling
  // in the detail column, because a bilingual registry's second name is worth
  // knowing and this is the one surface with room to show it.
  //
  // A command the document's engine refuses or approximates is still offered —
  // dimmed, its reason in the info, sorted after the ones it prints — because
  // the writer may want it anyway, under `omit` or for another engine.
  const writing = docLang();
  const engine = docConfig().engine ?? "typst";
  const options = commands
    .available(runtime.commandsReg)
    .filter((c) => commands.matches(c, q))
    .map((c) => {
      const here = writing === "he" ? c.name : (c.en ?? c.name);
      const other = writing === "he" ? c.en : c.name;
      const gap = c.from === "registry" ? commandGap(c.name, engine) : null;
      const info = c.from === "registry" ? (getLang() === "he" ? c.desc_he : c.desc_en) : whose(c.from);
      const option: Completion = {
        label: "#" + here,
        detail: (c.from === "registry" ? other : undefined) ?? whose(c.from),
        info: gap ? `${tf(`commandGap.${gap.kind}`, engine)}: ${gap.why}\n\n${info}` : info,
        apply: insertApply(c.insert),
      };
      if (gap) gaps.set(option, gap);
      return option;
    });
  // `filter: false` keeps the order given, so the sinking is done here.
  const rank = (o: Completion) => {
    const kind = gaps.get(o)?.kind;
    return kind === "refused" ? 2 : kind === "approximate" ? 1 : 0;
  };
  options.sort((a, b) => rank(a) - rank(b));
  return { from: word.from, options, filter: false };
}

/**
 * Sefer names, offered inside a citation's first argument.
 *
 * What it inserts is the **canonical** name, not the abbreviation that was
 * typed: the index files a citation under the canonical name anyway, so
 * completing to it means the page and the index agree about what the sefer is
 * called without anyone doing a copy-editing pass.
 */
function sefarimCompletions(context: CompletionContext): CompletionResult | null {
  const arg = sefarim.seferArgAt(docTextOf(context.state.doc), context.pos);
  if (!arg) return null;
  if (arg.query === "" && !context.explicit) return null;
  const hits = sefarim.suggest(arg.query);
  if (!hits.length) return null;
  return {
    from: arg.from,
    to: arg.to,
    filter: false,
    options: hits.map((s) => ({
      label: s.canonical,
      // The abbreviations, so a writer can see that ב״ב is a thing they may type
      // and that it will come out as בבא בתרא.
      detail: s.aliases.join(" · "),
      apply: s.canonical,
    })),
  };
}

/** What to call a bidi control character, in the interface's language. */
function bidiMarkName(code: number): string {
  const mark = BIDI_MARKS[code];
  if (!mark) return "";
  return `${mark.tag} — ${getLang() === "en" ? mark.en : mark.he}`;
}
