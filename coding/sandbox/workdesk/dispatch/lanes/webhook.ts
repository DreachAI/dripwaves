import { request } from "@workdesk/base/lane";
import type { Answer } from "@workdesk/base/routes";
import type { WebhookPlan } from "../contract.ts";

export function call(plan: WebhookPlan, signal: AbortSignal): Promise<Answer> {
  const body = JSON.stringify({ job_id: plan.jobId, order_id: plan.orderId, attempt: plan.attempt });
  const headers = { "content-type": "application/json", "x-workdesk-job": plan.jobId };
  return request(plan.url, { method: "POST", headers, body }, signal);
}
