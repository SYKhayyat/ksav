// The engine's format service, for the checks that need a document converted.
//
//   const formats = await formatsFor();          // starts an engine server
//   const formats = await formatsFor(engine);    // reuses one already running
//   const { body } = await formats.fromOrg(orgText);
//   const { body } = await formats.fromDocx(docxBytes);
//
// # Why it is here
//
// `src/org.ts`, `src/docx.ts` and `src/markdown.ts` were the view's own Org
// reader, Word reader and Markdown and plain-text writers until #442. The
// conversion is the engine's `format` service now — the TypeScript copies are
// deleted, and `fileui.ts` and `exports.ts` ask this same service — so a check
// that needs a corpus document as Ksav asks the engine the question the writer's
// import asks, and measures the product's only answer.
//
// The server is `engine.mjs`'s: one per process, started by `ksav serve`, with
// the port derived from the process id. A check that already has one passes it
// in rather than starting a second.
//
// Without a release binary there is nothing to ask. Each check says so on its
// own line — `formatsFor` answers null — because skipping silently is the
// failure mode a check exists to stop.

import { engineServer } from "./engine.mjs";

/**
 * The engine's conversions, over the loopback: Org or Word in, and Org /
 * Markdown / plain text out, plus the direction of the prose.
 *
 * `engine` may be passed when the caller already started a server; otherwise one
 * is started here. Answers are the engine's own (`ok: false` carries `error`),
 * so a refusal is thrown with its sentence rather than returned as an empty
 * string a check would quietly measure.
 */
export async function formatsFor(engine) {
  const server = engine ?? (await engineServer());
  if (!server) return null;

  const ask = async (path, body) => {
    const r = await fetch(`${server.url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180_000),
    });
    return r.json();
  };

  const word = async (text, to) => {
    const answer = await ask("/format", { from: "ksav", to, text });
    if (answer.ok === false || typeof answer.text !== "string") {
      throw new Error(`format ksav → ${to}: ${answer.error ?? JSON.stringify(answer).slice(0, 200)}`);
    }
    return answer.text;
  };

  return {
    engine: server,
    stop: server.stop,

    /** Org in: the Ksav body, the direction the engine read off it, and the gaps. */
    async fromOrg(text) {
      const answer = await ask("/format", { from: "org", to: "ksav", text });
      if (answer.ok === false) {
        throw new Error(`format org → ksav: ${answer.error ?? JSON.stringify(answer).slice(0, 200)}`);
      }
      return { body: answer.body ?? answer.text ?? "", dir: answer.dir, dropped: answer.dropped ?? [] };
    },

    /** Word in: the .docx bytes go over the wire as base64 (`engine/src/docx.rs`). */
    async fromDocx(bytes) {
      const text = Buffer.from(bytes).toString("base64");
      const answer = await ask("/format", { from: "docx", to: "ksav", text });
      if (answer.ok === false) {
        throw new Error(`format docx → ksav: ${answer.error ?? JSON.stringify(answer).slice(0, 200)}`);
      }
      return { body: answer.body ?? answer.text ?? "", dir: answer.dir, dropped: answer.dropped ?? [] };
    },

    /** Ksav out to Org. */
    toOrg: (text) => word(text, "org"),
    /** Ksav out to Markdown. */
    toMarkdown: (text) => word(text, "markdown"),
    /** Ksav out to plain text. */
    toPlainText: (text) => word(text, "plaintext"),

    /** Which way the prose runs — the engine's `direction` service (#442). */
    async direction(text) {
      const answer = await ask("/direction", { text });
      if (answer.ok === false) {
        throw new Error(`direction: ${answer.error ?? JSON.stringify(answer).slice(0, 200)}`);
      }
      return answer.dir === "ltr" ? "ltr" : "rtl";
    },
  };
}
