import type { CalibrationPagePoint } from "@simplate/domain";

/** A placed point as the reader draws it. Positions are normalized over the upright page as displayed, whatever the reader's rotation. */
export interface OverlayMarker {
  id: string;
  /** Short text inside the marker: "1", "2", "C". */
  text: string;
  /** Full name for assistive technology. */
  name: string;
  kind: "reference" | "check";
  point: CalibrationPagePoint;
  selected: boolean;
}

/** What the reader needs to draw the calibration editor over the page and take a placement. */
export interface CalibrationOverlay {
  /** The page being calibrated. The reader keeps this page open while the editor is open. */
  page: number;
  markers: OverlayMarker[];
  outline: CalibrationPagePoint[];
  outlineSelected: boolean;
  /** Name of what the next placement sets, for the announcement. */
  target: string | null;
  /** Takes a normalized upright page position and returns what to announce. */
  onPlace: (point: CalibrationPagePoint) => string;
}

/** A typed position on the page. It is never an aircraft position. */
export interface PreviewOverlay {
  page: number;
  point: CalibrationPagePoint;
  /** Accessible name. */
  name: string;
}
