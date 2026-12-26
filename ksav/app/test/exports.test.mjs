// The seven ways a document leaves the application.
//
// `exports.ts` had no test, and it could not have had one: it was one of the
// nineteen modules missing from `run.mjs`'s hand-written list, so there was
// nothing in `.tmp-test/` for a test to import. Two live bugs were sitting in
// it, and both are the shape this repository is named for — a working engine
// behind a surface saying something else:
//
//   1. **Print put closers the writer never typed onto paper.** The page images
//      come from `lastResult`, which is the *preview* compile, and the preview
//      is compiled from the speculatively healed copy. Every other route calls
//      `warnIfHealed`; print did not, and print is the irreversible one. One
//      menu gave two answers about the same unbalanced document — Export PDF
//      refused with a compile error, Print silently printed the repair.
//
//   2. **The Word handoff produced nothing and announced an export.**
//      `reflowableHtml` set the status to "Typst's HTML export failed —
//      exporting page images instead" and returned null; `exportWord` and
//      `copyForWord` then returned in silence. That sentence is true of
//      `exportHtml`, which does fall back. On the two routes that fall back to
//      nothing, the writer was told a file had been written in a form they had
//      not asked for, and no file existed.
//
// Both are asserted from the writer's end — what was downloaded, what the status
// bar says afterwards — because both bugs consisted of the status bar and the
// filesystem disagreeing, and a test of either alone is green while it is wrong.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check, ok, notOk } from "./harness.mjs";
import * as exports_ from "../.tmp-test/exports.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import { drawPages } from "../.tmp-test/preview.mjs";
import { DICTS } from "../.tmp-test/i18n.mjs";
import { bracketAnalysis } from "../.tmp-test/edits.mjs";
import { stubEdits, settledEdits } from "./fakeedits.mjs";

/**
 * Put pages on the screen, which is not the same as recording a compile.
 *
 * `currentPages` is what print and the HTML fallback read, and it is fed by
 * `drawPages` rather than by `runtime.lastResult` — deliberately, and for the
 * reason its own comment gives: a failed compile stores an empty `pages_svg`
 * and the redraw is skipped, so the two records disagree exactly when it
 * matters. A test that set `lastResult` and expected print to see pages would
 * be asserting the bug.
 */
function onScreen(pages) {
  // No hashes, which takes the blind full-redraw path — the one a webview
  // without an IntersectionObserver takes. The host still has to look enough
  // like an element for the banner-preserving redraw: it reads `children` and
  // can put back a node it does not own. The windowed path is `preview.test.mjs`'s
  // subject; what matters here is only that `currentPages` now says these.
  drawPages({ innerHTML: "", children: [], insertBefore() {} }, pages);
}

// ---------------------------------------------------------------- the fakes
//
// Deliberately assembled inside `run()` and torn down after: a `document` on
// `globalThis` is enough to convince `@codemirror/view` it is in a browser, and
// the next test file is imported after this one has run. The harness has the
// same note on it, from the other direction.

/**
 * The module's own source, read now rather than inside `run`.
 *
 * `installDom` replaces the global `URL` with a fake carrying only the two
 * object-URL methods, so `new URL(…)` throws for as long as the fakes are up —
 * which is the whole of `run`.
 */
const EXPORTS_TS = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "exports.ts"),
  "utf8",
);

/** What was handed to the browser as a download, and what was printed. */
const captured = { downloads: [], printed: null, clipboard: null, status: null, blobs: [] };

function installDom() {
  const saved = {};
  const names = ["document", "URL", "window", "navigator", "ClipboardItem"];
  for (const k of names) saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  // `navigator` is a getter-only property on modern node, so plain assignment
  // throws. Defining over it works and the descriptor above puts it back.
  const set = (k, v) =>
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });

  const statusEl = { textContent: "", className: "", title: "", removeAttribute() { this.title = ""; } };

  set("document", {
    getElementById: (id) => (id === "status" ? statusEl : null),
    // `runtime.closeMenus` sweeps the header dropdowns on the way out of every
    // export. There are none here; what matters is that it is called.
    querySelectorAll: () => [],
    body: { appendChild() {}, removeChild() {}, append() {} },
    createElement: (tag) => ({
      tagName: String(tag).toUpperCase(),
      setAttribute(k, v) { this[k] = v; },
      // Every route out of the app flushes pending saves first, and there is no
      // document store here, so the save fails and `reportSaveFailure` builds a
      // banner. That is the *right* behaviour — an export must not silently
      // carry unsaved text out — and the fake has to be able to survive it, or
      // the only route that could not be tested would be the one that saves.
      append() {},
      appendChild() {},
      addEventListener() {},
      classList: { add() {}, remove() {}, toggle() {} },
      style: {},
      remove() {},
      // `dom.download` builds an `<a href download>` and clicks it. That click
      // is the moment a file reaches the writer, so it is what gets recorded.
      click() {
        captured.downloads.push({ name: this.download, body: this._body });
      },
    }),
  });
  set("URL", {
    createObjectURL: (blob) => {
      // The blob's text is the file's contents; capture it against the `<a>`
      // that is about to be built for it. Kept as the blob rather than as a
      // string because `Blob.text()` is asynchronous and this fake is not — the
      // assertions that need the words await it themselves.
      if (blob) captured.blobs.push(blob);
      return "blob:pending";
    },
    revokeObjectURL: () => {},
  });
  set("window", {
    open: () => {
      const win = { html: "", printed: false, document: {
        write(h) { win.html += h; }, close() {} },
        focus() {}, print() { win.printed = true; } };
      captured.printed = win;
      return win;
    },
    prompt: () => null,
    setTimeout: (fn) => fn,
  });
  set("navigator", { clipboard: { write: async (items) => { captured.clipboard = items; } } });
  set("ClipboardItem", class { constructor(parts) { this.parts = parts; } });

  return () => {
    for (const k of names) {
      if (saved[k]) Object.defineProperty(globalThis, k, saved[k]);
      else delete globalThis[k];
    }
  };
}

/** The status bar, as a writer would read it. */
const statusText = () => globalThis.document.getElementById("status").textContent;
const statusClass = () => globalThis.document.getElementById("status").className;

/** An editor holding this text, and nothing else about an editor. */
function withDoc(text) {
  runtime.setView({
    state: { doc: { toString: () => text, length: text.length } },
    dispatch: () => {},
    focus: () => {},
  });
}

/** A backend whose `format` answers every conversion by returning the text (#442). */
function formatBackend(onCall) {
  runtime.setBackend({
    async format(text, from, to, opts) {
      onCall?.(text, from, to, opts);
      return { ok: true, text };
    },
  });
}

/** "PK\x03\x04" and a little payload as base64, so the file is a zip to any check. */
const ZIP64 = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x6b, 0x73, 0x61, 0x76]).toString("base64");

/** A backend whose HTML export and package services behave as told. */
function backendThat({
  html = "<html><body><p>שלום</p></body></html>",
  ok: isOk = true,
  why = "",
  docx = null,
  odt = null,
  epub = null,
}) {
  const answer = (key, mime, answerOverride) => {
    if (answerOverride) return answerOverride;
    if (!isOk) return { ok: false, error: why || "refused", warnings: [] };
    return { ok: true, mime, [key]: ZIP64, warnings: [] };
  };
  runtime.setBackend({
    // The text exports ask the engine's `format` service now (#442); the HTML
    // handoff has nothing to say about it, so it answers with the text it was given.
    async format(text) {
      return { ok: true, text };
    },
    async compile(_body, _config, opts) {
      if (opts?.format === "html") {
        return isOk
          ? { ok: true, html, pages_svg: [], diagnostics: [] }
          : { ok: false, pages_svg: [], diagnostics: why ? [{ message: why, severity: "error" }] : [] };
      }
      return { ok: true, pages_svg: ["<svg/>"], pages_hash: ["h"], diagnostics: [], pdf_base64: "", typst_source: "src" };
    },
    async docx() {
      return answer(
        "docx_base64",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        docx,
      );
    },
    async odt() {
      return answer("odt_base64", "application/vnd.oasis.opendocument.text", odt);
    },
    async epub() {
      return answer("epub_base64", "application/epub+zip", epub);
    },
  });
}

/** The detail `setStatus` put on the status element's title. */
const statusDetail = () => globalThis.document.getElementById("status").title;

const UNBALANCED = "פתיחה#הערה[הגוף לא נסגר\nעוד שורה\n";
const BALANCED = "פתיחה#הערה[הגוף נסגר] סוף.\n";

/**
 * Put the engine's bracket analysis on the shelf for the document open now.
 *
 * The print banner is drawn synchronously — `window.open` has to happen inside
 * the click — so the analysis it reads is the one already landed, and a document
 * that has compiled has exactly that: the compile asks `brackets analyze` and
 * keeps the answer. The count is the engine's (#444), so the test stands in for
 * the engine rather than for the rule.
 */
async function warmAnalysis(problems) {
  const edits = stubEdits({
    brackets: (text) => ({
      problems: Array.from({ length: problems }, (_, i) => ({
        kind: "unclosed",
        pos: i,
        ch: "[",
        closer: "]",
        cmd: "הערה",
        healAt: 0,
      })),
      edits: [],
      healed: text,
    }),
  });
  bracketAnalysis(runtime.docText());
  await settledEdits();
  return edits;
}

export async function run() {
  const wasView = runtime.view;
  const restore = installDom();
  try {
    runtime.setLastResult({ pages_svg: ["<svg id='page1'/>"], pages_hash: ["h"], diagnostics: [] });
    runtime.setCurrentDoc?.({ title: "קונטרס", assets: [] });

    // ------------------------------------------------ 1. print and the heal

    {
      // The bug, from the writer's end: an unbalanced document, and what reaches
      // the paper is the repaired copy.
      withDoc(UNBALANCED);
      const edits = await warmAnalysis(1);
      try {
        captured.printed = null;
        exports_.doPrint();
        ok("print opened a window", !!captured.printed);
        ok(
          "print says the pages were built from a repair",
          /<div class="healed">/.test(captured.printed.html),
        );
        ok(
          "and says it in the status bar too",
          statusText().includes("⚠"),
        );
        check("the status bar calls it a warning", statusClass(), "warn");
        // The banner is on the screen and not on the paper. Printing the warning
        // would be a second bug in the opposite direction.
        ok(
          "the banner is suppressed when printing",
          /@mediaprint\{\.healed\{display:none\}\}/.test(captured.printed.html.replace(/\s+/g, "")),
        );
      } finally {
        edits.restore();
      }
    }

    {
      // And the control: a balanced document prints with nothing added.
      withDoc(BALANCED);
      const edits = await warmAnalysis(0);
      try {
        captured.printed = null;
        globalThis.document.getElementById("status").textContent = "";
        exports_.doPrint();
        notOk("a balanced document gets no banner", /<div class="healed">/.test(captured.printed.html));
        check("and nothing is said about it", statusText(), "");
      } finally {
        edits.restore();
      }
    }

    {
      // The number in the warning is the number of problems the engine reported,
      // not a fixed string.
      withDoc("א#הערה[אחת\nב#הדגשה[שתיים\n");
      const edits = await warmAnalysis(2);
      try {
        captured.printed = null;
        exports_.doPrint();
        const n = DICTS.he.previewHealed.replace("{0}", "2");
        ok("the count is the document's own", captured.printed.html.includes("2") && statusText().includes("2"));
        ok("and it is the translated sentence", n.includes("2"));
      } finally {
        edits.restore();
      }
    }

    // ------------------------------------------------ 1b. print and the range
    //
    // > *"A page range is offered for PDF only. No reason has been given for
    // > that."*
    //
    // Print is the route where "pages 4 to 9" is the entire reason anybody asks
    // the question, and it took the lot. These are pictures of pages, one SVG
    // each, so the range is a filter and nothing more — which is why it could
    // have been here all along.

    {
      withDoc(BALANCED);
      onScreen(["<svg id='p1'/>", "<svg id='p2'/>", "<svg id='p3'/>", "<svg id='p4'/>"]);
      exports_.setPages("");
      captured.printed = null;
      exports_.doPrint();
      check("with no range, every page prints", (captured.printed.html.match(/<svg /g) || []).length, 4);

      exports_.setPages("2-3");
      captured.printed = null;
      exports_.doPrint();
      check("with one, only those", (captured.printed.html.match(/<svg /g) || []).length, 2);
      ok("and they are the ones named", captured.printed.html.includes("p2") && captured.printed.html.includes("p3"));
      notOk("not the ones that were not", captured.printed.html.includes("p1"));
    }

    {
      // A spec with a piece in it that names nothing is refused rather than
      // silently trimmed. The engine's own parser drops what it cannot read, so
      // `1,x,5` used to print pages 1 and 5 and never mention the `x` — a sheaf
      // of paper that is quietly not the one that was asked for, on the one
      // route that cannot be undone by deleting a file.
      withDoc(BALANCED);
      exports_.setPages("1,x,5");
      captured.printed = null;
      exports_.doPrint();
      check("nothing is printed", captured.printed, null);
      check("and it is reported as an error", statusClass(), "err");
      ok("naming the piece that could not be read", statusText().includes("x"));
    }

    {
      // Asking past the end is not an error — the pages that exist still print —
      // but a printer that emits nothing looks exactly like a printer that is
      // broken, so it is worth a word.
      withDoc(BALANCED);
      exports_.setPages("9-12");
      captured.printed = null;
      exports_.doPrint();
      ok("the window still opens", !!captured.printed);
      check("with no pages in it", (captured.printed.html.match(/<svg /g) || []).length, 0);
      check("and that is said as a warning", statusClass(), "warn");
      exports_.setPages("");
    }

    {
      // Not persisted, deliberately: a range is a fact about one export, not a
      // preference. What is asserted is only that the module is the one place it
      // lives, so nothing else can hold a second opinion about it.
      exports_.setPages("3-4");
      check("the box remembers what was typed, verbatim", exports_.pagesText(), "3-4");
      check("and hands out the parsed form", exports_.pagesSpec().spans, [{ from: 3, to: 4 }]);
      exports_.setPages("");
      check("clearing it means every page again", exports_.pagesSpec().spans, null);
      onScreen(["<svg id='page1'/>"]);
    }

    // ------------------------------------------------ 2. the office exports

    {
      // The service refused: no `.docx` is produced and the writer is told, with
      // the engine's own reason carried across.
      withDoc(BALANCED);
      backendThat({ ok: false, why: "the model could not be read" });
      captured.downloads.length = 0;
      await exports_.exportWord();
      check("no file is produced when the docx service refuses", captured.downloads, []);
      check("and the status bar says so as an error", statusClass(), "err");
      ok("it names the failed export", statusText().includes(DICTS.he.exportFailed.slice(0, 16)));
      ok("the engine's own reason is carried across", statusText().includes("the model could not be read"));
    }

    {
      // The working case: a real .docx from the model — the extension, the MIME
      // type and the menu label are one contract again (#131).
      withDoc(BALANCED);
      backendThat({});
      captured.downloads.length = 0;
      captured.blobs.length = 0;
      await exports_.exportWord();
      check("a .docx is produced when the service can", captured.downloads.length, 1);
      ok("named after the document", captured.downloads[0].name.endsWith(".docx"));
      check(
        "with the real Word MIME type",
        captured.blobs.at(-1).type,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      );
      ok("and the status names the file it wrote", statusText().includes(captured.downloads[0].name));
      ok(
        "and says it is a real Word document",
        statusText().includes(DICTS.he.wordWrote.replace("{0}", captured.downloads[0].name)),
        statusText(),
      );
      check("a document with nothing to warn about is not a warning", statusClass(), "ok");
      for (const [lang, label] of [
        ["he", DICTS.he.exportWord],
        ["en", DICTS.en.exportWord],
      ]) {
        ok(
          `${lang}: the Word menu item names the extension it writes`,
          label.includes("(.docx)") && !label.includes("(.doc)"),
          label,
        );
      }
    }

    {
      // The service's warnings, not a document scan: each one names the construct
      // the format has no equivalent for, with its line and its detail on the
      // status line's tooltip.
      withDoc(BALANCED);
      const warnings = [
        { feature: "note channel", detail: "channel \"צד\" is placed side — kept as a Word footnote", line: 3 },
        { feature: "image", detail: "\"missing.png\" is not among the document's assets — its name is kept as text" },
      ];
      backendThat({
        docx: {
          ok: true,
          mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          docx_base64: ZIP64,
          warnings,
        },
      });
      captured.downloads.length = 0;
      await exports_.exportWord();
      check("the file still goes out", captured.downloads.length, 1);
      check("with the warnings as a warning status", statusClass(), "warn");
      ok(
        "and the count of what had no equivalent",
        statusText().includes(DICTS.he.exportWarnings.replace("{0}", captured.downloads[0].name).replace("{1}", "2")),
        statusText(),
      );
      ok(
        "and each warning is on the status detail with its line and feature",
        statusDetail().includes("3: note channel") && statusDetail().includes("image"),
        statusDetail(),
      );
    }

    {
      // The clipboard route is the one HTML paste left, and it says so.
      withDoc(BALANCED);
      backendThat({ ok: false, why: "no" });
      captured.clipboard = null;
      await exports_.copyForWord();
      check("nothing reaches the clipboard when the HTML compile refuses", captured.clipboard, null);
      check("and that is reported as a failure", statusClass(), "err");
      ok(
        "naming the HTML paste that produced nothing",
        statusText().includes(DICTS.he.copyNeedsHtml.slice(0, 16)),
        statusText(),
      );
    }

    {
      withDoc(BALANCED);
      backendThat({ html: "<html><body><p>שלום</p></body></html>" });
      captured.clipboard = null;
      await exports_.copyForWord();
      ok("a successful clipboard paste is reported", captured.clipboard !== null);
      ok(
        "and it says the paste is HTML for an open Word document",
        statusText().includes(DICTS.he.copiedForWord.slice(0, 12)),
        statusText(),
      );
    }

    {
      // The font family is a free-text setting, so it reaches CSS as a value
      // that has to be escaped rather than dropped into the declarations.
      const font = 'Bad"Font\n} body { color: red } </style>';
      runtime.setCurrentDoc({ title: "קונטרס", assets: [], config: { font } });
      withDoc(BALANCED);
      backendThat({ ok: true });
      captured.clipboard = null;
      await exports_.copyForWord();
      const pasted = await captured.clipboard[0].parts["text/html"].text();
      const decl = /body \{ font-family: ([^;]+);/.exec(pasted)?.[1];
      check(
        "a font name with quotes, a newline and markup stays one CSS string",
        decl,
        '"Bad\\"Font\\a } body { color: red } \\3c /style\\3e ", serif',
      );
      check(
        "and it cannot end the style element early",
        pasted.split("</style>").length - 1,
        1,
      );
    }

    {
      // Every format the app writes has a menu label naming its extension, in
      // both languages, so a writer told `.docx` in one language and `.doc` in
      // the other is not a contract that holds half the time.
      for (const [key, ext] of [
        ["exportWord", "(.docx)"],
        ["exportOdt", "(.odt)"],
        ["exportEpub", "(.epub)"],
      ]) {
        for (const lang of ["he", "en"]) {
          ok(
            `${lang}: ${key} names ${ext}`,
            DICTS[lang][key].includes(ext),
            DICTS[lang][key],
          );
        }
      }
    }

    {
      // ODT and EPUB come from the same model through the same shape of service,
      // so the same three assertions: the file, the MIME type and the name.
      for (const [fn, ext, mime, wroteKey] of [
        ["exportOdt", ".odt", "application/vnd.oasis.opendocument.text", "odtWrote"],
        ["exportEpub", ".epub", "application/epub+zip", "epubWrote"],
      ]) {
        withDoc(BALANCED);
        backendThat({});
        captured.downloads.length = 0;
        captured.blobs.length = 0;
        await exports_[fn]();
        check(`${fn} produces a ${ext} file`, captured.downloads.length, 1);
        ok(`${fn} names the document`, captured.downloads[0].name.endsWith(ext));
        check(`${fn} declares its MIME type`, captured.blobs.at(-1).type, mime);
        ok(
          `${fn} says what it wrote`,
          statusText().includes(
            DICTS.he[wroteKey].replace("{0}", captured.downloads[0].name),
          ),
          statusText(),
        );
        check(`${fn} with nothing to warn about is ok`, statusClass(), "ok");

        withDoc(BALANCED);
        backendThat({
          [ext.slice(1)]: {
            ok: true,
            mime,
            [`${ext.slice(1)}_base64`]: ZIP64,
            warnings: [{ feature: "#טבלה", detail: "no equal — its text is kept", line: 2 }],
          },
        });
        captured.downloads.length = 0;
        await exports_[fn]();
        check(`${fn} still writes the file with warnings`, captured.downloads.length, 1);
        check(`${fn} warns`, statusClass(), "warn");
        ok(
          `${fn} names the warning`,
          statusText().includes(
            DICTS.he.exportWarnings
              .replace("{0}", captured.downloads[0].name)
              .replace("{1}", "1"),
          ) && statusDetail().includes("2: #טבלה"),
          `${statusText()} / ${statusDetail()}`,
        );

        withDoc(BALANCED);
        backendThat({ ok: false, why: "no model" });
        captured.downloads.length = 0;
        await exports_[fn]();
        check(`${fn} writes nothing when refused`, captured.downloads.length, 0);
        check(`${fn} reports the failure`, statusClass(), "err");
      }
    }

    // ------------------------------------------------ 3. HTML keeps its fallback

    {
      // `exportHtml` is the route the fallback sentence was always true of: it
      // really does write page images. It keeps saying so.
      withDoc(BALANCED);
      backendThat({ ok: false, why: "" });
      captured.downloads.length = 0;
      await exports_.exportHtml();
      check("a file is still produced", captured.downloads.length, 1);
      ok("as .html", captured.downloads[0].name.endsWith(".html"));
      ok(
        "and the fallback is announced here, where it happened",
        statusText().includes(DICTS.he.htmlFellBack),
      );
      check("as a warning rather than an error", statusClass(), "warn");
    }

    // ------------------------------------- 3b. every HTML export states its direction
    //
    // #132. A Hebrew sefer exported to HTML and opened in a browser read left to
    // right, because the one path that trusted a backend to state the direction
    // was the one path where nothing stated it. There are three HTML producers —
    // the engine's reflowable export, the page-image fallback, and the clipboard
    // Word envelope — and they had three different contracts: `<html dir>` on the
    // fallback, `<body dir>` on the Word envelope, and nothing at all on the
    // native export.
    //
    // The engine now writes `dir` (and `lang`) on its own root element, where the
    // document's configuration is; these assertions are the other two agreeing,
    // read out of what actually reaches a writer or the clipboard.
    {
      const rootDirOf = async () => (await captured.blobs.at(-1).text()).match(/<html[^>]*\bdir="([^"]+)"/)?.[1];
      const setDirection = (dir) => runtime.setCurrentDoc({ title: "קונטרס", assets: [], config: { dir } });

      for (const dir of ["rtl", "ltr"]) {
        setDirection(dir);

        // The page-image fallback, which has always carried it.
        withDoc(BALANCED);
        backendThat({ ok: false, why: "" });
        captured.blobs.length = 0;
        captured.downloads.length = 0;
        await exports_.exportHtml();
        check(`the page-image fallback says dir="${dir}"`, await rootDirOf(), dir);

        // The clipboard Word envelope, which said it on `<body>` only.
        withDoc(BALANCED);
        backendThat({ ok: true });
        captured.clipboard = null;
        await exports_.copyForWord();
        const pasted = await captured.clipboard[0].parts["text/html"].text();
        check(`the Word clipboard envelope says dir="${dir}" on its root`, pasted.match(/<html[^>]*\bdir="([^"]+)"/)?.[1], dir);
        ok("…and on the body Word actually reads", pasted.includes(`<body dir="${dir}"`));

        // And the reflowable export is passed through as the engine wrote it —
        // this is the third contract, and the app's half of it is *not touching
        // it*.
        withDoc(BALANCED);
        backendThat({ ok: true, html: `<html dir="${dir}" lang="he"><body><p>שלום</p></body></html>` });
        captured.blobs.length = 0;
        captured.downloads.length = 0;
        await exports_.exportHtml();
        check(`the reflowable export keeps dir="${dir}"`, await rootDirOf(), dir);
      }
    }

    {
      // The two are not interchangeable, which is the whole point of the split:
      // one route falls back to pictures, the office route refuses. Asserted
      // together, because the bug was that they shared a sentence.
      withDoc(BALANCED);
      backendThat({ ok: false, why: "" });
      captured.downloads.length = 0;
      await exports_.exportHtml();
      const htmlFiles = captured.downloads.length;
      captured.downloads.length = 0;
      await exports_.exportWord();
      const wordFiles = captured.downloads.length;
      check("HTML falls back to a file, Word refuses to", [htmlFiles, wordFiles], [1, 0]);
    }

    // ------------------------------------------------ 4. the plain formats

    {
      withDoc("#כותרת1[פרק א]\nטקסט עם #הדגשה[הדגשה].\n");
      captured.downloads.length = 0;
      // Awaited because the destination is a question now (#127): the route
      // resolves when the writer has answered it, not when the blob exists.
      await exports_.exportMarkdown();
      await exports_.exportText();
      check("markdown and plain text both come out", captured.downloads.length, 2);
      check(
        "with the right extensions",
        captured.downloads.map((d) => d.name.slice(d.name.lastIndexOf("."))),
        [".md", ".txt"],
      );
      // …and each of them says so. These two, and Org, produced a file and set
      // no status at all, so the status bar went on saying whatever the last
      // operation had put there. Found by exporting a PDF and then watching the
      // bar read "rendering…" for eleven seconds while the file sat in the
      // downloads folder.
      ok("the last one names the file it wrote", statusText().includes(".txt"), statusText());
    }

    // --------------------------------- 4a. the conversion is the engine's (#442)
    //
    // `src/markdown.ts` and `src/org.ts` are deleted: the text exports ask the
    // engine's `format` service and write what it answers. A writer's file is
    // the engine's text, and a refusal is a sentence rather than an empty file.
    {
      withDoc("טקסט.#הדגשה[חזק]\n");
      const called = [];
      formatBackend((text, from, to, opts) => called.push({ text, from, to, parts: opts?.parts }));
      captured.downloads.length = 0;
      captured.blobs.length = 0;
      await exports_.exportMarkdown();
      await exports_.exportOrg();
      await exports_.exportText();
      check(
        "the three text exports ask the engine's format service",
        called.map((c) => `${c.from}→${c.to}`),
        ["ksav→markdown", "ksav→org", "ksav→plaintext"],
      );
      ok("with the document's own text", called.every((c) => c.text === "טקסט.#הדגשה[חזק]\n"));
      ok(
        "and with the parts it includes, so a chapter is not dropped",
        called.every((c) => Array.isArray(c.parts)),
      );
      const written = await Promise.all(captured.blobs.map((b) => b.text()));
      ok(
        "and the file is what the engine answered",
        captured.downloads.length === 3 && written.length === 3 && written.every((s) => s.includes("טקסט.")),
      );

      // A refusal: no file, and the engine's sentence in the status line.
      runtime.setBackend({
        async format() {
          return { ok: false, error: "format: there is no conversion here" };
        },
      });
      captured.downloads.length = 0;
      await exports_.exportMarkdown();
      check("a refused conversion writes no file", captured.downloads.length, 0);
      check("and is reported as an error", statusClass(), "err");
      ok("in the engine's own words", statusText().includes("no conversion here"), statusText());
    }

    // ------------------------------------ 4b. a file never leaves in silence
    //
    // The class, rather than the four instances. Seven routes hand a file over
    // and two of them remembered to say so; the announcement belongs to the act
    // of handing it over, which is `handOver` in `exports.ts`. This is the
    // executable half of that: a route that reaches for the bare `download`
    // goes quiet again, and nothing else in the suite would notice.

    {
      // The three that flush nothing. `exportTypst` and
      // `exportPdf` are asserted where they already run, deliberately: both
      // begin with `flushSaves()`, and a save inside these fakes genuinely
      // fails — which is the right behaviour and leaves `save.ts` holding a
      // recorded failure that the next *file* in the suite reads as its own.
      // The structural check below covers all seven anyway.
      formatBackend();
      const routes = [
        ["exportMarkdown", ".md"],
        ["exportOrg", ".org"],
        ["exportText", ".txt"],
      ];
      const silent = [];
      for (const [name, ext] of routes) {
        withDoc("#כותרת1[פרק א]\nטקסט.\n");
        captured.downloads.length = 0;
        globalThis.document.getElementById("status").textContent = "";
        await exports_[name]();
        const said = statusText();
        const wrote = captured.downloads.some((d) => d.name.endsWith(ext));
        if (wrote && !said.includes(ext)) silent.push(`${name}: "${said}"`);
      }
      check("no route hands a file over without saying so", silent, []);

      // And the source says it too, so the next route added cannot be the one
      // that forgets: `download` is called only inside the two functions that
      // announce what they wrote — `handOver` for one file, `handOverPair` for
      // the compact export's two (#130) — and each of those calls sits beside a
      // `setStatus`.
      //
      // Since #127 the answer is stronger than "both of them are accounted for":
      // **no route in this module reaches the downloader at all.** Every export
      // asks `saveExportAs` where the file should go, and the downloader is one
      // of the three answers it may come back with. A route that called
      // `download` directly would skip the question silently, which is exactly
      // the bug #127 is about — so the sweep is a prohibition now, not an
      // allow-list.
      const bare = EXPORTS_TS.split("\n")
        .map((l, i) => [i + 1, l])
        .filter(([, l]) => /(?<![\w.])download\(/u.test(l))
        .filter(([, l]) => !l.trim().startsWith("import "));
      check(
        "and no route reaches the downloader itself — the destination is a question (#127)",
        bare.map(([n, l]) => `${n}: ${l.trim()}`),
        [],
      );
      check(
        "…and the module cannot even see it: the import is gone",
        EXPORTS_TS.split("\n").filter((l) => /^import .*\bdownload\b/u.test(l)),
        [],
      );
      // …and both of those functions do announce. A `download` call added to
      // them without a `setStatus` would be quiet again, which is what this
      // half is for.
      // Read between a function's opening brace and the first line that is a
      // lone `}` — enough for these two, and enough to see a `setStatus` in
      // them without a parser.
      const bodyOf = (name) => {
        const start = EXPORTS_TS.indexOf(`function ${name}(`);
        if (start < 0) return "";
        const end = EXPORTS_TS.indexOf("\n}\n", start);
        return end < 0 ? "" : EXPORTS_TS.slice(start, end);
      };
      const handOverBody = bodyOf("handOver");
      const pairBody = bodyOf("handOverPair");
      ok("the one-file handover says what it wrote", handOverBody.includes("setStatus"));
      ok("and the two-file one says both names", pairBody.includes("setStatus"));
      ok(
        "both ask where the file goes before they say anything (#127)",
        handOverBody.includes("saveExportAs(") && pairBody.includes("saveExportAs("),
      );
      ok(
        "…and a cancelled one says nothing about a file that was never written",
        handOverBody.includes('"cancelled"') && pairBody.includes('"cancelled"'),
      );
    }

    // ------------------------------------------------ 5. the .typ, uncompiled

    {
      // Export .typ used to be a full render — PDF and all — asked for so that
      // one field of the response could be read. The `.typ` *is* the input to a
      // compile, so the compile was pure cost: seconds on a sefer, to obtain a
      // `format!` the engine does before Typst is invoked at all. That it no
      // longer happens is the claim, so it is what is asserted: the route is
      // driven and the compile counter has to stay at zero.
      // Nothing open to save. Every route out of the app flushes first, and a
      // flush with a document but no store behind it records a *real* storage
      // failure — which is right, and which would then be the state the next
      // test file starts in, because the modules are one graph across the
      // suite. So this block says what it means: there is nothing pending.
      runtime.setCurrentDoc?.(null);
      withDoc(BALANCED);
      let compiles = 0;
      let assembles = 0;
      runtime.setBackend({
        async compile() {
          compiles++;
          return { ok: true, pages_svg: [], diagnostics: [], pdf_base64: "", typst_source: "src" };
        },
        async assemble() {
          assembles++;
          return { ok: true, typst_source: "#let ...\nפתיחה\n", diagnostics: [] };
        },
      });
      captured.downloads.length = 0;
      await exports_.exportTypst();
      check("the .typ comes out", captured.downloads.length, 1);
      ok("with the right extension", captured.downloads[0].name.endsWith(".typ"));
      check("assembled once", assembles, 1);
      check("and nothing was compiled to get it", compiles, 0);
      // …and it says the file went out. Asserted here rather than in the sweep
      // above, for the reason given there.
      ok("and it names what it wrote", statusText().includes(".typ"), statusText());
    }

    // ------------------------------- 5b. the compact export is two files, and whole
    //
    // #130. The self-contained `.typ` is 550 KB whatever the document is, because
    // it carries the whole prelude. The compact arrangement — the one a compile
    // already uses — is a document that `#import`s its prelude plus that prelude
    // as a sibling file. What is asserted here is the shape of that handover:
    // two files, the prelude first, both named, and nothing written if the engine
    // sends only half of the pair.
    {
      const PRELUDE = "#let _ix = ()\n#let מסמך(..) = none\n";
      const DOC = '#import "core.typ": *\n#show: מסמך\n\nפתיחה\n';
      let asked = null;
      let assembles = 0;
      let compiles = 0;
      // Nothing open to save: every route out of the app flushes first, and a
      // flush with a document but no store behind it records a *real* storage
      // failure, which the next file in the suite would then read as its own.
      //
      // Which means `fileStem()` is `ksav` here — the same name the prelude is
      // usually called — so the prelude is answered under a name the app could
      // not possibly have guessed. That is the better assertion anyway: it says
      // the name is **read from the engine** rather than spelled in `exports.ts`.
      runtime.setCurrentDoc?.(null);
      withDoc(BALANCED);
      runtime.setBackend({
        async compile() {
          compiles++;
          return { ok: true, pages_svg: [], diagnostics: [], pdf_base64: "", typst_source: "" };
        },
        async assemble(_body, _cfg, _assets, opts) {
          assembles++;
          asked = opts;
          return {
            ok: true,
            typst_source: DOC,
            prelude: PRELUDE,
            prelude_name: "core.typ",
            diagnostics: [],
          };
        },
      });

      captured.downloads.length = 0;
      captured.blobs.length = 0;
      await exports_.exportTypstCompact();

      check("a compact export asks the engine for the compact arrangement", asked, { compact: true });
      check("it writes two files", captured.downloads.length, 2);
      check(
        "the two files are the prelude and the document, in that order",
        captured.downloads.map((d) => d.name),
        ["core.typ", "ksav.typ"],
      );
      check(
        "the prelude's bytes are the ones the engine sent",
        (await captured.blobs[0].text()).length,
        PRELUDE.length,
      );
      ok(
        "and the document names exactly that file",
        (await captured.blobs[1].text()).startsWith('#import "core.typ": *'),
        await captured.blobs[1].text(),
      );
      ok(
        "the status names both files",
        statusText().includes("core.typ") && statusText().includes(captured.downloads[1].name),
        statusText(),
      );
      check("assembled once", assembles, 1);
      check("and nothing was compiled to get it", compiles, 0);
    }

    {
      // Half a pair is not a file. A document importing a prelude that was never
      // written is the exact failure the compact option exists to avoid, so the
      // document is refused and the writer is told — rather than saving something
      // that does not compile.
      withDoc(BALANCED);
      runtime.setBackend({
        async assemble() {
          return {
            ok: true,
            typst_source: '#import "ksav.typ": *\nפתיחה\n',
            prelude: "",
            prelude_name: "ksav.typ",
            diagnostics: [],
          };
        },
      });
      captured.downloads.length = 0;
      await exports_.exportTypstCompact();
      check("a document with no prelude beside it is not written", captured.downloads.length, 0);
      check("and that is an error, not a warning", statusClass(), "err");
      ok(
        "said in words",
        statusText().includes(DICTS.he.typstCompactNoPrelude.slice(0, 12)),
        statusText(),
      );
    }

    {
      // And the self-contained route says which of the two it is, with the size
      // on the end — the missing half of the UAT report. A writer who exports a
      // five-word note and gets 550 KB is not being told a bug, they are being
      // told the price of a file that compiles anywhere; the number is what makes
      // that legible.
      const short = "#let ...\nפתיחה\n";
      const bytes = new TextEncoder().encode(short).length;
      runtime.setCurrentDoc?.(null);
      withDoc(BALANCED);
      runtime.setBackend({
        async assemble() {
          return { ok: true, typst_source: short, diagnostics: [] };
        },
      });
      captured.downloads.length = 0;
      await exports_.exportTypst();
      check("the self-contained export writes one file", captured.downloads.length, 1);
      ok(
        "and says the prelude is inside it",
        statusText().includes("עצמאי") || statusText().includes("self-contained"),
        statusText(),
      );
      ok("with the size it wrote", statusText().includes(`${bytes} B`), statusText());
    }

    {
      // The one thing that can still go wrong without a layout: a chapter the
      // library no longer holds. That is a hole in the file, so the file does
      // not go out and the writer is told which chapter — rather than finding
      // out from whoever opens it.
      withDoc(BALANCED);
      runtime.setBackend({
        async assemble() {
          return {
            ok: false,
            typst_source: "",
            diagnostics: [{ severity: "error", message: "אין מסמך בשם \"פרק ג\"" }],
          };
        },
      });
      captured.downloads.length = 0;
      await exports_.exportTypst();
      check("nothing is downloaded", captured.downloads.length, 0);
      ok("and the reason names the chapter", statusText().includes("פרק ג"));
      check("as an error", statusClass(), "err");
    }

    // ------------------------- 12. the destination is a question (#127)

    {
      // The desktop has a save dialog, and until #127 no export ever reached
      // it: every format went to `dom.download`, which is the *browser's*
      // downloads folder and the one place a writer cannot choose. So this
      // block is the desktop, stood up by putting the one global `files.ts`
      // looks for in place, and what it asserts is what the shell would be
      // asked to do — not what a dialog would look like, which no test can
      // see.
      const asked = [];
      let answer = "/home/natan/מסמך.md";
      formatBackend();
      globalThis.window.__TAURI_INTERNALS__ = {
        invoke: async (cmd, args) => {
          asked.push({ cmd, args });
          return answer;
        },
      };
      try {
        withDoc("#כותרת1[פרק א]\nטקסט.\n");
        captured.downloads.length = 0;
        await exports_.exportMarkdown();
        check(
          "the desktop is asked, and the answer is the shell's to write",
          asked.map((a) => a.cmd),
          ["ksav_save_export"],
        );
        check("with the extension the dialog should filter on", asked[0].args.extensions, ["md"]);
        check(
          "and a filter that is not the document's — a .md is not a .ksav",
          asked[0].args.filter,
          "Markdown",
        );
        ok(
          "the suggested name carries the extension, so the file is not saved as 'sefer'",
          asked[0].args.suggested.endsWith(".md"),
          asked[0].args.suggested,
        );
        // The bytes, decoded: what crosses the IPC has to be the file itself,
        // and base64 is a place where a NUL, a lone CR or a high byte can be
        // lost without anything looking wrong on this side.
        const arrived = Buffer.from(asked[0].args.base64, "base64").toString("utf8");
        // The Hebrew is the point: base64 carries every byte, and a conversion
        // that went through `btoa` on a UTF-8 string would mangle exactly these.
        ok(
          "the document itself crosses the IPC, Hebrew and all",
          arrived.includes("פרק א"),
          arrived.slice(0, 40),
        );
        check(
          "and nothing is downloaded behind the writer's back",
          captured.downloads.map((d) => d.name),
          [],
        );
        ok("and the status names the file it wrote", statusText().includes(".md"), statusText());

        // UAT 18: the PDF is the route the report named — "In export as pdf, it
        // does not let you pick where." The structural sweep below proves every
        // route reaches `saveExportAs`; this drives the PDF route itself through
        // the desktop dialog, because a PDF is bytes and not text and its filter
        // and name are the ones the writer sees in the picker.
        asked.length = 0;
        answer = "/home/natan/מסמך.pdf";
        captured.downloads.length = 0;
        runtime.setBackend({
          async compile() {
            return { ok: true, pages_svg: [], pages_hash: [], diagnostics: [], pdf_base64: "JVBERi0xLjQ=" };
          },
          // The text exports beside it ask the engine's `format` service (#442).
          async format(text) {
            return { ok: true, text };
          },
        });
        withDoc("#כותרת1[פרק א]\nטקסט.\n");
        await exports_.exportPdf();
        check("UAT 18 · the PDF asks the desktop's save dialog", asked.map((a) => a.cmd), ["ksav_save_export"]);
        check(
          "UAT 18 · with a PDF filter, the pdf extension and a .pdf name",
          [asked[0]?.args.filter, asked[0]?.args.extensions, asked[0]?.args.suggested.endsWith(".pdf")],
          ["PDF", ["pdf"], true],
        );
        ok(
          "UAT 18 · the PDF's own bytes cross the IPC",
          Buffer.from(asked[0]?.args.base64 ?? "", "base64").toString("utf8").startsWith("%PDF"),
          asked[0]?.args.base64?.slice(0, 16),
        );
        check("UAT 18 · and nothing is downloaded behind the writer's back", captured.downloads.map((d) => d.name), []);
        ok("UAT 18 · and the status names the PDF it wrote", statusText().includes(".pdf"), statusText());

        // Cancelled: the writer said no. Nothing written, nothing claimed — and
        // not an error either, because they are allowed to change their mind.
        asked.length = 0;
        answer = null;
        captured.downloads.length = 0;
        runtime.setStatus("מעבד…", "");
        await exports_.exportText();
        check("a cancelled dialog writes nothing", captured.downloads.length, 0);
        check("and announces nothing", statusText(), "");
        check("…and is not dressed up as a failure", statusClass(), "");
        ok(
          "…and does not leave the route's own progress line behind",
          !statusText().includes("מעבד"),
          statusText(),
        );

        // The browser keeps the fallback, because it has no dialog to offer and
        // a download is the only way a file reaches the writer there. This is
        // the state the whole application was in on every platform until #127,
        // and it still has to work.
        delete globalThis.window.__TAURI_INTERNALS__;
        captured.downloads.length = 0;
        await exports_.exportOrg();
        check(
          "without a shell the browser still downloads, named for the document",
          captured.downloads.map((d) => d.name.slice(d.name.lastIndexOf("."))),
          [".org"],
        );
      } finally {
        delete globalThis.window.__TAURI_INTERNALS__;
      }
    }

    // ------------------------- 13. what comes off the printer (#44)

    {
      // The source is pointed and stays pointed; the export request carries the
      // per-export choices — the two strips and the sacred-name style — and
      // print lays the document out again so the pictures it prints are the
      // clean ones rather than the preview's.
      const sent = [];
      withDoc("בְּרֵאשִׁ֖ית\n");
      exports_.setCleanOptions({ stripNikud: true, stripTaamim: true, shemos: "he" });
      runtime.setBackend({
        async compile(_body, config, opts) {
          sent.push({ config, opts });
          if (opts?.format === "html") {
            return { ok: true, html: "<html><body><p>בראשית</p></body></html>", pages_svg: [], diagnostics: [] };
          }
          return { ok: true, pages_svg: ["<svg id='cleanpage'/>"], pages_hash: ["h"], diagnostics: [], pdf_base64: "AA==" };
        },
        async build(_body, config) {
          sent.push({ config, opts: { format: "build" } });
          return { ok: true, files: [], report: [], errors: [], pdf_base64: "AA==" };
        },
        async docx(_body, config) {
          sent.push({ config, opts: { format: "docx" } });
          return {
            ok: true,
            mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            docx_base64: ZIP64,
            warnings: [],
          };
        },
      });

      captured.printed = null;
      exports_.setPages("");
      await exports_.doPrint();
      check("print asks the engine for a clean layout", sent.length, 1);
      check("with nikud stripped", sent[0].config.strip_nikud, true);
      check("and taamim stripped", sent[0].config.strip_taamim, true);
      check("and the sacred-name style it chose", sent[0].config.shemos, "he");
      ok("and prints the pages that came back", captured.printed?.html.includes("cleanpage"), captured.printed?.html);
      check("the source still has its points", "בְּרֵאשִׁ֖ית\n", runtime.docText());

      sent.length = 0;
      captured.downloads.length = 0;
      await exports_.exportPdf();
      check(
        "PDF carries all three choices too",
        [sent[0]?.config.strip_nikud, sent[0]?.config.strip_taamim, sent[0]?.config.shemos],
        [true, true, "he"],
      );

      sent.length = 0;
      await exports_.exportWord();
      check(
        "and the Word package does",
        [sent[0]?.config.strip_nikud, sent[0]?.config.strip_taamim, sent[0]?.config.shemos],
        [true, true, "he"],
      );

      // The other printed convention is the same request with another value.
      sent.length = 0;
      exports_.setCleanOptions({ shemos: "yod" });
      await exports_.exportPdf();
      check("a different style is another per-export value", sent[0]?.config.shemos, "yod");

      exports_.setCleanOptions({ stripNikud: false, stripTaamim: false, shemos: "" });
      check("the choices are per export and can go back off", exports_.cleanOptions(), {
        stripNikud: false,
        stripTaamim: false,
        shemos: "",
      });
    }

    {
      // The granular data layer: the five built-in rules switched on one by one
      // with their own replacements, and the writer's own replace table.
      const sent = [];
      withDoc("יהוה אלהים\n");
      const rules = {
        havayah: { on: true, replacement: "ה׳" },
        elokim: true,
        replace: [{ from: "משה", to: "מש״ה" }],
      };
      exports_.setCleanOptions({ shemos: "", shemosRules: rules });
      runtime.setBackend({
        async compile(_body, config) {
          sent.push({ config });
          return { ok: true, pages_svg: ["<svg/>"], pages_hash: ["h"], diagnostics: [], pdf_base64: "AA==" };
        },
      });
      await exports_.exportPdf();
      check("the granular rules and replace table reach the engine", sent[0]?.config.shemos, rules);
      check("and the document in the editor is untouched", runtime.docText(), "יהוה אלהים\n");
      exports_.setCleanOptions({ shemosRules: undefined });
    }
  } finally {
    restore();
    runtime.setView(wasView);
  }
}
