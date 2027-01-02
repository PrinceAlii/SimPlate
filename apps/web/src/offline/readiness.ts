import type { FlightDoc } from "../flight/types";
import type { LibraryItem } from "../storage/libraryStore";
import { chartIdFor } from "../storage/libraryStore";
import type { Footprint, FootprintChart } from "./footprint";

/** The app files needed to start with no network. */
export type ShellStatus =
  /** No service worker in this browser or in this context. */
  | { state: "unsupported" }
  /** A worker is installing, or this page has not been checked yet. */
  | { state: "preparing" }
  /** The worker is active and some of its files are missing from the cache. */
  | { state: "incomplete" }
  | { state: "ready"; version: string };

export interface ChartReadiness {
  total: number;
  ready: number;
  missing: FootprintChart[];
}

/** What the last record says was here and now is not. */
export interface LostData {
  flights: number;
  charts: FootprintChart[];
  shell: boolean;
}

export interface Readiness {
  shell: ShellStatus;
  /** Every PDF in the library. Its bytes are present or they are not. */
  charts: ChartReadiness;
  lost: LostData | null;
}

export interface ReadinessInput {
  library: readonly LibraryItem[];
  /** SHA-256 of every stored file. */
  storedHashes: ReadonlySet<string>;
  flightCount: number;
  footprint: Footprint | null;
  shell: ShellStatus;
  /**
   * True when the record read at launch said the app files were ready and no app-file cache existed
   * when this page started. It is decided once per launch: a cache that a worker creates later in
   * the same session is not a repair of anything that was lost.
   */
  shellLostAtLaunch: boolean;
}

export function chartReadiness(items: readonly FootprintChart[], storedHashes: ReadonlySet<string>): ChartReadiness {
  const missing = items.filter((item) => !storedHashes.has(item.sha256));
  return { total: items.length, ready: items.length - missing.length, missing };
}

export function computeReadiness(input: ReadinessInput): Readiness {
  const present = new Set(input.library.map((item) => item.sha256));
  const { footprint } = input;
  let lost: LostData | null = null;
  if (footprint) {
    const charts = footprint.charts.filter((chart) => !present.has(chart.sha256));
    const flights = Math.max(0, footprint.flights - input.flightCount);
    const shell = input.shellLostAtLaunch;
    if (charts.length > 0 || flights > 0 || shell) lost = { flights, charts, shell };
  }
  return { shell: input.shell, charts: chartReadiness(input.library, input.storedHashes), lost };
}

/** Hashes of the plates a flight depends on: the open plate and every linked pin. */
export function flightChartHashes(flight: FlightDoc, library: readonly LibraryItem[]): { sha256: string; name: string }[] {
  const byChartId = new Map(library.map((item) => [chartIdFor(item.sha256), item]));
  const found = new Map<string, FootprintChart>();
  const add = (item: LibraryItem | undefined) => {
    if (item) found.set(item.sha256, { sha256: item.sha256, name: item.name });
  };
  for (const pin of flight.pins ?? []) {
    if (pin.linkState === "linked" && pin.chartId !== undefined) add(byChartId.get(pin.chartId));
  }
  const open = flight.openPlate;
  if (open) add(open.assetSha256 ? library.find((item) => item.sha256 === open.assetSha256) : byChartId.get(open.chartId));
  return [...found.values()];
}

export type ReadinessLabel = "ready" | "chartsMissing" | "flightsMissing" | "preparing" | "notReady" | "unavailable";

/**
 * One word for the header. The app files come first, because without them nothing starts offline.
 * Charts are judged for the open flight when there is one, and for the whole library otherwise.
 * The dialog shows each fact on its own.
 */
export function readinessLabel(readiness: Readiness, scope?: ChartReadiness): ReadinessLabel {
  switch (readiness.shell.state) {
    case "unsupported":
      return "unavailable";
    case "preparing":
      return "preparing";
    case "incomplete":
      return "notReady";
    case "ready":
      break;
  }
  const charts = scope ?? readiness.charts;
  if (charts.missing.length > 0 || (readiness.lost?.charts.length ?? 0) > 0) return "chartsMissing";
  if ((readiness.lost?.flights ?? 0) > 0) return "flightsMissing";
  return "ready";
}
