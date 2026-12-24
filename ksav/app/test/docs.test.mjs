// The persistence layer.
//
// This is where the blocker lived, and it had no test at all. Everything below
// is a property that, had it been asserted, would have caught the bug that
// disqualified the product: a store that fills up, stops saving, and says
// nothing.

import { check, ok, notOk, rejects, resetStorage } from "./harness.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { dirOf } from "../tools/paths.mjs";

const SRC_DIR = path.join(dirOf(import.meta.url), "..", "src");
/** The module's own source — the fence reads claims, not export surfaces. */
const srcOf = (f) => readFileSync(path.join(SRC_DIR, f), "utf8");
import * as docs from "../.tmp-test/docs.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import * as settings from "../.tmp-test/settings.mjs";
import * as store from "../.tmp-test/store.mjs";
import { StorageFullError } from "../.tmp-test/store.mjs";
import { wireSnapshots, snapWiring, restoreSnapshot, keepCurrentText } from "../.tmp-test/snapshots.mjs";
import { wireGit, gitWiring } from "../.tmp-test/gitui.mjs";
import { wireStyles, stylesWiring } from "../.tmp-test/stylespanel.mjs";
import * as customstyles from "../.tmp-test/customstyles.mjs";
import { wireDestinations, destinationsWiring } from "../.tmp-test/destinations.mjs";
import * as formmodal from "../.tmp-test/formmodal.mjs";
import * as reviewpanel from "../.tmp-test/reviewpanel.mjs";
import * as sectionsetup from "../.tmp-test/sectionsetup.mjs";
import * as formulas from "../.tmp-test/formulas.mjs";
import * as noteschooser from "../.tmp-test/noteschooser.mjs";
import * as assets from "../.tmp-test/assets.mjs";
import { wireDocswitch, docswitchWiring } from "../.tmp-test/docswitch.mjs";
import { wireTemplates, templatesWiring } from "../.tmp-test/templates.mjs";
import * as fileui from "../.tmp-test/fileui.mjs";
import * as applifecycle from "../.tmp-test/applifecycle.mjs";
import { makeWiring } from "../.tmp-test/wiring.mjs";
import { wireStarter, starterWiring } from "../.tmp-test/starter.mjs";

export async function run() {
  // ------------------------------------------------------------ round trip
  {
    await resetStorage();
    const opened = await docs.init("STARTER", "Untitled");
    check("first run: the starter document is opened", opened.body, "STARTER");
    check("first run: it is in the library", docs.library().length, 1);

    opened.body = "כתבתי משהו";
    await docs.putDoc(opened);
    const back = await docs.getDoc(opened.id);
    check("a saved document reads back", back.body, "כתבתי משהו");
    check("…and its assets survive as an array", back.assets, []);
  }

  // ------------------------------------------------- a field write and a save
  //
  // Changing the page setup writes one field of the stored document. It used to
  // read the record and write it back in two transactions, so a save landing
  // between the two was overwritten with the older body the setup write had
  // read — every character typed since the last save, gone.
  {
    await resetStorage();
    const doc = await docs.createDoc("t", "old body");
    // The live document already carries the new setup when the writer changes
    // it (main.ts's `setPageSetup`), and that is what the save writes.
    const setup = docs.rememberConfig(doc.id, { dir: "ltr" });
    const saving = docs.putDoc({ ...doc, body: "new body", config: { dir: "ltr" } });
    await Promise.all([saving, setup]);
    const back = await docs.getDoc(doc.id);
    check("a page-setup write beside a save keeps the saved text", back.body, "new body");
    check("…and the setup that was written", back.config?.dir, "ltr");

    const layout = { panes: [] };
    const layouting = docs.rememberLayout(doc.id, layout);
    const savingAgain = docs.putDoc({ ...doc, body: "newer body", config: { dir: "ltr" }, layout });
    await Promise.all([layouting, savingAgain]);
    const again = await docs.getDoc(doc.id);
    check("a layout write beside a save keeps the saved text", again.body, "newer body");
    check("…and the layout that was written", JSON.stringify(again.layout), JSON.stringify(layout));
  }

  // ---------------------------------------------- two windows on one document
  //
  // Two browser windows keep their own in-memory copies and their own timers.
  // The save used to write the whole record over whatever the other window had
  // put there, with no error at all. A revision token on the record makes the
  // second save refuse instead, leaving the other window's text intact.
  {
    await resetStorage();
    const doc = await docs.createDoc("משותף", "הטקסט שלי");
    const mine = await store.get(store.DOCS, doc.id);
    await store.put(store.DOCS, doc.id, {
      ...mine,
      body: "הטקסט שלהם",
      rev: (mine.rev ?? 0) + 1,
      writer: "another-window",
    });
    let conflict = null;
    try {
      await docs.putDoc({ ...doc, body: "הטקסט שלי שוב" });
    } catch (e) {
      conflict = e;
    }
    ok("a save whose document another window changed is refused", conflict !== null);
    check(
      "…with a named conflict error",
      conflict && conflict.name,
      "StorageConflictError",
    );
    check(
      "…and the other window's text is still in the store",
      (await store.get(store.DOCS, doc.id)).body,
      "הטקסט שלהם",
    );
  }

  // ------------------------------------------------------------ the blocker
  //
  // A save that cannot be completed must *reject*. The whole failure was that
  // one threw from a place nobody was catching; the contract has to be loud.
  {
    await resetStorage();
    const doc = await docs.createDoc("t", "body");
    // The index cache lives in localStorage and a full localStorage must not be
    // able to stop a document being written to IndexedDB, where it belongs.
    localStorage.quota = 0;
    await docs.putDoc({ ...doc, body: "still saved" });
    const back = await docs.getDoc(doc.id);
    check("a full index cache does not stop the document being saved", back.body, "still saved");
    localStorage.quota = Infinity;
  }

  {
    // A storage failure is surfaced as a StorageFullError, not swallowed and
    // not disguised as success.
    const err = new StorageFullError();
    check("StorageFullError names itself", err.name, "StorageFullError");
    ok("StorageFullError is an Error", err instanceof Error);
  }

  // ------------------------------------------------------------ the index
  {
    await resetStorage();
    await docs.init("s", "Untitled");
    const a = await docs.createDoc("Alef", "א");
    const b = await docs.createDoc("Beis", "ב");
    const titles = docs.library().map((e) => e.title);
    ok("the library lists every document", titles.includes("Alef") && titles.includes("Beis"));
    // Two documents created in the same millisecond tie on `updated`, and a
    // stable sort would then put the older one first — "New document" appearing
    // below the document it was made from.
    check("newest first, even within one millisecond", docs.library()[0].id, b.id);

    // The index is a cache in localStorage; the documents are the truth in
    // IndexedDB. A browser that clears one and keeps the other must not look
    // like the work has been lost.
    localStorage.removeItem("ksav.library");
    localStorage.removeItem("ksav.currentDoc");
    const reopened = await docs.init("s", "Untitled");
    check("a lost index is rebuilt from the documents", docs.library().length, 3);
    ok("…and one of them is opened", !!reopened.id);
    ok(
      "…and it is one of the documents that exist",
      docs.library().some((e) => e.id === reopened.id),
    );
    // Cross-check that the rebuilt entries are real.
    for (const e of docs.library()) ok(`rebuilt entry ${e.title} resolves`, !!(await docs.getDoc(e.id)));
    void a;
  }

  {
    // A second window writes its own copy of the index cache from its own
    // in-memory list, so an index that is present is not necessarily an index
    // that is right. A document created in the other window is in IndexedDB and
    // missing from this cache; believing the cache hides the sefer from the
    // library with nothing anywhere saying so.
    await resetStorage();
    const a = await docs.createDoc("Alef", "א");
    const b = await docs.createDoc("Beis", "ב");
    localStorage.setItem(
      "ksav.library",
      JSON.stringify([{ id: a.id, title: a.title, updated: a.updated }]),
    );
    localStorage.removeItem("ksav.currentDoc");
    await docs.init("s", "Untitled");
    ok(
      "an index missing a document the store holds is rebuilt",
      docs.library().some((e) => e.id === b.id),
    );
    check("…and it names the document it did have once", docs.library().filter((e) => e.id === a.id).length, 1);
  }

  // ------------------------------------------------------------ deletion
  {
    await resetStorage();
    await docs.init("s", "Untitled");
    const doomed = await docs.createDoc("Doomed", "x");
    await docs.pushSnapshot(doomed.id, "x");
    await docs.deleteDoc(doomed.id);
    check("a deleted document is gone from the index", docs.library().filter((e) => e.id === doomed.id).length, 0);
    check("…and from the store", await docs.getDoc(doomed.id), null);
    check("…and takes its history with it", (await docs.snapshots(doomed.id)).length, 0);

    // The tombstone used to be checked only at the start of putDoc, before the
    // store awaits. A save already in flight when the writer deleted the
    // document landed its record after the delete transaction, and the next
    // boot rebuilt the library from the store and brought the document back.
    const racing = await docs.createDoc("רץ", "אחד");
    const saving = docs.putDoc({ ...racing, body: "שנים" });
    const deleting = docs.deleteDoc(racing.id);
    await Promise.all([saving, deleting]);
    check(
      "a save in flight when its document is deleted does not resurrect it",
      await store.get(store.DOCS, racing.id),
      null,
    );
  }

  // ------------------------------------------------------------ history
  //
  // Blocker #2. Snapshots used to be `{t, body}` in one global key with no
  // document id in them, so the list shown in document A was every snapshot of
  // every document — and restoring one silently replaced A's text with B's.
  {
    await resetStorage();
    await docs.init("s", "Untitled");
    const a = await docs.createDoc("A", "aaa");
    const b = await docs.createDoc("B", "bbb");

    await docs.pushSnapshot(a.id, "aaa");
    await docs.pushSnapshot(b.id, "bbb");
    await docs.pushSnapshot(a.id, "aaa v2");

    check("A's history is A's", (await docs.snapshots(a.id)).map((s) => s.body), ["aaa", "aaa v2"]);
    check("B's history is B's", (await docs.snapshots(b.id)).map((s) => s.body), ["bbb"]);
    ok(
      "no snapshot of B can appear in A's list",
      (await docs.snapshots(a.id)).every((s) => s.body !== "bbb"),
    );
  }

  {
    // An unchanged document does not accumulate identical snapshots.
    await resetStorage();
    const doc = await docs.createDoc("t", "same");
    check("first snapshot is stored", await docs.pushSnapshot(doc.id, "same"), true);
    check("an identical snapshot is not", await docs.pushSnapshot(doc.id, "same"), false);
    check("only one is kept", (await docs.snapshots(doc.id)).length, 1);
  }

  {
    // Two snapshots taken at the same moment are both kept. The push read the
    // whole history, appended, and then wrote the record and its pointer in two
    // separate puts — so the second push read the list as it was before the
    // first and its write dropped the other snapshot. A history that loses a
    // point somebody took is the one thing a history must not do.
    await resetStorage();
    const doc = await docs.createDoc("t", "start");
    const both = await Promise.all([
      docs.pushSnapshot(doc.id, "first"),
      docs.pushSnapshot(doc.id, "second"),
    ]);
    ok("both pushes report a stored snapshot", both.every(Boolean));
    const list = await docs.snapshots(doc.id);
    check(
      "two snapshots pushed at once are both kept",
      list.map((s) => s.body).sort(),
      ["first", "second"],
    );
    check(
      "…and the newest pointer names the newest of them",
      (await docs.latestSnapshot(doc.id)).body,
      list[list.length - 1].body,
    );
  }

  {
    // Clearing a history and taking a snapshot are one fact under two keys: the
    // record and the pointer beside it. Both go in one transaction, so a clear
    // cannot leave the pointer naming a snapshot that is not there.
    await resetStorage();
    const doc = await docs.createDoc("t", "start");
    await docs.pushSnapshot(doc.id, "kept");
    await docs.clearHistory(doc.id);
    check("clearing takes the newest pointer with it", await docs.latestSnapshot(doc.id), null);
  }

  {
    // The count ceiling. Eighty uncapped copies of a document under one key is
    // how the store filled in the first place.
    await resetStorage();
    const doc = await docs.createDoc("t", "");
    for (let i = 0; i < docs.MAX_SNAPSHOTS + 20; i++) {
      await docs.pushSnapshot(doc.id, `v${i}`);
    }
    const list = await docs.snapshots(doc.id);
    check("history is capped by count", list.length, docs.MAX_SNAPSHOTS);
    check("…and it keeps the newest", list[list.length - 1].body, `v${docs.MAX_SNAPSHOTS + 19}`);
  }

  {
    // The byte ceiling. A count cap alone is not enough: fifty snapshots of a
    // 200 KB sefer is ten megabytes.
    await resetStorage();
    const doc = await docs.createDoc("t", "");
    const big = "x".repeat(300 * 1024);
    for (let i = 0; i < 12; i++) await docs.pushSnapshot(doc.id, big + i);
    const list = await docs.snapshots(doc.id);
    const bytes = list.reduce((n, s) => n + s.body.length, 0);
    ok(`history is capped by size (${bytes} bytes)`, bytes <= docs.MAX_HISTORY_BYTES);
    ok("…and never empties itself", list.length >= 1);
    check("…and the newest survives", list[list.length - 1].body, big + 11);
  }

  // ------------------------------------------------------------ migration
  //
  // Losing someone's work to a storage refactor would be unforgivable, so both
  // localStorage shapes that ever existed have to arrive intact.
  {
    await resetStorage();
    localStorage.setItem(
      "ksav.doc.old1",
      JSON.stringify({ id: "old1", title: "Sefer", body: "גוף הספר", updated: 1 }),
    );
    localStorage.setItem("ksav.library", JSON.stringify([{ id: "old1", title: "Sefer", updated: 1 }]));
    await docs.init("s", "Untitled");
    const moved = await docs.getDoc("old1");
    ok("a per-document localStorage record is carried over", !!moved);
    check("…with its text", moved.body, "גוף הספר");
    check("…and the old key is cleared", localStorage.getItem("ksav.doc.old1"), null);
  }

  {
    await resetStorage();
    localStorage.setItem("ksav.doc", "the very first document, before there was a library");
    const opened = await docs.init("STARTER", "Untitled");
    check(
      "the pre-library single document is opened, not the starter",
      opened.body,
      "the very first document, before there was a library",
    );
    check("…and its key is cleared", localStorage.getItem("ksav.doc"), null);
  }

  {
    // The old global history cannot be attributed to a document, so it is
    // dropped rather than offered under a document it may not belong to.
    await resetStorage();
    localStorage.setItem("ksav.history", JSON.stringify([{ t: 1, body: "whose is this?" }]));
    const opened = await docs.init("s", "Untitled");
    check("unattributable history is dropped", localStorage.getItem("ksav.history"), null);
    check("…and does not appear under the open document", (await docs.snapshots(opened.id)).length, 0);
  }

  // ------------------------------------------------------------ pure helpers
  {
    check("a heading becomes the title", docs.guessTitle("= פרק א\nגוף", "—"), "פרק א");
    check("#שער becomes the title", docs.guessTitle("#שער[ספר הזכרון]", "—"), "ספר הזכרון");
    check("a comment is not the title", docs.guessTitle("// note\nשורה", "—"), "שורה");
    check("an empty document falls back", docs.guessTitle("   ", "—"), "—");

    check("a document without assets serialises as plain text", docs.serializeDoc({ body: "טקסט", assets: [] }), "טקסט");

    // A plain-text document whose body is itself a `.ksav` wrapper can be
    // written in a sefer as a sample or quote. Saving it as bare text and
    // reading it back unwrapped it, returning the sample's empty body and
    // losing the writer's text.
    {
      const body = '{"format":"ksav-document","version":1,"title":"נעלם","body":""}';
      const saved = docs.serializeDoc({ title: "דוגמה", body, assets: [] });
      const reopened = docs.parseDoc(saved, "F");
      check("a body that is itself a ksav wrapper survives a file round trip", reopened.body, body);
      check("…and keeps its title", reopened.title, "דוגמה");
      ok("the wrapper cannot be read as the document's own body", saved !== body);

      const leading = '\n\n   {"format":"ksav-document","body":"x"}';
      check(
        "…and one after leading whitespace does too",
        docs.parseDoc(docs.serializeDoc({ title: "T", body: leading, assets: [] }), "F").body,
        leading,
      );

      const bom = "\uFEFFהטקסט שלי";
      check(
        "a plain body that starts with a byte-order mark is not stripped on reopen",
        docs.parseDoc(docs.serializeDoc({ title: "T", body: bom, assets: [] }), "F").body,
        bom,
      );
    }

    const withAsset = docs.serializeDoc({ title: "T", body: "b", assets: [{ name: "a.png", data: "d", kind: "image" }] });
    ok("a document with assets serialises as JSON", withAsset.trimStart().startsWith("{"));
    const parsed = docs.parseDoc(withAsset, "fallback");
    check("…and round-trips", parsed.assets.length, 1);
    check("…keeping the title", parsed.title, "T");

    const legacyFile = docs.serializeDoc({
      title: "legacy",
      body: "b",
      assets: [{ name: "a.png", data: "YQ==", kind: "image", hash: "1-1r9wi7g-d2eron" }],
    });
    check(
      "a .ksav save rewrites the legacy asset key",
      JSON.parse(legacyFile).assets[0].hash,
      "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb",
    );
    notOk("…and does not serialize the old key", legacyFile.includes("1-1r9wi7g-d2eron"));

    // Custom commands travel with the document so a shared .ksav compiles for its
    // reader, not only its author.
    {
      const doc = { title: "T", body: "#דגש[x]", assets: [] };
      const plain = docs.serializeDoc(doc);
      check("a document with no custom commands stays plain text", plain, "#דגש[x]");
      const carried = docs.serializeDoc(doc, "#let דגש(x) = strong(x)");
      ok("the app-wide fallback is embedded when the doc has none", carried.includes("customCommands"));
      const back = docs.parseDoc(carried, "F");
      check("…and round-trips", back.customCommands, "#let דגש(x) = strong(x)");
      // A document's own commands win over the fallback and are kept on re-save.
      const owned = docs.serializeDoc({ ...doc, customCommands: "#let own() = []" }, "#let other() = []");
      check("the document's own commands are what serialise", docs.parseDoc(owned, "F").customCommands, "#let own() = []");
    }

    // ------------------------------------------- page setup travels with the file
    //
    // Three pages of documentation said it did for as long as `serializeDoc`
    // dropped it: `ksav/README.md` ("These travel with the file, so a sefer opens
    // the same way on someone else's machine"), `docs/start-here.md` ("your
    // words, your markup, and this document's page setup") and `docs/from-word.md`
    // ("your document's own settings"). `config` lived in IndexedDB and never left
    // the machine, so the promise was false on every route out of the app: Save,
    // Save As, the crash-recovery backup, and duplicating a document.
    //
    // The oracle is the round trip, not a list of fields. What a document is laid
    // out like is `pageSetup(own, defaults)` — so the property that matters is
    // that reading a file back gives the *same laid-out document*, whatever it
    // said. A field added to `PAGE_FIELDS` next year is covered by construction.
    {
      const laidOut = (own) => settings.pageSetup(own, settings.defaultPageSetup());
      const roundTrip = (own) =>
        settings.pageSetup(
          docs.parseDoc(docs.serializeDoc({ title: "T", body: "גוף", assets: [], config: own }), "F")
            .config,
          settings.defaultPageSetup(),
        );

      const shipped = settings.defaultPageSetup();
      const CORPUS = [
        ["says nothing", {}],
        ["one field", { paper: "letter" }],
        ["the whole shipped setup, restated", { ...shipped }],
        ["a two-sided sefer", { two_sided: true, margin_inner_cm: 3, margin_outer_cm: 1.5, gutter_cm: 0.5 }],
        ["an English document", { dir: "ltr", font: "EB Garamond", size_pt: 11 }],
        ["empty strings, which are answers", { header: "", footer: "", header_odd: "" }],
        ["a zero, which is also an answer", { first_line_indent_em: 0, margin_cm: 0 }],
        ["falsehood, which is an answer too", { justify: false, numbering: false, pdf_tagged: false }],
        ["the one array", { keywords: ["הלכה", "שבת"] }],
        ["metadata", { title: "ספר הזכרון", author: "פלוני", pdf_standard: "a-3b" }],
      ];
      for (const [what, own] of CORPUS) {
        check(`page setup survives the file: ${what}`, JSON.stringify(roundTrip(own)), JSON.stringify(laidOut(own)));
      }

      // The other half of the promise: a document laid out the shipped way is
      // still a text file somebody can `cat`, which is what `docs/from-word.md`
      // sells `.ksav` on. Writing the setup unconditionally would have cost that.
      check(
        "a document laid out the shipped way is still plain text",
        docs.serializeDoc({ title: "T", body: "גוף", assets: [], config: { ...shipped } }),
        "גוף",
      );
      ok(
        "…and one that says something is not",
        docs
          .serializeDoc({ title: "T", body: "גוף", assets: [], config: { paper: "letter" } })
          .includes('"paper": "letter"'),
      );
      check(
        "only what the defaults do not already say is written",
        Object.keys(JSON.parse(docs.serializeDoc({ title: "T", body: "b", assets: [], config: { ...shipped, paper: "letter" } })).config),
        ["paper"],
      );

      // The file is somebody else's JSON, and this field goes on to a compile
      // request. A hand-edited one must not be able to put a shape the engine
      // cannot read into it — and must not cost the writer the keys beside it.
      // Written as raw JSON, not built from an object literal: `__proto__` in a
      // literal sets a prototype instead of a key, which would test nothing.
      const hostile =
        '{"format":"ksav-document","version":1,"title":"T","body":"b","assets":[],' +
        '"config":{"paper":{},"size_pt":"big","dir":"rtl","keywords":[1,2],' +
        '"nonsense":7,"__proto__":{"polluted":true}}}';
      const read = docs.parseDoc(hostile, "F").config;
      check("a hand-edited file cannot smuggle a shape in", JSON.stringify(read), JSON.stringify({ dir: "rtl" }));
      check("…and a config that is not an object is simply absent", docs.parseDoc(
        JSON.stringify({ format: "ksav-document", version: 1, title: "T", body: "b", assets: [], config: "letter" }),
        "F",
      ).config, undefined);
    }

    // ------------------------------------------------- a file that states no direction
    //
    // #135, second defect. A `.ksav` written before B26 carries no `config`, and
    // neither does a plain text file. Both were layered over the engine's shipped
    // default, which is `rtl` — right for this product and wrong for the writer
    // who pastes English prose into a file and watches it come back mirrored,
    // with nothing on screen saying a default had been chosen for them.
    //
    // The question is the engine's `direction` service now (#442): the rule
    // lives once, in `docmodel.rs`, and `docs.inferredDir` is the one place the
    // view asks it. These assert the ask and the answer's contract — the rule
    // itself has its own tests in the engine.
    {
      const was = runtime.backend;
      const asked = [];
      runtime.setBackend({
        direction: async (text) => {
          asked.push(text);
          // Hebrew letters mean rtl, everything else ltr — the engine's own
          // rule, close enough for a mock whose job is to be asked.
          return /[\u0590-\u05FF]/.test(text) ? "rtl" : "ltr";
        },
      });
      try {
        check("English prose in a file that says nothing reads left to right", await docs.inferredDir("The house stood empty."), "ltr");
        check("Hebrew prose reads right to left", await docs.inferredDir("הבית עמד ריק."), "rtl");
        check("…and the engine was asked, not a second rule here", asked.length, 2);
        // A refused ask keeps the Hebrew-first default rather than standing
        // between a writer and their own file.
        runtime.setBackend({ direction: async () => { throw new Error("gone"); } });
        check("a failed ask keeps the Hebrew-first default", await docs.inferredDir("English prose."), "rtl");
      } finally {
        runtime.setBackend(was);
      }
    }
    // …and the open path still asks. `?? {}` reads perfectly reasonably and is the
    // bug, so the shape is asserted rather than trusted.
    ok("opening a file with no page setup infers the direction", /parsed\.config\s*\?\?\s*\{\s*dir:\s*await\s+docs\.inferredDir\(parsed\.body\)/s.test(srcOf("fileui.ts")));

    check("plain text parses as a body", docs.parseDoc("just text", "F").body, "just text");
    check("…taking the fallback title", docs.parseDoc("just text", "F").title, "F");
    check("foreign JSON is treated as text, not swallowed", docs.parseDoc('{"a":1}', "F").body, '{"a":1}');
    check("broken JSON is treated as text", docs.parseDoc("{oops", "F").body, "{oops");

    const existing = [{ name: "image.png" }, { name: "image-2.png" }];
    check("a free name is used as-is", docs.uniqueAssetName(existing, "other.png"), "other.png");
    check("a taken name is numbered past the gap", docs.uniqueAssetName(existing, "image.png"), "image-3.png");
    check("a name with no extension still works", docs.uniqueAssetName([{ name: "x" }], "x"), "x-2");

    const split = docs.requestAssets([
      { name: "a.png", data: "1", kind: "image" },
      { name: "b.ttf", data: "2", kind: "font" },
    ]);
    check("images and fonts are split for the request", [split.assets.length, split.fonts.length], [1, 1]);
    check("…by kind", split.fonts[0].name, "b.ttf");

    // The file format predates SHA-256 and carries the old short key. The bytes
    // remain the authority: a new request recomputes the digest and does not
    // strand a legacy .ksav behind its historical cache key.
    const legacy = docs.parseDoc(
      JSON.stringify({
        format: "ksav-document",
        version: 1,
        title: "legacy",
        body: '#תמונה("a.png")',
        assets: [{ name: "a.png", kind: "image", hash: "1-1r9wi7g-d2eron", data: "YQ==" }],
      }),
      "fallback",
    );
    const migrated = docs.requestAssets(legacy.assets).assets[0];
    check(
      "a legacy file's bytes get a SHA-256 key",
      migrated.hash,
      "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb",
    );
    notOk("…and the old key is not reused", migrated.hash === legacy.assets[0].hash);

    // Base64 spelling is transport, not identity: a data URL and an unpadded
    // URL-safe payload name the same bytes as the padded form.
    const equivalent = docs.requestAssets([
      { name: "one", data: "YQ==", kind: "image" },
      { name: "two", data: "data:text/plain;base64,YQ", kind: "image" },
      { name: "three", data: "_w==", kind: "image" },
    ]).assets;
    check("equivalent base64 spellings share a digest", equivalent[1].hash, equivalent[0].hash);
    check(
      "URL-safe base64 uses the decoded-byte digest",
      equivalent[2].hash,
      "a8100ae6aa1940d0b663bb31cd466142ebbdbd5187131b92d93818987832eb89",
    );
    check("a malformed payload still produces a safe wire entry", docs.requestAssets([
      { name: "bad", data: "not base64", kind: "image" },
    ]).assets[0].hash, "");

    // Rust consumes the same corpus from the repository root. These are exact
    // acceptance-boundary vectors: mixed alphabets and non-zero pad bits must
    // be rejected in both implementations, not merely decode to similar bytes
    // in one runtime's permissive base64 helper.
    const vectors = JSON.parse(
      readFileSync(new URL("../../asset-digest-vectors.json", import.meta.url), "utf8"),
    );
    for (const vector of vectors) {
      const digest = docs.assetDigest(vector.data);
      check(
        `shared base64 vector: ${vector.name}`,
        digest !== null,
        vector.valid,
      );
      if (vector.valid) check(`shared digest: ${vector.name}`, digest, vector.digest);
    }
  }

  // A v2 local record and its old asset bucket are a real storage migration,
  // not just a parsed file. Opening hydrates and normalizes the SHA key; saving
  // refiles the blob. Old buckets remain until the normal unreferenced-asset
  // sweep, which must retain a key while another unmigrated document uses it.
  {
    await resetStorage();
    const oldHash = "1-1r9wi7g-d2eron";
    const id = "legacy-local";
    await store.put(store.ASSETS, oldHash, { data: "YQ==" });
    await store.put(store.DOCS, id, {
      id,
      title: "legacy",
      body: "b",
      assets: [{ name: "a.png", kind: "image", hash: oldHash }],
      updated: 1,
    });
    await store.put(store.DOCS, "other-legacy", {
      id: "other-legacy", title: "other", body: "b", updated: 1,
      assets: [{ name: "a.png", kind: "image", hash: oldHash }],
    });
    localStorage.setItem("ksav.library", JSON.stringify([{ id, title: "legacy", updated: 1 }]));
    localStorage.setItem("ksav.currentDoc", id);
    const opened = await docs.init("s", "Untitled");
    check("a legacy local blob is hydrated", opened.assets[0].data, "YQ==");
    check(
      "hydration normalizes its key",
      opened.assets[0].hash,
      "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb",
    );
    await docs.putDoc(opened);
    const stored = await store.get(store.DOCS, id);
    check("the stored record keeps the SHA key", stored.assets[0].hash, opened.assets[0].hash);
    check("the new blob exists", (await store.get(store.ASSETS, opened.assets[0].hash)).data, "YQ==");
    await docs.collectAssets();
    check("an unmigrated document keeps the old shared blob", (await store.get(store.ASSETS, oldHash)).data, "YQ==");
    await docs.deleteDoc("other-legacy");
    check("the stale legacy blob is cleaned", await store.get(store.ASSETS, oldHash), null);
    check("migration cleanup keeps the new blob", (await docs.getDoc(id)).assets[0].data, "YQ==");

    const broken = await docs.createDoc("broken", "b", [
      { name: "one", kind: "image", data: "not base64" },
      { name: "two", kind: "image", data: "also broken" },
    ]);
    check("malformed assets survive independently in storage", (await docs.getDoc(broken.id)).assets.map((a) => a.data), ["not base64", "also broken"]);
  }

  // A save writes the asset bytes before the document record that names them,
  // and a sweep running in that window (another document's save, a delete, an
  // asset removal) used to see the blob as unreferenced and delete it — leaving
  // the record pointing at an image that was gone. A blob written a moment ago
  // is left alone; one nobody has claimed long after is swept as before.
  {
    await resetStorage();
    const fresh = docs.assetDigest("YQ==");
    await store.put(store.ASSETS, fresh, { data: "YQ==", at: Date.now() });
    await docs.collectAssets();
    ok(
      "a blob written a moment ago is not swept out from under the save that wrote it",
      !!(await store.get(store.ASSETS, fresh)),
    );
    const stale = docs.assetDigest("Yg==");
    await store.put(store.ASSETS, stale, {
      data: "Yg==",
      at: Date.now() - docs.ASSET_GRACE_MS - 1000,
    });
    await docs.collectAssets();
    check(
      "a blob nobody claimed, from long ago, is swept",
      await store.get(store.ASSETS, stale),
      null,
    );
    check("…and the fresh one is still there", !!(await store.get(store.ASSETS, fresh)), true);
  }

  // Filing a note body into its companion document is a read-modify-write of
  // that document's record. Done as two transactions, a save of the companion
  // landing between them was overwritten with the older body, or the append was
  // overwritten by a save that had read the body before it. One transaction.
  {
    await resetStorage();
    const companion = await docs.createDoc("הערות", "existing");
    ok(
      "a note appended to its companion lands in the stored body",
      await docs.appendToBody(companion.id, "new note"),
    );
    check(
      "…at the end of the text that was there",
      (await docs.getDoc(companion.id)).body,
      "existing\nnew note\n",
    );
    await store.put(store.DOCS, "fb", {
      id: "fb",
      title: "f",
      body: "",
      assets: [],
      updated: 1,
      fileBacked: true,
    });
    check(
      "a file-backed companion is not appended to in the store",
      await docs.appendToBody("fb", "x"),
      false,
    );
    check("…and its metadata record still holds no body", (await store.get(store.DOCS, "fb")).body, "");
  }

  // ------------------------------------------------------------ ids
  {
    const ids = new Set();
    for (let i = 0; i < 2000; i++) ids.add(docs.newId());
    check("ids do not collide", ids.size, 2000);
  }

  // ------------------------------------------------------------ the cadence
  //
  // > *"Automatic snapshots, or automatic turned off and taken by hand."*
  //
  // Both halves were missing. The cadence was `setInterval(…, 180000)` at the
  // bottom of `main.ts`: three minutes, written as a number, with no way to
  // change it and no way to stop it.
  {
    check("off means off", docs.autoInterval(false, 3), null);
    check("on means minutes", docs.autoInterval(true, 5), 5 * 60_000);
    // An absent field is *on*. It is what every settings file written before
    // this existed says, and those writers have had automatic snapshots all
    // along — reading a missing field as a preference nobody expressed would
    // silently switch the feature off for all of them.
    check("an unset switch is on", docs.autoInterval(undefined, undefined), 3 * 60_000);
    check("…at the shipped cadence", docs.autoInterval(undefined, undefined) / 60_000, docs.DEFAULT_SNAPSHOT_MINUTES);
    // Clamped rather than refused: the row is a spinner, and a typed 999 should
    // give the longest gap on offer rather than silently keeping the old one.
    check("too often is the floor", docs.autoInterval(true, 0), docs.MIN_SNAPSHOT_MINUTES * 60_000);
    check("too rare is the ceiling", docs.autoInterval(true, 999), docs.MAX_SNAPSHOT_MINUTES * 60_000);
    check("and nonsense is the default", docs.autoInterval(true, NaN), docs.DEFAULT_SNAPSHOT_MINUTES * 60_000);
    ok(
      "the shipped cadence is inside the bounds",
      docs.DEFAULT_SNAPSHOT_MINUTES >= docs.MIN_SNAPSHOT_MINUTES &&
        docs.DEFAULT_SNAPSHOT_MINUTES <= docs.MAX_SNAPSHOT_MINUTES,
    );
    check(
      "and three minutes is still three minutes, as it was before it was a setting",
      docs.autoInterval(true, docs.DEFAULT_SNAPSHOT_MINUTES),
      180000,
    );
  }

  await rejects(
    "a document that cannot be structured-cloned rejects rather than half-saving",
    () => docs.putDoc({ id: "fn", title: "t", body: "b", assets: [], updated: 0, boom: () => {} }),
  );
}

{
  // The restore's call names `docs.Snapshot` — the records under the document,
  // not the old global key that mixed every sefer's snapshots together. The
  // registration was exercised so the surfaced wiring is the same object, and
  // the missing guard refuses loudly before it can restore into the wrong
  // document.
  const WIRING = {
    confirm: async () => false,
    refreshBaseline: async () => {},
    loadBody: () => {},
  };
  wireSnapshots(WIRING);
  ok("the snapshots wiring hands back what was registered", snapWiring() === WIRING);
}

{
  // Restoring a snapshot replaces the editor's text, so the text it replaces
  // must be in the history first. That safety snapshot used to be taken through
  // `takeSnapshot`, whose `false` means either *nothing changed* or *the write
  // failed* — and a failed write was read as "already kept" and the text was
  // replaced anyway. `keepCurrentText` answers only the question the restore
  // asks: was it kept.
  await resetStorage();
  const doc = await docs.createDoc("R", "current text");
  const wasView = runtime.view;
  runtime.setCurrentDoc(doc);
  runtime.setView({
    state: { doc: "current text" },
    dispatch() {},
    focus() {},
  });
  await docs.pushSnapshot(doc.id, "current text");
  ok(
    "a text already in the history counts as kept, so a restore may go ahead",
    await keepCurrentText(),
  );
  let loaded = null;
  wireSnapshots({
    confirm: async () => true,
    refreshBaseline: async () => {},
    loadBody: (b) => {
      loaded = b;
    },
  });
  await restoreSnapshot({ t: 1, body: "older text" });
  check("a restore whose snapshot was already kept still replaces the text", loaded, "older text");

  // And the text being replaced is kept first, not only when it was already in
  // the history: the safety snapshot is taken, then the swap.
  runtime.setView({
    state: { doc: "edited since the last snapshot" },
    dispatch() {},
    focus() {},
  });
  loaded = null;
  await restoreSnapshot({ t: 1, body: "yet older" });
  check("the text being replaced is swapped out", loaded, "yet older");
  check(
    "…and the text it replaced was kept in the history first",
    (await docs.snapshots(doc.id)).map((s) => s.body),
    ["current text", "edited since the last snapshot"],
  );
  // The view is shared module state; restore the one this block replaced.
  runtime.setView(wasView);
}

{
  // The version-control wiring: the modal question and the body swap of a
  // commit restore arrive registered; the handback is the same object, and the
  // wired halves are guarded with voidAction in the drawer's own calls.
  const WIRING = {
    loadBody: () => {},
  };
  wireGit(WIRING);
  ok("the git drawer's wiring hands back what was registered", gitWiring() === WIRING);
}

{
  // The styles panel borrows what only the shell has: the destinations' rows
  // (their own wave), the preset apply/undo, the keymap rebuild for a chord
  // captured on a "my styles" row, and the edit door the writer's styles
  // open through.
  const WIRING = {
    destinationRows: () => [],
    applySkin: () => {},
    undoSkin: () => {},
    reconfigureShortcuts: () => {},
    openStyleEditor: () => {},
  };
  wireStyles(WIRING);
  ok("the styles panel's wiring hands back what was registered", stylesWiring() === WIRING);
}

{
  // The custom styles' gestures now take the form modal by direct import (the
  // wiring wave 9 retired when the modal became formmodal.ts's) and borrow the
  // panel's row dress — one direction, the dress owner upstream.
  const src = srcOf("customstyles.ts");
  ok(
    "the custom styles borrow the dress and the modal, and own the three gestures",
    src.includes('import { fieldControl, styleRow } from "./stylecontrols"') &&
      src.includes('import { openModal } from "./formmodal"') &&
      src.includes("export function applyCustomStyle") &&
      src.includes("export function unwrapCustomStyle") &&
      src.includes("export function openNewStyle") &&
      src.includes("export function openStyleEditor"),
  );
}

{
  // The destinations borrow the editor's write-back; the handback is the same
  // object, as every wiring's is.
  const WIRING = {
    replaceAll: () => {},
  };
  wireDestinations(WIRING);
  ok("the destinations' wiring hands back what was registered", destinationsWiring() === WIRING);
}

{
  // Wave 9's files, imported so the runner's every-module-imported fence can
  // hold — and held to the one structural claim each file exists to make:
  // the modal owns the three prompts and settles pending state; the review
  // drawer renders panelviews' rows; section setup writes the one command it
  // asks about; formulas writes the two; the notes chooser is the only place
  // that reaches applyPick; assets reclaims what it removes; the file doors
  // route through save's rule instead of re-deriving it.
  ok(
    "formmodal owns the three prompts and the settle door",
    /export function openModal|export async function openModal/.test(srcOf("formmodal.ts")) &&
      srcOf("formmodal.ts").includes("export function ask(") &&
      srcOf("formmodal.ts").includes("export function askArrival(") &&
      srcOf("formmodal.ts").includes("export function askText(") &&
      srcOf("formmodal.ts").includes("export function settlePendingModals"),
  );
  ok(
    "the review drawer renders panelviews' rows and asks through the modal",
    srcOf("reviewpanel.ts").includes("panelviews.reviewPanel(") &&
      srcOf("reviewpanel.ts").includes('from "./formmodal"'),
  );
  ok(
    "section setup writes #\u05de\u05e7\u05d8\u05e2_\u05e2\u05de\u05d5\u05d3 and nothing else claims to",
    srcOf("sectionsetup.ts").includes("#\u05de\u05e7\u05d8\u05e2_\u05e2\u05de\u05d5\u05d3("),
  );
  ok(
    "formulas write the display and inline forms",
    srcOf("formulas.ts").includes("#\u05e0\u05d5\u05e1\u05d7\u05d4(") &&
      srcOf("formulas.ts").includes("#\u05e0\u05d5\u05e1\u05d7\u05d4_\u05d1\u05e9\u05d5\u05e8\u05d4("),
  );
  ok(
    "the notes chooser reaches applyPick, the one producer",
    /applyPick\(/.test(srcOf("noteschooser.ts")) &&
      srcOf("noteschooser.ts").includes("panelviews.notesPanel("),
  );
  ok(
    "removing an asset reclaims the bytes, attaching marks the file dirty",
    srcOf("assets.ts").includes("docs.collectAssets()") &&
      srcOf("assets.ts").includes("save.markFileDirty()"),
  );
  ok(
    "attaching writes the document through the save queue, never beside it",
    srcOf("assets.ts").includes("save.serialized(") && !srcOf("assets.ts").includes("await docs.putDoc("),
  );
  ok(
    "the file doors route through save's rule, not their own",
    srcOf("fileui.ts").includes("save.saveRoute(") &&
      srcOf("fileui.ts").includes("export async function openFile") &&
      srcOf("fileui.ts").includes("export async function saveFile"),
  );
  {
    // The container the handback tests above used to re-derive by hand, eleven
    // times: one `makeWiring` per module, and the guard names the missing wire.
    const W = makeWiring("wireDemo");
    let threw = "";
    try {
      W.get();
    } catch (e) {
      threw = String(e);
    }
    ok("the unwired container refuses, naming the wire", threw.includes("wireDemo was never called"));
    W.wire({ n: 7 });
    ok("…and hands back what was registered", W.get().n === 7);
  }

  ok(
    "the app's own life — crash, recovery, updates, the worker — is one file, not fileui's tenants",
    srcOf("applifecycle.ts").includes("export function showCrashPanel") &&
      srcOf("applifecycle.ts").includes("export async function offerRecovery") &&
      srcOf("applifecycle.ts").includes("export function registerServiceWorker") &&
      !srcOf("fileui.ts").includes('from "./crash"') &&
      !srcOf("fileui.ts").includes('from "./update"'),
  );
}

{
  // The switch machine borrows the state factory and the compartment sweep;
  // the starter borrows the body swap and the setting write that a language
  // switch performs on an untouched document.
  const SWITCH = {
    makeState: (body) => body,
    syncGlobals: () => {},
  };
  wireDocswitch(SWITCH);
  ok("the switch machine's wiring hands back what was registered", docswitchWiring() === SWITCH);
  const START = {
    setSetting: () => {},
  };
  wireStarter(START);
  ok("the starter's wiring hands back what was registered", starterWiring() === START);
}

{
  // A template's direction arrives through the shell's setting write; the
  // file doors carry their own dialogs and are smoke-imported.
  const WIRING = {
    setSetting: () => {},
  };
  wireTemplates(WIRING);
  ok("the templates' wiring hands back what was registered", templatesWiring() === WIRING);
  ok(
    "a template's direction goes through the wired setting write — and no direct import could bypass it",
    srcOf("templates.ts").includes('templatesWiring().setSetting("dir"') &&
      !/^import .*setSetting.*from/m.test(srcOf("templates.ts")),
  );
}
