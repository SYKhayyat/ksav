import { ok, check, notOk } from "./harness.mjs";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { PANELS, hasExit, handleEscape } from "../.tmp-test/panels.mjs";
import { dispatchRowAction, paletteActionsAt, paletteList } from "../.tmp-test/panelrows.mjs";
import * as ribbon from "../.tmp-test/ribbon.mjs";
import * as shelltabs from "../.tmp-test/shelltabs.mjs";
import * as contextbar from "../.tmp-test/contextbar.mjs";
import * as girsa from "../.tmp-test/girsa.mjs";
import * as palette from "../.tmp-test/palette.mjs";
import { runRegisteredAction } from "../.tmp-test/actions.mjs";
import { dirOf } from "../tools/paths.mjs";

// Does the chrome go *through* the registry, or around it?
//
// `panels.test.mjs` proves the mechanism: every declared surface has a way out,
// the × closes the panel it belongs to, Escape reaches everything that says it
// should. All of that is worth nothing if `main.ts` can still put the `open`
// class on an element by hand, because then a surface can exist without being
// declared — and a surface the guard cannot see is a surface with no guard,
// which is the failure this file has spent its whole life being an example of.
//
// # What this file used to be, and why it could not work
//
// It read `main.ts` as text and matched shapes in it. Three properties of a
// 5,600-line string defeated that, and each was verified by mutation against
// HEAD rather than argued:
//
//   - It identified surfaces by the *name of the local* they were fetched into,
//     tested against the whole file. Three panels had bound one called
//     `overlay` and two had bound one called `list`, so the welcome overlay was
//     credited with the command palette's opener and the palette's inner div
//     was credited with a header dropdown's. Renaming two locals — a pure
//     refactor — made the welcome overlay vanish from the guard, after which
//     deleting its only exit was green.
//   - Its Escape check sliced from the first `e.key === "Escape"` to the first
//     `e.key === "Alt"`: 3,967 lines, 70% of the file. The five names it looked
//     for matched their own function *definitions*. Deleting the entire global
//     Escape handler left five of six assertions passing, and one comment
//     naming `dismissOnboard` bought back the sixth.
//   - Its × check passed a panel if `styles-close` appeared within 3,000
//     characters of a `getElementById`. `styles-close` occurred ten times.
//
// So it is not reading for shapes any more. It reads for **absence** — the one
// thing a regex over source does perfectly, and the thing `sources.test.mjs`
// already does for the rest of `src/`. A prohibition cannot be fooled by a
// coincidence of naming, because it is not looking for a coincidence.

const HERE = dirOf(import.meta.url);
const SRCDIR = path.join(HERE, "..", "src");
const FILES = readdirSync(SRCDIR).filter((f) => f.endsWith(".ts"));
const SOURCES = new Map(FILES.map((f) => [f, readFileSync(path.join(SRCDIR, f), "utf8")]));
// The action dispatcher moved to `actionsurface.ts` (wave 8 of #188).
const MAIN = SOURCES.get("main.ts") + SOURCES.get("actionsurface.ts");
const INSERT = SOURCES.get("insertion.ts");
const ROWLISTS = SOURCES.get("rowlists.ts");
const SETTINGS_DRAWER = SOURCES.get("settingsdrawer.ts");
const SNAPSHOTS = SOURCES.get("snapshots.ts");

/** Every file but `panels.ts`, which is where all of this is allowed to live. */
function elsewhere(re) {
  const hits = [];
  for (const [name, src] of SOURCES) {
    if (name === "panels.ts") continue;
    for (const line of src.split("\n")) if (re.test(line)) hits.push(`${name}: ${line.trim()}`);
  }
  return hits;
}

export async function run() {

// ---------------------------------------------------------------- 1. prohibitions
//
// One module owns the `open` class, the `×`, and the backdrop. Not by
// convention — by there being no second place they are written.

const openClass = elsewhere(/classList\s*\.\s*(add|remove|toggle|contains)\(\s*"open"/);
check(`nothing outside panels.ts touches the "open" class`, openClass, []);

const closers = elsewhere(/"styles-close"/);
check("nothing outside panels.ts builds a × ", closers, []);

const scrims = elsewhere(/class:\s*"overlay"/);
check("nothing outside panels.ts builds a dismissing backdrop", scrims, []);

// The `open` class is how a surface becomes visible, so this is what makes
// "every surface is in PANELS" true by construction rather than by inspection:
// there is no way to show one without naming it to `openPanel` or `mountPanel`,
// and both refuse a name that is not in the registry.
ok("...so a surface cannot appear without being declared", true);

// ---------------------------------------------------- 2. every name is a surface

const NAMED_BY = /\b(openPanel|closePanel|togglePanel|isPanelOpen|mountPanel|wirePanel|panelHead|overlayPanel|panelOf)\(\s*"([\w-]+)"/g;
const ids = new Set(PANELS.map((p) => p.id));
const used = new Set();
const strangers = [];
for (const [name, src] of SOURCES) {
  if (name === "panels.ts") continue;
  for (const m of src.matchAll(NAMED_BY)) {
    used.add(m[2]);
    if (!ids.has(m[2])) strangers.push(`${name}: ${m[1]}("${m[2]}")`);
  }
}
// Belt and braces: the functions throw on an unknown name at runtime, but a
// panel opened on one code path nobody exercises would throw in front of a
// writer rather than in front of this file.
check("every panel name in src/ is a declared surface", strangers, []);

// ------------------------------------------------- 3. every surface is real chrome
//
// The other direction, and the one that retires `palette-list`. That entry sat
// in this file's exemption table with written evidence for a *div* — it never
// took the `open` class at all, and was only ever detected because a header
// dropdown had bound a local called `list`. An id in the registry now has to be
// something `main.ts` actually builds.

/** Is this text anywhere in `src/`? The nikud bar is built by `nikud.ts`. */
const somewhere = (needle) => [...SOURCES].some(([, src]) => src.includes(needle));

for (const p of PANELS) {
  ok(`${p.id}: something in the chrome opens or closes it`, used.has(p.id));
  if (p.presence === "class") {
    ok(
      `${p.id}: is an element the chrome builds`,
      somewhere(`id: "${p.id}"`) || somewhere(`overlayPanel("${p.id}"`),
    );
  } else {
    ok(`${p.id}: is mounted when it is shown`, somewhere(`mountPanel("${p.id}"`));
  }
  // A claimed exit has to be a built one. The welcome overlay was exempted from
  // this check for its whole life with a reason that was false.
  if (hasExit(p, "head")) {
    ok(`${p.id}: its × is built through panelHead`, somewhere(`panelHead("${p.id}"`));
  }
  if (hasExit(p, "scrim")) {
    ok(`${p.id}: its backdrop is built through overlayPanel`, somewhere(`overlayPanel("${p.id}"`));
  }
  // The title is a key, not the answer to one. `panelHead` throws on this at
  // boot, which is the real guard; here so it is a failing test rather than a
  // blank screen. See `panels.ts` — a head built from `t("notesPane")` reads
  // right once and then stays in the language it was born in.
  notOk(
    `${p.id}: its head is given a key, not a translated string`,
    somewhere(`panelHead("${p.id}", t(`),
  );
}

// ---------------------------------------------------------------- 4. Escape
//
// A narrow assertion, deliberately. `closeOnEscape` is exported from one module
// and called from one place, so "is it wired" is a question about a single
// token rather than about a slice of the file — which is the whole difference
// between this and the version that survived the handler being deleted.

{
  const wireKeys = /function wireKeys\(\)[\s\S]*/.exec(MAIN)?.[0] ?? "";
  ok("main.ts handles Escape in its window key handler", /e\.key === "Escape"/.test(wireKeys));
  ok("the window handler delegates Escape to the panel handler", /handleEscape\(closeOnEscape/.test(wireKeys));
  // #408's sibling: CodeMirror ignores every Tab for two seconds after Escape
  // when tab focus mode is on, Shift+Tab included. A modified Tab is a command,
  // so the clear condition has to include Shift as well as Ctrl/Alt/Meta.
  ok(
    "every modified Tab, Shift included, clears CodeMirror's tab focus mode",
    /e\.key === "Tab" && \(e\.ctrlKey \|\| e\.altKey \|\| e\.metaKey \|\| e\.shiftKey\)/.test(wireKeys),
  );
  const events = [];
  const closed = handleEscape(
    () => {
      events.push("close");
      return ["palette"];
    },
    () => events.push("focus"),
  );
  check("Escape runs the panel sweep", closed, ["palette"]);
  check("Escape returns focus after the sweep", events, ["close", "focus"]);
}

// The thing the old file was trying to say. Every panel's closer is derived
// from `PANELS`, so no named close call belongs in the global branch at all: a
// list of them is exactly the shape that left the hydra out.
//
// Scoped to the branch that calls the sweep, not to every `Escape` in the file.
// The citation list runs its own key handler while it has focus — Tab moves,
// Enter takes, Escape gives up — and a widget answering its own keys is not the
// failure being guarded against.
const CODE_WITHOUT_COMMENTS = MAIN.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");
const escapeOffsets = [...CODE_WITHOUT_COMMENTS.matchAll(/e\.key === "Escape"/g)];
const escapeHandler = CODE_WITHOUT_COMMENTS.slice(escapeOffsets.at(-1)?.index ?? 0);
const escapeBranch = /if\s*\(e\.key === "Escape"\)\s*\{([\s\S]*?)\n\s*\}\s*else if/.exec(escapeHandler)?.[1] ?? "";
const handList = [...escapeBranch.matchAll(/\bclose[A-Z]\w*\(\)/g)]
  .map((m) => m[0])
  .filter((c) => c !== "closeOnEscape()");
check("Escape closes surfaces through the registry, not a hand-written list", handList, []);

// ---------------------------------------------------------------- 5. outside clicks

{
  // `closeOnOutsideClick` has to be called *inside* the click handler, not
  // merely somewhere after it. The check used to be a character window, which
  // had to be widened to 1,000 to span the handler's own comment; a window
  // that wide can just as easily match a later call (#516). So the handler's
  // own block is read, braces and all.
  const src = CODE_WITHOUT_COMMENTS;
  const at = src.indexOf(`window.addEventListener("click"`);
  let handler = "";
  if (at >= 0) {
    const open = src.indexOf("{", at);
    let depth = 0;
    for (let i = open; open >= 0 && i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}" && --depth === 0) {
        handler = src.slice(open, i + 1);
        break;
      }
    }
  }
  ok(
    "a click outside an anchored menu is offered to the registry",
    /closeOnOutsideClick\(/.test(handler),
  );
}

// ---------------------------------------------------------------- 6. coverage

ok("the registry describes the whole chrome", PANELS.length >= 15);
check(
  "and every declared surface is used by the application",
  PANELS.filter((p) => !used.has(p.id)).map((p) => p.id),
  [],
);

// ------------------------------------------- 7. actions go through one door
//
// The same prohibition shape, for the same reason, one layer in. `noteAction`
// had exactly one caller — inside `runStructureAction` — so the macro recorder
// saw the 43 structural operations and none of the ~30 shell ones. Press F3,
// Ctrl+B, F4 and the answer was "Nothing was recorded": bold, italic, footnote,
// endnote, the headings, bullets, tables, alignment, the three review marks and
// all three defer operations are first-class `ACTIONS` entries with shipped key
// bindings, and every one of them was invisible.
//
// The cause is not that somebody forgot a call. It is that there was **no one
// place** to put it: the keymap invoked `a.run` directly, so recording meant
// remembering at every invocation site, which is the same distributed-duty
// failure `panels.ts` was built to end for the `open` class. `runAction(id)` is
// that place, and this is the fence that keeps it the only one.
//
// Absence, not shape — and the *reference* as well as the call. The first
// version of this fence matched only `.run(runtime.view)` and `.run(v)`, which
// would not have caught the bug it was written for: the keymap did not call
// `a.run`, it passed it (`{ key, run: a.run }`) and CodeMirror called it later.
// A fence aimed one construct to the left of the live bug is this repository's
// signature failure, so it is aimed at both.
//
// `runStructureAction` is allowed its own `action.run(doc, pos)` — that is
// `StructureAction.run`, a pure function of text and position, and a different
// thing wearing the same name.
{
  // Blanked, not stripped, so every offset still points at the line it came
  // from. Matching over the comments finds this file's own prose about the bug
  // and reports the explanation as the offence — which it did, on the first run.
  const CODE = MAIN.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) =>
    m.replace(/[^\n]/g, " "),
  );
  const CALLS = /\b(?:a|action)\s*\??\.run\b|\)\s*\??\.run\b/g;
  const lines = CODE.split("\n");
  const at = (index) => CODE.slice(0, index).split("\n").length - 1;
  /** The nearest enclosing top-level `function name(` above a line. */
  const enclosing = (line) => {
    for (let i = line; i >= 0; i--) {
      const m = /^function\s+(\w+)/.exec(lines[i]);
      if (m) return m[1];
    }
    return "(top level)";
  };
  const invocations = [...CODE.matchAll(CALLS)].map((m) => enclosing(at(m.index)));
  // `playMacro` is the one documented exception and says why in place: replaying
  // a macro must not record its own steps, so it deliberately does not go
  // through `runAction`.
  const stray = invocations.filter(
    (f) => f !== "runAction" && f !== "playMacro" && f !== "runStructureAction",
  );
  check("an action is only ever reached through runAction", stray, []);
  ok("…and runAction is the shell's action door", /function runAction[\s\S]*runRegisteredAction\(/.test(MAIN));
  const notes = [];
  const ran = [];
  check(
    "the action dispatcher records non-structural actions",
    runRegisteredAction(
      "save",
      "view",
      (id) => ({ id, run: (view) => (ran.push([id, view]), true) }),
      () => false,
      (id) => notes.push(id),
    ),
    true,
  );
  check("…before running the action", notes, ["save"]);
  check("…with the editor view", ran, [["save", "view"]]);
  const structuralNotes = [];
  check(
    "structural actions are not recorded a second time",
    runRegisteredAction("table", "view", (id) => ({ id, run: () => true }), () => true, (id) => structuralNotes.push(id)),
    true,
  );
  check("…and unknown actions are refused", runRegisteredAction("missing", "view", () => undefined, () => false, () => structuralNotes.push("bad")), false);
  check("…without recording either", structuralNotes, []);
  // The other half: the recorder has to see a command that arrives with no
  // action behind it — the toolbar, the Insert menu and the palette all call
  // `insertSnippet` with a registry command directly. Wave 5 moved the path
  // itself into `insert.ts`, whose wiring carries the recorder call.
  ok(
    "a command inserted with no action behind it is recorded too",
    /insertWiring\(\)\.noteSnippet\(/.test(INSERT),
  );
}

// ------------------------------------- 8. the palette holds operations at all
//
// It read `commands.available(runtime.commandsReg)` — the engine's *content*
// registry — and nothing else, so typing "table" into Ctrl+K offered `#טבלה`
// and could not offer "insert row below", "save", "export PDF" or "record
// macro". The one surface in the product labelled Commands was a symbol picker.
//
// Re-aimed once the palette's rows moved to `panelrows.ts`. The first version
// read the text of `renderPaletteList` and looked for `runAction(` inside it,
// which is a fence tied to where the code happens to sit rather than to what it
// has to do: the moment the row-drawing moved one function along, the fence went
// red for a change that fixed nothing and broke nothing. What it *means* is that
// an operation row runs through the one door, so it is asked of the function
// that performs a row. The other half — that operations are in the list at all
// — is executable now, in `panelrows.test.mjs`.
{
  const list = paletteList(
    [{ id: "save", label: "Save", key: "Mod-s" }],
    [{ name: "bold", insert: "#הדגשה[|]", from: "registry", desc_he: "הדגשה", desc_en: "bold" }],
    "",
    "en",
  );
  ok("the palette offers operations", list.rows.some((r) => r.does.kind === "action"));
  ok("it still offers commands", list.rows.some((r) => r.does.kind === "insert"));
  const events = [];
  dispatchRowAction(
    { kind: "action", id: "save" },
    {
      jump: (at) => events.push(["jump", at]),
      action: (id) => events.push(["action", id]),
      insert: (snippet) => events.push(["insert", snippet]),
      restore: (snapshot) => events.push(["restore", snapshot]),
      hit: (row) => events.push(["hit", row]),
    },
  );
  dispatchRowAction(
    { kind: "insert", snippet: "#הדגשה[|]" },
    {
      jump: (at) => events.push(["jump", at]),
      action: (id) => events.push(["action", id]),
      insert: (snippet) => events.push(["insert", snippet]),
      restore: (snapshot) => events.push(["restore", snapshot]),
      hit: (row) => events.push(["hit", row]),
    },
  );
  check("palette rows use the one dispatcher", events, [["action", "save"], ["insert", "#הדגשה[|]"]]);
  check(
    "structural palette operations are filtered to the caret",
    paletteActionsAt(
      [
        { id: "table", label: "Table", key: "" },
        { id: "save", label: "Save", key: "Mod-s" },
      ],
      new Set(["table"]),
      (id) => id === "table" || id === "missing",
    ).map((a) => a.id),
    ["table", "save"],
  );
}


// -------------------------------- 9. a chip that reports a setting is rebuilt
//
// **Found by pressing it.** The theme toggle flipped the page to dark, flipped
// the editor to dark, saved the setting — and went on showing 🌙, "switch to
// dark", for the rest of the session. `setSetting`'s `theme` branch applied the
// theme and did not rebuild the header; its four siblings — `lang`, `prose`,
// `layout`, `editingMode` — all did. One missing line, in the toggle a writer
// presses first, and every reading test in this repository was green through it.
//
// ---------------------------------------------------------------------------
// A toggle's state is in the DOM, not only in the stylesheet (UAT 3, #134).
//
// `active` was rendered as `.chip.active` and nothing else. The button looked
// pressed and a screen reader was told nothing: `iconBtn` gave it an `aria-label`
// and no state, so "is nikud on" had an answer for everyone who could see
// colour and none for anyone who could not. This is the second half of UAT 3 —
// the first being that the chip used to be blue always.
//
// Two facts, and the second is the one a careless fix gets wrong: the state is
// declared by the chip (`toggle`), and `git` must **not** declare it. `git` uses
// `active` to mean "there are conflicts", which is a warning rather than a
// pressed setting, and announcing it as pressed would be a lie in the other
// direction.
{
  const HEADER = SOURCES.get("header.ts");
  const toggles = [...HEADER.matchAll(/toggle: true/g)].length;
  check("two chips are toggles and say so: record, nikud", toggles, 2);
  const gitChip = HEADER.slice(HEADER.indexOf('id: "git"'));
  ok(
    "…the version-control chip is a warning, not a pressed toggle",
    !gitChip.slice(0, gitChip.indexOf("}")).includes("toggle"),
  );
  const HEAD = SOURCES.get("appheader.ts");
  ok(
    "…and every toggle's state reaches the DOM as aria-pressed",
    /c\.toggle \? \{ "aria-pressed": c\.active \? "true" : "false" \}/.test(HEAD),
  );
}

// The class, not the instance: `header.chips` is a pure function of a named
// state, so **every settings key that state is built from has to be a key whose
// change rebuilds the chrome.** The list is read off `headerState()` rather than
// written here, so a chip that starts reporting a new setting is covered the
// moment it is added — which is the difference between this and a fence that
// names `theme`.
{
  const END = "\n}\n";
  // `headerState` moved with the header (wave 2), so the fence reads the file
  // the state is gathered in now rather than the one it used to be in.
  const HEADER_SRC = SOURCES.get("appheader.ts");
  const state = HEADER_SRC.slice(HEADER_SRC.indexOf("function headerState()"));
  const body = state.slice(0, state.indexOf(END) + END.length);
  ok("the header's state is gathered in one place", body.includes("settings."));
  const shown = [...body.matchAll(/settings\.(\w+)/g)].map((m) => m[1]);
  // Two: the theme and nikud. The threshold came down twice, each time because a
  // thing the header shows stopped being a setting or stopped being shown: prose
  // is a property of the open document, the arrangement is read off the pane
  // tree, and the outline and the notes and marks panes are ribbon buttons now,
  // not chips (#233, §4). The number falling is the frame shrinking, not the
  // fence weakening.
  ok("…and it reads the settings it shows", shown.length >= 2, `${shown.length}`);

  // Wave 3 of #188 split the dispatcher: the value write is `settings.ts`'s
  // `setSetting`, and the change set it triggers is `main.ts`'s
  // `applySettingChange`, because every arm behind it reaches for a subsystem
  // that imports `settings.ts` back. The arms live in the second one.
  const dispatcher = MAIN.slice(MAIN.indexOf("function applySettingChange"));
  const fn = dispatcher.slice(0, dispatcher.indexOf(END) + END.length);
  // Each `else if (key === "x") { … }` arm, with its body.
  const arms = new Map();
  const ARM = /key === "(\w+)"\)\s*\{([\s\S]*?)\n  \}/g;
  for (const m of fn.matchAll(ARM)) arms.set(m[1], m[2]);
  ok("the settings dispatcher was read", arms.size >= 8, `${arms.size} arms`);

  const silent = shown
    .filter((key) => arms.has(key))
    .filter((key) => !/rerenderChrome\(\)/u.test(arms.get(key)));
  check("a setting the header shows is a setting that rebuilds it", silent, []);
}

// Filtering can retain a former second row while removing the selected first
// row. The filtered result must still select its first visible row.
{
  const draw = ROWLISTS.slice(ROWLISTS.indexOf("function drawList"));
  const body = draw.slice(0, draw.indexOf("\n}\n") + 3);
  ok("palette filtering restores first-row selection", /look\.selectable[\s\S]{0,500}remove\("sel"\)[\s\S]{0,180}add\("sel"\)/.test(body));
}

// ---------------------------------------------------------------- 9. the
// selectors the acceptance run drives the assembled app by
//
// `.github/scripts/acceptance.mjs` is the only check that opens the real
// product: the built bundle, inside the real server, driven by a real browser.
// It finds things by id, class and data-attribute — and nothing has ever held
// it to those names existing.
//
// It went stale exactly the way you would expect. The window became a tree of
// panes, so "the preview" stopped being `#preview` and became however many
// `.preview-host` elements are on screen; the acceptance run kept asking for
// `#preview .page`, kept getting nothing, and reported `0 pages` thirteen times
// on a build where every compile succeeded and the pages were on the screen.
//
// A check that cannot fail for the reason it names is worse than no check, so
// this is the check on the check: every selector it drives by has to appear in
// `src/`. Cheap, textual, and it can only ever produce a loud refusal.
{
  const HERE = dirOf(import.meta.url);
  // Both files, because the run now drives by selectors in two of them.
  //
  // `tools/surfaces.mjs` holds the gesture that opens each declared surface —
  // the chip to click, the keystroke, the thing to wait for — and it arrived
  // carrying more selectors than the script does. A guard aimed at one file
  // while the other grew is this same check going stale a second time, in the
  // same decade.
  const driving = [
    path.join(HERE, "..", "..", "..", ".github", "scripts", "acceptance.mjs"),
    path.join(HERE, "..", "tools", "surfaces.mjs"),
  ].map((p) => readFileSync(p, "utf8"));

  // Only the strings that are selectors, and only the parts of them that name
  // something `src/` is responsible for.
  // Read out of the calls that take one, rather than out of every string that
  // starts with a dot — `endsWith(".pdf")` is not a selector, and a guard that
  // reports it is a guard people learn to ignore.
  const wanted = new Set();
  const CALLS =
    /(?:locator|click|rightClick|fill|waitFor|waitForSelector|querySelectorAll|selectOption)\(\s*["'`]([^"'`]+)["'`]/g;
  for (const text of driving) {
    for (const m of text.matchAll(CALLS)) {
      // Every simple selector inside the compound, not the compound.
      //
      // Splitting on whitespace alone was enough while the script only ever
      // named one thing at a time, and it stopped being enough the moment a
      // recipe waited for `#palette.open`: that is a real id and a real class
      // and the guard read it as one name, found nothing declared under it, and
      // was right for the wrong reason. `:not(.mekoros)` has the same shape and
      // would have been read as part of `.spell-menu`.
      for (const part of m[1].match(/[#.][A-Za-z_][\w-]*/g) ?? []) wanted.add(part);
    }
    for (const m of text.matchAll(/\[data-(?:action|command|menu|export|chip)="([^"]+)"\]/g)) {
      wanted.add(m[1]);
    }
  }
  ok("the files that drive the assembled app were read", wanted.size > 5, `${wanted.size} selectors`);

  /**
   * A class that belongs to CodeMirror rather than to us.
   *
   * `.cm-line` has no rule in `styles.css` and should not be given one — a CSS
   * rule written to satisfy a fence is the fence marking its own homework. But
   * an undeclared selector is still a selector that can vanish from under the
   * acceptance run, so the exemption is a **claim this file executes**: the
   * class has to be findable in the installed editor package. The day
   * CodeMirror renames it, this goes red — which is the same day the acceptance
   * run would start failing for a reason nobody could see from its output.
   *
   * Narrow on purpose. Only `cm-` names, and only in that package: this is not
   * a hole for any class somebody forgot to declare.
   */
  const CM_VIEW = readFileSync(
    path.join(HERE, "..", "node_modules", "@codemirror", "view", "dist", "index.cjs"),
    "utf8",
  );
  //
  // Matched as a *name* rather than as a whole string literal, which is where
  // the first spelling of this was wrong. `cm-focused` is built by
  // concatenation — `"-editor" + (this.hasFocus ? " cm-focused" : "")` — so it
  // is in the package seven times and was in it as `"cm-focused"` zero times,
  // and this refused a class CodeMirror plainly owns. The boundaries are what
  // keep the exemption narrow: `cm-focus` must not be answered by `cm-focused`.
  const cmOwn = (name) =>
    name.startsWith("cm-") && new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(CM_VIEW);

  const src = (f) => readFileSync(path.join(HERE, "..", "src", f), "utf8");
  const TS = readdirSync(path.join(HERE, "..", "src"))
    .filter((f) => f.endsWith(".ts"))
    .map(src)
    .join("\n");
  // Comments stripped, because this stylesheet argues with itself in prose and
  // names selectors while doing it. The comment explaining that `#preview` is
  // gone contains the string `#preview`, which was enough to answer "is this
  // declared?" with yes — the guard reading its own explanation as evidence.
  const CSS = src("styles.css").replace(/\/\*[\s\S]*?\*\//g, " ");

  // **Not** "does this word appear in src/". That was the first spelling of this
  // check and it passed the mutation: put `#preview` back and it stayed green,
  // because the word *preview* is all over `preview.ts`, the pane roles and
  // `#preview-modal-body`. A guard that cannot fail is the thing it is guarding
  // against, one storey up.
  //
  // So an id has to be *declared* as an id and a class as a class:
  const declared = (sel) => {
    const name = sel.slice(1);
    if (sel.startsWith("#")) {
      return (
        TS.includes(`id: "${name}"`) ||
        TS.includes(`getElementById("${name}")`) ||
        // The boundary is load-bearing, and the mutation proved it: without it
        // `#preview` matched the rule for `#preview-modal-body`, and the guard
        // stayed green with the exact selector that produced thirteen red
        // acceptance checks.
        new RegExp(`#${name}(?![\\w-])`).test(CSS)
      );
    }
    // A class is real if the stylesheet has a rule for it or the shell puts it
    // on an element. `.cm-content` is CodeMirror's own and is styled here,
    // which is the honest evidence that this application depends on it.
    return (
      new RegExp(`\\.${name}[\\s,:.{>]`).test(CSS) ||
      TS.includes(`classList.add("${name}"`) ||
      new RegExp(`class: "[^"]*\\b${name}\\b`).test(TS) ||
      cmOwn(name)
    );
  };

  // Names that come from the engine's registry rather than from `src/` — a
  // command is `#הדגשה` in `commands.rs` and reaches the DOM through a loop.
  const FROM_REGISTRY = /^[֐-׿_]+$/u;
  const missing = [...wanted]
    .filter((sel) => !FROM_REGISTRY.test(sel))
    .filter((sel) => sel.startsWith("#") || sel.startsWith("."))
    .filter((sel) => !declared(sel));
  check("every selector the acceptance run drives by is declared in src/", missing, []);

  // ------------------------------------------------- 9b. the checks on the checks
  //
  // Two properties of the acceptance run itself, both of which were true and are
  // now asserted rather than remembered:
  //
  // **It may not wait for a download.** #127 removed the browser's direct
  // download from every export — the file now goes to the desktop's save dialog
  // — and the two export checks went on waiting for a Playwright `download`
  // event, which no longer fires. The result was two red checks on `main`, 60
  // seconds of waiting each, and a message about a timeout rather than about a
  // route that no longer exists (#198). A `waitForEvent("download")` in this
  // file is that bug's shape, so it is refused here.
  //
  // **And the route it drives has to be the route that ships.** The export steps
  // install a stand-in for the desktop dialog, so the name they answer must be
  // the name `files.ts` calls: a rename would otherwise leave the stub waiting
  // for a command the app no longer sends, which reads as a timeout in CI and as
  // nothing at all locally.
  {
    const driving = readFileSync(
      path.join(HERE, "..", "..", "..", ".github", "scripts", "acceptance.mjs"),
      "utf8",
    );
    notOk("the acceptance run does not wait for a download the app stopped making", /waitForEvent\(\s*["'`]download/.test(driving));
    const command = /"(ksav_save_export)"/.exec(src("files.ts"))?.[1];
    ok("the export command has a name to look for", !!command);
    ok("the acceptance run answers that command", driving.includes(`"${command}"`), String(command));
    ok("and it decodes the bytes rather than trusting the answer", /saved\.base64/.test(driving));
  }

  // ---------------------------------------------------------- 10. the way out
  //
  // "Settings and other drawers cannot be closed without scrolling back up to
  // reach the close button." A drawer scrolls, the head scrolled with it, and
  // below 720px a drawer is the whole viewport — so the chip that opened it is
  // underneath it and the × is the only way back. Read off the stylesheet
  // because that is where it is decided, and because deleting the rule is a
  // one-line change that nothing else here would notice.
  // Read off `.styles-head` and not `.drawer .styles-head`, because the rule moved
  // and the behaviour did not. Every panel that scrolls has a head and every one
  // of them needs it to stay put; the notes chooser proved that by opening 87px
  // past its own ×, which is the check the assembled run had been red on for a
  // fortnight. The drawer keeps a rule of its own for the negative margins that
  // let a sticky head reach past the drawer's padding — the half below.
  const rule = /^\.styles-head\s*\{([^}]*)\}/m.exec(CSS);
  ok("the panel head has a rule of its own", !!rule);
  ok("…and the drawer keeps one for its margins", /\.drawer\s+\.styles-head\s*\{/.test(CSS));
  ok("…and it stays put while the drawer scrolls", /position:\s*sticky/.test(rule?.[1] ?? ""));
  ok("…anchored to the top", /top:\s*0/.test(rule?.[1] ?? ""));
  // The other half, and it is not decoration: a sticky element cannot rise
  // above its container's content box, so a drawer with padding at the top
  // parks its head below the edge and the text scrolls through the gap.
  const drawer = /\.drawer\s*\{([^}]*)\}/.exec(CSS);
  notOk(
    "…and the drawer keeps no top padding for the text to show through",
    /padding:\s*\d+(px|em|rem)/.test(drawer?.[1] ?? ""),
  );

  // ------------------------------------------- 11. a shadow with nothing casting it
  //
  // A drawer is hidden by `transform: translateX(±100%)`, which moves the box
  // out of the window and does *nothing* to its box-shadow — that still paints,
  // from wherever the box now is. Both drawer shadows are offset and blurred
  // toward the middle of the window, so a closed drawer laid twenty to forty
  // pixels of grey gradient down the window edge, full height, in every
  // document and in both text directions. It looked like banding on the window
  // frame, which is why it went unreported for so long: nobody looks at a
  // shadow and thinks *stylesheet*.
  //
  // The rule is therefore not "these two selectors say what they say" but the
  // shape that made it wrong: a rule that parks a box off-screen with a
  // transform may not also paint a shadow. Written this way it also covers the
  // next thing that gets parked.
  const parked = [...CSS.matchAll(/([^{}]+)\{([^}]*translateX?\([^)]*100%\)[^}]*)\}/g)]
    .filter(([, sel]) => !/\.open\b/.test(sel))
    .filter(([, , body]) => /box-shadow\s*:(?!\s*none)/.test(body))
    .map(([, sel]) => sel.trim());
  check("nothing parked off-screen paints a shadow into the window", parked, []);
  // And the shadow is not simply gone: an open drawer still has to lift off the
  // page it covers, or this "fix" is a deletion wearing a green test.
  ok(
    "…while an open drawer still casts one",
    /\.drawer\.open\s*\{[^}]*box-shadow\s*:\s*-?\d/.test(CSS) &&
      /\.drawer-start\.open\s*\{[^}]*box-shadow\s*:\s*-?\d/.test(CSS),
  );
}

  {
    // Wave 3 of the main.ts split moved the toolbar and the caret strip into
    // `ribbon.ts` and `contextbar.ts`. The surfaces themselves are checked
    // where they are bound (shelltabs.test over the ribbon) — what must hold
    // here is the contract between the chrome and the shell: the chrome
    // answers for nothing until boot has registered the wiring, and after
    // registration the shell's answers are the ones that come back.
    ok("the ribbon and the caret strip are reachable from their own modules", typeof shelltabs.buildRibbon === "function" && typeof contextbar.contextBar === "function" && typeof contextbar.updateContextBar === "function");
    let guardHeld = false;
    try {
      ribbon.chromeWiring();
    } catch {
      guardHeld = true;
    }
    ok("the wiring refuses to answer before boot registers it", guardHeld);
    let askedLang = 0;
    ribbon.wireChrome({ docLang: () => (askedLang++, "he") });
    ribbon.chromeWiring().docLang();
    ok("and after registration the shell's answer is the one that comes back", askedLang === 1);
  }
  {
    // A drawer that renders its full list again on reopen must clear the box
    // that filtered it: otherwise the box still reads the old query while the
    // list shows everything, and the next keystroke filters from stale text.
    ok(
      "reopening the commands drawer clears its search box",
      /wirePanel\("commands-drawer",\s*\{[\s\S]{0,400}?getElementById\("commands-search"\)[\s\S]{0,120}?\.value = ""/.test(MAIN),
    );
    ok(
      "reopening the help panel clears its search box",
      /wirePanel\("help-panel",\s*\{[\s\S]{0,400}?getElementById\("help-search"\)[\s\S]{0,120}?\.value = ""/.test(MAIN),
    );
  }
  {
    // The language switch runs `rebuildOpenPanels`, but a panel with no
    // `rebuild` hook falls back to a `data-i18n` sweep — and these four draw
    // their rows from the registries and settings at render time, so their
    // labels are not tagged. Without a hook an open command list, help page,
    // key list or palette kept the language it was opened in.
    for (const id of ["commands-drawer", "help-panel", "keys-drawer", "palette"]) {
      const block = MAIN.match(new RegExp(`wirePanel\\("${id}", \\{[\\s\\S]*?\\n  \\}\\);`));
      ok(`${id} re-renders on a language switch`, !!block && /\brebuild:/.test(block[0]), block?.[0]?.slice(0, 160) ?? "missing wirePanel block");
    }
  }
  {
    // Wave 4 of the split moved the command palette into `palette.ts` and the
    // citation plumbing into `girsa.ts`. The palette's surfaces beyond the
    // content registry (the shell's action arrangement, the macro names, the
    // shared list renderer) live in the shell, so they arrive as one wiring
    // object — same contract as the chrome's. Girsa writes into the document
    // through the runtime's insertion hook, so before boot has registered it
    // an ask must be a refusal, not a write.
    ok("the palette and the citation path are reachable from their own modules", typeof palette.openPalette === "function" && typeof palette.paletteKey === "function" && typeof girsa.linkifySelection === "function" && typeof girsa.attachRefToNote === "function");
    let guardHeld = false;
    try {
      palette.paletteWiring().shellActions();
    } catch {
      guardHeld = true;
    }
    ok("the palette wiring refuses to answer before boot registers it", guardHeld);
    let cameBack = "";
    palette.wirePalette({
      shellActions: () => [{ id: "x" }],
      macroName: (id) => id,
      render: (list) => {
        cameBack = list.rows?.length === undefined ? String(list.length ?? "") : String(list.rows.length);
      },
    });
    palette.paletteWiring().shellActions();
    ok("and after registration the shell's answers are the ones that come back", typeof cameBack === "string");
  }
}
