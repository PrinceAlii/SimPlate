import { describe, expect, it } from "vitest";
import {
  createIvaoProvider,
  createNetworkLayer,
  createVatsimProvider,
  parseIvaoFeed,
  parseVatsimFeed,
  type NetworkProvider,
} from "../src";
import { brokenJsonResponse, ivaoFeed, jsonResponse, queuedFetch, T0, vatsimFeed } from "./helpers";
import { globalFetchSpy } from "./noLiveNetwork";

describe("VATSIM adapter", () => {
  it("requests the v3 data feed through the injected fetch", async () => {
    const { fetch, calls } = queuedFetch(jsonResponse(vatsimFeed(T0)));
    const result = await createVatsimProvider({ fetch, now: () => T0 }).fetch();
    expect(calls.map((c) => c.url)).toEqual(["https://data.vatsim.net/v3/vatsim-data.json"]);
    expect(result.ok).toBe(true);
    expect(globalFetchSpy).not.toHaveBeenCalled();
  });

  it("keeps only map fields and leaves out names and member IDs", () => {
    const snapshot = parseVatsimFeed(vatsimFeed(T0), T0);
    expect(snapshot?.network).toBe("vatsim");
    expect(snapshot?.feedUpdatedAt).toBe(T0);
    expect(snapshot?.pilots[0]).toEqual({
      callsign: "TST101",
      latitude: -33.5,
      longitude: 151.2,
      altitudeFt: 12000,
      groundspeedKt: 250,
      headingDeg: 90,
      lastUpdatedAt: T0 - 3_000,
    });
    expect(snapshot?.pilots[1]?.headingDeg).toBe(0);
    const text = JSON.stringify(snapshot);
    expect(text).not.toContain("Invented");
    expect(text).not.toContain("1000001");
  });

  it("lists staffed positions, skips observers and ATIS, and resolves the facility name", () => {
    const snapshot = parseVatsimFeed(vatsimFeed(T0), T0);
    expect(snapshot?.controllers).toEqual([
      { callsign: "TSTX_TWR", frequencyMhz: 118.1, position: "TWR", lastUpdatedAt: T0 - 2_000 },
    ]);
  });

  it("drops invalid entries and counts them", () => {
    const feed = vatsimFeed(T0, {
      pilots: [
        { callsign: "OK1", latitude: 1, longitude: 2, last_updated: new Date(T0).toISOString() },
        { callsign: "<script>", latitude: 1, longitude: 2, last_updated: new Date(T0).toISOString() },
        { callsign: "BAD2", latitude: 91, longitude: 2, last_updated: new Date(T0).toISOString() },
        { callsign: "BAD3", latitude: 1, longitude: 2, last_updated: "yesterday" },
        { callsign: "BAD4", latitude: "1", longitude: 2, last_updated: new Date(T0).toISOString() },
        null,
      ],
    });
    const snapshot = parseVatsimFeed(feed, T0);
    expect(snapshot?.pilots.map((p) => p.callsign)).toEqual(["OK1"]);
    expect(snapshot?.rejectedCount).toBe(5);
  });

  it("returns an invalid response for a document that is not a feed", async () => {
    expect(parseVatsimFeed({ general: {} }, T0)).toBeNull();
    for (const body of [{ pilots: [] }, [], "x"]) {
      const result = await createVatsimProvider({ fetch: queuedFetch(jsonResponse(body)).fetch }).fetch();
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_response" } });
    }
    const broken = await createVatsimProvider({ fetch: queuedFetch(brokenJsonResponse()).fetch }).fetch();
    expect(broken).toMatchObject({ ok: false, error: { code: "invalid_response" } });
  });
});

describe("IVAO adapter", () => {
  it("requests the v2 tracker document through the injected fetch", async () => {
    const { fetch, calls } = queuedFetch(jsonResponse(ivaoFeed(T0)));
    const result = await createIvaoProvider({ fetch, now: () => T0 }).fetch();
    expect(calls.map((c) => c.url)).toEqual(["https://api.ivao.aero/v2/tracker/whazzup"]);
    expect(result.ok).toBe(true);
    expect(globalFetchSpy).not.toHaveBeenCalled();
  });

  it("reads position from the last track and keeps only map fields", () => {
    const snapshot = parseIvaoFeed(ivaoFeed(T0), T0);
    expect(snapshot?.network).toBe("ivao");
    expect(snapshot?.feedUpdatedAt).toBe(T0);
    expect(snapshot?.pilots[0]).toEqual({
      callsign: "TST301",
      latitude: 1.5,
      longitude: 30.25,
      altitudeFt: 34000,
      groundspeedKt: 450,
      headingDeg: 237,
      lastUpdatedAt: T0 - 4_000,
    });
    expect(snapshot?.controllers).toEqual([
      { callsign: "TSTX_APP", frequencyMhz: 119.2, position: "APP", lastUpdatedAt: T0 - 5_000 },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain("2000001");
  });

  it("drops a pilot without a last track, and an ATC with a placeholder frequency keeps no frequency", () => {
    const feed = ivaoFeed(T0);
    const clients = feed["clients"] as { pilots: unknown[]; atcs: Array<Record<string, unknown>> };
    clients.pilots.push({ callsign: "NOTRACK" });
    clients.atcs.push({
      callsign: "TST_OBS",
      atcSession: { frequency: 199.999, position: null },
      lastTrack: { timestamp: new Date(T0).toISOString() },
    });
    const snapshot = parseIvaoFeed(feed, T0);
    expect(snapshot?.pilots).toHaveLength(2);
    expect(snapshot?.rejectedCount).toBe(1);
    expect(snapshot?.controllers[1]).toMatchObject({ callsign: "TST_OBS", frequencyMhz: null, position: null });
  });

  it("returns an invalid response for a document that is not a feed", async () => {
    expect(parseIvaoFeed({ updatedAt: "2030-03-05T02:00:00Z" }, T0)).toBeNull();
    const result = await createIvaoProvider({ fetch: queuedFetch(jsonResponse({ clients: {} })).fetch }).fetch();
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_response" } });
  });
});

function layerFixture(feedAges: { vatsim?: number; ivao?: number } = {}) {
  let clock = T0;
  const vatsim = queuedFetch(jsonResponse(vatsimFeed(T0 - (feedAges.vatsim ?? 0))));
  const ivao = queuedFetch(jsonResponse(ivaoFeed(T0 - (feedAges.ivao ?? 0))));
  const layer = createNetworkLayer({
    providers: {
      vatsim: createVatsimProvider({ fetch: vatsim.fetch, now: () => clock }),
      ivao: createIvaoProvider({ fetch: ivao.fetch, now: () => clock }),
    },
    now: () => clock,
  });
  return {
    layer,
    vatsim,
    ivao,
    advance(ms: number) {
      clock += ms;
    },
  };
}

describe("network layer (VC-PROV-4, E2E-7)", () => {
  it("starts Off and requests nothing while Off", async () => {
    const f = layerFixture();
    expect(f.layer.view()).toMatchObject({ selection: "off", state: "off", networkName: null, attribution: null });
    expect(await f.layer.refresh()).toBe("skipped");
    expect(f.vatsim.calls).toHaveLength(0);
    expect(f.ivao.calls).toHaveLength(0);
  });

  it("shows the selected network's name and attribution, and its traffic and ATC", async () => {
    const f = layerFixture();
    f.layer.select("vatsim");
    expect(f.layer.view()).toMatchObject({ state: "loading", networkName: "VATSIM", attribution: { text: "VATSIM" } });
    expect(await f.layer.refresh()).toBe("updated");
    const view = f.layer.view();
    expect(view.state).toBe("live");
    expect(view.pilots.map((p) => p.callsign)).toEqual(["TST101"]);
    expect(view.controllers.map((c) => c.callsign)).toEqual(["TSTX_TWR"]);
    expect(f.ivao.calls).toHaveLength(0);
  });

  it("shows one network at a time and drops the previous network's data on switching", async () => {
    const f = layerFixture();
    f.layer.select("vatsim");
    await f.layer.refresh();
    f.layer.select("ivao");
    const loading = f.layer.view();
    expect(loading).toMatchObject({ selection: "ivao", state: "loading", networkName: "IVAO", pilots: [], controllers: [] });
    await f.layer.refresh();
    const view = f.layer.view();
    expect(view.pilots.map((p) => p.callsign)).toEqual(["TST301"]);
    expect(view.controllers.map((c) => c.callsign)).toEqual(["TSTX_APP"]);
    f.layer.select("off");
    expect(f.layer.view()).toMatchObject({ state: "off", pilots: [], controllers: [] });
    f.layer.select("vatsim");
    expect(f.layer.view().state).toBe("loading");
  });

  it("discards a response that arrives after the selection changed", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = queuedFetch(async () => {
      await gate;
      return jsonResponse(vatsimFeed(T0));
    });
    const ivao = queuedFetch(jsonResponse(ivaoFeed(T0)));
    const layer = createNetworkLayer({
      providers: {
        vatsim: createVatsimProvider({ fetch: slow.fetch, now: () => T0 }),
        ivao: createIvaoProvider({ fetch: ivao.fetch, now: () => T0 }),
      },
      now: () => T0,
    });
    layer.select("vatsim");
    const pending = layer.refresh();
    layer.select("ivao");
    release?.();
    expect(await pending).toBe("discarded");
    expect(layer.view()).toMatchObject({ selection: "ivao", state: "loading", pilots: [] });
    await layer.refresh();
    expect(layer.view().pilots.map((p) => p.callsign)).toEqual(["TST301"]);
  });

  it("hides the whole feed and marks the layer unavailable when it is stale", async () => {
    const f = layerFixture();
    f.layer.select("vatsim");
    await f.layer.refresh();
    f.advance(119_000);
    expect(f.layer.view().state).toBe("live");
    f.advance(2_000);
    const view = f.layer.view();
    expect(view).toMatchObject({ state: "unavailable", pilots: [], controllers: [], hiddenStaleCount: 3 });
    expect(view.feedAgeSeconds).toBe(121);
  });

  it("hides entries whose own update time is stale while the feed is current", async () => {
    const f = layerFixture();
    f.layer.select("vatsim");
    await f.layer.refresh();
    const view = f.layer.view();
    expect(view.pilots.map((p) => p.callsign)).not.toContain("TST202");
    expect(view.hiddenStaleCount).toBe(1);
  });

  it("hides an IVAO pilot last tracked five minutes ago", async () => {
    const f = layerFixture();
    f.layer.select("ivao");
    await f.layer.refresh();
    expect(f.layer.view().pilots.map((p) => p.callsign)).toEqual(["TST301"]);
    expect(f.layer.view().hiddenStaleCount).toBe(1);
  });

  it("hides a feed that is already old when it arrives", async () => {
    const f = layerFixture({ vatsim: 10 * 60_000 });
    f.layer.select("vatsim");
    await f.layer.refresh();
    expect(f.layer.view()).toMatchObject({ state: "unavailable", pilots: [], controllers: [] });
  });

  it("does not let a future feed timestamp keep data visible", async () => {
    const f = layerFixture({ vatsim: -30 * 60_000 });
    f.layer.select("vatsim");
    await f.layer.refresh();
    expect(f.layer.view().state).toBe("live");
    f.advance(3 * 60_000);
    expect(f.layer.view().state).toBe("unavailable");
  });

  it("reports unavailable when the first refresh fails, and keeps earlier data when a later one fails", async () => {
    let clock = T0;
    const down = queuedFetch(jsonResponse({}, { status: 503 }));
    const failing = createNetworkLayer({
      providers: {
        vatsim: createVatsimProvider({ fetch: down.fetch, now: () => clock }),
        ivao: createIvaoProvider({ fetch: down.fetch, now: () => clock }),
      },
      now: () => clock,
    });
    failing.select("vatsim");
    expect(await failing.refresh()).toBe("failed");
    expect(failing.view()).toMatchObject({ state: "unavailable", refreshError: "http_error", pilots: [] });

    const flaky = queuedFetch(jsonResponse(vatsimFeed(T0)), jsonResponse({}, { status: 503 }));
    const layer = createNetworkLayer({
      providers: {
        vatsim: createVatsimProvider({ fetch: flaky.fetch, now: () => clock }),
        ivao: createIvaoProvider({ fetch: flaky.fetch, now: () => clock }),
      },
      now: () => clock,
    });
    layer.select("vatsim");
    await layer.refresh();
    clock += 20_000;
    expect(await layer.refresh()).toBe("failed");
    expect(layer.view()).toMatchObject({ state: "live", refreshError: "http_error", feedAgeSeconds: 20 });
    expect(layer.view().pilots).toHaveLength(1);
    clock += 120_000;
    expect(layer.view()).toMatchObject({ state: "unavailable", pilots: [] });
  });

  it("does not request more often than the provider's refresh interval, and honors Retry-After", async () => {
    let clock = T0;
    const fetchFeed = queuedFetch(
      jsonResponse(vatsimFeed(T0)),
      jsonResponse({}, { status: 429, headers: { "retry-after": "60" } }),
      jsonResponse(vatsimFeed(T0 + 100_000)),
    );
    const provider: NetworkProvider = createVatsimProvider({ fetch: fetchFeed.fetch, now: () => clock });
    const layer = createNetworkLayer({
      providers: { vatsim: provider, ivao: createIvaoProvider({ fetch: fetchFeed.fetch }) },
      now: () => clock,
    });
    layer.select("vatsim");
    expect(await layer.refresh()).toBe("updated");
    clock += 5_000;
    expect(await layer.refresh()).toBe("skipped");
    clock += 10_000;
    expect(await layer.refresh()).toBe("failed");
    clock += 30_000;
    expect(await layer.refresh()).toBe("skipped");
    clock += 31_000;
    expect(await layer.refresh()).toBe("updated");
    expect(fetchFeed.calls).toHaveLength(3);
  });

  it("does not start a second request while one is in flight", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = queuedFetch(async () => {
      await gate;
      return jsonResponse(vatsimFeed(T0));
    });
    const layer = createNetworkLayer({
      providers: {
        vatsim: createVatsimProvider({ fetch: slow.fetch, now: () => T0 }),
        ivao: createIvaoProvider({ fetch: slow.fetch, now: () => T0 }),
      },
      now: () => T0,
    });
    layer.select("vatsim");
    const first = layer.refresh();
    expect(await layer.refresh()).toBe("skipped");
    release?.();
    expect(await first).toBe("updated");
    expect(slow.calls).toHaveLength(1);
  });
});
