/*
 * SimPlate service worker. build/serviceWorkerPlugin.ts copies this file to dist/sw.js and replaces
 * the two placeholders below with the build version and the list of files with their SHA-256.
 *
 * Update rules:
 * - A new version installs into its own cache and then waits. It never calls skipWaiting by itself.
 *   The page asks for it, and only from the flights screen.
 * - The worker refuses that request while any other SimPlate window is open, so a version never
 *   changes under a window that may hold an open flight.
 * - A failed or mismatching install deletes its partial cache and leaves the current version as it was.
 * - The previous cache is deleted only when the new version activates.
 */
const VERSION = "__SW_VERSION__";
const PRECACHE = ["__SW_PRECACHE__"];
const PREFIX = "simplate-shell-";
const CACHE = PREFIX + VERSION;

const urlFor = (path) => new URL(path, self.registration.scope).href;
const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** Fetches one file past the HTTP cache, checks its SHA-256 and stores it. */
async function store(cache, [path, sha256]) {
  const request = new Request(urlFor(path), { cache: "reload" });
  const response = await fetch(request);
  if (!response.ok) throw new Error("Fetch failed: " + path);
  const digest = hex(await crypto.subtle.digest("SHA-256", await response.clone().arrayBuffer()));
  if (digest !== sha256) throw new Error("Hash mismatch: " + path);
  await cache.put(request, response);
}

async function status() {
  const expected = PRECACHE.length;
  if (!(await caches.has(CACHE))) return { version: VERSION, expected, cached: 0 };
  const cache = await caches.open(CACHE);
  const have = new Set((await cache.keys()).map((request) => request.url));
  return { version: VERSION, expected, cached: PRECACHE.filter(([path]) => have.has(urlFor(path))).length };
}

async function repair() {
  const cache = await caches.open(CACHE);
  const have = new Set((await cache.keys()).map((request) => request.url));
  const missing = PRECACHE.filter(([path]) => !have.has(urlFor(path)));
  try {
    await Promise.all(missing.map((entry) => store(cache, entry)));
  } catch {
    // Offline or a bad file. The status below tells the page what is still missing.
  }
  return status();
}

async function requestSkip() {
  // A window that is closing can keep this query waiting. If the count is not known in time, refuse.
  const windows = await Promise.race([
    self.clients.matchAll({ type: "window", includeUncontrolled: true }),
    new Promise((resolve) => setTimeout(() => resolve(null), 2000)),
  ]);
  if (windows === null || windows.length > 1) return { ok: false, reason: "busy" };
  // Answer first. Activation waits for the current version to finish what it is doing.
  void self.skipWaiting();
  return { ok: true };
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        await Promise.all(PRECACHE.map((entry) => store(cache, entry)));
      } catch (error) {
        await caches.delete(CACHE);
        throw error;
      }
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const others = (await caches.keys()).filter((key) => key.startsWith(PREFIX) && key !== CACHE);
      await Promise.all(others.map((key) => caches.delete(key)));
      // Take over open pages only on a first install. An update reaches a page only through a reload.
      if (others.length === 0) await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data ?? {};
  const port = event.ports[0];
  const answer = (work) => event.waitUntil(work.then((result) => port?.postMessage(result)));
  if (data.type === "status") answer(status());
  else if (data.type === "repair") answer(repair());
  else if (data.type === "skip-waiting") answer(requestSkip());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || request.headers.has("range")) return;
  if (!request.url.startsWith(self.registration.scope) || request.url === self.location.href) return;
  event.respondWith(
    (async () => {
      const target = request.mode === "navigate" ? urlFor("index.html") : request;
      const hit = await caches.match(target, { cacheName: CACHE });
      return hit ?? fetch(request);
    })(),
  );
});
