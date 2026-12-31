/** Minimal PDF 1.7 writer: uncompressed streams, base-14 fonts by reference, fixed metadata, no clock reads. */
const latin1 = (s: string) => Buffer.from(s, "latin1");

export const num = (v: number): string => String(Number(v.toFixed(3)));

export function esc(s: string): string {
  if (!/^[\x20-\x7e]*$/.test(s)) throw new Error(`non-ASCII PDF text: ${JSON.stringify(s)}`);
  return s.replace(/[\\()]/g, (m) => `\\${m}`);
}

/** Content-stream builder. Coordinates are PDF points, origin bottom left. */
export class Content {
  private ops: string[] = [];
  raw(s: string): this { this.ops.push(s); return this; }
  gray(fill: number, stroke = fill): this { return this.raw(`${num(fill)} g ${num(stroke)} G`); }
  width(w: number): this { return this.raw(`${num(w)} w`); }
  rect(x: number, y: number, w: number, h: number, mode: "S" | "f" | "B" = "S"): this {
    return this.raw(`${num(x)} ${num(y)} ${num(w)} ${num(h)} re ${mode}`);
  }
  line(x0: number, y0: number, x1: number, y1: number): this {
    return this.raw(`${num(x0)} ${num(y0)} m ${num(x1)} ${num(y1)} l S`);
  }
  text(font: "F1" | "F2", size: number, x: number, y: number, s: string): this {
    return this.raw(`BT /${font} ${num(size)} Tf ${num(x)} ${num(y)} Td (${esc(s)}) Tj ET`);
  }
  /** Text rotated by `deg` degrees, starting at (x, y). */
  rotatedText(font: "F1" | "F2", size: number, x: number, y: number, deg: number, s: string): this {
    const r = (deg * Math.PI) / 180;
    const c = Math.cos(r), n = Math.sin(r);
    return this.raw(`BT /${font} ${num(size)} Tf ${num(c)} ${num(n)} ${num(-n)} ${num(c)} ${num(x)} ${num(y)} Tm (${esc(s)}) Tj ET`);
  }
  image(name: string, x: number, y: number, w: number, h: number): this {
    return this.raw(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(y)} cm /${name} Do Q`);
  }
  toString(): string { return this.ops.join("\n") + "\n"; }
}

export interface PdfImage { name: string; width: number; height: number; data: Buffer }
export interface PdfPage { width: number; height: number; content: Content; images?: PdfImage[] }
export interface PdfDoc { title: string; subject: string; pages: PdfPage[] }

export function buildPdf(doc: PdfDoc): Buffer {
  const bodies: Buffer[] = [];
  const reserve = () => { bodies.push(Buffer.alloc(0)); return bodies.length; };
  const set = (n: number, body: Buffer | string) => { bodies[n - 1] = typeof body === "string" ? latin1(body) : body; };
  const stream = (dict: string, data: Buffer) =>
    Buffer.concat([latin1(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, latin1("\nendstream")]);

  const catalog = reserve(), pages = reserve(), f1 = reserve(), f2 = reserve(), info = reserve();
  set(f1, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  set(f2, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
  set(info, `<< /Title (${esc(doc.title)}) /Subject (${esc(doc.subject)}) /Producer (SimPlate tools/fixtures) /CreationDate (D:20261230000000Z) >>`);
  set(catalog, `<< /Type /Catalog /Pages ${pages} 0 R >>`);

  const kids: number[] = [];
  for (const p of doc.pages) {
    const page = reserve(), contents = reserve();
    const xobjects: string[] = [];
    for (const im of p.images ?? []) {
      const n = reserve();
      set(n, stream(`/Type /XObject /Subtype /Image /Width ${im.width} /Height ${im.height} /ColorSpace /DeviceGray /BitsPerComponent 8`, im.data));
      xobjects.push(`/${im.name} ${n} 0 R`);
    }
    set(contents, stream("", latin1(p.content.toString())));
    const xo = xobjects.length ? ` /XObject << ${xobjects.join(" ")} >>` : "";
    set(page, `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${p.width} ${p.height}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >>${xo} >> /Contents ${contents} 0 R >>`);
    kids.push(page);
  }
  set(pages, `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] >>`);

  const parts: Buffer[] = [Buffer.from([...latin1("%PDF-1.7\n%"), 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])];
  let offset = parts[0].length;
  const offsets: number[] = [];
  bodies.forEach((b, i) => {
    offsets.push(offset);
    const piece = Buffer.concat([latin1(`${i + 1} 0 obj\n`), b, latin1("\nendobj\n")]);
    parts.push(piece);
    offset += piece.length;
  });
  const xref = [`xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)].join("");
  parts.push(latin1(`${xref}trailer\n<< /Size ${bodies.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${offset}\n%%EOF\n`));
  return Buffer.concat(parts);
}
