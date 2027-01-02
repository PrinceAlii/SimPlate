import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { downloadBasemap, cacheNameFor, previewBasemap, readBasemap, removeBasemap, type BasemapPreview, type BasemapStatus, type DownloadFailure, type KeyValueLike, type PackDeps } from "./basemapPack";
import type { RoutePlot } from "./geo";

export type BasemapJob =
  | { state: "idle" }
  | { state: "running"; done: number; total: number; bytes: number }
  | { state: "failed"; reason: DownloadFailure | "unsupported" };

export interface BasemapController {
  /** False when the browser has no Cache Storage. The map still works online. */
  supported: boolean;
  /** Null until the first read finishes. */
  status: BasemapStatus | null;
  job: BasemapJob;
  preview: BasemapPreview | null;
  /** The cache that holds the stored basemap while it is ready, or null. */
  storedCache: string | null;
  download: () => void;
  cancel: () => void;
  remove: () => Promise<void>;
  refresh: () => Promise<void>;
}

const markers: KeyValueLike = {
  getItem(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Without the marker an eviction is reported as "not downloaded" instead of "missing".
    }
  },
  removeItem(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      // Nothing to remove.
    }
  },
};

const supported = () => typeof caches !== "undefined";

function realDeps(): PackDeps {
  return { caches, markers, fetch: (url, init) => fetch(url, { ...init, credentials: "omit" }) };
}

/** The flight-area basemap on this device: what it holds, and the download the pilot starts. */
export function useBasemap(flightId: string, plot: RoutePlot): BasemapController {
  const [status, setStatus] = useState<BasemapStatus | null>(null);
  const [job, setJob] = useState<BasemapJob>({ state: "idle" });
  const controller = useRef<AbortController | null>(null);
  const points = plot.line;
  const preview = useMemo(() => previewBasemap(points), [points]);

  const refresh = useCallback(async () => {
    if (!supported()) {
      setStatus({ state: "none" });
      return;
    }
    try {
      setStatus(await readBasemap(flightId, realDeps()));
    } catch {
      setStatus({ state: "none" });
    }
  }, [flightId]);

  // Readiness is read from the stored files whenever a flight opens.
  useEffect(() => {
    void refresh();
    return () => controller.current?.abort();
  }, [refresh]);

  const download = useCallback(() => {
    if (controller.current) return;
    if (!supported()) {
      setJob({ state: "failed", reason: "unsupported" });
      return;
    }
    const abort = new AbortController();
    controller.current = abort;
    setJob({ state: "running", done: 0, total: 0, bytes: 0 });
    void downloadBasemap({ flightId, points }, realDeps(), {
      signal: abort.signal,
      onProgress: (p) => setJob({ state: "running", ...p }),
    })
      .then((result) => {
        if (abort.signal.aborted && !result.ok) setJob({ state: "idle" });
        else setJob(result.ok ? { state: "idle" } : { state: "failed", reason: result.reason });
      })
      .catch(() => setJob({ state: "failed", reason: "service" }))
      .finally(() => {
        controller.current = null;
        void refresh();
      });
  }, [flightId, points, refresh]);

  const cancel = useCallback(() => controller.current?.abort(), []);
  const remove = useCallback(async () => {
    if (supported()) await removeBasemap(flightId, realDeps()).catch(() => undefined);
    setJob({ state: "idle" });
    await refresh();
  }, [flightId, refresh]);

  const storedCache = status?.state === "ready" ? cacheNameFor(flightId, status.manifest.revision) : null;
  return { supported: supported(), status, job, preview, storedCache, download, cancel, remove, refresh };
}
