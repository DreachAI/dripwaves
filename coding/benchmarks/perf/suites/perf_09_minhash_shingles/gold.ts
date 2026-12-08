export const SHINGLE_BASE = 16777619;

function isAsciiSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11;
}

/**
 * Zero-slice, zero-Set rolling polynomial 32-bit MinHash.
 * Exploits exact mod-2^32 polynomial rolling hash + idempotence of min().
 */
export function computeMinHashSignatures(
  docs: readonly string[],
  k: number,
  numHashes: number,
  seedsA: Uint32Array,
  seedsB: Uint32Array
): Uint32Array[] {
  const docCount = docs.length;
  const results = new Array<Uint32Array>(docCount);

  // Precompute SHINGLE_BASE^(k-1) mod 2^32
  let basePow = 1;
  for (let i = 1; i < k; i++) {
    basePow = Math.imul(basePow, SHINGLE_BASE) >>> 0;
  }

  // Reusable normalized code-unit buffer across documents
  let buf = new Uint16Array(1024);

  for (let d = 0; d < docCount; d++) {
    const raw = docs[d];
    const rawLen = raw.length;
    if (rawLen > buf.length) {
      let nextCap = buf.length;
      while (nextCap < rawLen) nextCap <<= 1;
      buf = new Uint16Array(nextCap);
    }

    // Single-pass trim + ASCII lowercase + whitespace collapse
    let normLen = 0;
    let prevSpace = true; // suppresses leading spaces
    for (let i = 0; i < rawLen; i++) {
      let c = raw.charCodeAt(i);
      if (isAsciiSpace(c)) {
        if (!prevSpace) {
          buf[normLen++] = 32;
          prevSpace = true;
        }
      } else {
        if (c >= 65 && c <= 90) c += 32;
        buf[normLen++] = c;
        prevSpace = false;
      }
    }
    if (normLen > 0 && buf[normLen - 1] === 32) {
      normLen--;
    }

    const sig = new Uint32Array(numHashes);
    sig.fill(0xffffffff);

    if (normLen < k) {
      results[d] = sig;
      continue;
    }

    // Initial k-shingle hash
    let h = 0;
    for (let j = 0; j < k; j++) {
      h = (Math.imul(h, SHINGLE_BASE) + buf[j]) >>> 0;
    }

    // Update signature for initial shingle
    for (let m = 0; m < numHashes; m++) {
      const hv = (Math.imul(seedsA[m], h) + seedsB[m]) >>> 0;
      if (hv < sig[m]) sig[m] = hv;
    }

    // Roll window across remaining positions in O(1) per character
    for (let i = k; i < normLen; i++) {
      const outCh = buf[i - k];
      const inCh = buf[i];
      h = (Math.imul((h - Math.imul(outCh, basePow)) | 0, SHINGLE_BASE) + inCh) >>> 0;

      for (let m = 0; m < numHashes; m++) {
        const hv = (Math.imul(seedsA[m], h) + seedsB[m]) >>> 0;
        if (hv < sig[m]) sig[m] = hv;
      }
    }

    results[d] = sig;
  }

  return results;
}
