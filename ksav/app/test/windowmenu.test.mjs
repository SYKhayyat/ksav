// The File-menu helper's retry says what it saw (#459).
//
// `fileMenu` retries a press that did not land, so a busy machine cannot turn a
// green fence red. A retry used to be silent, which kept the fence green and
// left the cause a rumour: the first press that fails now logs the status line
// and the menubar's `data-folded`, and a click that needed a second press is
// counted once.

import { check, ok } from "./harness.mjs";
import { fileMenu, retries } from "./rules/window.mjs";

/** A page whose File click lands only after `failures` misses. */
function fakePage({ failures = 0, status = "Imported", folded = "" } = {}) {
  let clicks = 0;
  let waits = 0;
  const item = {
    waitFor: async () => {
      waits++;
      if (clicks === 0 || waits <= failures) throw new Error("not visible");
    },
    click: async () => {},
  };
  return {
    keyboard: { press: async () => {} },
    locator: (selector) =>
      selector.startsWith('#shell-menubar[data-folded="folded"]')
        ? { count: async () => (folded === "folded" ? 1 : 0), first: () => ({}) }
        : { first: () => item },
    click: async (selector) => {
      if (selector.includes(".menu-btn")) clicks++;
    },
    evaluate: async (fn) => fn(),
  };
}

function fakeDocument({ status, folded }) {
  globalThis.document = {
    getElementById: (id) => {
      if (id === "status") return { textContent: status };
      if (id === "shell-menubar") return { dataset: { folded } };
      return null;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

function quiet(fn) {
  const logs = [];
  const old = console.log;
  console.log = (...args) => logs.push(args.join(" "));
  try {
    return fn().then(
      (value) => {
        console.log = old;
        return { value, logs };
      },
      (error) => {
        console.log = old;
        return { error, logs };
      },
    );
  } catch (e) {
    console.log = old;
    throw e;
  }
}

export async function run() {
  fakeDocument({ status: "Imported שער", folded: "folded" });

  {
    const before = retries();
    const page = fakePage({ failures: 1 });
    const { logs } = await quiet(() => fileMenu(page, "importOrg"));
    check("a click that needed a second press is counted once", retries() - before, 1);
    ok(
      "the first failed press logs the status line (#459)",
      logs.some((l) => l.includes("Imported שער")),
      logs.join(" | "),
    );
    ok(
      "the first failed press logs the menubar's data-folded (#459)",
      logs.some((l) => l.includes('menubar: "folded"')),
      logs.join(" | "),
    );
  }

  {
    const before = retries();
    const page = fakePage({ failures: 0 });
    const { logs } = await quiet(() => fileMenu(page, "importOrg"));
    check("a click that lands first time is not counted", retries() - before, 0);
    ok("a click that lands first time logs nothing", logs.length === 0, logs.join(" | "));
  }

  {
    const before = retries();
    const page = fakePage({ failures: 2 });
    const { logs } = await quiet(() => fileMenu(page, "importOrg"));
    check("two failed presses and a third that lands still count one retried click", retries() - before, 1);
    check("only the first failed press logs", logs.filter((l) => l.includes("↻ fileMenu")).length, 1);
  }

  {
    const page = fakePage({ failures: 3 });
    const { error } = await quiet(() => fileMenu(page, "importOrg"));
    ok("three failed presses throw", !!error);
    ok(
      "the throw names the first press's status and folded state",
      String(error?.message).includes("Imported שער") && String(error?.message).includes("folded"),
      String(error?.message),
    );
  }
}
