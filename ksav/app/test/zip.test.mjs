// Writing a zip: the LaTeX source export's archive (BACKENDS.md step 4).
//
// Read back with the reader Word import already trusts, so the two halves hold
// each other: a header field the writer puts in the wrong place is one the
// reader looks for in the right one.

import { check, ok } from "./harness.mjs";
import { crc32, zip } from "../.tmp-test/zip.mjs";
import { unzip } from "../.tmp-test/docx.mjs";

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
  const back = await unzip(archive);
  check(
    "every file comes back, Hebrew names included",
    [...back.keys()],
    files.map((f) => f.name),
  );
  for (const f of files) {
    check(`${f.name} comes back byte for byte`, [...(back.get(f.name) ?? [])], [...f.bytes]);
  }
  ok("the same files make the same archive", zip(files).every((b, i) => b === archive[i]));
  check("an empty archive is just the end record", zip([]).length, 22);
}
