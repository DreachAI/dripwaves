import { z } from "zod";
import { timesUsd, unitsOf, usdOf, type Usd } from "@workdesk/base/contract";
import { Id } from "@workdesk/base/id";
import { planned, refuse, type Db, type Op, type Verdict } from "@workdesk/base/op";
import { holdKey, PRICES, Unit, UNITS_MAX, type Funds } from "../contract.ts";
import { fundsOf, insertReceipt, receiptOf } from "../store/funds.ts";

const HoldInput = z.object({ orderId: Id, unit: Unit, count: z.int().min(1).max(UNITS_MAX) }).strict();
type HoldInput = z.infer<typeof HoldInput>;

interface HoldFacts extends Funds {
  readonly heldForOrderUsd: Usd | null;
}
interface HoldPlan {
  readonly status: "held";
  readonly orderId: string;
  readonly amountUsd: Usd;
  readonly availableUsd: Usd;
  readonly replay?: true;
}

async function read(db: Db, input: HoldInput): Promise<HoldFacts | null> {
  const [funds] = await fundsOf(db);
  if (!funds) return null;
  const [held] = await receiptOf(db, "hold", holdKey(input.orderId));
  return { ...funds, heldForOrderUsd: held ? held.amount_usd : null };
}

function decide(facts: HoldFacts | null, input: HoldInput): Verdict<HoldPlan> {
  if (!facts) return refuse("workspace_unknown");
  const available = unitsOf(facts.balanceUsd) - unitsOf(facts.heldUsd);
  if (facts.heldForOrderUsd !== null) {
    const availableUsd = usdOf(available);
    return { status: "held", orderId: input.orderId, amountUsd: facts.heldForOrderUsd, availableUsd, replay: true };
  }
  const amountUsd = timesUsd(PRICES[input.unit], input.count);
  const amount = unitsOf(amountUsd);
  if (amount > available) return refuse("insufficient_funds");
  return { status: "held", orderId: input.orderId, amountUsd, availableUsd: usdOf(available - amount) };
}

async function write(db: Db, verdict: Verdict<HoldPlan>, input: HoldInput): Promise<Verdict<HoldPlan>> {
  if (!planned(verdict) || verdict.replay) return verdict;
  const [row] = await insertReceipt(db, "hold", holdKey(input.orderId), verdict.amountUsd, { order_id: input.orderId });
  return row ? verdict : refuse("conflict");
}

export const hold: Op<HoldInput, HoldFacts, HoldPlan> = {
  name: "billing.hold",
  capability: "billing.write",
  input: HoldInput,
  read,
  decide,
  write,
};
