import type { Lanes, Operations, Routes } from "@workdesk/base/routes";
import { list } from "./ops/list.ts";
import { move } from "./ops/move.ts";
import { open } from "./ops/open.ts";
import { show } from "./ops/show.ts";

export const routes = {} as const satisfies Routes;
export const lanes = {} as const satisfies Lanes;
export const operations = {
  "orders.open": open,
  "orders.show": show,
  "orders.move": move,
  "orders.list": list,
} as const satisfies Operations;
