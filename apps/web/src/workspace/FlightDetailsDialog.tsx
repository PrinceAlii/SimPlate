import { useEffect, useRef, useState, type FormEvent } from "react";
import { CHOICE_KEYS, compareFlightCycles, type ChoiceKey, type CycleName, type Flight, type RevisionedChoice } from "@simplate/domain";
import { cleanChoiceText, parseCycle, parseRunway } from "../flight/engine";
import { t, type StringKey } from "../i18n/strings";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { Readout } from "../ui/Readout";
import { Section } from "../ui/Section";
import { StatusText } from "../ui/StatusText";
import { Modal } from "../ui/Modal";

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const SOURCE_KEY = { manual: "route.manual", simbrief: "route.simbrief", pln: "route.pln", pack: "route.pack" } as const;
const RUNWAY_KEYS: readonly ChoiceKey[] = ["departureRunway", "arrivalRunway"];
const CYCLES: readonly CycleName[] = ["route", "chart", "simulator"];
const HISTORY_SHOWN = 5;

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : dateTime.format(date);
}

export interface FlightDetailsProps {
  flight: Flight;
  onChoice: (key: ChoiceKey, value: string) => void;
  onRestore: (key: ChoiceKey, rev: number) => void;
  onCycle: (name: CycleName, value: string | undefined) => void;
  onNotes: (notes: string) => void;
  onExport: () => { ok: true } | { ok: false; message: string };
  onClose: () => void;
}

export function FlightDetailsDialog({ flight, onChoice, onRestore, onCycle, onNotes, onExport, onClose }: FlightDetailsProps) {
  const { route } = flight;
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  return (
    <Modal title={t("details.title")} onClose={onClose} wide>
      <Section title={t("details.route")}>
        <dl className="detail-list">
          <Readout label={t("details.source")} value={t(SOURCE_KEY[route.source])} />
          <Readout label={t("flights.departure")} value={route.departure} />
          <Readout label={t("flights.destination")} value={route.destination} />
          {route.alternates && route.alternates.length > 0 ? (
            <Readout label={t("route.alternatesLabel")} value={route.alternates.join(", ")} />
          ) : null}
          {route.waypoints ? (
            <Readout label={t("details.waypoints")} value={route.waypoints.length} />
          ) : null}
          {route.importedAt && route.source !== "manual" ? (
            <Readout label={t("details.imported")} value={formatTime(route.importedAt)} />
          ) : null}
        </dl>
        <div className="detail-actions">
          <Button
            icon="download"
            onClick={() => {
              const result = onExport();
              setExportMessage(result.ok ? null : result.message);
            }}
          >
            {t("details.exportPln")}
          </Button>
          {exportMessage ? <StatusText tone="problem" role="status">{exportMessage}</StatusText> : null}
        </div>
      </Section>

      <Section title={t("details.choices")}>
        <div className="choice-list">
          {CHOICE_KEYS.map((key) => (
            <ChoiceRow key={key} choiceKey={key} choice={flight.choices?.[key]} onSet={onChoice} onRestore={onRestore} />
          ))}
        </div>
      </Section>

      <CyclesSection flight={flight} onCycle={onCycle} />

      <NotesSection notes={flight.notes ?? ""} onNotes={onNotes} />
    </Modal>
  );
}

function ChoiceRow({ choiceKey, choice, onSet, onRestore }: { choiceKey: ChoiceKey; choice: RevisionedChoice | undefined; onSet: (key: ChoiceKey, value: string) => void; onRestore: (key: ChoiceKey, rev: number) => void }) {
  const label = t(`choice.${choiceKey}` as StringKey);
  const [draft, setDraft] = useState(choice?.value ?? "");
  const [error, setError] = useState<string | null>(null);
  const isRunway = RUNWAY_KEYS.includes(choiceKey);
  // A restore or a change from another place updates the current value. Show it in the field.
  useEffect(() => {
    setDraft(choice?.value ?? "");
    setError(null);
  }, [choice?.value, choice?.rev]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = isRunway ? parseRunway(draft) : cleanChoiceText(draft);
    if (value === undefined) {
      setError(isRunway ? t("choice.runwayInvalid") : t("choice.valueEmpty"));
      return;
    }
    setError(null);
    if (value !== choice?.value) onSet(choiceKey, value);
    setDraft(value);
  };

  const history = [...(choice?.history ?? [])].filter((entry) => entry.rev !== choice?.rev).reverse().slice(0, HISTORY_SHOWN);

  return (
    <div className="choice-row">
      <form onSubmit={submit} noValidate>
        <Field label={label} error={error}>
          {(control) => (
            <div className="field-row">
              <input
                {...control}
                type="text"
                value={draft}
                maxLength={64}
                autoComplete="off"
                spellCheck={false}
                className={isRunway ? "code-input" : undefined}
                onChange={(event) => setDraft(isRunway ? event.target.value.toUpperCase() : event.target.value)}
              />
              <Button type="submit" aria-label={t("choice.setNamed", label)}>
                {t("choice.set")}
              </Button>
            </div>
          )}
        </Field>
      </form>
      {history.length > 0 ? (
        <ul className="choice-history" aria-label={t("choice.historyNamed", label)}>
          {history.map((entry) => (
            <li key={entry.rev}>
              <span className="choice-value">{entry.value}</span>
              <span className="choice-time">{formatTime(entry.at)}</span>
              {entry.value !== choice?.value ? (
                <Button size="sm" aria-label={t("choice.restoreNamed", entry.value, label)} onClick={() => onRestore(choiceKey, entry.rev)}>
                  {t("choice.restore")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function CyclesSection({ flight, onCycle }: { flight: Flight; onCycle: (name: CycleName, value: string | undefined) => void }) {
  const comparison = compareFlightCycles(flight);
  const [errors, setErrors] = useState<Partial<Record<CycleName, string>>>({});
  const [drafts, setDrafts] = useState<Record<CycleName, string>>({
    route: comparison.cycles.route ?? "",
    chart: comparison.cycles.chart ?? "",
    simulator: comparison.cycles.simulator ?? "",
  });
  const commit = (name: CycleName) => {
    const text = drafts[name].trim();
    if (text === "") {
      setErrors((e) => ({ ...e, [name]: undefined }));
      onCycle(name, undefined);
      return;
    }
    const cycle = parseCycle(text);
    if (cycle === undefined) {
      setErrors((e) => ({ ...e, [name]: t("cycle.invalid") }));
      return;
    }
    setErrors((e) => ({ ...e, [name]: undefined }));
    onCycle(name, cycle);
  };
  const differing = comparison.pairs.filter((pair) => pair.relation === "newer" || pair.relation === "older");
  const agreeing = comparison.pairs.some((pair) => pair.relation === "same");
  return (
    <Section title={t("details.cycles")}>
      <div className="cycle-fields">
        {CYCLES.map((name) => (
          <Field key={name} label={t(`cycle.${name}Label` as StringKey)} error={errors[name]}>
            {(control) => (
              <input
                {...control}
                type="text"
                inputMode="numeric"
                className="code-input"
                maxLength={4}
                autoComplete="off"
                value={drafts[name]}
                onChange={(event) => setDrafts((d) => ({ ...d, [name]: event.target.value }))}
                onBlur={() => commit(name)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") commit(name);
                }}
              />
            )}
          </Field>
        ))}
      </div>
      {differing.length > 0 ? (
        <ul className="cycle-mismatch" aria-label={t("cycle.mismatch")}>
          {differing.map((pair) => (
            <li key={`${pair.a}-${pair.b}`}>
              {t(pair.relation === "newer" ? "cycle.pairNewer" : "cycle.pairOlder", t(`cycle.${pair.a}Name` as StringKey), t(`cycle.${pair.b}Name` as StringKey).toLowerCase())}
            </li>
          ))}
        </ul>
      ) : agreeing ? (
        <StatusText>{t("cycle.match")}</StatusText>
      ) : null}
    </Section>
  );
}

function NotesSection({ notes, onNotes }: { notes: string; onNotes: (notes: string) => void }) {
  const [draft, setDraft] = useState(notes);
  const latest = useRef({ draft, notes, onNotes });
  latest.current = { draft, notes, onNotes };
  useEffect(() => {
    if (draft === notes) return;
    const timer = window.setTimeout(() => latest.current.onNotes(latest.current.draft), 300);
    return () => window.clearTimeout(timer);
  }, [draft, notes]);
  // Closing the dialog inside the delay still saves.
  useEffect(
    () => () => {
      if (latest.current.draft !== latest.current.notes) latest.current.onNotes(latest.current.draft);
    },
    [],
  );
  return (
    <Section title={t("details.notes")}>
      <textarea aria-label={t("details.notes")} rows={5} value={draft} maxLength={4000} onChange={(event) => setDraft(event.target.value)} />
    </Section>
  );
}
