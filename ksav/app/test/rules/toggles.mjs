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

  // ---- UAT 3: the mode a box is in is readable, and the menu marks it ----
  //
  // The report was a prose button that was always blue, so the writer could not
  // tell whether prose mode was on. Prose mode is gone (#253): a box's mode is
  // named in its mode line (`scope · mode · link`), and the mode menu marks the
  // row it is in with `is-current`. What remains to watch is that both say the
  // same fact, and that changing the mode moves both.
  {
    await page.keyboard.press("Escape");
    const modeRead = () =>
      page.evaluate(() => {
        const el = document.querySelector('[data-ml="mode"]');
        if (!el) return null;
        return { key: el.getAttribute("data-i18n"), text: (el.textContent ?? "").trim() };
      });
    const openModeMenu = async () => {
      await page.keyboard.press("Escape");
      await page.locator('[data-ml="mode"]').first().click({ timeout: 5000 });
      await page.waitForSelector(".pane-menu [data-ml-mode]", { timeout: 5000 });
      return page.evaluate(() => ({
        rows: [...document.querySelectorAll(".pane-menu [data-ml-mode]")].map((r) => ({
          mode: r.getAttribute("data-ml-mode"),
          current: r.classList.contains("is-current"),
        })),
      }));
    };
    const first = await openModeMenu();
    const shown = await modeRead();
    const current = (shown?.key ?? "").replace(/^viewMode\./u, "");
    record("UAT 3 · the mode line names the box's mode", !!shown?.key && shown.text.length > 0, JSON.stringify(shown));
    record(
      "UAT 3 · the mode menu marks the mode the box is in",
      !!current && first.rows.filter((r) => r.current).map((r) => r.mode).join(",") === current,
      `box ${shown?.key}, current rows ${JSON.stringify(first.rows.filter((r) => r.current))}`,
    );
    const switched = await page
      .locator('.pane-menu [data-ml-mode="preview"]')
      .first()
      .click({ timeout: 3000 })
      .then(() => true, () => false);
    await page.waitForTimeout(600);
    const after = await modeRead();
    const second = switched ? await openModeMenu() : { rows: [] };
    record(
      "UAT 3 · changing the mode moves the mode line and the current row",
      switched && after?.key === "viewMode.preview" &&
        second.rows.filter((r) => r.current).map((r) => r.mode).join(",") === "preview",
      `preview ${switched}, line ${after?.key}, current ${JSON.stringify(second.rows.filter((r) => r.current))}`,
    );
    // Back to the mode the window opened in, so no later check inherits a preview.
    if (switched) {
      await page.locator('.pane-menu [data-ml-mode="writer"]').first().click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(400);
    }
    await page.keyboard.press("Escape");
  }

  // ---- UAT 6: typewriter on and off are two different looks, live ----
  //
  // The report: "it looks like typewriter mode is on even when it is
  // unchecked." The flag, the `data-typewriter` attribute and the padding the
  // pane holds are one fact. Checked through the drawer's own checkbox, in the
  // open window: on puts the padding there, unchecking takes it away, and a
  // second round comes back to the same look (so nothing outlives the flag).
  {
    await page.keyboard.press("Escape");
    await page.locator('[data-chip="settings"]').first().click({ timeout: 5000 });
    const box = page.locator('[data-setting="typewriter"]');
    await box.waitFor({ state: "attached", timeout: 10_000 });
    const look = () =>
      page.evaluate(() =>
        [...document.querySelectorAll(".source-pane .cm-content")].map((e) => ({
          on: e.getAttribute("data-typewriter") === "true",
          pad: Math.round(parseFloat(getComputedStyle(e).paddingTop) || 0),
        })),
      );
    if (await box.isChecked()) await box.click();
    await page.waitForTimeout(400);
    const off0 = await look();
    await box.click();
    await page.waitForTimeout(400);
    const on = await look();
    await box.click();
    await page.waitForTimeout(400);
    const off = await look();
    record(
      "UAT 6 · checking typewriter puts the padding on every source pane",
      on.length > 0 && on.every((p) => p.on && p.pad > 100),
      JSON.stringify(on),
    );
    record(
      "UAT 6 · unchecking it takes the attribute and the padding away",
      off.length > 0 && off.every((p) => !p.on && p.pad < 40),
      JSON.stringify(off),
    );
    record(
      "UAT 6 · off has one look before and after, so nothing outlives the flag",
      off0.length === off.length && off0.every((p, i) => !p.on && p.pad === off[i].pad),
      `${JSON.stringify(off0)} vs ${JSON.stringify(off)}`,
    );
    await page.keyboard.press("Escape");
  }
} catch (e) {
  record("the window", false, String(e?.message ?? e).split("\n")[0]);
} finally {
  await close();
}

const red = judge("toggles", results, { complete: true });
const passed = results.filter((r) => r.ok).length;
console.log(`\ntoggles: ${results.length} checks, ${passed} pass, ${red} red`);
process.exit(red ? 1 : 0);
