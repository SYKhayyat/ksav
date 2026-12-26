import { check, ok, notOk } from "./harness.mjs";
import { stubEdits, settledEdits } from "./fakeedits.mjs";
import { dirOf } from "../tools/paths.mjs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  STRUCTURE_ACTIONS,
  actionById,
  isEnabled,
  structureAt,
  structureNow,
  structurePending,
  likelyStructure,
  availableAt,
  whereAmI,
} from "../.tmp-test/structure.mjs";


// The registry every surface is generated from, and the half of it that is the
// view's (#444).
//
// What each operation *means* — where a new list item goes, what indenting one
// does, which row a table operation moves — is the engine's now: `listedit`,
// `tableedit`, `headingedit` and `noteflow`. The corpus sweeps this file used to
// run (every action over every caret of 28 documents, `enabled` against `run`,
// and the caret left inside the body it was in) were sweeps over *those rules*,
// so they live where the rules can be asked — `test/rules/editrules.mjs`, over
// the loopback, in its `sweep` section: every action of the registry asked at
// every caret of the corpus, `can` against the operation it declares and the
// caret it leaves, because a real engine answers each question instead of a
// copy of the rules in TypeScript.
//
// What is asserted here is the registry itself: that every id is unique, has a
// label and a glyph and is namespaced by its structure; that the view asks the
// engine the right question at the caret and hands the answer back untouched;
// and that no surface decides `enabled` by running the operation.

const L = `#רשימה(\n  פריט[ראשון],\n  פריט[שני],\n  פריט[שלישי],\n)\n`;

/** The engine's `listedit at` answer for the one list document above. */
function listAtAnswer(doc) {
  const from = doc.indexOf("#רשימה");
  const open = doc.indexOf("(", from);
  const close = doc.lastIndexOf(")");
  const items = [];
  let at = doc.indexOf("פריט[", open);
  while (at >= 0 && at < close) {
    const bodyFrom = doc.indexOf("[", at) + 1;
    const bodyTo = doc.indexOf("]", bodyFrom);
    items.push({ from: at, to: bodyTo + 1, bodyFrom, bodyTo });
    at = doc.indexOf("פריט[", bodyTo);
  }
  return {
    list: {
      from,
      to: close + 1,
      argsFrom: open + 1,
      argsTo: close,
      kind: "bullets",
      name: "רשימה",
      lang: "he",
      depth: 0,
      indent: "  ",
      items,
    },
  };
}

/** The item index whose body holds `pos`, or null. */
function itemIndexAt(answer, pos) {
  const items = answer.list.items;
  const i = items.findIndex((it) => pos >= it.bodyFrom && pos <= it.bodyTo);
  return i < 0 ? null : i;
}

/** What the engine's `structure at` answers for the one list document. */
function structureFor(doc, pos) {
  const at = listAtAnswer(doc);
  const i = itemIndexAt(at, pos);
  if (pos < at.list.from || pos > at.list.to) return { structure: null, where: null };
  return {
    structure: "list",
    where: { structure: "list", row: (i ?? at.list.items.length - 1) + 1, rows: at.list.items.length, col: 1, cols: 1 },
  };
}

export async function run() {
  // -------------------------------------------------------------- the registry
  {
    const ids = STRUCTURE_ACTIONS.map((a) => a.id);
    check("every id is unique", new Set(ids).size, ids.length);
    for (const a of STRUCTURE_ACTIONS) {
      ok(`${a.id}: has a label key`, !!a.label);
      ok(`${a.id}: has a glyph`, !!a.glyph);
      ok(`${a.id}: is findable by id`, actionById(a.id) === a);
      ok(`${a.id}: is namespaced by its structure`, a.id.startsWith(a.structure + "."));
    }
    ok("lists are covered", STRUCTURE_ACTIONS.some((a) => a.structure === "list"));
    ok("tables are covered", STRUCTURE_ACTIONS.some((a) => a.structure === "table"));
    ok("headings are covered", STRUCTURE_ACTIONS.some((a) => a.structure === "heading"));
    ok("notes are covered", STRUCTURE_ACTIONS.some((a) => a.structure === "note"));
  }

  // ------------------------------------------------- what the registry asks
  //
  // The list half is the engine's `listedit` (#444). The stub answers what the
  // engine would, so what these assert is the *question*: the operation asked
  // for, the action name, the arguments, and that the answer is handed back as
  // the edit it is.
  {
    const at = listAtAnswer(L);
    const second = L.indexOf("שני");
    const edit = { text: L.replace("פריט[שני],", "פריט[שני],\n  פריט[],"), caret: L.indexOf("פריט[שני]") + 12 };
    const stub = stubEdits({
      structure: (text, _op, args) => structureFor(text, args.pos),
      listEdit: (text, op, args) => {
        if (op === "at") {
          const i = itemIndexAt(at, args.pos);
          return { ...at, item: i === null ? null : { item: at.list.items[i], index: i } };
        }
        if (op === "can") {
          // The engine's own predicate: the first item cannot indent and cannot
          // move up, the last cannot move down, a bullet list is already bullets.
          const i = itemIndexAt(at, args.pos);
          const enabled =
            args.action === "indentItem" ? i !== null && i > 0
            : args.action === "moveUp" ? i !== null && i > 0
            : args.action === "moveDown" ? i !== null && i < at.list.items.length - 1
            : args.action === "setKind" ? args.kind !== at.list.kind
            : i !== null;
          return { enabled };
        }
        if (op === "add") return { edit };
        return { edit: null };
      },
    });
    try {
      // `structureAt` and `whereAmI` read the shelf (`edits.remembered`) — the
      // first read asks the engine and lands conservatively, so let the ask
      // settle before the assertions read the answer (#444).
      structureAt(L, second);
      await settledEdits();
      check("the caret inside the list is in that list", structureAt(L, second), "list");
      const w = whereAmI(L, second);
      check("the list position is reported", w.row, 2);
      check("out of how many", w.rows, 3);

      // The operations' answers are shelf reads too (`listedit can` + op under
      // one key): ask once, let the answers land, then read them.
      const warmed = async (pos) => {
        // First the structure answer lands, then the list answer that lets the
        // operations ask, then their two questions.
        availableAt(L, pos);
        await settledEdits();
        availableAt(L, pos);
        await settledEdits();
        availableAt(L, pos);
        await settledEdits();
        return availableAt(L, pos);
      };
      const here = await warmed(second);
      ok("a list offers its operations", here.length >= 8);
      ok("all of them are list operations", here.every((x) => x.action.structure === "list"));
      check("the engine was asked for the list at the caret", stub.to("listEdit")[0]?.op, "at");
      const byId = Object.fromEntries(here.map((x) => [x.action.id, x.enabled]));

      const first = L.indexOf("ראשון");
      const onFirst = Object.fromEntries(
        (await warmed(first)).map((x) => [x.action.id, x.enabled]),
      );
      notOk("the first item cannot indent", onFirst["list.indent"]);
      notOk("the first item cannot move up", onFirst["list.moveUp"]);
      ok("but it can move down", onFirst["list.moveDown"]);
      notOk("converting to what it already is does nothing", onFirst["list.bullets"]);
      ok("converting to numbered does", onFirst["list.numbered"]);

      const third = L.indexOf("שלישי");
      const onThird = Object.fromEntries(
        (await warmed(third)).map((x) => [x.action.id, x.enabled]),
      );
      notOk("the last item cannot move down", onThird["list.moveDown"]);
      ok("the last item can move up", onThird["list.moveUp"]);

      const add = actionById("list.addItem");
      ok("an enabled control's operation returns the engine's edit", add.run(L, second) !== null);
      check("…which is the edit the engine answered", add.run(L, second), edit);
      ok("…and the control is live where the answer said so", isEnabled(add, L, second));
      notOk("…and grey where the engine said no", byId["list.bullets"]);
      check("an operation the engine declined returns nothing", actionById("list.outdent").run(L, second), null);
      // The registry's own operation names, as the engine spells them.
      ok(
        "the operation asked for is the engine's own name",
        stub.to("listEdit").some((c) => c.op === "add"),
      );
      ok(
        "…and the enablement question is its own `can`",
        stub.to("listEdit").some((c) => c.op === "can" && c.args.action === "addItem"),
      );
    } finally {
      stub.restore();
    }
  }

  // ---------------------------------------------------------------- what is offered
  {
    // A position in prose has no structure: nothing is offered, and that is the
    // list service answering "no list here" rather than a rule in the view.
    const stub = stubEdits({
      structure: () => ({ structure: null, where: null }),
      listEdit: () => ({ list: null, item: null }),
    });
    try {
      // The answers are shelf reads: the first ask answers the conservative
      // "no list here" and the real answer only lands after it. Ask and settle
      // until the shelf is really answering, or these three assertions hold
      // whether or not the engine ever said anything.
      const warmed = (ask) => {
        let answer;
        return (async () => {
          for (let i = 0; i < 3; i += 1) {
            answer = ask();
            await settledEdits();
          }
          return answer;
        })();
      };
      check("prose offers none", (await warmed(() => availableAt("טקסט", 2))).length, 0);
      check("and the caret is in no structure", await warmed(() => structureAt("טקסט", 2)), null);
      check("in prose, nothing to report", await warmed(() => whereAmI("טקסט", 2)), null);
      ok("…and the engine was really asked about the prose", stub.to("structure").length > 0, stub.to("structure").length);
    } finally {
      stub.restore();
    }
  }

  // ---------------------------------------------------------------- the note paragraph
  //
  // `note.paraInNote` is the UAT #123 verb: Mod-Enter inside a note body breaks a
  // paragraph there, as `list.paraInItem` does inside a list item — the two share
  // the key because they can never both apply. The rule is the engine's
  // `noteflow` operation `para-in-note` now (#444); the registry asks it and
  // applies the edit it answers. What is checked here is that the registry asks
  // the right question at the caret and hands the edit back untouched — the rule
  // itself is `engine/src/edits.rs`'s `noteflow_breaks_a_paragraph_inside_a_note_body`.
  {
    const inline = `גוף הפסק.\n#הערה[גוף ההערה כאן,\nשורה שניה] המשך.\n`;
    const mid = inline.indexOf("שניה");
    // The engine's answer for that caret: the break goes in there, the caret after it.
    const broken = { text: inline.slice(0, mid) + "\n\n" + inline.slice(mid), caret: mid + 2 };
    const stub = stubEdits({
      noteFlow: (text, op, args) => {
        if (op !== "para-in-note" || text !== inline) return { enabled: false, edit: null };
        return args.pos === mid ? { enabled: true, edit: broken } : { enabled: false, edit: null };
      },
    });
    try {
      const action = actionById("note.paraInNote");
      // The operation's answer is a shelf read: ask at both positions once and
      // let the engine's answers land before asserting them.
      action.run(inline, mid);
      action.run(inline, inline.indexOf("הפסק"));
      await settledEdits();
      ok("a break works in an inline note body", action.run(inline, mid) !== null);
      check("…and the break is a blank line at the caret", action.run(inline, mid), broken);
      ok("…and the control is live where the answer said so", isEnabled(action, inline, mid));
      notOk("…and grey elsewhere", isEnabled(action, inline, inline.indexOf("הפסק")));
      check("outside a note body the operation declines", action.run(inline, inline.indexOf("הפסק")), null);
    } finally {
      stub.restore();
    }
  }

  // ---------------------------------------------------------------- asking is not doing
  //
  // `enabled` used to be answered by *running* the operation and looking at what
  // came back: eighteen table layouts, eighteen re-renders and eighteen copies of
  // the document, on every caret move, to decide the colour of some arrows. That
  // is the shape this section fences off, structurally — the cost was never one
  // slow function, it was that asking by doing was the shortest thing to type.
  //
  // The *property* that made splitting the two dangerous (an operation and its
  // own predicate never disagree) is now the engine's: `enabled` is its `can`
  // answer and the edit is its own answer for the same caret, so the two cannot
  // drift. `test/rules/editrules.mjs` sweeps a corpus against the running engine.
  {
    const SRC = path.resolve(dirOf(import.meta.url), "..", "src");
    const names = (await readdir(SRC)).filter((f) => f.endsWith(".ts"));
    check("there is source to check", names.length > 15, true);

    /** An operation performed in order to find out whether it applies. */
    const RUN_TO_ASK = /\.run\([^;]*\)\s*(?:!==|===)\s*null/;
    /** The same thing spelled out over two names. */
    const ASK_BY_DOING = /\b(?:enabled|disabled|available|applies)\b[^;]*=[^;]*\.run\(/;
    const offenders = [];
    for (const f of names) {
      const body = await readFile(path.join(SRC, f), "utf8");
      body.split("\n").forEach((line, i) => {
        const s = line.trim();
        if (s.startsWith("//") || s.startsWith("*") || s.startsWith("/*")) return;
        if (RUN_TO_ASK.test(line) || ASK_BY_DOING.test(line)) offenders.push(`${f}:${i + 1}`);
      });
    }
    check("no surface decides `enabled` by running the operation", offenders, []);
  }

  {
    // Every surface asks the same question of the same registry, so the menu and
    // the hydra (which hold a document and a position, not a context) must get
    // exactly what the ribbon gets.
    const at = listAtAnswer(L);
    const pos = L.indexOf("שני");
    const stub = stubEdits({
      structure: (text, pos, op) => structureFor(text, pos),
      listEdit: (text, op, args) => {
        if (op === "at") {
          const i = itemIndexAt(at, args.pos);
          return { ...at, item: i === null ? null : { item: at.list.items[i], index: i } };
        }
        return { enabled: true };
      },
    });
    try {
      // Both sides are shelf reads of the same answer: warm them first.
      // Without the settle both answer the conservative "not enabled" over an
      // empty offer, and the comparison is over no rows at all.
      for (let i = 0; i < 3; i += 1) {
        availableAt(L, pos);
        for (const x of STRUCTURE_ACTIONS) isEnabled(x, L, pos);
        await settledEdits();
      }
      const offered = availableAt(L, pos);
      ok("the caret in the list is offered its operations", offered.length >= 8, offered.length);
      const mismatched = offered.filter(
        (x) => x.enabled !== isEnabled(x.action, L, pos),
      );
      check("`isEnabled` answers what the ribbon was told", mismatched, []);
    } finally {
      stub.restore();
    }
  }

  {
    // The resolved caret is memoised, which is only safe while it is keyed on the
    // document as well as the position. A cache that forgot the text would answer
    // for the previous document at the same offset — the caret would be told it is
    // in a list that the writer had just deleted.
    const before = L;
    const pos = L.indexOf("שני");
    const at = listAtAnswer(L);
    const stub = stubEdits({
      structure: (text, _op, args) =>
        text === before ? structureFor(text, args.pos) : { structure: null, where: null },
      listEdit: (text, op, args) => {
        if (op !== "at") return { enabled: false };
        if (text !== before) return { list: null, item: null };
        const i = itemIndexAt(at, args.pos);
        return { ...at, item: i === null ? null : { item: at.list.items[i], index: i } };
      },
    });
    try {
      // One ask, and the shelf answers after it: the first reader of a text is a
      // miss and asks in the background.
      structureAt(before, pos);
      await settledEdits();
      check("in the list", structureAt(before, pos), "list");
      const after = "סתם טקסט בלי מבנה, באותו האורך בדיוק כאן.\n";
      check("the context is rebuilt for a different document", structureAt(after, pos), null);
      await settledEdits();
      check("…and the other document's answer is not the first one's", structureAt(after, pos), null);
      structureAt(before, pos);
      await settledEdits();
      check("and the same document at the same place is the same question", structureAt(before, pos), "list");
    } finally {
      stub.restore();
    }
  }

  // List Enter, Tab and Shift+Tab answer from the scan, not after a round
  // trip: the next key arrives before an engine answer would.
  {
    const bullets = "#רשימה(\n  פריט[אחד],\n  פריט[שני],\n)\n";
    const atTwo = bullets.indexOf("שני") + 3;
    const split = actionById("list.splitItem");
    const ind = actionById("list.indent");
    const outd = actionById("list.outdent");
    const reuse = "#רשימה(\n  פריט[אחד],\n  פריט[],\n)\n";
    const atOneEnd = reuse.indexOf("אחד") + 3;
    const reused = split.run(reuse, atOneEnd);
    ok("Enter at the end of an item carries the caret into the empty item after it", reused !== null);
    check("…without adding another item", reused?.text, reuse);
    const indented = ind.run(bullets, atTwo);
    ok("Tab indents the item under the one before it", indented !== null);
    ok("…into a nested list", (indented?.text ?? "").includes("#רשימה(פריט[שני],)"));
    const back = outd.run(indented?.text ?? "", (indented?.caret ?? 0));
    ok("Shift+Tab outdents it again", back !== null);
    ok(
      "…back into the outer list",
      (back?.text ?? "").replace(/\s+/gu, " ").includes("פריט[אחד ], פריט[שני], )"),
    );
    const emptyLast = "#רשימה(\n  פריט[אחד],\n  פריט[],\n)\n";
    const atEmpty = emptyLast.indexOf("פריט[]") + "פריט[".length;
    const left = split.run(emptyLast, atEmpty);
    ok("Enter on an empty item ends the list", left !== null);
    ok("…and removes the empty item", !(left?.text ?? "").includes("פריט[]"));
    ok("…with the caret in the paragraph after it", (left?.caret ?? 0) > (left?.text ?? "").indexOf(")"));
    check(
      "…leaving one blank line, not two, when the list already ended a line",
      left?.text,
      "#רשימה(\n  פריט[אחד],\n)\n\n",
    );

    // Two items written on one line: the new item starts at the list's own
    // indentation, not at everything the previous item left on that line.
    const sameLine = "#רשימה(\n  פריט[א], פריט[ב],\n)\n";
    const splitHere = sameLine.indexOf("ב") + 1;
    check(
      "Enter splitting the second item on a line does not copy the first into its indent",
      split.run(sameLine, splitHere)?.text,
      "#רשימה(\n  פריט[א], פריט[ב],\n  פריט[],\n)\n",
    );

    // A `#`-spelt item carried into a nested list is written as an item, not as
    // a command inside the nested list's argument list.
    const hashed = "#רשימה(\n  פריט[אחד],\n  #פריט[שני],\n)\n";
    const hashedOut = ind.run(hashed, hashed.indexOf("שני") + 2);
    ok("Tab splits a #-spelt item into the nested list", (hashedOut?.text ?? "").includes("#רשימה(פריט[שני],)"));
    ok("…without a stray # before the item name", !(hashedOut?.text ?? "").includes("#רשימה(#"));

    // An empty item in the middle of a list is not the end of the list.
    const middleEmpty = "#רשימה(\n  פריט[אחד],\n  פריט[],\n  פריט[שלוש],\n)\n";
    const atMiddleEmpty = middleEmpty.indexOf("פריט[]") + "פריט[".length;
    const afterMiddle = split.run(middleEmpty, atMiddleEmpty);
    check(
      "Enter on an empty item in the middle adds an item after it and stays in the list",
      afterMiddle?.text,
      "#רשימה(\n  פריט[אחד],\n  פריט[],\n  פריט[],\n  פריט[שלוש],\n)\n",
    );

    // Each item on its own line: moving one must take its indentation with it.
    const multiline = "#ממוספרת(\n  פריט[א],\n  פריט[ב],\n  פריט[ג],\n)\n";
    const atBet = multiline.indexOf("ב") + 1;
    const moved = ind.run(multiline, atBet);
    check(
      "Tab on a multiline list does not double the next item's indentation",
      moved?.text,
      "#ממוספרת(\n  פריט[א\n    #ממוספרת(פריט[ב],)],\n  פריט[ג],\n)\n",
    );
    const backMoved = outd.run(moved?.text ?? "", moved?.caret ?? 0);
    check(
      "Shift+Tab on a multiline list does not double the next item's indentation",
      backMoved?.text,
      "#ממוספרת(\n  פריט[א\n    ],\n  פריט[ב],\n  פריט[ג],\n)\n",
    );
  }

  // The four arrow keys in a table stop at the grid's edge: a horizontal step
  // never wraps onto the previous or next row.
  {
    const table = "#טבלה(עמודות: 2,\n  תא[א], תא[ב],\n  תא[ג], תא[ד],\n)\n";
    const inC = table.indexOf("ג") + 1;
    const inB = table.indexOf("ב") + 1;
    const startward = actionById("table.cellStartward");
    const endward = actionById("table.cellEndward");
    const atC = table.indexOf("תא[ג]") + 3;
    const atB = table.indexOf("תא[ב]") + 3;
    ok("a step past the first column does nothing", startward.run(table, atC) === null);
    ok("…not to the previous row's last cell", startward.run(table, atC)?.caret !== inB);
    ok("a step past the last column does nothing", endward.run(table, atB) === null);
    ok("…not to the next row's first cell", endward.run(table, atB)?.caret !== inC);
  }

  // Innermost structure wins: a list inside a note body is the list, a note
  // inside a list item is the note. A note anywhere in the stack used to win
  // over the list written inside it.
  {
    const inNote = "#הערה[פתיחה.\n\n#רשימה(\n  פריט[אחד],\n  פריט[שנים],\n)]\n";
    const atItem = inNote.indexOf("שנים");
    const atPara = inNote.indexOf("פתיחה") + 1;
    const inList = "#רשימה(\n  פריט[אחד#הערה[הערה בתוך פריט]],\n)\n";
    const atNoteInItem = inList.indexOf("בתוך");
    check("a list in a note body is the list", likelyStructure(inNote, atItem, "list"), true);
    check("…and not the note", likelyStructure(inNote, atItem, "note"), false);
    check("the paragraph in that note is the note", likelyStructure(inNote, atPara, "note"), true);
    check("…and not the list", likelyStructure(inNote, atPara, "list"), false);
    check("a note in a list item is the note", likelyStructure(inList, atNoteInItem, "note"), true);
    check("…and not the list", likelyStructure(inList, atNoteInItem, "list"), false);
  }

  // The local answer, before any engine answer has landed: the hydra opens on
  // the key immediately after the ribbon inserted a list, so it cannot wait on
  // the shelf. `structureNow` is that answer.
  {
    const list = "#רשימה(\n  פריט[],\n  פריט[],\n)";
    check("the local scan knows a fresh list at its first item", structureNow(list, 16), "list");
    check("…and prose outside it is no structure", structureNow(list, list.length), null);
  }

  // The shelf says when the caret's structure question is still out, so a
  // redraw that arrives before the answer can wait for it instead of reading
  // the conservative "no structure" as prose and taking the strip down.
  {
    const stub = stubEdits({});
    const table = "#טבלה(עמודות: 2,\n  תא[א], תא[ב],\n)\n";
    try {
      availableAt(table, 8);
      check("a structure question still out reads as pending", structurePending(table, 8), true);
      await settledEdits();
      check("…and is answered once it lands", structurePending(table, 8), false);
    } finally {
      stub.restore();
    }
  }

  // The context bar is one of the readers that cannot draw on a pending answer:
  // it checks the shelf before treating an empty list as prose.
  {
    const bar = await readFile(path.join(dirOf(import.meta.url), "..", "src", "contextbar.ts"), "utf8");
    ok("the context strip waits for a pending structure answer instead of closing", /structurePending\(/.test(bar));
  }

  return settledEdits();
}
