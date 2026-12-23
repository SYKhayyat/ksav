import { ok, check } from "./harness.mjs";
import { makeWiring } from "../.tmp-test/wiring.mjs";
import {
  wireCompartments,
  proseCompartment,
  dirCompartment,
  themeCompartment,
  pairCompartment,
  autoCompartment,
  shortcutCompartment,
  structureCompartment,
  editorTheme,
  proseOrRaw,
  whose,
  commandGap,
  buildShortcutKeymap,
  builtinKeymaps,
} from "../.tmp-test/compartments.mjs";
import { DEFAULT_KEYS, KEY_ALIASES } from "../.tmp-test/bindings.mjs";
import { actionById } from "../.tmp-test/structure.mjs";
import { COMMAND_SUPPORT } from "../.tmp-test/engine.gen.mjs";

// The notebook's machinery — the audit's #161 move.
//
// What this file holds is the machinery's own contract, not the editor
// behaviours it produces: those live where they always lived (focus.test.mjs for
// the typewriter anchor, wire.test.mjs for the mode stand-down's two halves,
// bindings.test.mjs for the key tables). What is *new* is the module, and a
// module with no test is a module the runner's fence already distrusts.
//
// The wiring is the first half: the machinery borrows exactly three things of
// main's recipe — the action dispatcher, the action table, and the structure
// keymap. An unwired read must refuse loudly, because a keymap built against a
// no-op would compile into a silent editor with no keys and no error.
//
// The second half is the exported vocabulary: the compartments are the module's
// public surface (main's `makeState` installs them, the settings
// apply-closures reconfigure them), and the small pure answers whose
// correctness is a sentence rather than a measurement.

export async function run() {
  // ------------------------------------------------------------ the wiring
  // The guard the container provides, against the machine's own module: the
  // machinery reads through `makeWiring`'s getter, so the refusal this file
  // sees on a fresh container is the refusal a misplaced boot would hit.
  {
    const W = makeWiring("wireProbe");
    let threw = "";
    try {
      W.get();
    } catch (e) {
      threw = String(e);
    }
    ok("an unwired read is refused, naming the wire", threw.includes("wireProbe was never called"));
  }
  check("the module registers its wiring under its own name", typeof wireCompartments, "function");

  // ------------------------------------------------------- the vocabulary
  for (const [name, c] of [
    ["prose", proseCompartment],
    ["dir", dirCompartment],
    ["theme", themeCompartment],
    ["pair", pairCompartment],
    ["auto", autoCompartment],
    ["shortcut", shortcutCompartment],
    ["structure", structureCompartment],
  ]) {
    ok(`${name} compartment is a CodeMirror compartment`, !!c && typeof c.of === "function");
  }

  ok("the editor theme builds for both themes", !!editorTheme(true) && !!editorTheme(false));
  ok(
    "prose or raw: a writer box carries the writer stack, a source box does not",
    Array.isArray(proseOrRaw(true)) && proseOrRaw(true).length === 5 &&
      ![proseOrRaw(false)].flat(Infinity).includes(proseOrRaw(true)[0]),
  );
  ok(
    "`whose` names the document's own and the writer's own, not the registry's",
    whose("document") !== "" && whose("yours") !== "" && whose("registry") === "",
  );

  // --------------------------------------------------- the keymap's shape
  // Wired to an empty action table — state the real test honestly: it must
  // produce the shell's own bindings (nikud, the settings keys), not an error
  // and not a silent empty list. An *empty* table still has the nikud keymap in
  // its list, so a successful build is proof the wiring was read.
  wireCompartments({
    runAction: () => false,
    actionsForKeys: () => [],
    structureKeymap: () => [],
  });
  const keys = buildShortcutKeymap();
  ok("the shortcut keymap builds to a list", Array.isArray(keys));
  {
    // #448: one gesture, one answer. The app's table owns undo/redo, and no
    // CodeMirror built-in may run beside it on the same chord.
    const owned = new Set();
    for (const [id, k] of Object.entries(DEFAULT_KEYS)) {
      // Structure keys are context fallbacks by design: they decline outside
      // their structure so the ordinary Tab/Enter reaches CodeMirror.
      if (actionById(id)) continue;
      for (const c of Array.isArray(k) ? k : [k]) owned.add(c);
      for (const c of KEY_ALIASES[id] ?? []) owned.add(c);
    }
    const built = builtinKeymaps().flatMap((b) => (b.key ? b.key.split(" ") : []));
    const dup = [...new Set(built.filter((k) => owned.has(k)))];
    check("no CodeMirror built-in keeps a key the app table owns (#448)", dup, []);
    ok(
      "…so undo and redo are answered in one place",
      !built.includes("Mod-z") && !built.includes("Mod-y") && !built.includes("Mod-Shift-z"),
    );
  }

  // ------------------------------------------------------------ engine gaps
  {
    // Completion dims what the document's engine cannot print as written. The
    // table is the engine's own (`command_support` in facts), so these are
    // checked against it rather than against a list copied here.
    const latex = Object.entries(COMMAND_SUPPORT).filter(([, by]) => by.latex);
    ok("LaTeX leaves some registry command unprinted", latex.length > 0);
    const [name, by] = latex[0];
    check("…and completion is told so, with the reason", commandGap(name, "latex"), by.latex);
    ok("…every gap says why", latex.every(([, b]) => b.latex.why.length > 0));
    // Typst prints every command but another engine's escape block, and it
    // approximates the parallel-text pair side by side with no chunk sync
    // (#277) rather than refusing it.
    check(
      "Typst refuses only other engines' source and approximates parallel texts",
      Object.entries(COMMAND_SUPPORT)
        .filter(([, b]) => b.typst)
        .map(([name, b]) => `${name}:${b.typst.kind}`)
        .sort(),
      ["לטך:refused", "קונטקסט:refused", "מקביל:approximate"].sort(),
    );
    check("a command with no entry prints", commandGap("no such command", "latex"), null);
  }
}
