// Mirrored headings (#68): the app's half of the base text's headings copied
// into the sorted commentary.
//
// The engine owns the placement (`engine/src/linked.rs` and its own tests: the
// levels filter, the level shift, the scope, the dedup, the marker that keeps a
// copied heading from being read back as a unit's title). What is asserted here
// is the half a writer reaches: the request the editor sends, the order the two
// requests go in (sort first, then transfer over the *sorted* text), the undo
// entry it becomes, the remembered answers, and what the status line says.
//
// The engine's answers are stubbed so the test needs no server.

import { check, ok, notOk, fakeView, installChrome } from "./harness.mjs";
import {
  parseLevels,
  previewSort,
  previewTransfer,
  rememberHeadings,
  sortDocument,
  transferDocument,
  transferHeadings,
  transferTransaction,
} from "../.tmp-test/linked.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import { settings } from "../.tmp-test/settings.mjs";

const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

const DECL_RESERVE = `#ערוץ("פירוש", מקור: "הערה", מיקום: "רגל")`;

/**
 * A stand-in for the engine's `linked` service.
 *
 * Every request is recorded in order, so the test can assert that the transfer
 * is asked of the text the sort answered with and not of the text the writer
 * still had. `transfer(req)` may return the answer's own fields for the
 * transfer-headings op; `sort` answers as `linked.rs` does.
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
          text: answer.sorted ?? req.commentary,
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
          declarations: [DECL_RESERVE],
          base: [],
          commentary: answer.notes ?? [{}],
        };
      }
      if (req.op === "transfer-headings") {
        const t = typeof answer.transfer === "function" ? answer.transfer(req) : answer.transfer;
        return {
          text: t?.text ?? req.commentary,
          inserted: t?.inserted ?? [],
          skipped: t?.skipped ?? 0,
        };
      }
      if (req.op === "write-declaration") {
        if (!req.declaration) return { text: req.text, declared: false };
        const lines = req.text.split("\n");
        return lines.includes(req.declaration)
          ? { text: req.text, declared: false }
          : { text: `${req.declaration}\n${req.text}`, declared: true };
      }
      return {};
    },
  });
  return { seen, restore: () => runtime.setBackend(was) };
}

/** A viewed document whose dispatch is recorded as well as applied. */
function watched(text) {
  const v = fakeView(text, 0);
  const steps = [];
  const dispatch = v.dispatch.bind(v);
  v.dispatch = (spec) => {
    steps.push(spec);
    dispatch(spec);
  };
  return { v, steps };
}

const MARK = "// ksav:from-source";

export async function run() {
  const chrome = installChrome();
  const shipped = {
    linkedHeadings: settings.linkedHeadings,
    linkedHeadingLevels: settings.linkedHeadingLevels,
    linkedHeadingShift: settings.linkedHeadingShift,
    linkedInterweave: settings.linkedInterweave,
  };
  try {
    // ------------------------------------------------ the request the engine is sent
    {
      const stub = stubLinked({
        transfer: (req) => ({
          text: `${MARK}\n#כותרת1[ספר א]\n${req.commentary}`,
          inserted: [{ level: 1, title: "ספר א", unit: 0 }],
          skipped: 2,
        }),
      });
      const r = await transferHeadings("תוכן.", {
        base: "#כותרת1[ספר א]\nטקסט.",
        levels: [1, 2],
        shift: 1,
      });
      check("the transfer request's op", stub.seen[0].op, "transfer-headings");
      check("it sends the commentary", stub.seen[0].commentary, "תוכן.");
      check("it sends the base text", stub.seen[0].base, "#כותרת1[ספר א]\nטקסט.");
      check("the levels asked for are sent", stub.seen[0].options.levels, [1, 2]);
      check("and the level shift", stub.seen[0].options.shift, 1);
      ok("the answer carries the heading placed", r.text.startsWith(`${MARK}\n#כותרת1[ספר א]`));
      check("with how many headings were placed", r.inserted.length, 1);
      check("and how many units were left alone", r.skipped, 2);

      // Nothing asked, nothing sent: the options the writer did not fill in.
      await transferHeadings("תוכן.", { base: "בסיס" });
      notOk("no levels means no levels field", "levels" in stub.seen[1].options);
      notOk("no shift means no shift field", "shift" in stub.seen[1].options);

      const p = await previewTransfer("תוכן.", { base: "בסיס" });
      check("a preview sends the same transfer request", stub.seen[2].op, "transfer-headings");
      check("and reports how many headings would be placed", p.injected, 1);
      check("and how many units would be skipped", p.skipped, 2);
      stub.restore();
    }

    // ------------------------------------------------ an edit is the transferred text
    {
      const before = "תוכן.\n";
      const after = `${MARK}\n#כותרת1[ספר א]\nתוכן.\n`;
      const tx = transferTransaction(before, after);
      check("the transfer's undo entry names what it was", tx.userEvent, "linked.headings");
      notOk("and is not grouped into the typing before it", tx.annotations == null);
      ok("the change is the minimal one", tx.changes != null && tx.changes.from === 0);
    }

    // ------------------------------------------------ applying a transfer
    {
      const before = "תוכן.\n";
      const after = `${MARK}\n#כותרת1[ספר א]\nתוכן.\n`;
      const stub = stubLinked({
        transfer: { text: after, inserted: [{ level: 1, title: "ספר א", unit: 0 }], skipped: 1 },
      });
      const { v, steps } = watched(before);
      chrome.clear();
      const went = await transferDocument(v, {
        base: "#כותרת1[ספר א]\nטקסט.",
        levels: [1],
        shift: 0,
      });
      await settle();
      ok("a transfer that places a heading changes the document", went);
      check("the document is the transferred one", v.text(), after);
      check("as one undoable step named for it", steps.at(-1).userEvent, "linked.headings");
      ok("and the writer is told how many headings were placed", chrome.status().includes("1"));
      ok("and how many units were left alone", chrome.status().includes("1"));
      check("the levels are remembered as the last answer", settings.linkedHeadingLevels, "1");
      check("the transfer is remembered as asked for", settings.linkedHeadings, true);

      // Running it again over a document that already carries its headings is
      // not an edit and does not push an empty step onto the undo stack.
      const stubSame = stubLinked({ transfer: { text: after, inserted: [], skipped: 0 } });
      const again = watched(after);
      chrome.clear();
      const twice = await transferDocument(again.v, { base: "#כותרת1[ספר א]\nטקסט." });
      await settle();
      notOk("a document already carrying the headings is not edited", twice);
      check("not a step", again.steps.length, 0);
      ok("and the status line says why", chrome.status().length > 0);
      stubSame.restore();
      stub.restore();
    }

    // ------------------------------------------------ regenerate replaces the draft
    {
      // The base heading was edited: the engine strips the draft it placed and
      // writes the current heading in its place, in one step.
      const draft = `${MARK}\n#כותרת1[ספר א]\nתוכן.\n`;
      const fresh = `${MARK}\n#כותרת1[ספר ב]\nתוכן.\n`;
      const stub = stubLinked({
        transfer: { text: fresh, inserted: [{ level: 1, title: "ספר ב", unit: 0 }], skipped: 0 },
      });
      const { v, steps } = watched(draft);
      chrome.clear();
      const again = await transferDocument(v, { base: "#כותרת1[ספר ב]\nטקסט." });
      await settle();
      ok("a regenerate after editing the base heading rewrites the copy", again);
      ok("the old heading is gone", !v.text().includes("ספר א"));
      ok("and the new one stands in its place", v.text().includes("ספר ב"));
      check("as one step", steps.length, 1);
      ok("and the count is reported", chrome.status().includes("1"));
      stub.restore();
    }

    // ------------------------------------------------ the sort that carries the headings
    {
      const before = `#כותרת1[ב]\nפירוש ב\n\n#כותרת1[א]\nפירוש א\n`;
      const sorted = `#כותרת1[א]\nפירוש א\n\n#כותרת1[ב]\nפירוש ב\n`;
      const withHeads = `${MARK}\n#כותרת1[א]\nפירוש א\n\n${MARK}\n#כותרת1[ב]\nפירוש ב\n`;
      const stub = stubLinked({
        sorted,
        moved: 2,
        units: [{ index: 0 }, { index: 1 }],
        transfer: (req) => ({
          text: req.commentary === sorted ? withHeads : req.commentary,
          inserted: [
            { level: 1, title: "א", unit: 0 },
            { level: 1, title: "ב", unit: 1 },
          ],
          skipped: 0,
        }),
      });
      const { v, steps } = watched(before);
      chrome.clear();
      const went = await sortDocument(v, {
        base: "בסיס",
        interweave: "reserve",
        headings: { levels: [1], shift: 0 },
      });
      await settle();
      ok("a sort that mirrors headings changes the document", went);
      const ops = stub.seen.map((r) => r.op);
      check("the sort is asked first", ops[0], "sort");
      check("the transfer is asked of the sorted text, after it", ops[1], "transfer-headings");
      check("and the text it was asked of is the sort's answer", stub.seen[1].commentary, sorted);
      check("with the levels the writer picked", stub.seen[1].options.levels, [1]);
      check("and the flag's plan came after it", ops[2], "note-plan");
      check("with the declaration written last", ops[3], "write-declaration");
      ok("the document carries the declaration and the copied headings", v.text().includes(DECL_RESERVE) && v.text().includes(MARK));
      check("the sort is still the step the writer takes back", steps.at(-1).userEvent, "linked.sort.reserve");
      ok("the writer is told how many units moved", chrome.status().includes("2"));
      ok("and how many headings were copied", chrome.status().includes("2"));
      stub.restore();

      // A second run over the document the first one left: the engine answers
      // the same text for both, so nothing is dispatched and the status says so.
      const stubAgain = stubLinked({
        sorted: v.text(),
        moved: 0,
        units: [{ index: 0 }, { index: 1 }],
        transfer: { text: v.text(), inserted: [], skipped: 0 },
      });
      const again = watched(v.text());
      chrome.clear();
      const twice = await sortDocument(again.v, {
        base: "בסיס",
        interweave: "reserve",
        headings: { levels: [1], shift: 0 },
      });
      await settle();
      notOk("a second sort-and-transfer over its own result is not a step", twice);
      check("not a step", again.steps.length, 0);
      ok("and says so", chrome.status().length > 0);
      stubAgain.restore();
    }

    // ------------------------------------------------ a sort with no headings asked for
    {
      const before = "פירוש א\n";
      const stub = stubLinked({ sorted: before, moved: 0, units: [{ index: 0 }] });
      const { v } = watched(before);
      await sortDocument(v, { base: "בסיס", interweave: "reserve" });
      await settle();
      check("no headings asked for, no transfer request", stub.seen.map((r) => r.op), [
        "sort",
        "note-plan",
        "write-declaration",
      ]);
      stub.restore();
    }

    // ------------------------------------------------ a list of titles has no headings
    {
      const before = `#כותרת1[ב]\nפירוש ב\n\n#כותרת1[א]\nפירוש א\n`;
      const sorted = `#כותרת1[א]\nפירוש א\n\n#כותרת1[ב]\nפירוש ב\n`;
      const stub = stubLinked({ sorted, moved: 2, units: [{ index: 0 }, { index: 1 }] });
      const { v } = watched(before);
      const went = await sortDocument(v, {
        base: ["א", "ב"],
        interweave: "reserve",
        headings: { levels: [1] },
      });
      await settle();
      ok("an explicit order still sorts", went);
      notOk(
        "a list of titles is not a base text, so nothing is transferred from it",
        stub.seen.some((r) => r.op === "transfer-headings"),
      );
      stub.restore();
    }

    // ------------------------------------------------ the dry run counts both halves
    {
      const sorted = "#כותרת1[א]\nפירוש א\n";
      const stub = stubLinked({
        sorted,
        moved: 1,
        units: [{ index: 0 }],
        transfer: { text: sorted, inserted: [{ level: 1, title: "א", unit: 0 }], skipped: 1 },
      });
      const p = await previewSort("פירוש א", { base: "בסיס", headings: { levels: [1] } });
      check("the preview asks the transfer of the sorted text", stub.seen[1].commentary, sorted);
      check("and reports the units that would move", p.moved, 1);
      check("with the headings a transfer would place", p.injected, 1);
      check("and the units it would leave alone", p.skipped, 1);
      stub.restore();
      const none = stubLinked({ sorted, moved: 0, units: [{ index: 0 }] });
      const q = await previewSort("פירוש א", { base: "בסיס" });
      check("with no transfer asked for, nothing is counted for one", q.injected, 0);
      none.restore();
    }

    // ------------------------------------------------ the level field
    {
      check("an empty field means every level", parseLevels(""), []);
      check("a comma list is the levels it names", parseLevels(" 2, 1 "), [1, 2]);
      check("a repeated level is named once", parseLevels("1,1,2"), [1, 2]);
      check("numbers that are not levels are dropped", parseLevels("0, 10, x, 3"), [3]);
      check("no digits at all is every level", parseLevels("all"), []);
      check("and the order is by level, not by typing", parseLevels("3 1 2"), [1, 2, 3]);
    }

    // ------------------------------------------------ remembered answers
    {
      settings.linkedHeadings = false;
      settings.linkedHeadingLevels = "";
      settings.linkedHeadingShift = 0;
      rememberHeadings({ levels: [2, 1], shift: 1 });
      ok("a transfer is remembered as asked for", settings.linkedHeadings === true);
      check("with its levels in order", settings.linkedHeadingLevels, "1, 2");
      check("and its shift", settings.linkedHeadingShift, 1);
      rememberHeadings(undefined);
      check("no transfer asked for remembers nothing", settings.linkedHeadingShift, 1);
    }

    // ------------------------------------------------ what can go wrong
    {
      const was = runtime.backend;
      runtime.setBackend(undefined);
      chrome.clear();
      const gone = await transferHeadings("טקסט", { base: "בסיס" });
      await settle();
      ok("no engine, no transfer", gone === null);
      ok("and the writer is told", chrome.status().length > 0);
      check("as a warning", chrome.statusClass(), "warn");
      runtime.setBackend(was);
    }
    {
      const stub = stubLinked({ error: "linked: transfer-headings needs base, the base text" });
      const { v } = watched("טקסט");
      chrome.clear();
      const bad = await transferDocument(v, { base: "בסיס" });
      await settle();
      notOk("an engine error is not a transfer", bad);
      ok("and its message reaches the status line", chrome.status().includes("transfer-headings"));
      check("nothing is edited", v.text(), "טקסט");
      stub.restore();
    }
    {
      const stub = stubLinked({ sorted: "מסודר", moved: 1, units: [{ index: 0 }], throw: "the wire went away" });
      chrome.clear();
      const thrown = await transferHeadings("טקסט", { base: "בסיס" });
      await settle();
      ok("a rejected request is not a transfer either", thrown === null);
      ok("and is reported rather than swallowed", chrome.status().length > 0);
      stub.restore();
    }
  } finally {
    settings.linkedHeadings = shipped.linkedHeadings;
    settings.linkedHeadingLevels = shipped.linkedHeadingLevels;
    settings.linkedHeadingShift = shipped.linkedHeadingShift;
    settings.linkedInterweave = shipped.linkedInterweave;
    chrome.restore();
  }
}
