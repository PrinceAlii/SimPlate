import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { chromium, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { expect, test, guardContext } from "./base";
import { createFlight, importPdf, pdfFile, readStore, waitForRender } from "./helpers";
import { serveDist, type DistServer } from "./staticServer";
import { manyPages, samplePlate } from "./syntheticPdf";

type AxePage = ConstructorParameters<typeof AxeBuilder>[0]["page"];

/**
 * Offline start, readiness from storage, quota and eviction. Tests that need a real relaunch use a
 * persistent profile. Tests that control the next app version use a server of their own over dist/.
 */

const readout = (page: Page): Locator => page.locator(".readout-button .readout-value");
const storageButton = (page: Page) => page.locator(".readout-button");
const notes = (page: Page, count: number) => expect(page.getByRole("group", { name: `Annotations: ${count}` })).toBeAttached();

/** The version of the worker controlling the page. Null while the page is reloading. */
async function controllerVersion(page: Page): Promise<string | null> {
  return page
    .evaluate(
    () =>
      new Promise<string | null>((resolve) => {
        const controller = navigator.serviceWorker.controller;
        if (!controller) return resolve(null);
        const channel = new MessageChannel();
        channel.port1.onmessage = (event: MessageEvent<{ version: string }>) => resolve(event.data.version);
        controller.postMessage({ type: "status" }, [channel.port2]);
      }),
    )
    .catch(() => null);
}

async function pinOnce(page: Page) {
  await page.getByRole("button", { name: "Mark up" }).click();
  await page.getByRole("button", { name: "Pin marker", exact: true }).click();
  const box = (await page.locator("canvas.page-canvas").boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.3);
}

async function wipeAssetBytes(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("simplate-web");
        open.onerror = () => reject(open.error ?? new Error("open failed"));
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("assets", "readwrite");
          tx.objectStore("assets").clear();
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error ?? new Error("clear failed"));
        };
      }),
  );
}

test.describe("offline start", () => {
  test("a relaunched browser with no network resumes the flight, the plate and its notes", async ({ baseURL }) => {
    const profile = mkdtempSync(join(tmpdir(), "simplate-profile-"));
    const launch = async () => {
      const launched = await chromium.launchPersistentContext(profile, { baseURL: baseURL!, viewport: { width: 1440, height: 900 } });
      await guardContext(launched);
      return launched;
    };
    let context: BrowserContext | undefined;
    try {
      context = await launch();
      let page = context.pages()[0] ?? (await context.newPage());
      await page.goto("/");
      await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });
      await createFlight(page, "YSSY", "YMML");
      await importPdf(page, pdfFile("ILS RWY 34L.pdf", samplePlate()));
      await waitForRender(page);
      await expect(readout(page)).toHaveText("Ready");

      // Editing with the network gone.
      await context.setOffline(true);
      await page.reload();
      await waitForRender(page);
      await pinOnce(page);
      await notes(page, 1);
      await page.getByRole("button", { name: "Details" }).click();
      await page.getByRole("textbox", { name: "Notes" }).fill("Expect runway 34L.");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(500);
      await context.close();

      // A new browser process, still offline.
      context = await launch();
      await context.setOffline(true);
      page = context.pages()[0] ?? (await context.newPage());
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("YSSY to YMML");
      await waitForRender(page);
      await notes(page, 1);
      await expect(readout(page)).toHaveText("Ready");
      await page.getByRole("button", { name: "Details" }).click();
      await expect(page.getByRole("textbox", { name: "Notes" })).toHaveValue("Expect runway 34L.");
    } finally {
      await context?.close().catch(() => undefined);
      rmSync(profile, { recursive: true, force: true });
    }
  });

  test("the app files come from the cache when the server is gone", async ({ browser }) => {
    const server = await serveDist();
    const context = await browser.newContext({ baseURL: server.origin });
    await guardContext(context);
    try {
      const page = await context.newPage();
      await page.goto("/");
      await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });
      await server.close();
      await page.reload();
      await expect(page.getByRole("heading", { level: 1, name: "Flights" })).toBeVisible();
      await expect(readout(page)).toHaveText("Ready");
    } finally {
      await context.close();
      await server.close().catch(() => undefined);
    }
  });
});

test.describe("readiness is computed from storage", () => {
  test("a stored file whose bytes are gone is reported as missing and can be located again", async ({ page }) => {
    await createFlight(page);
    const file = pdfFile("ILS RWY 34L.pdf", samplePlate());
    await importPdf(page, file);
    await waitForRender(page);
    await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });

    await wipeAssetBytes(page);
    await page.reload();
    await expect(page.getByText("A chart file is missing.")).toBeVisible();
    await expect(readout(page)).toHaveText("Charts missing");

    await storageButton(page).click();
    const dialog = page.getByRole("dialog", { name: "Offline storage" });
    await expect(dialog.getByText("0 of 1 ready").first()).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Locate PDF for ILS RWY 34L" })).toBeVisible();

    const chooser = page.waitForEvent("filechooser");
    await dialog.getByRole("button", { name: "Locate PDF for ILS RWY 34L" }).click();
    await (await chooser).setFiles(file);
    await waitForRender(page);
    await expect(readout(page)).toHaveText("Ready");
  });

  test("a deleted database is reported with what it held, and the report stays until dismissed", async ({ page }) => {
    await createFlight(page);
    await importPdf(page, pdfFile("ILS RWY 34L.pdf", samplePlate()));
    await waitForRender(page);
    await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => localStorage.getItem("simplate.footprint") ?? "")).toContain("ILS RWY 34L.pdf");

    await page.evaluate(() => {
      indexedDB.deleteDatabase("simplate-web");
    });
    const banner = page.getByRole("alert").filter({ hasText: "Saved chart data was removed from this device." });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Flights removed: 1.");
    await expect(banner).toContainText("Charts removed: ILS RWY 34L.pdf.");
    await expect(page.getByRole("heading", { level: 1, name: "Flights" })).toBeVisible();

    await page.reload();
    await expect(banner).toBeVisible();
    await banner.getByRole("button", { name: "Dismiss" }).click();
    await expect(banner).toBeHidden();
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Flights" })).toBeVisible();
    await expect(banner).toBeHidden();
    await expect(readout(page)).toHaveText("Ready");
  });

  test("cleared app files are reported, restored when online, and ready again", async ({ page }) => {
    await page.goto("/");
    await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => localStorage.getItem("simplate.footprint") ?? "")).toContain('"shellReady":true');
    await page.evaluate(async () => {
      for (const key of await caches.keys()) await caches.delete(key);
    });
    await page.reload();
    const banner = page.getByRole("alert").filter({ hasText: "App files removed." });
    await expect(banner).toBeVisible();
    await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });
    expect(await page.evaluate(async () => (await caches.keys()).length)).toBe(1);
  });

  test("with the network gone, missing app files are reported as not ready", async ({ page, context }) => {
    await page.goto("/");
    await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });
    await page.evaluate(async () => {
      for (const key of await caches.keys()) {
        const cache = await caches.open(key);
        const requests = await cache.keys();
        await cache.delete(requests[0]!);
      }
    });
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(readout(page)).toHaveText("Not ready");
    await storageButton(page).click();
    await expect(page.getByRole("dialog", { name: "Offline storage" })).toContainText("Some app files are missing. Connect to the internet to restore them.");
  });
});

test.describe("storage space", () => {
  test("a file larger than the free space is refused before anything is written, with a way to free space", async ({ page }) => {
    await createFlight(page);
    const cdp = await page.context().newCDPSession(page);
    await page.locator("body").waitFor();
    await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });
    const usage = await page.evaluate(async () => (await navigator.storage.estimate()).usage ?? 0);
    const big = manyPages(400);
    await cdp.send("Storage.overrideQuotaForOrigin", { origin: new URL(page.url()).origin, quotaSize: usage + Math.floor(big.length / 4) });
    await importPdf(page, pdfFile("Big synthetic.pdf", big));
    const alert = page.getByRole("alert").filter({ hasText: "There is not enough free storage." });
    await expect(alert).toBeVisible();
    await expect(page.locator("canvas.page-canvas")).toHaveCount(0);
    await alert.getByRole("button", { name: "Free up storage" }).click();
    const dialog = page.getByRole("dialog", { name: "Offline storage" });
    await expect(dialog).toContainText("of");
    await expect(dialog).toContainText("used");
    expect(await page.evaluate(() => indexedDB.databases().then((list) => list.length))).toBeGreaterThan(0);
    await cdp.send("Storage.overrideQuotaForOrigin", { origin: new URL(page.url()).origin });
  });

  test("a write the browser refuses is reported as full storage, and nothing half-written is left", async ({ page }) => {
    await page.addInitScript(() => {
      // No estimate, so the import reaches the database. Chromium does not refuse small writes
      // under a lowered quota, so the PDF store refuses the way a full store does.
      Object.defineProperty(navigator.storage, "estimate", { value: () => Promise.reject(new Error("no estimate")) });
      const original = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, "put")?.value as IDBObjectStore["put"];
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore["put"]>) {
        if (this.name === "assets") throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        return original.apply(this, args);
      };
    });
    await createFlight(page);
    await importPdf(page, pdfFile("Big synthetic.pdf", samplePlate()));
    const alert = page.getByRole("alert").filter({ hasText: "There is not enough free storage." });
    await expect(alert).toBeVisible();
    await expect(alert.getByRole("button", { name: "Free up storage" })).toBeVisible();
    await expect(page.locator("canvas.page-canvas")).toHaveCount(0);
    expect(await readStore(page, "library")).toHaveLength(0);
    expect(await readStore(page, "assets")).toHaveLength(0);
    await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });
  });

  test("the dialog reports usage and lets the pilot ask the browser to keep the data", async ({ page }) => {
    await page.goto("/");
    await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });
    await storageButton(page).click();
    const dialog = page.getByRole("dialog", { name: "Offline storage" });
    await expect(dialog).toContainText(/\d[\d.,]* (B|KB|MB|GB) of \d[\d.,]* (B|KB|MB|GB|TB) used/);
    const keep = dialog.getByRole("button", { name: "Keep on this device" });
    if (await keep.isVisible()) {
      await keep.click();
      await expect(dialog.getByText(/The browser keeps this data|The browser declined/)).toBeVisible();
    }
  });

  test("a PDF can be removed from the device after confirmation, and its plate shows as missing", async ({ page }) => {
    await createFlight(page);
    await importPdf(page, pdfFile("ILS RWY 34L.pdf", samplePlate()));
    await waitForRender(page);
    await storageButton(page).click();
    const dialog = page.getByRole("dialog", { name: "Offline storage" });
    await dialog.getByRole("button", { name: "Remove ILS RWY 34L from this device" }).click();
    const confirm = page.getByRole("dialog", { name: "Remove ILS RWY 34L?" });
    await expect(confirm).toContainText("Notes and calibration stay saved");
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog.getByRole("button", { name: "Remove ILS RWY 34L from this device" })).toBeVisible();
    await dialog.getByRole("button", { name: "Remove ILS RWY 34L from this device" }).click();
    await confirm.getByRole("button", { name: "Remove PDF" }).click();
    await expect(dialog.getByText("No imported PDFs")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText("A chart file is missing.")).toBeVisible();
  });
});

test.describe("updates never change the version under an open flight", () => {
  let server: DistServer;
  let context: BrowserContext;
  let page: Page;

  const newerWorker = (version: string, mutate: (text: string) => string = (text) => text) =>
    mutate(server.builtWorker().replace(/const VERSION = "[^"]+";/, `const VERSION = "${version}";`));

  test.beforeEach(async ({ browser }) => {
    server = await serveDist();
    context = await browser.newContext({ baseURL: server.origin, viewport: { width: 1440, height: 900 } });
    await guardContext(context);
    page = await context.newPage();
    await page.goto("/");
    await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });
  });
  test.afterEach(async () => {
    await context.close();
    await server.close().catch(() => undefined);
  });

  const lookForUpdate = () => page.evaluate(() => navigator.serviceWorker.getRegistration().then((registration) => registration?.update().then(() => undefined)));

  test("a new version waits, is offered only on the flights screen, and starts only when asked", async () => {
    const first = await controllerVersion(page);
    expect(first).toBeTruthy();
    await createFlight(page);
    server.override("/sw.js", newerWorker("next-version"));
    await lookForUpdate();

    // Open flight: no prompt, no swap, and the dialog says when it installs.
    await page.waitForTimeout(1500);
    await expect(page.getByText("New version ready")).toHaveCount(0);
    await storageButton(page).click();
    const dialog = page.getByRole("dialog", { name: "Offline storage" });
    await expect(dialog.getByText("New version ready")).toBeVisible();
    await expect(dialog.getByText("Installs when you leave this flight.")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Update" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    expect(await controllerVersion(page)).toBe(first);

    // Flights screen: the banner offers it.
    await page.getByRole("button", { name: "Flights" }).click();
    const banner = page.getByRole("status").filter({ hasText: "New version ready" });
    await expect(banner).toBeVisible();
    expect(await controllerVersion(page)).toBe(first);
    await banner.getByRole("button", { name: "Update" }).click();
    await page.waitForTimeout(3000);
    await expect.poll(() => controllerVersion(page), { timeout: 30_000, intervals: [1500] }).toBe("next-version");
    await expect(page.getByRole("heading", { level: 1, name: "Flights" })).toBeVisible();
    await expect(page.getByText("New version ready")).toHaveCount(0);
    await expect(readout(page)).toHaveText("Ready");

    // Only the current version's cache remains.
    await expect.poll(() => page.evaluate(async () => (await caches.keys()).sort())).toEqual(["simplate-shell-next-version"]);
  });

  test("the worker refuses to switch while another SimPlate window is open", async () => {
    const first = await controllerVersion(page);
    const other = await context.newPage();
    await other.goto("/");
    await expect(readout(other)).toHaveText("Ready");
    await createFlight(other);
    server.override("/sw.js", newerWorker("next-version"));
    await lookForUpdate();
    await page.reload();
    // The other window left its flight as the last one, so this window reopens it.
    await page.getByRole("button", { name: "Flights" }).click();
    const banner = page.getByRole("status").filter({ hasText: "New version ready" });
    await expect(banner).toBeVisible();
    await banner.getByRole("button", { name: "Update" }).click();
    await expect(banner.getByText("Close other SimPlate windows, then try again.")).toBeVisible();
    expect(await controllerVersion(page)).toBe(first);
    expect(await controllerVersion(other)).toBe(first);
    await expect(other.getByRole("heading", { level: 1 })).toHaveText("YSSY to YMML");

    // The browser takes a moment to forget the closed window.
    await other.close();
    await page.waitForTimeout(2000);
    // On a busy machine the worker can be slow to answer, and the pilot presses the button again.
    await expect(async () => {
      if (await banner.isVisible()) await banner.getByRole("button", { name: "Update" }).click();
      // A message to the current worker while the next one activates can stall the switch.
      await page.waitForTimeout(3000);
      await expect.poll(() => controllerVersion(page), { timeout: 12_000, intervals: [1500] }).toBe("next-version");
    }).toPass({ timeout: 60_000 });
  });

  test("a version whose files do not match is never installed, and the current one stays ready", async () => {
    const first = await controllerVersion(page);
    server.override(
      "/sw.js",
      newerWorker("broken-version", (text) => text.replace(/\["index\.html","[0-9a-f]{64}"\]/, '["index.html","' + "0".repeat(64) + '"]')),
    );
    await lookForUpdate();
    await page.waitForTimeout(2000);
    await expect(page.getByText("New version ready")).toHaveCount(0);
    expect(await controllerVersion(page)).toBe(first);
    expect(await page.evaluate(async () => (await caches.keys()).sort())).toEqual([`simplate-shell-${first}`]);
    await page.reload();
    await expect(readout(page)).toHaveText("Ready");
  });
});

test.describe("offline surfaces", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`offline storage dialog has no axe violations, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.addInitScript((value) => localStorage.setItem("simplate.appearance", value), scheme);
      await createFlight(page);
      await importPdf(page, pdfFile("ILS RWY 34L.pdf", samplePlate()));
      await waitForRender(page);
      await expect(readout(page)).toHaveText("Ready", { timeout: 30_000 });
      await storageButton(page).click();
      await expect(page.getByRole("dialog", { name: "Offline storage" })).toBeVisible();
      const results = await new AxeBuilder({ page: page as unknown as AxePage }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      expect(results.violations).toEqual([]);
    });
  }
});
