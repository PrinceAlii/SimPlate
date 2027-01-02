import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Services } from "../services";
import type { LibraryItem } from "../storage/libraryStore";
import { readFootprint, writeFootprint } from "./footprint";
import { readStorageInfo, requestPersistence, type StorageInfo } from "./quota";
import { computeReadiness, type Readiness } from "./readiness";
import type { ApplyResult, ShellController } from "./shell";

export interface OfflineView {
  /** Null until the first measurement finishes. */
  readiness: Readiness | null;
  /** The library as of the last measurement. */
  library: LibraryItem[];
  storage: StorageInfo | null;
  updateReady: boolean;
  /** Measures storage again and records what this device holds. Call after any change or failure. */
  refresh: () => Promise<void>;
  /** The pilot has read what was lost. The current state becomes the record. */
  acknowledge: () => Promise<void>;
  /** Removes a PDF from this device, then measures again. */
  remove: (item: LibraryItem) => Promise<void>;
  /** Asks the browser to keep this data. Returns whether it agreed. */
  keep: () => Promise<boolean>;
  applyUpdate: () => Promise<ApplyResult>;
}

/** Measures readiness from what storage holds now, not from anything remembered in memory. */
export async function measure(
  services: Services,
  shell: ShellController,
  options: { acknowledge?: boolean; isCurrent?: () => boolean; shellLostAtLaunch?: boolean } = {},
): Promise<{ readiness: Readiness; storage: StorageInfo; library: LibraryItem[] }> {
  // The worker can be slow to answer, so it is asked first. Storage is read after, and written at once.
  let status = await shell.status();
  if (status.state === "incomplete" && navigator.onLine) status = await shell.repair();
  const [library, storedHashes, flights, storage] = await Promise.all([
    services.library.list(),
    services.library.storedHashes(),
    services.flights.list(),
    readStorageInfo(),
  ]);
  const footprint = readFootprint();
  let readiness = computeReadiness({ library, storedHashes, flightCount: flights.length, footprint, shell: status, shellLostAtLaunch: options.shellLostAtLaunch ?? false });
  if (options.acknowledge) readiness = { ...readiness, lost: null };
  // While a loss is unread, the old record stays, so the next launch can still report it.
  if (readiness.lost === null && (options.isCurrent?.() ?? true)) {
    writeFootprint({
      flights: flights.length,
      charts: library.map(({ sha256, name }) => ({ sha256, name })),
      shellReady: status.state === "ready" || (status.state === "preparing" && footprint?.shellReady === true),
      recordedAt: new Date().toISOString(),
    });
  }
  return { readiness, storage, library };
}

export function useOffline(services: Services | null, shell: ShellController): OfflineView {
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [library, setLibrary] = useState<LibraryItem[]>([]);
  const [updateReady, setUpdateReady] = useState(() => shell.updateReady());
  const run = useRef(0);
  // Decided once, from the record as it stood before this page wrote anything and the cache as it stood before a worker ran.
  const launchFootprint = useRef(readFootprint());
  const shellLost = useRef<Promise<boolean> | null>(null);
  shellLost.current ??= shell.cacheAtLaunch().then((present) => launchFootprint.current?.shellReady === true && present === false);
  const shellAcknowledged = useRef(false);

  const refresh = useCallback(
    async (options: { acknowledge?: boolean } = {}) => {
      if (!services) return;
      const id = (run.current += 1);
      try {
        const lost = !shellAcknowledged.current && (await shellLost.current);
        const next = await measure(services, shell, { ...options, shellLostAtLaunch: lost === true, isCurrent: () => id === run.current });
        if (id !== run.current) return;
        setReadiness(next.readiness);
        setStorage(next.storage);
        setLibrary(next.library);
      } catch {
        // Storage that cannot be read leaves the last measurement in place.
      }
    },
    [services, shell],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(
    () =>
      shell.subscribe(() => {
        setUpdateReady(shell.updateReady());
        void refresh();
      }),
    [shell, refresh],
  );

  // A restored connection is the moment a missing app file can be fetched again.
  useEffect(() => {
    const onOnline = () => void refresh();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [refresh]);

  const acknowledge = useCallback(() => {
    shellAcknowledged.current = true;
    return refresh({ acknowledge: true });
  }, [refresh]);
  const keep = useCallback(async () => {
    const granted = await requestPersistence();
    await refresh();
    return granted;
  }, [refresh]);
  const remove = useCallback(
    async (item: LibraryItem) => {
      await services?.library.remove(item.sha256);
      await refresh();
    },
    [services, refresh],
  );
  const applyUpdate = useCallback(() => shell.applyUpdate(), [shell]);
  const plainRefresh = useCallback(() => refresh(), [refresh]);

  return useMemo(
    () => ({ readiness, library, storage, updateReady, refresh: plainRefresh, acknowledge, keep, remove, applyUpdate }),
    [readiness, library, storage, updateReady, plainRefresh, acknowledge, keep, remove, applyUpdate],
  );
}
