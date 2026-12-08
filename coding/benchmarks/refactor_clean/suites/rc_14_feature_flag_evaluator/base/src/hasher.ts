const ENCODER = new TextEncoder();
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

export class DeterministicBucketHasher {
  public computeFnv1a32(input: string): number {
    const bytes = ENCODER.encode(input);
    let hash = FNV_OFFSET;
    for (let i = 0; i < bytes.length; i += 1) {
      const b = bytes[i];
      if (b !== undefined) {
        hash ^= b;
        hash = Math.imul(hash, FNV_PRIME) >>> 0;
      }
    }
    return hash >>> 0;
  }

  public computeBucket(salt: string, workspaceId: string, subjectKey: string): number {
    const composite = `${salt}:${workspaceId}:${subjectKey}`;
    const rawHash = this.computeFnv1a32(composite);
    return rawHash % 10000;
  }
}
