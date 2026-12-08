export type Article = { tenant: string; id: string; publishedAt: number; published: boolean };
export type Message = { tenant: string; id: string; sequence: number; redacted: boolean };
export type Member = { tenant: string; id: string; joinedAt: number; active: boolean };
export type PageRequest = { tenant: string; limit: number; cursor?: string };
export type Page<T> = { items: T[]; cursor: string | null };

type Row = { id: string; tenant: string };
type Key = { rank: number; id: string };
type Policy<T> = {
  token: string;
  key: (row: T) => number;
  include: (row: T) => boolean;
  rankOrder: 1 | -1;
  idOrder: 1 | -1;
};
const MAX_PAGE_SIZE = 50;

function decode(cursor: string, token: string): Key {
  const [tag, raw, ...tail] = cursor.split(":");
  const id = tail.join(":");
  const rank = Number(raw);
  if (tag !== token || !id || !Number.isSafeInteger(rank) || String(rank) !== raw) {
    throw new RangeError("BAD_CURSOR");
  }
  return { rank, id };
}
function paginator<T extends Row>(policy: Policy<T>) {
  const keyOf = (row: T): Key => ({ rank: policy.key(row), id: row.id });
  const compare = (a: Key, b: Key) => {
    const byRank = (a.rank - b.rank) * policy.rankOrder;
    return byRank || (a.id === b.id ? 0 : (a.id < b.id ? -1 : 1) * policy.idOrder);
  };
  return (rows: readonly T[], { tenant, limit, cursor }: PageRequest): Page<T> => {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) throw new RangeError("BAD_LIMIT");
    const anchor = cursor === undefined ? undefined : decode(cursor, policy.token);
    const matching = rows.filter(row => row.tenant === tenant && policy.include(row))
      .map(row => ({ row, key: keyOf(row) }))
      .filter(({ key }) => anchor === undefined || compare(key, anchor) > 0)
      .sort((a, b) => compare(a.key, b.key));
    const page = matching.slice(0, limit);
    const last = page.at(-1)?.key;
    return {
      items: page.map(({ row }) => row),
      cursor: matching.length > limit && last ? `${policy.token}:${last.rank}:${last.id}` : null,
    };
  };
}

export const pageArticles = paginator<Article>({
  token: "a1",
  key: article => article.publishedAt,
  include: article => article.published,
  rankOrder: -1,
  idOrder: 1,
});
export const pageMessages = paginator<Message>({
  token: "m1",
  key: message => message.sequence,
  include: message => !message.redacted,
  rankOrder: -1,
  idOrder: -1,
});
export const pageMembers = paginator<Member>({
  token: "u1",
  key: member => member.joinedAt,
  include: member => member.active,
  rankOrder: 1,
  idOrder: 1,
});
