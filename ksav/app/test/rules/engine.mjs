// One engine server for a check's lifetime.
//
//   const engine = await engineServer();      // null when there is no binary
//   if (engine) { await fetch(`${engine.url}/scan`, …); engine.stop(); }
//
// Extracted when a second check needed it (#372): the port comes from the process
// id so two runs on one machine do not collide, `KSAV_SCAN_URL` points a check at
// a server somebody is already running, and a missing release binary is `null`
// rather than a failure — a shell that cannot build the engine cannot measure
// this, and a check that fails for that reason names the wrong thing.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { takeHeavy } from "./budget.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** `ksav/app` */
export const APP = path.resolve(HERE, "../..");
/** `ksav/` */
export const KSAV = path.resolve(APP, "..");

/** The release binary, wherever this machine built it (`ksav.exe` on Windows). */
export function engineBinary() {
  const exe = process.platform === "win32" ? ".exe" : "";
  const explicit = process.env.KSAV_ENGINE_BIN;
  if (explicit && existsSync(explicit)) return explicit;
  const target = process.env.CARGO_TARGET_DIR;
  const candidates = [
    ...(target ? [path.join(target, "release", `ksav${exe}`)] : []),
    path.join(KSAV, "engine/target/release", `ksav${exe}`),
  ];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  return null;
}

/** A `/scan`-speaking server, or null. */
export async function engineServer() {
  if (process.env.KSAV_SCAN_URL) return { url: process.env.KSAV_SCAN_URL, stop: () => {} };
  const bin = engineBinary();
  if (!bin) return null;
  // One engine run at a time on this machine (`rules/budget.mjs`): a layout is CPU
  // the browser fences need, and two at once is how a 10 s click became a flake.
  const unlock = await takeHeavy({ what: "the engine binary" });
  const port = 7900 + (process.pid % 100);
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(bin, ["serve", `127.0.0.1:${port}`], { stdio: "ignore" });
  const stop = () => {
    child.kill();
    unlock();
  };
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${url}/commands`, { signal: AbortSignal.timeout(1000) });
      if (r.ok) return { url, stop };
    } catch {
      /* silent: the server has not bound its port yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  stop();
  return null;
}
