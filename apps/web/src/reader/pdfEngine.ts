import { intrinsicRotation, type IntrinsicRotation } from "@simplate/domain";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import rendererUrl from "pdfjs-dist/legacy/build/pdf.renderer.min.mjs?url";
import { ImportError, type InspectPdf } from "../storage/libraryStore";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let loaded: Promise<PdfJs> | undefined;

/** Loads PDF.js on first use so the flight list does not pay for it. */
export function loadPdfJs(): Promise<PdfJs> {
  loaded ??= import("pdfjs-dist/legacy/build/pdf.mjs").then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    pdfjs.GlobalWorkerOptions.rendererSrc = rendererUrl;
    return pdfjs;
  });
  return loaded;
}

const assetBase = `${import.meta.env.BASE_URL}pdfjs/`;

export interface OpenedPdf {
  doc: PDFDocumentProxy;
  /** Releases the document and its worker. */
  close: () => void;
}

export async function openPdf(bytes: ArrayBuffer): Promise<OpenedPdf> {
  const pdfjs = await loadPdfJs();
  // PDF.js takes ownership of the array it is given, so it gets a copy. The stored bytes stay untouched.
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes.slice(0)),
    standardFontDataUrl: `${assetBase}standard_fonts/`,
    cMapUrl: `${assetBase}cmaps/`,
    cMapPacked: true,
    wasmUrl: `${assetBase}wasm/`,
    iccUrl: `${assetBase}iccs/`,
  });
  try {
    const doc = await task.promise;
    return { doc, close: () => void task.destroy() };
  } catch (error) {
    void task.destroy();
    throw error;
  }
}

export const inspectPdf: InspectPdf = async (bytes) => {
  let opened: OpenedPdf | undefined;
  try {
    opened = await openPdf(bytes);
    return { pageCount: opened.doc.numPages };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    throw new ImportError(name === "PasswordException" ? "encrypted" : "unreadable");
  } finally {
    opened?.close();
  }
};

/**
 * The page's own `/Rotate` for each requested one-based page, as 0, 90, 180 or 270 degrees. Pages that
 * cannot be read are left out. Opens the document once and reads only the pages asked for.
 */
export async function readPageRotations(bytes: ArrayBuffer, pages: readonly number[]): Promise<Map<number, IntrinsicRotation>> {
  const rotations = new Map<number, IntrinsicRotation>();
  const opened = await openPdf(bytes);
  try {
    for (const number of new Set(pages)) {
      if (!Number.isInteger(number) || number < 1 || number > opened.doc.numPages) continue;
      const rotation = intrinsicRotation((await opened.doc.getPage(number)).rotate);
      if (rotation !== null) rotations.set(number, rotation);
    }
  } finally {
    opened.close();
  }
  return rotations;
}

export type { PDFDocumentProxy, PDFPageProxy, RenderTask };

export function isRenderCancelled(error: unknown): boolean {
  return error instanceof Error && error.name === "RenderingCancelledException";
}
