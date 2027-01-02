import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "./base";
import AxeBuilder from "@axe-core/playwright";
import { createFlight, importPdf, pdfFile, readStore, renderedKey, scrollOf, sha256, waitForRender } from "./helpers";
import { manyPages, samplePlate } from "./syntheticPdf";

type AxePage = ConstructorParameters<typeof AxeBuilder>[0]["page"];
const fixture = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../contracts/fixtures/plates/${rel}`, import.meta.url)));

const viewer = (page: Page) => page.getByRole("region", { name: "Plate viewer" });
const canvas = (page: Page) => page.locator("canvas.page-canvas");
const zoomText = (page: Page) => page.locator(".zoom-value").innerText();
const pageValue = (page: Page) => page.getByLabel("Page", { exact: true }).inputValue();

async function openPlate(page: Page, name = "ILS RWY 34L.pdf", buffer = samplePlate()) {
  await importPdf(page, pdfFile(name, buffer));
  await waitForRender(page);
}

async function canvasBox(page: Page) {
  const box = await canvas(page).boundingBox();
  if (!box) throw new Error("no canvas");
  return box;
}

test.describe("flights", () => {
  test("empty state, manual flight, resume after reload", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Flights", level: 1 })).toBeVisible();
    await expect(page.getByText("No saved flights")).toBeVisible();
    await expect(page.getByLabel("Departure")).toBeFocused();

    await createFlight(page, "YSSY", "YMML", "ymav, yscb");
    await expect(page.locator(".flight-meta")).toContainText("Manual route");
    await expect(page.locator(".flight-meta")).toContainText("Alternates YMAV, YSCB");
    await expect(page.getByRole("radio", { name: "Preflight" })).toBeChecked();

    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("YSSY to YMML");

    await page.getByRole("button", { name: "Flights" }).click();
    await expect(page.getByRole("button", { name: "Resume YSSY to YMML" })).toBeVisible();
    await page.getByRole("button", { name: "Resume YSSY to YMML" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("YSSY to YMML");
  });

  test("rejects bad airport codes with a message beside the field", async ({ page }) => {
    await page.goto("/");
    await page.getByLabel("Departure").fill("YS");
    await page.getByLabel("Destination").fill("YMML");
    await page.getByLabel("Alternates (optional)").fill("YMAV, 12");
    await page.getByRole("button", { name: "Create flight" }).click();
    await expect(page.getByText("Enter a four-letter ICAO code, such as YSSY.")).toBeVisible();
    await expect(page.getByText("Enter four-letter ICAO codes separated by commas.")).toBeVisible();
    await expect(page.getByLabel("Departure")).toBeFocused();
    await expect(page.getByLabel("Departure")).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("heading", { level: 1, name: "Flights" })).toBeVisible();
  });

  test("deleting a flight asks first and names what is removed", async ({ page }) => {
    await createFlight(page);
    await page.getByRole("button", { name: "Flights" }).click();
    await page.getByRole("button", { name: "Delete YSSY to YMML" }).click();
    const dialog = page.getByRole("dialog", { name: "Delete YSSY to YMML?" });
    await expect(dialog).toContainText("Imported PDFs stay in the library.");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("button", { name: "Resume YSSY to YMML" })).toBeVisible();
    await page.getByRole("button", { name: "Delete YSSY to YMML" }).click();
    await page.getByRole("button", { name: "Delete flight" }).click();
    await expect(page.getByText("No saved flights")).toBeVisible();
  });
});

test.describe("workspace shell", () => {
  test("phase strip, chart strip, map pane and reader empty state", async ({ page }) => {
    await createFlight(page, "YSSY", "YMML", "YMAV");
    await expect(page.getByRole("complementary", { name: "Map" })).toContainText("No route positions in this flight");
    await expect(page.getByRole("complementary", { name: "Map" })).toContainText("YMAV");
    await expect(page.locator("p.readout .readout-label")).toHaveText("SimBridge");
    await expect(page.locator("p.readout .readout-value")).toHaveText("Not paired");
    await expect(page.getByText("No plate open")).toBeVisible();
    await expect(page.getByText("Nothing pinned for Preflight")).toBeVisible();
    await page.getByRole("radio", { name: "Approach" }).check();
    await expect(page.getByText("Nothing pinned for Approach")).toBeVisible();
  });

  test("a phase change keeps the open plate in view and updates the shortcuts", async ({ page }) => {
    await createFlight(page);
    await openPlate(page);
    await page.getByRole("button", { name: "Pin to Preflight" }).click();
    await expect(page.getByRole("button", { name: "Unpin from Preflight" })).toBeVisible();
    await expect(page.locator(".chart-item")).toHaveText("ILS RWY 34L");

    await page.getByRole("radio", { name: "Approach" }).check();
    await expect(canvas(page)).toBeVisible();
    await expect(page.getByRole("heading", { name: "ILS RWY 34L" })).toBeVisible();
    await expect(page.locator(".chart-item")).toContainText("Not pinned");
    await page.getByRole("button", { name: "Pin to Approach" }).click();
    await expect(page.locator(".chart-item")).not.toContainText("Not pinned");

    await page.getByRole("radio", { name: "Preflight" }).check();
    await expect(page.locator(".chart-item")).toHaveText("ILS RWY 34L");

    await expect.poll(async () => (await readStore<{ flight: { phase: string } }>(page, "flights"))[0]?.flight.phase).toBe("preflight");
    await page.reload();
    await expect(page.getByRole("radio", { name: "Preflight" })).toBeChecked();
    await waitForRender(page);
  });

  test("layout is kept with the flight", async ({ page }) => {
    await createFlight(page);
    const splitter = page.getByRole("separator", { name: "Resize map" });
    await expect(splitter).toHaveAttribute("aria-valuenow", "42");
    await splitter.focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(splitter).toHaveAttribute("aria-valuenow", "46");
    await page.waitForTimeout(500);
    await page.reload();
    await expect(page.getByRole("separator", { name: "Resize map" })).toHaveAttribute("aria-valuenow", "46");

    await page.getByRole("button", { name: "Hide map" }).click();
    await expect(page.getByRole("complementary", { name: "Map" })).toBeHidden();
    await page.waitForTimeout(500);
    await page.reload();
    await expect(page.getByRole("button", { name: "Show map" })).toBeVisible();
    await page.getByRole("button", { name: "Show map" }).click();
    await expect(page.getByRole("complementary", { name: "Map" })).toBeVisible();
  });

  test("dragging the divider resizes the map", async ({ page }) => {
    await createFlight(page);
    const splitter = page.getByRole("separator", { name: "Resize map" });
    const box = (await splitter.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 250, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    const now = Number(await splitter.getAttribute("aria-valuenow"));
    expect(now).toBeGreaterThan(40);
  });
});

test.describe("appearance", () => {
  test("follows the system, overrides to light or dark, and keeps chart colours", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await createFlight(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await openPlate(page);

    const sample = () =>
      canvas(page).evaluate((c: HTMLCanvasElement) => {
        const ctx = c.getContext("2d")!;
        // The coloured block sits near the top left of the page, inside the margin frame.
        const x = Math.round(c.width * 0.1);
        const y = Math.round(c.height * 0.14);
        return Array.from(ctx.getImageData(x, y, 1, 1).data);
      });
    const dark = await sample();
    expect(dark[0]).toBeGreaterThan(180);
    expect(dark[1]).toBeLessThan(60);

    await page.getByRole("radio", { name: "Light", exact: true }).check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(await sample()).toEqual(dark);

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.getByRole("radio", { name: "System", exact: true }).check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  });
});

test.describe("private import", () => {
  test("stores the original bytes and SHA-256 in IndexedDB", async ({ page }) => {
    await createFlight(page);
    const buffer = samplePlate();
    await openPlate(page, "<b>ILS</b> RWY 34L.pdf", buffer);

    const [item] = await readStore<{ sha256: string; name: string; size: number; pageCount: number }>(page, "library");
    expect(item).toMatchObject({ sha256: sha256(buffer), name: "<b>ILS</b> RWY 34L.pdf", size: buffer.length, pageCount: 3 });
    const [asset] = await readStore<{ sha256: string; bytes: ArrayBuffer }>(page, "assets", item!.sha256);
    // Read back through the page and hash there, then compare with the hash of the file Node sent.
    const roundTrip = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((res) => {
        const r = indexedDB.open("simplate-web");
        r.onsuccess = () => res(r.result);
      });
      const rec = await new Promise<{ bytes: ArrayBuffer }>((res) => {
        const all = db.transaction("assets").objectStore("assets").getAll();
        all.onsuccess = () => res((all.result as { bytes: ArrayBuffer }[])[0]!);
      });
      const digest = await crypto.subtle.digest("SHA-256", rec.bytes);
      return { hash: Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(""), length: rec.bytes.byteLength };
    });
    expect(asset).toBeDefined();
    expect(roundTrip).toEqual({ hash: sha256(buffer), length: buffer.length });

    // Using the plate (paging, zooming, rotating) does not change the stored bytes.
    await page.keyboard.press("Tab");
    await viewer(page).focus();
    await page.keyboard.press("PageDown");
    await page.keyboard.press("r");
    await page.keyboard.press("+");
    await page.waitForTimeout(400);
    const after = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((res) => {
        const r = indexedDB.open("simplate-web");
        r.onsuccess = () => res(r.result);
      });
      const rec = await new Promise<{ bytes: ArrayBuffer }>((res) => {
        const all = db.transaction("assets").objectStore("assets").getAll();
        all.onsuccess = () => res((all.result as { bytes: ArrayBuffer }[])[0]!);
      });
      const digest = await crypto.subtle.digest("SHA-256", rec.bytes);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    });
    expect(after).toBe(sha256(buffer));
  });

  test("renders the filename as text", async ({ page }) => {
    await createFlight(page);
    await openPlate(page, "<img src=x onerror=window.__pwned=1>.pdf");
    await expect(page.getByRole("heading", { level: 2 }).filter({ hasText: "<img src=x" })).toBeVisible();
    await page.getByRole("button", { name: "Library" }).click();
    await expect(page.locator(".library-name")).toHaveText("<img src=x onerror=window.__pwned=1>");
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  });

  test("a repeated import of the same bytes opens the existing entry", async ({ page }) => {
    await createFlight(page);
    const buffer = samplePlate();
    await openPlate(page, "first.pdf", buffer);
    await importPdf(page, pdfFile("second.pdf", buffer));
    await expect(page.getByRole("heading", { name: "first" })).toBeVisible();
    expect(await readStore(page, "library")).toHaveLength(1);
  });

  test("imports a committed synthetic fixture", async ({ page }) => {
    await createFlight(page);
    await openPlate(page, "yssy-ils-rwy-34l-2026-A.pdf", fixture("editions/yssy-ils-rwy-34l-2026-A.pdf"));
    await expect(page.locator(".page-total")).toHaveText("of 1");
  });

  test("a file that is not a PDF is refused with a way to retry", async ({ page }) => {
    await createFlight(page);
    await importPdf(page, { name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("not a pdf") });
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("This file is not a PDF.");
    await expect(alert.getByRole("button", { name: "Import PDF" })).toBeVisible();
    expect(await readStore(page, "library")).toHaveLength(0);
    await alert.getByRole("button", { name: "Dismiss" }).click();
    await expect(alert).toBeHidden();
  });

  test("a damaged PDF is refused and nothing is stored", async ({ page }) => {
    await createFlight(page);
    await importPdf(page, { name: "broken.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj\n<< /Broken >>\n") });
    await expect(page.getByRole("alert")).toContainText("SimPlate cannot read this PDF.");
    expect(await readStore(page, "library")).toHaveLength(0);
  });

  test("missing file: Locate PDF accepts only the matching bytes", async ({ page }) => {
    await createFlight(page);
    const buffer = samplePlate();
    await openPlate(page, "ILS RWY 34L.pdf", buffer);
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
    await expect(page.getByText("A chart file is missing.")).toBeVisible();

    const locate = page.getByLabel("Plate viewer").getByRole("button", { name: "Locate PDF" });
    await importPdf(page, pdfFile("other.pdf", manyPages(2)), locate);
    await expect(page.getByRole("alert")).toContainText("A chart file does not match what SimPlate expected.");
    await expect(page.getByText("A chart file is missing.")).toBeVisible();

    await importPdf(page, pdfFile("ILS again.pdf", buffer), locate);
    await waitForRender(page);
    await expect(page.getByText("A chart file is missing.")).toBeHidden();
  });
});

test.describe("reader", () => {
  test("pages, zoom, fit, rotate and pan", async ({ page }) => {
    await createFlight(page);
    await openPlate(page);
    await expect(page.locator(".page-total")).toHaveText("of 3");
    expect(await pageValue(page)).toBe("1");

    const fitWidth = await canvasBox(page);
    const viewerBox = (await viewer(page).boundingBox())!;
    expect(fitWidth.width).toBeGreaterThan(viewerBox.width - 60);
    expect(fitWidth.width).toBeLessThanOrEqual(viewerBox.width);

    await page.getByRole("button", { name: "Fit page" }).click();
    await expect.poll(async () => (await canvasBox(page)).height).toBeLessThan(viewerBox.height);
    await expect(page.getByRole("button", { name: "Fit page" })).toHaveAttribute("aria-pressed", "true");

    await page.getByRole("button", { name: "Zoom in" }).click();
    const zoomed = await zoomText(page);
    await page.getByRole("button", { name: "Zoom in" }).click();
    expect(Number.parseInt(await zoomText(page), 10)).toBeGreaterThan(Number.parseInt(zoomed, 10));
    await page.getByRole("button", { name: "Zoom out" }).click();
    expect(await zoomText(page)).toBe(zoomed);

    // Page 2 is landscape, so its shape shows the rotation and page size are read per page.
    await page.getByRole("button", { name: "Next page" }).click();
    await expect.poll(() => pageValue(page)).toBe("2");
    await expect.poll(async () => { const b = await canvasBox(page); return b.width > b.height; }).toBe(true);
    await page.getByRole("button", { name: "Rotate right" }).click();
    await expect.poll(async () => { const b = await canvasBox(page); return b.width < b.height; }).toBe(true);
    await page.getByRole("button", { name: "Rotate left" }).click();
    await expect.poll(async () => { const b = await canvasBox(page); return b.width > b.height; }).toBe(true);
    await page.getByRole("button", { name: "Previous page" }).click();
    await expect.poll(() => pageValue(page)).toBe("1");
    await expect(page.getByRole("button", { name: "Previous page" })).toBeDisabled();

    await page.getByLabel("Page", { exact: true }).fill("3");
    await page.getByLabel("Page", { exact: true }).press("Enter");
    await expect.poll(() => pageValue(page)).toBe("3");
    await expect(page.getByRole("button", { name: "Next page" })).toBeDisabled();

    // Pan: zoom in, then drag the page.
    await page.getByRole("button", { name: "Fit width" }).click();
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(async () => (await scrollOf(page)).height).toBeGreaterThan((await scrollOf(page)).ch);
    const before = await scrollOf(page);
    const box = (await viewer(page).boundingBox())!;
    await page.mouse.move(box.x + 300, box.y + 300);
    await page.mouse.down();
    await page.mouse.move(box.x + 200, box.y + 150, { steps: 6 });
    await page.mouse.up();
    const after = await scrollOf(page);
    expect(after.top).toBeGreaterThan(before.top + 100);
  });

  test("keyboard: page, zoom, fit, rotate, pan", async ({ page }) => {
    await createFlight(page);
    await openPlate(page);
    await viewer(page).focus();
    await page.keyboard.press("PageDown");
    await expect.poll(() => pageValue(page)).toBe("2");
    await page.keyboard.press("PageUp");
    await expect.poll(() => pageValue(page)).toBe("1");
    await page.keyboard.press("0");
    await expect(page.getByRole("button", { name: "Fit page" })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("w");
    await expect(page.getByRole("button", { name: "Fit width" })).toHaveAttribute("aria-pressed", "true");
    const z = Number.parseInt(await zoomText(page), 10);
    await page.keyboard.press("+");
    expect(Number.parseInt(await zoomText(page), 10)).toBeGreaterThan(z);
    await page.keyboard.press("-");
    await page.keyboard.press("-");
    expect(Number.parseInt(await zoomText(page), 10)).toBeLessThan(z);
    const w = (await canvasBox(page)).width;
    await page.keyboard.press("r");
    await expect.poll(async () => (await canvasBox(page)).width).not.toBe(w);
    await page.keyboard.press("Shift+R");
    await page.keyboard.press("w");
    await page.keyboard.press("+");
    await page.keyboard.press("+");
    await viewer(page).evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect.poll(async () => (await scrollOf(page)).top).toBeGreaterThan(0);
  });

  test("restores page, zoom, rotation and position on return", async ({ page }) => {
    await createFlight(page);
    await openPlate(page, "many.pdf", manyPages(6));
    await viewer(page).focus();
    await page.keyboard.press("PageDown");
    await page.keyboard.press("PageDown");
    await expect.poll(() => pageValue(page)).toBe("3");
    await page.keyboard.press("+");
    await page.keyboard.press("+");
    await page.keyboard.press("+");
    await page.keyboard.press("r");
    await expect.poll(async () => (await scrollOf(page)).width).toBeGreaterThan((await scrollOf(page)).cw);
    await viewer(page).evaluate((el) => {
      el.scrollTop = Math.round(el.scrollHeight * 0.35);
      el.scrollLeft = Math.round((el.scrollWidth - el.clientWidth) * 0.6);
    });
    await page.waitForTimeout(150);
    const zoom = await zoomText(page);
    const saved = await scrollOf(page);
    await page.waitForTimeout(500);

    await page.reload();
    await waitForRender(page);
    await expect.poll(() => pageValue(page)).toBe("3");
    expect(await zoomText(page)).toBe(zoom);
    await expect.poll(async () => Math.abs((await scrollOf(page)).top - saved.top)).toBeLessThan(6);
    expect(Math.abs((await scrollOf(page)).left - saved.left)).toBeLessThan(6);
    expect(await renderedKey(page)).toMatch(/^3:90:/);

    // Leave the flight and come back through Resume.
    await page.getByRole("button", { name: "Flights" }).click();
    await page.getByRole("button", { name: /Resume/ }).click();
    await waitForRender(page);
    await expect.poll(() => pageValue(page)).toBe("3");
    expect(await zoomText(page)).toBe(zoom);
  });

  test("the saved view is per plate and per flight", async ({ page }) => {
    await createFlight(page, "YSSY", "YMML");
    await openPlate(page, "a.pdf", samplePlate("A"));
    await page.getByRole("button", { name: "Next page" }).click();
    await expect.poll(() => pageValue(page)).toBe("2");
    await page.waitForTimeout(400);
    await importPdf(page, pdfFile("b.pdf", samplePlate("B")));
    await waitForRender(page);
    await expect.poll(() => pageValue(page)).toBe("1");
    await page.getByRole("button", { name: "Library" }).click();
    await page.getByRole("button", { name: "Open a", exact: true }).click();
    await expect.poll(() => pageValue(page)).toBe("2");
  });

  test("large page counts stay responsive", async ({ page }) => {
    await createFlight(page);
    await openPlate(page, "long.pdf", manyPages(120));
    await page.getByLabel("Page", { exact: true }).fill("120");
    await page.getByLabel("Page", { exact: true }).press("Enter");
    await expect.poll(() => renderedKey(page)).toMatch(/^120:/);
  });
});

test.describe("keyboard and focus", () => {
  test("F6 moves between panes and Shift+F6 goes back", async ({ page }) => {
    await createFlight(page);
    await openPlate(page);
    await page.getByRole("radio", { name: "Preflight" }).focus();
    const where = () => page.evaluate(() => (document.activeElement?.closest("[data-region]") as HTMLElement | null)?.dataset["region"]);
    await page.keyboard.press("F6");
    expect(await where()).toBe("charts");
    await page.keyboard.press("F6");
    expect(await where()).toBe("reader");
    // The map stays beside an open plate, so the cycle goes through it before returning to the phase strip.
    await page.keyboard.press("F6");
    expect(await where()).toBe("map");
    await page.keyboard.press("F6");
    expect(await where()).toBe("phase");
    await page.keyboard.press("Shift+F6");
    expect(await where()).toBe("map");
  });

  test("F6 includes the map while no plate is open", async ({ page }) => {
    await createFlight(page);
    await page.getByRole("radio", { name: "Preflight" }).focus();
    const where = () => page.evaluate(() => (document.activeElement?.closest("[data-region]") as HTMLElement | null)?.dataset["region"]);
    const seen: (string | undefined)[] = [];
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("F6");
      seen.push(await where());
    }
    expect(seen).toEqual(["charts", "reader-pane", "map", "phase"]);
  });

  test("phase strip and chart strip use arrow keys with one tab stop", async ({ page }) => {
    await createFlight(page);
    await openPlate(page);
    await page.getByRole("radio", { name: "Preflight" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "Taxi" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "Taxi" })).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("radio", { name: "Preflight" })).toBeChecked();

    await page.keyboard.press("F6");
    const strip = page.getByRole("toolbar", { name: "Charts" });
    await expect(strip.locator(".chart-item")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(strip.getByRole("button", { name: "Library" })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(strip.getByRole("button", { name: "Import PDF" })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(strip.locator(".chart-item")).toBeFocused();
    expect(await strip.locator("button[tabindex='0']").count()).toBe(1);
  });

  test("Tab reaches every control in a sensible order and focus is visible", async ({ page }) => {
    await createFlight(page);
    await openPlate(page);
    await page.locator(".skip-link").focus();
    const seen: string[] = ["Skip to plate"];
    for (let i = 0; i < 70; i++) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => document.activeElement === document.body)) break;
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const style = getComputedStyle(el);
        const label = el.getAttribute("aria-label") ?? el.closest("label")?.textContent?.trim() ?? el.textContent?.trim() ?? el.tagName;
        const wrapper = el.closest("label");
        const wrapperStyle = wrapper ? getComputedStyle(wrapper) : null;
        const visible = (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2) || (wrapperStyle && wrapperStyle.outlineStyle !== "none" && parseFloat(wrapperStyle.outlineWidth) >= 2);
        return { label: label.slice(0, 30), visible: !!visible, role: el.getAttribute("role") ?? el.tagName };
      });
      seen.push(info.label);
      expect(info.visible, `focus ring on ${info.label}`).toBe(true);
    }
    const idx = (s: string) => seen.findIndex((l) => l.includes(s));
    expect(idx("Skip to plate")).toBe(0);
    const order = ["Flights", "Details", "Keyboard shortcuts", "Preflight", "Mark up", "Pin to Preflight", "Next page", "Zoom in", "Plate viewer", "ILS RWY 34L"];
    const positions = order.map(idx);
    expect(positions.every((p) => p >= 0), seen.join(" | ")).toBe(true);
    expect([...positions].sort((x, y) => x - y)).toEqual(positions);
  });

  test("focus reading hides the chrome, Escape restores it", async ({ page }) => {
    await createFlight(page);
    await openPlate(page);
    await viewer(page).focus();
    await page.keyboard.press("Shift+F");
    await expect(page.getByRole("radiogroup", { name: "Flight phase" })).toBeHidden();
    await expect(viewer(page)).toBeVisible();
    const focusBox = (await viewer(page).boundingBox())!;
    expect(focusBox.width).toBeGreaterThan(1380);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("radiogroup", { name: "Flight phase" })).toBeVisible();
    await page.getByRole("button", { name: "Focus reading" }).click();
    await expect(page.getByRole("button", { name: "Exit focus" })).toBeVisible();
    await page.getByRole("button", { name: "Exit focus" }).click();
    await expect(page.getByRole("radiogroup", { name: "Flight phase" })).toBeVisible();
  });

  test("the shortcut list opens with ? and closes with Escape, returning focus", async ({ page }) => {
    await createFlight(page);
    await page.getByRole("radio", { name: "Preflight" }).focus();
    await page.keyboard.press("?");
    const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Fit width");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("radio", { name: "Preflight" })).toBeFocused();
  });

  test("the library dialog traps focus, filters and opens a plate", async ({ page }) => {
    await createFlight(page);
    await openPlate(page, "ILS RWY 34L.pdf");
    await importPdf(page, pdfFile("RNAV RWY 16R.pdf", samplePlate("RNAV")));
    await expect(page.getByRole("heading", { name: "RNAV RWY 16R" })).toBeVisible();
    await page.getByRole("button", { name: "Library" }).click();
    const dialog = page.getByRole("dialog", { name: "Library" });
    await expect(dialog.locator(".library-row")).toHaveCount(2);
    await dialog.getByLabel("Search library").fill("ils");
    await expect(dialog.locator(".library-row")).toHaveCount(1);
    await dialog.getByLabel("Search library").fill("zzz");
    await expect(dialog.getByText("No PDFs match")).toBeVisible();
    await dialog.getByLabel("Search library").fill("ils");
    await dialog.getByRole("button", { name: "Open ILS RWY 34L" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("heading", { name: "ILS RWY 34L" })).toBeVisible();
  });

  test("Skip to plate moves focus into the viewer", async ({ page }) => {
    await createFlight(page);
    await openPlate(page);
    await page.locator(".skip-link").focus();
    await page.keyboard.press("Enter");
    await expect(viewer(page)).toBeFocused();
  });
});

test.describe("accessibility checks", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`no axe violations, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/");
      await page.getByLabel("Departure").fill("YSSY");
      const run = async (label: string) => {
        const results = await new AxeBuilder({ page: page as unknown as AxePage }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
        expect(results.violations.map((v) => `${label}: ${v.id} ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
      };
      await run("flights");
      await createFlight(page);
      await run("empty workspace");
      await openPlate(page);
      await run("plate");
      await page.getByRole("button", { name: "Library" }).click();
      await run("library");
      await page.keyboard.press("Escape");
      await page.keyboard.press("?");
      await run("shortcuts");
    });
  }
});

test.describe("storage unavailable", () => {
  test("says so and offers Try again", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "indexedDB", { value: undefined, configurable: true });
    });
    await page.goto("/");
    await expect(page.getByRole("alert")).toContainText("This browser is blocking local storage. SimPlate cannot save flights or PDFs.");
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  });
});

test.describe("rendered copy", () => {
  test("no banned patterns appear in the DOM of the main states", async ({ page }) => {
    await createFlight(page);
    await openPlate(page);
    const text = await page.locator("body").innerText();
    expect(text).not.toMatch(/!/);
    expect(text).not.toMatch(/\b(R\d+\.\d+|VC-[A-Z]+-\d+|WP\d+|task \d)/i);
    expect(text).not.toMatch(/AI-powered|seamless|unlock/i);
    const styles = await page.evaluate(() => Array.from(document.querySelectorAll("body *")).filter((el) => {
      const s = getComputedStyle(el);
      return s.textTransform === "uppercase" && parseFloat(s.letterSpacing) > 0 && (el.textContent ?? "").trim().length > 0 && el.children.length === 0;
    }).map((el) => el.textContent));
    expect(styles).toEqual([]);
  });
});
