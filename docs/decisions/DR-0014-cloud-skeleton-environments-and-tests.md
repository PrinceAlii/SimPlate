# DR-0014 Cloudflare skeleton: environments and local tests
Status: accepted (2026-12-31)
## Context
Requirement R1.6 and design section 5 call for `dev`, `staging` and `production` as separate Wrangler environments with separate D1, R2, Durable Object namespaces and secrets. Cloudflare code must not depend on `apps/simbridge`. No Cloudflare account credentials exist on the dev machine, so nothing can be deployed or checked remotely. Task 1.5 needs a Worker health route test that runs offline.
## Options
Environment separation:
1. Top-level bindings shared, environments override some of them.
2. Top level has no bindings. Each environment declares its own worker name, D1 database, R2 bucket and Durable Object migrations.
Local test runner:
1. `wrangler dev` plus HTTP calls in a script.
2. Vitest with `@cloudflare/vitest-plugin` (successor to the deprecated `@cloudflare/vitest-pool-workers`), running tests in workerd through Miniflare.
3. Plain Node tests with hand-made fakes for D1 and Durable Objects.
## Evidence
macOS 27.2.1 arm64, Node 24.22.2, npm 11.19.1, wrangler 4.177.0, miniflare 5.20261217.1, workerd 1.20261217.1, vitest 4.1.12, @cloudflare/vitest-plugin 1.13.2. 2026-12-31.
- Option 2 for tests runs offline. `@cloudflare/vitest-pool-workers` 0.23.0 installed first and npm printed a deprecation notice naming the plugin as its replacement, so the plugin is used. Wrangler 4.177.0 and the plugin both depend on miniflare 5.20261217.1.
- The plugin needs vitest 4. The repo root still resolves vitest 2.1.9 for `packages/contracts-ts` and `tools/fixtures`. npm nests vitest 4.1.12 under `services/cloud`, but the plugin's worker code resolves `@vitest/mocker` from the repo root and failed with `getById is not a function` against 2.1.9. Declaring `@vitest/mocker` 4.1.12 as a dev dependency of `services/cloud` places the matching copy beside it and the runs pass.
- One Vitest project per environment (`worker-dev`, `worker-staging`, `worker-production`) runs the same tests against that environment's resolved bindings. A `config` project resolves `wrangler.jsonc` with wrangler's `unstable_readConfig` and checks the separation.
- `wrangler dev --env dev --local` started and served `/health` with HTTP 200 and the expected body. It is not part of the automated suite.
## Decision
- Environment option 2. Wrangler does not inherit bindings between environments, and a top level with none means `wrangler deploy` without `--env` reaches no data. Each environment has its own worker script name (`simplate-cloud-<env>`), which also gives it its own Durable Object namespace. Binding names (`DB`, `PACKS`, `PAIR_RELAY`) are the same in every environment. Only `ENVIRONMENT` is a plain variable. Secrets are set with `wrangler secret put --env <name>` and do not appear in the repo. A test fails on token-like text, `.dev.vars` or `.env` files in the package.
- D1 `database_id` values in `wrangler.jsonc` are distinct placeholders (`00000000-0000-4000-8000-00000000000n`). They are replaced when `wrangler d1 create --env <name>` runs with credentials. Until then no remote deploy can succeed, which is the intended state.
- Test option 2. D1 is exercised with the real migration file, applied through `applyD1Migrations`.
- Provider-specific code stays behind a port: route code calls `DatabaseProbe` (`src/ports.ts`) and `src/adapters/d1.ts` binds it to D1. `PairRelay` is a stub that answers 501 and stores nothing. The Worker has no route to it yet, so an unauthenticated request cannot create relay objects.
- `/health` returns operator-facing JSON with the service name, the environment name and one database check. It carries no user content and no error detail. It is not a pilot-facing surface.
## Change trigger
The plugin or Wrangler drops support for the installed workerd, the root test runner moves to vitest 4 (then remove the `@vitest/mocker` pin), or remote deployment shows a binding that local runs hid. DR-0008 may replace D1 with Hyperdrive and Postgres, which changes the `DB` binding and the `d1.ts` adapter only.
