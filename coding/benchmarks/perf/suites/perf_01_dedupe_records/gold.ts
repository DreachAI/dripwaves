export interface RecordItem {
  readonly id: string;
  readonly tenantId: string;
  readonly email: string;
  readonly updatedAt: number;
  readonly score: number;
}

function fastLowerAscii(s: string): string {
  const len = s.length;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c >= 65 && c <= 90) {
      return s.toLowerCase();
    }
  }
  return s;
}

/**
 * Deduplicate records by composite key (tenantId, email.toLowerCase()).
 * O(N) hash-indexed dedupe preserving first-seen key order.
 */
export function dedupeRecords(records: readonly RecordItem[]): RecordItem[] {
  const n = records.length;
  if (n === 0) return [];

  const result: RecordItem[] = [];
  const byTenant = new Map<string, Map<string, number>>();

  for (let i = 0; i < n; i++) {
    const rec = records[i];
    const tenantId = rec.tenantId;
    let emailMap = byTenant.get(tenantId);
    if (emailMap === undefined) {
      emailMap = new Map<string, number>();
      byTenant.set(tenantId, emailMap);
    }

    const emailKey = fastLowerAscii(rec.email);
    const existingIdx = emailMap.get(emailKey);
    if (existingIdx === undefined) {
      emailMap.set(emailKey, result.length);
      result.push(rec);
    } else {
      const existing = result[existingIdx];
      if (
        rec.updatedAt > existing.updatedAt ||
        (rec.updatedAt === existing.updatedAt && rec.score > existing.score)
      ) {
        result[existingIdx] = rec;
      }
    }
  }

  return result;
}
