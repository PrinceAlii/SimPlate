import type { AnnotationStep } from "@simplate/domain";
import { deleteValues, getRange, putValues, STORES } from "./idb";

/**
 * The annotation log for each flight on this device. It holds the steps the domain reducer takes
 * (operations, undo, redo, set names and visibility) in the order they were applied. Loading
 * replays them, so the state after a reload equals the state before it. Nothing here touches the PDF bytes.
 */
export interface AnnotationStore {
  /** Steps in the order they were appended. */
  load(flightId: string): Promise<AnnotationStep[]>;
  /** Appends one step. The order is fixed when this is called, not when the write finishes. */
  append(flightId: string, step: AnnotationStep): Promise<void>;
  removeFlight(flightId: string): Promise<void>;
}

const MAX_SEQUENCE = Number.MAX_SAFE_INTEGER;
const rangeOf = (flightId: string) => IDBKeyRange.bound([flightId, 0], [flightId, MAX_SEQUENCE]);

export function createAnnotationStore(db: IDBDatabase): AnnotationStore {
  const next = new Map<string, number>();
  const initialising = new Map<string, Promise<void>>();

  const lastSequence = (flightId: string): Promise<number> =>
    new Promise((resolve, reject) => {
      const request = db.transaction(STORES.annotations, "readonly").objectStore(STORES.annotations).getAllKeys(rangeOf(flightId));
      request.onsuccess = () => {
        const last = request.result.at(-1);
        resolve(Array.isArray(last) && typeof last[1] === "number" ? last[1] : -1);
      };
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
    });

  // One lookup per flight, shared by every append that arrives before it finishes. The sequence
  // is then taken without a pause, so two quick appends never share a key.
  const ready = (flightId: string): Promise<void> => {
    if (next.has(flightId)) return Promise.resolve();
    let pending = initialising.get(flightId);
    if (pending === undefined) {
      pending = lastSequence(flightId).then((last) => {
        if (!next.has(flightId)) next.set(flightId, last + 1);
        initialising.delete(flightId);
      });
      initialising.set(flightId, pending);
    }
    return pending;
  };

  return {
    async load(flightId) {
      const steps = await getRange<AnnotationStep>(db, STORES.annotations, rangeOf(flightId));
      next.set(flightId, (await lastSequence(flightId)) + 1);
      return steps;
    },
    async append(flightId, step) {
      await ready(flightId);
      const sequence = next.get(flightId) as number;
      next.set(flightId, sequence + 1);
      await putValues(db, [{ store: STORES.annotations, key: [flightId, sequence], value: step }]);
    },
    async removeFlight(flightId) {
      await deleteValues(db, [{ store: STORES.annotations, key: rangeOf(flightId) }]);
      next.delete(flightId);
    },
  };
}
