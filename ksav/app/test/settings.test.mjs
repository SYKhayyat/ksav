// The writer's preferences: whether they survive a reload, and what happens
// when they cannot be read.
//
// # Why this file exists
//
// `settings.ts` decides everything a person has chosen about how they work —
// theme, layout, spell-check, sync scrolling, every keybinding, the
// editing mode — and it had **no test file**. That is the tell this repository
// has learned to read, and this is what was behind it:
//
//     const settings = loadSettings();   // line 167
//     …
//     export const PAGE_FIELDS = [ … ];  // line 190
//
// `loadSettings` reads `PAGE_FIELDS`. It is called at module scope, above the
// `const` that declares it, so it ran inside that binding's temporal dead zone
// and threw `ReferenceError: Cannot access 'PAGE_FIELDS' before initialization`
// — on every boot, in every build, since the day page setup was split out.
//
// The `catch` then did exactly what it was written to do: returned the shipped
// defaults. It was written for a corrupted JSON blob, and it absorbed a
// **programming error** with the same shrug. So no preference had ever survived
// a reload, and nothing anywhere said so. The settings drawer stayed honest for
// the length of one session, because `settings` is mutated in place, and every
// reload quietly un-chose all of it.
//
// That is the whole of "emacs mode does nothing": `boot` reads
// `settings.editingMode`, found `"default"`, and never applied the mode. The
// keymap-precedence investigation that preceded this was chasing a tie that was
// never contested.
//
// So the assertions here are of two kinds. Some are "does a stored preference
// come back", which is the feature. The rest are "does a failure to load say
// so", which is the reason this one lasted years.

import { check, ok, notOk, resetStorage } from "./harness.mjs";
import * as settings from "../.tmp-test/settings.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { dirOf } from "../tools/paths.mjs";
import { hasKey } from "../.tmp-test/i18n.mjs";
import { whereInSource } from "./source.mjs";

const SRC = path.resolve(dirOf(import.meta.url), "..", "src");

/**
 * Read the preferences that would be loaded from a given stored blob.
 *
 * `loadSettings` is exported for exactly this. The alternative — importing the
 * module afresh per case so the `settings` binding is re-evaluated — depends on
 * the module cache and on `localStorage` having been cleared in the right
 * order, and the first draft of this file was quietly reading the previous
 * case's blob because of it. The function *is* the unit; the exported `settings`
 * is one call to it.
 */
function stored(raw) {
  localStorage.clear();
  if (raw !== undefined) localStorage.setItem("ksav.settings", raw);
  return settings.loadSettings();
}

/**
 * A setting's **note** belongs beside its own control.
 *
 * The one every other fence here cannot see, because nothing can: a note is
 * just a string that exists and a control is just a key that is reachable, and
 * the failure mode is **two correct things in the wrong order**.
 *
 * It happened. `showWhitespaceNote` — which explains that showing whitespace
 * matters because *whitespace in a Ksav document prints*, the most useful note
 * in the drawer — sat fourteen rows below its own checkbox, under the *indent*
 * dials, where it read as an explanation of the indent settings. Both halves
 * passed every other check: the key was in `settings.ts`, the label was
 * translated, the control existed, and `settings_keys.test.mjs` was green.
 *
 * # What makes this fence real
 #
 * The first version searched for the *key string* before the note, and it
 **passed with the note in the wrong place** — because `"showWhitespace"` also
 appears in the file for the settings machinery, and the note still had one
 after it. A mutation moved the note and the suite stayed green, which is the
 * whole failure this test exists to end.
 *
 * So it counts **controls between** them instead: the note must be within one
 * control of its own, counted from the `checkRow`/`numberRow` calls themselves
 * rather than from any substring. A note fourteen rows down is thirteen controls
 * away, and that is a number, not a hunch.
 */
function everyNoteSitsBesideItsOwnControl() {
  const main = readFileSync(path.join(SRC, "settingsdrawer.ts"), "utf8");

  // Every control row in source order, with the offset it sits at. Taken from
  // the *calls*, so the count is the number of rows a writer would walk past.
  const rows = [...main.matchAll(/(?:checkRow|numberRow|selectRow|menuRow)\("[^"]*",?\s*"([^"]+)"/g)]
    .map((m) => ({ key: m[1], at: m.index }))
    .sort((a, b) => a.at - b.at);
  ok("the drawer has controls to walk past", rows.length > 10, `${rows.length}`);

  const notes = [...main.matchAll(/set-note[^\n]*\[t\("([^"]+)"\)/g)]
    .map((m) => ({ key: m[1].replace(/Note$/, ""), at: m.index }))
    .sort((a, b) => a.at - b.at);
  ok("the drawer has notes to place", notes.length > 3, `${notes.length}`);

  /** How many control rows lie between a note and the control it names. */
  const gap = (noteKey, noteAt) => {
    const row = rows.find((r) => r.key === noteKey);
    if (!row) return null;
    if (row.at > noteAt) return null; // the control is *after* the note
    return rows.filter((r) => r.at > row.at && r.at < noteAt).length;
  };

  const far = [];
  for (const note of notes) {
    const n = gap(note.key, note.at);
    if (n === null) {
      // A note whose control is not a row (`emptyDictionary`, `setupIsPerDoc`)
      // has no adjacency to be wrong about, and is not this test's business.
      continue;
    }
    // **One** row between is the allowance: a note may follow a control and its
    // own sibling. Two is a note that has drifted into another setting.
    if (n > 1) far.push(`${note.key}Note is ${n} rows below ${note.key}`);
  }
  check("every note sits beside the control it explains", far, []);

  // The one this is really about, named so the failure reads as itself.
  check(
    "showWhitespaceNote is not among the strays",
    far.filter((f) => f.startsWith("showWhitespace")),
    [],
  );
}

export async function run() {
  // ---------------------------------------------------- the module itself loaded
  //
  // Read before anything else touches storage, because this is the state left by
  // *importing* the module — the one moment the original bug happened.
  //
  // And this is now the fence, by construction. The `catch` used to swallow the
  // `ReferenceError` and hand back the defaults, so a broken loader looked
  // exactly like a first run. It does not catch it any more: only the `JSON.parse`
  // is guarded, so a dead-zone error propagates out of module evaluation, the
  // import of `settings.mjs` throws, and **every test file that imports it dies
  // loudly**. The failure has gone from invisible to unmissable, which is worth
  // more than any assertion here.
  check("importing the module read the store rather than giving up", settings.settingsLoadFailure(), null);

  await resetStorage();
  // ------------------------------------------------------ a preference survives

  {
    const s = stored(JSON.stringify({ editingMode: "emacs", theme: "dark", fitWidth: false }));
    check("no failure to report", settings.settingsLoadFailure(), null);
    check("the editing mode comes back", s.editingMode, "emacs");
    check("...and the theme", s.theme, "dark");
    check("...and a false is not mistaken for absent", s.fitWidth, false);
    // The one that mattered: `boot` gates on exactly this expression.
    ok(
      "boot's own gate would apply the mode",
      !!(s.editingMode && s.editingMode !== "default"),
    );
  }

  {
    // The defaults still underlie whatever was not stored — a blob written by an
    // older build must not blank the fields it had never heard of.
    const s = stored(JSON.stringify({ theme: "dark" }));
    check("what was stored wins", s.theme, "dark");
    check("and what was not falls back", s.autoSnapshot, true);
    check("...including one that is not in the blob at all", s.spellcheck, true);
  }

  {
    // Nothing stored at all: a first run, and every default in force.
    const s = stored(undefined);
    check("a first run reports no failure", settings.settingsLoadFailure(), null);
    check("and gets the shipped defaults", s.editingMode, "default");
  }

  // --------------------------------------------------- the migration still runs
  //
  // The page fields used to live at the top level of this blob. They are dropped
  // from the app settings and rescued into `newDocument`, and that code sits
  // *after* the point where the load used to throw — so none of it had ever run
  // in a browser either.

  {
    const s = stored(JSON.stringify({ theme: "dark", dir: "ltr", size_pt: 13, font: "David Libre" }));
    check("a page field is off the app settings", s.dir, undefined);
    check("...and so is the next one", s.size_pt, undefined);
    ok("but it was rescued rather than discarded", !!s.newDocument);
    check("with its value intact", s.newDocument.dir, "ltr");
    check("and the app field beside it is untouched", s.theme, "dark");
  }

  {
    // `newDocument` is stored JSON too, and it used to skip the validation the
    // rescued top-level fields went through. A bad value there would be copied
    // into every new sefer, so the good fields must survive and the bad one go.
    const s = stored(
      JSON.stringify({
        newDocument: { font: 5, dir: "ltr", margin_top_cm: "wide", size_pt: 14 },
      }),
    );
    check("a stored default's bad font is dropped", s.newDocument.font, undefined);
    check("a stored default's bad optional margin is dropped", s.newDocument.margin_top_cm, undefined);
    check("its good fields survive", s.newDocument.dir, "ltr");
    check("...and so does its good number", s.newDocument.size_pt, 14);
    check(
      "an optional margin from a rescued old blob is type-checked",
      stored(JSON.stringify({ dir: "ltr", margin_top_cm: "wide" })).newDocument.margin_top_cm,
      undefined,
    );
  }

  // ---------------------------------- a page field is the document's, full stop
  //
  // `now()` is the one reader that chooses between the document and the app
  // preference, and it was `main.ts`'s until wave 7 of #188. The bug it carries
  // the scar of: page fields used to exist on both, `now()` fell through to the
  // app copy whenever the document had not said, and the settings panel could
  // print a top margin the page was not laid out on. So the assertion that
  // matters is not that it reads the document — it is that the app copy beside it
  // is *ignored* even when it is loudly wrong.
  {
    const mod = await import("../.tmp-test/settings.mjs");
    const rt = await import("../.tmp-test/runtime.mjs");
    rt.setCurrentDoc({
      id: "fence", title: "t", body: "", assets: [], updated: 0,
      config: { margin_cm: 1.5 },
    });
    ok("a page field is a page field", mod.isPageField("margin_cm"));
    check("the reader takes it from the document", mod.now("margin_cm"), 1.5);

    // The important half. `margin_top_cm` is a per-edge margin, and *absent* is
    // its ordinary state — it means "follow the one margin". That absence is
    // exactly where the old reader fell through to the app copy.
    mod.settings.margin_top_cm = 9.9;
    check(
      "a page field the document has not said reads as unset, not as the app copy",
      mod.now("margin_top_cm"),
      undefined,
    );

    check("a non-page field is read from the app settings", mod.now("theme"), mod.settings.theme);
  }

  {
    // `layout` is retired (#434). `"page"` was the one value that still meant
    // something — `pageView` — so it migrates once and the key is dropped.
    // `"one"` (an earlier spelling of `"source"`) meant nothing by then, and
    // that too is dropped rather than carried in every blob forever.
    const page = stored(JSON.stringify({ layout: "page" }));
    check("a blob that said layout: page keeps page view", page.pageView, true);
    check("and the retired key is dropped", page.layout, undefined);
    const one = stored(JSON.stringify({ layout: "one" }));
    check("layout: one no longer sets anything", one.pageView, undefined);
    check("and is dropped too", one.layout, undefined);
    const kept = stored(JSON.stringify({ layout: "page", pageView: false }));
    check("an explicit pageView wins over the old layout", kept.pageView, false);
    // And the two settings that were stored and read by nothing (#450).
    const side = stored(JSON.stringify({ previewSide: "right", previewFrac: 0.3 }));
    check("previewSide is dropped", side.previewSide, undefined);
    check("previewFrac is dropped", side.previewFrac, undefined);
  }

  // ------------------------------------------------ a failure has somewhere to go

  {
    const s = stored("{not json at all");
    ok("unreadable storage is reported", !!settings.settingsLoadFailure());
    check("and the defaults are in force", s.theme, "light");
  }

  {
    // A blob that parses but is not a settings object. `{...DEFAULTS, ...raw}`
    // over an array would spread its indices in as keys, which is a shape
    // nothing downstream expects.
    const s = stored("[1,2,3]");
    ok("a non-object blob is reported too", !!settings.settingsLoadFailure());
    check("and does not leak its indices in", s[0], undefined);
  }

  // ------------------------------------------ the dead zone, fenced by position
  //
  // The fix is an ordering, and an ordering is exactly the kind of thing a
  // later tidy-up reverses without noticing. `tsc` cannot catch it: a `const`
  // read by a function that is *called* at module scope is legal to write and
  // only fails at run time. So the position is asserted directly.
  //
  // It is not the only thing standing between here and a repeat — the narrowed
  // `catch` is, and it turns a repeat into a failed import. This is the signal
  // that *names* the mistake, so whoever moves the block is told what they broke
  // instead of reading a `ReferenceError` out of a stack trace.

  {
    const src = readFileSync(path.join(SRC, "settings.ts"), "utf8");
    const fields = src.indexOf("export const PAGE_FIELDS");
    const loader = src.indexOf("function loadSettings()");
    const binding = src.indexOf("export const settings: Settings = loadSettings()");
    ok("PAGE_FIELDS is declared", fields > 0);
    ok("the loader reads it", src.includes("for (const key of PAGE_FIELDS)"));
    ok("...and is declared before the loader that reads it", fields < loader);
    ok("...which is before the call that evaluates it at module scope", loader < binding);
  }

  {
    // The other half of the fix, and the more important one. The catch that
    // returned the defaults absorbed a `ReferenceError` because it caught
    // everything. Only the JSON parse is inside a try now, so a defect in the
    // rest of the loader is a crash somebody can see rather than a preference
    // that quietly reverts.
    const src = readFileSync(path.join(SRC, "settings.ts"), "utf8");
    const loader = src.slice(src.indexOf("function loadSettings()"), src.indexOf("export const settings"));
    const tries = loader.split("try {").length - 1;
    check("the loader has exactly one try, around the parse", tries, 1);
    const guarded = loader.slice(loader.indexOf("try {"), loader.indexOf("} catch"));
    ok("and what it guards is the parse", guarded.includes("JSON.parse"));
    notOk("...and nothing else", guarded.includes("PAGE_FIELDS"));
  }

  // ---------------------------------------------------------------- one control
  //
  // > *"Justify belongs in one control with right, centre and left."*
  //
  // Underneath there are two fields, and that is deliberate: every document ever
  // saved holds `justify: true|false` and nothing else, so a single four-valued
  // field would have had to guess what those documents meant. The pair keeps the
  // old answer readable and lets the new one win. These two functions are the
  // only place in the application that knows the pair exists.
  {
    check("the four answers, in the order the panel offers them", [...settings.ALIGN_CHOICES], [
      "justify",
      "left",
      "center",
      "right",
    ]);
    // The three edges are the same list minus the justified case, and the ribbon
    // builds its group from this one (#136) rather than typing the order again.
    check("and the three edges the ribbon offers are that order", [...settings.ALIGN_ORDER], [
      "left",
      "center",
      "right",
    ]);
    check(
      "…with no second opinion about what the three edges are",
      settings.ALIGN_CHOICES.filter((c) => c !== "justify").join(),
      [...settings.ALIGN_ORDER].join(),
    );
  }

  {
    // A document written before `text_align` existed. Both readings of the old
    // boolean have to land on a real choice, or the control shows nothing
    // selected for every document in the library.
    check("justified", settings.alignChoice({ justify: true, text_align: "", dir: "rtl" }), "justify");
    check(
      "and ragged is the reading edge, which in Hebrew is the right",
      settings.alignChoice({ justify: false, text_align: "", dir: "rtl" }),
      "right",
    );
    check(
      "…and the left in English",
      settings.alignChoice({ justify: false, text_align: "", dir: "ltr" }),
      "left",
    );
  }

  {
    // The new answer wins over the old one, in both directions — a document
    // holding an edge *and* `justify: true` is one the writer never asked for,
    // and it must not read as justified.
    check("an edge wins", settings.alignChoice({ justify: true, text_align: "center", dir: "rtl" }), "center");
    check("in either direction", settings.alignChoice({ justify: true, text_align: "left", dir: "rtl" }), "left");
    check(
      "and an unrecognised one falls back rather than guessing",
      settings.alignChoice({ justify: true, text_align: "sideways", dir: "rtl" }),
      "justify",
    );
  }

  {
    check("choosing justified clears the edge", settings.alignSetup("justify"), {
      justify: true,
      text_align: "",
    });
    check("choosing an edge turns justification off", settings.alignSetup("center"), {
      justify: false,
      text_align: "center",
    });
    // The round trip, which is the property that matters: what the panel writes
    // is what the panel reads back, for all four and in both directions.
    const trips = settings.ALIGN_CHOICES.flatMap((choice) =>
      ["rtl", "ltr"].map((dir) => [
        choice,
        settings.alignChoice({ ...settings.alignSetup(choice), dir }),
      ]),
    );
    check(
      "every choice reads back as itself",
      trips.filter(([want, got]) => want !== got),
      [],
    );
  }

  {
    // Both halves travel with the document, which is the whole point of B26: a
    // sefer set centred stays centred when it is opened on another machine.
    const page = settings.PAGE_FIELDS;
    ok("justify is page setup", page.includes("justify"));
    ok("and so is the edge", page.includes("text_align"));
  }

  // ------------------------------------------------ a preset's undo stays in its sefer
  {
    const rt = await import("../.tmp-test/runtime.mjs");
    const docA = { id: "preset-a", title: "א", body: "", assets: [], updated: 0, config: { font: "David Libre" } };
    const docB = { id: "preset-b", title: "ב", body: "", assets: [], updated: 0, config: { font: "Frank Ruhl Hofshi" } };
    rt.setCurrentDoc(docA);
    let applied = null;
    settings.applyPreset("sefer", (change) => {
      applied = change;
    });
    check("the preset reaches the document it was applied in", applied.font, "Frank Ruhl Hofshi");
    rt.setCurrentDoc(docB);
    let wroteToB = false;
    check(
      "undoing a preset does not land on another document",
      settings.undoPreset(() => {
        wroteToB = true;
      }),
      false,
    );
    check("and writes nothing to it", wroteToB, false);
    check("nor is the undo offered while another document is open", settings.pendingUndo(), null);
    rt.setCurrentDoc(docA);
    let restored = null;
    check("back in its own document the undo returns", settings.undoPreset((change) => { restored = change; }), true);
    check("with what that document said before", restored.font, "David Libre");
  }

  {
    // The tab strip is built once and only rebuilt when told; changing when it
    // is visible from the settings drawer used to leave the old strip on screen.
    const main = readFileSync(path.join(SRC, "main.ts"), "utf8");
    const at = main.indexOf("function applySettingChange");
    const body = main.slice(at, main.indexOf("\n}", at));
    ok("changing the tab strip setting redraws it", /key === "tabStrip"[\s\S]{0,400}refreshTabStrip\(\)/u.test(body));
  }

  everyPreferenceHasAControl();
  eachSyncSwitchGatesItsOwnBehaviour();
  // **Called, which the first version of this fence was not.** It was written as
  // a function, added to the file, and never invoked — so it asserted nothing and
  // the suite was green. That is the same shape as `lines_of`: the code is right
  // and nothing asks it anything.
  // ------------------------------------------------- where a problem goes

  // The plan's last product item: "a way to send feedback from inside the app, or
  // a clear link to it". There is no crash reporter and no telemetry, so the link
  // *is* the way, and three things make it a clear one rather than a gesture:
  //
  //   · the address is the anchor's own text, so it can be typed or copied when a
  //     click does nothing — which is exactly what a webview may do with a link
  //     (#202's open half is when the shell hands a URL to the system);
  //   · it carries `target`/`rel` like the licence notices, because this is an
  //     external address in an application whose whole security posture is that a
  //     document may not navigate it;
  //   · the version sits directly under it, because a bug report without one is a
  //     conversation rather than a report.
  //
  // Read from the source: the suite has no `document`, and the drawer's drawing is
  // `tools/eyes.mjs`'s business, not this file's.
  {
    const src = readFileSync(path.join(SRC, "about.ts"), "utf8");
    const at = src.indexOf("const ISSUES_URL");
    const end = src.indexOf("export function buildAbout", at);
    ok("the About section has a feedback block", at > 0 && end > at, `${at}..${end}`);
    const block = at > 0 && end > at ? src.slice(at, end) : "";
    ok(
      "…naming the issue tracker",
      block.includes("https://github.com/SYKhayyat/ksav/issues"),
      block.slice(0, 120),
    );
    ok(
      "…with the address as the link's visible text, not just its target",
      /ISSUES_URL\.replace\(/.test(block),
      block.slice(0, 200),
    );
    ok(
      "…opened away from this window, with no referrer",
      block.includes('target: "_blank"') && block.includes("noopener noreferrer"),
      "",
    );
    ok(
      "…and the version printed beside it",
      block.includes("CURRENT_VERSION"),
      "",
    );
    // The sentence has to be true: nothing about this product sends anything.
    const en = readFileSync(path.join(SRC, "i18n-en.ts"), "utf8");
    ok(
      "the note promises no telemetry, and the code does none",
      /feedbackNote/.test(en) && !/fetch\(.*issues/.test(src),
      "",
    );
  }

  everyNoteSitsBesideItsOwnControl();
}

// ---------------------------------------------------------------- reachable
//
// A preference nothing can change is not a preference, it is a constant with a
// loader in front of it — and this file already holds one story about a
// preference that silently reverted for years, which is the same failure seen
// from the other side.
//
// Every shipped default is therefore named as a string somewhere in `main.ts`:
// as a `selectRow`/`checkRow`/`numberRow` key in the settings drawer, or as the
// field a purpose-built control writes. That is a weak check on purpose — it
// cannot tell a live control from a dead mention — but the thing it catches is
// the thing that actually happens: a field added to `Settings` and `DEFAULTS`
// with the control forgotten, which reads to a writer as a feature that does not
// exist.
function everyPreferenceHasAControl() {
  // The pane modules (wave-2 carve) hold controls of their own — `previewSide`
  // is named by the splitter `panedrag.ts` builds — so a preference is reachable
  // if any module the application ships names it.
  // `settings.ts` joined the list in wave 3 of #188: the write path moved there,
  // and with it the dispatcher arms that name a setting's value.
  const srcs = ["main.ts", "settings.ts", "settingsdrawer.ts", "panedrag.ts", "panehost.ts", "panescroll.ts", "panemenu.ts", "layoutpicker.ts", "tabstrip.ts"]
    .map((f) => readFileSync(path.join(SRC, f), "utf8"))
    .join("\n");
  // The one preference that is not typed into a row and never will be:
  // `minimapAt` is set by **dragging** (#89's strip), not by a control in a
  // drawer. Naming it here is the point — an exemption anybody can read beats a
  // check nobody wrote. `layout`, `previewSide` and `previewFrac` are gone
  // (#434, #450) rather than exempted: nothing read them.
  const NOT_A_ROW = ["minimapAt"];
  const missing = Object.keys(settings.DEFAULTS).filter(
    (key) => !NOT_A_ROW.includes(key) && !srcs.includes(`"${key}"`),
  );
  check("every shipped preference is reachable from the application", missing, []);
  for (const key of NOT_A_ROW) {
    ok(`${key} is still a shipped preference`, key in settings.DEFAULTS);
  }
}

/**
 * Each sync switch gates the behaviour it is named after, and only that one.
 *
 * # The defect
 *
 * There was one setting, `syncScroll`, labelled *"synced scrolling"*. It gated
 * two things — the preview following the caret, and a click in the source
 * revealing its place in the preview — and it did **not** gate scrolling one
 * pane and having the other follow, which is what its name means and what a
 * writer turning it off is trying to stop. Meanwhile clicking the *preview* to
 * move the caret had no gate at all: not off, not on, simply unswitchable.
 *
 * So the report — *"there should be a way to disable that clicking on src
 * brings to preview and the opposite, each independently"* — was three separate
 * complaints wearing one checkbox, and the checkbox's label named the fourth
 * behaviour, the one it did not touch.
 *
 * # Why this is a source-reading test
 *
 * The four behaviours all end in a scroll position, and a unit test that drove
 * them would be asserting against a fake scroller, which is the mechanism and
 * not the wiring. What went wrong here was never arithmetic — every one of
 * those functions did its job correctly — it was *which flag was consulted at
 * the top of which function*. That is a fact about the source text, so this
 * reads the source text.
 *
 * The pairing is the whole assertion. A gate that drifts onto the wrong setting
 * puts two behaviours behind one switch again, and the switch a writer reaches
 * for stops doing what it says — which is the shape this repository keeps
 * finding, and the shape that has no symptom until somebody turns it off.
 */
function eachSyncSwitchGatesItsOwnBehaviour() {
  // Wave-2 carve: the scroll link and the caret follow live in `panescroll.ts`,
  // the preview click in `panehost.ts`. The fence follows the code.
  const srcs = ["main.ts", "reveal.ts", "panescroll.ts", "panehost.ts"].map((f) =>
    readFileSync(path.join(SRC, f), "utf8"),
  );
  const bodyOf = (fn) => {
    for (const src of srcs) {
      const at = src.indexOf(`function ${fn}(`);
      if (at < 0) continue;
      const end = src.indexOf("\n}", at);
      return src.slice(at, end < 0 ? src.length : end);
    }
    return null;
  };
  // Behaviour → the function that performs it → the setting that must gate it.
  const GATES = [
    ["linked panes scrolling together", "wirePaneScroll", "syncScroll"],
    ["the preview following the caret", "followCaretInPreview", "followCaret"],
    ["a source click revealing in the preview", "revealFromSourceClick", "clickToPreview"],
    ["a preview click moving the caret", "jumpFromClick", "clickToSource"],
  ];
  for (const [what, fn, key] of GATES) {
    const body = bodyOf(fn);
    ok(`${fn} is still a function in the shell or its pane modules`, !!body);
    if (!body) continue;
    ok(`${what} is gated on settings.${key}`, body.includes(`settings.${key} === false`));
    // And on nothing else from this family. This is the half that catches the
    // original defect: `followCaretInPreview` reading `syncScroll` passed every
    // question anybody thought to ask about it for as long as it existed.
    for (const [, , other] of GATES) {
      if (other === key) continue;
      notOk(
        `${what} does not also answer to settings.${other}`,
        body.includes(`settings.${other} ===`),
      );
    }
  }
  // Every one of them is a real shipped preference with a default, or the gate
  // above reads `undefined`, compares false, and the switch is decorative.
  for (const [, , key] of GATES) {
    ok(`${key} ships with a default`, key in settings.DEFAULTS);
    check(`${key} defaults to on`, settings.DEFAULTS[key], true);
  }

  {
    // ---- the outline takes you where you asked ----
    //
    // Clicking a heading moved the caret in the source and left the preview
    // showing whatever it had been showing, so on a screen where the preview is
    // the pane being read, the one control for getting around answered in the
    // pane that was not. `outlineJump` makes it a choice.
    //
    // Read from source, because what broke here is not arithmetic — it is
    // *which function the row calls*. A test that only exercised the setting
    // would stay green through a `runRow` that went back to `jumpTo` and
    // ignored it, which is precisely the shape this repository keeps rebuilding:
    // a working mechanism nothing is wired to.
    const main = readFileSync(path.join(SRC, "rowlists.ts"), "utf8");
    ok("a panel row goes through goToOffset", /dispatchRowAction\(does,[\s\S]*jump: goToOffset/u.test(main));
    const at = main.indexOf("function goToOffset(");
    ok("goToOffset is a function in rowlists.ts", at >= 0);
    const body = main.slice(at, main.indexOf("\n}", at));
    ok("it reads the setting", body.includes("settings.outlineJump"));
    // The three answers, each doing something different. `preview` is the one
    // worth naming: it passes `false` for the scroll, so the source pane stays
    // where it was — a writer reading the laid-out sefer is not also dragged
    // down their own file. The caret still moves, because the preview half is
    // answered by asking the compiler where the *caret* printed.
    ok("preview leaves the source pane alone", /jumpTo\(at, where !== "preview"\)/u.test(body));
    // #211: the preview is asked where the line printed in **every** mode.
    //
    // This fence used to assert the opposite — `where !== "source"` — and it was
    // wrong in a way a fence can be: it described the code, not the requirement.
    // The setting's job is to decide whether the *source* pane moves and whether
    // the *caret* moves. Asking the preview was left to the two modes that did it,
    // so the default mode fell back to linked scrolling, which is a proportion of
    // the source's scroll rather than an answer: measured in the assembled app,
    // clicking a heading landed 157px from where it printed and clicking the row
    // again moved the pane the rest of the way.
    ok("every mode asks the preview where the line printed", /rowsWiring\(\)\.revealCaret\(\)/u.test(body));
    notOk("and no mode is left with the mirror instead of the answer", /where !== "source"/u.test(body));

    check(
      "the three answers are the ones the setting declares",
      readFileSync(path.join(SRC, "settings.ts"), "utf8").includes(
        'outlineJump?: "source" | "preview" | "both";',
      ),
      true,
    );
    check("and it defaults to what it always did", settings.DEFAULTS.outlineJump, "source");
    for (const k of ["outlineJumpLabel", "outlineJumpNote", "outlineJump.source", "outlineJump.preview", "outlineJump.both"]) {
      ok(`${k} is translated`, hasKey(k));
    }
  }

  // ------------------------------------------------- a write that cannot happen
  //
  // `lamdan/external-2026-08-18.md` §4.4: a settings **read** that failed had a
  // banner and a **write** that failed had none. The writer set a preference,
  // watched it take effect, and found it gone on the next reload, with nothing
  // having said so — while the machinery to say it existed and was wired to the
  // other half.
  //
  // This is the fence the issue asks for: the failure is observable, the banner
  // is told exactly once for a run of failures (a notice per splitter drag is a
  // notice nobody reads), and a write that succeeds afterwards clears it so the
  // next failure is news again.
  {
    const real = globalThis.localStorage.setItem.bind(globalThis.localStorage);
    const told = [];
    settings.reportSettingsWriteFailures((why) => told.push(why));
    let broken = true;
    globalThis.localStorage.setItem = (k, v) => {
      if (broken) {
        const e = new Error("QuotaExceededError");
        e.name = "QuotaExceededError";
        throw e;
      }
      return real(k, v);
    };
    try {
      settings.saveSettings();
      check("a write that fails is reported, not swallowed", settings.settingsWriteFailure() !== null, true);
      check("and the shell is told once", told.length, 1);
      settings.saveSettings();
      check("a second failure does not repeat the banner", told.length, 1);
      broken = false;
      settings.saveSettings();
      check("a write that succeeds clears the failure", settings.settingsWriteFailure(), null);
      broken = true;
      settings.saveSettings();
      check("and the next failure is news again", told.length, 2);
    } finally {
      globalThis.localStorage.setItem = real;
      broken = false;
      settings.saveSettings();
    }
  }

  // A stored keybinding is a chord string. A number under an action id (a
  // hand-edited profile, or an older blob) reached `readable`, which split it,
  // and threw on every surface that printed a shortcut. Keep the string entries.
  {
    const loaded = stored(JSON.stringify({ keybindings: { bold: 5, italic: "Mod-Shift-i", underline: null } }));
    check("a keybinding that is not a chord is dropped", loaded.keybindings, { italic: "Mod-Shift-i" });
  }

  // ------------------------------------------------ one wiring, one ValueOf (#314)
  //
  // Both were declared twice — once in `settings.ts` and once, under the same
  // names, in `settingsdrawer.ts` — and the drawer's copy of `ValueOf` was not
  // the same type: it covered `keyof Settings` only, so a page field's value
  // fell to `never` while `settings.now` read it from the document. The one
  // `ValueOf` now lives in `settings.ts`, covers both sides of `Field`, and the
  // drawer imports it; the two wirings are different contracts and no longer
  // share a name (`SettingsWiring` is the model's, `DrawerWiring` the view's).
  //
  // Fenced in source because the failure is a second declaration: a runtime
  // assertion would import the copy that won and agree with itself.
  {
    const settingsSrc = readFileSync(path.join(SRC, "settings.ts"), "utf8");
    const drawerSrc = readFileSync(path.join(SRC, "settingsdrawer.ts"), "utf8");
    const mainSrc = readFileSync(path.join(SRC, "main.ts"), "utf8");
    check(
      "ValueOf is declared once, in settings.ts",
      whereInSource(/^export type ValueOf\b/m),
      ["settings.ts"],
    );
    check(
      "SettingsWiring is declared once, in settings.ts",
      whereInSource(/^export interface SettingsWiring\b/m),
      ["settings.ts"],
    );
    notOk(
      "settingsdrawer.ts declares no ValueOf of its own",
      /^(?:export\s+)?type ValueOf\b/m.test(drawerSrc),
    );
    notOk(
      "settingsdrawer.ts declares no SettingsWiring of its own",
      /^(?:export\s+)?interface SettingsWiring\b/m.test(drawerSrc),
    );
    ok(
      "the drawer imports the one ValueOf from settings.ts",
      /^import type \{[^}]*\bValueOf\b[^}]*\} from "\.\/settings";/m.test(drawerSrc),
    );
    ok(
      "the drawer's live() and write() use the shared ValueOf",
      /live\(key: Field\):\s*ValueOf<Field>/u.test(drawerSrc) &&
        /write<K extends Field>\(key: K, value: ValueOf<K>\)/u.test(drawerSrc),
    );
    ok(
      "settings.ts's reader and writer use the same ValueOf",
      /now<K extends Field>\(key: K\):\s*ValueOf<K>/u.test(settingsSrc) &&
        /setSetting<K extends Field>\(key: K, value: ValueOf<K>\)/u.test(settingsSrc),
    );
    ok(
      "the shell gives the drawer settings.ts's own value reader and writer",
      /live:\s*now,/.test(mainSrc) && /write:\s*setSetting,/.test(mainSrc),
    );
  }

}
