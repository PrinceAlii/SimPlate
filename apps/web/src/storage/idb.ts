/** Small promise wrapper over IndexedDB. One database per browser profile, one object store per record kind. */

export const STORES = {
  flights: "flights",
  library: "library",
  assets: "assets",
  device: "device",
  annotations: "annotations",
  calibrations: "calibrations",
} as const;
export type StoreName = (typeof STORES)[keyof typeof STORES];

/**
 * Version 2 adds the annotations store and version 3 the calibrations store. An existing database
 * keeps its records.
 */
export const DB_VERSION = 3;

/**
 * Opens the database. `onLost` runs when the browser closes the connection on its own (storage
 * cleared, profile removed) or another context deletes or upgrades the database. The connection is
 * closed first, so the other context is not blocked.
 */
export function openDatabase(name: string, onLost?: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new DOMException("IndexedDB is unavailable", "InvalidStateError"));
      return;
    }
    const request = indexedDB.open(name, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = request.result;
      if (event.oldVersion < 1) {
        db.createObjectStore(STORES.flights, { keyPath: "flight.flightId" });
        db.createObjectStore(STORES.library, { keyPath: "sha256" });
        db.createObjectStore(STORES.assets, { keyPath: "sha256" });
        db.createObjectStore(STORES.device);
      }
      if (event.oldVersion < 2) {
        // Out-of-line keys: [flightId, sequence].
        db.createObjectStore(STORES.annotations);
      }
      if (event.oldVersion < 3) {
        // Out-of-line keys: "sha256|page|frame".
        db.createObjectStore(STORES.calibrations);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        onLost?.();
      };
      db.onclose = () => onLost?.();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
    request.onblocked = () => reject(new DOMException("IndexedDB open blocked", "InvalidStateError"));
  });
}

function wrap<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new DOMException("IndexedDB transaction aborted", "AbortError"));
  });
}

export async function getValue<T>(db: IDBDatabase, store: StoreName, key: IDBValidKey): Promise<T | undefined> {
  const tx = db.transaction(store, "readonly");
  const result = await wrap<T | undefined>(tx.objectStore(store).get(key) as IDBRequest<T | undefined>);
  return result;
}

export async function getAllValues<T>(db: IDBDatabase, store: StoreName): Promise<T[]> {
  const tx = db.transaction(store, "readonly");
  return wrap<T[]>(tx.objectStore(store).getAll() as IDBRequest<T[]>);
}

export async function getRange<T>(db: IDBDatabase, store: StoreName, range: IDBKeyRange): Promise<T[]> {
  const tx = db.transaction(store, "readonly");
  return wrap<T[]>(tx.objectStore(store).getAll(range) as IDBRequest<T[]>);
}

/** Writes several records in one transaction, so either all of them are stored or none. */
export async function putValues(db: IDBDatabase, writes: { store: StoreName; value: unknown; key?: IDBValidKey }[]): Promise<void> {
  const stores = [...new Set(writes.map((w) => w.store))];
  const tx = db.transaction(stores, "readwrite");
  for (const w of writes) {
    if (w.key === undefined) tx.objectStore(w.store).put(w.value);
    else tx.objectStore(w.store).put(w.value, w.key);
  }
  await finished(tx);
}

/**
 * Writes `value` at `key` only when `condition` accepts the record stored there, and decides that in the same
 * transaction as the write. Returns whether it wrote.
 */
export function putValueIf<T>(db: IDBDatabase, store: StoreName, key: IDBValidKey, value: unknown, condition: (current: T | undefined) => boolean): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    const objects = tx.objectStore(store);
    let written = false;
    const read = objects.get(key);
    read.onsuccess = () => {
      if (!condition(read.result as T | undefined)) return;
      objects.put(value, key);
      written = true;
    };
    tx.oncomplete = () => resolve(written);
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new DOMException("IndexedDB transaction aborted", "AbortError"));
  });
}

export async function deleteValues(db: IDBDatabase, deletes: { store: StoreName; key: IDBValidKey | IDBKeyRange }[]): Promise<void> {
  const stores = [...new Set(deletes.map((d) => d.store))];
  const tx = db.transaction(stores, "readwrite");
  for (const d of deletes) tx.objectStore(d.store).delete(d.key);
  await finished(tx);
}

export function isQuotaError(error: unknown): boolean {
  return (error instanceof DOMException || error instanceof Error) && (error.name === "QuotaExceededError" || ("code" in error && error.code === 22));
}

/** Whether a record exists, without reading it. */
export async function hasValue(db: IDBDatabase, store: StoreName, key: IDBValidKey): Promise<boolean> {
  const tx = db.transaction(store, "readonly");
  return (await wrap<number>(tx.objectStore(store).count(key))) > 0;
}

/** Keys in a store, without reading the values. */
export async function getAllKeys(db: IDBDatabase, store: StoreName): Promise<IDBValidKey[]> {
  const tx = db.transaction(store, "readonly");
  return wrap<IDBValidKey[]>(tx.objectStore(store).getAllKeys());
}
