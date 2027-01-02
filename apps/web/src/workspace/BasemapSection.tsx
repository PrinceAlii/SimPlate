import { useState } from "react";
import { t, type StringKey } from "../i18n/strings";
import type { BasemapController } from "../map/useBasemap";
import { formatBytes } from "../offline/quota";
import { formatNumber } from "../online/format";
import { OPENFREEMAP_DOWNLOAD_LIMITS } from "../map/basemap";
import { Modal } from "../ui/Modal";

const dateFormat = new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", year: "numeric" });

export type BasemapReadout = "ready" | "downloading" | "missing" | "failed" | null;

/** The one word the header adds for the basemap, or null when there is nothing to say. */
export function basemapReadout(basemap: BasemapController): BasemapReadout {
  if (basemap.job.state === "running") return "downloading";
  if (basemap.job.state === "failed") return "failed";
  if (basemap.status?.state === "ready") return "ready";
  if (basemap.status?.state === "missing") return "missing";
  return null;
}

/** The flight-area basemap, shown apart from charts. Downloading starts only from the button here. */
export function BasemapSection({ basemap, hasPositions }: { basemap: BasemapController; hasPositions: boolean }) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { status, job, preview } = basemap;
  const busy = job.state === "running";
  const ready = status?.state === "ready" ? status.manifest : null;
  const estimate = preview ? t("basemap.estimate", preview.minZoom, preview.maxZoom, formatNumber(preview.tiles), formatBytes(OPENFREEMAP_DOWNLOAD_LIMITS.maxBytes)) : null;

  return (
    <section aria-labelledby="storage-basemap">
      <h3 id="storage-basemap">{t("basemap.title")}</h3>
      {status === null ? <p className="list-status">{t("offline.checking")}</p> : null}

      {ready ? (
        <>
          <p>{t("basemap.ready")}</p>
          <p className="list-status">
            {t(
              "basemap.detail",
              ready.groups.basemap.minZoom,
              ready.groups.basemap.maxZoom,
              formatNumber(ready.groups.basemap.tiles.length),
              formatBytes(ready.totals.bytes),
            )}
          </p>
          <p className="list-status">{t("basemap.downloaded", dateFormat.format(new Date(ready.createdAt)))}</p>
          {ready.limited ? <p className="list-status">{t("basemap.limited", ready.groups.basemap.maxZoom)}</p> : null}
        </>
      ) : null}

      {status?.state === "missing" ? <p>{t("basemap.missing")}</p> : null}
      {status?.state === "none" && !busy ? <p>{hasPositions ? t("basemap.none") : t("basemap.noPositions")}</p> : null}
      {status?.state !== "ready" && hasPositions && estimate && !busy ? <p className="list-status">{estimate}</p> : null}

      {job.state === "running" ? (
        <div className="basemap-progress">
          <progress aria-label={t("basemap.progress")} max={Math.max(job.total, 1)} value={job.done} />
          <p className="list-status" role="status">
            {t("basemap.downloading", formatNumber(job.done), formatNumber(job.total))}
          </p>
        </div>
      ) : null}
      {job.state === "failed" ? (
        <p className="field-error" role="alert">
          {t(`basemap.error.${job.reason}` as StringKey)}
        </p>
      ) : null}

      <div className="detail-actions">
        {busy ? (
          <button type="button" className="button" onClick={basemap.cancel}>
            {t("basemap.cancel")}
          </button>
        ) : (
          <>
            {hasPositions && status !== null ? (
              <button type="button" className="button" onClick={basemap.download}>
                {ready || status.state === "missing" ? t("basemap.again") : t("basemap.download")}
              </button>
            ) : null}
            {status !== null && status.state !== "none" ? (
              <button type="button" className="button" onClick={() => setConfirmRemove(true)}>
                {t("basemap.remove")}
              </button>
            ) : null}
          </>
        )}
      </div>

      {confirmRemove ? (
        <Modal
          title={t("basemap.removeTitle")}
          onClose={() => setConfirmRemove(false)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setConfirmRemove(false)}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="button button-danger"
                onClick={() => {
                  setConfirmRemove(false);
                  void basemap.remove();
                }}
              >
                {t("basemap.removeConfirm")}
              </button>
            </>
          }
        >
          <p>{t("basemap.removeBody")}</p>
        </Modal>
      ) : null}
    </section>
  );
}
