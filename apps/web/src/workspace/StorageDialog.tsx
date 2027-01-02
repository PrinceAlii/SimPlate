import { useState } from "react";
import { remedyLabels } from "@simplate/domain";
import { t } from "../i18n/strings";
import { formatBytes, type StorageInfo } from "../offline/quota";
import type { ChartReadiness, Readiness } from "../offline/readiness";
import type { OfflineView } from "../offline/useOffline";
import { displayName, type LibraryItem } from "../storage/libraryStore";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { ListRow } from "../ui/ListRow";
import { Section } from "../ui/Section";
import { StatusText } from "../ui/StatusText";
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
    <Section title={t("storage.space")}>
      <p>{known ? t("storage.used", formatBytes(storage.usage ?? 0), formatBytes(storage.quota ?? 0)) : t("storage.usedUnknown")}</p>
      {storage.persisted === true ? <StatusText>{t("storage.persisted")}</StatusText> : null}
      {storage.persisted === false ? (
        <>
          <StatusText>{declined ? t("storage.keepDeclined") : t("storage.notPersisted")}</StatusText>
          <div className="detail-actions">
            <Button
              onClick={() => {
                void offline.keep().then((granted) => setDeclined(!granted));
              }}
            >
              {t("storage.keep")}
            </Button>
          </div>
        </>
      ) : null}
    </Section>
  );
}

export function StorageDialog({ offline, library, flightCharts, basemap, hasPositions, updateAllowed, onLocate, onRemove, onClose }: StorageDialogProps) {
  const { readiness, storage } = offline;
  const [pendingRemove, setPendingRemove] = useState<LibraryItem | null>(null);
  const missing = flightCharts ? flightCharts.missing : (readiness?.charts.missing ?? []);

  return (
    <Modal title={t("storage.title")} onClose={onClose} wide>
      {!readiness ? (
        <StatusText role="status">
          {t("offline.checking")}
        </StatusText>
      ) : (
        <>
          <Section title={t("storage.appFiles")}>
            <p>{shellText(readiness)}</p>
            {offline.updateReady ? (
              <div className="detail-actions">
                <span>{t("update.ready")}</span>
                <UpdateControl offline={offline} allowed={updateAllowed} />
              </div>
            ) : null}
          </Section>

          <Section title={t("storage.charts")}>
            <p>{readiness.charts.total === 0 ? t("storage.chartsNone") : t("storage.chartsReady", readiness.charts.ready, readiness.charts.total)}</p>
          </Section>

          {flightCharts ? (
            <Section title={t("storage.thisFlight")}>
              <p>{flightCharts.total === 0 ? t("storage.flightNoCharts") : t("storage.chartsReady", flightCharts.ready, flightCharts.total)}</p>
            </Section>
          ) : null}

          {basemap ? <BasemapSection basemap={basemap} hasPositions={hasPositions ?? false} /> : null}

          {missing.length > 0 ? (
            <Section title={t("storage.missingHeading")}>
              <ul className="library-list">
                {missing.map((item) => (
                  <ListRow
                    key={item.sha256}
                    className="library-row"
                    titleClassName="library-name"
                    title={displayName(item.name)}
                    tooltip={item.name}
                    actions={
                      onLocate ? (
                        <Button aria-label={t("storage.locateNamed", displayName(item.name))} onClick={() => onLocate(item.sha256)}>
                          {remedyLabels.locate_pdf}
                        </Button>
                      ) : null
                    }
                  />
                ))}
              </ul>
            </Section>
          ) : null}

          {storage ? <SpaceSection storage={storage} offline={offline} /> : null}

          {library.length > 0 ? (
            <Section title={t("storage.files")}>
              <ul className="library-list">
                {library.map((item) => (
                  <ListRow
                    key={item.sha256}
                    className="library-row"
                    titleClassName="library-name"
                    title={displayName(item.name)}
                    tooltip={item.name}
                    actions={
                      <Button aria-label={t("storage.removeNamed", displayName(item.name))} onClick={() => setPendingRemove(item)}>
                        {t("storage.remove")}
                      </Button>
                    }
                  >
                    <span className="list-meta">{formatBytes(item.size)}</span>
                  </ListRow>
                ))}
              </ul>
            </Section>
          ) : null}
        </>
      )}
      {pendingRemove ? (
        <ConfirmDialog
          title={t("storage.removeTitle", displayName(pendingRemove.name))}
          body={t("storage.removeBody")}
          confirmLabel={t("storage.removeConfirm")}
          onCancel={() => setPendingRemove(null)}
          onConfirm={() => {
            const item = pendingRemove;
            setPendingRemove(null);
            void onRemove(item);
          }}
        />
      ) : null}
    </Modal>
  );
}
