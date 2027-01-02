/** What the browser says about storage for this origin. Every number is an estimate. */
export interface StorageInfo {
  /** Bytes in use and bytes the browser allows, or null when the browser does not say. */
  usage: number | null;
  quota: number | null;
  /** True when the browser promised not to clear this data on its own. Null when it cannot say. */
  persisted: boolean | null;
}

type StorageManagerLike = Pick<StorageManager, "estimate" | "persisted" | "persist">;

const manager = (): StorageManagerLike | undefined => (typeof navigator === "undefined" ? undefined : navigator.storage);

export async function readStorageInfo(storage: StorageManagerLike | undefined = manager()): Promise<StorageInfo> {
  const none: StorageInfo = { usage: null, quota: null, persisted: null };
  if (!storage) return none;
  const [estimate, persisted] = await Promise.all([
    storage.estimate?.().catch(() => undefined),
    storage.persisted?.().catch(() => undefined),
  ]);
  return {
    usage: typeof estimate?.usage === "number" ? estimate.usage : null,
    quota: typeof estimate?.quota === "number" ? estimate.quota : null,
    persisted: typeof persisted === "boolean" ? persisted : null,
  };
}

/** Bytes still free by the browser's estimate, or undefined when it gives no estimate. */
export function freeBytes(info: StorageInfo): number | undefined {
  return info.usage === null || info.quota === null ? undefined : Math.max(0, info.quota - info.usage);
}

/** Asks the browser to keep this data. The answer is the browser's, and some browsers decide without asking the pilot. */
export async function requestPersistence(storage: StorageManagerLike | undefined = manager()): Promise<boolean> {
  if (!storage?.persist) return false;
  try {
    return await storage.persist();
  } catch {
    return false;
  }
}

const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** Decimal units, as file managers show them. */
export function formatBytes(bytes: number, locale?: string): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)} ${UNITS[unit]}`;
}
