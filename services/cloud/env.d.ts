import type { D1Migration } from "cloudflare:test";
import type * as Main from "./src/index";
import type { Env as AppEnv } from "./src/env";

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof Main;
      durableNamespaces: "PairRelay" | "ProviderGate" | "MatchBudget";
    }
    interface Env extends AppEnv {
      TEST_MIGRATIONS: D1Migration[];
      EXPECTED_ENVIRONMENT: string;
    }
  }
}
