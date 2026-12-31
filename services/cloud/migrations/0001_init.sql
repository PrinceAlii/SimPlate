-- Stub. Catalog, account and sync tables arrive with WP6 to WP8 (DR-0008).
CREATE TABLE schema_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
) STRICT;

INSERT INTO schema_meta (key, value) VALUES ('migration_stub', '1');
