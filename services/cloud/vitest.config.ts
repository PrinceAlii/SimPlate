import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const environments = ["dev", "staging", "production"] as const;
const migrations = await readD1Migrations(fileURLToPath(new URL("./migrations", import.meta.url)));

// One Worker project per Wrangler environment. Each runs the same tests in
// workerd (via Miniflare) against that environment's own bindings.
const workerProjects = environments.map((environment) => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc", environment },
      miniflare: { bindings: { TEST_MIGRATIONS: migrations, EXPECTED_ENVIRONMENT: environment } },
    }),
  ],
  test: { name: `worker-${environment}`, include: ["test/worker/**/*.test.ts"] },
}));

export default defineConfig({
  test: {
    projects: [
      ...workerProjects,
      { test: { name: "config", environment: "node", include: ["test/config/**/*.test.ts"] } },
    ],
  },
});
