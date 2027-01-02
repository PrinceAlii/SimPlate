import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Banner } from "../ui/Banner";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Field } from "../ui/Field";
import { ListRow } from "../ui/ListRow";
import { StatusText } from "../ui/StatusText";
import { t, type StringKey } from "../i18n/strings";
import { parseIcao, parseIcaoList } from "../flight/engine";
import type { StoredFlight } from "../flight/types";
import { AppearanceControl } from "../ui/AppearanceControl";
import type { Appearance } from "../ui/appearance";
import type { OfflineView } from "../offline/useOffline";
import { LostBanner, OfflineReadout, UpdateBanner } from "./OfflineBits";
import { StorageDialog } from "./StorageDialog";

const SOURCE_KEY = { manual: "route.manual", simbrief: "route.simbrief", pln: "route.pln", pack: "route.pack" } as const;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

interface FlightsScreenProps {
  flights: StoredFlight[];
  appearance: Appearance;
  onAppearance: (next: Appearance) => void;
  onResume: (flightId: string) => void;
  onCreate: (input: { departure: string; destination: string; alternates: string[] }) => void;
  onImportFile: (file: File) => void;
  onDelete: (flightId: string) => void;
  offline: OfflineView;
  /** Result of the last import or create that failed, in authored text. */
  message?: string | null;
  onDismissMessage?: () => void;
}

function flightTitle(stored: StoredFlight): string {
  const { flight } = stored;
  return flight.title ?? t("flights.titleFormat", flight.route.departure, flight.route.destination);
}

export function FlightsScreen({ flights, appearance, onAppearance, onResume, onCreate, onImportFile, onDelete, offline, message, onDismissMessage }: FlightsScreenProps) {
  const [departure, setDeparture] = useState("");
  const [destination, setDestination] = useState("");
  const [alternates, setAlternates] = useState("");
  const [errors, setErrors] = useState<{ departure?: string; destination?: string; alternates?: string }>({});
  const [pendingDelete, setPendingDelete] = useState<StoredFlight | null>(null);
  const [storageOpen, setStorageOpen] = useState(false);
  const departureRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    if (flights.length === 0) departureRef.current?.focus();
  }, [flights.length]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const dep = parseIcao(departure);
    const dest = parseIcao(destination);
    const alts = parseIcaoList(alternates);
    const next = {
      ...(dep ? {} : { departure: t("flights.icaoInvalid") }),
      ...(dest ? {} : { destination: t("flights.icaoInvalid") }),
      ...(alts ? {} : { alternates: t("flights.alternatesInvalid") }),
    };
    setErrors(next);
    if (dep && dest && alts) {
      onCreate({ departure: dep, destination: dest, alternates: alts });
      setDeparture("");
      setDestination("");
      setAlternates("");
    } else {
      const first = !dep ? "departure" : !dest ? "destination" : "alternates";
      document.getElementById(`${id}-${first}`)?.focus();
    }
  };

  const field = (name: "departure" | "destination" | "alternates", label: StringKey, value: string, set: (v: string) => void, maxLength?: number) => (
    <Field id={`${id}-${name}`} label={t(label)} error={errors[name]}>
      {(control) => (
        <input
          {...control}
          ref={name === "departure" ? departureRef : undefined}
          className="code-input"
          value={value}
          maxLength={maxLength}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          onChange={(e) => set(e.target.value.toUpperCase())}
        />
      )}
    </Field>
  );

  return (
    <div className="flights-screen">
      <header className="flights-head">
        <h1>{t("flights.title")}</h1>
        <div className="flights-head-tools">
          <OfflineReadout offline={offline} onOpen={() => setStorageOpen(true)} />
          <Button icon="upload" onClick={() => fileRef.current?.click()}>
            {t("flights.importFile")}
          </Button>
          <AppearanceControl value={appearance} onChange={onAppearance} />
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".pln,.xml,.json,application/json,text/xml,application/xml"
          hidden
          data-testid="flight-file-input"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) onImportFile(file);
          }}
        />
      </header>
      <UpdateBanner offline={offline} />
      {offline.readiness?.lost ? <LostBanner lost={offline.readiness.lost} onDismiss={() => void offline.acknowledge()} /> : null}
      {message ? (
        <Banner
          tone="error"
          actions={
            <Button size="sm" onClick={onDismissMessage}>
              {t("common.dismiss")}
            </Button>
          }
        >
          <p>{message}</p>
        </Banner>
      ) : null}
      <div className="flights-body">
        <section className="flights-list" aria-label={t("flights.list")}>
          {flights.length === 0 ? (
            <StatusText>{t("flights.empty")}</StatusText>
          ) : (
            <ul>
              {flights.map((stored) => (
                <ListRow
                  key={stored.flight.flightId}
                  className="flight-row"
                  title={flightTitle(stored)}
                  actions={
                    <>
                      <Button variant="primary" aria-label={t("flights.resumeNamed", flightTitle(stored))} onClick={() => onResume(stored.flight.flightId)}>
                        {t("flights.resume")}
                      </Button>
                      <Button aria-label={t("flights.deleteNamed", flightTitle(stored))} onClick={() => setPendingDelete(stored)}>
                        {t("flights.delete")}
                      </Button>
                    </>
                  }
                >
                  <span className="meta-line list-meta">
                    <span>{t(SOURCE_KEY[stored.flight.route.source])}</span>
                    <span>{t(`phase.${stored.flight.phase}` as StringKey)}</span>
                    <span>{t("flights.updated", dateFormat.format(new Date(stored.updatedAt)))}</span>
                  </span>
                </ListRow>
              ))}
            </ul>
          )}
        </section>
        <form className="new-flight" onSubmit={submit} noValidate aria-labelledby={`${id}-new`}>
          <h2 id={`${id}-new`}>{t("flights.new")}</h2>
          {field("departure", "flights.departure", departure, setDeparture, 4)}
          {field("destination", "flights.destination", destination, setDestination, 4)}
          {field("alternates", "flights.alternates", alternates, setAlternates)}
          <Button type="submit" variant="primary">
            {t("flights.create")}
          </Button>
        </form>
      </div>
      {storageOpen ? (
        <StorageDialog offline={offline} library={offline.library} updateAllowed onRemove={(item) => offline.remove(item)} onClose={() => setStorageOpen(false)} />
      ) : null}
      {pendingDelete ? (
        <ConfirmDialog
          title={t("flights.deleteTitle", flightTitle(pendingDelete))}
          body={t("flights.deleteBody")}
          confirmLabel={t("flights.deleteConfirm")}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            onDelete(pendingDelete.flight.flightId);
            setPendingDelete(null);
          }}
        />
      ) : null}
    </div>
  );
}
