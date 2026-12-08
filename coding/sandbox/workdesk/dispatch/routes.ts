import type { Lanes, Operations, Routes } from "@workdesk/base/routes";
import { JOB_DUE } from "./contract.ts";
import { call as webhook } from "./lanes/webhook.ts";
import { deliver } from "./ops/deliver.ts";
import { queue } from "./ops/queue.ts";
import { settle } from "./ops/settle.ts";

export const routes = { [JOB_DUE]: { op: deliver, settle } } as const satisfies Routes;
export const lanes = { webhook } as const satisfies Lanes;
export const operations = {
  "dispatch.queue": queue,
  "dispatch.deliver": deliver,
  "dispatch.settle": settle,
} as const satisfies Operations;
