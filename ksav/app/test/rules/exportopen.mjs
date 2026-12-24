// The three package exports opened in programs that are not ksav (#482).
//
//   node test/rules/exportopen.mjs
//
// # Why
//
// `model/docx.rs`, `model/odt.rs` and `model/epub.rs` were written from the
// OOXML, ODF and EPUB 3 specs and checked by reading their own zip back. No
// writer in this repository had seen the bytes come out and no reader outside
// it had opened them: a package that passes this repository's own zip reader
// can still be one LibreOffice refuses or epubcheck rejects.
//
// # What it does
//
// One sample document — Hebrew, with a heading, marks, a footnote, lists, a
// table and an embedded image — is exported by the engine's `POST /docx`,
// `/odt` and `/epub` services, and the bytes are handed to the programs that
// are installed on this machine:
//
//   - `libreoffice` (or `soffice`) opens the .docx and the .odt and converts
//     each to text: a package it cannot open leaves no text, or text that has
//     lost the Hebrew the writer wrote;
//   - `epubcheck` checks the .epub against EPUB 3 and leaves non-zero on an
//     error.
//
// # When a program is missing
//
// With neither program on PATH there is nothing here that can open the
// packages, and the check says so in one loud line and leaves with code 2: it
// measured nothing, and a green run that measured nothing is the failure mode
// this check exists to stop. With only one of the two, the packages that one
// can open are checked and the others are named as not checked.
//
// It needs the release engine binary (`cargo build --release` in ksav/engine),
// the same as `exports.mjs` and `wordimport.mjs`.

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { engineServer } from "./engine.mjs";
import { judge } from "./expected.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** `ksav/app` */
const APP = path.resolve(HERE, "../..");
const OUT = path.join(APP, ".tmp-test", "exportopen");

/** A 1×1 PNG, so the package carries a real image part. */
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==";

// The sample holds one of everything the model writes as a package part: a
// heading per chapter, the marks, a note, the three lists, a header row in a
// table, an anchor and a reference across chapters, and an image.
const SAMPLE = `#כותרת1[פרק ראשון]

שלום עולם עם #הדגשה[מודגש], #נטוי[נטוי] ו#הערה[הערת שוליים] וסוף & < סימן.

#רשימה(פריט[אחד], פריט[שניים])

#ממוספרת(התחלה: 3, פריט[ראשון], פריט[שני])

#ממוספרת_עברית(פריט[א], פריט[ב])

#טבלה(עמודות: 2, כותרת_תא[א], כותרת_תא[ב], תא[ג], תא[ד])

#תמונה("pixel.png", רוחב: 40%)

#כותרת1[פרק שני]

#סמן("יסוד") וטקסט עם #הפניה("יסוד") ועוד מילים.
`;

/** Whether a program is on PATH (spawnSync reports a missing one as an error, not a throw). */
function onPath(bin, args = ["--version"]) {
  try {
    return spawnSync(bin, args, { stdio: "ignore", timeout: 60_000 }).status === 0;
  } catch {
    return false;
  }
}

/** Ask the engine for one export; base64 in the answer, bytes here. */
async function exportBytes(engine, route, field) {
  const answer = await fetch(`${engine.url}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text: SAMPLE,
      dir: "rtl",
      title: "בדיקת ייצוא",
      author: "המחבר",
      assets: [{ name: "pixel.png", data: PNG }],
    }),
    signal: AbortSignal.timeout(180_000),
  }).then((r) => r.json());
  if (answer.ok === false || typeof answer[field] !== "string") {
    throw new Error(`${route}: ${answer.error ?? JSON.stringify(answer).slice(0, 200)}`);
  }
  return Buffer.from(answer[field], "base64");
}

/**
 * Open a package with LibreOffice and convert it to text.
 * Returns the text it wrote, or `null` when it wrote none.
 */
function libreofficeText(bin, file, outdir) {
  mkdirSync(outdir, { recursive: true });
  // A profile of its own: a LibreOffice the writer already has open holds the
  // default profile lock, and the headless run would never start.
  const profile = path.join(outdir, "profile");
  const run = spawnSync(
    bin,
    [
      `-env:UserInstallation=${pathToFileURL(profile).href}`,
      "--headless",
      "--norestore",
      "--convert-to",
      "txt:Text (encoded):UTF8",
      "--outdir",
      outdir,
      file,
    ],
    { encoding: "utf8", timeout: 180_000 },
  );
  const produced = path.join(outdir, path.basename(file).replace(/\.[^.]+$/u, ".txt"));
  try {
    const text = readFileSync(produced, "utf8");
    if (!text.trim()) {
      console.log(`      LibreOffice wrote an empty text for ${path.basename(file)}: ${run.stdout ?? ""}${run.stderr ?? ""}`);
      return null;
    }
    return text;
  } catch {
    console.log(`      LibreOffice opened no ${path.basename(file)}: ${(run.stdout ?? "") + (run.stderr ?? "")}`.trim());
    return null;
  }
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });

  const office = onPath("libreoffice") ? "libreoffice" : onPath("soffice") ? "soffice" : null;
  const epubcheck = onPath("epubcheck");
  if (!office && !epubcheck) {
    console.log(
      "✗ exportopen: skipped — neither libreoffice nor epubcheck is on PATH, so nothing opened the packages",
    );
    process.exit(2);
  }

  const engine = await engineServer();
  if (!engine) {
    console.log("✗ exportopen: no ksav release binary (cargo build --release in ksav/engine)");
    process.exit(1);
  }

  const results = [];
  const record = (id, ok, detail) => {
    results.push({ id, ok, detail });
    if (ok) console.log(`  ✓ ${id}`);
  };

  const docx = await exportBytes(engine, "/docx", "docx_base64");
  const odt = await exportBytes(engine, "/odt", "odt_base64");
  const epub = await exportBytes(engine, "/epub", "epub_base64");
  const docxFile = path.join(OUT, "sample.docx");
  const odtFile = path.join(OUT, "sample.odt");
  const epubFile = path.join(OUT, "sample.epub");
  writeFileSync(docxFile, docx);
  writeFileSync(odtFile, odt);
  writeFileSync(epubFile, epub);

  if (office) {
    for (const [what, file] of [
      ["the docx opens in LibreOffice", docxFile],
      ["the odt opens in LibreOffice", odtFile],
    ]) {
      const text = libreofficeText(office, file, path.join(OUT, path.basename(file, path.extname(file))));
      const kept = text !== null && text.includes("שלום עולם") && text.includes("הערת שוליים");
      record(`exportopen · ${what}`, kept, text === null ? "LibreOffice wrote no text" : "the text lost words the writer wrote");
    }
  } else {
    console.log("  — exportopen · the docx and the odt are not checked: libreoffice is not on PATH");
  }

  if (epubcheck) {
    const run = spawnSync("epubcheck", [epubFile], { encoding: "utf8", timeout: 180_000 });
    const output = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim();
    record("exportopen · the epub passes epubcheck", run.status === 0, output.split("\n").slice(-6).join(" | "));
  } else {
    console.log("  — exportopen · the epub is not checked: epubcheck is not on PATH");
  }

  engine.stop();
  process.exit(judge("exportopen", results, { complete: true }) ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
