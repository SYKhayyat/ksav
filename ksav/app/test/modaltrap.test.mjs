// Mounted modals need the same keyboard boundary as class-toggled ones.
//
// The backstage and the first-run welcome are `presence: "mounted"`: they are
// constructed when shown and removed when dismissed. `openPanel` gave the
// class-toggled modals a Tab trap and an opener to return focus to, but
// `mountPanel` did neither. A writer could Tab straight out of the backstage to
// the browser chrome/body; the welcome took no focus at all.

import { ok, check } from "./harness.mjs";
import { mountPanel, closePanel, wirePanel, resetPanels } from "../.tmp-test/panels.mjs";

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

function matchesOne(el, raw) {
  let sel = raw.trim();
  const nots = [...sel.matchAll(/:not\(([^)]*)\)/g)].map((m) => m[1]);
  sel = sel.replace(/:not\([^)]*\)/g, "");
  const attrs = [...sel.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
  sel = sel.replace(/\[[^\]]*\]/g, "");
  const classes = [...sel.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  const tag = (sel.match(/^([a-zA-Z][\w-]*)/) ?? [])[1];
  if (tag && el.tagName !== tag.toUpperCase()) return false;
  if (classes.some((c) => !el.classes.has(c))) return false;
  for (const [, k, v] of attrs) {
    if (!el.attrs.has(k)) return false;
    if (v !== undefined && el.attrs.get(k) !== v) return false;
  }
  for (const n of nots) if (matchesOne(el, n)) return false;
  return true;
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
  get offsetParent() {
    return this.isConnected() ? {} : null;
  }
  matches(sel) {
    return sel.split(",").some((part) => matchesOne(this, part));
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
  get firstElementChild() {
    return this.children.find((c) => c instanceof FakeEl) ?? null;
  }
}

function withDom(fn) {
  const body = new FakeEl("body");
  const root = new FakeEl("div");
  root.setAttribute("id", "app");
  body.append(root);
  const listeners = new Map();
  const doc = {
    body,
    _active: body,
    get activeElement() {
      return this._active?.isConnected() ? this._active : body;
    },
    createElement: (tag) => new FakeEl(tag),
    getElementById: (id) => [...body.walk()].find((n) => n.id === id) ?? null,
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: (sel) => body.querySelector(sel),
    addEventListener(type, fn) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      listeners.set(type, list.filter((f) => f !== fn));
    },
  };
  doc.press = (key, { shiftKey = false } = {}) => {
    const e = {
      key,
      shiftKey,
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
    };
    for (const fn of listeners.get("keydown") ?? []) fn(e);
    return e;
  };
  globalThis.document = doc;
  try {
    return fn(root, body, doc);
  } finally {
    delete globalThis.document;
    resetPanels();
  }
}

/** A mounted overlay with two buttons and an id the registry knows. */
function dialog(id) {
  const overlay = new FakeEl("div");
  overlay.setAttribute("id", id);
  const first = new FakeEl("button");
  first.setAttribute("id", id + "-first");
  const last = new FakeEl("button");
  last.setAttribute("id", id + "-last");
  overlay.append(first, last);
  return { overlay, first, last };
}

export function run() {
  withDom((root, body, doc) => {
    const opener = new FakeEl("button");
    root.append(opener);
    opener.focus();
    const { overlay, first } = dialog("welcome");
    mountPanel("welcome", overlay, root);
    ok("a mounted modal takes focus into itself", document.activeElement === first, document.activeElement?.id);
    closePanel("welcome");
    ok("closing it returns focus to the opener", document.activeElement === opener);
  });

  withDom((root, body, doc) => {
    const opener = new FakeEl("button");
    opener.setAttribute("data-pane-act", "menu");
    root.append(opener);
    opener.focus();
    const menu = new FakeEl("div");
    menu.className = "spell-menu pane-menu";
    const first = new FakeEl("button");
    first.setAttribute("data-pane-act", "split-across");
    const second = new FakeEl("button");
    second.setAttribute("data-pane-act", "split-down");
    menu.append(first, second);
    mountPanel("pane-menu", menu, root, opener);
    ok(
      "a menu opened from a keyboard button takes focus into its first row",
      document.activeElement === first,
      `focus is on ${document.activeElement?.tagName?.toLowerCase()} ${document.activeElement?.getAttribute?.("data-pane-act") ?? ""}`,
    );
    closePanel("pane-menu");
  });

  withDom((root, body, doc) => {
    const opener = new FakeEl("button");
    root.append(opener);
    opener.focus();
    const { overlay, first, last } = dialog("backstage");
    wirePanel("backstage", { open: () => last.focus() });
    mountPanel("backstage", overlay, root);
    ok("the open hook may choose its own first control", document.activeElement === last, document.activeElement?.id);
    const e1 = doc.press("Tab");
    ok("Tab from the last control is trapped", e1.prevented);
    ok("…and wraps to the first", document.activeElement === first, document.activeElement?.id);
    const e2 = doc.press("Tab", { shiftKey: true });
    ok("Shift+Tab from the first is trapped", e2.prevented);
    ok("…and wraps to the last", document.activeElement === last, document.activeElement?.id);
    closePanel("backstage");
    ok("closing the backstage restores the opener", document.activeElement === opener);
  });
}
