/**
 * Annotation operation log and reducer (R10.1, R10.2, task 4.11).
 *
 * The wire contract is `contracts/schemas/annotation.schema.json`: `add`, `remove` (a tombstone)
 * and `update` operations in normalized page coordinates of the upright page as displayed, after the
 * page's own `/Rotate` (see `calibrationPageFrame.ts`). The reducer folds a log of those
 * operations into document state and keeps the per-device local state the contract does not carry:
 * undo and redo stacks, named sets and visibility. Given the same steps, every client must end in
 * the same state. `contracts/testdata/annotation` holds the shared golden sequences.
 *
 * Rules:
 * - An element id is the `opId` of the `add` that created it.
 * - A retried op reuses `clientOpId`. Ops are deduplicated on `(deviceId, clientOpId)`.
 * - `remove` is a terminal tombstone. A later `update` cannot revive the element. A `remove`
 *   that arrives before its `add` is remembered, so the element is created already removed. The
 *   remembered remove applies only when the `add` arrives in the same scope. Otherwise it is
 *   dropped and the element is created live.
 * - `update` replaces the whole element. Set, page, edition, rotation and crop stay as created.
 * - Undo and redo act on the local device's own operations in one scope (flight, asset hash,
 *   edition, page, frame). They emit ordinary operations, so other devices converge through the
 *   normal log. Undoing an erase adds a new element with a new id, because tombstones are final.
 * - Set names and visibility are local view state. The contract has no operation for them.
 *
 * Pure: no DOM, Node or clock. Ids and timestamps for generated operations are supplied by the caller.
 */

export const ANNOTATION_SCHEMA_VERSION = "1.0";

export const ANNOTATION_ELEMENT_KINDS = ["pen", "highlight", "line", "arrow", "circle", "rect", "label", "pin"] as const;
export type AnnotationElementKind = (typeof ANNOTATION_ELEMENT_KINDS)[number];

/** Drawing tools. Each creates the element of the same name. The eraser tombstones an element. */
export const ANNOTATION_TOOLS = [...ANNOTATION_ELEMENT_KINDS, "eraser"] as const;
export type AnnotationTool = (typeof ANNOTATION_TOOLS)[number];

export const ANNOTATION_ROTATIONS = [0, 90, 180, 270] as const;
export type AnnotationRotation = (typeof ANNOTATION_ROTATIONS)[number];

/** Most undo (and redo) entries kept per scope. The oldest entries drop first. */
export const MAX_ANNOTATION_HISTORY = 100;

const MAX_TEXT_CODE_POINTS = 500;

export type NormalizedPoint = readonly [number, number];

export interface AnnotationElement {
  kind: AnnotationElementKind;
  points?: readonly NormalizedPoint[];
  text?: string;
  color?: string;
  width?: number;
}

/** What an operation is drawn on. Annotations are pinned to this exact document revision. */
export interface AnnotationScope {
  flightId: string;
  assetSha256: string;
  edition: string;
  page: number;
  frame?: string | null;
}

export interface AnnotationOp {
  schemaVersion: string;
  opId: string;
  clientOpId: string;
  deviceId: string;
  flightId: string;
  setId: string;
  assetSha256: string;
  edition: string;
  page: number;
  frame?: string;
  crop?: readonly [number, number, number, number];
  rotation: AnnotationRotation;
  at: string;
  op: "add" | "remove" | "update";
  targetId?: string;
  element?: AnnotationElement;
}

export function annotationScopeOf(op: AnnotationScope): AnnotationScope {
  return { flightId: op.flightId, assetSha256: op.assetSha256, edition: op.edition, page: op.page, frame: op.frame ?? null };
}

export function annotationScopeKey(scope: AnnotationScope): string {
  return JSON.stringify([scope.flightId, scope.assetSha256, scope.edition, scope.page, scope.frame ?? null]);
}

// ---------------------------------------------------------------------------------------------
// Validation

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isUnit = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
const COLOR = /^#[0-9a-fA-F]{6}$/;

/** Points needed per kind: a range `[min, max]`. The contract leaves this open. Clients and tests share these. */
export const ANNOTATION_POINT_COUNTS: Readonly<Record<AnnotationElementKind, readonly [number, number]>> = {
  pen: [1, Number.POSITIVE_INFINITY],
  highlight: [1, Number.POSITIVE_INFINITY],
  line: [2, 2],
  arrow: [2, 2],
  circle: [2, 2],
  rect: [2, 2],
  label: [1, 1],
  pin: [1, 1],
};

/** `null` when valid, otherwise a short machine-readable reason. */
export function validateAnnotationElement(element: unknown): string | null {
  if (!isRecord(element)) return "element_not_object";
  const kind = element["kind"];
  if (typeof kind !== "string" || !(ANNOTATION_ELEMENT_KINDS as readonly string[]).includes(kind)) return "element_kind";
  const counts = ANNOTATION_POINT_COUNTS[kind as AnnotationElementKind];
  const points = element["points"];
  if (!Array.isArray(points)) return "element_points";
  if (points.length < counts[0] || points.length > counts[1]) return "element_point_count";
  for (const point of points as unknown[]) {
    if (!Array.isArray(point) || point.length !== 2 || !isUnit(point[0]) || !isUnit(point[1])) return "element_point_range";
  }
  const text = element["text"];
  if (text !== undefined) {
    if (typeof text !== "string" || Array.from(text).length > MAX_TEXT_CODE_POINTS) return "element_text";
  }
  if (kind === "label" && (typeof text !== "string" || text.trim().length === 0)) return "element_text";
  const color = element["color"];
  if (color !== undefined && (typeof color !== "string" || !COLOR.test(color))) return "element_color";
  const width = element["width"];
  if (width !== undefined && (typeof width !== "number" || !Number.isFinite(width) || width <= 0)) return "element_width";
  return null;
}

/** Checks what the reducer needs. Full schema validation belongs to the boundary that parses the wire. */
export function validateAnnotationOp(op: unknown): string | null {
  if (!isRecord(op)) return "op_not_object";
  for (const field of ["opId", "clientOpId", "deviceId", "flightId", "setId", "assetSha256", "edition", "at"] as const) {
    if (!isNonEmptyString(op[field])) return `missing_${field}`;
  }
  const page = op["page"];
  if (typeof page !== "number" || !Number.isInteger(page) || page < 1) return "page";
  if (!(ANNOTATION_ROTATIONS as readonly unknown[]).includes(op["rotation"])) return "rotation";
  const frame = op["frame"];
  if (frame !== undefined && typeof frame !== "string") return "frame";
  const crop = op["crop"];
  if (crop !== undefined && (!Array.isArray(crop) || crop.length !== 4 || !crop.every((v) => typeof v === "number" && Number.isFinite(v)))) {
    return "crop";
  }
  const kind = op["op"];
  if (kind !== "add" && kind !== "remove" && kind !== "update") return "op_kind";
  if (kind !== "add" && !isNonEmptyString(op["targetId"])) return "missing_targetId";
  if (kind !== "remove") {
    const reason = validateAnnotationElement(op["element"]);
    if (reason !== null) return reason;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// State

export interface AnnotationElementRecord {
  /** The `opId` of the `add` that created the element. */
  id: string;
  setId: string;
  scope: AnnotationScope;
  rotation: AnnotationRotation;
  crop?: readonly [number, number, number, number];
  element: AnnotationElement;
  createdBy: string;
  createdAt: string;
  /** Number of applied `update` operations. */
  updates: number;
  removed: boolean;
  removedBy?: string;
  removedAt?: string;
}

export interface AnnotationSetRecord {
  id: string;
  /** Local label. Not part of the wire contract. */
  name: string | null;
  visible: boolean;
}

export interface AnnotationHistoryEntry {
  kind: "added" | "removed" | "updated";
  elementId: string;
  setId: string;
  rotation: AnnotationRotation;
  crop?: readonly [number, number, number, number];
  /** Element before the action. Present for `removed` and `updated`. */
  before?: AnnotationElement;
  /** Element after the action. Present for `added` and `updated`. */
  after?: AnnotationElement;
}

export interface AnnotationScopeHistory {
  scope: AnnotationScope;
  undo: readonly AnnotationHistoryEntry[];
  redo: readonly AnnotationHistoryEntry[];
}

export interface AnnotationState {
  /** Only this device's own operations feed the undo and redo stacks. */
  readonly localDeviceId: string;
  /** Insertion order is draw order. Removed elements stay as tombstones. */
  readonly elements: ReadonlyMap<string, AnnotationElementRecord>;
  /** Creation order. */
  readonly sets: ReadonlyMap<string, AnnotationSetRecord>;
  /** Removals received before their add: element id to the scope key that removed it. */
  readonly earlyTombstones: ReadonlyMap<string, { scopeKey: string; by: string; at: string }>;
  readonly appliedClientOps: ReadonlySet<string>;
  readonly usedOpIds: ReadonlySet<string>;
  /** Master visibility toggle for all annotations on this device. */
  readonly annotationsVisible: boolean;
  readonly history: ReadonlyMap<string, AnnotationScopeHistory>;
}

interface MutableState {
  localDeviceId: string;
  elements: Map<string, AnnotationElementRecord>;
  sets: Map<string, AnnotationSetRecord>;
  earlyTombstones: Map<string, { scopeKey: string; by: string; at: string }>;
  appliedClientOps: Set<string>;
  usedOpIds: Set<string>;
  annotationsVisible: boolean;
  history: Map<string, AnnotationScopeHistory>;
}

export function createAnnotationState(localDeviceId: string): AnnotationState {
  return {
    localDeviceId,
    elements: new Map(),
    sets: new Map(),
    earlyTombstones: new Map(),
    appliedClientOps: new Set(),
    usedOpIds: new Set(),
    annotationsVisible: true,
    history: new Map(),
  };
}

function cloneState(state: AnnotationState): MutableState {
  return {
    localDeviceId: state.localDeviceId,
    elements: new Map(state.elements),
    sets: new Map(state.sets),
    earlyTombstones: new Map(state.earlyTombstones),
    appliedClientOps: new Set(state.appliedClientOps),
    usedOpIds: new Set(state.usedOpIds),
    annotationsVisible: state.annotationsVisible,
    history: new Map(state.history),
  };
}

// ---------------------------------------------------------------------------------------------
// Steps and outcomes

/** An entry of the local annotation log: a wire operation or a local command. */
export type AnnotationStep =
  | { type: "op"; op: AnnotationOp }
  /** Undo this device's latest action in `scope`. The ids and time name the operation it emits. */
  | { type: "undo"; scope: AnnotationScope; opId: string; clientOpId: string; at: string }
  | { type: "redo"; scope: AnnotationScope; opId: string; clientOpId: string; at: string }
  /** Show or hide one set. The set must exist. */
  | { type: "setVisibility"; setId: string; visible: boolean }
  /** Show or hide all annotations. */
  | { type: "annotationsVisibility"; visible: boolean }
  /** Name a set, creating it when absent. `null` clears the name. */
  | { type: "setName"; setId: string; name: string | null };

export type AnnotationOutcome =
  | "applied"
  /** A remove arrived before its add and is remembered. */
  | "tombstoned_early"
  /** The same `(deviceId, clientOpId)` was applied before. Nothing changed. */
  | "duplicate"
  /** A different op already used this `opId`. */
  | "op_id_conflict"
  | "invalid"
  | "unknown_target"
  | "scope_mismatch"
  /** An update arrived for a tombstoned element and was ignored. */
  | "target_removed"
  /** A remove arrived for an element already tombstoned. */
  | "already_removed"
  | "nothing_to_undo"
  | "nothing_to_redo"
  | "unknown_set";

export interface AnnotationStepResult {
  state: AnnotationState;
  outcome: AnnotationOutcome;
  /** The operation an undo or redo produced. Send it to other devices like any other op. */
  emitted?: AnnotationOp;
}

const clientOpKey = (op: AnnotationOp): string => JSON.stringify([op.deviceId, op.clientOpId]);

const copyElement = (element: AnnotationElement): AnnotationElement => {
  const copy: AnnotationElement = { kind: element.kind };
  if (element.points !== undefined) copy.points = element.points.map((p): NormalizedPoint => [p[0], p[1]]);
  if (element.text !== undefined) copy.text = element.text;
  if (element.color !== undefined) copy.color = element.color;
  if (element.width !== undefined) copy.width = element.width;
  return copy;
};

function ensureSet(draft: MutableState, setId: string): void {
  if (!draft.sets.has(setId)) draft.sets.set(setId, { id: setId, name: null, visible: true });
}

function scopeHistory(draft: MutableState, scope: AnnotationScope): AnnotationScopeHistory {
  const key = annotationScopeKey(scope);
  return draft.history.get(key) ?? { scope: annotationScopeOf(scope), undo: [], redo: [] };
}

function putHistory(draft: MutableState, scope: AnnotationScope, undo: readonly AnnotationHistoryEntry[], redo: readonly AnnotationHistoryEntry[]): void {
  const cap = (entries: readonly AnnotationHistoryEntry[]): readonly AnnotationHistoryEntry[] =>
    entries.length > MAX_ANNOTATION_HISTORY ? entries.slice(entries.length - MAX_ANNOTATION_HISTORY) : entries;
  draft.history.set(annotationScopeKey(scope), { scope: annotationScopeOf(scope), undo: cap(undo), redo: cap(redo) });
}

/** A new local action: push it on the undo stack and discard the redo stack. */
function recordLocalAction(draft: MutableState, scope: AnnotationScope, entry: AnnotationHistoryEntry): void {
  const current = scopeHistory(draft, scope);
  putHistory(draft, scope, [...current.undo, entry], []);
}

function applyOp(draft: MutableState, op: AnnotationOp, recordHistory: boolean): AnnotationOutcome {
  if (validateAnnotationOp(op) !== null) return "invalid";
  if (draft.appliedClientOps.has(clientOpKey(op))) return "duplicate";
  if (draft.usedOpIds.has(op.opId)) return "op_id_conflict";

  const scope = annotationScopeOf(op);
  const key = annotationScopeKey(scope);
  const local = recordHistory && op.deviceId === draft.localDeviceId;
  const consume = (): void => {
    draft.appliedClientOps.add(clientOpKey(op));
    draft.usedOpIds.add(op.opId);
  };

  if (op.op === "add") {
    const element = copyElement(op.element as AnnotationElement);
    const early = draft.earlyTombstones.get(op.opId);
    const removedEarly = early !== undefined && early.scopeKey === key;
    const record: AnnotationElementRecord = {
      id: op.opId,
      setId: op.setId,
      scope,
      rotation: op.rotation,
      element,
      createdBy: op.deviceId,
      createdAt: op.at,
      updates: 0,
      removed: removedEarly,
    };
    if (op.crop !== undefined) record.crop = [op.crop[0], op.crop[1], op.crop[2], op.crop[3]];
    if (removedEarly) {
      record.removedBy = early.by;
      record.removedAt = early.at;
    }
    if (early !== undefined) draft.earlyTombstones.delete(op.opId);
    ensureSet(draft, op.setId);
    draft.elements.set(op.opId, record);
    consume();
    if (local && !removedEarly) {
      const entry: AnnotationHistoryEntry = { kind: "added", elementId: op.opId, setId: op.setId, rotation: op.rotation, after: copyElement(element) };
      if (record.crop !== undefined) entry.crop = record.crop;
      recordLocalAction(draft, scope, entry);
    }
    return "applied";
  }

  const targetId = op.targetId as string;
  const target = draft.elements.get(targetId);

  if (op.op === "remove") {
    if (target === undefined) {
      draft.earlyTombstones.set(targetId, { scopeKey: key, by: op.deviceId, at: op.at });
      consume();
      return "tombstoned_early";
    }
    if (annotationScopeKey(target.scope) !== key) return "scope_mismatch";
    consume();
    if (target.removed) return "already_removed";
    draft.elements.set(targetId, { ...target, removed: true, removedBy: op.deviceId, removedAt: op.at });
    if (local) {
      const entry: AnnotationHistoryEntry = { kind: "removed", elementId: targetId, setId: target.setId, rotation: target.rotation, before: copyElement(target.element) };
      if (target.crop !== undefined) entry.crop = target.crop;
      recordLocalAction(draft, scope, entry);
    }
    return "applied";
  }

  // update
  if (target === undefined) return "unknown_target";
  if (annotationScopeKey(target.scope) !== key) return "scope_mismatch";
  consume();
  if (target.removed) return "target_removed";
  const after = copyElement(op.element as AnnotationElement);
  draft.elements.set(targetId, { ...target, element: after, updates: target.updates + 1 });
  if (local) {
    const entry: AnnotationHistoryEntry = {
      kind: "updated", elementId: targetId, setId: target.setId, rotation: target.rotation,
      before: copyElement(target.element), after: copyElement(after),
    };
    if (target.crop !== undefined) entry.crop = target.crop;
    recordLocalAction(draft, scope, entry);
  }
  return "applied";
}

/** Builds a wire operation. The caller supplies ids and the time. */
export function makeAnnotationOp(fields: {
  scope: AnnotationScope;
  deviceId: string;
  setId: string;
  opId: string;
  clientOpId: string;
  at: string;
  op: AnnotationOp["op"];
  rotation?: AnnotationRotation;
  crop?: readonly [number, number, number, number];
  targetId?: string;
  element?: AnnotationElement;
}): AnnotationOp {
  const op: AnnotationOp = {
    schemaVersion: ANNOTATION_SCHEMA_VERSION,
    opId: fields.opId,
    clientOpId: fields.clientOpId,
    deviceId: fields.deviceId,
    flightId: fields.scope.flightId,
    setId: fields.setId,
    assetSha256: fields.scope.assetSha256,
    edition: fields.scope.edition,
    page: fields.scope.page,
    rotation: fields.rotation ?? 0,
    at: fields.at,
    op: fields.op,
  };
  if (fields.scope.frame !== undefined && fields.scope.frame !== null) op.frame = fields.scope.frame;
  if (fields.crop !== undefined) op.crop = fields.crop;
  if (fields.targetId !== undefined) op.targetId = fields.targetId;
  if (fields.element !== undefined) op.element = copyElement(fields.element);
  return op;
}

type Direction = "undo" | "redo";

/** The operation that performs an entry in a direction, and the entry to push on the opposite stack. */
function planHistoryOp(
  draft: MutableState,
  entry: AnnotationHistoryEntry,
  direction: Direction,
  step: { scope: AnnotationScope; opId: string; clientOpId: string; at: string },
): { op: AnnotationOp; opposite: AnnotationHistoryEntry } | null {
  const common = { scope: step.scope, deviceId: draft.localDeviceId, setId: entry.setId, opId: step.opId, clientOpId: step.clientOpId, at: step.at, rotation: entry.rotation, ...(entry.crop === undefined ? {} : { crop: entry.crop }) };
  const live = draft.elements.get(entry.elementId);
  const isLive = live !== undefined && !live.removed;
  // Undo of `added` removes the element. Redo of `added` adds it again under a new id.
  // Undo of `removed` adds it again under a new id. Redo of `removed` removes it.
  // Undo and redo of `updated` write `before` and `after`.
  const adds = (direction === "undo") === (entry.kind === "removed");
  if (entry.kind === "updated") {
    if (!isLive) return null;
    const element = direction === "undo" ? entry.before : entry.after;
    if (element === undefined) return null;
    return { op: makeAnnotationOp({ ...common, op: "update", targetId: entry.elementId, element }), opposite: entry };
  }
  if (adds) {
    const element = entry.kind === "removed" ? entry.before : entry.after;
    if (element === undefined) return null;
    return { op: makeAnnotationOp({ ...common, op: "add", element }), opposite: { ...entry, elementId: step.opId } };
  }
  if (!isLive) return null;
  return { op: makeAnnotationOp({ ...common, op: "remove", targetId: entry.elementId }), opposite: entry };
}

function applyHistoryStep(
  draft: MutableState,
  step: { scope: AnnotationScope; opId: string; clientOpId: string; at: string },
  direction: Direction,
): { outcome: AnnotationOutcome; emitted?: AnnotationOp } {
  const current = scopeHistory(draft, step.scope);
  const source = direction === "undo" ? current.undo : current.redo;
  const oppositeStack = direction === "undo" ? current.redo : current.undo;
  // Entries that no longer apply (the element was removed elsewhere) are discarded.
  for (let index = source.length - 1; index >= 0; index -= 1) {
    const entry = source[index];
    if (entry === undefined) continue;
    const plan = planHistoryOp(draft, entry, direction, step);
    if (plan === null) continue;
    const outcome = applyOp(draft, plan.op, false);
    if (outcome !== "applied") return { outcome };
    const remaining = source.slice(0, index);
    const pushed = [...oppositeStack, plan.opposite];
    if (direction === "undo") putHistory(draft, step.scope, remaining, pushed);
    else putHistory(draft, step.scope, pushed, remaining);
    return { outcome: "applied", emitted: plan.op };
  }
  const emptied = source.length > 0;
  if (emptied) {
    if (direction === "undo") putHistory(draft, step.scope, [], current.redo);
    else putHistory(draft, step.scope, current.undo, []);
  }
  return { outcome: direction === "undo" ? "nothing_to_undo" : "nothing_to_redo" };
}

function applyStep(draft: MutableState, step: AnnotationStep): { outcome: AnnotationOutcome; emitted?: AnnotationOp } {
  switch (step.type) {
    case "op":
      return { outcome: applyOp(draft, step.op, true) };
    case "undo":
      return applyHistoryStep(draft, step, "undo");
    case "redo":
      return applyHistoryStep(draft, step, "redo");
    case "setVisibility": {
      const set = draft.sets.get(step.setId);
      if (set === undefined) return { outcome: "unknown_set" };
      draft.sets.set(step.setId, { ...set, visible: step.visible });
      return { outcome: "applied" };
    }
    case "annotationsVisibility":
      draft.annotationsVisible = step.visible;
      return { outcome: "applied" };
    case "setName": {
      ensureSet(draft, step.setId);
      const set = draft.sets.get(step.setId);
      if (set !== undefined) draft.sets.set(step.setId, { ...set, name: step.name });
      return { outcome: "applied" };
    }
  }
}

/** Applies one step and returns the new state. The input state is not changed. */
export function applyAnnotationStep(state: AnnotationState, step: AnnotationStep): AnnotationStepResult {
  const draft = cloneState(state);
  const { outcome, emitted } = applyStep(draft, step);
  return emitted === undefined ? { state: draft, outcome } : { state: draft, outcome, emitted };
}

/** Applies steps in order with one copy of the state. Returns every step's result. */
export function reduceAnnotationSteps(
  state: AnnotationState,
  steps: readonly AnnotationStep[],
): { state: AnnotationState; results: { outcome: AnnotationOutcome; emitted?: AnnotationOp }[] } {
  const draft = cloneState(state);
  const results = steps.map((step) => applyStep(draft, step));
  return { state: draft, results };
}

/** Folds wire operations only, in log order. Local history is recorded for the local device's ops. */
export function reduceAnnotationOps(state: AnnotationState, ops: readonly AnnotationOp[]): AnnotationState {
  return reduceAnnotationSteps(state, ops.map((op): AnnotationStep => ({ type: "op", op }))).state;
}

// ---------------------------------------------------------------------------------------------
// Selectors

/** Elements of one document scope in draw order. Tombstones are excluded unless asked for. */
export function annotationElements(
  state: AnnotationState,
  scope: AnnotationScope,
  options: { includeRemoved?: boolean } = {},
): AnnotationElementRecord[] {
  const key = annotationScopeKey(scope);
  return [...state.elements.values()].filter(
    (record) => annotationScopeKey(record.scope) === key && (options.includeRemoved === true || !record.removed),
  );
}

/** Elements to draw: live, in a visible set, with the master toggle on. */
export function visibleAnnotationElements(state: AnnotationState, scope: AnnotationScope): AnnotationElementRecord[] {
  if (!state.annotationsVisible) return [];
  return annotationElements(state, scope).filter((record) => state.sets.get(record.setId)?.visible !== false);
}

export interface AnnotationScopeSummary {
  scope: AnnotationScope;
  /** Live elements, regardless of visibility. */
  count: number;
}

/** Scopes that hold live annotations, in first-seen order. Use it to show that notes exist for a plate. */
export function listAnnotationScopes(state: AnnotationState): AnnotationScopeSummary[] {
  const summaries = new Map<string, AnnotationScopeSummary>();
  for (const record of state.elements.values()) {
    if (record.removed) continue;
    const key = annotationScopeKey(record.scope);
    const found = summaries.get(key);
    if (found === undefined) summaries.set(key, { scope: record.scope, count: 1 });
    else found.count += 1;
  }
  return [...summaries.values()];
}

export const canUndoAnnotation = (state: AnnotationState, scope: AnnotationScope): boolean =>
  (state.history.get(annotationScopeKey(scope))?.undo.length ?? 0) > 0;

export const canRedoAnnotation = (state: AnnotationState, scope: AnnotationScope): boolean =>
  (state.history.get(annotationScopeKey(scope))?.redo.length ?? 0) > 0;
