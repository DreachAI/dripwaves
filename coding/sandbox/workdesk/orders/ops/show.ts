import { z } from "zod";
import { Id } from "@workdesk/base/id";
import { refuse, type Db, type Op, type Verdict } from "@workdesk/base/op";
import type { Order } from "../contract.ts";
import { lockOrder } from "../store/order.ts";

const ShowInput = z.object({ orderId: Id }).strict();
type ShowInput = z.infer<typeof ShowInput>;

interface ShowPlan {
  readonly status: "shown";
  readonly order: Order;
}

async function read(db: Db, input: ShowInput): Promise<Order | null> {
  const [order] = await lockOrder(db, input.orderId);
  return order ?? null;
}

function decide(facts: Order | null): Verdict<ShowPlan> {
  return facts ? { status: "shown", order: facts } : refuse("order_unknown");
}

function write(_db: Db, verdict: Verdict<ShowPlan>): Promise<Verdict<ShowPlan>> {
  return Promise.resolve(verdict);
}

export const show: Op<ShowInput, Order, ShowPlan> = {
  name: "orders.show",
  capability: "orders.read",
  input: ShowInput,
  read,
  decide,
  write,
};
