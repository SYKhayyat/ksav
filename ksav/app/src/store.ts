// The browser-side durable store.
//
// Everything that grows without bound — documents, their images and fonts, the
// version history — lives here rather than in `localStorage`.
//
// This is not a preference. `localStorage` gives a page roughly five megabytes
// *in total*, it is synchronous, and it signals exhaustion by throwing from the
// middle of a setter. Ksav filled it: a single 4 MB image became 5.3 MB of
// base64, eighty history snapshots of a 200 KB sefer became 16 MB, and the throw
// landed inside the compile path where nothing caught it — the editor said
// "rendering…" forever and every keystroke after that was lost. IndexedDB is
// asynchronous, is measured in hundreds of megabytes to gigabytes, and reports
// failure as a rejected promise the caller can actually show to the writer.
//
// The API is deliberately tiny: this is a key/value store with named buckets,
// not an ORM. Everything above it (`docs.ts`, `files.ts`) supplies the meaning.

const DB_NAME = "ksav-files";
/**
 * v1 held only `handles`; v2 added the document and history stores; v3 takes the
 * asset *bytes* out of the document record and keys them by content hash.
 *
 * The upgrade needs no data migration: a v2 document carries its assets inline,
 * `docs.ts` still reads that shape, and the bytes move to this store the next
 * time the document is written. A schema change that has to rewrite everybody's
 * documents to be correct is a schema change that can lose them.
 */
const DB_VERSION = 3;

export const DOCS = "docs";
export const HISTORY = "history";
export const HANDLES = "handles";
/**
 * Asset bytes, keyed by content hash and shared between documents.
 *
 * They used to live inside the document record, which IndexedDB structured-clones
 * whole on every write. Autosave runs 600 ms after a pause in typing, so a sefer
 * with one 4 MB photo in it wrote 5.5 MB of base64 per pause, for a change of one
 * character. Keyed by hash rather than by document because the same logo in nine
 * chapters is one blob, and because a write that is already there is skipped.
 */
export const ASSETS = "assets";

const STORES = [DOCS, HISTORY, HANDLES, ASSETS] as const;
export type StoreName = (typeof STORES)[number];

/**
 * The schema, for anything that has to create this database without going
 * through `open()`.
 *
 * Exported because there was a second copy of it. `test/harness.mjs` opened
 * `ksav-files` at a hard-coded version 2 with a hard-coded list of three stores,
 * so adding a store here failed every storage test with
 * `VersionError: An attempt was made to open a database using a lower version`
 * — a message about the harness, pointing at the code under test. Two statements
 * of one schema, and the one that could not be wrong was the copy.
 */
export const SCHEMA: { readonly version: number; readonly stores: readonly StoreName[] } = {
  version: DB_VERSION,
  stores: STORES,
};

/**
 * Raised when the browser refuses to store any more.
 *
 * Distinguished from every other failure because it is the one the writer can
 * do something about, and the one the UI must never swallow.
 */
export class StorageFullError extends Error {
  constructor(cause?: unknown) {
    super("storage full");
    this.name = "StorageFullError";
    this.cause = cause;
  }
}

function isQuotaError(e: unknown): boolean {
  const name = (e as { name?: string } | null)?.name;
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED";
}

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // Stand aside when another tab needs to upgrade.
      //
      // This handled `onblocked` on the **new** side and nothing on the old one,
      // so an already-open connection never closed itself and the two tabs
      // deadlocked: on the day the schema version moves, the second tab got a
      // permanent "upgrade blocked by another tab" and the first sat there
      // holding it, with nothing anywhere saying that closing the other window
      // was the fix.
      //
      // Closing here is the standard shape and it is safe: `dbPromise` is
      // cleared so the next call reopens, and this tab's own reads and writes
      // are what trigger that. The tab whose connection was closed will be
      // running the old code against the new schema until it reloads, which is
      // the same position every browser application is in on an upgrade and is
      // what the store's version guard is for.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
    // A second tab holding an old version open would block the upgrade forever.
    // With `onversionchange` above it should no longer be reachable from another
    // Ksav tab — this remains for the tab that is wedged or not running this
    // code, and it says what to do about it.
    req.onblocked = () =>
      reject(
        new Error(
          "IndexedDB upgrade blocked by another tab — close Ksav's other windows and reload",
        ),
      );
  });
  // A failed open must not be cached as a permanent verdict: a blocked upgrade
  // clears as soon as the other tab closes.
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

/** Run one transaction, resolving when it has actually committed. */
function tx<T>(
  store: StoreName,
  mode: IDBTransactionMode,
  run: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        let transaction: IDBTransaction;
        try {
          transaction = db.transaction(store, mode);
        } catch (e) {
          reject(e);
          return;
        }
        const req = run(transaction.objectStore(store));
        let value: T;
        req.onsuccess = () => {
          value = req.result;
        };
        // Resolve on `oncomplete`, not `onsuccess`: a write is not durable until
        // the transaction commits, and "saved" must mean saved.
        transaction.oncomplete = () => resolve(value);
        const fail = (e: unknown) => reject(isQuotaError(e) ? new StorageFullError(e) : e);
        transaction.onabort = () => fail(transaction.error);
        transaction.onerror = () => fail(transaction.error);
        req.onerror = () => fail(req.error);
      }),
  );
}

export function get<T>(store: StoreName, key: string): Promise<T | null> {
  return tx<T | undefined>(store, "readonly", (s) => s.get(key)).then((v) => v ?? null);
}

export function put(store: StoreName, key: string, value: unknown): Promise<void> {
  return tx<IDBValidKey>(store, "readwrite", (s) => s.put(value, key)).then(() => undefined);
}

/**
 * Read one record, change it, and write it back in **one** transaction.
 *
 * A read-modify-write in two transactions can be parted by a save that lands
 * between them: the writer reads the document before the save, the save commits
 * the new text, and the writer puts back the older body it had read — losing
 * every character typed since the previous save. IndexedDB runs readwrite
 * transactions on one store in order, and a request issued from `onsuccess`
 * belongs to the same transaction, so the read and its write cannot be parted.
 *
 * `change` returns the value to store, or `undefined` to leave a record that is
 * no longer there alone.
 */
export function update<T>(
  store: StoreName,
  key: string,
  change: (value: T) => unknown,
): Promise<void> {
  return open().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        let transaction: IDBTransaction;
        try {
          transaction = db.transaction(store, "readwrite");
        } catch (e) {
          reject(e);
          return;
        }
        const s = transaction.objectStore(store);
        const read = s.get(key);
        read.onsuccess = () => {
          if (read.result === undefined) return;
          let next: unknown;
          try {
            next = change(read.result as T);
          } catch (e) {
            // A throw in a request handler would otherwise leave the promise
            // neither resolved nor rejected, as `forEach`'s header warns.
            reject(e);
            transaction.abort();
            return;
          }
          if (next === undefined) return;
          s.put(next, key);
        };
        transaction.oncomplete = () => resolve();
        const fail = (e: unknown) => reject(isQuotaError(e) ? new StorageFullError(e) : e);
        transaction.onabort = () => fail(transaction.error);
        transaction.onerror = () => fail(transaction.error);
        read.onerror = () => fail(read.error);
      }),
  );
}

export function del(store: StoreName, key: string): Promise<void> {
  return tx<undefined>(store, "readwrite", (s) => s.delete(key)).then(() => undefined);
}

/**
 * Delete several records in **one** transaction.
 *
 * For a fact kept under two keys — a document's history record and the newest-
 * snapshot pointer beside it — where deleting one and then the other can be
 * parted by a write: the pointer would be left naming a snapshot that no longer
 * exists, or a concurrent push would put back what was just deleted.
 */
export function delMany(store: StoreName, keys: string[]): Promise<void> {
  if (!keys.length) return Promise.resolve();
  return open().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        let transaction: IDBTransaction;
        try {
          transaction = db.transaction(store, "readwrite");
        } catch (e) {
          reject(e);
          return;
        }
        const s = transaction.objectStore(store);
        for (const key of keys) s.delete(key);
        transaction.oncomplete = () => resolve();
        const fail = (e: unknown) => reject(isQuotaError(e) ? new StorageFullError(e) : e);
        transaction.onabort = () => fail(transaction.error);
        transaction.onerror = () => fail(transaction.error);
      }),
  );
}

/**
 * Read one record and write any number of records, in **one** transaction.
 *
 * The same rule as `update`, for a fact that lives under more than one key. The
 * document's history is the case: the list under `docId` and the newest-snapshot
 * pointer under `docId#latest` are one fact in two records, and writing them in
 * two transactions left a window in which a second push could read the list as
 * it was before the first, and then write both records from what it had read —
 * dropping the newer snapshot and pointing the pointer at the older one.
 *
 * `change` is given the record as it stands (`undefined` when there is none)
 * and returns the writes to make, or `undefined` to leave the store alone.
 * Every put issued from inside it belongs to the same transaction, which is
 * what makes the read and the writes one step as far as any other reader or
 * writer of the store is concerned: IndexedDB runs readwrite transactions on
 * one store in the order they were opened.
 */
export function updateMany<T>(
  store: StoreName,
  key: string,
  change: (value: T | undefined) => [string, unknown][] | undefined,
): Promise<void> {
  return open().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        let transaction: IDBTransaction;
        try {
          transaction = db.transaction(store, "readwrite");
        } catch (e) {
          reject(e);
          return;
        }
        const s = transaction.objectStore(store);
        const read = s.get(key);
        read.onsuccess = () => {
          let writes: [string, unknown][] | undefined;
          try {
            writes = change((read.result as T | undefined) ?? undefined);
          } catch (e) {
            // As in `update`: a throw in a request handler must settle the
            // promise rather than leave the transaction to die alone.
            reject(e);
            transaction.abort();
            return;
          }
          if (!writes) return;
          for (const [k, v] of writes) s.put(v, k);
        };
        transaction.oncomplete = () => resolve();
        const fail = (e: unknown) => reject(isQuotaError(e) ? new StorageFullError(e) : e);
        transaction.onabort = () => fail(transaction.error);
        transaction.onerror = () => fail(transaction.error);
        read.onerror = () => fail(read.error);
      }),
  );
}

export function getAll<T>(store: StoreName): Promise<T[]> {
  return tx<T[]>(store, "readonly", (s) => s.getAll());
}

/**
 * Every record in a store, one at a time.
 *
 * `getAll` materialises the whole store at once, which is fine for the index and
 * wrong for the documents: `rebuildIndex` calls it to produce a list of *titles*
 * and holds every document body and every image in memory to do it — on the
 * recovery path, which runs exactly when the library is largest. A cursor lets
 * each record be collected as soon as the callback has taken what it wants.
 *
 * The callback must not await: an IndexedDB transaction commits as soon as its
 * event loop turn ends with no pending request, so anything asynchronous inside
 * one silently aborts it.
 */
export function forEach<T>(store: StoreName, visit: (value: T, key: string) => void): Promise<void> {
  return open().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        let transaction: IDBTransaction;
        try {
          transaction = db.transaction(store, "readonly");
        } catch (e) {
          reject(e);
          return;
        }
        const req = transaction.objectStore(store).openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          // A visitor that throws must not take the promise with it.
          //
          // The throw escaped into the IndexedDB event handler, so
          // `cursor.continue()` was never called, so the transaction never
          // completed, so `oncomplete` never fired — and the returned promise
          // neither resolved nor rejected. `rebuildIndex` is a caller, it runs on
          // the recovery path and on boot, and it is awaited by `docs.init`,
          // which is awaited by `boot()`. One malformed record hung the whole
          // application on a blank page, with no error anywhere.
          //
          // The header above warns that *"the callback must not await"* and did
          // not warn about this one. The visitors are simple today; the failure
          // mode is not a function of how simple they are.
          try {
            visit(cursor.value as T, String(cursor.key));
          } catch (e) {
            reject(e);
            transaction.abort();
            return;
          }
          cursor.continue();
        };
        transaction.oncomplete = () => resolve();
        const fail = (e: unknown) => reject(isQuotaError(e) ? new StorageFullError(e) : e);
        transaction.onabort = () => fail(transaction.error);
        transaction.onerror = () => fail(transaction.error);
        req.onerror = () => fail(req.error);
      }),
  );
}

/** The keys a store holds, without reading a single value. */
export function keys(store: StoreName): Promise<string[]> {
  return tx<IDBValidKey[]>(store, "readonly", (s) => s.getAllKeys()).then((ks) =>
    ks.map((k) => String(k)),
  );
}

/** Several writes in **one** transaction, which is what makes them atomic. */
export function putMany(store: StoreName, entries: [string, unknown][]): Promise<void> {
  if (!entries.length) return Promise.resolve();
  return open().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        let transaction: IDBTransaction;
        try {
          transaction = db.transaction(store, "readwrite");
        } catch (e) {
          reject(e);
          return;
        }
        const s = transaction.objectStore(store);
        for (const [key, value] of entries) s.put(value, key);
        transaction.oncomplete = () => resolve();
        const fail = (e: unknown) => reject(isQuotaError(e) ? new StorageFullError(e) : e);
        transaction.onabort = () => fail(transaction.error);
        transaction.onerror = () => fail(transaction.error);
      }),
  );
}

/** Several reads in one transaction, in the order asked for. */
export function getMany<T>(store: StoreName, ids: string[]): Promise<(T | null)[]> {
  if (!ids.length) return Promise.resolve([]);
  return open().then(
    (db) =>
      new Promise<(T | null)[]>((resolve, reject) => {
        let transaction: IDBTransaction;
        try {
          transaction = db.transaction(store, "readonly");
        } catch (e) {
          reject(e);
          return;
        }
        const s = transaction.objectStore(store);
        const out: (T | null)[] = ids.map(() => null);
        ids.forEach((id, i) => {
          const req = s.get(id);
          req.onsuccess = () => {
            out[i] = (req.result as T) ?? null;
          };
        });
        transaction.oncomplete = () => resolve(out);
        const fail = (e: unknown) => reject(isQuotaError(e) ? new StorageFullError(e) : e);
        transaction.onabort = () => fail(transaction.error);
        transaction.onerror = () => fail(transaction.error);
      }),
  );
}

/** True when the store is usable at all — a private window may refuse it. */
export async function available(): Promise<boolean> {
  try {
    await open();
    return true;
  } catch {
    // silent: a store this browser will not open is one it does not offer, and
    // "not available" is the answer every caller is written for.
    return false;
  }
}

/**
 * How much room is left, when the browser will say.
 *
 * Used to warn *before* an attachment is refused rather than after, and to give
 * the storage error a number in it instead of "something went wrong".
 */
export async function estimate(): Promise<{ usage: number; quota: number } | null> {
  // `navigator` itself may not exist. Every browser and webview has one, but a
  // non-DOM host does not — Node before 21 is the one that caught this, where
  // the bare reference threw a ReferenceError instead of returning the null the
  // signature promises. A quota probe that is documented as advisory should
  // answer "cannot say" in that case, not throw out of the caller's save path.
  if (typeof navigator === "undefined") return null;
  const nav = navigator as Navigator & { storage?: StorageManager };
  if (!nav.storage?.estimate) return null;
  try {
    const e = await nav.storage.estimate();
    if (typeof e.usage !== "number" || typeof e.quota !== "number") return null;
    return { usage: e.usage, quota: e.quota };
  } catch {
    // silent: a browser that cannot answer honestly answers "unknown", which the
    // caller treats as no ceiling rather than as an error.
    return null;
  }
}
