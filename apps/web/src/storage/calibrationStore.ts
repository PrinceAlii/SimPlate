import type { IntrinsicRotation } from "@simplate/domain";
import { calibrationScopeKey, convertToUprightFrame, parseStoredInputs, scopeKeyOf, type CalibrationInputs } from "../calibration/inputs";
import { deleteValues, getRange, getValue, putValueIf, putValues, STORES } from "./idb";

/**
 * Calibration inputs kept on this device, one record per file revision, page and frame. They are
 * not part of the flight document. A record that cannot be read is skipped, not repaired.
 *
 * Every record the store returns is in the upright page frame when the page's own rotation could be
 * read. A record saved in the older unrotated frame is converted and written back on first read. When
 * the rotation cannot be read, the record comes back marked `unrotated`, and nothing fits it.
 */
export interface CalibrationStore {
  /** Every record for this file revision, any page. */
  listForAsset(sha256: string): Promise<CalibrationInputs[]>;
  get(sha256: string, page: number, frame?: string | null): Promise<CalibrationInputs | undefined>;
  /** Replaces the record for the same file revision, page and frame. The previous record stays if the write fails. */
  save(inputs: CalibrationInputs): Promise<void>;
  remove(sha256: string, page: number, frame?: string | null): Promise<void>;
}

/** Reads the page's own `/Rotate` for the verified file with this hash. Pages that cannot be read are left out. */
export type PageRotationReader = (sha256: string, pages: readonly number[]) => Promise<ReadonlyMap<number, IntrinsicRotation>>;

const prefixRange = (sha256: string) => IDBKeyRange.bound(`${sha256.toLowerCase()}|`, `${sha256.toLowerCase()}|\uffff`);

export function createCalibrationStore(db: IDBDatabase, readRotations?: PageRotationReader): CalibrationStore {
  const isSameUnrotated = (record: CalibrationInputs) => (current: unknown) => {
    const stored = current === undefined ? null : parseStoredInputs(current);
    return stored !== null && stored.pageFrame === "unrotated" && stored.savedAt === record.savedAt;
  };

  /** Converts the records that are still in the unrotated frame and stores the result. */
  async function uprightRecords(records: CalibrationInputs[]): Promise<CalibrationInputs[]> {
    const old = records.filter((record) => record.pageFrame !== "upright");
    if (old.length === 0 || !readRotations) return records;
    const rotations = new Map<string, ReadonlyMap<number, IntrinsicRotation>>();
    for (const sha of new Set(old.map((record) => record.binding.assetSha256.toLowerCase()))) {
      const pages = old.filter((record) => record.binding.assetSha256.toLowerCase() === sha).map((record) => record.binding.page);
      // A file that cannot be read leaves its records unconverted, so they are never fitted.
      rotations.set(sha, await readRotations(sha, pages).catch(() => new Map<number, IntrinsicRotation>()));
    }
    return Promise.all(
      records.map(async (record) => {
        if (record.pageFrame === "upright") return record;
        const rotation = rotations.get(record.binding.assetSha256.toLowerCase())?.get(record.binding.page);
        if (rotation === undefined) return record;
        const converted = convertToUprightFrame(record, rotation);
        const key = scopeKeyOf(record);
        try {
          if (await putValueIf<unknown>(db, STORES.calibrations, key, converted, isSameUnrotated(record))) return converted;
          // Another write got there first. Its record is the current one.
          const current = await getValue<unknown>(db, STORES.calibrations, key);
          return (current === undefined ? null : parseStoredInputs(current)) ?? converted;
        } catch {
          // The conversion is exact, so it is still right for this read when it cannot be stored.
          return converted;
        }
      }),
    );
  }

  return {
    async listForAsset(sha256) {
      const raw = await getRange<unknown>(db, STORES.calibrations, prefixRange(sha256));
      return uprightRecords(raw.map(parseStoredInputs).filter((inputs): inputs is CalibrationInputs => inputs !== null));
    },
    async get(sha256, page, frame = null) {
      const raw = await getValue<unknown>(db, STORES.calibrations, calibrationScopeKey(sha256, page, frame));
      const record = raw === undefined ? null : parseStoredInputs(raw);
      return record === null ? undefined : (await uprightRecords([record]))[0];
    },
    async save(inputs) {
      await putValues(db, [{ store: STORES.calibrations, key: scopeKeyOf(inputs), value: inputs }]);
    },
    async remove(sha256, page, frame = null) {
      await deleteValues(db, [{ store: STORES.calibrations, key: calibrationScopeKey(sha256, page, frame) }]);
    },
  };
}
