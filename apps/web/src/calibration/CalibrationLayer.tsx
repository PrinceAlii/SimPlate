import type { CalibrationPagePoint } from "@simplate/domain";
import { t } from "../i18n/strings";
import { toPixels, type Sheet } from "../annotations/geometry";
import type { CalibrationOverlay, OverlayMarker, PreviewOverlay } from "./overlay";

/**
 * Draws the calibration points, the plan-view outline and a preview position over the page. Colors
 * are fixed like annotation colors. Each marker also differs by shape and text, so no meaning rests
 * on hue. The layer takes no pointer input: the reader places points.
 */

const OUTLINE = "#c2410c";
const REFERENCE = "#1d4ed8";
const CHECK = "#15803d";
const PREVIEW = "#a21caf";

interface LayerProps {
  /** Display size and the reader's rotation of the sheet. The points are in the upright page frame. */
  sheet: Sheet;
  calibration: CalibrationOverlay | null;
  preview: PreviewOverlay | null;
}

const at = (point: CalibrationPagePoint, sheet: Sheet) => toPixels([point.x, point.y], sheet);

function Marker({ marker, sheet }: { marker: OverlayMarker; sheet: Sheet }) {
  const { x, y } = at(marker.point, sheet);
  const color = marker.kind === "reference" ? REFERENCE : CHECK;
  return (
    <g>
      <title>{marker.name}</title>
      {marker.selected ? <circle cx={x} cy={y} r={17} fill="none" stroke={color} strokeWidth={2} strokeDasharray="3 3" /> : null}
      {marker.kind === "reference" ? (
        <circle cx={x} cy={y} r={11} fill="#fff" stroke={color} strokeWidth={2.5} />
      ) : (
        <rect x={x - 10} y={y - 10} width={20} height={20} fill="#fff" stroke={color} strokeWidth={2.5} />
      )}
      <text x={x} y={y} textAnchor="middle" dominantBaseline="central" fontSize={11} fontWeight={700} fill={color} fontFamily="system-ui, sans-serif">
        {marker.text}
      </text>
    </g>
  );
}

export function CalibrationLayer({ sheet, calibration, preview }: LayerProps) {
  if (!calibration && !preview) return null;
  const outline = (calibration?.outline ?? []).map((point) => at(point, sheet));
  const path = outline.map((p, index) => `${index === 0 ? "M" : "L"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
  const previewAt = preview ? at(preview.point, sheet) : null;
  return (
    <svg
      className="calibration-layer"
      width={sheet.width}
      height={sheet.height}
      viewBox={`0 0 ${sheet.width} ${sheet.height}`}
      role="group"
      aria-label={t("calibration.layer")}
    >
      {outline.length >= 2 ? (
        <path
          d={outline.length >= 3 ? `${path} Z` : path}
          fill={outline.length >= 3 ? "rgb(194 65 12 / 0.1)" : "none"}
          stroke={OUTLINE}
          strokeWidth={calibration?.outlineSelected ? 3 : 2}
          strokeDasharray="8 5"
          strokeLinejoin="round"
        />
      ) : null}
      {outline.map((p, index) => (
        <g key={index}>
          <title>{t("calibration.outlineNamed", index + 1)}</title>
          <circle cx={p.x} cy={p.y} r={6} fill="#fff" stroke={OUTLINE} strokeWidth={2} />
          <text x={p.x + 10} y={p.y - 8} fontSize={11} fontWeight={700} fill={OUTLINE} stroke="#fff" strokeWidth={3} paintOrder="stroke" fontFamily="system-ui, sans-serif">
            {index + 1}
          </text>
        </g>
      ))}
      {calibration?.markers.map((marker) => <Marker key={marker.id} marker={marker} sheet={sheet} />)}
      {preview && previewAt ? (
        <g>
          <title>{preview.name}</title>
          <circle cx={previewAt.x} cy={previewAt.y} r={10} fill="none" stroke="#fff" strokeWidth={5} />
          <circle cx={previewAt.x} cy={previewAt.y} r={10} fill="none" stroke={PREVIEW} strokeWidth={2.5} />
          <path d={`M${previewAt.x - 16} ${previewAt.y}H${previewAt.x + 16}M${previewAt.x} ${previewAt.y - 16}V${previewAt.y + 16}`} stroke="#fff" strokeWidth={5} />
          <path d={`M${previewAt.x - 16} ${previewAt.y}H${previewAt.x + 16}M${previewAt.x} ${previewAt.y - 16}V${previewAt.y + 16}`} stroke={PREVIEW} strokeWidth={2} />
          <text x={previewAt.x + 14} y={previewAt.y - 12} fontSize={12} fontWeight={700} fill={PREVIEW} stroke="#fff" strokeWidth={3.5} paintOrder="stroke" fontFamily="system-ui, sans-serif">
            {t("preview.label")}
          </text>
        </g>
      ) : null}
    </svg>
  );
}
