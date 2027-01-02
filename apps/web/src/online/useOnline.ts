import {
  createNetworkLayer,
  createWeatherService,
  type MetarFetchData,
  type MetarQuery,
  type NetworkLayer,
  type NetworkLayerView,
  type NetworkSelection,
  type Provider,
  type WeatherService,
  type WeatherSnapshot,
} from "@simplate/providers";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { effectiveServiceUrl, readSettings, weatherEnabled, writeSettings, type OnlineSettings } from "./config";
import { createProxyNetworkProvider, createProxyWeatherProvider, type ProxyOptions } from "./proxy";
import { loadReports, saveReports } from "./retention";
import { loadRunways, runwayKey, saveRunways, type RunwayInput, type RunwayTable } from "./runways";

/**
 * Hooks that connect the map pane to the provider proxy. Requests run only while the map pane is
 * on screen, the page is visible, the device is online and the layer is on.
 */

const local = (): Storage | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

export interface OnlineConfig {
  settings: OnlineSettings;
  serviceUrl: string | null;
  weatherOn: boolean;
  update: (patch: Partial<OnlineSettings>) => void;
}

export function useOnlineConfig(): OnlineConfig {
  const [settings, setSettings] = useState<OnlineSettings>(() => readSettings(local()));
  const update = useCallback((patch: Partial<OnlineSettings>) => {
    setSettings((previous) => {
      const next = { ...previous, ...patch };
      writeSettings(local(), next);
      return next;
    });
  }, []);
  const serviceUrl = effectiveServiceUrl(settings, import.meta.env.VITE_SIMPLATE_CLOUD_URL);
  return { settings, serviceUrl, weatherOn: weatherEnabled(settings, serviceUrl), update };
}

/** Whether the browser thinks it has a network. It cannot tell a working connection from a dead one. */
export function useDeviceOnline(): boolean {
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}

function proxyOptions(baseUrl: string): ProxyOptions {
  return {
    baseUrl,
    // The proxy needs no cookie and no referrer.
    fetch: (url, init) => fetch(url, { ...init, credentials: "omit", referrerPolicy: "no-referrer" }),
  };
}

const WEATHER_REFRESH_MS = 5 * 60_000;
const MIN_WEATHER_GAP_MS = 60_000;
const CLOCK_MS = 15_000;
const NETWORK_POLL_MS = 5_000;
/** The proxy answers at most 20 stations. */
const MAX_STATIONS = 20;

/** A provider that is never asked. It lets the service keep and age retained reports with no address set. */
const idleProvider: Provider<MetarQuery, MetarFetchData> = {
  descriptor: { id: "weather", kind: "weather", name: "Aviation Weather Center", attribution: { text: "Aviation Weather Center", url: "https://aviationweather.gov/" }, termsRecord: "docs/providers/weather.md", minRefreshIntervalMs: 60_000 },
  fetch: () => Promise.resolve({ ok: false, error: { code: "offline" }, receivedAt: Date.now() }),
};

export interface WeatherView {
  snapshots: WeatherSnapshot[];
  /** A refresh is running. */
  busy: boolean;
  now: number;
}

/** Weather for the given stations. Reports are kept on this device, and a failed refresh never removes one. */
export function useWeather(input: { serviceUrl: string | null; enabled: boolean; online: boolean; stations: readonly string[] }): WeatherView {
  const stations = useMemo(() => [...new Set(input.stations)].slice(0, MAX_STATIONS), [input.stations]);
  const stationKey = stations.join(",");
  const service: WeatherService = useMemo(
    () =>
      createWeatherService({
        provider: input.serviceUrl ? createProxyWeatherProvider(proxyOptions(input.serviceUrl)) : idleProvider,
        initial: loadReports(local()),
      }),
    [input.serviceUrl],
  );
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const lastRun = useRef(0);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(id);
  }, []);

  const active = input.enabled && input.serviceUrl !== null && input.online && stations.length > 0;
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const run = async () => {
      if (document.visibilityState === "hidden") return;
      lastRun.current = Date.now();
      setBusy(true);
      try {
        await service.refresh(stations);
        if (!stopped) saveReports(local(), service.reports());
      } catch {
        // A station list the provider refuses leaves each station's last report as it was.
      } finally {
        if (!stopped) {
          setBusy(false);
          setVersion((v) => v + 1);
          setNow(Date.now());
        }
      }
    };
    void run();
    const timer = window.setInterval(() => void run(), WEATHER_REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastRun.current >= MIN_WEATHER_GAP_MS) void run();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // The station list is compared by value.
  }, [active, service, stationKey]);

  // `version` and `now` make the snapshots read again. Staleness is computed from the clock on every read.
  const snapshots = useMemo(() => stations.map((icao) => service.get(icao)), [service, stations, version, now]);
  return { snapshots, busy, now };
}

export interface NetworkState {
  /** Null when no service address is set. */
  view: NetworkLayerView | null;
  now: number;
}

/** One network at a time. Selecting another network or Off drops the previous network's data. */
export function useNetwork(input: { serviceUrl: string | null; selection: NetworkSelection; online: boolean }): NetworkState {
  const { serviceUrl, selection, online } = input;
  const layer: NetworkLayer | null = useMemo(
    () =>
      serviceUrl
        ? createNetworkLayer({
            providers: { vatsim: createProxyNetworkProvider("vatsim", proxyOptions(serviceUrl)), ivao: createProxyNetworkProvider("ivao", proxyOptions(serviceUrl)) },
            initialSelection: selection,
          })
        : null,
    // A new layer starts from the current selection. Later selections go through `select`.
    [serviceUrl],
  );
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    layer?.select(selection);
    setNow(Date.now());
  }, [layer, selection]);

  useEffect(() => {
    if (!layer || selection === "off") return;
    let stopped = false;
    const tick = async () => {
      if (document.visibilityState === "hidden") {
        setNow(Date.now());
        return;
      }
      // The layer keeps to the provider's refresh interval, so a short poll only reads the clock.
      if (online) await layer.refresh().catch(() => "failed");
      if (!stopped) setNow(Date.now());
    };
    void tick();
    const id = window.setInterval(() => void tick(), NETWORK_POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, [layer, selection, online]);

  // `now` makes the view read again, so stale traffic drops out as time passes.
  const view = useMemo(() => (layer ? layer.view() : null), [layer, selection, now]);
  return { view, now };
}

export interface RunwayStore {
  table: RunwayTable;
  save: (icao: string, runway: string, value: RunwayInput) => void;
  remove: (icao: string, runway: string) => void;
}

export function useRunwayTable(): RunwayStore {
  const [table, setTable] = useState<RunwayTable>(() => loadRunways(local()));
  const save = useCallback((icao: string, runway: string, value: RunwayInput) => {
    setTable((previous) => {
      const next = { ...previous, [runwayKey(icao, runway)]: value };
      saveRunways(local(), next);
      return next;
    });
  }, []);
  const remove = useCallback((icao: string, runway: string) => {
    setTable((previous) => {
      const next = { ...previous };
      delete next[runwayKey(icao, runway)];
      saveRunways(local(), next);
      return next;
    });
  }, []);
  return { table, save, remove };
}

