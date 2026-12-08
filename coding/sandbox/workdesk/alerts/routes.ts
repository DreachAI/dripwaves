import type { Lanes, Operations, Routes } from "@workdesk/base/routes";
import { NOTICE_DUE } from "./contract.ts";
import { call as notice } from "./lanes/notice.ts";
import { choose } from "./ops/choose.ts";
import { raise } from "./ops/raise.ts";
import { send } from "./ops/send.ts";
import { settle } from "./ops/settle.ts";

export const routes = { [NOTICE_DUE]: { op: send, settle } } as const satisfies Routes;
export const lanes = { notice } as const satisfies Lanes;
export const operations = {
  "alerts.choose": choose,
  "alerts.raise": raise,
  "alerts.send": send,
  "alerts.settle": settle,
} as const satisfies Operations;
