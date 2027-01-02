import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { expect, test, guardContext } from "./base";
import { calibrate, clickAt, fillEditor, geoOf, openPanel, openPlate, panel, showPreview, viewer } from "./calibrationHelpers";
import { createFlight, importPdf, pdfFile, waitForRender } from "./helpers";
import { serveDist } from "./staticServer";
import { buildPdf, PORTRAIT, samplePlate } from "./syntheticPdf";

/**
 * Review screenshots for offline readiness, storage and calibration. Every plate is a synthetic PDF
 * labelled as such. Run `npm run review:screens -w @simplate/web`.
 */
const out = fileURLToPath(new URL("../../../docs/reviews/wp3-web/", import.meta.url));
mkdirSync(out, { recursive: true });

async function shot(target: Page | Locator, name: string) {
  await target.screenshot({ path: `${out}${name}.png` });
}

const readout = (page: Page) => page.locator(".readout-button .readout-value");

for (const scheme of ["light", "dark"] as const) {
  test.describe(scheme, () => {
    test.use({ colorScheme: scheme, viewport: { width: 1440, height: 900 } });

    test("offline storage dialog with a missing chart", async ({ page }) => {
      await createFlight(page, "YSSY", "YMML", "YMAV");
      await importPdf(page, pdfFile("ILS RWY 34L synthetic.pdf", samplePlate("ILS RWY 34L")));
      await waitForRender(page);
      await importPdf(page, pdfFile("SID OLSEN1 synthetic.pdf", samplePlate("SID OLSEN1")));
      await waitForRender(page);
      await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });
      // Remove the bytes of the older file, as a browser clearing part of its storage would.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            const open = indexedDB.open("simplate-web");
            open.onsuccess = () => {
              const db = open.result;
              const tx = db.transaction("assets", "readwrite");
              const keys = tx.objectStore("assets").getAllKeys();
              keys.onsuccess = () => tx.objectStore("assets").delete(keys.result[0] as IDBValidKey);
              tx.oncomplete = () => {
                db.close();
                resolve();
              };
            };
          }),
      );
      await page.reload();
      await expect(readout(page)).toHaveText("Charts missing");
      await page.locator(".readout-button").click();
      const dialog = page.getByRole("dialog", { name: "Offline storage" });
      await expect(dialog).toContainText("Missing from this device");
      await shot(page, `offline-storage-${scheme}`);
    });
  });
}

test.describe("offline and calibration, light", () => {
  test.use({ colorScheme: "light", viewport: { width: 1440, height: 900 } });

  test("cleared data is reported on the flights screen", async ({ page }) => {
    await createFlight(page, "YSSY", "YMML", "YMAV");
    await importPdf(page, pdfFile("ILS RWY 34L synthetic.pdf", samplePlate("ILS RWY 34L")));
    await waitForRender(page);
    await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => localStorage.getItem("simplate.footprint") ?? "")).toContain("ILS RWY 34L");
    await page.evaluate(() => {
      indexedDB.deleteDatabase("simplate-web");
    });
    await expect(page.getByRole("alert").filter({ hasText: "Saved chart data was removed" })).toBeVisible();
    await shot(page, "offline-cleared-light");
  });

  test("an update waits for the flights screen", async ({ browser }) => {
    const server = await serveDist();
    const context = await browser.newContext({ baseURL: server.origin, viewport: { width: 1440, height: 900 } });
    await guardContext(context);
    try {
      const page = await context.newPage();
      await page.goto("/");
      await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });
      server.override("/sw.js", server.builtWorker().replace(/const VERSION = "[^"]+";/, 'const VERSION = "review-next";'));
      await page.evaluate(() => navigator.serviceWorker.getRegistration().then((registration) => registration?.update().then(() => undefined)));
      await expect(page.getByText("New version ready")).toBeVisible();
      await shot(page, "offline-update-light");
    } finally {
      await context.close();
      await server.close();
    }
  });

  test("calibration editor ready to save", async ({ page }) => {
    await openPlate(page);
    await openPanel(page);
    await fillEditor(page);
    await expect(panel(page)).toContainText("Fits within the limit.");
    await shot(page, "calibration-editor-light");
  });

  test("calibration editor, a point off by more than the limit", async ({ page }) => {
    await openPlate(page);
    await openPanel(page);
    await fillEditor(page, { checkLatitude: "-33.6" });
    await expect(panel(page)).toContainText("A point is off by more than the maximum error.");
    await shot(page, "calibration-failed-light");
  });

  test("calibration editor in dark appearance", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("simplate.appearance", "dark"));
    await page.emulateMedia({ colorScheme: "dark" });
    await openPlate(page);
    await openPanel(page);
    await fillEditor(page);
    await expect(panel(page)).toContainText("Fits within the limit.");
    await shot(page, "calibration-editor-dark");
  });

  test("preview position inside and outside the approved region", async ({ page }) => {
    await openPlate(page);
    await calibrate(page);
    await panel(page).getByRole("button", { name: "Preview position" }).click();
    await showPreview(page, geoOf(0.3, 0.6).latitude, geoOf(0.3, 0.6).longitude);
    await expect(page.locator(".calibration-layer title", { hasText: "Preview position" })).toHaveCount(1);
    await shot(page, "calibration-preview-light");
    await showPreview(page, geoOf(0.03, 0.5).latitude, geoOf(0.03, 0.5).longitude);
    await expect(panel(page)).toContainText("outside the calibrated plan view");
    await shot(page, "calibration-preview-outside-light");
  });

  test("a page with built-in rotation", async ({ page }) => {
    await openPlate(page, buildPdf([{ ...PORTRAIT, title: "Rotated plate", rotate: 90 }]), "Rotated synthetic.pdf");
    await calibrate(page);
    await panel(page).getByRole("button", { name: "Preview position" }).click();
    await showPreview(page, geoOf(0.3, 0.6).latitude, geoOf(0.3, 0.6).longitude);
    await expect(page.locator(".calibration-layer title", { hasText: "Preview position" })).toHaveCount(1);
    await shot(page, "calibration-rotated-light");
  });

  test("keyboard cursor placing a point", async ({ page }) => {
    await openPlate(page);
    await openPanel(page);
    await panel(page).getByRole("button", { name: /^Reference point 1/ }).click();
    await viewer(page).focus();
    for (let i = 0; i < 12; i += 1) await page.keyboard.press("ArrowDown");
    for (let i = 0; i < 6; i += 1) await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Enter");
    for (let i = 0; i < 10; i += 1) await page.keyboard.press("ArrowRight");
    await expect(page.locator(".placement-cursor")).toBeVisible();
    await shot(page, "keyboard-cursor-light");
  });

  test("calibration at 800x600", async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 600 });
    await openPlate(page);
    await openPanel(page);
    await clickAt(page, 0.2, 0.2);
    await shot(page, "calibration-800x600-light");
  });

  test("shortcuts with keyboard placement", async ({ page }) => {
    await createFlight(page, "YSSY", "YMML");
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
    await shot(page.getByRole("dialog", { name: "Keyboard shortcuts" }), "shortcuts-placement-light");
  });
});
