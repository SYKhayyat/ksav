// The menu bar drawn from the placements (#233, step 2).
//
// `placement.ts` says where every action lives; `shellmenu.ts` only draws it.
// What is asserted here is the drawing's half of that contract: one menu per
// `MENUS` entry, in that order, each labelled from `menu.<id>` — so a menu
// added to the data is a menu on screen with no second list to update.

import { check, ok } from "./harness.mjs";
import { installChrome } from "./harness.mjs";
import { buildMenus, extraRows } from "../.tmp-test/shellmenu.mjs";
import { menuTree, MENU_EXTRAS } from "../.tmp-test/placement.mjs";
import { t, setLang } from "../.tmp-test/i18n.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { dirOf } from "../tools/paths.mjs";

const SRC = readFileSync(path.join(dirOf(import.meta.url), "..", "src", "shellmenu.ts"), "utf8");

export async function run() {
  installChrome();
  const bar = buildMenus({ pages: () => [], templates: () => [] });
  const names = menuTree([]).map((m) => m.menu);

  check("one menu per MENUS entry, in order", bar.map((m) => m["data-menu"]), names);
  for (const m of bar) {
    const btn = m.children[0];
    ok(`the ${m["data-menu"]} menu is named from the catalogue`, btn.children.includes(t("menu." + m["data-menu"])));
  }

  // The identity the acceptance run clicks: every row is its action id.
  ok("a row is data-action=<id>", /"data-action": a\.id/.test(SRC));
  ok("...greyed with its reason on screen", /class: "menu-why"/.test(SRC));
  ok("...and built on open, so the reason is about this caret", /lazyMenu\(menu, t\("menu\." \+ menu\), \(\) => menuItems\(menu, r\)\)/.test(SRC));

  // ---------------------------------------------- UAT 27: the row glyphs are named
  //
  // The report: "It is not easy to tell what the different icons do in the lists
  // in the document dropdown." The fix is a legend drawn with the rows and an
  // accessible name on each glyph button (#128). The legend is a row the
  // placement names, and its words have to name every glyph the rows wear — in
  // both languages — or the writer is back to guessing what ⧉, ⌄ and × mean.
  {
    ok("the document menus carry the glyph legend", MENU_EXTRAS.library?.after?.includes("docsLegend") === true);
    for (const [lang, label] of [["he", "Hebrew"], ["en", "English"]]) {
      setLang(lang);
      const node = extraRows("docsLegend", { pages: () => [], templates: () => [] })[0];
      const words = (node?.children ?? []).join("");
      check(`${label}: the legend is a .menu-legend row`, node?.className, "menu-legend");
      check(`${label}: it is marked as the document-row legend`, node?.["data-glyph-legend"], "docs");
      for (const glyph of ["⧉", "⌄", "×"]) {
        ok(`${label}: the legend names ${glyph}`, words.includes(glyph), words);
      }
      ok(`${label}: the legend has words beside the glyphs`, words.replace(/[⧉⌄×\s·]/gu, "").length > 6, words);
    }
    setLang("he");
    ok(
      "the row buttons are glyphBtn, so each carries its action's name",
      /glyphBtn\(\s*"⧉",\s*t\("openInNewTab"\)/.test(SRC) && /glyphBtn\(\s*"⌄",\s*t\("closeDoc"\)/.test(SRC),
    );
    ok(
      "and the library's × button has both a title and an aria-label",
      /class: "menu-del"[\s\S]{0,160}?title: t\("delete"\)[\s\S]{0,160}?"aria-label": t\("delete"\)/.test(SRC),
    );
  }
}
