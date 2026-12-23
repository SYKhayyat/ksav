// A sefer numbered by the toolbar comes out numbered.
//
// **Found by writing a kuntres.** `commands.rs` spells the siman snippet
// `#סימן[א׳][|]`. The `|` is the caret, and it is in the *title* — past the
// number — so pressing § three times gives סימן א׳, סימן א׳, סימן א׳, and the
// writer never visits the field that is wrong. The outline pane lists all three
// as `א׳` and nothing anywhere says a word.
//
// The model — gematria, the restart rules, continuing a snippet and
// resequencing a run — is the engine's `numbering` service now (#442), and its
// assertions live in `engine/src/docmodel.rs`'s numbering tests. What is left
// here is the client half: which snippets are series members at all, and that
// the registry ships the two series commands in the shape those rules expect.

import { check, ok } from "./harness.mjs";
import { inSeries } from "../.tmp-test/numbering.mjs";
import { commands } from "../tools/commands.mjs";

export async function run() {
  check("a siman snippet is a series member", inSeries("#סימן[א׳][|]"), true);
  check("so is the English one", inSeries("#seif[א][|]"), true);
  check("a footnote is not", inSeries("#הערה[|]"), false);
  check("nor is a heading", inSeries("#כותרת1[|]"), false);
  check("nor plain prose", inSeries("סימן א"), false);
  ok("a bare name inside code is not the snippet's command", !inSeries("סימן[א]"));

  {
    // The registry's snippet is what the numbering service continues *from*, so
    // a change to it that broke the shape would be silent. Read it rather than
    // assumed — and read the *value*, not the Rust that spells it.
    const byName = new Map(commands().map((c) => [c.he, c]));
    for (const [name, snippet] of [["סימן", "#סימן[א׳][|]"], ["סעיף", "#סעיף[א][|]"]]) {
      check(`the registry still ships ${name} as ${snippet}`, byName.get(name)?.insert, snippet);
      // And the caret is still past the number, which is why nobody saw it.
      ok(`…with the caret in the title`, snippet.indexOf("|") > snippet.indexOf("]"));
    }
  }
}
