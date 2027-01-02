/** Hard limits applied to every untrusted input. Exceeding one rejects the import. */
export const IMPORT_LIMITS = {
  /** Input length in UTF-16 code units. A SimBrief OFP with a full navlog is well under 2 MB. */
  maxInputChars: 4 * 1024 * 1024,
  /** Waypoints kept in one route. */
  maxWaypoints: 2000,
  maxAlternates: 8,
  /** Longest identifier or label kept from a file. */
  maxLabelChars: 64,
  xml: {
    maxDepth: 48,
    maxElements: 100_000,
    maxAttributesPerElement: 32,
    maxNameChars: 128,
  },
  /** Longest SimBrief username or pilot id accepted by the query check. */
  maxSimbriefQueryChars: 64,
} as const;
