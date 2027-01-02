-- Fixes from the security review of accounts and sync. The tables of 0002 are kept and extended.

-- A code belongs to one purpose. client is a keyed hash of the requester's rate limit key, kept with the
-- challenge for at most a day and deleted with it. It lets a request count against the requester as well as
-- against the address. Rows from before this migration expire within a day and never verify (the purpose is in
-- the code hash).
ALTER TABLE otp_challenges ADD COLUMN purpose TEXT NOT NULL DEFAULT 'sign_in' CHECK (purpose IN ('sign_in', 'link', 'unlink', 'delete'));
ALTER TABLE otp_challenges ADD COLUMN client TEXT NOT NULL DEFAULT '';
CREATE INDEX otp_by_client ON otp_challenges (client, created_at);

-- A conflict stays visible until a later change names it. resolved_rev is that change's server revision.
ALTER TABLE sync_log ADD COLUMN resolved_rev INTEGER;
