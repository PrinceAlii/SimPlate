import { deleteValues, getAllKeys, getAllValues, getValue, isQuotaError, putValues, STORES } from "./idb";

export interface LibraryItem {
  sha256: string;
  /** The filename as the pilot's device supplied it. Untrusted text. */
  name: string;
  size: number;
  pageCount: number;
  importedAt: string;
}

export type ImportFailure = "not_pdf" | "unreadable" | "encrypted" | "hash_mismatch" | "storage_quota_exceeded" | "storage_unavailable";

export class ImportError extends Error {
  constructor(readonly reason: ImportFailure) {
    super(reason);
    this.name = "ImportError";
  }
}

/** Opens the bytes with a PDF parser and returns the page count. Throws ImportError("unreadable" | "encrypted"). */
export type InspectPdf = (bytes: ArrayBuffer) => Promise<{ pageCount: number }>;

export interface ImportResult {
  item: LibraryItem;
  /** True when a PDF with the same SHA-256 was already in the library. Nothing was written. */
  alreadyImported: boolean;
}

/** Private PDFs kept on this device. The original bytes are stored exactly as read, keyed by their SHA-256. */
export interface LibraryStore {
  list(): Promise<LibraryItem[]>;
  get(sha256: string): Promise<LibraryItem | undefined>;
  /** Fresh copy of the stored bytes, or undefined if they are not on this device. */
  readBytes(sha256: string): Promise<ArrayBuffer | undefined>;
  /** SHA-256 of every file whose bytes are stored, read without loading the bytes. */
  storedHashes(): Promise<Set<string>>;
  /** Hashes the stored bytes again and compares them with the SHA-256 they are filed under. */
  verify(sha256: string): Promise<"ok" | "missing" | "changed">;
  /** Removes the file and its library entry from this device. Notes and calibrations stay saved. */
  remove(sha256: string): Promise<void>;
  /**
   * Stores the file's original bytes and SHA-256. When `expectedSha256` is given and the file
   * differs, nothing is stored and the import fails with "hash_mismatch". When `availableBytes` is
   * given and the file is larger, nothing is stored and the import fails with "storage_quota_exceeded".
   */
  importFile(
    file: Blob & { name?: string },
    inspect: InspectPdf,
    options?: { now?: Date; expectedSha256?: string; availableBytes?: number },
  ): Promise<ImportResult>;
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function hasPdfHeader(bytes: ArrayBuffer): boolean {
  const head = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 1024));
  const marker = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
  outer: for (let i = 0; i + marker.length <= head.length; i++) {
    for (let j = 0; j < marker.length; j++) if (head[i + j] !== marker[j]) continue outer;
    return true;
  }
  return false;
}

export function createLibraryStore(db: IDBDatabase): LibraryStore {
  return {
    async list() {
      const items = await getAllValues<LibraryItem>(db, STORES.library);
      return items.sort((a, b) => b.importedAt.localeCompare(a.importedAt));
    },
    get(sha256) {
      return getValue<LibraryItem>(db, STORES.library, sha256);
    },
    async readBytes(sha256) {
      const asset = await getValue<{ sha256: string; bytes: ArrayBuffer }>(db, STORES.assets, sha256);
      return asset?.bytes;
    },
    async storedHashes() {
      return new Set((await getAllKeys(db, STORES.assets)).filter((key): key is string => typeof key === "string"));
    },
    async verify(sha256) {
      const asset = await getValue<{ sha256: string; bytes: ArrayBuffer }>(db, STORES.assets, sha256);
      if (!asset) return "missing";
      return (await sha256Hex(asset.bytes)) === sha256 ? "ok" : "changed";
    },
    async remove(sha256) {
      await deleteValues(db, [
        { store: STORES.assets, key: sha256 },
        { store: STORES.library, key: sha256 },
      ]);
    },
    async importFile(file, inspect, options = {}) {
      const now = options.now ?? new Date();
      const bytes = await file.arrayBuffer();
      if (!hasPdfHeader(bytes)) throw new ImportError("not_pdf");
      const { pageCount } = await inspect(bytes.slice(0));
      const sha256 = await sha256Hex(bytes);
      if (options.expectedSha256 !== undefined && options.expectedSha256 !== sha256) throw new ImportError("hash_mismatch");
      const tooLarge = options.availableBytes !== undefined && bytes.byteLength > options.availableBytes;
      const existing = await getValue<LibraryItem>(db, STORES.library, sha256);
      if (existing) {
        // The record can outlive its bytes (storage cleared, partial write). Restore them from this file.
        const stored = await getValue<{ sha256: string }>(db, STORES.assets, sha256);
        if (!stored) {
          if (tooLarge) throw new ImportError("storage_quota_exceeded");
          try {
            await putValues(db, [{ store: STORES.assets, value: { sha256, bytes } }]);
          } catch (error) {
            throw new ImportError(isQuotaError(error) ? "storage_quota_exceeded" : "storage_unavailable");
          }
        }
        return { item: existing, alreadyImported: true };
      }
      if (tooLarge) throw new ImportError("storage_quota_exceeded");
      const item: LibraryItem = {
        sha256,
        name: file.name && file.name.length > 0 ? file.name : "Untitled.pdf",
        size: bytes.byteLength,
        pageCount,
        importedAt: now.toISOString(),
      };
      try {
        await putValues(db, [
          { store: STORES.assets, value: { sha256, bytes } },
          { store: STORES.library, value: item },
        ]);
      } catch (error) {
        throw new ImportError(isQuotaError(error) ? "storage_quota_exceeded" : "storage_unavailable");
      }
      return { item, alreadyImported: false };
    },
  };
}

/** Filename without the extension, for titles. The full name stays available as data. */
export function displayName(name: string): string {
  return name.replace(/\.pdf$/i, "") || name;
}

export function chartIdFor(sha256: string): string {
  return `pdf_${sha256.slice(0, 24)}`;
}
