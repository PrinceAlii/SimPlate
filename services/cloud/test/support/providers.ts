import type { KvStore } from "../../src/providers/gate";

/** Everything below is invented. Stations, callsigns and positions do not describe real traffic or weather. */

export const T0 = Date.parse("2030-03-05T02:00:00Z");
const iso = (ms: number): string => new Date(ms).toISOString();

export function metarEntry(icao: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    icaoId: icao,
    receiptTime: "2030-03-05T02:03:00.000Z",
    obsTime: Math.floor(Date.parse("2030-03-05T01:30:00Z") / 1000),
    reportTime: "2030-03-05T01:30:00.000Z",
    temp: 21,
    dewp: 14,
    wdir: 160,
    wspd: 12,
    visib: "6+",
    altim: 1019,
    rawOb: `METAR ${icao} 050130Z AUTO 16012KT 9999 SCT035 21/14 Q1019`,
    name: "Testfield Intl, XX",
    ...overrides,
  };
}

export function vatsimFeed(updatedAt: number): Record<string, unknown> {
  return {
    general: { version: 3, update_timestamp: iso(updatedAt), connected_clients: 2, unique_users: 2 },
    pilots: [
      {
        cid: 1000001,
        name: "Invented Pilot One",
        callsign: "TST101",
        latitude: -33.5,
        longitude: 151.2,
        altitude: 12000,
        groundspeed: 250,
        heading: 90,
        flight_plan: { departure: "YTST", remarks: "INVENTED REMARKS" },
        last_updated: iso(updatedAt - 3_000),
      },
    ],
    controllers: [
      {
        cid: 1000003,
        name: "Invented Controller",
        callsign: "TSTX_TWR",
        frequency: "118.100",
        facility: 4,
        last_updated: iso(updatedAt - 2_000),
      },
    ],
    facilities: [{ id: 4, short: "TWR", long_name: "Tower" }],
  };
}

export function ivaoFeed(updatedAt: number): Record<string, unknown> {
  return {
    updatedAt: `${iso(updatedAt).slice(0, -1)}000000Z`,
    clients: {
      pilots: [
        {
          id: 1,
          userId: 2000001,
          callsign: "TST301",
          flightPlan: { remarks: "INVENTED IVAO REMARKS" },
          lastTrack: {
            altitude: 34000,
            groundSpeed: 450,
            heading: 237,
            latitude: 1.5,
            longitude: 30.25,
            timestamp: iso(updatedAt - 4_000),
          },
        },
      ],
      atcs: [
        {
          id: 3,
          userId: 2000003,
          callsign: "TSTX_APP",
          atcSession: { frequency: 119.2, position: "APP" },
          lastTrack: { latitude: -34.0, longitude: 151.0, timestamp: iso(updatedAt - 5_000) },
        },
      ],
      observers: [],
      followMe: [],
    },
  };
}

/** Storage in a Map. Sharing one between two gates stands in for a Durable Object that was evicted and restarted. */
export class MemoryKv implements KvStore {
  readonly data = new Map<string, unknown>();
  getMany<T>(keys: readonly string[]): Promise<Map<string, T>> {
    const found = new Map<string, T>();
    for (const key of keys) if (this.data.has(key)) found.set(key, structuredClone(this.data.get(key)) as T);
    return Promise.resolve(found);
  }
  putMany(entries: Record<string, unknown>): Promise<void> {
    for (const [key, value] of Object.entries(entries)) this.data.set(key, structuredClone(value));
    return Promise.resolve();
  }
  deleteMany(keys: readonly string[]): Promise<void> {
    for (const key of keys) this.data.delete(key);
    return Promise.resolve();
  }
  listPrefix<T>(prefix: string): Promise<Map<string, T>> {
    const found = new Map<string, T>();
    for (const [key, value] of this.data) if (key.startsWith(prefix)) found.set(key, structuredClone(value) as T);
    return Promise.resolve(found);
  }
}

export interface UpstreamCall {
  url: string;
  init: RequestInit;
}

export type Answer = Response | Error | (() => Response | Promise<Response>);

/** A fetcher that answers from a queue (the last answer repeats) and records each call. */
export function scriptedFetcher(...answers: Answer[]): { fetcher: (url: string, init: RequestInit) => Promise<Response>; calls: UpstreamCall[] } {
  const calls: UpstreamCall[] = [];
  const queue = [...answers];
  return {
    calls,
    fetcher(url, init) {
      calls.push({ url, init });
      const next = queue.length > 1 ? queue.shift() : queue[0];
      if (next === undefined) return Promise.reject(new Error("no answer queued"));
      if (next instanceof Error) return Promise.reject(next);
      if (typeof next === "function") return Promise.resolve(next());
      return Promise.resolve(next.clone());
    },
  };
}

export const json = (body: unknown, init: ResponseInit = {}): Response => Response.json(body, init);
