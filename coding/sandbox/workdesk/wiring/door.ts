import type { Who } from "@workdesk/base/contract";
import { execute } from "@workdesk/base/execute";
import type { Bell, Clock } from "@workdesk/base/loop";
import { refuse, type Op, type Plan, type Verdict } from "@workdesk/base/op";
import type { Sql } from "@workdesk/base/pool";
import type { Lanes, Operations, Routes } from "@workdesk/base/routes";
import * as alerts from "@workdesk/alerts/routes";
import * as billing from "@workdesk/billing/routes";
import * as dispatch from "@workdesk/dispatch/routes";
import * as orders from "@workdesk/orders/routes";

const OPERATIONS = {
  ...alerts.operations,
  ...orders.operations,
  ...dispatch.operations,
  ...billing.operations,
} as const satisfies Operations;

export const ROUTES = {
  ...alerts.routes,
  ...orders.routes,
  ...dispatch.routes,
  ...billing.routes,
} as const satisfies Routes;
export const LANES = { ...alerts.lanes, ...orders.lanes, ...dispatch.lanes, ...billing.lanes } as const satisfies Lanes;

export interface Door {
  press(name: string, input: unknown, who: Who, requestKey?: string): Promise<Verdict<Plan>>;
}

export function door(sql: Sql, clock: Clock, bell: Bell): Door {
  return {
    press(name, input, who, requestKey) {
      const op = operationOf(name);
      if (!op) return Promise.resolve(refuse("invalid_input"));
      const ctx = { sql, who, clock, wake: () => bell.ring() };
      return execute(op, input, requestKey === undefined ? ctx : { ...ctx, receipt: { key: requestKey } });
    },
  };
}

function operationOf(name: string): Op<unknown, unknown, Plan> | null {
  return Object.entries(OPERATIONS).find(([key]) => key === name)?.[1] ?? null;
}
