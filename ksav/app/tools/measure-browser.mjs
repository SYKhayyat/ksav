// The browser half of the typing-path measurement (#238, #443).
//
// Three pages are run in headless Chromium against the same real corpus
// documents `measure-typing-path.mjs` builds:
//
//   1. `baseline`   — today's TypeScript `spans.scan` + `notes.notesIn`;
//   2. `wasm-sync`  — design (b), the wasm engine called synchronously on the
//                     main thread: the whole `scan` per keystroke and the
//                     incremental `notes` service, each with its JSON encode and
//                     decode on the same thread;
//   3. `worker`     — design (a), the engine behind the existing wasm worker:
//                     an edit range goes in, only the changed line is scanned by
//                     the real `scan` service, and changed nodes come back; the
//                     `notes` service is measured beside it.
//
// No number here is asserted; `measure-typing-path.mjs` prints them.

import { build } from "esbuild";
import { mkdtempSync, mkdirSync, readFileSync, existsSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { APP, ENGINE } from "./paths.mjs";

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};
function summarize(rounds) {
  const perRound = rounds.filter((r) => r.length).map((r) => median(r));
  const flat = rounds.flat();
  return {
    rounds: perRound.map((x) => Number(x.toFixed(3))),
    median: Number(median(perRound).toFixed(3)),
    min: Number(Math.min(...perRound).toFixed(3)),
    max: Number(Math.max(...perRound).toFixed(3)),
    allMin: Number(Math.min(...flat).toFixed(3)),
    allMax: Number(Math.max(...flat).toFixed(3)),
  };
}

const HELPERS = `
  const median = (xs) => { const s = [...xs].sort((a,b)=>a-b); return s.length ? s[Math.floor(s.length/2)] : NaN; };
  const summarize = (rounds) => {
    const perRound = rounds.filter((r) => r.length).map((r) => median(r));
    const flat = rounds.flat();
    return {
      rounds: perRound.map((x) => Number(x.toFixed(3))),
      median: Number(median(perRound).toFixed(3)),
      min: Number(Math.min(...perRound).toFixed(3)),
      max: Number(Math.max(...perRound).toFixed(3)),
      allMin: Number(Math.min(...flat).toFixed(3)),
      allMax: Number(Math.max(...flat).toFixed(3)),
    };
  };
  const utf8 = new TextEncoder();
  const bytes = (s) => utf8.encode(s).length;
  const params = new URLSearchParams(location.search);
  const NAME = params.get("doc");
  const STEPS = Number(params.get("steps"));
  const ROUNDS = Number(params.get("rounds"));
  const CARET = Number(params.get("caret"));
  const text = await (await fetch("/docs/" + encodeURIComponent(NAME) + ".txt")).text();
  const finish = (result) => { window.__done = { ok: true, result }; };
  const fail = (e) => { window.__done = { ok: false, error: String(e && e.stack || e) }; };
`;

const BASELINE_SOURCE = `
import { scan, scanFromScratch, resetScanInstrumentation, scanMissCount, editBetween } from "./src/spans.ts";
import { notesIn, notesFromNothing } from "./src/notes.ts";
try {
  ${HELPERS}
  const scan0 = scanFromScratch(text);
  let t0 = performance.now();
  const coldScan = scanFromScratch(text);
  const coldScanMs = performance.now() - t0;
  t0 = performance.now();
  const coldNotes = notesFromNothing(text, coldScan);
  const coldNotesMs = performance.now() - t0;
  scan(text);
  resetScanInstrumentation();
  const probe = text.slice(0, CARET) + "\\u05d0" + text.slice(CARET);
  scan(probe);
  const firstMiss = scanMissCount();
  const incremental = firstMiss === 0 && editBetween(scan(text), scan(probe)) !== null;
  const scanRounds = [], noteRounds = [], bothRounds = [];
  for (let r = 0; r <= ROUNDS; r++) {
    let cur = text;
    scan(cur); notesIn(cur);
    const st = [], nt = [], bt = [];
    let at = CARET;
    for (let i = 0; i < STEPS; i++) {
      const ch = String.fromCharCode(0x5d0 + (i % 22));
      const next = cur.slice(0, at) + ch + cur.slice(at);
      at++;
      const a = performance.now();
      scan(next);
      const b = performance.now();
      notesIn(next);
      const c = performance.now();
      st.push(b - a); nt.push(c - b); bt.push(c - a);
      cur = next;
    }
    if (r > 0) { scanRounds.push(st); noteRounds.push(nt); bothRounds.push(bt); }
  }
  finish({
    coldScanMs, coldNotesMs, notes: coldNotes.length, scanNodes: scan0.nodes.length, incremental,
    perKeystroke: { scan: summarize(scanRounds), notes: summarize(noteRounds), both: summarize(bothRounds) },
  });
} catch (e) { fail(e); }
`;

const WASM_SYNC_SOURCE = `
import init, { ksav_call } from "./ksav_wasm.js";
try {
  ${HELPERS}
  const t0 = performance.now();
  await init();
  const initMs = performance.now() - t0;
  const docKey = "browser-sync-" + NAME;
  // Open costs: the whole scan, and opening the note index.
  let t1 = performance.now();
  const openScanOut = ksav_call("scan", JSON.stringify({ text }));
  const openScanMs = performance.now() - t1;
  t1 = performance.now();
  ksav_call("notes", JSON.stringify({ doc: docKey, text }));
  const openNotesMs = performance.now() - t1;
  const openScanBytes = bytes(JSON.stringify({ text })) + bytes(openScanOut);
  void openScanOut;

  const scanWhole = [], scanWholeCall = [], scanWindow = [], scanWindowCall = [], notesEdit = [], notesCall = [];
  const scanWholeReq = [], scanWholeResp = [], scanWindowReq = [], scanWindowResp = [], notesReq = [], notesResp = [];
  let cur = text;
  for (let r = 0; r <= ROUNDS; r++) {
    ksav_call("notes", JSON.stringify({ doc: docKey, close: true }));
    ksav_call("notes", JSON.stringify({ doc: docKey, text }));
    cur = text;
    let at = CARET;
    const rw = [], rwc = [], rn = [], rnc = [], rwi = [], rwic = [], rwe = [], rec = [];
    const qw = [], pw = [], qi = [], pi = [], qn = [], pn = [];
    for (let i = 0; i < STEPS; i++) {
      const ch = String.fromCharCode(0x5d0 + (i % 22));
      const next = cur.slice(0, at) + ch + cur.slice(at);
      const from = at;
      at++;
      // (b) the whole scan service, synchronously, with the client's JSON work.
      const a = performance.now();
      const inW = JSON.stringify({ text: next });
      const a1 = performance.now();
      const outW = ksav_call("scan", inW);
      const a2 = performance.now();
      JSON.parse(outW);
      const b = performance.now();
      rw.push(b - a); rwc.push(a2 - a1);
      qw.push(bytes(inW)); pw.push(bytes(outW));
      // (b) the changed-line scan compute the incremental engine would need.
      const lineStart = next.lastIndexOf("\\n", from - 1) + 1;
      let lineEnd = next.indexOf("\\n", from);
      if (lineEnd < 0) lineEnd = next.length; else lineEnd += 1;
      const windowText = next.slice(lineStart, lineEnd);
      const c = performance.now();
      const inWin = JSON.stringify({ text: windowText });
      const c1 = performance.now();
      const outWin = ksav_call("scan", inWin);
      const c2 = performance.now();
      JSON.parse(outWin);
      const d = performance.now();
      rwi.push(d - c); rwic.push(c2 - c1);
      qi.push(bytes(inWin)); pi.push(bytes(outWin));
      // the notes service, one edit per keystroke.
      const e = performance.now();
      const inN = JSON.stringify({ doc: docKey, edit: { from, to: from, insert: ch } });
      const e1 = performance.now();
      const outN = ksav_call("notes", inN);
      const e2 = performance.now();
      JSON.parse(outN);
      const f = performance.now();
      rn.push(f - e); rnc.push(e2 - e1);
      qn.push(bytes(inN)); pn.push(bytes(outN));
      cur = next;
    }
    if (r > 0) {
      scanWhole.push(rw); scanWholeCall.push(rwc); scanWindow.push(rwi); scanWindowCall.push(rwic);
      notesEdit.push(rn); notesCall.push(rnc);
      scanWholeReq.push(...qw); scanWholeResp.push(...pw);
      scanWindowReq.push(...qi); scanWindowResp.push(...pi);
      notesReq.push(...qn); notesResp.push(...pn);
    }
  }
  finish({
    initMs, openScanMs, openNotesMs, openScanBytes,
    perKeystroke: {
      scanWhole: summarize(scanWhole), scanWholeCall: summarize(scanWholeCall),
      scanWindow: summarize(scanWindow), scanWindowCall: summarize(scanWindowCall),
      notesEdit: summarize(notesEdit), notesCall: summarize(notesCall),
    },
    bytes: {
      scanWholeReq: summarize([scanWholeReq]), scanWholeResp: summarize([scanWholeResp]),
      scanWindowReq: summarize([scanWindowReq]), scanWindowResp: summarize([scanWindowResp]),
      notesReq: summarize([notesReq]), notesResp: summarize([notesResp]),
    },
  });
} catch (e) { fail(e); }
`;

const WORKER_SOURCE = `
import init, { ksav_call } from "./ksav_wasm.js";
let ready = null;
let held = "";
self.onmessage = async (e) => {
  const { id, op } = e.data;
  try {
    if (!ready) ready = init();
    await ready;
    if (op === "boot") { self.postMessage({ id, ok: true, output: "" }); return; }
    if (op === "scan-open") {
      held = e.data.text;
      const input = JSON.stringify({ text: held });
      const out = ksav_call("scan", input);
      self.postMessage({ id, ok: true, output: out, reqBytes: new TextEncoder().encode(input).length });
      return;
    }
    if (op === "scan-edit") {
      const { from, to, insert } = e.data;
      held = held.slice(0, from) + insert + held.slice(to);
      const lineStart = held.lastIndexOf("\\n", from - 1) + 1;
      let lineEnd = held.indexOf("\\n", from);
      if (lineEnd < 0) lineEnd = held.length; else lineEnd += 1;
      const windowText = held.slice(lineStart, lineEnd);
      const input = JSON.stringify({ text: windowText });
      const out = ksav_call("scan", input);
      self.postMessage({ id, ok: true, output: out, reqBytes: new TextEncoder().encode(JSON.stringify({ from, to, insert })).length });
      return;
    }
    if (op === "notes-open") {
      const input = JSON.stringify({ doc: e.data.doc, text: e.data.text });
      const out = ksav_call("notes", input);
      self.postMessage({ id, ok: true, output: out, reqBytes: new TextEncoder().encode(input).length });
      return;
    }
    if (op === "notes-edit") {
      const input = JSON.stringify({ doc: e.data.doc, edit: { from: e.data.from, to: e.data.to, insert: e.data.insert } });
      const out = ksav_call("notes", input);
      self.postMessage({ id, ok: true, output: out, reqBytes: new TextEncoder().encode(input).length });
      return;
    }
    self.postMessage({ id, ok: false, error: "unknown op" });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.stack || err) });
  }
};
`;

const WORKER_MAIN_SOURCE = `
try {
  ${HELPERS}
  const worker = new Worker("/worker.js", { type: "module" });
  let nextId = 1;
  const pending = new Map();
  worker.onmessage = (e) => {
    const slot = pending.get(e.data.id);
    if (!slot) return;
    pending.delete(e.data.id);
    if (e.data.ok) slot.resolve(e.data); else slot.reject(new Error(e.data.error));
  };
  worker.onerror = (e) => {
    const err = new Error("worker error: " + (e.message || "failed to load"));
    for (const slot of pending.values()) slot.reject(err);
    pending.clear();
  };
  const call = (msg) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, ...msg });
  });
  const bootStart = performance.now();
  await call({ op: "boot" });
  const bootMs = performance.now() - bootStart;
  const scanDoc = "worker-scan-" + NAME;
  const notesDoc = "worker-notes-" + NAME;
  let t0 = performance.now();
  const openScan = await call({ op: "scan-open", text });
  const openScanMs = performance.now() - t0;
  t0 = performance.now();
  const openNotes = await call({ op: "notes-open", doc: notesDoc, text });
  const openNotesMs = performance.now() - t0;
  const scanEdit = [], notesEdit = [];
  const scanReq = [], scanResp = [], notesReq = [], notesResp = [];
  let cur = text;
  for (let r = 0; r <= ROUNDS; r++) {
    await call({ op: "scan-open", text });
    await call({ op: "notes-open", doc: notesDoc, text });
    cur = text;
    const rs = [], rn = [];
    const qs = [], ps = [], qn = [], pn = [];
    let at = CARET;
    for (let i = 0; i < STEPS; i++) {
      const ch = String.fromCharCode(0x5d0 + (i % 22));
      const from = at;
      at++;
      const a = performance.now();
      const msg = { op: "scan-edit", from, to: from, insert: ch };
      const reply = await call(msg);
      JSON.parse(reply.output);
      const b = performance.now();
      rs.push(b - a);
      qs.push(reply.reqBytes); ps.push(bytes(reply.output));
      const c = performance.now();
      const nreply = await call({ op: "notes-edit", doc: notesDoc, from, to: from, insert: ch });
      JSON.parse(nreply.output);
      const d = performance.now();
      rn.push(d - c);
      qn.push(nreply.reqBytes); pn.push(bytes(nreply.output));
      cur = cur.slice(0, from) + ch + cur.slice(from);
    }
    if (r > 0) {
      scanEdit.push(rs); notesEdit.push(rn);
      scanReq.push(...qs); scanResp.push(...ps); notesReq.push(...qn); notesResp.push(...pn);
    }
  }
  finish({
    bootMs, openScanMs, openNotesMs,
    openScanBytes: openScan.reqBytes + bytes(openScan.output),
    openNotesBytes: openNotes.reqBytes + bytes(openNotes.output),
    perKeystroke: { scanEdit: summarize(scanEdit), notesEdit: summarize(notesEdit) },
    bytes: {
      scanReq: summarize([scanReq]), scanResp: summarize([scanResp]),
      notesReq: summarize([notesReq]), notesResp: summarize([notesResp]),
    },
  });
} catch (e) { fail(e); }
`;

function wasmPackage() {
  const candidates = [
    [path.join(ENGINE, "..", "wasm", "pkg", "ksav_wasm.js"), path.join(ENGINE, "..", "wasm", "pkg", "ksav_wasm_bg.wasm")],
    [path.join(APP, "src", "wasmpkg", "ksav_wasm.js"), path.join(APP, "src", "wasmpkg", "ksav_wasm_bg.wasm")],
  ];
  for (const pair of candidates) if (existsSync(pair[0]) && existsSync(pair[1])) return pair;
  throw new Error("no wasm package: build it with `node tools/wasmbuild.mjs` first");
}

async function buildEntry(tmp, name, source) {
  await build({
    stdin: { contents: source, resolveDir: APP, sourcefile: `${name}.ts`, loader: "ts" },
    outfile: path.join(tmp, `${name}.js`),
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    external: ["./ksav_wasm.js"],
    logLevel: "silent",
  });
}

async function serveDir(dir) {
  const MIME = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8",
  };
  const htmlFor = (mode) => `<!doctype html><meta charset="utf-8"><script type="module" src="/${mode}.js"></script>`;
  const server = createServer(async (req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/page") {
      const mode = u.searchParams.get("mode");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(htmlFor(mode === "worker" ? "worker-main" : mode));
      return;
    }
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, "");
    const file = path.join(dir, rel);
    if (!file.startsWith(dir)) {
      res.writeHead(403);
      res.end();
      return;
    }
    try {
      const body = readFileSync(file);
      res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end("not found");
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

async function launch() {
  const { chromium } = await import("playwright-core");
  const args = ["--no-sandbox", "--disable-gpu"];
  const tried = [];
  const named = (process.env.KSAV_CHROMIUM ?? "").trim();
  if (named) {
    try {
      return await chromium.launch({ executablePath: named, headless: true, args });
    } catch (e) {
      tried.push(`${named}: ${String(e.message).split("\n")[0]}`);
    }
  }
  for (const channel of ["chrome", "msedge", "chromium"]) {
    try {
      return await chromium.launch({ channel, headless: true, args });
    } catch (e) {
      tried.push(`${channel}: ${String(e.message).split("\n")[0]}`);
    }
  }
  throw new Error(`no Chromium would start — tried ${tried.join("; ")}`);
}

export async function measureBrowser({ docs, steps, rounds }) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "ksav-measure-web-"));
  process.once("exit", () => rmSync(tmp, { recursive: true, force: true }));
  const [glue, wasm] = wasmPackage();
  copyFileSync(glue, path.join(tmp, "ksav_wasm.js"));
  copyFileSync(wasm, path.join(tmp, "ksav_wasm_bg.wasm"));
  // The page script fetches `/docs/<name>.txt`; the server maps that route to
  // the directory holding the corpus text files.
  const docsDir = path.join(tmp, "docs");
  mkdirSync(docsDir, { recursive: true });
  for (const d of docs) writeFileSync(path.join(docsDir, `${d.name}.txt`), d.text);
  await buildEntry(tmp, "baseline", BASELINE_SOURCE);
  await buildEntry(tmp, "wasm-sync", WASM_SYNC_SOURCE);
  await buildEntry(tmp, "worker-main", WORKER_MAIN_SOURCE);
  writeFileSync(path.join(tmp, "worker.js"), WORKER_SOURCE);
  // The worker imports `./ksav_wasm.js` as a real module, so leave it unbundled.
  const { server, origin } = await serveDir(tmp);
  const browser = await launch();
  const results = {};
  const modes = (process.env.KSAV_MEASURE_MODES ?? "baseline,wasm-sync,worker").split(",").filter(Boolean);
  const debug = Boolean(process.env.KSAV_MEASURE_DEBUG);
  try {
    for (const doc of docs) {
      results[doc.name] = {};
      for (const mode of modes) {
        if (debug) console.error(`measure-browser: ${doc.name} ${mode} start`);
        const context = await browser.newContext();
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", (e) => { errors.push(String(e.message ?? e).split("\n")[0]); if (debug) console.error("pageerror:", String(e.message ?? e)); });
        if (debug) page.on("console", (m) => console.error(`console[${m.type()}]:`, m.text()));
        const url = `${origin}/page?mode=${mode}&doc=${encodeURIComponent(doc.name)}&steps=${steps}&rounds=${rounds}&caret=${doc.caret}`;
        await page.goto(url, { waitUntil: "load" });
        await page.waitForFunction(() => window.__done !== undefined, null, { timeout: 240000 });
        const done = await page.evaluate(() => window.__done);
        await context.close();
        if (debug) console.error(`measure-browser: ${doc.name} ${mode} done ok=${done?.ok}`);
        if (!done?.ok) throw new Error(`${mode}/${doc.name}: ${done?.error ?? errors.join("; ")}`);
        results[doc.name][mode] = done.result;
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
  return results;
}
