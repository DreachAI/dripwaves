import type { Message, Page, PageRequest } from "./model.ts";

function encode(message: Message): string {
  const key = message.sequence;
  return `m1:${key}:${message.id}`;
}
function decode(cursor: string): { id: string; sequence: number } {
  const index1 = cursor.indexOf(":");
  const index2 = cursor.indexOf(":", index1 + 1);
  const prefix = cursor.slice(0, index1);
  const id = cursor.slice(index2 + 1);
  const rawSequence = cursor.slice(index1 + 1, index2);
  const sequence = Number(rawSequence);
  if (index2 < 0 || prefix !== "m1" || !id || !Number.isSafeInteger(sequence) ||
      String(sequence) !== rawSequence) {
    throw new RangeError("BAD_CURSOR");
  }
  return { id, sequence };
}
function compareMessages(left: Pick<Message, "id" | "sequence">, right: Pick<Message, "id" | "sequence">): number {
  if (left.sequence !== right.sequence) {
    return right.sequence - left.sequence;
  }
  return left.id > right.id ? -1 : left.id === right.id ? 0 : 1;
}
export function pageMessages(rows: readonly Message[], request: PageRequest): Page<Message> {
  const limit = request.limit;
  if (limit < 1 || limit > 50 || !Number.isInteger(limit)) {
    throw new RangeError("BAD_LIMIT");
  }
  const point = request.cursor !== undefined ? decode(request.cursor) : undefined;
  const messages = rows.filter(row => row.tenant === request.tenant && !row.redacted);
  const after = point !== undefined ? messages.filter(row => compareMessages(row, point) > 0) : messages;
  after.sort(compareMessages);
  const page = after.slice(0, limit);
  let cursor: string | null = null;
  if (after.length > limit) {
    const last = page.at(-1);
    if (last) {
      cursor = encode(last);
    }
  }
  return { items: page, cursor };
}
