// The context bar: the strip that follows the caret and names what it is in.
// Owns: `contextBar` (the empty host), `updateContextBar` (the signature-based
// rebuild that answers every arrow key), and the heading-level readout's
// refresh — the half of the paragraph-style control that is caret-driven.
// Defers: the controls it shows to the registry (`structure.STRUCTURE_ACTIONS`)
// and the toolbar's paragraph-style block to `ribbon.ts`; the hydra, the
// shortcuts and the styles panel to the wiring object main.ts registers.
// Refuses: rebuilding when the answer would be identical — the signature is
// the whole of the performance story, and it is asserted in the fence.

import * as runtime from "./runtime";
import { dismissForeignHydra } from "./hydra";
import * as chrome from "./ribbon";
import * as structure from "./structure";
import { canAddContents, headings } from "./headings";
import * as styles from "./styles";
import { listEdit, onEditAnswer, remembered } from "./edits";
import type { ListEditAnswer } from "./api";
import { settings } from "./settings";
import { getLang, t, tf } from "./i18n";
import { el } from "./dom";
import { openPanel, closePanel } from "./panels";
import { keybindings, hintFor } from "./keyhint";
import { docTextOf } from "./spans";
import { noteDepthAt } from "./notes";

const { chromeWiring } = chrome;

/**
 * Can the paragraphs a selection touches become a list?
 *
 * Whether there is something to make a list of, and whether the caret is
 * already in one, is the engine's `listedit can` for `makeList` (#444). The
 * strip is drawn synchronously on every caret move, so this reads the shelf: a
 * miss asks once and answers "no" for that frame.
 */
function canMakeListHere(doc: string, from: number, to: number): boolean {
  const answer = remembered<ListEditAnswer>(`listedit:can:makeList:${from}:${to}`, doc, () =>
    listEdit(doc, "can", { pos: from, to, action: "makeList" }),
  );
  return answer?.enabled === true;
}

// ---------------------------------------------------------------- table editing
//
// Inserting #טבלה used to be the end of the help you got: adding a row or a
// column meant rewriting the call by hand and counting cells to keep them
// aligned with the declared column count. Getting that count wrong silently
// reflows the whole table.
//
// So: when the cursor is inside a table, a small bar appears with the structural
// operations. It is driven off the cursor rather than a click on the rendered
// preview, because the preview is an SVG picture of a page and has no idea which
// cell you pointed at.

export function contextBar(): HTMLElement {
  return el("div", { id: "context-bar", class: "context-bar", role: "toolbar" });
}

/**
 * Rebuild the contextual ribbon for wherever the caret is.
 *
 * Every control is generated from `STRUCTURE_ACTIONS`, so an operation added to
 * that registry appears here, in the palette, and in the shortcut list without
 * anything being wired up twice — and so a person can reorder or rebind it. The
 * previous version hard-coded four table buttons and their glyphs inline, which
 * is why lists had none: there was no list of operations to render, only a
 * paragraph of DOM.
 */
/**
 * How long after the last caret move or edit the strip is drawn.
 *
 * Drawing it for every keystroke made every keystroke ask the engine five
 * questions — the structure near the caret, the structure it is in, where it
 * stands there, the style box — and each answer carries the whole document.
 * At 277 KB that was 150–300 ms a keystroke, and the writer saw the letter
 * arrive a third of a second late. Nothing on the strip changes between two
 * letters of a word, so it waits for a short quiet beat and is drawn once.
 */
const CONTEXT_QUIET_MS = 250;
// `ReturnType<typeof setTimeout>` and the global timer pair, because the
// window is not always a browser window: the unit tests install a window of
// their own to drive this module, and `window.clearTimeout` on one of those
// threw `window.clearTimeout is not a function` from `redrawOnAnswer` when an
// edit answer landed during a fake-window test (#547).
let contextTimer: ReturnType<typeof setTimeout> | undefined;

export function updateContextBar() {
  if (typeof window === "undefined") return;
  // Ask for the heading rows as soon as the text changes, not a quiet beat
  // later: every synchronous reader of them — the paragraph-style box, the
  // context strip and narrowing a pane to its section — answers conservatively
  // until that answer lands, and an action pressed in that window was refused
  // for a section that was there.
  //
  // The contents question is asked here for the same reason: the menu row for a
  // table of contents reads it synchronously, and its conservative answer is
  // "the document already has one", so a menu opened before the engine answered
  // greyed the row out on a document that had none.
  if (runtime.view) {
    const doc = docTextOf(runtime.view.state.doc);
    headings(doc);
    canAddContents(doc);
    dropStaleContextBar(doc, runtime.view.state?.selection?.main?.head ?? 0);
  }
  if (contextTimer !== undefined) return;
  contextTimer = setTimeout(() => {
    contextTimer = undefined;
    drawContextBar();
  }, CONTEXT_QUIET_MS);
}

/**
 * Drop a strip that belongs to another place.
 *
 * The strip is drawn from the engine's answer for one caret. While the answer
 * for the caret the writer has just moved to is still out, `drawContextBar`
 * keeps what is on screen — the right thing inside one structure, whose
 * buttons are the same set whichever of its rows the caret is in. Between two
 * structures it is the wrong thing: an empty line between two headings kept
 * offering the heading actions until the round trip finished (#345), and on a
 * loaded machine that is a long time to read a strip that does not describe
 * where the writer is. The local scan already knows the answer this needs, so
 * an action strip for a structure the caret has left goes at once; the quiet
 * beat draws the new one.
 *
 * `data-caret` and `data-pending` are what the fence reads to tell a strip drawn
 * for the caret it moved to from one that is still on its way
 * (`test/rules/firstminute.mjs`).
 */
function dropStaleContextBar(doc: string, pos: number): void {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const bar = document.getElementById("context-bar");
  if (!bar) return;
  const shown = bar.dataset.structure;
  if (!shown) return;
  if (shown === (structure.structureNow(doc, pos) ?? "prose")) return;
  closePanel("context-bar");
  bar.replaceChildren();
  delete bar.dataset.signature;
  delete bar.dataset.structure;
  bar.dataset.caret = String(pos);
  bar.dataset.pending = "1";
}

/** The drawing itself: one pass, when the caller is ready for the engine's answers. */
function drawContextBar() {
  // Called from `onEditAnswer` as well as the caret listener, so it runs in a
  // test that installed a document with no `getElementById` and with a fake
  // view that has no selection. Neither is a surface that can be redrawn, and
  // neither is a crash.
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const bar = document.getElementById("context-bar");
  if (!bar || !runtime.view) return;
  const sel = runtime.view.state?.selection?.main;
  if (!sel) return;
  const doc = docTextOf(runtime.view.state.doc);
  const pos = sel.head;
  // Which caret this draw is for, and that its answer is still out: the strip
  // records both so a fence can wait for the app's own settle (#345).
  bar.dataset.caret = String(pos);
  bar.dataset.pending = "1";
  // A hydra owns the keyboard, so it must not outlive the thing it operates on.
  // Clicking into ordinary prose and then typing would otherwise have every
  // letter swallowed by a panel the writer had stopped thinking about — the
  // keyboard equivalent of a drawer with no close button.
  // A hydra opened immediately after a structural insertion read the local scan
  // while the engine's answer was still out, so this redraw must not treat the
  // pending shelf as prose and close it. Fall back to the same local answer.
  const nearAnswer = structure.structureNear(doc, pos);
  const around = nearAnswer?.structure ?? structure.structureNow(doc, pos);
  dismissForeignHydra(around ?? null);
  // The contextual tabs (#233, §4): Table in a table, Notes in a note.
  runtime.caretContext(around, noteDepthAt(doc, pos));

  // The paragraph-style readout follows the caret whether or not the ribbon has
  // anything to show, so it is updated before the early return below.
  //
  // The alignment buttons follow the caret for the same reason (#175): which of
  // the three is in force is a property of the paragraph the writer is standing
  // in, and it changes on an arrow key without any click.
  chrome.refreshAlignState();
  // `headingAt(doc, pos)` reads the heading list off the shelf (`headings.ts`)
  // to set the value of a `<select>`, on every arrow key. The readout itself is
  // the ribbon's (`refreshParagraphStyleBox`), which also redraws it when the
  // engine's answer lands.
  const levelSel = document.getElementById("heading-level") as HTMLSelectElement | null;
  if (levelSel) {
    // The document's own styles are options in this list, so the list itself can
    // go stale — a style defined a keystroke ago has to be offerable now. Rebuilt
    // only when the set of names has actually changed, for the same reason the
    // value is only assigned when it differs.
    const names = styles.findCustomStyles(doc).map((s) => s.name).join("\u0000");
    if (levelSel.dataset.styles !== names) {
      levelSel.dataset.styles = names;
      chrome.fillParagraphStyles(levelSel);
      // A style is an action, so the set of actions has changed. Without this a
      // style defined a keystroke ago is in the dropdown, in the palette and in
      // the keys drawer, and its chord does nothing — which is the worst of the
      // three states a shortcut can be in.
      chromeWiring().reconfigureShortcuts();
      chromeWiring().refreshStylesPanel();
    }
    chrome.refreshParagraphStyleBox();
  }

  // Sticky by one character: see `structureNear`. Finishing a list left the
  // caret after the closing `)`, where the ribbon correctly emptied — and a
  // ribbon that disappears on the character after the one you just typed reads
  // as the feature breaking, not as the model being precise.
  const near = structure.structureNear(doc, pos)?.pos ?? pos;
  // One of the two answers the strip is drawn from can still be out while the
  // other has landed; a redraw in that frame read `availableAt`'s conservative
  // empty list as prose and closed the strip, which then reopened when the
  // answer landed. Keep what is on screen until the answer arrives — the same
  // `onEditAnswer` that brought us here will draw it.
  const here = structure.availableAt(doc, near);
  if (structure.structurePending(doc, near)) return;
  if (here.length === 0) {
    // In prose, and that is worth saying rather than showing nothing.
    //
    // This is the other half of a margin note: *"header was greyed out and no
    // reason was given"*. It was greyed correctly — the caret was in prose, so
    // every list and table operation had nothing to act on — and the strip then
    // vanished entirely, which is a product that looks broken rather than one
    // that is being precise. What a writer standing in prose can actually do to
    // a list is *make* one, so that is what the strip offers.
    //
    // **And behind a preference that is off**, because the same strip read from
    // the writing side is *"an annoying popup… I don't know why it popped up or
    // what it is"*. Both readings are correct and they are about two different
    // moments — one writer went looking for why a control was grey, the other
    // was typing a paragraph — so the strip is kept and the default is quiet.
    // See `Settings.proseStrip`.
    const sel = runtime.view.state.selection.main;
    bar.dataset.structure = "prose";
    delete bar.dataset.pending;
    if (settings.proseStrip && canMakeListHere(doc, sel.from, sel.to)) {
      const signature = `prose|${getLang()}`;
      if (bar.dataset.signature !== signature || !bar.childElementCount) {
        bar.dataset.signature = signature;
        bar.replaceChildren(
          el("span", { class: "context-bar-label" }, [t("inProse")]),
          el(
            "button",
            {
              class: "tb-btn",
              title: `${t("makeList")} — ${t("makeListLede")}`,
              "aria-label": t("makeList"),
              "data-action": "makeList",
              onClick: () => chromeWiring().makeListHere(),
            },
            ["≔ ", el("span", { class: "tb-name" }, [t("makeList")])],
          ),
        );
      }
      openPanel("context-bar");
      return;
    }
    closePanel("context-bar");
    bar.replaceChildren();
    delete bar.dataset.signature;
    delete bar.dataset.structure;
    return;
  }
  const at = structure.whereAmI(doc, near);
  if (!at) {
    // The offered list and the position readout are two shelf reads, and during
    // an engine answer landing one can be there a frame before the other. A
    // half-answer is not a reason to throw the panel: empty the strip and let
    // the next redraw fill it.
    closePanel("context-bar");
    bar.replaceChildren();
    delete bar.dataset.signature;
    delete bar.dataset.structure;
    delete bar.dataset.pending;
    return;
  }
  bar.dataset.structure = at.structure;
  delete bar.dataset.pending;

  // Rebuild only when the ribbon would come out different.
  //
  // `replaceChildren` destroys and rebuilds the whole strip — up to eighteen
  // buttons and their listeners — and this function runs on **every arrow key**.
  // Moving the caret within one table cell produced identical markup and threw
  // the previous copy away anyway, so a writer holding the down arrow generated
  // a few hundred buttons a second for the collector, and any native tooltip or
  // focus on a ribbon button died under them.
  //
  // The signature is everything the render reads: which structure, the position
  // readout, and each action's id and enabled state in order. Not a hash — a
  // string, compared once, of a few hundred characters. Language and keybindings
  // are in it because the strip is rebuilt from scratch when either changes and
  // this must not out-vote that.
  const signature = [
    getLang(),
    at.structure,
    at.row,
    at.col,
    at.rows,
    at.cols,
    here.map(({ action, enabled }) => `${action.id}${enabled ? "+" : "-"}`).join(","),
  ].join("|");
  if (bar.dataset.signature === signature && bar.childElementCount) {
    openPanel("context-bar");
    return;
  }
  bar.dataset.signature = signature;

  // Hoisted. It was read inside the loop below — seventeen times in a table,
  // and `keybindings()` rebuilds the whole map from settings on each call, so a
  // caret move in a table cost ~850 property copies for a value that cannot
  // change mid-loop. `structureMenuItems` (ribbon.ts, where the menus moved) hoists it the same way.
  const keys = keybindings();

  const children: Node[] = [
    el("span", { class: "context-bar-label" }, [
      at.structure === "table"
        ? tf("tableAt", String(at.row), String(at.col), String(at.rows), String(at.cols))
        : at.structure === "heading"
          ? tf("headingAt", String(at.row), String(at.rows), String(at.col))
          : at.structure === "note"
            ? // It fell through to the list label: a caret in a note said
              // "list · item 1/1", in the notes box above all, where every
              // caret is in a note.
              tf("noteAt", String(at.row))
            : tf("listAt", String(at.row), String(at.rows), String(at.col)),
    ]),
  ];

  let group = "";
  for (const { action, enabled } of here) {
    // A separator between groups, so rows, columns and whole-table operations
    // read as three things rather than one wall of glyphs.
    if (group && action.group !== group) children.push(el("span", { class: "tb-sep" }));
    group = action.group;
    const hint = hintFor(action.id, keys);
    const name = t(action.label);
    // Why this one is greyed, when it is. On the ribbon the caret is always
    // inside the structure already, so this is never "you are not in a table" —
    // it is the useful half: *this is the top row*.
    const why = enabled ? null : structure.whyNot(action, doc, near);
    children.push(
      el(
        "button",
        {
          class: "tb-btn" + (enabled ? "" : " disabled"),
          "data-action": action.id,
          // The key is in the tooltip because a shortcut nobody can find is the
          // same as no shortcut — the same rule the nikud bar follows. When the
          // button cannot act, the reason takes the tooltip's place: the key is
          // no use to somebody who has just been refused.
          title: why ? `${name} — ${t(why)}` : hint ? `${name} · ${hint}` : name,
          "aria-label": name,
          // The whole ribbon, and the only place these three shapes are built.
          //
          // Tagged so a switch rebuilds them: measured 2026-09-27 in a real
          // browser, this one line left every ribbon button in Hebrew after a
          // switch to English. The accessible name stays the bare label — a
          // screen reader has no use for "· Alt+a" — so `title` and `aria-label`
          // take different argument lists, and a leading `:` in one of them means
          // "this is a key". The chord is a literal: `Alt+a` is `Alt+a` in Hebrew.
          "data-i18n-label": action.label,
          "data-i18n-title-args": JSON.stringify([`:${action.label}`, why ?? hint ?? ""]),
          "data-i18n-title": why ? "msg.reason" : hint ? "msg.shortcut" : action.label,
          // `aria-disabled`, not `disabled`. A `disabled` button cannot be
          // clicked, cannot be focused and — with `pointer-events: none` on top
          // of it — cannot even be hovered on a touchscreen, so the one control
          // that knows why it is refusing is the one control that cannot say
          // so. Eighteen greyed arrows and no way to ask any of them a question.
          // Pressed, it now answers.
          "aria-disabled": enabled ? null : "true",
          onClick: () => {
            if (why) {
              runtime.setStatus(t(why), "warn");
              return;
            }
            chromeWiring().runStructureAction(action, true);
          },
        },
        // The two or three a writer reaches for carry their name. A Word user
        // does not discover a feature by hovering eleven arrows, and Word
        // labels its ribbon; labelling all eighteen table operations would be a
        // wall of text, so `primary` picks the ones worth the width.
        action.primary ? [action.glyph + " ", el("span", { class: "tb-name" }, [name])] : [action.glyph],
      ),
    );
  }
  bar.replaceChildren(...children);
  openPanel("context-bar");
}

// Which operations can act here is the engine's answer now (#444), and a miss
// reads as "not enabled" until the ask lands. The strip is redrawn when an
// answer does land, so the control is never left grey because its answer was
// still on its way — the one visible cost of asking instead of computing.
//
// An answer landing is not a keystroke: the quiet beat below is there to gather
// a burst of typing into one draw, and putting an answer behind it as well
// made the strip wait a quarter of a second for each question it had already
// sent — a caret move that reads `near` and then `at` a position further in
// took three beats, and showed the previous caret's actions for all of them.
function redrawOnAnswer(): void {
  if (typeof window === "undefined") return;
  if (contextTimer !== undefined) {
    clearTimeout(contextTimer);
    contextTimer = undefined;
  }
  drawContextBar();
}
onEditAnswer(redrawOnAnswer);
runtime.onContextBar(updateContextBar);
