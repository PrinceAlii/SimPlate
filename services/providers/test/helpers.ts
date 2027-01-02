import type { FetchLike, FetchRequestInit, FetchResponseLike } from "../src/provider";

/** Everything below is invented. Stations, callsigns and positions do not describe real traffic or weather. */

export const T0 = Date.parse("2030-03-05T02:00:00Z");

export interface Call {
  url: string;
  init: FetchRequestInit | undefined;
}

export function jsonResponse(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): FetchResponseLike {
  const status = init.status ?? 200;
  const headers = init.headers ?? {};
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    json: () => Promise.resolve(body),
  };
}

export function brokenJsonResponse(): FetchResponseLike {
  return { ok: true, status: 200, json: () => Promise.reject(new SyntaxError("Unexpected token")) };
}

/** A fetch that answers each call from a queue and records the calls. */
export function queuedFetch(...answers: Array<FetchResponseLike | Error | (() => Promise<FetchResponseLike>)>): {
  fetch: FetchLike;
  calls: Call[];
} {
  const calls: Call[] = [];
  const queue = [...answers];
  const fetch: FetchLike = (url, init) => {
    calls.push({ url, init });
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next === undefined) return Promise.reject(new Error("no answer queued"));
    if (next instanceof Error) return Promise.reject(next);
    if (typeof next === "function") return next();
    return Promise.resolve(next);
  };
  return { fetch, calls };
}

export function metarEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    icaoId: "YTST",
    receiptTime: "2030-03-05T02:03:00.000Z",
    obsTime: Math.floor(Date.parse("2030-03-05T01:30:00Z") / 1000),
    reportTime: "2030-03-05T01:30:00.000Z",
    temp: 21,
    dewp: 14,
    wdir: 160,
    wspd: 12,
    visib: "6+",
    altim: 1019,
    rawOb: "METAR YTST 050130Z AUTO 16012KT 9999 SCT035 21/14 Q1019",
    name: "Testfield Intl, XX",
    ...overrides,
  };
}

const iso = (ms: number): string => new Date(ms).toISOString();

export function vatsimFeed(updatedAt: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    general: { version: 3, update_timestamp: iso(updatedAt), connected_clients: 4, unique_users: 4 },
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
        last_updated: iso(updatedAt - 3_000),
      },
      {
        cid: 1000002,
        name: "Invented Pilot Two",
        callsign: "TST202",
        latitude: -34.0,
        longitude: 150.9,
        altitude: 3000,
        groundspeed: 120,
        heading: 360,
        last_updated: iso(updatedAt - 200_000),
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
      {
        cid: 1000004,
        name: "Invented Observer",
        callsign: "TST_OBS",
        frequency: "199.998",
        facility: 0,
        last_updated: iso(updatedAt - 2_000),
      },
    ],
    atis: [{ callsign: "TSTX_ATIS", frequency: "127.250", atis_code: "B", last_updated: iso(updatedAt - 1_000) }],
    facilities: [
      { id: 0, short: "OBS", long_name: "Observer" },
      { id: 4, short: "TWR", long_name: "Tower" },
    ],
    ...overrides,
  };
}

export function ivaoFeed(updatedAt: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    updatedAt: `${iso(updatedAt).slice(0, -1)}000000Z`,
    clients: {
      pilots: [
        {
          id: 1,
          userId: 2000001,
          callsign: "TST301",
          lastTrack: {
            altitude: 34000,
            groundSpeed: 450,
            heading: 237,
            latitude: 1.5,
            longitude: 30.25,
            onGround: false,
            timestamp: iso(updatedAt - 4_000),
          },
        },
        {
          id: 2,
          userId: 2000002,
          callsign: "TST302",
          lastTrack: {
            altitude: 100,
            groundSpeed: 0,
            heading: 10,
            latitude: 2.5,
            longitude: 31.25,
            onGround: true,
            timestamp: iso(updatedAt - 300_000),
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
    ...overrides,
  };
}
