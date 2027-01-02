import { errorMessages } from "@simplate/domain";
import { t } from "../i18n/strings";
import { isQuotaError } from "../storage/idb";

export interface StorageFailure {
  message: string;
  /** True when the browser refused the write because storage is full. Freeing space can fix it. */
  quota: boolean;
}

/** Authored text for a write that failed. A full store says so, and anything else says storage is blocked. */
export function storageFailure(error: unknown): StorageFailure {
  return isQuotaError(error) ? { message: errorMessages.storage_quota_exceeded, quota: true } : { message: t("storage.unavailable"), quota: false };
}
