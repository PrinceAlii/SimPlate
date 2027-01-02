import type { RefObject } from "react";
import { errorMessages, remedyLabels } from "@simplate/domain";
import { t } from "../i18n/strings";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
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
      <EmptyState
        icon="fileMissing"
        title={errorMessages.asset_missing}
        actions={
          plate.assetSha256 ? (
            <Button variant="primary" onClick={() => props.onLocate(plate.assetSha256 as string)}>
              {remedyLabels.locate_pdf}
            </Button>
          ) : null
        }
      >
        {plate.assetSha256 && props.annotations.countForAsset(plate.assetSha256) > 0 ? <p>{t("markup.locateToView")}</p> : null}
      </EmptyState>
    );
  } else {
    body = (
      <EmptyState
        title={t("reader.empty")}
        actions={
          <>
            <Button variant="primary" icon="upload" onClick={props.onImport}>
              {t("strip.import")}
            </Button>
            {props.libraryCount > 0 ? <Button onClick={props.onOpenLibrary}>{t("reader.openLibrary")}</Button> : null}
          </>
        }
      />
    );
  }
  return (
    <section className="reader-pane" data-region="reader-pane" aria-label={t("reader.label")}>
      {body}
    </section>
  );
}
