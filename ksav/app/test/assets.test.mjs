// What the image menu writes into the document.
//
// `insertImage` builds `#תמונה("…", רוחב: 60%)` from the attached file's name.
// The name was interpolated raw, so a file called `my "photo".png` — a legal
// file name on Linux and macOS — produced a call whose string literal closed at
// the first quote, and the document the writer had just attached an image to
// stopped compiling. The name is a Typst string literal and goes through the
// shared escaper, the way every other panel's argument does.

import { check, ok, notOk } from "./harness.mjs";
import { imageCall } from "../.tmp-test/assets.mjs";

export async function run() {
  check("an ordinary name is written as it is", imageCall("logo.png"), '#תמונה("logo.png", רוחב: 60%)');
  check(
    "a Hebrew name is written as it is",
    imageCall("תמונה ראשית.png"),
    '#תמונה("תמונה ראשית.png", רוחב: 60%)',
  );
  {
    const out = imageCall('my "photo".png');
    ok("a quote in the name is escaped", out.includes('my \\"photo\\".png'), out);
    // The literal must be one string: strip the known head and tail and check
    // that no unescaped quote is left inside the argument.
    const inner = out.slice(out.indexOf('("') + 2, out.indexOf('", רוחב'));
    ok("no unescaped quote closes the literal early", !/(^|[^\\])(\\\\)*"/.test(inner), inner);
  }
  {
    const out = imageCall("a\\b.png");
    ok("a backslash is doubled, not left to escape the next letter", out.includes('a\\\\b.png'), out);
  }

  {
    // #504 — an attach refused for lack of storage said "your text is not being
    // saved", which is about a save, not an attachment. Nothing happened to the
    // document's text, so the message must say the attachment did not happen.
    const { attachAsset } = await import("../.tmp-test/assets.mjs");
    const runtime = await import("../.tmp-test/runtime.mjs");
    const { DICTS, setLang } = await import("../.tmp-test/i18n.mjs");
    const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const doc = Object.getOwnPropertyDescriptor(globalThis, "document");
    const status = { textContent: "", className: "", title: "", removeAttribute() {} };
    Object.defineProperty(globalThis, "navigator", {
      value: { storage: { estimate: async () => ({ usage: 995, quota: 1000 }) } },
      configurable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: { getElementById: (id) => (id === "status" ? status : null) },
      configurable: true,
    });
    setLang("en");
    try {
      runtime.setCurrentDoc({ id: "asset-refusal", title: "t", body: "", updated: 1, assets: [] });
      const out = await attachAsset({ name: "pic.png", size: 100 }, "image");
      check("a refused attach returns null", out, null);
      check(
        "...and says the attachment did not happen",
        status.textContent,
        DICTS.en.assetNoRoom.replace("{0}", "pic.png"),
      );
      notOk(
        "...and never says the document's text is not being saved",
        status.textContent.includes(DICTS.en.storageFull),
      );
    } finally {
      if (nav) Object.defineProperty(globalThis, "navigator", nav);
      if (doc) Object.defineProperty(globalThis, "document", doc);
      setLang("he");
    }
  }
}
