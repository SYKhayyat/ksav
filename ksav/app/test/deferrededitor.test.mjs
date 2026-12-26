// The one key, and what it does to the document.
//
// `deferred-editor.ts` is the editor half of `deferred.ts`: the org-mode `C-c C-c`
// that walks between a marker and its prose, the two commands that exile a note
// to the end and bring it back, and the linter over the three ways the pairing
// can be broken. `deferred.ts` has 228 assertions on the text transformations;
// this file had none on the half that *dispatches* them, because it was one of
// the nineteen modules missing from the runner's list.
//
// The distinction matters more here than anywhere else in the app. `deferred.ts`
// answers "what should the text become"; this module answers "what happened to
// the writer" — where the caret ended up, what the status bar said, and whether
// the key reported that it handled the event. A key that computes the right text
// and returns `false` is a key CodeMirror passes on to the next handler, and the
// document gets the edit *and* whatever the next binding does.

import { check, ok, notOk, fakeView, installChrome } from "./harness.mjs";
import { jumpDeferred, deferHere, recallHere, deferAll } from "../.tmp-test/deferred-editor.mjs";
import { scan } from "../.tmp-test/deferred.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import { stubNoteFlow } from "./fakenoteflow.mjs";

/** Where in `doc` the caret should sit — the offset just after `mark`. */
const at = (doc, mark) => doc.indexOf(mark) + mark.length;

const PAIR = `פתיחה#הערה_בשם("1") סוף.\n\n#גוף_הערה("1")[עיין שם]\n`;
const INLINE = `פתיחה#הערה[עיין שם] סוף.\n`;

const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

/** A stand-in for the engine's `deferred` service, answering from the scan. */
function stubDeferred() {
  const was = runtime.backend;
  runtime.setBackend({
    ...(was ?? {}),
    deferred: async (text, op, pos, name) => {
      const s = scan(text);
      if (op === "scan") return { refs: s.refs, defs: s.defs, region: s.region };
      const within = (from, to) => pos >= from && pos <= to;
      if (op === "jump") {
        const ref = s.refs.filter((r) => within(r.from, r.to)).sort((a, b) => b.from - a.from)[0];
        if (ref) {
          const def = s.defs.find((d) => d.name === ref.name);
          return {
            jump: def
              ? { kind: "toBody", pos: def.bodyFrom, name: ref.name }
              : { kind: "bodyMissing", name: ref.name, ref },
          };
        }
        const def = s.defs.filter((d) => within(d.from, d.to)).sort((a, b) => b.from - a.from)[0];
        if (def) {
          const marker = s.refs.find((r) => r.name === def.name);
          return {
            jump: marker
              ? { kind: "toMarker", pos: marker.from, name: def.name }
              : { kind: "markerMissing", name: def.name, def },
          };
        }
        return { jump: null };
      }
      if (op === "anchor") {
        const ref = s.refs.filter((r) => within(r.from, r.to)).sort((a, b) => b.from - a.from)[0];
        const def = s.defs.filter((d) => within(d.from, d.to)).sort((a, b) => b.from - a.from)[0];
        if (def && !ref && pos >= def.bodyFrom && pos <= def.bodyTo) return { anchor: null };
        const target = ref ? s.defs.find((d) => d.name === ref.name) : def;
        return { anchor: target && target.bodyTo > target.bodyFrom ? target.bodyFrom : null };
      }
      if (op === "body") {
        const d = s.defs.find((x) => x.name === name);
        return { body: d ? text.slice(d.bodyFrom, d.bodyTo) : null };
      }
      return {};
    },
  });
  return { restore: () => runtime.setBackend(was) };
}

export async function run() {
  const chrome = installChrome();
  const deferred = stubDeferred();
  const flow = stubNoteFlow();
  try {
  // ------------------------------------------------ walking between the halves

  {
    // Caret on the marker: the key takes you to the prose.
    const v = fakeView(PAIR, at(PAIR, `#הערה_בשם("1"`));
    const handled = jumpDeferred(v);
    ok("the key reports that it handled the event", handled);
    await settle();
    ok(
      "and the caret is now inside the body",
      v.caret() > PAIR.indexOf("#גוף_הערה"),
    );
    check("the document is untouched by a jump", v.text(), PAIR);
    ok("and the writer is told which note they went to", chrome.status().includes("1"));
  }

  {
    // And back again, from the body to the marker.
    const v = fakeView(PAIR, at(PAIR, `#גוף_הערה("1")[עיין`));
    ok("the return trip is handled too", jumpDeferred(v));
    await settle();
    ok("and lands on the marker", v.caret() <= PAIR.indexOf("סוף"));
  }

  {
    // A marker whose prose has not been written yet: the line is written rather
    // than an error being reported. This is the behaviour the module's own
    // comment says is the entire reason anybody tolerates footnotes this way.
    const doc = `פתיחה#הערה_בשם("7") סוף.\n`;
    const v = fakeView(doc, at(doc, `#הערה_בשם("7"`));
    ok("a missing body is written, not complained about", jumpDeferred(v));
    await settle();
    ok("the definition now exists", v.text().includes(`#גוף_הערה("7")`));
    ok(
      "and the caret is in it, ready to type",
      v.caret() > v.text().indexOf(`#גוף_הערה("7")`),
    );
  }

  {
    // Nowhere in particular: the key declines, and says so. Returning `true`
    // here would swallow the keystroke from every binding below it.
    const v = fakeView("סתם טקסט בלי שום הערה.\n", 4);
    chrome.clear();
    notOk("the key declines when there is nothing under the caret", jumpDeferred(v));
    ok("but says why rather than doing nothing visible", chrome.status().length > 0);
    check("and leaves the document alone", v.text(), "סתם טקסט בלי שום הערה.\n");
  }

  {
    // A body nothing points at. The module's comment is explicit that only the
    // writer knows where the marker belongs, so it must *not* invent one.
    const doc = `טקסט רגיל.\n#גוף_הערה("9")[יתומה]\n`;
    const v = fakeView(doc, at(doc, `#גוף_הערה("9")[יתו`));
    chrome.clear();
    ok("an orphan body is reported", jumpDeferred(v));
    await settle();
    check("as a warning — it is a real defect in the document", chrome.statusClass(), "warn");
    check("and no marker is invented for it", v.text(), doc);
  }

  {
    // A jump for a text the writer has typed past must not be applied to the
    // text that replaced it: the offsets are about the old document.
    const doc = `פתיחה#הערה_בשם("9") סוף.\n`;
    const v = fakeView(doc, at(doc, `#הערה_בשם("9"`));
    ok("the key is handled while the engine answer is out", jumpDeferred(v));
    v.dispatch({ changes: { from: 0, to: 0, insert: "X" } });
    await settle();
    ok("the answer for the old text did not overwrite the new one", v.text().startsWith("X"), v.text());
    check("and no body was written into the edited document", /#גוף_הערה\("9"\)/.test(v.text()), false);
  }

  // ------------------------------------------------ exile and recall

  {
    const v = fakeView(INLINE, at(INLINE, "#הערה[עיין"));
    ok("an inline note can be exiled", deferHere(v));
    await settle();
    ok("a marker is left behind", /#הערה_בשם\(/.test(v.text()));
    ok("and the prose has moved to a definition", /#גוף_הערה\(/.test(v.text()));
    notOk("the inline form is gone", /#הערה\[/.test(v.text()));

    // The round trip is the real assertion: exile then recall is the identity,
    // and it is the property that would break silently under a bad offset.
    const back = fakeView(v.text(), v.text().indexOf("#הערה_בשם") + 3);
    ok("and it comes back", recallHere(back));
    await settle();
    ok("as an inline note again", /#הערה\[עיין שם\]/.test(back.text()));
    notOk("with no definition left over", /#גוף_הערה/.test(back.text()));
  }

  {
    // Recall where there is nothing deferred: declines, no edit.
    const v = fakeView(INLINE, 2);
    notOk("recall declines when there is nothing to recall", recallHere(v));
    check("and changes nothing", v.text(), INLINE);
  }

  {
    // `deferHere` in ordinary prose starts a new note rather than refusing —
    // "leave a marker here and put me where the prose goes."
    const doc = "פתיחה אמצע סוף.\n";
    const v = fakeView(doc, 6);
    ok("a new deferred note can be started from nothing", deferHere(v));
    await settle();
    ok("with a marker at the caret", v.text().includes("#הערה_בשם("));
    ok("and a body to type into", v.text().includes("#גוף_הערה("));
  }

  {
    // Language: an English document must not have Hebrew written into it. This
    // is the defect §9a fixed on the notes-pane axis, asserted here on the
    // insertion axis, because the module takes the language as an argument and
    // nothing checked that it uses it.
    const doc = "Opening middle end.\n";
    const v = fakeView(doc, 8);
    ok("a note can be started in an English document", deferHere(v, "en"));
    notOk("and nothing Hebrew was written into it", /[א-ת]/.test(v.text()));
  }

  // ------------------------------------------------ all of them at once

  {
    const doc = `א#הערה[ראשונה] ב#הערה[שנייה] ג#הערה[שלישית].\n`;
    const v = fakeView(doc, 0);
    ok("every inline note can be exiled at once", deferAll(v));
    await settle();
    check("three markers", (v.text().match(/#הערה_בשם\(/g) ?? []).length, 3);
    check("three bodies", (v.text().match(/#גוף_הערה\(/g) ?? []).length, 3);
    ok("and the count is reported to the writer", chrome.status().includes("3"));

    // The notes pane seeing the same three notes before and after is the
    // engine's question now (#443): `engine/tests/note_oracle.rs` holds an
    // inline note and its deferred spelling to the same rows (command, depth,
    // prose, stream), and a deferred note's row is the marker's. What this
    // file owns is the rewrite itself, asserted above: three markers, three
    // bodies.
  }

  {
    // Nothing to move: declines rather than reporting a move of zero.
    const v = fakeView(PAIR, 0);
    notOk("deferring all declines when nothing is inline", deferAll(v));
    check("and rewrites nothing", v.text(), PAIR);
  }
  } finally {
    flow.restore();
    deferred.restore();
    chrome.restore();
  }
}
