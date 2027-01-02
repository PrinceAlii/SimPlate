import { readFileSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./base";
import AxeBuilder from "@axe-core/playwright";
import { createFlight, importFlightFile, importPdf, pdfFile, readStore, sampleFile, sha256, waitForRender } from "./helpers";
import { samplePlate } from "./syntheticPdf";

type AxePage = ConstructorParameters<typeof AxeBuilder>[0]["page"];

const layer = (page: Page) => page.locator("svg.annotation-layer");
const marks = (page: Page) => layer(page).locator("> *");
const canvas = (page: Page) => page.locator("canvas.page-canvas");

async function openDetails(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Details" }).click();
  const dialog = page.getByRole("dialog", { name: "Flight details" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function setChoice(dialog: Locator, label: string, value: string) {
  await dialog.getByLabel(label, { exact: true }).fill(value);
  await dialog.getByRole("button", { name: `Set ${label}` }).click();
}

async function closeDialog(page: Page) {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
}

async function flightRecord(page: Page) {
  const [record] = await readStore<{ flight: import("@simplate/domain").Flight }>(page, "flights");
  return record!.flight;
}

test.describe("header and map space", () => {
  test("the header says no SimBridge is paired and never claims a simulator state", async ({ page }) => {
    await createFlight(page);
    await expect(page.locator("p.readout")).toHaveText("SimBridgeNot paired");
    const text = await page.locator("body").innerText();
    expect(text).not.toMatch(/disconnected|connected to the simulator|simulator paused/i);
  });

  test("an open plate leaves the map beside it, and hiding the map gives the reader the whole area", async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 600 });
    await createFlight(page);
    await expect(page.getByRole("complementary", { name: "Map" })).toBeVisible();
    await importPdf(page, pdfFile("ILS RWY 34L.pdf", samplePlate()));
    await waitForRender(page);
    await expect(page.getByRole("complementary", { name: "Map" })).toBeVisible();
    await page.getByRole("button", { name: "Hide map" }).click();
    await expect(page.getByRole("complementary", { name: "Map" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Show map" })).toBeVisible();
    const panes = (await page.locator("main.panes").boundingBox())!;
    const reader = (await page.locator("section.reader-pane").boundingBox())!;
    expect(reader.height).toBeGreaterThan(panes.height - 80);
    expect(reader.width).toBeGreaterThan(panes.width - 20);
    const viewer = (await page.getByRole("region", { name: "Plate viewer" }).boundingBox())!;
    // The Show map bar takes one row below the reader.
    expect(viewer.height).toBeGreaterThan(250);
    await page.getByRole("button", { name: "Show map" }).click();
    await expect(page.getByRole("complementary", { name: "Map" })).toBeVisible();
  });

  test("on a wide window the reader is the larger pane and the map sits beside it", async ({ page }) => {
    await createFlight(page);
    await importPdf(page, pdfFile("ILS RWY 34L.pdf", samplePlate()));
    await waitForRender(page);
    const reader = (await page.locator("section.reader-pane").boundingBox())!;
    const map = (await page.getByRole("complementary", { name: "Map" }).boundingBox())!;
    expect(reader.width).toBeGreaterThan(map.width * 1.8);
    expect(map.x).toBeGreaterThan(reader.x + reader.width);
  });
});

test.describe("flight files", () => {
  test("imports a SimBrief OFP from JSON and from XML", async ({ page }) => {
    for (const name of ["simbrief-ofp.synthetic.json", "simbrief-ofp.synthetic.xml"]) {
      await page.goto("/");
      await page.evaluate(() => indexedDB.deleteDatabase("simplate-web"));
      await importFlightFile(page, name, sampleFile(name));
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("YSSY to YMML");
      await expect(page.locator(".flight-meta")).toContainText("SimBrief route");
      await expect(page.locator(".flight-meta")).toContainText("Alternates YMAV");
      await expect(page.locator(".flight-meta")).toContainText("Route cycle 2613");
      const dialog = await openDetails(page);
      await expect(dialog.getByLabel("Departure runway", { exact: true })).toHaveValue("34L");
      await expect(dialog.getByLabel("Arrival runway", { exact: true })).toHaveValue("16");
      const flight = await flightRecord(page);
      expect(flight.route.source).toBe("simbrief");
      expect(flight.route.waypoints?.length).toBeGreaterThan(1);
      await closeDialog(page);
      await page.getByRole("button", { name: "Flights" }).click();
      await page.getByRole("button", { name: /^Delete/ }).click();
      await page.getByRole("button", { name: "Delete flight" }).click();
    }
  });

  test("imports an MSFS PLN and exports it again", async ({ page }) => {
    await importFlightFile(page, "route.pln", sampleFile("route-ymml-yscb.synthetic.pln"));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("YMML to YSCB");
    await expect(page.locator(".flight-meta")).toContainText("MSFS flight plan");
    const dialog = await openDetails(page);
    await expect(dialog.getByLabel("Departure runway", { exact: true })).toHaveValue("27");
    const download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Export .PLN" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("YMML-YSCB.pln");
    const text = readFileSync(await file.path(), "utf8");
    expect(text).toContain("<DepartureID>YMML</DepartureID>");
    expect(text).toContain("<DestinationID>YSCB</DestinationID>");
    expect(text).toContain("<RunwayNumberFP>27</RunwayNumberFP>");
  });

  test("a manual route has no airport positions, so export says why", async ({ page }) => {
    await createFlight(page);
    const dialog = await openDetails(page);
    await dialog.getByRole("button", { name: "Export .PLN" }).click();
    await expect(dialog.getByText("YSSY has no position in this route, so the plan cannot be exported.")).toBeVisible();
  });

  test("a file that is not a flight plan is refused in authored words and nothing is saved", async ({ page }) => {
    await importFlightFile(page, "notes.txt", Buffer.from("<html><script>window.__pwned=1</script></html>"));
    await expect(page.getByRole("alert")).toHaveText(/SimPlate cannot read this file as a SimBrief OFP or an MSFS flight plan\./);
    await expect(page.getByRole("alert")).not.toContainText("script");
    expect(await readStore(page, "flights")).toHaveLength(0);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    await page.getByRole("button", { name: "Dismiss" }).click();
    await expect(page.getByRole("alert")).toBeHidden();
  });

  test("a PLN with a bad airport is refused", async ({ page }) => {
    const bad = sampleFile("route-ymml-yscb.synthetic.pln").toString("utf8").replaceAll("YMML", "Y1");
    await importFlightFile(page, "bad.pln", Buffer.from(bad));
    await expect(page.getByRole("alert")).toContainText("The file has no valid departure airport.");
  });
});

test.describe("runway and procedure choices", () => {
  test("a change keeps the earlier value, which can be restored, and survives a reload", async ({ page }) => {
    await createFlight(page);
    let dialog = await openDetails(page);
    await setChoice(dialog, "Departure runway", "16r");
    await setChoice(dialog, "Departure runway", "34L");
    const history = dialog.getByRole("list", { name: "Earlier values for Departure runway" });
    await expect(history).toContainText("16R");
    await history.getByRole("button", { name: "Restore 16R for Departure runway" }).click();
    await expect(dialog.getByLabel("Departure runway", { exact: true })).toHaveValue("16R");
    await expect(history).toContainText("34L");

    const choice = (await flightRecord(page)).choices?.departureRunway;
    expect(choice).toMatchObject({ value: "16R", rev: 3 });
    expect(choice?.history?.map((h) => h.value)).toEqual(["16R", "34L", "16R"]);
    expect(choice?.history?.[2]?.restoredFromRev).toBe(1);

    await page.reload();
    dialog = await openDetails(page);
    await expect(dialog.getByLabel("Departure runway", { exact: true })).toHaveValue("16R");
    await expect(dialog.getByRole("list", { name: "Earlier values for Departure runway" })).toContainText("34L");
  });

  test("a runway that does not exist is refused beside the field", async ({ page }) => {
    await createFlight(page);
    const dialog = await openDetails(page);
    await setChoice(dialog, "Arrival runway", "99");
    await expect(dialog.getByText("Enter a runway such as 34L.")).toBeVisible();
    expect((await flightRecord(page)).choices).toBeUndefined();
  });
});

test.describe("cycles and notes", () => {
  test("a route cycle newer than the chart cycle is shown as a mismatch", async ({ page }) => {
    await createFlight(page);
    const dialog = await openDetails(page);
    await dialog.getByLabel("Route cycle", { exact: true }).fill("2613");
    await dialog.getByLabel("Route cycle", { exact: true }).press("Enter");
    await dialog.getByLabel("Chart cycle", { exact: true }).fill("2612");
    await dialog.getByLabel("Chart cycle", { exact: true }).press("Enter");
    await expect(dialog.getByRole("list", { name: "Cycle mismatch" })).toContainText("Route cycle is newer than chart cycle.");
    await closeDialog(page);
    await expect(page.locator(".flight-meta")).toContainText("Cycle mismatch");
    await expect(page.locator(".flight-meta")).toContainText("Chart cycle 2612");

    await page.reload();
    await expect(page.locator(".flight-meta")).toContainText("Cycle mismatch");
    const again = await openDetails(page);
    await again.getByLabel("Chart cycle", { exact: true }).fill("2613");
    await again.getByLabel("Chart cycle", { exact: true }).press("Enter");
    await expect(again.getByText("Cycles match")).toBeVisible();
    await closeDialog(page);
    await expect(page.locator(".flight-meta")).not.toContainText("Cycle mismatch");
  });

  test("an invalid cycle is refused", async ({ page }) => {
    await createFlight(page);
    const dialog = await openDetails(page);
    await dialog.getByLabel("Chart cycle", { exact: true }).fill("2699");
    await dialog.getByLabel("Chart cycle", { exact: true }).press("Enter");
    await expect(dialog.getByText("Enter a four-digit AIRAC cycle, such as 2613.")).toBeVisible();
    expect((await flightRecord(page)).cycles).toBeUndefined();
  });

  test("flight notes are saved, including when the dialog closes at once", async ({ page }) => {
    await createFlight(page);
    const dialog = await openDetails(page);
    await dialog.getByRole("textbox", { name: "Notes" }).fill("Hold short of 16R. Expect vectors.");
    await closeDialog(page);
    await expect.poll(async () => (await flightRecord(page)).notes).toBe("Hold short of 16R. Expect vectors.");
    await page.reload();
    const again = await openDetails(page);
    await expect(again.getByRole("textbox", { name: "Notes" })).toHaveValue("Hold short of 16R. Expect vectors.");
  });
});

test.describe("procedure slots and private linking", () => {
  async function approachSlot(page: Page) {
    await createFlight(page, "YSSY", "YMML");
    const dialog = await openDetails(page);
    await setChoice(dialog, "Approach", "ILS RWY 34L");
    await closeDialog(page);
    await page.getByRole("radio", { name: "Approach" }).check();
    const slot = page.getByRole("group", { name: "ILS RWY 34L" });
    await expect(slot).toContainText("No plate linked");
    return slot;
  }

  test("a procedure choice names a slot with Find and Import, and keeps the label", async ({ page }) => {
    const slot = await approachSlot(page);
    await expect(slot.getByRole("button", { name: "Find plate for ILS RWY 34L" })).toBeVisible();
    await expect(slot.getByRole("button", { name: "Import plate for ILS RWY 34L" })).toBeVisible();
    await page.getByRole("radio", { name: "Preflight" }).check();
    await expect(page.getByRole("group", { name: "ILS RWY 34L" })).toBeHidden();
    await page.getByRole("radio", { name: "Approach" }).check();
    await expect.poll(async () => (await flightRecord(page)).phase).toBe("approach");
    await page.reload();
    await expect(page.getByRole("group", { name: "ILS RWY 34L" })).toContainText("No plate linked");
  });

  test("a plate imported from the slot is suggested, and only Use this plate links it", async ({ page }) => {
    const slot = await approachSlot(page);
    await importPdf(page, pdfFile("scan 0042.pdf", samplePlate("Scan")), slot.getByRole("button", { name: "Import plate for ILS RWY 34L" }));
    await waitForRender(page);
    await expect(slot).toContainText("Suggested: scan 0042");
    let pin = (await flightRecord(page)).pins?.[0];
    expect(pin).toMatchObject({ slotLabel: "ILS RWY 34L", linkState: "suggested" });
    expect(pin).not.toHaveProperty("chartId");

    await slot.getByRole("button", { name: "Use scan 0042 for ILS RWY 34L" }).click();
    const linked = page.locator(".chart-item");
    await expect(linked).toContainText("ILS RWY 34L");
    await expect(linked).toContainText("scan 0042");
    pin = (await flightRecord(page)).pins?.[0];
    expect(pin).toMatchObject({ slotLabel: "ILS RWY 34L", linkState: "linked" });
    expect(pin?.chartId).toMatch(/^pdf_/);
    await page.reload();
    await expect(page.locator(".chart-item")).toContainText("ILS RWY 34L");
  });

  test("a file name that matches the slot gets a suggestion without the pilot choosing the slot", async ({ page }) => {
    await approachSlot(page);
    await page.getByRole("radio", { name: "Preflight" }).check();
    await importPdf(page, pdfFile("YMML ILS RWY 34L 2026A.pdf", samplePlate("Match")));
    await waitForRender(page);
    expect((await flightRecord(page)).pins?.[0]).toMatchObject({ linkState: "suggested" });
    await page.getByRole("radio", { name: "Approach" }).check();
    await expect(page.getByRole("group", { name: "ILS RWY 34L" })).toContainText("Suggested: YMML ILS RWY 34L 2026A");
  });

  test("a file name for another runway or airport is not suggested", async ({ page }) => {
    await approachSlot(page);
    await importPdf(page, pdfFile("ILS RWY 16R.pdf", samplePlate("Other")));
    await waitForRender(page);
    await importPdf(page, pdfFile("YSSY ILS RWY 34L.pdf", samplePlate("Elsewhere")));
    await waitForRender(page);
    expect((await flightRecord(page)).pins?.[0]).toMatchObject({ slotLabel: "ILS RWY 34L", linkState: "unlinked" });
    await page.getByRole("radio", { name: "Approach" }).check();
    await expect(page.getByRole("group", { name: "ILS RWY 34L" })).toContainText("No plate linked");
  });

  test("Find searches the library, marks what the matcher supports and links the chosen plate", async ({ page }) => {
    const slot = await approachSlot(page);
    await importPdf(page, pdfFile("ILS RWY 16R.pdf", samplePlate("A")));
    await expect(page.getByRole("heading", { level: 2, name: "ILS RWY 16R" })).toBeVisible();
    await importPdf(page, pdfFile("ILS RWY 34L approach.pdf", samplePlate("B")));
    await expect(page.getByRole("heading", { level: 2, name: "ILS RWY 34L approach" })).toBeVisible();
    await slot.getByRole("button", { name: "Find plate for ILS RWY 34L" }).click();
    const dialog = page.getByRole("dialog", { name: "Find plate for ILS RWY 34L" });
    const rows = dialog.locator(".library-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("ILS RWY 34L approach");
    await expect(rows.first()).toContainText("Suggested match");
    await expect(rows.nth(1)).not.toContainText("Suggested match");
    await dialog.getByRole("button", { name: "Link ILS RWY 16R to ILS RWY 34L" }).click();
    await expect(dialog).toBeHidden();
    const pin = (await flightRecord(page)).pins?.[0];
    expect(pin?.linkState).toBe("linked");
    await expect(page.locator(".chart-item")).toContainText("ILS RWY 16R");
  });

  test("Unpin keeps the named slot and its label", async ({ page }) => {
    const slot = await approachSlot(page);
    await importPdf(page, pdfFile("ILS RWY 34L.pdf", samplePlate("A")));
    await waitForRender(page);
    await slot.getByRole("button", { name: "Use ILS RWY 34L for ILS RWY 34L" }).click();
    await page.getByRole("button", { name: "Unpin from Approach" }).click();
    await expect(page.getByRole("group", { name: "ILS RWY 34L" })).toContainText("No plate linked");
  });
});

test.describe("annotations", () => {
  async function ready(page: Page) {
    await createFlight(page);
    const buffer = samplePlate();
    await importPdf(page, pdfFile("ILS RWY 34L.pdf", buffer));
    await waitForRender(page);
    await page.getByRole("button", { name: "Mark up" }).click();
    await expect(page.getByRole("toolbar", { name: "Markup tools" })).toBeVisible();
    // Fit page keeps the whole sheet inside the viewer, so every drag point is on screen.
    await page.getByRole("button", { name: "Fit page" }).click();
    await expect.poll(async () => (await canvas(page).boundingBox())!.height).toBeLessThan(600);
    return buffer;
  }

  async function drag(page: Page, from: [number, number], to: [number, number]) {
    const box = (await canvas(page).boundingBox())!;
    await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * ((from[0] + to[0]) / 2), box.y + box.height * ((from[1] + to[1]) / 2), { steps: 4 });
    await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 4 });
    await page.mouse.up();
  }

  const tool = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

  test("pen, highlighter and shapes each add one mark, and reading does not", async ({ page }) => {
    await ready(page);
    await drag(page, [0.2, 0.2], [0.5, 0.3]);
    await expect(marks(page)).toHaveCount(0);
    for (const [name, index] of [["Pen", 1], ["Highlighter", 2], ["Line", 3], ["Arrow", 4], ["Circle", 5], ["Rectangle", 6]] as const) {
      await tool(page, name).click();
      await expect(tool(page, name)).toHaveAttribute("aria-pressed", "true");
      await drag(page, [0.15, 0.2 + index * 0.05], [0.45, 0.25 + index * 0.05]);
      await expect(marks(page)).toHaveCount(index);
    }
    await expect(layer(page)).toHaveAccessibleName("Annotations: 6");
  });

  test("text and pin marks", async ({ page }) => {
    await ready(page);
    const box = (await canvas(page).boundingBox())!;
    await tool(page, "Text").click();
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await page.getByRole("textbox", { name: "Annotation text" }).fill("Circle to land 16R");
    await page.keyboard.press("Enter");
    await expect(layer(page).locator("text")).toHaveText("Circle to land 16R");
    await tool(page, "Pin marker").click();
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5);
    await expect(marks(page)).toHaveCount(2);
    await tool(page, "Text").click();
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.6);
    await page.getByRole("textbox", { name: "Annotation text" }).fill("dropped");
    await page.keyboard.press("Escape");
    await expect(marks(page)).toHaveCount(2);
  });

  test("undo and redo by button and by keyboard", async ({ page }) => {
    await ready(page);
    const undo = page.getByRole("button", { name: "Undo" });
    const redo = page.getByRole("button", { name: "Redo" });
    await expect(undo).toBeDisabled();
    await tool(page, "Pen").click();
    await drag(page, [0.2, 0.2], [0.4, 0.3]);
    await drag(page, [0.2, 0.4], [0.4, 0.5]);
    await expect(marks(page)).toHaveCount(2);
    await undo.click();
    await expect(marks(page)).toHaveCount(1);
    await expect(redo).toBeEnabled();
    await redo.click();
    await expect(marks(page)).toHaveCount(2);
    await page.getByRole("region", { name: "Plate viewer" }).focus();
    await page.keyboard.press("Control+z");
    await expect(marks(page)).toHaveCount(1);
    await page.keyboard.press("Control+Shift+z");
    await expect(marks(page)).toHaveCount(2);
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect(marks(page)).toHaveCount(0);
    await expect(undo).toBeDisabled();
  });

  test("the eraser removes the mark under the pointer and Undo brings it back", async ({ page }) => {
    await ready(page);
    await tool(page, "Line").click();
    await drag(page, [0.2, 0.5], [0.6, 0.5]);
    await expect(marks(page)).toHaveCount(1);
    await tool(page, "Eraser").click();
    const box = (await canvas(page).boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.5);
    await expect(marks(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(marks(page)).toHaveCount(1);
  });

  test("Hide annotations hides every mark and drawing shows them again", async ({ page }) => {
    await ready(page);
    await tool(page, "Rectangle").click();
    await drag(page, [0.2, 0.3], [0.5, 0.5]);
    await page.getByRole("button", { name: "Hide annotations" }).click();
    await expect(marks(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Show annotations" })).toHaveAttribute("aria-pressed", "true");
    await drag(page, [0.2, 0.6], [0.5, 0.7]);
    await expect(marks(page)).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Hide annotations" })).toBeVisible();
  });

  test("sets can be added, named and hidden", async ({ page }) => {
    await ready(page);
    await tool(page, "Rectangle").click();
    await drag(page, [0.2, 0.3], [0.4, 0.4]);
    await page.getByRole("button", { name: "Sets" }).click();
    const dialog = page.getByRole("dialog", { name: "Annotation sets" });
    await dialog.getByRole("button", { name: "New set" }).click();
    await dialog.getByRole("textbox", { name: "Set name" }).nth(1).fill("Go-around");
    await dialog.getByRole("textbox", { name: "Set name" }).nth(1).blur();
    await page.keyboard.press("Escape");
    await drag(page, [0.5, 0.3], [0.7, 0.4]);
    await expect(marks(page)).toHaveCount(2);
    await page.getByRole("button", { name: "Sets" }).click();
    const again = page.getByRole("dialog", { name: "Annotation sets" });
    await expect(again.getByRole("textbox", { name: "Set name" }).nth(1)).toHaveValue("Go-around");
    await again.getByRole("checkbox").first().uncheck();
    await expect(marks(page)).toHaveCount(1);
    await again.getByRole("checkbox").first().check();
    await expect(marks(page)).toHaveCount(2);
    await again.getByRole("checkbox").nth(1).uncheck();
    await expect(marks(page)).toHaveCount(1);
  });

  test("marks, undo history and set visibility survive a reload", async ({ page }) => {
    const buffer = await ready(page);
    await tool(page, "Pen").click();
    await drag(page, [0.2, 0.2], [0.4, 0.3]);
    await tool(page, "Rectangle").click();
    await drag(page, [0.2, 0.4], [0.4, 0.5]);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(marks(page)).toHaveCount(1);
    await expect.poll(async () => (await readStore(page, "annotations")).length).toBe(4);

    const steps = await readStore<{ type: string; op?: { assetSha256: string; edition: string; flightId: string; deviceId: string; schemaVersion: string } }>(page, "annotations");
    // The first mark also creates the default set.
    expect(steps.map((s) => s.type)).toEqual(["setName", "op", "op", "undo"]);
    expect(steps[1]?.op).toMatchObject({ assetSha256: sha256(buffer), edition: "private", schemaVersion: "1.0" });

    await page.reload();
    await waitForRender(page);
    await expect(marks(page)).toHaveCount(1);
    await page.getByRole("button", { name: "Mark up" }).click();
    await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Redo" })).toBeEnabled();
    await page.getByRole("button", { name: "Redo" }).click();
    await expect(marks(page)).toHaveCount(2);
  });

  test("marks are drawn in page space, so a rotated view shows them in the right place", async ({ page }) => {
    await ready(page);
    await page.getByRole("button", { name: "Fit page" }).click();
    await tool(page, "Rectangle").click();
    await drag(page, [0.2, 0.2], [0.4, 0.4]);
    await expect(marks(page)).toHaveCount(1);
    const rect = layer(page).locator("rect");
    const offset = async () => {
      const sheet = (await page.locator(".sheet").boundingBox())!;
      const box = (await rect.boundingBox())!;
      return { x: (box.x - sheet.x) / sheet.width, y: (box.y - sheet.y) / sheet.height, w: box.width / sheet.width, h: box.height / sheet.height };
    };
    const upright = await offset();
    expect(upright.x).toBeCloseTo(0.2, 1);
    expect(upright.y).toBeCloseTo(0.2, 1);
    await page.getByRole("button", { name: "Rotate right" }).click();
    await expect.poll(async () => (await offset()).x).toBeGreaterThan(0.55);
    const turned = await offset();
    // A quarter turn clockwise puts the upright top-left corner at the top right.
    expect(turned.x).toBeCloseTo(0.6, 1);
    expect(turned.y).toBeCloseTo(0.2, 1);
  });

  test("when the PDF is missing the notes are reported and return with Locate PDF", async ({ page }) => {
    const buffer = await ready(page);
    await tool(page, "Pen").click();
    await drag(page, [0.2, 0.2], [0.4, 0.3]);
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
    await expect(page.getByText("Notes saved. Locate the original PDF to view them.")).toBeVisible();
    await importPdf(page, pdfFile("again.pdf", buffer), page.getByLabel("Plate viewer").getByRole("button", { name: "Locate PDF" }));
    await waitForRender(page);
    await expect(marks(page)).toHaveCount(1);
  });

  test("deleting a flight removes its annotations", async ({ page }) => {
    await ready(page);
    await tool(page, "Pen").click();
    await drag(page, [0.2, 0.2], [0.4, 0.3]);
    await expect.poll(async () => (await readStore(page, "annotations")).length).toBe(2);
    await page.getByRole("button", { name: "Flights" }).click();
    await page.getByRole("button", { name: /^Delete/ }).click();
    await page.getByRole("button", { name: "Delete flight" }).click();
    await expect(page.getByText("No saved flights")).toBeVisible();
    expect(await readStore(page, "annotations")).toHaveLength(0);
  });

  test("a mark cannot start a page pan and the page still pans in Read mode", async ({ page }) => {
    await ready(page);
    await page.getByRole("button", { name: "Fit width" }).click();
    for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom in" }).click();
    const viewer = page.getByRole("region", { name: "Plate viewer" });
    await tool(page, "Pen").click();
    const box = (await viewer.boundingBox())!;
    const before = await viewer.evaluate((el) => el.scrollTop);
    await page.mouse.move(box.x + 300, box.y + 300);
    await page.mouse.down();
    await page.mouse.move(box.x + 200, box.y + 150, { steps: 5 });
    await page.mouse.up();
    expect(await viewer.evaluate((el) => el.scrollTop)).toBe(before);
    await tool(page, "Read").click();
    await page.mouse.move(box.x + 300, box.y + 300);
    await page.mouse.down();
    await page.mouse.move(box.x + 200, box.y + 150, { steps: 5 });
    await page.mouse.up();
    expect(await viewer.evaluate((el) => el.scrollTop)).toBeGreaterThan(before + 50);
  });
});

test.describe("accessibility and copy of the new surfaces", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`no axe violations, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      const run = async (label: string) => {
        const results = await new AxeBuilder({ page: page as unknown as AxePage }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
        expect(results.violations.map((v) => `${label}: ${v.id} ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
      };
      await page.goto("/");
      await run("flights with import");
      await createFlight(page, "YSSY", "YMML");
      const dialog = await openDetails(page);
      await setChoice(dialog, "Approach", "ILS RWY 34L");
      await setChoice(dialog, "Departure runway", "34L");
      await setChoice(dialog, "Departure runway", "16R");
      await dialog.getByLabel("Route cycle", { exact: true }).fill("2613");
      await dialog.getByLabel("Chart cycle", { exact: true }).fill("2612");
      await dialog.getByLabel("Chart cycle", { exact: true }).press("Enter");
      await run("details");
      await closeDialog(page);
      await page.getByRole("radio", { name: "Approach" }).check();
      await importPdf(page, pdfFile("scan.pdf", samplePlate()));
      await waitForRender(page);
      await run("slot with suggestion");
      await page.getByRole("button", { name: "Mark up" }).click();
      await tool(page, "Pen").click();
      await run("markup toolbar");
      await page.getByRole("button", { name: "Sets" }).click();
      await run("sets");
    });
  }

  function tool(page: Page, name: string) {
    return page.getByRole("button", { name, exact: true });
  }

  test("the new states contain no banned copy", async ({ page }) => {
    await createFlight(page, "YSSY", "YMML");
    const dialog = await openDetails(page);
    await setChoice(dialog, "Approach", "ILS RWY 34L");
    await dialog.getByLabel("Route cycle", { exact: true }).fill("2613");
    await dialog.getByLabel("Chart cycle", { exact: true }).fill("2612");
    await dialog.getByLabel("Chart cycle", { exact: true }).press("Enter");
    const texts = [await dialog.innerText()];
    await closeDialog(page);
    await page.getByRole("radio", { name: "Approach" }).check();
    await importPdf(page, pdfFile("scan.pdf", samplePlate()));
    await waitForRender(page);
    await page.getByRole("button", { name: "Mark up" }).click();
    texts.push(await page.locator("body").innerText());
    for (const text of texts) {
      expect(text).not.toMatch(/!/);
      expect(text).not.toMatch(/\b(R\d+\.\d+|VC-[A-Z]+-\d+|WP\d+|task \d)/i);
      expect(text).not.toMatch(/AI-powered|seamless|unlock|intelligen/i);
    }
  });
});
