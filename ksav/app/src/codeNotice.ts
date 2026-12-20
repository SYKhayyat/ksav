// A document that carries engine code runs it when it prints (#292).
//
// The Typst escape decision (decisions/2026-09-25-a-document-that-runs-code-says-so.md)
// says a document that carries code should say so on open. LaTeX and ConTeXt
// `#לטך`/`#קונטקסט` blocks are the same thing with a larger reach: the writer
// should know before pressing Build, not discover it in a log.

import { tf } from "./i18n";
import { holdStatus } from "./runtime";

/** Say so in the status bar when the opened text carries TeX escape blocks. */
export function warnForeignCode(body: string): void {
  const m = /#(לטך|קונטקסט)\s*[(\[]/.exec(body);
  if (!m) return;
  const name = m[1] === "לטך" ? "LaTeX" : "ConTeXt";
  holdStatus(tf("runsEngineCode", name), "warn");
}
