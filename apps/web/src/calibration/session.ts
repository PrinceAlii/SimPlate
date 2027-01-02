import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CalibrationPagePoint } from "@simplate/domain";
import { storageFailure } from "../offline/errors";
import { t } from "../i18n/strings";
import type { CalibrationStore } from "../storage/calibrationStore";
import type { LibraryItem, LibraryStore } from "../storage/libraryStore";
import type { CalibrationInputs } from "./inputs";
import {
  addPoint,
  clearOutline,
  draftFromInputs,
  emptyDraft,
  evaluateDraft,
  place,
  removePoint,
  setOutlineApproved,
  undoOutlineCorner,
  type CalibrationDraft,
  type Evaluation,
  type PointDraft,
  type PointName,
  type PointRole,
  type Selection,
} from "./model";
import type { CalibrationOverlay, OverlayMarker, PreviewOverlay } from "./overlay";
import { locatePreview, previewCandidates, type PreviewCandidate } from "./preview";

export type Unavailable = "missing" | "changed" | "other";

export type SessionPhase = { kind: "closed" } | { kind: "loading" } | { kind: "ready" } | { kind: "unavailable"; reason: Unavailable };

/** Name of a point in copy: "Reference point 2", "Check point", "Check point 2". */
export function pointLabel(name: PointName): string {
  if (name.role === "reference") return t("calibration.reference", name.index);
  return name.count > 1 ? t("calibration.checkNumbered", name.index) : t("calibration.check");
}

const markerText = (name: PointName): string => (name.role === "reference" ? String(name.index) : name.count > 1 ? `C${name.index}` : "C");

const same = (a: CalibrationDraft, b: CalibrationDraft): boolean => JSON.stringify(a) === JSON.stringify(b);

export interface EditorSession {
  phase: SessionPhase;
  draft: CalibrationDraft;
  selection: Selection;
  evaluation: Evaluation;
  dirty: boolean;
  saving: boolean;
  saved: boolean;
  saveError: string | null;
  /** True when a saved calibration for this page was loaded into the form. */
  loadedExisting: boolean;
  setText: (field: "edition" | "chartClass" | "maximumErrorText" | "minimumSpreadText", value: string) => void;
  setCoordinate: (id: string, field: "latitude" | "longitude", value: string) => void;
  select: (selection: Selection) => void;
  add: (role: PointRole) => void;
  remove: (id: string) => void;
  undoCorner: () => void;
  clearOutline: () => void;
  approve: (approved: boolean) => void;
  /** Takes a normalized upright page position for the selected target. Returns the announcement. */
  place: (location: CalibrationPagePoint) => string;
  save: () => Promise<boolean>;
  overlay: CalibrationOverlay | null;
}

/**
 * The calibration editor for one page of one file. The file is hashed again when the editor opens,
 * and the calibration is bound to that hash, the page and the edition the pilot types.
 */
export function useCalibrationEditor(options: {
  active: boolean;
  item: LibraryItem | undefined;
  page: number;
  library: LibraryStore;
  store: CalibrationStore;
  onSaved: () => void;
}): EditorSession {
  const { active, item, page, library, store, onSaved } = options;
  const sha256 = item?.sha256 ?? null;
  const [phase, setPhase] = useState<SessionPhase>({ kind: "closed" });
  const [draft, setDraft] = useState<CalibrationDraft>(emptyDraft);
  const [selection, setSelection] = useState<Selection>({ kind: "outline" });
  const [baseline, setBaseline] = useState<CalibrationDraft>(draft);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loadedExisting, setLoadedExisting] = useState(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  useEffect(() => {
    if (!active || sha256 === null) {
      setPhase({ kind: "closed" });
      return;
    }
    let cancelled = false;
    setPhase({ kind: "loading" });
    void (async () => {
      try {
        const verdict = await library.verify(sha256);
        if (cancelled) return;
        if (verdict !== "ok") {
          setPhase({ kind: "unavailable", reason: verdict });
          return;
        }
        const existing = await store.get(sha256, page).catch(() => undefined);
        if (cancelled) return;
        // A record still in the old page frame is not loaded, so its points are never shown in the wrong place.
        const usable = existing?.pageFrame === "upright" ? existing : undefined;
        const next = usable ? draftFromInputs(usable) : emptyDraft();
        setDraft(next);
        setBaseline(next);
        setSelection(usable ? { kind: "outline" } : next.points[0] ? { kind: "point", id: next.points[0].id } : { kind: "outline" });
        setLoadedExisting(!!usable);
        setSaved(false);
        setSaveError(null);
        setPhase({ kind: "ready" });
      } catch {
        if (!cancelled) setPhase({ kind: "unavailable", reason: "other" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, sha256, page, library, store]);

  const evaluation = useMemo(
    () => evaluateDraft(draft, { sha256: phase.kind === "ready" ? sha256 : null, page, now: new Date() }),
    [draft, phase.kind, sha256, page],
  );

  const edit = useCallback((next: CalibrationDraft) => {
    setDraft(next);
    setSaved(false);
    setSaveError(null);
  }, []);

  const placeAt = useCallback(
    (location: CalibrationPagePoint): string => {
      const current = draftRef.current;
      const target = selectionRef.current;
      const result = place(current, target, location);
      edit(result.draft);
      setSelection(result.selection);
      if (target.kind === "outline") return t("placement.cornerPlaced", result.draft.outline.length);
      const point = current.points.find((p) => p.id === target.id);
      const name = point ? pointLabel(pointNameOf(current, point)) : "";
      return t("placement.placedNamed", name);
    },
    [edit],
  );

  const overlay = useMemo<CalibrationOverlay | null>(() => {
    if (phase.kind !== "ready") return null;
    const markers: OverlayMarker[] = [];
    for (const point of draft.points) {
      if (!point.page) continue;
      const name = pointNameOf(draft, point);
      markers.push({
        id: point.id,
        text: markerText(name),
        name: pointLabel(name),
        kind: point.role,
        point: point.page,
        selected: selection.kind === "point" && selection.id === point.id,
      });
    }
    const targetPoint = selection.kind === "point" ? draft.points.find((p) => p.id === selection.id) : undefined;
    return {
      page,
      markers,
      outline: draft.outline,
      outlineSelected: selection.kind === "outline",
      target: selection.kind === "outline" ? t("calibration.outline") : targetPoint ? pointLabel(pointNameOf(draft, targetPoint)) : null,
      onPlace: placeAt,
    };
  }, [phase.kind, draft, selection, page, placeAt]);

  return {
    phase,
    draft,
    selection,
    evaluation,
    dirty: !same(draft, baseline),
    saving,
    saved,
    saveError,
    loadedExisting,
    setText: (field, value) => edit({ ...draftRef.current, [field]: value }),
    setCoordinate: (id, field, value) => edit({ ...draftRef.current, points: draftRef.current.points.map((p) => (p.id === id ? { ...p, [field]: value } : p)) }),
    select: setSelection,
    add: (role) => {
      const result = addPoint(draftRef.current, role);
      edit(result.draft);
      setSelection({ kind: "point", id: result.added.id });
    },
    remove: (id) => {
      edit(removePoint(draftRef.current, id));
      if (selectionRef.current.kind === "point" && selectionRef.current.id === id) setSelection({ kind: "outline" });
    },
    undoCorner: () => edit(undoOutlineCorner(draftRef.current)),
    clearOutline: () => edit(clearOutline(draftRef.current)),
    approve: (approved) => edit(setOutlineApproved(draftRef.current, approved)),
    place: placeAt,
    async save() {
      if (saving || sha256 === null) return false;
      // Fit again at the moment of saving, so the stored times are the save's own.
      const fresh = evaluateDraft(draftRef.current, { sha256, page, now: new Date() });
      if (fresh.state !== "ready") return false;
      setSaving(true);
      setSaveError(null);
      try {
        // The bytes must still be the ones the form was checked against.
        if ((await library.verify(sha256)) !== "ok") throw new Error("changed");
        await store.save(fresh.inputs);
        setBaseline(draftRef.current);
        setSaved(true);
        onSaved();
        return true;
      } catch (error) {
        const failure = storageFailure(error);
        setSaveError(failure.quota ? failure.message : t("calibration.saveFailed"));
        return false;
      } finally {
        setSaving(false);
      }
    },
    overlay,
  };
}

function pointNameOf(draft: CalibrationDraft, point: PointDraft): PointName {
  const sameRole = draft.points.filter((p) => p.role === point.role);
  return { role: point.role, index: sameRole.findIndex((p) => p.id === point.id) + 1, count: sameRole.length };
}

export type PreviewFeedback =
  | "invalidLatitude"
  | "invalidLongitude"
  | "outsideCalibratedArea"
  | "chooseCalibration"
  | "notCalibrated"
  | "changed";

export interface PreviewSession {
  phase: SessionPhase;
  latitude: string;
  longitude: string;
  setLatitude: (value: string) => void;
  setLongitude: (value: string) => void;
  /** Calibrations that fit again for this file and this page. */
  candidates: PreviewCandidate[];
  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
  activeCandidate: PreviewCandidate | null;
  checking: boolean;
  feedback: PreviewFeedback | null;
  /** The marker on the current page, with the calibration it used. */
  shown: { calibration: PreviewCandidate; latitude: number; longitude: number } | null;
  show: () => Promise<void>;
  overlay: PreviewOverlay | null;
}

/**
 * A typed position drawn on a calibrated page. The file is hashed again before each marker, and a
 * marker exists only for a saved calibration that fits again for exactly that hash and page.
 */
export function usePreviewSession(options: {
  active: boolean;
  item: LibraryItem | undefined;
  page: number;
  library: LibraryStore;
  store: CalibrationStore;
  /** Changes when a calibration is saved, so the list is read again. */
  revision: number;
}): PreviewSession {
  const { active, item, page, library, store, revision } = options;
  const sha256 = item?.sha256 ?? null;
  const [phase, setPhase] = useState<SessionPhase>({ kind: "closed" });
  const [all, setAll] = useState<PreviewCandidate[]>([]);
  const [latitude, setLatitudeText] = useState("");
  const [longitude, setLongitudeText] = useState("");
  const [selectedId, setSelectedIdState] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<PreviewFeedback | null>(null);
  const [checking, setChecking] = useState(false);
  const [marker, setMarker] = useState<{ page: number; point: CalibrationPagePoint; calibration: PreviewCandidate; latitude: number; longitude: number } | null>(null);

  const clear = useCallback(() => {
    setMarker(null);
    setFeedback(null);
  }, []);

  useEffect(() => {
    clear();
    if (!active || sha256 === null) {
      setPhase({ kind: "closed" });
      return;
    }
    let cancelled = false;
    setPhase({ kind: "loading" });
    void (async () => {
      try {
        const verdict = await library.verify(sha256);
        if (cancelled) return;
        if (verdict !== "ok") {
          setPhase({ kind: "unavailable", reason: verdict });
          return;
        }
        const records: CalibrationInputs[] = await store.listForAsset(sha256);
        if (cancelled) return;
        setAll(previewCandidates(records, sha256));
        setPhase({ kind: "ready" });
      } catch {
        if (!cancelled) setPhase({ kind: "unavailable", reason: "other" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, sha256, library, store, revision, clear]);

  // A new page is a new surface. The marker belongs to the page it was made on.
  useEffect(() => {
    clear();
  }, [page, clear]);

  const candidates = useMemo(() => all.filter((c) => c.page === page), [all, page]);
  const activeCandidate = candidates.length === 1 ? (candidates[0] ?? null) : (candidates.find((c) => c.id === selectedId) ?? null);

  const entry = (set: (value: string) => void) => (value: string) => {
    set(value);
    clear();
  };

  const show = useCallback(async () => {
    if (phase.kind !== "ready" || checking || sha256 === null) return;
    clear();
    setChecking(true);
    try {
      // The bytes on screen must still be the bytes that were checked.
      if ((await library.verify(sha256)) !== "ok") {
        setFeedback("changed");
        setPhase({ kind: "unavailable", reason: "changed" });
        return;
      }
      if (candidates.length === 0) {
        setFeedback("notCalibrated");
        return;
      }
      if (!activeCandidate) {
        setFeedback("chooseCalibration");
        return;
      }
      const outcome = locatePreview({ latitudeText: latitude, longitudeText: longitude, candidate: activeCandidate, verifiedSha256: sha256, page });
      if (outcome.kind === "located") {
        setMarker({ page, point: outcome.point, calibration: activeCandidate, latitude: outcome.coordinate.latitude, longitude: outcome.coordinate.longitude });
      } else if (outcome.kind === "invalidEntry") {
        setFeedback(outcome.field === "latitude" ? "invalidLatitude" : "invalidLongitude");
      } else {
        setFeedback("outsideCalibratedArea");
      }
    } catch {
      setPhase({ kind: "unavailable", reason: "other" });
    } finally {
      setChecking(false);
    }
  }, [phase.kind, checking, sha256, library, candidates.length, activeCandidate, latitude, longitude, page, clear]);

  const shown = marker && marker.page === page ? { calibration: marker.calibration, latitude: marker.latitude, longitude: marker.longitude } : null;
  const overlay = useMemo<PreviewOverlay | null>(
    () =>
      marker && marker.page === page
        ? { page, point: marker.point, name: t("preview.marker", `${marker.latitude.toFixed(5)}, ${marker.longitude.toFixed(5)}`) }
        : null,
    [marker, page],
  );

  return {
    phase,
    latitude,
    longitude,
    setLatitude: entry(setLatitudeText),
    setLongitude: entry(setLongitudeText),
    candidates,
    selectedId,
    setSelectedId: (id) => {
      setSelectedIdState(id);
      clear();
    },
    activeCandidate,
    checking,
    feedback,
    shown,
    show,
    overlay,
  };
}
