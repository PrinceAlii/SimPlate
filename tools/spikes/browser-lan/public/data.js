// Test data helpers shared by the page and the storage worker.

/**
 * Deterministic, incompressible bytes. Length is rounded up to a multiple of 4.
 * @param {number} bytes
 * @param {number} seed
 */
export function makeBytes(bytes, seed = 1) {
  const words = Math.ceil(bytes / 4);
  const out = new Uint32Array(words);
  let x = (seed >>> 0) || 1;
  for (let i = 0; i < words; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x;
  }
  return new Uint8Array(out.buffer);
}

/**
 * FNV-1a over 32-bit words. Works in insecure contexts, unlike SubtleCrypto.
 * @param {Uint8Array} bytes
 */
export function checksum(bytes) {
  const usable = bytes.byteLength - (bytes.byteLength % 4);
  const view = new Uint32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + usable));
  let h = 0x811c9dc5;
  for (let i = 0; i < view.length; i++) {
    h ^= view[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** @param {unknown} error */
export function describeError(error) {
  if (error instanceof Error) return { name: error.name, message: error.message };
  return { name: "Error", message: String(error) };
}
