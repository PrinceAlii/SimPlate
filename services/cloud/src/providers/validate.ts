import type { NetworkId } from "@simplate/providers";
import { MAX_STATIONS } from "./config";

export const ICAO_PATTERN = /^[A-Z0-9]{4}$/;

const MAX_IDS_LENGTH = MAX_STATIONS * 5 - 1;

export type Target = { readonly kind: "metar" } | { readonly kind: "network"; readonly id: NetworkId };

/** Exact paths only. Anything else under the prefix is unknown. */
export function matchTarget(pathname: string): Target | null {
  if (pathname === "/v1/providers/weather/metar") return { kind: "metar" };
  if (pathname === "/v1/providers/network/vatsim") return { kind: "network", id: "vatsim" };
  if (pathname === "/v1/providers/network/ivao") return { kind: "network", id: "ivao" };
  return null;
}

/** A network route takes no query at all. */
export function hasNoQuery(url: URL): boolean {
  return url.search === "";
}

/**
 * `ids` is the only parameter and appears once: one to MAX_STATIONS comma-separated four-character
 * identifiers of letters and digits. Case is normalized to upper case, repeats are removed, and
 * the list is sorted, so the same stations always produce the same request upstream.
 */
export function parseMetarIds(url: URL): string[] | null {
  const keys = [...url.searchParams.keys()];
  if (keys.length !== 1 || keys[0] !== "ids") return null;
  const raw = url.searchParams.get("ids");
  if (raw === null || raw.length === 0 || raw.length > MAX_IDS_LENGTH) return null;
  const parts = raw.split(",");
  if (parts.length > MAX_STATIONS) return null;
  const ids = new Set<string>();
  for (const part of parts) {
    const id = part.toUpperCase();
    if (!/^[A-Za-z0-9]{4}$/.test(part) || !ICAO_PATTERN.test(id)) return null;
    ids.add(id);
  }
  return [...ids].sort();
}
