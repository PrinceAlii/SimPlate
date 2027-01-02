import { DEFAULT_VIEWPORT, sanitizeViewport, type SavedViewport } from "../reader/viewport";
import { deleteValues, getValue, putValues, STORES } from "./idb";

/** Layout kept with a flight on this device. `mapFraction` is the map's share of the width, or null for the automatic split. */
export interface WorkspaceLayout {
  mapFraction: number | null;
  mapHidden: boolean;
}

export const DEFAULT_LAYOUT: WorkspaceLayout = { mapFraction: null, mapHidden: false };
export const MIN_MAP_FRACTION = 0.15;
export const MAX_MAP_FRACTION = 0.6;

/** Per-device records. The flight contract keeps viewport and layout out of the flight document. */
export interface DeviceStore {
  /** A stable id for this browser profile. It names the device on choice edits and annotation operations. */
  getDeviceId(): Promise<string>;
  getLastFlightId(): Promise<string | undefined>;
  setLastFlightId(flightId: string | undefined): Promise<void>;
  getLayout(flightId: string): Promise<WorkspaceLayout>;
  setLayout(flightId: string, layout: WorkspaceLayout): Promise<void>;
  /** The saved view for a plate, or undefined if this plate was never opened in this flight on this device. */
  getViewport(flightId: string, sha256: string, pageCount: number): Promise<SavedViewport | undefined>;
  setViewport(flightId: string, sha256: string, viewport: SavedViewport): Promise<void>;
  removeFlight(flightId: string): Promise<void>;
}

const sessionKey = "session";
const deviceIdKey = "deviceId";
const layoutKey = (flightId: string) => `layout:${flightId}`;
const viewKey = (flightId: string, sha256: string) => `view:${flightId}:${sha256}`;

export function createDeviceStore(db: IDBDatabase): DeviceStore {
  return {
    async getDeviceId() {
      const existing = await getValue<string>(db, STORES.device, deviceIdKey);
      if (typeof existing === "string" && /^[A-Za-z0-9_-]{6,64}$/.test(existing)) return existing;
      const created = `web_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
      await putValues(db, [{ store: STORES.device, key: deviceIdKey, value: created }]);
      return created;
    },
    async getLastFlightId() {
      const session = await getValue<{ lastFlightId?: string }>(db, STORES.device, sessionKey);
      return typeof session?.lastFlightId === "string" ? session.lastFlightId : undefined;
    },
    async setLastFlightId(flightId) {
      await putValues(db, [{ store: STORES.device, key: sessionKey, value: { lastFlightId: flightId } }]);
    },
    async getLayout(flightId) {
      const raw = await getValue<Partial<WorkspaceLayout>>(db, STORES.device, layoutKey(flightId));
      const fraction = raw?.mapFraction;
      return {
        mapFraction:
          typeof fraction === "number" && Number.isFinite(fraction)
            ? Math.min(MAX_MAP_FRACTION, Math.max(MIN_MAP_FRACTION, fraction))
            : null,
        mapHidden: raw?.mapHidden === true,
      };
    },
    async setLayout(flightId, layout) {
      await putValues(db, [{ store: STORES.device, key: layoutKey(flightId), value: layout }]);
    },
    async getViewport(flightId, sha256, pageCount) {
      const raw = await getValue<unknown>(db, STORES.device, viewKey(flightId, sha256));
      return raw === undefined ? undefined : sanitizeViewport(raw, pageCount);
    },
    async setViewport(flightId, sha256, viewport) {
      await putValues(db, [{ store: STORES.device, key: viewKey(flightId, sha256), value: viewport }]);
    },
    async removeFlight(flightId) {
      await deleteValues(db, [
        { store: STORES.device, key: layoutKey(flightId) },
        { store: STORES.device, key: IDBKeyRange.bound(`view:${flightId}:`, `view:${flightId}:\uffff`) },
      ]);
    },
  };
}

export { DEFAULT_VIEWPORT };
