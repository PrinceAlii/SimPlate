import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./base";
import { CLOUD, fakeCloud } from "./fakeProviders";
import { createFlight, importFlightFile, sampleFile } from "./helpers";

/**
 * Review screenshots of the map pane and the basemap download. The basemap is the synthetic style
 * from fakeProviders.ts, a plain background, so these images show layout, copy and state. They do
 * not show real OpenFreeMap tiles. Run `npm run review:screens -w @simplate/web -- map.review.ts`.
 * Images go to test-results/map-review/ unless REVIEW_OUT names a folder.
 */
const out = process.env["REVIEW_OUT"] ?? fileURLToPath(new URL("../test-results/map-review/", import.meta.url));
mkdirSync(out, { recursive: true });

const mapPane = (page: Page) => page.getByRole("complementary", { name: "Map" });
const shot = (target: Page | Locator, name: string) => target.screenshot({ path: `${out}${name}.png` });
const importOfp = (page: Page) => importFlightFile(page, "ofp.json", sampleFile("simbrief-ofp.synthetic.json"));

async function withService(page: Page) {
  await page.addInitScript((url) => {
    if (localStorage.getItem("simplate.online") === null) localStorage.setItem("simplate.online", JSON.stringify({ serviceUrl: url, weather: null, network: "off" }));
    if (localStorage.getItem("simplate.runways") === null) localStorage.setItem("simplate.runways", JSON.stringify({ "YSSY/34L": { headingDeg: 337, variationDegEast: 12 } }));
  }, CLOUD);
}

test.describe("map pane", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`weather, network and runway wind, ${scheme}`, async ({ page, context }) => {
      await page.emulateMedia({ colorScheme: scheme });
      const cloud = await fakeCloud(context);
      cloud.weather({ reports: { YSSY: { wind: { directionDeg: 340, speedKt: 12, gustKt: 20, reference: "true" } }, YMML: { observedAt: Date.now() - 2 * 3600_000 - 5 * 60_000 }, YMAV: null } });
      await withService(page);
      await importOfp(page);
      await mapPane(page).getByRole("radio", { name: "VATSIM" }).check();
      await expect(mapPane(page).getByRole("region", { name: "VATSIM" })).toContainText("3 pilots");
      await expect(mapPane(page).locator(".map-stage")).toHaveAttribute("data-basemap", "ready");
      await shot(page, `workspace-${scheme}`);
      await shot(mapPane(page), `map-pane-${scheme}`);
    });
  }

  test("narrow window", async ({ page, context }) => {
    await page.setViewportSize({ width: 800, height: 600 });
    const cloud = await fakeCloud(context);
    cloud.weather({ reports: { YMAV: null } });
    await withService(page);
    await importOfp(page);
    await expect(mapPane(page).locator(".map-stage")).toHaveAttribute("data-basemap", "ready");
    await shot(page, "narrow-800x600");
  });

  test("no service address", async ({ page }) => {
    await importOfp(page);
    await expect(mapPane(page).getByText("Service address not set")).toBeVisible();
    await shot(mapPane(page), "map-pane-not-configured");
    await mapPane(page).getByRole("button", { name: "Set address" }).click();
    const dialog = page.getByRole("dialog", { name: "Online data" });
    await dialog.getByLabel("Service address").fill("http://cloud.simplate.test");
    await dialog.getByRole("button", { name: "Save" }).click();
    await shot(dialog, "online-dialog-error");
  });

  test("feed failing, with a retained report", async ({ page, context }) => {
    const cloud = await fakeCloud(context);
    await withService(page);
    await importOfp(page);
    await expect(mapPane(page).getByText("160°T 12 kt").first()).toBeVisible();
    cloud.weather({ status: 503 });
    await page.reload();
    await expect(mapPane(page).getByText("Not updating").first()).toBeVisible();
    await shot(mapPane(page), "map-pane-feed-failed");
  });

  test("basemap unavailable and no route positions", async ({ page, openFreeMap }) => {
    openFreeMap.fail(true);
    await importOfp(page);
    await expect(mapPane(page).getByText("Basemap unavailable")).toBeVisible();
    await shot(mapPane(page), "map-pane-basemap-unavailable");
    await page.getByRole("button", { name: "Flights" }).click();
    await page.evaluate(() => indexedDB.deleteDatabase("simplate-web"));
    await createFlight(page, "YPAD", "YPPH", "YPKG");
    await expect(mapPane(page).getByText("No route positions in this flight")).toBeVisible();
    await shot(mapPane(page), "map-pane-no-positions");
  });
});

test.describe("basemap download", () => {
  test("estimate, progress-free ready state and a failure", async ({ page, openFreeMap }) => {
    await importOfp(page);
    await expect(mapPane(page).locator(".map-stage")).toHaveAttribute("data-basemap", "ready");
    await page.locator(".readout-button").click();
    const dialog = page.getByRole("dialog", { name: "Offline storage" });
    await shot(dialog, "storage-basemap-estimate");
    openFreeMap.fail(true);
    await dialog.getByRole("button", { name: "Download basemap" }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await shot(dialog, "storage-basemap-failed");
    openFreeMap.fail(false);
    await dialog.getByRole("button", { name: "Download basemap" }).click();
    await expect(dialog.getByText("Ready", { exact: true })).toBeVisible({ timeout: 60_000 });
    await shot(dialog, "storage-basemap-ready");
    await page.keyboard.press("Escape");
    await shot(page.locator("header.flight-header"), "header-basemap-ready");
  });
});
