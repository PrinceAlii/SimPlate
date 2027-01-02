import type { FetchLike, FetchResponseLike, ProviderId } from "@simplate/providers";
import { CLIENT_NAME, MAX_UPSTREAM_BYTES, UPSTREAM_HOST } from "./config";

/** The platform `fetch`, looked up at call time so a test can replace it. */
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export const platformFetch: Fetcher = (url, init) => globalThis.fetch(url, init);

/**
 * Wraps `fetch` for one provider. It refuses any URL that is not https on the provider's own host,
 * sends a fixed header set, and does not follow redirects, so no request can reach another host.
 * A refusal throws, and the adapter reports it as `offline`.
 */
export function guardedFetch(provider: ProviderId, fetcher: Fetcher = platformFetch): FetchLike {
  return async (url, init): Promise<FetchResponseLike> => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      throw new Error("upstream_refused");
    }
    if (
      target.protocol !== "https:" ||
      target.hostname !== UPSTREAM_HOST[provider] ||
      target.port !== "" ||
      target.username !== "" ||
      target.password !== ""
    ) {
      throw new Error("upstream_refused");
    }
    const response = await fetcher(target.href, {
      method: "GET",
      redirect: "manual",
      headers: { accept: "application/json", "user-agent": CLIENT_NAME },
      ...(init?.signal === undefined ? {} : { signal: init.signal }),
    });
    const declared = response.headers.get("content-length");
    if (declared !== null && /^\d+$/.test(declared) && Number(declared) > MAX_UPSTREAM_BYTES) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error("upstream_refused");
    }
    return response;
  };
}
