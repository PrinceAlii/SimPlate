import type { CacheLike, CacheStorageLike, KeyValueLike } from "../map/basemapPack";

/** In-memory stand-ins for Cache Storage and localStorage, for unit tests. */

interface StoredResponse {
  status: number;
  headers: [string, string][];
  body: ArrayBuffer;
}

export function memoryCaches(): CacheStorageLike & { names(): string[]; entries(name: string): string[]; evict(name: string, url: string): void } {
  const all = new Map<string, Map<string, StoredResponse>>();
  const cacheFor = (name: string): CacheLike => {
    const entries = all.get(name) ?? new Map<string, StoredResponse>();
    all.set(name, entries);
    return {
      async put(request, response) {
        entries.set(new URL(request).href, { status: response.status, headers: [...response.headers.entries()], body: await response.arrayBuffer() });
      },
      match(request) {
        const hit = entries.get(new URL(request).href);
        return Promise.resolve(hit ? new Response(hit.body.slice(0), { status: hit.status, headers: hit.headers }) : undefined);
      },
      keys() {
        return Promise.resolve([...entries.keys()].map((url) => ({ url })));
      },
    };
  };
  return {
    open: (name) => Promise.resolve(cacheFor(name)),
    keys: () => Promise.resolve([...all.keys()]),
    delete: (name) => Promise.resolve(all.delete(name)),
    names: () => [...all.keys()],
    entries: (name) => [...(all.get(name)?.keys() ?? [])],
    evict: (name, url) => void all.get(name)?.delete(new URL(url).href),
  };
}

export function memoryMarkers(): KeyValueLike & { clear(): void } {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
    clear: () => values.clear(),
  };
}
