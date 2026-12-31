/** mulberry32: 32-bit integer PRNG. Uses only integer operations, so output is identical on every platform. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

/** Deterministic incompressible bytes. */
export function noiseBytes(seed: number, length: number): Buffer {
  const next = mulberry32(seed);
  const out = Buffer.alloc(length);
  let i = 0;
  while (i < length) {
    const v = next();
    for (let k = 0; k < 4 && i < length; k++, i++) out[i] = (v >>> (8 * k)) & 0xff;
  }
  return out;
}
