import { z } from "zod";
import { Id } from "@workdesk/base/id";
import { planned, refuse, type Db, type Op, type Verdict } from "@workdesk/base/op";
import { OrderData, OrderKind, type Order } from "../contract.ts";
import { insertOrder, lockOrder } from "../store/order.ts";

const OpenInput = z.object({ id: Id, kind: OrderKind, data: OrderData }).strict();
type OpenInput = z.infer<typeof OpenInput>;

interface OpenPlan {
  readonly status: "opened";
  readonly orderId: string;
  readonly replay?: true;
}

async function read(db: Db, input: OpenInput): Promise<Order | null> {
  const [order] = await lockOrder(db, input.id);
  return order ?? null;
}

function decide(facts: Order | null, input: OpenInput): Verdict<OpenPlan> {
  if (facts) return { status: "opened", orderId: facts.id, replay: true };
  return { status: "opened", orderId: input.id };
}

async function write(db: Db, verdict: Verdict<OpenPlan>, input: OpenInput): Promise<Verdict<OpenPlan>> {
  if (!planned(verdict) || verdict.replay) return verdict;
  const [row] = await insertOrder(db, input.id, input.kind, input.data);
  return row ? verdict : refuse("conflict");
}

export const open: Op<OpenInput, Order, OpenPlan> = {
  name: "orders.open",
  capability: "orders.write",
  input: OpenInput,
  read,
  decide,
  write,
};
