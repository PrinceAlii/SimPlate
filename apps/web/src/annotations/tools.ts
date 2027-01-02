import type { AnnotationElementKind, AnnotationTool } from "@simplate/domain";
import type { IconName } from "../ui/Icon";
import type { StringKey } from "../i18n/strings";

/** The pointer tool in use. `read` draws nothing and lets the pointer pan the page. */
export type ActiveTool = "read" | AnnotationTool;

export const TOOLS: { tool: ActiveTool; icon: IconName; label: StringKey }[] = [
  { tool: "read", icon: "hand", label: "markup.tool.read" },
  { tool: "pen", icon: "pen", label: "markup.tool.pen" },
  { tool: "highlight", icon: "highlighter", label: "markup.tool.highlight" },
  { tool: "line", icon: "line", label: "markup.tool.line" },
  { tool: "arrow", icon: "arrow", label: "markup.tool.arrow" },
  { tool: "circle", icon: "circle", label: "markup.tool.circle" },
  { tool: "rect", icon: "rect", label: "markup.tool.rect" },
  { tool: "label", icon: "text", label: "markup.tool.label" },
  { tool: "pin", icon: "mapPin", label: "markup.tool.pin" },
  { tool: "eraser", icon: "eraser", label: "markup.tool.eraser" },
];

/** Colours with a name, so no choice depends on hue alone. All have 3:1 contrast or better on a white chart. */
export const COLORS: { value: string; label: StringKey }[] = [
  { value: "#d62828", label: "markup.color.red" },
  { value: "#1d4ed8", label: "markup.color.blue" },
  { value: "#15803d", label: "markup.color.green" },
  { value: "#111111", label: "markup.color.black" },
  { value: "#ffd60a", label: "markup.color.yellow" },
];

export const WIDTHS: { value: number; label: StringKey }[] = [
  { value: 1.5, label: "markup.width.thin" },
  { value: 3, label: "markup.width.medium" },
  { value: 6, label: "markup.width.thick" },
];

export const SHAPE_KINDS: readonly AnnotationElementKind[] = ["line", "arrow", "circle", "rect"];
export const DEFAULT_PEN_COLOR = "#d62828";
export const DEFAULT_HIGHLIGHT_COLOR = "#ffd60a";
