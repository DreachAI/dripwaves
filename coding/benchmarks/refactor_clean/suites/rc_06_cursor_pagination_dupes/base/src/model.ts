export type Article = { tenant: string; id: string; publishedAt: number; published: boolean };
export type Message = { tenant: string; id: string; sequence: number; redacted: boolean };
export type Member = { tenant: string; id: string; joinedAt: number; active: boolean };
export type PageRequest = { tenant: string; limit: number; cursor?: string };
export type Page<T> = { items: T[]; cursor: string | null };
