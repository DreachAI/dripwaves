import { later, planned, refuse, type Db, type Op, type Verdict } from "@workdesk/base/op";
import { Settlement } from "@workdesk/base/routes";
import type { Notice, NoticeStatus } from "../contract.ts";
import { noticeByClaim, settleNotice } from "../store/alert.ts";

interface SettlePlan {
  readonly status: "settled";
  readonly noticeId: string;
  readonly handle: string;
  readonly outcome: Exclude<NoticeStatus, "queued">;
}

async function read(db: Db, input: Settlement): Promise<Notice | null> {
  const [notice] = await noticeByClaim(db, input.claim);
  return notice ?? null;
}

function decide(facts: Notice | null, input: Settlement, now: Date): Verdict<SettlePlan> {
  if (!facts) return refuse("lost_claim");
  if (input.answer.status === "busy") return later("provider_busy", now);
  const outcome = input.answer.status === "sent" ? "sent" : "failed";
  return { status: "settled", noticeId: facts.id, handle: facts.handle, outcome };
}

async function write(db: Db, verdict: Verdict<SettlePlan>, input: Settlement): Promise<Verdict<SettlePlan>> {
  if (!planned(verdict)) return verdict;
  const [row] = await settleNotice(db, input.claim, verdict.outcome);
  return row ? verdict : refuse("lost_claim");
}

export const settle: Op<Settlement, Notice, SettlePlan> = {
  name: "alerts.settle",
  capability: "alerts.write",
  workerOnly: true,
  input: Settlement,
  read,
  decide,
  write,
};
