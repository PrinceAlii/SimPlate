import { useCallback, useMemo, useRef, useState } from "react";
import {
  annotationElements,
  applyAnnotationStep,
  canRedoAnnotation,
  canUndoAnnotation,
  createAnnotationState,
  listAnnotationScopes,
  makeAnnotationOp,
  reduceAnnotationSteps,
  validateAnnotationElement,
  type AnnotationElement,
  type AnnotationElementRecord,
  type AnnotationScope,
  type AnnotationState,
  type AnnotationStep,
  type AnnotationStepResult,
} from "@simplate/domain";
import type { AnnotationStore } from "../storage/annotationStore";

/** Private PDFs carry no catalog edition. Notes are pinned to the file's SHA-256 and this label. */
export const PRIVATE_EDITION = "private";
export const DEFAULT_SET_ID = "set_default";

const newId = (prefix: string): string => `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;

export interface AnnotationController {
  state: AnnotationState;
  activeSetId: string;
  setActiveSet: (setId: string) => void;
  scopeFor: (assetSha256: string, page: number) => AnnotationScope;
  /** Adds an element to the active set. Returns false when the element is not valid. */
  add: (scope: AnnotationScope, element: AnnotationElement) => boolean;
  remove: (scope: AnnotationScope, record: AnnotationElementRecord) => void;
  undo: (scope: AnnotationScope) => void;
  redo: (scope: AnnotationScope) => void;
  canUndo: (scope: AnnotationScope) => boolean;
  canRedo: (scope: AnnotationScope) => boolean;
  setVisible: (setId: string, visible: boolean) => void;
  setAllVisible: (visible: boolean) => void;
  renameSet: (setId: string, name: string) => void;
  /** Creates a set, makes it the active one and returns its id. */
  newSet: (name: string) => string;
  /** Live annotations on any page of this file, shown or not. */
  countForAsset: (assetSha256: string) => number;
  /** Live annotations on this page, shown or not. */
  countForScope: (scope: AnnotationScope) => number;
}

/** Replays the saved steps. The same steps always give the same state. */
export function replayAnnotations(deviceId: string, steps: readonly AnnotationStep[]): AnnotationState {
  return reduceAnnotationSteps(createAnnotationState(deviceId), steps).state;
}

/**
 * Annotation state for one flight. Every change is a domain step that is applied in memory and
 * then appended to the store, so a reload replays to the same state. A failed write is reported
 * through `onStorageError` and the change stays on screen.
 */
export function useAnnotations(options: {
  flightId: string;
  deviceId: string;
  initialSteps: readonly AnnotationStep[];
  store: AnnotationStore;
  onStorageError: (error: unknown) => void;
}): AnnotationController {
  const { flightId, deviceId, store, onStorageError } = options;
  const [state, setState] = useState(() => replayAnnotations(deviceId, options.initialSteps));
  const stateRef = useRef(state);
  const [activeSetId, setActiveSetId] = useState(() => (state.sets.has(DEFAULT_SET_ID) || state.sets.size === 0 ? DEFAULT_SET_ID : ([...state.sets.keys()][0] as string)));

  const run = useCallback(
    (step: AnnotationStep): AnnotationStepResult => {
      const result = applyAnnotationStep(stateRef.current, step);
      if (result.outcome === "applied" || result.outcome === "tombstoned_early") {
        stateRef.current = result.state;
        setState(result.state);
        store.append(flightId, step).catch(onStorageError);
      }
      return result;
    },
    [flightId, store, onStorageError],
  );

  return useMemo<AnnotationController>(() => {
    const ids = () => ({ opId: newId("op"), clientOpId: newId("cl"), at: new Date().toISOString() });
    const ensureVisible = (setId: string) => {
      const current = stateRef.current;
      if (!current.annotationsVisible) run({ type: "annotationsVisibility", visible: true });
      if (stateRef.current.sets.get(setId)?.visible === false) run({ type: "setVisibility", setId, visible: true });
    };
    return {
      state,
      activeSetId,
      setActiveSet: setActiveSetId,
      scopeFor: (assetSha256, page) => ({ flightId, assetSha256, edition: PRIVATE_EDITION, page, frame: null }),
      add(scope, element) {
        if (validateAnnotationElement(element) !== null) return false;
        if (!stateRef.current.sets.has(activeSetId)) run({ type: "setName", setId: activeSetId, name: null });
        ensureVisible(activeSetId);
        const op = makeAnnotationOp({ scope, deviceId, setId: activeSetId, ...ids(), op: "add", element });
        return run({ type: "op", op }).outcome === "applied";
      },
      remove(scope, record) {
        run({ type: "op", op: makeAnnotationOp({ scope, deviceId, setId: record.setId, ...ids(), op: "remove", targetId: record.id }) });
      },
      undo: (scope) => void run({ type: "undo", scope, ...ids() }),
      redo: (scope) => void run({ type: "redo", scope, ...ids() }),
      canUndo: (scope) => canUndoAnnotation(state, scope),
      canRedo: (scope) => canRedoAnnotation(state, scope),
      setVisible: (setId, visible) => void run({ type: "setVisibility", setId, visible }),
      setAllVisible: (visible) => void run({ type: "annotationsVisibility", visible }),
      renameSet: (setId, name) => void run({ type: "setName", setId, name: name.trim() === "" ? null : name.trim() }),
      newSet(name) {
        const setId = newId("set");
        run({ type: "setName", setId, name });
        setActiveSetId(setId);
        return setId;
      },
      countForAsset: (assetSha256) =>
        listAnnotationScopes(state).reduce((sum, summary) => (summary.scope.assetSha256 === assetSha256 ? sum + summary.count : sum), 0),
      countForScope: (scope) => annotationElements(state, scope).length,
    };
  }, [state, activeSetId, flightId, deviceId, run]);
}
