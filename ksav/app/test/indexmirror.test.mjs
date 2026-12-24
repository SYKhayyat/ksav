import { ok, check } from "./harness.mjs";
import { EditorState } from "@codemirror/state";
import { mirrorNotes, mirrorWhenReady, engineArrived, editsOf, spansOf } from "../.tmp-test/indexmirror.mjs";
import { notesIn } from "../.tmp-test/notes.mjs";

// The editor's half of the engine's note index (#238): every change reaches the
// engine in order and in the right coordinates, and only an answer about the
// text on screen becomes the index `notesIn` reads.

/** An engine that keeps the text the way `noteindex.rs` does, and answers with
 *  one row naming the text it saw, so a test can tell whose answer landed. */
function fakeEngine({ failOn = () => false, lie = () => false } = {}) {
  const docs = new Map();
  const calls = [];
  return {
    docs,
    calls,
    async notes(req) {
      calls.push(req);
      if (failOn(req, calls.length)) throw new Error("the wire broke");
      if (req.close) {
        docs.delete(req.doc);
        return { length: 0, notes: [] };
      }
      let text = req.text ?? docs.get(req.doc);
      if (text === undefined) throw new Error(`no document ${req.doc}`);
      if (req.edit)
        text =
          text.slice(0, req.edit.from) +
          req.edit.insert +
          text.slice(req.edit.to);
      docs.set(req.doc, text);
      const length = lie(req) ? text.length + 1 : text.length;
      return { length, notes: [row(text)] };
    },
  };
}

const row = (text) => ({
  markerFrom: 0,
  markerTo: 1,
  // No `text`: the answer carries offsets, and the mirror slices (#325).
  bodyFrom: 0,
  bodyTo: text.length,
  hasBody: false,
  command: "הערה",
  depth: 0,
  series: "",
  deferred: null,
});

/** A view's update after `spec`s, each its own transaction. */
function step(state, ...specs) {
  const transactions = [];
  for (const spec of specs) {
    const tr = state.update(spec);
    transactions.push(tr);
    state = tr.state;
  }
  return {
    state,
    update: {
      docChanged: transactions.some((t) => t.docChanged),
      transactions,
      state,
    },
  };
}

const installed = (state) => notesIn(state.doc.toString())[0]?.text;

export async function run() {
  {
    const engine = fakeEngine();
    let state = EditorState.create({ doc: "שלום עולם" });
    const m = mirrorNotes(engine, state.doc, "a");
    await m.settled();
    check("opening sends the whole text", engine.calls[0], {
      doc: "a",
      text: "שלום עולם",
    });
    check(
      "and its answer is the index of that text",
      installed(state),
      "שלום עולם",
    );

    // Three changes in one transaction, given front to back in the old text's
    // coordinates: they only land right applied back to front.
    ({ state } = (() => {
      const r = step(state, {
        changes: [
          { from: 0, insert: "<" },
          { from: 4, to: 5, insert: "_" },
          { from: 9, insert: ">" },
        ],
      });
      m.update(r.update);
      return r;
    })());
    await m.settled();
    check(
      "a transaction of several changes leaves the engine's text the editor's",
      engine.docs.get("a"),
      state.doc.toString(),
    );
    check(
      "and the index installed is the new text's",
      installed(state),
      state.doc.toString(),
    );
    check("each change went as one edit", engine.calls.length, 4);

    // Two updates before either is answered: both reach the engine in order.
    const r1 = step(state, { changes: { from: 0, insert: "א" } });
    m.update(r1.update);
    const r2 = step(
      r1.state,
      { changes: { from: 1, insert: "ב" } },
      { changes: { from: 0, to: 1 } },
    );
    m.update(r2.update);
    state = r2.state;
    await m.settled();
    check(
      "updates sent back to back arrive in order",
      engine.docs.get("a"),
      state.doc.toString(),
    );
    check(
      "and the last answer is the one installed",
      installed(state),
      state.doc.toString(),
    );

    const before = engine.calls.length;
    m.update({ docChanged: false, transactions: [], state });
    await m.settled();
    check(
      "an update that changed nothing costs nothing",
      engine.calls.length,
      before,
    );

    m.close();
    m.update(step(state, { changes: { from: 0, insert: "x" } }).update);
    await m.settled();
    check(
      "closing forgets the document in the engine",
      engine.docs.has("a"),
      false,
    );
    check("and nothing is sent after it", engine.calls.at(-1), {
      doc: "a",
      close: true,
    });
  }

  {
    // An answer about a version the writer has typed past is not installed.
    let release;
    const gate = new Promise((r) => (release = r));
    const engine = fakeEngine();
    const slow = {
      notes: async (req) =>
        req.text ? (await gate, engine.notes(req)) : engine.notes(req),
    };
    const s0 = EditorState.create({ doc: "ישן" });
    const m = mirrorNotes(slow, s0.doc, "b");
    const r = step(s0, { changes: { from: 3, insert: " וחדש" } });
    m.update(r.update);
    release();
    await m.settled();
    check(
      "the current text's answer is installed",
      installed(r.state),
      "ישן וחדש",
    );
  }

  {
    // Letters typed while a request is out go as one edit, not one each (#325).
    let release;
    const gate = new Promise((r) => (release = r));
    const engine = fakeEngine();
    const slow = {
      notes: async (req) => (req.text ? (await gate, engine.notes(req)) : engine.notes(req)),
    };
    let state = EditorState.create({ doc: "abc" });
    const m = mirrorNotes(slow, state.doc, "typed");
    for (const [from, insert] of [[3, "d"], [4, "e"], [5, "f"]]) {
      const r = step(state, { changes: { from, insert } });
      m.update(r.update);
      state = r.state;
    }
    release();
    await m.settled();
    check("three keystrokes behind one request are one edit", engine.calls.slice(1), [
      { doc: "typed", edit: { from: 3, to: 3, insert: "def" } },
    ]);
    check("which leaves the engine's text the editor's", engine.docs.get("typed"), "abcdef");
  }

  {
    // A request that fails makes the next change start over with the whole text.
    const engine = fakeEngine({ failOn: (req) => req.edit?.insert === "!" });
    const s0 = EditorState.create({ doc: "abc" });
    const m = mirrorNotes(engine, s0.doc, "c");
    const r1 = step(s0, { changes: { from: 3, insert: "!" } });
    m.update(r1.update);
    await m.settled();
    const r2 = step(r1.state, { changes: { from: 0, insert: "-" } });
    m.update(r2.update);
    await m.settled();
    check(
      "after a failure the next change resends the text",
      engine.calls.at(-1),
      { doc: "c", text: "-abc!" },
    );
    check("and the index is right again", installed(r2.state), "-abc!");
  }

  {
    // An answer whose length is not the text's means the engine disagrees.
    let lying = true;
    const engine = fakeEngine({ lie: (req) => req.edit && lying });
    const s0 = EditorState.create({ doc: "abc" });
    const m = mirrorNotes(engine, s0.doc, "d");
    const r1 = step(s0, { changes: { from: 0, insert: "1" } });
    m.update(r1.update);
    await m.settled();
    ok(
      "an answer of the wrong length is not installed",
      installed(r1.state) !== "1abc" || notesIn("1abc").length !== 1,
    );
    // The mirror answers a disagreeing answer by asking for the whole text
    // again, so the index is right before the writer's next key.
    check(
      "and the mirror asks for the whole text again",
      engine.calls.some((c) => c.doc === "d" && c.text === "1abc"),
      true,
    );
    lying = false;
    const r2 = step(r1.state, { changes: { from: 0, insert: "2" } });
    m.update(r2.update);
    await m.settled();
    check("and the next change goes as an edit of the reopened text", engine.calls.at(-1), {
      doc: "d",
      edit: { from: 0, to: 0, insert: "2" },
    });
    check("and the engine has the text on screen", engine.docs.get("d"), "21abc");
  }

  {
    check(
      "edits come back to front",
      editsOf(
        EditorState.create({ doc: "abcd" }).update({
          changes: [
            { from: 1, insert: "x" },
            { from: 3, to: 4 },
          ],
        }).changes,
      ),
      [
        { from: 3, to: 4, insert: "" },
        { from: 1, to: 1, insert: "x" },
      ],
    );
    const wire = [
      { ...row("t"), deferred: { name: "n", defFrom: 1, defTo: 2 } },
    ];
    const spans = spansOf(wire, "t and more");
    check("rows become spans, their prose cut from the text", spans, [
      { ...wire[0], text: "t" },
    ]);
    ok(
      "sharing nothing with the wire",
      spans[0] !== wire[0] && spans[0].deferred !== wire[0].deferred,
    );
  }

  {
    // A reopened document: the engine arrives and nobody types (#480).
    const engine = fakeEngine();
    let ready = null;
    const m = mirrorWhenReady(() => ready, EditorState.create({ doc: "א" }).doc);
    ready = engine;
    engineArrived();
    engineArrived();
    await new Promise((r) => setTimeout(r, 0));
    check("the engine arriving opens the text, once, with nothing typed", engine.calls.map((c) => c.text), ["א"]);
    m.close();
  }

  {
    // The engine arrives after the editor: nothing is sent until it does, and
    // then the first change opens the document whole, as it is by then.
    const engine = fakeEngine();
    let ready = null;
    let state = EditorState.create({ doc: "א" });
    const m = mirrorWhenReady(() => ready, state.doc);
    let s1 = step(state, { changes: { from: 1, insert: "ב" } });
    m.update(s1.update);
    check("nothing is sent before there is an engine", engine.calls.length, 0);
    ready = engine;
    const s2 = step(s1.state, { selection: { anchor: 0 } });
    m.update(s2.update);
    check("a caret move does not start it", engine.calls.length, 0);
    const s3 = step(s2.state, { changes: { from: 2, insert: "ג" } });
    m.update(s3.update);
    await new Promise((r) => setTimeout(r, 0));
    check("the first change opens the text as it is then", engine.calls.map((c) => c.text), ["אבג"]);
    m.close();
    const s4 = step(s3.state, { changes: { from: 0, insert: "!" } });
    m.update(s4.update);
    await new Promise((r) => setTimeout(r, 0));
    check(
      "closing forgets it in the engine and sends nothing after",
      engine.calls.map((c) => Object.keys(c).filter((k) => k !== "doc").join()),
      ["text", "close"],
    );
  }

  {
    // Between the engine's answers a letter typed in prose carries the index
    // across (`shiftIndex`), so `notesIn` reads it instead of walking the text;
    // a `#` typed is not carried, and the walk answers as before.
    let release;
    const gate = new Promise((r) => (release = r));
    /** The one note of the fixture document, at the offsets the text gives it. */
    const rowsFor = (t) => {
      const from = t.indexOf("#הערה[");
      const close = t.indexOf("]", from);
      const bodyFrom = from + "#הערה[".length;
      return [{ from, to: close + 1, bodyFrom, bodyTo: close, hasBody: true, command: "הערה", depth: 0, series: "הערה", deferred: null }];
    };
    const engine = {
      texts: new Map(),
      async notes(req) {
        let text = req.text ?? this.texts.get(req.doc);
        if (req.edit)
          text = text.slice(0, req.edit.from) + req.edit.insert + text.slice(req.edit.to);
        this.texts.set(req.doc, text);
        if (!req.text) await gate;
        // Marked, so a test can tell the engine's rows from the carried ones.
        return {
          length: text.length,
          notes: rowsFor(text).map((n) => ({ ...n, engine: true })),
        };
      },
    };
    let state = EditorState.create({ doc: "פתח #הערה[גוף] סוף" });
    const m = mirrorNotes(engine, state.doc, "carry");
    await m.settled();
    const r1 = step(state, { changes: { from: 2, insert: "ו" } });
    m.update(r1.update);
    const text1 = r1.state.doc.toString();
    const carried = notesIn(text1);
    ok("a letter typed in prose carries the index", carried[0]?.engine === true);
    // `noteshift.test.mjs` holds the shift to its invariants over the corpus;
    // here, the note one letter further on, and its body as long as it was.
    const at = ([n]) => n && [n.from, n.to, n.bodyFrom, n.bodyTo, n.text];
    check("and it moved one letter on", at(carried), [5, 15, 11, 14, "גוף"]);
    const r2 = step(r1.state, { changes: { from: 0, insert: "#" } });
    m.update(r2.update);
    const text2 = r2.state.doc.toString();
    ok("a `#` typed is not carried", notesIn(text2)[0]?.engine === undefined);
    release();
    await m.settled();
    ok("the engine's answer still lands", notesIn(text2)[0]?.engine === true);
    check("for the text after the `#`", at(notesIn(text2)), [6, 16, 12, 15, "גוף"]);
  }
  {
    // Two tabs must not share a document name (#296): the default key carries
    // a per-page prefix, so the first editor of every page is not `editor:1`.
    const engine = fakeEngine();
    // A text no other test uses: `installIndex` keeps the last answer in a
    // module global, and `"שלום"` is `layouts.test.mjs`'s plain document.
    const state = EditorState.create({ doc: "בדיקת מפתח ייחודית" });
    const m = mirrorNotes(engine, state.doc);
    await m.settled();
    ok("the default document key is not the old per-page editor:1", engine.calls[0].doc !== "editor:1");
    ok("and it keeps the editor:N suffix", /^editor:[^:]+:\d+$/.test(engine.calls[0].doc));
    m.close();
  }


  {
    // Changed rows only (#443): the answer names the stretch of rows it
    // replaced, and the mirror shifts the kept tail by the text's length change.
    const docs = new Map();
    const calls = [];
    const row = (from, to, command = "הערה") => ({
      from,
      to,
      bodyFrom: from + 1,
      bodyTo: to,
      hasBody: true,
      command,
      depth: 0,
      series: "",
      deferred: null,
    });
    const deltaEngine = {
      async notes(req) {
        calls.push(req);
        if (req.close) {
          docs.delete(req.doc);
          return {};
        }
        if (req.text) {
          docs.set(req.doc, req.text);
          return { length: req.text.length, notes: [row(0, 2), row(6, 8)] };
        }
        const { from, to, insert } = req.edit;
        const text = docs.get(req.doc);
        const next = text.slice(0, from) + insert + text.slice(to);
        docs.set(req.doc, next);
        if (calls.filter((c) => c.edit).length === 1)
          return { length: next.length, from: 1, removed: 0, inserted: [row(from, from + insert.length, "הדגשה")] };
        return { length: next.length, from: 1, removed: 1, inserted: [row(from, from + 1)] };
      },
    };
    let state = EditorState.create({ doc: "אבגדהוזחטי" });
    const m = mirrorNotes(deltaEngine, state.doc, "delta");
    await m.settled();
    check("the whole opening answer is installed", notesIn("אבגדהוזחטי").map((n) => [n.from, n.to]), [[0, 2], [6, 8]]);

    ({ state } = (() => {
      const r = step(state, { changes: { from: 2, insert: "XY" } });
      m.update(r.update);
      return r;
    })());
    await m.settled();
    check(
      "a delta answer inserts its rows and the kept tail moves by the length change",
      notesIn(state.doc.toString()).map((n) => [n.from, n.to, n.text]),
      [[0, 2, "ב"], [2, 4, "Y"], [8, 10, "ח"]],
    );

    ({ state } = (() => {
      const r = step(state, { changes: { from: 4, to: 5 } });
      m.update(r.update);
      return r;
    })());
    await m.settled();
    check(
      "and a second delta removes a row and shifts the tail back",
      notesIn(state.doc.toString()).map((n) => [n.from, n.to, n.text]),
      [[0, 2, "ב"], [4, 5, ""], [7, 9, "ח"]],
    );
    m.close();
    await m.settled();
  }

}
