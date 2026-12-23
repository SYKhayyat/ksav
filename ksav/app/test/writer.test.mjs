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
import { settled, stubWords } from "./fakewords.mjs";

/** The replaced spans of a state's prose drawing, as [from, to]. */
function hidden(state) {
  const out = [];
  for (const it = atomicOf(state.field(proseMode).deco).iter(); it.value; it.next()) out.push([it.from, it.to]);
  return out;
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
}
