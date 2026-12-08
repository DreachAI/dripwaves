import { z } from "zod";
import { Usd } from "@workdesk/base/contract";
import bundled from "./prices.json" with { type: "json" };

export const Unit = z.enum(["webhook", "notice"]);
export type Unit = z.infer<typeof Unit>;

const Prices = z.object({ webhook: Usd, notice: Usd, checked_on: z.iso.date() }).strict();
export const PRICES = Prices.parse(bundled);

export const UNITS_MAX = 10_000;
export type ReceiptKind = "hold" | "usage";

export interface Funds {
  readonly balanceUsd: Usd;
  readonly heldUsd: Usd;
}

export function holdKey(orderId: string): string {
  return `hold:${orderId}`;
}
