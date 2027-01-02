import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { flightEngine } from "../flight/engine";
import type { FlightDoc } from "../flight/types";
import { createDeviceStore } from "./deviceStore";
import { createFlightRepository } from "./flightRepository";
import { openDatabase } from "./idb";
import { ImportError, createLibraryStore, type InspectPdf } from "./libraryStore";

let n = 0;
async function fresh() {
  const db = await openDatabase(`test-${++n}`);
  return { db, flights: createFlightRepository(db), device: createDeviceStore(db), library: createLibraryStore(db) };
}

const inspect: InspectPdf = () => Promise.resolve({ pageCount: 3 });
const pdfBytes = () => {
  const bytes = new Uint8Array(5000);
  bytes.set(new TextEncoder().encode("%PDF-1.4\n"));
  for (let i = 9; i < bytes.length; i++) bytes[i] = (i * 31 + 7) & 0xff;
  return bytes;
};
const file = (bytes: Uint8Array, name = "ILS RWY 34L.pdf") => Object.assign(new Blob([bytes as BlobPart]), { name });
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

describe("private PDF import", () => {
  let ctx: Awaited<ReturnType<typeof fresh>>;
  beforeEach(async () => {
    ctx = await fresh();
  });

  it("stores the original bytes and their SHA-256 unchanged", async () => {
    const bytes = pdfBytes();
    const { item, alreadyImported } = await ctx.library.importFile(file(bytes), inspect);
    expect(alreadyImported).toBe(false);
    expect(item).toMatchObject({ sha256: sha(bytes), name: "ILS RWY 34L.pdf", size: bytes.length, pageCount: 3 });
    const stored = await ctx.library.readBytes(item.sha256);
    expect(stored).toBeDefined();
    expect(Buffer.from(stored as ArrayBuffer).equals(Buffer.from(bytes))).toBe(true);
    expect(sha(new Uint8Array(stored as ArrayBuffer))).toBe(item.sha256);
  });

  it("returns a fresh copy each time, so a consumer cannot alter the stored bytes", async () => {
    const { item } = await ctx.library.importFile(file(pdfBytes()), inspect);
    const first = (await ctx.library.readBytes(item.sha256)) as ArrayBuffer;
    new Uint8Array(first).fill(0);
    const second = (await ctx.library.readBytes(item.sha256)) as ArrayBuffer;
    expect(sha(new Uint8Array(second))).toBe(item.sha256);
  });

  it("does not store the same bytes twice", async () => {
    await ctx.library.importFile(file(pdfBytes(), "a.pdf"), inspect);
    const again = await ctx.library.importFile(file(pdfBytes(), "b.pdf"), inspect);
    expect(again.alreadyImported).toBe(true);
    expect(again.item.name).toBe("a.pdf");
    expect(await ctx.library.list()).toHaveLength(1);
  });

  it("rejects a file that is not a PDF and stores nothing", async () => {
    await expect(ctx.library.importFile(file(new TextEncoder().encode("hello"), "x.pdf"), inspect)).rejects.toMatchObject({ reason: "not_pdf" });
    expect(await ctx.library.list()).toHaveLength(0);
  });

  it("restores missing bytes when the same file is imported again", async () => {
    const bytes = pdfBytes();
    const { item } = await ctx.library.importFile(file(bytes), inspect);
    await new Promise<void>((resolve) => {
      const tx = ctx.db.transaction("assets", "readwrite");
      tx.objectStore("assets").clear();
      tx.oncomplete = () => resolve();
    });
    expect(await ctx.library.readBytes(item.sha256)).toBeUndefined();
    const again = await ctx.library.importFile(file(bytes), inspect);
    expect(again.alreadyImported).toBe(true);
    const restored = await ctx.library.readBytes(item.sha256);
    expect(Buffer.from(restored as ArrayBuffer).equals(Buffer.from(bytes))).toBe(true);
  });

  it("stores nothing when the parser rejects the file", async () => {
    const bad: InspectPdf = () => Promise.reject(new ImportError("unreadable"));
    await expect(ctx.library.importFile(file(pdfBytes()), bad)).rejects.toMatchObject({ reason: "unreadable" });
    expect(await ctx.library.list()).toHaveLength(0);
  });

  it("refuses a file whose hash differs from the expected one", async () => {
    await expect(ctx.library.importFile(file(pdfBytes()), inspect, { expectedSha256: "0".repeat(64) })).rejects.toMatchObject({ reason: "hash_mismatch" });
    expect(await ctx.library.list()).toHaveLength(0);
    const ok = await ctx.library.importFile(file(pdfBytes()), inspect, { expectedSha256: sha(pdfBytes()) });
    expect(ok.alreadyImported).toBe(false);
  });

  it("keeps the supplied filename as data, including markup", async () => {
    const { item } = await ctx.library.importFile(file(pdfBytes(), "<img src=x onerror=alert(1)>.pdf"), inspect);
    expect(item.name).toBe("<img src=x onerror=alert(1)>.pdf");
  });
});

describe("flights and device records", () => {
  it("saves, lists newest first and removes flights", async () => {
    const { flights } = await fresh();
    const made = (id: string, departure: string): FlightDoc => {
      const result = flightEngine.createManual({ departure, destination: "YMML", alternates: [] }, { id, now: "2027-01-01T00:00:00.000Z" });
      if (!result.ok) throw new Error("manual flight rejected");
      return result.flight;
    };
    const a = made("flt_aaaaaaaa", "YSSY");
    const b = made("flt_bbbbbbbb", "YSCB");
    await flights.save({ flight: a, updatedAt: "2027-01-01T00:00:00.000Z" });
    await flights.save({ flight: b, updatedAt: "2027-01-02T00:00:00.000Z" });
    expect((await flights.list()).map((f) => f.flight.flightId)).toEqual(["flt_bbbbbbbb", "flt_aaaaaaaa"]);
    await flights.remove("flt_bbbbbbbb");
    expect(await flights.get("flt_bbbbbbbb")).toBeUndefined();
    expect(await flights.list()).toHaveLength(1);
  });

  it("stores viewport and layout per flight and removes them with the flight", async () => {
    const { device } = await fresh();
    await device.setViewport("flt_a", "s1", { page: 2, zoom: { mode: "scale", scale: 2 }, rotation: 90, cx: 0.3, cy: 0.6 });
    await device.setViewport("flt_b", "s1", { page: 1, zoom: { mode: "fit-page" }, rotation: 0, cx: 0.5, cy: 0 });
    await device.setLayout("flt_a", { mapFraction: 0.4, mapHidden: true });
    expect(await device.getViewport("flt_a", "s1", 5)).toEqual({ page: 2, zoom: { mode: "scale", scale: 2 }, rotation: 90, cx: 0.3, cy: 0.6 });
    expect(await device.getViewport("flt_a", "other", 5)).toBeUndefined();
    expect(await device.getLayout("flt_a")).toEqual({ mapFraction: 0.4, mapHidden: true });
    await device.removeFlight("flt_a");
    expect(await device.getViewport("flt_a", "s1", 5)).toBeUndefined();
    expect(await device.getLayout("flt_a")).toEqual({ mapFraction: null, mapHidden: false });
    expect(await device.getViewport("flt_b", "s1", 5)).toBeDefined();
  });

  it("clamps a stored viewport to the document", async () => {
    const { device } = await fresh();
    await device.setViewport("f", "s", { page: 40, zoom: { mode: "fit-width" }, rotation: 0, cx: 0.5, cy: 0 });
    expect((await device.getViewport("f", "s", 3))?.page).toBe(3);
  });

  it("keeps one device id and creates it once", async () => {
    const { device } = await fresh();
    const first = await device.getDeviceId();
    expect(first).toMatch(/^web_[0-9a-f]{20}$/);
    expect(await device.getDeviceId()).toBe(first);
  });

  it("remembers the last open flight", async () => {
    const { device } = await fresh();
    expect(await device.getLastFlightId()).toBeUndefined();
    await device.setLastFlightId("flt_a");
    expect(await device.getLastFlightId()).toBe("flt_a");
    await device.setLastFlightId(undefined);
    expect(await device.getLastFlightId()).toBeUndefined();
  });
});
