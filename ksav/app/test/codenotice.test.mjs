// A document that carries TeX escape blocks says so on open (#292).
//
// The Typst decision says a document that runs code says so; a `#לטך` or
// `#קונטקסט` block is code the writer will run when they print, not only when
// they look at it. The notice is the status line's held sentence, so a compile
// report cannot quietly replace it before the writer reads it.

import { check, ok, installChrome } from "./harness.mjs";
import { warnForeignCode } from "../.tmp-test/codeNotice.mjs";
import { statusIsHeld } from "../.tmp-test/runtime.mjs";

export async function run() {
  const chrome = installChrome();
  try {
    warnForeignCode("שלום עולם\n");
    ok("a plain document says nothing", !statusIsHeld());

    warnForeignCode("#לטך[\\directlua{io.open('x','w')}]\n");
    const status = globalThis.document.getElementById("status");
    ok("a LaTeX escape block is named on open", status.textContent.includes("LaTeX"), status.textContent);
    ok("…and the sentence says its code runs when printed", status.textContent.includes("הדפסה"), status.textContent);
    check("…and it is held against a compile report", statusIsHeld(), true);
    check("…in the warning class", status.className, "warn");

    warnForeignCode("#קונטקסט(סביבה: \"x\")");
    ok("a ConTeXt escape block is named too", status.textContent.includes("ConTeXt"), status.textContent);

    // The English spellings the prelude binds are the same escape block, and
    // used to pass without a word because the scan matched Hebrew names only.
    warnForeignCode("#latex[\\directlua{io.open('x','w')}]\n");
    ok("an English #latex escape block is named on open", status.textContent.includes("LaTeX"), status.textContent);
    check("…and it is held against a compile report", statusIsHeld(), true);

    warnForeignCode("#ConTeXt(environment: \"x\")");
    ok("an English #ConTeXt escape block is named too", status.textContent.includes("ConTeXt"), status.textContent);
  } finally {
    chrome.restore();
  }
}
