import { z } from "zod";
import { planned, refuse, type Db, type Op, type Verdict } from "@workdesk/base/op";
import { ChoiceSet, sameChoices } from "../contract.ts";
import { lockChoices, saveChoices } from "../store/alert.ts";

const ChooseInput = z.object({ seen: ChoiceSet, kinds: ChoiceSet }).strict();
type ChooseInput = z.infer<typeof ChooseInput>;

interface ChooseFacts {
  readonly kinds: ChoiceSet;
}
interface ChoosePlan {
  readonly status: "chosen";
  readonly kinds: ChoiceSet;
  readonly replay?: true;
}

async function read(db: Db): Promise<ChooseFacts | null> {
  const [account] = await lockChoices(db);
  return account ? { kinds: account.kinds } : null;
}

function decide(facts: ChooseFacts | null, input: ChooseInput): Verdict<ChoosePlan> {
  if (!facts) return refuse("unauthenticated");
  if (sameChoices(facts.kinds, input.kinds)) return { status: "chosen", kinds: facts.kinds, replay: true };
  if (!sameChoices(facts.kinds, input.seen)) return refuse("conflict");
  return { status: "chosen", kinds: input.kinds };
}

async function write(db: Db, verdict: Verdict<ChoosePlan>): Promise<Verdict<ChoosePlan>> {
  if (!planned(verdict) || verdict.replay) return verdict;
  const [row] = await saveChoices(db, verdict.kinds);
  return row ? verdict : refuse("unauthenticated");
}

export const choose: Op<ChooseInput, ChooseFacts, ChoosePlan> = {
  name: "alerts.choose",
  capability: "alerts.read",
  input: ChooseInput,
  read,
  decide,
  write,
};
