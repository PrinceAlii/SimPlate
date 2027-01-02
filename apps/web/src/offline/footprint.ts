/**
 * A small record of what this device held at the last launch or change, kept in localStorage,
 * apart from IndexedDB and Cache Storage. If the database or the app cache is cleared and this
 * record survives, the next launch can say what is gone. If the browser clears all site data at
 * once, this record goes with it, and nothing inside the page can tell.
 */
export interface FootprintChart {
  sha256: string;
  name: string;
}

export interface Footprint {
  flights: number;
  charts: FootprintChart[];
  /** True when the app files were ready for offline start. */
  shellReady: boolean;
  recordedAt: string;
}

export const FOOTPRINT_KEY = "simplate.footprint";
const MAX_CHARTS = 500;

type StorageLike = Pick<Storage, "getItem" | "setItem">;
const local = (): StorageLike | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

export function readFootprint(storage: StorageLike | undefined = local()): Footprint | null {
  try {
    const raw = storage?.getItem(FOOTPRINT_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const { flights, charts, shellReady, recordedAt } = value as Record<string, unknown>;
    if (typeof flights !== "number" || !Number.isFinite(flights) || !Array.isArray(charts) || typeof recordedAt !== "string") return null;
    const kept: FootprintChart[] = [];
    for (const chart of charts) {
      const entry = chart as Record<string, unknown> | null;
      if (entry && typeof entry["sha256"] === "string" && typeof entry["name"] === "string") kept.push({ sha256: entry["sha256"], name: entry["name"] });
    }
    return { flights: Math.max(0, Math.floor(flights)), charts: kept, shellReady: shellReady === true, recordedAt };
  } catch {
    return null;
  }
}

/** Returns false when the browser refused the write. The app keeps working and detection for this launch is simply absent. */
export function writeFootprint(footprint: Footprint, storage: StorageLike | undefined = local()): boolean {
  try {
    if (!storage) return false;
    storage.setItem(FOOTPRINT_KEY, JSON.stringify({ ...footprint, charts: footprint.charts.slice(0, MAX_CHARTS) }));
    return true;
  } catch {
    return false;
  }
}
