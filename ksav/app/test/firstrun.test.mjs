// First run and empty states: no stored settings, corrupt or old ones, an
// empty document, a missing engine, offline.
//
// Every test here is a state a writer is actually in on the day they install
// the application, or on the day a browser hands back something they did not
// write.

import { check, ok, resetStorage } from "./harness.mjs";
import * as docs from "../.tmp-test/docs.mjs";

export async function run() {
  // ------------------------------------------------- a corrupted index cache
  //
  // `ksav.library` is a cache in localStorage, and the documents are the truth
  // in IndexedDB. A hand-edited, truncated or old-shaped value used to throw
  // `readJson(...).filter is not a function` straight out of `docs.init`, which
  // boot reads as the store being unavailable — persistence and snapshots off
  // for the whole session, with the writer's seforim still in the store and
  // invisible in the library.
  for (const bad of ['{"not":"an array"}', '"a string"', "42", "null"]) {
    await resetStorage();
    const kept = await docs.createDoc("Sefer", "תוכן");
    localStorage.setItem("ksav.library", bad);
    localStorage.removeItem("ksav.currentDoc");
    let opened = null;
    let threw = null;
    try {
      opened = await docs.init("s", "Untitled");
    } catch (e) {
      threw = e;
    }
    check(`a corrupted index cache (${bad}) does not throw out of init`, threw, null);
    ok(
      `…and the library is rebuilt from the store (${bad})`,
      docs.library().some((e) => e.id === kept.id),
    );
    check(`…and the writer's document is reopened (${bad})`, opened && opened.id, kept.id);
  }
}
