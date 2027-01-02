import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./base";
import { createFlight, importFlightFile, importPdf, pdfFile, sampleFile, waitForRender } from "./helpers";
import { samplePlate } from "./syntheticPdf";

/**
 * Review screenshots. Every plate here is a synthetic PDF built by syntheticPdf.ts and labelled
 * as such on the page. Every flight file is a synthetic fixture from packages/importers/fixtures.
 * Nothing in this file runs in production paths. Run `npm run review:screens -w @simplate/web`.
 */
const out = fileURLToPath(new URL("../../../docs/reviews/wp3-web/", import.meta.url));
mkdirSync(out, { recursive: true });

const SIZES = {
  "1440x900": { width: 1440, height: 900 },
  "1024x768": { width: 1024, height: 768 },
  "800x600": { width: 800, height: 600 },
} as const;

async function shot(target: Page | Locator, name: string) {
  await target.screenshot({ path: `${out}${name}.png` });
}

async function setChoice(page: Page, label: string, value: string) {
  const dialog = page.getByRole("dialog", { name: "Flight details" });
  await dialog.getByLabel(label, { exact: true }).fill(value);
  await dialog.getByRole("button", { name: `Set ${label}` }).click();
}

/** A flight with choices, a cycle mismatch and slots, with no plate open yet. */
async function briefedFlight(page: Page) {
  await createFlight(page, "YSSY", "YMML", "YMAV");
  await page.getByRole("button", { name: "Details" }).click();
  await setChoice(page, "Departure runway", "16R");
  await setChoice(page, "Departure runway", "34L");
  await setChoice(page, "Arrival runway", "16");
  await setChoice(page, "Departure procedure", "SID OLSEN1 RWY 34L");
  await setChoice(page, "Approach", "ILS RWY 16");
  const dialog = page.getByRole("dialog", { name: "Flight details" });
  await dialog.getByLabel("Route cycle", { exact: true }).fill("2613");
  await dialog.getByLabel("Chart cycle", { exact: true }).fill("2612");
  await dialog.getByLabel("Chart cycle", { exact: true }).press("Enter");
  await dialog.getByRole("textbox", { name: "Notes" }).fill("Expect vectors for 16. Hold short of 34L.");
}

async function closeDialog(page: Page) {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
}

/** Pin the synthetic plate to the approach slot through the suggestion and confirmation steps. */
async function withSuggestedPlate(page: Page) {
  await briefedFlight(page);
  await closeDialog(page);
  await page.getByRole("radio", { name: "Approach" }).check();
  await importPdf(page, pdfFile("YMML ILS RWY 16 synthetic.pdf", samplePlate("ILS RWY 16")));
  await waitForRender(page);
  await expect(page.getByRole("group", { name: "ILS RWY 16" })).toContainText("Suggested");
}

async function draw(page: Page, from: [number, number], to: [number, number]) {
  const box = (await page.locator("canvas.page-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * ((from[0] + to[0]) / 2), box.y + box.height * ((from[1] + to[1]) / 2 + 0.02), { steps: 8 });
  await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 8 });
  await page.mouse.up();
}

async function markedPlate(page: Page) {
  await createFlight(page, "YSSY", "YMML", "YMAV");
  await importPdf(page, pdfFile("ILS RWY 34L synthetic.pdf", samplePlate("ILS RWY 34L")));
  await waitForRender(page);
  await page.getByRole("button", { name: "Fit page" }).click();
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: "Mark up" }).click();
  const tool = (name: string) => page.getByRole("button", { name, exact: true });
  const box = (await page.locator("canvas.page-canvas").boundingBox())!;
  await tool("Highlighter").click();
  await draw(page, [0.2, 0.18], [0.7, 0.18]);
  await tool("Pen").click();
  await draw(page, [0.3, 0.42], [0.6, 0.5]);
  await tool("Rectangle").click();
  await draw(page, [0.25, 0.62], [0.75, 0.86]);
  await tool("Arrow").click();
  await page.getByRole("button", { name: "Blue", exact: true }).click();
  await draw(page, [0.8, 0.3], [0.62, 0.42]);
  await tool("Text").click();
  await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.6);
  await page.getByRole("textbox", { name: "Annotation text" }).fill("Circle to land 16");
  await page.keyboard.press("Enter");
  await tool("Pin marker").click();
  await page.mouse.click(box.x + box.width * 0.82, box.y + box.height * 0.26);
  await tool("Pen").click();
}

for (const scheme of ["light", "dark"] as const) {
  test.describe(scheme, () => {
    test.use({ colorScheme: scheme });

    test("flights: empty and with flights", async ({ page }) => {
      await page.setViewportSize(SIZES["1440x900"]);
      await page.goto("/");
      await shot(page, `flights-empty-${scheme}`);
      await createFlight(page, "YSSY", "YMML", "YMAV");
      await page.getByRole("button", { name: "Flights" }).click();
      await importFlightFile(page, "route-ymml-yscb.synthetic.pln", sampleFile("route-ymml-yscb.synthetic.pln"), false);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("YMML to YSCB");
      await page.getByRole("button", { name: "Flights" }).click();
      await expect(page.getByRole("button", { name: "Resume YSSY to YMML" })).toBeVisible();
      await shot(page, `flights-list-${scheme}`);
    });

    test("workspace: no plate", async ({ page }) => {
      await page.setViewportSize(SIZES["1440x900"]);
      await createFlight(page, "YSSY", "YMML", "YMAV");
      await shot(page, `workspace-no-plate-${scheme}`);
    });

    for (const label of ["1440x900", "800x600"] as const) {
      test(`workspace: plate open at ${label}`, async ({ page }) => {
        await page.setViewportSize(SIZES[label]);
        await createFlight(page, "YSSY", "YMML", "YMAV");
        await importPdf(page, pdfFile("ILS RWY 34L synthetic.pdf", samplePlate("ILS RWY 34L")));
        await waitForRender(page);
        await page.getByRole("button", { name: "Pin to Preflight" }).click();
        await page.getByRole("radio", { name: "Approach" }).focus();
        await page.waitForTimeout(300);
        await shot(page, `workspace-plate-${label}-${scheme}`);
      });
    }

    test("workspace: suggested slot, details", async ({ page }) => {
      await page.setViewportSize(SIZES["1440x900"]);
      await withSuggestedPlate(page);
      await page.waitForTimeout(300);
      await shot(page, `slot-suggested-${scheme}`);
      await page.setViewportSize({ width: 1440, height: 1200 });
      await page.getByRole("button", { name: "Details" }).click();
      await page.getByRole("dialog", { name: "Flight details" }).getByRole("button", { name: "Export .PLN" }).click();
      await shot(page, `details-${scheme}`);
    });

    test("workspace: annotations", async ({ page }) => {
      await page.setViewportSize(SIZES["1440x900"]);
      await markedPlate(page);
      await page.waitForTimeout(300);
      await shot(page, `markup-${scheme}`);
    });
  });
}

test.describe("light only", () => {
  test.use({ colorScheme: "light" });

  test("flights: validation, import error, delete", async ({ page }) => {
    await page.setViewportSize(SIZES["1440x900"]);
    await page.goto("/");
    await page.getByLabel("Departure").fill("YS");
    await page.getByLabel("Destination").fill("YMML");
    await page.getByRole("button", { name: "Create flight" }).click();
    await shot(page, "flights-validation-light");
    await importFlightFile(page, "notes.txt", Buffer.from("not a flight plan"));
    await expect(page.getByRole("alert")).toBeVisible();
    await shot(page, "flights-import-error-light");
    await createFlight(page, "YSSY", "YMML", "YMAV");
    await page.getByRole("button", { name: "Flights" }).click();
    await page.getByRole("button", { name: "Delete YSSY to YMML" }).click();
    await shot(page, "flights-delete-light");
  });

  test("workspace: plate at 1024x768", async ({ page }) => {
    await page.setViewportSize(SIZES["1024x768"]);
    await createFlight(page, "YSSY", "YMML", "YMAV");
    await importPdf(page, pdfFile("ILS RWY 34L synthetic.pdf", samplePlate("ILS RWY 34L")));
    await waitForRender(page);
    await page.waitForTimeout(300);
    await shot(page, "workspace-plate-1024x768-light");
  });

  test("slots: unlinked strip, Find dialog", async ({ page }) => {
    await page.setViewportSize(SIZES["1440x900"]);
    await briefedFlight(page);
    await closeDialog(page);
    await page.getByRole("radio", { name: "Departure" }).check();
    await shot(page.getByRole("toolbar", { name: "Charts" }), "strip-slot-unlinked-light");
    await page.getByRole("radio", { name: "Approach" }).check();
    await importPdf(page, pdfFile("ILS RWY 34L synthetic.pdf", samplePlate("Other runway")));
    await expect(page.getByRole("heading", { level: 2, name: "ILS RWY 34L synthetic" })).toBeVisible();
    await importPdf(page, pdfFile("YMML ILS RWY 16 synthetic.pdf", samplePlate("ILS RWY 16")));
    await expect(page.getByRole("heading", { level: 2, name: "YMML ILS RWY 16 synthetic" })).toBeVisible();
    await waitForRender(page);
    await page.getByRole("button", { name: "Find plate for ILS RWY 16" }).click();
    await expect(page.getByRole("dialog", { name: "Find plate for ILS RWY 16" })).toBeVisible();
    await expect(page.getByText("Suggested match")).toBeVisible();
    await shot(page, "find-plate-light");
  });

  test("annotations: sets and a rotated view", async ({ page }) => {
    await page.setViewportSize(SIZES["1440x900"]);
    await markedPlate(page);
    await page.getByRole("button", { name: "Sets" }).click();
    await page.getByRole("dialog", { name: "Annotation sets" }).getByRole("button", { name: "New set" }).click();
    await shot(page, "markup-sets-light");
    await closeDialog(page);
    await page.getByRole("button", { name: "Rotate right" }).click();
    await page.waitForTimeout(400);
    await shot(page, "markup-rotated-light");
  });

  test("dialogs, focus reading, hidden map", async ({ page }) => {
    await page.setViewportSize(SIZES["1440x900"]);
    await createFlight(page, "YSSY", "YMML", "YMAV");
    await page.getByRole("button", { name: "Hide map" }).click();
    await shot(page, "map-hidden-light");
    await page.getByRole("button", { name: "Show map" }).click();
    await importPdf(page, pdfFile("ILS RWY 34L synthetic.pdf", samplePlate("ILS RWY 34L")));
    await waitForRender(page);
    await page.getByRole("button", { name: "Library" }).click();
    await shot(page, "library-light");
    await page.keyboard.press("Escape");
    await page.keyboard.press("?");
    await shot(page, "shortcuts-light");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Focus reading" }).click();
    await shot(page, "focus-reading-light");
  });

  test("errors and recovery", async ({ page }) => {
    await page.setViewportSize(SIZES["1440x900"]);
    await createFlight(page, "YSSY", "YMML");
    await importPdf(page, { name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("plain text") });
    await expect(page.getByRole("alert")).toBeVisible();
    await shot(page, "error-not-pdf-light");

    await page.getByRole("button", { name: "Dismiss" }).click();
    await importPdf(page, pdfFile("ILS RWY 34L synthetic.pdf", samplePlate("ILS RWY 34L")));
    await waitForRender(page);
    await page.getByRole("button", { name: "Fit page" }).click();
    await page.waitForTimeout(250);
    await page.getByRole("button", { name: "Mark up" }).click();
    await page.getByRole("button", { name: "Rectangle", exact: true }).click();
    await draw(page, [0.25, 0.4], [0.7, 0.6]);
    await page.waitForTimeout(400);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const r = indexedDB.open("simplate-web");
          r.onsuccess = () => {
            const tx = r.result.transaction("assets", "readwrite");
            tx.objectStore("assets").clear();
            tx.oncomplete = () => {
              r.result.close();
              resolve();
            };
          };
        }),
    );
    await page.reload();
    await expect(page.getByText("Notes saved. Locate the original PDF to view them.")).toBeVisible();
    await shot(page, "error-missing-file-light");
    await importPdf(page, pdfFile("other.pdf", samplePlate("Other plate")), page.getByLabel("Plate viewer").getByRole("button", { name: "Locate PDF" }));
    await expect(page.getByRole("alert")).toBeVisible();
    await shot(page, "error-hash-mismatch-light");
  });
});

test("storage unavailable", async ({ page }) => {
  await page.setViewportSize(SIZES["1440x900"]);
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", { value: undefined, configurable: true });
  });
  await page.goto("/");
  await expect(page.getByRole("alert")).toBeVisible();
  await shot(page, "error-storage-unavailable-light");
});
