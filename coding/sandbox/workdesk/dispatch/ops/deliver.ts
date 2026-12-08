import { refuse, type Db, type Op, type Verdict } from "@workdesk/base/op";
import { Claim } from "@workdesk/base/routes";
import type { Job, WebhookPlan } from "../contract.ts";
import { jobByClaim } from "../store/job.ts";

async function read(db: Db, claim: Claim): Promise<Job | null> {
  const [job] = await jobByClaim(db, claim);
  return job ?? null;
}

function decide(facts: Job | null): Verdict<WebhookPlan> {
  if (!facts) return refuse("lost_claim");
  if (facts.status !== "queued") return refuse("job_unknown");
  return {
    status: "delivering",
    lane: "webhook",
    jobId: facts.id,
    orderId: facts.orderId,
    url: facts.url,
    attempt: facts.attempts,
  };
}

function write(_db: Db, verdict: Verdict<WebhookPlan>): Promise<Verdict<WebhookPlan>> {
  return Promise.resolve(verdict);
}

export const deliver: Op<Claim, Job, WebhookPlan> = {
  name: "dispatch.deliver",
  capability: "dispatch.write",
  workerOnly: true,
  input: Claim,
  read,
  decide,
  write,
};
