// The document store — many named documents, each with its own assets.
//
// Ksav used to hold exactly one document, in a single localStorage key, with no
// title: "Open" replaced whatever you were writing and there was no way back.
// That is a hard wall for anyone with more than one thing to write, so this
// module owns a library instead: a list of documents, each with a title, a body,
// and the images and fonts it uses.
//
// Storage layout:
//
//   IndexedDB `docs`     → {id, title, body, assets, updated}  — one document
//   IndexedDB `history`  → {docId, snapshots: [{t, body}]}     — per document
//   localStorage
//     ksav.library       → [{id, title, updated, fileName?}]   — the index
//     ksav.currentDoc    → the id of the open document
//
// Documents live in IndexedDB, not localStorage. `localStorage` gives a page
// about five megabytes in total and throws when it fills, and Ksav filled it
// routinely: one 4 MB image is 5.3 MB once base64-encoded, and the history was
// eighty whole copies of the document under a single key. See `store.ts` for the
// full account.
//
// The *index* stays in localStorage on purpose. It is a few hundred bytes per
// document, and menus need it synchronously while they are being built; it is
// a cache, and `init` rebuilds it from IndexedDB whenever it goes missing or
// disagrees, so it can never become the authority on what exists.

import { settings, settingsPageSetup, ownPageSetup, readPageSetup } from "./settings";
import * as runtime from "./runtime";
import type { PageSetup } from "./settings";
import * as store from "./store";
import { ASSETS, DOCS, HISTORY, StorageFullError } from "./store";

export { StorageFullError };

/**
 * Raised when the stored record moved since this window last read or wrote it.
 *
 * Two browser windows on one library keep their own in-memory copies and their
 * own save timers. Without a token on the record, the later save wrote the whole
 * record over the earlier one and the writer's work in the other window was
 * gone with no error at all. The save path refuses the write instead; the
 * failure banner names it, and the text stays in the editor and in the rescue.
 */
export class StorageConflictError extends Error {
  constructor() {
    super("the document was changed in another window");
    this.name = "StorageConflictError";
  }
}

/**
 * Which window a record was last written by, and which revision this window has
 * seen. Module-level because every write to `docs` goes through this file.
 */
const WRITER = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const seenRev = new Map<string, number>();

export interface DocAsset {
  /** The name the document refers to, e.g. "logo.png". */
  name: string;
  /**
   * base64, optionally with a `data:` URL prefix.
   *
   * Always present in memory and on a `.ksav` file. **Absent in the stored
   * record** for a valid payload, where the bytes live in the `assets` store
   * under `hash` — see `fileAssets`. An undecodable payload stays inline so a
   * later diagnostic or export does not erase it. Empty here means the blob has
   * gone missing, which is a diagnostic rather than a reason to drop the asset.
   */
  data: string;
  kind: "image" | "font";
  /**
   * The SHA-256 content digest the bytes are filed under. Written by
   * `fileAssets`, read by `hydrateAssets`, and absent from anything a v2 record
   * ever stored. Older records are still readable: their old key retrieves the
   * blob once, and the next write files it under this digest.
   */
  hash?: string;
}

export interface KsavDoc {
  id: string;
  title: string;
  body: string;
  assets: DocAsset[];
  updated: number;
  /**
   * The document's own `#let` definitions, when it carries them.
   *
   * Custom commands are otherwise an app-wide setting, so a `.ksav` that uses one
   * compiled for its author and failed for everyone else. A document opened from a
   * file that embedded them carries them here, and the compile prefers them over
   * the app-wide set — which keeps a shared sefer self-contained without
   * overwriting the reader's own commands. Absent for an ordinary local document,
   * which keeps using the app-wide set.
   */
  customCommands?: string;
  /**
   * This document's own page setup (B26).
   *
   * > *"Direction, font, margins and paper live in settings, so opening an
   * > English document and then a Hebrew one means changing direction by hand."*
   *
   * Absent on every document saved before B26, and on one nobody has changed the
   * setup of. Absent means *lay it out the shipped way* — see
   * `settings.docConfig`, which is the one place that decides.
   */
  config?: PageSetup;
  /**
   * The window this document was last saved with: a pane tree, as
   * `layouts.portable` leaves it. Absent means *derive one from the text* —
   * `layouts.layoutOf` is the one place that decides. Kept as `unknown`
   * because it is read back through `panes.validTree`, never trusted.
   */
  layout?: unknown;
  /**
   * The document's text lives in the file it is bound to, not in this store.
   *
   * Desktop only (`kind: "tauri"`): there the file is a real path the writer
   * can see, edit in another program and commit with git, and a second copy in
   * IndexedDB reconciled with it by timestamps is two truths over one document.
   * A file-backed record in `docs` holds metadata only — id, title, updated,
   * layout — with an empty body and no assets: the file is the store, and
   * `putDoc`/`getDoc` read and write it through [`useBoundFiles`]. The browser
   * build leaves this unset; its IndexedDB record is the document.
   */
  fileBacked?: boolean;
  /**
   * Internal tokens for cross-window conflict detection.
   *
   * They live in the IndexedDB record and nowhere else — `serializeDoc` picks
   * its own fields, so a `.ksav` file never carries them. `rev` is bumped by
   * every write to the record; `writer` says which window wrote it, so two
   * writes from the same window do not conflict with each other.
   */
  rev?: number;
  writer?: string;
}

/**
 * The native file behind a file-backed document.
 *
 * Installed by `files.ts`, which owns bindings and the shell's file commands;
 * `docs.ts` cannot import it without closing an import cycle (`files.ts` reads
 * the library's file names from here). The defaults answer honestly for a
 * build or a test with no desktop file bound at all.
 */
export interface BoundFiles {
  /** Is this document bound to a native path? */
  isBound(id: string): Promise<boolean>;
  /** The bound file's text, or null when it cannot be read. `ask` may prompt. */
  read(id: string, ask: boolean): Promise<string | null>;
  /** Write the bound file; false when the path is not admitted this session. */
  write(id: string, text: string): Promise<boolean>;
  /** The bound file's modification time and size, or null. */
  stamp(id: string): Promise<{ mtime: number; size: number } | null>;
}

let boundFiles: BoundFiles = {
  async isBound() {
    return false;
  },
  async read() {
    return null;
  },
  async write() {
    return false;
  },
  async stamp() {
    return null;
  },
};

export function useBoundFiles(files: BoundFiles): void {
  boundFiles = files;
}

export interface LibraryEntry {
  id: string;
  title: string;
  updated: number;
  /** Name of the file this document is bound to, when it is bound to one. */
  fileName?: string;
}

/** One point in a document's own history. */
export interface Snapshot {
  t: number;
  body: string;
}

interface HistoryRecord {
  docId: string;
  snapshots: Snapshot[];
}

const LIBRARY_KEY = "ksav.library";
const CURRENT_KEY = "ksav.currentDoc";
/** The single-document key used before there was a library. */
const LEGACY_DOC_KEY = "ksav.doc";
/** The per-document keys used while documents still lived in localStorage. */
const LEGACY_DOC_PREFIX = "ksav.doc.";
/** The one global history key, before history was scoped to a document. */
const LEGACY_HISTORY_KEY = "ksav.history";

/**
 * How much history one document keeps.
 *
 * Both a count and a byte ceiling, because either alone is wrong: fifty
 * snapshots of a sefer is tens of megabytes, and a byte cap alone would let a
 * one-line document accumulate snapshots without end.
 */
export const MAX_SNAPSHOTS = 50;
export const MAX_HISTORY_BYTES = 2 * 1024 * 1024;

/**
 * The two ceilings a writer may move, with the shipped values as their defaults.
 *
 * Both were judgement calls written as constants, which is the shape this
 * repository has a standing rule about: fifty is somebody's guess at how many
 * restore points a sefer wants, and two megabytes is somebody's guess at what a
 * browser's storage will bear. A writer with a 400-page sefer and a writer
 * keeping a page of notes want different answers and neither could say so.
 *
 * Read through here rather than off `settings` directly so that `trim` has one
 * definition of what the ceiling is — including the clamping, which is a fact
 * about the feature and not about the row that sets it. Zero snapshots is not
 * on offer: a history of nothing is a feature switched off by arithmetic, and
 * turning it off is what `snapshotEvery: null` already means.
 */
export function historyLimits(s: {
  maxSnapshots?: number;
  maxHistoryMB?: number;
}): { count: number; bytes: number } {
  const count = Math.min(500, Math.max(1, Math.round(s.maxSnapshots ?? MAX_SNAPSHOTS)));
  const mb = Math.min(200, Math.max(0.25, s.maxHistoryMB ?? MAX_HISTORY_BYTES / (1024 * 1024)));
  return { count, bytes: Math.round(mb * 1024 * 1024) };
}

/** What one document's history costs, for a surface that says so. */
export function historyCost(list: readonly Snapshot[]): { count: number; bytes: number } {
  return { count: list.length, bytes: list.reduce((n, s) => n + s.body.length, 0) };
}

/**
 * How often a snapshot is taken by itself, if at all.
 *
 * > *"Automatic snapshots, or automatic turned off and taken by hand."*
 *
 * The cadence was `window.setInterval(… , 180000)` at the bottom of `main.ts`:
 * three minutes, written as a number, with no way to change it and no way to
 * stop it. A writer who wants their history to mean *the points I chose* — which
 * is what a history is for, and why every version-control system in the world
 * has a commit button rather than a clock — had nothing to turn off.
 *
 * Returns milliseconds, or `null` for *off, take them by hand*. The bounds are
 * here rather than in the settings row because they are a fact about the
 * feature: under a minute the store is being written to faster than anybody
 * types a paragraph, and over an hour it is not an automatic history, it is an
 * ambush. A number outside them is clamped rather than refused — the row is a
 * spinner, and a typed `999` should give the writer the longest gap on offer,
 * not silently keep the old one.
 */
export const MIN_SNAPSHOT_MINUTES = 1;
export const MAX_SNAPSHOT_MINUTES = 60;
export const DEFAULT_SNAPSHOT_MINUTES = 3;

export function autoInterval(on: boolean | undefined, minutes: number | undefined): number | null {
  // `undefined` is *on*: it is what every settings file written before this
  // existed says, and those writers have been getting automatic snapshots for
  // as long as the feature has been there. An absent field must never be read
  // as a preference the writer never expressed.
  if (on === false) return null;
  const m = Number.isFinite(minutes) ? (minutes as number) : DEFAULT_SNAPSHOT_MINUTES;
  const clamped = Math.min(MAX_SNAPSHOT_MINUTES, Math.max(MIN_SNAPSHOT_MINUTES, m));
  return Math.round(clamped * 60_000);
}

/**
 * Remember a document's own page setup (B26).
 *
 * Its own function rather than a general `update`, because this is the one field
 * a writer changes by dragging a number in a panel — often, and while typing — and
 * it must not carry the body along with it and race the editor's own saves.
 * It used to: a read then a write in two transactions could be parted by the
 * debounced save, so the page-setup write put back the older body it had read
 * and every character typed since the last save was gone. `store.update` does
 * both in one transaction, which the store runs in order against the save.
 *
 * A file-backed document's page setup is part of the document and lives in its
 * file, so there is nothing to write here: the caller has already put the new
 * setup on the open document, and the save that follows writes the file.
 */
export async function rememberConfig(id: string, config: PageSetup): Promise<void> {
  let nextRev = 0;
  await store.update<KsavDoc>(DOCS, id, (doc) => {
    if (doc.fileBacked) return undefined;
    nextRev = (doc.rev ?? 0) + 1;
    return { ...doc, config, updated: Date.now(), rev: nextRev, writer: WRITER };
  });
  if (nextRev) seenRev.set(id, nextRev);
}

/** Keep the window this document was saved with (see `KsavDoc.layout`). */
export async function rememberLayout(id: string, layout: unknown): Promise<void> {
  // Two layout saves racing used to let the older one land last (#352), and a
  // layout save racing a document save could put the previous body back. One
  // transaction for the read and the write settles both: IndexedDB serialises
  // readwrite transactions on the store, so neither can read under the other.
  let nextRev = 0;
  await store.update<KsavDoc>(DOCS, id, (doc) => {
    nextRev = (doc.rev ?? 0) + 1;
    return { ...doc, layout, rev: nextRev, writer: WRITER };
  });
  if (nextRev) seenRev.set(id, nextRev);
}

export function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    // silent: a key this build cannot read answers the caller's fallback rather than
    // throwing out of a boot path. Nothing is lost that the fallback does not name.
    return fallback;
  }
}

// ---------------------------------------------------------------- the index

let index: LibraryEntry[] = [];

/** Documents deleted this session; late writes to one are ignored. */
const deletedDocs = new Set<string>();

/**
 * The library, newest first.
 *
 * `updated` is a millisecond stamp, so two documents created in the same tick
 * tie — and `Array.prototype.sort` is stable, which meant the *older* of the two
 * won and "New document" could appear below the one it was made from. Ties are
 * broken by position, latest-added first, so the order is always the order the
 * writer would expect rather than whatever the clock granularity allowed.
 */
export function library(): LibraryEntry[] {
  // Memoised, because this is asked once per item inside several loops.
  //
  // It maps, sorts and maps again on every call, and the call sites do it per
  // element: `openSwitcher` runs `docs.library().find(...)` once per open
  // document; `buildTabStrip` and `openPaneMenu` build a `titleOf` that closes
  // over `docs.library()` and call it once per tab; `boot`'s `onGoToPart`,
  // `docBoundTo` and `movePaneToTab` do the same. That is O(n log n) per lookup
  // where O(1) is available — small today, and exactly the shape that gets
  // noticed at two hundred documents.
  //
  // Invalidated by `writeIndex`, which is the one place every mutation of
  // `index` ends up — `upsert`, `setFileName`, `deleteDoc` and `rebuildIndex`
  // all call it, and `init` assigns before anything can have asked. Keying the
  // memo on the array's identity would not do: `upsert` and `setFileName` write
  // *through* it.
  if (!librarySorted) {
    librarySorted = index
      .map((entry, i) => ({ entry, i }))
      .sort((a, b) => b.entry.updated - a.entry.updated || b.i - a.i)
      .map(({ entry }) => entry);
  }
  return librarySorted;
}

/** The last answer `library()` gave, or null when the index has moved since. */
let librarySorted: LibraryEntry[] | null = null;

/**
 * Persist the index.
 *
 * Wrapped because the index is a cache: if localStorage refuses it, the
 * documents themselves are still safe in IndexedDB and `init` will rebuild the
 * index next time. Losing the cache must not look like losing the work.
 */
function writeIndex() {
  // Every mutation of `index` passes through here, which is what makes this the
  // one line that has to invalidate `library()`'s memo. See it for why.
  librarySorted = null;
  try {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(index));
  } catch {
    /* silent: the index is rebuildable; see init() */
  }
}

function entryFor(doc: KsavDoc, fileName?: string): LibraryEntry {
  return { id: doc.id, title: doc.title, updated: doc.updated, fileName };
}

function upsert(entry: LibraryEntry) {
  const i = index.findIndex((e) => e.id === entry.id);
  if (i >= 0) index[i] = entry;
  else index.push(entry);
  writeIndex();
}

// ---------------------------------------------------------------- documents

export async function getDoc(id: string): Promise<KsavDoc | null> {
  const d = await store.get<KsavDoc>(DOCS, id);
  if (!d) return null;
  seenRev.set(id, d.rev ?? 0);
  // The file is the store: the record is metadata, and the text, assets and
  // page setup come from the file itself. A file that cannot be read is an
  // error rather than an empty document — handing back `body: ""` here would
  // draw a blank page over a sefer and let the next edit write over it.
  if (d.fileBacked) {
    const text = await boundFiles.read(id, true);
    if (text === null) {
      throw new Error("NotFoundError: the file this document is bound to could not be read");
    }
    const parsed = parseDoc(text, d.title || "");
    return {
      id: d.id,
      title: parsed.title || d.title,
      body: parsed.body,
      assets: parsed.assets,
      updated: d.updated,
      fileBacked: true,
      ...(parsed.customCommands ? { customCommands: parsed.customCommands } : {}),
      // A file that states no page setup still has to open the same way on
      // every machine: the direction is read off the text (`openFile`'s rule).
      config: parsed.config ?? { dir: await inferredDir(parsed.body) },
      ...(d.layout !== undefined ? { layout: d.layout } : {}),
    };
  }
  // Documents written before assets existed have no `assets` array.
  return { ...d, assets: await hydrateAssets(d.assets ?? []) };
}

/**
 * Put the bytes back on a document's assets.
 *
 * Everything above this file sees a `DocAsset` with its `data` on it — the
 * compile request, the export, the `.ksav` file — and that stays true. Only the
 * *stored* record is thin.
 *
 * A record written before v3 carries its bytes inline, so an asset that already
 * has `data` is left exactly as it is. That is what makes the schema change
 * costless and safe: nothing has to be rewritten to be readable, and a document
 * that is never opened again is never touched.
 */
/** What a document record actually holds: the asset, minus its bytes. */
interface StoredAsset {
  name: string;
  kind: DocAsset["kind"];
  hash?: string;
  /** Undecodable bytes stay inline; they must never share an invented digest. */
  data?: string;
}

async function hydrateAssets(assets: DocAsset[]): Promise<DocAsset[]> {
  const wanted = assets.filter((a) => !a.data && a.hash);
  const blobs = wanted.length
    ? await store.getMany<{ data: string }>(ASSETS, wanted.map((a) => a.hash!))
    : [];
  const byHash = new Map<string, string>();
  wanted.forEach((a, i) => {
    if (blobs[i]?.data) byHash.set(a.hash!, blobs[i].data);
  });
  return assets.map((a) => {
    // An asset whose blob has gone is kept as an entry with no bytes rather than
    // dropped: the document still refers to it by name, and a missing image is a
    // diagnostic the writer can act on. Silently removing it would leave
    // `#תמונה("logo.png")` pointing at nothing with no trace of why.
    const data = a.data || (a.hash ? byHash.get(a.hash) ?? "" : "");
    const digest = data ? assetDigest(data) : null;
    return digest ? { ...a, data, hash: digest } : { ...a, data };
  });
}

/**
 * Write a document's valid asset bytes, and give back the thin records to store.
 *
 * Assets first, document second, and that order is the whole safety argument: if
 * the blob write fails, the document record still points at the previous version
 * of itself and nothing has been lost. The reverse order would commit a document
 * whose images are not there yet.
 *
 * A blob already under its hash is not rewritten. An undecodable asset remains
 * inline because no digest can truthfully identify it. That is the point — the hash
 * is of the content, so the same image attached to nine chapters is one write,
 * and an autosave 600 ms after a pause in typing writes a few hundred bytes of
 * document instead of 5.5 MB of base64 that did not change.
 */
/**
 * Blobs this window has written and whose document record is not committed yet.
 *
 * The bytes go in before the record that names them (that order is the whole
 * safety argument above), so there is a moment in which a blob is in the store
 * with nothing referencing it. A sweep running in that same moment — another
 * document's save, a delete, an asset removal — saw it as unreferenced and
 * deleted it, and the record then pointed at nothing: an image gone from a
 * document that still refers to it by name.
 */
const pendingAssets = new Set<string>();

/**
 * How long a blob with no document naming it is still left alone.
 *
 * `pendingAssets` covers this window inside one window's own store. Another
 * window (or another tab) saving the same library has its own set, and the only
 * thing shared is the blob itself — so a blob written moments ago is given the
 * benefit of the doubt until it is old enough that any save that wrote it has
 * long finished or failed.
 */
export const ASSET_GRACE_MS = 5 * 60_000;

async function fileAssets(assets: DocAsset[]): Promise<StoredAsset[]> {
  if (!assets.length) return [];
  const thin = assets.map((a): StoredAsset => {
    const hash = assetDigest(a.data);
    if (!a.data || hash === null) return { ...a };
    return { name: a.name, kind: a.kind, hash };
  });
  const have = new Set(await store.keys(ASSETS));
  const writes: [string, unknown][] = [];
  const seen = new Set<string>();
  assets.forEach((a, i) => {
    const hash = thin[i].hash;
    if (!hash || thin[i].data !== undefined || have.has(hash) || seen.has(hash)) return;
    seen.add(hash);
    // `at` is what the sweep reads to tell a blob that is about to be claimed
    // from one that was left behind. It is not part of the record above.
    writes.push([hash, { data: a.data, at: Date.now() }]);
  });
  for (const [hash] of writes) pendingAssets.add(hash);
  try {
    await store.putMany(ASSETS, writes);
  } catch (e) {
    for (const [hash] of writes) pendingAssets.delete(hash);
    throw e;
  }
  return thin;
}

/**
 * Persist a document and refresh its library entry.
 *
 * The index is updated synchronously so a menu built in the same tick already
 * shows the new title; the durable write is awaited by the caller, which is
 * what makes "saved" mean saved. Rejects with `StorageFullError` when the
 * browser refuses — callers must surface that, never swallow it.
 *
 * For a file-backed desktop document the write goes to the bound file, and the
 * record keeps metadata only. A write the shell refuses (the path is not
 * admitted this session) throws, so the caller cannot believe a save landed.
 */
export async function putDoc(doc: KsavDoc): Promise<void> {
  // A save that was queued before the document was deleted must not bring it
  // back. Deleting the open document leaves it as `runtime.currentDoc` until
  // the switch completes, and `openDoc` flushes saves before switching — so the
  // deleted document's own stale object was written straight back into the
  // library, with its text. A tombstone makes deletion final for late writes.
  if (deletedDocs.has(doc.id)) return;
  if (doc.fileBacked) {
    const text = serializeDoc(doc, settings.customCommands);
    const written = await boundFiles.write(doc.id, text);
    if (!written) {
      throw new Error("NotAllowedError: the file this document is bound to could not be written");
    }
    // The tombstone was checked before the write was awaited. A delete that
    // arrived while the file write was in flight is just as final, and writing
    // the metadata record now would put the deleted document back into the
    // library on the next boot.
    if (deletedDocs.has(doc.id)) return;
    await putFileMetadata(doc);
    return;
  }
  const saved: KsavDoc = { ...doc, assets: doc.assets ?? [], updated: Date.now() };
  doc.updated = saved.updated;
  const existing = index.find((e) => e.id === saved.id);
  upsert(entryFor(saved, existing?.fileName));
  // The stored record carries hashes, not megabytes. See `fileAssets`.
  const thin = await fileAssets(saved.assets);
  try {
    const expected = seenRev.get(saved.id) ?? 0;
    let nextRev = 0;
    // Read and write in one transaction, the same rule every write here follows:
    // a record that another window wrote since this one last read it is a
    // conflict, not something to overwrite. The `writer` check keeps two writes
    // from this same window (a setup change beside a save) from colliding with
    // each other — they are one window, and the store serialises them anyway.
    await store.updateMany<KsavDoc>(DOCS, saved.id, (cur) => {
      // The tombstone was checked before `fileAssets` awaited the store, so a
      // delete could land while this save was in flight. Checking again inside
      // the transaction is what stops a late save from resurrecting the
      // deleted document's record after the delete transaction has committed.
      if (deletedDocs.has(saved.id)) return undefined;
      const curRev = cur?.rev ?? 0;
      if (cur && cur.writer !== WRITER && curRev !== expected) throw new StorageConflictError();
      nextRev = curRev + 1;
      return [[saved.id, { ...saved, assets: thin, rev: nextRev, writer: WRITER }]];
    });
    if (nextRev) seenRev.set(saved.id, nextRev);
  } finally {
    // The record now names the blobs, so the sweep needs no protecting from
    // this window any more — whether the record was written or the write failed
    // and the bytes are simply garbage to be collected.
    for (const a of thin) if (a.hash) pendingAssets.delete(a.hash);
  }
  // Refiling a legacy inline/blob key leaves the old key behind. Sweep after
  // the new document is durable, so a failed save cannot delete its only blob;
  // shared blobs remain because another document still references them.
  await collectAssets().catch(() => {
    /* cleanup is best effort; the saved document is already durable */
  });
}

/**
 * The metadata-only record of a file-backed document.
 *
 * The body, assets, custom commands and page setup belong to the file. What
 * stays in IndexedDB is what the library and a switch need before the file is
 * read: id, title, updated, the window layout.
 */
function metadataRecord(doc: KsavDoc, updated: number): KsavDoc {
  return {
    id: doc.id,
    title: doc.title,
    body: "",
    assets: [],
    updated,
    fileBacked: true,
    ...(doc.layout !== undefined ? { layout: doc.layout } : {}),
  };
}

async function putFileMetadata(doc: KsavDoc, when = Date.now()): Promise<void> {
  doc.updated = when;
  const existing = index.find((e) => e.id === doc.id);
  upsert(entryFor({ ...doc, updated: when }, existing?.fileName));
  await store.put(DOCS, doc.id, metadataRecord(doc, when));
  await collectAssets().catch(() => {
    /* cleanup is best effort; the file is already written */
  });
}

/**
 * Move a document onto the file store: from now on its text lives in its bound
 * file and the record carries metadata only.
 *
 * The file already holds the text (an Open or Save-as that admitted the path,
 * or the migration below). Dropping the stored copy is the point of the change
 * — two copies reconciled by timestamps is how work gets lost.
 */
export async function adoptFileBacked(doc: KsavDoc): Promise<void> {
  doc.fileBacked = true;
  await putFileMetadata(doc);
}

/**
 * One-time migration of desktop documents that still keep their text in
 * IndexedDB: a record bound to a native file is moved onto the file store.
 *
 * It runs at `init`, and only moves a record whose file it can already read
 * without asking — a stack of native dialogs at boot is not a migration, and
 * dropping the stored body without the file in hand would throw away the only
 * copy. A document skipped here is adopted when the writer next saves or opens
 * it (`adoptFileBacked`), so the two-store state drains rather than lingering.
 */
async function migrateFileBackedDocs(): Promise<void> {
  const sameAssets = (a: DocAsset[], b: DocAsset[]) =>
    a.length === b.length &&
    a.every((x, i) => x.name === b[i].name && x.kind === b[i].kind && x.data === b[i].data);
  for (const entry of [...index]) {
    const record = await store.get<KsavDoc>(DOCS, entry.id);
    if (!record || record.fileBacked) continue;
    try {
      if (!(await boundFiles.isBound(entry.id))) continue;
      const text = await boundFiles.read(entry.id, false);
      if (text === null) continue;
      // Hydrated: the stored record carries asset hashes, and writing those to
      // the file would drop the images.
      const full = await getDoc(entry.id);
      if (!full) continue;
      const onDisk = parseDoc(text, record.title);
      const same =
        onDisk.body === full.body &&
        sameAssets(onDisk.assets, full.assets ?? []) &&
        (onDisk.customCommands ?? "") === (full.customCommands ?? "") &&
        JSON.stringify(ownPageSetup(onDisk.config ?? {})) ===
          JSON.stringify(ownPageSetup(full.config ?? {}));
      if (same) {
        await putFileMetadata(full, record.updated ?? Date.now());
        continue;
      }
      const stamp = await boundFiles.stamp(entry.id);
      if (stamp && record.updated > stamp.mtime) {
        // Ksav's record is newer than the file (the short library save against
        // the slower file one): write it out, then drop the copy.
        const wrote = await boundFiles.write(
          entry.id,
          serializeDoc(full, settings.customCommands),
        );
        if (wrote) await putFileMetadata(full, record.updated ?? Date.now());
        continue;
      }
      // The file was changed outside Ksav after the app last wrote its record:
      // take the file, and keep the record's text in history so nothing is lost.
      await pushSnapshot(full.id, full.body);
      await putFileMetadata(full, record.updated ?? Date.now());
    } catch {
      // silent: the file cannot be reached, or the history copy could not be kept.
      // Leave the record as it was; its body may be the only copy Ksav has.
    }
  }
}

export async function setFileName(id: string, fileName: string | undefined): Promise<void> {
  const i = index.findIndex((e) => e.id === id);
  if (i < 0) return;
  index[i] = { ...index[i], fileName };
  writeIndex();
}

/**
 * Append a paragraph to a document's body in the store, in one transaction.
 *
 * Filing a note body into its companion document used to read the whole record,
 * append to the text it had read and write the record back — two transactions,
 * so a save of that same companion landing between them was overwritten with
 * the older body, and the append was lost instead when the save landed after.
 * One transaction for the read and the write is the same rule `rememberConfig`
 * and `rememberLayout` follow.
 *
 * Answers false when there is nothing to append to this way: a document that
 * no longer exists, or a file-backed one, whose text lives in its file and whose
 * stored record is metadata only. The caller writes through the file instead.
 */
export async function appendToBody(id: string, entry: string): Promise<boolean> {
  let appended = false;
  const now = Date.now();
  let nextRev = 0;
  await store.update<KsavDoc>(DOCS, id, (doc) => {
    if (doc.fileBacked) return undefined;
    appended = true;
    nextRev = (doc.rev ?? 0) + 1;
    return {
      ...doc,
      body: doc.body.replace(/\s*$/u, "") + "\n" + entry + "\n",
      updated: now,
      rev: nextRev,
      writer: WRITER,
    };
  });
  if (nextRev) seenRev.set(id, nextRev);
  if (appended) {
    const i = index.findIndex((e) => e.id === id);
    if (i >= 0) {
      index[i] = { ...index[i], updated: now };
      writeIndex();
    }
  }
  return appended;
}

export async function deleteDoc(id: string): Promise<void> {
  deletedDocs.add(id);
  index = index.filter((e) => e.id !== id);
  writeIndex();
  if (currentId() === id) localStorage.removeItem(CURRENT_KEY);
  await Promise.all([store.del(DOCS, id), store.del(HISTORY, id), store.del(HISTORY, id + LATEST_SUFFIX)]);
  // After the document is gone, never before: a sweep that ran first would see
  // this document's blobs as still referenced.
  await collectAssets().catch(() => {
    /* an uncollected blob costs space and nothing else; the delete succeeded */
  });
}

function currentId(): string | null {
  return localStorage.getItem(CURRENT_KEY);
}

export function setCurrentId(id: string): void {
  try {
    localStorage.setItem(CURRENT_KEY, id);
  } catch {
    /* silent: which document was open is a nicety; the documents themselves are not */
  }
}

export async function createDoc(
  title: string,
  body = "",
  assets: DocAsset[] = [],
  customCommands?: string,
  config?: PageSetup,
  opts: { fileBacked?: boolean } = {},
): Promise<KsavDoc> {
  const doc: KsavDoc = { id: newId(), title, body, assets, updated: Date.now() };
  deletedDocs.delete(doc.id);
  if (customCommands?.trim()) doc.customCommands = customCommands;
  // A *new* document starts laid out the way this writer has said new documents
  // should be (B26) — `settingsPageSetup`, which is what *set as default* writes.
  // Carried on the document from birth rather than left absent, so that changing
  // the default later does not re-lay-out every sefer already written.
  //
  // A document that came from somewhere — a file, a duplicate, an import — is
  // handed the setup it arrived with, and an **empty** setup is a real answer
  // rather than a missing one: it means *this document says nothing*, which
  // `docConfig` lays out with the shipped defaults. That is the difference
  // between a `.ksav` opening the same way on two machines and opening the way
  // whoever opened it happens to like new documents.
  doc.config = config ?? settingsPageSetup();
  if (opts.fileBacked) {
    // The file the document was just opened from already holds all of this: the
    // library gets the metadata record and the text stays on disk.
    doc.fileBacked = true;
    await putFileMetadata(doc);
  } else {
    await putDoc(doc);
  }
  return doc;
}

// ---------------------------------------------------------------- history
//
// History used to be a single `ksav.history` key holding `{t, body}` records
// with no document id in them at all. With more than one document in the
// library that is not merely untidy, it is destructive: open A, restore a
// snapshot that came from B, and A's text is gone with no way back. Snapshots
// are per document now, and a restore can only ever offer this document's own.

export async function snapshots(docId: string): Promise<Snapshot[]> {
  const rec = await store.get<HistoryRecord>(HISTORY, docId);
  return rec?.snapshots ?? [];
}

/**
 * A small pointer, kept beside the full record, holding only the newest
 * snapshot.
 *
 * `refreshBaseline` wants exactly one snapshot — the newest — and it runs on
 * boot and on every document open. Reaching it through `snapshots()` deserialized
 * the *whole* `HistoryRecord`, which is bounded by `MAX_HISTORY_BYTES` (a
 * ceiling, not a small number). This key holds just that one body, so the hot
 * read pays for one snapshot rather than the entire history.
 */
const LATEST_SUFFIX = "#latest";

export async function latestSnapshot(docId: string): Promise<Snapshot | null> {
  const ptr = await store.get<Snapshot>(HISTORY, docId + LATEST_SUFFIX);
  if (ptr) return ptr;
  // A history written before this pointer existed has none yet; fall back to the
  // full record once, and the next `pushSnapshot` lays the pointer down.
  const list = await snapshots(docId);
  return list.length ? list[list.length - 1] : null;
}

/**
 * Throw one document's restore points away.
 *
 * Offered because the cost is now shown, and a number a writer can see with no
 * way to act on it is a complaint rather than a control. Both keys go: the
 * record and the small newest-snapshot pointer beside it, or the next boot
 * would find a baseline for a history that no longer exists.
 */
export async function clearHistory(docId: string): Promise<void> {
  // One transaction, so the record and its pointer go together: a push landing
  // between two separate deletes put the pointer back over a history that no
  // longer existed.
  await store.delMany(HISTORY, [docId, docId + LATEST_SUFFIX]);
}

/** Trim a history to the count and byte ceilings, oldest first. */
function trim(list: Snapshot[]): Snapshot[] {
  const limit = historyLimits(settings);
  let kept = list.slice(-limit.count);
  let bytes = kept.reduce((n, s) => n + s.body.length, 0);
  // Always keep the newest snapshot, even if it alone is over the ceiling:
  // a history of nothing is worse than a history that is slightly too big.
  while (kept.length > 1 && bytes > limit.bytes) {
    bytes -= kept[0].body.length;
    kept = kept.slice(1);
  }
  return kept;
}

/**
 * Record a snapshot of this document, unless it matches the newest one.
 *
 * Returns false when nothing was stored because nothing had changed, so a
 * caller can tell "already saved" from "just saved".
 */
export async function pushSnapshot(docId: string, body: string): Promise<boolean> {
  let stored = false;
  // Read, append and write both records in **one** transaction. Read first and
  // write after is two steps: two snapshots taken at the same moment (the
  // auto-snapshot timer and a take-before-restore, or two windows) both read the
  // same list and the later write dropped the other's snapshot — the whole point
  // of a history being that a point once taken stays. The pointer beside the
  // record is written in that same transaction, so it always names the newest
  // snapshot the record holds.
  await store.updateMany<HistoryRecord>(HISTORY, docId, (rec) => {
    const list = rec?.snapshots ?? [];
    if (list.length && list[list.length - 1].body === body) return undefined;
    const snap = { t: Date.now(), body };
    const next: HistoryRecord = { docId, snapshots: trim([...list, snap]) };
    stored = true;
    const writes: [string, unknown][] = [
      [docId, next],
      // The small pointer `refreshBaseline` reads, so it never deserializes the
      // full record just to find the newest body.
      [docId + LATEST_SUFFIX, snap],
    ];
    return writes;
  });
  return stored;
}

// ---------------------------------------------------------------- startup

/**
 * Rebuild the index from the documents themselves.
 *
 * The index is a cache in localStorage and the documents are the truth in
 * IndexedDB, so any disagreement is resolved in favour of the documents. This
 * runs whenever the cache is empty or names a document that is not there —
 * including after a browser clears localStorage but keeps IndexedDB, which is
 * exactly the case where silently showing an empty library would look like the
 * work had been lost.
 */
/**
 * Does the cached index still name exactly the documents the store holds?
 *
 * The index is a cache in localStorage and the documents are the truth in
 * IndexedDB, and `init` rebuilt it only when it was *empty*. Two windows (or a
 * window and a second browser) each write their own copy of this cache from
 * their own in-memory list: open a new document in one and the other window's
 * next save writes an index that has never heard of it. The next launch then
 * finds a non-empty cache, believes it, and the document — still safely in
 * IndexedDB — is not in the library, so nothing in the application can reach it.
 *
 * Compared against `keys(DOCS)`, which reads no values: a body is not
 * deserialized to answer "is there a document this list does not name".
 */
async function indexIsStale(): Promise<boolean> {
  if (!index.length) return true;
  let keys: string[];
  try {
    keys = await store.keys(DOCS);
  } catch {
    // silent: a store that cannot be listed has nothing to compare against, and
    // the index in hand is the best answer there is.
    return false;
  }
  if (keys.length !== index.length) return true;
  const named = new Set(index.map((e) => e.id));
  const stored = new Set(keys);
  return keys.some((k) => !named.has(k)) || index.some((e) => !stored.has(e.id));
}

async function rebuildIndex(): Promise<void> {
  const byId = new Map(index.map((e) => [e.id, e]));
  const rebuilt: LibraryEntry[] = [];
  // A cursor, not `getAll`. This produces a list of *titles*, and `getAll`
  // materialises every document body and (before v3) every base64 image in the
  // library simultaneously to do it — on the recovery path, which runs precisely
  // when the library is largest and the browser has just thrown away the cache.
  // Each record is now read, reduced to four fields, and dropped.
  await store.forEach<KsavDoc>(DOCS, (d) => {
    rebuilt.push({
      id: d.id,
      title: d.title,
      updated: d.updated ?? 0,
      // A rebuild must not throw away the file binding names it can still see.
      fileName: byId.get(d.id)?.fileName,
    });
  });
  index = rebuilt;
  writeIndex();
}

/**
 * Drop asset blobs no document refers to any more.
 *
 * Blobs are keyed by content hash and shared, so deleting a document cannot
 * delete its images — another document may be using the same one. Sweeping
 * instead of reference-counting is the safer shape: a count that drifts loses
 * somebody's picture, whereas a sweep that runs late merely keeps a few
 * megabytes longer than it needed to.
 *
 * Called after a delete, which is rare and asked for by a person. Reads through
 * a cursor for the same reason `rebuildIndex` does.
 */
export async function collectAssets(): Promise<void> {
  const referenced = new Set<string>();
  await store.forEach<KsavDoc>(DOCS, (d) => {
    for (const a of d.assets ?? []) if (a.hash) referenced.add(a.hash);
  });
  const stored = await store.keys(ASSETS);
  const unreferenced = stored.filter((h) => !referenced.has(h) && !pendingAssets.has(h));
  if (!unreferenced.length) return;
  // A blob written a moment ago may be one whose document record is still on
  // its way — in this window, or in another tab of the same library. Left alone
  // until it is old enough that no save could still be about to name it. A blob
  // from before the timestamp existed has no `at` and is swept as it always
  // was.
  const values = await store.getMany<{ data?: string; at?: number }>(ASSETS, unreferenced);
  const now = Date.now();
  const doomed = unreferenced.filter((_, i) => {
    const at = values[i]?.at;
    return typeof at !== "number" || now - at > ASSET_GRACE_MS;
  });
  await Promise.all(doomed.map((h) => store.del(ASSETS, h)));
}

/**
 * Carry anything still in localStorage into IndexedDB.
 *
 * Losing someone's work to a storage refactor would be unforgivable, so this
 * moves both shapes that ever existed — the original single `ksav.doc` key and
 * the later `ksav.doc.<id>` library — and only removes the old key once the new
 * write has actually committed.
 */
async function migrateFromLocalStorage(): Promise<void> {
  const legacyKeys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(LEGACY_DOC_PREFIX)) legacyKeys.push(k);
  }
  for (const key of legacyKeys) {
    const doc = readJson<KsavDoc | null>(key, null);
    if (!doc?.id) {
      localStorage.removeItem(key);
      continue;
    }
    try {
      await store.put(DOCS, doc.id, { ...doc, assets: doc.assets ?? [] });
      localStorage.removeItem(key);
    } catch {
      // silent: out of room in the new store too — leave the old copy where it is
      // rather than deleting the only copy that exists.
    }
  }
  // The pre-library single document, if it was never migrated into one.
  const legacy = localStorage.getItem(LEGACY_DOC_KEY);
  if (legacy !== null) {
    const doc: KsavDoc = {
      id: newId(),
      title: "",
      body: legacy,
      assets: [],
      updated: Date.now(),
    };
    try {
      await store.put(DOCS, doc.id, doc);
      localStorage.removeItem(LEGACY_DOC_KEY);
    } catch {
      /* silent: keep the only copy */
    }
  }
  // The old global history is unattributable — there is no document id in the
  // records — so it cannot be split per document and is dropped rather than
  // offered under a document it may not belong to.
  localStorage.removeItem(LEGACY_HISTORY_KEY);
}

/**
 * Open the store and return the document to start in, creating the library on
 * first run. Must be awaited before anything else in this module is used.
 */
/** Why the last `init` could not open a document, if it could not. */
let initError: unknown = null;
export function initFailure(): unknown {
  return initError;
}

async function openForInit(id: string): Promise<KsavDoc | null> {
  try {
    return await getDoc(id);
  } catch (e) {
    // A bound file that cannot be read must not take the whole library down with
    // it: remember why (for the boot notice), skip this document, try the next.
    if (initError === null) initError = e;
    return null;
  }
}

export async function init(starter: string, untitled: string): Promise<KsavDoc> {
  initError = null;
  // The cache is somebody else's JSON: hand-edited, truncated, or written by a
  // build that stored another shape. `readJson` answers the fallback for a
  // value that will not parse, and cannot answer for one that parses to the
  // wrong shape — a `{...}` or a `"string"` reached `.filter` and threw out of
  // `docs.init`, which boot read as *the store is unavailable*. The whole
  // library then stayed invisible for the session. Not an array is an index
  // that says nothing, which is the case `indexIsStale` rebuilds from the
  // store a few lines below.
  const cached = readJson<unknown>(LIBRARY_KEY, []);
  index = (Array.isArray(cached) ? cached : []).filter(
    (e): e is LibraryEntry => !!e && typeof e.id === "string",
  );
  // The one assignment that does not go through `writeIndex` — nothing has read
  // the library yet at this point, but saying so costs a line and assuming it
  // costs a stale list on a second `init`.
  librarySorted = null;
  await migrateFromLocalStorage();
  if (await indexIsStale()) await rebuildIndex();
  await migrateFileBackedDocs();

  const id = currentId();
  if (id) {
    const doc = await openForInit(id);
    if (doc) {
      if (!index.some((e) => e.id === doc.id)) await rebuildIndex();
      return doc;
    }
  }

  for (const entry of library()) {
    const doc = await openForInit(entry.id);
    if (doc) {
      setCurrentId(doc.id);
      return doc;
    }
  }
  const doc = await createDoc(untitled, starter);
  setCurrentId(doc.id);
  return doc;
}

/**
 * A title guessed from the document's own first heading, so a writer who never
 * opens the rename box still gets a library they can read.
 */
export function guessTitle(body: string, fallback: string): string {
  const patterns = [
    /^\s*=+\s*(.+)$/m, // Typst heading:  = פרק א
    /#(?:שער|title)\[([^\]]+)\]/, // #שער[...]
    /#(?:כותרת1|h1)\[([^\]]+)\]/, // #כותרת1[...]
    /#(?:סימן|siman)\[([^\]]+)\]/, // #סימן[...]
  ];
  for (const re of patterns) {
    const m = body.match(re);
    if (m?.[1]?.trim()) return m[1].trim().slice(0, 60);
  }
  const firstLine = body.split("\n").find((l) => l.trim() && !l.trim().startsWith("//"));
  return firstLine ? firstLine.trim().slice(0, 60) : fallback;
}

// ---------------------------------------------------------------- .ksav files
//
// A document with images cannot be a bare text file any more, so a .ksav file is
// JSON when it has assets and plain text when it does not. Plain text stays the
// common case, which keeps documents diffable, greppable and openable in any
// editor — a real consideration for someone keeping a sefer in git.

const FILE_MAGIC = "ksav-document";

/**
 * The wrapper fields of `text`, when `parseDoc` would read it as one of ours.
 *
 * One reader for the question *is this file its own wrapper?*, because both
 * sides of the round trip have to answer it the same way. `parseDoc` uses it to
 * decide whether to unwrap, and `serializeDoc` uses it to decide whether a plain
 * body would be mistaken for a wrapper when it is opened again.
 */
function wrapperOf(text: string): Record<string, unknown> | null {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const trimmed = source.trimStart();
  if (!trimmed.startsWith("{")) return null;
  try {
    // `unknown` until proven an object: `JSON.parse` answers `any`, and an
    // `any` read field by field is how a hand-edited file puts a number where
    // a title belongs. Every field the callers read is narrowed, not trusted.
    const parsed: unknown = JSON.parse(trimmed);
    const v =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    if (v && v.format === FILE_MAGIC) return v;
  } catch (e) {
    // Not our JSON — the file is an ordinary text document — but an unexpected
    // failure is not hidden here.
    if (!(e instanceof SyntaxError)) throw e;
  }
  return null;
}

export function serializeDoc(doc: KsavDoc, fallbackCustom = ""): string {
  // The document's own custom commands travel with it so a `.ksav` that uses one
  // compiles for whoever opens it, not only its author. `fallbackCustom` is the
  // app-wide set, embedded for a local document that never carried its own.
  const custom = (doc.customCommands ?? fallbackCustom).trim();
  // And so does its page setup — which three pages of documentation promised for
  // as long as this function did not do it, and which is the whole of B26 seen
  // from outside: a sefer that opens the same way on someone else's machine.
  // `ownPageSetup` writes only what the shipped defaults do not already say, so
  // a document laid out the shipped way still leaves here as plain text.
  const config = ownPageSetup(doc.config);
  const hasConfig = Object.keys(config).length > 0;
  // A plain-text document whose *body* happens to be one of our own wrappers —
  // a sefer quoting a sample `.ksav`, or a test fixture inside the text —
  // cannot travel as bare text: `parseDoc` would read the file as a wrapper and
  // return the sample's `body` (empty, usually) as the sefer, losing the text on
  // the next open. The same applies to a body that starts with a byte-order
  // mark, because `parseDoc` strips one from a plain file. Such a body is
  // written inside the wrapper like any other document with something to carry.
  const bareWouldMisread = wrapperOf(doc.body) !== null || doc.body.charCodeAt(0) === 0xfeff;
  if (!doc.assets.length && !custom && !hasConfig && !bareWouldMisread) return doc.body; // the common case stays text
  // `.ksav` is the durable interchange format, so do not write a legacy key
  // back out merely because the file was opened by an older app. Assets with
  // unreadable or absent bytes deliberately lose their key rather than making
  // a hash-only claim that cannot be verified.
  const assets = doc.assets.map((a) => {
    const digest = a.data ? assetDigest(a.data) : null;
    const { hash: _legacy, ...withoutHash } = a;
    return digest ? { ...withoutHash, hash: digest } : withoutHash;
  });
  return JSON.stringify(
    {
      format: FILE_MAGIC,
      version: 1,
      title: doc.title,
      body: doc.body,
      assets,
      ...(custom ? { customCommands: custom } : {}),
      ...(hasConfig ? { config } : {}),
    },
    null,
    2,
  );
}

/**
 * One entry of a file's `assets` array, made safe to use.
 *
 * This was `v.assets as DocAsset[]` — a cast, over a file somebody could have
 * hand-edited, truncated, or written with an older version of anything. An entry
 * whose `data` was absent rather than empty then reached `assetHash`, which does
 * `a.data.length`, and **opening that document threw on its next compile**:
 * `TypeError: Cannot read properties of undefined`. The cast asserted a shape
 * the file was never checked to have, next to a `config` field two lines below
 * that is read through `readPageSetup` for exactly this reason.
 *
 * Normalised rather than dropped. `DocAsset.data` already documents the empty
 * string as *"the blob has gone missing, which is a diagnostic rather than a
 * reason to drop the asset"* — so a malformed entry becomes that same known
 * state, and the document still says which pictures it wanted.
 */
function readAsset(raw: unknown): DocAsset {
  const a = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    name: str(a.name),
    data: str(a.data),
    // Anything that is not the word "font" is a picture — the direction
    // `requestAssets` takes, so an entry with no `kind` resolves as one.
    kind: a.kind === "font" ? "font" : "image",
    ...(typeof a.hash === "string" ? { hash: a.hash } : {}),
  };
}

/**
 * Which direction a document that *states none* is laid out in (#135).
 *
 * A `.ksav` written before B26 carries no `config`, and neither does a plain
 * text file somebody dragged in. Everything downstream layered those over the
 * engine's shipped default, which is `rtl` — right for this product and wrong
 * for the writer who pastes English prose into a file and watches it come back
 * mirrored, with nothing on screen saying a default was chosen for them.
 *
 * The rule is the engine's `direction` service (#442) — *mostly Hebrew reads
 * right to left* — and it is asked here so the open path, the plain-text route
 * and both import routes cannot invent a second policy between them.
 *
 * It is a property of the text and not of the reader, so the same file opens the
 * same way on every machine — which is the guarantee `fileui.ts` was protecting
 * when it replaced an absent config with `{}`. The engine states the answer in
 * words, so `inferredDir` only asks.
 *
 * A failed ask keeps the Hebrew-first default instead of standing between a
 * writer and their own file: the same default the engine answers for a document
 * with no prose at all.
 */
export async function inferredDir(body: string): Promise<"rtl" | "ltr"> {
  const backend = runtime.backend;
  if (!backend) return "rtl";
  try {
    return await backend.direction(body);
  } catch {
    // silent: an engine that cannot answer still opens the file, in the
    // Hebrew-first default the engine itself answers for a document with no
    // prose — refusing the ask must not stand between a writer and their file.
    return "rtl";
  }
}

export function parseDoc(
  text: string,
  fallbackTitle: string,
): {
  title: string;
  body: string;
  assets: DocAsset[];
  customCommands?: string;
  config?: PageSetup;
} {
  // A byte-order mark is a file signature, not part of the document. A `.ksav`
  // JSON file written by an editor that adds one (Notepad, Word, a Windows
  // export) starts with U+FEFF, which `trimStart` ignores for the `{` test but
  // `JSON.parse` refuses in the string it is handed — so the file fell through
  // to the plain-text branch and opened as raw JSON. Strip it once, here, for
  // JSON and plain text alike.
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const v = wrapperOf(text);
  if (v) {
    return {
      title: typeof v.title === "string" && v.title ? v.title : fallbackTitle,
      body: typeof v.body === "string" ? v.body : "",
      assets: Array.isArray(v.assets) ? v.assets.map(readAsset) : [],
      customCommands: typeof v.customCommands === "string" ? v.customCommands : undefined,
      // Read through `readPageSetup` rather than cast: this is the one field
      // that goes on to a compile request, and the file it came from is one
      // somebody could have hand-edited.
      config: readPageSetup(v.config),
    };
  }
  return { title: fallbackTitle, body: source, assets: [] };
}

/**
 * A stable SHA-256 content digest for an asset, identifying its bytes so the engine can
 * cache them and the client can stop re-sending an unchanged 8 MB image on every
 * keystroke. Memoised per asset object: the document's asset array is stable
 * between edits, so each asset is hashed once, not once per compile.
 *
 * The digest is over decoded bytes rather than the base64 spelling, so equivalent
 * data URLs and padding choices share a cache entry. It is deliberately
 * synchronous: `requestAssets` is on the hot compile path and the WeakMap keeps
 * the hand-written SHA-256 to one pass per asset object.
 */
const assetHashes = new WeakMap<DocAsset, string>();

function assetHash(a: DocAsset): string {
  const cached = assetHashes.get(a);
  if (cached) return cached;
  // Keep a wire hash even for a malformed asset: the engine will name and
  // refuse its bytes, and the request shape stays stable. `assetDigest` itself
  // is the accept/reject answer shared with the engine.
  const hash = assetDigest(a.data) ?? "";
  assetHashes.set(a, hash);
  return hash;
}

/** Decode the same base64 grammar accepted by the engine, or reject it. */
function decodeAssetData(data: string): Uint8Array | null {
  const marker = data.indexOf(";base64,");
  const payload = (marker >= 0 ? data.slice(marker + 8) : data).replace(/^[ \t\n\r\v\f]+|[ \t\n\r\v\f]+$/g, "");
  let standard = false;
  let urlSafe = false;
  let firstPadding = -1;
  for (let i = 0; i < payload.length; i++) {
    const c = payload.charCodeAt(i);
    if (c === 61 /* = */) {
      if (firstPadding < 0) firstPadding = i;
      continue;
    }
    if (firstPadding >= 0) return null;
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57)) continue;
    if (c === 43 || c === 47) standard = true;
    else if (c === 45 || c === 95) urlSafe = true;
    else return null;
  }
  if (standard && urlSafe) return null;

  const unpadded = firstPadding < 0 ? payload.length : firstPadding;
  const padding = payload.length - unpadded;
  if (padding > 2 || unpadded % 4 === 1) return null;
  if (padding > 0 && (payload.length % 4 !== 0 || padding !== (4 - (unpadded % 4)) % 4)) {
    return null;
  }
  const value = (c: number): number | null => {
    if (c >= 65 && c <= 90) return c - 65;
    if (c >= 97 && c <= 122) return c - 97 + 26;
    if (c >= 48 && c <= 57) return c - 48 + 52;
    if (c === 43 || c === 45) return 62;
    if (c === 47 || c === 95) return 63;
    return null;
  };
  if (unpadded > 0) {
    const last = value(payload.charCodeAt(unpadded - 1));
    if (last === null) return null;
    if ((unpadded % 4 === 2 && (last & 0x0f) !== 0) || (unpadded % 4 === 3 && (last & 0x03) !== 0)) {
      return null;
    }
  }
  const out = new Uint8Array(Math.floor((unpadded * 6) / 8));
  let at = 0;
  let accumulator = 0;
  let bits = 0;
  for (let i = 0; i < unpadded; i++) {
    const next = value(payload.charCodeAt(i));
    if (next === null) return null;
    accumulator = (accumulator << 6) | next;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (accumulator >> bits) & 0xff;
    }
  }
  return out;
}

/** SHA-256 digest, or null when the transport spelling is not accepted. */
export function assetDigest(data: string): string | null {
  const bytes = decodeAssetData(data);
  return bytes ? sha256(bytes) : null;
}

/** SHA-256, kept synchronous so the wire shape and the storage path stay sync. */
function sha256(bytes: Uint8Array): string {
  const k = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
    0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const h = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const blocks = Math.ceil((bytes.length + 9) / 64);
  const padded = new Uint8Array(blocks * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const bitLength = bytes.length * 8;
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength >>> 0;
  const lengthAt = padded.length - 8;
  padded[lengthAt] = high >>> 24;
  padded[lengthAt + 1] = high >>> 16;
  padded[lengthAt + 2] = high >>> 8;
  padded[lengthAt + 3] = high;
  padded[lengthAt + 4] = low >>> 24;
  padded[lengthAt + 5] = low >>> 16;
  padded[lengthAt + 6] = low >>> 8;
  padded[lengthAt + 7] = low;

  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < padded.length; offset += 64) {
    const w = new Uint32Array(64);
    for (let i = 0; i < 16; i++) {
      const at = offset + i * 4;
      w[i] = (padded[at] << 24) | (padded[at + 1] << 16) | (padded[at + 2] << 8) | padded[at + 3];
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + s1 + ch + k[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      [hh, g, f, e, d, c, b, a] = [g, f, e, (d + temp1) >>> 0, c, b, a, (temp1 + temp2) >>> 0];
    }
    for (let i = 0; i < 8; i++) h[i] = (h[i] + [a, b, c, d, e, f, g, hh][i]) >>> 0;
  }
  return h.map((word) => word.toString(16).padStart(8, "0")).join("");
}

/** Split a document's assets into the two lists a compile request wants, each
 *  entry carrying the content hash the engine dedupes on. */
export function requestAssets(assets: DocAsset[]): {
  assets: { name: string; hash: string; data: string }[];
  fonts: { name: string; hash: string; data: string }[];
} {
  const wire = (a: DocAsset) => ({ name: a.name, hash: assetHash(a), data: a.data });
  return {
    assets: assets.filter((a) => a.kind !== "font").map(wire),
    fonts: assets.filter((a) => a.kind === "font").map(wire),
  };
}

/**
 * A unique asset name, so adding two files both called `image.png` does not make
 * the first one silently disappear from the document that referenced it.
 */
export function uniqueAssetName(existing: DocAsset[], name: string): string {
  const taken = new Set(existing.map((a) => a.name));
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; ; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}
