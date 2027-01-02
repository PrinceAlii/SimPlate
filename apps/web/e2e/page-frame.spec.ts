import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./base";
import { box, calibrate, canvas, CHECK, fractionsOf, geoOf, openPanel, openPlate, OUTLINE, panel, REFERENCES, showPreview, status, viewer } from "./calibrationHelpers";
import { createFlight, importPdf, pdfFile, readStore, sha256, waitForRender } from "./helpers";
import { buildPdf, markerPlate, PORTRAIT } from "./syntheticPdf";

/**
 * Calibration points and annotations are stored on the upright page: the crop rect with the page's own
 * /Rotate applied, as iOS does. The reader's rotate buttons turn the display above that frame. The
 * expected values come from contracts/testdata/calibration/page-frame-vectors.synthetic.json. Every PDF
 * here is synthetic.
 */

type Pair = [number, number];
type Rotation = 0 | 90 | 180 | 270;
const ROTATIONS: Rotation[] = [0, 90, 180, 270];

interface Control { page: Pair; coordinate: Pair }
interface Fixture {
  markerPage: { byRotate: { rotate: Rotation; red: { upright: Pair }; green: { upright: Pair } }[] };
  sameChart: {
    binding: { edition: string };
    chartClass: string;
    policy: { maximumResidualMeters: number; minimumReferencePageSpan: number };
    uprightReferencePoints: Control[];
    uprightCheckPoints: Control[];
    locate: { coordinate: Pair; expectedUpright: Pair }[];
    storedFrameByRotate: { rotate: Rotation; referencePages: Pair[]; checkPages: Pair[]; validRegion: Pair[] }[];
    uprightValidRegion: Pair[];
  };
}
const fixture = JSON.parse(readFileSync(new URL("../../../contracts/testdata/calibration/page-frame-vectors.synthetic.json", import.meta.url), "utf8")) as Fixture;

/** A point at fractions of the display with the reader turned `view` degrees, as a point on the upright page. */
function uprightFromDisplay([u, v]: Pair, view: Rotation): Pair {
  switch (view) {
    case 90: return [v, 1 - u];
    case 180: return [1 - u, 1 - v];
    case 270: return [1 - v, u];
    default: return [u, v];
  }
}

async function turnReader(page: Page, times: number) {
  await viewer(page).focus();
  for (let i = 0; i < times; i += 1) await page.keyboard.press("r");
  await page.waitForTimeout(400);
}

interface StoredCalibration {
  pageFrame?: string;
  binding: { assetSha256: string; edition: string; page: number; frame: string | null };
  referencePoints: { page: { x: number; y: number } }[];
  checkPoints: { page: { x: number; y: number } }[];
  validRegion: { x: number; y: number }[];
}

const expectPoint = (actual: { x: number; y: number } | undefined, expected: Pair, label: string) => {
  expect(actual?.x, `${label} x`).toBeCloseTo(expected[0], 2);
  expect(actual?.y, `${label} y`).toBeCloseTo(expected[1], 2);
};

test.describe("page as displayed", () => {
  for (const rotate of ROTATIONS) {
    test(`a page with /Rotate ${rotate} is drawn where the shared vectors say`, async ({ page }) => {
      await createFlight(page);
      await importPdf(page, pdfFile("Marker.pdf", markerPlate(rotate)));
      await waitForRender(page);
      await page.getByRole("button", { name: "Fit page" }).click();
      await page.waitForTimeout(300);
      await waitForRender(page);

      const centers = await canvas(page).evaluate((element) => {
        const bitmap = element as HTMLCanvasElement;
        const { data, width, height } = bitmap.getContext("2d")!.getImageData(0, 0, bitmap.width, bitmap.height);
        const found = { red: { x: 0, y: 0, n: 0 }, green: { x: 0, y: 0, n: 0 } };
        for (let row = 0; row < height; row += 1) {
          for (let column = 0; column < width; column += 1) {
            const at = (row * width + column) * 4;
            const [r, g, b] = [data[at]!, data[at + 1]!, data[at + 2]!];
            const key = r > 200 && g < 60 && b < 60 ? "red" : g > 120 && r < 60 && b < 60 ? "green" : null;
            if (key === null) continue;
            found[key].x += column;
            found[key].y += row;
            found[key].n += 1;
          }
        }
        return {
          width,
          height,
          red: [found.red.x / found.red.n / width, found.red.y / found.red.n / height],
          green: [found.green.x / found.green.n / width, found.green.y / found.green.n / height],
          counts: [found.red.n, found.green.n],
        };
      });
      expect(centers.counts[0]).toBeGreaterThan(50);
      expect(centers.counts[1]).toBeGreaterThan(50);
      const row = fixture.markerPage.byRotate.find((r) => r.rotate === rotate)!;
      // The page is upright: a quarter turn makes it taller than wide.
      expect(centers.width > centers.height).toBe(rotate === 0 || rotate === 180);
      expect(centers.red[0]).toBeCloseTo(row.red.upright[0], 1);
      expect(centers.red[1]).toBeCloseTo(row.red.upright[1], 1);
      expect(centers.green[0]).toBeCloseTo(row.green.upright[0], 1);
      expect(centers.green[1]).toBeCloseTo(row.green.upright[1], 1);
    });
  }
});

test.describe("calibration on the upright page", () => {
  for (const rotate of ROTATIONS) {
    for (const turns of [0, 1]) {
      const view = (turns * 90) as Rotation;
      test(`page /Rotate ${rotate} with the reader turned ${view}: same points, same preview`, async ({ page }) => {
        const plate = buildPdf([{ ...PORTRAIT, title: "Rotated plate", rotate }]);
        await openPlate(page, plate, "Rotated.pdf");
        const b = await box(page);
        expect(b.width > b.height).toBe(rotate === 90 || rotate === 270);
        await turnReader(page, turns);
        await calibrate(page);

        const [record] = await readStore<StoredCalibration>(page, "calibrations");
        expect(record?.pageFrame).toBe("upright");
        expect(record?.binding).toEqual({ assetSha256: sha256(plate), edition: "26NOV2026", page: 1, frame: null });
        REFERENCES.forEach((click, index) => expectPoint(record?.referencePoints[index]?.page, uprightFromDisplay(click, view), `reference ${index + 1}`));
        expectPoint(record?.checkPoints[0]?.page, uprightFromDisplay(CHECK, view), "check point");
        OUTLINE.forEach((click, index) => expectPoint(record?.validRegion[index], uprightFromDisplay(click, view), `outline ${index + 1}`));

        // The typed position appears where the same chart spot is on screen, and follows the reader when it turns.
        await panel(page).getByRole("button", { name: "Preview position" }).click();
        const marker = page.locator(".calibration-layer g").filter({ has: page.locator("title", { hasText: "Preview position" }) });
        await showPreview(page, geoOf(0.3, 0.6).latitude, geoOf(0.3, 0.6).longitude);
        await expect(marker).toHaveCount(1);
        let spot = await fractionsOf(page, marker.locator("circle").first());
        expect(spot.u).toBeCloseTo(0.3, 1);
        expect(spot.v).toBeCloseTo(0.6, 1);
        await turnReader(page, 1);
        spot = await fractionsOf(page, marker.locator("circle").first());
        expect(spot.u).toBeCloseTo(1 - 0.6, 1);
        expect(spot.v).toBeCloseTo(0.3, 1);
      });
    }
  }
});

test.describe("calibrations saved in the old frame", () => {
  async function putRecord(page: Page, key: string, record: unknown) {
    await page.evaluate(
      ([storeKey, value]) =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("simplate-web");
          open.onerror = () => reject(open.error ?? new Error("open failed"));
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction("calibrations", "readwrite");
            tx.objectStore("calibrations").put(value, storeKey);
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error ?? new Error("write failed"));
          };
        }),
      [key, record] as const,
    );
  }

  for (const rotate of ROTATIONS) {
    test(`a record saved for a page with /Rotate ${rotate} is converted and shows the same spot`, async ({ page }) => {
      const plate = buildPdf([{ ...PORTRAIT, title: "Rotated plate", rotate }]);
      await openPlate(page, plate, "Rotated.pdf");
      const sha = sha256(plate);
      const chart = fixture.sameChart;
      const row = chart.storedFrameByRotate.find((r) => r.rotate === rotate)!;
      const controls = (pages: Pair[], source: Control[]) => pages.map((p, i) => ({ page: { x: p[0], y: p[1] }, coordinate: { latitude: source[i]!.coordinate[0], longitude: source[i]!.coordinate[1] } }));
      // What the web app saved before the upright frame: stored-page points and no frame marker.
      const legacy = {
        schemaVersion: 1,
        binding: { assetSha256: sha, edition: chart.binding.edition, page: 1, frame: null },
        kind: "affine",
        chartClass: chart.chartClass,
        policy: chart.policy,
        referencePoints: controls(row.referencePages, chart.uprightReferencePoints),
        checkPoints: controls(row.checkPages, chart.uprightCheckPoints),
        validRegion: row.validRegion.map((p) => ({ x: p[0], y: p[1] })),
        regionApprovedAt: "2027-01-01T00:00:00.000Z",
        savedAt: "2027-01-01T00:00:00.000Z",
      };
      await putRecord(page, `${sha}|1|`, legacy);
      await page.reload();
      await waitForRender(page);
      await expect(status(page)).toHaveText(`Calibrated, edition ${chart.binding.edition}`);

      // Stored again in the upright frame, with the points the iOS app would hold.
      await expect.poll(async () => (await readStore<StoredCalibration>(page, "calibrations"))[0]?.pageFrame).toBe("upright");
      const [record] = await readStore<StoredCalibration>(page, "calibrations");
      chart.uprightReferencePoints.forEach((control, index) => expectPoint(record?.referencePoints[index]?.page, control.page, `reference ${index + 1}`));
      chart.uprightValidRegion.forEach((corner, index) => expectPoint(record?.validRegion[index], corner, `outline ${index + 1}`));

      await page.getByRole("button", { name: "Calibration", exact: true }).click();
      await panel(page).getByRole("button", { name: "Preview position" }).click();
      await page.waitForTimeout(300);
      const marker = page.locator(".calibration-layer g").filter({ has: page.locator("title", { hasText: "Preview position" }) });
      const target = chart.locate[0]!;
      await showPreview(page, String(target.coordinate[0]), String(target.coordinate[1]));
      await expect(marker).toHaveCount(1);
      const spot = await fractionsOf(page, marker.locator("circle").first());
      expect(spot.u).toBeCloseTo(target.expectedUpright[0], 1);
      expect(spot.v).toBeCloseTo(target.expectedUpright[1], 1);
    });
  }

  test("a record whose file no longer matches its hash is not converted or used, and the page says to calibrate again", async ({ page }) => {
    const plate = buildPdf([{ ...PORTRAIT, title: "Rotated plate", rotate: 90 }]);
    await openPlate(page, plate, "Rotated.pdf");
    const sha = sha256(plate);
    const chart = fixture.sameChart;
    const row = chart.storedFrameByRotate.find((r) => r.rotate === 90)!;
    const controls = (pages: Pair[], source: Control[]) => pages.map((p, i) => ({ page: { x: p[0], y: p[1] }, coordinate: { latitude: source[i]!.coordinate[0], longitude: source[i]!.coordinate[1] } }));
    await putRecord(page, `${sha}|1|`, {
      schemaVersion: 1,
      binding: { assetSha256: sha, edition: chart.binding.edition, page: 1, frame: null },
      kind: "affine",
      chartClass: chart.chartClass,
      policy: chart.policy,
      referencePoints: controls(row.referencePages, chart.uprightReferencePoints),
      checkPoints: controls(row.checkPages, chart.uprightCheckPoints),
      validRegion: row.validRegion.map((p) => ({ x: p[0], y: p[1] })),
      regionApprovedAt: "2027-01-01T00:00:00.000Z",
      savedAt: "2027-01-01T00:00:00.000Z",
    });
    // One extra byte after the end of the file: it still opens, but it no longer hashes to the record's SHA-256.
    await page.evaluate(
      (hash) =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("simplate-web");
          open.onerror = () => reject(open.error ?? new Error("open failed"));
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction("assets", "readwrite");
            const assets = tx.objectStore("assets");
            const read = assets.get(hash);
            read.onsuccess = () => {
              const asset = read.result as { bytes: ArrayBuffer };
              const longer = new Uint8Array(asset.bytes.byteLength + 1);
              longer.set(new Uint8Array(asset.bytes));
              longer[longer.length - 1] = 10;
              assets.put({ ...asset, bytes: longer.buffer });
            };
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error ?? new Error("write failed"));
          };
        }),
      sha,
    );
    await page.reload();
    await waitForRender(page);
    await expect(status(page)).toHaveText(`Calibrate again, edition ${chart.binding.edition}`);
    await expect(status(page)).toHaveClass(/is-problem/);
    expect((await readStore<StoredCalibration>(page, "calibrations"))[0]?.pageFrame).toBeUndefined();
  });

  test("the editor opens a converted record with its points where they were placed", async ({ page }) => {
    const plate = buildPdf([{ ...PORTRAIT, title: "Rotated plate", rotate: 90 }]);
    await openPlate(page, plate, "Rotated.pdf");
    await calibrate(page);
    // Rewrite the record as the old app would have saved it: stored-page points, no marker.
    const [record] = await readStore<StoredCalibration>(page, "calibrations");
    const old = (p: { x: number; y: number }) => ({ x: p.y, y: 1 - p.x });
    const legacy = {
      ...record,
      pageFrame: undefined,
      referencePoints: record!.referencePoints.map((c) => ({ ...c, page: old(c.page) })),
      checkPoints: record!.checkPoints.map((c) => ({ ...c, page: old(c.page) })),
      validRegion: record!.validRegion.map(old),
    };
    await putRecord(page, `${sha256(plate)}|1|`, legacy);
    await page.reload();
    await waitForRender(page);
    await expect(status(page)).toHaveText("Calibrated, edition 26NOV2026");
    await openPanel(page);
    const marker = page.locator(".calibration-layer g").filter({ has: page.locator("title", { hasText: "Reference point 1" }) });
    const spot = await fractionsOf(page, marker.locator("circle").first());
    expect(spot.u).toBeCloseTo(REFERENCES[0]![0], 1);
    expect(spot.v).toBeCloseTo(REFERENCES[0]![1], 1);
  });
});

test.describe("annotations on the upright page", () => {
  for (const rotate of ROTATIONS) {
    test(`a rectangle on a page with /Rotate ${rotate}, reader turned 90, is stored on the upright page`, async ({ page }) => {
      await openPlate(page, buildPdf([{ ...PORTRAIT, title: "Rotated plate", rotate }]), "Rotated.pdf");
      await turnReader(page, 1);
      await page.getByRole("button", { name: "Mark up" }).click();
      await expect(page.getByRole("toolbar", { name: "Markup tools" })).toBeVisible();
      await page.getByRole("button", { name: "Rectangle", exact: true }).click();
      const b = await box(page);
      const from: Pair = [0.2, 0.3];
      const to: Pair = [0.4, 0.5];
      await page.mouse.move(b.x + b.width * from[0], b.y + b.height * from[1]);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width * 0.3, b.y + b.height * 0.4, { steps: 4 });
      await page.mouse.move(b.x + b.width * to[0], b.y + b.height * to[1], { steps: 4 });
      await page.mouse.up();
      await expect.poll(async () => (await readStore(page, "annotations")).length).toBeGreaterThan(1);
      const steps = await readStore<{ type: string; op?: { element?: { kind: string; points?: Pair[] } } }>(page, "annotations");
      const element = steps.find((s) => s.op?.element?.kind === "rect")?.op?.element;
      // The same stored points on every /Rotate: only the reader's own turn changes them.
      const [first, second] = [uprightFromDisplay(from, 90), uprightFromDisplay(to, 90)];
      expect(element?.points?.[0]?.[0]).toBeCloseTo(first[0], 1);
      expect(element?.points?.[0]?.[1]).toBeCloseTo(first[1], 1);
      expect(element?.points?.[1]?.[0]).toBeCloseTo(second[0], 1);
      expect(element?.points?.[1]?.[1]).toBeCloseTo(second[1], 1);
    });
  }
});
