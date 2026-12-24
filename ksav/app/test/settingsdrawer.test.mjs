// The settings drawer's wiring, and the shell's side of it.
//
// The drawer is a view over the shell's effects: every row reads through the
// registered `live` and writes through `write`, and the drawer and the model
// cannot disagree because there is one registered object (`DrawerWiring`).
// `settings.test.mjs` used to name this module by an import it never read, and
// `chore(test)` dropped the unused import, leaving the module with no test
// importing it at all (`runner.test.mjs` caught it). This checks the wiring's
// two halves rather than keeping an import alive for the count.

import { check, ok } from "./harness.mjs";
import { wireSettings, settingsWiring, toggleSettings, syncSettingsDrawer, sheetHeightCm } from "../.tmp-test/settingsdrawer.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { dirOf } from "../tools/paths.mjs";

const SRC = path.resolve(dirOf(import.meta.url), "..", "src");

export async function run() {
  // Before boot calls `wireSettings`, the guard names the missing call rather
  // than handing back `undefined` for every row to trip over.
  let failed = null;
  try {
    settingsWiring();
  } catch (e) {
    failed = e;
  }
  ok("the wiring refuses to be read before boot registers it", failed instanceof Error);
  ok("…and the error names the wire function", /wireSettings/.test(String(failed?.message)));

  const wired = {
    runList: () => [],
    eventToKey: () => null,
    whose: () => "",
    reconfigure: () => {},
    openKeys: () => {},
    swapRunningHead: () => {},
    confirm: async () => true,
    noteHome: () => "file",
    attachFont: () => {},
    dropAsset: () => {},
    live: () => null,
    pageSet: () => {},
    adoptDefault: () => {},
    write: () => {},
  };
  wireSettings(wired);
  check("the wiring is the one boot registered", settingsWiring(), wired);
  check("and the drawer's doors are functions", [toggleSettings, syncSettingsDrawer].map((f) => typeof f), [
    "function",
    "function",
  ]);

  // Both halves of the interface in `settingsdrawer.ts` are keys the shell's
  // `wireSettings({ … })` call in `main.ts` supplies: a member added to the
  // drawer's wiring and forgotten in boot is a crash on the row that asks for
  // it, and this is the fence.
  const drawer = readFileSync(path.join(SRC, "settingsdrawer.ts"), "utf8");
  const main = readFileSync(path.join(SRC, "main.ts"), "utf8");
  const iface = /export interface DrawerWiring \{([\s\S]*?)\n\}/u.exec(drawer)?.[1] ?? "";
  const declared = [...iface.matchAll(/^\s{2}(\w+)\(/gmu)].map((m) => m[1]);
  ok("the interface named its members", declared.length >= 10, `${declared.length} members`);
  const call = /wireSettings\(\{([\s\S]*?)\n  \}\);/u.exec(main)?.[1] ?? "";
  const missing = declared.filter((name) => !new RegExp(`\\b${name}\\s*[,:]`, "u").test(call));
  check("every DrawerWiring member is registered in main", missing, []);

  // A reserve percentage is a share of the actual sheet, not of A4.
  check("A4 is 29.7cm tall", sheetHeightCm({ paper: "a4" }), 29.7);
  check("A5 is 21cm tall", sheetHeightCm({ paper: "a5" }), 21);
  check("Letter is 27.94cm tall", sheetHeightCm({ paper: "us-letter" }), 27.94);
  check("a complete custom page uses its own height",
    sheetHeightCm({ paper: "a5", page_width_cm: 17, page_height_cm: 24 }), 24);
  check("a half custom page still uses the named paper",
    sheetHeightCm({ paper: "a5", page_width_cm: 17 }), 21);
}
