import type { ShellStatus } from "./readiness";

const CACHE_PREFIX = "simplate-shell-";
export const SERVICE_WORKER_URL = `${import.meta.env.BASE_URL}sw.js`;

interface WorkerStatus {
  version: string;
  expected: number;
  cached: number;
}

export type ApplyResult = "applied" | "busy" | "none" | "failed";

export interface ShellController {
  /** The app files as this device holds them now. Asks the active worker. */
  status(): Promise<ShellStatus>;
  /** Fetches any missing app file again. Needs the network. */
  repair(): Promise<ShellStatus>;
  /** Whether an app-file cache existed before this page registered a worker. Null when the browser cannot say. */
  cacheAtLaunch(): Promise<boolean | null>;
  /** True while a newer version is installed and waiting. */
  updateReady(): boolean;
  /**
   * Switches to the waiting version and reloads. The caller must only call this when no flight is
   * open. The worker also refuses while another SimPlate window is open.
   */
  applyUpdate(): Promise<ApplyResult>;
  subscribe(listener: () => void): () => void;
}

/** Sends one message and waits for the reply on a private channel. Null when nothing answers. */
function ask<T>(worker: ServiceWorker, message: { type: string }, timeoutMs = 5000): Promise<T | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = window.setTimeout(() => resolve(null), timeoutMs);
    channel.port1.onmessage = (event: MessageEvent<T>) => {
      window.clearTimeout(timer);
      resolve(event.data);
    };
    worker.postMessage(message, [channel.port2]);
  });
}

const toStatus = (reply: WorkerStatus | null): ShellStatus =>
  reply === null ? { state: "preparing" } : reply.cached >= reply.expected ? { state: "ready", version: reply.version } : { state: "incomplete" };

export const unsupportedShell: ShellController = {
  status: () => Promise.resolve({ state: "unsupported" }),
  repair: () => Promise.resolve({ state: "unsupported" }),
  cacheAtLaunch: () => Promise.resolve(null),
  updateReady: () => false,
  applyUpdate: () => Promise.resolve("none"),
  subscribe: () => () => undefined,
};

/**
 * Registers the service worker. The worker only exists in a production build on a secure origin.
 * It never takes over a page that an older version is serving, and a new version waits until the
 * pilot asks for it from the flights screen or all windows are closed.
 */
export function registerShell(): ShellController {
  if (!import.meta.env.PROD || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return unsupportedShell;
  const container = navigator.serviceWorker;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  let registration: ServiceWorkerRegistration | undefined;
  let waiting = false;
  let applying = false;

  const sync = () => {
    const next = !!registration?.waiting && !!container.controller;
    if (next !== waiting) {
      waiting = next;
      notify();
    }
  };
  const watch = (worker: ServiceWorker | null) => {
    worker?.addEventListener("statechange", () => {
      sync();
      notify();
    });
  };

  // Read before registering, so a cache that the worker is about to create is not mistaken for an older one.
  const cacheAtLaunch: Promise<boolean | null> =
    typeof caches === "undefined"
      ? Promise.resolve(null)
      : caches.keys().then((keys) => keys.some((key) => key.startsWith(CACHE_PREFIX)), () => null);

  const ready = cacheAtLaunch
    .then(() => container.register(SERVICE_WORKER_URL, { scope: import.meta.env.BASE_URL, updateViaCache: "none" }))
    .then((reg) => {
      registration = reg;
      watch(reg.installing);
      reg.addEventListener("updatefound", () => {
        watch(reg.installing);
        notify();
      });
      sync();
      reg.update().catch(() => undefined);
      return reg;
    })
    .catch(() => undefined);

  container.addEventListener("controllerchange", () => {
    // Only a reload the pilot asked for replaces the running version.
    if (applying) window.location.reload();
    else notify();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") registration?.update().catch(() => undefined);
  });

  const worker = async (): Promise<ServiceWorker | null> => {
    const reg = await ready;
    if (!reg) return null;
    if (reg.active) return reg.active;
    const timeout = new Promise<undefined>((resolve) => window.setTimeout(() => resolve(undefined), 15_000));
    return (await Promise.race([container.ready, timeout]))?.active ?? null;
  };

  return {
    async status() {
      // Nothing is sent to the current version while the next one takes over.
      if (applying) return { state: "preparing" };
      const active = await worker();
      if (!active) return { state: "preparing" };
      return toStatus(await ask<WorkerStatus>(active, { type: "status" }));
    },
    async repair() {
      if (applying) return { state: "preparing" };
      const active = await worker();
      if (!active) return { state: "preparing" };
      return toStatus(await ask<WorkerStatus>(active, { type: "repair" }, 30_000));
    },
    cacheAtLaunch: () => cacheAtLaunch,
    updateReady: () => waiting,
    async applyUpdate() {
      const next = registration?.waiting;
      if (!next || !container.controller) return "none";
      // The controller changes while the worker is still answering, so the reload must already be allowed.
      applying = true;
      // A busy machine can take several seconds to activate, so this waits longer than a status check. The pilot can press the button again.
      const reply = await ask<{ ok: boolean }>(next, { type: "skip-waiting" }, 10_000);
      if (reply?.ok) return "applied";
      applying = false;
      return reply ? "busy" : "failed";
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
