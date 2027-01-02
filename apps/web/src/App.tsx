import { useCallback, useEffect, useState } from "react";
import { remedyLabels } from "@simplate/domain";
import { importErrorMessage, importWarningMessage } from "./flight/importErrors";
import { sniffFlightFile } from "./flight/engine";
import { IMPORT_LIMITS } from "@simplate/importers";
import { t } from "./i18n/strings";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import type { Services } from "./services";
import type { StoredFlight } from "./flight/types";
import { FlightsScreen } from "./workspace/FlightsScreen";
import { Workspace, type WorkspaceInitial } from "./workspace/Workspace";
import { useAppearance } from "./ui/appearance";
import { storageFailure } from "./offline/errors";
import { useOffline } from "./offline/useOffline";
import type { ShellController } from "./offline/shell";

type State =
  | { screen: "loading" }
  | { screen: "unavailable" }
  | { screen: "flights"; flights: StoredFlight[] }
  | { screen: "flight"; initial: WorkspaceInitial };

function newFlightId(): string {
  return `flt_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
}

export function App({ load, shell }: { load: () => Promise<Services>; shell: ShellController }) {
  const [services, setServices] = useState<Services | null>(null);
  const [state, setState] = useState<State>({ screen: "loading" });
  const [appearance, setAppearance] = useAppearance();

  const [message, setMessage] = useState<string | null>(null);
  const offline = useOffline(services, shell);
  const refreshOffline = offline.refresh;

  const openFlight = useCallback(async (svc: Services, stored: StoredFlight, notice?: string) => {
    const id = stored.flight.flightId;
    const [layout, library, deviceId, annotationSteps] = await Promise.all([
      svc.device.getLayout(id),
      svc.library.list(),
      svc.device.getDeviceId(),
      svc.annotations.load(id),
    ]);
    await svc.device.setLastFlightId(id);
    setState({ screen: "flight", initial: { stored, layout, library, deviceId, annotationSteps, ...(notice ? { notice } : {}) } });
  }, []);

  const boot = useCallback(async () => {
    setState({ screen: "loading" });
    try {
      const svc = await load();
      setServices(svc);
      // The browser closed the database under us. Starting again shows what was lost.
      svc.onLost(() => void boot());
      const [flights, lastId] = await Promise.all([svc.flights.list(), svc.device.getLastFlightId()]);
      const last = flights.find((f) => f.flight.flightId === lastId);
      if (last) await openFlight(svc, last);
      else setState({ screen: "flights", flights });
    } catch {
      setState({ screen: "unavailable" });
    }
  }, [load, openFlight]);

  useEffect(() => {
    void boot();
  }, [boot]);

  const showFlights = useCallback(async (svc: Services) => {
    await svc.device.setLastFlightId(undefined);
    setMessage(null);
    setState({ screen: "flights", flights: await svc.flights.list() });
  }, []);

  if (state.screen === "loading") {
    return (
      <p className="boot-status" role="status">
        {t("common.loading")}
      </p>
    );
  }

  if (state.screen === "unavailable" || !services) {
    return (
      <div className="boot-status">
        <EmptyState
          role="alert"
          title={t("storage.unavailable")}
          actions={<Button onClick={() => void boot()}>{remedyLabels.retry}</Button>}
        />
      </div>
    );
  }

  if (state.screen === "flights") {
    return (
      <FlightsScreen
        flights={state.flights}
        appearance={appearance}
        onAppearance={setAppearance}
        onResume={(id) => {
          const stored = state.flights.find((f) => f.flight.flightId === id);
          if (stored) void openFlight(services, stored);
        }}
        message={message}
        onDismissMessage={() => setMessage(null)}
        offline={offline}
        onCreate={(input) => {
          const now = new Date().toISOString();
          const created = services.engine.createManual(input, { id: newFlightId(), now });
          if (!created.ok) {
            setMessage(importErrorMessage(created.errors));
            return;
          }
          const stored: StoredFlight = { flight: created.flight, updatedAt: now };
          void services.flights
            .save(stored)
            .then(() => openFlight(services, stored))
            .then(() => refreshOffline())
            .catch((error: unknown) => {
              setMessage(storageFailure(error).message);
              void refreshOffline();
            });
        }}
        onImportFile={(file) => {
          void (async () => {
            setMessage(null);
            if (file.size > IMPORT_LIMITS.maxInputChars * 4) {
              setMessage(importErrorMessage([{ code: "input_too_large" }]));
              return;
            }
            const text = await file.text();
            const now = new Date().toISOString();
            const imported = services.engine.importFlightText(sniffFlightFile(text), text, { id: newFlightId(), now });
            if (!imported.ok) {
              setMessage(importErrorMessage(imported.errors));
              return;
            }
            const stored: StoredFlight = { flight: imported.flight, updatedAt: now };
            await services.flights.save(stored);
            await openFlight(services, stored, importWarningMessage(imported.warnings));
            await refreshOffline();
          })().catch((error: unknown) => {
            setMessage(storageFailure(error).message);
            void refreshOffline();
          });
        }}
        onDelete={(id) => {
          void Promise.all([services.flights.remove(id), services.device.removeFlight(id), services.annotations.removeFlight(id)]).then(async () => {
            setState({ screen: "flights", flights: await services.flights.list() });
            await refreshOffline();
          });
        }}
      />
    );
  }

  return (
    <Workspace
      key={state.initial.stored.flight.flightId}
      services={services}
      initial={state.initial}
      appearance={appearance}
      onAppearance={setAppearance}
      onExit={() => void showFlights(services)}
      offline={offline}
    />
  );
}
