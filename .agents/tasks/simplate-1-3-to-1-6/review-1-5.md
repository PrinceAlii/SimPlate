# Review 1.5: Cloudflare skeleton

Verdict: APPROVED. No blockers.

Scope: nothing is committed, so the diff is empty and I read the files listed in results-1-5.md directly. I compared `git status --porcelain` with baseline-status.txt. The new entries are `apps/`, `services/` and `tools/`. All are untracked, and `git diff --cached` is empty. Recorded runs were read, not re-run (npm-test-1-5.log: contracts 80, cloud 32, fixtures 36 passed, exit 0; typecheck-1-5.log clean).

## Evidence against the requirements
- **Worker and health route:** `services/cloud/src/index.ts:10-16` serves `/health` for GET and HEAD, returns 405 with `allow` for other methods, and 404 with an empty body for other paths. `src/health.ts` returns 503 when the DB probe fails and puts no error detail in the body.
- **Durable Object:** `PairRelay` is exported in `src/index.ts:5` and defined in `src/relay.ts`. It is a stub that returns 501 and stores nothing. It is bound as `PAIR_RELAY` in each environment, with a `new_sqlite_classes` migration in `wrangler.jsonc` (lines 28-29, 43-44, 58-59). The Worker has no route to it, so no unauthenticated request can create relay objects.
- **D1 migration:** `migrations/0001_init.sql` exists. `migrations_dir` is set in every environment, and the worker test applies the real file.
- **Environment separation:** The top level has no bindings. Each of dev, staging and production declares its own worker name, D1 database name, D1 id, R2 bucket and `ENVIRONMENT` var. Binding names are the same in every environment, which is the intended Wrangler pattern, and no resource is shared. `test/config/environments.test.ts` checks distinctness through `unstable_readConfig`. The same worker tests run in three Vitest projects, one per environment, each with its own bindings.
- **No secrets or account id:** A grep of the package found no `account_id`, token or secret values. The only hit is a comment saying to use `wrangler secret put`. `.dev.vars*` and `.env` are in `.gitignore`. `node_modules` and `.wrangler` are ignored (checked with `git check-ignore`). The `database_id` values are all-zero placeholders, and DR-0014 and the matrix say so.
- **No simbridge import:** A grep of `src` and the worker tests found no match, and a test enforces it.
- **Local verification offline:** Vitest with `@cloudflare/vitest-plugin` ran 32 tests in workerd, and a one-off `wrangler dev --local` run is recorded. Neither needs credentials.
- **Claims match what ran:**
  - `ACCEPTANCE_MATRIX.md` marks VC-CLOUD-1 "passed (local only)" and VC-CLOUD-2 "passed (static)". It marks VC-CLOUD-3 (remote deploy) "pending", with missing credentials named.
  - `tasks.md` item 1.5 says "local part" and "Remote deploy pending credentials".
  - The `wrangler dev` run is described as a one-off outside the suite.
- **Decision record:** `docs/decisions/DR-0014` has context, options, evidence with versions, decision and change trigger. The `docs/decisions/README.md` row is present.
- **UI and copy rules:** No user-facing surface changed. `/health` is operator JSON, and the empty 404, 405 and 501 bodies add no copy. The result file records why no rendered review applies. That is reasonable.

## Non-blocking note (no action required)
`docs/STATUS.md:5` still lists the cloud skeleton as open. This understates progress and does not overclaim.
