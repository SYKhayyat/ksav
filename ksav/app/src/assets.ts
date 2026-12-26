// ---------------------------------------------------------------- assets
//
// The bytes a document carries: the images the reader sees and the fonts the
// engine sets with. Attach goes through the store (`docs.ts`, and `store.ts`
// as the bottom shelf) and then does its one document edit; the point of the
// module is that nothing else has a reason to touch this document's assets.
//
// This file refuses to answer for: where an attachment room comes from
// (`store.ts` — `estimate` is a read of the browser's own quota) and the
// sweep that frees dropped blobs (`docs.collectAssets`), reached here so the
// removal *reclaims* rather than only delists.

import * as store from "./store";
import * as docs from "./docs";
import type { DocAsset } from "./docs";
import * as runtime from "./runtime";
import * as save from "./save";
import { reportSaveFailure, saveNow } from "./save";
import { setStatus, closeMenus, rerenderChrome } from "./runtime";
import { tf } from "./i18n";
import { insertSnippet } from "./insertion";
import { scheduleCompile } from "./compile";
import { pickFile, readAsDataUrl, humanSize } from "./dom";
import { typstString } from "./typst-escape";
// ---------------------------------------------------------------- assets
//
// An image belongs to the document, not to a path on someone's disk: the engine
// has no file system, so the bytes travel with every compile request. Attaching
// one therefore means storing it on the document and referring to it by name.

/**
 * Refuse enormous attachments.
 *
 * The old ceiling was 4 MB, which base64 turns into 5.3 MB — larger than the
 * entire ~4.5 MB localStorage quota it existed to protect. A guard set above the
 * limit it guards is not a guard. Documents live in IndexedDB now, which is
 * measured in hundreds of megabytes, so the real constraints are different ones:
 * every asset is re-sent on every compile, and every asset is carried inside the
 * .ksav file. 8 MB is generous for a scan or a font and still keeps a compile
 * request something a browser can hand across in one piece.
 */
const MAX_ASSET_BYTES = 8 * 1024 * 1024;

/**
 * Refuse an attachment that would not fit, *before* reading it.
 *
 * `navigator.storage.estimate()` is advisory and absent in some browsers, so a
 * `null` answer means "go ahead and find out" rather than "refuse" — but when it
 * does answer, telling the writer now beats failing after the read.
 */
async function roomFor(bytes: number): Promise<boolean> {
  const e = await store.estimate();
  if (!e) return true;
  // base64 costs a third on top, and the store wants headroom to work in.
  const needed = Math.ceil(bytes * 1.4);
  return e.usage + needed < e.quota;
}

export async function attachAsset(f: File, kind: DocAsset["kind"]): Promise<string | null> {
  // The document the picker was opened for, named once. Reading the file and
  // waiting in the save queue are awaits, and either can outlive a document
  // switch: using `runtime.currentDoc` after them put the attachment on the
  // *arriving* document (or saved it there) and left the document the writer
  // attached to without its image.
  const doc = runtime.currentDoc;
  if (!doc) return null;
  if (f.size > MAX_ASSET_BYTES) {
    setStatus(tf("assetTooBig", humanSize(f.size), humanSize(MAX_ASSET_BYTES)), "err");
    return null;
  }
  if (!(await roomFor(f.size))) {
    // Not `storageFull`: that says "your text is not being saved", which is
    // true of a failing save and false of an image attach — the document's
    // text was never in danger here. Nothing was attached, and it says so.
    setStatus(tf("assetNoRoom", f.name), "err");
    return null;
  }
  const name = docs.uniqueAssetName(doc.assets, f.name);
  const added: DocAsset = { name, data: await readAsDataUrl(f), kind };
  doc.assets.push(added);
  try {
    // The live text, and in the same queue the saves use. This write used to
    // carry `doc.body` as it stood when the file was picked — behind the editor
    // whenever typing was still inside the save debounce — and to run beside
    // the save queue rather than in it: a save that carried the newer text
    // could land first and be overwritten by this older copy, losing every
    // character typed since the previous save.
    if (runtime.view && runtime.currentDoc === doc) doc.body = runtime.docText();
    await save.serialized(() => docs.putDoc(doc));
  } catch (e) {
    // Take the attachment back out rather than leaving the in-memory document
    // referring to bytes that were never stored.
    doc.assets = doc.assets.filter((a) => a !== added);
    reportSaveFailure(e);
    return null;
  }
  // The bound file has changed too, and only `insertImage` used to say so.
  //
  // It says it by accident: it attaches and then inserts `#תמונה(…)`, which is a
  // document edit and therefore schedules a save and marks the file dirty.
  // `addFont` attaches and inserts **nothing** — the writer types the family
  // name into the font box themselves, which is documented and correct — so the
  // font was written to the library copy (`putDoc` above) and never to the bound
  // `.ksav` on disk. Send that file to somebody and the font is not in it,
  // silently, with the document still referring to it by family name.
  //
  // Here rather than in `addFont`, because attaching is the fact: whatever the
  // caller does next, this document's bytes are not the file's bytes any more.
  save.markFileDirty(doc.id);
  return name;
}

/**
 * The image call that goes at the caret for an attached file.
 *
 * The name is a Typst string literal, so it goes through the shared escaper:
 * a file whose name contains a quote (`my "photo".png`, legal on Linux and
 * macOS) used to be pasted into the call raw and closed the literal early, so
 * the document the writer had just attached an image to stopped compiling. A
 * backslash is doubled the same way, though the engine refuses such a name as
 * one a Typst path cannot hold.
 */
export function imageCall(name: string): string {
  return `#תמונה(${typstString(name)}, רוחב: 60%)`;
}

export async function insertImage() {
  closeMenus();
  const f = await pickFile("image/*");
  if (!f) return;
  const name = await attachAsset(f, "image");
  if (!name) return;
  void insertSnippet(imageCall(name)).then((went) => {
    if (went) scheduleCompile();
  });
}

export async function addFont() {
  const f = await pickFile(".ttf,.otf,.ttc,font/*");
  if (!f) return;
  const name = await attachAsset(f, "font");
  if (!name) return;
  // The document must ask for the font by its FAMILY name, which lives inside
  // the file and which we cannot read here — so say what happened and let the
  // writer type the family into the font box.
  setStatus(`${name} ✓`, "ok");
  scheduleCompile();
  rerenderChrome();
}

export async function removeAsset(name: string) {
  runtime.currentDoc.assets = runtime.currentDoc.assets.filter((a) => a.name !== name);
  // Removing an asset changes the bound file as much as attaching one does.
  // `saveNow` saves the library copy, but for a browser handle that write does
  // not reach the file and leaves the dirty mark alone — without this line the
  // dot never appeared and the thirty-second file autosave saw a clean document,
  // so the removed image stayed in the bound `.ksav` for good. A file-backed
  // desktop document is written by `saveNow` itself, which clears the mark.
  save.markFileDirty();
  await saveNow();
  // And reclaim the blob, which nothing did.
  //
  // `collectAssets()` — the sweep that drops unreferenced blobs — had exactly
  // one caller, `deleteDoc`. Removing an asset wrote a document record with one
  // fewer hash in it and left the bytes in the `ASSETS` store forever. A writer
  // who attaches a scan, changes their mind, attaches another, and repeats
  // accumulated every rejected 8 MB image in IndexedDB with nothing that would
  // ever free it; the store's own quota banner is what they eventually met.
  //
  // Safe to call at any time by construction: it sweeps rather than
  // reference-counts, which is precisely so that this is true. Awaited but not
  // fatal — a sweep that fails costs space, and the removal itself has already
  // been written.
  try {
    await docs.collectAssets();
  } catch {
    // silent: the asset is already off the document, so nothing is lost and the
    // bytes can be swept later.
  }
  scheduleCompile();
  rerenderChrome();
}