// The version-one facts a `Scan` carries, in the engine `scan` service's wire
// shape (#443).
//
// The app's scanner is the wasm lexer now, and its `Scan` is built straight
// from the module's answer; there is no separate TypeScript projection of the
// facts. Tests and fixture generators still need to answer *as the engine's
// scan service would* — to build a fake engine answer, or to compare a document
// against `engine/tests/fixtures/scan-oracle.json` — so this reads the same
// version-1 object back out of a `Scan`. It lives with the tools because only
// fixtures and tests use it.

/** The version-1 service facts of a scan. */
export function serviceOf(scan) {
  return {
    version: 1,
    text_length: scan.text.length,
    delims: scan.delims,
    comments: scan.recoveryComments,
    strictComments: scan.comments,
    raws: scan.raws,
    strings: scan.strings,
    contentGroups: scan.contentGroups,
    closes: [...scan.closes],
    heads: scan.nodes.map((n) => ({
      from: n.from,
      nameFrom: n.nameFrom,
      nameTo: n.nameTo,
      hash: n.hash,
      ctx: n.ctx,
    })),
    frames: scan.frames,
  };
}
