import type { Article, Page, PageRequest } from "./model.ts";

function encode(article: Article): string {
  return `a1:${article.publishedAt}:${article.id}`;
}
function decode(token: string): { id: string; publishedAt: number } {
  const start = token.indexOf(":");
  const end = token.indexOf(":", start + 1);
  const id = token.slice(end + 1);
  const number = token.slice(start + 1, end);
  const key = Number(number);
  if (token.slice(0, start) !== "a1" || end < 0 || id.length === 0 ||
      !Number.isSafeInteger(key) || String(key) !== number) {
    throw new RangeError("BAD_CURSOR");
  }
  return { id: id, publishedAt: key };
}
function compareArticles(left: Pick<Article, "id" | "publishedAt">, right: Pick<Article, "id" | "publishedAt">): number {
  if (left.publishedAt !== right.publishedAt) {
    return right.publishedAt - left.publishedAt;
  }
  return left.id < right.id ? -1 : left.id === right.id ? 0 : 1;
}
export function pageArticles(rows: readonly Article[], request: PageRequest): Page<Article> {
  if (!Number.isInteger(request.limit) || request.limit < 1 || request.limit > 50) {
    throw new RangeError("BAD_LIMIT");
  }
  const anchor = request.cursor === undefined ? undefined : decode(request.cursor);
  const eligible: Article[] = [];
  for (const article of rows) {
    if (article.tenant === request.tenant && article.published) {
      if (anchor === undefined || compareArticles(article, anchor) > 0) {
        eligible.push(article);
      }
    }
  }
  eligible.sort(compareArticles);
  const result = eligible.slice(0, request.limit);
  const last = result.at(-1);
  if (eligible.length > request.limit && last !== undefined) {
    return { items: result, cursor: encode(last) };
  }
  return { items: result, cursor: null };
}
