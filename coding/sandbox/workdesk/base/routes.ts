import { z } from "zod";
import type { Due } from "./contract.ts";
import { Id } from "./id.ts";
import type { Op, Plan } from "./op.ts";

export const CLAIM_TAKE = 20;

export const Claim = z.object({ id: Id, stamp: z.string().max(40) }).strict();
export type Claim = z.infer<typeof Claim>;

export const Answer = z
  .object({ status: z.enum(["sent", "busy", "failed"]), code: z.int().min(0).max(999).optional() })
  .strict();
export type Answer = z.infer<typeof Answer>;

export const Settlement = z.object({ claim: Claim, answer: Answer }).strict();
export type Settlement = z.infer<typeof Settlement>;

interface LaneMethod {
  call(plan: Plan, signal: AbortSignal, now: Date): Promise<Answer>;
}
type Lane = LaneMethod["call"];
export type Lanes = Readonly<Partial<Record<string, Lane>>>;

export interface Route {
  readonly op: Op<Claim, unknown, Plan>;
  readonly settle: Op<Settlement, unknown, Plan>;
}
export type Routes = Readonly<Partial<Record<Due, Route>>>;

export type Operations = Readonly<Record<`${string}.${string}`, Op<unknown, unknown, Plan>>>;
