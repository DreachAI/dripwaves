import { invoke, later, planned, refuse, type Db, type Op, type Verdict } from "@workdesk/base/op";
import { Settlement } from "@workdesk/base/routes";
import { meter } from "@workdesk/billing/ops/meter";
import type { Job, JobStatus } from "../contract.ts";
import { jobByClaim, settleJob } from "../store/job.ts";

interface SettlePlan {
  readonly status: "settled";
  readonly jobId: string;
  readonly orderId: string;
  readonly outcome: Exclude<JobStatus, "queued">;
}

async function read(db: Db, input: Settlement): Promise<Job | null> {
  const [job] = await jobByClaim(db, input.claim);
  return job ?? null;
}

function decide(facts: Job | null, input: Settlement, now: Date): Verdict<SettlePlan> {
  if (!facts) return refuse("lost_claim");
  if (input.answer.status === "busy") return later("provider_busy", now);
  const outcome = input.answer.status === "sent" ? "sent" : "failed";
  return { status: "settled", jobId: facts.id, orderId: facts.orderId, outcome };
}

async function write(db: Db, verdict: Verdict<SettlePlan>, input: Settlement): Promise<Verdict<SettlePlan>> {
  if (!planned(verdict)) return verdict;
  const [row] = await settleJob(db, input.claim, verdict.outcome);
  if (!row) return refuse("lost_claim");
  if (verdict.outcome !== "sent") return verdict;
  const metered = await invoke(meter, db, { orderId: verdict.orderId, jobId: verdict.jobId, unit: "webhook" });
  return planned(metered) ? verdict : metered;
}

export const settle: Op<Settlement, Job, SettlePlan> = {
  name: "dispatch.settle",
  capability: "dispatch.write",
  workerOnly: true,
  input: Settlement,
  read,
  decide,
  write,
};
