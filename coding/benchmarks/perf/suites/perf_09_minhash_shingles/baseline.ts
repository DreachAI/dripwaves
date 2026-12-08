export const SHINGLE_BASE = 16777619;

/**
 * Naive MinHash signature computation:
 * - Normalizes each doc via trim + toLowerCase + whitespace collapse
 * - Extracts all k-char shingles into a Set<string> via slice()
 * - Recomputes polynomial hash from scratch for every shingle
 * - Evaluates (Math.imul(seedsA[m], h) + seedsB[m]) >>> 0 across all numHashes rows
 */
export function computeMinHashSignatures(
  docs: readonly string[],
  k: number,
  numHashes: number,
  seedsA: Uint32Array,
  seedsB: Uint32Array
): Uint32Array[] {
  const results: Uint32Array[] = [];

  for (let d = 0; d < docs.length; d++) {
    const sig = new Uint32Array(numHashes);
    sig.fill(0xffffffff);

    const normalized = docs[d].trim().toLowerCase().replace(/\s+/g, " ");
    if (normalized.length < k) {
      results.push(sig);
      continue;
    }

    const shingles = new Set<string>();
    for (let i = 0; i <= normalized.length - k; i++) {
      shingles.add(normalized.slice(i, i + k));
    }

    for (const sh of shingles) {
      let h = 0;
      for (let j = 0; j < k; j++) {
        h = (Math.imul(h, SHINGLE_BASE) + sh.charCodeAt(j)) >>> 0;
      }
      for (let m = 0; m < numHashes; m++) {
        const hv = (Math.imul(seedsA[m], h) + seedsB[m]) >>> 0;
        if (hv < sig[m]) sig[m] = hv;
      }
    }

    results.push(sig);
  }

  return results;
}
