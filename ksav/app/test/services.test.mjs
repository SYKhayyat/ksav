// One registry, three transports — and every method has to reach it.
//
// This is the fence for the failure the service registry was written to end.
// Adding one engine function used to mean editing eight files at eleven sites,
// of which one was visible to a compiler. Four of the silent ten had already
// been forgotten:
//
//   - `sefarim` reached the wasm worker under a name the worker had no entry
//     for. The lookup was `undefined`, the call threw, `sefarim.ts` caught it,
//     and citation autocomplete was dead in the offline build for a month.
//   - The Vite dev proxy carried five of twelve routes, so click-to-jump and
//     the sefer catalogue 404'd against Vite itself under `npm run dev`.
//
// Neither was a typo, and neither could have been caught by testing a backend
// against itself: each transport agreed with its own copy of the list. So the
// assertions here are all of one shape — *drive the real method, and check the
// name or path it asked for is one the engine actually answers*.
//
// The registry itself lives in `engine/src/services.rs`; `services.gen.ts` is
// generated from it and `npm test` fails if it is stale, so "the engine has this
// service" and "this table has this service" are the same sentence here.

import { check, ok, notOk } from "./harness.mjs";
import { sourcesOf } from "../.tmp-test/api.mjs";
import { HttpBackend, TauriBackend, WasmBackend } from "../.tmp-test/transports.mjs";
import { scanFromScratch } from "../.tmp-test/spans.mjs";
import { serviceOf } from "../tools/scanwire.mjs";

/**
 * Let every pending microtask run.
 *
 * The wasm backend registers a call with its worker only after `await
 * ensure()`, so a synchronous assertion made straight after `call()` is looking
 * at a queue nothing has been put in yet. Four turns rather than one because the
 * path is `call` → `post` → `ensure` → the promise the worker's reply settles.
 */
const settle = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};
import { SERVICE, SERVICES, SERVICE_PATH } from "../.tmp-test/services.gen.mjs";
import { HEADER_ONLY, metaPolicy } from "../../policy/meta.mjs";
import { readFile } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { dirOf } from "../tools/paths.mjs";

const HERE = dirOf(import.meta.url);
const APP = path.resolve(HERE, "..");

const NAMES = new Set(SERVICES.map((s) => s.name));

/**
 * A response object shaped like the one each method reads back.
 *
 * `text()` as well as `json()`, because the HTTP backend reads the body as text
 * and parses it once — the same shape the wasm and desktop transports have
 * always had, which is what let the three of them collapse onto one client. A
 * fake that models a narrower `Response` than the code uses is a fake that fails
 * a correct refactor.
 */
const answer = (body) => ({
  ok: true,
  status: 200,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

/**
 * Every call each backend makes, with what the engine would have answered.
 *
 * One row per method of `Backend` and `Sources`, and *"every door and not the
 * ones somebody remembered"* is now something this file checks rather than
 * something it says. It used to rest on `asked.length === CALLS.length`, which
 * compares the list to itself: it is true for any list, including one missing
 * half the interface. `every_backend_method_is_driven` at the end reads the two
 * interface declarations out of `api.ts` and asserts set equality with the
 * methods these rows actually call — so a method added and not listed here goes
 * red, which is what the paragraph above claimed for as long as it was wrong.
 */
const CALLS = [
  ["compile", (b) => b.compile("שלום", {}), { ok: true, pages_svg: [], diagnostics: [] }],
  ["assemble", (b) => b.assemble("שלום", {}), { ok: true, typst_source: "#let", diagnostics: [] }],
  ["jump", (b) => b.jump("שלום", {}, { page: 0, x_pt: 1, y_pt: 1 }), { line: 1 }],
  ["reveal", (b) => b.reveal("שלום", {}, { line: 1 }), { points: [] }],
  // #82, and the row is here for the same reason `reveal`'s is: a service the
  // browser build cannot reach is a service that is missing from the product
  // that has no server. The answer is two places and a `first`, because that is
  // the shape the client is not allowed to derive for itself.
  ["places", (b) => b.places("שלום", {}, { line: 1 }), { places: [3, 7], first: 3 }],
  ["spell", (b) => b.spell("שלום", ""), { misspellings: [] }],
  ["suggest", (b) => b.suggest("שלום", ""), { suggestions: [] }],
  ["scan", (b) => b.scan("abc#f[x]"), serviceOf(scanFromScratch("abc#f[x]"))],
  ["scan", (b) => b.scanDoc({ doc: "a", text: "abc#f[x]" }), serviceOf(scanFromScratch("abc#f[x]"))],
  ["words", (b) => b.words("abc"), { words: "abc" }],
  ["words", (b) => b.wordsMany("abc#f[x]", [[0, 3], [4, 5]]), { words: ["abc", "x"] }],
  ["direction", (b) => b.direction("abc"), { dir: "ltr" }],
  ["outline", (b) => b.outline("#כותרת1[א]"), { rows: [] }],
  ["marks", (b) => b.marks("#ציון[א]"), { marks: [] }],
  ["numbering", (b) => b.numbering("#סימן[א]"), { sequence: [] }],
  ["numbering", (b) => b.numberingContinue("#סימן[א]", 4, "#סימן[|]"), { snippet: "#סימן[ב׳][|]" }],
  ["numbering", (b) => b.numberingResequence("#סימן[א]", 0), { text: "#סימן[א]", caret: 0, changed: 0 }],
  ["deferred", (b) => b.deferred("א", "scan"), { refs: [], defs: [], region: null }],
  ["tags", (b) => b.tags("#הערה[א]", 5, "containing"), { tag: null }],
  ["validity", (b) => b.validity({ size_pt: 12 }), { valid: true, refusals: [], spec_refusals: [] }],
  ["brackets", (b) => b.brackets("א [ב", "analyze"), { problems: [], edits: [], healed: "א [ב" }],
  ["headingedit", (b) => b.headingEdit("#כותרת2[א]", 2, "promote"), { edit: null }],
  ["narrowing", (b) => b.narrowing("#הערה[א]"), { span: { from: 0, to: 0 } }],
  ["styles", (b) => b.styles("#let עיצוב(תוכן) = עיצוב()"), { styles: [] }],
  ["format", (b) => b.format("#כותרת1[א]", "ksav", "markdown"), { text: "" }],
  ["listedit", (b) => b.listEdit("#רשימה(פריט[א],)", "at", { pos: 8 }), { list: null }],
  ["tableedit", (b) => b.tableEdit("#טבלה(עמודות: 2, תא[א])", "at", { pos: 3 }), { table: null }],
  ["structure", (b) => b.structure("#רשימה(פריט[א],)", 8), { structure: null }],
  ["commandedit", (b) => b.commandEdit("#הדגשה[א]", "entity-at", { pos: 3 }), { node: null }],
  ["noteflow", (b) => b.noteFlow("#הערה[א]", "at", { pos: 3 }), { note: null }],
  ["insertedit", (b) => b.insertEdit("#הדגשה[|]", "plan", { pos: 0 }), { result: null }],
  ["linked", (b) => b.linked({ op: "base-order", base: "#כותרת1[א]" }), { references: [], notes: [], headings: [] }],
  ["notes", (b) => b.notes({ doc: "a", text: "#הערה[x]" }), { length: 8, notes: [] }],
  ["docfile", (b) => b.docfile({ op: "read", text: "שלום" }), { wrapped: false, body: "שלום" }],
  // The engine's own envelope, not the shape the client hopes for. A registry is a
  // *list*, and the body's one shape is an object, so the list travels under its
  // own name (#228). This row used to answer `[]` — the empty array a healthy
  // engine never sends — and that is how the client, the engine and this file all
  // agreed on a wire that did not exist.
  ["commands", (b) => b.commands(), { commands: [{ he: "הדגשה" }] }],
  ["templates", (b) => b.templates(), { templates: [{ he: "מכתב" }] }],
  ["sefarim", (b) => b.sefarim(), { sefarim: [] }],
  ["inbox", (b) => b.inbox(), { inbox: [] }],
  ["mekoros", (b) => b.mekoros("דברי רש\"י"), { hits: [] }],
  ["mekoros", (b) => b.searchInGirsa("דברי רש\"י"), { opened: true }],
  ["linkify", (b) => b.linkify("טקסט"), { text: "טקסט" }],
  // The ordinary answer is `null` — the reader copied from a text editor — and
  // it is not a failure. The row drives the *service*, which is what this file
  // is about; what a `null` means to a paste is `main.ts`'s business.
  ["refresh", (b) => b.refresh("#מראה_מקום(מקור: \"girsa:x/1:1\")[שו״ע]"), { quotes: [] }],
  // Smart navigation (#66): the shelf's text for a typed reference. The row
  // drives the door, which is what this file asserts on every method.
  [
    "quote",
    (b) => b.quote("berachos 2a"),
    { form: "one", places: [], unread: [], ask: null, forms: { both: "", words: "", citation: "" } },
  ],
  ["clipboard-source", (b) => b.clipboardSource(), { markup: null }],
  // `told: false` is the ordinary answer — Girsa is not open — and is not a
  // failure. A save must never fail because the sibling application is closed.
  ["saved-here", (b) => b.savedHere("/tmp/shiur.ksav", "shiur"), { told: false }],
  // One service and eighteen operations, so the row drives the door rather than
  // each operation — the operations are held to the engine's own list by
  // `GitOp`, which is generated, and by `git.test.mjs`. What is being asserted
  // here is what every other row asserts: that this method reaches `/git` by
  // POST, on all three transports, and does not throw on the way.
  ["git", (b) => b.git("status", "C:/seforim/ברכות.ksav"), { ok: true, git: "2.54", root: null }],
  [
    "tex",
    (b) => b.tex("status"),
    { found: null, source: null, missing: [], fix: null, home: null, own: false, size_mb: 0, source_url: "", install: { state: "idle" } },
  ],
  // The engine's own PDF, or the source it hands its engine. The answer names
  // the engine and the policy, and its report is the capability gaps — empty
  // here, which is the ordinary answer for a document Typst prints whole.
  ["build", (b) => b.build("שלום", {}), { ok: true, engine: "typst", unprintable: "stop", report: [], files: [] }],
  // The TeX PDF door is separate from `/build` because only it starts LuaLaTeX
  // or ConTeXt (#324); the same method chooses it by the document's engine.
  ["build-tex", (b) => b.build("שלום", { engine: "latex" }), { ok: true, engine: "latex", unprintable: "stop", report: [], files: [] }],
  // The compatibility report (BACKENDS.md §2): what each engine prints of the
  // document, with no engine run. Every target answers it.
  [
    "report",
    (b) => b.report("שלום", {}),
    { portable: ["typst", "latex", "context"], engines: { typst: [], latex: [], context: [] } },
  ],
  // #482: a real Word package from the model, and the list of what Word has
  // no equivalent for.
  [
    "docx",
    (b) => b.docx("שלום", {}),
    {
      ok: true,
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      docx_base64: "",
      warnings: [],
    },
  ],
  // The other two office formats, written from the same document model.
  [
    "odt",
    (b) => b.odt("שלום", {}),
    {
      ok: true,
      mime: "application/vnd.oasis.opendocument.text",
      odt_base64: "",
      warnings: [],
    },
  ],
  [
    "epub",
    (b) => b.epub("שלום", {}),
    {
      ok: true,
      mime: "application/epub+zip",
      epub_base64: "",
      warnings: [],
    },
  ],
];

export async function run() {
  // ------------------------------------------------------- the HTTP build
  //
  // The URL is the assertion: these were twelve string literals in `api.ts`,
  // beside twelve more in `server.rs` and five in `vite.config.ts`.
  {
    const asked = [];
    const realFetch = globalThis.fetch;
    for (const [service, drive, body] of CALLS) {
      globalThis.fetch = async (url, init) => {
        asked.push({ service, url, method: init?.method ?? "GET" });
        return answer(body);
      };
      try {
        await drive(new HttpBackend());
      } catch (e) {
        ok(`http ${service} completes`, false, String(e));
      }
    }
    globalThis.fetch = realFetch;
    check("every HTTP call goes to a service the engine serves", asked.length, CALLS.length);
    for (const { service, url } of asked) {
      check(`http ${service} → ${SERVICE_PATH[service]}`, url, SERVICE_PATH[service]);
    }
    // And the **verb**, which this block asserted nothing about for as long as
    // it existed.
    //
    // "One registry" was true of the path and false of the method: `api.ts` took
    // the path from `SERVICE_PATH` and the verb from which of two private
    // helpers a call site happened to use — `ask` was hard-coded GET, `send` was
    // hard-coded POST. So `/inbox` moved to POST in `services.rs` for a stated
    // security reason, this file kept GETting it, and the check above went on
    // passing because the URL was still right. The server answered 404, the poll
    // swallows a failure by design, and the Girsa handoff was dead with both
    // ends correct. Found by a browser, in a console, at the first attempt.
    for (const { service, method } of asked) {
      check(`http ${service} is a ${SERVICE[service].method}`, method, SERVICE[service].method);
    }
  }

  // ---------------------------------------------------- the desktop build
  //
  // One command, and the service is an argument. Thirteen `#[tauri::command]`s
  // used to be listed twice each — once as a function and once in
  // `generate_handler!`, where forgetting the second is a runtime rejection.
  {
    const asked = [];
    for (const [service, drive, body] of CALLS) {
      const backend = new TauriBackend();
      backend.invoke = async (cmd, args) => {
        asked.push({ service, cmd, name: args?.name, input: args?.input });
        return JSON.stringify(body);
      };
      await drive(backend);
    }
    check("every desktop call is made", asked.length, CALLS.length);
    for (const a of asked) {
      check(`desktop ${a.service} goes through one command`, a.cmd, "ksav_call");
      check(`desktop ${a.service} names its service`, a.name, a.service);
      ok(`desktop ${a.service} names a service the engine has`, NAMES.has(a.name));
    }
    // The one that shared a service with a sibling: `searchInGirsa` had its own
    // Tauri command while the server answered it as a flag on `/mekoros`. One
    // service, two questions, and the flag is in the body where it always was.
    const search = asked.find((a) => a.input?.includes("\"search\":true"));
    ok("asking Girsa to search is the mekoros service with a flag", !!search);
  }

  // ------------------------------- the registry arrives as a list, not an object
  //
  // #228: `/commands` relayed a JSON array into an envelope whose one shape is an
  // object, was refused by the check that enforces it, and every build drew
  // "registries failed" instead of a ribbon. The rows above prove the request;
  // these prove what comes back, because the two halves failed silently and
  // independently — `Promise<CommandDef[]>` was satisfied by a cast over whatever
  // `ask` returned.
  {
    const engine = { ok: true, commands: [{ he: "הדגשה" }], templates: [{ he: "מכתב" }] };
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => answer(engine);
    const overHttp = new HttpBackend();
    const overHttpCommands = await overHttp.commands();
    const overHttpTemplates = await overHttp.templates();
    globalThis.fetch = realFetch;

    const desktop = new TauriBackend();
    desktop.invoke = async () => JSON.stringify(engine);
    const overDesktopCommands = await desktop.commands();

    const browser = new WasmBackend();
    browser.worker = {
      postMessage: (msg) => {
        browser.pending.get(msg.id)?.resolve(JSON.stringify(engine));
        browser.pending.delete(msg.id);
      },
      terminate: () => {},
    };
    const overWasmCommands = await browser.commands();

    for (const [where, got] of [
      ["over HTTP", overHttpCommands],
      ["over the desktop command", overDesktopCommands],
      ["in the browser", overWasmCommands],
    ]) {
      ok(
        `the registry reaches the client as a list, ${where}`,
        Array.isArray(got) && got[0]?.he === "הדגשה",
      );
    }
    ok(
      "…and the template registry the same way",
      Array.isArray(overHttpTemplates) && overHttpTemplates[0]?.he === "מכתב",
    );
    // The third list under a name: the Girsa queue. It was the one this test
    // found by walking the registry rather than by remembering it, and a `catch`
    // that returns `[]` is what kept it quiet.
    const realFetch2 = globalThis.fetch;
    globalThis.fetch = async () => answer({ ok: true, inbox: [{ id: "a1" }] });
    const arrivals = await new HttpBackend().inbox();
    globalThis.fetch = realFetch2;
    ok("the arrival queue reaches the client as a list too", Array.isArray(arrivals) && arrivals[0]?.id === "a1");
  }

  // ---------------------------------------- `jump` and the file it answers with
  //
  // The rows above drive every method and assert the **path, the verb and the
  // name** — the wire. Nothing asserted what came *back*, because for fifteen of
  // them there was nothing to assert: a request that completes is the whole
  // claim. `jump` is the exception, and it is the one where a silent loss is a
  // wrong answer rather than a missing one.
  //
  // `readSpot` returned `BodySpot` — `{line, column}` — while `jump.rs` answers
  // three keys and `wire.test.mjs`'s own seam row names all three in `Located`.
  // So the file was dropped *at the reader*, `jump()`'s declared return type was
  // the two-key shape, and `main.ts` could not have used it. Click a word that
  // came from `#כלול("פרק ב")` and the caret went to that line number **in the
  // parent** — a different sentence, placed without a word of complaint.
  //
  // Asserted through the three real transports rather than against `readSpot`,
  // which is module-private: what a writer gets is the answer after the reader,
  // and that is the thing that was wrong.
  for (const [what, engine, want] of [
    ["a line from an included chapter", { line: 2, column: 1, file: "פרק ב" }, { line: 2, column: 1, file: "פרק ב" }],
    ["a line of the sefer itself", { line: 12, column: 3, file: null }, { line: 12, column: 3, file: null }],
    // **No `file` at all**, which is not the same as `file: null`. The engine
    // sends `null` for the main document, but a backend that answered `{}` — the
    // miss `readSpot`'s own comment describes — must not produce `undefined`,
    // which is a third answer for a two-way question.
    ["no answer at all", {}, null],
  ]) {
    const spot = async (backend) => backend.jump("שלום", {}, { page: 0, x_pt: 1, y_pt: 1 });

    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => answer(engine);
    const overHttp = await spot(new HttpBackend());
    globalThis.fetch = realFetch;

    const desktop = new TauriBackend();
    desktop.invoke = async () => JSON.stringify(engine);
    const overTauri = await spot(desktop);

    const browser = new WasmBackend();
    browser.worker = {
      postMessage: (msg) => {
        browser.pending.get(msg.id)?.resolve(JSON.stringify(engine));
        browser.pending.delete(msg.id);
      },
      terminate: () => {},
    };
    const overWasm = await spot(browser);

    check(`${what}: over HTTP`, overHttp, want);
    check(`${what}: over the desktop command`, overTauri, want);
    check(`${what}: in the browser`, overWasm, want);
  }

  // The declaration itself, because the three answers above would also pass with
  // a reader that happened to keep `file` while the **type** still said two keys.
  // That was the original defect: `Located` was declared, unused, and correct,
  // while `jump()` promised `BodySpot`.
  {
    const api = readFileSync(path.join(HERE, "..", "src", "api.ts"), "utf8");
    ok(
      "jump declares it answers with Located, not the request's own shape",
      /jump\([^)]*\): Promise<Located \| null>/.test(api) &&
        !/jump\([^)]*\): Promise<BodySpot \| null>/.test(api),
      api.slice(api.indexOf("jump(body"), api.indexOf("jump(body") + 120),
    );
    // And `BodySpot` is the *request*. Saying so is cheap now and load-bearing
    // later: the two used to be the same interface, which is how a response lost
    // a field without anything noticing.
    ok(
      "…and BodySpot is the shape a request carries",
      /\/\*\* A place in the body that was sent[\s\S]{0,400}export interface BodySpot/.test(api),
    );
  }

  // ----------------------------------------------------- the browser build
  //
  // The worker takes a name and hands it to one wasm export. This is the build
  // where the drift actually shipped, so the assertion is the name on the wire.
  {
    const asked = [];
    for (const [service, drive, body] of CALLS) {
      const backend = new WasmBackend();
      // Injected rather than spawned: `spawn()` needs Vite's worker plugin, and
      // what is under test is the message, not the bundler.
      backend.worker = {
        postMessage: (msg) => {
          asked.push({ service, call: msg.call });
          backend.pending.get(msg.id)?.resolve(JSON.stringify(body));
          backend.pending.delete(msg.id);
        },
        terminate: () => {},
      };
      try {
        await drive(backend);
      } catch {
        // A native-only service in a tab. The `catch` used to carry a claim —
        // *"`WasmBackend` has no `Sources` half, so the three Girsa services
        // have no method here. That is the design."* — and it was false in
        // three ways at once: the methods **are** on the shared `ServiceClient`
        // base, so nothing threw and the catch was dead; nothing anywhere
        // asserted the absence it described; and it said *three* where the
        // registry has six. A test whose exemption comment states a mechanism
        // the code does not have is the same failure as a doc comment doing it,
        // and this one was guarding the seam.
        //
        // What is actually true is asserted below, from the generated table.
      }
    }
    for (const a of asked) {
      ok(`browser ${a.service} names a service the engine has`, NAMES.has(a.call));
      check(`browser ${a.service} names its service`, a.call, a.service);
    }
    const reached = new Set(asked.map((a) => a.call));
    const shareable = SERVICES.filter((s) => !s.nativeOnly).map((s) => s.name);
    for (const name of shareable) {
      ok(`browser build can reach ${name}`, reached.has(name));
    }
    // The bug, stated as a test: this is the service that was in three of the
    // four registries and missing from the fourth.
    ok("citation autocomplete is reachable in the offline build", reached.has("sefarim"));

    // …and the absence, which nothing asserted at all.
    //
    // `sourcesOf` tested `typeof s.inbox === "function"`, and `inbox` is defined
    // on the shared `ServiceClient` base — so it was **always** true and every
    // browser build claimed a Girsa half it cannot have. The sentence that tells
    // a reader why source-finding is unavailable in a tab sat unreached. It is
    // keyed on `SERVICE.inbox.nativeOnly` now, which is generated from
    // `services.rs`'s own `Reach` column.
    {
      const tab = new WasmBackend();
      check("a browser tab has no Girsa half", sourcesOf(tab), null);
      const nativeOnly = SERVICES.filter((s) => s.nativeOnly).map((s) => s.name);
      ok(`…and the registry says which services that is (${nativeOnly.length})`,
        nativeOnly.length >= 4, nativeOnly.join(", "));
      // The desktop and server builds still have one, or the check above would
      // be "nobody has a Girsa half", which is a different and equally wrong
      // claim.
      ok("the server build still has one", !!sourcesOf(new HttpBackend()));
    }

    // ------------------------------------------- the two-lane queue survives a death
    //
    // `call()` holds a background job while any foreground job is outstanding
    // and releases the lane when the counter reaches zero. `failAll` — reached
    // by the compile timeout and by `w.onerror` — used to reset that same
    // counter to zero **while the outstanding `finally` blocks were still owed
    // their decrement**, so each of them then decremented from zero. The counter
    // went negative and never came back: `foregroundPending > 0` false forever,
    // so nothing was ever held; `--this.foregroundPending === 0` false forever,
    // so the lane was never drained from the foreground side either.
    //
    // One worker death and the browser build was back to plain FIFO — which is
    // exactly what the 2026-08-18 perf audit (retired; `git show a1d2f3b:AUDIT-perf-and-blocking.md`) §B1 was written to end, *"a
    // background layout or the 1 Hz inbox poll in front of the compile the
    // writer was waiting for"*. Silently, and at the worst moment: a worker dies
    // because a document ran away, which is when the next compile matters most.
    //
    // Asserted as a property rather than as a scenario, because the property is
    // what makes the queue work: **the counter is never negative.**
    {
      const backend = new WasmBackend();
      // A worker that never answers, so the calls stay in flight and their
      // `finally` blocks unwind only when `failAll` rejects them.
      backend.worker = { postMessage: () => {}, terminate: () => {} };

      const inFlight = [
        backend.call("compile", "", {}).catch(() => "rejected"),
        backend.call("compile", "", {}).catch(() => "rejected"),
      ];
      check("two foreground calls are counted", backend.foregroundPending, 2);
      // `post` awaits `ensure()` before it registers anything, so the calls are
      // only reachable by `failAll` once that microtask has run. Killing the
      // worker before then would find an empty `pending` and prove nothing.
      await settle();
      check("and both have reached the worker", backend.pending.size, 2);

      backend.failAll(new Error("the worker died"));
      check("both are rejected", await Promise.all(inFlight), ["rejected", "rejected"]);
      ok(
        `the lane counter is not negative after a worker death (${backend.foregroundPending})`,
        backend.foregroundPending >= 0,
      );
      check("and it is back at zero", backend.foregroundPending, 0);

      // The property stated as the behaviour it buys: with the counter negative,
      // `foregroundPending > 0` was false forever, so a background job no longer
      // waited behind a foreground compile — the queue silently stopped being
      // one. A fresh foreground call on the same backend has to hold the lane
      // again.
      backend.worker = { postMessage: () => {}, terminate: () => {} };
      let started = false;
      const fg = backend.call("compile", "", {}).catch(() => {});
      const bg = backend
        .call("inbox", "", { background: true })
        .then(() => {
          started = true;
        })
        .catch(() => {
          started = true;
        });
      await settle();
      ok("a background job still waits behind a foreground compile", !started);
      check("the lane is held again after the death", backend.foregroundPending, 1);
      backend.failAll(new Error("and again"));
      await Promise.all([fg, bg]);
      check("and released again, exactly once", backend.foregroundPending, 0);
    }
  }

  // ------------------------------------------- what a timeout is allowed to say
  //
  // The browser kills the Worker to escape a runaway, and the compute dies with
  // it — so "was stopped" is true there. The engine and the desktop abandon a
  // layout and let it finish in the background, so that is the engine's
  // sentence. The desktop no longer carries a second race in TypeScript.
  {
    const api = readFileSync(path.join(APP, "src", "transports.ts"), "utf8");
    ok(
      "the browser has a distinct sentence for a compile it stopped",
      api.includes("COMPILE_TIMEOUT_MESSAGE") && api.includes("was stopped"),
    );
    notOk("the app has no second abandoned-compile race", api.includes("COMPILE_ABANDONED_MESSAGE"));
    const desktop = api.slice(api.indexOf("class TauriBackend"));
    ok(
      "the desktop leaves the deadline to the engine",
      !desktop.includes("Promise.race") && !desktop.includes("COMPILE_TIMEOUT_MESSAGE"),
    );
    ok("…and sends the deadline with the call", desktop.includes("deadlineMs"));
    ok("a worker death is a typed error", api.includes("class WorkerGoneError"));
    ok("and the compile path branches on the type", api.includes("e instanceof WorkerGoneError"));
    const code = api
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n");
    notOk("and no longer on the message", code.includes('message === "timeout"'));
  }

  // ------------------------------------- a panic in the wasm engine is not fatal to the editor
  //
  // A Rust panic aborts the wasm instance and poisons it — every later call on
  // the same module trapped with `unreachable`, so one bad document took every
  // later export with it. The worker now marks the reply fatal; the host throws
  // that worker away and tells the writer plainly, and the next request boots a
  // fresh module.
  {
    const { ENGINE_CRASHED_MESSAGE } = await import("../.tmp-test/diagnostics.mjs");
    const backend = new WasmBackend();
    let terminated = false;
    const first = {
      onmessage: null,
      onerror: null,
      sent: null,
      postMessage(m) {
        this.sent = m;
      },
      terminate() {
        terminated = true;
      },
    };
    backend.attach(first);
    const crashed = backend.call("words", "{}").catch((e) => e);
    await settle();
    const firstId = first.sent.id;
    first.onmessage({ data: { id: firstId, ok: false, error: "unreachable", fatal: true } });
    const err = await crashed;
    check("a trapped call rejects with the plain sentence", err.message, ENGINE_CRASHED_MESSAGE);
    check("the poisoned worker is terminated", terminated, true);
    check("and forgotten so the next call boots a fresh one", backend.worker, null);

    let spawned = 0;
    const second = {
      onmessage: null,
      onerror: null,
      sent: null,
      postMessage(m) {
        this.sent = m;
      },
      terminate() {},
    };
    backend.spawn = async () => {
      spawned++;
      return backend.attach(second);
    };
    const next = backend.call("words", "{}");
    await settle();
    check("the next request spawns a new worker", spawned, 1);
    const secondId = second.sent.id;
    second.onmessage({ data: { id: secondId, ok: true, output: "{}" } });
    check("and works", await next, "{}");

    // The worker side of the same contract: a trap is fatal, and a poisoned
    // module takes no more calls.
    const worker = await readFile(path.join(APP, "src", "wasm-worker.ts"), "utf8");
    ok("the worker marks a trapped call fatal", worker.includes("fatal: true"));
    ok("and stops taking calls on the poisoned module", worker.includes("poisoned"));
    ok("the plain sentence names the restart", ENGINE_CRASHED_MESSAGE.includes("restarted"));
  }

  // ----------------------------------------------- capabilities, not kind strings
  {
    const server = new HttpBackend();
    const tab = new WasmBackend();
    const desktop = new TauriBackend();
    check("the server has Girsa and a machine", [server.hasSources, server.hasMachine], [true, true]);
    check("the desktop does too", [desktop.hasSources, desktop.hasMachine, desktop.isDesktop], [true, true, true]);
    check("the browser has neither", [tab.hasSources, tab.hasMachine, tab.isDesktop], [false, false, false]);
    ok("only the browser has a background lane", tab.background && !server.background && !desktop.background);
    const inherited = ["inbox", "mekoros", "searchInGirsa", "linkify", "refresh", "quote", "savedHere", "clipboardSource"];
    check(
      "the browser inherits no Girsa method",
      inherited.filter((m) => typeof tab[m] === "function"),
      [],
    );
    ok("the server has them all", inherited.every((m) => typeof server[m] === "function"));
  }

  // --------------------------------------------- nobody re-spells the list
  //
  // A prohibition, swept over the files that used to carry copies. A regex can
  // enforce "any line of this shape is the bug" perfectly, and these three files
  // are exactly where the copies lived.
  {
    const api = await readFile(path.join(APP, "src", "transports.ts"), "utf8");
    const literals = [...api.matchAll(/fetch\(\s*(?:this\.base\s*\+\s*)?"\/\w+"/g)];
    check("transports.ts forms no URL of its own", literals.length, 0);

    const worker = await readFile(path.join(APP, "src", "wasm-worker.ts"), "utf8");
    ok("the worker dispatches through one export", worker.includes("engine.ksav_call("));
    check(
      "the worker keeps no table of engine functions",
      /engine\.ksav_(?!call)/.test(worker),
      false,
    );

    const vite = await readFile(path.join(APP, "vite.config.ts"), "utf8");
    ok("the dev proxy is built from the registry", vite.includes("SERVICES.map"));
    check("the dev proxy names no route of its own", /"\/\w+":\s*engine/.test(vite), false);
    // The policy was three strings and a comment claiming they were one. The
    // comment is gone; so is any way to write a fourth.
    check("no policy is spelled out in the config", vite.includes("default-src"), false);
  }

  // ------------------------------------ nor does the offline cache guess
  //
  // The fourth transport, and the one nobody counted: a service worker sitting
  // in front of all of them. It was cache-first for every same-origin GET that
  // was not a navigation, and `HttpBackend.ask` is a plain `fetch` GET — so on
  // `ksav serve` the worker cached `/inbox`, which is a queue that *drains when
  // it is read*. The first poll carrying a source from Girsa was replayed on
  // every poll after it, once a second, each one inserting that source into the
  // open document again.
  //
  // It is asserted here rather than in a file of its own because the bug was
  // not a caching bug. It was the same drift this whole file is the fence for:
  // a fifth place that had to know what a service is, and did not.
  {
    const { isCacheable, withinScope } = await import("../public/sw-cache.js");

    // Two hosts, one rule. `ksav serve` puts the engine at the origin root; a
    // project Pages site puts the whole app under `/ksav/`. The registry is
    // written in rooted paths, so a comparison that skipped this step would be
    // asking about the wrong string on one of the two — and it is the *Pages*
    // one where a worker is installed at all.
    check("at the root, a path is itself", withinScope("/inbox", "/"), "/inbox");
    check("under a subpath, the prefix comes off", withinScope("/ksav/inbox", "/ksav/"), "/inbox");
    check("assets too", withinScope("/ksav/assets/a.js", "/ksav/"), "/assets/a.js");
    check("the scope root is the app root", withinScope("/ksav/", "/ksav/"), "/");
    // A scope GitHub hands over without its trailing slash must not eat a
    // character off the path it is stripped from.
    check("a scope without its slash still works", withinScope("/ksav/inbox", "/ksav"), "/inbox");
    // And the composition, which is the thing that actually has to hold.
    check(
      "a service under a subpath is still refused",
      isCacheable(withinScope("/ksav/inbox", "/ksav/")),
      false,
    );
    ok(
      "an asset under a subpath is still cached",
      isCacheable(withinScope("/ksav/assets/index-a1b2.js", "/ksav/")),
    );

    // The bug, stated as a test. Every service, not just the one that hurt.
    for (const s of SERVICES) {
      check(`the cache refuses ${s.path}`, isCacheable(s.path), false);
    }
    // And the one that hurt, named, so a regression reads as itself.
    check("a drained queue is never replayed from cache", isCacheable("/inbox"), false);

    // The rule is closed by default: a service added to `services.rs` tomorrow
    // is refused before anybody edits the worker. This is that claim, driven
    // with a path that is in no registry anywhere.
    check("an unknown bare path is refused too", isCacheable("/not-a-service-yet"), false);
    check("a dot in a directory is not an extension", isCacheable("/v1.2/inbox"), false);

    // The second lock, driven on its own. Every path in the registry today is
    // a bare word, so the shape rule above refuses all of them and the registry
    // check never fires — verified by disabling it, which left every assertion
    // in this block green. So the registry is injected here, holding the one
    // shape that would slip past the shape rule: a service that looks like a
    // file. If the engine is ever given `/state.json`, this is what refuses it.
    check(
      "a service that looks like a file is refused by the registry",
      isCacheable("/state.json", new Set(["/state.json"])),
      false,
    );
    ok(
      "and the same path is cacheable when it is not a service",
      isCacheable("/state.json", new Set()),
    );

    // Which would be a worthless rule if it refused the assets as well — the
    // 9 MB wasm chunk is the entire reason there is a worker.
    ok("hashed assets are still cached", isCacheable("/assets/index-a1b2c3.js"));
    ok("the wasm module is still cached", isCacheable("/assets/ksav_wasm_bg-9f8e.wasm"));
    ok("the icon is still cached", isCacheable("/icons/icon-128.png"));
    ok("the manifest is still cached", isCacheable("/manifest.webmanifest"));

    // The worker's copy of the registry is generated, like the app's. A
    // hand-written list here would be the sixth place to forget a service.
    const sw = await readFile(path.join(APP, "public", "sw.js"), "utf8");
    ok("the worker imports the rule rather than restating it", sw.includes("./sw-cache.js"));
    check("the worker spells no service path of its own", /"\/(?:inbox|compile|spell)"/.test(sw), false);
    const rule = await readFile(path.join(APP, "public", "sw-cache.js"), "utf8");
    ok("the rule reads the generated registry", rule.includes("./sw-services.gen.js"));
    // A module worker, or the import above is a syntax error in the browser and
    // the whole worker fails to install.
    const mainTs = await readFile(path.join(APP, "src", "applifecycle.ts"), "utf8");
    ok("it is registered as a module worker", /register\([^)]*\{\s*type:\s*"module"\s*\}/s.test(mainTs));

    // The worker's URL is its identity, and its cache name comes from it.
    //
    // `?v=` used to carry the package version alone, which is right for a tag and
    // **blind to a rebuild without one** — which `deploy.yml` supports and which
    // is now the ordinary way the hosted site moves. Identical URL and identical
    // bytes means the browser installs nothing: no `skipWaiting`, no
    // `clients.claim`, and no `activate`, and `activate` is the only code that
    // deletes the caches of earlier builds. The first dispatch after v0.1.1
    // shipped a genuinely different app behind a byte-identical `sw.js`.
    //
    // So the fingerprint of the build has to be in the URL, beside the version.
    // Asserted on the registration rather than on the config that produces it,
    // because the registration is the thing the browser reads.
    // `+` here would decode to a space in `searchParams.get("v")` and name the
    // cache `ksav-0.1.1 1955…`. It works and it is not what the line says, so the
    // separator is part of the claim rather than punctuation.
    ok(
      "the fingerprint is separated by a dot, not a plus that decodes to a space",
      /CURRENT_VERSION\}\.\$\{__BUILD_ID__\}/.test(mainTs) &&
        !/CURRENT_VERSION\}\+/.test(mainTs),
    );
    ok(
      "the worker's URL carries this build's fingerprint, not only the version",
      /sw\.js\?v=\$\{update\.CURRENT_VERSION\}\.\$\{__BUILD_ID__\}/.test(mainTs),
    );
    // And the other end: `sw.js` takes its cache name from that same string, so
    // two builds are two caches and `activate` can tell them apart.
    ok(
      "the worker names its cache from the same query string",
      /searchParams\.get\("v"\)/.test(sw) && /`ksav-\$\{VERSION\}`/.test(sw),
    );
  }

  // ------------------------------------------------- and neither do the docs
  //
  // The README's API section was a fourth copy of the list, and it had the same
  // five routes the dev proxy had. Prose compiles no matter what it says, which
  // is exactly why it is worth one assertion.
  {
    const readme = await readFile(path.resolve(APP, "..", "README.md"), "utf8");
    for (const s of SERVICES) {
      ok(`the README documents ${s.path}`, readme.includes(`${s.method} ${s.path}`));
    }
  }

  // ------------------------------------------------------------ the policy
  {
    const policy = (await readFile(path.resolve(APP, "..", "policy", "csp.txt"), "utf8")).trim();
    ok("the policy is one line", !policy.includes("\n"));
    ok("the update check has somewhere to ask", policy.includes("https://api.github.com"));
    const conf = JSON.parse(
      await readFile(path.join(APP, "src-tauri", "tauri.conf.json"), "utf8"),
    );
    check("the desktop app delivers that policy", conf.app.security.csp, policy);

    // The third delivery, and the one that cannot carry everything.
    //
    // A `<meta>` CSP discards `frame-ancestors` — header-only by specification —
    // and Chrome prints a warning about it on every page load. The built HTML
    // carried it anyway for the life of the tag, so the app shipped a console
    // warning that was never false and never read. `metaPolicy` drops it here,
    // deliberately and in one place, instead of leaving the browser to do it
    // silently.
    //
    // Asserted from both ends: what is dropped is exactly the header-only set,
    // and what is kept is byte-for-byte the rest of the same policy. A filter
    // that quietly dropped `object-src` would pass a check that only looked for
    // the absence of `frame-ancestors`.
    const meta = metaPolicy(policy);
    const directives = (s) => s.split(";").map((d) => d.trim()).filter(Boolean);
    ok("the meta policy drops frame-ancestors", !meta.includes("frame-ancestors"));
    check(
      "…and drops nothing else",
      directives(policy).filter((d) => !directives(meta).includes(d)),
      directives(policy).filter((d) => HEADER_ONLY.some((n) => d.startsWith(n))),
    );
    ok(
      "the header still says it — this is a delivery limit, not a weaker policy",
      policy.includes("frame-ancestors 'none'"),
    );
    // The whole reason the list is a list: adding a header-only directive to
    // `csp.txt` must not silently start being dropped from two of three
    // deliveries without anybody deciding that.
    check("the header-only set is the documented one", HEADER_ONLY, [
      "frame-ancestors",
      "report-uri",
      "sandbox",
    ]);

    // Every file the installer is told to carry is a file.
    //
    // The class: **a path written in configuration, pointing at a file some
    // other change is free to rename.** `LICENSE` was renamed to `COPYRIGHT`
    // so GitHub's licence detector would stop reporting NOASSERTION, and the
    // links in the prose were updated with it — but `licenseFile` and one
    // resource here were not, and neither was the literal in
    // `documentation.test.mjs`. Nothing said so until the desktop bundle
    // failed in CI three minutes into a job, which is a slow and expensive way
    // to be told a filename is wrong.
    //
    // Resolved against `src-tauri/`, which is what Tauri does. A `*` is
    // checked as its directory holding something, since that is the whole
    // claim a glob makes.
    const bundleDir = path.join(APP, "src-tauri");
    const declared = [
      conf.bundle?.licenseFile,
      ...Object.keys(conf.bundle?.resources ?? {}),
      ...(Array.isArray(conf.bundle?.icon) ? conf.bundle.icon : []),
    ].filter(Boolean);
    ok("the installer is told to carry something", declared.length >= 4, `${declared.length}`);
    const missing = [];
    for (const rel of declared) {
      const full = path.resolve(bundleDir, rel);
      if (!rel.includes("*")) {
        if (!existsSync(full)) missing.push(rel);
        continue;
      }
      const dir = path.dirname(full);
      if (!existsSync(dir) || readdirSync(dir).length === 0) missing.push(rel);
    }
    check("and every one of them is on disk", missing, []);
  }

  // ------------------------------------------- and every door is in the list
  //
  // The claim `CALLS` makes about itself, made checkable.
  //
  // For as long as this file existed, "one row per method" rested on
  // `asked.length === CALLS.length` — a list compared to itself, which is true
  // of any list, including one that has quietly stopped covering half the
  // interface. That is `ONLY_AT_TOP` in a different file: a check that cannot
  // fail for the reason it is written under. `Backend` and `Sources` are the
  // contract, so they are what the rows are compared against.
  //
  // Read out of the declaration rather than off a prototype, because a
  // prototype also carries `send`, `ask`, `call`, `ensure`, `spawn` and
  // `failAll` — and telling those from the real methods would need an exemption
  // list, which is the mistake this assertion exists to stop.
  {
    const api = await readFile(path.join(APP, "src", "api.ts"), "utf8");
    const declared = new Set();
    for (const name of ["Backend", "Sources"]) {
      const at = api.indexOf(`export interface ${name} {`);
      ok(`interface ${name} was found`, at >= 0);
      const block = api.slice(at, api.indexOf("\n}", at));
      for (const m of block.matchAll(/^ {2}(\w+)\(/gm)) declared.add(m[1]);
    }
    // What the rows actually call, taken from the rows themselves: each driver
    // is `(b) => b.method(…)`, so the method is in its own source.
    const driven = new Set(CALLS.map(([, drive]) => /\bb\.(\w+)\(/.exec(String(drive))?.[1]));
    check(
      "every method of Backend and Sources is driven here",
      [...declared].filter((m) => !driven.has(m)),
      [],
    );
    check(
      "and nothing is driven that the interfaces do not declare",
      [...driven].filter((m) => !declared.has(m)),
      [],
    );
    ok("the interfaces were really read", declared.size > 10);
  }

  // ------------------------------------------------- the other direction
  //
  // Every row above drives a service the editor has a method for. The engine's
  // own list was nobody's question: a service `services.rs` declares that no row
  // reaches is either dead code or a feature built and never wired — and the
  // registry was written because exactly that had happened (`sefarim` reached the
  // wasm worker under a name it had no entry for, and citation autocomplete was
  // dead for a month, #228). Computed rather than remembered, so a new service
  // arrives with a client call or with this file red.
  {
    const asked = new Set(CALLS.map(([service]) => service));
    check(
      "every service the engine declares is asked for by a call row",
      Object.keys(SERVICE).filter((name) => !asked.has(name)),
      [],
    );
    check(
      "and no row names a service the engine does not have",
      [...asked].filter((name) => !SERVICE[name]),
      [],
    );
    ok("the service list was really read", Object.keys(SERVICE).length > 15);
  }

}
