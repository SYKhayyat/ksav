// The rules the engine's `notes` service reads notes by (#238).
//
// The engine walks Typst's syntax tree and holds the index edit by edit, but
// which commands are notes is this app's list (`note-commands.ts`, fenced
// against the prelude and the registry), and which channel a note prints in is
// `channels.seriesOf`. So the rules are built here, from those, and
// `tools/emit-note-oracle.mjs` writes them into the engine's
// `assets/note-rules.json`, which the engine reads by when a request sends
// none: Emacs and the CLI have no copy of this list. There is still one list of
// each, and a caller with rules of its own can still send them.

import { bothSpellings } from "./engine.gen";
import { DEFAULT_CHANNEL, TIER_CHANNELS } from "./channels";
import {
  DEFAULT_NOTE_KIND,
  DEFER_BODY_COMMANDS,
  DEFER_REF_COMMANDS,
  NOTE_BODY_COMMANDS,
} from "./note-commands";

/** `noteindex::Rules` in the engine, field for field. */
export interface NoteIndexRules {
  body: string[];
  refs: Record<string, string>;
  defs: string[];
  nameParams: string[];
  kindParams: string[];
  channelParams: string[];
  stream: string[];
  fixed: Record<string, string>;
  defaultSeries: string;
}

/** Commands whose own name says which stream they write into. */
const NAMED_STREAMS: ReadonlyArray<readonly [string, string]> = [
  ["הערת_מקור", "מקורות"],
  ["הערת_תוכן", "תוכן"],
];

function isEnglish(name: string): boolean {
  return /^[A-Za-z]/.test(name);
}

export function noteIndexRules(): NoteIndexRules {
  const fixed: Record<string, string> = {};
  // Tiers first, so a named stream wins where both would claim a name, as in
  // `seriesOf`.
  for (const tier of TIER_CHANNELS) for (const n of bothSpellings(tier)) fixed[n] = tier;
  for (const [he, stream] of NAMED_STREAMS) for (const n of bothSpellings(he)) fixed[n] = stream;
  const refs: Record<string, string> = {};
  for (const r of DEFER_REF_COMMANDS) {
    refs[r] = isEnglish(r) ? DEFAULT_NOTE_KIND.en : DEFAULT_NOTE_KIND.he;
  }
  return {
    body: [...NOTE_BODY_COMMANDS],
    refs,
    defs: [...DEFER_BODY_COMMANDS],
    nameParams: ["שם", "name"],
    kindParams: ["סוג", "kind"],
    channelParams: ["ערוץ", "channel"],
    stream: [...bothSpellings("הערה_זרם")],
    fixed,
    defaultSeries: DEFAULT_CHANNEL,
  };
}

/** One request to the `notes` service: open, edit or close a document. */
export interface NotesRequest {
  /** Any key that names the document for as long as it is open. */
  doc: string;
  /** The whole text: opens the document, or starts it over. */
  text?: string;
  /** With the first `text`, else the app's own (`note-rules.json`); kept after. */
  rules?: NoteIndexRules;
  /** One change, in the UTF-16 offsets CodeMirror gives. */
  edit?: { from: number; to: number; insert: string };
  /** Forget the document. */
  close?: boolean;
}

/** A note as the engine reports it: `NoteSpan` without `text`, which the
 *  caller slices out of its own document. */
export interface NoteRowWire {
  from: number;
  to: number;
  bodyFrom: number;
  bodyTo: number;
  hasBody: boolean;
  command: string;
  depth: number;
  series: string;
  deferred: { name: string; defFrom: number; defTo: number } | null;
}

/**
 * A whole answer: the opening answer, and the fallback after an edit that
 * could not be answered as changed rows.
 */
export interface NotesWhole {
  /** The document's length in UTF-16, for the caller to check it agrees. */
  length: number;
  notes: NoteRowWire[];
  /** What Typst reparsed for the last edit. */
  reparsed?: { from: number; to: number };
}

/**
 * An edit's answer: **changed rows only** (#443).
 *
 * The caller keeps its rows before `from`, replaces `removed` of them from
 * `from` on with `inserted`, and shifts every row after that stretch by the
 * text's length change.
 */
export interface NotesDelta {
  length: number;
  /** First row replaced, in the rows the last answer described. */
  from: number;
  /** How many rows from `from` on are replaced. */
  removed: number;
  /** The new rows for that stretch, in the new text's UTF-16 offsets. */
  inserted: NoteRowWire[];
  reparsed?: { from: number; to: number };
}

export type NotesAnswer = NotesWhole | NotesDelta;
