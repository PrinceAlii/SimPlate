import { useState } from "react";
import { errorMessages } from "@simplate/domain";
import { t, type StringKey } from "../i18n/strings";
import type { OfflineView } from "../offline/useOffline";
import { basemapReadout, type BasemapReadout } from "./BasemapSection";
import type { BasemapController } from "../map/useBasemap";
import { readinessLabel, type ChartReadiness, type LostData, type ReadinessLabel } from "../offline/readiness";

const LABEL_KEY: Record<ReadinessLabel, StringKey> = {
  ready: "offline.ready",
  chartsMissing: "offline.chartsMissing",
  flightsMissing: "offline.flightsMissing",
  preparing: "offline.preparing",
  notReady: "offline.notReady",
  unavailable: "offline.unavailable",
};

const BASEMAP_KEY: Record<Exclude<BasemapReadout, null>, StringKey> = {
  ready: "basemap.readout.ready",
  downloading: "basemap.readout.downloading",
  missing: "basemap.readout.missing",
  failed: "basemap.readout.failed",
};

/**
 * Header readout. It opens the offline storage dialog. `scope` limits the chart check to the open
 * flight. The basemap is named beside it only once the pilot has started one, so the two stay apart.
 */
export function OfflineReadout({ offline, scope, basemap, onOpen }: { offline: OfflineView; scope?: ChartReadiness; basemap?: BasemapController; onOpen: () => void }) {
  const base = basemap ? basemapReadout(basemap) : null;
  const text = offline.readiness ? t(LABEL_KEY[readinessLabel(offline.readiness, scope)]) : t("offline.checking");
  const problem = offline.readiness ? readinessLabel(offline.readiness, scope) !== "ready" && readinessLabel(offline.readiness, scope) !== "preparing" : false;
  return (
    <button type="button" className="readout readout-button" aria-haspopup="dialog" title={t("storage.open")} onClick={onOpen}>
      <span className="readout-label">{t("offline.label")}</span>
      <span className="readout-values">
        <span className={problem ? "readout-value is-problem" : "readout-value"}>{text}</span>
        {base ? <span className={base === "ready" || base === "downloading" ? "readout-extra" : "readout-extra is-problem"}>{t(BASEMAP_KEY[base])}</span> : null}
      </span>
    </button>
  );
}

const SHOWN_NAMES = 3;

function names(items: readonly { name: string }[]): string {
  const shown = items.slice(0, SHOWN_NAMES).map((item) => item.name);
  const rest = items.length - shown.length;
  return rest > 0 ? `${shown.join(", ")} ${t("storage.andMore", rest)}` : shown.join(", ");
}

/** Says what a browser cleared since the last record. Shown until the pilot dismisses it. */
export function LostBanner({ lost, onDismiss }: { lost: LostData; onDismiss: () => void }) {
  return (
    <div className="banner banner-error" role="alert">
      <div className="banner-text">
        <p>{errorMessages.storage_evicted}</p>
        {lost.flights > 0 ? <p className="banner-detail">{t("storage.lostFlights", lost.flights)}</p> : null}
        {lost.charts.length > 0 ? <p className="banner-detail">{t("storage.lostCharts", names(lost.charts))}</p> : null}
        {lost.shell ? <p className="banner-detail">{t("storage.lostApp")}</p> : null}
      </div>
      <button type="button" className="text-button" onClick={onDismiss}>
        {t("common.dismiss")}
      </button>
    </div>
  );
}

/**
 * The update button. The caller decides whether an update may start now. A version only changes
 * on the flights screen, never under an open flight.
 */
export function UpdateControl({ offline, allowed }: { offline: OfflineView; allowed: boolean }) {
  const [message, setMessage] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  if (!allowed) return <p className="list-status">{t("update.afterFlight")}</p>;
  return (
    <>
      <button
        type="button"
        className="button"
        disabled={working}
        onClick={() => {
          setWorking(true);
          setMessage(null);
          void offline.applyUpdate().then((result) => {
            setWorking(false);
            if (result === "busy") setMessage(t("update.busy"));
            else if (result === "failed") setMessage(t("update.failed"));
            else if (result === "none") void offline.refresh();
          });
        }}
      >
        {t("update.apply")}
      </button>
      {message ? (
        <p className="field-error" role="alert">
          {message}
        </p>
      ) : null}
    </>
  );
}

/** Shown on the flights screen only, where an update can start safely. */
export function UpdateBanner({ offline }: { offline: OfflineView }) {
  if (!offline.updateReady) return null;
  return (
    <div className="banner" role="status">
      <p>{t("update.ready")}</p>
      <UpdateControl offline={offline} allowed />
    </div>
  );
}
