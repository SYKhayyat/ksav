// Three list panes that say which is which, and folding that takes a depth.
//
// # Two reports that turn out to be the same one
//
//   - *"The marks pane reads as a second siman/seif outline and gives no
//     indication of what it actually lists. Label it, and make the distinction
//     from the outline visible rather than something the writer has to infer."*
//   - *"Fold-all and unfold-all are all-or-nothing… the same for the siman/seif
//     hierarchy and for lists, each of which has its own nesting. Enumerate
//     every folding surface first and do all of them. A depth chooser on one
//     surface and all-or-nothing on the other two is precisely the failure
//     described above."*
//
// Both are about a surface that has the information and does not offer it. And
// both come with the same instruction attached, which is the one this
// repository exists to be reminded of: **do the siblings**. Labelling only the
// pane that was reported leaves it beside two unlabelled panes it is confused
// with; offering nine depths on the menu and three in the keymap is a chooser
// on one surface.

import { check, ok } from "./harness.mjs";
import { nowhere } from "./source.mjs";
import { MAX_LEVEL } from "../.tmp-test/spans.mjs";
import { DEFAULT_KEYS } from "../.tmp-test/bindings.mjs";
import { shellPlace } from "../.tmp-test/placement.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { dirOf } from "../tools/paths.mjs";

const SRC = path.join(dirOf(import.meta.url), "..", "src");
// The panels' markup is drawn by the layout composition (wave 5 of #188), so
// the lede may be stated in either file.
// The fold-by-depth commands moved to `editoracts.ts` with the engine's
// `commandedit` (#444), so the composing surfaces are read across all five.
const MAIN =
  readFileSync(path.join(SRC, "main.ts"), "utf8") +
  readFileSync(path.join(SRC, "actionsurface.ts"), "utf8") +
  readFileSync(path.join(SRC, "layout.ts"), "utf8") +
  readFileSync(path.join(SRC, "editoracts.ts"), "utf8");
const RIBBON = readFileSync(path.join(SRC, "ribbon.ts"), "utf8");
const I18N = ["i18n-he.ts", "i18n-en.ts"]
  .map((file) => readFileSync(path.join(SRC, file), "utf8"))
  .join("\n");

export async function run() {
  // ------------------------------------------------- the three panes say which

  {
    // All three, not the one that was reported. The confusion is *between*
    // them, so a label on one of the three does not resolve it — it just moves
    // which two are indistinguishable.
    for (const [pane, key] of [
      ["marks", "marksPaneLede"],
      ["outline", "outlineLede"],
      ["notes", "notesPaneLede"],
    ]) {
      // Either spelling: the lede used to be `t("…")` at the call site and is
      // now `panelLede("…")`, which tags it. The question this test asks is
      // whether the pane *says* what it lists, not which line renders it — and a
      // refactor that moved the `t()` into a helper without moving the sentence
      // would fail a text assertion while the pane said it perfectly well.
      ok(
        `the ${pane} pane says what it lists`,
        new RegExp(`(?:t|panelLede)\\("${key}"\\)`).test(MAIN),
      );
      // In both languages, and as sentences rather than as a repeated heading:
      // "Marks" does not explain itself, which is the whole report.
      const said = [...I18N.matchAll(new RegExp(`${key}: "([^"]+)"`, "gu"))].map((m) => m[1]);
      check(`...in both languages`, said.length, 2);
      for (const s of said) ok(`...at length, not as a word`, s.length > 30, s);
    }
  }

  {
    // And the marks pane says what it is *not*, by name. The report is that it
    // reads as a second outline, so the sentence that fixes it has to mention
    // the outline — a description that could equally describe its neighbour is
    // not a distinction.
    const he = /marksPaneLede: "([^"]+)"/u.exec(I18N)?.[1] ?? "";
    const en = /marksPaneLede: "((?:[^"\\]|\\.)+)"/gu;
    const both = [...I18N.matchAll(en)].map((m) => m[1]);
    ok("the Hebrew names the outline it is not", he.includes("תוכן"));
    ok("...and so does the English", both.some((s) => /outline/i.test(s)));
  }

  // --------------------------------------------------------- folding to a depth

  {
    // Every level the editor can write. Three was the count of *keys somebody
    // had bound*, and it had quietly become the count of depths the product
    // could fold to.
    ok(
      "there is a fold action for every heading level",
      /length: heads\.MAX_LEVEL \}, \(_, i\) => i \+ 1\)\.map\(\(level\) => \(\{\s*\n\s*id: `foldLevel\$\{level\}`/.test(MAIN),
    );
    // Whole-source, for the same reason as `find.test.mjs`'s: "`main.ts` does not
    // list the depths by hand" would be true of a version that lists them in
    // `ribbon.ts` (#212).
    check(
      "...and not a hand-written three, anywhere in the source",
      nowhere(/\.\.\.\[1, 2, 3\]\.map\(\(level\) => \(\{/),
      "",
    );
    // The menu offers all of them too — the surface a writer who does not know
    // the chord actually reaches for.
    // The menu is drawn from the placements now (#233), so "offered" is "placed":
    // a level with no place has no row.
    ok(
      "the menu offers every level",
      Array.from({ length: MAX_LEVEL }, (_, i) => shellPlace(`foldLevel${i + 1}`)?.menu).every((m) => m === "view"),
    );
    ok(`MAX_LEVEL is what both count off`, MAX_LEVEL >= 9);
  }

  {
    // The other nesting, which had nothing. Simanim are headings — `#סימן` is
    // `heading(level: 1, …)` — so the levels above already reach them, and a
    // list's own depth needed its own chooser.
    ok("lists fold to a depth", /function foldListsToDepth\(/.test(MAIN));
    ok("...as actions, so the palette and a key can reach them", /id: `foldListDepth\$\{depth\}`/.test(MAIN));
    ok("...and from the menu", /tf\("foldListDepth", String\(depth\)\)/.test(MAIN));
    // Depth among *lists*, not among all calls: a list inside a footnote inside
    // a heading is still a top-level list to the reader. That rule is the
    // engine's `commandedit fold-lists` now (#444); the view asks it at the
    // depth the writer chose, and does not re-walk the tree itself.
    ok(
      "...counting list nesting rather than call nesting",
      /commandEdit\(doc, "fold-lists", \{ depth \}\)/.test(MAIN) &&
        !/p\.role === "list"/.test(MAIN),
    );
    ok("...and it says so when there is nothing to fold", /t\("noListsToFold"\)/.test(MAIN));
  }

  {
    // The fold service is asked for the range rather than a second reckoning of
    // where a list item ends — one authority for "what does this fold", which is
    // the same rule `foldToLevel` already followed.
    ok(
      "the list fold asks the fold service",
      /function foldListsToDepth\([\s\S]{0,1400}state\.facet\(foldService\)/.test(MAIN),
    );
  }

  // ------------------------------------------------------ the whole-construct acts

  {
    // #32's keys, checked here because they are the third surface the same
    // sweep touched: an act with no key is an act only mouse users have.
    for (const id of ["entitySelect", "entityUnwrap", "entityRemove"]) {
      ok(`${id} has a key`, !!DEFAULT_KEYS[id]);
      ok(`...and a name`, new RegExp(`"sc\\.${id}": "`).test(I18N));
    }
    ok(
      "and a menu row each",
      ["entitySelect", "entityUnwrap", "entityRemove"].every((id) => shellPlace(id)?.group === "entity"),
    );
  }
}
