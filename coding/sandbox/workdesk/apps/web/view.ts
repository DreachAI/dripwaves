import { planned, type Plan, type Verdict } from "@workdesk/base/op";
import type { Reason } from "@workdesk/base/refusals";

const CODES: Partial<Record<Reason, number>> = {
  invalid_input: 400,
  unauthenticated: 401,
  capability_off: 403,
  worker_only: 403,
  workspace_unknown: 404,
  order_unknown: 404,
  job_unknown: 404,
  conflict: 409,
};

export function render(verdict: Verdict<Plan>): Response {
  if (planned(verdict)) return Response.json(verdict, { status: 200 });
  if ("dueAt" in verdict) {
    return Response.json(verdict, { status: 503, headers: { "retry-after": verdict.dueAt.toISOString() } });
  }
  return Response.json(verdict, { status: CODES[verdict.reason] ?? 422 });
}
