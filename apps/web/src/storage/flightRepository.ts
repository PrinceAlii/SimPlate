import type { StoredFlight } from "../flight/types";
import { isPhase } from "../flight/types";
import { deleteValues, getAllValues, getValue, putValues, STORES } from "./idb";

/** Persistence for flight documents. The workspace depends on this interface only. */
export interface FlightRepository {
  /** Newest change first. */
  list(): Promise<StoredFlight[]>;
  get(flightId: string): Promise<StoredFlight | undefined>;
  save(stored: StoredFlight): Promise<void>;
  remove(flightId: string): Promise<void>;
}

function usable(record: StoredFlight | undefined): record is StoredFlight {
  return !!record && typeof record.updatedAt === "string" && !!record.flight && isPhase(record.flight.phase) && !!record.flight.route;
}

export function createFlightRepository(db: IDBDatabase): FlightRepository {
  return {
    async list() {
      const all = await getAllValues<StoredFlight>(db, STORES.flights);
      return all.filter(usable).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async get(flightId) {
      const record = await getValue<StoredFlight>(db, STORES.flights, flightId);
      return usable(record) ? record : undefined;
    },
    async save(stored) {
      await putValues(db, [{ store: STORES.flights, value: stored }]);
    },
    async remove(flightId) {
      await deleteValues(db, [{ store: STORES.flights, key: flightId }]);
    },
  };
}
