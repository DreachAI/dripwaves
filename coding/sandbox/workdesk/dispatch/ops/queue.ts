import { z } from "zod";
import { Id } from "@workdesk/base/id";
import { invoke, planned, refuse, type Db, type Op, type Verdict } from "@workdesk/base/op";
import { show } from "@workdesk/orders/ops/show";
import { JOB_DUE, jobIdOf } from "../contract.ts";
import { jobOf, queueJob } from "../store/job.ts";

const QueueInput = z.object({ orderId: Id }).strict();
type QueueInput = z.infer<typeof QueueInput>;

interface QueueFacts {
  readonly order: boolean;
  readonly jobId: string | null;
}
interface QueuePlan {
  readonly status: "queued";
  readonly jobId: string;
  readonly dispatch: typeof JOB_DUE;
  readonly replay?: true;
}

async function read(db: Db, input: QueueInput): Promise<QueueFacts> {
  const shown = await invoke(show, db, { orderId: input.orderId });
  const [job] = await jobOf(db, jobIdOf(input.orderId));
  return { order: planned(shown), jobId: job?.id ?? null };
}

function decide(facts: QueueFacts | null, input: QueueInput): Verdict<QueuePlan> {
  if (!facts?.order) return refuse("order_unknown");
  if (facts.jobId !== null) return { status: "queued", jobId: facts.jobId, dispatch: JOB_DUE, replay: true };
  return { status: "queued", jobId: jobIdOf(input.orderId), dispatch: JOB_DUE };
}

async function write(db: Db, verdict: Verdict<QueuePlan>, input: QueueInput): Promise<Verdict<QueuePlan>> {
  if (!planned(verdict) || verdict.replay) return verdict;
  const [row] = await queueJob(db, verdict.jobId, input.orderId);
  return row ? verdict : refuse("conflict");
}

export const queue: Op<QueueInput, QueueFacts, QueuePlan> = {
  name: "dispatch.queue",
  capability: "dispatch.write",
  input: QueueInput,
  read,
  decide,
  write,
};
