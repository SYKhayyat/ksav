// UAT — what comes out on paper and in files (uatprint).
//
//   node test/rules/uat-uatprint.mjs            all of it
//   node test/rules/uat-uatprint.mjs <filter>   the results whose id contains it
//
// Drives the real app with headless Chromium (KSAV_DEV_URL points it at a
// served build, as noteswriter.mjs does) and the engine's own export services
// through the same HTTP wire the app uses. Every check is a repro for a bug
// found by using the app: the engine checks stay red until the engine writes
// the output the writer wrote, and the app checks stand on fixes in
// ksav/app/src.

import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { openApp } from "../pageserve.mjs";
import { fileMenu, openWindow } from "./window.mjs";

const FILTER = process.argv[2] ?? "";
const results = [];
const record = (id, ok, detail = "") => {
  if (FILTER && !id.includes(FILTER)) return;
  results.push({ id: `uat-uatprint · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} uat-uatprint · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

const engineUrl = () => (process.env.KSAV_SCAN_URL ?? "http://127.0.0.1:7905").replace(/\/$/, "");
const post = async (route, body) => {
  const r = await fetch(engineUrl() + route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return r.json();
};

const PICK_FILE = () => {
  window.showOpenFilePicker = async () => [
    {
      kind: "file",
      get name() {
        return window.__pick.name;
      },
      getFile: async () => new File([new Uint8Array(window.__pick.bytes)], window.__pick.name),
      queryPermission: async () => "granted",
      requestPermission: async () => "granted",
      isSameEntry: async (o) => o?.name === window.__pick.name,
    },
  ];
};
const SAVE_STUB = () => {
  window.__saved = [];
  window.showSaveFilePicker = async (opts) => ({
    createWritable: async () => {
      let buf = null;
      return {
        write: async (b) => {
          buf = b;
        },
        close: async () => {
          window.__saved.push({ name: opts.suggestedName, bytes: Array.from(buf) });
        },
      };
    },
  });
};

/** The app: the dev/preview server named in KSAV_DEV_URL, or the built one. */
async function testApp() {
  const dev = (process.env.KSAV_DEV_URL ?? "").trim();
  if (!dev) return openApp({ wait: 1500 });
  const b = await chromium.launch({
    executablePath: process.env.KSAV_CHROMIUM,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  return { browser: b, origin: dev, close: () => b.close().catch(() => {}) };
}

async function openDoc(page, doc) {
  await page.evaluate((d) => {
    window.__pick = { name: d.name, bytes: [...new TextEncoder().encode(d.text)] };
  }, doc);
  await fileMenu(page, "open");
  await page.waitForFunction(
    (needle) => [...document.querySelectorAll("[data-pane] .cm-content")].some((c) => (c.textContent ?? "").includes(needle)),
    doc.needle,
    { timeout: 20_000 },
  );
  await page.waitForTimeout(1200);
}

async function exportOf(page, action, wait = 4000) {
  await page.evaluate(() => {
    window.__saved = [];
  });
  await fileMenu(page, action);
  await page.waitForFunction(() => window.__saved.length > 0, null, { timeout: wait }).catch(() => {});
  const saved = await page.evaluate(() => window.__saved);
  const status = await page.evaluate(() => document.getElementById("status")?.textContent?.trim() ?? "");
  return { file: saved[0] ? { name: saved[0].name, bytes: Buffer.from(saved[0].bytes) } : null, status };
}

/** Read a zip entry as text (stored or deflate), without a dependency. */
async function zipEntry(bytes, name) {
  const { inflateRawSync } = await import("node:zlib");
  const buf = Buffer.from(bytes);
  const at = buf.lastIndexOf(Buffer.from("PK\x05\x06"));
  if (at < 0) return null;
  const count = buf.readUInt16LE(at + 10);
  let p = buf.readUInt32LE(at + 16);
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const entry = buf.toString("utf8", p + 46, p + 46 + nlen);
    if (entry === name) {
      const lnlen = buf.readUInt16LE(local + 26);
      const lelen = buf.readUInt16LE(local + 28);
      const data = buf.subarray(local + 30 + lnlen + lelen, local + 30 + lnlen + lelen + csize);
      return (method === 0 ? data : inflateRawSync(data)).toString("utf8");
    }
    p += 46 + nlen + elen + clen;
  }
  return null;
}

async function main() {
  // ---------------------------------------------------------------- engine
  // The engine's formats, straight from the service the app asks.

  // 1. HTML: `#מקביל` is lost — the grid is ignored and the page has neither side.
  {
    const body = `לפני\n\n#מקביל(פריסה: "עמודים", עיגון: "בלוקים")[צד א][צד ב]\n\nאחרי`;
    const j = await post("/compile", { body, dir: "rtl", format: "html" });
    const html = j.html ?? "";
    record(
      "html · a parallel text keeps both sides",
      html.includes("צד א") && html.includes("צד ב"),
      `HTML body is missing the parallel text (diagnostics: ${(j.diagnostics ?? []).map((d) => d.message.split("\n")[0]).join("; ")})`,
    );
  }

  // 2. HTML: a side-note section is laid out with a grid the HTML backend drops,
  //    and the whole body comes out empty.
  {
    const body = `#עם_הערות_צד[טקסט עם #הערת_גיליון[הערת צד].]`;
    const j = await post("/compile", { body, dir: "rtl", format: "html" });
    const html = j.html ?? "";
    record(
      "html · a side-note section keeps its text",
      html.includes("הערת צד") && html.includes("טקסט"),
      `HTML body is empty or lost the side note (${html.length} bytes)`,
    );
  }

  // 3. HTML: `#תוכן` is written out as a code block containing the word "תוכן".
  {
    const body = `#תוכן\n\n#כותרת1[פרק א]\n\nטקסט`;
    const j = await post("/compile", { body, dir: "rtl", format: "html" });
    const html = j.html ?? "";
    record(
      "html · the table of contents is a contents list, not a code block",
      !html.includes('<code data-lang="typc">תוכן</code>') && /<ol\b|<ul\b/.test(html),
      "the table of contents came out as a code block",
    );
  }

  // 4. Markdown and Org: a note with a second paragraph lets the rest of the
  //    note fall out of the footnote definition (no continuation indent).
  for (const to of ["markdown", "org"]) {
    const body = `א#הערה[פסקה ראשונה\n#מעבר_פסקה\nפסקה שניה]. ב`;
    const j = await post("/format", { text: body, from: "ksav", to });
    const out = j.text ?? "";
    const mark = to === "markdown" ? "[^1]:" : "[fn:1]";
    const lines = out.split("\n");
    const at = lines.findIndex((l) => l.startsWith(mark));
    const after = at < 0 ? [] : lines.slice(at + 1);
    // The second paragraph is still inside the note: in Markdown/Org a footnote
    // definition's continuation paragraph has to be indented (or prefixed).
    const second = after.findIndex((l) => l.includes("פסקה שניה"));
    const glued = second >= 0 && /^\s{2,}/.test(after[second]);
    record(
      `${to} · a second paragraph stays inside the note`,
      second >= 0 && glued,
      `the note definition ends at the first blank line: ${JSON.stringify(lines.slice(at, at + 6))}`,
    );
  }

  // 5. A sidenote outside a side column falls back to a footnote — and prints
  //    two markers for one note ("א" and "1").
  {
    const body = `טקסט#הערת_גיליון[הערת גיליון] ועוד.`;
    const j = await post("/compile", { body, dir: "rtl", want_text: true });
    const line = (j.pages_text?.[0] ?? []).map((l) => l.text).find((t) => t.includes("ועוד")) ?? "";
    record(
      "pdf · an orphan sidenote has one marker, not two",
      !/א\s*1/.test(line) && !/1\s*א/.test(line),
      `the body line printed both markers: ${JSON.stringify(line)}`,
    );
  }

  // 6. Format: an include part sent with the document is ignored by the text
  //    writers; the command name vanishes and the part's name prints as text.
  {
    const j = await post("/format", {
      text: `לפני\n\n#כלול("chapter")\n\nאחרי`,
      from: "ksav",
      to: "markdown",
      parts: { chapter: "תוכן הפרק" },
    });
    const out = j.text ?? "";
    record(
      "markdown · an included part is expanded",
      out.includes("תוכן הפרק") && !out.includes('"chapter"'),
      `the included part was dropped: ${JSON.stringify(out)}`,
    );
  }

  // ---------------------------------------------------------------- app
  // Real clicks in the app and the files they save.

  let app;
  try {
    app = await testApp();
  } catch (e) {
    record("app · the app opened", false, String(e).slice(0, 200));
    app = null;
  }
  if (app && app.skip) {
    record("app · the app opened", false, `no app: ${app.skip}`);
    app = null;
  }
  if (app) {
    const win = await openWindow(app, { width: 1440, height: 900, init: [PICK_FILE, SAVE_STUB] });
    const { page, errors } = win;
    try {
      // 7. Word, ODT and EPUB: a custom command defined by the document must
      //    not come out as raw `#command[...]` markup in the package.
      const custom = JSON.stringify({
        format: "ksav-document",
        version: 1,
        title: "Custom",
        body: `טקסט עם #דגש[מודגש] ועוד.`,
        customCommands: `#let דגש(x) = strong(x)`,
        config: { dir: "rtl", title: "Custom" },
      });
      await openDoc(page, { name: "custom.ksav", text: custom, needle: "מודגש" });
      for (const [action, entry] of [
        ["exportWord", "word/document.xml"],
        ["exportOdt", "content.xml"],
        ["exportEpub", "OEBPS/text/chapter1.xhtml"],
      ]) {
        const { file, status } = await exportOf(page, action);
        const xml = file ? await zipEntry(file.bytes, entry) : null;
        record(
          `app · ${action} · a custom command is not raw markup`,
          xml !== null && !/#דגש\[/.test(xml) && xml.includes("מודגש"),
          `${file?.name ?? action + " saved nothing"} ${xml === null ? "(no entry " + entry + ")" : "#דגש[ kept raw"} — ${status}`,
        );
      }

      // 8. HTML: a parallel text the HTML backend cannot lay out must fall back
      //    to page images and say so, not save a file with the text missing.
      const parallel = JSON.stringify({
        format: "ksav-document",
        version: 1,
        title: "Parallel",
        body: `לפני\n\n#מקביל(פריסה: "עמודים", עיגון: "בלוקים")[צד א][צד ב]\n\nאחרי`,
        config: { dir: "rtl", title: "Parallel" },
      });
      await openDoc(page, { name: "parallel.ksav", text: parallel, needle: "צד א" });
      const { file, status } = await exportOf(page, "exportHtml", 8000);
      const html = file ? file.bytes.toString("utf8") : "";
      const kept = html.includes("צד א") && html.includes("צד ב");
      const pictured = /class="page"/.test(html) && /<svg\b/.test(html);
      record(
        "app · exportHtml · a parallel text is not silently dropped",
        kept || (pictured && /page images|תמונות עמוד/.test(status)),
        `${file?.name ?? "nothing saved"}: parallel absent and no page-image fallback — ${status}`,
      );
    } finally {
      await win.close();
    }
    if (errors.length) record("app · no page errors while exporting", false, errors.join(" | "));
  }
  if (app) await app.close();

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
