// The ribbon: the toolbar, the menus hung under it, and the wiring through
// which they reach the subsystems whose verbs they name.
// Owns: `buildToolbar` and every `build*Menu`, the paragraph-style control,
// the lazy-menu mechanism, the key-cap and command-row builders, and the
// `ChromeWiring` registration point the context strip shares.
// Defers: the verbs to their subsystems — snippets and insertion rules to
// main.ts until wave 5, the styles drawer until wave 8, macros and hydra until
// wave 7 — arriving here as one registered object, never as imports of main.
// Refuses: implementing a verb. A menu row is a name, a glyph, a legality
// answer and a callback; the callback belongs to the subsystem that owns it.

import { EditorView } from "@codemirror/view";
import * as runtime from "./runtime";
import * as structure from "./structure";
import * as heads from "./headings";
import * as styles from "./styles";
import * as fonts from "./fonts";
import { ALIGN_ORDER, BUNDLED_FONTS, settings } from "./settings";
import { edgeAt } from "./alignment";
import { onEditAnswer } from "./edits";
import { type Wrapper, pointsArg, quotedArg, wrappersIn } from "./pressed";
import { scanDoc } from "./spans";
import { getLang, t, tf, hasKey } from "./i18n";
import { el, iconBtn, noticeHost } from "./dom";
import { closeMenus, toggleMenu } from "./panels";
import { hintFor, hintIsMode } from "./keyhint";
import { docLang, insertSnippet } from "./insertion";
import { docTextOf } from "./spans";
import { typstString } from "./typst-escape";
import { scheduleCompile } from "./compile";
import { voidAction } from "./asyncaction";
import { beginEdit } from "./editgate";
import { bothSpellings } from "./engine.gen";

// ------------------------------------------------------------------- wiring
//
// The ribbon names verbs from half a dozen subsystems that main.ts still owns
// (their own waves move them), and the context strip needs the same few shell
// behaviours. Rule 4 of the split: those arrive here as one registered object
// and never as a backwards import. The registration itself is main.ts's boot,
// exactly as `wirePanes` is for the pane modules.

export interface ChromeWiring {
  /** The editor verbs wave 12 has not claimed — main's own, by the plan's holding. */
  entityAct(what: "select" | "unwrap" | "remove"): boolean;
  foldToLevel(view: EditorView, level: number): void;
  foldListsToDepth(view: EditorView, depth: number): void;
  hiddenBreak(): void;
  hideBlockHere(): void;
  hideLineHere(): void;
  insertFold(): void;
  runStructureAction(action: structure.StructureAction, sticky?: boolean): boolean;
  makeListHere(): boolean;
  /** The styles drawer's verbs — stylespanel imports this file's `docTextNow`,
   *  so a direct import would cycle; they stay borrowed. */
  applyCustomStyle(name: string): boolean;
  unwrapCustomStyle(name: string): void;
  openNewStyle(): void;
  openStyleEditor(name: string): void;
  openStylesFor(level: number): void;
  addContentsHere(): boolean;
  /** Save-as lives in fileui, which imports this file's `clearChromeNotice`. */
  saveFileAs(): Promise<void>;
  /** The context strip: contextbar.ts owns it, the ribbon refreshes it. */
  refreshContextBar(): void;
  reconfigureShortcuts(): void;
  refreshStylesPanel(): void;
}


let chromeWired: ChromeWiring | undefined;

/** Register the chrome wiring. Called once, from main.ts's boot. */
export function wireChrome(w: ChromeWiring): void {
  chromeWired = w;
}

/** The wiring, for this module and the context strip. */
export const chromeWiring = (): ChromeWiring => {
  if (!chromeWired) throw new Error("wireChrome was never called: the chrome wiring is missing");
  return chromeWired;
};

/**
 * How many heading levels the table of contents shows.
 *
 * One control that means two things depending on what the document already
 * says, and that is the point rather than a shortcut: before there is a
 * contents it decides what the next one will be, and after there is one it
 * rewrites that call. A separate "edit the contents" door would have been a
 * second implementation of one choice, which is the shape this repository keeps
 * having to collapse.
 */
/** Set the depth on this document's contents, or write one with it. */
async function applyContentsDepth(has: boolean, depth: number | null): Promise<void> {
  const doc = docTextNow();
  // The gate stays open until the answer has been applied: the heading calls
  // return the edit, they do not put it in the document.
  const end = beginEdit();
  try {
    const made = has ? await heads.setContentsDepth(doc, depth) : await heads.addContents(doc, docLang(), depth);
    closeMenus();
    if (!made) return;
    runtime.editDoc(made.text, made.caret);
    runtime.view?.focus();
  } finally {
    end();
  }
}

export function contentsDepthRow(): HTMLElement {
  const doc = docTextNow();
  const live = heads.contentsDepth(doc);
  const has = !heads.canAddContents(doc);
  const sel = el(
    "select",
    {
      id: "contents-depth",
      onChange: (e: Event) => {
        const raw = (e.target as HTMLSelectElement).value;
        const depth = raw === "" ? null : Number(raw);
        // The contents call, and the depth written on it, are the engine's
        // `commandedit add-contents` and `headingedit set-contents-depth`
        // (#444): the choice is applied when the answer lands.
        voidAction("general", () => applyContentsDepth(has, depth));
      },
    },
    [
      el("option", { value: "", ...(live === null ? { selected: "selected" } : {}) }, [
        t("contentsDepthAll"),
      ]),
      ...[1, 2, 3, 4, 5].map((n) =>
        el("option", { value: String(n), ...(live === n ? { selected: "selected" } : {}) }, [
          tf("contentsDepthN", n),
        ]),
      ),
    ],
  );
  return el("div", { class: "menu-input-row" }, [
    el("span", { class: "menu-cat" }, [t("contentsDepth")]),
    sel,
    el("div", { class: "menu-desc" }, [t(has ? "contentsDepthEdits" : "contentsDepthMakes")]),
  ]);
}

/**
 * The `<code>` that goes beside a menu item, or an empty slot.
 *
 * The empty `<span>` is not decoration: the rows are a grid, and a missing cell
 * shifts everything after it left. It survives because an action can still be
 * deliberately unbound — under a mode there is always something to say.
 *
 * `kb` is taken rather than read, so the callers that hoist it out of a loop go
 * on hoisting it: `keybindings()` rebuilds the whole map from settings on every
 * call, and the context bar asks seventeen times for one table.
 */
export function keyCode(id: string, kb?: Record<string, string>, cls?: string): HTMLElement {
  const hint = hintFor(id, kb);
  if (!hint) return el("span");
  const classes = [cls, hintIsMode() ? "sc-key-mode" : ""].filter(Boolean).join(" ");
  return classes ? el("code", { class: classes }, [hint]) : el("code", {}, [hint]);
}

// ---------------------------------------------------------------- app chrome
//
// Every button in this app is a glyph. That is defensible for a dense editing
// toolbar and indefensible without names: a `title` tooltip is not an accessible
// name, so a screen reader announced the toolbar as "†, button", "⁑, button",
// "▤, button" — forty-two of them, page-wide, with zero `aria-label` and no
// landmarks. Worse for everyone, sighted users included: ⁑ ⇥ ⇤ ▣ § א. ‡ ▤ ⋯ ◫
// ◧ ⊟ ⊞ ＃ is a private vocabulary with nothing to learn it from, in a product
// whose competition is Word's labelled ribbon groups.
//
// So `iconBtn` requires a name and sets `aria-label` from it, and the toolbar is
// a set of *labelled* groups — visible captions for sighted users, `role=group`
// with `aria-label` for assistive technology.

/**
 * The open document's text, or `""` when there is no editor yet.
 *
 * The obvious spelling is a nullish coalesce straight into `docTextOf`, with an
 * empty string as the fallback — and it **throws**. `docTextOf` memoises on a
 * `WeakMap` keyed by the `Text` object, and a `WeakMap` refuses a primitive key,
 * so the branch that looks like the safe default is the one that cannot work.
 * The chrome is built once before the editor exists, which is that branch, on
 * every boot: it took the whole application down with a blank page and nothing
 * in the console, because an unhandled rejection in `boot()` is not a console
 * message.
 */
export function docTextNow(): string {
  return runtime.view ? docTextOf(runtime.view.state.doc) : "";
}

/**
 * The paragraph-style control: what this paragraph *is*, and the two doors out.
 *
 * The dropdown is the readout — rebuilt on every selection change by
 * `updateContextBar`, so it says where the caret actually is rather than what
 * was last pressed — and it is bound to the same registry operations as
 * everything else: a level runs `heading.levelN`, "body text" unwraps.
 *
 * Three things the margin asked for and it did not have:
 *
 *   - **A number.** Nine levels in a dropdown means levels 4 to 9 are a scroll,
 *     and a writer working at depth knows the number they want. Typing it is one
 *     gesture where picking it is three.
 *   - **Other.** The tenth entry every word processor has — a style of the
 *     writer's own, named, created and applied in one act. See `styles.ts`.
 *   - **Edit this one.** The formatting behind whatever is applied here, without
 *     first working out which of the styles panel's nine sections owns it. For a
 *     heading that is the Headings section at *this* level; for a custom style it
 *     is that style's own knobs.
 */
export function paragraphStyleControl(): HTMLElement {
  const sel = el("select", {
    id: "heading-level",
    class: "heading-select",
    title: t("paragraphStyle"),
    "aria-label": t("paragraphStyle"),
  });
  fillParagraphStyles(sel);
  sel.addEventListener("change", () => applyParagraphStyle(sel.value));

  // Any level from 1 down, with no ceiling: the dropdown lists the first nine
  // as a menu, and the box beside it reaches any deeper level the document
  // needs. A blank box means *this paragraph is not one*, which is also what it
  // shows when the caret is in body text.
  const level = el("input", {
    type: "number",
    class: "heading-number",
    min: 1,
    step: 1,
    id: "heading-level-number",
    title: t("headingLevel"),
    "aria-label": t("headingLevel"),
  });
  const applyLevelNumber = () => {
    const want = parseInt(level.value, 10);
    if (!Number.isFinite(want) || want < 1) {
      runtime.setStatus(t("headingLevelRange"), "warn");
      chromeWiring().refreshContextBar();
      return;
    }
    applyParagraphStyle(String(want));
  };
  level.addEventListener("change", applyLevelNumber);
  // Enter applies the number as it is typed: the box's `change` event waits for
  // a blur, and a writer who has typed 4 and pressed Enter has said what they
  // want. The level was left a plain paragraph until they clicked elsewhere.
  level.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    applyLevelNumber();
    level.blur();
  });

  return el("span", { class: "tb-split" }, [
    sel,
    level,
    iconBtn("✎", t("editThisStyle"), () => editParagraphStyle(sel.value), "tb-btn", { "data-action": "editStyle" }),
  ]);
}

/** The dropdown's options: body text, the levels, this document's own styles, other. */
export function fillParagraphStyles(sel: HTMLSelectElement) {
  const doc = docTextNow();
  sel.replaceChildren(el("option", { value: "0" }, [t("bodyText")]));
  for (let i = 1; i <= heads.MAX_LEVEL; i++) {
    sel.append(el("option", { value: String(i) }, [t("headingLevel" + i)]));
  }
  const own = styles.findCustomStyles(doc);
  if (own.length) {
    sel.append(
      el(
        "optgroup",
        { label: t("customStyles") },
        // The chord beside the name, which is the other half of *"that binding
        // must appear wherever the style appears"*. An `<option>` holds text
        // and nothing else, so it is spelled into the label — and through
        // `hintFor`, so under a mode it prints what to type instead.
        own.map((s) => {
          const hint = hintFor(styles.styleActionId(s.name));
          return el("option", { value: `custom:${s.name}` }, [
            hint ? `${s.name} · ${hint}` : s.name,
          ]);
        }),
      ),
    );
  }
  sel.append(el("option", { value: "new" }, [t("newStyle")]));
}

/** What the dropdown should be showing, given where the caret is. */
function paragraphStyleAt(doc: string, pos: number): string {
  const own = styles.customStyleAt(doc, pos);
  if (own) return `custom:${own.name}`;
  const heading = heads.headingAt(doc, pos);
  return String(heading ? heading.level : 0);
}

/**
 * Redraw the paragraph-style readout from the engine's last answer.
 *
 * `paragraphStyleAt` reads the heading list off the shelf (`headings.ts`), so
 * the frame before the answer lands reads no heading and the box shows body
 * text. This is the redraw that corrects it: called by the context strip on
 * every caret move and by `onEditAnswer` when an answer lands, so a readout is
 * never left saying "body text" until the next caret move.
 */
export function refreshParagraphStyleBox(): void {
  // The guard is the whole of "is there a document to draw on": the redraw
  // runs from `onEditAnswer`, which fires in a test that installed a document
  // with less than the browser has (and while the writer's view is a fake with
  // no selection). A surface that cannot draw says nothing rather than throwing
  // out of the listener, where the catch would only log it.
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const v = runtime.view;
  const sel = document.getElementById("heading-level") as HTMLSelectElement | null;
  if (!v || !sel || !v.state?.selection?.main) return;
  const doc = docTextOf(v.state.doc);
  const pos = v.state.selection.main.head;
  const want = paragraphStyleAt(doc, pos);
  // Assigning `value` on a `<select>` is not free and fires no change event,
  // but it does invalidate style and can close a native dropdown the writer has
  // open. Most caret moves do not change the answer.
  if (sel.value !== want) sel.value = want;
  const num = document.getElementById("heading-level-number") as HTMLInputElement | null;
  // Blank for anything that is not a heading — body text and a custom style
  // alike. A number box showing 0, or showing the level of the last heading
  // you were in, would be saying something untrue about where the caret is.
  if (num) {
    const level = /^\d+$/.test(want) && want !== "0" ? want : "";
    if (num.value !== level) num.value = level;
  }
}

/**
 * Light the alignment button the caret's paragraph is already on.
 *
 * A word processor shows the current alignment the way it shows bold — pressed —
 * and without it the three buttons were a guess: pressing the one already in
 * force did something (it wrapped another call) and nothing on screen said which
 * edge the paragraph was on. `insert.alignment` answers *what* the paragraph is
 * already aligned to; this is where the answer becomes visible.
 *
 * Read off the document rather than kept as state, because the truth is in the
 * text: the writer can also change it by editing `#ימין[…]` by hand, and a
 * remembered value would then be a control lying about the file.
 */
export function refreshAlignState(): void {
  // `onEditAnswer` calls this from a listener, so it runs in whatever the suite
  // has installed as a document, and with whatever it left as the view. The
  // redraw needs both halves of a browser document and a view with a selection;
  // without them there is no surface to redraw, and that is not an error.
  if (
    typeof document === "undefined" ||
    typeof document.querySelectorAll !== "function" ||
    typeof document.querySelector !== "function"
  )
    return;
  const v = runtime.view;
  const head = v?.state?.selection?.main?.head;
  const buttons = document.querySelectorAll(".tb-align-btn[data-align]");
  if (buttons.length) {
    const edge = v && head !== undefined ? edgeAt(docTextOf(v.state.doc), head) : null;
    for (const btn of buttons) setPressed(btn, btn.getAttribute("data-align") === edge);
  }
  // The toggles (#233, §8): B/I/U and the rest are pressed when the caret is
  // inside their body — read from the markup until the engine says (#118).
  const calls = v && head !== undefined ? wrappersIn(scanDoc(v.state.doc), head) : [];
  refreshFontBoxes(calls);
  const toggles = document.querySelectorAll(".tb-toggle-btn[data-command]");
  if (!toggles.length) return;
  const inside = new Set<string>();
  for (const { name } of calls) {
    // The document may spell a command in the other language, and the registry
    // may not have arrived yet; either way `data-command` is the Hebrew name.
    // The spelling table is the prelude's own, so `#bold` lights the same button
    // as `#הדגשה` even before the registry lands.
    const toggle = TOGGLE_NAMES.get(name);
    if (toggle) inside.add(toggle);
    const c = runtime.commandsReg.find((r) => r.he === name || r.en === name);
    if (c) inside.add(c.he);
  }
  // Marks that print italic by their class rather than by #נטוי (#432): the
  // ribbon's I stays unlit (it says whether #נטוי wraps the text), and its
  // tooltip says where the slant comes from, so the page and the button are
  // not two unexplained answers.
  const italicFrom = calls.find((w) => ITALIC_BY_CLASS.has(w.name));
  for (const btn of toggles) {
    const cmd = btn.getAttribute("data-command") ?? "";
    const on = inside.has(cmd);
    setPressed(btn, on);
    if (cmd === "נטוי") {
      const h = btn as HTMLElement;
      if (!h.dataset.ribbonTitle) h.dataset.ribbonTitle = btn.getAttribute("title") ?? "";
      const base = h.dataset.ribbonTitle;
      const next = !on && italicFrom ? `${base} — ${tf("italicFromClass", `#${italicFrom.name}`)}` : base;
      if (btn.getAttribute("title") !== next) btn.setAttribute("title", next);
    }
  }
}

/** The commands whose face is a toggle: a wrapper the caret is either in or not. */
export const TOGGLES: ReadonlySet<string> = new Set(["הדגשה", "נטוי", "קו_תחתון", "קו_חוצה", "סימון", "עילי", "תחתי", "רברבתי", "כתב_רשי", "קוד"]);

/**
 * Every spelling of a toggle, mapped to the Hebrew name `data-command` carries.
 *
 * Built from the prelude's pairing rather than a second English list, so a
 * command rename cannot leave an English document's `#bold` unlit.
 */
const TOGGLE_NAMES: ReadonlyMap<string, string> = new Map(
  [...TOGGLES].flatMap((he) => bothSpellings(he).map((name) => [name, he] as const)),
);

/** The mark commands whose class prints italic (see `typst/ksav.typ`). */
const ITALIC_BY_CLASS: ReadonlySet<string> = new Set(
  ["גמרא", "פסוק", "ציון_מקור", "מקור"].flatMap((he) => [...bothSpellings(he)]),
);

function setPressed(btn: Element, on: boolean): void {
  if ((btn.getAttribute("aria-pressed") === "true") !== on) btn.setAttribute("aria-pressed", String(on));
}

// The alignment buttons, the font boxes and the paragraph-style readout are
// shelf reads (`alignment.edgeAt`, `headings.headingAt`), so the frame before
// the engine's answer lands draws them from the conservative answer: three
// unlit buttons, blank boxes, "body text". The context strip redraws on every
// caret move and on an answer landing; the ribbon does not depend on the strip
// having been drawn, so it redraws its own readouts when an answer lands.
onEditAnswer(() => {
  refreshAlignState();
  refreshParagraphStyleBox();
});

/**
 * Why a face cannot be pressed (§8): said in its tooltip, never by striking it
 * through. With no registry at all the engine is still loading; a registry that
 * came without this command did not load it.
 */
function whyNot(): string {
  return t(runtime.commandsReg.length ? "whyNot.registry" : "whyNot.loading");
}

/** Unwrap the heading at `pos` into prose — the engine's answer, applied when it lands. */
async function unwrapToProse(doc: string, pos: number): Promise<void> {
  // The gate stays open until the answer has been applied: the heading call
  // returns the edit, it does not put it in the document.
  const end = beginEdit();
  try {
    // The rows are awaited, not read off the shelf: the paragraph-style box is
    // pressed once, and a frame whose prefetch is still out used to read "no
    // heading here" and refuse silently on a line that was one (#534).
    const h = heads.headingAt(doc, pos, await heads.headingsNow(doc));
    if (!h) return;
    const e = await heads.unwrapHeading(doc, h);
    if (!e) return;
    runtime.editDoc(e.text, e.caret);
    scheduleCompile();
    runtime.view.focus();
  } finally {
    end();
  }
}

function applyParagraphStyle(value: string) {
  const doc = docTextOf(runtime.view.state.doc);
  const pos = runtime.view.state.selection.main.head;
  if (value === "new") {
    chromeWiring().openNewStyle();
    return;
  }
  if (value.startsWith("custom:")) {
    chromeWiring().applyCustomStyle(value.slice("custom:".length));
    return;
  }
  const want = parseInt(value, 10);
  if (want === 0) {
    // Body text unwraps whichever of the two this paragraph is. The custom style
    // first, because a styled heading is a heading with a wrapper inside it and
    // taking the outer one off would take the heading with it.
    const own = styles.customStyleAt(doc, pos);
    if (own) {
      chromeWiring().unwrapCustomStyle(own.name);
      return;
    }
    // Null for a heading whose level the prelude fixes (`#סימן`): unwrapping
    // one would drop its number, which is the writer's text. The rule is the
    // engine's `headingedit unwrap` now (#444), so the answer arrives a frame
    // after the press.
    voidAction("general", () => unwrapToProse(doc, pos));
    return;
  }
  const action = structure.actionById(`heading.level${want}`);
  // The registry lists levels 1–9, but the model has no ceiling: the number box
  // is documented as the way to reach a deeper level, and asking for 12 found
  // no action and did nothing at all. Ask the engine for any level it did not
  // list, the same `headingedit make` the listed levels use.
  if (action) {
    chromeWiring().runStructureAction(action);
    runtime.view.focus();
    return;
  }
  voidAction("general", async () => {
    // The gate stays open until the answer has been applied: the heading call
    // returns the edit, it does not put it in the document.
    const end = beginEdit();
    try {
      const edit = await heads.makeHeading(doc, pos, want);
      if (!edit) return;
      runtime.editDoc(edit.text, edit.caret, { scrollIntoView: true });
      if (edit.text !== doc) scheduleCompile();
      chromeWiring().refreshContextBar();
      runtime.view.focus();
    } finally {
      end();
    }
  });
}

/**
 * The pencil's command, for the menu, the palette and a key: the style at the
 * caret. Its own action, because the pencil once carried `stylesPanel`'s name
 * while doing this, so whoever pressed it by that name got the wrong drawer.
 */
export function editStyleHere(v: EditorView): void {
  editParagraphStyle(paragraphStyleAt(docTextOf(v.state.doc), v.state.selection.main.head));
}

/** The pencil: open whatever is applied here for editing, and say when nothing is. */
function editParagraphStyle(value: string) {
  if (value.startsWith("custom:")) {
    chromeWiring().openStyleEditor(value.slice("custom:".length));
    return;
  }
  const level = parseInt(value, 10);
  if (!level) {
    // Body text has no style of its own to open — the document's own text
    // settings are page setup, which is a different drawer, so say that rather
    // than opening the wrong one.
    runtime.setStatus(t("noStyleToEdit"), "warn");
    return;
  }
  // The Headings section already edits per-level design; this points it at the
  // level in hand, which is the step a writer otherwise has to work out.
  chromeWiring().openStylesFor(level);
}

/** The last colour picked, per colour button: what a highlighter remembers, and session state rather than a setting. */
const lastColour = new Map<string, string>();

/**
 * A control whose command did not arrive, drawn as a control that says so.
 *
 * # The finding (#105)
 *
 * `b()` returned `el("span")` for a command the registry did not contain — an
 * element with no glyph, no name and no tooltip. So a registry that resolved
 * empty deleted the ribbon **silently**: the writer saw a shorter toolbar and
 * nothing anywhere said why, which is indistinguishable from a product that
 * simply has fewer buttons.
 *
 * A missing command now renders with its glyph, a visible strike through it, and
 * a title that says what happened and what to do. The writer can see that
 * something belongs there, and pressing it re-runs the registry load rather than
 * doing nothing.
 */
export function missingControl(glyph: string, command: string): HTMLElement {
  return iconBtn(
    glyph,
    whyNot(),
    () => showChromeNotice("registriesFailed"),
    "tb-btn tb-btn-missing",
    { "data-missing": command, "aria-disabled": "true" },
  );
}

/**
 * The highlighter, and the colour it will use.
 *
 * *"Highlight should offer a colour"* — and the engine had offered one all
 * along, under a second name (`#רקע`) that the toolbar was not wired to. The
 * colour is an argument on `#סימון` now, so this is one control: press the pen
 * to highlight, press the swatch to change what colour it highlights in. The
 * swatch is a real `input[type=color]` rather than a palette of five, because
 * the argument takes any colour and a fixed palette would be the product being
 * narrower than the document format again.
 */
export function colourControl(command: string, label: string, lead: Node[] = [], size = "small"): HTMLElement {
  const spec = COLOURED[command];
  const cmd = runtime.commandsReg.find((c) => c.he === command);
  if (!cmd || !spec) return missingControl(label, command);
  const name = docLang() === "he" ? cmd.he : cmd.en;
  const desc = getLang() === "he" ? cmd.desc_he : cmd.desc_en;
  const swatch = el("input", {
    type: "color",
    class: "tb-swatch",
    value: lastColour.get(command) ?? spec.initial,
    title: t(spec.swatchKey),
    "aria-label": t(spec.swatchKey),
  });
  // Written in Hebrew and translated by `insert.plan`, like every other
  // snippet: an English document gets `#mark(color: …)` / `#color(…)`.
  const apply = () => {
    lastColour.set(command, swatch.value);
    void insertSnippet(spec.snippet(swatch.value));
  };
  // Picking a colour applies it. A swatch that only *records* a choice
  // would make every use two gestures, and the second one invisible.
  swatch.addEventListener("change", apply);
  return el("span", { class: "tb-split" }, [
    el(
      "button",
      {
        class: "tb-btn ribbon-btn" + (spec.pressed ? " tb-toggle-btn" : ""),
        type: "button",
        title: `${desc} · #${name}`,
        "data-command": cmd.he,
        ...(spec.pressed ? { "aria-pressed": "false" } : {}),
        "data-size": size,
        ...(size === "icon" && lead.length ? { "aria-label": label } : {}),
        onClick: apply,
      },
      [...lead, el("span", { class: "ribbon-lbl" }, [label])],
    ),
    swatch,
  ]);
}

/**
 * The split colour buttons of the Font group (§5 row "font"): the pen and the
 * letter, each with the colour it will use beside it.
 *
 * The highlighter's default colour is written as the bare command, so the
 * common case leaves the source exactly as it was before there was a swatch —
 * and a document-wide restyle of highlights stays possible for the writer who
 * never asked for a particular one. Text colour has no bare form: `#צבע` takes
 * its colour as its one positional argument.
 */
const COLOURED: Record<string, { initial: string; swatchKey: string; pressed: boolean; snippet: (c: string) => string }> = {
  סימון: {
    initial: styles.DEFAULT_HIGHLIGHT,
    swatchKey: "highlightColour",
    // Word's highlighter is a toggle and its font colour is not: the pen reads
    // as *on* where the caret is highlighted, the letter never does.
    pressed: true,
    snippet: (c) => (c.toLowerCase() === styles.DEFAULT_HIGHLIGHT ? "#סימון[|]" : `#סימון(צבע: rgb(${typstString(c)}))[|]`),
  },
  צבע: {
    initial: "#b91c1c",
    swatchKey: "textColour",
    pressed: false,
    snippet: (c) => `#צבע(rgb(${typstString(c)}))[|]`,
  },
};

/** Whether a face is one of the split colour buttons. */
export function isColoured(command: string | undefined): boolean {
  return !!command && command in COLOURED;
}

/**
 * The font and size boxes of the Font group (§5, §8): they show the caret's
 * values — read from the `#גופן_שונה("…")` / `#גודל_גופן(…pt)` the caret is
 * inside, until the engine reports the styles in force (#118) — and a choice
 * wraps the selection in the command that sets it. Blank means *the document's
 * own*, which is also what a fresh paragraph shows.
 */
export function fontBoxes(): HTMLElement {
  const font = el("select", {
    id: "font-face-box",
    class: "font-box",
    title: t("fontFace"),
    "aria-label": t("fontFace"),
  });
  font.append(el("option", { value: "" }, [t("fontDefault")]));
  // Same list the settings drawer builds, so a font attached to the document
  // is offered here too (#506). The ribbon used to loop over `BUNDLED_FONTS`
  // alone, which left an attached family pickable in Settings and absent here.
  const assets = runtime.currentDoc?.assets ?? [];
  for (const f of fonts.fontOptions(BUNDLED_FONTS, assets)) font.append(el("option", { value: f.name }, [f.name]));
  font.addEventListener("change", () => {
    if (font.value) void insertSnippet(`#גופן_שונה(${typstString(font.value)})[|]`);
    runtime.view?.focus();
  });
  const size = el("input", {
    id: "font-size-box",
    class: "size-box",
    type: "number",
    min: 1,
    max: 400,
    step: 0.5,
    list: "font-sizes",
    title: t("fontSizeBox"),
    "aria-label": t("fontSizeBox"),
  });
  const sizes = el("datalist", { id: "font-sizes" }, [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72].map((n) => el("option", { value: String(n) })));
  size.addEventListener("change", () => {
    const n = Number(size.value);
    if (Number.isFinite(n) && n > 0) void insertSnippet(`#גודל_גופן(${n}pt)[|]`);
    runtime.view?.focus();
  });
  return el("span", { class: "font-boxes" }, [font, size, sizes]);
}

/** The font and size boxes follow the caret, as the alignment buttons do. */
function refreshFontBoxes(calls: readonly Wrapper[]): void {
  const font = document.querySelector<HTMLSelectElement>("#font-face-box");
  const size = document.querySelector<HTMLInputElement>("#font-size-box");
  if (!font && !size) return;
  const named = (he: string) => {
    const c = runtime.commandsReg.find((r) => r.he === he);
    return calls.find((w) => w.name === he || w.name === c?.en);
  };
  if (font && document.activeElement !== font) {
    const f = named("גופן_שונה");
    const v = f ? quotedArg(f.args) ?? "" : "";
    // A font the document names but this build does not bundle is still what the
    // caret is set in, so the box gains one row for it rather than showing the
    // document's own font and lying about the caret.
    font.querySelector('option[data-unlisted="true"]')?.remove();
    if (v && ![...font.options].some((o) => o.value === v)) {
      font.insertBefore(el("option", { value: v, "data-unlisted": "true" }, [v]), font.options[1] ?? null);
    }
    font.value = v;
  }
  if (size && document.activeElement !== size) {
    const z = named("גודל_גופן");
    const n = z ? pointsArg(z.args) : null;
    size.value = n === null ? "" : String(n);
  }
}

/**
 * The three edges, in the order `settings.ALIGN_ORDER` offers them (#136), by
 * the command each one runs.
 *
 * The paragraph group draws its alignment faces in this order, not the order
 * `HOME` lists them in, so the ribbon and the settings control cannot come to
 * different opinions about the order. In an English interface the old
 * hand-written row showed the right-align button on the left of its group. The
 * glyphs name edges (`⇤` left, `≡` centre, `⇥` right) and do not mirror, so
 * neither does the order: the row is pinned left-to-right in `styles.css`.
 */
const ALIGN_BUTTON: Record<(typeof ALIGN_ORDER)[number], { he: string; glyph: string }> = {
  left: { he: "שמאל", glyph: "⇤" },
  center: { he: "מרכז", glyph: "≡" },
  right: { he: "ימין", glyph: "⇥" },
};

/** Which edge a command aligns to, if it is one of the three. */
export function alignEdgeOf(he: string | undefined): (typeof ALIGN_ORDER)[number] | undefined {
  return ALIGN_ORDER.find((edge) => ALIGN_BUTTON[edge].he === he);
}

/**
 * A menubar menu.
 *
 * The header is rendered once, so a menu built there freezes whatever the data
 * looked like at boot — the document library would still say "Untitled" long
 * after the document had been titled. Building on open keeps it honest.
 *
 * `name` is required for the same reason `iconBtn` requires an accessible name:
 * every label here is an emoji plus a translated word, so the menubar had no
 * identity that survived switching the interface to English. `data-menu` is that
 * identity, and it is the only way anything outside this file — the acceptance
 * run in `.github/scripts/acceptance.mjs`, today — can say *which* menu it means.
 *
 * The items are built on open, so the menu has to be opened before its contents
 * exist in the document at all. That is deliberate and worth knowing about: a
 * selector for a menu item that never clicks the button first finds nothing, and
 * will report it as a missing feature.
 */
export function lazyMenu(
  name: string,
  // Words, or a drawing with words (a folded ribbon group's icon and name).
  label: string | readonly (Node | string)[],
  build: () => (Node | string)[],
  // The accessible name, when the label is a glyph (`⋯`, `⚙`) or a drawing rather than a word.
  ariaLabel?: string,
): HTMLElement {
  const words = typeof label === "string" ? label : undefined;
  const list = el("div", { class: "menu-list", role: "menu", "aria-label": ariaLabel ?? words ?? null });
  const btn = el("button", {
    class: "menu-btn",
    type: "button",
    "aria-haspopup": "true",
    "aria-expanded": "false",
    "aria-label": ariaLabel ?? null,
    onClick: (e: Event) => {
      e.stopPropagation();
      const opened = toggleMenu(list, btn, () => {
        list.replaceChildren();
        list.append(...build().map((n) => (typeof n === "string" ? document.createTextNode(n) : n)));
      });
      // **Back to the top.** Replacing the children does not reset the scroll
      // position, so Insert — the tallest menu in the product by a long way —
      // reopened halfway down wherever it was left, which reads as a menu that
      // has lost its first twenty items. Wanted at the top, and configurable,
      // because somebody working through one long stretch of it wants the
      // opposite and is entitled to say so.
      //
      // **After `toggleMenu`, not inside its `fill`.** The fill runs before the
      // `open` class goes on, and a hidden element has no scroll to set: written
      // there it was a line that read correctly, ran on every open, and did
      // nothing at all. Found by driving it.
      if (opened && !settings.keepMenuPosition) list.scrollTop = 0;
    },
  }, typeof label === "string" ? [label] : [...label]);
  return el("div", { class: "menu", "data-menu": name }, [btn, list]);
}

// ---------------------------------------------------------------- the chrome banner
//
// The one banner across the top, and the buttons on it. It was main's glue
// until wave 11; the ribbon is the chrome module, and this is chrome.

/**
 * One labelled action on the chrome banner.
 *
 * `press` rather than `run`: this is a button on a banner and not an `Action`
 * from the command registry, and `chrome.test.mjs` fences `.run` to keep every
 * command going through `runAction` so the macro recorder sees it. One name for
 * two unrelated things is how that fence starts reporting the wrong offence.
 */
export interface NoticeAct {
  /** An i18n **key**, or `label` for text that is not one. */
  key?: string;
  label?: string;
  press: () => void;
}

/**
 * The banner across the top, and the buttons on it.
 *
 * The lighter sibling of the save-error banner: that one is red because text is
 * at risk, this one is amber because only the toolbar is. Both live in the same
 * `.notices` stack, so neither can hide the other.
 *
 * Every action names itself, and that is the whole change from the version
 * that took a bare callback. The label used to be `t("retrySave")` for all of
 * them, so a banner offering a document rescued from a crash, and a banner
 * announcing a new release, and a banner saying the file had changed on disk,
 * all carried one button reading "Try again" — which answers none of those
 * three questions and actively misdescribes two of them. The type is the fix:
 * an action cannot be attached without a label for it.
 */
export function showChromeNotice(message: string, ...acts: NoticeAct[]) {
  document.getElementById("chrome-error")?.remove();
  const banner = el("div", { id: "chrome-error", class: "chrome-error", role: "alert" }, [
    // **A key, not the string it resolves to.** The banner used to be built with
    // `t("…")` at the moment of failure and then sat in the DOM for as long as
    // the problem lasted, so a writer who changed language kept reading a
    // notice in the language it was born in. `browserlang`'s residue fence
    // caught exactly two of these — `registriesGaveUp` and `retrySave` — and it
    // was right to: both have English values, so nothing about them is
    // legitimately Hebrew. The fix is the same one `panels.ts` already uses for
    // headings, and `hasKey` is the guard that turns "a call site passed the
    // answer where the question belonged" into a boot-time error.
    el("span", { class: "save-error-text", ...(hasKey(message) ? { "data-i18n": message } : {}) }, [
      hasKey(message) ? t(message) : message,
    ]),
    ...acts.map((a) =>
      el(
        "button",
        {
          class: "save-error-act",
          type: "button",
          onClick: a.press,
          ...(a.key ? { "data-i18n": a.key } : {}),
        },
        [a.key ? t(a.key) : (a.label ?? "")],
      ),
    ),
  ]);
  noticeHost().append(banner);
}

export function clearChromeNotice() {
  document.getElementById("chrome-error")?.remove();
}
