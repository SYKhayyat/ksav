// Measure the typing path at sefer size, on the real corpus (#238, #443).
//
//   node tools/measure-typing-path.mjs [--steps 30] [--rounds 5] [--out result.json]
//
// What is measured, in one run:
//
//   * **today's TypeScript path** — `spans.scan` + `notes.notesIn` over the
//     changed text, in Node (the same modules the browser runs);
//   * **design (a), the engine behind a request and re-reading only what
//     changed** — the real `notes` service edit by edit, and the incremental
//     scan prototype in `examples/measure-typing-path` (native and over loopback
//     HTTP, plus the browser worker in `measure-browser.mjs`);
//   * **design (b), the engine in-process in wasm answering synchronously** —
//     `measure-browser.mjs`, with the whole `scan` service and the `notes`
//     service called on the main thread.
//
// The documents are real corpus documents, not the synthetic sefer fixture:
// `biurim-tos` (the 587 KB sefer in `test/rules/corpus`, imported by the same
// `fromOrg` the File menu uses) and the whole corpus imported and joined for the
// larger row. No timing is asserted here; the harness only reports, and the
// findings live in `decisions/2026-12-22-typing-path-measurement.md`.
//
// The engine example binary is taken from `KSAV_MEASURE_ENGINE` when set (the
// shared target directory is not this script's business); otherwise it is run
// through cargo with the manifest beside this app.

import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { gzipSync } from "node:zlib";
import { loadMany } from "./load.mjs";
import { APP, ENGINE, TEST } from "./paths.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const value = args[i + 1];
  args.splice(i, 2);
  return value;
};
const STEPS = Number(flag("steps", 30));
const ROUNDS = Number(flag("rounds", 5));
const OUT = flag("out", "");
const SKIP_BROWSER = args.includes("--skip-browser");
const SKIP_HTTP = args.includes("--skip-http");
const SKIP_ENGINE = args.includes("--skip-engine");
const CORPUS = path.join(TEST, "rules", "corpus");
const SCRATCH = mkdtempSync(path.join(os.tmpdir(), "ksav-measure-"));
process.once("exit", () => rmSync(SCRATCH, { recursive: true, force: true }));

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};
const bytesOf = (s) => Buffer.byteLength(s, "utf8");

/** One metric across rounds: the median of each round's median, with its spread. */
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

/** Build the two real corpus documents. */
async function corpusDocs() {
  const { org } = await loadMany(["org"]);
  const files = readdirSync(CORPUS).filter((f) => f.endsWith(".org")).sort();
  const imported = new Map();
  for (const f of files) imported.set(f, org.fromOrg(readFileSync(path.join(CORPUS, f), "utf8")).body);
  const biurim = imported.get("biurim-tos.org");
  const large = files.map((f) => imported.get(f)).join("\n\n");
  return [
    { name: "biurim-tos", why: "the 587 KB real sefer in test/rules/corpus, imported by fromOrg", text: biurim },
    { name: "corpus-large", why: "every document in test/rules/corpus imported and joined", text: large },
  ];
}

/**
 * A caret in top-level plain prose near the middle: no frame, comment, raw or
 * string covers it, and the line has no markup characters, so the incremental
 * window prototypes have an honest window to scan.
 */
function chooseCaret(text, scan) {
  const covered = (p) =>
    scan.frames.some((f) => f.open <= p && p < f.close) ||
    scan.comments.some((c) => c.from <= p && p < c.to) ||
    scan.raws.some((c) => c.from <= p && p < c.to) ||
    scan.strings.some((c) => c.from <= p && p < c.to);
  const good = (line) => {
    const letters = (line.match(/[\u0590-\u05FF]/gu) ?? []).length;
    return letters >= 30 && /^[\u0590-\u05FF\s'",.:;\-]+$/u.test(line);
  };
  let at = text.indexOf("\n", text.length >> 1);
  if (at < 0) at = text.length >> 1;
  for (let pass = 0; pass < 2; pass++) {
    let pos = pass === 0 ? at : text.lastIndexOf("\n", at);
    while (pos >= 0) {
      const start = pos + 1;
      let end = text.indexOf("\n", start);
      if (end < 0) end = text.length;
      const line = text.slice(start, end);
      const caret = start + Math.floor(line.length / 2);
      if (good(line) && !covered(caret) && !scan.frames.some((f) => f.open < end && f.close > start)) {
        return caret;
      }
      pos = pass === 0 ? text.indexOf("\n", end + 1) : (pos > 0 ? text.lastIndexOf("\n", pos - 1) : -1);
      if (pass === 0 && pos >= text.length) break;
    }
  }
  return text.indexOf("\n", text.length >> 1) + 1;
}

function editSequence(text, start, steps) {
  return Array.from({ length: steps }, (_, i) => ({
    from: start + i,
    to: start + i,
    insert: String.fromCharCode(0x5d0 + (i % 22)),
  }));
}

/** Today's TypeScript path, in Node. */
async function measureBaseline(docs, steps, rounds) {
  const { spans, notes } = await loadMany(["spans", "notes"]);
  const out = [];
  for (const doc of docs) {
    const scan0 = spans.scanFromScratch(doc.text);
    const caret = chooseCaret(doc.text, scan0);
    // Cold start: one whole scan and one whole note index, from nothing.
    let t0 = performance.now();
    const coldScan = spans.scanFromScratch(doc.text);
    const coldScanMs = performance.now() - t0;
    t0 = performance.now();
    const coldNotes = notes.notesFromNothing(doc.text, coldScan);
    const coldNotesMs = performance.now() - t0;
    // Whether the editor's incremental scan engages on this document at all.
    spans.scan(doc.text);
    spans.resetScanInstrumentation();
    const probe = doc.text.slice(0, caret) + "\u05d0" + doc.text.slice(caret);
    spans.scan(probe);
    const firstMiss = spans.scanMissCount();
    const firstEdit = spans.editBetween(spans.scan(doc.text), spans.scan(probe));
    const incremental = firstMiss === 0 && firstEdit !== null;

    const roundsOut = [];
    for (let r = 0; r < rounds + 1; r++) {
      let cur = doc.text;
      spans.scan(cur);
      notes.notesIn(cur);
      const scanT = [];
      const notesT = [];
      const bothT = [];
      for (const e of editSequence(doc.text, caret, steps)) {
        const next = cur.slice(0, caret) + e.insert + cur.slice(caret);
        const a = performance.now();
        spans.scan(next);
        const b = performance.now();
        notes.notesIn(next);
        const c = performance.now();
        scanT.push(b - a);
        notesT.push(c - b);
        bothT.push(c - a);
        cur = next;
        void e;
      }
      if (r > 0) roundsOut.push({ scan: scanT, notes: notesT, both: bothT });
    }
    out.push({
      name: doc.name,
      bytes: bytesOf(doc.text),
      chars: doc.text.length,
      why: doc.why,
      caret,
      scanNodes: scan0.nodes.length,
      notes: coldNotes.length,
      coldScanMs: Number(coldScanMs.toFixed(3)),
      coldNotesMs: Number(coldNotesMs.toFixed(3)),
      incremental,
      perKeystroke: {
        scan: summarize(roundsOut.map((r) => r.scan)),
        notes: summarize(roundsOut.map((r) => r.notes)),
        both: summarize(roundsOut.map((r) => r.both)),
      },
      raw: roundsOut,
    });
  }
  return out;
}

function engineInvocation(exampleArgs) {
  const bin = process.env.KSAV_MEASURE_ENGINE;
  if (bin) return { command: bin, argv: exampleArgs, env: process.env };
  return {
    command: "cargo",
    argv: [
      "run", "--quiet", "--release",
      "--manifest-path", path.join(ENGINE, "Cargo.toml"),
      "--example", "measure-typing-path",
      "--",
      ...exampleArgs,
    ],
    env: process.env,
  };
}

function runCollect(command, argv, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`${command} exited ${code}: ${err.slice(0, 2000)}`));
      else resolve(out);
    });
  });
}

async function measureNative(docs, steps, rounds, check) {
  const out = [];
  for (const doc of docs) {
    const file = path.join(SCRATCH, `${doc.name}.txt`);
    writeFileSync(file, doc.text);
    const inv = engineInvocation(["native", file, String(doc.caret), String(steps), String(rounds), ...(check ? ["--check"] : [])]);
    const raw = await runCollect(inv.command, inv.argv, inv.env);
    const parsed = JSON.parse(raw.trim());
    const perRound = (arr) => {
      const chunks = [];
      for (let i = 0; i < arr.length; i += steps) chunks.push(arr.slice(i, i + steps));
      return chunks;
    };
    out.push({
      name: doc.name,
      check,
      scanOpen: summarize(parsed.scan_open_ms.map((x) => [x])),
      scanOpenReqBytes: parsed.scan_open_req_bytes,
      scanOpenRespBytes: parsed.scan_open_resp_bytes,
      scanIncremental: summarize(perRound(parsed.scan_incremental_ms)),
      scanWindow: summarize(perRound(parsed.scan_window_ms)),
      scanSplice: summarize(perRound(parsed.scan_splice_ms)),
      scanIncReqBytes: summarize([parsed.scan_inc_req_bytes]),
      scanIncRespBytes: summarize([parsed.scan_inc_resp_bytes]),
      scanFallbacks: parsed.scan_fallbacks,
      scanWhole: summarize(perRound(parsed.scan_whole_ms)),
      scanWholeReqBytes: summarize([parsed.scan_whole_req_bytes]),
      scanWholeRespBytes: summarize([parsed.scan_whole_resp_bytes]),
      notesOpen: summarize(parsed.notes_open_ms.map((x) => [x])),
      notesOpenReqBytes: parsed.notes_open_req_bytes,
      notesOpenRespBytes: parsed.notes_open_resp_bytes,
      notesEdit: summarize(perRound(parsed.notes_edit_ms)),
      notesReqBytes: summarize([parsed.notes_req_bytes]),
      notesRespBytes: summarize([parsed.notes_resp_bytes]),
      notesDeltaBytes: summarize([parsed.notes_delta_bytes]),
      raw: parsed,
    });
  }
  return out;
}

// ------------------------------------------------------------------- the wire

function postJson(agent, port, route, obj) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const body = Buffer.from(JSON.stringify(obj), "utf8");
    const req = http.request(
      { host: "127.0.0.1", port, path: route, method: "POST", agent, headers: { "content-type": "application/json", "content-length": body.length } },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({ ms: performance.now() - started, status: res.statusCode, text, reqBytes: body.length, respBytes: Buffer.byteLength(text, "utf8") });
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

function spawnServer() {
  const inv = engineInvocation(["serve"]);
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(inv.command, inv.argv, { env: inv.env, stdio: ["ignore", "pipe", "pipe"] });
    let buf = "";
    let err = "";
    const onData = (d) => {
      buf += d;
      const m = /listening (http:\/\/[^\s]+)/u.exec(buf);
      if (m) {
        child.stdout.off("data", onData);
        resolve({ child, origin: m[1], port: Number(new URL(m[1]).port), bootMs: performance.now() - started });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`engine server exited ${code}: ${err.slice(0, 1000)}`)));
  });
}

async function measureHttp(docs, steps, rounds) {
  const { child, port, bootMs } = await spawnServer();
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const out = [];
  try {
    for (const doc of docs) {
      const openScan = await postJson(agent, port, "/scan/open", { doc: `scan-${doc.name}`, text: doc.text, start: doc.caret });
      const openNotes = await postJson(agent, port, "/notes/open", { doc: `notes-${doc.name}`, text: doc.text });
      void openScan;
      void openNotes;
      const roundScan = [];
      const roundNotes = [];
      const scanReq = [];
      const scanResp = [];
      const notesReq = [];
      const notesResp = [];
      for (let r = 0; r < rounds + 1; r++) {
        const scanDoc = `scan-${doc.name}-${r}`;
        const notesDoc = `notes-${doc.name}-${r}`;
        const openS = await postJson(agent, port, "/scan/open", { doc: scanDoc, text: doc.text, start: doc.caret });
        const openN = await postJson(agent, port, "/notes/open", { doc: notesDoc, text: doc.text });
        if (r === 0) {
          void openS;
          void openN;
        }
        const sTimes = [];
        const nTimes = [];
        const sReq = [];
        const sResp = [];
        const nReq = [];
        const nResp = [];
        for (const e of editSequence(doc.text, doc.caret, steps)) {
          // Start the clock before the client's own JSON work, as the editor pays it.
          const t0 = performance.now();
          const bodyS = JSON.stringify({ doc: scanDoc, from: e.from, to: e.to, insert: e.insert });
          const s = await postJson(agent, port, "/scan/edit", JSON.parse(bodyS));
          JSON.parse(s.text);
          sTimes.push(performance.now() - t0);
          // The wire bytes the service actually moves (postJson builds its own JSON from the object).
          sReq.push(bytesOf(bodyS));
          sResp.push(s.respBytes);
          const t1 = performance.now();
          const bodyN = JSON.stringify({ doc: notesDoc, from: e.from, to: e.to, insert: e.insert });
          const n = await postJson(agent, port, "/notes/edit", JSON.parse(bodyN));
          JSON.parse(n.text);
          nTimes.push(performance.now() - t1);
          nReq.push(bytesOf(bodyN));
          nResp.push(n.respBytes);
        }
        if (r > 0) {
          roundScan.push(sTimes);
          roundNotes.push(nTimes);
          scanReq.push(...sReq);
          scanResp.push(...sResp);
          notesReq.push(...nReq);
          notesResp.push(...nResp);
        }
      }
      out.push({
        name: doc.name,
        serverBootMs: Number(bootMs.toFixed(3)),
        openScanMs: Number(openScan.ms.toFixed(3)),
        openScanReqBytes: openScan.reqBytes,
        openScanRespBytes: openScan.respBytes,
        openNotesMs: Number(openNotes.ms.toFixed(3)),
        openNotesReqBytes: openNotes.reqBytes,
        openNotesRespBytes: openNotes.respBytes,
        perKeystroke: {
          scan: summarize(roundScan),
          notes: summarize(roundNotes),
        },
        scanReqBytes: summarize([scanReq]),
        scanRespBytes: summarize([scanResp]),
        notesReqBytes: summarize([notesReq]),
        notesRespBytes: summarize([notesResp]),
      });
    }
  } finally {
    agent.destroy();
    child.kill("SIGTERM");
  }
  return out;
}

function bundleSizes() {
  const sizes = {};
  const plain = process.env.KSAV_DIST_PLAIN;
  const wasm = process.env.KSAV_DIST_WASM;
  const describe = (dir) => {
    if (!dir || !statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null;
    let total = 0;
    let js = 0;
    let wasmRaw = 0;
    for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue;
      const at = path.join(e.parentPath ?? e.path, e.name);
      const size = statSync(at).size;
      total += size;
      if (e.name.endsWith(".js")) js += size;
      if (e.name.endsWith(".wasm")) wasmRaw += size;
    }
    return { dir, totalBytes: total, jsBytes: js, wasmBytes: wasmRaw };
  };
  const plainInfo = describe(plain);
  const wasmInfo = describe(wasm);
  if (plainInfo) sizes.plain = plainInfo;
  if (wasmInfo) sizes.wasm = wasmInfo;
  const wasmCandidates = [
    path.join(ENGINE, "..", "wasm", "pkg", "ksav_wasm_bg.wasm"),
    path.join(APP, "src", "wasmpkg", "ksav_wasm_bg.wasm"),
  ];
  const wasmFile = wasmCandidates.find((f) => statSync(f, { throwIfNoEntry: false })?.isFile());
  if (wasmFile) {
    const raw = readFileSync(wasmFile);
    sizes.wasmModule = {
      path: wasmFile,
      bytes: raw.length,
      gzipBytes: gzipSync(raw).length,
    };
  }
  const engineBin = process.env.KSAV_ENGINE_BIN;
  if (engineBin && statSync(engineBin, { throwIfNoEntry: false })?.isFile()) {
    sizes.engineBinary = { path: engineBin, bytes: statSync(engineBin).size };
  }
  return sizes;
}

// A recognised checksum of the corpus text, so the findings can name exactly
// which documents were measured.
const digest = (text) => createHash("sha256").update(text).digest("hex").slice(0, 12);

async function main() {
  const docs = await corpusDocs();
  const baseline = await measureBaseline(docs, STEPS, ROUNDS);
  for (const b of baseline) {
    b.sha256_12 = digest(docs.find((d) => d.name === b.name).text);
    delete b.raw;
  }
  const result = {
    when: new Date().toISOString(),
    steps: STEPS,
    rounds: ROUNDS,
    corpus: baseline.map(({ name, why, bytes, chars, sha256_12, caret, scanNodes, notes }) => ({ name, why, bytes, chars, sha256_12, caret, scanNodes, notes })),
    baselineNode: baseline,
  };
  const withCarets = docs.map((d) => ({
    ...d,
    caret: baseline.find((b) => b.name === d.name).caret,
  }));
  if (!SKIP_ENGINE) {
    result.engineNative = await measureNative(withCarets, STEPS, ROUNDS, false);
    result.engineNativeCheck = await measureNative(withCarets, STEPS, 1, true);
    for (const row of [...result.engineNative, ...result.engineNativeCheck]) delete row.raw;
  }
  if (!SKIP_HTTP && !SKIP_ENGINE) result.plainServerHttp = await measureHttp(withCarets, STEPS, ROUNDS);
  if (!SKIP_BROWSER) {
    const { measureBrowser } = await import("./measure-browser.mjs");
    result.browser = await measureBrowser({ docs: withCarets, steps: STEPS, rounds: ROUNDS });
  }
  result.bundleSizes = bundleSizes();
  const text = JSON.stringify(result, null, 2);
  if (OUT) writeFileSync(OUT, text + "\n");
  process.stdout.write(text + "\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
