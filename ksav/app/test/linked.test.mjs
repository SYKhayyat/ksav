// Linked commentary (#64): the app's half of the sort.
//
// The engine owns the ordering (`engine/src/linked.rs` and its own tests). What
// is asserted here is the half a writer reaches: the request the editor sends,
// the declaration the interweave flag writes into the source, the undo entry it
// becomes, and what the status line says afterwards.
//
// The engine's answers are stubbed so the test needs no server. A stub that
// answers from the same corpus the engine's resolving test uses keeps the two
// halves honest about the shape of the reply.

import { check, ok, notOk, fakeView, installChrome } from "./harness.mjs";
import {
  INTERWEAVE,
  interweaveDefault,
  linkedEdit,
  linkedTransaction,
  notePlan,
  previewSort,
  rememberInterweave,
  sortCommentary,
  sortDocument,
  withDeclaration,
} from "../.tmp-test/linked.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import { settings } from "../.tmp-test/settings.mjs";

const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

const DECL_RESERVE = `#ערוץ("פירוש", מקור: "הערה", מיקום: "רגל")`;
const DECL_APPEND = `#ערוץ("פירוש", מקור: "הערה", מיקום: "סוף")`;

/**
 * A stand-in for the engine's `linked` service.
 *
 * It records every request so the test can assert what the editor asked, and
 * answers with the shape `linked.rs` answers with.
 */
function stubLinked(answer = {}) {
  const was = runtime.backend;
  const seen = [];
  runtime.setBackend({
    ...(was ?? {}),
    linked: async (req) => {
      seen.push(req);
      if (answer.throw) throw new Error(answer.throw);
      if (answer.error) return { error: answer.error };
      if (req.op === "sort") {
        return {
          text: answer.text ?? req.commentary,
          moved: answer.moved ?? 0,
          units: answer.units ?? [],
          unlinked: answer.unlinked ?? [],
          order: answer.order ?? null,
        };
      }
      if (req.op === "note-plan") {
        return {
          interweave: req.options?.interweave ?? "reserve",
          channel: "פירוש",
          declarations: [req.options?.interweave === "append" ? DECL_APPEND : DECL_RESERVE],
          base: [],
          commentary: answer.notes ?? [],
        };
      }
      return {};
    },
  });
  return { seen, restore: () => runtime.setBackend(was) };
}

export async function run() {
  const chrome = installChrome();
  try {
    // ------------------------------------------------ the declaration the flag writes
    {
      const doc = "טקסט הפירוש.\n";
      const added = withDeclaration(doc, "פירוש", DECL_RESERVE);
      ok("a document with no declaration gets one", added.declared);
      check("written at the top, on a line of its own", added.text.split("\n")[0], DECL_RESERVE);
      ok("and the text below it is untouched", added.text.endsWith(doc));

      const again = withDeclaration(added.text, "פירוש", DECL_RESERVE);
      notOk("writing the same declaration again is not a change", again.declared);
      check("and the text is identical", again.text, added.text);

      // A re-sort under the other flag rewrites the line rather than adding a
      // second declaration of the same channel.
      const flipped = withDeclaration(added.text, "פירוש", DECL_APPEND);
      ok("flipping the flag rewrites the declaration", flipped.declared);
      check("to the other placement", flipped.text.split("\n")[0], DECL_APPEND);
      check("and there is still one declaration", flipped.text.split(DECL_APPEND).length - 1, 1);
      notOk("the old one is gone", flipped.text.includes(DECL_RESERVE));
    }

    // ------------------------------------------------ an edit is the sorted text plus the flag
    {
      const before = `#כותרת1[ב]\nפירוש ב\n\n#כותרת1[א]\nפירוש א\n`;
      const sorted = `#כותרת1[א]\nפירוש א\n\n#כותרת1[ב]\nפירוש ב\n`;
      const plan = { interweave: "reserve", channel: "פירוש", declarations: [DECL_RESERVE], base: [], commentary: [{}] };
      const edit = linkedEdit(before, sorted, 2, plan, "reserve");
      check("the edit carries the sorted text", edit.text.startsWith(DECL_RESERVE), true);
      ok("it says how many units moved", edit.moved === 2);
      check("and the flag it was taken under", edit.flag, "reserve");
      ok("and that a declaration was written", edit.declared);

      // A commentary with no notes of its own gets no channel declared for them.
      const bare = linkedEdit(before, sorted, 2, { ...plan, commentary: [] }, "append");
      check("no notes, no declaration", bare.text, sorted);
      notOk("and nothing to report as declared", bare.declared);

      // The undo entry names the flag, so the two sorts are distinguishable.
      const txR = linkedTransaction(before, linkedEdit(before, sorted, 2, plan, "reserve"));
      const txA = linkedTransaction(before, linkedEdit(before, sorted, 2, plan, "append"));
      check("the reserve sort's undo entry names its flag", txR.userEvent, "linked.sort.reserve");
      check("the append sort's undo entry names its flag", txA.userEvent, "linked.sort.append");
      notOk("a sort is not grouped into the typing before it", txR.annotations == null);
    }

    // ------------------------------------------------ the request the engine is sent
    {
      const stub = stubLinked({ text: "מסודר", moved: 1, units: [{ index: 0 }], unlinked: [] });
      const r = await sortCommentary("לא מסודר", { base: "בסיס", interweave: "append" });
      check("the sort request's op", stub.seen[0].op, "sort");
      check("it sends the commentary", stub.seen[0].commentary, "לא מסודר");
      check("it sends the base text", stub.seen[0].base, "בסיס");
      check("it sends the flag as an option", stub.seen[0].options.interweave, "append");
      check("and answers with what the engine said", r.text, "מסודר");
      check("with the count of moved units", r.moved, 1);

      const p = await previewSort("לא מסודר", { base: "בסיס" });
      check("a preview sends the same sort request", stub.seen[1].op, "sort");
      check("and reports how many units would move", p.moved, 1);
      stub.restore();
    }

    // ------------------------------------------------ applying a sort
    {
      const before = `#כותרת1[ב]\nפירוש ב\n\n#כותרת1[א]\nפירוש א\n`;
      const after = `#כותרת1[א]\nפירוש א\n\n#כותרת1[ב]\nפירוש ב\n`;
      const stub = stubLinked({ text: after, moved: 2, units: [{ index: 0 }, { index: 1 }], unlinked: [], notes: [{}] });
      const v = fakeView(before, 0);
      const steps = [];
      const dispatch = v.dispatch.bind(v);
      v.dispatch = (spec) => {
        steps.push(spec);
        dispatch(spec);
      };
      chrome.clear();
      const went = await sortDocument(v, { base: "בסיס", interweave: "reserve" });
      await settle();
      ok("a sort that moves units changes the document", went);
      ok("the document is the sorted one", v.text().includes(after));
      check("the step's undo entry names the flag", steps.at(-1).userEvent, "linked.sort.reserve");
      ok("and the writer is told how many moved", chrome.status().includes("2"));
      check("the flag is remembered for the next sort", settings.linkedInterweave, "reserve");

      // A second sort over the same text is a no-op: no step, and the status
      // says why rather than doing nothing visible.
      chrome.clear();
      const stubSame = stubLinked({ text: v.text(), moved: 0, units: [{ index: 0 }], unlinked: [], notes: [{}] });
      const again = await sortDocument(v, { base: "בסיס", interweave: "reserve" });
      await settle();
      notOk("sorting an already sorted commentary is not a step", again);
      ok("and says so", chrome.status().length > 0);
      stubSame.restore();

      // Flipping the flag is a step of its own, named for the other flag.
      const stubFlip = stubLinked({ text: after, moved: 0, units: [{ index: 0 }], unlinked: [], notes: [{}] });
      const v2 = fakeView(after, 0);
      const flipSteps = [];
      const d2 = v2.dispatch.bind(v2);
      v2.dispatch = (spec) => {
        flipSteps.push(spec);
        d2(spec);
      };
      const flipped = await sortDocument(v2, { base: "בסיס", interweave: "append" });
      await settle();
      ok("a re-sort under the other flag is a step the writer can take back", flipped);
      check("named for the flag it was sorted under", flipSteps.at(-1).userEvent, "linked.sort.append");
      ok("and the document now stands under the other declaration", v2.text().includes(DECL_APPEND));
      check("the flag is remembered", settings.linkedInterweave, "append");
      stubFlip.restore();
      stub.restore();
      // Leave the setting as shipped for the tests after this one.
      rememberInterweave("reserve");
    }

    // ------------------------------------------------ what can go wrong
    {
      const was = runtime.backend;
      runtime.setBackend(undefined);
      chrome.clear();
      const gone = await sortDocument(fakeView("טקסט", 0), { base: "בסיס" });
      await settle();
      notOk("no engine, no sort", gone);
      ok("and the writer is told", chrome.status().length > 0);
      check("as a warning", chrome.statusClass(), "warn");
      runtime.setBackend(was);
    }
    {
      const stub = stubLinked({ error: "linked: base-order needs base, the base text" });
      chrome.clear();
      const bad = await sortCommentary("טקסט", { base: "בסיס" });
      await settle();
      ok("an engine error is not a result", bad === null);
      ok("and its message reaches the status line", chrome.status().includes("base-order"));
      stub.restore();
    }
    {
      const stub = stubLinked({ throw: "the wire went away" });
      chrome.clear();
      const thrown = await sortCommentary("טקסט", { base: "בסיס" });
      await settle();
      ok("a rejected request is not a result either", thrown === null);
      ok("and is reported rather than swallowed", chrome.status().length > 0);
      stub.restore();
    }

    // ------------------------------------------------ the default flag
    {
      check("the two flags the picker offers", [...INTERWEAVE], ["reserve", "append"]);
      check("the shipped default interleaves the commentary's notes", interweaveDefault(), "reserve");
      settings.linkedInterweave = "append";
      check("and the setting is read", interweaveDefault(), "append");
      rememberInterweave("reserve");
      check("and remembered", settings.linkedInterweave, "reserve");
    }

    // ------------------------------------------------ the note plan is the engine's answer
    {
      const stub = stubLinked({ notes: [{}] });
      const plan = await notePlan("בסיס", "פירוש", { base: "בסיס", interweave: "reserve" });
      check("the plan names the channel", plan.channel, "פירוש");
      check("and the declaration for the flag", plan.declarations, [DECL_RESERVE]);
      check("and the request was a note-plan", stub.seen[0].op, "note-plan");
      stub.restore();
    }
  } finally {
    rememberInterweave("reserve");
    chrome.restore();
  }
}
