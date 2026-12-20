import { build } from "esbuild";
import path from "node:path";
import { pathToFileURL } from "node:url";
const APP = "/home/shaul/ksav/ksav/app";
const out = path.join(APP, ".tmp-test", "tmp-scan.mjs");
await build({ entryPoints: [path.join(APP,"src/spans.ts")], outfile: out, bundle: true, format: "esm", platform: "node", logLevel: "error" });
const { scan } = await import(pathToFileURL(out).href);
const cases = ["#הערה[ב (ג)] סוף", "#הערה[ב (ג] סוף", "#הדגשה[ב {ג] סוף", "#ממוספרת(\n  פריט[א (ב],\n)", "#הערה[ב {ג) ד] סוף"];
for (const s of cases) {
  const r = scan(s);
  const names = r.nodes ? r.nodes.filter(n=>n.bodies.length).map(n=>n.name+":"+n.bodies.length) : [];
  console.log(JSON.stringify(s), "=>", JSON.stringify(names), "closes", JSON.stringify([...r.closes]));
}
