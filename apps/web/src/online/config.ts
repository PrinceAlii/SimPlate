import type { NetworkSelection } from "@simplate/providers";

/**
 * Where the weather and network layers get their data, and which layers are on. Both live on this
 * device only. The service address points at a SimPlate provider proxy (`services/cloud`).
 * With no address, the layers are off and the map says so.
 */

export interface OnlineSettings {
  /** The address the pilot entered, or null to use the address this build was made with. */
  serviceUrl: string | null;
  /** Null until the pilot chooses. Weather then follows whether a service address exists. */
  weather: boolean | null;
  network: NetworkSelection;
}

export const DEFAULT_SETTINGS: OnlineSettings = { serviceUrl: null, weather: null, network: "off" };
export const SETTINGS_KEY = "simplate.online";

export type ServiceUrlCheck = { ok: true; url: string } | { ok: false; reason: "empty" | "invalid" | "insecure" | "not_plain" };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Checks and normalizes a service address. The address must be https, except for a local
 * development host. It may carry a path prefix and nothing else: no credentials, query or fragment.
 * The result has no trailing slash.
 */
export function normalizeServiceUrl(input: string): ServiceUrlCheck {
  const text = input.trim();
  if (text === "") return { ok: false, reason: "empty" };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname))) {
    return { ok: false, reason: url.protocol === "http:" ? "insecure" : "invalid" };
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "" || /\s/.test(text)) return { ok: false, reason: "not_plain" };
  return { ok: true, url: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
}

/** The address in use: the pilot's, else the build's. A saved address that fails the check counts as none. */
export function effectiveServiceUrl(settings: OnlineSettings, buildDefault: string | undefined): string | null {
  if (settings.serviceUrl !== null) {
    const checked = normalizeServiceUrl(settings.serviceUrl);
    return checked.ok ? checked.url : null;
  }
  if (buildDefault === undefined) return null;
  const checked = normalizeServiceUrl(buildDefault);
  return checked.ok ? checked.url : null;
}

export const weatherEnabled = (settings: OnlineSettings, serviceUrl: string | null): boolean => serviceUrl !== null && (settings.weather ?? true);

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function readSettings(storage: StorageLike | undefined): OnlineSettings {
  try {
    const raw = storage?.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return DEFAULT_SETTINGS;
    const { serviceUrl, weather, network } = value as Record<string, unknown>;
    return {
      serviceUrl: typeof serviceUrl === "string" && normalizeServiceUrl(serviceUrl).ok ? serviceUrl : null,
      weather: typeof weather === "boolean" ? weather : null,
      network: network === "vatsim" || network === "ivao" ? network : "off",
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** Returns false when the browser refused the write. */
export function writeSettings(storage: StorageLike | undefined, settings: OnlineSettings): boolean {
  try {
    if (!storage) return false;
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}
