// Abbreviations typed and expanded with Tab.
//
// The expansion used to require the key to be the whole non-whitespace run
// before the caret, so a key typed inside a command's bracketed argument —
// `#הדגשה[בסד` — never expanded. A key now ends at a non-name character.

import { check, ok, notOk } from "./harness.mjs";
import { snippetTab } from "../.tmp-test/insertion.mjs";
import { settings } from "../.tmp-test/settings.mjs";

function tab(text) {
  let dispatched = null;
  const view = {
    state: {
      selection: { main: { empty: true, head: text.length } },
      doc: { lineAt: () => ({ from: 0, text }) },
    },
    dispatch(t) {
      dispatched = t;
    },
    focus() {},
  };
  const ran = snippetTab.run(view);
  return { ran, dispatched };
}

export async function run() {
  const was = settings.snippets;
  try {
    settings.snippets = 'בסד = בס"ד\nבס = קיצור\nסי = #סימן[|][]';
    const plain = tab("בסד");
    ok("a key after a space expands", plain.ran);
    check("…replacing the key", plain.dispatched.changes.from, 0);
    check("…with the expansion", plain.dispatched.changes.insert, 'בס"ד');

    const inBody = tab("#הדגשה[בסד");
    ok("a key inside a bracketed argument expands", inBody.ran);
    check("…only the key is replaced", inBody.dispatched.changes.from, "#הדגשה[".length);
    check("…with the expansion", inBody.dispatched.changes.insert, 'בס"ד');

    notOk("a key that is the tail of a longer word does not expand", tab("אבסד").ran);

    const longest = tab("בסד");
    check("the longest matching key wins", longest.dispatched.changes.insert, 'בס"ד');

    const cursor = tab("סי");
    check("the caret marker is not written", cursor.dispatched.changes.insert, "#סימן[][]");
    check("…and the caret lands inside the opened bracket", cursor.dispatched.selection.anchor, 6);
  } finally {
    settings.snippets = was;
  }
}
