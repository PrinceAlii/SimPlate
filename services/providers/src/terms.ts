/**
 * Terms records, one per provider (R15.5, VC-PROV-1). A provider is enabled in a client only after its
 * record exists and lists the checked terms, quota, credentials, attribution and offline rules.
 * Paths are relative to the repository root.
 */
export const TERMS_RECORDS = {
  openfreemap: "docs/providers/openfreemap.md",
  openaip: "docs/providers/openaip.md",
  weather: "docs/providers/weather.md",
  vatsim: "docs/providers/vatsim.md",
  ivao: "docs/providers/ivao.md",
  simbrief: "docs/providers/simbrief.md",
} as const;

export type TermsRecordId = keyof typeof TERMS_RECORDS;
