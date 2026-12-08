import { z } from "zod";
import { Id } from "@workdesk/base/id";
import { planned, refuse, type Db, type Op, type Verdict } from "@workdesk/base/op";
import { OrderStatus, TRANSITIONS, type Order } from "../contract.ts";
import { lockOrder, moveOrder } from "../store/order.ts";

const MoveInput = z.object({ orderId: Id, revision: z.int().min(1), to: OrderStatus }).strict();
type MoveInput = z.infer<typeof MoveInput>;

interface MovePlan {
  readonly status: "moved";
  readonly orderId: string;
  readonly from: OrderStatus;
  readonly to: OrderStatus;
  readonly revision: number;
}

async function read(db: Db, input: MoveInput): Promise<Order | null> {
  const [order] = await lockOrder(db, input.orderId);
  return order ?? null;
}

function decide(facts: Order | null, input: MoveInput): Verdict<MovePlan> {
  if (!facts) return refuse("order_unknown");
  if (facts.revision !== input.revision) return refuse("conflict");
  if (TRANSITIONS[facts.status].length === 0) return refuse("order_closed");
  if (!TRANSITIONS[facts.status].includes(input.to)) return refuse("transition_unknown");
  return { status: "moved", orderId: facts.id, from: facts.status, to: input.to, revision: facts.revision + 1 };
}

async function write(db: Db, verdict: Verdict<MovePlan>, input: MoveInput): Promise<Verdict<MovePlan>> {
  if (!planned(verdict)) return verdict;
  const [row] = await moveOrder(db, input.orderId, input.revision, input.to);
  return row ? verdict : refuse("conflict");
}

export const move: Op<MoveInput, Order, MovePlan> = {
  name: "orders.move",
  capability: "orders.write",
  input: MoveInput,
  read,
  decide,
  write,
};
