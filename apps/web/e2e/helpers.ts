import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";

export interface UploadFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

export const sha256 = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex");

export function pdfFile(name: string, buffer: Buffer): UploadFile {
  return { name, mimeType: "application/pdf", buffer };
}

export async function createFlight(page: Page, departure = "YSSY", destination = "YMML", alternates = "") {
  await page.goto("/");
  await page.getByLabel("Departure").fill(departure);
  await page.getByLabel("Destination").fill(destination);
  if (alternates) await page.getByLabel("Alternates (optional)").fill(alternates);
  await page.getByRole("button", { name: "Create flight" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${departure} to ${destination}`);
}

/** Uses the visible Import PDF button, so the file chooser path is exercised. */
export async function importPdf(page: Page, file: UploadFile, button: Locator = page.getByRole("button", { name: "Import PDF" }).first()) {
  const chooser = page.waitForEvent("filechooser");
  await button.click();
  await (await chooser).setFiles(file);
}

export async function waitForRender(page: Page) {
  await expect(page.locator("canvas.page-canvas[data-rendered]")).toBeVisible();
}

export async function renderedKey(page: Page): Promise<string | null> {
  return page.locator("canvas.page-canvas").getAttribute("data-rendered");
}

export async function readStore<T>(page: Page, store: string, key?: string): Promise<T[]> {
  return page.evaluate(
    ([storeName, keyName]) =>
      new Promise<unknown[]>((resolve, reject) => {
        const open = indexedDB.open("simplate-web");
        open.onerror = () => reject(open.error ?? new Error("IndexedDB open failed"));
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(storeName as string, "readonly");
          const os = tx.objectStore(storeName as string);
          const req = keyName ? os.get(keyName) : os.getAll();
          req.onsuccess = () => {
            db.close();
            resolve(keyName ? (req.result === undefined ? [] : [req.result]) : (req.result as unknown[]));
          };
          req.onerror = () => reject(req.error ?? new Error("IndexedDB read failed"));
        };
      }),
    [store, key ?? ""],
  ) as Promise<T[]>;
}

export async function scrollOf(page: Page) {
  return page.getByRole("region", { name: "Plate viewer" }).evaluate((el) => ({ left: el.scrollLeft, top: el.scrollTop, width: el.scrollWidth, height: el.scrollHeight, cw: el.clientWidth, ch: el.clientHeight }));
}

export const sampleFile = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../../../packages/importers/fixtures/${relative}`, import.meta.url)));

/** Opens the flight file chooser on the flights screen and imports a file. */
export async function importFlightFile(page: Page, name: string, buffer: Buffer, navigate = true) {
  if (navigate) await page.goto("/");
  await page.getByTestId("flight-file-input").setInputFiles({ name, mimeType: "application/octet-stream", buffer });
}
