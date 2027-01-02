-- Accounts and sync (tasks 6.6 to 6.9). D1 is still to be validated (DR-0008).
-- Every row a user owns carries account_id and cascades from accounts, so deleting the account row deletes
-- everything the user stored. otp_challenges belongs to an address, not an account. It expires within a day.
-- asset_rights is filled by catalog ingestion (task 7.5). It holds no user data.

CREATE TABLE accounts (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  -- Head of the account's change log. Every stored change takes the next value.
  sync_rev INTEGER NOT NULL DEFAULT 0,
  -- Bytes of change bodies still stored.
  bytes_used INTEGER NOT NULL DEFAULT 0
) STRICT;

-- One identity per method per account. The subject is the VATSIM CID, or the email address in lower case.
CREATE TABLE identities (
  method TEXT NOT NULL CHECK (method IN ('vatsim_connect', 'email_otp')),
  subject TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (method, subject),
  UNIQUE (account_id, method)
) STRICT;

CREATE TABLE devices (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  name TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (account_id, device_id)
) STRICT;

-- Only the SHA-256 of a session token is stored.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY (account_id, device_id) REFERENCES devices (account_id, device_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX sessions_by_device ON sessions (account_id, device_id);

-- Only a keyed hash of each code is stored.
CREATE TABLE otp_challenges (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX otp_by_email ON otp_challenges (email, created_at);
CREATE INDEX otp_by_time ON otp_challenges (created_at);

-- A statement that inserts NULL here fails the whole batch. Writers use it to detect a concurrent write.
CREATE TABLE sync_guard (ok INTEGER NOT NULL) STRICT;

CREATE TABLE flights (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  flight_id TEXT NOT NULL,
  created_rev INTEGER NOT NULL,
  updated_rev INTEGER NOT NULL,
  -- A deleted flight stays as a marker. Its content is gone.
  deleted_rev INTEGER,
  PRIMARY KEY (account_id, flight_id)
) STRICT;

-- Every revision of a document field (title, route, pins, notes) and of a choice. The highest rev is current.
CREATE TABLE flight_versions (
  account_id TEXT NOT NULL,
  flight_id TEXT NOT NULL,
  field TEXT NOT NULL CHECK (field IN ('title', 'route', 'pins', 'notes', 'departureRunway', 'departureProcedure', 'arrivalRunway', 'arrivalProcedure', 'approach')),
  rev INTEGER NOT NULL,
  value TEXT NOT NULL,
  device_id TEXT NOT NULL,
  at TEXT NOT NULL,
  server_rev INTEGER NOT NULL,
  restored_from_rev INTEGER,
  PRIMARY KEY (account_id, flight_id, field, rev),
  FOREIGN KEY (account_id, flight_id) REFERENCES flights (account_id, flight_id) ON DELETE CASCADE
) STRICT;

-- One row per annotation element. doc is the annotation operation that created it with its current element.
-- A removed element keeps only its row (doc is NULL), so a later update or re-add of the id has no effect.
CREATE TABLE annotation_elements (
  account_id TEXT NOT NULL,
  element_id TEXT NOT NULL,
  flight_id TEXT NOT NULL,
  asset_sha256 TEXT NOT NULL,
  edition TEXT NOT NULL,
  doc TEXT,
  created_rev INTEGER NOT NULL,
  updated_rev INTEGER NOT NULL,
  deleted_rev INTEGER,
  PRIMARY KEY (account_id, element_id),
  FOREIGN KEY (account_id, flight_id) REFERENCES flights (account_id, flight_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX annotation_plates ON annotation_elements (account_id, flight_id, asset_sha256, edition);

-- The ordered log of stored changes. body is NULL when the change has no effect or its content was deleted.
CREATE TABLE sync_log (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  server_rev INTEGER NOT NULL,
  device_id TEXT NOT NULL,
  client_op_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  flight_id TEXT NOT NULL,
  field TEXT,
  target_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('applied', 'ignored', 'conflict')),
  reason TEXT,
  applied_rev INTEGER,
  body TEXT,
  size INTEGER NOT NULL,
  PRIMARY KEY (account_id, server_rev),
  UNIQUE (account_id, device_id, client_op_id)
) STRICT;
CREATE INDEX sync_log_by_flight ON sync_log (account_id, flight_id);
CREATE INDEX sync_log_by_target ON sync_log (account_id, target_id);

-- Export rights for assets the catalog has reviewed. An asset with no row is a private import.
CREATE TABLE asset_rights (
  asset_sha256 TEXT PRIMARY KEY NOT NULL,
  export TEXT NOT NULL CHECK (export IN ('allow', 'deny')),
  reviewed_on TEXT NOT NULL
) STRICT;
