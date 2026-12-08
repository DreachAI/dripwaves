import type { Lanes, Operations, Routes } from "@workdesk/base/routes";
import { hold } from "./ops/hold.ts";
import { meter } from "./ops/meter.ts";

export const routes = {} as const satisfies Routes;
export const lanes = {} as const satisfies Lanes;
export const operations = { "billing.hold": hold, "billing.meter": meter } as const satisfies Operations;
