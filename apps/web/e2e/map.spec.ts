import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./base";
import { CLOUD, fakeCloud, type CloudFake } from "./fakeProviders";
import { createFlight, importFlightFile, sampleFile } from "./helpers";

type AxePage = ConstructorParameters<typeof AxeBuilder>[0]["page"];

const mapPane = (page: Page) => page.getByRole("complementary", { name: "Map" });
const stage = (page: Page) => mapPane(page).locator(".map-stage");
const airport = (page: Page, icao: string) => mapPane(page).locator(".airport-row", { hasText: icao }).first();
const ATTRIBUTION = "OpenFreeMap © OpenMapTiles Data from OpenStreetMap";

/** Starts every page with a service address, as a build with one would. Only the first load writes it. */
async function withService(page: Page) {
  await page.addInitScript((url) => {
    if (localStorage.getItem("simplate.online") === null) localStorage.setItem("simplate.online", JSON.stringify({ serviceUrl: url, weather: null, network: "off" }));
  }, CLOUD);
}

const importOfp = (page: Page) => importFlightFile(page, "ofp.json", sampleFile("simbrief-ofp.synthetic.json"));

test.describe("route and basemap", () => {
  test("draws the route and the airports that the flight has positions for", async ({ page }) => {
    await importOfp(page);
    await expect(stage(page)).toHaveAttribute("data-basemap", "ready");
    await expect(mapPane(page).locator(".airport-marker")).toHaveText(["YSSY", "YMML"]);
    await expect(airport(page, "YMAV")).toContainText("Not on map");
    await expect(airport(page, "YSSY")).not.toContainText("Not on map");
    // The map has no status to report while the basemap is fine.
    await expect(mapPane(page).locator(".map-statuses")).toHaveCount(0);
  });

  test("shows the provider's attribution in full, with each source linked", async ({ page }) => {
    await importOfp(page);
    const attribution = mapPane(page).locator(".map-attribution");
    await expect(attribution).toHaveText(ATTRIBUTION);
    await expect(attribution.getByRole("link")).toHaveText(["OpenFreeMap", "© OpenMapTiles", "OpenStreetMap"]);
    await expect(attribution.getByRole("link", { name: "OpenStreetMap" })).toHaveAttribute("href", "https://www.openstreetmap.org/copyright");
    await expect(attribution.getByRole("link", { name: "OpenStreetMap" })).toHaveAttribute("rel", /noopener/);
  });

  test("a flight with airports only says it has no route positions and draws nothing", async ({ page }) => {
    await createFlight(page, "YPAD", "YPPH", "YPKG");
    await expect(mapPane(page).locator(".map-statuses")).toContainText("No route positions in this flight");
    await expect(mapPane(page).locator(".airport-marker")).toHaveCount(0);
    await expect(mapPane(page).getByText("Not on map")).toHaveCount(3);
    await expect(mapPane(page).getByRole("button", { name: "Fit route" })).toHaveCount(0);
  });

  test("asks only OpenFreeMap for the style and its files", async ({ page, openFreeMap }) => {
    await importOfp(page);
    await expect(stage(page)).toHaveAttribute("data-basemap", "ready");
    expect(openFreeMap.requests[0]).toBe("https://tiles.openfreemap.org/styles/liberty");
    expect(openFreeMap.requests.every((url) => url.startsWith("https://tiles.openfreemap.org/"))).toBe(true);
  });

  test("keeps the route and labels the basemap unavailable when it cannot load, then recovers", async ({ page, openFreeMap }) => {
    openFreeMap.fail(true);
    await importOfp(page);
    await expect(stage(page)).toHaveAttribute("data-basemap", "unavailable");
    await expect(mapPane(page).locator(".map-statuses")).toContainText("Basemap unavailable");
    // The route is still there, and the provider's attribution is not shown for a basemap that is not drawn.
    await expect(mapPane(page).locator(".airport-marker")).toHaveCount(2);
    await expect(mapPane(page).locator(".map-attribution")).toHaveCount(0);

    openFreeMap.fail(false);
    await mapPane(page).getByRole("button", { name: "Retry basemap" }).click();
    await expect(stage(page)).toHaveAttribute("data-basemap", "ready");
    await expect(mapPane(page).locator(".map-attribution")).toHaveText(ATTRIBUTION);
    await expect(mapPane(page).locator(".map-statuses")).toHaveCount(0);
  });

  test("says the basemap is unavailable offline, and loads it when the connection returns", async ({ page, context, openFreeMap }) => {
    // The map engine is fetched while online. The flight is then opened again with no connection.
    await importOfp(page);
    await expect(stage(page)).toHaveAttribute("data-basemap", "ready");
    await page.getByRole("button", { name: "Flights" }).click();
    await context.setOffline(true);
    openFreeMap.fail(true);
    await page.getByRole("button", { name: "Resume YSSY to YMML" }).click();
    await expect(mapPane(page).locator(".map-statuses")).toContainText("Basemap unavailable offline");
    await expect(mapPane(page).locator(".airport-marker")).toHaveCount(2);
    await expect(mapPane(page).locator(".map-attribution")).toHaveCount(0);
    openFreeMap.fail(false);
    await context.setOffline(false);
    await expect(stage(page)).toHaveAttribute("data-basemap", "ready");
    await expect(mapPane(page).locator(".map-statuses")).toHaveCount(0);
  });

  test("keeps the route list when the map engine cannot be fetched", async ({ page }) => {
    await page.route(/\/assets\/MapView-[^/]*\.js/, (route) => route.abort("connectionrefused"));
    await importOfp(page);
    await expect(mapPane(page).getByText("The map could not load")).toBeVisible();
    await expect(mapPane(page).getByRole("button", { name: "Reload" })).toBeVisible();
    await expect(airport(page, "YSSY")).toBeVisible();
    await expect(mapPane(page).locator(".map-attribution")).toHaveCount(0);
  });

  test("the map stays beside an open plate", async ({ page }) => {
    await importOfp(page);
    await expect(mapPane(page)).toBeVisible();
    await expect(page.getByRole("separator", { name: "Resize map" })).toBeVisible();
  });
});

test.describe("online data", () => {
  test("is off and says so when no service address is set, and sends nothing", async ({ page, context }) => {
    const cloud = await fakeCloud(context);
    await importOfp(page);
    await expect(mapPane(page).getByText("Service address not set")).toBeVisible();
    await expect(mapPane(page).getByRole("checkbox", { name: "Weather" })).toBeDisabled();
    await expect(mapPane(page).getByRole("radio", { name: "VATSIM" })).toBeDisabled();
    await expect(mapPane(page).getByRole("radio", { name: "IVAO" })).toBeDisabled();
    await expect(mapPane(page).getByRole("radio", { name: "Off" })).toBeChecked();
    await page.waitForTimeout(500);
    expect(cloud.requests).toEqual([]);
  });

  test("takes a service address, checks it, keeps it, and then asks for the route's airports", async ({ page, context }) => {
    const cloud = await fakeCloud(context);
    await importOfp(page);
    await mapPane(page).getByRole("button", { name: "Set address" }).click();
    const dialog = page.getByRole("dialog", { name: "Online data" });
    await expect(dialog).toContainText("The airport codes of this flight are sent to this address to fetch weather.");
    await dialog.getByLabel("Service address").fill("http://cloud.simplate.test");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("The address must start with https://.");
    await dialog.getByLabel("Service address").fill("https://user:pw@cloud.simplate.test");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Use an address without a user name, query or fragment.");
    expect(cloud.requests).toEqual([]);

    await dialog.getByLabel("Service address").fill(`${CLOUD}/`);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(mapPane(page).getByRole("checkbox", { name: "Weather" })).toBeChecked();
    await expect(mapPane(page).getByRole("radio", { name: "VATSIM" })).toBeEnabled();
    await expect.poll(() => cloud.requests.length).toBeGreaterThan(0);
    expect(cloud.requests[0]).toBe("/v1/providers/weather/metar?ids=YSSY,YMML,YMAV");

    // It is kept on this device.
    await page.reload();
    await expect(mapPane(page).getByRole("checkbox", { name: "Weather" })).toBeChecked();
    await mapPane(page).getByRole("button", { name: "Online data" }).click();
    await expect(page.getByLabel("Service address")).toHaveValue(CLOUD);
    await page.getByRole("button", { name: "Remove address" }).click();
    await expect(mapPane(page).getByText("Service address not set")).toBeVisible();
  });
});

test.describe("weather", () => {
  let cloud: CloudFake;
  test.beforeEach(async ({ page, context }) => {
    cloud = await fakeCloud(context);
    await withService(page);
  });

  test("shows the report with its source, observation time and age, and the raw text as text", async ({ page }) => {
    cloud.weather({ reports: { YMAV: null } });
    await importOfp(page);
    const row = airport(page, "YSSY");
    await expect(row).toContainText("160°T 12 kt");
    await expect(row).toContainText("21 °C");
    await expect(row).toContainText("1019 hPa");
    await expect(row).toContainText("Source Aviation Weather Center");
    await expect(row).toContainText(/\d{4}Z/);
    await expect(row).toContainText("8 minutes old");
    await expect(row.getByText("Stale")).toHaveCount(0);
    await expect(row.getByLabel("METAR text")).toHaveText("METAR YSSY 050130Z 16012KT 9999 SCT035 21/14 Q1019");
    await expect(airport(page, "YMAV")).toContainText("No METAR available");
  });

  test("marks an old report stale and keeps it, with the reason, when the service fails", async ({ page }) => {
    await page.clock.install();
    cloud.weather({ reports: { YSSY: { observedAt: Date.now() - 2 * 3600_000 - 5 * 60_000 } } });
    await importOfp(page);
    const row = airport(page, "YSSY");
    await expect(row).toContainText("2 h 5 min old");
    await expect(row.getByText("Stale")).toBeVisible();

    cloud.weather({ status: 503 });
    await page.clock.fastForward("05:10");
    await expect(row).toContainText("Not updating: the service has no data right now");
    await expect(row).toContainText("160°T 12 kt");
    await expect(row.getByText("Stale")).toBeVisible();

    cloud.weather({ status: 429, retryAfter: 30 });
    await page.clock.fastForward("05:10");
    await expect(row).toContainText("Not updating: the service is busy");
    await expect(row).toContainText("160°T 12 kt");
  });

  test("keeps the last report after a reload with the service down, and says why it is not updating", async ({ page }) => {
    await importOfp(page);
    await expect(airport(page, "YSSY")).toContainText("160°T 12 kt");
    cloud.weather({ status: 503 });
    await page.reload();
    await expect(airport(page, "YSSY")).toContainText("160°T 12 kt");
    await expect(airport(page, "YSSY")).toContainText("Not updating: the service has no data right now");
  });

  test("names a failure when there is no report to keep", async ({ page }) => {
    cloud.weather({ status: 503 });
    await importOfp(page);
    await expect(airport(page, "YMML")).toContainText("Weather unavailable");
    await expect(airport(page, "YMML")).toContainText("Not updating: the service has no data right now");
  });

  test("keeps the report while the device is offline and updates again when it is back", async ({ page, context }) => {
    await importOfp(page);
    const row = airport(page, "YSSY");
    await expect(row).toContainText("160°T 12 kt");
    const before = cloud.requests.length;
    await context.setOffline(true);
    await expect(row).toContainText("Not updating: this device is offline");
    await expect(row).toContainText("160°T 12 kt");
    await context.setOffline(false);
    await expect(row).not.toContainText("Not updating");
    expect(cloud.requests.length).toBeGreaterThan(before);
  });

  test("can be switched off, and then asks for nothing", async ({ page }) => {
    await importOfp(page);
    await expect(airport(page, "YSSY")).toContainText("160°T 12 kt");
    await mapPane(page).getByRole("checkbox", { name: "Weather" }).uncheck();
    await expect(airport(page, "YSSY")).not.toContainText("160°T");
    const count = cloud.requests.length;
    await page.reload();
    await page.waitForTimeout(400);
    await expect(mapPane(page).getByRole("checkbox", { name: "Weather" })).not.toBeChecked();
    expect(cloud.requests.length).toBe(count);
  });

  test("computes runway wind only from a heading and variation that the pilot entered", async ({ page }) => {
    cloud.weather({ reports: { YSSY: { wind: { directionDeg: 340, speedKt: 12, gustKt: 20, reference: "true" } } } });
    await importOfp(page);
    const row = airport(page, "YSSY");
    await expect(row.getByText("Runway 34L")).toBeVisible();
    // The flight names runway 34L. Without a heading and a variation there is no component.
    await expect(row).not.toContainText("Headwind");
    await row.getByRole("button", { name: "Set heading for runway 34L at YSSY" }).click();
    await row.getByLabel("Heading (magnetic)").fill("400");
    await row.getByRole("button", { name: "Save heading" }).click();
    await expect(row.getByRole("alert")).toHaveText("Enter a heading from 1 to 360.");
    await row.getByLabel("Heading (magnetic)").fill("337");
    await row.getByRole("button", { name: "Save heading" }).click();
    await expect(row.getByRole("alert")).toHaveText("Enter a variation from 0 to 180.");
    await row.getByRole("textbox", { name: "Variation" }).fill("12");
    await row.getByRole("button", { name: "Save heading" }).click();

    // 337 magnetic and 12 east is 349 true. A 340 true wind is 9 degrees left of the nose.
    await expect(row).toContainText("Headwind 12 kt, Crosswind 2 kt from the left");
    await expect(row).toContainText("Gusts: Headwind 20 kt, Crosswind 3 kt from the left");
    await expect(row).toContainText("Heading 337° magnetic, variation 12° E, entered by you");

    await page.reload();
    await expect(airport(page, "YSSY")).toContainText("Headwind 12 kt, Crosswind 2 kt from the left");

    await airport(page, "YSSY").getByRole("button", { name: "Edit heading for runway 34L at YSSY" }).click();
    await airport(page, "YSSY").getByRole("button", { name: "Remove heading" }).click();
    await expect(airport(page, "YSSY")).not.toContainText("Headwind");
  });

  test("gives no runway components for a variable wind", async ({ page }) => {
    cloud.weather({ reports: { YSSY: { wind: { directionDeg: null, speedKt: 4, gustKt: null, reference: "true" } } } });
    await page.addInitScript(() => {
      if (localStorage.getItem("simplate.runways") === null) localStorage.setItem("simplate.runways", JSON.stringify({ "YSSY/34L": { headingDeg: 337, variationDegEast: -12 } }));
    });
    await importOfp(page);
    await expect(airport(page, "YSSY")).toContainText("Variable 4 kt");
    await expect(airport(page, "YSSY")).toContainText("Wind variable. No runway components.");
    await expect(airport(page, "YSSY")).toContainText("variation 12° W");
  });
});

test.describe("network", () => {
  let cloud: CloudFake;
  test.beforeEach(async ({ page, context }) => {
    cloud = await fakeCloud(context);
    await withService(page);
  });

  test("shows one selected network with its name, counts and age, and switches without mixing", async ({ page }) => {
    await importOfp(page);
    const network = mapPane(page).getByRole("radiogroup", { name: "Network" });
    await expect(network.getByRole("radio", { name: "Off" })).toBeChecked();
    await expect(mapPane(page).locator(".map-chip")).toHaveCount(0);

    await network.getByRole("radio", { name: "VATSIM" }).check();
    await expect(mapPane(page).locator(".map-chip")).toHaveText("VATSIM");
    const status = mapPane(page).getByRole("region", { name: "VATSIM" });
    await expect(status).toContainText("3 pilots, 2 ATC");
    await expect(status).toContainText(/Updated \d+ seconds? ago/);
    // Controllers are listed when their callsign starts with a route airport's code.
    await expect(status.getByText("YSSY_TWR")).toBeVisible();
    await expect(status).toContainText("120.500 MHz");
    await expect(status.getByText("YBBB_CTR")).toHaveCount(0);
    expect(cloud.requests.filter((r) => r.includes("/network/"))).toEqual(["/v1/providers/network/vatsim"]);

    await network.getByRole("radio", { name: "IVAO" }).check();
    await expect(mapPane(page).locator(".map-chip")).toHaveText("IVAO");
    await expect(mapPane(page).getByRole("region", { name: "IVAO" })).toContainText("3 pilots, 2 ATC");
    await expect(mapPane(page).getByRole("region", { name: "VATSIM" })).toHaveCount(0);
    expect(cloud.requests.filter((r) => r.includes("/network/"))).toEqual(["/v1/providers/network/vatsim", "/v1/providers/network/ivao"]);

    await network.getByRole("radio", { name: "Off" }).check();
    await expect(mapPane(page).locator(".map-chip")).toHaveCount(0);
    await expect(mapPane(page).getByRole("region", { name: "IVAO" })).toHaveCount(0);
  });

  test("polls only while a network is selected", async ({ page }) => {
    await page.clock.install();
    await importOfp(page);
    await mapPane(page).getByRole("radio", { name: "VATSIM" }).check();
    await expect(mapPane(page).getByRole("region", { name: "VATSIM" })).toContainText("3 pilots");
    const count = () => cloud.requests.filter((r) => r.includes("/network/")).length;
    await page.clock.fastForward("00:32");
    await expect.poll(count).toBeGreaterThanOrEqual(2);
    await mapPane(page).getByRole("radio", { name: "Off" }).check();
    const after = count();
    await page.clock.fastForward("01:00");
    await page.waitForTimeout(300);
    expect(count()).toBe(after);
  });

  test("hides traffic that is too old and shows the layer as unavailable", async ({ page }) => {
    cloud.network({ feedAgeSeconds: 200 });
    await importOfp(page);
    await mapPane(page).getByRole("radio", { name: "VATSIM" }).check();
    const status = mapPane(page).getByRole("region", { name: "VATSIM" });
    await expect(status).toContainText("VATSIM unavailable");
    await expect(status).toContainText("Data is 3 minutes old and hidden");
    await expect(status).not.toContainText("pilots");
    await expect(status.getByText("YSSY_TWR")).toHaveCount(0);
    await expect(mapPane(page).locator(".map-chip")).toHaveText("VATSIM unavailable");
  });

  test("hides traffic once the feed has gone stale while the service keeps failing", async ({ page }) => {
    await page.clock.install();
    await importOfp(page);
    await mapPane(page).getByRole("radio", { name: "VATSIM" }).check();
    const status = mapPane(page).getByRole("region", { name: "VATSIM" });
    await expect(status).toContainText("3 pilots, 2 ATC");
    cloud.network({ status: 503 });
    await page.clock.fastForward("03:10");
    await expect(status).toContainText("VATSIM unavailable");
    await expect(status).toContainText("old and hidden");
    await expect(status).not.toContainText("3 pilots");
  });

  test("keeps the selection after a reload", async ({ page }) => {
    await importOfp(page);
    await mapPane(page).getByRole("radio", { name: "IVAO" }).check();
    await expect(mapPane(page).locator(".map-chip")).toHaveText("IVAO");
    await page.reload();
    await expect(mapPane(page).getByRole("radio", { name: "IVAO" })).toBeChecked();
    await expect(mapPane(page).getByRole("region", { name: "IVAO" })).toContainText("3 pilots");
  });

  test("says a device that is offline cannot load the network", async ({ page, context }) => {
    await importOfp(page);
    await expect(stage(page)).toHaveAttribute("data-basemap", "ready");
    await context.setOffline(true);
    await mapPane(page).getByRole("radio", { name: "VATSIM" }).check();
    await expect(mapPane(page).getByRole("region", { name: "VATSIM" })).toContainText("VATSIM unavailable");
    await expect(mapPane(page).getByRole("region", { name: "VATSIM" })).toContainText("Offline");
  });
});

test.describe("offline basemap download", () => {
  async function openStorage(page: Page) {
    await page.locator(".readout-button").click();
    const dialog = page.getByRole("dialog", { name: "Offline storage" });
    await expect(dialog).toBeVisible();
    return dialog;
  }

  test("downloads a basemap for the route within the provider's limits and keeps it apart from the charts", async ({ page, openFreeMap }) => {
    await importOfp(page);
    await expect(stage(page)).toHaveAttribute("data-basemap", "ready");
    const dialog = await openStorage(page);
    const section = dialog.getByRole("region", { name: "Basemap" });
    await expect(section).toContainText("Not downloaded");
    await expect(section).toContainText(/Zoom 0 to \d+, [\d,]+ tiles, up to 50 MB/);
    // Nothing is requested until the pilot asks.
    const before = openFreeMap.requests.length;
    await section.getByRole("button", { name: "Download basemap" }).click();
    await expect(section.getByText("Ready", { exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(section).toContainText(/Zoom 0 to \d+, [\d,]+ tiles, /);
    await expect(section).toContainText("Downloaded");
    await expect(page.locator(".readout-button")).toContainText("Basemap ready");

    const made = openFreeMap.requests.slice(before);
    expect(made.length).toBeGreaterThan(50);
    expect(made.length).toBeLessThanOrEqual(3000);
    expect(made.every((url) => url.startsWith("https://tiles.openfreemap.org/"))).toBe(true);
    // The charts row says nothing about the basemap.
    await expect(dialog.getByRole("region", { name: "Charts" })).not.toContainText("Basemap");

    await section.getByRole("button", { name: "Remove basemap" }).click();
    await page.getByRole("dialog", { name: "Remove the basemap?" }).getByRole("button", { name: "Remove basemap" }).click();
    await expect(section).toContainText("Not downloaded");
    await expect(page.locator(".readout-button")).not.toContainText("Basemap");
  });

  test("names a failed download and keeps the pilot in control of the retry", async ({ page, openFreeMap }) => {
    await importOfp(page);
    await expect(stage(page)).toHaveAttribute("data-basemap", "ready");
    const dialog = await openStorage(page);
    const section = dialog.getByRole("region", { name: "Basemap" });
    openFreeMap.fail(true);
    await section.getByRole("button", { name: "Download basemap" }).click();
    await expect(section.getByRole("alert")).toHaveText("No connection. Connect to the internet and try again.");
    await expect(page.locator(".readout-button")).toContainText("Basemap failed");
    openFreeMap.fail(false);
    await section.getByRole("button", { name: "Download basemap" }).click();
    await expect(section.getByText("Ready", { exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(section.getByRole("alert")).toHaveCount(0);
  });

  test("a flight with no route positions cannot start a download", async ({ page }) => {
    await createFlight(page);
    const dialog = await openStorage(page);
    const section = dialog.getByRole("region", { name: "Basemap" });
    await expect(section).toContainText("This flight has no route positions");
    await expect(section.getByRole("button", { name: "Download basemap" })).toHaveCount(0);
  });

  test("starts offline with the downloaded basemap and says so", async ({ page, context }) => {
    await importOfp(page);
    await expect(page.locator(".readout-button .readout-value")).toHaveText("Ready", { timeout: 30_000 });
    const dialog = await openStorage(page);
    await dialog.getByRole("region", { name: "Basemap" }).getByRole("button", { name: "Download basemap" }).click();
    await expect(dialog.getByRole("region", { name: "Basemap" }).getByText("Ready", { exact: true })).toBeVisible({ timeout: 60_000 });
    await page.keyboard.press("Escape");

    await context.setOffline(true);
    await page.reload();
    await expect(stage(page)).toHaveAttribute("data-basemap", "ready", { timeout: 30_000 });
    await expect(mapPane(page).locator(".map-statuses")).toContainText("Downloaded basemap");
    await expect(mapPane(page).locator(".map-attribution")).toHaveText(ATTRIBUTION);
    await expect(mapPane(page).locator(".airport-marker")).toHaveCount(2);
    await expect(page.locator(".readout-button")).toContainText("Basemap ready");
  });

  test("reports a basemap that the browser removed", async ({ page }) => {
    await importOfp(page);
    const dialog = await openStorage(page);
    await dialog.getByRole("region", { name: "Basemap" }).getByRole("button", { name: "Download basemap" }).click();
    await expect(dialog.getByRole("region", { name: "Basemap" }).getByText("Ready", { exact: true })).toBeVisible({ timeout: 60_000 });
    await page.keyboard.press("Escape");
    await page.evaluate(async () => {
      for (const name of await caches.keys()) if (name.startsWith("simplate-basemap|")) await caches.delete(name);
    });
    await page.reload();
    await expect(page.locator(".readout-button")).toContainText("Basemap missing");
    const reopened = await openStorage(page);
    await expect(reopened.getByRole("region", { name: "Basemap" })).toContainText("Missing from this device");
    await expect(reopened.getByRole("region", { name: "Basemap" }).getByRole("button", { name: "Download basemap" })).toHaveCount(0);
    await expect(reopened.getByRole("region", { name: "Basemap" }).getByRole("button", { name: "Download again" })).toBeVisible();
  });
});

test.describe("accessibility", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`no axe violations in the map pane, ${scheme}`, async ({ page, context }) => {
      await page.emulateMedia({ colorScheme: scheme });
      const cloud = await fakeCloud(context);
      cloud.weather({ reports: { YMAV: null, YSSY: { observedAt: Date.now() - 3 * 3600_000 } } });
      await withService(page);
      await importOfp(page);
      await expect(airport(page, "YSSY")).toContainText("Stale");
      await mapPane(page).getByRole("radio", { name: "VATSIM" }).check();
      await expect(mapPane(page).getByRole("region", { name: "VATSIM" })).toContainText("3 pilots");
      await airport(page, "YSSY").getByRole("button", { name: "Set heading for runway 34L at YSSY" }).click();
      await expect(stage(page)).toHaveAttribute("data-basemap", "ready");
      const results = await new AxeBuilder({ page: page as unknown as AxePage })
        .include('[data-region="map"]')
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    });
  }
});
