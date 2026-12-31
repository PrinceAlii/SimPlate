/** Row-major 2x3 transform from normalized page coordinates (x right, y down, 0..1) to [lat, lon]:
 *  lat = m0*x + m1*y + m2, lon = m3*x + m4*y + m5. Same shape as the golden calibration files.
 *  The schema does not define the convention yet; task 4.7 fixes it. */
export type Matrix = [number, number, number, number, number, number];

export const round = (v: number, digits: number): number => Number(v.toFixed(digits));

export function applyMatrix(m: Matrix, x: number, y: number): { lat: number; lon: number } {
  return { lat: m[0] * x + m[1] * y + m[2], lon: m[3] * x + m[4] * y + m[5] };
}

/** Haversine distance in meters on a 6371008.8 m sphere. */
export function distanceMeters(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}
