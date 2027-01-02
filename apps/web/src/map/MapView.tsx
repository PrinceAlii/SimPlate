import { Map as MapLibreMap, Marker, NavigationControl, addProtocol, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// The worker is a separate file. Vite copies it into the build, so the service worker keeps it for offline start.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { FeatureCollection } from "geojson";
import { useEffect, useRef } from "react";
import { BLANK_STYLE, OPENFREEMAP_STYLE_URL, isOpenFreeMapUrl } from "./basemap";
import { PACK_PROTOCOL, createPackResponder, packAddress } from "./basemapPack";
import type { LonLat, RoutePlot } from "./geo";
import { plotKey } from "./geo";

/**
 * The MapLibre canvas: OpenFreeMap basemap, route line, route airports and network traffic.
 * Loaded on demand, so the reader does not wait for the map engine. The attribution, the
 * controls and every status sit outside the canvas, in `MapPane`.
 */

/** `not_loaded` is set by the pane when this file could not be fetched at all. */
export type BasemapView = "loading" | "ready" | "partial" | "unavailable" | "no_graphics" | "not_loaded";

export interface MapViewLabels {
  map: string;
  zoomIn: string;
  zoomOut: string;
}

export interface MapViewProps {
  plot: RoutePlot;
  /** Traffic from the selected network, already without stale entries. */
  traffic: readonly LonLat[];
  /** Cache holding the stored basemap for this flight, or null when none is ready. */
  storedBasemap: string | null;
  /** Bumped to load the basemap style again, after a failure. */
  retry: number;
  /** Bumped to fit the route again. */
  refit: number;
  labels: MapViewLabels;
  onBasemap: (state: BasemapView) => void;
}

let activeCache: string | null = null;
let prepared = false;

function prepare(): void {
  if (prepared) return;
  prepared = true;
  setWorkerUrl(new URL(workerUrl, window.location.href).href);
  const respond = createPackResponder({
    caches: { open: (name) => caches.open(name) },
    fetch: (url) => fetch(url, { credentials: "omit" }),
    online: () => navigator.onLine,
    activeCache: () => (typeof caches === "undefined" ? null : activeCache),
  });
  addProtocol(PACK_PROTOCOL, (params, abort) => respond(params, abort));
}

const ROUTE = "simplate-route";
const FIXES = "simplate-fixes";
const TRAFFIC = "simplate-traffic";

const empty = (): FeatureCollection => ({ type: "FeatureCollection", features: [] });

function routeData(plot: RoutePlot): FeatureCollection {
  if (plot.line.length < 2) return empty();
  return {
    type: "FeatureCollection",
    features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: plot.line.map((p) => [p.lon, p.lat]) } }],
  };
}

const fixData = (plot: RoutePlot): FeatureCollection => ({
  type: "FeatureCollection",
  features: plot.fixes.map((f) => ({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [f.lon, f.lat] } })),
});

const trafficData = (traffic: readonly LonLat[]): FeatureCollection => ({
  type: "FeatureCollection",
  features: traffic.map((p) => ({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [p.lon, p.lat] } })),
});

function install(map: MapLibreMap, plot: RoutePlot, traffic: readonly LonLat[]): void {
  if (map.getSource(ROUTE)) return;
  map.addSource(ROUTE, { type: "geojson", data: routeData(plot) });
  map.addSource(FIXES, { type: "geojson", data: fixData(plot) });
  map.addSource(TRAFFIC, { type: "geojson", data: trafficData(traffic) });
  // Magenta is the flight plan colour on aviation displays. The white casing keeps it readable on any basemap.
  map.addLayer({ id: `${ROUTE}-casing`, type: "line", source: ROUTE, layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#ffffff", "line-width": 6, "line-opacity": 0.9 } });
  map.addLayer({ id: `${ROUTE}-line`, type: "line", source: ROUTE, layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#b0008e", "line-width": 3 } });
  map.addLayer({ id: FIXES, type: "circle", source: FIXES, paint: { "circle-radius": 3.5, "circle-color": "#ffffff", "circle-stroke-color": "#b0008e", "circle-stroke-width": 2 } });
  map.addLayer({ id: TRAFFIC, type: "circle", source: TRAFFIC, paint: { "circle-radius": 4, "circle-color": "#0b5cc4", "circle-stroke-color": "#ffffff", "circle-stroke-width": 1.5 } });
}

function setData(map: MapLibreMap, id: string, data: FeatureCollection): void {
  const source = map.getSource<GeoJSONSource>(id);
  void source?.setData(data);
}

/** Room for the airport labels above the route and the zoom buttons at the right. */
const FIT_PADDING = { top: 48, bottom: 48, left: 48, right: 72 };

function fit(map: MapLibreMap, plot: RoutePlot): void {
  const b = plot.bounds;
  if (!b) return;
  map.resize();
  if (b[0] === b[2] && b[1] === b[3]) map.jumpTo({ center: [b[0], b[1]], zoom: 8 });
  else map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: FIT_PADDING, maxZoom: 10, animate: false });
}

export default function MapView({ plot, traffic, storedBasemap, retry, refit, labels, onBasemap }: MapViewProps) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markers = useRef<Marker[]>([]);
  // The callbacks and data the map handlers read. Handlers outlive renders, so they read these.
  const latest = useRef({ plot, traffic, onBasemap });
  latest.current = { plot, traffic, onBasemap };
  const status = useRef({ styleLoaded: false, fallback: false, hadError: false });
  // The route is refitted as the pane changes size, until the pilot pans or zooms.
  const userMoved = useRef(false);

  activeCache = storedBasemap;

  // ---- create once ----
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    prepare();
    const { plot: first } = latest.current;
    let map: MapLibreMap;
    try {
      map = new MapLibreMap({
        container: element,
        style: OPENFREEMAP_STYLE_URL,
        center: [0, 20],
        zoom: 1,
        ...(first.bounds ? { bounds: first.bounds, fitBoundsOptions: { padding: FIT_PADDING, maxZoom: 10 } } : {}),
        attributionControl: false,
        dragRotate: false,
        pitchWithRotate: false,
        maxPitch: 0,
        locale: { "Map.Title": labels.map, "NavigationControl.ZoomIn": labels.zoomIn, "NavigationControl.ZoomOut": labels.zoomOut },
        // While a stored basemap is in use, its files are answered from this device. Everything else goes to the provider as written.
        transformRequest: (url) => (activeCache !== null && isOpenFreeMapUrl(url) ? { url: packAddress(url) } : undefined),
      });
    } catch {
      latest.current.onBasemap("no_graphics");
      return;
    }
    mapRef.current = map;
    status.current = { styleLoaded: false, fallback: false, hadError: false };
    latest.current.onBasemap("loading");
    map.touchZoomRotate.disableRotation();
    map.addControl(new NavigationControl({ showCompass: false, visualizePitch: false }), "top-right");

    // The pane may still have been settling its size when the map was created.
    map.once("load", () => fit(map, latest.current.plot));
    map.on("style.load", () => {
      status.current.styleLoaded = true;
      install(map, latest.current.plot, latest.current.traffic);
    });
    // Idle means the style and every tile it asked for have finished, so it also follows a reload.
    map.on("idle", () => {
      const s = status.current;
      if (!s.fallback && s.styleLoaded) latest.current.onBasemap(s.hadError ? "partial" : "ready");
    });
    map.on("error", () => {
      const s = status.current;
      if (s.fallback) return;
      if (!s.styleLoaded) {
        // The style could not be read. The route still draws over a plain background.
        s.fallback = true;
        latest.current.onBasemap("unavailable");
        map.setStyle(BLANK_STYLE);
      } else {
        s.hadError = true;
        latest.current.onBasemap("partial");
      }
    });

    userMoved.current = false;
    // Only moves the pilot made carry the input event that caused them.
    map.on("movestart", (event) => {
      if (event.originalEvent) userMoved.current = true;
    });
    const observer = new ResizeObserver(() => {
      map.resize();
      if (!userMoved.current) fit(map, latest.current.plot);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      markers.current.forEach((m) => m.remove());
      markers.current = [];
      map.remove();
      mapRef.current = null;
    };
    // The map is created once. Later changes reach it through the effects below.
  }, []);

  // ---- route, airports and traffic ----
  const key = plotKey(plot);
  const airportKey = plot.airports.map((a) => `${a.icao}:${a.position ? "1" : "0"}`).join(",");
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      setData(map, ROUTE, routeData(plot));
      setData(map, FIXES, fixData(plot));
    };
    if (map.getSource(ROUTE)) apply();
    markers.current.forEach((m) => m.remove());
    markers.current = plot.airports.flatMap((airport) => {
      if (!airport.position) return [];
      const el = document.createElement("div");
      el.className = `airport-marker airport-${airport.role}`;
      el.textContent = airport.icao;
      el.setAttribute("aria-hidden", "true");
      return [new Marker({ element: el, anchor: "bottom", offset: [0, -4] }).setLngLat([airport.position.lon, airport.position.lat]).addTo(map)];
    });
  }, [key, airportKey]);

  useEffect(() => {
    const map = mapRef.current;
    if (map?.getSource(TRAFFIC)) setData(map, TRAFFIC, trafficData(traffic));
  }, [traffic]);

  // ---- fit ----
  const first = useRef(true);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    // The map was created already fitted to the route.
    if (first.current) {
      first.current = false;
      return;
    }
    userMoved.current = false;
    fit(map, latest.current.plot);
  }, [key, refit]);

  // ---- load the style again ----
  const firstRetry = useRef(true);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (firstRetry.current) {
      firstRetry.current = false;
      return;
    }
    status.current = { styleLoaded: false, fallback: false, hadError: false };
    latest.current.onBasemap("loading");
    map.setStyle(OPENFREEMAP_STYLE_URL);
  }, [retry]);

  return <div ref={container} className="map-canvas" />;
}
