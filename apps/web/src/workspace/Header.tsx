import { compareFlightCycles } from "@simplate/domain";
import { t } from "../i18n/strings";
import type { FlightDoc } from "../flight/types";
import { Icon } from "../ui/Icon";
import { AppearanceControl } from "../ui/AppearanceControl";
import type { Appearance } from "../ui/appearance";
import type { OfflineView } from "../offline/useOffline";
import type { ChartReadiness } from "../offline/readiness";
import { OfflineReadout } from "./OfflineBits";
import type { BasemapController } from "../map/useBasemap";

interface HeaderProps {
  flight: FlightDoc;
  appearance: Appearance;
  onAppearance: (next: Appearance) => void;
  onFlights: () => void;
  onDetails: () => void;
  onShortcuts: () => void;
  offline: OfflineView;
  /** Chart readiness for this flight alone. */
  flightCharts: ChartReadiness;
  onOffline: () => void;
  basemap: BasemapController;
}

const SOURCE_KEY = { manual: "route.manual", simbrief: "route.simbrief", pln: "route.pln", pack: "route.pack" } as const;

export function Header({ flight, appearance, onAppearance, onFlights, onDetails, onShortcuts, offline, flightCharts, onOffline, basemap }: HeaderProps) {
  const { route } = flight;
  const comparison = compareFlightCycles(flight);
  const { cycles } = comparison;
  const title = flight.title ?? `${route.departure} to ${route.destination}`;
  const meta: string[] = [t(SOURCE_KEY[route.source])];
  // A custom title can hide the airports, so the route is listed when the title does not carry it.
  const routeText = t("flights.titleFormat", route.departure, route.destination);
  if (title !== routeText) meta.push(routeText);
  if (route.alternates && route.alternates.length > 0) meta.push(t("route.alternates", route.alternates.join(", ")));
  if (cycles.route) meta.push(t("cycle.route", cycles.route));
  if (cycles.chart) meta.push(t("cycle.chart", cycles.chart));
  if (cycles.simulator) meta.push(t("cycle.simulator", cycles.simulator));

  return (
    <header className="flight-header" data-region="header">
      <button type="button" className="text-button" onClick={onFlights}>
        <Icon name="back" />
        <span>{t("header.flights")}</span>
      </button>
      <div className="flight-id">
        <h1>{title}</h1>
        <p className="flight-meta">
          {meta.map((m, i) => (
            <span key={i}>{m}</span>
          ))}
          {comparison.mismatch ? <span className="cycle-flag">{t("cycle.mismatch")}</span> : null}
        </p>
      </div>
      <div className="header-tools">
        <OfflineReadout offline={offline} scope={flightCharts} basemap={basemap} onOpen={onOffline} />
        <p className="readout">
          <span className="readout-label">{t("header.bridge")}</span>
          <span className="readout-value">{t("header.bridgeNotPaired")}</span>
        </p>
        <button type="button" className="text-button" onClick={onDetails}>
          <Icon name="info" />
          <span>{t("header.details")}</span>
        </button>
        <button type="button" className="icon-button" aria-label={t("header.shortcuts")} title={t("header.shortcuts")} onClick={onShortcuts}>
          <Icon name="keyboard" />
        </button>
        <AppearanceControl value={appearance} onChange={onAppearance} />
      </div>
    </header>
  );
}
