// Linked commentary (#64): the app's half of the engine's `linked` service.
//
// A peirush is written in units — a paragraph, a section, a region — and each
// unit is keyed to a place in the base text through a **linker**: a title the
// writer set (`#עוגן("…")`), the unit's own heading, or a title the sort was
// handed. The engine does the reading and the permutation
// (`engine/src/linked.rs`); this module is the door to it from the editor:
//
//   - `sortCommentary` / `notePlan` — the two requests the sort needs;
//   - `linkedEdit` / `linkedTransaction` — the pure transform a sort applies to
//     the source, and the undoable step it becomes;
//   - `openSortCommentary` — the modal a writer reaches it by.
//
// # The interweave flag
//
// A commentary unit can carry notes of its own. Laid beside the base text there
// are two documents, and the writer chooses which one the notes are in:
//
//   - **reserve** — the commentary's notes are numbered in a channel of their
//     own at the page foot, hanging off the base text's foot sequence. The base
//     text's own notes are never renumbered.
//   - **append** — those same notes are collected at the end of the document.
//
// The flag is not a format choice: it is a `#ערוץ(…)` declaration written into
// the source, which is what a second sort reads back. So a re-sort under the
// other flag **rewrites that line**, and the step is an ordinary undoable edit
// (its `userEvent` names the flag it was sorted under) rather than something
// the writer cannot see in the diff.
//
// # What this file refuses to answer for
//
// The sort itself — unit boundaries, what counts as a title, the rank a
// reference has in the base text — is the engine's. This file does not read the
// source for linkers; it sends the document and applies the answer.

import { isolateHistory } from "@codemirror/commands";
import type { TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { LinkedAnswer, LinkedOrder, LinkedRequest, LinkedUnit } from "./api";
import { voidAction } from "./asyncaction";
import { declarationsIn } from "./channels";
import { getDoc, library } from "./docs";
import { minimalChange } from "./diff";
import { el, fieldRow } from "./dom";
import { openModal } from "./formmodal";
import { t, tf } from "./i18n";
import * as runtime from "./runtime";
import { closeMenus, setStatus } from "./runtime";
import { docTextOf } from "./spans";
import { settings, saveSettings } from "./settings";

// ---------------------------------------------------------------- the flag

/** How the commentary's own notes are numbered when it is laid beside the base. */
export type Interweave = "reserve" | "append";

/** The two answers, in the order the picker offers them. */
export const INTERWEAVE: readonly Interweave[] = ["reserve", "append"];

/**
 * The flag a sort uses when the writer has not said otherwise.
 *
 * The setting holds the last answer; absent, it is `reserve` — interleaved at the
 * page foot — which is what a peirush on a mishna reads like. A cheshbon on a
 * long sugya wants `append`, and that is a thing the writer says once.
 */
export function interweaveDefault(): Interweave {
  return settings.linkedInterweave === "append" ? "append" : "reserve";
}

/** Remember the writer's answer for the next sort. */
export function rememberInterweave(flag: Interweave): void {
  if (settings.linkedInterweave === flag) return;
  settings.linkedInterweave = flag;
  saveSettings();
}

// ---------------------------------------------------------------- the requests

/** What a sort is asked with. `base` is the base text, or the titles of an explicit order. */
export interface SortOptions {
  /** Box A: the base text itself, or the titles of its reference order. */
  base: string | string[];
  /** Sort only the units inside this source range (UTF-16 offsets into the commentary). */
  scope?: { from: number; to: number };
  /** The heading level that opens a unit; default the shallowest. */
  level?: number;
  /** Titles set on units, in unit order, overriding their headings. */
  linkers?: (string | null)[];
  /** The note-flow flag. Defaults to `interweaveDefault()`. */
  interweave?: Interweave;
  /** The channel the commentary's notes are given. */
  channel?: string;
  /** The language of written declarations; default the document's own. */
  lang?: "he" | "en";
}

/** One commentary unit as the engine reports it. */
export type LinkedUnitRow = LinkedUnit;

/** What `sort` answers, narrowed to what the editor uses. */
export interface SortResult {
  text: string;
  moved: number;
  units: LinkedUnit[];
  unlinked: LinkedUnit[];
  order: LinkedOrder | null;
}

/** What `note-plan` answers. */
export interface PlannedNotes {
  interweave: Interweave;
  channel: string;
  declarations: string[];
  base: unknown[];
  commentary: unknown[];
}

/** The options the engine reads, without the fields nobody filled in. */
function optionsJson(opts: SortOptions): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (opts.scope) out.scope = opts.scope;
  if (opts.level != null) out.level = opts.level;
  if (opts.linkers) out.linkers = opts.linkers;
  if (opts.interweave) out.interweave = opts.interweave;
  if (opts.channel) out.channel = opts.channel;
  if (opts.lang) out.lang = opts.lang;
  return out;
}

/** One request to the engine, with the two ways it can go wrong turned into a status line. */
async function ask(req: LinkedRequest): Promise<LinkedAnswer | null> {
  const backend = runtime.backend;
  if (!backend) {
    setStatus(t("linkedNoEngine"), "warn");
    return null;
  }
  let answer: LinkedAnswer;
  try {
    answer = await backend.linked(req);
  } catch (e) {
    setStatus(tf("linkedFailed", String((e as Error)?.message ?? e)), "warn");
    return null;
  }
  if (answer?.error) {
    setStatus(String(answer.error), "warn");
    return null;
  }
  return answer;
}

/**
 * Sort a commentary into the base text's reference order.
 *
 * Returns `null` when the engine could not answer — the status line already says
 * why — and the sorted text, the count of units that moved and the units whose
 * linker resolved nowhere when it could.
 */
export async function sortCommentary(commentary: string, opts: SortOptions): Promise<SortResult | null> {
  const answer = await ask({
    op: "sort",
    commentary,
    base: opts.base,
    options: optionsJson(opts),
  });
  if (!answer || typeof answer.text !== "string") return null;
  return {
    text: answer.text,
    moved: answer.moved ?? 0,
    units: answer.units ?? [],
    unlinked: answer.unlinked ?? [],
    order: answer.order ?? null,
  };
}

/** The note flow: what channel the commentary's notes take under each flag. */
export async function notePlan(
  base: string | string[],
  commentary: string,
  opts: SortOptions,
): Promise<PlannedNotes | null> {
  const answer = await ask({
    op: "note-plan",
    base,
    commentary,
    options: optionsJson(opts),
  });
  if (!answer) return null;
  return {
    interweave: answer.interweave === "append" ? "append" : "reserve",
    channel: answer.channel ?? "",
    declarations: answer.declarations ?? [],
    base: answer.base ?? [],
    commentary: answer.commentary ?? [],
  };
}

// ---------------------------------------------------------------- the transform

/**
 * The channel declaration the document already stands under, if any.
 *
 * Only a declaration that has a line to itself is the document's own; one inside
 * a sentence is somebody's prose and is left exactly where it is.
 */
function declaredLines(text: string, channel: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const d of declarationsIn(text, "ערוץ")) {
    if (d.name !== channel) continue;
    const from = text.lastIndexOf("\n", d.from - 1) + 1;
    const nl = text.indexOf("\n", d.to);
    const to = nl < 0 ? text.length : nl;
    if (text.slice(from, d.from).trim() !== "" || text.slice(d.to, to).trim() !== "") continue;
    out.push({ from, to });
  }
  return out;
}

/**
 * Write the plan's declaration into the document, replacing the one it replaces.
 *
 * Returns the text untouched when the declaration is already the document's. The
 * line goes at the top when there was none — a channel is declared once, above
 * the text it names. When the document already stood under the other flag, that
 * line is rewritten rather than a second one added: two declarations of one
 * channel is not something a writer asked for.
 */
export function withDeclaration(
  text: string,
  channel: string,
  declaration: string | null,
): { text: string; declared: boolean } {
  if (!declaration || !channel) return { text, declared: false };
  const lines = declaredLines(text, channel);
  if (!lines.length) return { text: `${declaration}\n${text}`, declared: true };
  let out = text;
  let changed = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    const keep = i === 0 ? declaration : "";
    if (out.slice(l.from, l.to) === keep) continue;
    out = out.slice(0, l.from) + keep + out.slice(l.to);
    changed = true;
  }
  return { text: out, declared: changed };
}

/** The undoable step a sort applies to the source. */
export interface LinkedEdit {
  text: string;
  /** How many units the sort moved. */
  moved: number;
  /** The interweave flag the step was taken under. */
  flag: Interweave;
  /** Whether the document's channel declaration was written or rewritten. */
  declared: boolean;
}

/**
 * The pure transform: a sorted commentary plus the declaration its flag needs.
 *
 * The base text's own notes are not touched here or anywhere: `reserve` gives the
 * commentary a channel of its own and `append` collects it at the end, so no
 * base note is ever renumbered to make room for a commentary note.
 */
export function linkedEdit(
  before: string,
  sorted: string,
  moved: number,
  plan: PlannedNotes | null,
  flag: Interweave,
): LinkedEdit {
  // A commentary with no notes of its own needs no channel declared for them.
  const needed = plan && plan.commentary.length > 0 ? plan : null;
  const { text, declared } = needed
    ? withDeclaration(sorted, needed.channel, needed.declarations[0] ?? null)
    : { text: sorted, declared: false };
  return { text: text || before, moved, flag, declared };
}

/**
 * The transaction a sort dispatches.
 *
 * One undoable step (`isolateHistory`), and its `userEvent` names the flag the
 * sort was taken under — `linked.sort.reserve` / `linked.sort.append` — so a
 * re-sort that flips interleaving is a step the history can tell apart from any
 * other, and Ctrl-Z takes back the one that was just made.
 */
export function linkedTransaction(before: string, edit: LinkedEdit): TransactionSpec {
  const change = minimalChange(before, edit.text);
  const same = change.from === change.to && change.insert === "";
  return {
    changes: same ? undefined : change,
    annotations: isolateHistory.of("full"),
    userEvent: `linked.sort.${edit.flag}`,
  };
}

/**
 * Sort the document open in `view`, and report what happened.
 *
 * Returns whether the document changed. An already-sorted commentary is not an
 * edit: pushing the same text onto the undo stack would be a step that took the
 * writer nowhere.
 */
export async function sortDocument(view: EditorView, opts: SortOptions): Promise<boolean> {
  const before = docTextOf(view.state.doc);
  const flag = opts.interweave ?? interweaveDefault();
  const sorted = await sortCommentary(before, { ...opts, interweave: flag });
  if (!sorted) return false;
  // The plan says what channel the commentary's notes take under this flag. It
  // is asked of the *sorted* text, and only its declaration is used here; a
  // commentary with no notes of its own needs none.
  const plan = await notePlan(opts.base, sorted.text, { ...opts, interweave: flag });
  const edit = linkedEdit(before, sorted.text, sorted.moved, plan, flag);
  const spec = linkedTransaction(before, edit);
  if (!spec.changes && !edit.declared) {
    setStatus(t("linkedAlreadySorted"), "");
    return false;
  }
  view.dispatch(spec);
  rememberInterweave(flag);
  const unlinked = sorted.unlinked.length;
  const how =
    edit.moved > 0 && edit.declared
      ? tf("linkedSortedDeclared", edit.moved, t(`linkedFlag.${flag}`))
      : edit.moved > 0
        ? tf("linkedSortedCount", edit.moved)
        : edit.declared
          ? tf("linkedDeclaredOnly", t(`linkedFlag.${flag}`))
          : t("linkedAlreadySorted");
  // The units the sort could not place are named in the same breath as the
  // ones it did: the warning is not a second message that replaces the first.
  const note = unlinked ? tf("linkedUnlinked", unlinked) : "";
  setStatus(note ? `${how} ${note}` : how, unlinked ? "warn" : edit.moved || edit.declared ? "ok" : "");
  return true;
}

/** What a preview reports: how many units would move, and how many resolved nowhere. */
export interface SortPreview {
  moved: number;
  units: number;
  unlinked: number;
}

/** Ask the engine what a sort would do, without touching the document. */
export async function previewSort(commentary: string, opts: SortOptions): Promise<SortPreview | null> {
  const sorted = await sortCommentary(commentary, opts);
  if (!sorted) return null;
  return { moved: sorted.moved, units: sorted.units.length, unlinked: sorted.unlinked.length };
}

// ---------------------------------------------------------------- the modal

/**
 * The writer's door to the sort.
 *
 * Box A is the base text: pasted, or taken from another open document. When the
 * writer has a reference order in mind that is not a text — a list of dibburim —
 * ticking the box reads the same field as one title per line.
 *
 * The preview asks the engine the same question the sort does and writes the
 * count into the dialog, so *how many units would move* is answered before the
 * document is touched.
 */
export function openSortCommentary(): void {
  closeMenus();

  const base = el("textarea", {
    class: "set-textarea",
    rows: "6",
    placeholder: t("linkedBasePlaceholder"),
    // A placeholder is not a name (#178).
    "aria-label": t("linkedBaseLabel"),
    "data-i18n-label": "linkedBaseLabel",
    dir: "auto",
  }) as HTMLTextAreaElement;

  const picks = el("select", {}) as HTMLSelectElement;
  picks.append(el("option", { value: "" }, [t("linkedBaseNone")]));
  const mine = runtime.currentDoc?.id;
  for (const entry of library()) {
    if (entry.id === mine) continue;
    picks.append(el("option", { value: entry.id }, [entry.title]));
  }
  picks.addEventListener("change", () => {
    const id = picks.value;
    if (!id) return;
    voidAction("general", async () => {
      const d = await getDoc(id);
      if (d) base.value = d.body;
    });
  });

  const explicit = el("input", { type: "checkbox" }) as HTMLInputElement;

  const flag = el("select", {}) as HTMLSelectElement;
  for (const f of INTERWEAVE) {
    flag.append(el("option", { value: f }, [t(`linkedInterweave.${f}`)]));
  }
  flag.value = interweaveDefault();

  const summary = el("span", { class: "set-hint" }, [""]);
  const count = el(
    "button",
    {
      class: "sc-key",
      type: "button",
      onClick: () => {
        voidAction("general", async () => {
          const gathered = gather(base.value, explicit.checked);
          if (!gathered) {
            summary.textContent = t("linkedBaseMissing");
            return;
          }
          summary.textContent = t("linkedWorking");
          const p = await previewSort(docTextOf(runtime.view.state.doc), gathered);
          if (!p) {
            summary.textContent = t("linkedFailedShort");
            return;
          }
          if (!p.units) summary.textContent = t("linkedNothingToSort");
          else if (!p.moved) summary.textContent = t("linkedPreviewNone");
          else summary.textContent = tf("linkedPreview", p.moved, p.units);
        });
      },
    },
    [t("linkedPreviewBtn")],
  );

  openModal(
    t("linkedTitle"),
    t("linkedLede"),
    [
      fieldRow(t("linkedBaseFrom"), picks),
      fieldRow(t("linkedBaseLabel"), base),
      fieldRow(t("linkedExplicitLabel"), explicit),
      fieldRow(t("linkedInterweaveLabel"), flag),
      el("p", { class: "set-hint" }, [t("linkedInterweaveNote")]),
      el("div", { class: "set-row" }, [count, summary]),
    ],
    () => {
      const gathered = gather(base.value, explicit.checked);
      if (!gathered) {
        setStatus(t("linkedBaseMissing"), "warn");
        return;
      }
      const chosen: Interweave = flag.value === "append" ? "append" : "reserve";
      voidAction("general", () => sortDocument(runtime.view, { ...gathered, interweave: chosen }));
    },
    t("linkedSortAction"),
  );
}

/** What the base field means: a base text, or one title per line for an explicit order. */
function gather(raw: string, titles: boolean): { base: string | string[] } | null {
  if (titles) {
    const list = raw
      .split(/\r?\n/u)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    return list.length ? { base: list } : null;
  }
  const text = raw.trim();
  return text.length ? { base: raw } : null;
}
