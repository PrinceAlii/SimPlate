import type { MetarReport } from "@simplate/providers";
import { parseReport } from "./proxy";

/**
 * The last timestamped report for each station, kept on this device so the map can show it when the
 * feed fails or the device is offline (R15.3). Reports stay in this browser and are not sent or
 * shared. What is read back is checked again, because storage can be edited.
 */

export const REPORTS_KEY = "simplate.weather.reports";
const MAX_REPORTS = 40;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function loadReports(storage: StorageLike | undefined): MetarReport[] {
  try {
    const raw = storage?.getItem(REPORTS_KEY);
    if (!raw) return [];
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const reports: MetarReport[] = [];
    for (const entry of value as unknown[]) {
      const report = parseReport(entry);
      if (report) reports.push(report);
    }
    return reports.slice(0, MAX_REPORTS);
  } catch {
    return [];
  }
}

/** Keeps the newest reports. Returns false when the browser refused the write. */
export function saveReports(storage: StorageLike | undefined, reports: readonly MetarReport[]): boolean {
  try {
    if (!storage) return false;
    const newest = [...reports].sort((a, b) => b.observedAt - a.observedAt).slice(0, MAX_REPORTS);
    storage.setItem(REPORTS_KEY, JSON.stringify(newest));
    return true;
  } catch {
    return false;
  }
}
