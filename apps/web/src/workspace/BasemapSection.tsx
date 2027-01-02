import { useState } from "react";
import { t, type StringKey } from "../i18n/strings";
import type { BasemapController } from "../map/useBasemap";
import { formatBytes } from "../offline/quota";
import { formatNumber } from "../online/format";
import { OPENFREEMAP_DOWNLOAD_LIMITS } from "../map/basemap";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Section } from "../ui/Section";
import { StatusText } from "../ui/StatusText";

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
    <Section title={t("basemap.title")}>
      {status === null ? <StatusText>{t("offline.checking")}</StatusText> : null}

      {ready ? (
        <>
          <p>{t("basemap.ready")}</p>
          <StatusText>
            {t(
              "basemap.detail",
              ready.groups.basemap.minZoom,
              ready.groups.basemap.maxZoom,
              formatNumber(ready.groups.basemap.tiles.length),
              formatBytes(ready.totals.bytes),
            )}
          </StatusText>
          <StatusText>{t("basemap.downloaded", dateFormat.format(new Date(ready.createdAt)))}</StatusText>
          {ready.limited ? <StatusText>{t("basemap.limited", ready.groups.basemap.maxZoom)}</StatusText> : null}
        </>
      ) : null}

      {status?.state === "missing" ? <p>{t("basemap.missing")}</p> : null}
      {status?.state === "none" && !busy ? <p>{hasPositions ? t("basemap.none") : t("basemap.noPositions")}</p> : null}
      {status?.state !== "ready" && hasPositions && estimate && !busy ? <StatusText>{estimate}</StatusText> : null}

      {job.state === "running" ? (
        <div className="basemap-progress">
          <progress aria-label={t("basemap.progress")} max={Math.max(job.total, 1)} value={job.done} />
          <StatusText role="status">
            {t("basemap.downloading", formatNumber(job.done), formatNumber(job.total))}
          </StatusText>
        </div>
      ) : null}
      {job.state === "failed" ? (
        <StatusText tone="problem" role="alert">
          {t(`basemap.error.${job.reason}` as StringKey)}
        </StatusText>
      ) : null}

      <div className="detail-actions">
        {busy ? (
          <Button onClick={basemap.cancel}>
            {t("basemap.cancel")}
          </Button>
        ) : (
          <>
            {hasPositions && status !== null ? (
              <Button onClick={basemap.download}>
                {ready || status.state === "missing" ? t("basemap.again") : t("basemap.download")}
              </Button>
            ) : null}
            {status !== null && status.state !== "none" ? (
              <Button onClick={() => setConfirmRemove(true)}>
                {t("basemap.remove")}
              </Button>
            ) : null}
          </>
        )}
      </div>

      {confirmRemove ? (
        <ConfirmDialog
          title={t("basemap.removeTitle")}
          body={t("basemap.removeBody")}
          confirmLabel={t("basemap.removeConfirm")}
          onCancel={() => setConfirmRemove(false)}
          onConfirm={() => {
            setConfirmRemove(false);
            void basemap.remove();
          }}
        />
      ) : null}
    </Section>
  );
}
