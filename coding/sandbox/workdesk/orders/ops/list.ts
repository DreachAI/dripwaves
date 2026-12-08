import { z } from "zod";
import { Page, paged, type Db, type Op, type Paged, type Verdict } from "@workdesk/base/op";
import { OrderStatus, type Order } from "../contract.ts";
import { pageOrders } from "../store/order.ts";

const ListInput = z.object({ page: Page.prefault({}), status: OrderStatus.nullable().default(null) }).strict();
type ListInput = z.infer<typeof ListInput>;

interface ListPlan extends Paged<Order> {
  readonly status: "listed";
}

function read(db: Db, input: ListInput): Promise<Order[]> {
  return pageOrders(db, input.page, input.status);
}

function decide(facts: Order[] | null, input: ListInput): Verdict<ListPlan> {
  return { status: "listed", ...paged(facts ?? [], input.page) };
}

function write(_db: Db, verdict: Verdict<ListPlan>): Promise<Verdict<ListPlan>> {
  return Promise.resolve(verdict);
}

export const list: Op<ListInput, Order[], ListPlan> = {
  name: "orders.list",
  capability: "orders.read",
  input: ListInput,
  read,
  decide,
  write,
};
