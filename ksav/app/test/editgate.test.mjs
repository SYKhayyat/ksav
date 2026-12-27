// A writer typing while an engine edit is still out must not get ahead of it.
//
// Every toolbar command, key and ribbon button that asks the engine for an
// edit is one request with a later answer. The test drives those actions, then
// types or moves at once, against an engine delayed (0, 100, 800 ms) and one
// that fails (500, 404). A wrong ordering shows up as text in the wrong place,
// a lost key, or a stale box; a failed request must leave the document alone
// and show no crash panel.

import { check, ok, fakeView } from "./harness.mjs";
import { engineInBundle, openApp } from "./pageserve.mjs";
import { beginEdit, editPending } from "../.tmp-test/editgate.mjs";
import { EditorView, keymap, runScopeHandlers } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { defaultKeymap } from "@codemirror/commands";

const EDIT_SERVICES = new Set([
  "/insertedit",
  "/listedit",
  "/tableedit",
  "/commandedit",
  "/headingedit",
  "/noteflow",
]);

export async function run() {
  // The gate's own arithmetic, without a browser: an edit holds it open until
  // the function it returned settles, and that function settles once.
  check("nothing is pending before an edit starts", editPending(), false);
  const endEdit = beginEdit();
  check("an edit holds the gate open", editPending(), true);
  endEdit();
  check("and closing it lets the gate go", editPending(), false);
  endEdit();
  check("a second settle is not a second release", editPending(), false);

  // The held-input cases below run without a browser: a fake window records
  // the gate's listeners so an event can be delivered while an edit is out, and
  // the replay runs against a plain `EditorState` view.
  const withGateWindow = async (body) => {
    const runtime = await import("../.tmp-test/runtime.mjs");
    const listeners = new Map();
    const savedWindow = globalThis.window;
    const savedKeyboardEvent = globalThis.KeyboardEvent;
    const savedElement = globalThis.Element;
    const savedView = runtime.view;
    globalThis.window = {
      addEventListener: (type, fn) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };
    globalThis.KeyboardEvent = class {
      constructor(type, init = {}) {
        this.type = type;
        Object.assign(this, init);
      }
      preventDefault() {}
      stopImmediatePropagation() {}
    };
    globalThis.Element = class {};
    const fire = (type, ev = {}) => {
      const event = {
        target: null,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopImmediatePropagation() {},
        ...ev,
      };
      for (const fn of listeners.get(type) ?? []) fn(event);
      return event;
    };
    try {
      return await body({ runtime, fire });
    } finally {
      runtime.setView(savedView);
      globalThis.window = savedWindow;
      globalThis.KeyboardEvent = savedKeyboardEvent;
      globalThis.Element = savedElement;
    }
  };

  // A held line break from a soft keyboard arrives as `beforeinput`, with no
  // key to replay. It used to be queued and then dropped on the way back in.
  await withGateWindow(async ({ runtime, fire }) => {
    const view = fakeView("שלום", 4, [keymap.of(defaultKeymap)]);
    view.contentDOM = { dispatchEvent: (ev) => runScopeHandlers(view, ev, "editor") };
    runtime.setView(view);
    const end = beginEdit();
    fire("beforeinput", { inputType: "insertLineBreak", data: null });
    end();
    check("a held line break is not dropped", view.text(), "שלום\n");
  });

  // A held backspace has to delete the same unit the editor's own Backspace
  // deletes. A pointed Hebrew letter is one grapheme, and an emoji is one
  // surrogate pair; deleting one UTF-16 code unit split both.
  await withGateWindow(async ({ runtime, fire }) => {
    const pointed = "\u05d0\u05b8";
    const view = fakeView(pointed, pointed.length);
    runtime.setView(view);
    const end = beginEdit();
    fire("beforeinput", { inputType: "deleteContentBackward", data: null });
    end();
    check("a held backspace leaves the same base letter the editor's Backspace leaves", view.text(), "א");
    const smile = "\u{1f600}";
    const v2 = fakeView(smile, smile.length);
    runtime.setView(v2);
    const end2 = beginEdit();
    fire("beforeinput", { inputType: "deleteContentBackward", data: null });
    end2();
    check("a held backspace does not split a surrogate pair", v2.text(), "");
  });

  // Composed input arrives as one `insertCompositionText` per update, each
  // carrying the whole composition so far. Replaying each as new text doubled
  // and tripled the word.
  await withGateWindow(async ({ runtime, fire }) => {
    const view = fakeView("שלום ", 5);
    runtime.setView(view);
    const end = beginEdit();
    fire("compositionstart", { data: "" });
    fire("beforeinput", { inputType: "insertCompositionText", data: "\u05d0" });
    fire("beforeinput", { inputType: "insertCompositionText", data: "\u05d0\u05d1" });
    fire("compositionend", { data: "\u05d0\u05d1" });
    end();
    check("a held composition is inserted once, as its final text", view.text(), "שלום \u05d0\u05d1");
  });

  // A plain key replayed into the view must pass the editor's input handlers,
  // not bypass them: they are where close-brackets, the fold closer and the
  // tag selection's bracket restore live.
  await withGateWindow(async ({ runtime, fire }) => {
    const seen = [];
    const view = fakeView("", 0, [
      EditorView.inputHandler.of((v, from, to, text, insert) => {
        if (text !== "x") return false;
        seen.push(text);
        v.dispatch(insert());
        return true;
      }),
    ]);
    runtime.setView(view);
    const end = beginEdit();
    fire("keydown", {
      key: "x",
      code: "KeyX",
      keyCode: 88,
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
    });
    end();
    check("a replayed plain key reaches the editor's input handlers", seen, ["x"]);
    check("and the handler's own insertion is the only one", view.text(), "x");
  });

  // A command that asks the engine through `asks` (fold, hide, make-list,
  // contents, the entity actions) used to leave the gate open, so a letter
  // typed at once landed in the document and the answer was then dropped as
  // being about an older text. The key must wait for the answer.
  await withGateWindow(async ({ runtime, fire }) => {
    const { addContentsHere } = await import("../.tmp-test/editoracts.mjs");
    const view = fakeView("שלום", 4);
    runtime.setView(view);
    const was = runtime.backend;
    let resolveAnswer;
    runtime.setBackend({
      ...(was ?? {}),
      commandEdit: () => new Promise((resolve) => (resolveAnswer = resolve)),
    });
    try {
      addContentsHere();
      const key = fire("keydown", {
        key: "X",
        code: "KeyX",
        keyCode: 88,
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
      });
      // A key the gate did not hold reaches the editor natively.
      if (!key.defaultPrevented) {
        const sel = view.state.selection.main;
        view.dispatch({
          changes: { from: sel.from, to: sel.to, insert: "X" },
          selection: { anchor: sel.from + 1 },
          userEvent: "input.type",
        });
      }
      const next = "#תוכן_עניינים[]\nשלום";
      resolveAnswer({ edit: { text: next, caret: 0 } });
      for (let i = 0; i < 8; i++) await Promise.resolve();
      const text = view.text();
      ok("a letter typed while the contents call is out waits for the answer", text.includes("#תוכן_עניינים[]"));
      ok("and is inserted after the answer lands", text.includes("X"));
    } finally {
      runtime.setBackend(was);
    }
  });

  // A key held while an edit is in flight is replayed as a synthetic keydown.
  // The browser fills `keyCode` on a real press and the replay has to carry it,
  // because CodeMirror reads the key position from it when the layout produced
  // a character that is not a chord name — a Hebrew letter, for instance.
  {
    const runtime = await import("../.tmp-test/runtime.mjs");
    const listeners = new Map();
    const savedWindow = globalThis.window;
    const savedKeyboardEvent = globalThis.KeyboardEvent;
    const savedElement = globalThis.Element;
    const savedView = runtime.view;
    let replayed = null;
    globalThis.window = {
      addEventListener: (type, fn) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    };
    globalThis.KeyboardEvent = class {
      constructor(type, init = {}) {
        this.type = type;
        Object.assign(this, init);
      }
      preventDefault() {}
      stopImmediatePropagation() {}
    };
    globalThis.Element = class {};
    runtime.setView({ contentDOM: { dispatchEvent: (ev) => (replayed = ev) } });
    try {
      const end = beginEdit();
      const keydown = listeners.get("keydown")?.[0];
      ok("the gate listens for keys", !!keydown);
      keydown({
        target: null,
        key: "נ",
        code: "KeyB",
        keyCode: 66,
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        preventDefault() {},
        stopImmediatePropagation() {},
      });
      end();
      ok("and replays the held press", !!replayed);
      check("the replayed press keeps its keyCode", replayed?.keyCode, 66);
      let ran = null;
      const view = {
        state: EditorState.create({
          extensions: [keymap.of([{ key: "Mod-b", run: () => ((ran = "bold"), true) }])],
        }),
      };
      runScopeHandlers(view, replayed, "editor");
      check("so Ctrl+B on a Hebrew layout still runs in the replayed press", ran, "bold");
    } finally {
      globalThis.window = savedWindow;
      globalThis.KeyboardEvent = savedKeyboardEvent;
      globalThis.Element = savedElement;
      runtime.setView(savedView);
    }
  }

  // The offline bundle's engine is a worker, and `page.route` sees nothing a
  // worker answers by `postMessage`. The same delay and the same failure are
  // therefore applied at the worker boundary as well: an editing call is held
  // or answered `ok: false` the way the HTTP route holds or fails it, so the
  // two builds are driven through one test.
  const WORKER_EDIT_HOOK = () => {
    const EDITS = new Set(["insertedit", "listedit", "tableedit", "commandedit", "headingedit", "noteflow"]);
    const Orig = window.Worker;
    if (!Orig) return;
    window.Worker = class extends Orig {
      constructor(...args) {
        super(...args);
        const post = this.postMessage.bind(this);
        this.postMessage = (m) => {
          const mode = window.__engineMode;
          if (!m || typeof m.call !== "string" || !EDITS.has(m.call) || !mode || (!mode.delay && !mode.fail)) return post(m);
          const answer = () => {
            if (mode.fail) {
              this.dispatchEvent(new MessageEvent("message", { data: { id: m.id, ok: false, error: "no" } }));
              return;
            }
            post(m);
          };
          if (mode.delay) setTimeout(answer, mode.delay);
          else answer();
        };
      }
    };
  };
  const app = await openApp({ ribbon: true, init: [WORKER_EDIT_HOOK] });
  if (app.skip) {
    // A skip is not a pass: say what was absent, and check that is what it is.
    ok(
      "editgate: the window this file drives needs a built application and an engine — the skip names what was absent",
      /no dist\/|chrom|browser|engine/iu.test(app.skip),
      app.skip,
    );
    return;
  }
  const { page, close } = app;
  let mode = { delay: 0, fail: 0 };
  let packet = null;
  /** Change the delay/failure the next editing call meets, in both transports. */
  const setMode = async (next) => {
    mode = { delay: 0, fail: 0, ...next };
    await page.evaluate((m) => {
      window.__engineMode = m;
    }, mode);
  };
  await page.route("**/*", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/clipboard-source") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ markup: packet }) });
    }
    if (!EDIT_SERVICES.has(path)) return route.continue();
    if (mode.fail) return route.fulfill({ status: mode.fail, contentType: "text/plain", body: "no" });
    if (mode.delay) await new Promise((r) => setTimeout(r, mode.delay));
    return route.continue();
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    window.__rejections = [];
    window.addEventListener("unhandledrejection", (e) => window.__rejections.push(String(e.reason)));
  });

  const bodyPane = await page.evaluate(() =>
    document
      .querySelector('[data-ml="scope"] [data-i18n="scope.body"]')
      ?.closest("section.pane")
      ?.getAttribute("data-pane"),
  );
  const bodyBox = `section[data-pane="${bodyPane}"]`;
  const source = `${bodyBox} .cm-content`;
  await page.click(`${bodyBox} [data-ml="scope"]`);
  await page.click(`[data-ml-scope='{"part":"file"}']`);
  await page.click(`${bodyBox} [data-ml="mode"]`);
  await page.click('[data-ml-mode="source"]');
  await page.waitForSelector(source);
  const failures = [];
  const fail = (msg, detail) => {
    failures.push(`${msg}${detail ? ` — ${detail}` : ""}`);
    check(msg, detail ?? "ok", "ok");
  };
  const readDoc = () =>
    page.evaluate((sel) => [...document.querySelectorAll(`${sel} .cm-line`)].map((l) => l.textContent).join("\n"), source);
  const setDoc = async (text) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      await page.click(source);
      await page.keyboard.press("Control+a");
      await page.keyboard.insertText(text);
      await page.waitForTimeout(20);
      if ((await readDoc()) === text) return;
    }
  };
  const placeCaret = async (offset) => {
    const point = await page.evaluate(
      ([sel, off]) => {
        const lines = [...document.querySelectorAll(`${sel} .cm-line`)];
        let seen = 0;
        for (const line of lines) {
          const len = line.textContent?.length ?? 0;
          if (off <= seen + len) {
            const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
            let left = off - seen;
            let node = walker.nextNode();
            while (node && left > (node.textContent?.length ?? 0)) {
              left -= node.textContent?.length ?? 0;
              node = walker.nextNode();
            }
            const range = document.createRange();
            if (node) range.setStart(node, Math.max(0, left));
            else range.selectNodeContents(line);
            range.collapse(true);
            const r = range.getBoundingClientRect();
            return { x: r.left, y: r.top + (r.height || 8) / 2 };
          }
          seen += len + 1;
        }
        return null;
      },
      [source, offset],
    );
    if (point) await page.mouse.click(point.x, point.y);
  };
  const settled = async (want) => {
    try {
      await page.waitForFunction(
        ([sel, w]) => {
          const text = [...document.querySelectorAll(`${sel} .cm-line`)].map((l) => l.textContent).join("\n");
          return w instanceof RegExp ? w.test(text) : text === w;
        },
        [source, want],
        { timeout: 6000 },
      );
    } catch {
      /* reported by the assertion */
    }
  };
  const noCrash = async (label) => {
    const panel = await page.evaluate(() => document.getElementById("crash-panel")?.textContent ?? null);
    check(`${label}: no crash panel`, panel, null);
    const r = await page.evaluate(() => window.__rejections ?? []);
    check(`${label}: no unhandled rejection`, r.length, 0);
  };

  try {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.waitForSelector('.ribbon-tab[data-tab="insert"]', { timeout: 30_000 });

    // ---------------------------------------- toolbar bold, then a word at once
    for (const delay of [0, 100, 800]) {
      await setMode({ delay, fail: 0 });
      await setDoc("שלום ");
      await page.click('.tb-toggle-btn[data-command="הדגשה"]');
      await page.keyboard.type("עולם");
      await settled(/#הדגשה\[עולם\]/);
      const text = await readDoc();
      ok(`bold + type at ${delay}ms: the word is inside the command (${text})`, text.includes("#הדגשה[עולם]"));
      check(`bold + type at ${delay}ms: nothing lost (${text})`, text, "שלום #הדגשה[עולם]");
      await noCrash(`bold ${delay}ms`);
    }

    // ---------------------------------------- size box + End, with a word after
    // A fresh size each round: the box commits on `change`, and it follows the
    // caret on a quiet beat. A round that ended with the box still showing the
    // last size and holding focus would make `fill` of that same value change
    // nothing and send nothing, so the next round sets a number it cannot
    // already hold.
    for (const [delay, size] of [[0, 14], [100, 15], [800, 16]]) {
      await setMode({ delay, fail: 0 });
      await setDoc("שלום עולם");
      await page.keyboard.press("Control+Home");
      await page.fill("#font-size-box", String(size));
      await page.press("#font-size-box", "Enter");
      await page.keyboard.press("End");
      await settled(new RegExp(`#גודל_גופן\\(${size}pt\\)\\[\\]שלום עולם`));
      await page.keyboard.type("X");
      await settled(/X$/);
      const text = await readDoc();
      check(
        `size + End at ${delay}ms: End followed the edit, the key followed End (${text})`,
        text,
        `#גודל_גופן(${size}pt)[]שלום עולםX`,
      );
      await noCrash(`size ${delay}ms`);
    }

    // ---------------------------------------- bold then undo at once is one step
    for (const delay of [0, 100, 800]) {
      await setMode({ delay, fail: 0 });
      await setDoc("שלום");
      await page.click('.tb-toggle-btn[data-command="הדגשה"]');
      await page.keyboard.press("Control+z");
      await page.waitForTimeout(delay + 300);
      const text = await readDoc();
      check(`bold + undo at ${delay}ms is one step (${text})`, text, "שלום");
      await noCrash(`undo ${delay}ms`);
    }

    // ---------------------------------------- font box, then a letter at once
    for (const delay of [0, 800]) {
      await setMode({ delay, fail: 0 });
      await setDoc("שלום");
      await page.selectOption("#font-face-box", "David Libre");
      await page.keyboard.type("א");
      await settled(/#גופן_שונה\\("David Libre"\\)\\[א\\]/);
      const text = await readDoc();
      ok(`font + type at ${delay}ms: the letter is inside the command (${text})`, text.includes('#גופן_שונה("David Libre")[א]'));
      await noCrash(`font ${delay}ms`);
    }

    // ---------------------------------------- highlighter, then a letter at once
    for (const delay of [0, 800]) {
      await setMode({ delay, fail: 0 });
      await setDoc("שלום");
      await page.click('.tb-toggle-btn[data-command="סימון"]');
      await page.keyboard.type("א");
      await settled(/#סימון\\[א\\]/);
      const text = await readDoc();
      ok(`highlight + type at ${delay}ms: the letter is inside the command (${text})`, text.includes("#סימון[א]"));
      await noCrash(`highlight ${delay}ms`);
    }

    // ---------------------------------------- list Enter, then the next item's word
    for (const delay of [0, 100, 800]) {
      await setMode({ delay, fail: 0 });
      const listDoc = "#רשימה(פריט[ראשון])";
      await setDoc(listDoc);
      await placeCaret(listDoc.indexOf("ראשון") + "ראשון".length);
      await page.keyboard.press("Enter");
      await page.keyboard.type("שני");
      await settled(/פריט\[שני\]/);
      const text = await readDoc();
      ok(`list Enter at ${delay}ms: the word typed at once is in the new item (${text})`, /פריט\[שני\]/.test(text));
      ok(`list Enter at ${delay}ms: the typed word was not lost (${text})`, text.includes("שני"));
      await noCrash(`list Enter ${delay}ms`);
    }

    // ---------------------------------------- list Tab, then a letter at once
    for (const delay of [0, 800]) {
      await setMode({ delay, fail: 0 });
      const listDoc = "#רשימה(פריט[ראשון], פריט[שני])";
      await setDoc(listDoc);
      await placeCaret(listDoc.indexOf("שני") + "שני".length);
      await page.keyboard.press("Tab");
      await page.keyboard.type("X");
      await page.waitForTimeout(delay * 3 + 500);
      const text = await readDoc();
      ok(`list Tab at ${delay}ms: the letter typed at once is kept (${text})`, text.includes("X"));
      await noCrash(`list Tab ${delay}ms`);
    }

    // ---------------------------------------- table Tab, then a letter at once
    for (const delay of [0, 800]) {
      await setMode({ delay, fail: 0 });
      const tableDoc = "#טבלה(עמודות: 2, תא[א], תא[])";
      await setDoc(tableDoc);
      await placeCaret(tableDoc.indexOf("א"));
      await page.keyboard.press("Tab");
      await page.keyboard.type("X");
      await page.waitForTimeout(delay * 3 + 500);
      const text = await readDoc();
      ok(`table Tab at ${delay}ms: the letter lands in the next cell (${text})`, /תא\[X\]/.test(text));
      await noCrash(`table Tab ${delay}ms`);
    }

    // ---------------------------------------- a heading from the style box, then a letter
    for (const delay of [0, 800]) {
      await setMode({ delay, fail: 0 });
      await setDoc("שלום");
      await page.waitForTimeout(150);
      await page.selectOption("#heading-level", "1");
      await page.keyboard.type("X");
      await page.waitForTimeout(delay * 3 + 500);
      const text = await readDoc();
      ok(`heading at ${delay}ms: the line became a heading (${text})`, /#כותרת1?\[/.test(text));
      ok(`heading at ${delay}ms: the letter typed at once is kept (${text})`, text.includes("X"));
      await noCrash(`heading ${delay}ms`);
    }

    // ---------------------------------------- body text unwrap, then a letter at once
    // The answer here is applied by the ribbon after `unwrapHeading` resolves,
    // not inside the engine call, so a gate released with the promise let the
    // queued letter land in the old document and be overwritten by the answer.
    for (const delay of [0, 800]) {
      await setMode({ delay, fail: 0 });
      const headingDoc = "#כותרת1[שלום]";
      await setDoc(headingDoc);
      await placeCaret(headingDoc.indexOf("]"));
      // Wait for the heading reading to arrive, so the style box shows the
      // heading before its value is changed to body text.
      await page.waitForFunction(() => document.querySelector("#heading-level")?.value === "1", null, {
        timeout: 8000,
      });
      await page.selectOption("#heading-level", "0");
      await page.keyboard.type("X");
      await page.waitForTimeout(delay * 3 + 500);
      const text = await readDoc();
      ok(`body text at ${delay}ms: the heading was unwrapped (${text})`, !text.includes("#כותרת"));
      ok(`body text at ${delay}ms: the letter typed at once is kept (${text})`, text.includes("X"));
      await noCrash(`body text ${delay}ms`);
    }

    // ---------------------------------------- footnote button, then its first word at once
    for (const delay of [0, 800]) {
      await setMode({ delay, fail: 0 });
      await setDoc("שלום ");
      await page.click('.tb-btn[data-command="הערה"]');
      await page.keyboard.type("גוף");
      await settled(/הערה\[.*גוף/);
      const text = await readDoc();
      ok(`footnote at ${delay}ms: the first word is in the note (${text})`, text.includes("גוף") && /הערה\[/.test(text));
      await noCrash(`footnote ${delay}ms`);
    }

    // ---------------------------------------- paste while an edit is still out
    {
      await setMode({ delay: 800, fail: 0 });
      await setDoc("שלום ");
      await page.click('.tb-toggle-btn[data-command="הדגשה"]');
      await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        const data = new DataTransfer();
        data.setData("text/plain", "עולם");
        el?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      }, source);
      await settled(/#הדגשה\[עולם\]/);
      const text = await readDoc();
      ok(`paste during a pending bold lands inside it (${text})`, text.includes("#הדגשה[עולם]"));
      await noCrash("paste");
    }

    // ---------------------------------------- a source packet pasted while a
    // heading edit is still out. The held paste used to be replayed as typing,
    // so it reached the document as its plain text and the engine was never
    // asked for the Girsa packet beside it.
    {
      mode = { delay: 1500, fail: 0 };
      packet = "#ציטוט[מקור] ";
      await setDoc("שלום");
      await page.waitForTimeout(150);
      await page.selectOption("#heading-level", "1");
      // Registered after the gate's own capture listener, so the writer's paste
      // is stopped before it reaches this one and only the replay is counted:
      // a held paste replayed as typing raises none, one replayed as a paste
      // raises one.
      await page.evaluate(() => {
        window.__pastes = 0;
        window.addEventListener("paste", () => window.__pastes += 1, true);
      });
      const pastesBefore = 0;
      await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        const data = new DataTransfer();
        data.setData("text/plain", "מילים");
        el?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      }, source);
      await page.waitForTimeout(2500);
      const text = await readDoc();
      const pastes = await page.evaluate((before) => window.__pastes - before, pastesBefore);
      ok(`a held paste is replayed as a paste event, not as typing (${pastes})`, pastes >= 1);
      // The offline bundle has no Girsa half (`sourcesOf` is null), so there is
      // no packet on its clipboard to read and the pasted words stay words.
      // The wire build asks the engine for the packet and shows the quote.
      ok(
        engineInBundle()
          ? `a held paste in the offline bundle still lands in the pending heading (${text})`
          : `a source packet pasted during a pending heading still becomes the quote (${text})`,
        engineInBundle() ? text.includes("מילים") : text.includes("#ציטוט[מקור]"),
      );
      await noCrash("paste packet");
      packet = null;
      mode = { delay: 0, fail: 0 };
    }

    // ---------------------------------------- a failed heading keeps the key
    {
      await setMode({ delay: 0, fail: 500 });
      await setDoc("בדיקה");
      await page.waitForTimeout(150);
      await page.selectOption("#heading-level", "1");
      await page.keyboard.type("X");
      await page.waitForTimeout(600);
      const text = await readDoc();
      ok(`failed heading leaves the line alone and keeps the key (${text})`, text === "בדיקהX");
      await noCrash("fail heading");
      await setMode({ delay: 0, fail: 0 });
    }

    // ---------------------------------------- a failed edit leaves the page calm
    for (const status of [500, 404]) {
      await setMode({ delay: 0, fail: status });
      await setDoc("שלום ");
      // A fresh value each round: the size box commits on `change`, and the
      // second round's "14" would be the value it already holds and send nothing.
      await page.fill("#font-size-box", status === 500 ? "14" : "16");
      await page.press("#font-size-box", "Enter");
      await page.keyboard.type("עולם");
      await settled("שלום עולם");
      const text = await readDoc();
      check(`${status}: the document is not changed by a failed edit (${text})`, text, "שלום עולם");
      await noCrash(`fail ${status}`);
      await setMode({ delay: 0, fail: 0 });
    }

    check("no uncaught page errors", errors.length, 0);
  } finally {
    await close();
  }
}
