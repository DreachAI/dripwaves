import { z } from "zod";
import { Id } from "./id.ts";

export const TABLES = ["workspace", "account", "order_item", "dispatch_job", "activity", "receipt"] as const;
export type Table = (typeof TABLES)[number];
export type Due = `${Table}.${string}`;

export const CAPABILITIES = [
  "alerts.read",
  "alerts.write",
  "orders.read",
  "orders.write",
  "dispatch.write",
  "billing.write",
] as const;
export type Capability = (typeof CAPABILITIES)[number];
export const Capability = z.enum(CAPABILITIES);

export type Principal = "user" | "worker";
export const WORKER_HANDLE = "worker";
export const Who = z
  .object({ kind: z.enum(["user", "worker"]), handle: z.string().min(1).max(80), workspaceId: Id })
  .strict();
export type Who = z.infer<typeof Who>;

export const Usd = z.string().regex(/^-?\d{1,8}\.\d{4}$/);
export type Usd = z.infer<typeof Usd>;
const USD_UNITS = 10_000;

export function usdOf(units: number): Usd {
  const size = Math.abs(units);
  const sign = units < 0 ? "-" : "";
  return `${sign}${Math.trunc(size / USD_UNITS)}.${String(size % USD_UNITS).padStart(4, "0")}`;
}
export function unitsOf(usd: Usd): number {
  const [whole = "0", part = "0"] = usd.split(".");
  const size = Math.abs(Number(whole)) * USD_UNITS + Number(part);
  return usd.startsWith("-") ? -size : size;
}
export function timesUsd(usd: Usd, count: number): Usd {
  return usdOf(unitsOf(usd) * count);
}
