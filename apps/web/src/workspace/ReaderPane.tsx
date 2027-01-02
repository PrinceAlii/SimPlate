import type { RefObject } from "react";
import { errorMessages, remedyLabels } from "@simplate/domain";
import { t } from "../i18n/strings";
import { Icon } from "../ui/Icon";
import type { OpenPlate } from "../flight/types";
import type { DeviceStore } from "../storage/deviceStore";
import type { LibraryItem, LibraryStore } from "../storage/libraryStore";
import { PlateViewer } from "../reader/PlateViewer";
import type { AnnotationController } from "../annotations/controller";
import type { CalibrationInputs } from "../calibration/inputs";
import type { CalibrationOverlay, PreviewOverlay } from "../calibration/overlay";

interface ReaderPaneProps {
  flightId: string;
  plate: OpenPlate | undefined;
  item: LibraryItem | undefined;
  libraryCount: number;
  epoch: number;
  library: LibraryStore;
  device: DeviceStore;
  viewerRef: RefObject<HTMLDivElement | null>;
  onPageChange: (page: number) => void;
  onImport: () => void;
  onLocate: (sha256: string) => void;
  onOpenLibrary: () => void;
  pin: { label: string; pinned: boolean; onToggle: () => void };
  focusMode: boolean;
  onToggleFocus: () => void;
  annotations: AnnotationController;
  calibrations: CalibrationInputs[];
  calibration: CalibrationOverlay | null;
  preview: PreviewOverlay | null;
  calibrationOpen: boolean;
  onToggleCalibration: () => void;
}

export function ReaderPane(props: ReaderPaneProps) {
  const { plate, item } = props;
  let body;
  if (plate && item) {
    body = (
      <PlateViewer
        key={`${item.sha256}:${props.epoch}`}
        flightId={props.flightId}
        item={item}
        flightPage={plate.page}
        library={props.library}
        device={props.device}
        viewerRef={props.viewerRef}
        onPageChange={props.onPageChange}
        onLocate={() => props.onLocate(item.sha256)}
        onOpenLibrary={props.onOpenLibrary}
        pin={props.pin}
        focusMode={props.focusMode}
        onToggleFocus={props.onToggleFocus}
        annotations={props.annotations}
        calibrations={props.calibrations}
        calibration={props.calibration}
        preview={props.preview}
        calibrationOpen={props.calibrationOpen}
        onToggleCalibration={props.onToggleCalibration}
      />
    );
  } else if (plate) {
    body = (
      <div className="pane-state">
        <p>{errorMessages.asset_missing}</p>
        {plate.assetSha256 && props.annotations.countForAsset(plate.assetSha256) > 0 ? <p>{t("markup.locateToView")}</p> : null}
        {plate.assetSha256 ? (
          <button type="button" className="button" onClick={() => props.onLocate(plate.assetSha256 as string)}>
            {remedyLabels.locate_pdf}
          </button>
        ) : null}
      </div>
    );
  } else {
    body = (
      <div className="pane-state">
        <p className="pane-state-title">{t("reader.empty")}</p>
        <div className="button-row">
          <button type="button" className="button button-primary" onClick={props.onImport}>
            <Icon name="upload" />
            <span>{t("strip.import")}</span>
          </button>
          {props.libraryCount > 0 ? (
            <button type="button" className="button" onClick={props.onOpenLibrary}>
              {t("reader.openLibrary")}
            </button>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <section className="reader-pane" data-region="reader-pane" aria-label={t("reader.label")}>
      {body}
    </section>
  );
}
