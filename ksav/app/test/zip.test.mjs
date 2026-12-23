// Writing a zip: the LaTeX source export's archive (BACKENDS.md step 4).
//
// The archive is read back with a small stored-entry reader written here, from
// the format's own offsets, rather than with the product's reader: `src/docx.ts`
// held the only unzip in the view and it moved into the engine with the Word
// import (#442), where `engine/src/docx.rs` reads zips with tests of its own.
// The writer is still the view's (`src/zip.ts`), so its half is held here: a
// header field put in the wrong place is one an independent reader of the
// central directory looks for in the right one.

import { check, ok } from "./harness.mjs";
import { crc32, zip } from "../.tmp-test/zip.mjs";

/**
 * The entries of a stored zip, read straight off the central directory.
 *
 * Independent of the writer on purpose: it walks the end record backwards for
 * its signature, reads each central entry's name, offset, sizes and method, and
 * checks the local header's own name and data against it. Stored only, because
 * that is what `zip.ts` writes.
 */
function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("central directory ended early");
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const declared = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const localAt = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;

    const localNameLen = view.getUint16(localAt + 26, true);
    const localExtraLen = view.getUint16(localAt + 28, true);
    const localName = new TextDecoder().decode(bytes.subarray(localAt + 30, localAt + 30 + localNameLen));
    if (localName !== name) throw new Error(`local header names ${localName}, central directory ${name}`);
    const dataAt = localAt + 30 + localNameLen + localExtraLen;
    out.push({
      name,
      method,
      declared,
      bytes: [...bytes.subarray(dataAt, dataAt + size)],
    });
  }
  return out;
}

export async function run() {
  // The check value every CRC-32 implementation is held to.
  check("crc32 of 123456789 is the standard check value", crc32(new TextEncoder().encode("123456789")), 0xcbf43926);

  const encoder = new TextEncoder();
  const files = [
    { name: "document.tex", bytes: encoder.encode("\\documentclass{article}\n% שלום\n") },
    { name: "ksav.sty", bytes: encoder.encode("\\ProvidesPackage{ksav}\n") },
    { name: "תמונה.png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]) },
  ];
  const archive = zip(files);
  const back = readZip(archive);
  check(
    "every file comes back, Hebrew names included",
    back.map((e) => e.name),
    files.map((f) => f.name),
  );
  for (let i = 0; i < files.length; i++) {
    check(`${files[i].name} comes back byte for byte`, back[i].bytes, [...files[i].bytes]);
    check(`…stored, and saying how big it is`, [back[i].method, back[i].declared], [0, files[i].bytes.length]);
  }
  ok("the same files make the same archive", zip(files).every((b, i) => b === archive[i]));
  check("an empty archive is just the end record", zip([]).length, 22);
}
