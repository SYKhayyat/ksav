// Getting a document out of Ksav.
//
// The routes out, and the interesting thing about them is that they are not
// interchangeable. Print and the HTML fallback want *pictures* of pages, because
// what comes out of a printer must look exactly like the PDF. The office formats
// (Word, ODT, EPUB) are written by the engine from the document model and must
// refuse to fall back to pictures, because a picture is precisely what the
// reader cannot edit. Markdown and plain text want neither and go straight from
// the source. The clipboard Word route is the one HTML paste left, and it says so.

import type { DocConfig, DocxAnswer, EpubAnswer, OdtAnswer, ShemosRules, ShemosStyle } from "./api";
import { bracketAnalysis, brackets } from "./edits";
import {
  buildForExport,
  compileForExport,
  exportBody,
  includedParts,
  reflowableHtml,
  sourceForExport,
} from "./compile";
import { escapeAttr } from "./dom";
import * as docs from "./docs";
import { PAPERS, paperName } from "./engine.gen";
import { saveExportAs } from "./files";
import { troubleSaid } from "./diagnostics";
import { voidAction } from "./asyncaction";
import { zip } from "./zip";
import { t, tf } from "./i18n";
import * as pagerange from "./pagerange";
import { currentPages } from "./preview";
import * as runtime from "./runtime";
import { docConfig } from "./settings";
import { flushSaves } from "./save";

// ---------------------------------------------------------------- which pages
//
// > *"A page range is offered for PDF only. No reason has been given for that."*
//
// It was one menu item that put up a `window.prompt`, handed the answer to the
// engine and forgot it. Print — the route where "pages 4 to 9" is the entire
// reason anybody asks the question — sent the whole sefer to the printer.
//
// It is one range now, held here, read by every route that has pages at all.
// `pagerange.ts` says which those are and, for the rest, why not.
//
// **Deliberately not persisted.** A page range is a fact about one export, not a
// preference: a `1-4` that survived a reload would be a document quietly
// exporting its first four pages next week, with the reason four settings
// drawers away. It lives for as long as the tab does, which is about as long as
// the intention behind it.
let range: pagerange.PageSpec = pagerange.ALL;
let rangeText = "";

// ---------------------------------------------------------------- print cleaning
//
// Nikud, taamim and the sacred names are a fact about one printed page, not
// about the sefer: the source stays pointed and the names stay as the writer
// typed them, and the next reader or proof still sees every mark.
// Like the page range these are **deliberately not persisted** — a toggle left
// on from last week's print job is how a sefer quietly goes out unpointed.
//
// Which routes they reach is stated rather than assumed (#44): PDF and print
// carry all three, the Word handoff and HTML carry all three too (both lay the
// document out through the engine, so the printed copy is the cleaned one) —
// including HTML's page-picture fallback. The source exports — `.typ`, LaTeX
// source and Markdown/Org/plain text, which rewrite the text this side of the
// wire — are the source itself and carry none of them.
export interface CleanOptions {
  stripNikud: boolean;
  stripTaamim: boolean;
  /** The legacy one-word style: ה׳ or י״י; empty leaves it written. */
  shemos: ShemosStyle;
  /**
   * The five built-in sacred-name rules and the writer's own replace table
   * (see `ShemosRules` in api.ts). When present this is what reaches the
   * engine; the legacy `shemos` selection is the fallback.
   */
  shemosRules?: ShemosRules;
}

let clean: CleanOptions = { stripNikud: false, stripTaamim: false, shemos: "" };

/** The cleaning choices in force for the next export. */
export function cleanOptions(): CleanOptions {
  return { ...clean };
}

/** Set one or more cleaning choices; returns the state now in force. */
export function setCleanOptions(patch: Partial<CleanOptions>): CleanOptions {
  clean = { ...clean, ...patch };
  return { ...clean };
}

/** The export's own fields, merged with anything the route already carries. */
function exportConfig(extra: Partial<DocConfig> = {}): Partial<DocConfig> | undefined {
  const out: Partial<DocConfig> = { ...extra };
  if (clean.stripNikud) out.strip_nikud = true;
  if (clean.stripTaamim) out.strip_taamim = true;
  if (clean.shemosRules) out.shemos = clean.shemosRules;
  else if (clean.shemos) out.shemos = clean.shemos;
  return Object.keys(out).length ? out : undefined;
}

/** What the writer typed into the pages box, verbatim. */
export function pagesText(): string {
  return rangeText;
}

/** The range in force, parsed. */
export function pagesSpec(): pagerange.PageSpec {
  return range;
}

/** Set the range from what the writer typed. Returns it parsed, offcuts and all. */
export function setPages(text: string): pagerange.PageSpec {
  rangeText = text;
  range = pagerange.parsePages(text);
  return range;
}

/**
 * Warn when what is about to leave the app was built from a *healed* copy.
 *
 * The preview compiles a speculatively repaired document, so while a bracket is
 * missing it holds closers the writer never typed. Keeping the preview alive on
 * that basis is a kindness; letting a file walk out the door on it without a
 * word is not — the status line may have scrolled past by the time they hit
 * Export.
 */
async function warnIfHealed() {
  const text = runtime.docText();
  const docId = runtime.currentDoc?.id ?? null;
  const n = (await brackets(text, "analyze")).problems?.length ?? 0;
  // An export can outlive a document switch. Do not report the old document's
  // repair count over the new document's status bar.
  if (docId !== (runtime.currentDoc?.id ?? null) || text !== runtime.docText()) return;
  if (n) runtime.setStatus(`⚠ ${tf("previewHealed", n)}`, "warn");
}

/**
 * Hand a file to the writer, and say so.
 *
 * # Found by exporting a PDF
 *
 * `exportPdf` sets the status to *rendering…*, compiles, downloads, and then
 * says something **only if something was wrong**: a warning diagnostic, or a
 * healed bracket. On the ordinary path — the document is fine, the file is in
 * the writer's downloads — nothing cleared it. The status bar read *rendering…*
 * indefinitely, until the next keystroke happened to trigger a compile. Measured
 * at eleven seconds after the file had already landed, and it would have been
 * ten minutes.
 *
 * Three more routes were worse: Markdown, Org and plain text produce a file and
 * say **nothing at all**, so they left whatever the last operation had put
 * there — which, right after a PDF export, was *rendering…* about a PDF.
 *
 * # Why it is here rather than at each call site
 *
 * Because there were seven call sites and two of them remembered. Announcing
 * belongs to the act of handing a file over, not to each route's memory of
 * doing so, and `exports.test.mjs` fails on a route that reaches for the bare
 * `download` — which is the only way a new export can go quiet again.
 *
 * A warning after this one wins, deliberately: both sentences are true, and *a
 * file went out but read this first* is the more useful of the two.
 */
async function handOver(
  name: string,
  blob: Blob,
  said = tf("exported", name),
  kind: "ok" | "warn" = "ok",
  detail = "",
) {
  let outcome: Awaited<ReturnType<typeof saveExportAs>>;
  try {
    outcome = await saveExportAs({
      name,
      bytes: new Uint8Array(await blob.arrayBuffer()),
      mime: blob.type || "application/octet-stream",
      ...fileKind(name),
    });
  } catch (e) {
    // A refused dialog is not a cancel (#398): say what the browser said
    // instead of leaving the last status line standing.
    const bad = troubleSaid(e, "save_file");
    runtime.setStatus(`${t("saveFailed")} — ${bad.said}`, "err", bad.detail);
    return;
  }
  // Cancelled: nothing was written and nothing is announced. The status is
  // cleared rather than left alone, because the line it would otherwise leave is
  // the route's own *rendering…* — which is how #127's sibling bug read for
  // eleven seconds, and would here read forever.
  if (outcome === "cancelled") {
    runtime.setStatus("", "");
    return;
  }
  runtime.setStatus(`✓ ${said}`, kind, detail);
}

/**
 * What an export is, for the dialog's filter and the download's label (#127).
 *
 * From the extension and not from the blob's mime type: `text/plain` is five of
 * these formats, so a dialog driven by the type would offer "Plain text" for a
 * `.typ` and a `.org`. The type still labels the download fallback, where the
 * extension is what the browser actually uses.
 */
function fileKind(name: string): { filter: string; extensions: string[] } {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  const labels: Record<string, string> = {
    pdf: "PDF",
    typ: "Typst source",
    zip: "ZIP archive",
    html: "HTML page",
    docx: "Word document",
    odt: "OpenDocument text",
    epub: "EPUB book",
    md: "Markdown",
    org: "Org",
    txt: "Plain text",
  };
  return { filter: labels[ext] ?? ext.toUpperCase(), extensions: [ext] };
}

/**
 * Two files, and one sentence naming both (#130).
 *
 * The compact Typst export is a **pair** — a document and the prelude it
 * `#import`s — so it cannot go through `handOver`, which is one file and one
 * name. It goes through one function for the same reason `handOver` is one
 * function: the announcement belongs to the act of handing files over, so a
 * route that reaches for the bare `download` goes quiet again, and
 * `exports.test.mjs` fails on one.
 *
 * The **first** file is the prelude, deliberately. If a browser or a webview
 * blocks the second download, the writer is left holding a prelude and no
 * document — a harmless orphan. The other order leaves a document importing a
 * file that was never saved, which is the failure this whole option exists to
 * not have.
 */
async function handOverPair(first: BlobFile, second: BlobFile, said: string) {
  const text = { type: "text/plain" };
  // Two files, so two dialogs — and the first one's cancel cancels the pair,
  // because the prelude without the document is the orphan this order exists to
  // avoid (#130). Asking twice is the honest price of a pair on desktop; a
  // browser without the picker downloads both and asks nothing.
  const encoder = new TextEncoder();
  let one: Awaited<ReturnType<typeof saveExportAs>>;
  let two: Awaited<ReturnType<typeof saveExportAs>>;
  try {
    one = await saveExportAs({
      name: first.name,
      bytes: encoder.encode(first.text),
      mime: text.type,
      ...fileKind(first.name),
    });
    if (one === "cancelled") {
      runtime.setStatus("", "");
      return;
    }
    two = await saveExportAs({
      name: second.name,
      bytes: encoder.encode(second.text),
      mime: text.type,
      ...fileKind(second.name),
    });
  } catch (e) {
    const bad = troubleSaid(e, "save_file");
    runtime.setStatus(`${t("saveFailed")} — ${bad.said}`, "err", bad.detail);
    return;
  }
  if (two === "cancelled") {
    runtime.setStatus("", "");
    return;
  }
  runtime.setStatus(`✓ ${said}`, "ok");
}

/** A file that goes out: a name, and the bytes as text. */
interface BlobFile {
  name: string;
  text: string;
}

/**
 * How big a file is, in the words a writer would use.
 *
 * Bytes and not characters: a Hebrew `.typ` is two bytes a letter in UTF-8, and
 * quoting a character count for a file size is wrong by half on the documents
 * this application is for.
 */
function sizeOf(text: string): string {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function exportPdf() {
  runtime.closeMenus();
  await flushSaves();
  // A range with a piece in it that names nothing is refused rather than
  // silently trimmed. The engine's parser drops what it cannot read, so `1,x,5`
  // exported pages 1 and 5 and said nothing at all — a file that is quietly not
  // the one that was asked for, which is the worst of the three possible
  // behaviours.
  if (range.bad.length) {
    runtime.setStatus(`✗ ${tf("pagesUnreadable", range.bad.join(", "))}`, "err");
    return;
  }
  runtime.setStatus(t("rendering"), "");
  const engine = docConfig().engine ?? "typst";
  if (engine !== "typst") {
    await exportByEngine();
    return;
  }
  const res = await compileForExport(exportConfig(rangeText ? { pdf_pages: rangeText } : {}));
  if (!res?.pdf_base64) {
    // A PDF/A export can be refused for a real, nameable reason — an
    // unembeddable font, a missing title — and "compile error" over the top of
    // that reason is the least useful thing this could say. The engine already
    // sends the reason down; the only work here is not throwing it away.
    const why = res?.diagnostics?.find((d) => d.severity === "error")?.message;
    runtime.setStatus(why ? `${t("compileError")} — ${why}` : t("compileError"), "err");
    return;
  }
  // Decode without the per-byte callback `Uint8Array.from(atob(…), c =>
  // c.charCodeAt(0))` pays — twenty million mapper invocations on the main
  // thread for a 20 MB sefer PDF. A plain loop over the binary string into a
  // preallocated array is the same work with none of the call overhead.
  //
  // Deliberately *not* `fetch("data:…")`: it decodes natively but counts as a
  // `connect-src`, and the assembled app ships a strict CSP that forbids it —
  // the export then throws "Failed to fetch" and the crash panel comes up.
  const bin = atob(res.pdf_base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  await handOver(runtime.fileStem() + ".pdf", new Blob([bytes], { type: "application/pdf" }));
  // Dropped tags on a page-range export, and anything else the export chose to
  // do rather than fail over — worth a line, since the file is already on disk.
  const note = res.diagnostics?.find((d) => d.severity === "warning")?.message;
  if (note) runtime.setStatus(`⚠ ${note}`, "warn");
  else await warnIfHealed();
}

/**
 * The PDF by the document's own engine (LaTeX, and ConTeXt once it is built).
 *
 * The report comes back whether or not the build did: it is the list of what
 * the engine refuses or prints differently, and on a stopped build it is the
 * reason. It is said on the status line and listed in full in its detail, so a
 * writer who chose `omit` still learns what was left out of the file.
 */
async function exportByEngine() {
  const res = await buildForExport("pdf", undefined, exportConfig());
  if (!res) return;
  const refused = res.report.filter((g) => g.kind === "refused");
  const approximate = res.report.filter((g) => g.kind === "approximate");
  const listed = res.report
    .map((g) => `${g.line}: ${g.kind === "refused" ? "✗" : "≈"} ${g.feature}${g.detail ? ` — ${g.detail}` : ""}: ${g.why}`)
    .join("\n");
  if (!res.ok || !res.pdf_base64) {
    if (res.cancelled) return;
    const why = res.install
      ? tf("engineMissing", res.engine)
      : (res.errors?.[0] ?? t("compileError"));
    const errors = [...(res.errors ?? []), ...(res.missing?.length ? [tf("engineLacks", res.missing.join(", "))] : [])];
    runtime.setStatus(`✗ ${why}`, "err", [errors.join("\n"), listed].filter(Boolean).join("\n\n") || undefined);
    return;
  }
  const bin = atob(res.pdf_base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  await handOver(runtime.fileStem() + ".pdf", new Blob([bytes], { type: "application/pdf" }));
  if (refused.length || approximate.length) {
    runtime.setStatus(`⚠ ${tf("engineReport", res.engine, String(refused.length), String(approximate.length))}`, "warn", listed);
  }
}

/**
 * The document as LaTeX: `document.tex`, the `ksav.sty` it loads, and the
 * images and fonts it names, in one `.zip` (BACKENDS.md step 4).
 *
 * Whatever the document's own engine is — a writer printing with Typst can
 * still hand a publisher LaTeX. One archive and not a dialog per file, because
 * the files are only useful together, and the compact Typst pair (#130) already
 * showed what two dialogs cost. Needs no TeX: the engine writes the source on
 * every target, the browser included.
 *
 * What LaTeX cannot print is in the report, and the status line counts it, so
 * a `.tex` that left a construct out says so before anyone opens it.
 */
export async function exportLatex() {
  runtime.closeMenus();
  await flushSaves();
  runtime.setStatus(t("rendering"), "");
  const res = await buildForExport("source", "latex");
  if (!res) return;
  if (!res.ok || !res.files) {
    runtime.setStatus(`✗ ${res.errors?.[0] ?? t("compileError")}`, "err");
    return;
  }
  const encoder = new TextEncoder();
  const entries = res.files.map((f) => ({
    name: f.name,
    bytes: f.text !== undefined ? encoder.encode(f.text) : base64Bytes(f.base64 ?? ""),
  }));
  const name = runtime.fileStem() + "-latex.zip";
  const refused = res.report.filter((g) => g.kind === "refused").length;
  const approximate = res.report.filter((g) => g.kind === "approximate").length;
  const gaps = refused + approximate;
  await handOver(
    name,
    new Blob([zip(entries)], { type: "application/zip" }),
    gaps
      ? tf("latexSourceGaps", name, String(entries.length), String(refused), String(approximate))
      : tf("latexSource", name, String(entries.length)),
    gaps ? "warn" : "ok",
  );
}

function base64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// `exportPdfPages` used to live here: a second export route whose only
// difference from the first was a `window.prompt` in front of it. It is the
// pages box at the top of the Export menu now — one control, read by every route
// that has pages, rather than a range that existed only if you chose the item
// with the ellipsis. It had no key and no palette entry, so the box is strictly
// more reachable than the item it replaces.

/**
 * The document as one self-contained `.typ`.
 *
 * No compile. The .typ *is* what a compile is handed, so asking for the render
 * to read one field off the response was paying for the layout of the whole
 * sefer — plus a base64 PDF — to obtain a string the engine builds in
 * microseconds before Typst is invoked at all.
 *
 * Self-contained means **the whole prelude is inside it**, and that is what the
 * status line says, with the size (#130). It used to say `Wrote sefer.typ.` and
 * nothing else, so a writer who exported a five-word note got a 550 KB file and
 * no way to know why — the UAT report's *"exported .typ is outrageously large"*.
 * The number is the honest half: it is not a bug, it is the price of a file that
 * compiles anywhere, and [`exportTypstCompact`] is the other answer.
 */
export async function exportTypst() {
  runtime.closeMenus();
  await flushSaves();
  const res = await sourceForExport();
  if (!res) return;
  // A chapter that could not be resolved is a hole in the file. It is the one
  // thing that can go wrong here, so it is said before the file lands rather
  // than discovered by whoever opens it.
  const why = res.diagnostics?.find((d) => d.severity === "error")?.message;
  if (why) {
    runtime.setStatus(`${t("compileError")} — ${why}`, "err");
    return;
  }
  const name = runtime.fileStem() + ".typ";
  await handOver(
    name,
    new Blob([res.typst_source], { type: "text/plain" }),
    tf("typstSelfContained", name, sizeOf(res.typst_source)),
  );
  await warnIfHealed();
}

/**
 * The same document as two small files: a `.typ` that `#import`s its prelude,
 * and the prelude (#130).
 *
 * This is the arrangement a compile used before the prelude became the `@ksav/he`
 * package (#306), and the export keeps it deliberately: the writer's own Typst
 * has no Ksav packages installed, so a `@ksav/he:…` import in an exported file
 * would not resolve. The sibling file beside it does. It is the same assembly the
 * engine compiles — one import line, one `#show` rule, the writer's body — with
 * the file's name in place of the package's.
 *
 * Both files go out, and the pair is either whole or nothing: the engine sends
 * the prelude in the same response as the document, so a document that names a
 * prelude the response did not carry is refused rather than written. A `.typ`
 * importing a file the writer does not have is exactly the "compact export that
 * silently depends on something missing" the issue warns against.
 */
export async function exportTypstCompact() {
  runtime.closeMenus();
  await flushSaves();
  const res = await sourceForExport(true);
  if (!res) return;
  const why = res.diagnostics?.find((d) => d.severity === "error")?.message;
  if (why) {
    runtime.setStatus(`${t("compileError")} — ${why}`, "err");
    return;
  }
  const prelude = res.prelude ?? "";
  const preludeName = res.prelude_name ?? "";
  if (!prelude || !preludeName) {
    // The engine promised a compact arrangement and sent half of it. Saying so
    // is better than writing a document whose import points at nothing.
    runtime.setStatus(t("typstCompactNoPrelude"), "err");
    return;
  }
  const name = runtime.fileStem() + ".typ";
  await handOverPair(
    { name: preludeName, text: prelude },
    { name, text: res.typst_source },
    tf("typstCompactPair", name, preludeName, sizeOf(res.typst_source)),
  );
  await warnIfHealed();
}

/**
 * The rendered pages wrapped in HTML — a *picture* of the document.
 *
 * This is what printing wants (it must look exactly like the PDF), and it is the
 * fallback for the web export when Typst's HTML backend cannot handle a
 * document. It is not reflowable and is not what "Export HTML" should mean.
 */
function pageImageHtml(banner = "", pages: readonly string[] = currentPages()): string {
  // `currentPages()`, not `runtime.lastResult`. They are two records of the
  // pages on screen and they disagree exactly when it matters: a failed compile
  // returns `pages_svg: []`, `compile.ts` stores it unconditionally and skips
  // the redraw — so the preview keeps showing the last good page and this
  // produced **a blank sheet**, silently, on the one route that is paper.
  //
  // The range applies here, and this is the honest place for it: these *are*
  // pages, one SVG each, so "pages 4 to 9" is a filter and nothing more. It
  // covers print — which is where the question is actually asked — and the HTML
  // fallback, which is the same pictures under a different extension.
  // Flat glyphs arrive already flattened from the engine: a page as Typst
  // writes it is 2,254 `<use>` elements and half a second of layout, and this
  // path lays out *every* page at once with a `print()` waiting on it.
  const shown = pagerange
    .select(range, pages)
    .map((s) => `<div class="page">${s}</div>`)
    .join("\n");
  return `<!doctype html><html dir="${docConfig().dir}"><head><meta charset="utf-8">
<title>${escapeAttr(runtime.currentDoc?.title ?? "Ksav")}</title><style>body{background:#e5e7eb;margin:0;padding:24px}
.page{background:#fff;max-width:820px;margin:0 auto 24px;box-shadow:0 2px 12px rgba(0,0,0,.15)}
.page svg{width:100%;height:auto;display:block}
.healed{background:#fef3c7;border:1px solid #d97706;color:#78350f;max-width:820px;
  margin:0 auto 24px;padding:10px 14px;border-radius:6px;font:14px system-ui,sans-serif}
@media print{.healed{display:none}}</style></head><body>${banner}${shown}</body></html>`;
}

/** How many closers the preview is holding that the writer never typed. */
function healedCount(): number {
  // Synchronous because the print window has to open inside the click (#175's
  // neighbour): the answer is the engine's, read off the shelf when it has
  // landed, and the ask this misses is the one `warnIfHealed` goes on to make.
  return bracketAnalysis(runtime.docText())?.problems?.length ?? 0;
}

/**
 * Real web content: Typst's own HTML backend, so headings are headings and the
 * text reflows, is selectable and reads on a phone.
 *
 * Unlike the Word handoff, this one may fall back to page images: an HTML file
 * that merely *shows* the document is still useful, where one Word cannot edit
 * is not.
 */
export async function exportHtml() {
  runtime.closeMenus();
  const override = exportConfig();
  const { html, why } = await reflowableHtml(override);
  let fallback = "";
  if (!html) {
    // Cleaning is applied to pages too. The preview's pages are of the pointed
    // source, so an export that asked for clean text has to lay the document
    // out again with the same choices rather than print the old pictures.
    fallback = pageImageHtml();
    if (override) {
      const res = await compileForExport(override);
      if (res?.pages_svg?.length) fallback = pageImageHtml("", res.pages_svg);
    }
  }
  await handOver(
    runtime.fileStem() + ".html",
    new Blob([html ?? fallback], { type: "text/html;charset=utf-8" }),
  );
  // This is the one route the fallback sentence is true of, so this is where it
  // is said. A file *was* produced; it is pictures rather than text, and that is
  // worth a line because it is not what "Export HTML" implies.
  if (!html) runtime.setStatus(t("htmlFellBack") + (why ? ` — ${why}` : ""), "warn");
  else await warnIfHealed();
}

// ---------------------------------------------------------------- office formats
//
// Word, ODT and EPUB are written by the engine from the document model — the
// same tree the Typst, LaTeX and ConTeXt backends read (#482). The service
// answers a package in base64 and the list of constructs the format has no
// equivalent for; the text of each of those is kept and named here, so a stated
// downgrade stays stated rather than being discovered by whoever opens the file.
//
// This replaces the old Word route, which wrapped Typst's reflowable HTML in a
// Word envelope under a `.doc` name. That lost everything the HTML flattens and
// showed the writer a web page; the label, the extension and the MIME type now
// agree on a real `.docx`.

// This used to be a `PAPER_CSS` table here — four papers, and A4 for the rest.
// It was the **fourth** copy of the paper-size table (#106): `lib.rs::paper_cm_of`,
// the prelude's `_pg_paper_width`, and this one, in three languages, disagreeing.
// A sefer set on B5 exported to Word with `@page { size: 21cm 29.7cm }` and
// printed on A4 — the Word envelope naming a sheet the engine would never lay
// out, and nothing anywhere saying so. `PAPERS` is generated from the engine's
// one table now, so the envelope cannot name a different sheet from the page.
function paperCss(name: string): string {
  return PAPERS.find((p) => p.name === paperName(name))?.css ?? PAPERS[0].css;
}

/**
 * Wrap reflowable HTML in the envelope Word looks for.
 *
 * This is the **clipboard** route's envelope now, and only that: Word pastes
 * HTML as a real editable document, and the writer is told the paste is HTML.
 * The file route writes a real `.docx` from the model and does not use this.
 */
/**
 * A CSS double-quoted string, escaped for the value inside it.
 *
 * A font family is a document setting the writer can type freely; a quote,
 * newline or `<` in it must not end the declaration, the style element, or the
 * whole envelope.
 */
function cssString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (code < 0x20 || code === 0x7f || ch === "<" || ch === ">") out += `\\${code.toString(16)} `;
    else out += ch;
  }
  return out + '"';
}

function wordEnvelope(inner: string, styles: string): string {
  // The document's own page setup (B26): an export is of a sefer, and which
  // paper and direction that sefer is on is a fact about it.
  const page = docConfig();
  const size = paperCss(page.paper);
  const dir = page.dir;
  // `dir` and `lang` on the **root element**, which is where the engine's own
  // HTML export puts them (and where the page-image fallback has always put
  // theirs). Word reads `<body dir>` and the `direction` rule below; a reader,
  // a search engine and a browser that sees the bare file read the root. Three
  // HTML producers, one place for the answer (#132).
  return `<html dir="${dir}" lang="${dir === "rtl" ? "he" : "en"}" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><title>${escapeAttr(runtime.currentDoc?.title ?? "Ksav")}</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom>
<w:DoNotOptimizeForBrowser/></w:WordDocument></xml><![endif]-->
<style>
@page WordSection1 { size: ${size}; margin: ${page.margin_cm}cm; }
div.WordSection1 { page: WordSection1; }
body { font-family: ${cssString(page.font)}, serif; font-size: ${page.size_pt}pt;
       direction: ${dir}; text-align: ${dir === "rtl" ? "right" : "left"};
       line-height: ${1 + page.line_spacing_em}; }
table { border-collapse: collapse; }
td, th { border: 1px solid #000; padding: 4pt; }
${styles}
</style></head>
<body dir="${dir}" lang="${dir === "rtl" ? "he" : "en"}"><div class="WordSection1">
${inner}
</div></body></html>`;
}

/** Pull the body content and any styles out of Typst's full HTML document. */
function splitHtml(html: string): { inner: string; styles: string } {
  const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html);
  const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)]
    .map((m) => m[1])
    .join("\n");
  return { inner: body ? body[1] : html, styles };
}

/**
 * Say that the clipboard paste produced nothing, and why.
 *
 * It used to `return` here in silence, on top of a status line `reflowableHtml`
 * had already set to "exporting page images instead" — so the writer was told
 * something had happened when in fact nothing was on the clipboard.
 */
function wordUnavailable(why: string) {
  runtime.setStatus(`✗ ${t("copyNeedsHtml")}${why ? ` — ${why}` : ""}`, "err", why);
}

/** The engine refuser's reason, when it sent one. */
function reasonOf(res: { error?: string } | null | undefined): string {
  return res && typeof res.error === "string" ? res.error : "";
}

/** One warning per line, with the source line when the node carried a span. */
function warningLines(warnings: readonly { feature: string; detail: string; line?: number }[]): string {
  return warnings
    .map((w) => `${w.line ? `${w.line}: ` : ""}${w.feature} — ${w.detail}`)
    .join("\n");
}

/** The document request the export services read, with its assets and parts. */
async function officeAssets(body: string) {
  return {
    ...docs.requestAssets(runtime.currentDoc?.assets ?? []),
    parts: await includedParts(body),
  };
}

/**
 * Hand over a package the engine wrote, naming what it wrote and what the
 * format has no equivalent for.
 */
async function handOverPackage(
  name: string,
  mime: string,
  base64: string,
  warnings: readonly { feature: string; detail: string; line?: number }[],
  wroteKey: string,
) {
  const said = warnings.length
    ? tf("exportWarnings", name, String(warnings.length))
    : tf(wroteKey, name);
  await handOver(
    name,
    new Blob([base64Bytes(base64)], { type: mime || "application/octet-stream" }),
    said,
    warnings.length ? "warn" : "ok",
    warningLines(warnings),
  );
}

/**
 * The document as a real Word package (`.docx`), written from the model.
 *
 * The service's `warnings` are the constructs Word has no equivalent for; their
 * text is kept in the file and each one is named in the status line (its detail
 * on hover), replacing the old document scan that guessed from note channels.
 */
export async function exportWord() {
  runtime.closeMenus();
  await flushSaves();
  const backend = runtime.backend;
  if (!backend) return runtime.setStatus(`✗ ${t("exportFailed")}`, "err");
  const name = runtime.fileStem() + ".docx";
  try {
    const body = exportBody().body;
    const res: DocxAnswer = await backend.docx(
      body,
      { ...docConfig(), ...exportConfig() },
      await officeAssets(body),
    );
    if (!res?.ok || !res.docx_base64) {
      const why = reasonOf(res);
      return runtime.setStatus(`✗ ${t("exportFailed")}${why ? ` — ${why}` : ""}`, "err", why);
    }
    await handOverPackage(
      name,
      res.mime || "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      res.docx_base64,
      res.warnings ?? [],
      "wordWrote",
    );
  } catch (e) {
    const bad = troubleSaid(e, "compile");
    runtime.setStatus(`✗ ${t("exportFailed")} — ${bad.said}`, "err", bad.detail);
  }
}

/** The document as an OpenDocument text (`.odt`), written from the model. */
export async function exportOdt() {
  runtime.closeMenus();
  await flushSaves();
  const backend = runtime.backend;
  if (!backend) return runtime.setStatus(`✗ ${t("exportFailed")}`, "err");
  const name = runtime.fileStem() + ".odt";
  try {
    const body = exportBody().body;
    const res: OdtAnswer = await backend.odt(
      body,
      { ...docConfig(), ...exportConfig() },
      await officeAssets(body),
    );
    if (!res?.ok || !res.odt_base64) {
      const why = reasonOf(res);
      return runtime.setStatus(`✗ ${t("exportFailed")}${why ? ` — ${why}` : ""}`, "err", why);
    }
    await handOverPackage(
      name,
      res.mime || "application/vnd.oasis.opendocument.text",
      res.odt_base64,
      res.warnings ?? [],
      "odtWrote",
    );
  } catch (e) {
    const bad = troubleSaid(e, "compile");
    runtime.setStatus(`✗ ${t("exportFailed")} — ${bad.said}`, "err", bad.detail);
  }
}

/** The document as an EPUB book (`.epub`), written from the model. */
export async function exportEpub() {
  runtime.closeMenus();
  await flushSaves();
  const backend = runtime.backend;
  if (!backend) return runtime.setStatus(`✗ ${t("exportFailed")}`, "err");
  const name = runtime.fileStem() + ".epub";
  try {
    const body = exportBody().body;
    const res: EpubAnswer = await backend.epub(
      body,
      { ...docConfig(), ...exportConfig() },
      await officeAssets(body),
    );
    if (!res?.ok || !res.epub_base64) {
      const why = reasonOf(res);
      return runtime.setStatus(`✗ ${t("exportFailed")}${why ? ` — ${why}` : ""}`, "err", why);
    }
    await handOverPackage(
      name,
      res.mime || "application/epub+zip",
      res.epub_base64,
      res.warnings ?? [],
      "epubWrote",
    );
  } catch (e) {
    const bad = troubleSaid(e, "compile");
    runtime.setStatus(`✗ ${t("exportFailed")} — ${bad.said}`, "err", bad.detail);
  }
}

/**
 * The same content onto the clipboard, as **HTML** for pasting into an
 * already-open Word document. It says it is an HTML paste; the file route is
 * the real `.docx`.
 */
export async function copyForWord() {
  runtime.closeMenus();
  const { html, why } = await reflowableHtml(exportConfig());
  if (!html) return wordUnavailable(why);
  const { inner, styles } = splitHtml(html);
  const full = wordEnvelope(inner, styles);
  const plain = await inDialect(runtime.docText(), "plaintext");
  if (plain === null) return;
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob([full], { type: "text/html" }),
        "text/plain": new Blob([plain], { type: "text/plain" }),
      }),
    ]);
    runtime.setStatus(t("copiedForWord"), "ok");
  } catch {
    runtime.setStatus(t("copyFailed"), "warn");
  }
}

// ---------------------------------------------------------------- plain formats

/**
 * The document in another dialect, converted by the engine (#442).
 *
 * The three text exports used to walk the document in the view — `markdown.ts`
 * and `org.ts`, over `interchange.ts` — which was a second implementation of a
 * question the engine already answers (`format`). The service is the only
 * implementation now, and this is the client's one door to it.
 *
 * `null` means nothing is exported and the status line already says why.
 */
async function inDialect(text: string, to: "markdown" | "org" | "plaintext"): Promise<string | null> {
  const backend = runtime.backend;
  if (!backend) {
    runtime.setStatus(t("networkError"), "err");
    return null;
  }
  try {
    const answer = await backend.format(text, "ksav", to, { parts: await includedParts(text) });
    if (answer.ok === false || typeof answer.text !== "string") {
      const why = answer.error ?? t("networkError");
      runtime.setStatus(why, "err", answer.error ?? "");
      return null;
    }
    return answer.text;
  } catch (e) {
    const bad = troubleSaid(e, "general");
    runtime.setStatus(`${t("networkError")} — ${bad.said}`, "err", bad.detail);
    return null;
  }
}

export async function exportMarkdown() {
  runtime.closeMenus();
  const text = await inDialect(runtime.docText(), "markdown");
  if (text === null) return;
  await handOver(
    runtime.fileStem() + ".md",
    new Blob([text], { type: "text/markdown;charset=utf-8" }),
  );
}

/**
 * Org, which is Markdown's twin here and differs where it counts.
 *
 * `text/org` is not a registered media type and `text/plain` is what every tool
 * that opens one actually wants; the extension is what Emacs reads.
 */
export async function exportOrg() {
  runtime.closeMenus();
  const text = await inDialect(runtime.docText(), "org");
  if (text === null) return;
  await handOver(
    runtime.fileStem() + ".org",
    new Blob([text], { type: "text/plain;charset=utf-8" }),
  );
}

export async function exportText() {
  runtime.closeMenus();
  const text = await inDialect(runtime.docText(), "plaintext");
  if (text === null) return;
  await handOver(
    runtime.fileStem() + ".txt",
    new Blob([text], { type: "text/plain;charset=utf-8" }),
  );
}

export function doPrint(): void | Promise<void> {
  runtime.closeMenus();
  // Same refusal as the PDF, and for a stronger reason: paper is the one route
  // that cannot be undone by deleting a file.
  if (range.bad.length) {
    runtime.setStatus(`✗ ${tf("pagesUnreadable", range.bad.join(", "))}`, "err");
    return;
  }
  // Asking for pages the document does not have is not an error — Typst drops
  // them and so does `select` — but it produces an empty print window, and a
  // printer that emits nothing looks exactly like a printer that is broken.
  if (pagerange.beyond(range, currentPages().length)) {
    runtime.setStatus(`⚠ ${tf("pagesBeyond", currentPages().length)}`, "warn");
  }
  const w = window.open("", "_blank");
  if (!w) return;
  const override = exportConfig();
  // Printing wants the page images: what comes out of the printer must look
  // exactly like the PDF, which reflowable HTML would not.
  //
  // Those images come from `lastResult`, which is the *preview* compile — and
  // the preview is compiled from the speculatively healed copy. So on a document
  // with an unbalanced bracket this is the one route that puts closers the
  // writer never typed onto paper, and it was the one route that said nothing:
  // Export PDF refuses with a compile error and every other route calls
  // `warnIfHealed`. Two answers about one document, and the silent one was the
  // irreversible one.
  //
  // The warning goes in the print window as well as the status bar, because the
  // status bar is behind whatever the browser just opened over it — and the
  // banner carries `@media print { display: none }`, so it is on the screen the
  // writer is looking at and never on the paper.
  const healed = healedCount();
  const banner = healed
    ? `<div class="healed">⚠ ${escapeAttr(tf("previewHealed", healed))}</div>`
    : "";
  // With no cleaning asked for, the preview's pages are the printed pages and
  // nothing needs laying out again. That path stays synchronous, which is what
  // opening the window before the user gesture ends requires.
  if (!override) {
    w.document.write(pageImageHtml(banner));
    w.document.close();
    w.focus();
    // Keep the click handler's immediate UI truthful even when the service is
    // asynchronous; the shared scan below can refine the same answer later.
    if (healed) runtime.setStatus(`⚠ ${tf("previewHealed", healed)}`, "warn");
    // Reported, not swallowed: a backend that is down makes this throw, and an
    // unhandled rejection in an export handler is a print that never happens with
    // nothing said about why.
    voidAction("general", warnIfHealed);
    setTimeout(() => w.print(), 300);
    return;
  }
  // Cleaned pages are not the preview's pages, so they are laid out once, on a
  // copy of the document with the choices applied — the same request Export PDF
  // makes. The window was opened before the await, so the popup blocker has
  // already been answered by the click.
  runtime.setStatus(t("rendering"), "");
  return (async () => {
    const res = await compileForExport(override);
    if (!res?.pages_svg?.length) {
      const why = res?.diagnostics?.find((d) => d.severity === "error")?.message;
      runtime.setStatus(why ? `${t("compileError")} — ${why}` : t("compileError"), "err");
      w.document.write(`<p dir="auto">${escapeAttr(why ?? t("compileError"))}</p>`);
      w.document.close();
      return;
    }
    w.document.write(pageImageHtml(banner, res.pages_svg));
    w.document.close();
    w.focus();
    if (healed) runtime.setStatus(`⚠ ${tf("previewHealed", healed)}`, "warn");
    else runtime.setStatus("", "");
    setTimeout(() => w.print(), 300);
  })();
}
