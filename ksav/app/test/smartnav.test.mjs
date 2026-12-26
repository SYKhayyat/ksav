// Smart navigation (#66): the editor's box, its preview and the writer's choice.
//
// Three things the issue asks for beyond the parser, and one of them is the
// owner's ruling: *the writer chooses each time how much to insert, with a
// preview*. So the assertions here are about what a writer sees and presses:
//
//   - with no Girsa (a browser tab) the box says so plainly and inserts nothing;
//   - typing a reference fetches the shelf's text and previews it;
//   - the three amounts (quote and citation, words only, citation only) insert
//     exactly what they say, each time the writer picks one;
//   - `2a` alone asks which masechet, an unreadable reference names itself, and
//     a Girsa that is not running is reported in words rather than as nothing.

import { check, ok, notOk } from "./harness.mjs";
import { setLang, t, tf } from "../.tmp-test/i18n.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";
import { fakeView } from "./harness.mjs";
import { stubEdits, settledEdits } from "./fakeedits.mjs";
import { wireInsert } from "../.tmp-test/insertion.mjs";
import { applyPick } from "../.tmp-test/notes.mjs";
import { troubleSaid } from "../.tmp-test/diagnostics.mjs";
import {
  openSmartNav,
  chosenMarkup,
  previewOf,
  AMOUNTS,
  PREVIEW_CHARS,
  DEBOUNCE_MS,
} from "../.tmp-test/smartnav.mjs";

// ---------------------------------------------------------------- a small DOM

const CONTROL = new Set(["INPUT", "BUTTON", "SELECT", "TEXTAREA"]);

function matchOne(node, sel) {
  const forbid = [];
  let base = sel.replace(/:not\(([^)]*)\)/g, (_, inner) => {
    forbid.push(inner.trim());
    return "";
  });
  const attrs = [...base.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].map((m) => ({
    name: m[1],
    val: m[2],
  }));
  base = base.replace(/\[[^\]]*\]/g, "");
  const classes = [...base.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  const tag = (base.match(/^([a-zA-Z]+)/) ?? [])[1];
  if (tag && node.tagName !== tag.toUpperCase()) return false;
  if (!classes.every((c) => node.classes.has(c))) return false;
  const present = (name) =>
    name === "disabled" ? node.disabled || node.attrs.has("disabled") : node.attrs.has(name);
  const value = (name) =>
    name === "disabled"
      ? node.disabled
        ? ""
        : null
      : node.attrs.has(name)
        ? node.attrs.get(name)
        : null;
  if (!attrs.every((a) => present(a.name) && (a.val === undefined || value(a.name) === a.val))) return false;
  for (const f of forbid) {
    const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(f);
    if (!m) continue;
    if (present(m[1]) && (m[2] === undefined || value(m[1]) === m[2])) return false;
  }
  return true;
}

function matches(node, sel) {
  return sel.split(",").some((part) => matchOne(node, part.trim()));
}

/** A node, then each of its ancestors. */
function* upward(node) {
  for (let n = node; n; n = n.parent) yield n;
}

class FakeEl {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parent = null;
    this.attrs = new Map();
    this.handlers = new Map();
    this.classes = new Set();
    this.style = {};
    this.dataset = {};
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.focused = 0;
    this.offsetParent = {};
  }
  get className() {
    return [...this.classes].join(" ");
  }
  set className(v) {
    this.classes = new Set(String(v).split(/\s+/).filter(Boolean));
  }
  get classList() {
    const s = this.classes;
    return {
      add: (...c) => c.forEach((x) => s.add(x)),
      remove: (...c) => c.forEach((x) => s.delete(x)),
      contains: (c) => s.has(c),
      toggle: (c, on) => {
        const next = on ?? !s.has(c);
        if (next) s.add(c);
        else s.delete(c);
        return next;
      },
    };
  }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
    if (k === "id") this.id = String(v);
    if (k === "class") this.className = v;
    if (k === "value") this.value = String(v);
    if (k === "disabled") this.disabled = true;
  }
  getAttribute(k) {
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }
  hasAttribute(k) {
    return k === "disabled" ? this.disabled || this.attrs.has(k) : this.attrs.has(k);
  }
  removeAttribute(k) {
    this.attrs.delete(k);
    if (k === "disabled") this.disabled = false;
  }
  addEventListener(type, fn) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  append(...nodes) {
    for (const n of nodes) {
      const node = typeof n === "string" ? n : n;
      if (node && typeof node === "object") node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    const i = this.parent?.children.indexOf(this) ?? -1;
    if (i >= 0) this.parent.children.splice(i, 1);
    this.parent = null;
  }
  focus() {
    this.focused++;
    if (globalThis.document) globalThis.document.activeElement = this;
  }
  contains(other) {
    for (let n = other; n; n = n.parent) if (n === this) return true;
    return false;
  }
  get firstElementChild() {
    return this.children.find((c) => c instanceof FakeEl) ?? null;
  }
  get previousElementSibling() {
    const sibs = (this.parent?.children ?? []).filter((n) => n instanceof FakeEl);
    return sibs[sibs.indexOf(this) - 1] ?? null;
  }
  get textContent() {
    return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
  }
  set textContent(v) {
    this.children = [String(v)];
  }
  *walk() {
    yield this;
    for (const c of this.children) if (c instanceof FakeEl) yield* c.walk();
  }
  querySelectorAll(sel) {
    return [...this.walk()].filter((n) => n !== this && matches(n, sel));
  }
  matches(sel) {
    return matches(this, sel);
  }
  closest(sel) {
    for (const n of upward(this)) if (n instanceof FakeEl && matches(n, sel)) return n;
    return null;
  }
  click() {
    const e = { target: this, stopPropagation() {}, preventDefault() {} };
    for (const fn of this.handlers.get("click") ?? []) fn(e);
  }
}

function installDom() {
  const body = new FakeEl("body");
  const modal = new FakeEl("div");
  modal.setAttribute("id", "form-modal");
  const modalBody = new FakeEl("div");
  modalBody.setAttribute("id", "form-modal-body");
  modal.append(modalBody);
  const status = new FakeEl("div");
  status.setAttribute("id", "status");
  body.append(modal, status);
  globalThis.document = {
    body,
    activeElement: null,
    createElement: (tag) => new FakeEl(tag),
    getElementById: (id) => [...body.walk()].find((n) => n.id === id) ?? null,
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {},
  };
  // The debounce in `smartnav.ts` uses the global timer; `scheduleCompile`
  // uses `window.setTimeout`, and a compile is not what this file tests.
  globalThis.window = {
    setTimeout: () => 0,
    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {},
  };
  return { body, modal, modalBody, status };
}

/** A backend with no Girsa — a browser tab. */
const noGirsa = {
  kind: "wasm",
  hasSources: false,
  background: true,
  hasMachine: false,
  isDesktop: false,
  async scan(text) {
    return { nodes: [], roots: [], comments: [], recoveryComments: [], delims: [], raw: [], strings: [], contentGroups: [], byStart: new Map(), text };
  },
  async compile() {
    return null;
  },
};

/** A backend whose Girsa answers (or throws) as this test says. */
function withQuote(answerOrError) {
  const asked = [];
  return {
    asked,
    backend: {
      kind: "server",
      hasSources: true,
      background: false,
      hasMachine: true,
      isDesktop: false,
      async quote(query) {
        asked.push(query);
        if (answerOrError instanceof Error) throw answerOrError;
        return answerOrError;
      },
      async scan(text) {
        return { nodes: [], roots: [], comments: [], recoveryComments: [], delims: [], raw: [], strings: [], contentGroups: [], byStart: new Map(), text };
      },
      async compile() {
        return null;
      },
    },
  };
}

const ANSWER = {
  form: "one",
  places: [
    {
      ref: "girsa:bavli/berakhot/2a",
      display: "Berakhot 2a",
      text: "תנא קמא אמר",
    },
  ],
  unread: [],
  ask: null,
  forms: {
    both: '#ציטוט[תנא קמא אמר]#מראה_מקום(מקור: "girsa:bavli/berakhot/2a")[Berakhot 2a]\n',
    words: "#ציטוט[תנא קמא אמר]\n",
    citation: '#מראה_מקום(מקור: "girsa:bavli/berakhot/2a")[Berakhot 2a]\n',
  },
};

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function typeQuery(dom, text) {
  const input = dom.modalBody.querySelectorAll("input").find((i) => i.attrs.get("type") === "text");
  ok("the box has a text input", !!input);
  input.value = text;
  for (const fn of input.handlers.get("input") ?? []) fn({ target: input });
  return input;
}

function insertButton(dom) {
  const btn = dom.modalBody.querySelectorAll("button").find((b) => b.classes.has("note-use"));
  ok("the dialog has its insert button", !!btn);
  return btn;
}

function chooseAmount(dom, amount) {
  const radios = dom.modalBody
    .querySelectorAll("input")
    .filter((i) => i.attrs.get("type") === "radio");
  check("the box offers one choice per amount", radios.length, AMOUNTS.length);
  for (const r of radios) r.checked = r.value === amount;
  const picked = radios.find((r) => r.value === amount);
  for (const fn of picked.handlers.get("change") ?? []) fn({ target: picked });
}

const preview = (dom) => dom.modalBody.querySelectorAll("div").find((d) => d.classes.has("smartnav-preview"));

/** Open the box, type, wait for the debounce and the (fake) loopback. */
async function openAndType(dom, query) {
  openSmartNav();
  typeQuery(dom, query);
  await pause(DEBOUNCE_MS + 60);
  await Promise.resolve();
}

export async function run() {
  setLang("en");
  wireInsert({
    noteSnippet() {},
    // A bare citation is a note marker (that is what `#מראה_מקום` is), so
    // `insertSnippet` hands it to the note layout — the app's own `applyPick`.
    applyNotePick(pick, sel) {
      const from = runtime.view.state.selection.main.from;
      const doc = runtime.view.state.doc.toString();
      const { text, caret } = applyPick(doc, from, pick, false, sel, "he");
      runtime.view.dispatch({
        changes: { from: 0, to: doc.length, insert: text },
        selection: { anchor: caret },
      });
    },
    returnFromNote: () => false,
  });
  const dom = installDom();
  try {
    // ------------------------------------------------------ the pure decisions
    check("a short quote is previewed whole", previewOf("שלום"), "שלום");
    ok(
      "a long quote is cut for the preview and marked",
      previewOf("א".repeat(PREVIEW_CHARS + 5)).endsWith("…"),
    );
    check("no answer is no markup, whatever the amount", chosenMarkup(null, "both"), "");
    check("the chosen amount is the markup for that amount", chosenMarkup(ANSWER, "words"), ANSWER.forms.words);

    // ------------------------------------------- no Girsa: the box says so
    runtime.setBackend(noGirsa);
    runtime.setView(fakeView("שלום", 0));
    openSmartNav();
    check(
      "a browser build says plainly that Girsa is not here",
      preview(dom).textContent,
      t("girsaNeedsApp"),
    );
    {
      const input = dom.modalBody.querySelectorAll("input").find((i) => i.attrs.get("type") === "text");
      ok("…and the box cannot be typed into", input.disabled === true);
    }
    insertButton(dom).click();
    check("…and pressing Insert leaves the document alone", runtime.view.state.doc.toString(), "שלום");
    check("…and says there was nothing to insert", dom.status.textContent, t("smartNavNothing"));

    // ----------------------------------- Girsa answers: preview, then choose
    for (const amount of AMOUNTS) {
      const fake = withQuote(ANSWER);
      runtime.setBackend(fake.backend);
      runtime.setView(fakeView("", 0));
      dom.status.textContent = "";

      await openAndType(dom, "berachos 2a");
      check(`the box asked for what was typed (${amount})`, fake.asked[0], "berachos 2a");
      const shown = preview(dom).textContent;
      ok(`the preview shows the citation (${amount})`, shown.includes("Berakhot 2a"), shown);
      ok(`the preview shows the words (${amount})`, shown.includes("תנא קמא אמר"), shown);

      chooseAmount(dom, amount);
      // The insertion path asks the engine's `insertedit plan` (#444) — a
      // plain edit here, so what lands is the markup the box chose.
      const edits = stubEdits({
        insertEdit: (_text, op, args) =>
          op === "plan"
            ? { result: { kind: "edit", text: args.snippet, cursor: args.snippet.length } }
            : {},
      });
      try {
        insertButton(dom).click();
        await settledEdits();
        // Trimmed because the answer's markup carries the engine's trailing newline.
        check(
          `pressing Insert puts in the amount chosen (${amount})`,
          runtime.view.state.doc.toString().trim(),
          ANSWER.forms[amount].trim(),
        );
        check(`…and says where it came from (${amount})`, dom.status.textContent, t("smartNavInserted"));
      } finally {
        edits.restore();
      }
    }

    // ------------------------------------------- a daf with no masechet asks
    {
      const ask = {
        form: "one",
        places: [],
        unread: [],
        ask: { kind: "whichSefer", daf: "2a" },
        forms: { both: "", words: "", citation: "" },
      };
      runtime.setBackend(withQuote(ask).backend);
      runtime.setView(fakeView("", 0));
      await openAndType(dom, "2a");
      const said = preview(dom).textContent;
      ok("a daf alone asks which masechet", said.includes("Which masechet?"), said);
      ok("…and names the daf it is asking about", said.includes("2a"), said);
      insertButton(dom).click();
      check("…and inserts nothing until it is answered", runtime.view.state.doc.toString(), "");
      check("…and says why", dom.status.textContent, t("smartNavWhich"));
    }

    // ------------------------------------------ what is not on the shelf says so
    {
      const unread = {
        form: "one",
        places: [],
        unread: [{ text: "ילקוט שמעוני", why: "notOnShelf" }],
        ask: null,
        forms: { both: "", words: "", citation: "" },
      };
      runtime.setBackend(withQuote(unread).backend);
      runtime.setView(fakeView("", 0));
      await openAndType(dom, "ילקוט שמעוני");
      check(
        "a sefer the shelf files under no one work is named in words",
        preview(dom).textContent,
        tf("smartNavNotOnShelf", "ילקוט שמעוני"),
      );
    }

    // --------------------------------------- Girsa not running is not silence
    {
      // The code before the colon is what the app reads; the prose after it
      // is not API and is never matched.
      const down = new Error("post-not-running: girsa unavailable");
      runtime.setBackend(withQuote(down).backend);
      runtime.setView(fakeView("", 0));
      await openAndType(dom, "berachos 2a");
      const said = troubleSaid(down, "reach_girsa").said;
      ok("a Girsa that is closed is reported in a sentence", preview(dom).textContent.includes(said), preview(dom).textContent);
      notOk("…and the box is not left blank", preview(dom).textContent.trim().length === 0);
    }
  } finally {
    runtime.setBackend(noGirsa);
    setLang("he");
    delete globalThis.document;
    delete globalThis.window;
  }
}
