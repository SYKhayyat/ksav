// A keyboard writer choosing where a note prints must not lose focus when the
// chooser redraws itself.
//
// The chooser is redrawn whole on every answer (`renderNotesChooser` replaces
// the body), and the pressed destination button is a child of that body. In a
// browser, removing the focused node sends focus to `<body>` — the writer's next
// keystroke and Tab then start outside the dialog they are still in. This file
// models that DOM rule directly: an element that is no longer connected cannot
// be the active element.

import { ok, check } from "./harness.mjs";
import { fakeView } from "./harness.mjs";
import { renderNotesChooser } from "../.tmp-test/noteschooser.mjs";
import * as runtime from "../.tmp-test/runtime.mjs";

/** A node, then each of its ancestors. */
function* upward(node) {
  for (let n = node; n; n = n.parent) yield n;
}

class FakeText {
  constructor(text) {
    this.text = String(text);
    this.parent = null;
  }
}

class FakeEl {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parent = null;
    this.attrs = new Map();
    this.handlers = new Map();
    this.classes = new Set();
    this.id = "";
    this.style = {};
    this.listeners = [];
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
  }
  getAttribute(k) {
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }
  hasAttribute(k) {
    return this.attrs.has(k);
  }
  append(...nodes) {
    for (const n of nodes) {
      const node = typeof n === "string" ? new FakeText(n) : n;
      node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parent = null;
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    const i = this.parent?.children.indexOf(this) ?? -1;
    if (i >= 0) this.parent.children.splice(i, 1);
    this.parent = null;
  }
  addEventListener(type, fn) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  focus() {
    if (this.isConnected()) globalThis.document._active = this;
  }
  isConnected() {
    for (const n of upward(this)) if (n === globalThis.document.body) return true;
    return false;
  }
  contains(other) {
    for (let n = other; n; n = n.parent) if (n === this) return true;
    return false;
  }
  click() {
    for (const n of upward(this)) {
      for (const fn of n.handlers.get("click") ?? []) fn({ target: this, preventDefault() {}, stopPropagation() {} });
    }
  }
  matches(sel) {
    const attrs = [...sel.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
    const base = sel.replace(/\[[^\]]*\]/g, "");
    const want = [...base.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
    if (want.some((c) => !this.classes.has(c))) return false;
    if (base.trim() && !base.trim().startsWith(".") && !base.trim().startsWith("#")) {
      if (this.tagName !== base.trim().split(".")[0].toUpperCase()) return false;
    }
    for (const [, k, v] of attrs) {
      if (!this.attrs.has(k)) return false;
      if (v !== undefined && this.attrs.get(k) !== v) return false;
    }
    return true;
  }
  *walk() {
    yield this;
    for (const c of this.children) if (c instanceof FakeEl) yield* c.walk();
  }
  querySelectorAll(sel) {
    return [...this.walk()].filter((n) => n !== this && n.matches(sel));
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  scrollIntoView() {}
}

function withDom(fn) {
  const body = new FakeEl("body");
  const box = new FakeEl("div");
  box.setAttribute("id", "notes-chooser-body");
  body.append(box);
  const doc = {
    body,
    _active: body,
    get activeElement() {
      return this._active?.isConnected() ? this._active : body;
    },
    createElement: (tag) => new FakeEl(tag),
    createElementNS: (_ns, tag) => new FakeEl(tag),
    getElementById: (id) => [...body.walk()].find((n) => n.id === id) ?? null,
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
  globalThis.document = doc;
  try {
    return fn(box, body);
  } finally {
    delete globalThis.document;
  }
}

export function run() {
  runtime.setView(fakeView("טקסט"));
  withDom((box, body) => {
    renderNotesChooser();
    const end = box.querySelector('[data-dest="end"]');
    ok("the end destination is drawn", !!end);
    end.focus();
    ok("focus starts on the destination button", document.activeElement === end);
    end.click();
    const after = document.activeElement;
    ok(
      "answering the chooser keeps focus on the answer",
      after && after !== body && box.contains(after) && after.getAttribute("data-dest") === "end",
      `focus is on ${after?.tagName?.toLowerCase() ?? "nothing"}${after?.getAttribute?.("data-dest") ? " " + after.getAttribute("data-dest") : ""}`,
    );
    ok("the pressed answer is marked pressed", after?.getAttribute?.("aria-pressed") === "true");
  });
  withDom((box) => {
    renderNotesChooser();
    const preset = box.querySelector('[data-note-preset="shaarhatziyun"]');
    ok("the shaar hatziyun preset is drawn", !!preset);
    preset.focus();
    preset.click();
    const after = document.activeElement;
    ok(
      "answering with a preset keeps focus on that preset",
      after && after.getAttribute("data-note-preset") === "shaarhatziyun",
      `focus is on ${after?.tagName?.toLowerCase() ?? "nothing"}${after?.getAttribute?.("data-note-preset") ? " " + after.getAttribute("data-note-preset") : ""}`,
    );
  });
}
