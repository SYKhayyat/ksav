// The writer's preferences, and the presets that overwrite them.
//
// These are app settings, not document settings — everything that describes how
// *this person* likes to work, plus the page setup that goes on the compile
// request. They are small, they must be readable synchronously while the chrome
// is being built, and losing them costs nothing but a re-tick, so localStorage
// is exactly right for them. (Documents are another matter entirely; see
// `store.ts` for why they are not here.)

import type { DocConfig } from "./api";
import { DOC_DEFAULTS } from "./engine.gen";
import { makeWiring } from "./wiring";
import * as runtime from "./runtime";
import type { Lang } from "./i18n";
import { budgetFromSettings } from "./compiletime";
import { readShell, SHELL_DEFAULTS, type ShellSettings } from "./shellsettings";

// `Layout` and `PreviewSide` are gone (#434, #450): the pane tree owns how the
// window is divided, and `pageView` is the one thing `Layout` still meant. A
// reader of `DEFAULTS` who saw `layout: "two"` believed a fresh window opened
// source + preview, and it opens the source alone.

// **This no longer extends `DocConfig`,** and that is the fix rather than a
// tidy-up.
//
// It did — `Settings extends Omit<DocConfig, "lang">` — so every one of the
// thirty page-setup fields existed twice: once on the document, where B26 put
// it, and once here. Thirty duplicated fields, and the reader that chose
// between them (`now()` in `main.ts`) fell through to this copy whenever the
// document had not said, which for the four per-edge margins and the note
// region is their **normal** state: absent means *"follow the one margin"* and
// *"decide from the document"*. So the settings panel could print a top margin
// the document was not laid out on, and the writer had no way to tell which of
// the two numbers the page had used.
//
// The app does need one page setup of its own — *what a new document starts
// like*, which is what Word calls **set as default** — and that is `newDocument`
// below. One field, holding a `PageSetup`, instead of thirty fields holding a
// second opinion about the open document.
//
// `settings.lang` was already the exception that proved it: it is the language
// of the *interface*, a different choice from the language of the document, and
// conflating the two would silently typeset a document wrong. Every other page
// field had exactly the same problem and no `Omit` to say so.
export interface Settings {
  lang: Lang;
  /**
   * The page setup a **new** document starts with (B26).
   *
   * Only what differs from the shipped defaults, the same subtraction
   * `ownPageSetup` makes for a document — so a writer who has never pressed
   * *set as default* stores nothing at all, and a field added to `DocConfig`
   * next year reaches them.
   */
  newDocument?: PageSetup;
  theme: "light" | "dark";
  /**
   * The window's arrangement: a tree of panes (`panes.ts`).
   *
   * `unknown` here on purpose. This module is loaded before anything that knows
   * what a pane is, and importing the type would put a dependency on the shape
   * of the window into the module that decides whether spell-check is on. The
   * one reader casts it, and `panes.ts` owns the shape.
   *
   * Persisted because an arrangement a writer built and lost on restart is
   * worth less than no arrangement at all.
   */
  panes?: unknown;
  /**
   * The tab strip: every arrangement, and which one is showing.
   *
   * `unknown` for the same reason `panes` is — this module is loaded before
   * anything that knows what a tab is, and `tabs.restore` refuses a shape it
   * does not recognise rather than trusting what came out of storage.
   *
   * Documents are deliberately **not** in here. A tab does not own its
   * documents; the open set does. Persisting them per tab is how the same
   * document ends up open twice with two carets.
   */
  tabs?: unknown;
  /**
   * The writer's named layouts (`layouts.NamedLayout`): windows kept under a
   * name and applied to any document, series by role. A layout is *work* —
   * "gemara left, my notes right, the printed page underneath" — and rebuilding
   * it by hand every session is the tax that makes a writer stop using it.
   */
  namedLayouts?: unknown;
  /**
   * Whether the outline and the notes list **float over** the document or take
   * a pane of their own.
   *
   * Asked for twice in the margins, about two different drawers, in the same
   * words: a panel that covers the source is a panel you have to close to read
   * what it is telling you about. `float` is what this application always did
   * and stays the default, because it is what a narrow window wants; `pane`
   * shifts the others open, which is what a wide one does.
   */
  panelPlacement?: "float" | "pane";
  /**
   * The source pane, dressed as a sheet of paper — what Word calls print layout.
   *
   * Was one of three values of `layout`, which conflated it with *how the
   * window is divided*. It is not that: it is how one pane is drawn, and it
   * survived the move to a pane tree because a writer who wants to see a page
   * while typing is asking a real question. See `applyPageView` in `main.ts`.
   */
  pageView?: boolean;
  /**
   * The **preview's** zoom, despite the name.
   *
   * `previewStyle` is its only reader and always was, so this has never been an
   * application zoom — it is one of the two the writer asked for, and the name
   * stays because settings are stored by key and renaming it would throw away
   * the zoom of everybody who has ever set one. `zoom.ts` holds the bounds, the
   * step, and which of the two a zoom command means; `FIELD_OF` there is how the
   * rest of the app refers to this field without having to know its history.
   */
  zoom: number;
  /**
   * The **source's** zoom — the size of the text being typed.
   *
   * The half that did not exist. The editor was a fixed 15px with no control
   * anywhere, which is the whole of *"zoom in the source and in the preview"*.
   * Applied as `--source-zoom` on the root element, which both the ordinary
   * editor rule and the page-view one multiply their own base size by.
   */
  sourceZoom?: number;
  // Fit the page to the preview pane, which is what Word does and the reason
  // nobody meets the 1366×768 overflow there. When on, `zoom` is not consulted.
  fitWidth?: boolean;
  outline?: boolean;
  /** The notes pane — Word's navigation pane, for the document's notes. */
  notesPane?: boolean;
  /**
   * The marks pane — every semantic mark in the document, grouped by class.
   *
   * The third of the three list surfaces, and the one the mark register needed:
   * a collection nothing shows you is a collection you have to take on trust.
   */
  marksPane?: boolean;
  nikud?: boolean;
  autocomplete?: boolean;
  /**
   * Close a bracket when one is opened. On, and asked for by name.
   *
   * Separate from `autoPairQuotes` because they are separate questions with
   * opposite answers in Hebrew, and a single "auto-close" switch would have made
   * turning quotes on cost you the brackets.
   */
  autoPairBrackets?: boolean;
  /** The same for `"` and `'`. Off: see `pairedDelimiters` in `main.ts`. */
  autoPairQuotes?: boolean;
  /**
   * Draw the spaces and tabs that are otherwise invisible.
   *
   * **Off by default, and that is a readability decision rather than a
   * completeness one.** A space between two words is prose; a paragraph of Hebrew
   * with every one of them dotted is unreadable. What this shows is the
   * whitespace that is *not* prose — a run, a leading space, a trailing one, any
   * tab — which is what `whitespace.ts` explains.
   *
   * It is here beside the pairing switches because both are "what the editor does
   * while you type", and neither is about the document.
   */
  showWhitespace?: boolean;
  /**
   * What a plain click on a tag's opening `[` selects.
   *
   * `whole` by default, because moving a note is the thing there is no other way
   * to do, and retyping the words inside one is what a click has never been for.
   * It is a setting and not an answer because it is a preference, and because
   * `Alt`+click already selects the other one — so neither is ever out of reach.
   */
  clickSelectsTag?: "body" | "whole";
  /**
   * #84 — the indent view. Off by default: it is a presentation choice, and
   * nothing here ever writes to the document.
   */
  indentView?: boolean;
  /**
   * #85 — how far to dim every line outside the tag the caret is in, as 0-100.
   *
   * A dial and not a switch, because dimming is calibrated for code and a Hebrew
   * sefer's lines are already hard to read. `0` is off, and off costs nothing: the
   * viewport walk is not entered at all.
   */
  dimOutsideTag?: number;
  /** #89 — the minimap. Off by default; it is a panel you open. */
  minimap?: boolean;
  /** #89 — paint problems and spellings in the minimap, or leave it plain shape. */
  minimapColors?: boolean;
  /**
   * Where the writer put the minimap, in pixels from the viewport's top-left.
   *
   * Remembered because the strip has no natural home — a convenience that has to be
   * re-placed every session is a chore, and chores are how a feature gets switched
   * off and left off.
   */
  minimapAt?: { x: number; y: number };
  /** Spaces of indent per level. `2`, the engine's own table indent. */
  indentAmount?: number;
  /** Bodies below this many words are left completely alone. */
  indentMinWords?: number;
  /** Share of the pane width the indent may use, as 0-100. */
  indentPercent?: number;
  /**
   * Reopen a menubar menu scrolled where it was left, rather than at the top.
   *
   * Off, so menus open at the top — which is what was asked for and what a menu
   * does everywhere else. Kept as a switch because somebody working through one
   * long stretch of the Insert menu wants the other behaviour, and that is a
   * preference rather than a mistake. See `lazyMenu`.
   */
  keepMenuPosition?: boolean;
  /**
   * The furniture: which shell is drawn and how (#233, `ui-architecture.md` §7).
   * Always whole once loaded — `loadSettings` runs it through `readShell`.
   */
  shell?: ShellSettings;
  /**
   * Let the context strip appear in plain prose as well as in structure.
   *
   * **Off**, and the story of why it was ever on is worth keeping, because both
   * halves of it were right.
   *
   * The strip carries the operations for whatever the caret is standing in — a
   * list, a table, a heading. In plain prose there is nothing to carry, so it
   * used to empty itself and vanish, and a margin note said what that looked
   * like: *"header was greyed out and no reason was given"*. The answer was to
   * say so rather than disappear, and the strip in prose became a sentence —
   * *"Prose — no structure here to act on"* — with the one operation a writer
   * standing in prose can actually perform beside it.
   *
   * Read as a bug report from the other side: *"there is an annoying popup that
   * says 'Prose — not structure here to act on'. I don't know why it popped up
   * or what it is."* A strip that appears while you type, to tell you that
   * nothing is available, is a notification about the absence of a feature —
   * and the one button on it is in the Insert menu and on `makeList`'s own key
   * besides. So the honest strip stays available and stops being the default:
   * it is worth something to the writer who wanted an explanation, and it is
   * worth nothing to the writer who is typing a paragraph.
   */
  proseStrip?: boolean;
  spellcheck?: boolean;
  /**
   * Check the words inside comments and folds as well.
   *
   * Off, because the checker's own rule is *never underline what does not
   * print* and a comment does not print. But a comment is still prose somebody
   * typed — a note to a chavrusa, a paragraph parked while it is reworked, the
   * label on a fold — and for a writer who uses them that way an unchecked one
   * is the only unchecked text in the sefer.
   */
  spellcheckComments?: boolean;
  /**
   * Which halves of the bundled Hebrew dictionary to check against.
   *
   * The dictionary is two vocabularies, built from two corpora: the **Torah**
   * half (Mishnah, Shulchan Arukh, Mishnah Berurah, Rashi, plus the hand-curated
   * Talmudic and citation apparatus) and the **modern** half (Project
   * Ben-Yehuda's 26,000 public-domain works — the ordinary literary Hebrew of the
   * last two centuries). Both are on by default, because a checker that
   * underlines correct words teaches people to ignore it.
   *
   * A writer who is writing a sefer can turn the modern half off and stop being
   * offered `עיתון` as a correction for a word in a Rashi; a writer drafting a
   * letter can turn the Torah half off and stop being offered `ודו"ק`. Each
   * switch is a complete dictionary on its own — the words both corpora know are
   * in both — and neither can ever remove the product's own vocabulary, which is
   * a third layer no setting touches.
   */
  spellModernHebrew?: boolean;
  spellTalmudicHebrew?: boolean;
  /**
   * When the tab strip is on screen: always, only with more than one
   * arrangement, or never.
   *
   * `always` by default, and that is a reversal. The strip used to appear only
   * at two tabs, on the argument that a row of chrome showing a single tab tells
   * a writer nothing — which is true, and which hid the `+` that makes the
   * second arrangement, so the feature's only visible door opened once you had
   * already used it. The report was *"I don't see how to make a new tab"*.
   *
   * `auto` is that old behaviour, kept for the writer who has learned the
   * feature and wants the row back; `never` for the one who works a single
   * arrangement and would rather have the keys. See `tabs.stripVisible`.
   */
  tabStrip?: "always" | "auto" | "never";
  /**
   * Whether a box that points at another scrolls when that box scrolls.
   *
   * This is a correction, and it is worth stating what it used to be. The
   * setting was labelled *"synced scrolling"* and gated two things: the preview
   * following the caret, and a click in the source revealing its place in the
   * preview. It did **not** gate scrolling one pane and having the other
   * follow — that was, and still is, the pane strip's own link toggle — so the
   * one checkbox named after synced scrolling was the one control in the
   * application that could not turn synced scrolling off.
   *
   * It now means what it says. The three behaviours it used to stand in for
   * have their own switches below, because the report was *"there should be a
   * way to disable that clicking on src brings to preview and the opposite —
   * each independently"*, and that is only answerable once each of them is a
   * separate thing to disable.
   *
   * Both this and a box's own link have to be on. They are not duplicates: the
   * link says *this box points at that one*, which is an arrangement (#460),
   * and this says *following scrolls at all*, which is a habit.
   */
  syncScroll?: boolean;
  /**
   * Whether moving the caret scrolls the preview to the caret's line.
   *
   * On, because *"if the cursor is somewhere, that is what should match"*. Off
   * for the writer who reads one part of the page while editing another, where
   * every arrow key drags the preview back.
   */
  followCaret?: boolean;
  /**
   * How long one compile may take before the editor stops waiting, in **seconds**.
   *
   * Unset is the ordinary state and means *whatever this build was configured
   * with*: the engine serves `KSAV_COMPILE_TIMEOUT_MS` to the page it serves, the
   * desktop shell hands the same number over at startup, and the offline build
   * keeps the default. That is #109's arrangement, and it exists because a writer
   * on a big sefer and a deployment serving one are two different people.
   *
   * What was missing (#213) is the writer's own say: a slow machine opening a
   * 634 KB sefer, or a document that legitimately takes longer than the default,
   * had no way to ask for more time short of an environment variable. Unset
   * *falls back* to the build's number rather than overriding it, so an existing
   * writer notices nothing until they ask — and an operator's raised budget is
   * still honoured.
   */
  compileBudgetS?: number;
  /** Whether clicking in the source reveals that spot in the preview. */
  clickToPreview?: boolean;
  /**
   * Whether clicking the preview puts the caret on the word clicked.
   *
   * The only one of the four that had no gate at all — not off by default, but
   * genuinely unswitchable, which is why the request named this direction
   * explicitly.
   */
  clickToSource?: boolean;
  /**
   * Where a revealed spot lands in the pane it is revealed in.
   *
   * `match` puts it at `syncMatch`'s alignment point — the middle by default —
   * which is what a jump wants: the thing asked for, centred, with its
   * surroundings visible on both sides.
   *
   * `keep` puts it at the same height in the target pane that it was clicked at
   * in the source one. Nothing moves further than it has to, so the eye does not
   * have to re-find the line; the cost is that a click near the foot of a pane
   * reveals its answer near the foot, with nothing after it on screen.
   */
  clickTarget?: "match" | "keep";
  /**
   * Which panes a panel row takes you to.
   *
   * Clicking a heading in the outline moved the caret in the source and left the
   * preview where it was — so the one surface whose whole job is *"take me to
   * that chapter"* took you there in the pane you were not necessarily reading.
   *
   * The three answers are the three a writer can want, and which is right
   * depends on how the panes are arranged rather than on anything the product
   * can work out: reading the preview full-width, `preview`; writing with the
   * source in front, `source`; two panes side by side, `both`.
   *
   * It governs every panel row that goes somewhere — the outline, the notes
   * pane, the marks pane — because they are one act (`runtime.jumpTo`) reached
   * through three lists, and a per-panel setting would be three names for one
   * question. The label says "a panel row" for that reason.
   */
  outlineJump?: "source" | "preview" | "both";
  /**
   * What happens to the arrangement you are standing in when you open a
   * document.
   *
   * # The model, stated against Emacs
   *
   * `panes.ts` takes Emacs as its reference point, and this setting is the
   * question that model asks first: *which window does the buffer appear in?*
   * The three answers are Emacs's three, named by the commands a writer already
   * knows from there:
   *
   * · `current` — **`C-x b` / `C-x C-f`.** The document arrives in the window
   *   you are in, replacing what that window showed. The arrangement is
   *   untouched: splits, pane sizes, roles and caret positions stay exactly as
   *   they were, because they belong to the arrangement and not to the document.
   *   This is the Emacs answer to "open a document", and it is the default.
   * · `reuse` — **the `xref`/occur jump.** If an arrangement is already showing
   *   that document, go to it rather than opening it a second time; make a new
   *   arrangement only when none is. Reading a sefer in one tab and wanting the
   *   other tab you left it in, this is the one that takes you back.
   * · `newTab` — **`C-x 4 f` / `C-x 5 f`.** Always an arrangement of its own, even
   *   onto a sefer already on screen. Two views of one document with independent
   *   scroll and caret, which is a thing `panes.ts` supports on purpose.
   *
   * # Why the default moved twice, and what settled it
   *
   * The first report was *"opening a document replaces the one I had open"*, and
   * it was true of every route into a document — the switcher, the Documents
   * menu, the library, opening a file, an import, a share link, a rescued draft.
   * Each called `openDoc` directly, which put the arriving sefer into the panes
   * the writer was already using. Nothing was lost from disk; what was lost was
   * the arrangement, which for somebody comparing two seforim side by side is
   * the work. The answer then was `reuse`, and the `⧉` control already opened a
   * second arrangement, so the capability had been there and the default was the
   * other way round.
   *
   * The second report is UAT item 34: *"opening a new or different document
   * within a tab is not intuitive; the desired mental model is Emacs-like."*
   * Both reports are about the same act, and they disagree — which is why this
   * is now `current`: the writer's stated model is the one the rest of this file
   * is built on, and "replaces what I had open" is only half of that complaint.
   * What the first report needed was not a different default but a *choice*, and
   * a visible one; `newTab`, `⧉` on the rows, and this setting are what it gets.
   *
   * The line each default draws in the sand is the same either way: a document
   * opened into an arrangement **keeps the arrangement**.
   *
   * # What it does not govern
   *
   * *Switching*, never *opening*: closing a document, deleting one,
   * `goToLastDoc` and the session restore all pick a document to show in the
   * arrangement that is already there, and a new tab for any of them would be a
   * tab nobody asked for. `openDoc` is the switch; `enterDoc` in `tabstrip.ts`
   * is the one door an *opening* comes through, and it is the only reader of
   * this value.
   */
  openIn?: "reuse" | "newTab" | "current";
  /** In the writer, what Backspace/Delete onto a note marker does (frontends §2). */
  noteDelete?: "twoStep" | "immediate";
  /**
   * Where the two panes line up: the top, middle or bottom of the viewport. The
   * line at that point of the source is put at the same point of the preview —
   * and when the caret is on screen it is the caret's line that is matched, so
   * "where I am looking" and "where I am typing" agree. Defaults to the middle,
   * which is what a writer watching their own line wants; the top is right for
   * reading straight down.
   */
  /**
   * Where two linked panes line up, and `direction` is the answer the report
   * asks for.
   *
   * > *"Scrolling down should match top-to-top, scrolling up should match
   * > bottom-to-bottom."*
   *
   * Which is what reading actually wants and what a fixed anchor cannot give.
   * Scrolling down, the interesting line is the one arriving at the **top** of
   * the pane; scrolling up, it is the one arriving at the **bottom**. A fixed
   * middle is a compromise that is wrong in both directions by half a viewport,
   * and a fixed top is right going down and useless coming back.
   *
   * The three fixed answers stay, because a writer who wants the line they are
   * on pinned to one place while they read wants exactly that and not a rule
   * that moves.
   */
  syncMatch?: "direction" | "top" | "middle" | "bottom";

  /**
   * How far a pane must move before its partner follows, in pixels.
   *
   * A trackpad emits a scroll event for a two-pixel drift, and following one is
   * a preview that shivers while a writer rests two fingers on the pad. Zero
   * turns the dead zone off for somebody who wants the old behaviour.
   */
  syncDeadZone?: number;

  /**
   * How long after the last movement the follow settles to the exact answer.
   *
   * The follow while a pane is *moving* is an estimate — `scrollmap.ts`'s
   * printed map, which is a line-height model and costs nothing. The exact
   * answer is the compiler's, and asking it per scroll event would be a layout
   * per frame. So: estimate while moving, and once the movement stops, ask the
   * engine where that line really printed and settle there.
   *
   * Milliseconds. Long enough not to fire mid-flick, short enough that the
   * settle is part of the same gesture.
   */
  syncSettleMs?: number;

  /**
   * Whether the settle happens at all.
   *
   * On by default. Off is for a very long sefer on a slow machine, where a
   * layout after every scroll is a cost a writer may not want to pay — and
   * saying so is better than a setting that quietly does nothing, which is the
   * other way this could have gone.
   */
  syncExact?: boolean;
  /**
   * How quickly the preview chases the writing. One page compiles in tens of
   * milliseconds, but a whole sefer takes seconds, and recompiling that on every
   * pause in a long chapter is the lag the report was about. `live` recompiles a
   * quarter-second after the last keystroke; `relaxed` waits longer, so a big
   * sefer is laid out once the writer has actually stopped rather than between
   * every sentence. Both are exact — this trades how often the layout runs,
   * never whether it is right.
   */
  /**
   * How the preview keeps up: as you type, once you stop, or when you say.
   *
   * `manual` is the third and it is not merely a longer delay — the preview
   * updates on a press and on nothing else, and says so on the page while it is
   * behind. See `compile.isStale`.
   */
  previewDelay?: "live" | "relaxed" | "manual";

  /**
   * Which document a search reads: what was typed, what printed, or both.
   *
   * `source` is the default and is what the application has always done — the
   * editor's own find panel over the buffer. The other two open the find
   * drawer, which reads the printed text off the laid-out page rather than
   * re-reading the source under a second name; see `find.ts` for why that
   * distinction is the entire feature.
   */
  searchScope?: "source" | "preview" | "both";

  /** Whether a search tells `A` from `a`. Off by default: Hebrew has no case. */
  searchCaseSensitive?: boolean;

  /**
   * Whether a siman or se'if series renumbers itself when it goes out of order.
   *
   * A siman's number is written into the source by hand — that is what a siman
   * *is* — so deleting one in the middle leaves every number after it wrong.
   * The insertion path has always renumbered; delete and move are not
   * insertions and had only a lint on the line. On by default, because a sefer
   * with two simanim numbered ב׳ is wrong on the page, in the index and in the
   * outline, and reads as a typo rather than as a consequence of an edit made
   * three screens ago.
   *
   * Off leaves the lint, which is what this did before: the mark on the line
   * and one click to fix it.
   */
  renumberAuto?: boolean;

  /**
   * Whether an automatic renumber says that it happened.
   *
   * On by default, and the item asks for it in those words. Software that
   * rewrites the writer's own characters and says nothing is software the
   * writer cannot trust, however right it is.
   */
  renumberReport?: boolean;

  /**
   * Keep the deferred bodies at the foot of the file in one block per
   * apparatus, with a separator naming each.
   *
   * Off by default, which is one run in reading order — what this has always
   * done and what a sefer with one apparatus wants. On, the bodies are
   * grouped by apparatus **first** and kept in reading order within each
   * group: the filing rule is not abandoned, it is applied per block.
   */
  deferGrouped?: boolean;

  /**
   * How a sorted commentary's own notes are numbered when it is laid beside its
   * base text (#64): `reserve` gives them a channel of their own at the page
   * foot, `append` collects them at the end. The document's own `#ערוץ`
   * declaration is what a sort reads; this is the answer the next sort is asked
   * with, so a writer who wants one answer says it once.
   */
  linkedInterweave?: "reserve" | "append";

  /**
   * Whether a sort also copies the base text's headings into the commentary
   * (#68). Off unless the writer ticked it once; the dialog remembers the
   * answer, so a transfer is one tick away rather than a form filled again.
   */
  linkedHeadings?: boolean;

  /**
   * Which base heading levels a transfer copies (#68), written as the field
   * reads it — `1, 2`. Empty means every level; `2` copies the chapters only.
   */
  linkedHeadingLevels?: string;

  /**
   * How far a copied heading is moved down (positive) or up (negative) in
   * levels (#68). `1` turns the base's `כותרת1` into the commentary's `כותרת2`,
   * so the commentary can keep a title of its own at level 1.
   */
  linkedHeadingShift?: number;

  /**
   * How many restore points one document keeps, and how much room they may take.
   *
   * Two ceilings and not one, because either alone is wrong: fifty snapshots of
   * a big sefer is tens of megabytes, and a byte cap alone would let a one-line
   * document accumulate restore points without end. Both were constants in
   * `docs.ts` — judgement calls with the shipped value as the only value — and
   * both are here now with those values as their defaults. `docs.historyLimits`
   * clamps them, because what a sane ceiling is belongs to the feature rather
   * than to the row that sets it.
   */
  maxSnapshots?: number;
  maxHistoryMB?: number;
  autosaveFile?: boolean; // write back to the bound file on a timer, not only on Ctrl+S
  /**
   * Take a snapshot on a timer, or leave the history to the writer's own hand.
   *
   * > *"Automatic snapshots, or automatic turned off and taken by hand."*
   *
   * Both halves of that were missing. The cadence was a bare `180000` in a
   * `setInterval` at the bottom of `main.ts` — not a setting, not a number
   * anybody could see, and not switchable off — and "by hand" existed only as a
   * button inside the history panel, which is a door you have to already be
   * behind. The rule for what the pair means is `docs.autoInterval`; this is
   * only where the answer is kept.
   */
  autoSnapshot?: boolean;
  /** Minutes between automatic snapshots. Ignored when `autoSnapshot` is off. */
  autoSnapshotMinutes?: number;
  customCommands?: string; // user #let definitions, prepended at compile
  snippets?: string; // "abbrev = expansion" per line, expanded on Tab
  keybindings?: Record<string, string>; // action id -> key combo override
  reviewer?: string; // the name that goes on this person's review comments
  /**
   * Where a note's prose sits in the file: in the sentence, at the foot of the
   * file, or at the end of its own section. See `deferred.BODY_HOMES`.
   *
   * A habit, not a document property — the page is byte-identical whichever
   * answer it gets — so it belongs to the person and has to outlive the tab.
   */
  noteBodyHome?: "inline" | "file" | "section" | "companion";
  /**
   * The two-answer version of `noteBodyHome`, still written and still read.
   *
   * Kept in step by the row that sets the new one, because a preference with two
   * spellings that can disagree is the defect family this repository is named
   * for — and because a writer who set this before there was a third answer must
   * not have to set it again.
   */
  deferNoteBodies?: boolean;
  /**
   * Per destination, where that kind of note's prose is written — keyed by the
   * destination's own id, so a writer can keep footnotes in the sentence while
   * the haaros at the back collect into a block at the end of the source. A
   * destination with no entry falls back to `noteBodyHome`.
   */
  noteBodyPlacement?: Partial<Record<string, "inline" | "file" | "section" | "companion">>;
  // Per-operation hydra key overrides, `{"table.rowDelete": "r"}`. Generated
  // keys are deterministic; this is how a writer overrules one, the same way
  // `keybindings` overrules a shortcut.
  hydraKeys?: Record<string, string>;
  // Recorded macros. A property of the person: they travel with the writer, not
  // with any one sefer.
  macros?: unknown;
  // Modal editing, for the people who cannot type without it. A property of the
  // person, not of the sefer — a document opened on someone else's machine must
  // not put them into vim.
  editingMode?: "default" | "vim" | "emacs";
  /**
   * What a tab that is not on screen does about its page.
   *
   *   `keep`     — nothing compiles while you are elsewhere, and coming back
   *                shows the page this document had when you left it while the
   *                fresh one is computed. No wait, no background work, and
   *                never a blank pane.
   *   `idle`     — unfocused documents recompile quietly whenever you stop
   *                typing, so every tab is always current. Real background CPU:
   *                six open seforim are six layouts nobody asked for.
   *   `onSwitch` — nothing is kept and nothing runs unseen. Switching blanks
   *                the pane until the compile lands.
   */
  tabCompile?: "keep" | "idle" | "onSwitch";
  // How fast the floating surfaces (drawers, menus, lists) follow a wheel, as a
  // multiple of what the platform delivered. 1 is native — what every desktop
  // app does — and anything else is the writer's answer to the touchpad this
  // machine really has. See `scrollpolicy.ts`.
  scrollSpeed?: number;
  // Dim everything but the paragraph being written, and keep the caret line
  // vertically centred.
  focusMode?: boolean;
  typewriter?: boolean;
  /** Where typewriter scrolling parks the caret line, as a share of the pane
   *  from its top: a third down, halfway, or two thirds. */
  typewriterAnchor?: "upper" | "center" | "lower";
  // Ask GitHub once a day whether there is a newer release. Desktop only, and
  // the request carries nothing — no identity, no version, no document.
  checkUpdates?: boolean;
}

/** The font families the engine bundles. Anything else must be attached to the
 *  document (see `addFont`) — there is no system font access from wasm.
 *
 *  Re-exported from the generated table rather than listed: the font menu and
 *  the licence notice are the same set of embedded files seen from two ends, and
 *  the engine is the end that actually embeds them. */
export { BUNDLED_FONTS } from "./engine.gen";

export const DEFAULTS: Settings = {
  // No page setup here any more. It used to spread `DOC_DEFAULTS` — the
  // engine's own `DocConfig::default()`, generated so the two sides could not
  // disagree — into this object, which put a second copy of every page field
  // beside the document's own. The generated defaults are still the one source;
  // they are read by `defaultPageSetup()`, which is what a document falls back
  // to, and by nothing else.
  //
  // `newDocument` is absent, which is the honest starting state: a writer who
  // has never pressed *set as default* has expressed no opinion about what a new
  // document looks like, and the shipped defaults answer for them.
  lang: "he",
  theme: "light",
  zoom: 1,
  sourceZoom: 1,
  fitWidth: true,
  autoSnapshot: true,
  autoSnapshotMinutes: 3,
  editingMode: "default",
  tabCompile: "keep",
  focusMode: false,
  typewriter: false,
  typewriterAnchor: "center",
  scrollSpeed: 1,
  checkUpdates: true,
  autocomplete: true,
  autoPairBrackets: true,
  autoPairQuotes: false,
  showWhitespace: false,
  clickSelectsTag: "whole",
  indentView: false,
  dimOutsideTag: 55,
  minimap: false,
  minimapColors: false,
  minimapAt: undefined,
  indentAmount: 2,
  indentMinWords: 4,
  indentPercent: 50,
  keepMenuPosition: false,
  shell: { ...SHELL_DEFAULTS },
  proseStrip: false,
  spellcheck: true,
  spellcheckComments: false,
  spellModernHebrew: true,
  spellTalmudicHebrew: true,
  tabStrip: "always",
  syncScroll: true,
  followCaret: true,
  clickToPreview: true,
  // On, which is what it has always effectively been: this direction had no gate
  // at all, so turning it into a setting must not turn it into a setting that
  // starts off.
  clickToSource: true,
  clickTarget: "match",
  // What it did before it was a choice, so an existing writer notices nothing
  // until they ask for more.
  outlineJump: "source",
  // Not the old behaviour, and deliberately: the old behaviour is the reported
  // bug. `reuse` costs a writer who works in one document nothing — the sefer
  // they open is not already in a tab, so they get the one tab they had — and
  // gives the writer with two seforim their arrangement back.
  openIn: "current",
  // The destination per the spec, held back to the old behaviour until the
  // stops have been felt. See the field's own note.
  noteDelete: "twoStep",
  // `direction`, and not `middle`, which is what it shipped as. The report is
  // about reading rather than about preference: a fixed anchor is wrong in one
  // of the two directions and the writer notices it every time they scroll back.
  syncMatch: "direction",
  syncDeadZone: 6,
  syncSettleMs: 150,
  syncExact: true,
  previewDelay: "live",
  // What the application has always searched. A new scope is an option, not a
  // change of what happens to a writer who never opens the settings.
  searchScope: "source",
  searchCaseSensitive: false,
  // On, which is what the item asks for. The lint stays as the surface for
  // anybody who turns it off.
  renumberAuto: true,
  renumberReport: true,
  deferGrouped: false,
  linkedInterweave: "reserve",
  linkedHeadings: false,
  linkedHeadingLevels: "",
  linkedHeadingShift: 0,
  autosaveFile: true,
};

/** The page-setup subset that goes on a compile request. */
/**
 * The page-setup fields, as opposed to the fields about the application (B26).
 *
 * The split this list *is*: font, paper, margins and direction are facts about a
 * document. Theme, zoom, which side the preview sits on and whether spell-check is
 * on are facts about the person sitting in front of it. They lived in one object,
 * so opening an English document and then a Hebrew one meant changing the
 * direction by hand — and `fixes.md` had already called this *"the real fix and a
 * larger change than anything in this file."*
 */
export const PAGE_FIELDS = [
  "font",
  "size_pt",
  "margin_cm",
  "dir",
  "numbering",
  // Two fields, one control. `justify` is the boolean this has always had;
  // `text_align` is the edge, and it wins when it is set. `alignChoice` /
  // `alignSetup` below are the only two places that know the pair exists — see
  // them for why it is a pair rather than a fourth value of a single field.
  "justify",
  "text_align",
  "line_spacing_em",
  "para_spacing_em",
  "first_line_indent_em",
  "columns",
  "line_numbers",
  "paper",
  // A page size in centimetres, for the sizes no standard names — a sefer is
  // routinely printed at 17×24 or 20×27, and the only answer used to be the
  // nearest A-size. Both or neither: Typst's width/height override `paper`
  // entirely, so half a size is a shape nobody asked for.
  "page_width_cm",
  "page_height_cm",
  "hebrew_numbering",
  "header",
  "footer",
  // Two-sided page setup. Every one of these describes the *sefer* — how it will
  // be bound, what runs across the top of a left-hand page — so they belong to
  // the document exactly as the margin does, and travel with the file.
  "margin_top_cm",
  "margin_bottom_cm",
  "margin_inner_cm",
  "margin_outer_cm",
  "gutter_cm",
  "two_sided",
  "header_even",
  "header_odd",
  "footer_even",
  "footer_odd",
  "head_align",
  // What a too-small reserve does when the foot regions declare more than it
  // holds: grow (default), refuse, or — once the walk caps at the strip — flow.
  // A fact about the document's geometry, so it travels with the file.
  "reserve_overflow",
  // The strip itself, in cm. Absent = decide from the document.
  "notes_region_cm",
  // The two ceilings on a `#כלול` expansion, and **a property of the document**
  // rather than of the machine: a sefer that genuinely needs half a million lines
  // of expanded text must be able to say so, and one that has gone wrong must be
  // stopped rather than laid out for sixteen seconds. Two and not one, because
  // they answer different questions — see the engine's `include::Limits`.
  "max_lines_warn",
  "max_lines_refuse",
  // Metadata and the export standard: also facts about the document, not about
  // the machine it is being written on. `pdf_pages` is deliberately absent —
  // "just pages 4 to 9" is a property of one export, not of the sefer.
  "title",
  "author",
  "keywords",
  "pdf_standard",
  "pdf_tagged",
  // Which engine prints the sefer, and what it does with what that engine
  // cannot print (BACKENDS.md Q1, Q2): facts about the document, so a sefer set
  // for LaTeX opens set for LaTeX on any machine.
  "engine",
  "unprintable",
  "prevent_orphans",
  // One page, as tall as the sefer is. A property of *the document* and not of
  // the preview: the same sefer printed is the one exported, and a mode that
  // showed a writer a page shape their PDF does not have would be the preview
  // lying about the page — which is the defect this repository is named for.
  "continuous",
  // Whether a companion volume is written as its own file or bound behind the
  // body. A page field like any other: it is a property of the document and not
  // of one export, because the same sefer printed twice is printed the same way.
  "separate_volume",
] as const;

const KEY = "ksav.settings";

/**
 * What the last load could not read, if anything.
 *
 * Not decoration. Every preference a writer had ever set was being thrown away
 * on every single boot — see [`loadSettings`] — and the reason it survived for
 * as long as it did is that the failure had nowhere to go. A load that falls
 * back to the defaults is a load that has silently un-chosen everything the
 * person chose, and it has to be able to say so.
 */
let loadFailure: string | null = null;

/**
 * The JSON shape a preference must have, for the fields `DEFAULTS` cannot
 * describe (they have no default and are absent until the writer sets them).
 *
 * The stored blob is somebody else's JSON — hand-edited, written by an older
 * build, or damaged. A wrong-typed preference was carried straight into the
 * code that reads it, and the failures were a crash on a first-run window:
 * `customCommands: 9` reached `text.trim()` in the compile path, and the crash
 * panel appeared over the welcome page. Page setup already had a type check
 * (`readPageSetup`); these are the rest of the fields that are not in
 * `DEFAULTS`, and the ones `DEFAULTS` does describe are checked against its
 * own type below.
 */
const OPTIONAL_SHAPES: Readonly<
  Record<string, "string" | "number" | "boolean" | "object" | "array">
> = {
  newDocument: "object",
  panes: "object",
  tabs: "object",
  namedLayouts: "array",
  panelPlacement: "string",
  pageView: "boolean",
  outline: "boolean",
  notesPane: "boolean",
  marksPane: "boolean",
  nikud: "boolean",
  compileBudgetS: "number",
  maxSnapshots: "number",
  maxHistoryMB: "number",
  customCommands: "string",
  snippets: "string",
  keybindings: "object",
  reviewer: "string",
  noteBodyHome: "string",
  deferNoteBodies: "boolean",
  noteBodyPlacement: "object",
  hydraKeys: "object",
  macros: "array",
  minimapAt: "object",
};

/** The JSON shape of a value, for comparing a stored preference to its type. */
function shapeOf(value: unknown): string {
  if (Array.isArray(value)) return "array";
  if (value === null) return "null";
  return typeof value;
}

/** The shape `key` must have, or null when this build does not know the name. */
function expectedShape(key: string): string | null {
  const shipped: unknown = Reflect.get(DEFAULTS, key);
  if (shipped !== undefined) return shapeOf(shipped);
  return OPTIONAL_SHAPES[key] ?? null;
}

/** Why the stored preferences could not be read, or null if they were. */
export function settingsLoadFailure(): string | null {
  return loadFailure;
}

/**
 * The preferences as stored, with the shipped defaults underneath.
 *
 * # The bug this function was
 *
 * `PAGE_FIELDS` is declared with `const`, **below** this function, and this
 * function is called at module scope by the `settings` binding below. A `const`
 * is in its temporal dead zone until its own declaration is evaluated, so
 * `for (const key of PAGE_FIELDS)` threw `ReferenceError: Cannot access
 * 'PAGE_FIELDS' before initialization` — on every boot, in every build, since
 * the day page setup was split out of this object.
 *
 * The `catch` then did what it says: returned the defaults. It was written for
 * a corrupted or hand-edited JSON blob, and it absorbed a *programming error*
 * with exactly the same shrug. So **no preference has ever survived a reload**:
 * not the theme, not the layout, not prose mode, not spell-check, not the
 * keybindings, not the editing mode. The settings drawer was honest for the
 * length of one session — `settings` is mutated in place and the drawer reads
 * it — and every reload quietly un-chose all of it.
 *
 * That is why "emacs mode does nothing" was reported. The mode was never
 * applied, because `settings.editingMode` was `"default"` by the time `boot`
 * looked at it. It is also, almost certainly, why a reopened document "went
 * into prose mode" and why the preview came back left-to-right.
 *
 * Two things changed, and the second matters more than the first:
 *
 *   - `PAGE_FIELDS` moved above this function, so there is no dead zone.
 *   - The `catch` no longer treats every failure as a bad blob. Unreadable JSON
 *     is expected and recoverable; anything else is a defect, and it is
 *     recorded so [`settingsLoadFailure`] can put it in front of a person
 *     rather than leaving them to notice their preferences evaporating.
 */
export function loadSettings(): Settings {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(localStorage.getItem(KEY) || "{}") as Record<string, unknown>;
  } catch (e) {
    // The one failure this fallback was written for: a blob that is not JSON.
    // Nothing can be rescued from it, and the defaults are the right answer.
    loadFailure = e instanceof Error ? e.message : String(e);
    return { ...DEFAULTS };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    loadFailure = "stored preferences are not an object";
    return { ...DEFAULTS };
  }

  loadFailure = null;
  const s = { ...DEFAULTS, ...raw } as Settings & Record<string, unknown>;
  // A preference of the wrong type was not stored by this build, and whichever
  // reader comes next will not survive it. Dropping it to its default is the
  // same rule every field below already keeps one at a time: one bad value
  // costs that value and not the rest of the writer's settings.
  for (const key of Object.keys(s)) {
    if (key === "shell" || key === "newDocument") continue; // validated below
    const want = expectedShape(key);
    if (want !== null && shapeOf(s[key]) !== want) delete s[key];
  }
  // `keybindings` is an object only as a whole: a hand-edited or older blob can
  // put a number (or null) under an action id. Every reader expects a chord
  // string — `readable` splits it, the keymap normalises it — so one bad entry
  // threw on every surface that printed a shortcut. Keep the string entries and
  // drop the rest, the same field-by-field rule the top-level check follows.
  if (s.keybindings && typeof s.keybindings === "object" && !Array.isArray(s.keybindings)) {
    const clean: Record<string, string> = {};
    for (const [id, key] of Object.entries(s.keybindings as Record<string, unknown>)) {
      if (typeof key === "string") clean[id] = key;
    }
    s.keybindings = clean;
  }
  // `layout` is retired (#434): the pane tree divides the window and `pageView`
  // is the one thing the old value could still mean. A blob that said `"page"`
  // and has no `pageView` of its own keeps that answer once; `"one"` was already
  // rewritten to `"source"` by an earlier build, so it means nothing now. The
  // field is dropped rather than carried forever. `previewSide` and `previewFrac`
  // went with it (#450): the tree keeps each split's own fraction, and no code
  // read the side.
  if (s.pageView === undefined && raw.layout === "page") s.pageView = true;
  delete s.layout;
  delete s.previewSide;
  delete s.previewFrac;

  // A settings blob written before page setup stopped living here has the
  // thirty page fields at its top level. They meant *what a new document
  // starts like* — that is what `set as default` wrote — so that is where
  // they go, and the top-level copies are dropped rather than left to be read
  // by something that no longer should.
  //
  // `readPageSetup` does the same validation it does for a document, so a
  // hand-edited or corrupted blob cannot put a string where a number belongs
  // on the next compile request.
  // A stored `newDocument` is somebody else's JSON too, so it goes through the
  // same validation a document's own setup does. The old code only validated
  // the *rescued* top-level fields and trusted whatever was under
  // `newDocument`, which let a corrupted or hand-edited blob put a string
  // where a number belonged into every new document from then on.
  const own = raw.newDocument !== undefined ? readPageSetup(raw.newDocument) : undefined;
  if (own) {
    s.newDocument = own;
  } else {
    delete s.newDocument;
    if (raw.newDocument === undefined || raw.newDocument === null) {
      const rescued = readPageSetup(raw);
      if (rescued) s.newDocument = rescued;
    }
  }
  for (const key of PAGE_FIELDS) delete s[key];
  // Whole and valid, field by field: a blob from before the shell settings has
  // none, and a hand-edited one may have a variant this build does not draw.
  s.shell = readShell(raw.shell);
  return s;
}

/** The live settings object. Mutated in place; call `saveSettings` after. */
export const settings: Settings = loadSettings();

// The one setting a *transport* reads: `compiletime.ts` cannot import this file
// (that would close the `transports → api → settings` loop), so it takes a
// reader instead. Handed over once, here, after the store exists — and the store
// is mutated in place, so the closure sees every later change (#213).
budgetFromSettings(() => settings.compileBudgetS);

/**
 * Why the preferences could not be written, or null if they were.
 *
 * The symmetric case to [`settingsLoadFailure`], and it had no reporting at all.
 * A failed *read* raised a banner; a failed *write* was swallowed here on the
 * argument that *"the save path says so far more usefully than a silently
 * reverted toggle would"* — which is about saving a **document**, and is not
 * what this key holds.
 *
 * What is in it: keybindings, macros, custom commands, snippets,
 * `namedLayouts` (whole pane trees), and `settings.tabs` — every tab's
 * serialised tree, rewritten by `rememberPanes()` on every splitter drag, link
 * toggle and document switch. localStorage is about five megabytes for the whole
 * origin and it is shared with `ksav.library`, `ksav.recovery` (a full document
 * body) and `ksav.userWords`.
 *
 * When it fills, every preference the writer sets from then on is accepted by
 * the UI, applied for the session, and gone on reload. That is
 * `no-preference-ever-survived-a-reload` reintroduced by another route, with the
 * difference that the machinery to report it already existed and was wired to
 * one half.
 */
let writeFailure: string | null = null;

/** Why the preferences could not be written, or null if they were. */
export function settingsWriteFailure(): string | null {
  return writeFailure;
}

/**
 * Told the first time a write fails, and not again until one succeeds.
 *
 * A callback rather than a direct call, because the banner lives in the shell
 * and this module is imported by it — and because *once* is the right number:
 * `saveSettings` runs on every splitter drag, and a notice per drag is a notice
 * nobody reads.
 */
let onWriteFailure: ((why: string) => void) | null = null;

/** Register the shell's banner. See `boot()`. */
export function reportSettingsWriteFailures(tell: (why: string) => void): void {
  onWriteFailure = tell;
  if (writeFailure) tell(writeFailure);
}

export function saveSettings() {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
    writeFailure = null;
  } catch (e) {
    const why = String((e as Error)?.message ?? e);
    const first = writeFailure === null;
    writeFailure = why;
    if (first) onWriteFailure?.(why);
  }
}


/** A document's own page setup, where it has said anything (B26). */
export type PageSetup = Partial<Pick<DocConfig, (typeof PAGE_FIELDS)[number]>>;

/**
 * Anything the settings panel can edit.
 *
 * Two kinds of thing, and the union is where the difference is *stated* rather
 * than lost: a page field belongs to the open document, an app field belongs to
 * the person. They used to be one type, `Settings`, because `Settings` extended
 * `DocConfig` — so `keyof Settings` accepted both and nothing in the type system
 * knew which of the two a given row was editing.
 */
export type Field = keyof Settings | PageField;

/** The name of a page-setup field. */
export type PageField = (typeof PAGE_FIELDS)[number];

/** What a given field's value is, on whichever side of the split it lives. */
export type ValueOf<K extends Field> = K extends keyof Settings
  ? Settings[K]
  : K extends PageField
    ? DocConfig[K]
    : never;

/** Is this the name of a page-setup field? */
export function isPageField(key: Field): key is PageField {
  return (PAGE_FIELDS as readonly string[]).includes(key);
}

// ---------------------------------------------------------------- one control
//
// > *"Justify belongs in one control with right, centre and left."*
//
// It did not: `justify` is a boolean, so the panel had a tick box whose two
// states were *justified* and *not justified*, and there was no document-level
// way to say which edge unjustified text should sit at. Turning it off left the
// text ranged at the reading edge and that was the end of the writer's choice —
// a centred sheet meant wrapping every paragraph in `#מרכז`.
//
// The four answers are one question, so the panel asks it once. Underneath there
// are still two fields, and that is deliberate rather than a compromise: every
// document ever saved holds `justify: true|false` and nothing else, so a single
// four-valued field would have had to guess what those documents meant on the
// first read of every one of them. The pair keeps the old answer readable and
// lets the new one win, which is the same shape the per-edge margins use.

/**
 * The four answers, in the order every surface offers them (#136).
 *
 * **Left → centre → right, on screen, in every interface language and for both
 * document directions.** One contract, and it is a *screen* order rather than a
 * reading order, which is the decision the report forced:
 *
 * the ribbon group was `ימין, מרכז, שמאל` and lay itself out with the page's
 * flex flow. In a right-to-left interface that put left, centre, right on screen
 * — right, and by accident. In a left-to-right one the same three buttons
 * appeared **right, centre, left**: the right-align button on the left of the
 * group, which is what a writer reported and could not make sense of by changing
 * the document's direction.
 *
 * Reading order was the other candidate and it is worse: it would mirror the
 * group whenever the interface or the document changed direction, so the button
 * under a writer's finger would move because they switched a *different* setting
 * — and the three glyphs are arrows naming edges (`⇤` left, `≡` centre, `⇥`
 * right), which do not mirror with the text they align.
 *
 * The settings control lists the same sequence, so the two surfaces cannot
 * disagree: the ribbon builds its group from `ALIGN_ORDER`, which is
 * `ALIGN_CHOICES` minus the justified case.
 */
export const ALIGN_CHOICES = ["justify", "left", "center", "right"] as const;
export type AlignChoice = (typeof ALIGN_CHOICES)[number];

/** The three edges, in that same order — what a ribbon group offers. */
export const ALIGN_ORDER = ["left", "center", "right"] as const;

/**
 * Which of the four a document is on.
 *
 * `text_align` wins when it says anything. Otherwise `justify: true` is
 * *justified* and `justify: false` is the reading edge — which is a real edge and
 * has to be named as one, or the control would show nothing selected for every
 * document written before it existed.
 */
export function alignChoice(cfg: Pick<DocConfig, "justify" | "text_align" | "dir">): AlignChoice {
  const edge = cfg.text_align;
  if (edge === "right" || edge === "center" || edge === "left") return edge;
  if (cfg.justify) return "justify";
  return cfg.dir === "ltr" ? "left" : "right";
}

/** The pair of fields that puts a document on one of the four. */
export function alignSetup(choice: AlignChoice): Pick<DocConfig, "justify" | "text_align"> {
  return choice === "justify"
    ? { justify: true, text_align: "" }
    : { justify: false, text_align: choice };
}

/**
 * How a document is actually laid out: what it says about itself, over a default
 * for everything it does not (B26).
 *
 * Field by field and not all-or-nothing, so a document that only ever said
 * *ltr* keeps following the app's font — and so a field added to `DocConfig` next
 * year does not make every document saved this year unopenable.
 *
 * A pure function of its two arguments, which is the point: the migration
 * question — *what happens to a document saved before page setup was a property of
 * documents* — is answered by what the caller passes as `fallback`, and it is
 * answered in one place.
 */
export function pageSetup(own: PageSetup | undefined, fallback: DocConfig): DocConfig {
  const out = { ...fallback };
  if (!own) return out;
  for (const key of PAGE_FIELDS) {
    const value = own[key];
    // `undefined` means *this document has not said*; `""` for a header and `0`
    // for an indent are things it said, and must not fall through to a default.
    if (value !== undefined) (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

/**
 * The page-setup fields of any object that carries them.
 *
 * Written as one pick over `PAGE_FIELDS` rather than as two hand-listed object
 * literals, because those literals were a third place a new field had to be
 * remembered — and the failure of forgetting is silent: the field simply never
 * reaches a new document, and the writer's setting appears not to stick.
 */
function pickPageFields(src: Partial<DocConfig>): DocConfig {
  const out: Record<string, unknown> = {};
  for (const key of PAGE_FIELDS) {
    const value = (src as Record<string, unknown>)[key];
    // An absent optional field stays absent: `pageSetup` reads `undefined` as
    // "this document has not said", and writing the key with an undefined value
    // would say it in a way that JSON then drops anyway.
    if (value !== undefined) out[key] = value;
  }
  return out as unknown as DocConfig;
}

/**
 * What a fresh document is laid out like, before anybody edits it (B26).
 *
 * `DOC_DEFAULTS` — the engine's own `DocConfig::default()`, generated so the
 * two sides cannot disagree. This read `DEFAULTS`, which *spread* those in and
 * therefore carried a second copy of every page field beside the app's own
 * preferences; now the generated table is read directly and there is no copy to
 * fall out of step.
 */
export function defaultPageSetup(): DocConfig {
  return pickPageFields({ ...DOC_DEFAULTS, keywords: [...DOC_DEFAULTS.keywords] });
}

/**
 * The page setup the app is set to hand a **new** document (B26).
 *
 * The writer's *set as default*, over the shipped defaults for everything they
 * have not chosen — the same layering `docConfig` does for a document, because
 * it is the same question asked about a document that does not exist yet.
 */
export function settingsPageSetup(): DocConfig {
  return pageSetup(settings.newDocument, defaultPageSetup());
}

/**
 * What a document says about itself that the shipped defaults do not already say.
 *
 * This is the half of a page setup that has to be **written to the file**, and it
 * is a subtraction rather than a copy for one reason: `docConfig` lays a document
 * out as its own setup *over the shipped defaults*, so a field equal to the
 * default carries no information — writing it changes nothing on the page and
 * costs the file its plain-text form. A sefer laid out the shipped way therefore
 * comes back as `{}`, and `serializeDoc` keeps it as text somebody can `cat`.
 *
 * The subtraction is exact, which is what makes it safe: `pageSetup(own, d)` and
 * `pageSetup(ownPageSetup(own), d)` are the same object for every `own`, because
 * every key this drops was about to be overwritten with the value it already had.
 */
export function ownPageSetup(own: PageSetup | undefined): PageSetup {
  const out: Record<string, unknown> = {};
  if (!own) return out;
  const shipped = defaultPageSetup() as unknown as Record<string, unknown>;
  for (const key of PAGE_FIELDS) {
    const value = (own as Record<string, unknown>)[key];
    if (value === undefined) continue;
    // Compared through JSON so `keywords: []` — the one array in the set — is
    // judged by its contents rather than by being a different array object.
    if (JSON.stringify(value) === JSON.stringify(shipped[key])) continue;
    out[key] = value;
  }
  return out;
}

/**
 * A page setup read back out of a `.ksav` file, which is to say out of somebody
 * else's JSON.
 *
 * Keys are taken only if `PAGE_FIELDS` names them and the value is of the type
 * the shipped default is, so a hand-edited file cannot put `paper: {}` into a
 * compile request or add a key `pageSetup` would carry forward without anything
 * ever having validated it. A field that fails is dropped rather than defaulting
 * the whole document: one bad key must not cost a writer the other twenty.
 *
 * The four per-edge margins, the custom page size and the note region are
 * **absent** from the shipped defaults — absent means "follow the uniform
 * margin", which is a different instruction from any number — so there is no
 * default to compare their type against. They are all numbers, and their type
 * is named below rather than left as "anything JSON can carry": a hand-edited
 * `margin_top_cm: "wide"` used to pass this validation and reach the compile
 * request as a string where the engine reads a number.
 */
const OPTIONAL_PAGE_FIELDS: Readonly<Record<string, "number">> = {
  page_width_cm: "number",
  page_height_cm: "number",
  margin_top_cm: "number",
  margin_bottom_cm: "number",
  margin_inner_cm: "number",
  margin_outer_cm: "number",
  notes_region_cm: "number",
};

export function readPageSetup(raw: unknown): PageSetup | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const shipped = defaultPageSetup() as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of PAGE_FIELDS) {
    const value = src[key];
    if (value === undefined) continue;
    const want = shipped[key];
    const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
    const ok =
      want === undefined
        ? OPTIONAL_PAGE_FIELDS[key] === "number" &&
          typeof value === "number" &&
          Number.isFinite(value)
        : Array.isArray(want)
          ? strings(value)
          : typeof value === typeof want && !Array.isArray(value) && value !== null;
    if (ok) out[key] = value;
  }
  return Object.keys(out).length ? (out) : undefined;
}

/**
 * Which page setup a document is compiled with.
 *
 * Its own, over the **shipped defaults** — not over whatever the app's settings
 * happen to say now. A document saved before B26 has no page setup of its own, and
 * laying it out by the current global settings would mean the same file rendering
 * differently on two machines, which is the bug this order is fixing rather than a
 * gentler version of it. Everything in a page setup is one panel away from being
 * changed.
 */
export function docConfig(): DocConfig {
  return docConfigFor(runtime.currentDoc?.config);
}

/**
 * The same question about a document that is **not** the one on screen.
 *
 * The background compiles that keep unfocused tabs current lay out documents
 * `runtime.currentDoc` is not pointing at, and laying those out with the focused
 * document's page setup would put one sefer's margins on another's pages.
 */
export function docConfigFor(own: PageSetup | undefined): DocConfig {
  return pageSetup(own, defaultPageSetup());
}

// ---------------------------------------------------------------- presets
//
// Document skins: one-click presets that restyle the document (font, size,
// margins, spacing, numbering).

/**
 * Document skins, as **page setup** — which is what every field in them is.
 *
 * Typed `Partial<Settings>` while `Settings` extended `DocConfig`, which said
 * nothing at all: a skin has never contained a theme or a zoom, and could not
 * usefully. `PageSetup` is what they are, and now the type says so — so a skin
 * that tried to set `spellcheck` would not compile.
 */
export const SKINS: Record<string, PageSetup> = {
  sefer: { font: "Frank Ruhl Hofshi", size_pt: 13, margin_cm: 3, line_spacing_em: 0.7, justify: true, hebrew_numbering: true, numbering: true, paper: "a4" },
  modern: { font: "David Libre", size_pt: 12, margin_cm: 2.5, line_spacing_em: 0.95, justify: false, hebrew_numbering: false, numbering: true },
  letter: { font: "Frank Ruhl Hofshi", size_pt: 12, margin_cm: 3, line_spacing_em: 0.85, justify: true, hebrew_numbering: false, numbering: false },
  plain: { font: "Frank Ruhl Hofshi", size_pt: 12, margin_cm: 2.5, line_spacing_em: 0.75, justify: true, hebrew_numbering: false, numbering: true, header: "", footer: "" },
};

/**
 * The settings a preset replaced, so it can be undone.
 *
 * A skin used to `Object.assign` straight over your settings: choose one and
 * your font was gone, with nothing to say it had happened and no way back. A
 * preset is a starting point, not a one-way door.
 */
export interface StyleUndo {
  name: string;
  /** What **this document** said before the skin, so the undo puts it back on the
   * document and not on the application (B26). */
  before: PageSetup;
  /** Which document it displaced, so the undo cannot land on another sefer. */
  docId?: string;
}

let styleUndo: StyleUndo | null = null;

export function pendingUndo(): StyleUndo | null {
  if (!styleUndo) return null;
  if (styleUndo.docId !== runtime.currentDoc?.id) return null;
  return styleUndo;
}

/** Apply a preset, remembering exactly what it displaced. */
/**
 * A skin restyles the **document** (B26).
 *
 * Every field a skin sets is page setup — font, size, margins, spacing,
 * numbering, paper — so after B26 they all belong to the sefer in front of the
 * writer rather than to the application. Applying `sefer` to one document used to
 * restyle every document they owned, which is the seam B26 is about, in the one
 * feature whose whole purpose is restyling a document.
 *
 * The undo keeps what **this** document said, for the same reason.
 */
export function applyPreset(name: string, onto: (change: PageSetup) => void) {
  const preset = SKINS[name];
  const live = docConfig() as unknown as Record<string, unknown>;
  const before: PageSetup = {};
  const change: PageSetup = {};
  for (const key of Object.keys(preset) as (keyof Settings)[]) {
    if (!(PAGE_FIELDS as readonly string[]).includes(key)) continue;
    (before as Record<string, unknown>)[key] = live[key as string];
    (change as Record<string, unknown>)[key] = (preset as Record<string, unknown>)[key];
  }
  styleUndo = { name, before, docId: runtime.currentDoc?.id };
  onto(change);
}

/** Put back whatever the last preset displaced, on the document it displaced it in. */
export function undoPreset(onto: (change: PageSetup) => void): boolean {
  if (!styleUndo || styleUndo.docId !== runtime.currentDoc?.id) return false;
  onto(styleUndo.before);
  styleUndo = null;
  return true;
}

// ------------------------------------------------------- the value, and only it
//
// A setting is a value on `settings` plus a `saveSettings()`. That is all this
// file can do by itself, and wave 3 of #188 stopped there on purpose: the arms
// that follow a change — repaint the theme, reconfigure every pane, rebuild the
// chrome that reports it — belong to the surfaces that own them, and this module
// is imported by nearly every one of those, so importing them back here closed
// 28 import cycles (measured: `tools/imports.mjs`). The change set arrives as
// `applyChange`, which `main.ts` supplies.

/** What a settings change moves beyond the value itself. */
export interface SettingsWiring {
  /** Everything a change to `key` does after the value is written. */
  applyChange(key: Field, value: unknown): void;
  /** Write page setup onto the open document. */
  setPageSetup(change: PageSetup): void;
  /** Remember a document's page setup, through the module that owns the write. */
  rememberConfig(id: string, config: Record<string, unknown>): void;
}

const settingsWriteWire = makeWiring<SettingsWiring>("wireSettingsWrite");

export function wireSettingsWrite(w: SettingsWiring): void {
  settingsWriteWire.wire(w);
}

const wiring = (): SettingsWiring => settingsWriteWire.get();

/**
 * Write one setting, then let the change set catch up.
 *
 * The write is here because this is the module that owns the value; what follows
 * is `applyChange`, because this module cannot see the themes, the panes or the
 * chrome, and should not be able to.
 */
export function setSetting<K extends Field>(key: K, value: ValueOf<K>): void {
  if (isPageField(key)) {
    wiring().setPageSetup({ [key as string]: value });
  } else {
    (settings as unknown as Record<string, unknown>)[key as string] = value;
    saveSettings();
  }
  wiring().applyChange(key, value);
}

/** Write page setup onto the open document, merging rather than replacing. */
export function setPageSetup(change: PageSetup): void {
  wiring().setPageSetup(change);
}

/**
 * What a setting reads as **now** (B26).
 *
 * A page field is the document's, full stop — see the note at the top of this
 * file about `Settings` no longer extending `DocConfig`. There is no fallback to
 * an app preference and there must not be: `docConfig()` already lays the
 * document out over the shipped defaults, so `undefined` means the document has
 * genuinely not said, which for the four per-edge margins and the note region is
 * their ordinary state and a real instruction.
 *
 * This was `main.ts`'s. It moved here because every name it reads — `settings`,
 * `docConfig`, `isPageField` — is this file's, and it is the one reader that
 * decides which of those two a page field comes from.
 */
export function now<K extends Field>(key: K): ValueOf<K> {
  // A page field is the **document's**, full stop. There is no fallback to an
  // app preference and there must not be: `docConfig()` already lays the
  // document out over the shipped defaults, so `undefined` here means the
  // document has genuinely not said — which for the four per-edge margins and
  // the note region is their ordinary state and a real instruction ("follow the
  // one margin", "decide from the document").
  //
  // It used to fall through to `settings[key]` in exactly that case, so the
  // panel could print a top margin the page was not laid out on, with nothing
  // to tell the writer which of the two numbers had been used.
  if (isPageField(key)) {
    return (docConfig() as unknown as Record<string, unknown>)[key] as ValueOf<K>;
  }
  // The settings half, read through a view rather than asserted key by key:
  // `isPageField` is a type predicate, but `K` is generic and the compiler
  // cannot carry the negation of it into the index. Every key `Field` names is
  // optional here, which `Settings` satisfies without a cast.
  const both: { [P in Field]?: unknown } = settings;
  return both[key] as ValueOf<K>;
}
