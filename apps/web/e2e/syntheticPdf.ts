/**
 * Builds small, valid, multi-page PDFs for tests and review screenshots. Every page says it is
 * synthetic. Base-14 Helvetica only, so no font data is embedded and no third-party content is used.
 */

export interface SyntheticPage {
  width: number;
  height: number;
  /** Title drawn at the top of the page. */
  title: string;
  /** Built-in page rotation (/Rotate), a multiple of 90. Viewers turn the page by this much. */
  rotate?: 0 | 90 | 180 | 270;
  /** Replaces the drawn page with these content stream operators, in the stored page's own coordinates. */
  content?: string;
}

const COLORS: [number, number, number][] = [
  [0.85, 0.1, 0.1],
  [0.1, 0.35, 0.85],
  [0.1, 0.6, 0.25],
];

function escapeText(text: string): string {
  return text.replace(/[\\()]/g, (c) => `\\${c}`);
}

function pageContent(page: SyntheticPage, index: number): string {
  const [r, g, b] = COLORS[index % COLORS.length] as [number, number, number];
  const { width, height } = page;
  const margin = 36;
  const lines: string[] = [];
  lines.push("0 0 0 RG 1 w");
  lines.push(`${margin} ${margin} ${width - margin * 2} ${height - margin * 2} re S`);
  // A coloured block whose colour must survive any app theme.
  lines.push(`${r} ${g} ${b} rg ${margin + 12} ${height - 190} 160 100 re f`);
  // Plan-view and profile frames.
  lines.push("0.2 0.2 0.2 RG 0.5 w");
  lines.push(`${margin + 12} ${height * 0.3} ${width - margin * 2 - 24} ${height * 0.35} re S`);
  lines.push(`${margin + 12} ${margin + 12} ${width - margin * 2 - 24} ${height * 0.18} re S`);
  // Text in the corners so margins are reachable when zoomed.
  lines.push("BT /F1 18 Tf 0 0 0 rg " + `${margin + 12} ${height - 64} Td (${escapeText(page.title)}) Tj ET`);
  lines.push("BT /F1 11 Tf 0 0 0 rg " + `${margin + 12} ${height - 84} Td (SYNTHETIC FIXTURE - NOT FOR NAVIGATION) Tj ET`);
  lines.push("BT /F1 11 Tf 0 0 0 rg " + `${margin + 12} ${margin + 4} Td (Page ${index + 1} - lower left margin) Tj ET`);
  lines.push("BT /F1 11 Tf 0 0 0 rg " + `${width - margin - 150} ${margin + 4} Td (Lower right margin) Tj ET`);
  lines.push("BT /F1 11 Tf 0 0 0 rg " + `${width - margin - 150} ${height - 50} Td (Upper right margin) Tj ET`);
  return lines.join("\n");
}

export function buildPdf(pages: SyntheticPage[]): Buffer {
  const chunks: string[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (text: string) => {
    chunks.push(text);
    length += Buffer.byteLength(text, "latin1");
  };
  const object = (id: number, body: string) => {
    offsets[id] = length;
    push(`${id} 0 obj\n${body}\nendobj\n`);
  };

  push("%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n");
  const pageIds = pages.map((_, i) => 4 + i * 2);
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] >>`);
  object(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  pages.forEach((page, i) => {
    const content = page.content ?? pageContent(page, i);
    const pageId = 4 + i * 2;
    object(pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width} ${page.height}]${page.rotate ? ` /Rotate ${page.rotate}` : ""} /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId + 1} 0 R >>`);
    object(pageId + 1, `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`);
  });
  const total = 3 + pages.length * 2 + 1;
  const xrefAt = length;
  let xref = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let id = 1; id < total; id++) xref += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  push(xref);
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);
  return Buffer.from(chunks.join(""), "latin1");
}

export const PORTRAIT = { width: 612, height: 792 } as const;
export const LANDSCAPE = { width: 792, height: 612 } as const;

/** ILS-style synthetic plate set: portrait, landscape, portrait. */
export function samplePlate(name = "ILS RWY 34L"): Buffer {
  return buildPdf([
    { ...PORTRAIT, title: name },
    { ...LANDSCAPE, title: `${name} - page 2` },
    { ...PORTRAIT, title: `${name} - page 3` },
  ]);
}

export function manyPages(count: number): Buffer {
  return buildPdf(Array.from({ length: count }, (_, i) => ({ ...PORTRAIT, title: `Synthetic page ${i + 1}` })));
}

/**
 * A 200 x 100 page with a red and a green 20-point square and the given /Rotate. In the stored page their
 * centers are (30, 30) and (170, 30) from the lower left. The same bytes serve every rotation, so the
 * page as displayed shows which way each /Rotate turns it. `contracts/testdata/calibration/page-frame-vectors.synthetic.json`
 * lists where the squares must appear.
 */
export function markerPlate(rotate: 0 | 90 | 180 | 270): Buffer {
  return buildPdf([{ width: 200, height: 100, title: "Marker", rotate, content: "1 0 0 rg 20 20 20 20 re f 0 0.7 0 rg 160 20 20 20 re f" }]);
}
