// A stand-in for the engine's `narrowing` service in unit tests (#442).
//
// The note spans are the engine's answer now: `notesSpan` and `noteSpan` read
// it off the shelf. The node suite has no engine, so a test that asks for a
// span installs the note rows it means to ask about (`noterows.mjs`) and this
// backend answers from those installed rows, the way `fakeheadings.mjs` answers
// the heading list.

import { indexDescribes, notesIn } from "../.tmp-test/notes.mjs";
import { notesInScope } from "../.tmp-test/views.mjs";
import { headings, sectionEnd } from "../.tmp-test/headings.mjs";
import { settledEdits, stubEdits } from "./fakeedits.mjs";

function sectionNamed(doc, title) {
  const all = headings(doc);
  const h = all.find((x) => doc.slice(x.bodyFrom, x.bodyTo).trim() === title);
  return h ? { from: h.from, to: sectionEnd(doc, h, all) } : null;
}

function plain(part) {
  let out = part;
  for (let i = 0; i < 8; i += 1) {
    const next = out.replace(/#[^\s\[(]*\[([^\]]*)\]/gu, "$1");
    if (next === out) break;
    out = next;
  }
  return out.replace(/\s+/gu, " ").trim();
}

function innermostAt(rows, caret) {
  if (caret === null) return null;
  let best = null;
  for (const n of rows) {
    if (!n.hasBody || caret < n.bodyFrom || caret > n.bodyTo) continue;
    if (!best || n.depth > best.depth) best = n;
  }
  return best;
}

function piecesOf(doc, rows, scope, caret) {
  const under = scope.under ?? "all";
  const caretNote = under === "caret" ? innermostAt(rows, caret) : null;
  if (under === "caret" && !caretNote) {
    return { from: 0, to: 0, anchor: 0, title: "", kind: "notes", pieces: [], empty: true, away: true };
  }
  const pinned = (id) =>
    rows.find(
      (n) => n.hasBody && !n.deferred && doc.slice(n.from, n.bodyFrom).includes(`מזהה: "${id}"`),
    ) ?? null;
  const taken = notesInScope(rows, scope, {
    section: (title) => sectionNamed(doc, title),
    caretNote,
    pinned,
  })
    .filter((n) => n.hasBody)
    .sort((a, b) => a.bodyFrom - b.bodyFrom);
  const numbered = new Map();
  const counts = new Map();
  for (const n of rows) {
    const k = (counts.get(n.series) ?? 0) + 1;
    counts.set(n.series, k);
    numbered.set(n, k);
  }
  const pieces = [];
  for (const n of taken) {
    const last = pieces[pieces.length - 1];
    if (last && n.bodyFrom >= last.from && n.bodyTo <= last.to) continue;
    const piece = {
      from: n.bodyFrom,
      to: n.bodyTo,
      marker: n.from,
      markerTo: n.to,
      label: `${n.series} ${numbered.get(n) ?? ""}`.trim(),
    };
    if (n.deferred && n.deferred.defFrom >= 0 && n.deferred.defTo >= n.deferred.defFrom) {
      piece.def = { from: n.deferred.defFrom, to: n.deferred.defTo };
    }
    pieces.push(piece);
  }
  return pieces.length
    ? {
        from: pieces[0].from,
        to: pieces[pieces.length - 1].to,
        anchor: pieces[0].from,
        title: "",
        kind: "notes",
        pieces,
      }
    : { from: 0, to: 0, anchor: 0, title: "", kind: "notes", pieces: [], empty: true };
}

export function narrowingHandler(text, op, args = {}) {
  // Until the rows for this text have been installed, the answer is not in:
  // the view treats the question as pending rather than as an empty list.
  if (!indexDescribes(text)) throw new Error("no rows installed for this text");
  const rows = notesIn(text);
  if (op === "note") {
    const id = String(args.id ?? "");
    const hasId = (head) => {
      const at = head.indexOf("מזהה:");
      if (at < 0) return false;
      let rest = head.slice(at + "מזהה:".length).trimStart();
      if (!rest.startsWith('"')) return false;
      rest = rest.slice(1);
      return rest.startsWith(id) && rest.slice(id.length).startsWith('"');
    };
    const n = rows.find((r) => r.hasBody && !r.deferred && hasId(text.slice(r.from, r.bodyFrom)));
    if (!n) {
      return { span: { from: 0, to: 0, anchor: 0, title: "", kind: "note", gone: true } };
    }
    const words = plain(text.slice(n.bodyFrom, n.bodyTo));
    const chars = [...words];
    const title = chars.length > 32 ? `${chars.slice(0, 31).join("").trimEnd()}…` : words;
    return {
      span: {
        from: n.bodyFrom,
        to: n.bodyTo,
        anchor: n.from,
        title,
        kind: "note",
      },
    };
  }
  const scope = args.scope ?? {};
  const caret = typeof args.caret === "number" ? args.caret : null;
  return { span: piecesOf(text, rows, scope, caret) };
}

export function stubNarrowing(extra = {}) {
  return stubEdits({ ...extra, narrowing: narrowingHandler });
}

/** Let the spans asked for land on the shelf. */
export async function settleNarrowing() {
  await settledEdits();
}
