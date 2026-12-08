import { z, type ZodType } from "zod";
import type { Capability, Due, Principal } from "./contract.ts";
import { Id, ID_MAX } from "./id.ts";
import { REFUSALS, type Reason, type Transient } from "./refusals.ts";

export interface Plan {
  readonly status: string;
  readonly replay?: true;
  readonly dispatch?: Due;
  readonly lane?: string;
}
export interface Refusal {
  readonly status: "refused";
  readonly reason: Reason;
  readonly line: string;
}
export interface Later {
  readonly status: "later";
  readonly reason: Transient;
  readonly dueAt: Date;
}
export type Verdict<O extends Plan> = O | Refusal | Later;

export function refuse(reason: Reason): Refusal {
  return { status: "refused", reason, line: REFUSALS[reason].line };
}
export function later(reason: Transient, now: Date): Later {
  return { status: "later", reason, dueAt: new Date(now.getTime() + REFUSALS[reason].recheckAfterMs) };
}
export function planned<O extends Plan>(verdict: Verdict<O>): verdict is O {
  return verdict.status !== "refused" && verdict.status !== "later";
}

export type Tx = <Row>(strings: TemplateStringsArray, ...values: readonly unknown[]) => Promise<Row[]>;

export interface Db {
  readonly tx: Tx;
  readonly workspaceId: string;
  readonly accountId: string | null;
  readonly principal: Principal;
  readonly now: Date;
}

export interface Op<I, F, O extends Plan> {
  readonly name: `${string}.${string}`;
  readonly capability: Capability;
  readonly workerOnly?: true;
  readonly input: ZodType<I>;
  read(db: Db, input: I): Promise<F | null>;
  decide(facts: F | null, input: I, now: Date): Verdict<O>;
  write(db: Db, verdict: Verdict<O>, input: I): Promise<Verdict<O>>;
}

const TAKE_MAX = 100;
export const Page = z
  .object({
    before: Id.nullable()
      .default(null)
      .transform((before) => before ?? ID_MAX),
    take: z.int().min(1).max(TAKE_MAX).default(20),
  })
  .strict();
export type Page = z.infer<typeof Page>;

export interface Paged<Row> {
  readonly rows: readonly Row[];
  readonly next: string | null;
}
export function paged<Row extends { readonly id: string }>(rows: readonly Row[], page: Page): Paged<Row> {
  const shown = rows.slice(0, page.take);
  const last = shown.at(-1);
  return { rows: shown, next: rows.length > page.take && last ? last.id : null };
}

export function inputOf<I>(schema: ZodType<I>, input: unknown): { readonly data: I } | Refusal {
  const parsed = schema.safeParse(input);
  return parsed.success ? { data: parsed.data } : refuse("invalid_input");
}

export async function invoke<I, F, O extends Plan>(op: Op<I, F, O>, db: Db, input: I): Promise<Verdict<O>> {
  const decided = op.decide(await op.read(db, input), input, db.now);
  return op.write(db, decided, input);
}

const UNWOUND = new WeakMap<Error, Refusal | Later>();
export function unwind(verdict: Refusal | Later): Error {
  const error = new Error(verdict.reason);
  UNWOUND.set(error, verdict);
  return error;
}
export function unwoundOf(error: unknown): Refusal | Later | null {
  return error instanceof Error ? (UNWOUND.get(error) ?? null) : null;
}
