import { flightEngine, type FlightEngine } from "./flight/engine";
import { inspectPdf, readPageRotations } from "./reader/pdfEngine";
import { createAnnotationStore, type AnnotationStore } from "./storage/annotationStore";
import { createCalibrationStore, type CalibrationStore } from "./storage/calibrationStore";
import { createDeviceStore, type DeviceStore } from "./storage/deviceStore";
import { createFlightRepository, type FlightRepository } from "./storage/flightRepository";
import { openDatabase } from "./storage/idb";
import { createLibraryStore, type InspectPdf, type LibraryStore } from "./storage/libraryStore";

/** Everything the workspace reads or writes. Tests and the domain package can supply their own. */
export interface Services {
  engine: FlightEngine;
  flights: FlightRepository;
  device: DeviceStore;
  library: LibraryStore;
  annotations: AnnotationStore;
  calibrations: CalibrationStore;
  inspect: InspectPdf;
  /**
   * Runs when the database is closed under the app: the browser cleared it or another context
   * deleted or upgraded it. Returns a function that stops listening.
   */
  onLost: (listener: () => void) => () => void;
}

export const DATABASE_NAME = "simplate-web";

export async function createServices(databaseName = DATABASE_NAME): Promise<Services> {
  const lost = new Set<() => void>();
  const db = await openDatabase(databaseName, () => lost.forEach((listener) => listener()));
  const library = createLibraryStore(db);
  return {
    engine: flightEngine,
    flights: createFlightRepository(db),
    device: createDeviceStore(db),
    library,
    annotations: createAnnotationStore(db),
    calibrations: createCalibrationStore(db, async (sha256, pages) => {
      // Only a file that still hashes to the record's SHA-256 has the rotation the record was made against.
      if ((await library.verify(sha256)) !== "ok") return new Map();
      const bytes = await library.readBytes(sha256);
      return bytes ? readPageRotations(bytes, pages) : new Map();
    }),
    inspect: inspectPdf,
    onLost(listener) {
      lost.add(listener);
      return () => lost.delete(listener);
    },
  };
}
