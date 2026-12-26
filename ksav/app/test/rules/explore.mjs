// Random walks through the app's commands, with rules checked after every
// step (#359).
//
//   node test/rules/explore.mjs                  the fixed seed, as CI runs it
//   KSAV_RULES_SEED=random node test/rules/explore.mjs     a new seed (nightly)
//   KSAV_RULES_SEED=12345 node test/rules/explore.mjs      replay one seed
//   KSAV_RULES_WALKS=20 KSAV_RULES_STEPS=60                longer runs
//   KSAV_RULES_REPLAY="newDoc endnote @reload" node …      one walk of exactly these steps
//   KSAV_RULES_START=biurim-tos                           …starting on that corpus document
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
//
// Exports are walked too (TEST-STAGES 4 A): the save dialog is answered by a
// stub, and an export must write a file of some bytes or say in the status
// line why it did not. A menu-only command is reached through the menubar
// (`window.mjs` `press`), and the rule "a menu the writer opens is in front"
// checks that nothing covers the menu button or its row (#411). Ten rules.
//
// # mutants: verified 2026-12-14 —
//
//   - the product as it is, seed 359, 8 walks: 7 pass, 2 expected (#411,
//     #414), 0 red;
//   - `exports.ts`: `handOver` says ✓ and never calls `saveExportAs`
//     (`explore-export-writes-nothing`): the export rule goes red. Killed.

import { EXPECTED, judge } from "./expected.mjs";
import { launch, ready, registry } from "./app.mjs";
import { press, importFile, ANSWER_FILE_DIALOG } from "./window.mjs";
import { corpus } from "./corpus.mjs";

const SEED_ENV = process.env.KSAV_RULES_SEED || "";
const SEED = SEED_ENV === "random" ? (Math.random() * 2 ** 31) >>> 0 : Number(SEED_ENV) || 359;
// Given, every walk runs; by default the run stops once every rule is reached.
const WALKS_ASKED = Number(process.env.KSAV_RULES_WALKS) || 0;
const WALKS = WALKS_ASKED || 8;
const STEPS = Number(process.env.KSAV_RULES_STEPS) || 30;
const REPLAY = (process.env.KSAV_RULES_REPLAY ?? "").split(/\s+/u).filter(Boolean);
// Every second walk starts on a corpus document, imported through the File
// menu: the welcome text is one document, and a sefer with notes, tables and
// headings is where the panes and boxes have something to do.
const DOCS = corpus();
const START = process.env.KSAV_RULES_START ?? "";
const startFor = (w) => (w % 2 ? DOCS[((w - 1) / 2) % DOCS.length] : null);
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
// Exports come from a stream of their own, so adding them left the seed's
// other steps as they were: after each step, one time in EXPORT_ODDS, an export.
const EXPORT_ODDS = 8;


/**
 * The save dialog, answered. A walk cannot click through the browser's own
 * picker, so every export writes into `window.__saved` instead: the name the
 * dialog was offered and how many bytes went in. The export's own code, from
 * the command to the write, is the shipped one (4 A).
 */
const STUB_SAVE = () => {
  window.__saved = [];
  window.showSaveFilePicker = async (o) => ({
    name: o?.suggestedName ?? "",
    createWritable: async () => {
      let bytes = 0;
      return {
        write: async (b) => { bytes += b?.byteLength ?? b?.size ?? String(b).length; },
        close: async () => { window.__saved.push({ name: o?.suggestedName ?? "", bytes }); },
      };
    },
  });
};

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

/**
 * The text is the same if, pane by pane, the lines on screen agree as far as
 * both go. With every pane at its top, a pane a strip shorter (#415: the
 * context bar, open before a reload and not after) shows fewer lines of the
 * same text; a box that lost its narrowing (#414) shows other lines.
 */
const SAME = {
  text: (a, b) => {
    const [x, y] = [a.split("|"), b.split("|")];
    return x.length === y.length && x.every((p, i) => {
      const [m, n] = [p.split("\n"), y[i].split("\n")];
      return m.slice(0, n.length).every((l, j) => l === n[j]);
    });
  },
};

/** Every pane to its top, then two frames for CodeMirror to draw there. */
const TO_TOP = async () => {
  const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  // Zoom is not restored by a reload, on purpose (panehost.ts, zoomPane), and a
  // zoomed window hides the other panes' text: both looks are taken unzoomed.
  const zoomed = document.querySelector(".has-zoom");
  if (zoomed) {
    zoomed.classList.remove("has-zoom");
    for (const c of ["pane-zoomed", "pane-hidden"]) for (const z of document.querySelectorAll(`.${c}`)) z.classList.remove(c);
    // A pane that was hidden draws its lines only once CodeMirror has measured it.
    await new Promise((r) => setTimeout(r, 300));
  }
  // Folds are not restored by a reload either, so both looks are taken unfolded.
  // Only drawn chips can be clicked: again until none is left.
  for (let i = 0; i < 50; i++) {
    const chips = [...document.querySelectorAll(".cm-content .cm-foldPlaceholder")];
    if (!chips.length) break;
    for (const c of chips) if (c.isConnected) c.click();
    await frames();
  }
  // A pane narrowed to a section is view state, like zoom and folds, and a
  // reload does not restore it; the narrowing a reload keeps is a box's scope
  // (#414), which has no widen chip here. Both looks are taken widened to the
  // whole document, so what is compared is the text and not which lines one
  // view happened to show.
  for (let i = 0; i < 20; i++) {
    const chips = [...document.querySelectorAll('[data-narrow="on"]')];
    if (!chips.length) break;
    for (const b of chips) if (b.isConnected) b.click();
    await frames();
  }
  // Set again until it stays: on a long document CodeMirror's next measure can
  // put a pane back where its anchor was.
  const panes = [...document.querySelectorAll("[data-pane] .cm-scroller")];
  for (let i = 0; i < 20; i++) {
    for (const s of panes) s.scrollTop = 0;
    await frames();
    if (panes.every((s) => s.scrollTop === 0)) break;
  }
};

/** What the rules compare: read from the page, never from the app's modules. */
const SNAPSHOT = () => ({
  lang: document.documentElement.lang,
  dir: document.documentElement.dir,
  doc: localStorage.getItem("ksav.currentDoc"),
  // The writer's text, not a box's placeholder ("no notes here"), which is
  // drawn inside the content but is not part of the document. Only the lines
  // on screen: CodeMirror draws some way past the edge, and how far depends on
  // its last measure, so on a long document the drawn tail differs between two
  // looks at the same screen.
  text: [...document.querySelectorAll(".cm-content")]
    .map((c) => {
      const box = (c.closest(".cm-scroller") ?? c).getBoundingClientRect();
      return [...c.querySelectorAll(".cm-line")]
        .filter((l) => {
          const r = l.getBoundingClientRect();
          return r.bottom > box.top && r.top < box.bottom;
        })
        .map((l) => (l.querySelector(".cm-placeholder") ? "" : l.textContent))
        .join("\n");
    })
    .join("|"),
  panes: [...document.querySelectorAll("section.pane")]
    .map((s) => [...s.classList].find((c) => c.endsWith("-pane")))
    .join(" "),
  focus: !!document.activeElement?.closest(".cm-editor"),
  // Which tab, as "active/count": a switch between tabs keeps each tab's own
  // panes, so only a switch inside one tab says anything about #352.
  tab: (({ tabs } = {}) => (tabs ? `${tabs.active}/${tabs.tabs?.length}` : ""))(JSON.parse(localStorage.getItem("ksav.settings") ?? "{}")),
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
    // 4 A: an export hands a file over, or says in the status line why not.
    id: "an export hands over a file or says why not",
    check: ({ step, handed, door }) => !isExport(step) || !door?.pressed ? { reached: false }
      : { reached: true, ok: !!handed?.ok, detail: handed?.detail },
  },
  {
    // A menu opened from the menubar is in front of what was open before it.
    id: "a menu the writer opens is in front",
    check: ({ door }) => !door?.menu ? { reached: false }
      : { reached: true, ok: !door.menu.under, detail: door.menu.under },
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
      return { reached: true, ok: (SAME[key] ?? Object.is)(before[key], after[key]), detail: `before ${JSON.stringify(before[key])}, after ${JSON.stringify(after[key])}` };
    },
  })),
  {
    // #352: an arrangement belongs to the document.
    id: "a document comes back in the arrangement it was left in",
    check: ({ before, after, walk }) => {
      const left = walk.arrangement;
      if (before.doc !== after.doc && before.doc) left.set(before.doc, before.panes);
      const had = left.get(after.doc);
      if (before.doc === after.doc || before.tab !== after.tab || had === undefined || had === before.panes) return { reached: false };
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
  // #408: after an Escape (every step ends with one) CodeMirror drops any
  // Tab chord for 2 s, so lastDoc (Mod-Alt-Tab) never went back to a document
  // and the arrangement rule was never reached. Wait the window out.
  if (/Tab$/u.test(reg.keys[id] ?? "")) await page.waitForTimeout(2100);
  return press(page, reg, id);
}

/**
 * After an export: a file of some bytes was written, or the status line holds
 * a warning or an error, which is the app saying why not. Waits up to 30 s,
 * because a PDF is built first.
 */
async function handedOver(page, savedBefore) {
  const got = await page
    .waitForFunction((n) => {
      const s = window.__saved.slice(n);
      if (s.length) return { file: s[s.length - 1] };
      const st = document.getElementById("status");
      if (st && /\b(warn|err|error)\b/.test(st.className) && st.textContent.trim()) return { said: st.textContent.trim() };
      return false;
    }, savedBefore, { timeout: 30000, polling: 200 })
    .then((h) => h.jsonValue())
    .catch(() => null);
  if (!got) {
    const st = await page.evaluate(() => document.getElementById("status")?.textContent ?? "").catch(() => "");
    return { ok: false, detail: `no file and no reason in 30 s; the status line said ${JSON.stringify(st)}` };
  }
  if (got.file) return { ok: got.file.bytes > 0, detail: `${got.file.name} was written with ${got.file.bytes} bytes` };
  return { ok: true };
}

/**
 * Run one walk. With `steps` given, replay exactly those; otherwise choose
 * `length` steps with `rand`. Stops at the first break of `stopAt`, if given.
 *
 * Returns the steps taken and, per rule, `{ reached, broke: {at, detail} }`.
 */
async function walk(app, reg, { rand, exportRand, length, steps, stopAt, start = null }) {
  const { page, errors, close } = await app.fresh();
  await page.addInitScript(STUB_SAVE);
  await page.evaluate(STUB_SAVE);
  await page.addInitScript(ANSWER_FILE_DIALOG);
  await page.evaluate(ANSWER_FILE_DIALOG);
  const taken = [];
  const seen = new Map(RULES.map((r) => [r.id, { reached: false, broke: null }]));
  try {
    if (start) {
      const failed = await importFile(page, start.org, "importOrg");
      if (failed) throw new Error(`${start.name} did not import: ${failed}`);
      await page.keyboard.press("Escape");
    }
    await page.locator(".cm-content").first().click();
    const state = { boot: await page.evaluate(SNAPSHOT), arrangement: new Map() };
    const exportIds = reg.ids.filter(isExport);
    const pending = [];
    const n = steps ? steps.length : length;
    for (let i = 0, made = 0; steps ? i < n : made < n || pending.length; i++) {
      let step;
      if (steps) step = steps[i];
      else if (pending.length) step = pending.shift();
      else {
        step = pick(rand, choices(reg));
        made++;
        if (exportRand() * EXPORT_ODDS < 1) pending.push(exportIds[Math.floor(exportRand() * exportIds.length)]);
      }
      taken.push(step);
      // A reload is not promised to keep the scroll place, so both looks are
      // taken with every pane at its top (as survives.mjs does): what is left
      // to differ is the text, and a box narrowed or not (#414).
      if (step === "@reload") await page.evaluate(TO_TOP);
      const before = await page.evaluate(SNAPSHOT);
      const savedBefore = await page.evaluate(() => window.__saved.length);
      errors.length = 0;
      const door = await act(page, reg, step).catch((e) => { errors.push(`the step itself failed: ${String(e.message).split("\n")[0]}`); return null; });
      await page.waitForTimeout(250);
      const handed = isExport(step) && door?.pressed ? await handedOver(page, savedBefore) : null;
      if (step !== "@reload") {
        await page.keyboard.press("Escape");
        // Escape puts focus back in the editor. On a loaded machine the redraw
        // a command caused can land after the key, so wait for the caret to be
        // in a text box rather than reading a fixed 100 ms later; if it never
        // returns, the rule still sees that.
        await page.waitForFunction(() => !!document.activeElement?.closest(".cm-editor"), null, { timeout: 2000 }).catch(() => {});
      }
      if (step === "@reload") await page.evaluate(TO_TOP).catch(() => {});
      const after = await page.evaluate(SNAPSHOT).catch(() => before);
      for (const rule of RULES) {
        const got = rule.check({ step, before, after, errors, handed, door, walk: state });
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
async function shrink(app, reg, steps, rule, start) {
  let best = steps;
  let tries = 0;
  const breaks = async (s) => {
    tries++;
    const { seen } = await walk(app, reg, { steps: s, stopAt: rule, start });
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
const exportRand = prng(SEED ^ 0x4a);
const verdict = new Map(RULES.map((r) => [r.id, { reached: false, broke: null }]));
const known = new Set(EXPECTED.map((e) => e.id));
try {
  for (let w = 0; w < (REPLAY.length ? 1 : WALKS); w++) {
    const t0 = Date.now();
    const start = REPLAY.length ? DOCS.find((d) => d.name === START) ?? null : startFor(w);
    if (REPLAY.length && START && !start) throw new Error(`no corpus document ${START}`);
    const { taken, seen } = await walk(app, reg, REPLAY.length ? { steps: REPLAY, start } : { rand, exportRand, length: STEPS, start });
    console.log(`  … walk ${w + 1}${start ? ` on ${start.name}` : ""}: ${taken.length} steps in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    for (const [id, s] of seen) {
      const v = verdict.get(id);
      v.reached ||= s.reached;
      if (s.broke && !v.broke) {
        const steps = taken.slice(0, s.broke.at + 1);
        v.broke = { ...s.broke, walk: w, steps, start: start?.name ?? null };
        console.log(`  … walk ${w + 1} broke "${id}" at step ${s.broke.at + 1}: ${steps.join(" ")}`);
        if (SHRINK_KNOWN || !known.has(`explore · ${id}`)) {
          const small = await shrink(app, reg, steps, id, start);
          v.broke.steps = small.steps;
          v.broke.shrunk = small.tries;
        }
      }
    }
    if (!WALKS_ASKED && !REPLAY.length && [...verdict.values()].every((v) => v.reached)) break;
  }
  // The known breaks, replayed from their listed steps: a random walk that
  // misses one says nothing about whether it is fixed.
  for (const e of REPLAY.length ? [] : EXPECTED.filter((e) => e.steps && e.id.startsWith("explore · "))) {
    const id = e.id.slice("explore · ".length);
    const steps = e.steps.split(/\s+/u);
    const start = e.start ? DOCS.find((d) => d.name === e.start) ?? null : null;
    const { seen } = await walk(app, reg, { steps, start, stopAt: id });
    const s = seen.get(id);
    const v = verdict.get(id);
    console.log(`  … #${e.issue} replayed: ${s.broke ? "still breaks" : s.reached ? "holds" : "not reached"}`);
    v.reached ||= s.reached;
    if (s.broke && !v.broke) v.broke = { ...s.broke, steps, start: e.start ?? null };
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
    ? `${v.broke.detail ? v.broke.detail + "\n      " : ""}steps (${v.broke.steps.length}${v.broke.shrunk ? `, shrunk in ${v.broke.shrunk} replays` : ", not shrunk"}): ${v.broke.steps.join(" ")}\n      replay: ${v.broke.start ? `KSAV_RULES_START=${v.broke.start} ` : ""}KSAV_RULES_REPLAY="${v.broke.steps.join(" ")}"`
    : "";
  results.push({ id: `explore · ${id}`, ok: !v.broke, detail });
  if (!v.broke) console.log(`  ✓ explore · ${id}`);
}
// Complete only when every rule was reached: a known break that no walk
// reached is not evidence that it was fixed.
const red = judge("explore", results, { complete: [...verdict.values()].every((v) => v.reached) });
process.exit(red ? 1 : 0);
