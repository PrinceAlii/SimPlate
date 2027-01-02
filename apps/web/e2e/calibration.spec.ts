import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./base";
import { box, calibrate, clickAt, fillEditor, fractionsOf, geoOf, openPanel, OUTLINE, openPlate, panel, REFERENCES, showPreview, status, typeCoordinates, viewer } from "./calibrationHelpers";
import { importPdf, pdfFile, readStore, sha256, waitForRender } from "./helpers";
import { buildPdf, PORTRAIT, samplePlate } from "./syntheticPdf";

type AxePage = ConstructorParameters<typeof AxeBuilder>[0]["page"];

/**
 * Manual calibration, the typed-position preview and keyboard placement. Plates are synthetic PDFs
 * from syntheticPdf.ts. The helpers map a point at fractions (u, v) of the displayed page to
 * latitude -33 - v and longitude 150 + u, so the expected answers are known.
 */

test.describe("calibration editor", () => {
  test("calibrates a page, validates it, saves it bound to the file hash, and shows status after reload", async ({ page }) => {
    const plate = samplePlate();
    await openPlate(page, plate);
    await expect(status(page)).toHaveText("Not calibrated");
    await openPanel(page);

    // Nothing can be saved until every part is in.
    const save = panel(page).getByRole("button", { name: "Save calibration" });
    await expect(save).toBeDisabled();
    await expect(panel(page).getByRole("status").first()).toContainText("Enter the chart edition.");

    await fillEditor(page);
    await expect(panel(page)).toContainText(/Fits within the limit\. Worst error [\d.,]+ m of 500 m\./);
    await expect(save).toBeEnabled();
    await save.click();
    await expect(panel(page)).toContainText("Calibration saved.");
    await expect(status(page)).toHaveText("Calibrated, edition 26NOV2026");

    const [record] = await readStore<{ binding: { assetSha256: string; edition: string; page: number; frame: string | null }; kind: string; referencePoints: unknown[]; checkPoints: unknown[]; validRegion: unknown[]; regionApprovedAt: string | null; policy: { maximumResidualMeters: number } }>(page, "calibrations");
    expect(record?.binding).toEqual({ assetSha256: sha256(plate), edition: "26NOV2026", page: 1, frame: null });
    expect(record?.referencePoints).toHaveLength(4);
    expect(record?.checkPoints).toHaveLength(1);
    expect(record?.validRegion).toHaveLength(4);
    expect(record?.regionApprovedAt).not.toBeNull();
    expect(record?.policy.maximumResidualMeters).toBe(500);

    await page.reload();
    await waitForRender(page);
    await expect(status(page)).toHaveText("Calibrated, edition 26NOV2026");
    await openPanel(page);
    await expect(panel(page).getByLabel("Edition")).toHaveValue("26NOV2026");
    await expect(panel(page).getByLabel("Reference point 3 latitude")).toHaveValue(String(Number(geoOf(0.85, 0.85).latitude)));
  });

  test("a wrong check point fails with the reason, and nothing is saved", async ({ page }) => {
    await openPlate(page);
    await openPanel(page);
    await fillEditor(page, { checkLatitude: "-33.6" });
    await expect(panel(page)).toContainText("A point is off by more than the maximum error. Check its position and coordinates.");
    await expect(panel(page).getByRole("button", { name: "Save calibration" })).toBeDisabled();
    expect(await readStore(page, "calibrations")).toHaveLength(0);
  });

  test("reference points bunched together fail with the spread message", async ({ page }) => {
    await openPlate(page);
    await openPanel(page);
    const p = panel(page);
    await p.getByLabel("Edition").fill("26NOV2026");
    await p.getByLabel("Chart class").fill("approach plate");
    await p.getByLabel("Maximum error (m)").fill("500");
    await p.getByLabel("Minimum spread (% of page)").fill("30");
    const bunched: [number, number][] = [[0.4, 0.4], [0.42, 0.4], [0.42, 0.42], [0.4, 0.42]];
    for (const [index, [u, v]] of bunched.entries()) {
      await clickAt(page, u, v);
      await typeCoordinates(page, `Reference point ${index + 1}`, u, v);
    }
    await clickAt(page, 0.5, 0.5);
    await typeCoordinates(page, "Check point", 0.5, 0.5);
    await p.getByRole("button", { name: /^Plan-view outline/ }).click();
    for (const [u, v] of OUTLINE) await clickAt(page, u, v);
    await p.getByLabel("Excludes insets and profiles").check();
    await expect(p).toContainText("Spread the reference points farther apart.");
    await expect(p.getByRole("button", { name: "Save calibration" })).toBeDisabled();
  });

  test("the outline must be approved, and a new corner withdraws the approval", async ({ page }) => {
    await openPlate(page);
    await openPanel(page);
    const approve = panel(page).getByLabel("Excludes insets and profiles");
    await expect(approve).toBeDisabled();
    await panel(page).getByRole("button", { name: /^Plan-view outline/ }).click();
    for (const [u, v] of OUTLINE) await clickAt(page, u, v);
    await expect(approve).toBeEnabled();
    await approve.check();
    await clickAt(page, 0.5, 0.05);
    await expect(approve).not.toBeChecked();
    await panel(page).getByRole("button", { name: "Undo corner" }).click();
    await expect(panel(page).getByRole("button", { name: /^Plan-view outline/ })).toContainText("4 corners");
  });

  test("the page stays put while editing, and closing with unsaved work asks first", async ({ page }) => {
    await openPlate(page);
    await openPanel(page);
    await expect(page.getByRole("button", { name: "Next page" })).toBeDisabled();
    await expect(page.getByLabel("Page", { exact: true })).toBeDisabled();
    await page.keyboard.press("PageDown");
    await expect(page.getByLabel("Page", { exact: true })).toHaveValue("1");

    await panel(page).getByLabel("Edition").fill("26NOV2026");
    await panel(page).getByRole("button", { name: "Close" }).click();
    const dialog = page.getByRole("dialog", { name: "Discard calibration changes?" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Keep editing" }).click();
    await expect(panel(page)).toBeVisible();
    await panel(page).getByRole("button", { name: "Close" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Discard changes" }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Next page" })).toBeEnabled();
  });

  test("a PDF that is not the stored file cannot be calibrated", async ({ page }) => {
    await openPlate(page);
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("simplate-web");
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction("assets", "readwrite");
            const store = tx.objectStore("assets");
            const all = store.getAll();
            all.onsuccess = () => {
              const asset = all.result[0] as { sha256: string; bytes: ArrayBuffer };
              const bytes = new Uint8Array(asset.bytes);
              bytes[20] = (bytes[20] ?? 0) ^ 0xff;
              store.put(asset);
            };
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error ?? new Error("write failed"));
          };
        }),
    );
    await page.getByRole("button", { name: "Calibration", exact: true }).click();
    await expect(panel(page).getByRole("alert")).toContainText("A chart file does not match what SimPlate expected.");
    await expect(panel(page).getByRole("button", { name: "Save calibration" })).toHaveCount(0);
  });
});

test.describe("manual-coordinate preview", () => {
  test("shows a typed position only inside the approved region, on the right spot", async ({ page }) => {
    await openPlate(page);
    await calibrate(page);
    await panel(page).getByRole("button", { name: "Preview position" }).click();
    await expect(panel(page)).toContainText("Not aircraft position. Simulation use only.");

    await showPreview(page, geoOf(0.3, 0.6).latitude, geoOf(0.3, 0.6).longitude);
    const marker = page.locator(".calibration-layer g").filter({ has: page.locator("title", { hasText: "Preview position" }) });
    await expect(marker).toHaveCount(1);
    await expect(panel(page)).toContainText("Preview at -33.60000, 150.30000, edition 26NOV2026");
    const spot = await fractionsOf(page, marker.locator("circle").first());
    expect(Math.abs(spot.u - 0.3)).toBeLessThan(0.01);
    expect(Math.abs(spot.v - 0.6)).toBeLessThan(0.01);

    // On the page but outside the approved outline: no marker.
    await showPreview(page, geoOf(0.03, 0.5).latitude, geoOf(0.03, 0.5).longitude);
    await expect(panel(page)).toContainText("This position is outside the calibrated plan view.");
    await expect(marker).toHaveCount(0);

    // Off the chart altogether.
    await showPreview(page, "10", "10");
    await expect(panel(page)).toContainText("This position is outside the calibrated plan view.");
    await expect(marker).toHaveCount(0);

    await showPreview(page, "abc", "150.3");
    await expect(panel(page)).toContainText("Enter a latitude from \u221290 to 90.");
    await showPreview(page, "-33.6", "181");
    await expect(panel(page)).toContainText("Enter a longitude from \u2212180 to 180.");
    await expect(marker).toHaveCount(0);

    // Editing the typed text removes the marker at once.
    await showPreview(page, geoOf(0.3, 0.6).latitude, geoOf(0.3, 0.6).longitude);
    await expect(marker).toHaveCount(1);
    await panel(page).getByLabel("Longitude", { exact: true }).fill("150.31");
    await expect(marker).toHaveCount(0);
  });

  test("a page without a calibration, and a replaced file, plot nothing", async ({ page }) => {
    await openPlate(page);
    await calibrate(page);
    await panel(page).getByRole("button", { name: "Preview position" }).click();
    await expect(panel(page).getByRole("button", { name: "Show on plate" })).toBeEnabled();

    // Page 2 has no calibration. The panel follows the page once it is free to move.
    await panel(page).getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Next page" }).click();
    await page.getByRole("button", { name: "Calibration", exact: true }).click();
    await panel(page).getByRole("button", { name: "Preview position" }).click();
    await expect(panel(page)).toContainText("Page 2 is not calibrated for this PDF.");
    await expect(panel(page).getByRole("button", { name: "Show on plate" })).toBeDisabled();
    await expect(status(page)).toHaveText("Not calibrated");

    // A new edition of the file is a different file. It has no calibration.
    await panel(page).getByRole("button", { name: "Close" }).click();
    await importPdf(page, pdfFile("ILS RWY 34L.pdf", samplePlate("ILS RWY 34L amended")));
    await waitForRender(page);
    await expect(status(page)).toHaveText("Not calibrated");
    await page.getByRole("button", { name: "Calibration", exact: true }).click();
    await panel(page).getByRole("button", { name: "Preview position" }).click();
    await expect(panel(page)).toContainText("Page 1 is not calibrated for this PDF.");
  });
});

test.describe("rotated pages", () => {
  const rotatedPlate = () => buildPdf([{ ...PORTRAIT, title: "Rotated plate", rotate: 90 }]);

  test("calibrates a page with built-in rotation on the upright page, and previews it at any view rotation", async ({ page }) => {
    await openPlate(page, rotatedPlate(), "Rotated.pdf");
    // /Rotate 90 shows the portrait page on its side.
    const b = await box(page);
    expect(b.width).toBeGreaterThan(b.height);
    await calibrate(page);

    // Stored on the upright page, as iOS does: a click at display (u, v) is stored as (u, v), whatever the page's own rotation.
    const [record] = await readStore<{ referencePoints: { page: { x: number; y: number } }[] }>(page, "calibrations");
    const [u, v] = REFERENCES[0]!;
    expect(record?.referencePoints[0]?.page.x).toBeCloseTo(u, 1);
    expect(record?.referencePoints[0]?.page.y).toBeCloseTo(v, 1);

    await panel(page).getByRole("button", { name: "Preview position" }).click();
    const marker = page.locator(".calibration-layer g").filter({ has: page.locator("title", { hasText: "Preview position" }) });
    await showPreview(page, geoOf(0.3, 0.6).latitude, geoOf(0.3, 0.6).longitude);
    await expect(marker).toHaveCount(1);
    let spot = await fractionsOf(page, marker.locator("circle").first());
    expect(Math.abs(spot.u - 0.3)).toBeLessThan(0.01);
    expect(Math.abs(spot.v - 0.6)).toBeLessThan(0.01);

    // Turn the view a quarter turn right: the same spot on the page, turned with it.
    await viewer(page).focus();
    await page.keyboard.press("r");
    await page.waitForTimeout(400);
    spot = await fractionsOf(page, marker.locator("circle").first());
    expect(Math.abs(spot.u - (1 - 0.6))).toBeLessThan(0.01);
    expect(Math.abs(spot.v - 0.3)).toBeLessThan(0.01);
  });
});

test.describe("keyboard placement", () => {
  test("places calibration points and outline corners with the arrow keys and Enter", async ({ page }) => {
    await openPlate(page);
    await openPanel(page);
    await panel(page).getByRole("button", { name: /^Reference point 1/ }).click();
    await viewer(page).focus();

    const b = await box(page);
    // The cursor starts at the top middle of the page. Ten steps of eight pixels go down, four go right.
    for (let i = 0; i < 10; i += 1) await page.keyboard.press("ArrowDown");
    for (let i = 0; i < 4; i += 1) await page.keyboard.press("ArrowRight");
    await expect(page.locator(".placement-cursor")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: "Reference point 1 placed" })).toBeAttached();
    await expect(panel(page).getByRole("button", { name: /^Reference point 1/ })).toContainText("Placed");

    const marker = page.locator(".calibration-layer g").filter({ has: page.locator("title", { hasText: "Reference point 1" }) });
    const spot = await marker.boundingBox();
    expect(Math.abs(spot!.x + spot!.width / 2 - (b.x + b.width / 2 + 32))).toBeLessThan(3);
    expect(Math.abs(spot!.y + spot!.height / 2 - (b.y + 80))).toBeLessThan(3);

    // The selection moved on to the next point. Shift moves one pixel.
    await expect(panel(page).getByRole("button", { name: /^Reference point 2/ })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Enter");
    const second = page.locator(".calibration-layer g").filter({ has: page.locator("title", { hasText: "Reference point 2" }) });
    const secondSpot = await second.boundingBox();
    expect(Math.abs(secondSpot!.x + secondSpot!.width / 2 - (spot!.x + spot!.width / 2 - 1))).toBeLessThan(2);

    // Outline corners.
    await panel(page).getByRole("button", { name: /^Plan-view outline/ }).click();
    await viewer(page).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect(panel(page).getByRole("button", { name: /^Plan-view outline/ })).toContainText("2 corners");
  });

  test("the cursor follows the screen when the view is rotated", async ({ page }) => {
    await openPlate(page);
    await openPanel(page);
    await viewer(page).focus();
    await page.keyboard.press("r");
    await page.waitForTimeout(400);
    await panel(page).getByRole("button", { name: /^Reference point 1/ }).click();
    await viewer(page).focus();
    const b = await box(page);
    for (let i = 0; i < 5; i += 1) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    const marker = page.locator(".calibration-layer g").filter({ has: page.locator("title", { hasText: "Reference point 1" }) });
    const spot = await marker.boundingBox();
    // Five steps right on screen, whatever the page rotation.
    expect(Math.abs(spot!.x + spot!.width / 2 - (b.x + b.width / 2 + 40))).toBeLessThan(3);
  });

  test("places pins, shapes and strokes without a pointer", async ({ page }) => {
    await openPlate(page);
    await page.getByRole("button", { name: "Mark up" }).click();
    const tool = (name: string) => page.getByRole("button", { name, exact: true });
    const count = async () => Number(((await page.getByRole("group", { name: /^Annotations: / }).getAttribute("aria-label")) ?? "").replace("Annotations: ", ""));

    await tool("Pin marker").click();
    await viewer(page).focus();
    for (let i = 0; i < 6; i += 1) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect.poll(count).toBe(1);

    await tool("Line").click();
    await viewer(page).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: "Shape started" })).toBeAttached();
    for (let i = 0; i < 8; i += 1) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect.poll(count).toBe(2);

    await tool("Rectangle").click();
    await viewer(page).focus();
    await page.keyboard.press("Enter");
    for (let i = 0; i < 5; i += 1) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect.poll(count).toBe(2);
    await expect(tool("Rectangle")).toHaveAttribute("aria-pressed", "true");

    await tool("Pen").click();
    await viewer(page).focus();
    await page.keyboard.press("Enter");
    for (let i = 0; i < 3; i += 1) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    for (let i = 0; i < 3; i += 1) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(count).toBe(3);

    await tool("Eraser").click();
    await viewer(page).focus();
    for (let i = 0; i < 6; i += 1) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect.poll(count).toBe(3);

    await tool("Text").click();
    await viewer(page).focus();
    await page.keyboard.press("Enter");
    await page.getByLabel("Annotation text").fill("Hold short");
    await page.keyboard.press("Enter");
    await expect.poll(count).toBe(4);
    await expect(viewer(page)).toBeFocused();
  });

  test("a pin placed by keyboard lands where the cursor is, in the page's own frame", async ({ page }) => {
    await openPlate(page);
    await page.getByRole("button", { name: "Mark up" }).click();
    await page.getByRole("button", { name: "Pin marker", exact: true }).click();
    await viewer(page).focus();
    for (let i = 0; i < 10; i += 1) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    const b = await box(page);
    await expect.poll(async () => (await readStore(page, "annotations")).length).toBeGreaterThan(0);
    const steps = await readStore<{ op?: { element?: { points?: [number, number][] } } }>(page, "annotations");
    const point = steps.map((s) => s.op?.element?.points?.[0]).find(Boolean);
    expect(point?.[0]).toBeCloseTo(0.5, 2);
    expect(point?.[1]).toBeCloseTo(80 / b.height, 2);
  });
});

test.describe("calibration surfaces", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`editor and preview have no axe violations, ${scheme}`, async ({ page }) => {
      await page.addInitScript((value) => localStorage.setItem("simplate.appearance", value), scheme);
      await openPlate(page);
      await openPanel(page);
      await fillEditor(page);
      const run = async () => (await new AxeBuilder({ page: page as unknown as AxePage }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations;
      expect(await run()).toEqual([]);
      await panel(page).getByRole("button", { name: "Save calibration" }).click();
      await panel(page).getByRole("button", { name: "Preview position" }).click();
      await showPreview(page, geoOf(0.3, 0.6).latitude, geoOf(0.3, 0.6).longitude);
      await expect(page.locator(".calibration-layer g").filter({ has: page.locator("title", { hasText: "Preview position" }) })).toHaveCount(1);
      expect(await run()).toEqual([]);
    });
  }
});

test("the new states contain no banned copy", async ({ page }) => {
  await openPlate(page);
  await calibrate(page);
  await page.locator(".readout-button").click();
  await expect(page.getByRole("dialog", { name: "Offline storage" })).toBeVisible();
  const storage = await page.locator("body").innerText();
  await page.keyboard.press("Escape");
  await panel(page).getByRole("button", { name: "Preview position" }).click();
  await showPreview(page, "10", "10");
  await expect(panel(page)).toContainText("outside the calibrated plan view");
  const preview = await page.locator("body").innerText();
  await page.keyboard.press("?");
  const shortcuts = await page.locator("dialog[open]").innerText();
  for (const text of [storage, preview, shortcuts]) {
    expect(text).not.toMatch(/!/);
    expect(text).not.toMatch(/\b(?:R\d+(?:\.\d+)?|WP\d+|VC-[A-Z]+-\d+|DR-\d+|tasks?\s+\d+)\b/);
    expect(text).not.toMatch(/\b(?:AI|smart|seamless|unlock|powered)\b/i);
    expect(text).not.toMatch(/something went wrong|oops/i);
  }
});
