import { request } from "@workdesk/base/lane";
import type { Answer } from "@workdesk/base/routes";
import type { NoticePlan } from "../contract.ts";

export function call(plan: NoticePlan, signal: AbortSignal): Promise<Answer> {
  const headers = { "content-type": "text/plain", "x-workdesk-handle": plan.handle };
  return request(plan.url, { method: "POST", headers, body: plan.text }, signal);
}
