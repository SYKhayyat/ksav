// Writer mode: prose with the markup never shown and never stood inside.
//
// `decisions/2026-11-23-frontends-are-views-in-boxes.md` §4: writer
// scaffolding is replace decorations registered as atomic ranges, so the caret
// can never stand inside markup; the bodies of formatting commands stay text.
// Prose mode reveals a command when the caret touches it — the writer does
// not, and that one difference is what is held here, against the real
// CodeMirror state.

import { check, ok, notOk } from "./harness.mjs";
import { proseMode, atomicOf, lineBelowLastBlock, selectBlockAbove, forwardedEdit } from "../.tmp-test/ksav-lang.mjs";
import * as panes from "../.tmp-test/panes.mjs";
import * as modeline from "../.tmp-test/modeline.mjs";
import { EditorState } from "@codemirror/state";
import * as notenav from "../.tmp-test/notenav.mjs";
import * as notes from "../.tmp-test/notes.mjs";
import { minimalChange } from "../.tmp-test/diff.mjs";
import { stubEdits, settledEdits } from "./fakeedits.mjs";
import { inline, install } from "./noterows.mjs";

/** The replaced spans of a state's prose drawing, as [from, to]. */
function hidden(state) {
  const out = [];
  for (const it = atomicOf(state.field(proseMode).deco).iter(); it.value; it.next()) out.push([it.from, it.to]);
  return out;
}

/**
 * One step of CodeMirror's own char motion over a writer's atomic spans.
 *
 * This is `skipAtomicRanges`/`skipAtoms` from `@codemirror/view` restated for a
 * headless state: the real command needs an `EditorView`, and a test has no
 * DOM. The rule is the package's — a position strictly inside an atomic range
 * is pushed to the edge the motion is heading for — so the walk below is the
 * stops the arrow keys make, not a second opinion about them.
 */
function charStep(state, at, forward) {
  const atoms = atomicOf(state.field(proseMode).deco);
  let pos = at + (forward ? 1 : -1);
  if (pos < 0 || pos > state.doc.length) return at;
  const bias = forward ? 1 : -1;
  for (;;) {
    let moved = 0;
    atoms.between(pos - 1, pos + 1, (from, to) => {
      if (pos > from && pos < to) {
        const side = moved || bias || (pos - from < to - pos ? -1 : 1);
        pos = side < 0 ? from : to;
        moved = side;
      }
    });
    if (!moved) return pos;
  }
}

/** Every position a caret walking one char at a time from `from` can stop at. */
function walk(text, from, forward) {
  const state = EditorState.create({ doc: text, extensions: [proseMode] });
  const out = [from];
  for (let at = from, n = 0; n <= text.length; n++) {
    const next = charStep(state, at, forward);
    if (next === at) break;
    out.push(next);
    at = next;
  }
  return out;
}

/** No stop may land strictly inside a hidden span: that is UAT 14 itself. */
function outside(scaffold, stops) {
  return stops.every((p) => scaffold.every(([f, t]) => !(f < p && p < t)));
}

export async function run() {
  // A note typed by hand is left as written until the caret leaves it (#479).
  {
    const start = EditorState.create({ doc: "א #הערה", selection: { anchor: 7 }, extensions: [proseMode] });
    const by = (userEvent, ...more) => ({ changes: { from: 7, insert: "[]" }, selection: { anchor: 8 }, userEvent, annotations: more });
    const made = start.update(by("input.type")).state;
    check("brackets typed after a note's name leave the caret in them", hidden(made), []);
    const typed = made.update({ changes: { from: 8, insert: "תורה" }, selection: { anchor: 12 }, userEvent: "input.type" }).state;
    check("…and the words typed there stay in sight", hidden(typed), []);
    const left = typed.update({ selection: { anchor: 0 } }).state;
    ok("…until the caret leaves, when the field owes a drawing", left.field(proseMode).stale);
    check("a note put in by a command is a chip at once", hidden(start.update(by(undefined)).state), [[2, 9]]);
    check("so is one typed in another box", hidden(start.update(by("input.type", forwardedEdit.of(true))).state), [[2, 9]]);
    const after = typed.update({ changes: { from: typed.doc.length, insert: " ב" }, selection: { anchor: typed.doc.length + 2 }, userEvent: "input.type" }).state;
    check("typing on past the note makes it a chip", hidden(after), [[2, 13]]);
  }

  const doc = "פתיחה #הדגשה[חשוב] סוף.\n";
  const open = doc.indexOf("#");
  const inName = open + 2;

  const writer = EditorState.create({ doc, selection: { anchor: inName }, extensions: [proseMode] });

  ok("the writer hides the command with the caret inside", hidden(writer).some(([f, t]) => f <= open && inName < t), hidden(writer));

  // #253: prose mode is the writer, and nothing is revealed under the caret.
  // Walking the caret over the markup records no reveal span and owes no
  // deferred drawing; only the note being typed in (#479) puts a span in touch.
  {
    let walked = EditorState.create({ doc, selection: { anchor: 0 }, extensions: [proseMode] });
    for (const pos of [open, inName, doc.indexOf("]"), doc.length]) {
      walked = walked.update({ selection: { anchor: pos } }).state;
    }
    check("a caret walked over markup records no reveal span", walked.field(proseMode).touch, []);
    notOk("…and owes no deferred drawing", walked.field(proseMode).stale);
    ok("…while the command stays hidden with the caret inside it",
      hidden(walked.update({ selection: { anchor: inName } }).state).some(([f, t]) => f <= open && inName < t));
  }

  const body = doc.indexOf("חשוב");
  notOk("…and the body of the formatting command is text, not scaffolding",
    hidden(writer).some(([f, t]) => f <= body && body < t));

  const moved = writer.update({ selection: { anchor: body + 1 } }).state;
  check("a caret move does not change what the writer hides", hidden(moved), hidden(writer));

  // A table that ends the document leaves no line after it: the caret went back
  // above it, and the next words were typed there.
  const table = "פתיחה\n\n#טבלה(columns: 2,\n  [א], [ב],\n)";
  const at = (text, anchor, ...ext) => EditorState.create({ doc: text, selection: { anchor }, extensions: [...ext, proseMode] });
  const below = lineBelowLastBlock(at(table, table.length));
  ok("the caret after a final table is given a line below it", !!below);
  const opened = at(table, table.length).update(below ?? {}).state;
  check("…a new last line, with the caret on it", [opened.doc.toString(), opened.selection.main.head], [table + "\n", table.length + 1]);
  check("…and only one", lineBelowLastBlock(opened), null);
  check("a caret above the table asks for nothing", lineBelowLastBlock(at(table, 2)), null);
  check("text at the end asks for nothing", lineBelowLastBlock(at("פתיחה", 5)), null);
  check(
    "a state with no prose mode there asks for nothing",
    lineBelowLastBlock(EditorState.create({ doc: table, selection: { anchor: table.length } })),
    null,
  );

  // Backspace from that line: deleting it would only be undone, so the table
  // above is selected, and the next press takes it.
  let shown = opened;
  const view = { get state() { return shown; }, dispatch: (spec) => (shown = shown.update(spec).state) };
  ok("Backspace on the line below a final table is taken", selectBlockAbove(view));
  check("…and selects the table, changing nothing", [shown.doc.toString(), shown.selection.main.from, shown.selection.main.to], [table + "\n", table.indexOf("#"), table.length]);
  check("…so the next press is an ordinary one", selectBlockAbove(view), false);
  shown = at("פתיחה\n", 6);
  check("below plain text Backspace is left alone", selectBlockAbove(view), false);

  // The box: a writer over the body is drawn by the source editor; a writer
  // over the raw file is refused in words.
  check("writer × body is a source editor drawn as prose", panes.rendererOf({ scope: { part: "body" }, mode: "writer" }), "source");
  check("writer × file is refused with its reason", modeline.boxRefusal({ scope: { part: "file" }, mode: "writer" })?.key, "view.writerIsTheBodys");

  // Deleting a note (§2, the owner's setting). The rule is the engine's
  // `noteflow` service now (#444), so the stub answers what the engine answers
  // and these checks are that the view asked the right question, asked once,
  // and did what the answer said. A fake view: the state, and a dispatch that
  // applies.
  const ndoc = "לפני#הערה[עיין שם בפנים] אחרי.\n";
  install(ndoc, [inline(ndoc, "#הערה[", "עיין שם בפנים")]);
  const n = notes.notesIn(ndoc)[0];
  ok("the fixture has its note", !!n, notes.notesIn(ndoc));
  const fake = (anchor) => {
    const v = { state: EditorState.create({ doc: ndoc, selection: { anchor } }) };
    v.dispatch = (spec) => (v.state = v.state.update(spec).state);
    return v;
  };
  const whole = notes.deleteNote(ndoc, n);
  const deleted = { text: whole.text, caret: whole.caret, change: minimalChange(ndoc, whole.text) };
  {
    const v = fake(n.to);
    let said = "";
    const edits = stubEdits({
      noteFlow: (_text, op, args) => {
        if (op !== "delete-into") return { note: null, edit: null };
        // twoStep on a bare caret selects the marker and names the note.
        if (args.mode === "twoStep" && args.pos === args.to) {
          return { select: { anchor: n.from, head: n.to }, hint: "עיין שם בפנים…" };
        }
        return { edit: deleted };
      },
    });
    try {
      ok("two-step: Backspace at the marker's end is taken", notenav.deleteIntoNote(v, false, "twoStep", (w) => (said = w)));
      await settledEdits();
      check("…and only selects the marker", [v.state.selection.main.from, v.state.selection.main.to, v.state.doc.toString()], [n.from, n.to, ndoc]);
      ok("…saying the note's first words", said.includes("עיין"), said);
      const first = edits.to("noteFlow")[0];
      check("…and the engine was asked about this press", [first?.op, first?.args.pos, first?.args.to, first?.args.mode], ["delete-into", n.to, n.to, "twoStep"]);
      ok("the second Backspace deletes", notenav.deleteIntoNote(v, false, "twoStep", () => {}));
      await settledEdits();
      check("…marker and body together, one change", v.state.doc.toString(), notes.deleteNote(ndoc, n).text);
    } finally {
      edits.restore();
    }
  }
  {
    const v = fake(n.from);
    const edits = stubEdits({ noteFlow: () => ({ edit: deleted }) });
    try {
      ok("immediate: Delete at the marker's start deletes at once", notenav.deleteIntoNote(v, true, "immediate", () => {}));
      await settledEdits();
      check("…the whole note", v.state.doc.toString(), notes.deleteNote(ndoc, n).text);
      const ask = edits.to("noteFlow")[0];
      check("…asking with the direction and the setting", [ask?.op, ask?.args.forward, ask?.args.mode], ["delete-into", true, "immediate"]);
    } finally {
      edits.restore();
    }
  }
  {
    // Nothing to delete: the engine answers no edit, and the editor's own key
    // runs rather than the view guessing at what a note is.
    const v = fake(1);
    const edits = stubEdits({ noteFlow: () => ({ edit: null }) });
    try {
      ok("away from a marker the key is claimed while the engine answers", notenav.deleteIntoNote(v, false, "twoStep", () => {}));
      await settledEdits();
      check("…and then the editor's own Backspace took the character", v.state.doc.toString(), ndoc.slice(1));
    } finally {
      edits.restore();
    }
  }

  // A formatting edge, met by one key: the engine's `delete-into` answers the
  // unwrap — its `unwrap-range` is the same rule — and the view dispatches the
  // text the answer carries. The rule itself is the engine's tests'.
  {
    const d = "פתיחה #הדגשה[חשוב] סוף.\n";
    const plain = "פתיחה חשוב סוף.\n";
    const v = { state: EditorState.create({ doc: d, selection: { anchor: d.indexOf("]") + 1 } }) };
    v.dispatch = (spec) => (v.state = v.state.update(spec).state);
    const edits = stubEdits({
      noteFlow: (_text, op, args) =>
        op === "delete-into" && args.forward === false
          ? { edit: { text: plain, caret: plain.indexOf(" סוף") } }
          : { edit: null },
    });
    try {
      ok("Backspace at a command's edge is taken", notenav.deleteIntoNote(v, false, "twoStep", () => {}));
      await settledEdits();
      check("…and the document is the text the engine answered", v.state.doc.toString(), plain);
      check("…with the caret where the answer put it", v.state.selection.main.head, plain.indexOf(" סוף"));
    } finally {
      edits.restore();
    }
  }

  // UAT 14 / #126: the writer's motion skips markup and keeps the prose
  // reachable. Each row of the runs table is a fixture here; the stops are
  // CodeMirror's char step over the atomic spans `proseMode` draws, so a
  // regression that makes a scaffold char reachable, or a body char
  // unreachable, reddens this block.
  {
    // The issue's own example: `a #strong[bc] d`.
    const d = "a #הדגשה[bc] d";
    const spans = hidden(EditorState.create({ doc: d, extensions: [proseMode] }));
    check("writer: hidden scaffolding is `#הדגשה[` and `]`", spans, [[2, 9], [11, 12]]);
    check("walking right visits a, space, b, c, space, d — never the # or the brackets",
      walk(d, 0, true), [0, 1, 2, 9, 10, 11, 12, 13, 14]);
    check("walking left is the same stops in reverse", walk(d, d.length, false), [14, 13, 12, 11, 10, 9, 2, 1, 0]);
    ok("no stop lands inside the hidden `#הדגשה[` or `]`", outside(spans, walk(d, 0, true)));
    // Backspace after c (the caret at 11, the stop after the c and before the
    // hidden `]`): the char behind it is 10..11, and that is only the c.
    const afterC = EditorState.create({ doc: d, selection: { anchor: 11 }, extensions: [proseMode] });
    const back = charStep(afterC, 11, false);
    const backspaced = afterC.update({ changes: { from: back, to: 11 } }).state.doc.toString();
    check("Backspace after c deletes only the c", backspaced, "a #הדגשה[b] d");

    // Nested commands: the inner note's body is its own chip, the outer body
    // stays prose, and the outer closing bracket is skipped.
    const nested = "#הדגשה[טקסט #הערה[הערה פנימית] עוד]";
    const nspans = hidden(EditorState.create({ doc: nested, extensions: [proseMode] }));
    const nstops = walk(nested, 0, true);
    ok("nested: no stop inside any hidden span", outside(nspans, nstops));
    check("nested: the outer body is walked letter by letter", nstops.slice(0, 6), [0, 7, 8, 9, 10, 11]);
    check("nested: the inner note is crossed as one unit", [nstops.includes(30), nstops.includes(13)], [true, false]);
    ok("nested: the text after the inner note is still reachable", nstops.includes(31) && nstops.includes(32));

    // A note is one chip; the prose on either side is untouched.
    const note = "לפני#הערה[עיין שם] אחרי";
    const pspans = hidden(EditorState.create({ doc: note, extensions: [proseMode] }));
    check("note: the marker and its body are one hidden span", pspans, [[4, 18]]);
    check("note: walking right steps over the whole note", walk(note, 0, true), [0, 1, 2, 3, 4, 18, 19, 20, 21, 22, 23]);

    // A list: the opener, each item's marker and the commas are scaffolding;
    // each item's own text is prose.
    const list = "#רשימה(\n  #פריט[א],\n  #פריט[ב],\n)";
    const lspans = hidden(EditorState.create({ doc: list, extensions: [proseMode] }));
    const lstops = walk(list, 0, true);
    ok("list: no stop inside the list scaffolding", outside(lspans, lstops));
    ok("list: both item texts are reachable", lstops.includes(16) && lstops.includes(28));
    check("list: forward and backward walks are mirror images", [...lstops].reverse(), walk(list, list.length, false));

    // A table is one block.
    const table = "פתיחה\n\n#טבלה(columns: 2, [א], [ב])\nסוף";
    const tspans = hidden(EditorState.create({ doc: table, extensions: [proseMode] }));
    const tstops = walk(table, 0, true);
    ok("table: no stop inside the grid or its source", outside(tspans, tstops));
    ok("table: the text before and after it is reachable", tstops.includes(0) && tstops.includes(table.length));

    // Strings and comments are one unit each.
    for (const [label, text, hiddenRange] of [
      ["string argument", 'a #תמונה("x.png") b', [2, 17]],
      ["line comment", "a // comment\nb", [2, 12]],
      ["block comment", "a /* comment */ b", [2, 15]],
    ]) {
      const st = EditorState.create({ doc: text, extensions: [proseMode] });
      const ss = hidden(st);
      ok(`${label}: the unit is hidden`, ss.some(([f, t]) => f === hiddenRange[0] && t === hiddenRange[1]), ss);
      const stops = walk(text, 0, true);
      check(`${label}: the caret crosses it in one step`, [stops.includes(hiddenRange[0]), stops.includes(hiddenRange[0] + 1)], [true, false]);
      ok(`${label}: the text around it is reachable`, stops.includes(0) && stops.includes(text.length));
    }

    // Mixed Hebrew and English prose: every character is a stop in logical
    // order — the atomic set does not split or merge a direction run.
    const mixed = "אבג #הדגשה[abc] xyz";
    const mixedStops = walk(mixed, 0, true);
    check("mixed: prose on both sides is walked one character at a time",
      mixedStops, [0, 1, 2, 3, 4, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    ok("mixed: no stop inside the Hebrew command's scaffolding",
      outside(hidden(EditorState.create({ doc: mixed, extensions: [proseMode] })), mixedStops));
  }
}
