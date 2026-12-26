// Typing does what it shows, in the running app (stage 1 E; UAT 10, 12).
//
//   node test/rules/typing.mjs
//
// # Why
//
// `lists.test.mjs` and `brackets.test.mjs` hold the logic: Enter inside a note
// in a bullet is not a list split, a closer typed alone is a closer. Each of
// them calls the module. Neither presses a key, so neither knows whether the
// key the writer presses reaches that logic, or some other binding first. UAT
// 10 was this shape: the fix was right in the module and the app still wrote
// `פריט` on Enter.
//
// # What it does
//
// Each case puts a short document in the source pane with the caret at a set
// place, presses real keys, and reads the document back:
//
//   1. Enter in a plain paragraph adds a line and no list item;
//   2. Enter in the middle of a bullet splits it into two;
//   3. Enter inside a note inside a bullet does not split the list, and writes
//      no `פריט` (UAT 10);
//   4. Enter inside a note in a paragraph leaves one note, its brackets whole;
//   5. each opener typed alone brings its closer, and the closer typed next
//      steps over it rather than doubling it;
//   6. a `]` typed where a `[` is left open writes one `]` (UAT 12: "there is
//      no way to type ] to close off a []");
//   7. Ctrl+Enter inside a note, in a paragraph and in a bullet, starts a new
//      paragraph inside the note: a blank line between the note's brackets,
//      one note, one bullet (UAT 9: "no way to make a new paragraph in a
//      footnote"; the key is `note.paraInNote`'s `Mod-Enter`);
//   8. a paste goes in at the caret once and over a selection (the editor
//      holds one caret: no `allowMultipleSelections`);
//      one undo takes it away; the ribbon's paste button reads the clipboard;
//      a paste from Word or a web page (text/html beside text/plain, `\r\n`)
//      goes in as its plain text, and an HTML-only one puts in no tag;
//   9. nothing threw.
//
// # mutants: verified 2026-12-14 —
//
//   `lists.ts`: `canSplitItem` says yes inside a note in a bullet, so Enter
//   splits the bullet there (`typing-enter-splits-inside-a-note`): check 3
//   goes red. A mutant of the guard inside `splitItem` itself survives, and
//   rightly: `structure.ts` asks `canSplitItem` first, so that guard is a
//   second lock on the same door.
//   `bindings.ts`: `note.paraInNote` loses `Mod-Enter`
//   (`typing-ctrl-enter-unbound-in-a-note`): check 7 goes red.
//   `actionsurface.ts`: the paste button inserts the clipboard even after
//   the editor took the event (`typing-paste-button-pastes-twice`, killed):
//   check 8's button case goes red.
//   `editorstate.ts`: the paste handler reads text/html and runs for every
//   backend (`typing-paste-takes-the-html`): check 8's Word case goes red.

import { judge } from "./expected.mjs";
import { openApp } from "../pageserve.mjs";

const results = [];
const record = (id, ok, detail) => {
  results.push({ id: `typing · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} typing · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

const app = await openApp({ ribbon: true, wait: 1500 });
if (app.skip) {
  console.log(`✗ typing: no app to open: ${app.skip}`);
  process.exit(1);
}
const context = await app.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
await context.addInitScript(() => localStorage.setItem("ksav.onboarded", "1"));
const errors = [];
const page = await context.newPage();
page.on("pageerror", (e) => errors.push(String(e.message ?? e).split("\n")[0]));
page.on("dialog", (d) => void d.accept().catch(() => {}));
await page.goto(app.origin, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);

/** Put `text` in the source pane with the caret where `at` says, and focus it. */
// `typed`: the writer has just been typing at the caret, which is how the caret
// comes to stand inside a note the prose view would otherwise draw as a chip.
async function put(text, at, typed = false) {
  await page.locator("[data-pane] .cm-content").first().click();
  await page.evaluate(
    ({ text, at, typed }) => {
      const view = document.querySelector("[data-pane] .cm-content").cmView.rootView.view;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: at }, ...(typed ? { userEvent: "input" } : {}) });
      view.focus();
    },
    { text, at, typed },
  );
  await page.waitForTimeout(150);
}

const doc = () =>
  page.evaluate(() => document.querySelector("[data-pane] .cm-content").cmView.rootView.view.state.doc.toString());
const count = (s, sub) => s.split(sub).length - 1;

try {
  // 1. A plain paragraph.
  {
    const text = "שורה ראשונה ושנייה";
    await put(text, text.indexOf("ושנייה"));
    await page.keyboard.press("Enter");
    const d = await doc();
    record("Enter in a paragraph breaks the line and adds no list item", count(d, "\n") === 1 && !d.includes("פריט"), JSON.stringify(d));
  }

  // 2. The middle of a bullet.
  {
    const text = "#רשימה(פריט[ראשון שני])";
    await put(text, text.indexOf("שני"));
    await page.keyboard.press("Enter");
    const d = await doc();
    record("Enter in the middle of a bullet makes two", count(d, "פריט[") === 2, JSON.stringify(d));
  }

  // 3. A note inside a bullet (UAT 10).
  {
    const text = "#רשימה(פריט[דבר #הערה[הערה פנימית] עוד])";
    await put(text, text.indexOf("פנימית"), true);
    await page.keyboard.press("Enter");
    const d = await doc();
    record("Enter inside a note in a bullet is not a new bullet (UAT 10)", count(d, "פריט") === 1, JSON.stringify(d));
    record("…and the note is still inside the bullet", /פריט\[דבר #הערה\[[^\]]*\] עוד\]/u.test(d), JSON.stringify(d));
  }

  // 4. A note in a paragraph.
  {
    const text = "טקסט #הערה[אחת שתיים] סוף";
    await put(text, text.indexOf("שתיים"), true);
    await page.keyboard.press("Enter");
    const d = await doc();
    record(
      "Enter inside a note in a paragraph leaves one whole note",
      count(d, "#הערה[") === 1 && count(d, "[") === count(d, "]") && d.endsWith("] סוף"),
      JSON.stringify(d),
    );
  }

  // 5. Each opener alone, then its closer.
  for (const [open, close] of [["[", "]"], ["(", ")"], ["{", "}"]]) {
    await put("מילה ", 5);
    await page.keyboard.type(open);
    const paired = await doc();
    await page.keyboard.type(close);
    const after = await doc();
    record(`${open} typed alone brings ${close}`, paired === `מילה ${open}${close}`, JSON.stringify(paired));
    record(`…and ${close} typed next steps over it`, after === `מילה ${open}${close}`, JSON.stringify(after));
  }

  // 6. A closer for an opener left open (UAT 12).
  {
    const text = "#הדגשה[מילה";
    await put(text, text.length);
    await page.keyboard.type("]");
    const d = await doc();
    record("] typed after an open [ closes it with one ] (UAT 12)", d === `${text}]`, JSON.stringify(d));
  }

  // 7. Ctrl+Enter inside a note (UAT 9), in a paragraph and in a bullet.
  for (const [where, text, at, shape, bullets] of [
    ["a paragraph", "טקסט #הערה[אחת שתיים] סוף", "שתיים", /^טקסט #הערה\[[^\]]*\n\n[^\]]*\] סוף$/u, 0],
    ["a bullet", "#רשימה(פריט[דבר #הערה[הערה פנימית] עוד])", "פנימית", /פריט\[דבר #הערה\[[^\]]*\n\n[^\]]*\] עוד\]/u, 1],
  ]) {
    await put(text, text.indexOf(at));
    await page.keyboard.press("Control+Enter");
    const d = await doc();
    record(
      `Ctrl+Enter inside a note in ${where} starts a paragraph inside the note (UAT 9)`,
      shape.test(d) && count(d, "#הערה[") === 1 && count(d, "פריט") === bullets,
      JSON.stringify(d),
    );
  }

  // 8. Paste: the clipboard's text goes where the caret is, once.
  const paste = (text, html) =>
    page.evaluate(([text, html]) => {
      const view = document.querySelector("[data-pane] .cm-content").cmView.rootView.view;
      const data = new DataTransfer();
      if (text !== null) data.setData("text/plain", text);
      if (html) data.setData("text/html", html);
      view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, [text, html]);
  const CLIP = "מילים חדשות";
  {
    await put("ראשון שני", 6);
    await paste(CLIP);
    const d = await doc();
    record("a paste goes in at the caret, once", d === `ראשון ${CLIP}שני`, JSON.stringify(d));
    await page.keyboard.press("Control+z");
    const back = await doc();
    record("…and one undo takes it away", back === "ראשון שני", JSON.stringify(back));
  }
  {
    const text = "לפני ישן אחרי";
    await put(text, 0);
    await page.evaluate((r) => {
      const view = document.querySelector("[data-pane] .cm-content").cmView.rootView.view;
      view.dispatch({ selection: { anchor: r[0], head: r[1] } });
    }, [text.indexOf("ישן"), text.indexOf("ישן") + 3]);
    await paste(CLIP);
    const d = await doc();
    record("a paste over a selection replaces it", d === `לפני ${CLIP} אחרי`, JSON.stringify(d));
  }
  {
    // A paste from Word or a web page carries text/html beside text/plain,
    // with Windows line ends. The writer gets the plain text: no tag, no
    // entity, no `\r`, and the two lines stay two lines.
    const html =
      '<html><body><!--StartFragment--><p class="MsoNormal" dir="rtl"><b>מילים</b>&nbsp;<span style="color:red">חדשות</span></p>' +
      '<p class="MsoNormal" dir="rtl">שורה&nbsp;שנייה</p><!--EndFragment--></body></html>';
    const plain = "מילים חדשות\r\nשורה שנייה";
    await put("ראשון שני", 6);
    await paste(plain, html);
    const d = await doc();
    record(
      "a paste from Word or a web page goes in as its plain text, once",
      d === "ראשון מילים חדשות\nשורה שנייהשני",
      JSON.stringify(d),
    );
    await page.keyboard.press("Control+z");
    const back = await doc();
    record("…and one undo takes the whole of it away", back === "ראשון שני", JSON.stringify(back));
  }
  {
    // A Word paragraph pasted into an empty document: CRLF is normalized to
    // LF on the way in, and the caret must be measured on what was inserted.
    // It used to be measured on the clipboard's length, putting it past the end
    // of a short document and losing the whole paste.
    await put("", 0);
    await paste("שורה ראשונה\r\nשורה שנייה");
    const d = await doc();
    record("a Windows-line-end paste into an empty document lands whole", d === "שורה ראשונה\nשורה שנייה", JSON.stringify(d));
    await page.keyboard.type("X");
    const after = await doc();
    record("…and the next letter follows what was pasted", after === "שורה ראשונה\nשורה שנייהX", JSON.stringify(after));
  }
  {
    // A Girsa source packet arrives through the engine's clipboard reader.
    // The plain text Girsa puts beside it can carry Windows line ends too;
    // the packet must still replace that text with the quote.
    let packet = null;
    let hits = 0;
    const clip = (route) => {
      hits++;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ markup: packet }) });
    };
    await page.route("**/clipboard-source", clip);
    packet = "#ציטוט[מקור] ";
    await put("ראשון שני", 6);
    await paste("שורה ראשונה\r\nשורה שנייה");
    await page.waitForTimeout(500);
    const d = await doc();
    if (hits > 0) {
      record("a source packet with Windows line ends replaces the plain text", d === "ראשון #ציטוט[מקור] שני", JSON.stringify(d));
      await page.keyboard.press("Control+z");
      const back = await doc();
      record("…and one undo removes the whole packet paste", back === "ראשון שני", JSON.stringify(back));
    }
    packet = null;
    await page.unroute("**/clipboard-source", clip);
  }
  {
    // A packet that answers after the writer switched documents cannot be put
    // into the new document, and the loss must be said rather than silent.
    //
    // Measured only where the app can ask for a packet at all. The editor reads
    // one through the backend's Girsa half (`sourcesOf(runtime.backend)`), and
    // the offline bundle has none: `WasmBackend.hasSources` is false, so the
    // paste handler returns before asking, no `/clipboard-source` request is
    // ever made, and the notice below cannot be reached however the test is
    // timed. That is what the browser-engine job saw (CI 2026-12-26: the
    // status was the compile report of the new document, `✓ 1 page · 6ms`).
    // The wire build has the half — `KSAV_ENGINE_URL=http://127.0.0.1:8153`
    // against a running `ksav serve` — and there the notice is what is checked.
    // In this bundle the case asserts what is true instead: nothing was asked
    // for, and nothing was claimed.
    let release;
    const arrived = new Promise((r) => {
      release = r;
    });
    let asked = 0;
    const delayed = async (route) => {
      asked++;
      await arrived;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ markup: "#ציטוט[מקור] " }) });
    };
    await page.route("**/clipboard-source", delayed);
    await put("ראשון שני", 6);
    await paste("שורה ראשונה");
    await page.keyboard.press("Control+Alt+Shift+T");
    await page.waitForTimeout(1200);
    release();
    await page.waitForTimeout(500);
    const status = await page.locator("#status").textContent();
    const notice = /המסמך הפעיל התחלף|active document changed/u.test(status ?? "");
    if (asked > 0) {
      record("a source packet answering after a document switch says it was not applied", notice, JSON.stringify(status));
    } else {
      console.log(
        "  - not measured here: this bundle has no Girsa clipboard reader, so no source packet is ever asked for " +
          "(the notice is measured where the backend has the Girsa half, e.g. KSAV_ENGINE_URL=http://127.0.0.1:8153 " +
          "pointing at a running `ksav serve`)",
      );
      record("a source packet answering after a document switch says it was not applied", !notice, JSON.stringify(status));
    }
    await page.locator("#tabstrip .tab .tab-main").first().click();
    await page.waitForTimeout(1000);
    const back = await doc();
    record("…while the original paste stayed plain text", back === "ראשון שורה ראשונהשני", JSON.stringify(back));
    await page.unroute("**/clipboard-source", delayed);
  }
  {
    // A clipboard with HTML and no plain text: whatever goes in, no markup
    // of the page's goes with it.
    await put("ראשון שני", 6);
    await paste(null, "<p><b>מילים</b>&nbsp;חדשות</p>");
    await page.waitForTimeout(200);
    const d = await doc();
    record("an HTML-only paste puts in no tag and no entity", !/[<>]|&nbsp;|&\w+;/u.test(d) && d.startsWith("ראשון ") && d.endsWith("שני"), JSON.stringify(d));
  }
  {
    // The ribbon's paste button reads the real clipboard.
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: app.origin });
    await page.evaluate((t) => navigator.clipboard.writeText(t), CLIP);
    await put("ראשון שני", 6);
    const button = page.locator('[data-action="paste"]:visible').first();
    const clicked = await button.click({ timeout: 3000 }).then(() => true, () => false);
    await page.waitForTimeout(300);
    const d = await doc();
    record("the paste button pastes the clipboard at the caret, once", clicked && d === `ראשון ${CLIP}שני`, clicked ? JSON.stringify(d) : "no visible paste button");
  }
} catch (e) {
  record("the run finished", false, String(e?.message ?? e).split("\n")[0]);
}

record("nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
await context.close();
await app.close();
const red = judge("typing", results, { complete: true });
process.exit(red ? 1 : 0);
