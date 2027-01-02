import type { Cursor } from "./placement";

/** Crosshair for the keyboard cursor. The white halo keeps it visible on dark and light chart areas. */
export function PlacementCursor({ cursor, width, height }: { cursor: Cursor; width: number; height: number }) {
  const x = cursor.u * width;
  const y = cursor.v * height;
  const arms = `M${x - 14} ${y}H${x + 14}M${x} ${y - 14}V${y + 14}`;
  return (
    <svg className="placement-cursor" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
      <path d={arms} stroke="#fff" strokeWidth={5} strokeLinecap="round" />
      <path d={arms} stroke="#111" strokeWidth={2} strokeLinecap="round" />
      <circle cx={x} cy={y} r={3} fill="none" stroke="#fff" strokeWidth={4} />
      <circle cx={x} cy={y} r={3} fill="none" stroke="#111" strokeWidth={1.5} />
    </svg>
  );
}
