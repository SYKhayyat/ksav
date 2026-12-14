// On looks different from off, for every toggle a writer can press (TEST-STAGES 4 E).
//
//   node test/rules/toggles.mjs
//
// # Why
//
// UAT 3 and UAT 6 were toggles whose two states looked the same: a chip that was
// on and drawn as off, so the writer pressed it again and turned it off. #134
// gave the chips `aria-pressed`, which is what a screen reader hears. Nothing
// asked what a sighted writer sees.
//
// # What it does
//
// Two families, each read from the window, not from a list here:
//
//   - **the header chips** that are toggles (`[data-chip][aria-pressed]`). Each
//     is measured, pressed, measured again and pressed back. The press is real,
//     so the "on" look is the app's own, whatever class or attribute it uses.
//     Three checks: the press flips `aria-pressed`; the two looks differ; the
//     second press brings the first look back.
//   - **the ribbon's toggle buttons** (`.tb-btn[aria-pressed]`, on every ribbon
//     tab). Their state follows the caret (bold is on inside bold text), so a
//     press is not the way to turn them on. Their look is keyed on the attribute
//     itself (`.tb-btn[aria-pressed="true"]` in `styles.css`), so the check sets
//     the attribute and measures: one check, the two looks differ.
//
// A look is the computed background, text colour, border colour, outline, box
// shadow, font weight, opacity and text decoration of the button and of its
// first icon. Two looks differ when any of those does.
//
// # mutants: the check goes red when —
//
//   - `.chip.active` and `.tb-btn[aria-pressed="true"]` lose their rules in
//     `styles.css`: the nikud chip looks the same on and off (a chip is a
//     `tb-btn` too, so either rule alone still draws it on). Executable: `node test/mutants.mjs toggles` (needs
//     `KSAV_CHROMIUM`; rebuilds the bundle).
//   - a listed line in `expected.mjs` for this runner is deleted: the check it
//     covered is a new break and `judge` is red.

import { judge } from "./expected.mjs";
import { openApp } from "../pageserve.mjs";

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `toggles · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} toggles · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

/** The look of one element, found by selector. */
const LOOK = (sel) => {
  const b = document.querySelector(sel);
  if (!b) return null;
  const props = ["backgroundColor", "color", "borderColor", "outlineStyle", "outlineColor", "boxShadow", "fontWeight", "opacity", "textDecorationLine"];
  const read = (e) => {
    if (!e) return "";
    const s = getComputedStyle(e);
    return props.map((p) => `${p}=${s[p]}`).join(" ");
  };
  return { pressed: b.getAttribute("aria-pressed"), self: read(b), icon: read(b.querySelector("svg, .icon, img")) };
};
const differ = (a, b) => a.self !== b.self || a.icon !== b.icon;
const what = (a, b) => {
  const x = a.self.split(" "), y = b.self.split(" ");
  return x.filter((p, i) => p !== y[i]).map((p, i) => p).join(", ") || "(icon only)";
};

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ toggles: no app to open: ${app.skip}`);
  process.exit(1);
}
const { page, close } = app;
const errors = [];
page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
page.on("dialog", (d) => {
  errors.push(`a ${d.type()} dialog: ${d.message().slice(0, 120)}`);
  d.dismiss().catch(() => {});
});
await page.setViewportSize({ width: 1440, height: 900 });

try {
  // ---- the header chips: pressed for real
  const chips = await page.evaluate(() =>
    [...document.querySelectorAll("[data-chip][aria-pressed]")].map((b) => b.getAttribute("data-chip")),
  );
  console.log(`  ${chips.length} toggle chips: ${chips.join(", ")}`);
  record("the header has toggle chips", chips.length > 0, "no [data-chip][aria-pressed]");
  for (const id of chips) {
    const sel = `[data-chip="${id}"]`;
    await page.keyboard.press("Escape");
    // Away from the pointer and from focus: hover and focus each have a look
    // of their own, and the first reading comes before any click, so a focus
    // ring would pass for "on".
    const settle = async () => {
      await page.mouse.move(2, 890);
      await page.evaluate(() => document.activeElement?.blur?.());
    };
    await settle();
    const a = await page.evaluate(LOOK, sel);
    const thrown = errors.length;
    await page.locator(sel).first().click({ timeout: 5000 });
    await settle();
    await page.waitForTimeout(400);
    const b = await page.evaluate(LOOK, sel);
    await page.keyboard.press("Escape");
    await page.locator(sel).first().click({ timeout: 5000 }).catch(() => {});
    await settle();
    await page.waitForTimeout(400);
    const c = await page.evaluate(LOOK, sel);
    if (!b || !c) {
      record(`chip ${id} · the press keeps the chip`, false, "the chip is gone after a press");
      continue;
    }
    record(`chip ${id} · a press flips its state`, a.pressed !== b.pressed, `aria-pressed stays ${a.pressed}`);
    record(`chip ${id} · on looks different from off`, differ(a, b), `pressed ${a.pressed} and ${b.pressed} look the same`);
    record(`chip ${id} · pressed again, it looks as it did`, !differ(a, c) && a.pressed === c.pressed, `after two presses: ${c.pressed}, ${what(a, c)}`);
    record(`chip ${id} · pressing throws nothing`, errors.length === thrown, errors.slice(thrown).join("; "));
  }

  // ---- the ribbon's toggle buttons: the look is keyed on the attribute
  const tabs = await page.evaluate(() => [...document.querySelectorAll(".ribbon-tab[data-tab]")].map((t) => t.getAttribute("data-tab")));
  const done = new Set();
  for (const tab of tabs) {
    await page.keyboard.press("Escape");
    await page.locator(`.ribbon-tab[data-tab="${tab}"]`).first().click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(250);
    const ids = await page.evaluate(() =>
      [...document.querySelectorAll(".tb-btn[aria-pressed][data-action]")]
        .filter((b) => b.offsetParent !== null)
        .map((b) => b.getAttribute("data-action")),
    );
    for (const id of ids) {
      if (done.has(id)) continue;
      done.add(id);
      const look = await page.evaluate((id) => {
        const b = document.querySelector(`.tb-btn[aria-pressed][data-action="${id}"]`);
        const was = b.getAttribute("aria-pressed");
        const props = ["backgroundColor", "color", "borderColor", "boxShadow", "fontWeight", "opacity"];
        const read = () => props.map((p) => `${p}=${getComputedStyle(b)[p]}`).join(" ");
        b.setAttribute("aria-pressed", "false");
        const off = read();
        b.setAttribute("aria-pressed", "true");
        const on = read();
        b.setAttribute("aria-pressed", was);
        return { off, on };
      }, id);
      record(`ribbon ${tab} · ${id} · on looks different from off`, look.on !== look.off, `the same look: ${look.on}`);
    }
  }
  console.log(`  ${done.size} ribbon toggle buttons`);
  record("the ribbon has toggle buttons", done.size > 0, "no .tb-btn[aria-pressed] on any tab");
} catch (e) {
  record("the window", false, String(e?.message ?? e).split("\n")[0]);
} finally {
  await close();
}

const red = judge("toggles", results, { complete: true });
const passed = results.filter((r) => r.ok).length;
console.log(`\ntoggles: ${results.length} checks, ${passed} pass, ${red} red`);
process.exit(red ? 1 : 0);
