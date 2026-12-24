// Vim and Emacs editing, for the people who cannot type without them.
//
// Genuine implementations, not a handful of rebindings: `@replit/codemirror-vim`
// is the CodeMirror 5 vim mode carried forward — operators, motions, text
// objects, counts, registers, macros, marks, `:` commands — and
// `@replit/codemirror-emacs` is the same for the kill ring, the mark, prefix
// arguments and the M-x commands. Writing either by hand would take months and
// be worse in every particular; the interesting engineering here is not the mode
// but the three places it meets this application.
//
// **Loaded on demand.** Both packages together are around a quarter of a
// megabyte, and they are wanted by a small minority of writers. A dynamic import
// keeps them out of the bundle everyone else downloads, at the cost of the mode
// arriving a frame or two after it is switched on.
//
// **The mode wins because Ksav stands down, not because it out-ranks anything.**
//
// This used to rest on a tie-break. Both keymaps were installed at
// `Prec.highest` and the mode's was placed first in the extension array, under a
// comment explaining that CodeMirror breaks that tie by array order. It does —
// and the arrangement still failed, in the way a tie-break fails: **Emacs mode
// did nothing at all in the production build.** Driven at the keyboard against
// `vite preview`, `C-k` killed nothing and `Ctrl+K` opened Ksav's command
// palette; the *same page* switched to Vim worked, because
// `@replit/codemirror-vim` handles keys from a ViewPlugin DOM handler and never
// enters the contest. Emacs uses the keymap facet, tied, and lost. On the dev
// server the same array order gave the opposite answer, and why has never been
// established.
//
// It does not need to be. A promise that rests on a tie is a promise that will
// be broken again by the next thing that reorders anything, and the honest fix
// is to leave nothing to break: while a mode is on, `buildShortcutKeymap` in the
// shell returns **no bindings at all**. There is no contest, in any build, on
// any machine — Ksav's keys are simply not installed.
//
// That is also the design the inventory asked for in its own words: *"the mode's
// keys on and Ksav's own off — a full takeover, not only on collisions."* Every
// one of Ksav's 113 actions is still reachable, and by the route the mode's own
// users already know: as a `:` command in Vim and under `M-x` in Emacs, both
// generated from the same registry the palette and the menus read. See
// `registerCommands` below. Somebody who turns Emacs mode on has asked for
// Emacs, and gets it without losing a single door.
//
// **Saving** keeps its own idiom on top of that: **C-x C-s** in Emacs and **:w**
// in Vim, both registered below, so the key a mode's user was going to press
// anyway is the one that works.
//
// **Escape, adjudicated.** In vim it is *the* key; in this application it closes
// whatever is open and puts the caret back in the text. Both are right, and they
// do not actually collide — because a panel that is open has the focus, and the
// editor does not. `closeOnEscape` is on the window and runs first when a
// surface is open; when none is, the keystroke reaches the editor and is vim's,
// which is why leaving insert mode works while a writer is typing and closing
// the palette works while they are not. The rule, written down because it was
// never stated: **Escape belongs to the surface that has the keyboard.** The
// hydra is the one that had to be taught this, and `captureHydraKeys` is what
// taught it — see `panels.ts`.
//
// **Two macro systems, and they stay two.** Ksav records a macro of *actions*
// (`runAction`, replayable, bindable, listed in Settings, saved between
// sessions); vim's `q`/`@` records *keystrokes* into a register, in the session,
// and replays them through vim's own grammar. They are not the same thing
// wearing two names — one survives a restart and can be given a key, the other
// composes with counts and operators and dies with the tab. Reconciling them
// would mean throwing away half of whichever survived. What was wrong was that
// neither acknowledged the other, so `q` in vim mode silently did something the
// Settings list knew nothing about: `#קלט` in the shortcut list now says which
// recorder a mode is using, and the mode's own `q` is left alone.
//
// **Direction.** Neither mode is told about RTL, and neither needs to be: their
// motions are *logical*, so `l` and C-f move forward through the text, which in
// a Hebrew document is leftward on screen. That is what vim does in an RTL
// terminal too.

import { commandName } from "./bindings";
import { cursorGroupBackward, cursorGroupForward } from "@codemirror/commands";
import { Compartment, Prec } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export type EditingMode = "default" | "vim" | "emacs";

export const MODES: EditingMode[] = ["default", "vim", "emacs"];

/** Whether a stored value names a mode this build knows. */
export function isMode(value: unknown): value is EditingMode {
  return typeof value === "string" && (MODES as string[]).includes(value);
}

export const modeCompartment = new Compartment();

/** The plain-editing extension: no mode, and the thing a failed load returns. */
const EMPTY: Extension = [];

/** Modes already fetched, so switching back is instant and costs no network. */
const loaded = new Map<EditingMode, Extension>();

/**
 * The mode that is actually installed and answering keys.
 *
 * Not the setting. `buildShortcutKeymap` reads this to decide whether to install
 * Ksav's own bindings at all, so it has to mean "a mode is really here" — a
 * writer who is offline, picks Vim, and gets a failed fetch must keep the
 * shortcuts they had. See `applyMode`.
 */
let active: EditingMode = "default";
export function activeMode(): EditingMode {
  return active;
}

/** What the last load failed with, for the settings note to be honest about. */
let lastError: string | null = null;
export function loadError(): string | null {
  return lastError;
}

/**
 * What the shell lends the modes.
 *
 * Installed rather than imported, so this module stays free of the rest of the
 * application — and so every route below is the *same* one the toolbar, the
 * palette and the keyboard use, rather than a second one that will one day
 * forget to flush something.
 */
export interface ModeBridge {
  /** Every action id the application has, now — macros recorded this session included. */
  commands: () => string[];
  /** Run one, through `runAction`, which is what the macro recorder watches. */
  run: (id: string) => void;
  /** Ksav's own command prompt. What `M-x` is bound to; see `registerCommands`. */
  prompt: () => void;
  /** Save. `:w` and `C-x C-s` both come here. */
  save: () => void;
  /**
   * The units a sefer is made of, as offsets into the document.
   *
   * Vim's own text objects are the units a *program* is made of — a word, a
   * paragraph, a bracket, a tag. None of those is what a person editing a sefer
   * reaches for: they want this note, this siman, this heading's whole section.
   * The application already knows where each of those begins and ends —
   * `notes.noteAt`, `structure.structureAt`, `headings.headingAt` — and none of
   * it was reachable from an operator.
   *
   * `inner` is the content; the full span includes whatever wraps it, which is
   * the `i`/`a` distinction vim has had since 1991 and the reason these come in
   * pairs rather than one each.
   */
  units: (at: number) => Partial<Record<SeferUnit, Span>>;
  /**
   * The next heading in a direction, as an offset, or `null` at the end.
   *
   * For `]]` and `[[`. Separate from `units` because it is a question about
   * *another* place in the document rather than about the one the caret is in.
   */
  heading: (at: number, forward: boolean) => number | null;
}

/** A range in the document, as offsets. */
export interface Span {
  /** The whole thing, wrapper included — vim's `a`. */
  from: number;
  to: number;
  /** The content inside it — vim's `i`. Absent when the two are the same. */
  inner?: { from: number; to: number };
}

/**
 * The units, and the letter each answers to.
 *
 * `h`, `n` and `s` are free in vim's text-object namespace — `ip`, `iw`, `ib`,
 * `it`, `iq` and the bracket pairs are taken, and none of these three collides.
 * Chosen to be the first letter of the thing in English *and* memorable in
 * Hebrew: **h**eading, **n**ote, **s**iman.
 */
export type SeferUnit = "heading" | "note";

const UNIT_KEYS: Record<SeferUnit, string> = {
  heading: "h",
  note: "n",
};

// A siman is deliberately **not** a third one. `#סימן` is
// `heading(level: 1, …)` — the prelude pins it, `headings.ts` reports it, and
// the outline lists it — so `dah` inside a siman already takes the siman and its
// whole section. A separate `is`/`as` would be a second name for a thing that
// already has one, which is the disease `#מדף_ב` is the exhibit for.

let bridge: ModeBridge = {
  commands: () => [],
  run: () => {},
  prompt: () => {},
  save: () => {},
  units: () => ({}),
  heading: () => null,
};

export function setBridge(b: ModeBridge): void {
  bridge = b;
  // Now, not when a mode is first loaded.
  //
  // Otherwise the clash list is empty until somebody switches to Vim, and the
  // test asserting it is empty passes by never having looked — a check that
  // cannot fail, which is the shape `skips.test.mjs` exists to forbid.
  clashes = clashingNames(b.commands());
}

/**
 * An action id as a `:` command or an `M-x` name — see `bindings.commandName`.
 *
 * Re-exported, not defined here, and it moved for one reason: every surface that
 * prints a key has to print this instead while a mode is on, and none of them
 * can import this module — it pulls in CodeMirror, and the panel views are
 * built in a test runner that has no editor. `bindings.ts` imports nothing at
 * all, which is what makes it the one place both spellings can live.
 */
export { commandName };

/**
 * Two action ids that would answer to the same `:` command.
 *
 * Recorded rather than resolved, because there is no honest way to resolve it
 * here: whichever registered last would win and the other id would be
 * unreachable under a name that looks like it works. `keymodes.test.mjs` holds
 * this empty, so a new action whose id collides with an existing one turns the
 * suite red with both names in the message.
 */
let clashes: [string, string][] = [];
export function nameClashes(): [string, string][] {
  return clashes;
}

/** Which ids would answer to the same name. Pure, so it can be held to it. */
export function clashingNames(ids: readonly string[]): [string, string][] {
  const taken = new Map<string, string>();
  const out: [string, string][] = [];
  for (const id of ids) {
    const name = commandName(id);
    if (!name) continue;
    const already = taken.get(name);
    if (already) out.push([already, id]);
    else taken.set(name, id);
  }
  return out;
}

/**
 * Vim's motions and text objects, in the units a sefer is made of.
 *
 * # Why these and not vim's own
 *
 * `daw`, `dip`, `di(` — a word, a paragraph, a bracket. Those are the units a
 * *program* is made of, and they are all vim has ever shipped, because vim was
 * written for programs. A person editing a sefer reaches for "this note", "this
 * siman", "this heading's whole section", and none of those was expressible: the
 * application knew exactly where each began and ended and an operator could not
 * ask it.
 *
 * So `dan` deletes a note with its marker, `din` its prose. `yah` yanks a
 * heading with its section, `yih` the section under it. `cis` changes a siman's
 * body. They compose with every operator and every count, because they are
 * motions rather than commands — which is the whole reason to put them in vim's
 * grammar instead of adding three more entries to a menu.
 *
 * `]]` and `[[` move between headings, which vim binds to *sections* in a C file
 * and which a sefer has a much better answer for.
 *
 * # Why the offsets come from the shell
 *
 * `notes.ts`, `structure.ts` and `headings.ts` are the same modules the outline
 * pane, the ribbon and the note register read. A second implementation here
 * would be a second opinion about where a note ends, and the first thing it
 * would disagree with is the pane sitting beside the text.
 */
function registerUnits(Vim: {
  defineMotion: (name: string, fn: (...a: never[]) => unknown) => void;
  mapCommand: (keys: string, type: string, name: string, args: unknown, extra: unknown) => void;
}): void {
  type CM = { indexFromPos(p: object): number; posFromIndex(n: number): object };

  // `]]` and `[[`, which vim binds to the sections of a C file and a sefer has a
  // much better answer for. `toJumplist` so that ```` comes back — a motion
  // that cannot be undone by returning is navigation nobody trusts.
  for (const [keys, forward] of [["]]", true], ["[[", false]] as [string, boolean][]) {
    const name = `ksavHeading${forward ? "Next" : "Prev"}`;
    Vim.defineMotion(name, (cm: CM, head: object) => {
      const at = cm.indexFromPos(head);
      const to = bridge.heading(at, forward);
      return to == null ? head : cm.posFromIndex(to);
    });
    Vim.mapCommand(keys, "motion", name, { toJumplist: true }, { context: "normal" });
    Vim.mapCommand(keys, "motion", name, { toJumplist: true }, { context: "visual" });
  }

  // Text objects for the units a sefer is made of: `in`/`an` for the note at
  // the caret, `ih`/`ah` for the heading's whole section.
  //
  // # The half of this that was given up on, and should not have been
  //
  // These were written once, `dah` deleted a single character, and they were
  // withdrawn with a paragraph here saying the package "is shipped minified
  // with the identifiers renamed, so the shape it actually wants cannot be read
  // off it". That was wrong, and wrong in the laziest possible way:
  // `@replit/codemirror-vim` re-exports `@replit/codemirror-vim-core`, which
  // ships `vim.js` **unminified**, a quarter of a megabyte of it, with its own
  // test suite beside it. The contract was one directory away the whole time.
  //
  // What it says, and what the first attempt could not have guessed:
  //
  //   * a text object is an ordinary motion that returns `[start, end]`. The
  //     dispatcher reads a returned array as anchor-and-head — there is no
  //     separate kind of command to register.
  //   * `var exclusive = !motionArgs.inclusive` — so with `inclusive` unset the
  //     end is **exclusive**, which is exactly what a half-open span already is.
  //     Setting `inclusive` here would take one character too many.
  //   * `_mapCommand` **unshifts** onto the keymap, so `an` wins over the
  //     built-in `a<character>` rather than losing to it.
  //
  // The symptom is explained by that too: with no mapping in force, `dah` is
  // read as `d` `a` `h` — and `h` is *one character left*. It was never a
  // broken text object; it was no text object at all.
  //
  // Registered in `visual` as well as in `operatorPending`, because `van` is
  // how you look at what `dan` would take before taking it.
  for (const [unit, letter] of Object.entries(UNIT_KEYS) as [SeferUnit, string][]) {
    for (const inner of [true, false]) {
      const name = `ksav${inner ? "Inner" : "Whole"}${unit}`;
      Vim.defineMotion(name, (cm: CM, head: object) => {
        const span = bridge.units(cm.indexFromPos(head))[unit];
        // No note here, no note to take. `null` leaves the caret alone, which
        // makes `dan` outside a note do nothing rather than something.
        if (!span) return null;
        const range = inner && span.inner ? span.inner : span;
        return [cm.posFromIndex(range.from), cm.posFromIndex(range.to)];
      });
      for (const context of ["operatorPending", "visual"]) {
        Vim.mapCommand((inner ? "i" : "a") + letter, "motion", name, {}, { context });
      }
    }
  }
}

/**
 * Every command in the registry, as a `:` command and as `M-x`.
 *
 * Generated from the registry rather than listed, which is the whole reason a
 * full takeover is affordable: Ksav's own keymap standing down would otherwise
 * cost a writer the doors to 113 commands and give nothing back.
 *
 * `M-x` itself is bound to **Ksav's command palette** rather than to the emacs
 * package's own minibuffer, and that is a decision rather than a shortcut. M-x
 * is a prompt over the command list; this application already has one, with the
 * same list, fuzzy matching, the key each command answers to and a description
 * beside it. Building a second, worse prompt so that it could be spelled the
 * same way would be the costume this file's opening paragraph refuses.
 */
function registerCommands(register: (name: string, id: string) => void): void {
  const ids = bridge.commands();
  clashes = clashingNames(ids);
  // The losers of a clash are skipped rather than allowed to overwrite: a name
  // that runs the wrong command is worse than one that runs none, and
  // `nameClashes()` says which pair to go and rename.
  const lost = new Set(clashes.map(([, id]) => id));
  const done = new Set<string>();
  for (const id of ids) {
    const name = commandName(id);
    if (!name || lost.has(id) || done.has(name)) continue;
    done.add(name);
    register(name, id);
  }
}

/**
 * The extension for a mode, fetching the package the first time it is asked for.
 *
 * Returns the plain-editing extension (nothing) when the fetch fails, rather
 * than throwing: a writer who is offline and picks Vim should get an editor that
 * still works and a note saying why the mode did not arrive — not a dead
 * editor. The failure is recorded rather than swallowed.
 */
export async function extensionFor(mode: EditingMode): Promise<Extension> {
  lastError = null;
  if (mode === "default") return EMPTY;
  const already = loaded.get(mode);
  if (already) return already;
  try {
    if (mode === "vim") {
      const { vim, Vim } = await import("@replit/codemirror-vim");
      // `:w` and `:wq`. Vim mode takes Ctrl+S along with everything else, and
      // this is the key a vim user was going to press anyway.
      Vim.defineEx("write", "w", () => bridge.save());
      Vim.defineEx("wq", "wq", () => bridge.save());
      Vim.defineEx("xit", "x", () => bridge.save());
      // Every action, as `:name`. The prefix is the whole name rather than an
      // abbreviation: `defineEx`'s second argument is the shortest unambiguous
      // prefix, and inventing 113 of those by hand is how two of them end up the
      // same and one command becomes unreachable.
      registerCommands((name, id) => Vim.defineEx(name, name, () => bridge.run(id)));
      registerUnits(Vim as unknown as Parameters<typeof registerUnits>[0]);
      // The leader, which is what a hydra has always been.
      //
      // A hydra is a panel that takes the keyboard and answers single letters —
      // *"press a leader, then a letter"* is its whole shape, and vim users have
      // a key for that already. It matters more here than as a convenience:
      // Ksav's own `Mod-Alt-k` is not installed while a mode is on, so without
      // this the hydra would be reachable only by typing `:hydra`, which is the
      // opposite of what it is for.
      //
      // Registered through `mapCommand` rather than fought for in the keymap.
      // The collision this replaces is documented in `main.ts`: vim handles keys
      // from a ViewPlugin DOM handler, so no `Prec` could put a keymap in front
      // of it. Asking vim to run the action *is* the resolution.
      Vim.defineAction("ksavHydra", () => bridge.run("hydra"));
      Vim.mapCommand("\\", "action", "ksavHydra", {}, { context: "normal" });

      // `x` takes a letter with its nikud.
      //
      // *"Does `x` take the letter with its marks or leave them orphaned?"* —
      // asked in the margins, and the answer was measured rather than reasoned
      // about: `x` on the ב of בָּרוּךְ left **ָּרוּךְ**. The dagesh and the kamatz
      // stayed behind, attached to nothing, because vim deletes one UTF-16 code
      // unit and a pointed Hebrew letter is a base plus its combining marks.
      //
      // Not a vim bug. Vim was written for a world where a character is a
      // character, and every editor meeting Hebrew has to answer this for
      // itself. `x` is an *action*, so it can be answered — unlike the text
      // objects above, which need a shape the minified package will not show.
      Vim.defineAction("ksavDeleteCluster", ((cm: {
        indexFromPos(p: object): number;
        posFromIndex(n: number): object;
        getValue(): string;
        replaceRange(text: string, from: object, to: object): void;
        getCursor(): object;
      }, args: { repeat?: number }) => {
        const doc = cm.getValue();
        let at = cm.indexFromPos(cm.getCursor());
        const start = at;
        for (let n = args.repeat ?? 1; n > 0 && at < doc.length; n--) {
          // One grapheme cluster: the base, and every combining mark riding on
          // it. `Intl.Segmenter` is the platform's own answer and knows about
          // more than Hebrew — a writer quoting Arabic or Greek gets it too.
          const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
          const [first] = seg.segment(doc.slice(at))[Symbol.iterator]();
          at += first ? first.segment.length : 1;
        }
        if (at > start) cm.replaceRange("", cm.posFromIndex(start), cm.posFromIndex(at));
      }) as never);
      Vim.mapCommand("x", "action", "ksavDeleteCluster", {}, { context: "normal" });
      // And the palette, for the same reason `M-x` opens it in Emacs mode.
      Vim.defineEx("ksav", "ksav", () => bridge.prompt());
      // Vim's motions work in offsets and know nothing of CodeMirror's atomic
      // ranges, so `l` on a note marker in a body box walked into the hidden
      // note text a character at a time. The caret vanished, and the next
      // letter landed at the marker's far end. The same rule CodeMirror's own
      // arrows follow — a range drawn as one thing is crossed in one step — is
      // applied here to whatever vim motion lands inside one.
      const atomicGuard = EditorView.updateListener.of((update) => {
        if (!update.selectionSet || update.docChanged) return;
        const before = update.startState.selection.main.head;
        const after = update.state.selection.main.head;
        if (before === after) return;
        const forward = after > before;
        for (const facet of update.state.facet(EditorView.atomicRanges)) {
          let hit: { from: number; to: number } | null = null;
          const set = facet(update.view);
          for (let it = set.iter(); it.value; it.next()) {
            if (it.from <= after && after < it.to) {
              hit = { from: it.from, to: it.to };
              break;
            }
          }
          if (!hit) continue;
          const target = forward ? hit.to : hit.from;
          if (target === after) continue;
          const view = update.view;
          queueMicrotask(() => {
            if (!view.state || view.state.selection.main.head !== after) return;
            view.dispatch({ selection: { anchor: target }, scrollIntoView: true });
          });
          break;
        }
      });
      // `status: true` is the `-- INSERT --` line. Without it a modal editor
      // gives no indication of which mode it is in, which is the single most
      // disorienting thing modal editing can do to somebody.
      loaded.set(mode, Prec.highest([atomicGuard, vim({ status: true })]));
    } else {
      const { emacs, EmacsHandler } = await import("@replit/codemirror-emacs");
      EmacsHandler.addCommands({
        ksavSave: { exec: () => bridge.save() },
        ksavPrompt: { exec: () => bridge.prompt() },
      });
      EmacsHandler.bindKey("C-x C-s", "ksavSave");
      // The package binds `M-x` to its own `focusCommandLine`. Ksav's palette is
      // the better prompt over the same list — see `registerCommands`.
      EmacsHandler.bindKey("M-x", "ksavPrompt");
      // M-f and M-b move by words *forward and back in the text*, not to the
      // screen's right and left. The package binds them to cursorGroupRight and
      // cursorGroupLeft, which in an RTL line run the other way — so on a
      // Hebrew line M-f went backwards and M-b forwards, while C-f and C-b in
      // the same package are logical. A writer expects both families to agree.
      EmacsHandler.addCommands({
        ksavWordForward: {
          exec: (handler: { view: EditorView }) => {
            cursorGroupForward(handler.view);
            return true;
          },
        },
        ksavWordBackward: {
          exec: (handler: { view: EditorView }) => {
            cursorGroupBackward(handler.view);
            return true;
          },
        },
      });
      for (const key of ["M-f", "C-Right"]) EmacsHandler.bindKey(key, "ksavWordForward");
      for (const key of ["M-b", "C-Left"]) EmacsHandler.bindKey(key, "ksavWordBackward");
      registerCommands((name, id) => {
        EmacsHandler.addCommands({ [name]: { exec: () => bridge.run(id) } });
      });
      loaded.set(mode, Prec.highest(emacs()));
    }
  } catch (e) {
    lastError = e instanceof Error ? e.message : String(e);
    return EMPTY;
  }
  return loaded.get(mode) ?? EMPTY;
}

/**
 * Switch the editor into a mode.
 *
 * Awaits the import before dispatching, so the editor never spends a frame in a
 * half-configured state — reconfiguring to nothing and then to the mode would
 * drop a keystroke typed in between, and in a modal editor a dropped keystroke
 * is not a lost character but a command that silently did something else.
 */
export async function applyMode(view: EditorView | undefined, mode: EditingMode): Promise<void> {
  if (!view) return;
  const extension = await extensionFor(mode);
  // What actually arrived, which is not always what was asked for: a mode whose
  // package could not be fetched returns the plain-editing extension, and
  // `loadError()` says why. Recording the request rather than the outcome would
  // stand Ksav's own keys down in favour of a mode that is not there — an editor
  // with no bindings at all, which is the one failure worse than the one this
  // whole section is about.
  active = extension === EMPTY || (Array.isArray(extension) && extension.length === 0)
    ? "default"
    : mode;
  view.dispatch({ effects: modeCompartment.reconfigure(extension) });
}
