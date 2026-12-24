// The printed view: the document's own engine's PDF, page for page (#273).
//
// The Typst `preview` box is the draft; a `printed` box shows the last `/build`
// of the document's own engine, drawn through the preview's own page renderer
// from `pages_svg`. The build is asked for on a debounce while a printed box is
// open — `/build` cancels a superseded build of the same document — and the last
// pages stay on screen while the next build runs rather than blanking.
//
// Owns: the per-document page cache, the debounced build, and what a printed
// host says when there are no pages to show.
// Defers: the `/build` call and its job state to `compile.buildForExport` and
// `enginejob`; page drawing, windowing and zoom to `preview`; the mode line's
// engine chip to `modeline`.

import type { BuildResult, Engine } from "./api";
import { voidAction } from "./asyncaction";
import { buildForExport } from "./compile";
import { el } from "./dom";
import { t } from "./i18n";
import * as panestate from "./panestate";
import * as panes from "./panes";
import { applyPreview, drawPagesIn } from "./preview";
import * as runtime from "./runtime";
import { docConfig } from "./settings";

/** How long after the last edit a printed box rebuilds. Longer than the preview
 *  compile: a TeX run takes seconds, and a build started per keystroke would
 *  only cancel itself. */
const PRINTED_DEBOUNCE_MS = 700;

interface Printed {
  pages: string[];
  text: string;
  engine: Engine;
  errors: string[];
}

/** The last build's pages, per document — another document's are never this box's. */
const printed = new Map<string | null, Printed>();

/** How many documents' printed page sets are kept.
 *
 * The same ceiling as `preview.REMEMBERED_DOCUMENTS`, and for the same reason:
 * these are full SVG page sets, and a writer who moves through seforim in a
 * printed pane should not keep every one of them in memory for the life of the
 * tab. Least recently built goes first — `Map` insertion order, re-inserted on
 * every build so the document on screen is the newest entry. */
export const PRINTED_DOCUMENTS = 8;

/** File one document's pages, evicting the oldest when the ceiling is reached. */
function filePrinted(docId: string | null, hold: Printed): void {
  printed.delete(docId);
  printed.set(docId, hold);
  while (printed.size > PRINTED_DOCUMENTS) {
    const oldest = printed.keys().next();
    if (oldest.done) break;
    printed.delete(oldest.value);
  }
}

/** A document that is gone takes its printed pages with it. */
export function forgetPrinted(docId: string | null): void {
  printed.delete(docId);
}

/** How many documents' printed pages are held. For tests, and for a reader. */
export function printedCount(): number {
  return printed.size;
}

let generation = 0;
let timer: number | undefined;

/** Whether the window has a box showing the printed view. */
export function hasPrintedPane(tree: panes.PaneNode = panestate.paneTree): boolean {
  return panes.leaves(tree).some((l) => panes.drawn(l) === "printed");
}

/**
 * A page's identity for the preview's reconciler.
 *
 * The build answers SVG strings with no fingerprints beside them, so one is
 * computed here: content length and an FNV-1a of the string. Equal pages keep
 * their node, a changed page is redrawn, and a page that moved is matched by
 * its content rather than by its index.
 */
export function pageHash(svg: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < svg.length; i++) {
    h ^= svg.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${svg.length}:${h.toString(16)}`;
}

function hosts(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(".printed-host")];
}

function sayNone(host: HTMLElement, hold: Printed | null): void {
  const msg = el("p", {}, [t("printedEmpty")]);
  const kids: Node[] = [msg];
  if (hold?.errors.length) {
    kids.push(el("ul", {}, hold.errors.map((e) => el("li", {}, [e]))));
  }
  host.replaceChildren(el("div", { class: "printed-empty" }, kids));
}

function draw(hold: Printed | null): void {
  const hs = hosts();
  if (!hs.length) return;
  if (!hold?.pages.length) {
    for (const host of hs) sayNone(host, hold);
    return;
  }
  const hashes = hold.pages.map(pageHash);
  for (const host of hs) drawPagesIn(host, hold.pages, hashes);
  applyPreview();
}

/** Draw what is held for the open document into every printed box, and ask for a
 *  build when what is held is for another document, another engine or older text. */
export function fillPrintedPanes(): void {
  const hs = hosts();
  if (!hs.length) return;
  const docId = runtime.currentDoc?.id ?? null;
  const hold = printed.get(docId) ?? null;
  draw(hold);
  const text = runtime.docText();
  const engine = docConfig().engine ?? "typst";
  if (!hold || hold.text !== text || hold.engine !== engine) schedulePrintedBuild();
}

/** Ask for a printed build after `delay` ms, replacing any timer already booked. */
export function schedulePrintedBuild(delay = PRINTED_DEBOUNCE_MS): void {
  clearTimeout(timer);
  timer = undefined;
  if (!hasPrintedPane() || !runtime.backend) return;
  timer = window.setTimeout(() => {
    timer = undefined;
    voidAction("general", () => buildPrinted());
  }, delay);
}

/** Build the open document's own engine's PDF and draw its pages. */
async function buildPrinted(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  if (!hasPrintedPane() || !runtime.backend) return;
  const mine = ++generation;
  const docId = runtime.currentDoc?.id ?? null;
  // Captured before the await: an edit while a TeX run is in flight is newer
  // than this answer, and `fillPrintedPanes` will ask again when this lands.
  const text = runtime.docText();
  const engine = docConfig().engine ?? "typst";
  const res: BuildResult | null = await buildForExport("pdf");
  if (mine !== generation) return;
  if ((runtime.currentDoc?.id ?? null) !== docId) return;
  if (!res) return;
  const errors = [...(res.errors ?? [])];
  if (res.pages_error) errors.push(res.pages_error);
  const pages = res.ok ? res.pages_svg ?? [] : [];
  const hold = { pages, text, engine, errors };
  filePrinted(docId, hold);
  draw(hold);
}
