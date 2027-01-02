/**
 * Runway headings and magnetic variation the pilot entered. SimPlate carries no airport or
 * runway database, so these values come from the pilot and stay on this device. A runway wind
 * component is computed only when both are present.
 */

export interface RunwayInput {
  /** Runway heading in degrees magnetic, 1 to 360. */
  headingDeg: number;
  /** Magnetic variation in degrees, east positive, from -180 to 180. */
  variationDegEast: number;
}

export const RUNWAYS_KEY = "simplate.runways";

type StorageLike = Pick<Storage, "getItem" | "setItem">;
export type RunwayTable = Record<string, RunwayInput>;

export const runwayKey = (icao: string, runway: string) => `${icao.toUpperCase()}/${runway.toUpperCase()}`;

export function validRunwayInput(value: unknown): value is RunwayInput {
  if (typeof value !== "object" || value === null) return false;
  const { headingDeg, variationDegEast } = value as Record<string, unknown>;
  return (
    typeof headingDeg === "number" && Number.isFinite(headingDeg) && headingDeg >= 1 && headingDeg <= 360 &&
    typeof variationDegEast === "number" && Number.isFinite(variationDegEast) && variationDegEast >= -180 && variationDegEast <= 180
  );
}

export function loadRunways(storage: StorageLike | undefined): RunwayTable {
  try {
    const raw = storage?.getItem(RUNWAYS_KEY);
    if (!raw) return {};
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const table: RunwayTable = {};
    for (const [key, entry] of Object.entries(value)) {
      if (/^[A-Z0-9]{4}\/(0[1-9]|[12][0-9]|3[0-6])[LRC]?$/.test(key) && validRunwayInput(entry)) {
        table[key] = { headingDeg: entry.headingDeg, variationDegEast: entry.variationDegEast };
      }
    }
    return table;
  } catch {
    return {};
  }
}

export function saveRunways(storage: StorageLike | undefined, table: RunwayTable): boolean {
  try {
    if (!storage) return false;
    storage.setItem(RUNWAYS_KEY, JSON.stringify(table));
    return true;
  } catch {
    return false;
  }
}

export type RunwayFormCheck =
  | { ok: true; value: RunwayInput }
  | { ok: false; field: "heading" | "variation" };

/** Reads the two form fields. Variation is a magnitude with a side, so a pilot never types a sign. */
export function readRunwayForm(heading: string, variation: string, side: "east" | "west"): RunwayFormCheck {
  const h = Number(heading.trim());
  if (heading.trim() === "" || !Number.isFinite(h) || h < 1 || h > 360) return { ok: false, field: "heading" };
  const v = Number(variation.trim());
  if (variation.trim() === "" || !Number.isFinite(v) || v < 0 || v > 180) return { ok: false, field: "variation" };
  return { ok: true, value: { headingDeg: h, variationDegEast: side === "east" ? v : -v } };
}
