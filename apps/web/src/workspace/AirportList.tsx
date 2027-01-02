import { runwayWindComponents, type MetarReport, type MetarWind, type ProviderErrorCode, type WeatherSnapshot } from "@simplate/providers";
import { useState } from "react";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { Readout } from "../ui/Readout";
import { t, type StringKey } from "../i18n/strings";
import type { PlotAirport } from "../map/geo";
import { formatAge, formatObserved, formatRunwayWind, formatWind } from "../online/format";
import { readRunwayForm, runwayKey } from "../online/runways";
import type { RunwayStore } from "../online/useOnline";

export type WeatherMode = "off" | "on";

export interface WeatherState {
  mode: WeatherMode;
  snapshots: ReadonlyMap<string, WeatherSnapshot>;
  busy: boolean;
  now: number;
  online: boolean;
}

const ROLE_KEY = { departure: "flights.departure", destination: "flights.destination", alternate: "route.alternate" } as const;

export const feedReason = (code: ProviderErrorCode): string => t(`feed.${code}` as StringKey);

interface AirportListProps {
  airports: readonly PlotAirport[];
  /** The runway the flight names for each airport, already normalized, such as 34L. */
  runways: ReadonlyMap<string, string>;
  weather: WeatherState;
  runwayStore: RunwayStore;
}

export function AirportList({ airports, runways, weather, runwayStore }: AirportListProps) {
  return (
    <ul className="airport-list" aria-label={t("weather.airports")}>
      {airports.map((airport) => (
        <li key={`${airport.role}:${airport.icao}`} className="airport-row">
          <div className="airport-head">
            <span className="airport-icao">{airport.icao}</span>
            <span className="airport-role">{t(ROLE_KEY[airport.role])}</span>
            {airport.position === null ? <span className="airport-note">{t("map.notOnMap")}</span> : null}
          </div>
          {weather.mode === "off" ? null : <StationWeather icao={airport.icao} runway={runways.get(airport.icao)} weather={weather} runwayStore={runwayStore} />}
        </li>
      ))}
    </ul>
  );
}

function StationWeather({ icao, runway, weather, runwayStore }: { icao: string; runway: string | undefined; weather: WeatherState; runwayStore: RunwayStore }) {
  const snapshot = weather.snapshots.get(icao);
  const report = snapshot?.report ?? null;
  const failed = snapshot?.feed.state === "failed" ? snapshot.feed.error : null;
  // Why a shown report is not being refreshed, or why there is nothing to show.
  const reason = !weather.online ? t("feed.deviceOffline") : failed !== null ? feedReason(failed) : null;

  if (report === null) {
    const waiting = weather.online && !failed && (snapshot?.feed.state ?? "never") === "never";
    if (waiting) return <p className="weather-status">{t("weather.loading")}</p>;
    if (reason === null) return <p className="weather-status">{t("weather.none")}</p>;
    return (
      <div className="weather-status">
        <p>{t("weather.unavailable")}</p>
        <p className="weather-reason">{t("weather.notUpdating", reason)}</p>
      </div>
    );
  }

  const stale = snapshot?.freshness?.state === "stale";
  const age = snapshot?.freshness?.ageSeconds ?? 0;
  return (
    <div className="weather">
      <dl className="metar-facts">
        <Readout label={t("weather.wind")} value={report.wind ? formatWind(report.wind) : "—"} />
        <Readout label={t("weather.temperature")} value={report.temperatureC === null ? "—" : `${Math.round(report.temperatureC)} °C`} />
        <Readout label={t("weather.dewpoint")} value={report.dewpointC === null ? "—" : `${Math.round(report.dewpointC)} °C`} />
        <Readout label={t("weather.qnh")} value={report.altimeterHpa === null ? "—" : `${Math.round(report.altimeterHpa)} hPa`} />
      </dl>
      <p className="metar-meta">
        <span>{t("weather.source", report.source.name)}</span>
        <span>{t("weather.observed", formatObserved(report.observedAt, weather.now))}</span>
        <span>{t("weather.age", formatAge(age))}</span>
        {stale ? <strong className="metar-stale">{t("weather.stale")}</strong> : null}
      </p>
      {reason !== null ? <p className="weather-reason">{t("weather.notUpdating", reason)}</p> : null}
      <p className="metar-raw" aria-label={t("weather.raw")}>
        {report.rawText}
      </p>
      {runway !== undefined ? <RunwayWind icao={icao} runway={runway} report={report} store={runwayStore} /> : null}
    </div>
  );
}

const variationText = (east: number) => `${Math.abs(east)}° ${east < 0 ? "W" : "E"}`;

function RunwayWind({ icao, runway, report, store }: { icao: string; runway: string; report: MetarReport; store: RunwayStore }) {
  const [editing, setEditing] = useState(false);
  const entry = store.table[runwayKey(icao, runway)];
  const wind: MetarWind | null = report.wind;

  if (editing) {
    return (
      <RunwayForm
        key={`${icao}/${runway}`}
        icao={icao}
        runway={runway}
        initial={entry}
        onSave={(value) => {
          store.save(icao, runway, value);
          setEditing(false);
        }}
        onRemove={
          entry
            ? () => {
                store.remove(icao, runway);
                setEditing(false);
              }
            : undefined
        }
        onCancel={() => setEditing(false)}
      />
    );
  }

  const components = entry && wind ? runwayWindComponents(wind, { headingDeg: entry.headingDeg, reference: "magnetic" }, entry.variationDegEast) : null;
  const text = components ? formatRunwayWind(components) : null;
  return (
    <div className="runway-wind">
      <div className="runway-head">
        <span className="runway-name">{t("runway.wind", runway)}</span>
        <Button size="sm" aria-label={t(entry ? "runway.editNamed" : "runway.setNamed", runway, icao)} onClick={() => setEditing(true)}>
          {t(entry ? "runway.edit" : "runway.set")}
        </Button>
      </div>
      {entry && wind === null ? <p>{t("runway.noWind")}</p> : null}
      {entry && wind !== null && text === null ? <p>{t("runway.variable")}</p> : null}
      {text ? (
        <>
          <p>{text.steady}</p>
          {text.gust ? (
            <p>
              {t("runway.gust")}: {text.gust}
            </p>
          ) : null}
        </>
      ) : null}
      {entry ? <p className="runway-provenance">{t("runway.provenance", entry.headingDeg, variationText(entry.variationDegEast))}</p> : null}
    </div>
  );
}

function RunwayForm({
  icao,
  runway,
  initial,
  onSave,
  onRemove,
  onCancel,
}: {
  icao: string;
  runway: string;
  initial: { headingDeg: number; variationDegEast: number } | undefined;
  onSave: (value: { headingDeg: number; variationDegEast: number }) => void;
  onRemove: (() => void) | undefined;
  onCancel: () => void;
}) {
  const [heading, setHeading] = useState(initial ? String(initial.headingDeg) : "");
  const [variation, setVariation] = useState(initial ? String(Math.abs(initial.variationDegEast)) : "");
  const [side, setSide] = useState<"east" | "west">(initial && initial.variationDegEast < 0 ? "west" : "east");
  const [error, setError] = useState<"heading" | "variation" | null>(null);

  return (
    <form
      className="runway-form"
      aria-label={t("runway.group", runway, icao)}
      onSubmit={(event) => {
        event.preventDefault();
        const checked = readRunwayForm(heading, variation, side);
        if (checked.ok) onSave(checked.value);
        else setError(checked.field);
      }}
    >
      <Field label={t("runway.heading")} error={error === "heading" ? t("runway.headingInvalid") : null} errorRole="alert">
        {(control) => <input {...control} type="text" inputMode="decimal" autoComplete="off" value={heading} onChange={(e) => setHeading(e.target.value)} />}
      </Field>
      <Field label={t("runway.variation")} error={error === "variation" ? t("runway.variationInvalid") : null} errorRole="alert">
        {(control) => (
          <div className="field-row">
            <input {...control} type="text" inputMode="decimal" autoComplete="off" value={variation} onChange={(e) => setVariation(e.target.value)} />
            <select aria-label={t("runway.variation")} value={side} onChange={(e) => setSide(e.target.value === "west" ? "west" : "east")}>
              <option value="east">{t("runway.east")}</option>
              <option value="west">{t("runway.west")}</option>
            </select>
          </div>
        )}
      </Field>
      <div className="button-row">
        <Button type="submit" variant="primary">
          {t("runway.save")}
        </Button>
        <Button onClick={onCancel}>{t("runway.cancel")}</Button>
        {onRemove ? <Button onClick={onRemove}>{t("runway.remove")}</Button> : null}
      </div>
    </form>
  );
}
