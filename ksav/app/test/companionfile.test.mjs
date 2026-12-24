// Filing prose in a companion document edits the document by adding an
// include — and nothing else. A writer's trailing text must come through
// character for character.

import { check, ok } from "./harness.mjs";
import { fileNewBody } from "../.tmp-test/deferred.mjs";
import { includes } from "../.tmp-test/deferred.mjs";

export async function run() {
  const doc = 'פתיחה #הערה_בשם("n1") סוף notes';
  const r = fileNewBody(doc, '#גוף_הערה("n1")[גוף]', "n1", false, "companion", 7);
  ok(
    "filing in a companion keeps the document's trailing letters",
    r.text.includes("סוף notes"),
    JSON.stringify(r.text),
  );
  ok(
    "…and puts the include on a line of its own",
    r.text.includes('\n\n#כלול("הערות")\n'),
    JSON.stringify(r.text),
  );
  check("…with the errand carrying the body", r.errand?.entry, '#גוף_הערה("n1")[גוף]');
  check("…and the companion named", r.errand?.file, "הערות");

  // A document that already includes the companion is left exactly as it was.
  const has = 'intro\n\n#כלול("הערות")\n';
  const again = fileNewBody(has, '#גוף_הערה("n1")[גוף]', "n1", false, "companion", 2);
  check("an existing include is not added twice", again.text, has);
  ok("the include is recognised", includes(has, "הערות"));

  // An English document gets the English include command, not a Hebrew one.
  const en = "Opening prose #note_named(\"n1\") end.";
  const er = fileNewBody(en, '#note_body("n1")[body]', "n1", false, "companion", 15);
  ok(
    "an English document's include is written in English",
    er.text.includes('#include_part("הערות")') && !/#[֐-׿]/u.test(er.text.replace(en, "")),
    JSON.stringify(er.text),
  );
  ok("…and is recognised as an include", includes(er.text, "הערות"));
}
