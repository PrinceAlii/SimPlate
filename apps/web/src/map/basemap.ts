/**
 * OpenFreeMap constants. Every value here comes from `docs/providers/openfreemap.md`, read from
 * https://openfreemap.org/tos/ and https://openfreemap.org/ on 2027-01-01. Re-read that record
 * before changing a number.
 */

export const OPENFREEMAP_ORIGIN = "https://tiles.openfreemap.org";

/** The style URL the provider's examples use. A custom style would have to be hosted by SimPlate. */
export const OPENFREEMAP_STYLE_URL = `${OPENFREEMAP_ORIGIN}/styles/liberty`;

/**
 * Limits for one offline download started by the user (terms, "Offline"): at most 3,000 tiles and
 * 50 MB and at most 4 parallel requests. A web app needs no User-Agent, because the browser sends a
 * Referer. Every request of a download counts as a tile here: style, TileJSON, sprites and glyphs
 * included. Larger areas have to be saved as several downloads, each started by the user.
 */
export const OPENFREEMAP_DOWNLOAD_LIMITS = {
  maxRequests: 3000,
  maxBytes: 50_000_000,
  maxParallel: 4,
} as const;

/**
 * Requests kept free for retries. A download plans at most `maxRequests` minus this many requests,
 * so a retry cannot push the total over the limit.
 */
export const RETRY_RESERVE = 100;

/**
 * The string the terms require next to a map that uses this basemap: "OpenFreeMap © OpenMapTiles
 * Data from OpenStreetMap". The OpenMapTiles and OpenStreetMap parts are required by their
 * licences. SimPlate shows the full string in every map mode, including an offline copy.
 */
export const OPENFREEMAP_ATTRIBUTION = [
  { text: "OpenFreeMap", href: "https://openfreemap.org/" },
  { text: "© OpenMapTiles", href: "https://openmaptiles.org/" },
  { text: "Data from", href: null },
  { text: "OpenStreetMap", href: "https://www.openstreetmap.org/copyright" },
] as const;

export const OPENFREEMAP_ATTRIBUTION_TEXT = OPENFREEMAP_ATTRIBUTION.map((part) => part.text).join(" ");

/** A style with no data source, used when the basemap cannot load so the route still draws. */
export const BLANK_STYLE = {
  version: 8 as const,
  sources: {},
  layers: [{ id: "blank-background", type: "background" as const, paint: { "background-color": "#e9edf1" } }],
};

/** True for a URL the basemap may request. Nothing else is ever fetched for a pack. */
export function isOpenFreeMapUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.origin === OPENFREEMAP_ORIGIN && parsed.username === "" && parsed.password === "";
  } catch {
    return false;
  }
}
