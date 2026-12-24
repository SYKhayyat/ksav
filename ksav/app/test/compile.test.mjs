// What gets sent to the engine, and what comes back.
//
// The last of the nineteen modules the runner could not build. `compile.ts` is
// where the *speculative heal* lives — the decision to compile a repaired copy
// of an unbalanced document so the writer keeps seeing their page while they
// type the body of a `#הערה[`. It is a good decision and it is the origin of the
// export bug in `exports.test.mjs`: everything downstream of `lastResult` is
// looking at text the writer did not type, and only the routes that say so are
// honest about it.
//
// Three contracts are asserted here, and every one of them is depended on by a
// different module that cannot see it:
//
//   * **`bodyOnScreen` returns the healed text**, because `jump.ts` maps clicks
//     against the layout and the layout came from the heal.
//   * **the heal never changes the number of lines**, which is what lets
//     `diagview` treat an engine line number as a line number in what the writer
//     typed. `diagview` has its own test for the offset; nothing asserted the
//     invariant the offset rests on.
//   * **`reflowableHtml` reports a reason and not an outcome.** It used to set
//     the status line to "exporting page images instead" — a sentence about what
//     its *caller* was going to do, true for one caller and false for two.

import { check, ok, notOk, fakeView, installChrome } from "./harness.mjs";
import { bodyOnScreen, compileForExport, preambleOffset, reflowableHtml, runCompile } from "../.tmp-test/compile.mjs";
import { scanFromScratch, hydrateScan, clearScanCache, lexPassCount } from "../.tmp-test/spans.mjs";
import { serviceOf } from "../tools/scanwire.mjs";
import { scanForBackend } from "../.tmp-test/scanmemo.mjs";
import * as docs from "../.tmp-test/docs.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { dirOf } from "../tools/paths.mjs";

const HERE = dirOf(import.meta.url);
const SRC = path.resolve(HERE, "..", "src");

/** An engine that records what it was asked for and answers as told. */
function backendThat(answer, analysis = null) {
  const seen = [];
  seen.scanCalls = [];
  seen.analysisCalls = [];
  runtime.setBackend({
    async scan(text) {
      seen.scanCalls.push(text);
      const wire = serviceOf(scanFromScratch(text));
      return { ...wire, scan: hydrateScan(text, wire) };
    },
    // The bracket analysis is the engine's `brackets analyze` now (#444): the
    // plan the compile sends is its `healed` text, and its `problems` are what
    // the status line counts. A test that does not care answers "balanced".
    async brackets(text, op) {
      seen.analysisCalls.push([text, op]);
      return analysis ?? { problems: [], edits: [], healed: text };
    },
    async compile(body, config, opts) {
      seen.push({ body, config, opts });
      return typeof answer === "function" ? answer(body, opts) : answer;
    },
  });
  return seen;
}

/** The engine's answer for one unbalanced document, as `brackets analyze` sends it. */
const UNCLOSED = {
  problems: [{ kind: "unclosed", pos: 10, ch: "[", closer: "]", cmd: "הערה", healAt: 23 }],
  edits: [{ from: 23, to: 23, insert: "]" }],
  healed: "פתיחה#הערה[לא נסגר]\nעוד שורה\n",
};

export async function run() {
  const chrome = installChrome();
  const wasView = runtime.view;
  const wasBackend = runtime.backend;
  const wasDoc = runtime.currentDoc;
  try {
    // ------------------------------------------------ the heal, and what sees it

    {
      const doc = "פתיחה#הערה[לא נסגר\nעוד שורה\n";
      runtime.setView(fakeView(doc, 0));
      const seen = backendThat({ ok: true, pages_svg: [], diagnostics: [] }, UNCLOSED);
      const { body } = await bodyOnScreen();
      ok("the text on screen is the repaired copy", body.includes("]"));
      check("and it is what the engine's analysis says to compile", body.endsWith(UNCLOSED.healed), true);
      check("the writer's document itself is untouched", runtime.docText(), doc);
      check("the analysis was asked for the writer's own text", seen.analysisCalls, [[doc, "analyze"]]);
    }

    {
      // A balanced document is sent exactly as written — no repair, no
      // difference between what is compiled and what is on screen. The claim
      // that healing moves no line is the engine's answer's to keep now (#444);
      // `test/rules/editrules.mjs` sweeps it over a corpus.
      const doc = "פתיחה#הערה[נסגר] סוף.\n";
      runtime.setView(fakeView(doc, 0));
      const seen = backendThat({ ok: true, pages_svg: [], diagnostics: [] });
      const plan = await bodyOnScreen();
      check("nothing to repair", plan.healed, 0);
      check("and the analysis was still asked", seen.analysisCalls, [[doc, "analyze"]]);
      ok("so the body ends with the writer's own text", plan.body.endsWith(doc));
    }

    {
      // The RenderPlan is decided once per compile. `runCompile` derives what
      // the compiler will see — the healed copy behind the preamble — and
      // `bodyOnScreen` answers from the plan that *landed*: a click is a
      // question about the page that was drawn, not about the document as it
      // stands this instant. Three call sites used to compose this answer
      // independently; the plan is the one derivation they all read.
      const doc = "פתיחה#הערה[לא נסגר\nעוד שורה\n";
      runtime.setCurrentDoc(await docs.createDoc("תוכנית", doc));
      runtime.setView(fakeView(doc, 0));
      const seen = backendThat({ ok: true, pages_svg: [], diagnostics: [] }, UNCLOSED);
      await runCompile();
      const onScreen = await bodyOnScreen();
      check("the plan on screen is exactly what the engine was sent", onScreen.body, seen[0].body);
      check("the compile asks the asynchronous scan seam first", seen.scanCalls, [doc]);
      ok("the heal is reported, not silent", onScreen.healed > 0);
      check("and it counts the engine's own problems", onScreen.healed, UNCLOSED.problems.length);

      // The writer keeps typing while the next debounce runs; a click in that
      // window still maps through the layout on screen, so the plan holds until
      // a newer compile of this same document lands.
      runtime.setView(fakeView(doc + "עוד מילה\n", 0));
      check("an edited document still answers with the page that was drawn", await bodyOnScreen(), onScreen);
    }

    {
      // A failed compile leaves the last good page on screen. The plan that
      // produced that page has to stay with it: replacing it with the document
      // that failed makes every click in the still-visible page ask the engine
      // about a layout that was never drawn.
      const doc = "גוף ראשון\n";
      runtime.setCurrentDoc(await docs.createDoc("נכשל", doc));
      runtime.setView(fakeView(doc, 0));
      let fail = false;
      backendThat(() => (fail ? { ok: false, pages_svg: [], diagnostics: [] } : { ok: true, pages_svg: [], diagnostics: [] }));
      await runCompile();
      const onScreen = await bodyOnScreen();
      runtime.setView(fakeView("גוף חדש ולא תקין #הערה[\n", 0));
      fail = true;
      await runCompile();
      const afterFailure = await bodyOnScreen();
      ok(
        "a failed compile leaves the plan the visible page was drawn from",
        afterFailure.body === onScreen.body,
        `before=${JSON.stringify(onScreen.body)} after=${JSON.stringify(afterFailure.body)}`,
      );
    }

    // ------------------------------------------------ what the export asks for

    {
      const doc = '#table(columns: (1fr, 2fr), cell[😀], cell[ב],)';
      const wire = serviceOf(scanFromScratch(doc));
      clearScanCache();
      let finish;
      let scanCalls = 0;
      let compileCalls = 0;
      const backend = {
        scan() { scanCalls++; return new Promise((resolve) => { finish = () => resolve({ ...wire, scan: hydrateScan(doc, wire) }); }); },
        async compile() { compileCalls++; return { ok: true, pages_svg: [], diagnostics: [] }; },
      };
      runtime.setBackend(backend);
      runtime.setView(fakeView(doc, 0));
      const lint = scanForBackend(backend, doc);
      const rendering = runCompile();
      await Promise.resolve();
      runtime.setView(fakeView(doc + '\nchanged', 0));
      finish();
      await Promise.all([lint, rendering]);
      check("a stale scan cannot start an old document compile", compileCalls, 0);
      check("compile and lint share the in-flight service scan", scanCalls, 1);
      check("successful service scan is hydrated without running the lexer", lexPassCount(), 0);
    }

    {
      // Superseding the first preview cancels its wait, not the shared facts.
      const doc = '#f[shared]';
      const wire = serviceOf(scanFromScratch(doc));
      let finish;
      let calls = 0;
      const compiled = [];
      runtime.setBackend({
        scan() { calls++; return new Promise((resolve) => { finish = () => resolve({ ...wire, scan: hydrateScan(doc, wire) }); }); },
        async compile(body) { compiled.push(body); return { ok: true, pages_svg: [], diagnostics: [] }; },
      });
      runtime.setView(fakeView(doc, 0));
      const old = runCompile();
      await Promise.resolve();
      const next = runCompile();
      finish();
      await Promise.all([old, next]);
      check("superseded compile cannot poison the shared service request", calls, 1);
      check("only the current preview compiles", compiled.length, 1);
    }

    {
      // The export path asks for the PDF and the assembled source; the preview
      // deliberately does not, because both cost more than the page. Asserted
      // because it is a performance decision written as two booleans, and a
      // performance decision nothing checks is one that gets undone.
      runtime.setView(fakeView("פתיחה\n", 0));
      const seen = backendThat({ ok: true, pages_svg: [], diagnostics: [], pdf_base64: "AA", typst_source: "x" });
      await compileForExport();
      check("one compile was asked for", seen.length, 1);
      check("with the PDF", seen[0].opts.want_pdf, true);
      check("and the assembled source", seen[0].opts.want_source, true);
    }

    {
      // A per-export field rides on the request without being saved into the
      // document — "just pages 4 to 9" is decided at the moment of exporting.
      runtime.setView(fakeView("פתיחה\n", 0));
      const seen = backendThat({ ok: true, pages_svg: [], diagnostics: [] });
      await compileForExport({ pdf_pages: "4-9" });
      check("the page range reaches the engine", seen[0].config.pdf_pages, "4-9");
    }

    // ------------------------------------------------ the parts, by title
    {
      // The chapters a request carries are resolved by *title* off the in-memory
      // library index, with one read per name the document actually asks for.
      // The body has to survive the map-building, not just the directive scan.
      await docs.createDoc("פרק א", "גוף א");
      runtime.setView(fakeView('#כלול("פרק א")\n', 0));
      const seen = backendThat({ ok: true, pages_svg: [], diagnostics: [] });
      await compileForExport();
      check("an included chapter is sent by title", seen[0].opts.parts, [
        { name: "פרק א", body: "גוף א" },
      ]);

      // Two documents sharing a title are possible, and the library is ordered
      // newest first, so the one being worked on wins — a resolution that
      // depends on the map keeping the first title it sees.
      await docs.createDoc("פרק א", "גוף החדש");
      runtime.setView(fakeView('#כלול("פרק א")\n', 0));
      const newer = backendThat({ ok: true, pages_svg: [], diagnostics: [] });
      await compileForExport();
      check("the newer of two titles wins", newer[0].opts.parts, [
        { name: "פרק א", body: "גוף החדש" },
      ]);
    }

    {
      // The title/id/updated maps are built in one pass over the library index,
      // on the debounced typing path. A second `docs.library()` scan beside this
      // one is the regression that issue Lamdan 5 exists to stop — and the fence
      // is read from source because the maps are local to the function.
      const src = await readFile(path.join(SRC, "compile.ts"), "utf8");
      const start = src.indexOf("async function includedParts");
      ok("includedParts was found", start > 0);
      const rest = src.slice(start);
      const fn = rest.slice(0, rest.indexOf("\nexport async function sourceForExport"));
      const scans = (fn.match(/docs\.library\(\)/g) ?? []).length;
      check("includedParts scans the library once", scans, 1);
    }

    {
      // The export compiles the document as *written*, not as healed: an
      // unbalanced document must fail with a compile error rather than quietly
      // exporting a repair. That asymmetry with the preview is the whole point.
      const doc = "פתיחה#הערה[לא נסגר\n";
      runtime.setView(fakeView(doc, 0));
      const seen = backendThat({ ok: false, pages_svg: [], diagnostics: [] });
      await compileForExport();
      notOk("the export was not sent the repair", seen[0].body.includes("נסגר]"));
      ok("it was sent what the writer typed", seen[0].body.includes("לא נסגר"));
    }

    {
      // A transport failure is reported and answered with null, rather than
      // throwing into a click handler.
      runtime.setView(fakeView("פתיחה\n", 0));
      runtime.setBackend({
        compile: () => Promise.reject(new Error("the engine is not there")),
      });
      chrome.clear();
      check("a dead engine answers null", await compileForExport(), null);
      ok("and says so", chrome.status().length > 0);
      check("as an error", chrome.statusClass(), "err");
    }

    // ------------------------------------------------ the reason, not the outcome

    {
      runtime.setView(fakeView("פתיחה\n", 0));
      backendThat({ ok: true, html: "<html><body>שלום</body></html>", pages_svg: [], diagnostics: [] });
      const good = await reflowableHtml();
      ok("real HTML comes back", good.html?.includes("שלום"));
      check("with nothing to explain", good.why, "");
    }

    {
      runtime.setView(fakeView("פתיחה\n", 0));
      backendThat({ ok: false, pages_svg: [], diagnostics: [{ message: "html export unsupported" }] });
      chrome.clear();
      const bad = await reflowableHtml();
      check("a refusal is null", bad.html, null);
      check("carrying the engine's own reason", bad.why, "html export unsupported");
      // The correction: the shared layer says nothing at all. Its two callers do
      // different things about the same refusal — one writes page images, two
      // write nothing — so a sentence here is wrong for at least one of them.
      check("and the shared layer announces nothing", chrome.status(), "");
    }

    {
      // The same, from source, so the rule survives a refactor that keeps the
      // return shape and puts the sentence back. This is the layering the bug
      // was made of, and a return value cannot express "and told nobody".
      const src = await readFile(path.join(SRC, "compile.ts"), "utf8");
      const start = src.indexOf("export async function reflowableHtml");
      ok("the function was found", start > 0);
      const body = src.slice(start, src.indexOf("\n}", start));
      notOk("`reflowableHtml` sets no status of its own", /setStatus\(/.test(body));
    }

    {
      // And an engine that throws is the same kind of answer, not an exception
      // escaping into the export menu.
      runtime.setView(fakeView("פתיחה\n", 0));
      runtime.setBackend({ compile: () => Promise.reject(new Error("gone")) });
      const bad = await reflowableHtml();
      check("a thrown engine is a refusal", bad.html, null);
      ok("with something to say about it", bad.why.length > 0);
    }

    {
      // The preamble is trimmed before it is put in front of the body. Adding
      // the raw text left its leading/trailing blank lines in the compile body
      // while the line offset counted only the code.
      runtime.setCurrentDoc({
        id: "preamble", title: "t", body: "", assets: [], updated: 0,
        customCommands: "\n#let a = 1\n\n",
      });
      check("blank lines around the preamble do not change the line offset", preambleOffset(), 2);
    }
  } finally {
    chrome.restore();
    // The view and backend are shared module state; put back what we found so
    // the files after this one read their own document.
    runtime.setView(wasView);
    runtime.setBackend(wasBackend);
    runtime.setCurrentDoc(wasDoc);
  }
}
