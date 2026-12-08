// Random walks through the app's commands, with rules checked after every
// step (#359).
//
//   node test/rules/explore.mjs                  the fixed seed, as CI runs it
//   KSAV_RULES_SEED=random node test/rules/explore.mjs     a new seed (nightly)
//   KSAV_RULES_SEED=12345 node test/rules/explore.mjs      replay one seed
//   KSAV_RULES_WALKS=20 KSAV_RULES_STEPS=60                longer runs
//
// # Why
//
// On 2026-12-08 a minute of clicking found that a reload forgets the language
// (#336) and that a document does not come back in the arrangement it was left
// in (#352). No test had done the things in that order, and no test could:
// each test is one path someone thought of. A walk tries the paths nobody
// thought of, and the rules say what must hold on every one of them.
//
// # What it does
//
// A walk is a list of command ids. Each step is one command from the app's own
// registry (`actionsurface.ts`), done the way a writer would do it: its shipped
// key if it has one, else a click on the control that runs it. Typing and
// reloading are steps too. After every step each RULE is asked of the page.
//
// When a rule breaks, the walk is shrunk: steps are taken away while the same
// rule still breaks, and what is left is printed as a command-id list that
// anyone can replay by hand. Known breaks (listed in `expected.mjs`) are only
// shrunk on nightly runs, to keep the per-push run short.
//
// A rule that no walk exercised (say, no walk changed the language before a
// reload) is "not reached" and neither passes nor fails. Walks continue, up to
// KSAV_RULES_WALKS, until every rule has been reached.

import { EXPECTED, judge } from "./expected.mjs";
import { chord, launch, ready, registry } from "./app.mjs";

const SEED_ENV = process.env.KSAV_RULES_SEED || "";
const SEED = SEED_ENV === "random" ? (Math.random() * 2 ** 31) >>> 0 : Number(SEED_ENV) || 359;
// Given, every walk runs; by default the run stops once every rule is reached.
const WALKS_ASKED = Number(process.env.KSAV_RULES_WALKS) || 0;
const WALKS = WALKS_ASKED || 8;
const STEPS = Number(process.env.KSAV_RULES_STEPS) || 30;
const SHRINK_KNOWN = SEED_ENV === "random" || !!process.env.KSAV_RULES_SHRINK_ALL;
const SHRINK_BUDGET = Number(process.env.KSAV_RULES_SHRINK) || 40;

/** mulberry32: small, seedable, and the same on every machine. */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Commands a walk does not take, with the reason. Each one leaves the app:
 * a file picker, a download, a print dialog, or a dialog only a person closes.
 */
const NOT_WALKED = {
  save: "asks for a file on the disk",
  open: "a file picker",
  saveAs: "a file picker",
  importWord: "a file picker",
  importOrg: "a file picker",
  insertImage: "a file picker",
  saveAsTemplate: "a file picker",
  shareRead: "a share sheet",
  shareReview: "a share sheet",
  print: "the print dialog",
  copyForWord: "the clipboard, which headless Chrome refuses",
  cut: "the clipboard",
  copy: "the clipboard",
  paste: "the clipboard",
};
const isExport = (id) => id.startsWith("export");

/**
 * How often a walk picks each kind of step. The window commands (panes, tabs,
 * documents, the language) are where #336 and #352 live, so a walk tries them
 * more often than one more bold.
 */
const WEIGHT = [
  [/^toggleLang$/, 12],
  [/^(pane\.|splitBeside|newTab|newDocTab|nextTab|prevTab|closeTab|lastDoc|closeDoc|newDoc|toggleLang|toggleTheme|arrangement|notesPane|zoom)/, 5],
  [/^@type$/, 4],
  [/^@reload$/, 12],
  [/./, 1],
];
const weightOf = (id) => WEIGHT.find(([re]) => re.test(id))[1];

// ---------------------------------------------------------------- the page

/** What the rules compare: read from the page, never from the app's modules. */
const SNAPSHOT = () => ({
  lang: document.documentElement.lang,
  dir: document.documentElement.dir,
  doc: localStorage.getItem("ksav.currentDoc"),
  // The writer's text, not a box's placeholder ("no notes here"), which is
  // drawn inside the content but is not part of the document.
  text: [...document.querySelectorAll(".cm-content")]
    .map((c) => [...c.querySelectorAll(".cm-line")].map((l) => (l.querySelector(".cm-placeholder") ? "" : l.textContent)).join("\n"))
    .join("|"),
  panes: [...document.querySelectorAll("section.pane")]
    .map((s) => [...s.classList].find((c) => c.endsWith("-pane")))
    .join(" "),
  focus: !!document.activeElement?.closest(".cm-editor"),
});

/**
 * The rules. Each says whether it was exercised by this step and, if so,
 * whether it held. `walk` carries what a rule remembers between steps.
 */
const RULES = [
  {
    id: "nothing throws",
    check: ({ errors }) => ({ reached: true, ok: !errors.length, detail: errors.join("; ") }),
  },
  {
    // Every command leaves the writer able to type: after it, and an Escape
    // for whatever it opened, the caret is in a text box.
    id: "after a command and Escape, the caret is in the text",
    check: ({ step, after }) => step === "@reload" ? { reached: false } : { reached: true, ok: after.focus },
  },
  ...["lang", "dir", "doc", "text", "panes"].map((key) => ({
    id: `a reload keeps the ${{ lang: "language", dir: "direction", doc: "open document", text: "text", panes: "panes" }[key]}`,
    check: ({ step, before, after, walk }) => {
      if (step !== "@reload") return { reached: false };
      // Reached only once the walk has changed it: a reload of a value that
      // was never touched proves nothing.
      if (before[key] === walk.boot[key]) return { reached: false };
      return { reached: true, ok: before[key] === after[key], detail: `before ${JSON.stringify(before[key])}, after ${JSON.stringify(after[key])}` };
    },
  })),
  {
    // #352: an arrangement belongs to the document.
    id: "a document comes back in the arrangement it was left in",
    check: ({ before, after, walk }) => {
      const left = walk.arrangement;
      if (before.doc !== after.doc && before.doc) left.set(before.doc, before.panes);
      const had = left.get(after.doc);
      if (before.doc === after.doc || had === undefined || had === before.panes) return { reached: false };
      return { reached: true, ok: had === after.panes, detail: `left as "${had}", came back as "${after.panes}"` };
    },
  },
];

// ---------------------------------------------------------------- a walk

/**
 * The ids a step can be: every command in the registry a walk can run, and
 * the two writer's steps. The same list every step, so a seed replays the same
 * walk whatever is on screen.
 */
function choices(reg) {
  return reg.ids.filter((id) => !(id in NOT_WALKED) && !isExport(id)).concat(["@type", "@reload"]);
}

function pick(rand, ids) {
  const total = ids.reduce((s, id) => s + weightOf(id), 0);
  let r = rand() * total;
  for (const id of ids) if ((r -= weightOf(id)) < 0) return id;
  return ids[ids.length - 1];
}

/** Do one step the way a writer would. */
async function act(page, reg, id) {
  if (id === "@type") return page.keyboard.type("שלום ");
  if (id === "@reload") {
    await page.waitForTimeout(1200); // past the autosave's debounce
    await page.reload({ waitUntil: "networkidle" });
    return ready(page);
  }
  // The writer's ways in, in the order they reach for them: the key, a button
  // on screen, and the command list (Mod-Shift-k), which holds every command.
  if (reg.keys[id]) return page.keyboard.press(chord(reg.keys[id]));
  const door = page.locator(`[data-action="${id}"]:visible`).first();
  if (await door.count()) return door.click({ timeout: 2000 }).catch(() => {});
  await page.keyboard.press(chord(reg.keys.commandsDrawer));
  await page.locator(`#commands-drawer [data-action="${id}"]`).first().click({ timeout: 2000 }).catch(() => {});
}

/**
 * Run one walk. With `steps` given, replay exactly those; otherwise choose
 * `length` steps with `rand`. Stops at the first break of `stopAt`, if given.
 *
 * Returns the steps taken and, per rule, `{ reached, broke: {at, detail} }`.
 */
async function walk(app, reg, { rand, length, steps, stopAt }) {
  const { page, errors, close } = await app.fresh();
  const taken = [];
  const seen = new Map(RULES.map((r) => [r.id, { reached: false, broke: null }]));
  try {
    await page.locator(".cm-content").first().click();
    const state = { boot: await page.evaluate(SNAPSHOT), arrangement: new Map() };
    const n = steps ? steps.length : length;
    for (let i = 0; i < n; i++) {
      const step = steps ? steps[i] : pick(rand, choices(reg));
      taken.push(step);
      const before = await page.evaluate(SNAPSHOT);
      errors.length = 0;
      await act(page, reg, step).catch((e) => errors.push(`the step itself failed: ${String(e.message).split("\n")[0]}`));
      await page.waitForTimeout(250);
      if (step !== "@reload") {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(100);
      }
      const after = await page.evaluate(SNAPSHOT).catch(() => before);
      for (const rule of RULES) {
        const got = rule.check({ step, before, after, errors, walk: state });
        if (!got.reached) continue;
        const s = seen.get(rule.id);
        s.reached = true;
        if (!got.ok && !s.broke) s.broke = { at: i, detail: got.detail };
      }
      if (stopAt && seen.get(stopAt).broke) break;
    }
  } finally {
    await close();
  }
  return { taken, seen };
}

/**
 * The shortest list of steps that still breaks `rule`, by taking steps away:
 * halves first, then smaller chunks, then single steps (a simple ddmin).
 */
async function shrink(app, reg, steps, rule) {
  let best = steps;
  let tries = 0;
  const breaks = async (s) => {
    tries++;
    const { seen } = await walk(app, reg, { steps: s, stopAt: rule });
    return !!seen.get(rule).broke;
  };
  for (let chunk = Math.ceil(best.length / 2); chunk >= 1 && tries < SHRINK_BUDGET; chunk = Math.floor(chunk / 2)) {
    for (let start = 0; start < best.length && tries < SHRINK_BUDGET; ) {
      const candidate = best.slice(0, start).concat(best.slice(start + chunk));
      if (candidate.length && (await breaks(candidate))) best = candidate;
      else start += chunk;
    }
    if (chunk === 1) break;
  }
  return { steps: best, tries };
}

// ---------------------------------------------------------------- the run

const reg = await registry();
const app = await launch();
if (app.skip) {
  console.log(`✗ explore: no app to open: ${app.skip}`);
  process.exit(1);
}
console.log(`explore: seed ${SEED}, up to ${WALKS} walks of ${STEPS} steps, ${RULES.length} rules`);
console.log(`  replay this run with KSAV_RULES_SEED=${SEED}`);

const rand = prng(SEED);
const verdict = new Map(RULES.map((r) => [r.id, { reached: false, broke: null }]));
const known = new Set(EXPECTED.map((e) => e.id));
try {
  for (let w = 0; w < WALKS; w++) {
    const t0 = Date.now();
    const { taken, seen } = await walk(app, reg, { rand, length: STEPS });
    console.log(`  … walk ${w + 1}: ${taken.length} steps in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    for (const [id, s] of seen) {
      const v = verdict.get(id);
      v.reached ||= s.reached;
      if (s.broke && !v.broke) {
        const steps = taken.slice(0, s.broke.at + 1);
        v.broke = { ...s.broke, walk: w, steps };
        console.log(`  … walk ${w + 1} broke "${id}" at step ${s.broke.at + 1}: ${steps.join(" ")}`);
        if (SHRINK_KNOWN || !known.has(`explore · ${id}`)) {
          const small = await shrink(app, reg, steps, id);
          v.broke.steps = small.steps;
          v.broke.shrunk = small.tries;
        }
      }
    }
    if (!WALKS_ASKED && [...verdict.values()].every((v) => v.reached)) break;
  }
} finally {
  await app.close();
}

const results = [];
for (const [id, v] of verdict) {
  if (!v.reached) {
    console.log(`  - explore · ${id}   not reached by seed ${SEED}`);
    continue;
  }
  const detail = v.broke
    ? `${v.broke.detail ? v.broke.detail + "\n      " : ""}steps (${v.broke.steps.length}${v.broke.shrunk ? `, shrunk in ${v.broke.shrunk} replays` : ", not shrunk"}): ${v.broke.steps.join(" ")}`
    : "";
  results.push({ id: `explore · ${id}`, ok: !v.broke, detail });
  if (!v.broke) console.log(`  ✓ explore · ${id}`);
}
// Complete only when every rule was reached: a known break that no walk
// reached is not evidence that it was fixed.
const red = judge("explore", results, { complete: [...verdict.values()].every((v) => v.reached) });
process.exit(red ? 1 : 0);
