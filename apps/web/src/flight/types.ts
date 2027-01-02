import { FLIGHT_PHASES, isFlightPhase, type Flight, type FlightPhase } from "@simplate/domain";

/**
 * The flight document is the `@simplate/domain` model (`contracts/schemas/flight.schema.json`).
 * The aliases keep screen code short.
 */
export type { ChoiceKey, FlightPin, OpenPlate, RevisionedChoice } from "@simplate/domain";
export type FlightDoc = Flight;
export type Phase = FlightPhase;
export const PHASES = FLIGHT_PHASES;
export const isPhase = isFlightPhase;

export interface StoredFlight {
  flight: FlightDoc;
  /** ISO timestamp of the last local change. Kept beside the document because the contract has no such field. */
  updatedAt: string;
}
