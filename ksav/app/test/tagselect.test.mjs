// #86 — the two paths that both know where a tag ends.
//
// #86's resolving test, written down in the issue before the feature existed:
//
// > the range from the opener's frame equals the range from the delimiter scan for
// > every tag in a document, and the two paths cannot disagree — which is the shape
// > of bug `deferred.ts:1520` records, where a rewriter silently reshaped a writer's
// > own source
//
// The pairing itself is still asserted here: `scan()` pairs delimiters into
// `Frame { open, close }`, `delimiters()` reports every bracket with an opener
// flag, and the two must land on the same closer for every bracket in every
// fixture. The tag *geometry* — which opener, which caret, the innermost tag —
// is the engine's `tags` service now (#442), asserted in `docmodel.rs`; what is
// left in `tagselect.ts` is the selection the rows turn into.

import { check, ok } from "./harness.mjs";
import { readFileSync } from "node:fs";
import { scan, delimiters } from "../.tmp-test/spans.mjs";
import { rangeFor, typingRestoresBrackets } from "../.tmp-test/tagselect.mjs";

/** A tag as the engine's `tags` service answers it, for the selection rules. */
function tagOf(doc, open) {
  const close = doc.length - 1;
  const name = "הערה";
  return {
    body: { from: open + 1, to: close },
    whole: { from: 0, to: doc.length },
    name,
    frame: { open, close, ctx: "content", name },
    closed: true,
  };
}

export async function run() {
  /** Pair `[` to `]` over a flat delimiter list, with an independent stack. */
  function pairIndependently(delims) {
    const stack = [];
    const pairs = new Map();
    for (const d of delims) {
      if (d.ch === "[" || d.ch === "(" || d.ch === "{") {
        if (!d.structural) continue;
        stack.push(d);
      } else if (d.structural) {
        const open = stack.pop();
        if (open) pairs.set(open.pos, d.pos);
      }
    }
    // Openers with no closer never appear in the map, which is the point.
    return pairs;
  }

  const DOCS = [
    "#הערה[טקסט]\n",
    "#הערה[טקסט עם #מקור[הערה פנימית] בפנים]\n",
    "#ציטוט[ראשון][שני]\n",
    "#רשימה[\n  = א\n  = ב\n]\n",
    "טקסט לפני\n#הערה[א]\nטקסט אחרי\n",
    "#הערה[לא נסגר",
    "#הערה[]\n",
    // Brackets that are **not** structure. A `[` in prose is a character, and
    // pairing it would make a tag-selection feature reach into somebody's text.
    "רואים [סוגריים] באמצע משפט.\n#הערה[כן]\n",
    "/* [בתוך הערה] */ #הערה[כן]\n",
    "`קוד [שם]` ואחריו #הערה[כן]\n",
    "#הערה[\n  #מקור[פנימי]\n]\n",
    "",
  ];

  {
    let compared = 0;
    const disagreements = [];
    for (const doc of DOCS) {
      const s = scan(doc);
      const mine = pairIndependently(delimiters(doc).delims);
      for (const f of s.frames) {
        const expected = mine.get(f.open);
        compared++;
        if (expected === undefined && f.close === doc.length) continue;
        if (expected !== f.close) disagreements.push(`${JSON.stringify(doc)} @${f.open}`);
      }
    }
    ok("every structural opener pairs to the same closer in both scans", disagreements.length === 0,
      `disagreed on: ${disagreements.join(", ")}`);
    const totalFrames = DOCS.reduce((n, d) => n + scan(d).frames.length, 0);
    ok("and it compared every frame there is, not a sample", compared === totalFrames,
      `compared ${compared} of ${totalFrames}`);
  }

  // The selection rules over a tag the engine answered.

  {
    const doc = "#הערה[שלום עולם]";
    const tag = tagOf(doc, 5);
    check("body mode selects the words", rangeFor(tag, "body"), { from: 6, to: 15 });
    check("whole mode selects the call", rangeFor(tag, "whole"), { from: 0, to: 16 });
  }

  {
    const doc = "#הערה[ישן]";
    const tag = tagOf(doc, 5);
    const spec = typingRestoresBrackets(tag, "whole", "חדש");
    const after = doc.slice(0, tag.whole.from) + spec.changes.insert + doc.slice(tag.whole.to);
    check("typing over a whole tag types it back", after, "#הערה[חדש]");
    ok("with the command still attached", tag.name === "הערה");
  }

  {
    const doc = "#הערה[ישן]";
    const tag = tagOf(doc, 5);
    ok(
      "typing over a body selection replaces the words only",
      typingRestoresBrackets(tag, "body", "חדש") === null,
    );
  }

  {
    const doc = "#הערה[לא נסגר";
    const tag = { ...tagOf(doc, 5), closed: false };
    ok(
      "an unclosed tag is not given a bracket it never had",
      typingRestoresBrackets(tag, "whole", "x") === null,
    );
  }

  {
    const doc = "[טקסט]";
    const tag = { ...tagOf(doc, 0), name: "" };
    const spec = typingRestoresBrackets(tag, "whole", "חדש");
    ok("a bare group keeps its brackets", spec.changes.insert === "[חדש]");
  }

  {
    // A whole tag whose command carries arguments: typing over the selection
    // must not silently strip them, which would change where a note prints.
    const doc = '#הערה(ערוץ: "סוף")[ישן]';
    const open = doc.indexOf("[");
    const tag = {
      body: { from: open + 1, to: doc.length - 1 },
      whole: { from: 0, to: doc.length },
      name: "הערה",
      frame: { open, close: doc.length - 1, ctx: "content", name: "הערה" },
      closed: true,
    };
    const spec = typingRestoresBrackets(tag, "whole", "חדש", doc);
    const after = doc.slice(0, tag.whole.from) + spec.changes.insert + doc.slice(tag.whole.to);
    check("typing over a whole tag keeps its arguments", after, '#הערה(ערוץ: "סוף")[חדש]');
  }

  {
    // Multiple bodies are arguments too: `#גמרא[ברכות][ב.]` is one call.
    const doc = "#גמרא[ברכות][ב.]";
    const open = doc.indexOf("[");
    const close = doc.indexOf("]");
    const tag = {
      body: { from: open + 1, to: close },
      whole: { from: 0, to: doc.length },
      name: "גמרא",
      frame: { open, close, ctx: "content", name: "גמרא" },
      closed: true,
    };
    const spec = typingRestoresBrackets(tag, "whole", "חדש", doc);
    const after = doc.slice(0, tag.whole.from) + spec.changes.insert + doc.slice(tag.whole.to);
    check("typing over a whole tag keeps its second body", after, "#גמרא[חדש][ב.]");
  }

  // The wiring fence.
  {
    const main =
      readFileSync(new URL("../src/editorstate.ts", import.meta.url), "utf8") +
      readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    const drawer = readFileSync(new URL("../src/settingsdrawer.ts", import.meta.url), "utf8");
    ok(
      "the extension is in the editor's list, not merely exported",
      /tagSelectExtension\(\(\) => settings\.clickSelectsTag \?\? "whole"\)/u.test(main),
      "without this the click does nothing and every pure test still passes",
    );
    ok("the setting has a row in Settings", /selectRow\("clickSelectsTagLabel"/u.test(drawer));
    ok(
      "both keys resolve against the shared registry",
      /kb\[mode === "whole" \? "selectTagWhole" : "selectTagBody"\]/u.test(readFileSync(new URL("../src/editoracts.ts", import.meta.url), "utf8")),
      "a hard-coded key here would ignore a rebind in Settings",
    );
    const src = readFileSync(new URL("../src/tagselect.ts", import.meta.url), "utf8");
    ok(
      "and `Alt`+click reaches the other answer",
      /event\.altKey \? otherSelection\(mode\(\)\) : mode\(\)/u.test(src),
    );
    ok(
      "the tag answer is asked of the engine, not walked here",
      /backend\.tags\(text, pos, op\)/u.test(src) &&
        !/export function tag(AtOpener|Containing)\(/u.test(src),
    );
  }
}
