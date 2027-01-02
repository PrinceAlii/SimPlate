/**
 * Limits for emailed one-time codes: 8 digits, 5 tries per code, and the start limits below. A request counts
 * against the client that made it and against the address it names, so one client cannot use up an address's
 * allowance for everybody else, or the allowance of every address.
 */
export const OTP = {
  digits: 8,
  ttlMs: 10 * 60_000,
  maxAttempts: 5,
  /** Codes one client may have sent to one address in `startWindowMs`. */
  startsPerEmail: 3,
  /** Codes to one address in `startWindowMs`, from all clients together. The cap on mail to one inbox. */
  startsPerEmailAllClients: 6,
  startWindowMs: 15 * 60_000,
  /** Codes one client may request in a day, whatever the addresses. */
  startsPerClientPerDay: 20,
  /** Codes for all addresses and clients together in a day. The cost cap. */
  startsPerDay: 500,
  retentionMs: 24 * 60 * 60_000,
} as const;
