import type { Member, Page, PageRequest } from "./model.ts";

function encode(member: Member): string {
  return ["u1", String(member.joinedAt), member.id].join(":");
}
function decode(token: string): { id: string; joinedAt: number } {
  const fields = token.split(":");
  const [version, raw] = fields;
  if (version !== "u1" || raw === undefined) {
    throw new RangeError("BAD_CURSOR");
  }
  const id = fields.slice(2).join(":");
  const joinedAt = Number(raw);
  if (id.length === 0 || String(joinedAt) !== raw || !Number.isSafeInteger(joinedAt)) {
    throw new RangeError("BAD_CURSOR");
  }
  return { id, joinedAt };
}
function compareMembers(left: Pick<Member, "id" | "joinedAt">, right: Pick<Member, "id" | "joinedAt">): number {
  const difference = left.joinedAt - right.joinedAt;
  if (difference !== 0) {
    return difference;
  }
  if (left.id === right.id) {
    return 0;
  }
  return left.id < right.id ? -1 : 1;
}
export function pageMembers(rows: readonly Member[], request: PageRequest): Page<Member> {
  if (!Number.isInteger(request.limit) || request.limit < 1 || request.limit > 50) {
    throw new RangeError("BAD_LIMIT");
  }
  const anchor = request.cursor === undefined ? undefined : decode(request.cursor);
  const matches: Member[] = [];
  for (const candidate of rows) {
    if (candidate.active && candidate.tenant === request.tenant) {
      const before = anchor !== undefined && compareMembers(candidate, anchor) <= 0;
      if (!before) {
        matches.push(candidate);
      }
    }
  }
  matches.sort(compareMembers);
  const result = matches.slice(0, request.limit);
  const boundary = result.at(-1);
  const hasMore = matches.length > request.limit;
  return { items: result, cursor: hasMore && boundary ? encode(boundary) : null };
}
