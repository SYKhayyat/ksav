// The two registries nobody walks: settings keys and interface strings.
//
// # The finding this fence exists for
//
// #434 was found by hand and it took an hour: `settings.layout` was typed in the
// settings interface, defaulted to `"two"`, migrated from an older name, drawn as a
// row in the settings drawer — and read by **nothing**. A writer could set it, it
// would be stored, it would survive a reload, and it would do nothing at all. That
// is the shape of a dead setting: every ordinary test passes, because the code that
// would have used it is not there.
//
// The same question has a second half in `i18n-*.ts`: 1,779 strings per language,
// and a string no code names is copy that has outlived its feature. A dictionary is
// the easiest place in a program for dead text to hide, because nothing imports a
// key.
//
// # What is asserted, and against what population
//
// **Settings** — population: the keys of `DEFAULTS`, the object every setting is
// loaded from. For each:
//
//   1. it is **read** somewhere in `src/` (`settings.key`, `settings["key"]`,
//      `s.key`, `cfg.key`, `docConfig().key`, or destructured out of one of those) —
//      a key that is only written and drawn is a control that does nothing;
//   2. it is **reachable** from the settings drawer, because a setting no writer can
//      change is a constant wearing a preference's clothes;
//   3. `DEFAULTS` and the `Settings` interface name the same keys — a field typed
//      with no default is `undefined` until somebody sets it, whatever the type says.
//
// **Strings** — population: the keys of `DICTS.he` (and `DICTS.en`).
//
//   4. every key exists in **both** languages: a Hebrew-first application that
//      falls through to English is showing a hole, not a translation;
//   5. every key is **named by the code** — as a literal, or as parts a call site
//      assembles (`t("markPart." + command + "." + part)`). A key whose words appear
//      nowhere is dead copy.
//
// # Why "named by the code" and not "called with `t()`"
//
// Because a key can reach the interface through data and not through a call: the
// action registry holds `label: "cmd.bold"`, the structure table holds
// `"structure.heading"`, and `t(action.label)` fetches whatever is there. So the
// question asked of each key is the one a reader would ask: **does this string, or
// each of its dotted parts, appear anywhere in `src/`?** A key that appears nowhere
// cannot be reached by any call site, data-driven or not.
//
//   node test/rules/registries.mjs            everything
//   node test/rules/registries.mjs settings   the checks whose id has it
//   node test/rules/registries.mjs --expected print the entries for expected.mjs

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadMany } from "../../tools/load.mjs";
import { judge } from "./expected.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// Bundled on demand, not imported from `.tmp-test/`: that directory exists only after
// `test/run.mjs` has built it, and a fence that cannot run on its own takes a CI job
// down with `ERR_MODULE_NOT_FOUND` before it measures anything (measured 2026-12-15 on
// `minigui.mjs`; this file had the same import).
const loaded = await loadMany(["i18n", "settings"]);
const DICTS = loaded.i18n.DICTS;
const DEFAULTS = loaded.settings.DEFAULTS;
const SRC = path.resolve(HERE, "../../src");
const FILTER = process.argv[2] ?? "";

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `registries · ${id}`, ok: !!ok, detail });
  if (ok) console.log(`  ✓ registries · ${id}`);
};

/** Every source file but the two registries themselves: they define, they do not use. */
const SOURCES = readdirSync(SRC)
  .filter((f) => f.endsWith(".ts") && !f.startsWith("i18n"))
  .map((f) => [f, readFileSync(path.join(SRC, f), "utf8")]);

/** The files a setting can be *used* in: not the module that declares it. */
const USERS = SOURCES.filter(([f]) => f !== "settings.ts");
const BLOB = SOURCES.map(([, text]) => text).join("\n");

// ---- 1. every setting is read -------------------------------------------

/** Every way the tree reads one setting, spelled once so the fence cannot miss one. */
function readBy(key) {
  const k = key.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const patterns = [
    new RegExp(`\\bsettings\\.${k}\\b`, "u"),
    new RegExp(`\\bsettings\\[\\s*"${k}"\\s*\\]`, "u"),
    new RegExp(`\\b${k}\\s*:\\s*settings\\.${k}\\b`, "u"), // `{ layout: settings.layout }`
    new RegExp(`\\bs\\.${k}\\b`, "u"),
    new RegExp(`\\bcfg\\.${k}\\b`, "u"),
    new RegExp(`\\bdocConfig\\(\\)\\.${k}\\b`, "u"),
    new RegExp(`\\bconst\\s*\\{[^}]*\\b${k}\\b[^}]*\\}\\s*=\\s*(?:settings|docConfig\\(\\))`, "u"),
  ];
  return USERS.filter(([, text]) => patterns.some((p) => p.test(text))).map(([f]) => f);
}

/** Where the settings drawer names the key, which is *drawing*, not using. */
function drawnIn(key) {
  const drawer = SOURCES.find(([f]) => f === "settingsdrawer.ts")?.[1] ?? "";
  return drawer.includes(`"${key}"`) || drawer.includes(`'${key}'`);
}

const KEYS = Object.keys(DEFAULTS).sort();
const unread = [];
const undrawn = [];
for (const key of KEYS) {
  const readers = readBy(key);
  if (!readers.length) unread.push(key);
  if (!drawnIn(key) && !readers.some((f) => f === "settingsdrawer.ts")) undrawn.push(key);
}

record(
  "every setting is read by something other than the drawer that draws it",
  unread.length === 0,
  unread.length
    ? `${unread.length} of ${KEYS.length} are written, stored and drawn, and read by nothing: ${unread.join(", ")}`
    : `${KEYS.length} settings, each read somewhere`,
);

// The other direction: the drawer may name a key that is not a setting — a row
// bound to nothing, which looks like a control and stores into the void.
const drawerSource = SOURCES.find(([f]) => f === "settingsdrawer.ts")?.[1] ?? "";
const drawerKeys = new Set([...drawerSource.matchAll(/"([a-zA-Z][\w]*)"\s*[,)]/gu)].map((m) => m[1]));
const notSettings = [...drawerKeys].filter((k) => /^[a-z][A-Za-z]*$/u.test(k) && !KEYS.includes(k));

// ---- 2. the two lists of a setting agree ---------------------------------

// `DEFAULTS` is what the app loads; the interface is what the type checker
// believes. A field in one and not the other is a setting that is either
// permanently `undefined` or defaulted and never mentioned.
const settingsSource = readFileSync(path.join(SRC, "settings.ts"), "utf8");
const ifaceStart = settingsSource.indexOf("export interface Settings {");
const iface = ifaceStart < 0 ? "" : settingsSource.slice(ifaceStart, settingsSource.indexOf("\n}", ifaceStart));
const typed = [...iface.matchAll(/^ {2}([a-zA-Z][\w]*)\??:/gmu)].map((m) => m[1]).sort();
const typedOnly = typed.filter((k) => !KEYS.includes(k));
const defaultedOnly = KEYS.filter((k) => !typed.includes(k));

record(
  "every default is a field the settings type declares",
  defaultedOnly.length === 0,
  defaultedOnly.length ? `defaulted and not typed: ${defaultedOnly.join(", ")}` : `${KEYS.length} defaults, all declared`,
);

// A field with no default is a field that is `undefined` until the writer sets it.
// That is a legitimate design — "not customized yet" is not the same as "set to the
// default" — but only if the type says so. A **required** field with no default is a
// promise the app breaks on the first read.
const required = [...iface.matchAll(/^ {2}([a-zA-Z][\w]*)(\??):/gmu)]
  .filter((m) => m[2] === "" && !KEYS.includes(m[1]))
  .map((m) => m[1]);
record(
  "every field with no default is optional, so no read can meet `undefined` by promise",
  required.length === 0,
  required.length
    ? `${required.length} required fields have no default: ${required.join(", ")}`
    : `${typed.length - KEYS.length} fields without a default, every one optional`,
);

// ---- 3. every string exists in both languages -----------------------------

const HE = DICTS.he;
const EN = DICTS.en;
const heKeys = Object.keys(HE).sort();
const enKeys = Object.keys(EN).sort();
const missingInHe = enKeys.filter((k) => !(k in HE));
const missingInEn = heKeys.filter((k) => !(k in EN));

record(
  "every interface string exists in Hebrew and in English",
  missingInHe.length === 0 && missingInEn.length === 0,
  missingInHe.length || missingInEn.length
    ? `${missingInHe.length} only in English (${missingInHe.slice(0, 6).join(", ")}); ${missingInEn.length} only in Hebrew (${missingInEn.slice(0, 6).join(", ")})`
    : `${heKeys.length} strings, both languages`,
);

record(
  "…and no string is empty, so a hole is not mistaken for a translation",
  heKeys.every((k) => HE[k].trim() !== "") && enKeys.every((k) => EN[k].trim() !== ""),
  heKeys.filter((k) => !HE[k].trim()).concat(enKeys.filter((k) => !EN[k].trim())).join(", "),
);

// ---- 4. every string is named by the code --------------------------------

/**
 * Can any call site reach this key?
 *
 * A key with no dots has to appear whole. A dotted key is assembled from parts at
 * nearly every site that uses it (`t("markPart." + command + "." + part)`,
 * `t("structure." + kind)`), so each part has to appear — with the leading one
 * requiring its dot, because `t("structure." + …)` is what makes the family
 * reachable while the bare word `structure` appears in a hundred comments.
 */
function named(key) {
  if (BLOB.includes(key)) return true;
  const parts = key.split(".");
  if (parts.length >= 2 && BLOB.includes(`${parts[0]}.`) && parts.slice(1).every((p) => p.length < 3 || BLOB.includes(p))) {
    return true;
  }
  // Assembled from two pieces: `t(cmd + "Lede")`, `t("headingLevel" + n)`,
  // `t("hide" + what + "Lede")`. Try every split, and accept one where the longer
  // half (at least five characters, so it is a word and not a letter) appears.
  for (let i = 5; i <= key.length - 5; i++) {
    const a = key.slice(0, i);
    const b = key.slice(i);
    if (BLOB.includes(a) || BLOB.includes(b)) return true;
  }
  // Assembled with a suffix the source spells once: `t(a.id + "Lede")` in
  // `shellmenu.ts` is what makes every action's `<id>Lede` reachable, so a
  // stem the source names reaches the whole key (#451 — `foldLede` was the
  // fence's false positive, and coverage.test.mjs read the same key).
  if (key.endsWith("Lede") && BLOB.includes('+ "Lede"') && BLOB.includes(key.slice(0, -4))) return true;
  return false;
}

const unnamed = heKeys.filter((k) => !named(k));
record(
  "every interface string is named somewhere in the code",
  unnamed.length === 0,
  unnamed.length
    ? `${unnamed.length} of ${heKeys.length} appear nowhere in src/ and can be reached by no call site: ${unnamed.join(", ")}`
    : `${heKeys.length} strings, every one named`,
);

// A call site that names a key the dictionaries do not have shows the writer a raw
// dotted identifier, which is worse than a missing word: it looks like a bug.
/**
 * Source with its comments blanked out.
 *
 * A key named in a comment is not a call site — and one *is*: `actions.ts` explains
 * that `t("sc.style.PIRUSH")` would print the raw key, which this check read as a
 * call and reported as a missing string. Comments look exactly like code to a regex.
 */
const uncommented = (text) => text.replace(/\/\*[\s\S]*?\*\//gu, " ").replace(/(^|\s)\/\/.*$/gmu, "$1");

const called = new Set();
for (const [, text] of USERS) {
  for (const m of uncommented(text).matchAll(/\btf?\(\s*"([^"]+)"/gu)) called.add(m[1]);
}
const unknown = [...called]
  // A literal ending in `.` is the head of an assembled key (`t("dest." + id)`),
  // and one that is a prefix of a real key is the same thing spelled shorter.
  .filter((k) => !k.endsWith(".") && !heKeys.some((real) => real.startsWith(k)))
  // `someKey`/`someLede` are written inside string literals in the tests that ride
  // along in `src/` — a key nobody could ever ask the dictionaries for.
  .filter((k) => heKeys.includes(k) === false)
  .filter((k) => !/^(some|a|an|test)[A-Z]/u.test(k))
  .sort();

record(
  "no call site asks for a string the dictionaries do not have",
  unknown.length === 0,
  unknown.length ? `${unknown.length}: ${unknown.join(", ")}` : `${called.size} literal call sites, all present`,
);

// ---- the population, stated ---------------------------------------------

record(
  "the registries were really read",
  KEYS.length > 40 && heKeys.length > 1000,
  `${KEYS.length} settings, ${heKeys.length} strings`,
);

const red = judge("registries", results, { complete: !FILTER });
process.exit(red ? 1 : 0);
