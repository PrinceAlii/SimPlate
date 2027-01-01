/**
 * YSSY test set: an independently drawn runway diagram and two synthetic test plates, built only from the
 * OurAirports runways.csv rows in testdata/yssy/source. Pure and deterministic: same input, same bytes.
 * Nothing here reads, copies or imitates an official chart.
 */
import { sha256Hex } from "./hash.ts";
import { applyMatrix, distanceMeters, round, type Matrix } from "./geo.ts";
import { buildPdf, Content, type PdfPage } from "./pdf.ts";
import { GENERATED_RIGHTS, SYNTHETIC_LABEL, type CalibrationDoc, type Region, type Rights } from "./fixtures.ts";

export const YSSY_GENERATOR_VERSION = "1.0.0";
export const YSSY_DIR = "testdata/yssy";
export const YSSY_SOURCE_PATH = "source/runways-yssy.csv";
export const YSSY_MANIFEST_PATH = "yssy-test-set.json";

export const SOURCE = {
  name: "OurAirports runways.csv",
  termsUrl: "https://ourairports.com/data/",
  terms: "All data is released to the Public Domain, and comes with no guarantee of accuracy or fitness for use.",
  repository: "https://github.com/davidmegginson/ourairports-data",
  commit: "e47cce32ae8be0f132f3d74359b99f08858ae134",
  commitDate: "2027-01-01T02:53:15Z",
  url: "https://raw.githubusercontent.com/davidmegginson/ourairports-data/e47cce32ae8be0f132f3d74359b99f08858ae134/runways.csv",
  fullFileBytes: 4094557,
  fullFileSha256: "7784b0c2a70de324c79cc2d9f7a3a7f3702984c740d37f49e0ef2f38dbf2c6fb",
  retrievedOn: "2027-01-01",
} as const;

const GENERATED_AT = "2027-01-01T00:00:00Z";
const ATTRIBUTION = `Runway data: OurAirports, public domain, runways.csv @ ${SOURCE.commit.slice(0, 7)}.`;
const YSSY_RIGHTS: Rights = {
  ...GENERATED_RIGHTS, sourceRef: `ourairports:runways.csv@${SOURCE.commit.slice(0, 7)}+generated:tools/fixtures`, reviewedOn: "2027-01-01",
};

// ---- source rows -----------------------------------------------------------------------------

export interface RunwayEnd { ident: string; lat: number; lon: number; headingT: number }
export interface Runway { id: string; name: string; lengthFt: number; widthFt: number; le: RunwayEnd; he: RunwayEnd }

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') quoted = false; else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Parses the YSSY extract and checks each row against itself: end-to-end length and bearing must agree with the listed values. */
export function parseRunways(csv: string): Runway[] {
  const [head, ...rows] = csv.split(/\r?\n/).filter((l) => l.length > 0);
  const cols = parseCsvLine(head);
  const col = (r: string[], n: string): string => {
    const i = cols.indexOf(n);
    if (i < 0) throw new Error(`runways.csv column missing: ${n}`);
    return r[i];
  };
  const runways = rows.map((line): Runway => {
    const r = parseCsvLine(line);
    if (col(r, "airport_ident") !== "YSSY") throw new Error("extract has a non-YSSY row");
    if (col(r, "closed") !== "0") throw new Error("extract has a closed runway");
    const end = (p: "le" | "he"): RunwayEnd => ({
      ident: col(r, `${p}_ident`), lat: Number(col(r, `${p}_latitude_deg`)), lon: Number(col(r, `${p}_longitude_deg`)), headingT: Number(col(r, `${p}_heading_degT`)),
    });
    const le = end("le"), he = end("he");
    return { id: col(r, "id"), name: `${le.ident}/${he.ident}`, lengthFt: Number(col(r, "length_ft")), widthFt: Number(col(r, "width_ft")), le, he };
  }).sort((a, b) => a.name.localeCompare(b.name));
  if (runways.length !== 3) throw new Error(`expected 3 YSSY runways, found ${runways.length}`);
  for (const rw of runways) {
    const metres = distanceMeters(rw.le, rw.he);
    const listed = rw.lengthFt * 0.3048;
    if (Math.abs(metres - listed) / listed > 0.03) throw new Error(`${rw.name}: coordinate length ${metres.toFixed(0)} m vs listed ${listed.toFixed(0)} m`);
    const brg = bearingDeg(rw.le, rw.he);
    if (angleDiff(brg, rw.le.headingT) > 3) throw new Error(`${rw.name}: bearing ${brg.toFixed(1)} vs listed heading ${rw.le.headingT}`);
  }
  return runways;
}

// ---- geodesy (spherical, same radius as geo.ts) ------------------------------------------------

const R = 6371008.8;
const RAD = Math.PI / 180;
const M_PER_DEG = R * RAD;

function bearingDeg(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const y = Math.sin((b.lon - a.lon) * RAD) * Math.cos(b.lat * RAD);
  const x = Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) - Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos((b.lon - a.lon) * RAD);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}
const angleDiff = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);

function destination(p: { lat: number; lon: number }, bearing: number, meters: number): { lat: number; lon: number } {
  const d = meters / R, t = bearing * RAD, la = p.lat * RAD;
  const lat2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(t));
  const lon2 = p.lon * RAD + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(lat2));
  return { lat: round(lat2 / RAD, 6), lon: round(lon2 / RAD, 6) };
}

// ---- page and view geometry --------------------------------------------------------------------

const PAGE = { w: 595, h: 842 } as const;
/** Rectangle in points measured from the top left of the page. */
interface Rect { x0: number; y0: number; x1: number; y1: number }
const toPdfY = (yTop: number): number => PAGE.h - yTop;
const norm = (x: number, yTop: number): [number, number] => [round(x / PAGE.w, 6), round(yTop / PAGE.h, 6)];

/** North-up equirectangular view: `mPerPt` meters per point, geographic centre at the middle of `rect`. */
class View {
  readonly rect: Rect;
  readonly centre: { lat: number; lon: number };
  readonly mPerPt: number;
  readonly mLon: number;
  readonly xc: number;
  readonly yc: number;
  constructor(rect: Rect, centre: { lat: number; lon: number }, mPerPt: number) {
    this.rect = rect;
    this.centre = centre;
    this.mPerPt = mPerPt;
    this.mLon = M_PER_DEG * Math.cos(centre.lat * RAD);
    this.xc = (rect.x0 + rect.x1) / 2;
    this.yc = (rect.y0 + rect.y1) / 2;
  }
  /** Point position from the top left of the page. */
  pt(g: { lat: number; lon: number }): [number, number] {
    return [this.xc + ((g.lon - this.centre.lon) * this.mLon) / this.mPerPt, this.yc - ((g.lat - this.centre.lat) * M_PER_DEG) / this.mPerPt];
  }
  /** Affine matrix over normalized page coordinates, same convention as the existing fixtures. */
  matrix(): Matrix {
    const s = this.mPerPt;
    const m: Matrix = [0, (-PAGE.h * s) / M_PER_DEG, this.centre.lat + (this.yc * s) / M_PER_DEG, (PAGE.w * s) / this.mLon, 0, this.centre.lon - (this.xc * s) / this.mLon];
    return m.map((v) => round(v, 12)) as Matrix;
  }
  inside(g: { lat: number; lon: number }, margin = 0): boolean {
    const [x, y] = this.pt(g);
    return x >= this.rect.x0 + margin && x <= this.rect.x1 - margin && y >= this.rect.y0 + margin && y <= this.rect.y1 - margin;
  }
}

function centreOn(points: { lat: number; lon: number }[]): { lat: number; lon: number } {
  const lats = points.map((p) => p.lat), lons = points.map((p) => p.lon);
  return { lat: round((Math.min(...lats) + Math.max(...lats)) / 2, 6), lon: round((Math.min(...lons) + Math.max(...lons)) / 2, 6) };
}

// ---- drawing -----------------------------------------------------------------------------------

const textWidth = (size: number, s: string): number => 0.55 * size * s.length;

function watermark(c: Content): void {
  c.gray(0.86);
  c.rotatedText("F2", 40, 90, 260, 45, "SYNTHETIC");
  c.rotatedText("F2", 40, 150, 560, 45, "SYNTHETIC");
}

function banner(c: Content, footer: string): void {
  c.gray(0.15).rect(0, PAGE.h - 26, PAGE.w, 26, "f");
  c.gray(1).text("F2", 10, 12, PAGE.h - 17, SYNTHETIC_LABEL);
  c.gray(0.15).text("F1", 6.5, 12, 19, footer);
  c.text("F1", 6.5, 12, 9, ATTRIBUTION);
}

function clipStart(c: Content, r: Rect): void {
  c.raw("q").raw(`${r.x0} ${toPdfY(r.y1)} ${r.x1 - r.x0} ${r.y1 - r.y0} re W n`);
}
const clipEnd = (c: Content): Content => c.raw("Q");

function polyline(c: Content, pts: [number, number][]): void {
  c.raw(pts.map(([x, y], i) => `${round(x, 3)} ${round(toPdfY(y), 3)} ${i ? "l" : "m"}`).join(" ") + " S");
}

function cross(c: Content, x: number, yTop: number, r: number): void {
  c.line(x - r, toPdfY(yTop), x + r, toPdfY(yTop));
  c.line(x, toPdfY(yTop) - r, x, toPdfY(yTop) + r);
}

/** Runway polygons at true width or 3 points, whichever is wider, with ident labels beyond each end. */
function drawRunways(c: Content, v: View, runways: Runway[], o: { labelSize: number; ends: boolean }): void {
  for (const rw of runways) {
    const a = v.pt(rw.le), b = v.pt(rw.he);
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    const hw = Math.max((rw.widthFt * 0.3048) / 2 / v.mPerPt, 1.5);
    const nx = (-dy / len) * hw, ny = (dx / len) * hw;
    c.gray(0.3);
    c.raw([[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]]
      .map(([x, y], i) => `${round(x, 3)} ${round(toPdfY(y), 3)} ${i ? "l" : "m"}`).join(" ") + " h f");
    if (!o.ends) continue;
    c.gray(0);
    for (const [end, p, q] of [[rw.le, a, b], [rw.he, b, a]] as const) {
      const ux = (p[0] - q[0]) / len, uy = (p[1] - q[1]) / len;
      const w = textWidth(o.labelSize, end.ident);
      const lx = p[0] + ux * (hw + 4 + w / 2) - w / 2, ly = p[1] + uy * (hw + 4 + o.labelSize / 2);
      c.text("F2", o.labelSize, lx, toPdfY(ly) - o.labelSize * 0.35, end.ident);
    }
  }
}

function drawThresholdMarks(c: Content, v: View, runways: Runway[]): void {
  c.gray(0.55, 0.55).width(0.6);
  for (const rw of runways) for (const e of [rw.le, rw.he]) { const [x, y] = v.pt(e); cross(c, x, y, 4); }
}

/** Light graticule with labels on the top and left edges. */
function drawGraticule(c: Content, v: View, step: number): void {
  const { rect } = v;
  const south = v.centre.lat - ((rect.y1 - v.yc) * v.mPerPt) / M_PER_DEG, north = v.centre.lat + ((v.yc - rect.y0) * v.mPerPt) / M_PER_DEG;
  const west = v.centre.lon - ((v.xc - rect.x0) * v.mPerPt) / v.mLon, east = v.centre.lon + ((rect.x1 - v.xc) * v.mPerPt) / v.mLon;
  c.width(0.3).gray(0.72);
  for (let lat = Math.ceil(south / step) * step; lat <= north; lat += step) {
    const y = v.pt({ lat, lon: v.centre.lon })[1];
    c.line(rect.x0, toPdfY(y), rect.x1, toPdfY(y));
  }
  for (let lon = Math.ceil(west / step) * step; lon <= east; lon += step) {
    const x = v.pt({ lat: v.centre.lat, lon })[0];
    c.line(x, toPdfY(rect.y0), x, toPdfY(rect.y1));
  }
  c.gray(0.35);
  for (let lat = Math.ceil(south / step) * step; lat <= north; lat += step) {
    const y = v.pt({ lat, lon: v.centre.lon })[1];
    c.text("F1", 6, rect.x0 + 2, toPdfY(y) + 2, `${Math.abs(lat).toFixed(2)} S`);
  }
  for (let lon = Math.ceil(west / step) * step; lon <= east; lon += step) {
    const x = v.pt({ lat: v.centre.lat, lon })[0];
    c.text("F1", 6, x + 2, toPdfY(rect.y0) - 8, `${lon.toFixed(2)} E`);
  }
}

export interface RefPair { id: string; page: [number, number]; geo: { lat: number; lon: number }; basis: string }

/** Calibration reference points: the graticule crossing nearest each corner of the plan area, inset by 12%. */
function pickReferences(v: View, step: number): RefPair[] {
  const { rect } = v;
  const mx = (rect.x1 - rect.x0) * 0.12, my = (rect.y1 - rect.y0) * 0.12;
  const targets: [string, number, number][] = [
    ["P1", rect.x0 + mx, rect.y0 + my], ["P2", rect.x1 - mx, rect.y0 + my], ["P3", rect.x1 - mx, rect.y1 - my], ["P4", rect.x0 + mx, rect.y1 - my],
  ];
  return targets.map(([id, tx, ty]) => {
    const lat = round(Math.round((v.centre.lat - ((ty - v.yc) * v.mPerPt) / M_PER_DEG) / step) * step, 6);
    const lon = round(Math.round((v.centre.lon + ((tx - v.xc) * v.mPerPt) / v.mLon) / step) * step, 6);
    const [x, y] = v.pt({ lat, lon });
    return { id, page: norm(x, y), geo: { lat, lon }, basis: "graticule crossing" };
  });
}

function drawReferences(c: Content, refs: RefPair[]): void {
  for (const r of refs) {
    const [x, y] = [r.page[0] * PAGE.w, r.page[1] * PAGE.h];
    const coord = `${Math.abs(r.geo.lat).toFixed(2)} S ${r.geo.lon.toFixed(2)} E`;
    const right = x > PAGE.w / 2;
    c.gray(0).width(1);
    cross(c, x, y, 7);
    c.text("F2", 7, right ? x - 10 - textWidth(7, r.id) : x + 10, toPdfY(y) + 5, r.id);
    c.text("F1", 5.5, right ? x - 10 - textWidth(5.5, coord) : x + 10, toPdfY(y) - 8, coord);
  }
}

function northArrow(c: Content, x: number, yTop: number): void {
  c.gray(0).width(1);
  c.line(x, toPdfY(yTop), x, toPdfY(yTop - 26));
  c.raw(`${x} ${toPdfY(yTop - 32)} m ${x - 4} ${toPdfY(yTop - 22)} l ${x + 4} ${toPdfY(yTop - 22)} l h f`);
  c.text("F2", 8, x - 2.5, toPdfY(yTop) - 10, "N");
}

function scaleBar(c: Content, v: View, x: number, yTop: number, km: number): void {
  const len = (km * 1000) / v.mPerPt;
  c.gray(0).width(1.2).line(x, toPdfY(yTop), x + len, toPdfY(yTop));
  c.line(x, toPdfY(yTop) - 3, x, toPdfY(yTop) + 3).line(x + len, toPdfY(yTop) - 3, x + len, toPdfY(yTop) + 3);
  c.text("F1", 7, x, toPdfY(yTop) + 6, `${km} km`);
}

function frame(c: Content, r: Rect): void {
  c.gray(0).width(1.2).rect(r.x0, toPdfY(r.y1), r.x1 - r.x0, r.y1 - r.y0);
}

// ---- calibration -------------------------------------------------------------------------------

export interface CheckSource { name: string; lat: number; lon: number }

function calibrationDoc(o: {
  sha256: string; edition: string; view: View; refs: RefPair[]; checks: CheckSource[]; chartClass: string; region: [number, number][];
}): CalibrationDoc {
  const matrix = o.view.matrix();
  const checkPoints = o.checks.map((k) => {
    const [x, y] = o.view.pt(k);
    const page = norm(x, y);
    const pred = applyMatrix(matrix, page[0], page[1]);
    return { page, geo: { lat: k.lat, lon: k.lon }, residualMeters: round(distanceMeters(pred, k), 3) };
  });
  return {
    schemaVersion: "1.0", assetSha256: o.sha256, edition: o.edition, page: 1, frame: "plan", origin: "manual",
    transform: { kind: "affine", matrix },
    referencePoints: o.refs.map((r) => ({ page: r.page, geo: r.geo })),
    checkPoints,
    validity: { regionPage: o.region, chartClass: o.chartClass, maxResidualMeters: 5, result: "valid", validatedAt: GENERATED_AT },
  };
}

const regionCorners = (r: Rect): [number, number][] => [norm(r.x0, r.y0), norm(r.x1, r.y0), norm(r.x1, r.y1), norm(r.x0, r.y1)];
const regionRect = (name: string, kind: Region["kind"], r: Rect, calibrated: boolean): Region => ({
  name, kind, rectPage: [...norm(r.x0, r.y0), ...norm(r.x1, r.y1)] as [number, number, number, number], calibrated,
});

// ---- the three pages ---------------------------------------------------------------------------

export interface SyntheticFix { name: string; lat: number; lon: number; rule: string }

export interface YsFile {
  id: string; kind: "runway_diagram" | "synthetic_plate"; path: string; title: string; edition: string; pages: number;
  data: Buffer; notes: string; rights: Rights; regions: Region[]; calibrations: CalibrationDoc[];
  referenceBasis: RefPair[]; checkNames: string[]; syntheticFixes: SyntheticFix[]; scaleMetersPerPoint: number;
}

const PLAN_DIAGRAM: Rect = { x0: 36, y0: 64, x1: 559, y1: 790 };
const PLAN_PLATE: Rect = { x0: 36, y0: 86, x1: 559, y1: 566 };

function diagram(runways: Runway[]): YsFile {
  const ends = runways.flatMap((r) => [r.le, r.he]);
  const view = new View(PLAN_DIAGRAM, centreOn(ends), 8);
  const refs = pickReferences(view, 0.01);
  const checks: CheckSource[] = runways.flatMap((r) => [r.le, r.he].map((e) => ({ name: `${r.name} ${e.ident}`, lat: e.lat, lon: e.lon })));

  const c = new Content();
  watermark(c);
  banner(c, "Runway diagram drawn from runway end coordinates only. Runway width drawn at least 3 points. Not an airport chart.");
  c.gray(0).text("F2", 14, 36, toPdfY(42), "SYNTHETIC YSSY RUNWAY DIAGRAM");
  c.text("F1", 8, 36, toPdfY(55), "Edition test-1. Plan area calibrated. Grid 0.01 degrees.");
  clipStart(c, PLAN_DIAGRAM);
  drawGraticule(c, view, 0.01);
  drawRunways(c, view, runways, { labelSize: 8, ends: true });
  drawThresholdMarks(c, view, runways);
  clipEnd(c);
  frame(c, PLAN_DIAGRAM);
  drawReferences(c, refs);
  northArrow(c, PLAN_DIAGRAM.x1 - 22, PLAN_DIAGRAM.y0 + 0.3 * (PLAN_DIAGRAM.y1 - PLAN_DIAGRAM.y0));
  scaleBar(c, view, 200, PLAN_DIAGRAM.y1 - 16, 1);

  const data = buildPdf({ title: "SYNTHETIC FIXTURE: YSSY runway diagram", subject: SYNTHETIC_LABEL, pages: [{ width: PAGE.w, height: PAGE.h, content: c } as PdfPage] });
  const sha = sha256Hex(data);
  return {
    id: "yssy-diagram", kind: "runway_diagram", path: "yssy-diagram.pdf", title: "Synthetic YSSY runway diagram", edition: "test-1", pages: 1, data,
    notes: "Three runways drawn from the OurAirports runway end coordinates. Reference points are graticule crossings. Check points are the six runway ends.",
    rights: YSSY_RIGHTS, regions: [regionRect("plan", "plan", PLAN_DIAGRAM, true)],
    calibrations: [calibrationDoc({ sha256: sha, edition: "test-1", view, refs, checks, chartClass: "synthetic_runway_diagram", region: regionCorners(PLAN_DIAGRAM) })],
    referenceBasis: refs, checkNames: checks.map((k) => k.name), syntheticFixes: [], scaleMetersPerPoint: view.mPerPt,
  };
}

interface PlateSpec {
  key: "a" | "b"; edition: "2026-A" | "2026-B"; mPerPt: number; inset: Rect;
  /** Legs flown from the far point to the 34L runway end; each entry is a bearing and distance from the previous point. */
  build(thr: { lat: number; lon: number }, courseOut: number): SyntheticFix[];
  title: string; notes: string;
}

const PLATES: PlateSpec[] = [
  {
    key: "a", edition: "2026-A", mPerPt: 28, inset: { x0: 36, y0: 590, x1: 290, y1: 800 },
    title: "SYNTHETIC TEST PLATE A  YSSY RWY 34L",
    notes: "Straight leg on the extended runway centreline. Wide view that keeps all three runways in the plan area. Inset at bottom left.",
    build: (thr, out) => [
      { name: "SYN01", ...destination(thr, out, 3000), rule: `3000 m from 34L end on bearing ${out}` },
      { name: "SYN02", ...destination(thr, out, 6000), rule: `6000 m from 34L end on bearing ${out}` },
      { name: "SYN03", ...destination(thr, out, 8500), rule: `8500 m from 34L end on bearing ${out}` },
    ],
  },
  {
    key: "b", edition: "2026-B", mPerPt: 16, inset: { x0: 305, y0: 590, x1: 559, y1: 800 },
    title: "SYNTHETIC TEST PLATE B  YSSY RWY 34L",
    notes: "Offset leg with one turn. Closer view that crops the north end of the runways. Inset at bottom right.",
    build: (thr, out) => {
      const join = destination(thr, out, 3500);
      return [
        { name: "SYN05", ...join, rule: `3500 m from 34L end on bearing ${out}` },
        { name: "SYN04", ...destination(join, (out + 60) % 360, 3200), rule: `3200 m from SYN05 on bearing ${(out + 60) % 360}` },
      ];
    },
  },
];

function plate(runways: Runway[], spec: PlateSpec): YsFile {
  const rw = runways.find((r) => r.name === "16R/34L");
  if (!rw) throw new Error("16R/34L missing from the extract");
  const thr = rw.he; // 34L end
  const out = (thr.headingT + 180) % 360; // bearing away from the runway along the extended centreline
  const fixes = spec.build(thr, out);
  const route = [...fixes].reverse().map((f) => ({ lat: f.lat, lon: f.lon }));
  const view = new View(PLAN_PLATE, centreOn([thr, ...fixes, ...(spec.key === "a" ? [rw.le] : [])]), spec.mPerPt);
  const refs = pickReferences(view, spec.key === "a" ? 0.02 : 0.01);
  const checkEnds = runways.flatMap((r) => [r.le, r.he].map((e) => ({ name: `${r.name} ${e.ident}`, lat: e.lat, lon: e.lon }))).filter((k) => view.inside(k, 20));
  const checks = checkEnds.slice(0, 3);
  if (!checks.some((k) => k.name === "16R/34L 34L")) checks.unshift({ name: "16R/34L 34L", lat: thr.lat, lon: thr.lon });
  for (const r of refs) if (!view.inside(r.geo, 0)) throw new Error(`${spec.key}: reference ${r.id} outside plan area`);
  for (const k of checks) if (!view.inside(k, 0)) throw new Error(`${spec.key}: check ${k.name} outside plan area`);

  const c = new Content();
  watermark(c);
  banner(c, "Invented legs and fixes for matching and calibration tests. Not a procedure. No altitudes, minima or tracks.");
  c.gray(0).text("F2", 14, 36, toPdfY(44), spec.title);
  c.text("F1", 9, 36, toPdfY(58), `Edition ${spec.edition}. Plan area calibrated. Inset excluded.`);
  c.text("F1", 8, 36, toPdfY(74), `RWY 34L end and heading ${thr.headingT} deg true from source. Legs are invented.`);
  clipStart(c, PLAN_PLATE);
  drawGraticule(c, view, spec.key === "a" ? 0.02 : 0.01);
  drawRunways(c, view, runways, { labelSize: 7, ends: true });
  drawThresholdMarks(c, view, runways);
  // invented legs
  c.gray(0).width(1.4).raw("[5 3] 0 d");
  polyline(c, [...route, { lat: thr.lat, lon: thr.lon }].map((g) => view.pt(g)));
  c.raw("[] 0 d");
  for (const f of fixes) {
    const [x, y] = view.pt(f);
    c.gray(0).width(1);
    c.raw(`${x} ${toPdfY(y - 5)} m ${x - 5} ${toPdfY(y + 4)} l ${x + 5} ${toPdfY(y + 4)} l h S`);
    c.text("F2", 8, x + 8, toPdfY(y) - 3, f.name);
  }
  clipEnd(c);
  frame(c, PLAN_PLATE);
  drawReferences(c, refs);
  northArrow(c, PLAN_PLATE.x1 - 22, PLAN_PLATE.y0 + 0.3 * (PLAN_PLATE.y1 - PLAN_PLATE.y0));
  scaleBar(c, view, 200, PLAN_PLATE.y1 - 16, 2);

  // excluded inset: runway overview at another scale, with no grid and no reference marks
  const ins = spec.inset;
  const ends = runways.flatMap((r) => [r.le, r.he]);
  const insetView = new View({ x0: ins.x0, y0: ins.y0 + 16, x1: ins.x1, y1: ins.y1 - 14 }, centreOn(ends), 24);
  c.gray(1).rect(ins.x0, toPdfY(ins.y1), ins.x1 - ins.x0, ins.y1 - ins.y0, "f");
  c.gray(0).text("F2", 8, ins.x0 + 6, toPdfY(ins.y0) - 11, "INSET: RUNWAYS");
  c.text("F1", 6.5, ins.x0 + 6, toPdfY(ins.y1) + 5, "Not to plan scale. Excluded from calibration.");
  clipStart(c, { x0: ins.x0, y0: ins.y0 + 16, x1: ins.x1, y1: ins.y1 - 14 });
  drawRunways(c, insetView, runways, { labelSize: 6, ends: true });
  clipEnd(c);
  frame(c, ins);

  // legend, on the side opposite the inset
  const lx = ins.x0 === 36 ? 310 : 40;
  c.gray(0).width(1.4).raw("[5 3] 0 d").line(lx, toPdfY(600), lx + 30, toPdfY(600)).raw("[] 0 d");
  c.text("F1", 7, lx + 36, toPdfY(600) - 2.5, "Invented leg");
  c.gray(0.3).rect(lx, toPdfY(616) - 3, 30, 6, "f");
  c.gray(0).text("F1", 7, lx + 36, toPdfY(616) - 2.5, "Runway");
  c.width(1);
  cross(c, lx + 15, 632, 5);
  c.text("F1", 7, lx + 36, toPdfY(632) - 2.5, "Calibration reference");

  const data = buildPdf({ title: `SYNTHETIC FIXTURE: YSSY test plate ${spec.key.toUpperCase()} edition ${spec.edition}`, subject: SYNTHETIC_LABEL, pages: [{ width: PAGE.w, height: PAGE.h, content: c } as PdfPage] });
  const sha = sha256Hex(data);
  return {
    id: `yssy-plate-${spec.key}`, kind: "synthetic_plate", path: `yssy-plate-${spec.key}.pdf`, title: spec.title, edition: spec.edition, pages: 1, data,
    notes: spec.notes, rights: YSSY_RIGHTS,
    regions: [regionRect("plan", "plan", PLAN_PLATE, true), regionRect("runway inset", "inset", spec.inset, false)],
    calibrations: [calibrationDoc({ sha256: sha, edition: spec.edition, view, refs, checks, chartClass: "synthetic_test_plate", region: regionCorners(PLAN_PLATE) })],
    referenceBasis: refs, checkNames: checks.map((k) => k.name), syntheticFixes: fixes, scaleMetersPerPoint: view.mPerPt,
  };
}

// ---- outputs -----------------------------------------------------------------------------------

export interface YsOutput { path: string; data: Buffer }

const json = (v: unknown): Buffer => Buffer.from(JSON.stringify(v, null, 2) + "\n", "utf8");

export function buildYssy(extractCsv: Buffer): { outputs: YsOutput[]; files: YsFile[]; manifest: Record<string, unknown>; runways: Runway[] } {
  const runways = parseRunways(extractCsv.toString("utf8"));
  const files = [diagram(runways), ...PLATES.map((p) => plate(runways, p))];
  const manifest = {
    schemaVersion: "1.0",
    synthetic: true,
    label: SYNTHETIC_LABEL,
    purpose: "Matching and calibration tests for YSSY plates. Not bundled in any app. No real chart, procedure or AIP content.",
    generator: { script: "tools/fixtures/src/yssy.ts", version: YSSY_GENERATOR_VERSION, generate: "npm run yssy:generate -w @simplate/fixtures", check: "npm run yssy:check -w @simplate/fixtures" },
    calibrationConvention:
      "Row-major 2x3 matrix over normalized page coordinates (x right, y down, 0..1): lat = m0*x + m1*y + m2, lon = m3*x + m4*y + m5. Same draft convention as contracts/fixtures/fixtures.manifest.json.",
    source: {
      ...SOURCE,
      licence: "Public Domain",
      extract: { path: YSSY_SOURCE_PATH, bytes: extractCsv.length, sha256: sha256Hex(extractCsv), rule: 'header plus every row with airport_ident "YSSY"', runwayRowIds: runways.map((r) => r.id) },
      checks: "Each runway's end-to-end length is within 3% of length_ft and its bearing within 3 degrees of le_heading_degT. The generator stops otherwise.",
      usedFields: ["le/he ident", "le/he latitude_deg and longitude_deg", "le_heading_degT", "width_ft"],
      note: "OurAirports gives no guarantee of accuracy. Coordinates are used as drawing points, not as surveyed thresholds.",
    },
    excluded: [
      "Airservices AIP and DAP charts, text, coordinates, procedure geometry and layout",
      "ChartFox and Navigraph content",
      "Any procedure altitude, minima, track, fix name or frequency. Fix names SYN01 to SYN05 are invented.",
    ],
    existingYssyFixtures: {
      reused: "Edition labels 2026-A and 2026-B, runway 34L and the synthetic label match contracts/fixtures/plates/editions/yssy-ils-rwy-34l-2026-*.pdf. Those files are unchanged and not copied.",
      relation: "Plates A and B are not ILS plates. Their chart records are not in the catalog or the matching corpus.",
    },
    files: files.map((f) => ({
      id: f.id, kind: f.kind, path: f.path, mediaType: "application/pdf", bytes: f.data.length, sha256: sha256Hex(f.data), pages: f.pages,
      airport: "YSSY", title: f.title, edition: f.edition, synthetic: true, scaleMetersPerPoint: f.scaleMetersPerPoint, notes: f.notes,
      rights: f.rights, regions: f.regions, referenceBasis: f.referenceBasis, checkNames: f.checkNames, syntheticFixes: f.syntheticFixes,
      calibrations: f.calibrations,
    })),
  };
  return {
    outputs: [...files.map((f) => ({ path: f.path, data: f.data })), { path: YSSY_MANIFEST_PATH, data: json(manifest) }],
    files, manifest, runways,
  };
}
