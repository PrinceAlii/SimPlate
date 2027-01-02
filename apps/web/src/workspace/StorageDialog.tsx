import { useState } from "react";
import { remedyLabels } from "@simplate/domain";
import { t } from "../i18n/strings";
import { formatBytes, type StorageInfo } from "../offline/quota";
import type { ChartReadiness, Readiness } from "../offline/readiness";
import type { OfflineView } from "../offline/useOffline";
import { displayName, type LibraryItem } from "../storage/libraryStore";
import { Modal } from "../ui/Modal";
import { UpdateControl } from "./OfflineBits";
import { BasemapSection } from "./BasemapSection";
import type { BasemapController } from "../map/useBasemap";

interface StorageDialogProps {
  offline: OfflineView;
  library: readonly LibraryItem[];
  /** Charts the open flight depends on. Absent on the flights screen. */
  flightCharts?: ChartReadiness;
  /** The flight-area basemap of the open flight. Absent on the flights screen. */
  basemap?: BasemapController;
  hasPositions?: boolean;
  /** True on the flights screen, where an update may start. */
  updateAllowed: boolean;
  onLocate?: (sha256: string) => void;
  onRemove: (item: LibraryItem) => Promise<void>;
  onClose: () => void;
}

function shellText(readiness: Readiness): string {
  switch (readiness.shell.state) {
    case "ready":
      return t("storage.appReady");
    case "preparing":
      return t("storage.appPreparing");
    case "incomplete":
      return t("storage.appIncomplete");
    case "unsupported":
      return t("storage.appUnsupported");
  }
}

function SpaceSection({ storage, offline }: { storage: StorageInfo; offline: OfflineView }) {
  const [declined, setDeclined] = useState(false);
  const known = storage.usage !== null && storage.quota !== null;
  return (
    <section aria-labelledby="storage-space">
      <h3 id="storage-space">{t("storage.space")}</h3>
      <p>{known ? t("storage.used", formatBytes(storage.usage ?? 0), formatBytes(storage.quota ?? 0)) : t("storage.usedUnknown")}</p>
      {storage.persisted === true ? <p className="list-status">{t("storage.persisted")}</p> : null}
      {storage.persisted === false ? (
        <>
          <p className="list-status">{declined ? t("storage.keepDeclined") : t("storage.notPersisted")}</p>
          <div className="detail-actions">
            <button
              type="button"
              className="button"
              onClick={() => {
                void offline.keep().then((granted) => setDeclined(!granted));
              }}
            >
              {t("storage.keep")}
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}

export function StorageDialog({ offline, library, flightCharts, basemap, hasPositions, updateAllowed, onLocate, onRemove, onClose }: StorageDialogProps) {
  const { readiness, storage } = offline;
  const [pendingRemove, setPendingRemove] = useState<LibraryItem | null>(null);
  const missing = flightCharts ? flightCharts.missing : (readiness?.charts.missing ?? []);

  return (
    <Modal title={t("storage.title")} onClose={onClose} wide>
      {!readiness ? (
        <p className="list-status" role="status">
          {t("offline.checking")}
        </p>
      ) : (
        <>
          <section aria-labelledby="storage-app">
            <h3 id="storage-app">{t("storage.appFiles")}</h3>
            <p>{shellText(readiness)}</p>
            {offline.updateReady ? (
              <div className="detail-actions">
                <span>{t("update.ready")}</span>
                <UpdateControl offline={offline} allowed={updateAllowed} />
              </div>
            ) : null}
          </section>

          <section aria-labelledby="storage-charts">
            <h3 id="storage-charts">{t("storage.charts")}</h3>
            <p>{readiness.charts.total === 0 ? t("storage.chartsNone") : t("storage.chartsReady", readiness.charts.ready, readiness.charts.total)}</p>
          </section>

          {flightCharts ? (
            <section aria-labelledby="storage-flight">
              <h3 id="storage-flight">{t("storage.thisFlight")}</h3>
              <p>{flightCharts.total === 0 ? t("storage.flightNoCharts") : t("storage.chartsReady", flightCharts.ready, flightCharts.total)}</p>
            </section>
          ) : null}

          {basemap ? <BasemapSection basemap={basemap} hasPositions={hasPositions ?? false} /> : null}

          {missing.length > 0 ? (
            <section aria-labelledby="storage-missing">
              <h3 id="storage-missing">{t("storage.missingHeading")}</h3>
              <ul className="library-list">
                {missing.map((item) => (
                  <li key={item.sha256} className="library-row">
                    <span className="library-name" title={item.name}>
                      {displayName(item.name)}
                    </span>
                    {onLocate ? (
                      <button type="button" className="button" aria-label={t("storage.locateNamed", displayName(item.name))} onClick={() => onLocate(item.sha256)}>
                        {remedyLabels.locate_pdf}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {storage ? <SpaceSection storage={storage} offline={offline} /> : null}

          {library.length > 0 ? (
            <section aria-labelledby="storage-files">
              <h3 id="storage-files">{t("storage.files")}</h3>
              <ul className="library-list">
                {library.map((item) => (
                  <li key={item.sha256} className="library-row">
                    <div className="library-main">
                      <span className="library-name" title={item.name}>
                        {displayName(item.name)}
                      </span>
                      <span className="library-meta">{formatBytes(item.size)}</span>
                    </div>
                    <button type="button" className="button" aria-label={t("storage.removeNamed", displayName(item.name))} onClick={() => setPendingRemove(item)}>
                      {t("storage.remove")}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
      {pendingRemove ? (
        <Modal
          title={t("storage.removeTitle", displayName(pendingRemove.name))}
          onClose={() => setPendingRemove(null)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setPendingRemove(null)}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="button button-danger"
                onClick={() => {
                  const item = pendingRemove;
                  setPendingRemove(null);
                  void onRemove(item);
                }}
              >
                {t("storage.removeConfirm")}
              </button>
            </>
          }
        >
          <p>{t("storage.removeBody")}</p>
        </Modal>
      ) : null}
    </Modal>
  );
}
