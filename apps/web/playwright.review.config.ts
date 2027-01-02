import { defineConfig, devices } from "@playwright/test";

/** Renders the review screenshots in docs/reviews/wp3-web/. Run with `npm run review:screens`. */
export default defineConfig({
  testDir: "e2e",
  testMatch: /.*\.review\.ts/,
  timeout: 120_000,
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: "http://localhost:4173", ...devices["Desktop Chrome"], colorScheme: "light" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run build && npm run preview",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env["CI"],
    timeout: 120_000,
  },
});
