import { z } from "zod";

const TITLE_MAX = 200;
export const OrderKind = z.enum(["repair", "install", "inspection"]);
export type OrderKind = z.infer<typeof OrderKind>;
export const OrderStatus = z.enum(["open", "assigned", "done", "cancelled"]);
export type OrderStatus = z.infer<typeof OrderStatus>;

export const TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  open: ["assigned", "cancelled"],
  assigned: ["done", "cancelled"],
  done: [],
  cancelled: [],
};

export const OrderData = z.object({ title: z.string().min(1).max(TITLE_MAX) }).strict();
export type OrderData = z.infer<typeof OrderData>;

export interface Order {
  readonly id: string;
  readonly kind: OrderKind;
  readonly status: OrderStatus;
  readonly revision: number;
  readonly data: OrderData;
}
