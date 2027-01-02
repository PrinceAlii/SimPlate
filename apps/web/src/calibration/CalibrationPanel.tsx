import { useId } from "react";
import { errorMessages } from "@simplate/domain";
import { t, type StringKey } from "../i18n/strings";
import { Icon } from "../ui/Icon";
import { formatMeters } from "./format";
import { MINIMUM_OUTLINE_CORNERS, canRemovePoint, pointName, type Issue } from "./model";
import { pointLabel, type EditorSession, type PreviewFeedback, type PreviewSession, type SessionPhase } from "./session";

export type PanelMode = "calibrate" | "preview";

function unavailableText(phase: Extract<SessionPhase, { kind: "unavailable" }>): string {
  if (phase.reason === "missing") return errorMessages.asset_missing;
  if (phase.reason === "changed") return errorMessages.asset_hash_mismatch;
  return t("calibration.unavailable.other");
}

function issueText(issue: Issue): string {
  if ("point" in issue) return t(issue.code === "place" ? "calibration.issue.place" : "calibration.issue.coordinates", pointLabel(issue.point).toLowerCase());
  return t(`calibration.issue.${issue.code}` as StringKey);
}

function PointRow({ session, id }: { session: EditorSession; id: string }) {
  const point = session.draft.points.find((p) => p.id === id);
  if (!point) return null;
  const name = pointLabel(pointName(session.draft, point));
  const selected = session.selection.kind === "point" && session.selection.id === id;
  const state = point.page ? t("calibration.placed") : t("calibration.notPlaced");
  return (
    <li className="cal-point">
      <div className="cal-point-head">
        <button
          type="button"
          className={selected ? "cal-target is-selected" : "cal-target"}
          aria-pressed={selected}
          aria-label={t("calibration.pointState", name, state.toLowerCase())}
          onClick={() => session.select({ kind: "point", id })}
        >
          <span className="cal-target-name">{name}</span>
          <span className="cal-target-state">{state}</span>
        </button>
        {canRemovePoint(session.draft, point) ? (
          <button type="button" className="icon-button" aria-label={t("calibration.removeNamed", name.toLowerCase())} title={t("calibration.removeNamed", name.toLowerCase())} onClick={() => session.remove(id)}>
            <Icon name="minus" />
          </button>
        ) : null}
      </div>
      <div className="cal-coordinates">
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          placeholder={t("calibration.latitude")}
          aria-label={t("calibration.latitudeNamed", name)}
          value={point.latitude}
          onChange={(event) => session.setCoordinate(id, "latitude", event.target.value)}
        />
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          placeholder={t("calibration.longitude")}
          aria-label={t("calibration.longitudeNamed", name)}
          value={point.longitude}
          onChange={(event) => session.setCoordinate(id, "longitude", event.target.value)}
        />
      </div>
    </li>
  );
}

function EditorBody({ session, page }: { session: EditorSession; page: number }) {
  const uid = useId();
  const { draft, evaluation } = session;
  const outlineSelected = session.selection.kind === "outline";
  const corners = draft.outline.length;
  const cornerText = corners === 0 ? t("calibration.corners.zero") : corners === 1 ? t("calibration.corners.one") : t("calibration.corners.other", corners);
  const refs = draft.points.filter((p) => p.role === "reference");
  const checks = draft.points.filter((p) => p.role === "check");
  return (
    <>
      <div className="cal-scroll">
        <p id={`${uid}-hint`} className="sr-only">
          {t("calibration.placeHint")}
        </p>
        <h3 className="cal-page">{t("calibration.heading", page)}</h3>
        <div className="field">
          <label htmlFor={`${uid}-edition`}>{t("calibration.edition")}</label>
          <input id={`${uid}-edition`} type="text" autoComplete="off" placeholder={t("calibration.editionHint")} value={draft.edition} onChange={(e) => session.setText("edition", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${uid}-class`}>{t("calibration.chartClass")}</label>
          <input id={`${uid}-class`} type="text" autoComplete="off" placeholder={t("calibration.chartClassHint")} value={draft.chartClass} onChange={(e) => session.setText("chartClass", e.target.value)} />
        </div>

        <section aria-labelledby={`${uid}-outline`} aria-describedby={`${uid}-hint`}>
          <h3 id={`${uid}-outline`}>{t("calibration.outline")}</h3>
          <button
            type="button"
            className={outlineSelected ? "cal-target is-selected" : "cal-target"}
            aria-pressed={outlineSelected}
            aria-label={t("calibration.outlineNamed", cornerText.toLowerCase())}
            onClick={() => session.select({ kind: "outline" })}
          >
            <span className="cal-target-name">{t("calibration.outlineRow")}</span>
            <span className="cal-target-state">{cornerText}</span>
          </button>
          <div className="cal-actions">
            <button type="button" className="button" disabled={corners === 0} onClick={session.undoCorner}>
              {t("calibration.undoCorner")}
            </button>
            <button type="button" className="button" disabled={corners === 0} onClick={session.clearOutline}>
              {t("calibration.clearOutline")}
            </button>
          </div>
          <label className="cal-check">
            <input type="checkbox" checked={draft.outlineApproved} disabled={corners < MINIMUM_OUTLINE_CORNERS} onChange={(e) => session.approve(e.target.checked)} />
            <span>{t("calibration.approveOutline")}</span>
          </label>
        </section>

        <section aria-labelledby={`${uid}-refs`} aria-describedby={`${uid}-hint`}>
          <h3 id={`${uid}-refs`}>{t("calibration.referencePoints")}</h3>
          <p className="list-status">{t("calibration.coordinateHint")}</p>
          <ul className="cal-points">
            {refs.map((p) => (
              <PointRow key={p.id} session={session} id={p.id} />
            ))}
          </ul>
          <button type="button" className="button" onClick={() => session.add("reference")}>
            <Icon name="plus" />
            <span>{t("calibration.addReference")}</span>
          </button>
        </section>

        <section aria-labelledby={`${uid}-checks`} aria-describedby={`${uid}-hint`}>
          <h3 id={`${uid}-checks`}>{t("calibration.checkPoints")}</h3>
          <ul className="cal-points">
            {checks.map((p) => (
              <PointRow key={p.id} session={session} id={p.id} />
            ))}
          </ul>
          <button type="button" className="button" onClick={() => session.add("check")}>
            <Icon name="plus" />
            <span>{t("calibration.addCheck")}</span>
          </button>
        </section>

        <section aria-labelledby={`${uid}-limits`}>
          <h3 id={`${uid}-limits`}>{t("calibration.limits")}</h3>
          <div className="field">
            <label htmlFor={`${uid}-max`}>{t("calibration.maximumError")}</label>
            <input id={`${uid}-max`} type="text" inputMode="decimal" autoComplete="off" value={draft.maximumErrorText} onChange={(e) => session.setText("maximumErrorText", e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor={`${uid}-spread`}>{t("calibration.minimumSpread")}</label>
            <input id={`${uid}-spread`} type="text" inputMode="decimal" autoComplete="off" value={draft.minimumSpreadText} onChange={(e) => session.setText("minimumSpreadText", e.target.value)} />
          </div>
          <p className="list-status">{t("calibration.disclosure")}</p>
        </section>
      </div>

      <div className="cal-result">
        <p className={evaluation.state === "failed" ? "cal-message is-problem" : "cal-message"} role="status">
          {evaluation.state === "ready"
            ? t("calibration.fits", formatMeters(evaluation.worstMeters), formatMeters(evaluation.limitMeters))
            : evaluation.state === "failed"
              ? t(`calibration.error.${evaluation.reason}` as StringKey)
              : issueText(evaluation.issue)}
        </p>
        {session.saveError ? (
          <p className="cal-message is-problem" role="alert">
            {session.saveError}
          </p>
        ) : null}
        {session.saved ? <p className="cal-message" role="status">{t("calibration.saved")}</p> : null}
        <button type="button" className="button button-primary" disabled={evaluation.state !== "ready" || session.saving} onClick={() => void session.save()}>
          {session.saving ? t("calibration.saving") : t("calibration.save")}
        </button>
      </div>
    </>
  );
}

const FEEDBACK: Record<PreviewFeedback, (page: number) => string> = {
  invalidLatitude: () => t("preview.invalidLatitude"),
  invalidLongitude: () => t("preview.invalidLongitude"),
  outsideCalibratedArea: () => t("preview.outside"),
  chooseCalibration: () => t("preview.chooseCalibration"),
  notCalibrated: (page) => t("preview.notCalibrated", page),
  changed: () => t("preview.changed"),
};

function PreviewBody({ session, page }: { session: PreviewSession; page: number }) {
  const uid = useId();
  const { candidates } = session;
  const status = session.shown
    ? { text: t("preview.shown", `${session.shown.latitude.toFixed(5)}, ${session.shown.longitude.toFixed(5)}`, session.shown.calibration.edition), problem: false }
    : session.feedback
      ? { text: FEEDBACK[session.feedback](page), problem: true }
      : candidates.length === 0
        ? { text: t("preview.notCalibrated", page), problem: true }
        : null;
  return (
    <div className="cal-scroll">
      <p className="list-status">{t("preview.notAircraft")}</p>
      {candidates.length > 1 ? (
        <div className="field">
          <label htmlFor={`${uid}-cal`}>{t("preview.calibration")}</label>
          <select id={`${uid}-cal`} value={session.selectedId ?? ""} onChange={(e) => session.setSelectedId(e.target.value === "" ? null : e.target.value)}>
            <option value="">{t("preview.choose")}</option>
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {c.frame ? `${c.edition}, ${c.frame}` : c.edition}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="field">
        <label htmlFor={`${uid}-lat`}>{t("calibration.latitude")}</label>
        <input id={`${uid}-lat`} type="text" inputMode="decimal" autoComplete="off" spellCheck={false} value={session.latitude} onChange={(e) => session.setLatitude(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${uid}-lon`}>{t("calibration.longitude")}</label>
        <input id={`${uid}-lon`} type="text" inputMode="decimal" autoComplete="off" spellCheck={false} value={session.longitude} onChange={(e) => session.setLongitude(e.target.value)} />
      </div>
      <button type="button" className="button button-primary" disabled={session.checking || candidates.length === 0} onClick={() => void session.show()}>
        {session.checking ? t("preview.checking") : t("preview.show")}
      </button>
      {status ? (
        <p className={status.problem ? "cal-message is-problem" : "cal-message"} role="status">
          {status.text}
        </p>
      ) : null}
    </div>
  );
}

interface PanelProps {
  mode: PanelMode;
  onMode: (mode: PanelMode) => void;
  page: number;
  editor: EditorSession;
  preview: PreviewSession;
  onClose: () => void;
}

/** Calibration for the open page, docked beside the plate. It takes the place of the map while it is open. */
export function CalibrationPanel({ mode, onMode, page, editor, preview, onClose }: PanelProps) {
  const session = mode === "calibrate" ? editor : preview;
  const phase = session.phase;
  return (
    <aside className="side-panel" data-region="panel" tabIndex={-1} aria-label={t("calibration.title")}>
      <div className="pane-head">
        <h2>{t("calibration.title")}</h2>
        <button type="button" className="icon-button" aria-label={t("common.close")} title={t("common.close")} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="cal-modes" role="group" aria-label={t("calibration.modes")}>
        <button type="button" className="text-button" aria-pressed={mode === "calibrate"} onClick={() => onMode("calibrate")}>
          {t("calibration.tab.calibrate")}
        </button>
        <button type="button" className="text-button" aria-pressed={mode === "preview"} onClick={() => onMode("preview")}>
          {t("calibration.tab.preview")}
        </button>
      </div>
      {phase.kind === "loading" || phase.kind === "closed" ? (
        <p className="list-status cal-state" role="status">
          {t("calibration.checking")}
        </p>
      ) : phase.kind === "unavailable" ? (
        <div className="cal-state" role="alert">
          <p>{unavailableText(phase)}</p>
        </div>
      ) : mode === "calibrate" ? (
        <EditorBody session={editor} page={page} />
      ) : (
        <PreviewBody session={preview} page={page} />
      )}
    </aside>
  );
}
