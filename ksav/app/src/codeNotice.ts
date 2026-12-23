// A document that carries engine code runs it when it prints (#292).
//
// The Typst escape decision (decisions/2026-09-25-a-document-that-runs-code-says-so.md)
// says a document that carries code should say so on open. LaTeX and ConTeXt
// `#לטך`/`#קונטקסט` blocks — and their English spellings `#latex`/`#ConTeXt` —
// are the same thing with a larger reach: the writer should know before pressing
// Build, not discover it in a log.

import { bothSpellings } from "./engine.gen";
import { tf } from "./i18n";
import { holdStatus } from "./runtime";

// Both spellings of each escape command, from the prelude's own pairing — a
// document written in English reaches the same notice as one written in Hebrew.
const LATEX = bothSpellings("לטך");
const CONTEXT = bothSpellings("קונטקסט");
const FOREIGN = new RegExp(`#(${[...LATEX, ...CONTEXT].join("|")})\\s*[([]`);

/** Say so in the status bar when the opened text carries TeX escape blocks. */
export function warnForeignCode(body: string): void {
  const m = FOREIGN.exec(body);
  if (!m) return;
  const name = LATEX.includes(m[1]) ? "LaTeX" : "ConTeXt";
  holdStatus(tf("runsEngineCode", name), "warn");
}
