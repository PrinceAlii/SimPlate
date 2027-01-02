import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { NetworkLayerView, NetworkSelection } from "@simplate/providers";
import { parseRunway } from "../flight/engine";
import type { FlightDoc } from "../flight/types";
import { t } from "../i18n/strings";
import { OPENFREEMAP_ATTRIBUTION } from "../map/basemap";
import type { LonLat, RoutePlot } from "../map/geo";
import type { BasemapView } from "../map/MapView";
import type { BasemapController } from "../map/useBasemap";
import { formatAge, formatNumber } from "../online/format";
import { useDeviceOnline, useNetwork, useOnlineConfig, useRunwayTable, useWeather } from "../online/useOnline";
import { Icon } from "../ui/Icon";
import { AirportList, feedReason, type WeatherState } from "./AirportList";
import { OnlineDialog } from "./OnlineDialog";

// The map engine is large. It loads when the pane first shows, and the service worker keeps it for offline start.
const MapView = lazy(() => import("../map/MapView"));

/**
 * The map engine is a separate file. If it cannot be fetched, for example because the network
 * dropped before the app files were stored, only the canvas is lost. The route list and the
 * weather stay, and the pane offers a reload.
 */
class MapBoundary extends Component<{ children: ReactNode; onFail: () => void }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.onFail();
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="map-overlay-status map-load-failed">
        <p>{t("map.loadFailed")}</p>
        <button type="button" className="button" onClick={() => window.location.reload()}>
          {t("map.reload")}
        </button>
      </div>
    );
  }
}

const NETWORKS: readonly NetworkSelection[] = ["off", "vatsim", "ivao"];
const NETWORK_NAME = { vatsim: "VATSIM", ivao: "IVAO" } as const;
const NO_TRAFFIC: readonly LonLat[] = [];

interface MapPaneProps {
  flight: FlightDoc;
  plot: RoutePlot;
  basemap: BasemapController;
  onHide: () => void;
}

export function MapPane({ flight, plot, basemap, onHide }: MapPaneProps) {
  const config = useOnlineConfig();
  const online = useDeviceOnline();
  const runwayStore = useRunwayTable();
  const [view, setView] = useState<BasemapView>("loading");
  const [retry, setRetry] = useState(0);
  const [refit, setRefit] = useState(0);
  const [dialog, setDialog] = useState(false);

  const { serviceUrl } = config;
  const selection = serviceUrl ? config.settings.network : "off";
  const stations = useMemo(() => plot.airports.map((a) => a.icao), [plot.airports]);
  const weather = useWeather({ serviceUrl, enabled: config.weatherOn, online, stations });
  const network = useNetwork({ serviceUrl, selection, online });

  // The connection coming back is the moment to load a basemap that failed.
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current && (view === "unavailable" || view === "partial")) setRetry((n) => n + 1);
    wasOnline.current = online;
  }, [online, view]);

  const traffic = useMemo<readonly LonLat[]>(
    () => (network.view?.state === "live" ? network.view.pilots.map((p) => ({ lon: p.longitude, lat: p.latitude })) : NO_TRAFFIC),
    [network.view],
  );

  const runways = useMemo(() => {
    const map = new Map<string, string>();
    const departure = parseRunway(flight.choices?.departureRunway?.value ?? "");
    const arrival = parseRunway(flight.choices?.arrivalRunway?.value ?? "");
    if (departure) map.set(flight.route.departure, departure);
    if (arrival) map.set(flight.route.destination, arrival);
    return map;
  }, [flight.choices, flight.route.departure, flight.route.destination]);

  const weatherState: WeatherState = {
    mode: serviceUrl && config.weatherOn ? "on" : "off",
    snapshots: new Map(weather.snapshots.map((s) => [s.icao, s])),
    busy: weather.busy,
    now: weather.now,
    online,
  };

  const layerLabels = { map: t("map.canvas"), zoomIn: t("map.zoomIn"), zoomOut: t("map.zoomOut") };

  return (
    <aside className="map-pane" data-region="map" tabIndex={-1} aria-label={t("map.label")}>
      <div className="pane-head">
        <h2>{t("map.label")}</h2>
        <div className="pane-tools">
          <button type="button" className="text-button" aria-haspopup="dialog" onClick={() => setDialog(true)}>
            {t("online.open")}
          </button>
          <button type="button" className="icon-button" aria-label={t("map.hide")} title={t("map.hide")} onClick={onHide}>
            <Icon name="panelRight" />
          </button>
        </div>
      </div>

      <div className="layer-bar" role="group" aria-label={t("map.layers")}>
        <label className="layer-switch">
          <input
            type="checkbox"
            checked={serviceUrl !== null && config.weatherOn}
            disabled={serviceUrl === null}
            onChange={(event) => config.update({ weather: event.target.checked })}
          />
          <span>{t("weather.label")}</span>
        </label>
        <div className="layer-network">
          <span id="network-label" className="layer-label">
            {t("network.label")}
          </span>
          <div className="segmented" role="radiogroup" aria-labelledby="network-label">
            {NETWORKS.map((option) => (
              <label key={option} className={selection === option ? "segment is-selected" : "segment"}>
                <input
                  type="radio"
                  name="network"
                  value={option}
                  checked={selection === option}
                  disabled={serviceUrl === null && option !== "off"}
                  onChange={() => config.update({ network: option })}
                />
                <span>{option === "off" ? t("network.off") : NETWORK_NAME[option]}</span>
              </label>
            ))}
          </div>
        </div>
        {serviceUrl === null ? (
          <p className="layer-note">
            <span>{t("online.notSet")}</span>
            <button type="button" className="text-button" onClick={() => setDialog(true)}>
              {t("online.setAddress")}
            </button>
          </p>
        ) : null}
      </div>

      <div className="map-stage" data-basemap={view}>
        <MapBoundary onFail={() => setView("not_loaded")}>
          <Suspense fallback={<p className="map-overlay-status">{t("map.loading")}</p>}>
            <MapView
              plot={plot}
              traffic={traffic}
              storedBasemap={basemap.storedCache}
              retry={retry}
              refit={refit}
              labels={layerLabels}
              onBasemap={setView}
            />
          </Suspense>
        </MapBoundary>
        {selection !== "off" ? <p className="map-chip">{networkChip(selection, network.view, online)}</p> : null}
        {view === "no_graphics" ? <p className="map-overlay-status">{t("map.noGraphics")}</p> : null}
        {plot.bounds ? (
          <button type="button" className="icon-button map-fit" aria-label={t("map.fit")} title={t("map.fit")} onClick={() => setRefit((n) => n + 1)}>
            <Icon name="target" />
          </button>
        ) : null}
        {/* The provider's string goes with a basemap that is drawn, and not with one that is loading or missing. */}
        {view === "ready" || view === "partial" ? <Attribution /> : null}
      </div>

      <div className="map-data">
        <MapStatuses view={view} online={online} stored={basemap.storedCache !== null} hasPositions={plot.line.length > 0} onRetry={() => setRetry((n) => n + 1)} />
        {selection !== "off" ? <NetworkStatus selection={selection} view={network.view} online={online} plot={plot} /> : null}
        <AirportList airports={plot.airports} runways={runways} weather={weatherState} runwayStore={runwayStore} />
      </div>

      {dialog ? (
        <OnlineDialog
          current={config.settings.serviceUrl}
          onSave={(url) => {
            config.update({ serviceUrl: url });
            setDialog(false);
          }}
          onRemove={() => {
            config.update({ serviceUrl: null });
            setDialog(false);
          }}
          onClose={() => setDialog(false)}
        />
      ) : null}
    </aside>
  );
}

/** The provider's required string, in full, with a link on each source that has one. */
function Attribution() {
  return (
    <p className="map-attribution">
      {OPENFREEMAP_ATTRIBUTION.map((part, index) => (
        <span key={part.text}>
          {index > 0 ? " " : ""}
          {part.href ? (
            <a href={part.href} target="_blank" rel="noopener noreferrer">
              {part.text}
            </a>
          ) : (
            part.text
          )}
        </span>
      ))}
    </p>
  );
}

function networkChip(selection: Exclude<NetworkSelection, "off">, view: NetworkLayerView | null, online: boolean): string {
  const name = NETWORK_NAME[selection];
  if (view === null) return name;
  if (view.state === "unavailable" || (!online && view.state === "loading")) return t("network.unavailable", name);
  if (view.state === "loading") return t("network.loading", name);
  return name;
}

function MapStatuses({ view, online, stored, hasPositions, onRetry }: { view: BasemapView; online: boolean; stored: boolean; hasPositions: boolean; onRetry: () => void }) {
  const lines: { text: string; retry?: boolean }[] = [];
  if (view === "loading") lines.push({ text: t("basemap.loading") });
  if (view === "unavailable") lines.push({ text: online ? t("basemap.unavailable") : t("basemap.unavailableOffline"), retry: true });
  if (view === "partial") lines.push({ text: t("basemap.partial"), retry: true });
  if (view === "ready" && stored && !online) lines.push({ text: t("basemap.stored") });
  if (!hasPositions) lines.push({ text: t("map.noPositions") });
  if (lines.length === 0) return null;
  return (
    <div role="status">
      <ul className="map-statuses">
        {lines.map((line) => (
          <li key={line.text}>
            <span>{line.text}</span>
            {line.retry ? (
              <button type="button" className="text-button" onClick={onRetry}>
                {t("basemap.retry")}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function NetworkStatus({ selection, view, online, plot }: { selection: Exclude<NetworkSelection, "off">; view: NetworkLayerView | null; online: boolean; plot: RoutePlot }) {
  const name = NETWORK_NAME[selection];
  if (view === null) return null;
  const live = view.state === "live";
  const unavailable = view.state === "unavailable" || (!online && view.state === "loading");
  let detail: string | null = null;
  if (unavailable) {
    if (!online) detail = t("online.offline");
    else if (view.feedAgeSeconds !== null && view.hiddenStaleCount > 0) detail = t("network.hidden", formatAge(view.feedAgeSeconds));
    else if (view.refreshError) detail = feedReason(view.refreshError);
  }
  // Controllers are matched by their callsign starting with a route airport's ICAO code, the only link the feed allows without an airport database.
  const icaos = plot.airports.map((a) => a.icao);
  const atc = live ? view.controllers.filter((c) => icaos.some((icao) => c.callsign.toUpperCase().startsWith(`${icao}_`))) : [];
  return (
    <section className="network-status" aria-label={name}>
      <p role="status">
        {live ? (
          <>
            <strong>{name}</strong> {t("network.summary", formatNumber(view.pilots.length), formatNumber(view.controllers.length))}
            {view.feedAgeSeconds !== null ? <span className="network-age"> · {t("network.updated", formatAge(view.feedAgeSeconds))}</span> : null}
          </>
        ) : unavailable ? (
          <>
            <strong>{t("network.unavailable", name)}</strong>
            {detail ? <span className="network-age"> · {detail}</span> : null}
          </>
        ) : (
          t("network.loading", name)
        )}
      </p>
      {live ? (
        <div className="atc-list">
          <h3>{t("network.atc")}</h3>
          {atc.length === 0 ? (
            <p className="list-status">{t("network.atcNone")}</p>
          ) : (
            <ul>
              {atc.map((c) => (
                <li key={c.callsign}>
                  <span className="atc-callsign">{c.callsign}</span>
                  {c.frequencyMhz !== null ? <span className="atc-frequency">{c.frequencyMhz.toFixed(3)} MHz</span> : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </section>
  );
}
