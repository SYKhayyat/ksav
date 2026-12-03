// The engine chip: which engine prints the document, and what its build is doing.
//
// One state, set by every `/build`; the chip names the engine always and the
// job only when it is this engine's.

import { check } from "./harness.mjs";
import * as job from "../.tmp-test/enginejob.mjs";
import { setLang } from "../.tmp-test/i18n.mjs";

const answer = (over = {}) => ({ ok: true, engine: "latex", unprintable: "omit", report: [], ...over });
const gap = (kind) => ({ kind, feature: "command", why: "", line: 1, from: 0, to: 1 });

export async function run() {
  // The labels are read in English; another file may have left the interface in Hebrew.
  setLang("en");
  check("before any build, the chip is the engine's name", job.jobLabel("latex", null), "LuaLaTeX");

  job.jobStarted("latex");
  check("a build under way says so", job.jobLabel("latex", job.jobState()), "LuaLaTeX · building…");
  check("…but not on another engine's chip", job.jobLabel("typst", job.jobState()), "Typst");

  job.jobEnded("latex", answer({ report: [gap("refused"), gap("approximate")] }));
  check("a settled build counts its gaps", job.jobLabel("latex", job.jobState()), "LuaLaTeX · 2 gaps");
  check("…refused and approximate apart", [job.jobState().refused, job.jobState().approximate], [1, 1]);

  job.jobEnded("latex", answer());
  check("no gaps, just the engine", job.jobLabel("latex", job.jobState()), "LuaLaTeX");

  job.jobEnded("latex", answer({ cancelled: true, ok: false }));
  check("a cancelled build is not a failure", job.jobState().phase, "cancelled");

  job.jobEnded("latex", answer({ ok: false, install: "latex" }));
  check("no TeX: the chip says what is needed", job.jobLabel("latex", job.jobState()), "LuaLaTeX · needs TeX");
  job.jobEnded("latex", answer({ ok: false, missing: ["reledmac"] }));
  check("…and so does a TeX that lacks packages", job.jobState().needsTex, true);
  job.jobStarted("latex");
  check("a new build forgets it until it answers", job.jobState().needsTex, false);

  job.jobEnded("latex", null);
  check("no answer at all is a failure", job.jobLabel("latex", job.jobState()), "LuaLaTeX · failed");
}
