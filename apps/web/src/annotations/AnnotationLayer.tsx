import { useEffect, useImperativeHandle, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type Ref } from "react";
import type { AnnotationElement, AnnotationElementKind, AnnotationElementRecord, AnnotationScope, NormalizedPoint } from "@simplate/domain";
import { annotationScopeKey, visibleAnnotationElements } from "@simplate/domain";
import { t } from "../i18n/strings";
import type { AnnotationController } from "./controller";
import { DEFAULT_WIDTH, LABEL_SIZE, PIN_RADIUS, circleRadius, fromPixels, hitsElement, strokePixels, thinPoints, toPixels, type PixelPoint, type Sheet } from "./geometry";
import type { ActiveTool } from "./tools";

export interface PenStyle {
  color: string;
  /** Width in PDF points for pen and shapes. Highlight is always wider. */
  width: number;
}

/** What a key press did. The reader turns it into an announcement. */
export type KeyPlacement = "placed" | "started" | "text" | "none";

/** Keyboard entry for the tool in use. Positions are CSS pixels on the displayed sheet. */
export interface AnnotationLayerHandle {
  /** Places a point, starts or ends a shape, opens the text box, or erases at the cursor. */
  press: (pixel: PixelPoint) => KeyPlacement;
  /** Follows the cursor with the shape or stroke in progress. */
  move: (pixel: PixelPoint) => void;
  /** Ends a pen or highlighter stroke. Returns false when none is in progress. */
  finish: () => boolean;
  /** Drops the shape or stroke in progress. Returns false when none is. */
  cancel: () => boolean;
}

interface LayerProps {
  ref?: Ref<AnnotationLayerHandle>;
  /** Runs when the text box closes, so the reader can take focus back. */
  onTextClosed?: () => void;
  controller: AnnotationController;
  scope: AnnotationScope;
  sheet: Sheet;
  tool: ActiveTool;
  style: PenStyle;
  highlightColor: string;
}

const HIGHLIGHT_OPACITY = 0.4;

function Shape({ element, sheet, draft }: { element: AnnotationElement; sheet: Sheet; draft?: boolean }) {
  const points = (element.points ?? []).map((point) => toPixels(point, sheet));
  const first = points[0];
  if (first === undefined) return null;
  const color = element.color ?? "#d62828";
  const width = strokePixels(element, sheet.scale);
  const common = { stroke: color, strokeWidth: width, fill: "none", strokeLinecap: "round" as const, strokeLinejoin: "round" as const, opacity: draft ? 0.85 : 1 };
  switch (element.kind) {
    case "pen":
    case "highlight": {
      const highlight = element.kind === "highlight";
      const style = highlight ? { ...common, strokeLinecap: "butt" as const, opacity: HIGHLIGHT_OPACITY, style: { mixBlendMode: "multiply" as const } } : common;
      if (points.length === 1) return <circle cx={first.x} cy={first.y} r={width / 2} fill={color} stroke="none" opacity={highlight ? HIGHLIGHT_OPACITY : 1} />;
      return <path d={points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ")} {...style} />;
    }
    case "line":
    case "arrow": {
      const second = points[1] ?? first;
      const head = element.kind === "arrow" ? arrowHead(first, second, Math.max(10, width * 4)) : null;
      return (
        <g {...common}>
          <line x1={first.x} y1={first.y} x2={second.x} y2={second.y} />
          {head ? <path d={head} /> : null}
        </g>
      );
    }
    case "circle": {
      const edge = element.points?.[1];
      const center = element.points?.[0];
      if (!edge || !center) return null;
      return <circle cx={first.x} cy={first.y} r={circleRadius(center, edge, sheet)} {...common} />;
    }
    case "rect": {
      const second = points[1] ?? first;
      return <rect x={Math.min(first.x, second.x)} y={Math.min(first.y, second.y)} width={Math.abs(second.x - first.x)} height={Math.abs(second.y - first.y)} {...common} strokeLinejoin="miter" />;
    }
    case "label":
      return (
        <text x={first.x} y={first.y} fill={color} fontSize={LABEL_SIZE * sheet.scale} fontFamily="system-ui, sans-serif" fontWeight={600} stroke="#fff" strokeWidth={3} paintOrder="stroke" strokeLinejoin="round">
          {element.text}
        </text>
      );
    case "pin":
      return (
        <g>
          <circle cx={first.x} cy={first.y} r={PIN_RADIUS} fill={color} stroke="#fff" strokeWidth={2} />
          <circle cx={first.x} cy={first.y} r={2} fill="#fff" />
        </g>
      );
  }
}

function arrowHead(from: PixelPoint, to: PixelPoint, size: number): string {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const spread = Math.PI / 7;
  const left = { x: to.x - size * Math.cos(angle - spread), y: to.y - size * Math.sin(angle - spread) };
  const right = { x: to.x - size * Math.cos(angle + spread), y: to.y - size * Math.sin(angle + spread) };
  return `M${left.x.toFixed(1)} ${left.y.toFixed(1)} L${to.x.toFixed(1)} ${to.y.toFixed(1)} L${right.x.toFixed(1)} ${right.y.toFixed(1)}`;
}

const TWO_POINT: readonly AnnotationElementKind[] = ["line", "arrow", "circle", "rect"];

/**
 * Draws the page's annotations over the sheet and takes pointer input for the active tool. With the
 * Read tool the layer ignores the pointer, so the page pans as before.
 */
export function AnnotationLayer({ ref, onTextClosed, controller, scope, sheet, tool, style, highlightColor }: LayerProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [draft, setDraft] = useState<AnnotationElement | null>(null);
  const [textAt, setTextAt] = useState<NormalizedPoint | null>(null);
  const [textValue, setTextValue] = useState("");
  const drawing = useRef<{ pointerId: number; points: NormalizedPoint[] } | null>(null);
  const erasing = useRef(false);
  /** True while the text box is open. Commit and cancel close it once, whichever event arrives first. */
  const textOpen = useRef(false);
  /** Points of a shape or stroke started with the keyboard. Null when none is in progress. */
  const keyPoints = useRef<NormalizedPoint[] | null>(null);

  const records = useMemo(() => visibleAnnotationElements(controller.state, scope), [controller.state, scope]);
  const active = tool !== "read";

  const position = (event: ReactPointerEvent): { at: NormalizedPoint; pixel: PixelPoint } => {
    const rect = svgRef.current?.getBoundingClientRect();
    const x = event.clientX - (rect?.left ?? 0);
    const y = event.clientY - (rect?.top ?? 0);
    return { at: fromPixels(x, y, sheet), pixel: { x, y } };
  };

  const eraseAt = (pixel: PixelPoint) => {
    // The newest element under the pointer goes first.
    const hit = [...records].reverse().find((record) => hitsElement(record.element, pixel, sheet));
    if (hit) controller.remove(scope, hit);
  };

  const styled = (kind: AnnotationElementKind, points: NormalizedPoint[]): AnnotationElement => {
    if (kind === "highlight") return { kind, points, color: highlightColor, width: DEFAULT_WIDTH.highlight };
    return { kind, points, color: style.color, width: style.width };
  };

  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!active || event.button !== 0) return;
    // The viewer pans on pointer down. A tool must not start a pan.
    event.stopPropagation();
    event.preventDefault();
    const { at, pixel } = position(event);
    if (tool === "eraser") {
      erasing.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      eraseAt(pixel);
      return;
    }
    if (tool === "pin") {
      controller.add(scope, { kind: "pin", points: [at], color: style.color });
      return;
    }
    if (tool === "label") {
      textOpen.current = true;
      setTextAt(at);
      setTextValue("");
      return;
    }
    drawing.current = { pointerId: event.pointerId, points: [at] };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraft(styled(tool, [at]));
  };

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!active) return;
    const { at, pixel } = position(event);
    if (erasing.current) {
      eraseAt(pixel);
      return;
    }
    const current = drawing.current;
    if (!current || current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const kind = tool as AnnotationElementKind;
    if (TWO_POINT.includes(kind)) current.points = [current.points[0] as NormalizedPoint, at];
    else current.points.push(at);
    setDraft(styled(kind, TWO_POINT.includes(kind) ? current.points : thinPoints(current.points)));
  };

  const finish = (event: ReactPointerEvent<SVGSVGElement>) => {
    erasing.current = false;
    const current = drawing.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drawing.current = null;
    const kind = tool as AnnotationElementKind;
    const points = TWO_POINT.includes(kind) ? current.points : thinPoints(current.points);
    setDraft(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (TWO_POINT.includes(kind)) {
      const [a, b] = points;
      // A click without a drag draws nothing.
      if (!a || !b || Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.004) return;
    }
    controller.add(scope, styled(kind, points));
  };

  const cancel = (event: ReactPointerEvent<SVGSVGElement>) => {
    erasing.current = false;
    drawing.current = null;
    setDraft(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const commitText = () => {
    if (!textOpen.current) return;
    textOpen.current = false;
    const text = textValue.trim();
    if (textAt && text !== "") controller.add(scope, { kind: "label", points: [textAt], text, color: style.color });
    setTextAt(null);
    setTextValue("");
    onTextClosed?.();
  };

  const textPixel = textAt ? toPixels(textAt, sheet) : null;

  // Another tool or page starts clean.
  const scopeKey = annotationScopeKey(scope);
  useEffect(() => {
    keyPoints.current = null;
    setDraft(null);
  }, [tool, scopeKey]);

  const keyDraft = (points: NormalizedPoint[], kind: AnnotationElementKind) => setDraft(styled(kind, TWO_POINT.includes(kind) ? points.slice(0, 2) : thinPoints(points)));

  useImperativeHandle(ref, () => ({
    press(pixel) {
      if (tool === "read") return "none";
      const at = fromPixels(pixel.x, pixel.y, sheet);
      if (tool === "eraser") {
        eraseAt(pixel);
        return "none";
      }
      if (tool === "pin") return controller.add(scope, { kind: "pin", points: [at], color: style.color }) ? "placed" : "none";
      if (tool === "label") {
        textOpen.current = true;
        setTextAt(at);
        setTextValue("");
        return "text";
      }
      const kind = tool;
      const started = keyPoints.current;
      if (!started) {
        keyPoints.current = [at];
        keyDraft([at], kind);
        return "started";
      }
      if (TWO_POINT.includes(kind)) {
        const first = started[0] as NormalizedPoint;
        keyPoints.current = null;
        setDraft(null);
        // Two presses at one spot draw nothing, like a click without a drag.
        if (Math.hypot(first[0] - at[0], first[1] - at[1]) < 0.004) return "none";
        return controller.add(scope, styled(kind, [first, at])) ? "placed" : "none";
      }
      started.push(at);
      keyDraft(started, kind);
      return "started";
    },
    move(pixel) {
      const started = keyPoints.current;
      if (!started || tool === "read" || tool === "eraser" || tool === "pin" || tool === "label") return;
      const at = fromPixels(pixel.x, pixel.y, sheet);
      keyDraft(TWO_POINT.includes(tool) ? [started[0] as NormalizedPoint, at] : [...started, at], tool);
    },
    finish() {
      const started = keyPoints.current;
      if (!started || tool === "read" || tool === "eraser" || TWO_POINT.includes(tool)) return false;
      keyPoints.current = null;
      setDraft(null);
      controller.add(scope, styled(tool, thinPoints(started)));
      return true;
    },
    cancel() {
      if (!keyPoints.current) return false;
      keyPoints.current = null;
      setDraft(null);
      return true;
    },
  }));

  return (
    <>
      <svg
        ref={svgRef}
        className={active ? `annotation-layer is-active tool-${tool}` : "annotation-layer"}
        width={sheet.width}
        height={sheet.height}
        viewBox={`0 0 ${sheet.width} ${sheet.height}`}
        role="group"
        aria-label={t("markup.layer", records.length)}
        aria-hidden={records.length === 0 && !active ? true : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finish}
        onPointerCancel={cancel}
      >
        {records.map((record: AnnotationElementRecord) => (
          <Shape key={record.id} element={record.element} sheet={sheet} />
        ))}
        {draft ? <Shape element={draft} sheet={sheet} draft /> : null}
      </svg>
      {textPixel ? (
        <input
          className="annotation-text"
          style={{ left: textPixel.x, top: textPixel.y - 16 }}
          aria-label={t("markup.textInput")}
          value={textValue}
          maxLength={500}
          autoFocus
          onChange={(event) => setTextValue(event.target.value)}
          onBlur={commitText}
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") commitText();
            if (event.key === "Escape") {
              textOpen.current = false;
              setTextAt(null);
              setTextValue("");
              onTextClosed?.();
            }
          }}
        />
      ) : null}
    </>
  );
}
