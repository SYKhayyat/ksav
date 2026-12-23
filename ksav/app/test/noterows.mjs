// Rows for the engine's note index, as a test writes them.
//
// `notesIn` answers with the engine's rows, which `indexmirror.ts` installs by
// text (#238, #443). The node suite has no engine, so a test that asks about
// notes installs the rows it means to ask about: `inline` and `deferred` build
// one row's offsets from the document and the marker and body the test names,
// and `install` puts them in the one slot `notesIn` reads. Nothing here reads
// markup — what is a note is the engine's rule, tested in
// `engine/tests/note_oracle.rs` and `noteindex.rs`.

import { installIndex } from "../.tmp-test/notes.mjs";

/** Where `marker` points: an offset, or the marker nearest before the body (from `after`). */
function locate(doc, marker, body, after) {
  if (typeof marker === "number") return marker;
  const start = after ?? 0;
  if (body !== null && body !== "") {
    for (let bodyAt = doc.indexOf(body, start); bodyAt >= 0; bodyAt = doc.indexOf(body, bodyAt + 1)) {
      const from = doc.lastIndexOf(marker, bodyAt);
      if (from >= start && from + marker.length <= bodyAt) return from;
    }
  }
  const from = doc.indexOf(marker, start);
  if (from < 0) throw new Error(`no ${JSON.stringify(marker)} in the document`);
  return from;
}

/**
 * One inline note whose marker is `marker` and whose body is `body`.
 *
 * `marker` is the call's `#` and name (`#הערה[`), or the offset of its `#`.
 * `body === null` is a marker with no prose yet. `unclosed` is a note still
 * being typed: the body runs to the end of the document and so does the note,
 * as the engine reports it. `after` says which occurrence of the marker, for a
 * document that writes the same call twice with no body to find it by.
 */
export function inline(doc, marker, body, { command = "הערה", depth = 0, series = "הערה", unclosed = false, after } = {}) {
  const from = locate(doc, marker, body, after);
  if (body === null) {
    const to = doc.indexOf("]", from) + 1;
    return { from, to, bodyFrom: to, bodyTo: to, hasBody: false, command, depth, series, deferred: null };
  }
  let bodyFrom;
  if (body === "") bodyFrom = doc.indexOf("[", from) + 1;
  else bodyFrom = doc.indexOf(body, from + (typeof marker === "string" ? marker.length : 0));
  if (bodyFrom < 0) throw new Error(`no body ${JSON.stringify(body)} after ${from}`);
  const bodyTo = unclosed ? doc.length : bodyFrom + body.length;
  return {
    from,
    to: unclosed ? doc.length : bodyTo + 1,
    bodyFrom,
    bodyTo,
    hasBody: true,
    command,
    depth,
    series,
    deferred: null,
  };
}

/**
 * One deferred note: its marker at `marker`, its prose in the definition `def`
 * when the test gives one (and the definition's body `body` inside it).
 */
export function deferred(doc, marker, { name, command = "הערה", depth = 0, series = "הערה", def = null, body = null } = {}) {
  const from = locate(doc, marker, null, undefined);
  const to = from + (typeof marker === "number" ? 1 : marker.length);
  let bodyFrom = to;
  let bodyTo = to;
  let hasBody = false;
  let defFrom = -1;
  let defTo = -1;
  if (def !== null) {
    defFrom = doc.indexOf(def);
    if (defFrom < 0) throw new Error(`no definition ${JSON.stringify(def)}`);
    defTo = defFrom + def.length;
    if (body !== null) {
      bodyFrom = doc.indexOf(body, defFrom);
      if (bodyFrom < 0) throw new Error(`no body ${JSON.stringify(body)} in the definition`);
      bodyTo = bodyFrom + body.length;
      hasBody = true;
    } else {
      bodyFrom = defTo;
      bodyTo = defTo;
    }
  }
  return {
    from,
    to,
    bodyFrom,
    bodyTo,
    hasBody,
    command,
    depth,
    series,
    deferred: { name, defFrom, defTo },
  };
}

/**
 * Rows moved across a plain insertion of prose — the shift `notes.ts::shiftIndex`
 * makes for a keystroke the engine has not answered yet. Returns bare rows:
 * `install` fills their prose from the text they are installed for.
 */
export function carried(rows, at, insert) {
  const delta = insert.length;
  const right = (p) => (p >= at ? p + delta : p);
  const left = (p) => (p > at ? p + delta : p);
  return rows.map(({ text: _text, ...r }) => ({
    ...r,
    from: right(r.from),
    to: left(r.to),
    bodyFrom: left(r.bodyFrom),
    bodyTo: r.hasBody ? right(r.bodyTo) : left(r.bodyTo),
    deferred: r.deferred && {
      ...r.deferred,
      defFrom: r.deferred.defFrom < 0 ? -1 : right(r.deferred.defFrom),
      defTo: r.deferred.defTo < 0 ? -1 : left(r.deferred.defTo),
    },
  }));
}

/**
 * Install these rows for `doc`, filling each row's prose the way the mirror
 * does, so every `notesIn(doc)` — and everything in `notes.ts` built on it —
 * reads the engine's answer a test is describing. Returns the rows.
 */
export function install(doc, rows) {
  const filled = rows.map((r) => ({ ...r, text: r.hasBody ? doc.slice(r.bodyFrom, r.bodyTo) : "" }));
  installIndex(doc, filled);
  return filled;
}
