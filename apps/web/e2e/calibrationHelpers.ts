import { expect, type Locator, type Page } from "@playwright/test";
import { createFlight, importPdf, pdfFile, waitForRender } from "./helpers";
import { samplePlate } from "./syntheticPdf";

/**
 * Shared steps for the calibration tests and the review screenshots. The synthetic chart maps a
 * point at fractions (u, v) of the displayed page to latitude -33 - v and longitude 150 + u.
 */

export const canvas = (page: Page) => page.locator("canvas.page-canvas");
export const viewer = (page: Page) => page.getByRole("region", { name: "Plate viewer" });
export const panel = (page: Page) => page.getByRole("complementary", { name: "Calibration" });
export const status = (page: Page) => page.locator(".plate-meta").last();

export async function box(page: Page) {
  const b = await canvas(page).boundingBox();
  if (!b) throw new Error("no page canvas");
  return b;
}
export async function clickAt(page: Page, u: number, v: number) {
  const b = await box(page);
  await page.mouse.click(b.x + b.width * u, b.y + b.height * v);
}
export const geoOf = (u: number, v: number) => ({ latitude: (-33 - v).toFixed(4), longitude: (150 + u).toFixed(4) });

export const REFERENCES: [number, number][] = [
  [0.15, 0.15],
  [0.85, 0.15],
  [0.85, 0.85],
  [0.15, 0.85],
];
export const CHECK: [number, number] = [0.5, 0.5];
export const OUTLINE: [number, number][] = [
  [0.08, 0.08],
  [0.92, 0.08],
  [0.92, 0.92],
  [0.08, 0.92],
];

export async function openPlate(page: Page, buffer: Buffer = samplePlate(), name = "ILS RWY 34L.pdf") {
  await createFlight(page);
  await importPdf(page, pdfFile(name, buffer));
  await waitForRender(page);
  await page.getByRole("button", { name: "Fit page" }).click();
  await page.waitForTimeout(200);
}

export async function openPanel(page: Page) {
  await page.getByRole("button", { name: "Calibration", exact: true }).click();
  await expect(panel(page).getByRole("heading", { name: /Calibrate page/ })).toBeVisible();
  // The page is re-fitted beside the panel.
  await page.waitForTimeout(300);
}

export async function typeCoordinates(page: Page, label: string, u: number, v: number, lat?: string) {
  const g = geoOf(u, v);
  await panel(page).getByLabel(`${label} latitude`, { exact: true }).fill(lat ?? g.latitude);
  await panel(page).getByLabel(`${label} longitude`, { exact: true }).fill(g.longitude);
}

/** Fills the whole editor with clicks and typed coordinates, and leaves it ready to save. */
export async function fillEditor(page: Page, options: { limit?: string; checkLatitude?: string } = {}) {
  const p = panel(page);
  await p.getByLabel("Edition").fill("26NOV2026");
  await p.getByLabel("Chart class").fill("approach plate");
  await p.getByLabel("Maximum error (m)").fill(options.limit ?? "500");
  await p.getByLabel("Minimum spread (% of page)").fill("30");
  for (const [index, [u, v]] of REFERENCES.entries()) {
    await clickAt(page, u, v);
    await typeCoordinates(page, `Reference point ${index + 1}`, u, v);
  }
  await clickAt(page, ...CHECK);
  await typeCoordinates(page, "Check point", ...CHECK, options.checkLatitude);
  await p.getByRole("button", { name: /^Plan-view outline/ }).click();
  for (const [u, v] of OUTLINE) await clickAt(page, u, v);
  await p.getByLabel("Excludes insets and profiles").check();
}

export async function calibrate(page: Page) {
  await openPanel(page);
  await fillEditor(page);
  await expect(panel(page)).toContainText("Fits within the limit.");
  await panel(page).getByRole("button", { name: "Save calibration" }).click();
  await expect(panel(page)).toContainText("Calibration saved.");
}

export async function showPreview(page: Page, latitude: string, longitude: string) {
  const p = panel(page);
  await p.getByLabel("Latitude", { exact: true }).fill(latitude);
  await p.getByLabel("Longitude", { exact: true }).fill(longitude);
  await p.getByRole("button", { name: "Show on plate" }).click();
}

/** Centre of an element in fractions of the page canvas. */
export async function fractionsOf(page: Page, target: Locator) {
  const [t, c] = [await target.boundingBox(), await box(page)];
  if (!t) throw new Error("element has no box");
  return { u: (t.x + t.width / 2 - c.x) / c.width, v: (t.y + t.height / 2 - c.y) / c.height };
}

