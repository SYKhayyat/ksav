// Decompression that cannot be talked into allocating a gigabyte.
//
// One route in this application still inflates bytes from somebody else: the
// `#ksav=…` fragment of a link a stranger sent. It used to use
// `DecompressionStream` straight into `new Response(stream)`, which reads to the
// end and buffers whatever came out — and deflate's ratio is bounded only by its
// window, so the *input* decided how much memory the application allocated.
//
// A tab that dies with no message, or a desktop process that disappears, is not a
// failure anybody can report. This file is the fence on the ceiling, and it is
// deliberately built out of real deflate rather than a mock: the defect was in
// the interaction with the platform's decompressor, and a stub would have agreed
// with whatever the code believed.
//
// The other route — a `.docx` the writer imported — moved into the engine with
// the rest of the format conversion (#442). The zip reader that inflates it
// counts its own bytes against the same ceiling now, and its end-to-end tests
// live beside it (`engine/src/docx.rs`, `the_ceiling_refuses_a_bomb_…` and
// friends); `src/docx.ts` is deleted.

import { check, ok } from "./harness.mjs";
import { inflateBounded, inflateOrNull, tooBig, show, SHARE_CEILING } from "../.tmp-test/decompress.mjs";

/** Raw deflate, the way the application compresses. */
async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function run() {
  // ------------------------------------------------------------ the sentence
  {
    ok("a refusal says how big it would have been", tooBig("“x”", 3 * 1024 * 1024, 1024 * 1024).includes("3.0 MB"));
    ok("…and what the ceiling is", tooBig("“x”", 3 * 1024 * 1024, 1024 * 1024).includes("1.0 MB"));
    check("bytes are shown the way a writer would say them", show(1468006), "1.4 MB");
  }

  // ------------------------------------------------ the control that counts
  {
    // 40 MB of one byte compresses to a few tens of kilobytes. Nothing in this
    // file's own numbers is large; the *output* is, which is the whole point.
    const bomb = await deflate(new Uint8Array(40 * 1024 * 1024));
    ok("the fixture compresses small enough to be a plausible file", bomb.length < 200 * 1024, `${bomb.length} bytes`);

    let said = "";
    try {
      await inflateBounded(bomb, { entry: 1024 * 1024 }, "“bomb”");
    } catch (e) {
      said = String(e?.message ?? e);
    }
    ok("a bomb is refused rather than inflated", said.includes("would decompress to"), said);
    ok("…and the sentence names the entry", said.includes("bomb"), said);
    // The number in the sentence is the count at the moment of crossing, not the
    // size of the finished output — which is how this assertion tells "stopped
    // early" from "measured afterwards". A version that inflated first and
    // measured second would say 40 MB here.
    const reported = /would decompress to ([\d.]+) MB/u.exec(said)?.[1];
    ok("…and it stopped early, rather than measuring afterwards", Number(reported) < 4, said);
  }

  {
    // A ceiling is not the same thing as a refusal of everything: the ordinary
    // path has to keep working, or the fix broke links.
    const text = new TextEncoder().encode("<w:document/>".repeat(1000));
    const out = await inflateBounded(await deflate(text), { entry: 1024 * 1024 }, "“small”");
    check("an ordinary entry comes back byte for byte", out.length, text.length);
    ok("…and is quiet", out[0] === text[0]);
    check("inflateOrNull gives null rather than throwing", await inflateOrNull(
      await deflate(new Uint8Array(8 * 1024 * 1024)),
      { entry: 1024 },
      "“big”",
    ), null);
  }

  // ------------------------------------------ the numbers this file rests on
  {
    // The ceilings are chosen, not measured, so they are stated: a link is a URL
    // a browser and a chat client carry — a couple of megabytes — and 96 MB of
    // document out of that is far past anything a writer would paste. A test that
    // only asserted "there is a number" would pass with the number set to 1 KB
    // and break every link.
    ok("the share ceiling leaves room for a real document", SHARE_CEILING.entry >= 16 * 1024 * 1024, `${SHARE_CEILING.entry}`);
    ok("…and is not unbounded", SHARE_CEILING.total <= 512 * 1024 * 1024, `${SHARE_CEILING.total}`);
  }
}
