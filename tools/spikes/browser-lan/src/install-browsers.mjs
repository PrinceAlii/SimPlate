// Downloads the Playwright test engines (Chromium, Firefox, WebKit) into this
// package's node_modules, so nothing is written outside the repository.
// Run with: npm run browsers:install
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const cli = join(dirname(require.resolve("playwright/package.json")), "cli.js");
const engines = process.argv.slice(2);

const result = spawnSync(
  process.execPath,
  [cli, "install", ...(engines.length > 0 ? engines : ["chromium", "firefox", "webkit"])],
  { stdio: "inherit", env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: "0" } },
);
process.exit(result.status ?? 1);
