import { finiteNumber } from "./http";

const CALLSIGN = /^[A-Za-z0-9_-]{1,16}$/;

/** Accepts plain callsigns only. Anything else is dropped, so markup or control text never reaches a label. */
export function parseCallsign(value: unknown): string | null {
  return typeof value === "string" && CALLSIGN.test(value) ? value : null;
}

export function parseLatLon(lat: unknown, lon: unknown): { latitude: number; longitude: number } | null {
  const latitude = finiteNumber(lat);
  const longitude = finiteNumber(lon);
  if (latitude === null || longitude === null) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return { latitude, longitude };
}

export function parseHeading(value: unknown): number | null {
  const n = finiteNumber(value);
  if (n === null || n < 0 || n > 360) return null;
  return n === 360 ? 0 : n;
}

const AIRBAND_MIN_MHZ = 118;
const AIRBAND_UPPER_EXCLUSIVE_MHZ = 138;

/** Accepts a number or a decimal string. Values outside 118 to 137.999 MHz, such as observer placeholders, give null. */
export function parseAirbandMhz(value: unknown): number | null {
  const n = typeof value === "string" && /^\d{2,3}(\.\d{1,3})?$/.test(value) ? Number(value) : finiteNumber(value);
  return n !== null && n >= AIRBAND_MIN_MHZ && n < AIRBAND_UPPER_EXCLUSIVE_MHZ ? n : null;
}
