/**
 * Helpers for the sync contracts that every client needs, without a validator (no Ajv, no file access), so they
 * run in a browser or a Worker. The shapes are `contracts/schemas/sync-*.schema.json`. The shared vectors are in
 * `contracts/testdata/sync`.
 */

/** A change as `sync-push.schema.json#/$defs/change` describes it. */
export type SyncChange = { kind: string } & Record<string, unknown>;

/** The export document (`sync-export.schema.json`), as far as an importer reads it. */
export interface SyncExport {
  schemaVersion: string;
  kind: "simplate_sync_export";
  accountId: string;
  changes: SyncChange[];
  withheld: { assetSha256: string; reason: "export_denied"; elementCount: number }[];
}

/** Most changes one push may carry. */
export const MAX_PUSH_CHANGES = 50;

/**
 * Turns an export into pushes that rebuild its content as the importing device. Each annotation is made by the
 * importing device, because a push can only make changes as its own device. Everything else is kept, including
 * each `clientOpId`, so importing the same export again on the same device and account stores nothing twice.
 * The order is kept, so a flight is created before its annotations. Push the chunks in order, with
 * `adoption: "approved"`, because an import uploads content that came from outside this account.
 */
export function changesFromExport(document: SyncExport, deviceId: string): SyncChange[][] {
  const changes = document.changes.map((change): SyncChange => {
    if (change.kind !== "annotation") return change;
    return { ...change, annotation: { ...(change["annotation"] as Record<string, unknown>), deviceId } };
  });
  const chunks: SyncChange[][] = [];
  for (let i = 0; i < changes.length; i += MAX_PUSH_CHANGES) chunks.push(changes.slice(i, i + MAX_PUSH_CHANGES));
  return chunks;
}

export type LocateDecision = "restore" | "unresolved";

const SHA256 = /^[a-f0-9]{64}$/;

/**
 * Decides what a located PDF may do for a synced plate. The notes are restored only when the file's SHA-256
 * equals the hash stored with the notes. Any other file, or a hash that is not 64 hex digits, leaves the plate
 * unresolved, and the file is imported on its own. A hash in upper case is read as lower case.
 */
export function locatePdf(expectedSha256: string, candidateSha256: string): LocateDecision {
  const candidate = candidateSha256.toLowerCase();
  return SHA256.test(expectedSha256) && SHA256.test(candidate) && expectedSha256 === candidate ? "restore" : "unresolved";
}
