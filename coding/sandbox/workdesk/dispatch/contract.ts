import { derived, type Id } from "@workdesk/base/id";
import type { Plan } from "@workdesk/base/op";

export const JOB_KIND = "webhook";
export const JOB_DUE = "dispatch_job.webhook";

export type JobStatus = "queued" | "sent" | "failed";

export interface Job {
  readonly id: string;
  readonly orderId: string;
  readonly status: JobStatus;
  readonly attempts: number;
  readonly url: string;
}

export interface WebhookPlan extends Plan {
  readonly status: "delivering";
  readonly lane: "webhook";
  readonly jobId: string;
  readonly orderId: string;
  readonly url: string;
  readonly attempt: number;
}

export function jobKey(orderId: string): string {
  return `${JOB_KIND}:${orderId}`;
}
export function jobIdOf(orderId: Id): Id {
  return derived(JOB_KIND, orderId);
}
