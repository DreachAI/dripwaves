export interface RecordItem {
  readonly id: string;
  readonly tenantId: string;
  readonly email: string;
  readonly updatedAt: number;
  readonly score: number;
}

/**
 * Deduplicate records by composite key (tenantId, email.toLowerCase()).
 * For duplicate keys, keep the record with highest updatedAt, tie-breaking by
 * highest score, then earliest occurrence. Output preserves first-seen key order.
 */
export function dedupeRecords(records: readonly RecordItem[]): RecordItem[] {
  const seenKeys: string[] = [];
  const result: RecordItem[] = [];

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const key = `${rec.tenantId}\0${rec.email.toLowerCase()}`;
    if (!seenKeys.includes(key)) {
      seenKeys.push(key);
      result.push(rec);
    } else {
      const idx = seenKeys.indexOf(key);
      const existing = result[idx];
      if (
        rec.updatedAt > existing.updatedAt ||
        (rec.updatedAt === existing.updatedAt && rec.score > existing.score)
      ) {
        result[idx] = rec;
      }
    }
  }

  return result;
}
