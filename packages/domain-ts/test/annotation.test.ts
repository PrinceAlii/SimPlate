import { describe, expect, it } from "vitest";
import {
  ANNOTATION_ELEMENT_KINDS,
  ANNOTATION_TOOLS,
  MAX_ANNOTATION_HISTORY,
  annotationElements,
  annotationScopeKey,
  applyAnnotationStep,
  canRedoAnnotation,
  canUndoAnnotation,
  createAnnotationState,
  listAnnotationScopes,
  makeAnnotationOp,
  reduceAnnotationOps,
  reduceAnnotationSteps,
  validateAnnotationElement,
  validateAnnotationOp,
  visibleAnnotationElements,
  type AnnotationElement,
  type AnnotationOp,
  type AnnotationOutcome,
  type AnnotationScope,
  type AnnotationState,
  type AnnotationStep,
} from "../src/index";
import { validate } from "../../contracts-ts/src/index";
import { readVectors } from "./vectors";

// The golden sequences in contracts/testdata/annotation are the shared definition of the reducer
// (VC-ANN-1). Swift consumes the same file.

type RawStep = Record<string, unknown> & { type: string };
interface Projection {
  annotationsVisible: boolean;
  sets: { id: string; name: string | null; visible: boolean }[];
  elements: Record<string, unknown>[];
  visible: Record<string, string[]>;
  history: Record<string, { undo: number; redo: number }>;
  scopeSummaries: { scope: string; count: number }[];
}
interface Vector {
  id: string;
  localDeviceId: string;
  steps: RawStep[];
  expected: { outcomes: AnnotationOutcome[]; emitted: ({ op: string; targetId?: string } | null)[]; state: Projection };
}
interface Fixture { scopes: Record<string, AnnotationScope>; base: Record<string, unknown>; vectors: Vector[] }

const fixture = readVectors<Fixture>("annotation/annotation-vectors.synthetic.json");
const scopeNames = Object.keys(fixture.scopes);
const scopeOf = (name: unknown): AnnotationScope => {
  const scope = typeof name === "string" ? fixture.scopes[name] : undefined;
  if (scope === undefined) throw new Error(`unknown scope ${String(name)}`);
  return scope;
};
const nameOfScope = (scope: AnnotationScope): string => {
  const key = annotationScopeKey(scope);
  const name = scopeNames.find((candidate) => annotationScopeKey(scopeOf(candidate)) === key);
  if (name === undefined) throw new Error(`scope not in fixture ${key}`);
  return name;
};

function toStep(raw: RawStep): AnnotationStep {
  if (raw.type === "op") return { type: "op", op: { ...fixture.base, ...(raw["op"] as object) } as unknown as AnnotationOp };
  if (raw.type === "undo" || raw.type === "redo") {
    return { type: raw.type, scope: scopeOf(raw["scope"]), opId: raw["opId"] as string, clientOpId: raw["clientOpId"] as string, at: raw["at"] as string };
  }
  return raw as unknown as AnnotationStep;
}

function project(state: AnnotationState): Projection {
  const elements = [...state.elements.values()].map((record) => {
    const out: Record<string, unknown> = {
      id: record.id, setId: record.setId, scope: nameOfScope(record.scope), kind: record.element.kind,
      points: (record.element.points ?? []).map((p) => [p[0], p[1]]),
    };
    for (const key of ["text", "color", "width"] as const) if (record.element[key] !== undefined) out[key] = record.element[key];
    out["rotation"] = record.rotation;
    if (record.crop !== undefined) out["crop"] = [...record.crop];
    out["removed"] = record.removed;
    out["updates"] = record.updates;
    return out;
  });
  const visible: Record<string, string[]> = {};
  const history: Record<string, { undo: number; redo: number }> = {};
  for (const name of scopeNames) {
    visible[name] = visibleAnnotationElements(state, scopeOf(name)).map((record) => record.id);
    const entry = state.history.get(annotationScopeKey(scopeOf(name)));
    history[name] = { undo: entry?.undo.length ?? 0, redo: entry?.redo.length ?? 0 };
  }
  return {
    annotationsVisible: state.annotationsVisible,
    sets: [...state.sets.values()].map((set) => ({ id: set.id, name: set.name, visible: set.visible })),
    elements, visible, history,
    scopeSummaries: listAnnotationScopes(state).map((summary) => ({ scope: nameOfScope(summary.scope), count: summary.count })),
  };
}

describe("annotation reducer (golden sequences, VC-ANN-1)", () => {
  it("has the shared scopes and at least one vector per rule", () => {
    expect(scopeNames).toEqual(["A1", "A2", "B1"]);
    expect(fixture.vectors.length).toBeGreaterThanOrEqual(16);
  });

  for (const vector of fixture.vectors) {
    it(vector.id, () => {
      const steps = vector.steps.map(toStep);
      const { state, results } = reduceAnnotationSteps(createAnnotationState(vector.localDeviceId), steps);
      expect(results.map((r) => r.outcome)).toEqual(vector.expected.outcomes);
      expect(results.map((r) => (r.emitted === undefined ? null : { op: r.emitted.op, ...(r.emitted.targetId === undefined ? {} : { targetId: r.emitted.targetId }) })))
        .toEqual(vector.expected.emitted);
      expect(project(state)).toEqual(vector.expected.state);

      // Emitted operations carry the step's ids and are valid wire documents.
      results.forEach((result, index) => {
        const step = steps[index];
        if (result.emitted === undefined || step === undefined || (step.type !== "undo" && step.type !== "redo")) return;
        expect(result.emitted.opId).toBe(step.opId);
        expect(result.emitted.clientOpId).toBe(step.clientOpId);
        expect(result.emitted.deviceId).toBe(vector.localDeviceId);
        expect(validate("annotation", result.emitted)).toEqual({ ok: true });
      });
    });

    it(`${vector.id}: applying one step at a time gives the same state`, () => {
      const steps = vector.steps.map(toStep);
      let state = createAnnotationState(vector.localDeviceId);
      for (const step of steps) state = applyAnnotationStep(state, step).state;
      expect(project(state)).toEqual(vector.expected.state);
    });

    it(`${vector.id}: replaying the operations changes nothing`, () => {
      const steps = vector.steps.map(toStep);
      const first = reduceAnnotationSteps(createAnnotationState(vector.localDeviceId), steps).state;
      const ops = steps.flatMap((step) => (step.type === "op" ? [step.op] : []));
      const second = reduceAnnotationOps(first, ops);
      expect(project(second)).toEqual(project(first));
    });

    it(`${vector.id}: wire operations match the annotation schema unless the vector tests invalid input`, () => {
      if (vector.id === "invalid-elements-are-rejected") return;
      for (const step of vector.steps.map(toStep)) {
        if (step.type !== "op") continue;
        expect(validate("annotation", step.op), JSON.stringify(step.op)).toEqual({ ok: true });
      }
    });
  }
});

describe("annotation reducer (unit)", () => {
  const scope: AnnotationScope = { flightId: "flt_000001", assetSha256: "a".repeat(64), edition: "2026-A", page: 1 };
  const pen = (x: number): AnnotationElement => ({ kind: "pen", points: [[x, 0.5]] });
  const addOp = (n: number, device = "dev_000001", element = pen(0.1)): AnnotationOp =>
    makeAnnotationOp({ scope, deviceId: device, setId: "set_000001", opId: `op_${String(n).padStart(6, "0")}`, clientOpId: `cop_${String(n).padStart(6, "0")}`, at: "2026-12-30T00:00:00Z", op: "add", element });

  it("does not change the input state", () => {
    const empty = createAnnotationState("dev_000001");
    const { state } = applyAnnotationStep(empty, { type: "op", op: addOp(1) });
    expect(empty.elements.size).toBe(0);
    expect(empty.appliedClientOps.size).toBe(0);
    expect(state.elements.size).toBe(1);
    const undone = applyAnnotationStep(state, { type: "undo", scope, opId: "op_000002", clientOpId: "cop_000002", at: "2026-12-30T00:01:00Z" });
    expect(state.history.get(annotationScopeKey(scope))?.undo).toHaveLength(1);
    expect(undone.state.history.get(annotationScopeKey(scope))?.undo).toHaveLength(0);
    expect(annotationElements(state, scope)).toHaveLength(1);
    expect(annotationElements(undone.state, scope)).toHaveLength(0);
    expect(annotationElements(undone.state, scope, { includeRemoved: true })).toHaveLength(1);
  });

  it("caps undo history per scope and drops the oldest entries", () => {
    const total = MAX_ANNOTATION_HISTORY + 20;
    const ops = Array.from({ length: total }, (_unused, index) => addOp(index + 1, "dev_000001", pen(index / total)));
    const state = reduceAnnotationOps(createAnnotationState("dev_000001"), ops);
    expect(state.history.get(annotationScopeKey(scope))?.undo).toHaveLength(MAX_ANNOTATION_HISTORY);
    expect(canUndoAnnotation(state, scope)).toBe(true);
    expect(canRedoAnnotation(state, scope)).toBe(false);
    let current = state;
    for (let index = 0; index < MAX_ANNOTATION_HISTORY; index += 1) {
      const result = applyAnnotationStep(current, { type: "undo", scope, opId: `op_9${String(index).padStart(5, "0")}`, clientOpId: `cop_9${String(index).padStart(5, "0")}`, at: "2026-12-30T00:01:00Z" });
      expect(result.outcome).toBe("applied");
      current = result.state;
    }
    expect(applyAnnotationStep(current, { type: "undo", scope, opId: "op_999999", clientOpId: "cop_999999", at: "2026-12-30T00:01:00Z" }).outcome).toBe("nothing_to_undo");
    expect(visibleAnnotationElements(current, scope)).toHaveLength(20);
  });

  it("reports nothing to redo and refuses a reused undo id", () => {
    let state = reduceAnnotationOps(createAnnotationState("dev_000001"), [addOp(1), addOp(2)]);
    expect(applyAnnotationStep(state, { type: "redo", scope, opId: "op_000003", clientOpId: "cop_000003", at: "2026-12-30T00:01:00Z" }).outcome).toBe("nothing_to_redo");
    const reused = applyAnnotationStep(state, { type: "undo", scope, opId: "op_000001", clientOpId: "cop_000009", at: "2026-12-30T00:01:00Z" });
    expect(reused.outcome).toBe("op_id_conflict");
    expect(reused.emitted).toBeUndefined();
    expect(canUndoAnnotation(reused.state, scope), "a failed undo keeps the entry").toBe(true);
    state = applyAnnotationStep(state, { type: "undo", scope, opId: "op_000003", clientOpId: "cop_000003", at: "2026-12-30T00:01:00Z" }).state;
    expect(canRedoAnnotation(state, scope)).toBe(true);
  });

  it("keeps ids that look like object keys safe", () => {
    const op = { ...addOp(1), opId: "__proto__", clientOpId: "constructor" };
    const state = reduceAnnotationOps(createAnnotationState("dev_000001"), [op]);
    expect(state.elements.get("__proto__")?.id).toBe("__proto__");
    expect(Object.keys({})).toEqual([]);
  });

  it("copies elements so later changes to the input op do not leak in", () => {
    const element: AnnotationElement = { kind: "pen", points: [[0.1, 0.1]] };
    const op = addOp(1, "dev_000001", element);
    const state = reduceAnnotationOps(createAnnotationState("dev_000001"), [op]);
    (op.element?.points as number[][] | undefined)?.push([0.9, 0.9]);
    expect(state.elements.get("op_000001")?.element.points).toEqual([[0.1, 0.1]]);
  });

  it("rejects malformed operations without throwing", () => {
    const good = addOp(1);
    const cases: unknown[] = [
      null, "op", [], {}, { ...good, opId: "" }, { ...good, page: 0 }, { ...good, page: 1.5 }, { ...good, rotation: 45 },
      { ...good, op: "erase" }, { ...good, op: "remove" }, { ...good, op: "update", targetId: "op_000009", element: undefined },
      { ...good, crop: [0, 0, 1] }, { ...good, frame: 3 }, { ...good, element: undefined },
    ];
    for (const candidate of cases) {
      expect(validateAnnotationOp(candidate), JSON.stringify(candidate)).not.toBeNull();
      const { outcome } = applyAnnotationStep(createAnnotationState("dev_000001"), { type: "op", op: candidate as AnnotationOp });
      expect(outcome).toBe("invalid");
    }
    expect(validateAnnotationOp(good)).toBeNull();
  });

  it("validates elements by kind", () => {
    const point = [0.5, 0.5];
    const ok: Record<string, unknown>[] = [
      { kind: "pen", points: [point] }, { kind: "highlight", points: [point, point, point] }, { kind: "line", points: [point, point] },
      { kind: "arrow", points: [point, point], color: "#AbCdEf", width: 0.5 }, { kind: "circle", points: [point, point] },
      { kind: "rect", points: [point, point] }, { kind: "label", points: [point], text: "A" }, { kind: "pin", points: [point], text: "Hold" },
    ];
    for (const element of ok) expect(validateAnnotationElement(element), JSON.stringify(element)).toBeNull();
    const bad: Record<string, unknown>[] = [
      { kind: "spline", points: [point] }, { kind: "pen" }, { kind: "pen", points: [] }, { kind: "pen", points: [[0.5]] },
      { kind: "pen", points: [[0.5, -0.1]] }, { kind: "pen", points: [[Number.NaN, 0.1]] }, { kind: "line", points: [point] },
      { kind: "rect", points: [point, point, point] }, { kind: "label", points: [point] }, { kind: "label", points: [point], text: "  " },
      { kind: "pen", points: [point], color: "#fff" }, { kind: "pen", points: [point], width: -1 }, { kind: "pen", points: [point], width: Number.POSITIVE_INFINITY },
      { kind: "pin", points: [point, point] }, { kind: "pen", points: [point], text: 5 },
    ];
    for (const element of bad) expect(validateAnnotationElement(element), JSON.stringify(element)).not.toBeNull();
    expect(validateAnnotationElement(null)).not.toBeNull();
    expect(validateAnnotationElement({ kind: "label", points: [point], text: "😀".repeat(500) })).toBeNull();
    expect(validateAnnotationElement({ kind: "label", points: [point], text: "😀".repeat(501) })).not.toBeNull();
  });

  it("offers one tool per element kind plus the eraser", () => {
    expect([...ANNOTATION_TOOLS]).toEqual([...ANNOTATION_ELEMENT_KINDS, "eraser"]);
  });
});
