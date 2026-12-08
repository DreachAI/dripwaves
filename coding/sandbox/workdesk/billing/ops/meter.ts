import { z } from "zod";
import { unitsOf, usdOf, type Usd } from "@workdesk/base/contract";
import { Id } from "@workdesk/base/id";
import { planned, refuse, type Db, type Op, type Verdict } from "@workdesk/base/op";
import { holdKey, PRICES, Unit, type Funds } from "../contract.ts";
import { fundsOf, insertReceipt, receiptOf, releaseHold, setBalance } from "../store/funds.ts";

const MeterInput = z.object({ orderId: Id, jobId: Id, unit: Unit }).strict();
type MeterInput = z.infer<typeof MeterInput>;

interface MeterFacts extends Funds {
  readonly meteredUsd: Usd | null;
}
interface MeterPlan {
  readonly status: "metered";
  readonly jobId: string;
  readonly amountUsd: Usd;
  readonly balanceUsd: Usd;
  readonly replay?: true;
}

function usageKey(input: MeterInput): string {
  return `usage:${input.unit}:${input.jobId}`;
}

async function read(db: Db, input: MeterInput): Promise<MeterFacts | null> {
  const [funds] = await fundsOf(db);
  if (!funds) return null;
  const [metered] = await receiptOf(db, "usage", usageKey(input));
  return { ...funds, meteredUsd: metered ? metered.amount_usd : null };
}

function decide(facts: MeterFacts | null, input: MeterInput): Verdict<MeterPlan> {
  if (!facts) return refuse("workspace_unknown");
  if (facts.meteredUsd !== null) {
    return {
      status: "metered",
      jobId: input.jobId,
      amountUsd: facts.meteredUsd,
      balanceUsd: facts.balanceUsd,
      replay: true,
    };
  }
  const amountUsd = PRICES[input.unit];
  const balanceUsd = usdOf(Math.max(0, unitsOf(facts.balanceUsd) - unitsOf(amountUsd)));
  return { status: "metered", jobId: input.jobId, amountUsd, balanceUsd };
}

async function write(db: Db, verdict: Verdict<MeterPlan>, input: MeterInput): Promise<Verdict<MeterPlan>> {
  if (!planned(verdict) || verdict.replay) return verdict;
  const [row] = await insertReceipt(db, "usage", usageKey(input), verdict.amountUsd, { order_id: input.orderId });
  if (!row) return refuse("conflict");
  await releaseHold(db, holdKey(input.orderId), verdict.amountUsd);
  const [workspace] = await setBalance(db, verdict.balanceUsd);
  return workspace ? verdict : refuse("workspace_unknown");
}

export const meter: Op<MeterInput, MeterFacts, MeterPlan> = {
  name: "billing.meter",
  capability: "billing.write",
  workerOnly: true,
  input: MeterInput,
  read,
  decide,
  write,
};
